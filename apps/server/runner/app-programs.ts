/**
 * The desktop app's local installer, including before the first workspace exists. The app layer can name
 * programs, never a command, package, path or URL. The machine protocol cannot ask for a system install.
 */
import { execFile, spawn } from "node:child_process";
import type { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { CLI_NAMES, type CliName } from "@agenteschat/adapters/machine-protocol";
import type { AppProgram, AppProgramInfo } from "@agenteschat/adapters/runner-control";
import { CLI_PINS } from "@agenteschat/providers/cli-pins";
import { CODE_PROGRAMS, DESKTOP_APT_PACKAGES, DESKTOP_PROGRAMS } from "@agenteschat/setup/src/programs";
import { chromeVersion, findChrome } from "./browser";
import { ChromeForTesting } from "./chrome-for-testing";
import { CliCopies } from "./cli-copies";
import { envValue, isExecutable, isFile, NO_CWD_LOOKUP, ownCommand, windowsPython } from "./executors";
import { hasBunTerminal } from "./launch";
import { adoptLoginPath } from "./login-path";

/** Kept separate from every workspace's folders, account credentials, remote pins and browser profiles. */
export const appProgramsHome = () => path.join(os.homedir(), ".agentes-runner", "programs");

type Command = (typeof CODE_PROGRAMS)[number][0];
const BREW = { git: "git", rg: "ripgrep", python3: "python", node: "node" };
const WINGET = {
  git: "Git.Git",
  rg: "BurntSushi.ripgrep.MSVC",
  python3: "Python.Python.3.13",
  node: "OpenJS.NodeJS.LTS",
};
type PackageCommand = { file: string; args: string[] };

const executable = (file: string) => isExecutable(file) && isFile(file);

/** Never run a package manager from the current directory or a workspace's PATH with elevated privileges. */
export function packageManager(platform: NodeJS.Platform, exists: (file: string) => boolean, localAppData?: string) {
  if (platform === "linux" && exists("/usr/bin/pkexec") && exists("/usr/bin/apt-get"))
    return { state: "apt" as const, file: "/usr/bin/pkexec" };
  if (platform === "darwin") {
    const file = ["/opt/homebrew/bin/brew", "/usr/local/bin/brew"].find(exists);
    if (file) return { state: "brew" as const, file };
  }
  if (platform === "win32" && localAppData && path.win32.isAbsolute(localAppData)) {
    const file = path.win32.join(localAppData, "Microsoft", "WindowsApps", "winget.exe");
    if (exists(file)) return { state: "winget" as const, file };
  }
  return null;
}

type Manager = ReturnType<typeof packageManager>;

const aptFlags = ["install", "--no-install-recommends", "--no-remove", "--no-upgrade"];
const aptPackages = (missing: Command[], desktop: boolean) => [
  ...CODE_PROGRAMS.filter(([id]) => missing.includes(id)).map(([, pkg]) => pkg),
  ...(desktop ? DESKTOP_APT_PACKAGES : []),
];

/** One permission request for the screen and command tools together. The OS handles credentials. */
export function packageCommands(manager: Manager, missing: Command[], desktop: boolean): PackageCommand[] {
  if (!manager) return [];
  const { file, state } = manager;
  if (state === "apt") {
    const packages = aptPackages(missing, desktop);
    return packages.length ? [{ file, args: ["/usr/bin/apt-get", ...aptFlags, "-y", ...packages] }] : [];
  }
  const tools = CODE_PROGRAMS.filter(([id]) => missing.includes(id));
  if (state === "brew") return tools.length ? [{ file, args: ["install", ...tools.map(([id]) => BREW[id])] }] : [];
  return tools.map(([id]) => ({
    file,
    args: [
      "install",
      "--exact",
      "--id",
      WINGET[id],
      "--source",
      "winget",
      "--no-upgrade",
      "--disable-interactivity",
      "--silent",
    ],
  }));
}

/** No shell, no terminal prompt, and no output from other programs on the JSON channel. */
function installPackages({ file, args }: PackageCommand): Promise<void> {
  return new Promise((done) => {
    const child = spawn(file, args, {
      stdio: "ignore",
      windowsHide: true,
      timeout: 20 * 60_000,
      env: { ...process.env, ...NO_CWD_LOOKUP, HOMEBREW_NO_AUTO_UPDATE: "1", HOMEBREW_NO_INSTALL_UPGRADE: "1" },
    });
    const events = child as unknown as EventEmitter;
    events.once("error", () => done());
    events.once("exit", () => done());
  });
}

function version(file: string, args = ["--version"]): Promise<string> {
  return new Promise((done) => {
    execFile(
      file,
      args,
      { timeout: 5000, windowsHide: true, encoding: "utf8", env: { ...process.env, ...NO_CWD_LOOKUP } },
      (err, out) => done(err ? "" : out.trim()),
    );
  });
}

async function hasCommand(id: Command) {
  const file = id === "python3" && process.platform === "win32" ? windowsPython() : ownCommand(id);
  if (!file || !path.isAbsolute(file)) return false;
  // Apple's stubs start the Command Line Tools installer on a mere --version.
  if (
    process.platform === "darwin" &&
    (file === "/usr/bin/git" || file === "/usr/bin/python3") &&
    !(await version("/usr/bin/xcode-select", ["-p"]))
  )
    return false;
  const line = await version(file);
  return id === "python3" ? /^Python 3\./i.test(line) : !!line;
}

interface ProgramSources {
  platform: NodeJS.Platform;
  manager: Manager;
  hasApt: boolean;
  command(id: Command): Promise<boolean>;
  desktop(): boolean;
  desktopSupported: boolean;
  /** A broken system browser takes precedence over any copy the runner could download. */
  browser(): "ready" | "broken" | "missing";
  chrome: Pick<ChromeForTesting, "possible" | "ensure">;
  copies: Pick<CliCopies, "ready" | "file" | "ensure">;
  run(command: PackageCommand): Promise<void>;
  refresh(): void;
}

function localPrograms(): ProgramSources {
  const home = appProgramsHome();
  const log = (line: string) => console.error(line);
  const chrome = new ChromeForTesting({ home, log });
  return {
    platform: process.platform,
    // WinGet is a Windows app execution alias, which may not be a regular file.
    manager: packageManager(
      process.platform,
      process.platform === "win32" ? existsSync : executable,
      envValue(process.env, "LOCALAPPDATA"),
    ),
    hasApt: process.platform === "linux" && executable("/usr/bin/apt-get"),
    command: hasCommand,
    desktopSupported: hasBunTerminal() && process.getuid?.() !== 0,
    desktop: () =>
      DESKTOP_PROGRAMS.every(([id]) => {
        const file = ownCommand(id);
        return !!file && path.isAbsolute(file) && executable(file);
      }),
    browser: () => {
      const system = findChrome();
      const file = system ?? chrome.file();
      // A Windows Chrome for Testing zip has no version directory and --version would open a window.
      if (file && executable(file) && (process.platform === "win32" || !!chromeVersion(file))) return "ready";
      return system ? "broken" : "missing";
    },
    chrome,
    copies: new CliCopies({
      home,
      pins: CLI_PINS,
      log,
      inUse: () => false,
      onChange: () => {},
      onFetch: () => {},
    }),
    run: installPackages,
    refresh: adoptLoginPath,
  };
}

const cli = (id: string): id is CliName => CLI_NAMES.some((name) => name === id);

async function check(source: ProgramSources, id: AppProgram): Promise<AppProgramInfo> {
  const fallback = (missing: Command[]) =>
    source.hasApt
      ? { aptCommand: ["sudo", "apt-get", ...aptFlags, ...aptPackages(missing, id === "desktop")].join(" ") }
      : {};
  if (id === "tools") {
    const missing = (
      await Promise.all(CODE_PROGRAMS.map(async ([name]) => ((await source.command(name)) ? null : name)))
    ).filter((name): name is Command => name !== null);
    if (!missing.length) return { id, missing, state: "ready" };
    return { id, missing, state: source.manager?.state ?? "manual", ...fallback(missing) };
  }
  if (id === "desktop") {
    const install = source.manager?.state === "apt" ? "apt" : "manual";
    if (!source.desktopSupported) return { id, state: "manual" };
    return source.desktop() ? { id, state: "ready" } : { id, state: install, ...fallback([]) };
  }
  if (id === "browser") {
    const browser = source.browser();
    return {
      id,
      state: browser === "ready" ? "ready" : browser === "missing" && source.chrome.possible ? "download" : "manual",
    };
  }
  const needed = id === "claude" && source.platform === "win32" ? (["git", id] as const) : [id];
  const result: AppProgramInfo = { id, state: "ready" };
  for (const name of needed) {
    if (await source.copies.ready(name)) continue;
    if (name === "git") result.needsGitBash = true;
    if (!source.copies.file(name)) return { ...result, state: "manual" };
    result.state = "download";
  }
  return result;
}

/** Empty list: read only. After each explicit install, report only what is actually usable. */
export async function appPrograms(install: string[], source = localPrograms()): Promise<AppProgramInfo[]> {
  const available: AppProgram[] = ["tools", "browser", "claude", "codex"];
  if (source.platform === "linux") available.push("desktop");
  for (const id of CLI_NAMES) if (!available.includes(id)) available.push(id);
  const ids = available.filter((id) => !install.length || install.includes(id));
  if (install.length && ids.length !== install.length) throw new Error("Unknown program");
  source.refresh();
  const read = () => Promise.all(ids.map((id) => check(source, id)));
  const before = await read();
  if (!install.length) return before;
  const missing = before.find((p) => p.id === "tools")?.missing ?? [];
  const desktop = before.some((p) => p.id === "desktop" && p.state === "apt");
  const commands = packageCommands(source.manager, missing, desktop);
  for (const command of commands) await source.run(command);
  if (commands.length) source.refresh();
  for (const { id, state } of before) {
    if (state !== "download") continue;
    if (id === "browser") await source.chrome.ensure(true);
    if (cli(id)) {
      if (id === "claude" && source.platform === "win32" && !(await source.copies.ready("git")))
        await source.copies.ensure("git", true);
      if (!(await source.copies.ready(id))) await source.copies.ensure(id, true);
    }
  }
  return read();
}
