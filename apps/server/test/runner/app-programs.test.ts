import { expect, test } from "bun:test";
import type { PinCli } from "@agenteschat/providers/cli-pins";
import { DESKTOP_APT_PACKAGES } from "@agenteschat/setup/src/programs";
import { appPrograms, packageCommands, packageManager } from "../../runner/app-programs";

type Sources = NonNullable<Parameters<typeof appPrograms>[1]>;
type Command = Parameters<Sources["run"]>[0];

function computer(platform: NodeJS.Platform = "linux") {
  const packages: Command[] = [];
  const downloads: string[] = [];
  const clis = new Set<PinCli>();
  const commands = new Set<string>();
  const ready = { desktop: false, browser: false };
  let refreshes = 0;
  const source: Sources = {
    platform,
    hasApt: false,
    manager: packageManager(platform, () => true, "C:\\Users\\test\\AppData\\Local"),
    command: async (id) => commands.has(id),
    desktop: () => ready.desktop,
    desktopSupported: true,
    browser: () => (ready.browser ? "ready" : "missing"),
    copies: {
      file: (name) => (platform === "win32" && name === "devin" ? null : `/build/${name}`),
      ready: async (name) => clis.has(name),
      ensure: async (name) => {
        downloads.push(name);
        clis.add(name);
      },
    },
    chrome: {
      possible: true,
      ensure: async () => {
        downloads.push("browser");
        ready.browser = true;
        return "/build/chrome";
      },
    },
    run: async (invocation) => {
      packages.push(invocation);
    },
    refresh: () => {
      refreshes++;
    },
  };
  return { source, packages, downloads, commands, clis, ready, refreshes: () => refreshes };
}

test("checking even before pairing changes nothing and only lists programs actually missing", async () => {
  const pc = computer();
  pc.clis.add("claude");
  pc.commands.add("git").add("node");
  pc.ready.browser = true;
  const rows = await appPrograms([], pc.source);
  expect(rows.slice(0, 5)).toEqual([
    { id: "tools", state: "apt", missing: ["rg", "python3"] },
    { id: "browser", state: "ready" },
    { id: "claude", state: "ready" },
    { id: "codex", state: "download" },
    { id: "desktop", state: "apt" },
  ]);
  expect(pc.refreshes()).toBe(1);
  expect(pc.packages).toEqual([]);
  expect(pc.downloads).toEqual([]);
});

test("one APT prompt includes TigerVNC and XFCE but skips existing tools, and a partial install stays partial", async () => {
  const pc = computer();
  pc.commands.add("git").add("node");
  pc.source.run = async (invocation) => {
    pc.packages.push(invocation);
    pc.commands.add("rg");
    pc.ready.desktop = true;
  };
  expect(await appPrograms(["tools", "desktop"], pc.source)).toEqual([
    { id: "tools", state: "apt", missing: ["python3"] },
    { id: "desktop", state: "ready" },
  ]);
  expect(pc.refreshes()).toBe(2);
  expect(pc.packages).toEqual([
    {
      file: "/usr/bin/pkexec",
      args: [
        "/usr/bin/apt-get",
        "install",
        "--no-install-recommends",
        "--no-remove",
        "--no-upgrade",
        "-y",
        "ripgrep",
        "python3",
        ...DESKTOP_APT_PACKAGES,
      ],
    },
  ]);
  expect(pc.packages[0]?.args).toContain("tigervnc-standalone-server");
  expect(pc.packages[0]?.args).toContain("xfce4-session");
  expect(pc.downloads).toEqual([]);
  await appPrograms(["tools"], pc.source);
  expect(pc.packages[1]?.args.slice(6)).toEqual(["python3"]);
  pc.commands.add("python3");
  expect(await appPrograms(["tools", "desktop"], pc.source)).toEqual([
    { id: "tools", state: "ready", missing: [] },
    { id: "desktop", state: "ready" },
  ]);
  expect(pc.packages).toHaveLength(2);
});

test("a missing package manager, unsupported desktop or broken system Chrome needs attention, never a false success", async () => {
  const pc = computer();
  pc.source.manager = null;
  pc.source.browser = () => "broken";
  expect((await appPrograms(["tools", "desktop", "browser"], pc.source)).map((row) => row.state)).toEqual([
    "manual",
    "manual",
    "manual",
  ]);
  pc.source.manager = packageManager("linux", () => true);
  pc.source.desktopSupported = false;
  expect(await appPrograms(["desktop"], pc.source)).toEqual([{ id: "desktop", state: "manual" }]);
  expect(pc.packages).toEqual([]);
  expect(pc.downloads).toEqual([]);
  // A declined authorization looks just like an unchanged computer.
  pc.source.desktopSupported = true;
  expect(await appPrograms(["desktop"], pc.source)).toEqual([{ id: "desktop", state: "apt" }]);
});

test("when Linux has apt but no graphical authorization the command to copy names only the missing group", async () => {
  const pc = computer();
  pc.source.manager = null;
  pc.source.hasApt = true;
  pc.commands.add("git").add("node").add("python3");
  const [tools, desktop] = await appPrograms(["tools", "desktop"], pc.source);
  expect(tools?.aptCommand).toBe("sudo apt-get install --no-install-recommends --no-remove --no-upgrade ripgrep");
  expect(desktop?.aptCommand).toContain("tigervnc-standalone-server");
  expect(desktop?.aptCommand).not.toContain("ripgrep");
  expect(pc.packages).toHaveLength(0);
});

test("a missing or failed build is never called ready, even after the installer returns", async () => {
  const pc = computer("darwin");
  pc.source.chrome.ensure = async () => null;
  pc.source.copies.ensure = async () => {};
  expect(await appPrograms(["browser", "claude"], pc.source)).toEqual([
    { id: "browser", state: "download" },
    { id: "claude", state: "download" },
  ]);
  const win = computer("win32");
  expect(await appPrograms(["devin"], win.source)).toEqual([{ id: "devin", state: "manual" }]);
  expect(win.downloads).toHaveLength(0);
});

test("the browser and each coding program install independently and an existing copy survives a repeat", async () => {
  const pc = computer("darwin");
  expect((await appPrograms([], pc.source)).some((row) => row.id === "desktop")).toBe(false);
  for (const id of ["codex", "browser", "cursor", "claude", "codex", "browser"] as const)
    expect(await appPrograms([id], pc.source)).toEqual([{ id, state: "ready" }]);
  expect(pc.downloads).toEqual(["codex", "browser", "cursor", "claude"]);
  expect(pc.packages).toEqual([]);
});

test("on Windows Codex needs no Git, and Claude uses an existing Bash or the app's MinGit", async () => {
  const pc = computer("win32");
  await appPrograms(["codex"], pc.source);
  expect(pc.downloads).toEqual(["codex"]);
  await appPrograms(["claude"], pc.source);
  expect(pc.downloads).toEqual(["codex", "git", "claude"]);
  pc.clis.delete("claude");
  await appPrograms(["claude"], pc.source);
  expect(pc.downloads.slice(3)).toEqual(["claude"]);
  pc.clis.delete("git");
  expect((await appPrograms([], pc.source)).find(({ id }) => id === "claude")).toEqual({
    id: "claude",
    state: "download",
    needsGitBash: true,
  });
  await appPrograms(["claude"], pc.source);
  expect(pc.downloads.slice(4)).toEqual(["git"]);
  expect(pc.packages).toEqual([]);
});

test("the app uses fixed paths and package names, with no executable or switches from the window", async () => {
  expect(packageManager("linux", (file) => file === "/usr/bin/apt-get")).toBeNull();
  expect(packageManager("win32", () => true, "relative")).toBeNull();
  expect(packageManager("darwin", (file) => file === "/tmp/brew")).toBeNull();
  const intel = packageManager("darwin", (file) => file === "/usr/local/bin/brew");
  expect(packageCommands(intel, ["git", "rg", "python3", "node"], false)).toEqual([
    { file: "/usr/local/bin/brew", args: ["install", "git", "ripgrep", "python", "node"] },
  ]);
  const pc = computer("win32");
  await appPrograms(["tools"], pc.source);
  expect(pc.packages.map((command) => command.args[3])).toEqual([
    "Git.Git",
    "BurntSushi.ripgrep.MSVC",
    "Python.Python.3.13",
    "OpenJS.NodeJS.LTS",
  ]);
  for (const command of pc.packages) {
    expect(command.file).toBe("C:\\Users\\test\\AppData\\Local\\Microsoft\\WindowsApps\\winget.exe");
    expect(command.args).toContain("--exact");
    expect(command.args).toContain("--no-upgrade");
  }
  for (const id of ["claude; ls", "../git", "--command", "desktop", "git", "tools"])
    await expect(appPrograms(["tools", id], pc.source)).rejects.toThrow("Unknown program");
  expect(pc.packages).toHaveLength(4);
  expect(pc.downloads).toEqual([]);
});
