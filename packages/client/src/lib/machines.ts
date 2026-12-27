import { DATA_OTHER, DATA_SERIES } from "@agenteschat/tokens/data";
import type { TFunction } from "i18next";
import type {
  AccountLoginFailure,
  AccountLoginStatus,
  CliInstall,
  DeviceLocation,
  DiskParts,
  InstallableCli,
  Machine,
  MachineAccess,
  MachineAccount,
  MachineAccountKind,
  MachineFolderGrant,
  MachinePause,
  MachineTool,
  MachineToolName,
} from "../api/types";
import { maintenanceShort } from "./computer-maintenance";
import { errorCode, errorText, sendWaits } from "./errors";
import { formatBytes } from "./files";
import { clockAt, firstName } from "./format";

/**
 * Connected computers (ADR 0025, ADR 0036): the device code, the commands the
 * site shows, and what a machine allows. Platform-neutral (web and phone).
 */

/** The alphabet of device codes (no 0/O, 1/I/L). */
const CODE_RE = /[^ABCDEFGHJKMNPQRSTUVWXYZ23456789]/g;

/** "k7q·4zp", "K7Q-4ZP " → "K7Q4ZP" (what the API takes). */
export const normalizeUserCode = (raw: string) => raw.toUpperCase().replace(CODE_RE, "").slice(0, 12);

/** "K7Q4ZP" → "K7Q·4ZP", shown on both sides only to compare. */
export function formatUserCode(raw: string): string {
  const code = normalizeUserCode(raw);
  if (code.length < 4) return code;
  const half = Math.ceil(code.length / 2);
  return `${code.slice(0, half)}·${code.slice(half)}`;
}

/** "Curitiba, PR, Brasil" from the server's best-effort location; null when there is nothing to say. */
export function locationText(loc: DeviceLocation | null | undefined): string | null {
  if (!loc) return null;
  if (typeof loc === "string") return loc.trim() || null;
  const parts = [loc.city, loc.region, loc.country].map((p) => (typeof p === "string" ? p.trim() : "")).filter(Boolean);
  return parts.length ? parts.join(", ") : null;
}

/** Quotes a path for a POSIX shell only when it needs it. */
export function shellQuote(value: string): string {
  return /^[\w@%+=:,./~-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * Connects a computer installed from the Terminal to this server again: it prints a code to confirm in the browser, and
 * a computer that left for another workspace comes back as the computer it was.
 */
export const pairCommand = (origin: string) => `agentes-runner pair --server ${origin.replace(/\/+$/, "")}`;

/** The terminal installer (servers, Linux): no code; it prints one to confirm in the browser. */
export const installCommand = (origin: string) =>
  `curl -fsSL ${origin.replace(/\/+$/, "")}/api/machines/install.sh | sh`;

/** Granting happens on the machine: the fallback command for people without the app. */
export const allowFolderCommand = (path: string, handle?: string) =>
  `agentes-runner folders allow ${shellQuote(path)}${handle ? ` --agent ${handle}` : ""}`;

/**
 * Why a computer can't run its agent browser or desktop use yet, in the person's words (`machines.reasons.<code>`).
 * A runner from before reason codes says it in its own English: with `install`, the code its reason means when it
 * carries a command to run (the command shows in its own block, `commandInReason`), else its English.
 */
export function machineReasonText(
  t: TFunction,
  info: { reason: string | null; code?: string | null } | null | undefined,
  install?: string,
): string | null {
  const code = info?.code ?? (install && commandInReason(info?.reason) ? install : null);
  if (!code) return info?.reason ?? null;
  const tt = t as unknown as (key: string, options: { defaultValue: string }) => string;
  return tt(`machines.reasons.${code}`, { defaultValue: info?.reason ?? "" }) || (info?.reason ?? null);
}

/** The first command in a runner's own words ("…run `agentes-runner browser install --with-deps`"), to copy. */
export function commandInReason(reason: string | null | undefined): string | null {
  const m = reason ? /`([^`]+)`/.exec(reason) : null;
  return m?.[1] ?? null;
}

/**
 * What a Linux computer still lacks for each agent's own screen, with the code its words go by: the desktops first,
 * since until they run nothing desktop use lacks (each agent its own user, say) is the next step; null when nothing.
 */
export function screensLack(m: Pick<Machine, "desktop" | "desktopUse">) {
  if (m.desktop?.available === false) return { info: m.desktop, install: "desktop_install" };
  if (m.desktopUse?.available === false) return { info: m.desktopUse, install: "desktop_use_install" };
  return null;
}

/** The computer's runner installs the desktops' packages by itself right now: its page says so until they run. */
export const desktopsInstalling = (m: Pick<Machine, "desktop">) => m.desktop?.code === "desktop_installing";

/**
 * Turns a tool on at the computer (`desktop`: the agents' screens): its runner's settings, which are root's in system
 * mode (ADR 0057).
 */
export const toolOnCommand = (m: Pick<Machine, "mode">, tool: keyof MachineAccess["tools"]) =>
  `${m.mode === "system" ? "sudo " : ""}agentes-runner tools enable ${tool}`;

/** A Mac or a PC: folders and tools are allowed in the agentes.chat app there. Any other may be a server without it. */
export const allowsInApp = (os: string | null | undefined) => os === "darwin" || os === "windows";

/** The switch of the program a brain runs on its computer: Claude Code's is "claude". */
export const brainTool = (kind: MachineAccountKind): MachineToolName => (kind === "claude_code" ? "claude" : kind);

/**
 * What one click does where a tool is off on `m`, for the person `meId`: `allow` turns it on there (they paired it),
 * `ask` sends whoever paired it the same button, `outdated` means its app must update first; null where nobody can
 * from here (the workspace's own computer, or one with nobody behind it).
 */
export type ToolOneClick =
  | { kind: "allow" }
  | { kind: "ask"; ownerId: string; ownerName: string }
  | { kind: "outdated" };
export function toolOneClick(
  m: Pick<Machine, "kind" | "pairedBy" | "accessAllow"> | null | undefined,
  meId: string | null | undefined,
): ToolOneClick | null {
  if (!m || m.kind === "managed" || !m.pairedBy) return null;
  if (m.pairedBy.id === meId) return m.accessAllow ? { kind: "allow" } : { kind: "outdated" };
  return { kind: "ask", ownerId: m.pairedBy.id, ownerName: m.pairedBy.name };
}

/** How often a screen asks where an install of a coding CLI stands while it runs. */
export const CLI_INSTALL_POLL_MS = 1500;

/** `Machine.cliErrors`' word for Claude Code on Windows without Git for Windows (mirror of `CLI_GIT_MISSING`). */
export const CLI_GIT_MISSING = "git_missing";

/** `Machine.cliErrors`' word for a CLI only in root's own `~/.local/bin` in system mode (mirror of `CLI_HOME_ONLY`). */
export const CLI_HOME_ONLY = "home_only";

/**
 * Each vendor's own installer, for the CLIs the apps don't install; each puts its command in `~/.local/bin`. `windows`:
 * its PowerShell installer, started through `powershell` so the line runs in cmd too (xAI's puts `grok.exe` in
 * `%USERPROFILE%\.grok\bin`).
 */
const CLI_INSTALLERS: Record<string, { script: string; bin: string; opt: string; flags: string; windows?: string }> = {
  antigravity: {
    script: "curl -fsSL https://antigravity.google/cli/install.sh | bash",
    bin: "agy",
    opt: "/opt/agy",
    flags: " -s -- --skip-path",
  },
  grok: {
    script: "curl -fsSL https://x.ai/cli/install.sh | bash",
    bin: "grok",
    opt: "/opt/grok",
    flags: "",
    windows: 'powershell -ExecutionPolicy Bypass -Command "irm https://x.ai/cli/install.ps1 | iex"',
  },
  cursor: { script: "curl https://cursor.com/install -fsS | bash", bin: "agent", opt: "/opt/cursor", flags: "" },
  devin: { script: "curl -fsSL https://cli.devin.ai/install.sh | bash", bin: "devin", opt: "/opt/devin", flags: "" },
};

/**
 * The terminal line that installs `kind`'s CLI on a computer someone connected, where the apps don't install it. In
 * system mode every agent's user must run it, so it goes under `/opt` with a link in `/usr/local/bin`
 * (SELF_HOSTING.md). Null: no such line (Windows but Grok Build, the workspace's own computer, Claude Code and Codex,
 * OpenCode).
 */
export function cliInstallCommand(kind: string, m: Pick<Machine, "kind" | "os" | "mode">): string | null {
  const it = CLI_INSTALLERS[kind];
  if (!it || m.kind === "managed") return null;
  if (m.os === "windows") return it.windows ?? null;
  if (m.os !== "linux" && m.os !== "darwin") return null;
  if (m.mode !== "system") return it.script;
  return `sudo env HOME=${it.opt} sh -c '${it.script}${it.flags}' && sudo chmod -R a+rX ${it.opt} && sudo ln -sf ${it.opt}/.local/bin/${it.bin} /usr/local/bin/${it.bin}`;
}

/**
 * What a card says where `kind`'s CLI is missing on `m` and the apps can't install it: the cause and the line to run
 * there (`cliInstallCommand`). Too old for agentes.chat (`cli_outdated`): the same line, which installs the newest.
 * Null where there is no such line, or the CLI is there and fails on its own.
 */
export function cliCommandWayOut(
  t: TFunction,
  kind: MachineAccountKind,
  m: Pick<Machine, "kind" | "os" | "mode" | "cliErrors">,
  reason: "not_installed" | "cant_start" | "cli_outdated",
  computer: string,
): { text: string; command: string } | null {
  const command = cliInstallCommand(kind, m);
  const homeOnly = m.cliErrors?.[kind] === CLI_HOME_ONLY;
  if (!command || (reason === "cant_start" && !homeOnly)) return null;
  const words = { program: t(`brain.card.${kind}`), computer };
  if (reason === "cli_outdated") {
    const outdated = t("brain.reasons.cli_outdated", words);
    return { text: t("common.joinSentences", { a: outdated, b: t("connectAi.cli.runThis") }), command };
  }
  const text = homeOnly
    ? t("connectAi.cli.homeOnly", words)
    : m.mode === "system"
      ? t("connectAi.cli.missingSystem", words)
      : t("common.joinSentences", { a: t("connectAi.cli.missing", words), b: t("connectAi.cli.runThis") });
  return { text, command };
}

/**
 * What holds Codex's commands on a Windows computer, when that says something (`Machine.codexSandbox`): Codex's own
 * sandbox where MXC is missing (writes held, the internet only partly blocked), or nothing at all. Null with MXC, on
 * another system, or while unknown.
 */
export function codexSandboxNote(t: TFunction, m: Pick<Machine, "name" | "codexSandbox">): string | null {
  if (m.codexSandbox === "unelevated") return t("brain.sandboxPartial");
  if (m.codexSandbox === "none")
    return t("brain.reasons.windows_sandbox", { computer: m.name, program: t("brain.card.codex") });
  return null;
}

/** Where Git for Windows is downloaded, which Claude Code needs on Windows. */
export const GIT_FOR_WINDOWS_URL = "https://git-scm.com/downloads/win";

/** The coding CLI a brain runs, when the computer installs it from the apps (`INSTALLABLE_CLIS`); null otherwise. */
export const installableCli = (kind: string): InstallableCli | null =>
  kind === "claude_code" || kind === "claude" ? "claude" : kind === "codex" ? "codex" : null;

/** Why an install of a coding CLI failed, in words, with the installer's own line; null when it didn't fail. */
export function cliInstallFailure(
  t: TFunction,
  install: CliInstall | null | undefined,
  words: { program: string; computer: string },
): string | null {
  if (install?.state !== "failed") return null;
  if (install.cause === "git_missing") return t("connectAi.cli.gitMissing", words);
  if (install.cause === "still_missing") return t("connectAi.cli.stillMissing", words);
  return t("connectAi.cli.failed", { computer: words.computer, message: install.message ?? "" });
}

/**
 * What one click does where a coding CLI isn't on `m`, for the person `meId`, as `toolOneClick` for a switch: `allow`
 * installs it there (they paired it), `ask` sends whoever paired it the same button, `outdated` means its app must
 * update first. Null where nobody installs from here (the workspace's own computer installs its own, or nobody is
 * behind it), and `allow` only where an installer exists there: never Codex on Windows, nor a computer whose agents
 * are users of their own unless its runner installs its own copy for all of them (`cliFetchable`).
 */
export function cliOneClick(
  m: Pick<Machine, "kind" | "pairedBy" | "cliInstall" | "os" | "mode" | "cliFetchable"> | null | undefined,
  meId: string | null | undefined,
  cli: InstallableCli,
): ToolOneClick | null {
  if (!m || m.kind === "managed" || !m.pairedBy) return null;
  if (m.mode === "system" ? !m.cliFetchable?.includes(cli) : cli === "codex" && m.os === "windows") return null;
  if (m.pairedBy.id !== meId) return { kind: "ask", ownerId: m.pairedBy.id, ownerName: m.pairedBy.name };
  return m.cliInstall ? { kind: "allow" } : { kind: "outdated" };
}

/**
 * "Prefiro no Terminal" under the one-click button: the same switches as a command, for the person who turns them on
 * themselves on a computer that may have no app (a server). Null where the button is all there is.
 */
export function oneClickTerminal(
  m: Pick<Machine, "mode" | "os">,
  oneClick: ToolOneClick | null,
  tools: readonly (keyof MachineAccess["tools"])[],
) {
  if (oneClick?.kind !== "allow" || allowsInApp(m.os) || tools.length === 0) return null;
  return tools.map((tool) => toolOnCommand(m, tool)).join(" && ");
}

/** The tool off behind a refused "Fazer login" (`browser_profile.tool_off`), with what this person can do about it. */
export interface ProfileToolOff {
  machineId: string;
  machineName: string;
  tool: MachineTool;
  oneClick: ToolOneClick | null;
}
export function profileToolOff(err: unknown): ProfileToolOff | null {
  const e = err as { code?: unknown; params?: Record<string, unknown> } | null;
  if (e?.code !== "browser_profile.tool_off" || !e.params) return null;
  const p = e.params;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  if (!str(p.machineId)) return null;
  const ownerId = str(p.ownerId);
  return {
    machineId: str(p.machineId),
    machineName: str(p.machineName),
    tool: (str(p.tool) || "browser") as MachineTool,
    oneClick:
      p.mayAllow === true
        ? { kind: "allow" }
        : p.outdated === true
          ? { kind: "outdated" }
          : ownerId
            ? { kind: "ask", ownerId, ownerName: str(p.ownerName) }
            : null,
  };
}

/** "Fazer login" refused for another cause (`browser_profile.unavailable`), on which computer. */
export function profileUnavailable(err: unknown): { machineName: string } | null {
  const e = err as { code?: unknown; params?: Record<string, unknown> } | null;
  if (e?.code !== "browser_profile.unavailable") return null;
  return { machineName: typeof e.params?.machineName === "string" ? e.params.machineName : "" };
}

/** A tool in a sentence: "o navegador", "os comandos", "o Claude Code". */
export const toolWords = (t: TFunction, tool: MachineTool) => t(`machines.oneClick.tools.${tool}`);

/** The runner said the browser is off there (every runner version words it so). */
export const browserOffMessage = (message: string | null | undefined) =>
  /\bbrowser is turned off\b/i.test(message ?? "");

/** The runner's own timeout: the browser took no command in time ("The browser didn't answer within 15 s"). */
export const browserNoAnswerMessage = (message: string | null | undefined) =>
  /\bbrowser didn't answer\b/i.test(message ?? "");

/**
 * A refused "Fazer login" in one line: the browser off there (whose computer it is when not this person's), the
 * computer's own words for another cause, else the plain failure.
 */
export function profileRefusalLine(t: TFunction, err: unknown): string {
  const off = profileToolOff(err);
  if (off)
    return off.oneClick?.kind === "ask"
      ? t("browser.profiles.toolOffOther", { name: firstName(off.oneClick.ownerName) })
      : t("browser.profiles.toolOff");
  // The computer's own words are English: the person's language says what happened.
  const other = profileUnavailable(err);
  if (other) return t("browser.profiles.notOpened", { machine: other.machineName });
  if (errorCode(err) === "browser_profile.busy") return t("browser.profiles.busy");
  return errorText(t, err);
}

/** The last part of a path: "/Users/you/Projects/loja-v5" → "loja-v5". */
export function folderName(path: string): string {
  const parts = path.replace(/[\\/]+$/, "").split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

export const MACHINE_TOOLS: MachineToolName[] = [
  "claude",
  "codex",
  "cursor",
  "opencode",
  "grok",
  "antigravity",
  "devin",
  "commands",
];

/** The folders of a machine an agent may use (beyond its own folder). */
export const foldersOfAgent = (access: MachineAccess | null | undefined, agentId: string): MachineFolderGrant[] =>
  (access?.folders ?? []).filter((f) => f.agents.includes(agentId));

/** Agents of the grant every agent on the computer has (`ALL_AGENTS` in the machine protocol). */
const ALL_AGENTS = "*";

/** The computer's shared folder (ADR 0115): its folder granted to every agent; null when its runner has none. */
export const sharedFolderOf = (access: MachineAccess | null | undefined): string | null =>
  access?.folders.find((f) => f.agents.includes(ALL_AGENTS))?.path ?? null;

/** The folders people allowed, without the shared folder (a row of its own that nobody removes). */
export const allowedFolders = (access: MachineAccess | null | undefined): MachineFolderGrant[] =>
  (access?.folders ?? []).filter((f) => !f.agents.includes(ALL_AGENTS));

/** The shared folder row's facts: its size (or not measured yet) and what is free on the disk. */
export function sharedFolderFacts(t: TFunction, locale: string, disk: Machine["disk"]): string {
  const gb = (n: number) => formatBytes(locale, n * 2 ** 30);
  return [
    disk?.sharedGb != null ? t("machines.shared.size", { size: gb(disk.sharedGb) }) : t("machines.shared.measuring"),
    ...(disk ? [t("machines.shared.free", { free: gb(disk.freeGb) })] : []),
  ].join(" · ");
}

/** The kinds a computer's disk splits into, in the bar's order; `other` is the rest of what is in use. */
export const COMPUTER_PARTS = ["projects", "apps", "agents", "caches", "system", "other"] as const;
export type ComputerPart = (typeof COMPUTER_PARTS)[number];

/** A disk this full is filling up: the server's own line for telling admins (`DISK_WARN_USE` in notification-producers.ts). */
export const COMPUTER_DISK_FULL = 0.85;
/** The server's second line (`DISK_LAST_USE`): almost nothing left, so a bigger disk is worth saying. */
export const COMPUTER_DISK_LAST = 0.95;

export interface ComputerStorage {
  sizeGb: number;
  usedGb: number;
  freeGb: number;
  full: boolean;
  /** What takes it, in the bar's order, each kind with its colors; none before the computer first measured it. */
  parts: { key: ComputerPart; gb: number; light: string; dark: string }[];
}

/** A computer's disk as Armazenamento shows it; null when its runner doesn't say how big the disk is. */
export function computerStorage(disk: Machine["disk"]): ComputerStorage | null {
  if (!disk) return null;
  const sizeGb = disk.sizeGb ?? (disk.use != null && disk.use < 1 ? disk.freeGb / (1 - disk.use) : null);
  if (!sizeGb) return null;
  const usedGb = Math.max(0, sizeGb - disk.freeGb);
  const known = disk.parts ?? null;
  const kinds = COMPUTER_PARTS.filter((k): k is keyof DiskParts => k !== "other");
  const otherGb = known ? usedGb - kinds.reduce((n, k) => n + known[k], 0) : 0;
  const parts = known
    ? COMPUTER_PARTS.map((key, i) => ({
        key,
        gb: key === "other" ? Math.max(0, otherGb) : known[key],
        ...(DATA_SERIES[i] ?? DATA_OTHER),
      })).filter((p) => p.gb >= 0.05)
    : [];
  return { sizeGb, usedGb, freeGb: disk.freeGb, full: usedGb / sizeGb >= COMPUTER_DISK_FULL, parts };
}

/** How many agents a computer's storage lists before "See all". */
export const DISK_AGENTS_INLINE = 5;

/**
 * What each agent keeps on a computer's disk (`Machine.disk.agents`), the largest first: only the agents in `agents`
 * (the reader's directory), so an agent removed since the measure, or one they don't see, isn't listed.
 */
export function agentsOnDisk<A extends { id: string }>(
  disk: Machine["disk"],
  agents: readonly A[],
): { agent: A; gb: number }[] {
  const by = disk?.agents;
  if (!by) return [];
  return agents
    .flatMap((agent) => {
      const gb = by[agent.id];
      return gb ? [{ agent, gb }] : [];
    })
    .sort((a, b) => b.gb - a.gb);
}

/** Paused now: `until` absent or still ahead. */
export function isPaused(m: Pick<Machine, "paused">, now = Date.now()): boolean {
  const p = m.paused;
  // The server sends `{ until }` while paused and null otherwise; `paused: false` means not paused too.
  if (!p || p.paused === false) return false;
  if (!p.until) return true;
  const end = Date.parse(p.until);
  return Number.isNaN(end) || end > now;
}

/** A pause's length, as the desktop's tray and the apps offer it. */
export type PauseChoice = "1h" | "tomorrow" | "manual";
export const PAUSE_CHOICES: readonly PauseChoice[] = ["1h", "tomorrow", "manual"];

/** `until` for a choice: an hour from now, tomorrow at 9:00 local time, or null (until resumed). */
export function pauseUntil(choice: PauseChoice, now: Date = new Date()): string | null {
  if (choice === "manual") return null;
  if (choice === "1h") return new Date(now.getTime() + 60 * 60 * 1000).toISOString();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9, 0, 0, 0).toISOString();
}

const PAUSE_KEYS = {
  "1h": "machines.remotePause.oneHour",
  tomorrow: "machines.remotePause.tomorrow",
  manual: "machines.remotePause.manual",
} as const;

/** "For 1 hour", "Until tomorrow at 9 AM", "Until I resume". */
export const pauseChoiceText = (t: TFunction, choice: PauseChoice) => t(PAUSE_KEYS[choice]);

/** "Paused by you." when someone paused it from the apps; null when it was paused on the computer. */
export function pausedByText(
  t: TFunction,
  locale: string,
  pause: MachinePause | null | undefined,
  meId: string,
  now = new Date(),
): string | null {
  const by = pause?.by;
  if (!by) return null;
  const time = pause.until ? clockAt(locale, pause.until, now) : null;
  if (by.id === meId) return time ? t("machines.remotePause.byYouUntil", { time }) : t("machines.remotePause.byYou");
  return time
    ? t("machines.remotePause.byNameUntil", { name: by.name, time })
    : t("machines.remotePause.byName", { name: by.name });
}

/** The download link as given, or on `origin` when the server sends a path. */
export const downloadHref = (url: string, origin = "") => (/^https?:\/\//.test(url) ? url : `${origin}${url}`);

/** The systems the desktop app runs on (`window.__agentesDesktop.platform` on the site, `{{device}}` in the copy). */
export type Platform = "mac" | "windows" | "linux";

/** From a user agent: WKWebView or a Mac's browser, WebView2 or a Windows browser, and everything else as Linux. */
export function platformOf(userAgent: string): Platform {
  if (/Windows/i.test(userAgent)) return "windows";
  if (/Macintosh|Mac OS X/i.test(userAgent)) return "mac";
  return "linux";
}

/**
 * A device's system from its user agent, as `osName` says it: `darwin`, `windows`, `linux`, or `iOS` and `Android`
 * named as they are; null when it names none.
 */
export function systemOfUserAgent(userAgent: string): string | null {
  if (/iPhone|iPad|iPod/i.test(userAgent)) return "iOS";
  if (/Android/i.test(userAgent)) return "Android";
  if (/Windows/i.test(userAgent)) return "windows";
  if (/Macintosh|Mac OS X/i.test(userAgent)) return "darwin";
  if (/Linux|X11|CrOS/i.test(userAgent)) return "linux";
  return null;
}

/** A phone or a tablet, from its browser's user agent: the app is for computers. */
export const isHandheld = (userAgent: string) => /Android|iPhone|iPad|iPod/i.test(userAgent);

/** A desktop build, as `/api/desktop/latest` asks for it. */
export interface DesktopBuild {
  target: "darwin" | "windows" | "linux";
  arch: "aarch64" | "x86_64";
}

/**
 * The app's build for the computer a browser runs on: one build for both Mac chips; x64 or ARM64 on Windows and
 * Linux. A Windows browser says x64 even on ARM (Windows runs x64 apps there, emulated), unless `cpu` (the browser's
 * own `userAgentData` architecture, `desktopCpu`) says "arm". Null where none fits: a phone or a tablet, or a Linux
 * on another chip.
 */
export function desktopTargetOf(userAgent: string, cpu?: string | null): DesktopBuild | null {
  const platform = platformOf(userAgent);
  if (isHandheld(userAgent)) return null;
  if (platform === "mac") return { target: "darwin", arch: "aarch64" };
  const arm = cpu === "arm" || /\b(aarch64|arm64)\b/i.test(userAgent);
  if (platform === "linux" && !arm && !/x86_64|x64|amd64/i.test(userAgent)) return null;
  return { target: platform, arch: arm ? "aarch64" : "x86_64" };
}

/**
 * The computer's architecture as a Chromium browser reports it (`navigator.userAgentData`, "arm" or "x86"): the one
 * way to tell a Windows on ARM. Null where the browser doesn't say (Safari, Firefox).
 */
export async function desktopCpu(): Promise<string | null> {
  const data = (
    globalThis.navigator as
      | { userAgentData?: { getHighEntropyValues?(hints: string[]): Promise<{ architecture?: string }> } }
      | undefined
  )?.userAgentData;
  if (!data?.getHighEntropyValues) return null;
  try {
    return (await data.getHighEntropyValues(["architecture"])).architecture ?? null;
  } catch {
    return null;
  }
}

/** Which portrait a computer gets; same names as `ComputerKind` in @agenteschat/ui. */
export type ComputerKind = "mac" | "windows" | "linux";
export type ComputerState = "online" | "paused" | "offline";

/** A machine's `os` → its portrait: Macs, Windows PCs, and everything else drawn as a Linux server. */
export function computerKind(os: string | null | undefined): ComputerKind {
  const v = (os ?? "").toLowerCase();
  if (v === "darwin" || v === "macos" || v === "mac") return "mac";
  if (v === "windows" || v === "win32") return "windows";
  return "linux";
}

/** What a computer looks like; same names as `ComputerShape` in @agenteschat/ui. */
export type ComputerShape = ComputerKind | "macMini" | "macStudio" | "imac" | "windowsLaptop" | "linuxLaptop";

/**
 * A computer's portrait and icon, from its system, model and kind of box: a Mac mini, Studio (or Pro) and iMac by
 * their model, a PC laptop by its kind of box. A MacBook, a Windows monitor or a Linux tower when nothing says more.
 */
export function computerShape(
  m: { os?: string | null; model?: string | null; formFactor?: string | null } | null | undefined,
): ComputerShape {
  const kind = computerKind(m?.os);
  const model = (m?.model ?? "").toLowerCase();
  if (kind === "mac") {
    if (model.includes("mac mini")) return "macMini";
    if (model.includes("mac studio") || model.includes("mac pro")) return "macStudio";
    if (model.includes("imac")) return "imac";
    return m?.formFactor === "desktop" ? "macMini" : "mac";
  }
  if (m?.formFactor !== "laptop") return kind;
  return kind === "windows" ? "windowsLaptop" : "linuxLaptop";
}

/**
 * Who may turn a tool off or take a folder away here: an admin or whoever connected it, never on the
 * workspace's own computer, where nobody in the workspace could turn them back on (ADR 0056 §10).
 */
export const canReduceAccess = (m: Pick<Machine, "canManage" | "kind">) => m.canManage && m.kind !== "managed";

/**
 * Paused wins over online (a paused machine is still connected); otherwise online or offline. Away for what we do to
 * it, or reconnecting (`maintenance`), it is drawn dimmed, never dark: it comes back by itself.
 */
export function computerState(
  m: Pick<Machine, "online" | "paused"> & { maintenance?: Machine["maintenance"] },
  now = Date.now(),
): ComputerState {
  if (isPaused(m, now)) return "paused";
  if (!m.online && m.maintenance?.away) return "paused";
  return m.online ? "online" : "offline";
}

/**
 * Away for what we do to it, or just gone (`maintenance.away`): a person's request to it waits on the server for it to
 * come back, so the app says it is updating instead of failing.
 */
export const comingBack = (m: Pick<Machine, "online" | "maintenance"> | undefined) =>
  m !== undefined && !m.online && m.maintenance?.away === true;

/** A computer's state in words ("online", "Reconnecting", "Restarting"): away for maintenance, never "paused". */
export function computerStateText(
  t: TFunction,
  m: Pick<Machine, "online" | "paused"> & { maintenance?: Machine["maintenance"] },
) {
  if (!m.online && m.maintenance?.away && !isPaused(m)) return maintenanceShort(t, m.maintenance);
  return (t as unknown as (key: string) => string)(`computers.agents.state.${computerState(m)}`);
}

/**
 * Which `machines.host.*` line says what the server's own computer is: one
 * user per agent on Linux (the runner's system mode there), the installer's
 * own user on a Mac, neither said until it first connects.
 */
export function hostDescKey(os: string): "descUsers" | "descShared" | "desc" {
  if (os === "linux") return "descUsers";
  return os === "darwin" ? "descShared" : "desc";
}

/** What a computer is called on screen: its name, or `hostLabel` for the server's own until its runner names it. */
export const machineTitle = (m: Pick<Machine, "name" | "kind">, hostLabel: string) =>
  m.name || (m.kind === "host" ? hostLabel : "");

/**
 * Whether a line about where something runs names the computer (`GET …/machines`, every member's list): only
 * where the workspace has more than one. The Cloud's own computer, or a server's only one, tells nothing.
 */
export const namesComputers = (machines: readonly unknown[] | null | undefined) => (machines?.length ?? 0) > 1;

/**
 * A code pasted for a Claude sign-in is this sign-in's when it ends with `#<state>` of its link (what
 * Claude's page shows). Only then does a paste go to the computer without a tap: anything else from the
 * clipboard (a password) waits for the person.
 */
export function isSignInCode(text: string, signInUrl: string): boolean {
  let state: string | null = null;
  try {
    state = new URL(signInUrl).searchParams.get("state");
  } catch {
    return false;
  }
  const code = text.trim();
  return Boolean(state) && code.length > (state?.length ?? 0) + 1 && code.endsWith(`#${state}`) && !/\s/.test(code);
}

/**
 * A paste that is only digits: the verification code Claude shows when its email link opens in another browser, meant
 * for Claude's own sign-in page. Claude Code's login refuses it the same way (`^\d{4,10}$` once spaces and dashes go),
 * so it is never sent.
 */
export const isEmailVerificationCode = (text: string) => /^\d{4,10}$/.test(text.replace(/[\s-]/g, ""));

/**
 * A Claude sign-in whose page opened this long ago with no code back is most likely stuck at the verification code of
 * an email link opened in another browser.
 */
export const SIGN_IN_STALL_MS = 3 * 60_000;

/**
 * A pasted address that carries no sign-in code (no `code` in its query): Google's page shows the code and takes it
 * out of its own address, so that address signs nobody in. Said before sending, never sent.
 */
export function isUrlWithoutCode(text: string): boolean {
  const value = text.trim();
  if (!/^https?:\/\//i.test(value)) return false;
  try {
    return !new URL(value).searchParams.get("code");
  } catch {
    return true;
  }
}

/** The failures with a sentence of their own (`agentPage.work.brain.add.why.<code>`). */
const WORDED_LOGIN_FAILURES = [
  "not_installed",
  "no_tty",
  "network",
  "bad_code",
  "cli_exit",
  "not_signed_in_after_login",
  "status_unknown",
  "no_token",
  "not_kept",
  "sandbox",
] as const satisfies readonly AccountLoginFailure[];

/**
 * How a sign-in that ended on the computer is said (`AccountLoginStatus.code`): its sentence's key, and whether the
 * CLI's own words (`message`) go under it. `key` null: no line at all (the person canceled, the flow starts over). A
 * code this app doesn't know, or none (an older runner): the plain line.
 */
export function loginFailureLine(code: string | null | undefined) {
  if (code === "canceled") return { key: null, detail: false };
  if (code === "timeout") return { key: "agentPage.work.brain.add.expired" as const, detail: false };
  const worded = WORDED_LOGIN_FAILURES.find((c) => c === code);
  return {
    key: worded ? (`agentPage.work.brain.add.why.${worded}` as const) : ("agentPage.work.brain.add.failed" as const),
    detail: worded === "cli_exit" || worded === "not_signed_in_after_login" || worded === "sandbox",
  };
}

/** What starts a sign-in on the computer (`beginAccountLogin`'s options). */
export interface AccountLoginInput {
  accountId?: string;
  email?: string;
  provider?: string;
}

/**
 * Starts a sign-in on the computer: again to `again` (signed out), or a coding plan's key account (`provider`). Claude
 * takes `hint`, the email of the account it should be, as its CLI's login hint: the account's own when it signs in
 * again, never asked of the person. A hint the server refuses only steered Claude's page, so it starts without one.
 */
export async function beginLogin<T>(
  begin: (input: AccountLoginInput) => Promise<T>,
  kind: MachineAccountKind,
  { again, provider, hint }: { again?: string | undefined; provider?: string | undefined; hint?: string | null },
): Promise<T> {
  const input: AccountLoginInput = { ...(again ? { accountId: again } : {}), ...(provider ? { provider } : {}) };
  if (kind !== "claude_code" || provider || !hint) return begin(input);
  try {
    return await begin({ ...input, email: hint });
  } catch (error) {
    if (errorCode(error) !== "account.invalid_email") throw error;
    return begin(input);
  }
}

/**
 * The account a sign-in came back as when its person already has it on that computer (the new sign-in is removed
 * there): theirs to think with instead, while it is signed in and no agent thinks with it, or it thinks for all of
 * their agents there (`shared`).
 */
export function freeDuplicate(status: AccountLoginStatus | undefined): MachineAccount | null {
  const account = status?.duplicate?.account;
  return account?.status === "active" && (account.usedBy.length === 0 || account.shared === true) ? account : null;
}

/**
 * Signing in again to an account (`again`) came back as another one (`signedInAs`): its email, which "Usar" keeps for
 * the account's agents (`keepSignedInAccount`). Null otherwise.
 */
export const keptSignIn = (again: string | undefined, status: AccountLoginStatus | undefined): string | null =>
  again && status?.state === "failed" && status.signedInAs ? status.signedInAs : null;

/**
 * A Gemini sign-in for all agents the computer couldn't hand to each of them (`not_kept`: its copy didn't sign in, or
 * the CLI kept it where no copy can be made). Signing in again ends the same way, so the way out is a Gemini API key.
 */
export const geminiNotShared = (kind: MachineAccountKind, status: AccountLoginStatus | undefined): boolean =>
  kind === "antigravity" && status?.code === "not_kept";

/**
 * A new sign-in came back as another account than its hint (Claude's login hint only steers Claude's page): the
 * person's to use or not, never thought with on its own.
 */
export const otherThanHint = (hint: string | null | undefined, account: Pick<MachineAccount, "email">): boolean =>
  Boolean(hint && account.email && account.email.toLowerCase() !== hint.toLowerCase());

/**
 * How long a sign-in's status reads may keep failing before it fails: a server restart and the runner's reconnect.
 * After a drop the runner dials again at a random point within 1, 2, 4, 8, 16, then 32 s (`reconnectDelay` in
 * `lib/backoff.ts`). A restart of up to about 30 s (deploy/deploy.sh) can miss the fifth dial, at up to 31 s, and wait
 * for the sixth, at up to 63 s; this covers it and the next read.
 */
export const LOGIN_RECONNECT_MS = 90_000;

/** A read of a sign-in's status that failed while the server restarts or the computer reconnects. */
export const loginReadPasses = (error: unknown) => {
  const code = errorCode(error);
  return sendWaits(error) || code === "machine.offline" || code === "machine.timeout";
};

/**
 * A read that failed in a way that passes (`loginReadPasses`), and when this run of failed reads began: counted from
 * its first failure, so a page back from the background isn't failed by the time it spent there.
 */
export class LoginReadError extends Error {
  constructor(
    cause: unknown,
    readonly since: number,
  ) {
    super("The sign-in can't be read for now", { cause });
    this.name = "LoginReadError";
  }
}

/** Where reading a sign-in's status stands (`loginRead`); null while it reads. */
export type LoginRead = "reconnecting" | "noAnswer" | "failed" | null;

/**
 * `reconnecting` while the reads fail in a way that passes, up to `LOGIN_RECONNECT_MS` from the first of them;
 * `noAnswer` past that; `failed` at once on any other error. The sign-in goes on on the computer meanwhile, and the
 * next answer picks it up.
 */
export function loginRead(status: { isError: boolean; error: unknown; errorUpdatedAt: number }): LoginRead {
  if (!status.isError) return null;
  if (!(status.error instanceof LoginReadError)) return "failed";
  return status.errorUpdatedAt - status.error.since < LOGIN_RECONNECT_MS ? "reconnecting" : "noAnswer";
}

const OS_CODES = new Set(["linux", "darwin", "windows", "other"]);

/** "macOS", "Windows", or the server's own words when it sends a full name with a version ("Ubuntu 24.04"). */
export const osName = (t: TFunction, os: string) =>
  OS_CODES.has(os) ? (t as unknown as (key: string) => string)(`machines.os.${os}`) : os;

/** ADR 0237: "Agents use the internet of Ana's laptop" while a person's computer lends its internet; else null. */
export function egressViaText(t: TFunction, m: Pick<Machine, "kind" | "online" | "egressVia">): string | null {
  const via = m.online ? m.egressVia : null;
  return via ? t("machines.egress.via", { name: via.name }) : null;
}

/**
 * The workspace's own computer's agents have no internet: the computer they use only the internet of is offline, or
 * online but passing nothing on.
 */
export function egressOfflineText(t: TFunction, m: Pick<Machine, "kind" | "egressOffline">): string | null {
  const lent = m.kind === "managed" ? m.egressOffline : null;
  if (!lent) return null;
  return t(lent.stalled ? "machines.egress.stalled" : "machines.egress.offline", { name: lent.name });
}

/** The computer its agents used only the internet of was removed: they no longer do. */
export function egressOnlyEndedText(t: TFunction, m: Pick<Machine, "egressOnlyEnded">): string | null {
  return m.egressOnlyEnded ? t("machines.egress.onlyEnded", { name: m.egressOnlyEnded.name }) : null;
}

/**
 * A computer whose agents wait for its own internet (`Machine.noInternet`): ours reconnecting the workspace's computer,
 * or the computer's own connection down. Null: nothing waits on it.
 */
export function noInternetText(t: TFunction, m: Pick<Machine, "kind" | "noInternet">): string | null {
  if (m.noInternet === "ours" && m.kind === "managed") return t("machines.egress.waiting");
  return m.noInternet === "own" && m.kind !== "managed" ? t("machines.egress.own") : null;
}

/**
 * Who may go back to the usual connection from the workspace's computer's page or an agent's line: the lent
 * computer's owner and who configures the workspace (`updateComputerDevice`), never anyone else. `undo`: only its
 * owner may turn "use only" on again.
 */
export function usualConnectionRight(
  lender: { userId?: string | null } | null | undefined,
  me: string | null | undefined,
  configures: boolean,
): { may: boolean; undo: boolean } {
  const owner = Boolean(me && lender?.userId === me);
  return { may: owner || configures, undo: owner };
}

/**
 * `egressViaText` as the words around the lending computer's name, in the language's order, so a screen can give the
 * name alone a tip: who connected it ("Connected by Ana"), or null when nobody is named.
 */
export function egressViaParts(t: TFunction, m: Pick<Machine, "kind" | "online" | "egressVia">) {
  const via = m.online ? m.egressVia : null;
  if (!via) return null;
  const [before = "", after = ""] = t("machines.egress.via", { name: "\u0000" }).split("\u0000");
  return { before, name: via.name, after, by: via.userName ? t("machines.pairedBy", { name: via.userName }) : null };
}
