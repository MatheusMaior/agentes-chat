import { execFile, spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import type { EventEmitter } from "node:events";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { chmod, mkdir, readFile, readlink, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { isStartPage, NEW_TAB_URL, START_FILE } from "@agenteschat/adapters/browser-start";
import { AGENT_BROWSER_PROFILE } from "@agenteschat/adapters/command-policy";
import { cgroupCounters } from "@agenteschat/adapters/host-stats";
import {
  AGENT_BROWSER_SHA256,
  AGENT_BROWSER_VERSION,
  type AgentBrowserTarget,
  type AgentPointerAct,
  type AgentScope,
  agentBrowserUrl,
  BROWSER_LIMITS,
  BROWSER_TABS_KEPT,
  BROWSER_TABS_LISTED,
  BROWSER_VIEW,
  BROWSER_VIEWPORT_SIDE,
  type BrowserCaptchaApplyRequest,
  type BrowserCaptchaDescriptor,
  type BrowserHandoffInfo,
  type BrowserInputEvent,
  type BrowserSetup,
  type BrowserStreamMode,
  type BrowserTabs,
  type BrowserViewport,
  type BrowserWait,
  browserViewportOf,
  CAPTCHA_DESCRIPTOR_MAX_BYTES,
  CHROME_FAILURES,
  CHROME_LINUX_COMMAND,
  chromeExitCause,
  chromeExitText,
  copiesSelection,
  DESKTOP_SIZE,
  type MachineReplies,
  type MachineRequest,
  parseBrowserInputEvent,
  type RunnerBrowserInfo,
  type RunnerFrame,
  SITE_SECRET_TTL_MS,
  type VaultTypeRefusal,
} from "@agenteschat/adapters/machine-protocol";
import type { PageLayoutRequest } from "@agenteschat/adapters/page-layout";
import type { ControlBrowser, ControlBrowserDoing } from "@agenteschat/adapters/runner-control";
import { CODE_VALUE, SECRET_NAME } from "@agenteschat/adapters/secret-box";
import { vaultRuleLabel, vaultRuleMatches } from "@agenteschat/adapters/vault/site";
import { applyCaptcha, type CaptchaBridge, type CaptchaObservation, detectCaptcha } from "./browser-captcha";
import { layoutPage, layoutRequestProblem, snapshotPage } from "./browser-layout";
import { picturePage } from "./browser-picture";
import type { BrowserPorts } from "./browser-ports";
import {
  type CrashedPage,
  countChromeTraffic,
  emulationCommands,
  headlessIdentity,
  type TrafficCounter,
} from "./browser-traffic";
import { uploadToPicker } from "./browser-upload";
import { ChromeInstaller, forgetChromeForTesting } from "./chrome-install";
import { BROWSER_WM_CLASS } from "./desktop-look";
import type { DesktopSessions } from "./desktop-session";
import { egressProxyChromeArgs } from "./egress-relay";
import { RunnerError } from "./errors";
import { behindPerson, processStartedAt } from "./exec";
import {
  type Box,
  HUMAN,
  holdMs,
  type PathPoint,
  type Point,
  pointerPath,
  pointInBox,
  randomSource,
  startPoint,
  typingDelays,
} from "./human-input";
import { GOOGLE_CHROME_LINUX, SYSTEM_BROWSER_DIR } from "./install-script";
import { readJson, readSmallJson, writeJson } from "./json-file";
import { bootId } from "./lock";
import { CRASH_WORDS, pageLocale } from "./page-words";
import { agentFolderName, isInside, ownedSafely } from "./paths";
import type { Spawn } from "./scope-gate";
import { prepareStartPage, type StartPageData, writeStartPage } from "./start-page";
import {
  BROWSER_RESTARTED,
  FIELD_REFUSAL_MARK,
  fieldRefusalOf,
  fieldWant,
  fillMarkSelector,
  fillUnmarkScript,
  GET_BLOCKED,
  GET_GUARD_MS,
  newFillMark,
  parseSecretRefs,
  parseTypeVault,
  type RunnerVault,
  runnerVault,
  UNGUARDED,
  type VaultFieldVerdict,
  type VaultFieldWant,
  VaultOpening,
  VaultRefusal,
  vaultFieldScript,
  vaultFrameScript,
} from "./vault";

/**
 * The agent browser (protocol 12, ADR 0040). The runner drives the pinned
 * `agent-browser` (a Rust CLI + daemon speaking CDP to a local Chrome), one
 * headless session per agent with a persistent profile in the agent's folder,
 * so a login done once stays. Agents never reach the CLI: the server sends
 * one command at a time (`browser.act`) and the runner adds the flags that
 * matter (session, profile, our empty config, output limits) and refuses the
 * ones that would widen what the browser reaches (another profile, CDP,
 * plugins, the vault, the dashboard, chat).
 *
 * - Binary: the desktop app's sidecar next to the runner, else the shared
 *   install's (`SYSTEM_BROWSER_DIR`, which `install.sh --system` fills and
 *   only root can change), else a download of the pinned release into
 *   `<runner home>/bin/`, checked against its SHA-256 before it is ever run.
 * - Chrome: Google Chrome stable, the computer's own install at its standard
 *   path (`findChrome`), never a copy of our own: it updates itself the normal
 *   way (Google's apt repository on Linux, Google's updater on macOS and
 *   Windows), with no version pinned. Each agent has its own profile, so the
 *   person's own Chrome profile is never touched, and our Chrome never starts
 *   Google's updater itself (`--disable-updater-scheduler`: macOS blamed our
 *   app for it, "agentes was prevented from modifying apps"), nor clones its
 *   own app at start (`MacAppCodeSignClone`, see `CHROME_ARGS`). A new version on
 *   disk restarts an agent's Chrome on the same page once it is idle (`sweep`).
 *   A computer with no Chrome (outside system mode) gets Google Chrome from Google's
 *   own installer (`ChromeInstaller`, ADR 0133 addendum 2026-12-22); never Chrome
 *   for Testing nor Chromium.
 *   A Chrome that is missing or won't start is told to the agent in plain words
 *   (`CHROME_FAILURES`), and the server reports it. A runner outside system mode
 *   gets `agent-browser` as it starts, once the browser is on (`prepareInBackground`).
 * - Ready ahead (`warm`, ADR 0040 §11): the agent's Chrome starts before its
 *   first command, as that command would start it, and each command says what
 *   it waited on before it ran (`setup`).
 * - The runner starts that Chrome itself (headless, its own debugging port,
 *   the agent's profile) and every command connects to it (`--cdp`). A Chrome
 *   that `agent-browser` launches carries automation markers
 *   (`navigator.webdriver`, "HeadlessChrome"): measured on a Mac, Google's
 *   sign-in answered "this browser or app may not be secure" and its search
 *   sent the page to /sorry ("unusual traffic"), while the same Chrome started
 *   by the runner and attached reached the account check and the results.
 *   Sites' own rules still apply: a challenge goes to a person through the
 *   help request, never solved by the agent.
 * - Commands run one at a time per session (the daemon does too: a read waits
 *   behind the agent's command). A read never starts Chrome: it needs the
 *   session's Chrome running, and checks the page is reachable unless the
 *   last command just succeeded. Anything else starts Chrome when it isn't.
 * - The runner stops its Chromes itself: after the idle time (not while a
 *   person watches or a help request is open), on `stop`, and when it stops.
 *   A help request forgotten on a dropped server connection still holds for
 *   the idle time (the server says again on reconnect), and `agent-browser`'s
 *   own idle timeout is kept off meanwhile. A browser that closed anyway under
 *   an open help request opens again on its last page when a person views it.
 *   Their pids are kept in `<runner home>/browser/chromes.json`, so a runner
 *   that crashed closes what it left on its next start.
 * - The site allowlist is ours: `--allowed-domains` refuses persistent
 *   profiles, so navigations are checked before they go and the page after
 *   each action (top-level pages only; sub-resources aren't filtered).
 * - An agent's clicks and typing reach the page as a person's (`humanly`, `humanAtPoint`, `human-input.ts`): a pointer
 *   path, a held button, keys one by one. A person's own input (`relayCommands`) goes as they made it.
 * - Live view: the session's local stream (JPEG frames over a WebSocket) is
 *   relayed as `browser.frame` only while the server asked for it, with the
 *   active tab's address and title; a page that isn't repainting gets one
 *   screenshot as its first frame. A stream can't start on a closed browser
 *   (`browser_closed`): a command opens it first. Frames are JPEG at quality
 *   60, at most 1280 pixels wide or tall (a high-density screen's frame is
 *   scaled down to that); where they go is the runner's (`BrowserViews`,
 *   ADR 0040 §7.1). The stream sends one at a time (`pacing=ack`): the next
 *   once the live view has room for it (`frameRoom`, `room`).
 * - On the agent's desktop (ADR 0058 §7, a request's `desktop`): the same
 *   Chrome runs headed on that display, so people watching the desktop see it;
 *   the desktop starts first. A Chrome in the other mode moves at the next
 *   command that may start one (same profile, same page), never while someone
 *   watches it or a person's turn is open. While it is in use there, its
 *   desktop doesn't stop as idle; while its desktop is watched, it is in use.
 *   In system mode this runs in the agent's worker, as the agent's own user,
 *   on the desktop root starts for it (`WorkerLink.desktop`).
 * - Browser on the agent's desktop (`desktop-browser.ts`, `show`): a person's
 *   click brings that same Chrome there, started, moved or in front, and is
 *   answered once its window shows there.
 * - A page that dies (its renderer crashed or ran out of memory: Chrome's sad
 *   tab) is opened again at once, and the agent's next action is answered
 *   with what happened instead of running on a page that changed under it
 *   (looks and waits run, on the page as it is now). One that dies again
 *   before the agent heard of it shows our own notice there, once, never a
 *   reload loop (`pageCrashed`).
 */

/** A session with no command for this long is closed (its Chrome stops; the profile stays). */
export const BROWSER_IDLE_MS = 15 * 60_000;
/** A browser its agent keeps that had no command for this long gets its duplicate and blank tabs closed. */
const TIDY_IDLE_MS = 10 * 60_000;
/** How often idle browsers are looked for. */
const SWEEP_MS = 60_000;
/**
 * A brain turn short of memory may close an agent's browser unused this long (`reclaimIdle`): its profile and logins
 * stay on disk and the agent's next browser command starts it again.
 */
export const BROWSER_RECLAIM_IDLE_MS = 2 * 60_000;
/**
 * A Chrome still running that hasn't opened its debugging port by then is given up. Long: on a computer whose CPU is
 * all taken Chrome is slow, not broken, and one stopped too early only starts again from nothing.
 */
const CHROME_START_MS = 45_000;
/** A Chrome started for Browser on its desktop whose window hasn't shown by then, once its port opened, is given up. */
const WINDOW_MS = 20_000;
/**
 * How long Chrome takes to draw a window it just showed, at most, on a small computer: Browser's click is answered
 * after it, so the note the launcher shows meanwhile closes under Chrome's window rather than before it.
 */
const WINDOW_DRAW_MS = 500;
/** A Chrome whose process exits this soon after it answered was most likely a start handed to another Chrome. */
const CHROME_HANDOFF_MS = 3000;
/** A Chrome asked to quit that is still there after this is killed. */
const CHROME_KILL_MS = 3000;
/** How long a Chrome gets to close itself (`Browser.close`; it takes a tenth of a second) before it is signaled. */
const CHROME_QUIT_MS = 2000;
/** Memory one live browser takes, roughly (the per-machine cap). */
const SESSION_BYTES = 300 * 1024 * 1024;
/**
 * Frames a second per stream mode, at most: Chrome sends one only when the page repaints. Watching gets a few, so a
 * page loading or scrolling reads as moving; the live view's window (`BrowserViews`) keeps a slow link from falling
 * behind.
 */
export const STREAM_FPS: Record<BrowserStreamMode, number> = { watch: 5, control: 15 };
/** Characters of page output (snapshots, text) one command returns at most. */
const MAX_OUTPUT_CHARS = 50_000;
/** Bytes of stdout read from one command (a full-page screenshot as JSON stays well under). */
const MAX_STDOUT = 8 * 1024 * 1024;
/** How often the version of Chrome on disk is read again (it updates itself). */
const VERSION_CHECK_MS = 5 * 60_000;
/**
 * A Chrome a newer version waits for on disk restarts once its session had no command, viewer or person's turn for
 * this long: an agent may pause minutes mid-task (a build, a reply) and find its page as it left it. Its idle stop
 * (`BROWSER_IDLE_MS`) comes later.
 */
const UPDATE_IDLE_MS = 10 * 60_000;
/**
 * A browser its agent holds (`keep_running`) waits this long at most for a newer Chrome, from when a sweep first found
 * it on disk, then restarts on it as any other does: a hold can be renewed for good, and the updates carry Chrome's
 * security fixes for a browser on the open web.
 */
const KEPT_UPDATE_WAIT_MS = 24 * 3600_000;
const DOWNLOAD_TIMEOUT_MS = 5 * 60_000;
const QUICK_TIMEOUT_MS = 15_000;
/** One input command on the relay: a click or a key answers in milliseconds. */
const INPUT_TIMEOUT_MS = 5_000;
/**
 * How long the daemon may still be busy with the agent's command a person's taking control cut off. The daemon runs
 * one command at a time behind one lock, the relay's too, and runs a command to its end even when its client is gone
 * (checked in 0.39.1's source): an element it waits for gives up after 25 s (its default timeout, below its CLI's
 * 30 s read timeout). A person's input waits that long for it instead of failing at `INPUT_TIMEOUT_MS`: the daemon
 * would still run it afterwards, while the person had been told it never reached the page.
 */
const DAEMON_HOLD_MS = 30_000;
/**
 * A person's input goes to the page straight from the runner, on its own DevTools socket to the tab (`PageLink`): the
 * daemon's one lock, which its relay waits on too, is also held by its own upkeep (each cross-origin frame that
 * attaches, a page that loads: measured 0.4 to 1.4 s per load of a Cloudflare check on a desktop, against 0 to 2 ms
 * on the tab's own socket) and by any command of its own that waits on Chrome (up to 30 s). That socket opens within
 * this, or the input goes on the relay as before.
 */
const PAGE_OPEN_MS = 1000;
/** A tab whose socket didn't open is tried again after this; the relay carries the input meanwhile. */
const PAGE_RETRY_MS = 10_000;
/** How often a person's input waits for `agent-browser` to see a tab that opened or closed (`followTab`), and how long between. */
const FOLLOW_TAB_TRIES = 3;
const FOLLOW_TAB_RETRY_MS = 200;
/** After a failed download or install, wait this long before trying again. */
const RETRY_FAILURE_MS = 10 * 60_000;
const STREAM_OPEN_MS = 5000;
/** A new stream with no frame from Chrome after this sends one screenshot instead (`firstFrame`). */
const FIRST_FRAME_MS = 1000;
/**
 * A frame of `agent-browser`'s not acknowledged for this long is acknowledged anyway (`ackSource`): whatever was to
 * say the live view has room again got lost, and one frame more only takes the place of the one waiting there.
 */
const SOURCE_ACK_MS = BROWSER_VIEW.ackOwedMs;
/** A session that answered this long before its idle timeout is checked again before a read. */
const ALIVE_MARGIN_MS = 60_000;
/** A capture's file older than this is a leftover (its command timed out): removed by the next capture. */
const CAPTURE_LEFTOVER_MS = 60_000;
/** After the agent's desktop failed to start, its browser stays headless this long before trying again. */
const DESKTOP_RETRY_MS = 5 * 60_000;
/** A new Chrome's first command waits this long at most for its traffic counter to attach. */
const TRAFFIC_ATTACH_MS = 1000;
/** While another app is in front of a browser whose tabs are to hide, it is looked at again this often. */
const FRONT_LOOK_MS = 1000;

/** What the server may ask for: everything else (vault, plugins, chat, dashboard, sessions, installs) is refused. */
const COMMANDS = new Set([
  "open",
  "goto",
  "navigate",
  "back",
  "forward",
  "reload",
  "read",
  "snapshot",
  "click",
  "dblclick",
  "focus",
  "type",
  "fill",
  "press",
  "key",
  "keyboard",
  "keydown",
  "keyup",
  "hover",
  "select",
  "check",
  "uncheck",
  "scroll",
  "scrollintoview",
  "scrollinto",
  "drag",
  "upload",
  "screenshot",
  "pdf",
  "get",
  "is",
  "find",
  "wait",
  "tab",
  "frame",
  "dialog",
  "eval",
  "console",
  "errors",
  "set",
  "mouse",
  "close",
]);

/** Commands that only look: they need an open browser and must not launch a blank one. */
const READS = new Set(["snapshot", "get", "is", "screenshot", "pdf", "console", "errors"]);
/**
 * A command that acts on the page: what a page that died since refuses, or what it died under. A look or a wait
 * acts on nothing, and a tolerated command's failure is one the server ignores, as it ignores a look's or a wait's
 * (the settling after an action, the server's own looks): an answer there would be lost.
 */
const actsOnPage = (p: Prepared) => !p.tolerate && !READS.has(p.command) && p.command !== "wait";
/** Commands that only wait or look: they run in the same `agent-browser` process as the one before them (`together`). */
const FOLLOWERS = new Set(["wait", "eval", "snapshot", "get", "is"]);
/** Commands that take an `agent-browser` process, or several, of their own. */
const ALONE = new Set(["close", "mouse", "keyboard", "screenshot", "pdf", "tab"]);
/** Commands whose argument is a URL to go to. */
const NAVIGATIONS = new Set(["open", "goto", "navigate", "read"]);
/** Commands that write files (paths must stay in the agent's folder). */
const FILE_OUTPUTS = new Set(["screenshot", "pdf"]);

/**
 * Global flags an argument may not carry: the runner sets them, or they reach
 * outside the agent's own browser (another profile, a running Chrome, plugins,
 * local files, a proxy, a visible window).
 */
const FORBIDDEN_FLAGS = new Set([
  "--session",
  "--session-name",
  "--profile",
  "--state",
  "--restore",
  "--restore-save",
  "--restore-check-url",
  "--restore-check-text",
  "--restore-check-fn",
  "--namespace",
  "--config",
  "--cdp",
  "--auto-connect",
  "--executable-path",
  "--extension",
  "--init-script",
  "--enable",
  "--args",
  "--user-agent",
  "--proxy",
  "--proxy-bypass",
  "--ignore-https-errors",
  "--ca-cert",
  "--no-ca-cert",
  "--use-system-ca",
  "--allow-file-access",
  "--provider",
  "-p",
  "--device",
  "--headed",
  "--webgpu",
  "--engine",
  "--model",
  "--allowed-domains",
  "--action-policy",
  "--confirm-actions",
  "--confirm-interactive",
  "--content-boundaries",
  "--max-output",
  "--json",
  "--debug",
  "--idle-timeout",
  "--download-path",
  "--screenshot-dir",
  "--pin-tab",
  "--no-pin-tab",
  "--no-webmcp",
]);

/** `agent-browser`'s answer to one command (`--json`). */
export interface BrowserAnswer {
  success: boolean;
  data: unknown;
  error?: string;
  code?: string;
}

/** An answer's `setup`, only when something was timed. */
const withSetup = (setup: BrowserSetup) => (Object.keys(setup).length > 0 ? { setup } : {});

/** A Vault refusal (ADR 0144): its `code` (`VAULT_TYPE_REFUSALS`) and a plain reason, never a value. */
const refused = (code: VaultTypeRefusal, error: string): BrowserAnswer => ({ success: false, data: null, code, error });
/** No guard to take back: a code, or a Chrome with no DevTools socket of ours (ADR 0144). */
const NO_GUARD = { release: () => {} };
/** The commands `fillChecked` sends per field: focus, check and mark, fill by the mark, unmark; the fill's place. */
const FILL_STEPS = 4;
const FILL_AT = 2;
/** How a typed login's password shows where redacted (`[secret:VAULT_PASSWORD]`). */
const VAULT_PASSWORD = "VAULT_PASSWORD";

/** For the runner's log: `worker 1.2 s, install 28.1 s, launch 1.4 s`. */
export function browserSetupText(setup: BrowserSetup): string {
  const { commands = [], ...waits } = setup;
  return [...Object.entries(waits), ...commands.map((c) => [c.command, c.ms] as const)]
    .map(([step, ms]) => `${step} ${(ms / 1000).toFixed(1)} s`)
    .join(", ");
}

/** The release asset this computer runs, or null when there is none. */
export function agentBrowserTarget(
  platform: string = process.platform,
  arch: string = process.arch,
): AgentBrowserTarget | null {
  if (platform === "darwin" && (arch === "arm64" || arch === "x64")) return `darwin-${arch}`;
  if (platform === "linux" && (arch === "arm64" || arch === "x64")) return `linux-${arch}`;
  if (platform === "win32" && arch === "x64") return "win32-x64";
  return null;
}

/** The counters that rise when a page dies for memory (`memoryCounters`). */
const OUT_OF_MEMORY = ["oom", "oom_kill"];

/** How a tab's page died (`pageCrashed`): `again` before the agent heard of the first time, so it wasn't reloaded. */
export interface PageCrash {
  memory: boolean;
  again: boolean;
}

/**
 * What the agent is told about its page dying, as the answer to the command it died under (`ran`) or to the next
 * one, which didn't run.
 */
export function crashNotice({ memory, again }: PageCrash, ran: boolean): string {
  const what = memory ? "ran out of memory" : "crashed";
  if (again) return `The page ${what} again, so it wasn't reloaded a second time. Open it again only if you need it.`;
  return ran
    ? `The page ${what} while this ran, and was reloaded. Read it again before you go on.`
    : `The page ${what} and was reloaded, so this wasn't done. Read it again before you go on.`;
}

/** Our look (the app's tokens), in place of Chrome's sad tab. */
const CRASH_STYLE = [
  "body{margin:0;min-height:100vh;display:grid;place-items:center;background:#fbfbfa;color:#151514;",
  'font:15px/1.45 Onest,"Segoe UI",system-ui,sans-serif}',
  "main{max-width:400px;margin:16px;padding:24px;background:#fff;border-radius:14px;",
  "box-shadow:0 1px 1px rgba(23,23,22,.04),0 6px 16px -4px rgba(23,23,22,.1),0 0 0 1px rgba(23,23,22,.07)}",
  "h1{margin:0;font-size:17px;font-weight:600}p{margin:4px 0 0;color:#5c5c58}p+h1{margin-top:16px}",
].join("");

/** The page a tab that died again shows to the people watching, in the language of the agent's person. */
export function crashPage(memory: boolean, tag?: string | null): string {
  const locale = pageLocale(tag);
  const words = CRASH_WORDS[locale];
  const title = memory ? words.memory : words.stopped;
  const html =
    `<!doctype html><html lang="${locale}" translate="no"><head><meta charset="utf-8"><meta name="google" content="notranslate"><title>${title}</title>` +
    `<style>${CRASH_STYLE}</style></head><body><main><h1>${title}</h1><p>${words.told}</p></main></body></html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

/** Live browsers this computer takes: a quarter of its memory at ~300 MB each, 1 to 8. */
export function defaultMaxSessions(totalBytes: number = os.totalmem()): number {
  return Math.max(1, Math.min(8, Math.floor((totalBytes * 0.25) / SESSION_BYTES)));
}

/**
 * Whether `url` is on a site the agent may use. `example.com` is that host;
 * `*.example.com` is the host and its subdomains (like `agent-browser`'s own
 * allowlist). `about:blank` and `data:` pages are always allowed.
 */
export function domainAllowed(url: string, patterns: readonly string[]): boolean {
  if (isStartPage(url)) return true;
  if (patterns.length === 0) return true;
  let host: string;
  try {
    const u = new URL(url);
    if (u.protocol === "about:" || u.protocol === "data:") return true;
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    host = u.hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return false;
  }
  return patterns.some((raw) => {
    const p = raw.trim().toLowerCase().replace(/\.$/, "");
    if (!p) return false;
    if (p.startsWith("*.")) {
      const base = p.slice(2);
      return host === base || host.endsWith(`.${base}`);
    }
    return host === p;
  });
}

/** A web address's origin (`https://host[:port]`), or null when it isn't one. */
export function originOf(url: string): string | null {
  try {
    const u = new URL(url.trim());
    return u.protocol === "http:" || u.protocol === "https:" ? u.origin : null;
  } catch {
    return null;
  }
}

/** A bare host (`example.com/login`) is how `agent-browser open` takes it too. */
const asUrl = (raw: string) => (/^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`);

/**
 * Only web pages: `http:`, `https:` and the blank page. Everything else is
 * refused whatever its case or wrapping (`FILE:///`, `view-source:file:///`,
 * `chrome:`, `devtools:`, `javascript:`, `data:`): those reach the person's
 * files or the browser itself.
 */
export function isWebPage(url: string): boolean {
  try {
    const u = new URL(url.trim());
    return u.protocol === "http:" || u.protocol === "https:" || u.href === "about:blank";
  } catch {
    return false;
  }
}

/** Where Google Chrome stable installs itself, in the order looked at. */
export function chromeCandidates(
  home: string = os.homedir(),
  platform: string = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  if (platform === "darwin") {
    const app = path.join("Google Chrome.app", "Contents", "MacOS", "Google Chrome");
    return [path.join("/Applications", app), path.join(home, "Applications", app)];
  }
  if (platform === "win32") {
    return [env.ProgramFiles, env["ProgramFiles(x86)"], env.LOCALAPPDATA]
      .filter((dir): dir is string => !!dir)
      .map((dir) => path.win32.join(dir, "Google", "Chrome", "Application", "chrome.exe"));
  }
  return [GOOGLE_CHROME_LINUX];
}

/** The computer's Google Chrome, or null when it has none. */
export function findChrome(
  home: string = os.homedir(),
  platform: string = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  return chromeCandidates(home, platform, env).find((exe) => existsSync(exe)) ?? null;
}

const VERSION = /^\d+\.\d+\.\d+\.\d+$/;

/**
 * The version of the Chrome at `exe` as it is on disk now (an update replaces it under a running Chrome), or null:
 * macOS from the app's Info.plist (nothing is started), Windows from the newest version folder next to `chrome.exe`
 * (its `--version` prints nothing), Linux from `chrome --version` ("Google Chrome 156.0.8078.79").
 */
export function chromeVersion(exe: string, platform: string = process.platform): string | null {
  try {
    if (platform === "darwin") {
      const plist = readFileSync(path.join(path.dirname(exe), "..", "Info.plist"), "utf8");
      return /<key>CFBundleShortVersionString<\/key>\s*<string>([\d.]+)<\/string>/.exec(plist)?.[1] ?? null;
    }
    if (platform === "win32") {
      const versions = readdirSync(path.win32.dirname(exe)).filter((e) => VERSION.test(e));
      return versions.sort((x, y) => x.localeCompare(y, "en", { numeric: true })).at(-1) ?? null;
    }
    const out = spawnSync(exe, ["--version"], { encoding: "utf8", timeout: QUICK_TIMEOUT_MS });
    return /(\d+\.\d+\.\d+\.\d+)/.exec(out.stdout ?? "")?.[1] ?? null;
  } catch {
    return null;
  }
}

/**
 * Chrome flags on every launch: no first-run screens (nor the search engine
 * choice Google Chrome shows in some countries), nothing updating
 * Chrome's components or starting Google's updater from our Chrome (the
 * computer's own updater keeps Chrome current), and none of the automation
 * markers a launched-for-automation Chrome carries (no `--enable-automation`). Pages
 * see `prefers-reduced-motion: reduce`, so an animated page holds still: one
 * kept two of a 4-core computer's cores busy whether anyone watched or not,
 * and sent its desktop's viewers a stream of changes. The chip asking to sign
 * in to the browser, a feature of Chrome 147 (at least) to 155, stays off;
 * later versions read the profile's own switch (`prepareProfile`). On macOS
 * Google Chrome (158 measured) hard-links its own executable into a temporary clone of its app at
 * every start (`MacAppCodeSignClone`, so an update under a running Chrome keeps
 * its signature valid): macOS's App Management refuses that link to a process
 * our app started (kernel log, 2026-11-26: "deny(1) file-link /Applications/
 * Google Chrome.app/Contents/MacOS/Google Chrome") and shows "agentes.chat was
 * prevented from modifying apps" at each new agent's or profile's Chrome. It
 * is off: the runner restarts a Chrome on a new version itself (`sweep`). The sites'
 * sessions outlive Chrome stopping (idle, or moving to or from the agent's
 * desktop), as with Chrome's "Continue where you left off": a site that keeps
 * you signed in only until the browser closes (no "remember me") still has
 * its cookies when Chrome starts again. Measured 2026-10-31 on Chrome for
 * Testing 155: without `--restore-last-session` those cookies were dropped at
 * the next start; with it they stayed, and so did the last session's tabs,
 * which `forgetTabs` removes before each start. Most agents' computers have no
 * GPU (virtual machines, servers), and Chrome no longer falls back to its
 * software renderer (SwiftShader) for WebGL by itself: without
 * `--enable-unsafe-swiftshader` pages get no WebGL there, and sites that draw
 * with it fail (a photo editor's filter previews stay blank, then the site shows
 * its generic error). With a usable GPU Chrome keeps using it, so the flag
 * changes nothing there. The runner stops a Chrome that doesn't close in time
 * itself, which Chrome reads at its next start as a crash and asks to restore
 * its pages in a bubble people watching the agent's screen see: that bubble
 * stays off (`--hide-crash-restore-bubble`, and a clean exit written in the
 * profile before each start, `prepareProfile`).
 */
export const CHROME_ARGS = [
  "--no-first-run",
  "--no-default-browser-check",
  "--disable-blink-features=AutomationControlled",
  "--disable-component-update",
  "--disable-updater-scheduler",
  "--disable-search-engine-choice-screen",
  "--force-prefers-reduced-motion",
  "--disable-features=SigninPromoOnAvatarPill,MacAppCodeSignClone",
  "--restore-last-session",
  "--enable-unsafe-swiftshader",
  "--hide-crash-restore-bubble",
];
/**
 * `--screen-info`: without it a headless page's `screen` is 800x600, smaller than its own window. `--mute-audio`: a
 * headless Chrome still plays its pages' sound on the computer's speakers, and people watch it in pictures only.
 */
const HEADLESS_ARGS = ["--headless=new", "--window-size=1280,800", "--screen-info={1280x800}", "--mute-audio"];
/**
 * On the agent's desktop: maximized; X11 even when the runner itself runs in a
 * Wayland session. A headed Chrome shows a bar about the automation flag above
 * the page, taking its height, and people see it: `--test-type` hides it. Its
 * windows' class is the dock's Browser's (`StartupWMClass`), so the dock shows
 * them there.
 */
const HEADED_ARGS = ["--start-maximized", "--test-type", "--ozone-platform=x11", `--class=${BROWSER_WM_CLASS}`];
/**
 * A normal Chrome user agent for this Chrome's version, as Chrome itself
 * reduces it (major version only, a fixed platform string), for a headless
 * Chrome, which otherwise says "HeadlessChrome": Google's sign-in refuses it
 * and its search sends it to /sorry. A headed Chrome keeps its own. Null when
 * the version isn't known.
 */
export function chromeUserAgent(version: string | null, platform: string = process.platform): string | null {
  const major = version ? /^(\d+)\./.exec(version)?.[1] : undefined;
  if (!major) return null;
  const os =
    platform === "darwin"
      ? "Macintosh; Intel Mac OS X 10_15_7"
      : platform === "win32"
        ? "Windows NT 10.0; Win64; x64"
        : "X11; Linux x86_64";
  return `Mozilla/5.0 (${os}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

/** A language tag Chrome takes (`pt-BR`, `en`). */
const LANG_TAG = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;

/** The computer's language for Chrome (`pt-BR`), or null. */
function osLang(): string | null {
  try {
    const locale = Intl.DateTimeFormat().resolvedOptions().locale;
    return LANG_TAG.test(locale) ? locale : null;
  } catch {
    return null;
  }
}

/**
 * Where Chrome keeps the key to its cookies and saved logins: never the
 * person's keychain (macOS asks for the login password the first time),
 * a key of its own in the agent's profile instead. Google Chrome reads that
 * key as Chrome for Testing wrote it, so the agents' sign-ins carried over
 * when they moved to it: these flags never go, or every agent is signed out.
 */
function secretStoreArgs(platform: string): string[] {
  if (platform === "darwin") return ["--use-mock-keychain"];
  if (platform === "linux") return ["--password-store=basic"];
  return [];
}

/**
 * The whole command line for the agent's Chrome (`version`: the one on disk):
 * our flags, headless or headed (on its desktop), its own port (0: Chrome
 * picks), its profile, and the page it opens: a blank one, where the agent's
 * start page is written (`writeStartPage`), or the one it opens again.
 */
export function chromeLaunchArgs(
  version: string | null,
  profile: string,
  platform: string = process.platform,
  lang: string | null = osLang(),
  headed = false,
  page = "about:blank",
  debuggingPort = 0,
  privateNetwork = false,
  /** ADR 0237: a borrowing computer's proxy flags (`egressProxyChromeArgs`). */
  proxy: readonly string[] = [],
): string[] {
  const ua = headed ? null : chromeUserAgent(version, platform);
  return [
    ...CHROME_ARGS,
    ...(headed ? HEADED_ARGS : HEADLESS_ARGS),
    ...secretStoreArgs(platform),
    `--remote-debugging-port=${debuggingPort}`,
    `--user-data-dir=${profile}`,
    ...(ua ? [`--user-agent=${ua}`] : []),
    ...(lang ? [`--lang=${lang}`] : []),
    ...(privateNetwork && proxy.length === 0 ? ["--force-webrtc-ip-handling-policy=disable_non_proxied_udp"] : []),
    ...proxy,
    page,
  ];
}

/** Where a headed Chrome draws: the agent's desktop. */
export interface ChromeDisplay {
  display: number;
  xauthority: string;
}

/**
 * A headed Chrome's environment: the runner's, on the agent's display. Without
 * the runner's own Wayland display and session bus, so nothing Chrome opens
 * (a file picker, a mail link, a notification) lands on the screen of the
 * person who runs the runner.
 */
export function chromeEnv(on: ChromeDisplay, base: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) {
    if (v !== undefined && k !== "WAYLAND_DISPLAY" && k !== "DBUS_SESSION_BUS_ADDRESS") env[k] = v;
  }
  return { ...env, DISPLAY: `:${on.display}`, XAUTHORITY: on.xauthority };
}

/** The process whose window is in front on that desktop; null when it can't be told (no xdotool, no window). */
const frontWindowPid = (on: ChromeDisplay) =>
  new Promise<number | null>((resolve) =>
    execFile("xdotool", ["getactivewindow", "getwindowpid"], { env: chromeEnv(on), timeout: 2000 }, (err, out) =>
      resolve(err ? null : Number(out) || null),
    ),
  );

/** The version of Chrome that last ran on `profile` (its `extensions.last_chrome_version`), or null. */
export function profileChromeVersion(profile: string): string | null {
  const prefs = readJson<unknown>(path.join(profile, "Default", "Preferences"));
  const extensions = isRecord(prefs) && isRecord(prefs.extensions) ? prefs.extensions : null;
  return typeof extensions?.last_chrome_version === "string" ? extensions.last_chrome_version : null;
}

/** The start page extension Chrome for Testing loaded (`--load-extension`), which Google Chrome ignores. */
const OLD_START_PAGE_ID = "mbgkclemiokgppkieijlfaoehgdjlhbl";

/**
 * Before every start, in the agent's profile:
 * - Chrome draws its own frame. By itself it does only when a window manager
 *   already runs as it starts, and a desktop that just started gets its window
 *   manager a moment later: Chrome would then take that one's title bar, and a
 *   shorter page.
 * - Signing in to Chrome itself is off (its "Allow Chrome sign-in", which it
 *   reads as it starts): no chip or bubble asks a person to sign in to the
 *   browser. Signing in to sites stays as it is: people sign the agent in to
 *   them on purpose.
 * - No footer under a new tab page (`NewTabPage.FooterVisible`, Chromium's
 *   `prefs::kNtpFooterVisible`).
 * - New tabs no longer point at the old start page extension, which isn't
 *   loaded anymore (its `extensions.chrome_url_overrides.newtab` entry).
 * - Chrome's own password manager, its sign-in with saved passwords, its leak
 *   check and its address and card autofill are off (ADR 0144): passwords
 *   reach an agent's pages only through the runner's typing, which checks
 *   where it types, and nothing an agent typed is saved in its profile.
 * - Downloads go to `downloads` (the agent's `downloads` folder) without
 *   asking where: the runner attaches to this Chrome, so agent-browser's own
 *   `--download-path` doesn't reach it, and Chrome's default is the home's.
 * - Chrome's offer to translate a page is off: its bubble would cover part of
 *   the page for people watching the agent's screen. The setting does it, and
 *   `--disable-features=Translate` doesn't (Chrome 159).
 * - Its last exit reads as clean, so a Chrome the runner had to stop never
 *   starts with Chrome's "Restore pages?" bubble.
 * - Its languages (`intl.accept_languages`, what sites read to pick theirs)
 *   are `lang`'s, when the server names one: the agent's person's, the same for
 *   every agent of theirs on a computer, never what a profile picked up.
 * A Preferences file that isn't JSON is Chrome's to deal with, and neither is
 * worth failing a start for.
 */
export function prepareProfile(profile: string, downloads?: string, lang?: string) {
  const file = path.join(profile, "Default", "Preferences");
  try {
    const prefs = existsSync(file) ? readJson<unknown>(file) : {};
    if (!isRecord(prefs)) return;
    const browser = isRecord(prefs.browser) ? prefs.browser : {};
    const signin = isRecord(prefs.signin) ? prefs.signin : {};
    const ntp = isRecord(prefs.NewTabPage) ? prefs.NewTabPage : {};
    const profilePrefs = isRecord(prefs.profile) ? prefs.profile : {};
    const autofill = isRecord(prefs.autofill) ? prefs.autofill : {};
    const translate = isRecord(prefs.translate) ? prefs.translate : {};
    const next: Record<string, unknown> = {
      ...prefs,
      browser: { ...browser, custom_chrome_frame: true },
      signin: { ...signin, allowed_on_next_startup: false },
      NewTabPage: { ...ntp, FooterVisible: false },
      credentials_enable_service: false,
      credentials_enable_autosignin: false,
      profile: {
        ...profilePrefs,
        password_manager_enabled: false,
        password_manager_leak_detection: false,
        exit_type: "Normal",
        exited_cleanly: true,
      },
      autofill: { ...autofill, profile_enabled: false, credit_card_enabled: false },
      translate: { ...translate, enabled: false },
    };
    if (lang) {
      const intl = isRecord(prefs.intl) ? prefs.intl : {};
      next.intl = { ...intl, accept_languages: acceptLanguages(lang) };
    }
    if (downloads) {
      const download = isRecord(prefs.download) ? prefs.download : {};
      next.download = { ...download, default_directory: downloads, prompt_for_download: false };
    }
    const extensions = isRecord(prefs.extensions) ? prefs.extensions : null;
    const overrides = isRecord(extensions?.chrome_url_overrides) ? extensions.chrome_url_overrides : null;
    if (extensions && overrides && Array.isArray(overrides.newtab)) {
      const newtab = overrides.newtab.filter((e) => !JSON.stringify(e).includes(OLD_START_PAGE_ID));
      next.extensions = { ...extensions, chrome_url_overrides: { ...overrides, newtab } };
    }
    if (JSON.stringify(next) === JSON.stringify(prefs)) return;
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    writeJson(file, next);
  } catch {
    // Chrome starts with the settings it has.
  }
}

/** Chrome's list of languages for `lang` (`pt-BR`): it, its base language, then English, as Chrome writes it. */
export function acceptLanguages(lang: string) {
  const base = lang.split("-")[0] ?? lang;
  return [...new Set([lang, base, "en-US", "en"])].join(",");
}

/**
 * Before every start: the tabs Chrome saved go (`--restore-last-session` would open them again beside the page it
 * starts on, more of them at each restart), so the agent's browser starts on one page, or on the tabs the runner kept
 * for a computer that restarted or moved (`reopenedTabs`), never on Chrome's own pile. Its cookies stay.
 * Chrome 159 also writes them in `Sessions_Encrypted`, and opens them from there when `Sessions` is gone.
 */
export async function forgetTabs(profile: string) {
  await Promise.all(
    ["Sessions", "Sessions_Encrypted"].map((folder) =>
      rm(path.join(profile, "Default", folder), { recursive: true, force: true }).catch(() => undefined),
    ),
  );
}

/** A process asked to stop, then killed when it is still there half a second later. */
async function stopPid(pid: number) {
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    return;
  }
  // On Windows SIGTERM already ends it outright, and 500 ms later its pid may be someone else's.
  if (process.platform === "win32") return;
  await new Promise((r) => setTimeout(r, 500));
  try {
    process.kill(pid, 0);
    process.kill(pid, "SIGKILL");
  } catch {
    // gone
  }
}

/** A Chrome the runner started for one agent. */
export interface OwnChrome {
  pid: number;
  /** Its debugging port (`agent-browser --cdp`). */
  port: number;
  /** Unique to this Chrome process: CAPTCHA bindings never survive a replacement on the same port. */
  boot?: string;
  /** Its browser endpoint on that port (`/devtools/browser/<id>`), which its traffic is counted on. */
  wsPath?: string;
  /** Asks it to quit, then kills it if it lingers. */
  kill(): void;
  /** Settles when the process is gone. */
  exited: Promise<void>;
  /** Headed: the agent's display it draws on. */
  display?: number;
}

/**
 * Chrome didn't start. The message is for people; `detail` (what Chrome
 * printed meanwhile) is for the logs; `missing` lists the libraries this
 * computer lacks, when that is why; `profile`: the agent's profile is what
 * didn't open (another Chrome holds it); `why`: for people, how it closed while starting and the way out
 * (`chromeExitCause`); `slow`: it was still running, only not up in time.
 */
export class ChromeStartError extends Error {
  constructor(
    message: string,
    readonly detail: string,
    readonly missing: string[] = [],
    readonly profile = false,
    readonly why = "",
    readonly slow = false,
  ) {
    super(message);
    this.name = "ChromeStartError";
  }
}

/**
 * When Chrome's output says it exited for a library the dynamic loader
 * couldn't find: every library `ldd` finds missing (the loader stops at the
 * first), else the ones the loader named. Empty for any other exit.
 */
function missingLibraries(exe: string, output: string): string[] {
  const named = [...output.matchAll(/error while loading shared libraries: ([^:\s]+)/g)].map((m) => m[1] as string);
  if (named.length === 0) return [];
  const ldd = spawnSync("ldd", [exe], { encoding: "utf8", timeout: 5000 });
  const all = [...(ldd.stdout ?? "").matchAll(/^\s*(\S+) => not found$/gm)].map((m) => m[1] as string);
  return all.length > 0 ? all : named;
}

/** For people: the missing libraries, the first few by name when there are many. */
export function missingLibrariesText(missing: string[]): string {
  const names =
    missing.length > 6 ? `${missing.slice(0, 5).join(", ")} and ${missing.length - 5} more` : missing.join(", ");
  return `This computer is missing system libraries Chrome needs (${names}). Install them on it, then try again.`;
}

/**
 * The uids listening on `port` where Chrome's 127.0.0.1 would be, from `ss -Htln -e` (ss leaves root's uid out, read
 * as 0). ss prints a dual-stack IPv6 wildcard as `*`, which holds 127.0.0.1, and a v6-only one as `[::]`, which doesn't.
 */
export function listenerUidsIn(ssOutput: string, port: number): number[] {
  return ssOutput
    .split("\n")
    .filter((line) => {
      const cols = line.trim().split(/\s+/);
      const local = cols[3] ?? "";
      return (
        cols[0] === "LISTEN" &&
        /^(127\.0\.0\.1|0\.0\.0\.0|\*):\d+$/.test(local) &&
        Number(local.slice(local.lastIndexOf(":") + 1)) === port
      );
    })
    .map((line) => Number(/\buid:(\d+)\b/.exec(line)?.[1] ?? 0));
}

/** `listenerUidsIn` on this computer now, or null when ss can't say. */
function listenerUids(port: number): number[] | null {
  const result = spawnSync("ss", ["-Htln", "-e"], { encoding: "utf8", timeout: 1000 });
  return result.status === 0 ? listenerUidsIn(result.stdout ?? "", port) : null;
}

/** Another program holds an agent's fixed debugging port (system mode): what follows `CHROME_FAILURES.start`. */
export const portTakenText = (port: number) =>
  `Another program on this computer listens on port ${port}, which this agent's browser needs. Move that program to another port or stop it (sudo ss -tlnp 'sport = :${port}' shows which), then try again.`;

/**
 * Starts Chrome and waits for its debugging port (Chrome writes it to
 * `<profile>/DevToolsActivePort` with `--remote-debugging-port=0`, its
 * browser endpoint on the next line).
 */
export async function launchChrome(
  exe: string,
  args: string[],
  profile: string,
  env?: Record<string, string>,
  start: Spawn = spawn,
  portListeners: (port: number) => number[] | null = listenerUids,
  uid = process.getuid?.(),
  startMs = CHROME_START_MS,
): Promise<OwnChrome> {
  const portFile = path.join(profile, "DevToolsActivePort");
  const fixedPort = Number(args.find((arg) => arg.startsWith("--remote-debugging-port="))?.split("=")[1] ?? 0);
  if (!Number.isInteger(fixedPort) || fixedPort < 0 || fixedPort > 65_535) {
    throw new ChromeStartError("Invalid Chrome debugging port", "");
  }
  const ownsPort = (port: number) => {
    const uids = portListeners(port);
    return uid !== undefined && !!uids?.length && uids.every((u) => u === uid);
  };
  const holders = fixedPort ? (portListeners(fixedPort) ?? []).filter((u) => u !== uid) : [];
  if (holders.length) {
    throw new ChromeStartError(
      `Chrome's debugging port ${fixedPort} is taken by uid ${holders.join(", ")}`,
      "",
      [],
      false,
      portTakenText(fixedPort),
    );
  }
  await rm(portFile, { force: true });
  const child = start(exe, args, { stdio: ["ignore", "ignore", "pipe"], windowsHide: true, ...(env ? { env } : {}) });
  behindPerson(child);
  let output = "";
  let started = false;
  // Read for as long as Chrome runs, since a full pipe would stall it; only what it says while starting is kept.
  child.stderr?.on("data", (chunk: Buffer) => {
    if (!started) output = (output + chunk.toString()).slice(-4000);
  });
  const outputClosed = new Promise<void>((resolve) => {
    if (child.stderr) child.stderr.once("close", () => resolve());
    else resolve();
  });
  const events = child as unknown as EventEmitter;
  let gone = false;
  const exited = new Promise<void>((resolve) => {
    events.once("exit", () => {
      gone = true;
      resolve();
    });
    events.once("error", () => {
      gone = true;
      resolve();
    });
  });
  const kill = () => {
    if (gone) return;
    try {
      child.kill("SIGTERM");
    } catch {
      return;
    }
    const timer = setTimeout(() => {
      if (gone) return;
      try {
        child.kill("SIGKILL");
      } catch {
        // gone
      }
    }, CHROME_KILL_MS);
    (timer as { unref?: () => void }).unref?.();
  };
  const deadline = Date.now() + startMs;
  while (Date.now() < deadline) {
    if (gone) {
      // Its last words can arrive after its exit; a process it started may hold the pipe open, so not for long.
      await Promise.race([outputClosed, new Promise((r) => setTimeout(r, 500))]);
      const detail = output.trim();
      const missing = missingLibraries(exe, output);
      if (missing.length > 0) {
        throw new ChromeStartError(missingLibrariesText(missing), `missing ${missing.join(", ")}: ${detail}`, missing);
      }
      // 21 is Chrome's exit code for a profile another Chrome holds (RESULT_CODE_PROFILE_IN_USE).
      const inUse = child.exitCode === 21;
      const exit = chromeExitText(child.exitCode, child.signalCode);
      throw new ChromeStartError(
        `Chrome closed while starting (${inUse ? "another Chrome is using this profile, " : ""}${exit})`,
        detail,
        [],
        inUse,
        chromeExitCause(child.exitCode, child.signalCode),
      );
    }
    // Chromium writes DevToolsActivePort only for port 0. For a fixed, preguarded
    // port, wait for its HTTP endpoint and retain the browser websocket path.
    let port = fixedPort;
    let wsPath = "";
    if (fixedPort && ownsPort(fixedPort)) {
      try {
        const reply = await fetch(`http://127.0.0.1:${fixedPort}/json/version`, {
          signal: AbortSignal.timeout(300),
        });
        if (reply.ok) {
          const version = (await reply.json()) as { webSocketDebuggerUrl?: unknown };
          if (typeof version.webSocketDebuggerUrl === "string") {
            const url = new URL(version.webSocketDebuggerUrl);
            if (url.hostname === "127.0.0.1" && Number(url.port) === fixedPort) wsPath = url.pathname;
          }
        }
      } catch {
        // Chrome has not opened the endpoint yet.
      }
    } else if (!fixedPort) {
      const text = await readFile(portFile, "utf8").catch(() => "");
      const [first = "", second = ""] = text.split("\n");
      port = Number(first);
      wsPath = second.trim();
    }
    const validPath = /^\/devtools\/browser\/[\w-]+$/.test(wsPath);
    if (
      Number.isInteger(port) &&
      port > 0 &&
      port < 65536 &&
      (!fixedPort || (port === fixedPort && validPath && ownsPort(fixedPort)))
    ) {
      if (!child.pid) break;
      started = true;
      return {
        pid: child.pid,
        port,
        boot: randomUUID(),
        kill,
        exited,
        ...(validPath ? { wsPath } : {}),
      };
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  kill();
  // Gone before anyone starts another Chrome on this profile: one still running would hold it.
  await exited;
  throw new ChromeStartError(
    "Chrome didn't open its debugging port in time",
    output.trim(),
    [],
    false,
    `It was still starting after ${Math.round(startMs / 1000)} seconds: this computer is busy. Try again in a minute.`,
    true,
  );
}

/** Keys pressed and released at once: `press` fills in their codes and text. */
const DISCRETE_KEYS = new Set([
  "Enter",
  "Tab",
  "Backspace",
  "Escape",
  "Delete",
  "ArrowLeft",
  "ArrowUp",
  "ArrowRight",
  "ArrowDown",
  "Home",
  "End",
  "PageUp",
  "PageDown",
  " ",
]);
const MODIFIER_KEYS = new Set(["Alt", "Control", "Meta", "Shift"]);
/** CDP's bit for each mouse button in `buttons`. */
const BUTTON_BITS = { none: 0, left: 1, right: 2, middle: 4 } as const;
/** CDP's modifier bits, as `press` spells a chord (`Control+a`). */
const CHORD = [
  [1, "Alt"],
  [2, "Control"],
  [4, "Meta"],
  [8, "Shift"],
] as const;

/** Where a person's pointer is, and which mouse buttons and modifier keys they hold, per stream. */
export interface InputState {
  pointer?: { x: number; y: number };
  /** The mouse buttons down, as CDP's mask (left 1, right 2, middle 4). */
  buttons?: number;
  held: Set<string>;
  /** While the person drags: when they made its last event (`at`, their clock) and when it went to the page. */
  drag?: { at: number; sent: number };
}

/** Agent commands the runner does with a pointer path, a held button and typed keys (`humanSteps`). */
const HUMAN_COMMANDS = new Set(["click", "dblclick", "hover", "fill", "type"]);
/** What the pointer does where each of them takes it, for whoever watches (`browser.pointer`). */
const POINTER_ACTS: Record<string, AgentPointerAct> = {
  click: "click",
  dblclick: "double",
  fill: "type",
  type: "type",
};
/**
 * Where a page change starts in Chrome's toolbar on the agent's desktop, from the page's top left corner there: the
 * toolbar's row 24 px above the page, the back, forward and reload buttons from its left, the address bar after them.
 * Chrome at scale 1, as it draws on the agent's desktop.
 */
const TOOLBAR = { y: -24, back: 23, forward: 58, reload: 95, address: 200 } as const;
/** What the pointer does on the toolbar for each page change: an address opens, a button is clicked. */
const TOOLBAR_GOES: Record<string, { at: Exclude<keyof typeof TOOLBAR, "y">; act: AgentPointerAct }> = {
  ...Object.fromEntries([...NAVIGATIONS].map((c) => [c, { at: "address", act: "open" } as const])),
  back: { at: "back", act: "click" },
  forward: { at: "forward", act: "click" },
  reload: { at: "reload", act: "click" },
};
/** `scroll <way>`'s pointer, for whoever watches. */
const SCROLL_WAYS: Record<string, AgentPointerAct> = {
  up: "scroll-up",
  down: "scroll-down",
  left: "scroll-left",
  right: "scroll-right",
};
/** Agent commands that may leave a mouse button down when a person's taking control cuts them off. */
const POINTER_COMMANDS = new Set([...HUMAN_COMMANDS, "mouse", "drag"]);
/** What `agent-browser` answers to each when the runner did it itself. */
const HUMAN_DONE: Record<string, string> = { click: "clicked", hover: "hovered", fill: "filled" };
/** Chrome starts in a row that close while starting before the next ones answer at once for `START_COOL_MS`. */
const START_FAILS = 3;
const START_COOL_MS = 60_000;
/** A command that timed out. The apps match these words (`browserNoAnswerMessage`): keep them. */
const NO_ANSWER = "The browser didn't answer";
/**
 * A whole `browser.act` or `browser.batch` under one deadline (`deadlined`): the step it is on, and the signal that
 * stops whatever runs in it once that deadline passes.
 */
interface Deadline {
  signal: AbortSignal;
  step: string;
}
/** A deadline's step as the agent tells it; a command's own step is its name. */
const STUCK_STEPS: Record<string, string> = {
  install: "getting the browser ready",
  queued: "waiting behind the agent's earlier browser command",
  desktop: "starting the agent's desktop",
  launch: "starting Chrome",
  tabs: "listing the tabs",
};
/** A deadline that passed (`deadlined`): the server words it for the agent (`runnerFailureText`). */
const STUCK_CODE = "browser_stuck";
/**
 * `agent-browser`'s CLI stops waiting for its daemon after a read timeout (30 s, or a wait's own timeout plus 10 s):
 * the socket read fails with EAGAIN (os error 11 on Linux, 35 on macOS) or WSAETIMEDOUT (10060 on Windows), checked
 * in 0.42.0's source. Its daemon is still held by Chrome (a page that hung), and every command after it waits behind
 * that and fails the same way until that Chrome stops.
 */
const DAEMON_HELD = /\(os error (?:11|35|10060)\)|Resource temporarily unavailable|WouldBlock/;
/** What Chrome says of an `upload` aimed at something else than a file field (`uploadByPicker`). */
const NOT_A_FILE_FIELD = /not a file input/i;
/** The answer to a command whose browser stopped answering (`DAEMON_HELD`): its Chrome was stopped. */
const BROWSER_HUNG: BrowserAnswer = {
  success: false,
  data: null,
  error:
    "The browser stopped answering on that page for 30 seconds or more, so it was closed (its sign-ins stay). That step may or may not have happened. Your next browser command opens it again: open the page again and read it before going on. If the same page hangs again, tell the person it doesn't load in your browser.",
};
/**
 * `agent-browser` couldn't connect to Chrome: it does so before it runs the command, so nothing reached the page
 * (checked in 0.42.0's source). A connection lost under a command is worded otherwise, and is never one of these.
 */
const NOT_CONNECTED = /^CDP connection failed: /;
/** The answer to a command that needs a page when no browser is open. */
const NOT_OPEN: BrowserAnswer = {
  success: false,
  data: null,
  error: "The browser isn't open: open a page first",
};
/** It answered that no Chrome was there to run it: nothing happened. */
const neverRan = (a: BrowserAnswer) => a.error === NOT_OPEN.error || NOT_CONNECTED.test(a.error ?? "");
/** The answer to a command a person's taking control cut short (`stopInput`). */
const TOOK_OVER: BrowserAnswer = {
  success: false,
  data: null,
  error:
    "A person took control of your browser, so this stopped where it was. What it typed so far stays in the field: don't type it again, read the page before going on.",
};
/**
 * The answer to a command that came while a person drives the browser (its live view in control): it never reached
 * the browser, whose one-at-a-time queue the person's clicks and keys go through too.
 */
const PERSON_DRIVING: BrowserAnswer = {
  success: false,
  data: null,
  code: "person_in_control",
  error:
    "A person has control of your browser now, so this didn't run. Nothing of yours runs in it until they hand it back: read the page again then.",
};
/** What one command of a batch costs on its own (measured on a loaded Linux VPS): taken off each pointer step's wait. */
const BATCH_STEP_MS = 8;
/**
 * A dialog opened by a held press stops the release's answer, and `agent-browser` only gives up on it after 30 s (its
 * own `click` watches for the dialog, `mouse up` doesn't): the batch outlasts that, to hear why.
 */
const HELD_PRESS_MS = 33_000;
/** The answer to an action whose tab closed since the agent last had an answer: the one now in its place isn't what it saw. */
const tabGone = (url: string | undefined): BrowserAnswer => ({
  success: false,
  data: null,
  error: `The tab you were working in was closed, so this didn't run. Your browser is now on ${url ? tabLabel(url) : "another tab"}: read that page before going on.`,
});
/** Commands that need no page showing: they change which tab it is, or only wait. */
const NO_PAGE = new Set(["tab", "wait", "dialog", "agentes:viewport"]);
const VIEWPORT = "[window.innerWidth, window.innerHeight]";
/**
 * The same, then where the page's top left corner is on the screen: a window on the agent's desktop has its bars
 * above the page and a frame as thick on each side as the widths differ. For `desktop.pointer` only.
 */
const VIEWPORT_ON_SCREEN =
  "[innerWidth, innerHeight, screenX + (outerWidth - innerWidth) / 2, screenY + outerHeight - innerHeight - (outerWidth - innerWidth) / 2]";
/** The page's corner on the screen out of `VIEWPORT_ON_SCREEN`'s answer, when it is there. */
const screenCorner = (seen: unknown[]): Point | undefined =>
  typeof seen[2] === "number" && typeof seen[3] === "number" ? { x: seen[2], y: seen[3] } : undefined;

/** A page's size in its own pixels, or null when what was read isn't one. */
function pageSize(width: unknown, height: unknown): { width: number; height: number } | null {
  const w = Math.round(Number(width));
  const h = Math.round(Number(height));
  return Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0 ? { width: w, height: h } : null;
}

/**
 * Run before every `snapshot`: a button or link with no words of its own (an icon, or an icon font's ligature such as
 * "content_copy") gets an `aria-label` from what names it to a person, so the snapshot shows its name. Chrome's
 * accessible name already takes `aria-label` and a bare `title`; the snapshot leaves out the description, which is
 * where a tooltip (`aria-describedby`, `data-tooltip`, a framework's tooltip attribute) puts "Copy SHA-256". Open
 * shadow roots too. Answers how many it named.
 */
export const NAME_CONTROLS = `(() => {
  const CONTROLS = 'button,a[href],[role="button"],[role="link"],[role="menuitem"],[role="tab"],[role="switch"],[role="checkbox"],[role="option"],input[type="button"],input[type="submit"],input[type="image"]';
  const TIPS = ["data-tooltip", "data-tooltip-text", "data-title", "data-original-title", "data-tip", "data-tooltip-content", "data-tippy-content", "data-bs-original-title", "tooltip", "mattooltip", "materialtooltip", "ng-reflect-message", "aria-description", "title"];
  const clean = (s) => String(s || "").replace(/\\s+/g, " ").trim();
  const roots = [document];
  let named = 0;
  for (let i = 0; i < roots.length && i < 100; i++) {
    const root = roots[i];
    for (const e of root.querySelectorAll("*")) if (e.shadowRoot) roots.push(e.shadowRoot);
    for (const e of root.querySelectorAll(CONTROLS)) {
      if (e.hasAttribute("aria-label") || e.hasAttribute("aria-labelledby")) continue;
      const text = clean(e.textContent);
      const ligature = /^[a-z0-9_]+$/.test(text) && e.querySelector('[class*="icon" i],[class*="symbol" i]');
      if (text && !ligature) continue;
      if (!text && e.querySelector('img[alt]:not([alt=""])')) continue;
      const byId = (id) => (root.getElementById ? root.getElementById(id) : null) || document.getElementById(id);
      let label = clean(clean(e.getAttribute("aria-describedby")).split(" ").map((id) => (id && byId(id) ? byId(id).textContent : "")).join(" "));
      for (const a of TIPS) if (!label) label = clean(e.getAttribute(a));
      if (!label) label = clean(e.querySelector("svg title") && e.querySelector("svg title").textContent);
      if (!label) continue;
      e.setAttribute("aria-label", label.slice(0, 150));
      named++;
    }
  }
  return named;
})()`;

/** A script's test for what `e` is: a field that takes keys. */
const TEXT_FIELD = `(e.isContentEditable || e.tagName === "TEXTAREA" || (e.tagName === "INPUT" && /^(text|search|email|url|tel|password|number)$/.test(e.type)))`;

/** A script's test for the control `n` belongs to: a point on another one than the element's middle isn't the element. */
const OWN_CONTROL = `n && n.closest("a, button, input, select, textarea, summary, [role], [onclick]")`;

/**
 * A script for the page, run with the pointer at `at`, right before the press: the path takes a moment, and what it
 * crossed or a scroll still running may have moved things. It throws unless what is there is the element or inside
 * it, in the top page, on the same control as the element's middle (a card's own delete button isn't the card), and,
 * for `typing`, a field that takes keys. A press there then lands where the agent meant; anything else (a banner over
 * it, a date picker) goes the plain way, which reports a covering element itself. Nothing says which element the
 * agent's ref is, so it is found by its box: an element inside a frame has its box in that frame's coordinates, and
 * nothing the top page has at that point has that box, so it goes the plain way too.
 */
export function hitCheckScript(at: Point, box: Box, typing: boolean): string {
  const [left, top, right, bottom] = [box.x, box.y, box.x + box.width, box.y + box.height];
  const [cx, cy] = [box.x + box.width / 2, box.y + box.height / 2];
  return `(() => { if (window !== top) throw new Error("agentes:frame"); const own = (n) => ${OWN_CONTROL}; const near = (a, b) => Math.abs(a - b) <= 1; const e = document.elementFromPoint(${at.x}, ${at.y}); let n = e; while (n) { const r = n.getBoundingClientRect(); if (near(r.left, ${left}) && near(r.top, ${top}) && near(r.right, ${right}) && near(r.bottom, ${bottom})) break; n = n.parentElement; } if (!n || /^I?FRAME$/.test(e.tagName) || own(e) !== own(document.elementFromPoint(${cx}, ${cy}))) throw new Error("agentes:covered"); ${typing ? `if (!${TEXT_FIELD}) throw new Error("agentes:not_text");` : ""} return true; })()`;
}

/**
 * Whether the text just put in landed: `Input.insertText` answers the same when it didn't. Asked after it, since text
 * goes into a field that lost the focus but kept its selection (a button was clicked), and the focus comes back with
 * it. A frame's focus is the frame's own, so it counts.
 */
const TAKES_TEXT = `(() => { let e = document.activeElement; while (e && e.shadowRoot && e.shadowRoot.activeElement) e = e.shadowRoot.activeElement; return !!e && (document.designMode === "on" || /^(I?FRAME|OBJECT|EMBED)$/.test(e.tagName) || ${TEXT_FIELD}); })()`;

/**
 * What the person's copy or cut keys take on the page: the focused field's selected text (never a password field's,
 * which the page itself won't copy), else the page's selection, through shadow roots and same-origin frames.
 */
const SELECTED_TEXT = `(() => { let d = document; let e = d.activeElement; for (;;) { while (e && e.shadowRoot && e.shadowRoot.activeElement) e = e.shadowRoot.activeElement; const inner = e && /^I?FRAME$/.test(e.tagName) ? e.contentDocument : null; if (!inner) break; d = inner; e = d.activeElement; } if (e && e.type === "password") return ""; const text = e && typeof e.selectionStart === "number" && typeof e.value === "string" ? e.value.slice(e.selectionStart, e.selectionEnd) : String(d.getSelection() ?? ""); return text.slice(0, ${BROWSER_LIMITS.copiedText}); })()`;

/** Whether the focus is on a field, before keys go out: anywhere else they would be the page's shortcuts. */
const FOCUSED_FIELD = `(() => { const e = document.activeElement; if (!e || !${TEXT_FIELD}) throw new Error("agentes:not_text"); return true; })()`;

/**
 * What `fill` does once its field at `at` is clicked: selects what it holds, so the first key replaces it. Clearing
 * it the way `agent-browser fill` does sends the page an `input` event no key made (`isTrusted` false). Throws when
 * the focus isn't on that field (a disabled one takes no click): the keys would go to another.
 */
export function selectFieldScript(at: Point): string {
  return `(() => { const e = document.activeElement; const h = document.elementFromPoint(${at.x}, ${at.y}); if (!e || !h || !(e === h || e.contains(h)) || !${TEXT_FIELD}) throw new Error("agentes:not_focused"); if (e.select) e.select(); else getSelection().selectAllChildren(e); return true; })()`;
}

/** One character as a key press (`fill` puts line breaks and tabs in as text, `type` presses them). */
function keyCommand(ch: string, fill: boolean): string[] {
  if (/^[!-~]$/.test(ch)) return ["press", ch];
  if (ch === " ") return ["press", "Space"];
  if (!fill && (ch === "\n" || ch === "\r")) return ["press", "Enter"];
  if (!fill && ch === "\t") return ["press", "Tab"];
  // Not on a US keyboard: in as text, as `agent-browser type` does.
  return ["keyboard", "inserttext", ch];
}

/** `text` key by key with a person's gaps, as `agent-browser` batch commands. */
function keysFor(text: string, fill: boolean, rng: () => number): string[][] {
  const delays = typingDelays(text, rng);
  return [...text].flatMap((ch, i) => [["wait", String(delays[i])], keyCommand(ch, fill)]);
}

/** A pointer path as `agent-browser` batch commands. */
const moveCommands = (path: PathPoint[]) =>
  path.map((p) => [
    "mouse",
    "move",
    String(p.x),
    String(p.y),
    "--steps",
    "1",
    "--duration",
    String(Math.max(1, p.ms - BATCH_STEP_MS)),
  ]);

/** About how long a batch of these commands takes. */
const batchMs = (commands: string[][]) =>
  commands.reduce(
    (ms, c) =>
      ms + BATCH_STEP_MS + (c[0] === "wait" ? Number(c[1]) : c[0] === "mouse" && c[1] === "move" ? Number(c[7]) : 0),
    0,
  );

/**
 * An agent's `click`, `dblclick`, `hover`, `fill` or `type` as a person does it, as `agent-browser` batch
 * commands, given the element's box and the viewport (`human-input.ts`): the pointer goes along a path from
 * `from` to a point inside the box; a click holds the button; `fill` clicks the field, selects what it holds
 * and types over it key by key, `type` focuses it and types. `check`, when there is one, runs between `moves` and
 * `act`: when it throws, the command as the agent gave it goes instead. Text too long to type goes in at once.
 */
export function humanSteps(
  command: string,
  args: string[],
  box: Box,
  view: { width: number; height: number },
  from: Point | undefined,
  rng: () => number,
  straight = false,
): { to: Point; check: string[] | null; moves: string[][]; act: string[][] } {
  const [selector = "", text = ""] = args;
  const to = pointInBox(box, rng);
  const moves = moveCommands(
    pointerPath(from ?? startPoint(to, view, rng), to, rng, {
      size: Math.min(box.width, box.height),
      bounds: view,
      straight,
    }),
  );
  const press = () => [
    ["mouse", "down"],
    ["wait", String(holdMs(rng))],
    ["mouse", "up"],
  ];
  const typed = (command === "fill" || command === "type") && [...text].length <= HUMAN.typeMaxChars;
  const check = ["eval", hitCheckScript(to, box, typed)];
  if (command === "click") return { to, check, moves, act: press() };
  if (command === "hover") return { to, check, moves, act: [] };
  if (!typed) return { to, check: null, moves, act: [[command, ...args]] };
  const keys = keysFor(text, command === "fill", rng);
  const erase = text ? [] : [["press", "Backspace"]];
  const act =
    command === "fill"
      ? [...press(), ["eval", selectFieldScript(to)], ...keys, ...erase]
      : [["focus", selector], ...keys];
  return { to, check, moves, act };
}

/** A batch's answers, one per command it ran. */
function batchResults(out: BrowserAnswer): unknown[] | null {
  if (Array.isArray(out.data)) return out.data;
  return isRecord(out.data) && Array.isArray(out.data.results) ? out.data.results : null;
}

const failedStep = (r: unknown) => !isRecord(r) || r.success !== true;

/** One command's result in a batch as the answer it gives on its own. */
const stepAnswer = (r: unknown): BrowserAnswer =>
  isRecord(r)
    ? {
        success: r.success === true,
        data: r.result ?? null,
        ...(typeof r.error === "string" && r.error ? { error: r.error } : {}),
        ...(typeof r.code === "string" && r.code ? { code: r.code } : {}),
      }
    : { success: false, data: null, error: NO_ANSWER };

/** The longest gap a drag keeps between two of its events: a pause longer than this plays shorter. */
export const DRAG_GAP_MAX_MS = 100;
/** The furthest a drag's gaps may put an event behind the time its batch reached the computer. */
export const DRAG_LAG_MAX_MS = 1000;

/**
 * How long to wait before `e` goes to the page so a drag keeps the gaps the person made between its
 * events: the server sends input in batches and a slow link bunches them, and a slider handed a whole
 * drag at once jumps to its end. Never past `until`: the sender writes `at`, and 100 ms gaps alone would
 * let one batch hold the queue for seconds. Notes `e` as sent once that wait is over. Clicks and anything
 * else go at once.
 */
export function dragDelay(
  e: BrowserInputEvent,
  state: InputState,
  now: number,
  until = Number.POSITIVE_INFINITY,
): number {
  if (e.kind !== "mouse" || e.type === "mouseWheel") return 0;
  const drag = state.drag;
  const wait = Math.min(
    drag && e.at !== undefined && e.type !== "mousePressed"
      ? Math.max(0, drag.sent + Math.min(Math.max(e.at - drag.at, 0), DRAG_GAP_MAX_MS) - now)
      : 0,
    Math.max(0, until - now),
  );
  // A press starts a drag and a release ends it; a move with no press before it is the pointer hovering.
  state.drag =
    e.at === undefined || e.type === "mouseReleased" || (e.type === "mouseMoved" && !drag)
      ? undefined
      : { at: e.at, sent: now + wait };
  return wait;
}

/**
 * One person's input event as commands for `agent-browser`'s relay
 * (`POST /api/command` on the stream port). The daemon runs each on the
 * active tab and answers once Chrome has it, unlike the stream socket, whose
 * input goes to the tab it attached to and is never confirmed. Keys go
 * through `press` (it fills in codes and text); a modifier held on its own is
 * a raw key-down/up pair; a tap from the phone is a left click. Every mouse
 * command says which buttons are down (`buttons`, which the daemon passes to
 * Chrome as given), so a move after a press reaches the page as a drag.
 */
export function relayCommands(e: BrowserInputEvent, state: InputState): Record<string, unknown>[] {
  switch (e.kind) {
    case "mouse": {
      const button = e.button ?? (e.type === "mouseMoved" || e.type === "mouseWheel" ? "none" : "left");
      // A release that never came (dropped on the way, or control that ended mid-press) is sent first, where the
      // pointer was: before a new press of that button, or a move that says no button is down.
      const lost =
        (state.buttons ?? 0) &
        (e.type === "mousePressed" ? BUTTON_BITS[button] : e.type === "mouseMoved" && e.button === "none" ? ~0 : 0);
      if (lost) return [...releaseHeld(state, lost), ...relayCommands(e, state)];
      state.pointer = { x: e.x, y: e.y };
      if (e.type === "mousePressed") state.buttons = (state.buttons ?? 0) | BUTTON_BITS[button];
      else if (e.type === "mouseReleased") state.buttons = (state.buttons ?? 0) & ~BUTTON_BITS[button];
      return [
        {
          action: "input_mouse",
          type: e.type,
          x: e.x,
          y: e.y,
          button,
          buttons: state.buttons ?? 0,
          clickCount: e.clickCount ?? (e.type === "mousePressed" || e.type === "mouseReleased" ? 1 : 0),
          deltaX: e.deltaX ?? 0,
          deltaY: e.deltaY ?? 0,
          modifiers: e.modifiers ?? 0,
        },
      ];
    }
    case "touch": {
      const at = e.touchPoints[0] ?? state.pointer;
      if (!at) return [];
      const mouse = (
        type: "mouseMoved" | "mousePressed" | "mouseReleased",
        button: "none" | "left",
        clickCount: number,
      ) =>
        relayCommands(
          {
            kind: "mouse",
            type,
            x: at.x,
            y: at.y,
            button,
            clickCount,
            ...(e.modifiers ? { modifiers: e.modifiers } : {}),
          },
          state,
        );
      if (e.type === "touchStart") return [...mouse("mouseMoved", "none", 0), ...mouse("mousePressed", "left", 1)];
      if (e.type === "touchMove") return mouse("mouseMoved", "left", 0);
      return mouse("mouseReleased", "left", 1);
    }
    case "key": {
      if (e.type === "char") return e.text ? [{ action: "keyboard", subaction: "insertText", text: e.text }] : [];
      if (MODIFIER_KEYS.has(e.key)) {
        if (e.type === "keyDown") state.held.add(e.key);
        else if (!state.held.delete(e.key)) return [];
        return [{ action: "input_keyboard", type: e.type, key: e.key, ...(e.code ? { code: e.code } : {}) }];
      }
      // `press` sends the whole key-down/up pair: the key-up has nothing left to do.
      if (e.type === "keyUp") return [];
      if (!DISCRETE_KEYS.has(e.key) && [...e.key].length !== 1) return [];
      const mods = e.modifiers ?? 0;
      // Shift with one character is that character, already in its shifted form.
      const chord = mods === 8 && [...e.key].length === 1 ? [] : CHORD.filter(([bit]) => mods & bit).map(([, n]) => n);
      return [{ action: "press", key: [...chord, e.key].join("+") }];
    }
    case "text":
      return [{ action: "keyboard", subaction: "insertText", text: e.text }];
  }
}

/** The mouse buttons in `mask` that `state` still holds, let go where the pointer is. */
function releaseHeld(state: InputState, mask = ~0): Record<string, unknown>[] {
  const at = state.pointer;
  if (!at) return [];
  return (["left", "right", "middle"] as const)
    .filter((b) => (state.buttons ?? 0) & mask & BUTTON_BITS[b])
    .flatMap((button) => relayCommands({ kind: "mouse", type: "mouseReleased", x: at.x, y: at.y, button }, state));
}

/** One DevTools call on a tab's own socket (`PageLink`). */
export interface PageCall {
  method: string;
  params: Record<string, unknown>;
}

/** Virtual key codes of the keys `press` names (`agent-browser`'s `named_key_info`, 0.39.1). */
const NAMED_KEYS: Record<string, [key: string, code: string, keyCode: number]> = {
  enter: ["Enter", "Enter", 13],
  return: ["Enter", "Enter", 13],
  tab: ["Tab", "Tab", 9],
  escape: ["Escape", "Escape", 27],
  esc: ["Escape", "Escape", 27],
  backspace: ["Backspace", "Backspace", 8],
  delete: ["Delete", "Delete", 46],
  arrowup: ["ArrowUp", "ArrowUp", 38],
  arrowdown: ["ArrowDown", "ArrowDown", 40],
  arrowleft: ["ArrowLeft", "ArrowLeft", 37],
  arrowright: ["ArrowRight", "ArrowRight", 39],
  home: ["Home", "Home", 36],
  end: ["End", "End", 35],
  pageup: ["PageUp", "PageUp", 33],
  pagedown: ["PageDown", "PageDown", 34],
  space: [" ", "Space", 32],
  " ": [" ", "Space", 32],
};
/** A US layout's punctuation keys: their `code` and virtual key code (as `agent-browser` and Playwright have them). */
const PUNCTUATION: [chars: string, code: string, keyCode: number][] = [
  [";:", "Semicolon", 186],
  ["=+", "Equal", 187],
  [",<", "Comma", 188],
  ["-_", "Minus", 189],
  [".>", "Period", 190],
  ["/?", "Slash", 191],
  ["`~", "Backquote", 192],
  ["[{", "BracketLeft", 219],
  ["\\|", "Backslash", 220],
  ["]}", "BracketRight", 221],
  ["'\"", "Quote", 222],
];
/** The modifier keys' own codes, for a modifier held down or let go on its own. */
const MODIFIER_CODES: Record<string, number> = { Shift: 16, Control: 17, Alt: 18, Meta: 91 };
/** The text a named key types (one character types itself). */
const KEY_TEXT: Record<string, string> = { Enter: "\r", Tab: "\t" };
const CHORD_BITS: Record<string, number> = { alt: 1, control: 2, ctrl: 2, meta: 4, cmd: 4, command: 4, shift: 8 };

/** A key `press` names, as DevTools takes it: key, code, virtual key code. */
function keyInfo(name: string): [key: string, code: string, keyCode: number] {
  const named = NAMED_KEYS[name.toLowerCase()];
  if (named) return named;
  const chars = [...name];
  if (chars.length !== 1) return [name, name, 0];
  const ch = name;
  if (/^[a-z]$/i.test(ch)) return [ch, `Key${ch.toUpperCase()}`, ch.toUpperCase().charCodeAt(0)];
  if (/^[0-9]$/.test(ch)) return [ch, `Digit${ch}`, ch.charCodeAt(0)];
  const p = PUNCTUATION.find(([set]) => set.includes(ch));
  return [ch, p?.[1] ?? "", p?.[2] ?? 0];
}

/**
 * The DevTools calls that do on the page what one relay command (`relayCommands`) asks `agent-browser` to do, the
 * way its 0.39.1 does it (`input_mouse`, `input_keyboard`, `keyboard insertText`, `press` with a chord, `evaluate`),
 * or null for anything else (it goes on the relay).
 */
export function pageCalls(command: Record<string, unknown>): PageCall[] | null {
  const num = (v: unknown, d = 0) => (typeof v === "number" && Number.isFinite(v) ? v : d);
  switch (command.action) {
    case "input_mouse":
      return [
        {
          method: "Input.dispatchMouseEvent",
          params: {
            type: command.type,
            x: num(command.x),
            y: num(command.y),
            button: command.button,
            buttons: num(command.buttons),
            clickCount: num(command.clickCount),
            deltaX: num(command.deltaX),
            deltaY: num(command.deltaY),
            modifiers: num(command.modifiers),
          },
        },
      ];
    case "keyboard":
      if (command.subaction !== "insertText" || typeof command.text !== "string") return null;
      return [{ method: "Input.insertText", params: { text: command.text } }];
    case "input_keyboard": {
      if (typeof command.key !== "string") return null;
      const keyCode = MODIFIER_CODES[command.key];
      return [
        {
          method: "Input.dispatchKeyEvent",
          params: {
            type: command.type,
            key: command.key,
            ...(typeof command.code === "string" ? { code: command.code } : {}),
            ...(keyCode ? { windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode } : {}),
          },
        },
      ];
    }
    case "press": {
      if (typeof command.key !== "string" || !command.key) return null;
      // "Control+a", "Shift+Enter": the modifiers, then what is left is the key ("+" alone is a key).
      const parts = command.key.split("+");
      let modifiers = 0;
      const rest: string[] = [];
      for (const part of parts) {
        const bit = parts.length > 1 ? CHORD_BITS[part.toLowerCase()] : undefined;
        if (bit) modifiers |= bit;
        else rest.push(part);
      }
      const name = modifiers === 0 || rest.length === 0 ? command.key : rest.join("+");
      const [key, code, keyCode] = keyInfo(name);
      // Control or Meta make it a command (select all, copy), not text.
      const typed = KEY_TEXT[key] ?? ([...key].length === 1 ? key : undefined);
      const text = modifiers & 6 ? undefined : typed;
      const base = {
        key,
        code,
        windowsVirtualKeyCode: keyCode,
        nativeVirtualKeyCode: keyCode,
        ...(modifiers ? { modifiers } : {}),
      };
      return [
        {
          method: "Input.dispatchKeyEvent",
          params: { type: "keyDown", ...base, ...(text ? { text, unmodifiedText: text } : {}) },
        },
        { method: "Input.dispatchKeyEvent", params: { type: "keyUp", ...base } },
      ];
    }
    case "evaluate":
      if (typeof command.script !== "string") return null;
      return [{ method: "Runtime.evaluate", params: { expression: command.script, returnByValue: true } }];
    default:
      return null;
  }
}

/**
 * A tab's own DevTools socket while a person drives it (`ws://127.0.0.1:<port>/devtools/page/<target>`): their input
 * goes there, beside `agent-browser`'s connection, never through its daemon (`PAGE_OPEN_MS`).
 */
interface PageLink {
  targetId: string;
  socket: StreamSocket;
  /** True once open; false when it couldn't open or closed. */
  ready: Promise<boolean>;
  open: boolean;
  /** When it failed to open (or closed): tried again only after `PAGE_RETRY_MS`. */
  failedAt?: number;
  nextId: number;
  waiting: Map<number, (answer: Record<string, unknown> | null) => void>;
}

/** A DevTools target id as Chrome makes them: anything else never goes into a socket's address. */
const TARGET_ID = /^[A-Za-z0-9_-]{1,128}$/;

/** The subset of a WebSocket the stream relay uses (a fake in tests). */
export interface StreamSocket {
  send(data: string): void;
  close(): void;
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
}

export interface BrowserManagerOptions {
  /** The runner's home: `bin/` for the downloaded binary, `browser/` for our config. */
  home: string;
  log: (line: string) => void;
  /** Sends a frame on the current connection; false when it is down. */
  send: (frame: RunnerFrame) => boolean;
  /** A secret delivered to the agent (ADR 0027), by name, with the one site it was sealed to, or null. */
  secret: (agent: AgentScope, name: string) => Promise<{ value: string; site: string | null; code?: true } | null>;
  /** The Vault's keys and redaction in this process (ADR 0144; default: the process's own, `runnerVault`). */
  vault?: RunnerVault;
  /** System mode: root preguards this UID's fixed CDP and stream listener ports. */
  fixedPorts?: BrowserPorts;
  /** Root-owned extension in system mode; absent uses the single-user runner home. */
  startPageDirectory?: string;
  startPageData?: (agent: AgentScope) => StartPageData;
  /** The language of the agent's person (`MachineAgent.locale`), for the pages people see in its browser. */
  locale?: (agent: AgentScope) => string | undefined;
  /** Restrict WebRTC to the configured network path, without Chrome managed policies. */
  privateNetwork?: () => boolean;
  /** Tests: how to start `agent-browser` (default: the sidecar or the downloaded binary). */
  command?: string[];
  /** The runner's executable (the sidecar sits next to it). */
  execPath?: string;
  fetch?: typeof fetch;
  /** Tests: the Chrome lookup. */
  chrome?: () => string | null;
  /** Tests: the version of the Chrome on disk (default: `chromeVersion`). */
  chromeVersion?: (exe: string) => string | null;
  /** Tests: the computer's home (a Mac's `~/Applications`). */
  userHome?: string;
  /** System mode: root installed Chrome, so a missing one is the installer's to fix, not the person's. */
  installedByRoot?: boolean;
  /**
   * Installs Google Chrome from Google when the computer has none (default: one, except with `installedByRoot` or a
   * test's `chrome`); false: none (system mode's root, whose agents' workers serve the browser).
   */
  chromeInstall?: ChromeInstaller | false;
  /** What `info` says changed since it was last read (a Chrome installed or removed, an install failing). */
  infoChanged?: (info: RunnerBrowserInfo) => void;
  /** Tests: the shared install's folder (default `SYSTEM_BROWSER_DIR`). */
  sharedDir?: string;
  maxSessions?: number;
  idleMs?: number;
  /**
   * The agent holds its browser (`keep_running`, ADR 0176): a page that must stay live, so meanwhile it is never
   * closed as idle or moved to or from the agent's desktop, and restarted for an update only once that waited a day.
   */
  kept?: (agentId: string) => boolean;
  now?: () => number;
  /** Tests: this boot of the computer (default: `bootId`). */
  bootId?: () => string;
  /** Tests: opens the session's stream socket. */
  connectStream?: (url: string) => StreamSocket;
  /** Tests: opens a tab's own DevTools socket, where a person's input goes (`PageLink`). */
  connectPage?: (url: string) => StreamSocket;
  /** Tests: how long an upload waits for the page to ask for a file (`uploadByPicker`). */
  pickerMs?: number;
  /** Tests: supplies CAPTCHA extraction without a live browser. Production uses the private loopback bridge. */
  captcha?: {
    detect: typeof detectCaptcha;
    apply: typeof applyCaptcha;
  };
  /** Tests: opens a Chrome's browser endpoint (its traffic and its pages that die). */
  connectDevtools?: (url: string) => StreamSocket;
  /**
   * The agent's slice's `memory.events` and the agents' (system mode): a page that died ran out of memory when one of
   * the agent's own processes was stopped for memory (its `oom_kill`, which counts its sub-slices' too) or an
   * allocation failed at the limit all agents share (theirs `oom`). Never their `max`: with their cache at that limit,
   * as it stays once they have filled it, it rises at every allocation.
   */
  memoryEvents?: { agent: string; agents: string };
  /** Tests: how long a new stream waits for Chrome's first frame (`FIRST_FRAME_MS`). */
  firstFrameMs?: number;
  /**
   * Whether an agent's next frame may come now (ADR 0040 §7.1): its live view has room for it, or it has none. When
   * it hasn't, the frame `agent-browser` sent is acknowledged only at `room` (its stream sends one at a time, the
   * newest, `pacing=ack`), so Chrome's pictures nobody would see are never relayed and parsed. Absent: always.
   */
  frameRoom?: (agentId: string) => boolean;
  /** Tests: how long one input command waits for the relay (`INPUT_TIMEOUT_MS`). */
  inputTimeoutMs?: number;
  /** Tests: how long a frame waits for `room` at most (`SOURCE_ACK_MS`). */
  sourceAckMs?: number;
  /** Tests: starts the agent's Chrome (default: `launchChrome`). */
  startChrome?: (exe: string, args: string[], profile: string, env?: Record<string, string>) => Promise<OwnChrome>;
  /** Tests: how long a Chrome started for Browser may take to show its window (`WINDOW_MS`), and to draw it. */
  windowMs?: number;
  windowDrawMs?: number;
  /** The agents' desktops (ADR 0058 §7; a worker's are root's): without them every Chrome is headless. */
  desktops?: Pick<DesktopSessions, "ensure" | "status"> &
    Partial<Pick<DesktopSessions, "inCall">> & { session(agentId: string): ChromeDisplay | null };
  /** Tests: whose window is in front on a desktop (default: `frontWindowPid`). */
  frontWindowPid?: typeof frontWindowPid;
  /** Tests: whether a pid left in `chromes.json` is still that Chrome (default: asks the system). */
  isOurChrome?: (pid: number, profile: string) => Promise<boolean>;
  /** Tests: when a process started (default: `processStartedAt`, Windows only). */
  startedAt?: (pid: number) => Promise<number | null>;
  /** What `states()` returns may have changed (the desktop app's tray shows it). */
  onChange?: () => void;
}

interface Stream {
  socket: StreamSocket;
  /** The daemon's stream port: frames on its socket, a person's input on its command relay. */
  port: number;
  mode: BrowserStreamMode;
  input: InputState;
  /** Input batches run one after another, in order. */
  inputQueue: Promise<unknown>;
  url?: string;
  /** The active tab's title, from the stream's tab list (cleared when the URL moves on). */
  title?: string;
  /** The active tab's DevTools target, from the stream's tab list: a person's input goes there (`page`). */
  targetId?: string;
  /** That tab's own DevTools socket, opened at the person's first input (`pageLink`). */
  page?: PageLink;
  /** The page's size in CSS pixels, from the stream's status. */
  viewport?: { width: number; height: number };
  /**
   * The size of the page its frames show, read from the tab itself while a person drives it (`measureShown`), for the
   * tab and picture size of `key`.
   */
  shown?: { key: string; width: number; height: number };
  /** The `key` being read now. */
  measuring?: string;
  /** A frame went out on this stream. */
  framed?: boolean;
  /** Closed by us (stop, mode off): no `ended` frame for an expected close. */
  closing: boolean;
  /** The `seq` of `agent-browser`'s frame not acknowledged yet: it sends no other until it is (`pacing=ack`). */
  owed: number | null;
  /** Acknowledges it anyway after `SOURCE_ACK_MS`, so the stream never stops for a lost word. */
  owedTimer: ReturnType<typeof setTimeout> | null;
  /** The last frame's `seq`: a frame without one is acknowledged as that (acknowledgements are cumulative). */
  lastSeq?: number;
}

/** What a frame says about the page besides its size: the active tab's address and title. */
/** The pointer is where the agent's `hover` left it. */
// ponytail: that stands for "a menu it opened is open"; asking the page (`:hover` up from the target) would tell for sure.
const stayed = (s: Session) => !!s.hovered && s.hovered === s.pointer;

/**
 * When Chrome captured a frame, in epoch ms (`BrowserFrameMetadata.capturedAt`), from its metadata's `timestamp`:
 * epoch seconds as CDP gives it, or milliseconds. Null when it is neither (absent, or a clock that isn't the epoch's).
 */
export function captureTime(raw: unknown): number | null {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return null;
  // Below 1e11 it is seconds (until the year 5138), else milliseconds; either way, before 2001 it isn't a capture's.
  const ms = raw < 1e11 ? raw * 1000 : raw;
  return ms >= 1e12 ? Math.round(ms) : null;
}

const pageMeta = (session: Session, stream: Stream) => ({
  ...(stream.url ? { url: stream.url } : {}),
  ...(stream.title ? { title: stream.title } : {}),
  ...(session.viewport ? { emulated: session.viewport.device } : {}),
});

interface Session {
  agent: AgentScope;
  agentId: string;
  name: string;
  folder: string;
  /** Commands run one at a time. */
  queue: Promise<unknown>;
  /** Commands in `queue` not finished yet. */
  queued?: number;
  lastUsed: number;
  stream?: Stream;
  /** A stream being opened: a second start (or a stop) waits for it instead of opening another socket. */
  streamOpening?: Promise<void>;
  /** When a command last succeeded (the browser was up then); null after an error or a close. */
  aliveAt: number | null;
  /** The Chrome the runner started for this agent, while it runs. */
  chrome?: OwnChrome;
  /** A Chrome being started: a second command waits for it. */
  chromeStarting?: Promise<OwnChrome>;
  /** The last web page it showed: a help request's browser that closed anyway opens again there. */
  url?: string;
  /** Its last Chrome ran on the agent's desktop. */
  headed?: boolean;
  /** When `agent-browser` last got a command: its own idle timeout counts from there, not from frames or input. */
  commandAt?: number;
  /** The agent's allowed sites at its last command: a reopened page must still be on them. */
  allowed?: string[];
  /** For the desktop app: the page's host, what the agent did last, and the conversation it was for. */
  host?: string;
  doing?: ControlBrowserDoing;
  /** When the agent's last command ran (not a person's input or a viewer). */
  actedAt?: number;
  link?: string;
  /** Where the agent's pointer was left on the page (`humanly`). */
  pointer?: Point;
  /** The viewport `pointer` was last said in (`pointerGoes`): a press on a point is said in it too. */
  pointerView?: { width: number; height: number };
  /** Where the page's corner was on the agent's desktop then, while its window is there. */
  pointerCorner?: Point;
  /** The Chrome whose tabs are hidden, and the next look while another app is in front (`hideTabs`). */
  tabsHidden?: OwnChrome;
  tabsLook?: ReturnType<typeof setTimeout>;
  /** The tab the agent works in, by target id (`workTab`); unknown until its first look, and after a person's turn. */
  tab?: string;
  /** `agent-browser`'s own name for that tab (`t3`), to send it back there at once (`goBack`). */
  tabName?: { id: string; name: string };
  /** The tabs open when `tab` was last checked: while they are the same, and none came or went, no other took its place. */
  tabsSeen?: string;
  /** What runs now is meant for `tab`: a tab nobody of the agent's opened meanwhile is left at once. */
  holding?: boolean;
  /** Which tab opened each one (null: none did), as its Chrome told. */
  openers: Map<string, string | null>;
  /** Where its `hover` left it. While that is still `pointer` (the same object), a menu it opened is taken to be open. */
  hovered?: Point;
  /**
   * The agent's `act` and `batch` calls queued or running, each ended when a person takes control (`stopInput`):
   * one under way stops, and one still waiting in the queue never runs.
   */
  calls: Set<AbortController>;
  /** The deadline of the `act` or `batch` running in the queue now: every `run` and tab listing in it stops with it. */
  deadline?: Deadline;
  /** Until when the daemon may still run an agent command that taking control cut off (`DAEMON_HOLD_MS`). */
  daemonBusyUntil?: number;
  /** How many agent (or server) commands are being performed now: only those make taking control wait (`takeOver`). */
  agentRunning?: number;
  /** How many `agent-browser` commands of this session are running now. */
  running?: number;
  /** When its `mouse down` went, while no `mouse up` followed. */
  pressedAt?: number;
  /** When its desktop last failed to start for it (`desktopFor`). */
  desktopFailedAt?: number;
  /** How many of its Chrome starts in a row closed while starting (`START_FAILS`). */
  startFails?: number;
  /** After `START_FAILS` of them: until when a start answers with the last one's error at once, and that error. */
  startCooling?: { until: number; error: RunnerError };
  /** How its page died since the agent last heard (`pageCrashed`), for its next action's answer. */
  crash?: PageCrash;
  /** How many times each tab's page died since the agent last heard of it. */
  crashes: Map<string, number>;
  /** The page size it emulates (`agentes:viewport`), on every Chrome it starts until changed back or closed. */
  viewport?: NonNullable<BrowserViewport>;
  /** Its `memory.events` when Chrome started or a page last died. */
  memory?: Record<string, number> | null;
  /** The version of Chrome its running Chrome was started from. */
  version?: string;
  /** The newer version on disk it restarts on, or restarted on: once per version. */
  updatedTo?: string;
  /** When a sweep first found a newer Chrome on disk than the one it runs (`updateDue`). */
  outdatedAt?: number;
  /** When a sweep last found someone watching it or a person's turn open on it. */
  heldAt?: number;
  /** When a secret or a Vault login was last typed in it: no picture of a page from before is kept (`picture`). */
  secretAt?: number;
  /** The GET guard stopped a request carrying a typed password since the agent last heard (ADR 0144). */
  guardBlocked?: boolean;
  /** Its tabs a tidy never closes, by target id: popups (sign-in windows) and the ones opened in a person's turn. */
  keptTabs?: Set<string>;
  /** What a tidy closed that the agent hasn't heard of yet (`tabLabel`). */
  tabsClosed?: string[];
  /** The tabs `recordTabs` last wrote, as written. */
  tabsRecorded?: string;
  /** When a sweep last tidied its tabs while it was kept and idle. */
  tidiedAt?: number;
  /** The agent's start page file, for its new tabs and, unless `reopenedPage`, the tab its Chrome started on. */
  startPage?: string;
  /** Its Chrome started on a page to open again. */
  reopenedPage?: boolean;
}

/** One Chrome in `chromes.json`. */
interface ChromeEntry {
  pid: number;
  profile: string;
  /** Headed: the display of the agent's desktop it is on. */
  display?: number;
  /** When it started (`processStartedAt`, Windows only): with the pid, which process it is. */
  started?: number;
}

/** What a command is, as the desktop app words it ("lendo a página", "preenchendo"). */
const DOING: Record<string, ControlBrowserDoing> = {
  open: "opening",
  back: "opening",
  snapshot: "reading",
  get: "reading",
  click: "clicking",
  dblclick: "clicking",
  fill: "filling",
  type: "typing",
  press: "typing",
  "agentes:type_secret": "typing",
  "agentes:type_vault": "typing",
  select: "choosing",
  check: "choosing",
  uncheck: "choosing",
  scroll: "scrolling",
  wait: "waiting",
  mouse: "clicking",
  keyboard: "typing",
  upload: "uploading",
  screenshot: "capturing",
  pdf: "capturing",
  tab: "tabs",
};

/** How a tidy closes tabs (`tidyTabs`). */
type TabsClosing = "all" | "idle" | "none";

/** A tab with nothing in it: the agent's start page, Chrome's new tab, a blank page. */
const isEmptyTab = (url: string) => url === "about:blank" || isStartPage(url);

/** One of Chrome's tabs, as its debugging endpoint lists it. */
interface Page {
  id: string;
  url: string;
  title?: unknown;
}

/** A tab as the agent is told of it: its host, `blank` when empty, else its kind of address (`chrome:`). */
export function tabLabel(url: string): string {
  if (isEmptyTab(url)) return "blank";
  return pageHost(url) ?? url.split(":")[0]?.slice(0, 20) ?? "";
}

/**
 * The tabs a computer that restarted or moved opens again, from its tabs in order (the one in front first): web pages
 * only (no start page, new tab or blank one), each address once, `BROWSER_TABS_KEPT` at most. An address longer than
 * `TAB_URL_CHARS` (state kept in its fragment) is left out, so the rest always fit in the record and on Chrome's
 * command line.
 */
export function tabsToReopen(urls: readonly unknown[]): string[] {
  const pages = urls.filter(
    (u): u is string => typeof u === "string" && u.length <= TAB_URL_CHARS && pageHost(u) !== null,
  );
  return [...new Set(pages.map((u) => new URL(u).href))].slice(0, BROWSER_TABS_KEPT);
}

/**
 * Where `recordTabs` keeps the agent's tabs: in its Chrome's profile, which the agent's tools never read
 * (`AGENT_BROWSER_PROFILE` in the command policy), like its cookies.
 */
const TABS_FILE = "agentes-tabs.json";
const TABS_FILE_BYTES = 64 * 1024;
const TAB_URL_CHARS = 2048;

/** `https://app.acme.example/trips` → `app.acme.example`; null for anything that isn't a web page. */
export function pageHost(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? u.host : null;
  } catch {
    return null;
  }
}

/** A conversation path we pass on to the app (`/org/…`), nothing else. */
const isLink = (v: unknown): v is string =>
  typeof v === "string" && v.length <= 500 && /^\/org\/[\w-]+\//.test(v) && !v.includes("//");

type ActRequest = Extract<MachineRequest, { op: "browser.act" }>;
type BatchRequest = Extract<MachineRequest, { op: "browser.batch" }>;

/** A command that passed the checks, ready to run. */
interface Prepared {
  command: string;
  args: string[];
  timeoutMs: number;
  tolerate?: boolean;
}

const allowedDomainsOf = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((d): d is string => typeof d === "string" && d.trim() !== "") : [];

/** A JPEG's size from its frame header (SOF0–SOF15, not DHT/JPG/DAC), or null. */
export function jpegSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < bytes.length) {
    if (bytes[i] !== 0xff) {
      i++;
      continue;
    }
    const marker = bytes[i + 1] as number;
    const length = ((bytes[i + 2] as number) << 8) | (bytes[i + 3] as number);
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      const height = ((bytes[i + 5] as number) << 8) | (bytes[i + 6] as number);
      const width = ((bytes[i + 7] as number) << 8) | (bytes[i + 8] as number);
      return width > 0 && height > 0 ? { width, height } : null;
    }
    i += 2 + length;
  }
  return null;
}

/** `screenshot --annotate`'s numbered elements, as the protocol carries them. */
export function captureMarks(v: unknown): MachineReplies["browser.capture"]["marks"] {
  if (!Array.isArray(v)) return [];
  const out: MachineReplies["browser.capture"]["marks"] = [];
  for (const a of v.slice(0, 500)) {
    if (!isRecord(a) || typeof a.ref !== "string" || !/^@?e\d{1,6}$/.test(a.ref) || !isRecord(a.box)) continue;
    const box = a.box;
    const n = (k: string) => (typeof box[k] === "number" ? (box[k] as number) : 0);
    out.push({
      ref: a.ref.replace(/^@/, ""),
      number: typeof a.number === "number" ? a.number : 0,
      role: typeof a.role === "string" ? a.role.slice(0, 64) : "",
      ...(typeof a.name === "string" ? { name: a.name.slice(0, 200) } : {}),
      box: { x: n("x"), y: n("y"), width: n("width"), height: n("height") },
    });
  }
  return out;
}

const exeName = (platform: string = process.platform) => `agent-browser${platform === "win32" ? ".exe" : ""}`;

const sha256File = async (file: string) =>
  createHash("sha256")
    .update(await readFile(file))
    .digest("hex");

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

/** `agent-browser`'s JSON answer, or a failure built from what it printed. */
function parseAnswer(stdout: string, stderr: string, exitCode: number | null): BrowserAnswer {
  const text = stdout.trim();
  for (const candidate of [text, text.split("\n").at(-1) ?? ""]) {
    if (!candidate) continue;
    try {
      const v = JSON.parse(candidate) as unknown;
      if (isRecord(v) && typeof v.success === "boolean") {
        return {
          success: v.success,
          data: v.data ?? null,
          ...(typeof v.error === "string" && v.error ? { error: v.error } : {}),
          ...(typeof v.code === "string" && v.code ? { code: v.code } : {}),
        };
      }
      if (Array.isArray(v)) return { success: exitCode === 0, data: v };
    } catch {
      // not JSON: fall through
    }
  }
  const why = (stderr.trim() || text).split("\n").find((l) => l.trim()) ?? `agent-browser exited with ${exitCode}`;
  return { success: false, data: null, error: why.slice(0, 2000) };
}

/** A browser profile's session key (`profile:<id>`, ADR 0110) rather than an agent's id. */
export const isProfileKey = (key: string) => key.startsWith("profile:");

export class BrowserManager {
  private readonly sessions = new Map<string, Session>();
  /** A person's turn in each agent's browser, as the server last told (`browser.handoff`). */
  private readonly handoffs = new Map<string, BrowserHandoffInfo>();
  /** Handoffs forgotten when the server connection dropped: their browsers stay open until it says again, or a while. */
  private readonly heldUntil = new Map<string, number>();
  private readonly namespace: string;
  private readonly configFile: string;
  private readonly now: () => number;
  private readonly idleMs: number;
  private readonly maxSessions: number;
  private readonly userHome: string;
  private binary: string | null = null;
  /** The version of Chrome on disk when it was last read (`diskVersion`). */
  private onDisk: { exe: string; version: string | null; at: number } | null = null;
  private ready: Promise<string> | null = null;
  /** Each agent's session while it opens: commands that come meanwhile get the same one (one queue, one Chrome). */
  private readonly opening = new Map<string, Promise<Session>>();
  private failure: { reason: string; code: string; at: number } | null = null;
  private readonly installer: ChromeInstaller | null;
  /** The browser `info` last said it runs (`browserShape`), for `noticeInfo`. */
  private toldShape: string | null = null;
  private infoTimer: ReturnType<typeof setInterval> | null = null;
  private closed = false;
  /** Every `closeAll` still running; a new session starts only after them. */
  private closing: Promise<void> = Promise.resolve();
  /** Goes up with every `closeAll`: a session that was opening meanwhile isn't kept (its Chrome would outlive it). */
  private closes = 0;
  /** Goes up each time the server's connection drops (`stopStreams`): a stream opening for the old one doesn't stay. */
  private streamTurn = 0;
  /** `<runner home>/browser/chromes.json`: the Chromes this runner home started (pid and profile). */
  private readonly pidFile: string;
  /** What each running Chrome sends and receives (protocol 23). */
  private readonly counters = new Map<OwnChrome, TrafficCounter>();
  /**
   * The browser contexts and pages of layouts under way (ADR 0276): never the agent's tabs, so its traffic counter
   * doesn't attach to them and its tab list leaves them out (a hidden page isn't listed anyway, but a Chrome that
   * ignores `hidden` would list it).
   */
  private readonly layoutContexts = new Set<string>();
  private readonly layoutPages = new Set<string>();
  /** What the counters of Chromes that are gone counted, not taken yet. */
  private trafficLeft = { up: 0, down: 0 };
  /** Writes to the pid file, one at a time. */
  private pidWrites: Promise<unknown> = Promise.resolve();
  private sweepTimer: ReturnType<typeof setInterval> | null = null;
  /** One-use CAPTCHA widget bindings, scoped by this browser session and its Chrome process. */
  private readonly captchaBindings = new Map<
    string,
    {
      chrome: { boot: string; port: number; wsPath?: string };
      observation: import("./browser-captcha").CaptchaObservation;
      descriptor: BrowserCaptchaDescriptor;
    }
  >();
  /** Tombstones distinguish a consumed binding from a widget id this runner never issued. */
  private readonly captchaUsed = new Map<string, number>();

  constructor(private readonly opts: BrowserManagerOptions) {
    this.now = opts.now ?? Date.now;
    this.idleMs = opts.idleMs ?? BROWSER_IDLE_MS;
    this.maxSessions = opts.maxSessions ?? defaultMaxSessions();
    this.userHome = opts.userHome ?? os.homedir();
    // Daemons of this runner home only (another organization's runner on this computer has its own).
    this.namespace = `agentes-${createHash("sha256").update(opts.home).digest("hex").slice(0, 8)}`;
    this.configFile = path.join(opts.home, "browser", "config.json");
    this.pidFile = path.join(opts.home, "browser", "chromes.json");
    this.installer =
      opts.chromeInstall === false
        ? null
        : (opts.chromeInstall ??
          (opts.installedByRoot || opts.chrome
            ? null
            : new ChromeInstaller({ log: opts.log, find: () => findChrome(this.userHome), home: this.userHome })));
    if (!opts.chrome) void forgetChromeForTesting(opts.home);
  }

  // ── Readiness ──────────────────────────────────────────────────────────────

  /** `hello.browser`: whether this computer can serve the agent browser (cheap: nothing is started). */
  info(): RunnerBrowserInfo {
    const version = this.diskVersion();
    const recent = this.recentFailure();
    if (!this.opts.command && !this.bundled() && !agentBrowserTarget()) {
      return {
        available: false,
        reason: `The agent browser doesn't run on this system (${process.platform} ${process.arch})`,
        code: "browser_unsupported",
      };
    }
    const exe = this.chrome();
    this.watchInfo();
    this.toldShape = this.browserShape(exe);
    // Google Chrome on its way (installed as the runner starts, or by the first command) is the browser already.
    const coming = !exe && this.installer?.possible && !this.installer.lastFailure();
    const chrome =
      exe || coming
        ? { chrome: exe && version ? `Google Chrome ${version}` : "Google Chrome" }
        : { chromeMissing: true as const };
    if (recent)
      return { available: false, version: AGENT_BROWSER_VERSION, reason: recent.reason, code: recent.code, ...chrome };
    return { available: true, version: AGENT_BROWSER_VERSION, captcha: true, ...chrome };
  }

  /** The desktop app's sidecar next to the runner, if there is one. */
  private bundled(): string | null {
    const file = path.join(path.dirname(this.opts.execPath ?? process.execPath), exeName());
    return existsSync(file) ? file : null;
  }

  /** The shared install's folder, when only root (or this user) could have filled it. */
  private shared(): string | null {
    const dir = this.opts.sharedDir ?? SYSTEM_BROWSER_DIR;
    return ownedSafely(dir) ? dir : null;
  }

  /** The shared install's `agent-browser`: checked by the installer, so not hashed again here. */
  private sharedBinary(): string | null {
    const dir = this.shared();
    if (!dir) return null;
    const file = path.join(dir, `agent-browser-${AGENT_BROWSER_VERSION}`);
    return ownedSafely(file) && lstatSync(file).isFile() ? file : null;
  }

  /** The computer's Google Chrome (tests: `opts.chrome`). */
  private chrome(): string | null {
    return this.opts.chrome ? this.opts.chrome() : findChrome(this.userHome);
  }

  /** What `info` says of the browser, without its version (read at most every few minutes). */
  private browserShape(exe: string | null = this.chrome()) {
    return JSON.stringify([exe, this.installer?.lastFailure() ?? null]);
  }

  /**
   * Tells `infoChanged` when the browser `info` said changed: a Chrome installed (`findChrome` reads the disk each
   * time) or removed, its install failing. Cheap: a few paths looked at.
   */
  noticeInfo() {
    if (this.toldShape === null || this.toldShape === this.browserShape()) return;
    const info = this.info();
    try {
      this.opts.infoChanged?.(info);
    } catch {}
  }

  /** Once `info` was read (the `hello`), the browser is looked at every minute (`noticeInfo`). */
  private watchInfo() {
    if (this.infoTimer || !this.opts.infoChanged) return;
    this.infoTimer = setInterval(() => this.noticeInfo(), SWEEP_MS);
    (this.infoTimer as { unref?: () => void }).unref?.();
  }

  installingChrome() {
    return this.installer?.installing === true;
  }

  /** No Google Chrome on the computer: installed now from Google, unless that failed a moment ago. */
  private async installChrome(): Promise<string | null> {
    if (!this.installer || this.chrome()) return null;
    const exe = await this.installer.ensure();
    this.noticeInfo();
    return exe;
  }

  /** The version of Chrome on disk, read again after `VERSION_CHECK_MS` or when `fresh`; null without a Chrome. */
  private diskVersion(fresh = false): string | null {
    const exe = this.chrome();
    if (!exe) return null;
    const known = this.onDisk;
    if (!fresh && known?.exe === exe && this.now() - known.at < VERSION_CHECK_MS) return known.version;
    const version = (this.opts.chromeVersion ?? chromeVersion)(exe);
    this.onDisk = { exe, version, at: this.now() };
    return version;
  }

  private downloadedPath() {
    return path.join(
      this.opts.home,
      "bin",
      `agent-browser-${AGENT_BROWSER_VERSION}${exeName().slice("agent-browser".length)}`,
    );
  }

  /** How to start `agent-browser`, without downloading anything (null: not here yet). */
  private presentCommand(): string[] | null {
    if (this.opts.command) return this.opts.command;
    if (this.binary) return [this.binary];
    const here = this.bundled() ?? this.sharedBinary();
    if (here) return [here];
    const downloaded = this.downloadedPath();
    return existsSync(downloaded) ? [downloaded] : null;
  }

  /** The binary (downloaded and checked if needed); throws `browser_unavailable` with the reason. */
  private ensureReady(): Promise<string[]> {
    if (this.opts.command) return Promise.resolve(this.opts.command);
    const recent = this.recentFailure();
    if (recent) return Promise.reject(new RunnerError("browser_unavailable", recent.reason));
    this.ready ??= this.prepare().finally(() => {
      this.ready = null;
    });
    return this.ready.then((bin) => [bin]);
  }

  private async prepare(): Promise<string> {
    if (this.binary) return this.binary;
    const here = this.bundled() ?? this.sharedBinary();
    if (here) {
      this.binary = here;
      return here;
    }
    const target = agentBrowserTarget();
    if (!target) {
      throw this.fail(
        `The agent browser doesn't run on this system (${process.platform} ${process.arch})`,
        "browser_unsupported",
      );
    }
    const file = this.downloadedPath();
    const want = AGENT_BROWSER_SHA256[target];
    if (existsSync(file) && (await sha256File(file).catch(() => "")) === want) {
      this.binary = file;
      return file;
    }
    await this.download(target, file, want);
    this.binary = file;
    return file;
  }

  /** The pinned release from GitHub; refused unless its SHA-256 is the one we pinned. */
  private async download(target: AgentBrowserTarget, file: string, want: string) {
    const url = agentBrowserUrl(target);
    this.opts.log(`downloading the agent browser ${AGENT_BROWSER_VERSION} (${target})`);
    let bytes: Buffer;
    try {
      const res = await (this.opts.fetch ?? fetch)(url, {
        redirect: "follow",
        signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      bytes = Buffer.from(await res.arrayBuffer());
    } catch (err) {
      throw this.fail(
        `Couldn't download the agent browser: ${err instanceof Error ? err.message : String(err)}`.slice(0, 400),
        "browser_download",
      );
    }
    const got = createHash("sha256").update(bytes).digest("hex");
    if (got !== want)
      throw this.fail("The agent browser download didn't match its checksum, so it was not used", "browser_checksum");
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    await writeFile(tmp, bytes, { mode: 0o755 });
    await chmod(tmp, 0o755).catch(() => undefined);
    await rename(tmp, file);
  }

  /**
   * Gets `agent-browser` ready now, as the first command would (a runner outside system mode
   * with the browser on, as it starts): that command then finds it, or waits on this. A failure here leaves that
   * command to try again at once. Never rejects.
   */
  prepareInBackground(): Promise<void> {
    return this.ensureReady()
      .then(
        () => undefined,
        () => {
          this.failure = null;
        },
      )
      .then(() => this.installChrome())
      .then(() => undefined);
  }

  /** `code`: the reason as the apps word it (`machines.reasons.<code>`); `reason` is its English. */
  private fail(reason: string, code: string) {
    this.failure = { reason: reason.slice(0, BROWSER_LIMITS.message), code, at: this.now() };
    return new RunnerError("browser_unavailable", this.failure.reason);
  }

  /** The last download or install that failed, while it is recent enough to answer for (`RETRY_FAILURE_MS`). */
  private recentFailure() {
    return this.failure && this.now() - this.failure.at < RETRY_FAILURE_MS ? this.failure : null;
  }

  // ── Commands ───────────────────────────────────────────────────────────────

  /**
   * `browser.act`: one command in the agent's session, after the checks, and what it waited on (protocol 27).
   * `actor`: the agent whose turn it is (a browser profile's session is shared, ADR 0110): its Vault keys open
   * there (ADR 0144).
   */
  async act(
    agent: AgentScope,
    folder: string,
    req: ActRequest,
    signal?: AbortSignal,
    actor: AgentScope = agent,
  ): Promise<BrowserAnswer & { setup?: BrowserSetup; tabs?: BrowserTabs; offDesktop?: true }> {
    const allowed = allowedDomainsOf(req.allowedDomains);
    const prepared = this.checkCommand(req.command, req.args, req.timeoutSeconds, folder, allowed);
    // A person drives the browser: only their own commands reach it (`whileDriving`), before and after the queue.
    const person = req.person === true;
    const driven = this.sessions.get(String(agent.id ?? ""));
    if (!person && driven && this.driving(driven)) return this.whileDriving(driven, prepared);
    const setup: BrowserSetup = {};
    return this.deadlined(
      agent,
      prepared.timeoutMs,
      setup,
      (d) => this.actIn(agent, folder, req, prepared, allowed, person, setup, d, signal, actor),
      (stuck) => ({ ...stuck, ...withSetup(setup) }),
    );
  }

  private async actIn(
    agent: AgentScope,
    folder: string,
    req: ActRequest,
    prepared: Prepared,
    allowed: string[],
    person: boolean,
    setup: BrowserSetup,
    d: Deadline,
    signal?: AbortSignal,
    actor: AgentScope = agent,
  ): Promise<BrowserAnswer & { setup?: BrowserSetup; tabs?: BrowserTabs; offDesktop?: true }> {
    const session = await this.timedSession(agent, folder, setup);
    const desktop = req.desktop === true;
    const queuedAt = this.now();
    const acts = actsOnPage(prepared);
    // The person's own command isn't the agent's: their taking control doesn't stop it.
    const call = person ? new AbortController() : this.agentCall(session);
    d.step = "queued";
    const answer = await this.enqueue(session, async () => {
      d.signal.throwIfAborted();
      session.deadline = d;
      this.mark(setup, "queued", queuedAt);
      if (!person && this.driving(session)) return this.whileDriving(session, prepared);
      // A page that died since the agent last heard, or while this ran, is an action's answer: it changed under it.
      const before = acts ? this.takeCrash(session, false) : null;
      if (before) return before;
      const opening = this.vaultOpening(actor, session);
      if (!person) session.agentRunning = (session.agentRunning ?? 0) + 1;
      try {
        const [done] = await this.timed(setup, [prepared], () =>
          this.perform(
            agent,
            session,
            [prepared],
            allowed,
            req.link,
            desktop,
            signal,
            setup,
            { actor, opening },
            call.signal,
          ),
        );
        const told =
          (acts ? (this.takeCrash(session, true) ?? this.takeBlocked(session)) : null) ?? (done as BrowserAnswer);
        d.step = "tabs";
        // A tab command's numbers are the ones the agent was given: nothing closes under them.
        return { ...told, ...(await this.tabsNow(session, prepared.command === "tab" ? "none" : "all")) };
      } finally {
        if (!person) session.agentRunning = Math.max(0, (session.agentRunning ?? 1) - 1);
        opening.close();
      }
    }).finally(() => {
      session.calls.delete(call);
      if (session.deadline === d) session.deadline = undefined;
    });
    return {
      ...answer,
      ...withSetup(setup),
      ...(session.viewport ? { emulated: session.viewport } : {}),
      ...this.offDesktop(session, desktop),
    };
  }

  /** A person drives this session's browser now: its live view is in control. */
  private driving(session: Session): boolean {
    return session.stream?.mode === "control";
  }

  /**
   * A command that isn't the person's, while they drive: it never reaches the daemon, whose one queue their input goes
   * through too (one read there held their clicks for seconds). The address or title is what the live view last
   * showed (the stream's tab list, else the agent's last command), which also counts as use; anything else is
   * refused as the person's (`PERSON_DRIVING`).
   */
  private whileDriving(session: Session, p: Prepared): BrowserAnswer {
    if (p.command === "get" && p.args.length === 1) {
      const url = session.stream?.url ?? session.url;
      const title = session.stream?.title;
      if (p.args[0] === "url" && url) {
        session.lastUsed = this.now();
        return { success: true, data: { url } };
      }
      if (p.args[0] === "title" && title !== undefined) {
        session.lastUsed = this.now();
        return { success: true, data: { title } };
      }
    }
    return PERSON_DRIVING;
  }

  /**
   * `browser.batch` (protocol 17): several commands in one round trip, back to
   * back in the agent's session (nothing else runs in between), each checked
   * as `browser.act` checks it. Any command that wouldn't pass refuses the
   * whole batch before anything runs; a failure stops it unless that command
   * tolerates failing.
   */
  async batch(agent: AgentScope, folder: string, req: BatchRequest, signal?: AbortSignal, actor: AgentScope = agent) {
    const list = Array.isArray(req.commands) ? req.commands : [];
    if (list.length === 0 || list.length > BROWSER_LIMITS.batchCommands) {
      throw new RunnerError("bad_request", `A batch takes 1 to ${BROWSER_LIMITS.batchCommands} commands`);
    }
    const allowed = allowedDomainsOf(req.allowedDomains);
    const prepared = list.map((c) => ({
      ...this.checkCommand(c?.command, c?.args, c?.timeoutSeconds, folder, allowed),
      tolerate: c?.tolerate === true,
    }));
    // Only the agent sends batches: none reaches the browser while a person drives it (`whileDriving`).
    const driven = this.sessions.get(String(agent.id ?? ""));
    if (driven && this.driving(driven)) return { answers: [PERSON_DRIVING] };
    const setup: BrowserSetup = {};
    const answers: BrowserAnswer[] = [];
    return this.deadlined(
      agent,
      prepared.reduce((ms, p) => ms + p.timeoutMs, 0),
      setup,
      (d) => this.batchIn(agent, folder, req, prepared, allowed, setup, answers, d, signal, actor),
      // What answered before it stays the agent's; the step that got stuck is the last answer.
      (stuck): MachineReplies["browser.batch"] => ({ answers: [...answers, stuck], ...withSetup(setup) }),
    );
  }

  private async batchIn(
    agent: AgentScope,
    folder: string,
    req: BatchRequest,
    prepared: (Prepared & { tolerate: boolean })[],
    allowed: string[],
    setup: BrowserSetup,
    answers: BrowserAnswer[],
    d: Deadline,
    signal?: AbortSignal,
    actor: AgentScope = agent,
  ): Promise<MachineReplies["browser.batch"]> {
    const session = await this.timedSession(agent, folder, setup);
    const desktop = req.desktop === true;
    const queuedAt = this.now();
    const call = this.agentCall(session);
    d.step = "queued";
    return this.enqueue(session, async (): Promise<MachineReplies["browser.batch"]> => {
      d.signal.throwIfAborted();
      session.deadline = d;
      this.mark(setup, "queued", queuedAt);
      if (this.driving(session)) return { answers: [PERSON_DRIVING], ...withSetup(setup) };
      /** Where this batch's last action answered. */
      let acted = -1;
      /**
       * A page that died since the agent last heard stops the batch with an action's answer: after an action of
       * this batch, it died under that one (the settling after a click, say), whose answer says so in place of
       * its own and of what followed; before any, the action about to run says so instead of running. Without an
       * action to tell, it waits for the agent's next one.
       */
      const died = () => {
        const notice = this.takeCrash(session, acted >= 0);
        if (!notice) return false;
        if (acted >= 0) answers.length = acted;
        answers.push(notice);
        return true;
      };
      /** A typed password the page tried to send in an address (ADR 0144): told in place of the action under it. */
      const blocked = () => {
        if (acted < 0) return false;
        const notice = this.takeBlocked(session);
        if (!notice) return false;
        answers.length = acted;
        answers.push(notice);
        return true;
      };
      const opening = this.vaultOpening(actor, session);
      session.agentRunning = (session.agentRunning ?? 0) + 1;
      try {
        while (answers.length < prepared.length) {
          if (signal?.aborted || d.signal.aborted) break;
          const group = this.together(prepared.slice(answers.length), allowed);
          const acts = actsOnPage(group[0] as Prepared);
          if (acts && died()) break;
          if (acts) acted = answers.length;
          const at = answers.length;
          try {
            answers.push(
              ...(await this.timed(setup, group, () =>
                this.perform(
                  agent,
                  session,
                  group,
                  allowed,
                  req.link,
                  desktop,
                  signal,
                  setup,
                  { actor, opening },
                  call.signal,
                ),
              )),
            );
          } catch (err) {
            // Nothing ran yet: refused as a whole (its error code reaches the server).
            if (answers.length === 0) throw err;
            // Something already ran: its answers are kept; this command failed and the batch stops.
            answers.push({
              success: false,
              data: null,
              error: (err instanceof Error ? err.message : String(err)).slice(0, 2000),
            });
            if (acted >= 0) died();
            break;
          }
          const failed = answers.findIndex((a, k) => k >= at && !a.success && !prepared[k]?.tolerate);
          // A person took control: nothing more of it runs, a step that tolerates failing either.
          if (call.signal.aborted && !answers.at(-1)?.success) break;
          if ((acted >= 0 && (died() || blocked())) || failed >= 0) break;
        }
      } finally {
        session.agentRunning = Math.max(0, (session.agentRunning ?? 1) - 1);
        // Each Vault value this batch opened goes with it (ADR 0144).
        opening.close();
      }
      d.step = "tabs";
      const tabs = await this.tabsNow(session);
      return {
        answers,
        ...withSetup(setup),
        ...(session.viewport ? { emulated: session.viewport } : {}),
        ...tabs,
        ...this.offDesktop(session, desktop),
      };
    }).finally(() => {
      session.calls.delete(call);
      if (session.deadline === d) session.deadline = undefined;
    });
  }

  /**
   * How many of `list` go to `agent-browser` in one process: its first command, then what only waits and looks, and a
   * key pressed again and again. Starting a process is most of what a short command costs, on a busy computer several
   * times over.
   * ponytail: an agent held to a list of sites runs one at a time, as each command is checked for having left them.
   */
  private together<T extends Prepared>(list: T[], allowed: readonly string[]): T[] {
    const head = list[0] as T;
    if (allowed.length > 0 || ALONE.has(head.command) || head.command.startsWith("agentes:")) return [head];
    const end = list.findIndex(
      (p, i) => i > 0 && !FOLLOWERS.has(p.command) && !(p.command === "press" && head.command === "press"),
    );
    return end < 0 ? list : list.slice(0, end);
  }

  /**
   * One deadline for a whole `browser.act` or `browser.batch`: its commands' own time (`ms`), which the server waits
   * for plus 30 s, so this answer always reaches it first. It covers the install, the wait in the queue, the desktop,
   * Chrome's start, and every command and check run for it (`session.deadline` stops each `run` and tab listing).
   * Past it the answer is `browser_stuck`, naming the step it was on, and the runner's log says the same. A Chrome
   * still starting goes on, for the next command.
   */
  private async deadlined<T>(
    agent: AgentScope,
    ms: number,
    setup: BrowserSetup,
    body: (d: Deadline) => Promise<T>,
    stuck: (answer: BrowserAnswer) => T,
  ): Promise<T> {
    const stop = new AbortController();
    const d: Deadline = { signal: stop.signal, step: "install" };
    const seconds = Math.round(Math.min(ms, 600_000) / 1000);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<T>((resolve) => {
      timer = setTimeout(() => {
        stop.abort();
        const step = STUCK_STEPS[d.step] ?? `on "${d.step}"`;
        const timed = browserSetupText(setup);
        this.opts.log(
          `the browser of ${agent.handle} didn't answer within ${seconds} s: stuck ${step}${timed ? ` (${timed})` : ""}`,
        );
        resolve(
          stuck({
            success: false,
            data: null,
            code: STUCK_CODE,
            error: `${NO_ANSWER} within ${seconds} s: stuck ${step}`,
          }),
        );
      }, seconds * 1000);
    });
    try {
      return await Promise.race([body(d), expired]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** An agent's `act` or `batch` as it is queued: a person taking control ends it (`stopInput`). */
  private agentCall(session: Session): AbortController {
    const call = new AbortController();
    session.calls.add(call);
    return call;
  }

  /**
   * `browser.warm` (protocol 27, ADR 0040 §11): the agent's Chrome started before its first command, as that command
   * would start it (`desktop`: on the agent's desktop), on a blank page, with no stream and no `agent-browser`. It
   * takes its place in the agent's queue like a command, so what comes meanwhile runs after it, and the idle stop
   * counts from it. Nothing starts (`started: false`) while a person has the agent's browser or is asked to take it,
   * while its Chrome runs or starts (a command moves it, as ever), or when its session would take the computer's
   * last free browser.
   */
  async warm(agent: AgentScope, folder: string, desktop: boolean): Promise<MachineReplies["browser.warm"]> {
    const agentId = String(agent.id ?? "");
    const busy = (s?: Session) => !!s?.chrome || !!s?.chromeStarting || this.handoffs.has(agentId);
    const open = this.sessions.get(agentId);
    if (busy(open)) return { started: false };
    if (!open && !this.opening.has(agentId) && this.liveSessions().length >= this.maxSessions - 1) {
      return { started: false };
    }
    const setup: BrowserSetup = {};
    const session = await this.timedSession(agent, folder, setup);
    const queuedAt = this.now();
    return this.enqueue(session, async () => {
      this.mark(setup, "queued", queuedAt);
      if (busy(session)) return { started: false, ...withSetup(setup) };
      await this.ensureOwnChrome(agent, session, desktop, [], false, setup);
      return { started: true, ...withSetup(setup) };
    });
  }

  /** `setup[step]`: the time since `since`, when it took 10 ms or more. */
  private mark(setup: BrowserSetup | undefined, step: BrowserWait, since: number) {
    const ms = Math.round(this.now() - since);
    if (setup && ms >= 10) setup[step] = ms;
  }

  /** `run`, the commands of `group`, timed in `setup.commands` without the starts it waited on (`mark`). */
  private async timed<T>(setup: BrowserSetup, group: Prepared[], run: () => Promise<T>): Promise<T> {
    const waited = () => (setup.desktop ?? 0) + (setup.launch ?? 0);
    const before = waited();
    const since = this.now();
    try {
      return await run();
    } finally {
      const ms = Math.max(0, Math.round(this.now() - since - (waited() - before)));
      setup.commands = [...(setup.commands ?? []), { command: group.map((p) => p.command).join("+"), ms }];
    }
  }

  /** The agent's session; when it wasn't open, the time getting it ready took (or waiting on that) is `install`. */
  private async timedSession(agent: AgentScope, folder: string, setup: BrowserSetup): Promise<Session> {
    const open = this.sessions.has(String(agent.id ?? ""));
    const since = this.now();
    const session = await this.session(agent, folder);
    if (!open) this.mark(setup, "install", since);
    return session;
  }

  /**
   * `browser.capture` (protocol 17): the page as a JPEG with its elements
   * numbered and boxed (`screenshot --annotate`), for a judge that sees
   * images. Only a page on the agent's allowed sites is captured. The file is
   * read and removed at once; one a timed-out capture left is removed later.
   */
  async capture(
    agent: AgentScope,
    folder: string,
    allowedDomains?: unknown,
    signal?: AbortSignal,
  ): Promise<MachineReplies["browser.capture"]> {
    const allowed = allowedDomainsOf(allowedDomains);
    const driven = this.sessions.get(String(agent.id ?? ""));
    if (driven && this.driving(driven)) throw new RunnerError("bad_request", PERSON_DRIVING.error ?? "");
    const session = await this.session(agent, folder);
    return this.enqueue(session, async () => {
      // A person drives it now: the picture isn't taken through the queue their input goes through (`whileDriving`).
      if (this.driving(session)) throw new RunnerError("bad_request", PERSON_DRIVING.error ?? "");
      if (!(await this.browserOpen(session, signal))) {
        throw new RunnerError("bad_request", "The browser isn't open: open a page first");
      }
      // Like every read: a page that moved off the allowed sites by itself isn't looked at.
      if (allowed.length > 0) {
        const left = await this.leftAllowedSites(session, allowed, signal);
        if (left) throw new RunnerError("not_allowed", left);
      }
      const dir = path.join(session.folder, ".agentes", "captures");
      await mkdir(dir, { recursive: true });
      // A screenshot whose command timed out may still be written after its capture ended: cleared here.
      for (const name of readdirSync(dir)) {
        const old = path.join(dir, name);
        try {
          if (this.now() - statSync(old).mtimeMs > CAPTURE_LEFTOVER_MS) await rm(old, { force: true });
        } catch {
          // gone already
        }
      }
      const file = path.join(dir, `${randomUUID()}.jpg`);
      try {
        const shot = await this.run(
          session,
          ["screenshot", file, "--annotate", "--screenshot-format", "jpeg", "--screenshot-quality", "70"],
          { timeoutMs: QUICK_TIMEOUT_MS, ...(signal ? { signal } : {}) },
        );
        if (!shot.success) throw new RunnerError("internal", (shot.error ?? "Couldn't take the picture").slice(0, 400));
        const bytes = await readFile(file);
        const size = jpegSize(bytes);
        if (!size) throw new RunnerError("internal", "The picture isn't a JPEG");
        const sized = await this.run(session, ["eval", "[innerWidth, innerHeight]"], {
          timeoutMs: QUICK_TIMEOUT_MS,
          ...(signal ? { signal } : {}),
        });
        const inner = isRecord(sized.data) && Array.isArray(sized.data.result) ? sized.data.result : [];
        const viewport =
          typeof inner[0] === "number" && typeof inner[1] === "number" && inner[0] > 0 && inner[1] > 0
            ? { width: Math.round(inner[0]), height: Math.round(inner[1]) }
            : size;
        const url = await this.pageUrl(session, signal);
        return {
          data: bytes.toString("base64"),
          width: size.width,
          height: size.height,
          viewport,
          marks: captureMarks(isRecord(shot.data) ? shot.data.annotations : null),
          ...(url ? { url } : {}),
        };
      } finally {
        await rm(file, { force: true }).catch(() => undefined);
      }
    });
  }

  /**
   * `browser.layout` (protocol 106, ADR 0276): a screen's markup laid out in a browser context of its own on the
   * agent's Chrome (`layoutPage`: no network, no cookies, never one of its tabs), within `PAGE_LAYOUT_LIMITS.seconds`.
   * It runs beside the session's queue, not in it: it never goes through `agent-browser` or touches a tab, so it
   * doesn't wait behind the agent's long commands, nor they behind it. It waits only for a Chrome that is starting,
   * and starts one through the queue (as `warm` does, `desktop` alike) when none runs. Only the agent's own Chrome:
   * a browser profile's, which turns of other agents use, is refused it (`handleProfileBrowser`).
   */
  async layout(
    agent: AgentScope,
    folder: string,
    request: unknown,
    desktop: boolean,
    signal?: AbortSignal,
  ): Promise<MachineReplies["browser.layout"]> {
    const problem = layoutRequestProblem(request);
    if (problem) throw new RunnerError("bad_request", problem);
    const session = await this.session(agent, folder);
    let chrome = session.chrome ?? (await session.chromeStarting?.catch(() => undefined));
    if (!chrome) chrome = await this.enqueue(session, () => this.ensureOwnChrome(agent, session, desktop, [], false));
    session.lastUsed = this.now();
    const layout = await layoutPage({
      wsUrl: await this.browserEndpoint(chrome, signal),
      connect: this.opts.connectDevtools ?? ((url) => new WebSocket(url) as unknown as StreamSocket),
      request: request as PageLayoutRequest,
      contexts: this.layoutContexts,
      pages: this.layoutPages,
      ...(signal ? { signal } : {}),
    });
    return { layout };
  }

  /**
   * `browser.snapshot` (protocol 106, ADR 0276 §3): the agent's tab as markup, read on that tab's own DevTools socket
   * (`snapshotPage`), not through `agent-browser`, whose `eval` answers cut long results. Refused like `capture`:
   * while a person drives the browser, when it isn't open, and when the page left the allowed sites.
   */
  async snapshot(
    agent: AgentScope,
    folder: string,
    allowedDomains?: unknown,
    signal?: AbortSignal,
  ): Promise<MachineReplies["browser.snapshot"]> {
    const allowed = allowedDomainsOf(allowedDomains);
    const driven = this.sessions.get(String(agent.id ?? ""));
    if (driven && this.driving(driven)) throw new RunnerError("bad_request", PERSON_DRIVING.error ?? "");
    const session = await this.session(agent, folder);
    return this.enqueue(session, async () => {
      if (this.driving(session)) throw new RunnerError("bad_request", PERSON_DRIVING.error ?? "");
      if (!(await this.browserOpen(session, signal))) {
        throw new RunnerError("bad_request", "The browser isn't open: open a page first");
      }
      if (allowed.length > 0) {
        const left = await this.leftAllowedSites(session, allowed, signal);
        if (left) throw new RunnerError("not_allowed", left);
      }
      const chrome = session.chrome;
      const targetId = chrome ? await this.activeTab(session, chrome, signal) : null;
      if (!chrome || !targetId) throw new RunnerError("bad_request", "The browser has no page open");
      const snapshot = await snapshotPage({
        pageUrl: `ws://127.0.0.1:${chrome.port}/devtools/page/${targetId}`,
        connect: this.opts.connectPage ?? ((url) => new WebSocket(url) as unknown as StreamSocket),
        ...(signal ? { signal } : {}),
      });
      return { snapshot };
    });
  }

  /**
   * `browser.picture` (protocol 108, ADR 0040 §22): the agent's page in small, for its computer's card. It takes a turn
   * of the agent's queue, and answers null rather than start, wake or disturb anything: no browser open, a person in
   * control or asked to be, or a page that isn't kept (`picturePage`).
   */
  async picture(
    agent: AgentScope,
    allowedDomains?: unknown,
    signal?: AbortSignal,
  ): Promise<MachineReplies["browser.picture"]["picture"]> {
    const agentId = String(agent.id ?? "");
    const allowed = allowedDomainsOf(allowedDomains);
    const session = this.sessions.get(agentId);
    const free = () => (session && !this.driving(session) && !this.personsTurn(agentId) ? session.chrome : undefined);
    if (!session || !free()) return null;
    return this.enqueue(session, async () => {
      const chrome = free();
      const targetId = chrome ? await this.activeTab(session, chrome, signal) : null;
      if (!chrome || !targetId) return null;
      const picture = await picturePage({
        wsUrl: await this.browserEndpoint(chrome, signal),
        targetId,
        connect: this.opts.connectDevtools ?? ((url) => new WebSocket(url) as unknown as StreamSocket),
        allowed: (url) => domainAllowed(url, allowed),
        ...(session.secretAt === undefined ? {} : { secretAt: session.secretAt }),
        ...(signal ? { signal } : {}),
      });
      // A scaled shot ends what another DevTools session emulates (measured on Chrome 158): its size goes back.
      if (session.viewport) this.setViewport(session, session.viewport);
      return free() ? picture : null;
    });
  }

  /** `browser.captcha.detect`: no browser is started; the active tab alone supplies a challenge. */
  async captchaDetect(
    agent: AgentScope,
    allowedDomains?: unknown,
    signal?: AbortSignal,
    show = false,
  ): Promise<MachineReplies["browser.captcha.detect"]> {
    const allowed = allowedDomainsOf(allowedDomains);
    const agentId = String(agent.id ?? "");
    const session = this.sessions.get(agentId);
    if (!session?.chrome?.boot) return { status: "none" };
    return this.enqueue(session, async () => {
      const chrome = session.chrome;
      if (!chrome?.boot || this.driving(session)) return { status: "none" };
      const targetId = await this.activeTab(session, chrome, signal);
      if (!targetId) return { status: "none" };
      const found = await (this.opts.captcha?.detect ?? detectCaptcha)({
        bridge: this.captchaBridge(chrome),
        targetId,
        allowed: (url) => domainAllowed(url, allowed),
        now: this.now,
        signal,
      });
      if (found.status !== "detected") return found;
      const widgetId = found.observation.descriptor.widget.id;
      const descriptor = found.observation.descriptor;
      if (Buffer.byteLength(JSON.stringify(descriptor)) > CAPTCHA_DESCRIPTOR_MAX_BYTES) {
        return { status: "unsupported", kind: found.observation.descriptor.kind };
      }
      this.captchaBindings.set(`${agentId}:${widgetId}`, {
        chrome: { boot: chrome.boot, port: chrome.port, ...(chrome.wsPath ? { wsPath: chrome.wsPath } : {}) },
        observation: { ...found.observation, descriptor, targetId },
        descriptor,
      });
      const { form, shown, corner } = found.observation;
      if (show && shown) this.captchaShows(session, shown, session.headed ? corner : undefined);
      return { status: "detected", descriptor, ...(form ? { form } : {}) };
    });
  }

  /**
   * An automatic verification starts on the widget `shown`: whoever watches sees the agent's cursor go to it, outlined
   * (`solve`), on the page and, with its window's `corner`, on the desktop. Only the apps draw it: the page and the
   * agent's real pointer are never touched.
   */
  private captchaShows(session: Session, { box, view }: NonNullable<CaptchaObservation["shown"]>, corner?: Point) {
    const { agentId } = session;
    // On its checkbox, where a person would click: every supported widget draws it at its left.
    const at = { x: box.x + Math.min(30, box.width / 2), y: box.y + box.height / 2 };
    this.opts.send({ type: "browser.pointer", agentId, ...at, ...view, act: "solve", box });
    if (!corner) return;
    const onScreen = { ...box, x: corner.x + box.x, y: corner.y + box.y };
    this.opts.send({
      type: "desktop.pointer",
      agentId,
      x: corner.x + at.x,
      y: corner.y + at.y,
      ...DESKTOP_SIZE,
      act: "solve",
      box: onScreen,
    });
  }

  /** `browser.captcha.apply`: one attempt consumes its binding whether it applies, goes stale or is refused. */
  async captchaApply(
    agent: AgentScope,
    request: BrowserCaptchaApplyRequest,
    signal?: AbortSignal,
  ): Promise<MachineReplies["browser.captcha.apply"]> {
    const bad = (reason: NonNullable<MachineReplies["browser.captcha.apply"]["reason"]>) => ({
      status: "refused" as const,
      reason,
    });
    if (
      typeof request.attemptId !== "string" ||
      request.attemptId.length < 1 ||
      request.attemptId.length > 128 ||
      typeof request.expectedFingerprint !== "string" ||
      !/^[a-f0-9]{64}$/.test(request.expectedFingerprint) ||
      typeof request.widgetId !== "string" ||
      request.widgetId.length > 64 ||
      typeof request.token !== "string" ||
      request.token.length < 1 ||
      request.token.length > 16_384 ||
      (request.userAgent !== undefined && (typeof request.userAgent !== "string" || request.userAgent.length > 512)) ||
      !Number.isSafeInteger(request.expiresAt) ||
      (request.submit !== undefined &&
        (!isRecord(request.submit) ||
          typeof request.submit.formFingerprint !== "string" ||
          !/^[a-f0-9]{64}$/.test(request.submit.formFingerprint) ||
          (request.submit.control !== null &&
            !(Number.isInteger(request.submit.control) && request.submit.control >= 0))))
    ) {
      return bad("attempt");
    }
    const agentId = String(agent.id ?? "");
    const session = this.sessions.get(agentId);
    if (!session) return bad("unavailable");
    return this.enqueue(session, async () => {
      for (const [key, at] of this.captchaUsed) if (at <= this.now() - 15 * 60_000) this.captchaUsed.delete(key);
      for (const [key, kept] of this.captchaBindings) {
        if (kept.descriptor.widget.expiresAt <= this.now() - 15 * 60_000) this.captchaBindings.delete(key);
      }
      const key = `${agentId}:${request.widgetId}`;
      if (this.captchaUsed.has(key)) return { status: "refused", reason: "duplicate" as const };
      const binding = this.captchaBindings.get(key);
      if (!binding) return { status: "refused", reason: "duplicate" as const };
      this.captchaBindings.delete(key);
      this.captchaUsed.set(key, this.now());
      if (binding.descriptor.widget.expiresAt <= this.now() || request.expiresAt <= this.now()) {
        return { status: "stale", reason: "expired" as const };
      }
      if (request.expectedFingerprint !== binding.descriptor.widget.fingerprint) return bad("fingerprint");
      const chrome = session.chrome;
      if (!chrome?.boot || chrome.boot !== binding.chrome.boot || chrome.port !== binding.chrome.port) {
        return { status: "stale", reason: "tab" as const };
      }
      if (this.driving(session)) return bad("unavailable");
      const targetId = await this.activeTab(session, chrome, signal);
      if (targetId !== binding.observation.targetId) return { status: "stale", reason: "tab" as const };
      return (this.opts.captcha?.apply ?? applyCaptcha)({
        bridge: this.captchaBridge(chrome),
        observation: binding.observation,
        request,
        ...(signal ? { signal } : {}),
        onSent: () => this.opts.send({ type: "browser.captcha.sent", attemptId: request.attemptId }),
      });
    });
  }

  /** Private loopback DevTools only: neither an agent command nor a new browser-wide debugging server. */
  private captchaBridge(chrome: OwnChrome): CaptchaBridge {
    return {
      open: (targetId, signal) => ({
        wsUrl: `ws://127.0.0.1:${chrome.port}/devtools/page/${targetId}`,
        connect: this.opts.connectPage ?? ((url) => new WebSocket(url) as unknown as StreamSocket),
        ...(signal ? { signal } : {}),
      }),
    };
  }

  /** The Chrome's browser endpoint: the one it printed when it started, or the one it lists now. */
  private async browserEndpoint(chrome: OwnChrome, signal?: AbortSignal): Promise<string> {
    if (chrome.wsPath) return `ws://127.0.0.1:${chrome.port}${chrome.wsPath}`;
    const timeout = AbortSignal.timeout(QUICK_TIMEOUT_MS);
    const listed = await (this.opts.fetch ?? fetch)(`http://127.0.0.1:${chrome.port}/json/version`, {
      redirect: "error",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
      .then((r) => r.json() as Promise<unknown>)
      .catch(() => null);
    const url = isRecord(listed) && typeof listed.webSocketDebuggerUrl === "string" ? listed.webSocketDebuggerUrl : "";
    const prefix = `ws://127.0.0.1:${chrome.port}/devtools/browser/`;
    if (!url.startsWith(prefix)) throw new RunnerError("browser_unavailable", "The browser can't be reached");
    return url;
  }

  /**
   * The tab the agent's commands act on: among Chrome's pages (most recently active first, layouts' left out), the
   * one its live view follows when it shows the page `agent-browser` is on, else the first on that page, else the
   * most recently active.
   */
  private async activeTab(session: Session, chrome: OwnChrome, signal?: AbortSignal): Promise<string | null> {
    const pages = await this.pages(chrome, signal);
    if (!pages) return null;
    if (pages.length <= 1) return pages[0]?.id ?? null;
    if (pages.some((p) => p.id === session.tab)) return session.tab ?? null;
    const current = await this.pageUrl(session, signal, true);
    const followed = pages.find((p) => p.id === session.stream?.targetId);
    if (followed && followed.url === current) return followed.id;
    return (pages.find((p) => p.url === current) ?? pages[0])?.id ?? null;
  }

  /** One call to Chrome's own debugging endpoint (`/json/<path>`): no process and nothing said to the page. */
  private chromeCall(chrome: OwnChrome, path: string, signal?: AbortSignal, method = "GET") {
    const timeout = AbortSignal.timeout(QUICK_TIMEOUT_MS);
    return (this.opts.fetch ?? fetch)(`http://127.0.0.1:${chrome.port}/json/${path}`, {
      method,
      redirect: "error",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  }

  /** Chrome's tabs, most recently active first, layouts' left out; null when it can't be asked. */
  private async pages(chrome: OwnChrome, signal?: AbortSignal): Promise<Page[] | null> {
    const listed = await this.chromeCall(chrome, "list", signal)
      .then((r) => r.json() as Promise<unknown>)
      .catch(() => null);
    if (!Array.isArray(listed)) return null;
    return listed.filter(
      (t): t is Page =>
        isRecord(t) &&
        t.type === "page" &&
        typeof t.id === "string" &&
        TARGET_ID.test(t.id) &&
        typeof t.url === "string" &&
        !this.layoutPages.has(t.id),
    );
  }

  /**
   * The session's Chrome is gone, or on its way out: its debugging port closes before its process ends (which took
   * from 50 ms to 2 s after its signal, measured on Chrome 159), and only that end clears `session.chrome`. One that
   * takes the connection and doesn't answer in time is still there.
   */
  private async chromeLeft(session: Session, signal?: AbortSignal): Promise<boolean> {
    if (!session.chrome) return true;
    const soon = AbortSignal.timeout(CHROME_QUIT_MS);
    return this.chromeCall(session.chrome, "version", signal ? AbortSignal.any([signal, soon]) : soon).then(
      () => false,
      () => !soon.aborted && !signal?.aborted,
    );
  }

  /** One command checked before it runs: known, no flag the runner sets, paths in the folder, URLs allowed. */
  private checkCommand(
    rawCommand: unknown,
    rawArgs: unknown,
    timeoutSeconds: unknown,
    folder: string,
    allowed: string[],
  ): Prepared {
    const command = typeof rawCommand === "string" ? rawCommand : "";
    const args = Array.isArray(rawArgs) ? rawArgs : [];
    if (!command || command.length > BROWSER_LIMITS.command) throw new RunnerError("bad_request", "Missing command");
    if (!args.every((a) => typeof a === "string") || JSON.stringify(args).length > BROWSER_LIMITS.args) {
      throw new RunnerError("bad_request", "args must be a short list of strings");
    }
    const timeoutMs = Math.max(1, Math.min(600, Number(timeoutSeconds) || 60)) * 1000;
    // Checked when it runs (the secret, the site, the field).
    if (command === "agentes:type_secret") return { command, args, timeoutMs };
    if (command === "agentes:viewport") {
      if (browserViewportOf(args) === undefined) {
        throw new RunnerError(
          "bad_request",
          `agentes:viewport takes phone, tablet or desktop, then a width and a height (${BROWSER_VIEWPORT_SIDE.min} to ${BROWSER_VIEWPORT_SIDE.max})`,
        );
      }
      return { command, args, timeoutMs };
    }
    // ADR 0144: a Vault login's shape is checked before anything of the batch runs; its site and field when it runs.
    if (command === "agentes:type_vault") {
      parseTypeVault(args);
      return { command, args, timeoutMs };
    }
    if (!COMMANDS.has(command)) throw new RunnerError("bad_request", `The browser doesn't take ${command}`);
    for (const a of args) {
      const flag = a.split("=")[0] as string;
      if (FORBIDDEN_FLAGS.has(flag)) throw new RunnerError("bad_request", `${flag} is set by the runner`);
    }
    return { command, args: this.checkArgs(command, args, folder, allowed), timeoutMs };
  }

  /**
   * Runs prepared commands (`together`) in the session's queue (the caller holds it): the answers of those that ran,
   * at least the first one's, in order; fewer than asked after a failure. `desktop`: where its Chrome belongs;
   * `setup`: where starting its desktop and its Chrome go. `taken`: a person took control (`stopInput`): a command
   * that hadn't started never runs, and one under way stops, whatever it is (a read or a wait holds the daemon, and
   * the person's input waits behind it there), told as `TOOK_OVER`.
   */
  private async perform(
    agent: AgentScope,
    session: Session,
    group: Prepared[],
    allowed: string[],
    link: unknown,
    desktop: boolean,
    signal?: AbortSignal,
    setup?: BrowserSetup,
    vault?: { actor: AgentScope; opening: VaultOpening },
    taken?: AbortSignal,
  ): Promise<BrowserAnswer[]> {
    const p = group[0] as Prepared;
    const { command, args, timeoutMs } = p;
    if (taken?.aborted) return [TOOK_OVER];
    if (session.deadline) session.deadline.step = command;
    session.allowed = allowed;
    const actor = vault?.actor ?? agent;
    const stops = signal && taken ? AbortSignal.any([signal, taken]) : (signal ?? taken);
    /** The answer to an action on a tab that is gone, once the agent's tab is held and in front (`workTab`). */
    const elsewhere = async () => {
      const lost = await this.workTab(session, { raise: NAVIGATIONS.has(command), signal: stops });
      if (!lost || !actsOnPage(p) || NAVIGATIONS.has(command)) return null;
      const now = session.chrome ? await this.pages(session.chrome, stops) : null;
      return tabGone(now?.find((t) => t.id === session.tab)?.url);
    };
    if (command === "agentes:type_secret" || command === "agentes:type_vault") {
      const gone = await elsewhere();
      if (gone) return [gone];
    }
    if (command === "agentes:type_secret") {
      session.secretAt = Date.now();
      const answer = await this.typeSecret(agent, session, args, timeoutMs, stops, actor);
      this.noteAct(session, command, [], answer, link);
      return [answer];
    }
    if (command === "agentes:type_vault") {
      session.secretAt = Date.now();
      const opening = vault?.opening ?? this.vaultOpening(actor, session);
      try {
        const answer = await this.typeVault(actor, session, args, timeoutMs, opening, stops);
        this.noteAct(session, command, [], answer, link);
        return [answer];
      } finally {
        if (!vault) opening.close();
      }
    }
    // A screenshot or PDF into a folder that isn't there yet (`screenshots/…`): made first.
    if (FILE_OUTPUTS.has(command)) {
      for (const a of args) {
        if (path.isAbsolute(a) && isInside(session.folder, a)) await mkdir(path.dirname(a), { recursive: true });
      }
    }
    if (command === "close") {
      // The agent closes its browser: the daemon lets go of it, then its Chrome stops (the profile stays).
      const answer: BrowserAnswer = session.chrome
        ? await this.run(session, ["close"], { timeoutMs: QUICK_TIMEOUT_MS })
        : { success: true, data: { closed: true } };
      await this.stopChrome(session);
      session.aliveAt = null;
      session.url = undefined;
      session.viewport = undefined;
      this.noteAct(session, command, args, answer, link);
      return [answer];
    }
    if (!READS.has(command)) await this.ensureOwnChrome(agent, session, desktop, allowed, false, setup);
    if (session.deadline) session.deadline.step = command;
    // A wait needs no page showing, but the look that shares its process does.
    if (group.some((g) => !NO_PAGE.has(g.command))) {
      const gone = await elsewhere();
      if (gone) return [gone];
    }
    if (command === "agentes:viewport") {
      const answer = this.setViewport(session, browserViewportOf(args) ?? null);
      this.noteAct(session, command, args, answer, link);
      return [answer];
    }
    if (READS.has(command)) {
      if (!(await this.browserOpen(session, signal))) {
        return [NOT_OPEN];
      }
      // A page can move off the allowed sites by itself (a script redirect): checked before it is read.
      if (allowed.length > 0) {
        const left = await this.leftAllowedSites(session, allowed, signal);
        if (left) return [{ success: false, data: null, error: left }];
      }
    }
    session.holding = command !== "tab" && !args.includes("--new-tab");
    const human =
      (HUMAN_COMMANDS.has(command) ? await this.humanly(session, command, args, timeoutMs, stops) : null) ??
      (await this.humanAtPoint(session, command, args, timeoutMs, stops));
    if (taken?.aborted && !human?.success) {
      // Cut off during a press, the button would stay down under the person's pointer.
      if (POINTER_COMMANDS.has(command)) await this.run(session, ["mouse", "up"], { timeoutMs: QUICK_TIMEOUT_MS });
      return [TOOK_OVER];
    }
    if (!human) {
      await this.toolbarGoes(session, command, stops);
      await this.pointerStays(session, p, stops);
    }
    let ran = human ? [human] : await this.runTogether(session, group, stops);
    // Its Chrome closed (a crash, a program that ended it) and nothing of the group ran. A page opens in a new one,
    // once; anything else was meant for the page that is gone. A gesture may have begun: its own answer stands.
    if (!human && !stops?.aborted && ran.every(neverRan) && (await this.chromeLeft(session, stops))) {
      this.opts.log(`the browser of ${agent.handle} had closed before "${command}"`);
      await this.stopChrome(session);
      if (NAVIGATIONS.has(command) || (command === "tab" && args[0] === "new")) {
        await this.ensureOwnChrome(agent, session, desktop, allowed, false, setup);
        if (session.deadline) session.deadline.step = command;
        ran = await this.runTogether(session, group, stops);
      } else ran = ran.map(() => NOT_OPEN);
    }
    if (command === "upload" && !ran[0]?.success && NOT_A_FILE_FIELD.test(ran[0]?.error ?? "")) {
      ran[0] = await this.uploadByPicker(session, args, timeoutMs, stops);
    }
    ran = ran.map((answer) => (taken?.aborted && !answer.success ? TOOK_OVER : answer));
    session.holding = false;
    const last = ran.length - 1;
    const held = ran[last] as BrowserAnswer;
    if (!held.success && !group[last]?.tolerate && DAEMON_HELD.test(held.error ?? "")) {
      // Asking the daemon anything (its page, `close`) waits behind the hung command: Chrome stopping lets go of it.
      const on = group[last]?.command ?? command;
      this.opts.log(`the browser of ${agent.handle} stopped answering on "${on}": its Chrome stops`);
      await this.stopChrome(session);
      ran[last] = BROWSER_HUNG;
    }
    // agent-browser sizes the page for a full-page shot and leaves it at the window's pixel ratio after (measured on
    // Chrome for Testing 156): the emulated size goes back.
    if (session.viewport && command === "screenshot" && (args.includes("--full") || args.includes("-f"))) {
      this.setViewport(session, session.viewport);
    }
    // Up when it just answered (the next read skips the check); unknown after an error.
    session.aliveAt = ran[last]?.success ? this.now() : null;
    ran.forEach((answer, i) => {
      const { command, args } = group[i] as Prepared;
      this.noteAct(session, command, args, answer, link);
      // The tab it opened or went to is the one it works in now; one it closed or named no more, the browser's own pick.
      const at = isRecord(answer.data) && typeof answer.data.targetId === "string" ? answer.data.targetId : undefined;
      if (at || (command === "tab" && args.length > 0) || args.includes("--new-tab")) session.tab = at;
    });
    // After anything that may move the page (a click, a tab switch, a new tab…): still on an allowed site?
    if (allowed.length > 0 && !READS.has(command)) {
      const left = await this.leftAllowedSites(session, allowed, signal);
      if (left) return [{ success: false, data: null, error: left }];
    }
    return ran;
  }

  /**
   * Commands as given to `agent-browser`, in one process (`batch`) when there are several: their answers, up to the
   * first failure that isn't tolerated. A tolerated one's failure ends that process and the rest goes in another; what
   * it left waiting on a browser that doesn't answer (`DAEMON_HELD`) isn't asked again before a command that matters.
   */
  private async runTogether(session: Session, group: Prepared[], signal?: AbortSignal): Promise<BrowserAnswer[]> {
    // Every snapshot, whoever asks for it: a page that won't take the script is read as it is.
    const steps = group.flatMap((p) => [
      ...(p.command === "snapshot" ? [{ args: ["eval", NAME_CONTROLS], timeoutMs: QUICK_TIMEOUT_MS, of: null }] : []),
      {
        // `--human`: its drag goes along an eased curve from where the pointer is, slower than a script's.
        args: [p.command, ...p.args, ...(p.command === "drag" && !p.args.includes("--human") ? ["--human"] : [])],
        timeoutMs: p.timeoutMs,
        of: p,
      },
    ]);
    const answers: BrowserAnswer[] = [];
    for (let at = 0; at < steps.length; ) {
      const left = steps.slice(at);
      const opts = { timeoutMs: left.reduce((ms, s) => ms + s.timeoutMs, 0), ...(signal ? { signal } : {}) };
      const only = left.length === 1 ? left[0] : undefined;
      const out = only
        ? await this.run(session, only.args, opts)
        : await this.run(session, ["batch", "--bail"], { ...opts, stdin: JSON.stringify(left.map((s) => s.args)) });
      const results = only ? null : batchResults(out);
      for (const result of results?.length ? results : [null]) {
        const step = steps[at++];
        if (!step) break;
        const answer = results ? stepAnswer(result) : out;
        if (step.of) answers.push(answer);
        if (answer.success) continue;
        if (step.of && !step.of.tolerate) return answers;
        if (DAEMON_HELD.test(answer.error ?? "") || signal?.aborted) {
          for (; at < steps.length && steps[at]?.of?.tolerate !== false; at++) if (steps[at]?.of) answers.push(answer);
        }
        break;
      }
    }
    return answers;
  }

  /**
   * An `upload` aimed at a button that opens the system's file picker: the button is pressed as any click is, and the
   * files go to the field the page asked them for (`uploadToPicker`). A button that sends a form is never pressed.
   */
  private async uploadByPicker(
    session: Session,
    args: string[],
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<BrowserAnswer> {
    const [target = "", ...files] = args.filter((a) => !a.startsWith("-"));
    const failed = (error: string): BrowserAnswer => ({ success: false, data: null, error });
    const nothing = failed(
      "That isn't a file field, and pressing it didn't open a file picker the page takes files from. Read the page: the field or its button may be somewhere else, or behind a menu or a dialog this opened.",
    );
    const chrome = session.chrome;
    const tab = chrome ? await this.activeTab(session, chrome, signal) : null;
    if (!chrome || !tab) return failed("That isn't a file field, and the page couldn't be reached to press it");
    const timeout = AbortSignal.timeout(timeoutMs);
    let pointed: BrowserAnswer | undefined;
    try {
      const sent = await uploadToPicker({
        wsUrl: `ws://127.0.0.1:${chrome.port}/devtools/page/${tab}`,
        connect: this.opts.connectPage ?? ((url) => new WebSocket(url) as unknown as StreamSocket),
        files,
        point: async (command) => {
          pointed =
            (await this.humanly(session, command, [target], timeoutMs, signal)) ??
            (await this.run(session, [command, target], { timeoutMs, ...(signal ? { signal } : {}) }));
          // Cut off during the press, the button would stay down under the person's pointer.
          if (signal?.aborted) await this.run(session, ["mouse", "up"], { timeoutMs: QUICK_TIMEOUT_MS });
          return pointed.success;
        },
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        ...(this.opts.pickerMs === undefined ? {} : { pickerMs: this.opts.pickerMs }),
      });
      if (sent) return { success: true, data: { files } };
      return pointed?.success === false ? pointed : nothing;
    } catch (err) {
      return failed(err instanceof Error ? err.message : String(err));
    }
  }

  /**
   * Says where the agent's pointer goes, as the gesture starts: whoever watches sees it arrive (ADR 0040 §7.2).
   * With its window on the agent's desktop (`corner`: the page's corner there), the same point on that screen too.
   */
  private pointerGoes(
    session: Session,
    to: Point,
    view: { width: number; height: number },
    act: AgentPointerAct,
    corner?: Point,
  ) {
    session.pointerView = { width: view.width, height: view.height };
    session.pointerCorner = corner;
    this.pointerSays(session, to, act);
  }

  /**
   * Says what the agent's pointer does at `to` on the page last measured (`pointerGoes`), and on the agent's desktop
   * unless `desktop` is false (a page change there goes to Chrome's toolbar instead, `toolbarGoes`).
   */
  private pointerSays(session: Session, to: Point, act: AgentPointerAct, desktop = true) {
    const { agentId, pointerView: view, pointerCorner: corner } = session;
    if (!view) return;
    this.opts.send({ type: "browser.pointer", agentId, x: to.x, y: to.y, ...view, act });
    if (!corner || !desktop) return;
    this.opts.send({ type: "desktop.pointer", agentId, x: corner.x + to.x, y: corner.y + to.y, ...DESKTOP_SIZE, act });
  }

  /**
   * A gesture with no point of its own shows where the pointer is: a page loading (`open`) or awaited (`wait`, not
   * the server's own settling, which tolerates failing), or the page scrolled from the middle of its view when the
   * pointer hasn't been on it yet.
   */
  private async pointerStays(session: Session, p: Prepared, signal?: AbortSignal) {
    const { command, args } = p;
    if (command === "wait" && !p.tolerate && session.pointer) return this.pointerSays(session, session.pointer, "wait");
    if ((NAVIGATIONS.has(command) || command in TOOLBAR_GOES) && session.pointer) {
      return this.pointerSays(session, session.pointer, "open", false);
    }
    const way = command === "scroll" ? SCROLL_WAYS[args[0] ?? ""] : undefined;
    if (!way) return;
    if (session.pointer && session.pointerView) return this.pointerSays(session, session.pointer, way);
    const seen = await this.run(session, ["eval", session.headed ? VIEWPORT_ON_SCREEN : VIEWPORT], {
      timeoutMs: QUICK_TIMEOUT_MS,
      ...(signal ? { signal } : {}),
    });
    const viewed = ((isRecord(seen.data) && seen.data.result) || []) as number[];
    const [width = 0, height = 0] = viewed;
    if (width < 1 || height < 1) return;
    this.pointerGoes(session, { x: width / 2, y: height / 2 }, { width, height }, way, screenCorner(viewed));
  }

  /**
   * A page change by its address or by Chrome's own buttons (`TOOLBAR_GOES`), in its window on the agent's desktop:
   * the pointer goes to the address bar or to that button as it starts, so whoever watches the desktop sees the agent
   * go somewhere, as they see its clicks; a search that only opens pages would show no pointer at all. Not for a
   * browser card, whose picture is the page without the bar.
   */
  private async toolbarGoes(session: Session, command: string, signal?: AbortSignal) {
    const goes = TOOLBAR_GOES[command];
    if (!goes || !session.headed) return;
    // Its window is maximized and stays where it was measured.
    if (!session.pointerCorner) {
      const seen = await this.run(session, ["eval", VIEWPORT_ON_SCREEN], {
        timeoutMs: QUICK_TIMEOUT_MS,
        ...(signal ? { signal } : {}),
      });
      session.pointerCorner = screenCorner(((isRecord(seen.data) && seen.data.result) || []) as unknown[]);
    }
    const corner = session.pointerCorner;
    if (!corner) return;
    const x = corner.x + TOOLBAR[goes.at];
    const y = corner.y + TOOLBAR.y;
    if (x < 0 || y < 0 || x > DESKTOP_SIZE.width || y > DESKTOP_SIZE.height) return;
    this.opts.send({ type: "desktop.pointer", agentId: session.agentId, x, y, ...DESKTOP_SIZE, act: goes.act });
  }

  /**
   * The agent's commands stay on the tab it works in (`session.tab`), and that tab is the one in front: what whoever
   * watches its desktop sees, and the only kind of tab Chrome draws and gives pointer events at once.
   *
   * `agent-browser` (measured on 0.42.0) starts on the first tab Chrome names, not the one in front, and moves to any
   * tab that opens later, whoever opened it: a program on the desktop, a person, a page restored late. The next key
   * would go to that page. So only a tab the agent's own opened (a link, a sign-in window) is followed; from any other
   * `agent-browser` is switched back, and when one of those closes, to the tab that opened it. A tab that came and went
   * between two commands moves it too, and so does its daemon starting again (it stops when idle). While none of that
   * happened and Chrome's tabs are the ones last seen, this costs one HTTP call.
   *
   * `person`: for the live view of whoever takes the browser, during their turn too, when tabs are otherwise theirs.
   *
   * True: the agent's tab is gone, and another one took its place without the agent having seen it.
   */
  private async workTab(
    session: Session,
    {
      pages,
      raise = false,
      person = false,
      signal,
    }: { pages?: Page[]; raise?: boolean; person?: boolean; signal?: AbortSignal } = {},
  ): Promise<boolean> {
    const chrome = session.chrome;
    if (!chrome) return false;
    // The tab a person leaves it on is the agent's next.
    if (!person && (this.personsTurn(session.agentId) || this.driving(session))) {
      session.tab = undefined;
      return false;
    }
    const open = pages ?? (await this.pages(chrome, signal));
    if (!open?.length) return false;
    const seen = open
      .map((p) => p.id)
      .sort()
      .join(" ");
    let lost = false;
    // The first look also connects `agent-browser` to a Chrome that only runs, which its status alone never does.
    if (!session.tab || seen !== session.tabsSeen || (!pages && !this.answering(session))) {
      // Before asking: a tab that comes or goes meanwhile clears it again (`countTraffic`).
      session.tabsSeen = seen;
      const listed = await this.run(session, ["tab"], {
        timeoutMs: QUICK_TIMEOUT_MS,
        notUse: true,
        ...(signal ? { signal } : {}),
      });
      const tabs = (isRecord(listed.data) && Array.isArray(listed.data.tabs) ? listed.data.tabs : []).filter(isRecord);
      const at = tabs.find((t) => t.active === true);
      const known = (id: string) => tabs.find((t) => t.targetId === id);
      if (typeof at?.targetId !== "string") {
        session.tabsSeen = undefined;
        return false;
      }
      session.aliveAt = this.now();
      // It hears of a new tab on its own connection, maybe later than Chrome lists it, and moves there then.
      if (open.some((p) => isWebPage(p.url) && !known(p.id))) session.tabsSeen = undefined;
      let own = session.tab;
      while (own && !known(own)) own = session.openers.get(own) ?? undefined;
      lost = session.tab !== undefined && own !== session.tab;
      const back = own && at.targetId !== own && (lost || !this.openedFrom(session, at.targetId)) ? known(own) : null;
      session.tab = back ? own : at.targetId;
      session.tabName = { id: session.tab as string, name: String((back ?? at).tabId) };
      if (back && !(await this.goBack(session))) {
        session.tabsSeen = undefined;
        return lost;
      }
    }
    if (session.tab && (raise || open[0]?.id !== session.tab)) {
      await this.chromeCall(chrome, `activate/${session.tab}`, signal).catch(() => undefined);
    }
    return lost;
  }

  /** `agent-browser` to the agent's tab, from one it moved to. */
  private async goBack(session: Session): Promise<boolean> {
    const { id, name } = session.tabName ?? {};
    if (!name || id !== session.tab) return false;
    const { success } = await this.run(session, ["tab", name], { timeoutMs: QUICK_TIMEOUT_MS, notUse: true });
    if (success) this.opts.log(`the browser of ${session.agent.handle} went back to the agent's tab from another one`);
    return success;
  }

  /** The agent's tab opened `tab`, or opened the one that did. One Chrome never told of counts as opened by it. */
  private openedFrom(session: Session, tab: string): boolean {
    let at: string | null | undefined = tab;
    for (let i = 0; i < 10; i++) {
      at = session.openers.get(at);
      if (at === undefined || at === session.tab) return true;
      if (at === null) return false;
    }
    return false;
  }

  /**
   * The tabs a computer that restarted had, opened behind the one Chrome started on, in its window. Not on Chrome's
   * command line: headless Chrome closes at once when it is given more than one page.
   */
  private async openBehind(session: Session, chrome: OwnChrome, urls: readonly string[]) {
    const first = (await this.pages(chrome))?.[0]?.id;
    if (!first) return;
    session.tab = first;
    for (const url of urls) {
      const made = await this.chromeCall(chrome, `new?${encodeURIComponent(url)}`, undefined, "PUT")
        .then((r) => r.json() as Promise<unknown>)
        .catch(() => null);
      if (isRecord(made) && typeof made.id === "string") session.openers.set(made.id, null);
    }
    await this.chromeCall(chrome, `activate/${first}`).catch(() => undefined);
  }

  /**
   * A `click`, `dblclick`, `hover`, `fill` or `type` on one element as a person does it (`humanSteps`), in two
   * batches: the element's box and the viewport, then the pointer path and the press or the keys. Only an element
   * not all in view is scrolled first, and looked at again: `scrollintoview` centers it even when it is in view, and
   * the page would jump under every click. Null when it goes the plain way: other arguments (a flag, `--new-tab`), or
   * an element with no box.
   */
  private async humanly(
    session: Session,
    command: string,
    args: string[],
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<BrowserAnswer | null> {
    const selector = args[0];
    const wants = command === "fill" || command === "type" ? 2 : 1;
    if (!selector || selector.startsWith("-") || args.length !== wants) return null;
    const opts = { timeoutMs, ...(signal ? { signal } : {}) };
    const look = async (first: string[][]) => {
      const seen = batchResults(
        await this.run(session, ["batch", "--bail"], {
          ...opts,
          stdin: JSON.stringify([
            ...first,
            ["get", "box", selector],
            ["eval", session.headed ? VIEWPORT_ON_SCREEN : VIEWPORT],
          ]),
        }),
      );
      const boxOf = (r: unknown) => (isRecord(r) && isRecord(r.result) ? r.result : null);
      const { x, y, width, height } = boxOf(seen?.[first.length]) ?? {};
      const viewed = (boxOf(seen?.[first.length + 1])?.result ?? []) as unknown[];
      const [vw, vh] = viewed;
      const sizes = [width, height, vw, vh] as number[];
      if (typeof x !== "number" || typeof y !== "number" || !sizes.every((n) => n >= 1)) return null;
      const view = { width: vw, height: vh } as Box;
      return { box: { x, y, width, height } as Box, view, corner: screenCorner(viewed) };
    };
    let seen = await look([]);
    if (!seen) return null;
    const { box, view } = seen;
    if (box.x < 0 || box.y < 0 || box.x + box.width > view.width || box.y + box.height > view.height) {
      seen = await look([["scrollintoview", selector]]);
      if (!seen) return null;
    }
    const steps = humanSteps(command, args, seen.box, seen.view, session.pointer, randomSource(), stayed(session));
    // Typing that wouldn't end well inside the command's time goes in at once.
    let ran =
      batchMs([...steps.moves, ...steps.act]) > timeoutMs / 2
        ? [...steps.moves, [command, ...args]]
        : [...steps.moves, ...(steps.check ? [steps.check] : []), ...steps.act];
    session.pointer = steps.to;
    this.pointerGoes(session, steps.to, seen.view, POINTER_ACTS[command] ?? "move", seen.corner);
    if (command === "hover") session.hovered = steps.to;
    let out = await this.run(session, ["batch", "--bail"], {
      ...opts,
      timeoutMs: Math.max(timeoutMs, HELD_PRESS_MS),
      stdin: JSON.stringify(ran),
    });
    let results = batchResults(out);
    // Our own script said no: before the press or once the field was clicked (no field has the focus). The agent's
    // command goes as given then.
    const said = results?.find(failedStep);
    if (isRecord(said) && String(said.error).includes("agentes:")) {
      ran = [[command, ...args]];
      out = await this.run(session, ["batch", "--bail"], { ...opts, stdin: JSON.stringify(ran) });
      results = batchResults(out);
    }
    if (!results) return out;
    const bad = results.find(failedStep);
    if (!bad) {
      // The agent's own command ran last: its answer is the answer.
      const last = results.at(-1);
      if (ran.at(-1)?.[0] === command && results.length === ran.length && isRecord(last)) {
        return { success: true, data: last.result ?? null };
      }
      const done = HUMAN_DONE[command];
      return { success: true, data: done ? { [done]: selector } : { typed: args[1] } };
    }
    const entry = bad as Record<string, unknown>;
    const warning = typeof entry.warning === "string" ? entry.warning : "";
    // A dialog the press opened holds the release until someone answers it, as `agent-browser click` says.
    if (command === "click" && /dialog is blocking the page/.test(warning)) {
      return { success: true, data: { clicked: selector, dialogOpened: true, warning } };
    }
    const error = typeof entry.error === "string" && entry.error ? entry.error : (out.error ?? `Couldn't ${command}`);
    return { success: false, data: null, error: (warning ? `${error}. ${warning}` : error).slice(0, 2000) };
  }

  /**
   * What an agent does on a point of the page, not an element (it works from what it sees, `clickAt` in the engine's
   * browser surface): `mouse move` goes along a path, `mouse up` waits out a held press, and `keyboard inserttext`
   * goes as keys when a field has the focus. Null when it goes the plain way, as what is left of a press does.
   */
  private async humanAtPoint(
    session: Session,
    command: string,
    args: string[],
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<BrowserAnswer | null> {
    const opts = { timeoutMs, ...(signal ? { signal } : {}) };
    const [what, a = "", b = ""] = args;
    if (command === "mouse" && what === "down") {
      session.pressedAt = this.now();
      if (session.pointer && session.pointerView) {
        this.pointerGoes(session, session.pointer, session.pointerView, "click", session.pointerCorner);
      }
    }
    if (command === "mouse" && what === "wheel" && session.pointer) {
      const [dy, dx] = [Number(a), Number(b) || 0];
      const way = dy < 0 ? "scroll-up" : dy > 0 ? "scroll-down" : dx < 0 ? "scroll-left" : "scroll-right";
      if (dy || dx) this.pointerSays(session, session.pointer, way);
    }
    if (command === "mouse" && what === "up" && session.pressedAt !== undefined) {
      const left = session.pressedAt + holdMs(randomSource()) - this.now();
      session.pressedAt = undefined;
      if (left > 0) await new Promise((r) => setTimeout(r, left));
    }
    if (command === "mouse" && what === "move" && args.length === 3) {
      const to = { x: Number(a), y: Number(b) };
      const seen = await this.run(session, ["eval", session.headed ? VIEWPORT_ON_SCREEN : VIEWPORT], opts);
      const viewed = ((isRecord(seen.data) && seen.data.result) || []) as number[];
      const [width = 0, height = 0] = viewed;
      if (!Number.isFinite(to.x) || !Number.isFinite(to.y) || width < 1 || height < 1) return null;
      const view = { width, height };
      const rng = randomSource();
      const from = session.pointer ?? startPoint(to, view, rng);
      const path = moveCommands(pointerPath(from, to, rng, { bounds: view, straight: stayed(session) }));
      session.pointer = to;
      this.pointerGoes(session, to, view, session.pressedAt === undefined ? "move" : "drag", screenCorner(viewed));
      const out = await this.run(session, ["batch", "--bail"], { ...opts, stdin: JSON.stringify(path) });
      const results = batchResults(out);
      return results && !results.some(failedStep) ? { success: true, data: { moved: true, ...to } } : out;
    }
    if (command === "keyboard" && what === "inserttext" && args.length === 2 && a) {
      if ([...a].length > HUMAN.typeMaxChars) return null;
      const keys = keysFor(a, true, randomSource());
      if (batchMs(keys) > timeoutMs / 2) return null;
      const out = await this.run(session, ["batch", "--bail"], {
        ...opts,
        stdin: JSON.stringify([["eval", FOCUSED_FIELD], ...keys]),
      });
      const results = batchResults(out);
      if (!results) return out;
      const bad = results.find(failedStep);
      if (!bad) return { success: true, data: { inserted: true } };
      return isRecord(bad) && String(bad.error).includes("agentes:")
        ? null
        : { success: false, data: null, error: String(isRecord(bad) ? bad.error : out.error).slice(0, 2000) };
    }
    return null;
  }

  /** Paths stay in the agent's folder; URLs go only to allowed sites. Returns the args to run. */
  private checkArgs(command: string, args: string[], folder: string, allowed: string[]): string[] {
    const positional = args.filter((a) => !a.startsWith("-"));
    if (NAVIGATIONS.has(command) && positional[0]) {
      const url = asUrl(positional[0]);
      if (!isWebPage(url))
        throw new RunnerError("not_allowed", "The agent browser only opens web pages (http or https)");
      if (!domainAllowed(url, allowed)) {
        throw new RunnerError("not_allowed", `${hostOf(url)} is outside the sites this agent may use`);
      }
    }
    if (command === "tab" && positional[0] === "new" && positional[1]) {
      const url = asUrl(positional[1]);
      if (!isWebPage(url))
        throw new RunnerError("not_allowed", "The agent browser only opens web pages (http or https)");
      if (!domainAllowed(url, allowed)) {
        throw new RunnerError("not_allowed", `${hostOf(url)} is outside the sites this agent may use`);
      }
    }
    const inFolder = (p: string) => {
      const abs = path.resolve(folder, p);
      if (!isInside(folder, abs)) throw new RunnerError("outside_workspace", `${p} is outside the agent's folder`);
      return abs;
    };
    if (command === "upload") {
      // `upload <selector> <file…>`: the files come from the agent's folder.
      let seenSelector = false;
      return args.map((a) => {
        if (a.startsWith("-")) return a;
        if (!seenSelector) {
          seenSelector = true;
          return a;
        }
        return inFolder(a);
      });
    }
    if (FILE_OUTPUTS.has(command)) {
      return args.map((a) => (a.startsWith("-") || !/[/\\]|\.(png|jpe?g|pdf)$/i.test(a) ? a : inFolder(a)));
    }
    return args;
  }

  /** The agent's session (created on first use, within the per-machine cap). */
  private async session(agent: AgentScope, folder: string): Promise<Session> {
    // A runner or worker that just started closes what an earlier run left: its `close --all` would let go of a
    // session opened meanwhile, and a leftover Chrome still holds the profile until it is killed.
    await this.closing;
    if (this.closed) throw new RunnerError("browser_unavailable", "The runner is stopping");
    const agentId = String(agent.id ?? "");
    const existing = this.sessions.get(agentId);
    if (existing && existing.folder !== folder) {
      // Its folder moved (its handle changed): commands would run in a folder that's gone, so this session closes and
      // one opens in the new folder, its profile moved along with it.
      this.opts.log(`the browser of ${agent.handle} moves to its renamed folder`);
      this.sessions.delete(agentId);
      // Run from the folder that exists now: the old one is gone.
      existing.folder = folder;
      await this.run(existing, ["close"], { timeoutMs: QUICK_TIMEOUT_MS }).catch(() => undefined);
      await this.stopChrome(existing);
    } else if (existing) {
      existing.lastUsed = this.now();
      // The language its next Chrome starts in: the server's latest word (a person changed theirs).
      if (agent.lang) existing.agent = { ...existing.agent, lang: agent.lang };
      return existing;
    }
    let opening = this.opening.get(agentId);
    if (!opening) {
      opening = this.openSession(agentId, agent, folder).finally(() => this.opening.delete(agentId));
      this.opening.set(agentId, opening);
    }
    return opening;
  }

  /** Sessions used within the idle time: what counts against `maxSessions`. */
  private liveSessions() {
    return [...this.sessions.values()].filter((s) => this.now() - s.lastUsed < this.idleMs);
  }

  private async openSession(agentId: string, agent: AgentScope, folder: string): Promise<Session> {
    const closes = this.closes;
    const live = this.liveSessions();
    if (live.length >= this.maxSessions) {
      throw new RunnerError(
        "browser_unavailable",
        `This computer already has ${live.length} browsers open (its limit). Try again in a few minutes.`,
      );
    }
    for (const [id, s] of this.sessions) {
      if (live.includes(s)) continue;
      this.sessions.delete(id);
      void this.stopChrome(s);
    }
    await this.ensureReady();
    await mkdir(path.join(folder, AGENT_BROWSER_PROFILE), { recursive: true });
    // Where screenshots and downloads land: there before the first one (the browser doesn't make them).
    await mkdir(path.join(folder, "screenshots"), { recursive: true });
    await mkdir(path.join(folder, "downloads"), { recursive: true });
    await mkdir(path.dirname(this.configFile), { recursive: true, mode: 0o700 });
    if (!existsSync(this.configFile)) await writeFile(this.configFile, "{}\n", { mode: 0o600 });
    const session: Session = {
      agent,
      agentId,
      name: isProfileKey(agentId)
        ? `profile-${agentId.slice(8, 16)}`
        : `agent-${agentFolderName(agent).suffix.slice(1)}`,
      folder,
      queue: Promise.resolve(),
      lastUsed: this.now(),
      aliveAt: null,
      crashes: new Map(),
      openers: new Map(),
      calls: new Set(),
    };
    // Every browser closed while this one opened (the switch went off, the runner stops): it doesn't open after all.
    if (closes !== this.closes) {
      throw new RunnerError("browser_unavailable", "The browser was closed while it opened. Try again.");
    }
    this.sessions.set(agentId, session);
    this.sweepTimer ??= setInterval(() => void this.sweep(), SWEEP_MS);
    (this.sweepTimer as { unref?: () => void }).unref?.();
    return session;
  }

  /**
   * The agent's Chrome, started when it isn't running: Google Chrome with
   * our flags and the agent's profile, headed on the agent's desktop when it
   * belongs there and the desktop runs (started first), else headless; its pid
   * and display go in `chromes.json`. One running in the other mode starts
   * again in this one on the page it showed, unless someone may be looking
   * (`asked`: a person's own click, `show`, moves it anyway, and never runs it
   * headless: the desktop's own refusal, or Chrome's, is the answer). Starting
   * the desktop and Chrome are timed into `setup`. `restart`: one running starts
   * again where it is, on the page it showed (a new version on disk); what it runs
   * for that isn't a use, so a sweep meanwhile still sees how long it was idle.
   */
  private async ensureOwnChrome(
    agent: AgentScope,
    session: Session,
    onDesktop: boolean,
    allowed: string[],
    asked = false,
    setup?: BrowserSetup,
    restart = false,
  ): Promise<OwnChrome> {
    // A profile's Chrome never goes on a desktop: there the acting agent's own tools could read the shared account.
    const profileSession = isProfileKey(session.agentId);
    if (profileSession && asked) throw new RunnerError("not_allowed", "A browser profile only runs in the background");
    const desktop = onDesktop && !profileSession;
    const running = session.chrome;
    if (!running && session.chromeStarting) {
      if (session.deadline) session.deadline.step = "launch";
      return session.chromeStarting;
    }
    if (running && !restart && ((running.display !== undefined) === desktop || (!asked && this.inView(session)))) {
      return running;
    }
    // A Chrome that keeps closing as it starts isn't started again and again meanwhile: the agent hears why at once.
    const cooling = session.startCooling;
    if (cooling && cooling.until > this.now()) throw cooling.error;
    if (session.deadline) session.deadline.step = desktop ? "desktop" : "launch";
    const where = desktop ? await this.desktopFor(agent, session, asked, setup) : null;
    if (session.deadline) session.deadline.step = "launch";
    if (asked && !where) throw new RunnerError("desktop_unavailable", "The agent's desktop isn't running");
    const startedAt = this.now();
    let page: string | undefined;
    if (running) {
      if (!restart && (running.display !== undefined) === (where !== null)) return running;
      const url = await this.pageUrl(session, undefined, restart).catch(() => null);
      if (url && isWebPage(url) && domainAllowed(url, allowed)) page = new URL(url).href;
      this.opts.log(
        `the browser of ${agent.handle} ${restart ? "restarts on a new Chrome" : where ? "moves to its desktop" : "moves off its desktop"}`,
      );
      await this.run(session, ["close"], { timeoutMs: QUICK_TIMEOUT_MS, notUse: restart }).catch(() => undefined);
      await this.stopChrome(session);
    }
    const profile = path.join(session.folder, AGENT_BROWSER_PROFILE);
    const starting = (async () => {
      const exe = this.chrome() ?? (await this.installChrome());
      if (!exe) {
        const why = this.installer?.lastFailure();
        throw new RunnerError(
          "browser_unavailable",
          this.opts.installedByRoot
            ? CHROME_FAILURES.missingServer
            : CHROME_FAILURES.missing +
                (why
                  ? ` (Installing it from Google failed: ${why}.)`
                  : process.platform === "linux"
                    ? ` On Debian or Ubuntu: ${CHROME_LINUX_COMMAND}`
                    : ""),
        );
      }
      const version = this.diskVersion(true);
      const last = profileChromeVersion(profile);
      if (version && last && Number.parseInt(last, 10) > Number.parseInt(version, 10)) {
        this.opts.log(
          `the browser of ${agent.handle} didn't start: Chrome ${version} is older than its profile's ${last}`,
        );
        throw new RunnerError("browser_unavailable", CHROME_FAILURES.outdated);
      }
      const start = this.opts.startChrome ?? launchChrome;
      await this.clearStaleLock(profile);
      // A Chrome that only restarts or moves to or from the desktop keeps to its one page.
      const reopened = running || profileSession ? null : this.reopenedTabs(profile, allowed);
      const lang = session.agent.lang && LANG_TAG.test(session.agent.lang) ? session.agent.lang : undefined;
      const launch = async (on: ChromeDisplay | null) => {
        prepareProfile(profile, path.join(session.folder, "downloads"), lang);
        const startPage = this.opts.startPageDirectory
          ? path.join(this.opts.startPageDirectory, START_FILE)
          : prepareStartPage(this.startDir(agent), agent, this.opts.startPageData?.(agent));
        session.startPage = startPage;
        session.reopenedPage = !!(reopened?.[0] ?? page);
        await forgetTabs(profile);
        const args = chromeLaunchArgs(
          version,
          profile,
          process.platform,
          lang,
          on !== null,
          reopened?.[0] ?? page,
          this.opts.fixedPorts?.cdp ?? 0,
          this.opts.privateNetwork?.(),
          egressProxyChromeArgs(),
        );
        try {
          const env = on ? chromeEnv(on) : undefined;
          const started = await start(exe, args, profile, env).catch(async (err: unknown) => {
            // It exited at once, its start handed to a Chrome that took the profile meanwhile: that one stops, and
            // this starts once more.
            if (!(err instanceof ChromeStartError) || err.missing.length > 0 || !(await this.clearStaleLock(profile))) {
              throw err;
            }
            this.opts.log(`the browser of ${agent.handle} started again: another Chrome on its profile took its start`);
            await forgetTabs(profile);
            return start(exe, args, profile, env);
          });
          if (on) started.display = on.display;
          return started;
        } catch (err) {
          if (err instanceof ChromeStartError) {
            this.opts.log(
              `the browser of ${agent.handle} didn't start: ${err.message}${err.detail ? ` (${err.detail})` : ""}`,
            );
          }
          throw err;
        }
      };
      let chrome: OwnChrome;
      try {
        chrome = await launch(where).catch((err: unknown) => {
          // Libraries Chrome can't load fail a headless start just the same, and aren't the desktop's doing. Nor is a
          // slow start: headless, whoever watches the desktop would see nothing of the agent's work for minutes.
          if (!where || asked || (err instanceof ChromeStartError && (err.missing.length > 0 || err.slow))) throw err;
          // A headed start failed (its desktop went away or hung under it): headless for now, like a desktop that
          // can't start.
          session.desktopFailedAt = this.now();
          this.opts.log(
            `the browser of ${agent.handle} runs headless: ${err instanceof Error ? err.message : String(err)}`,
          );
          return launch(null);
        });
      } catch (err) {
        // Chrome's own words stay in the log: the agent tells the person what failed, plainly.
        if (!(err instanceof ChromeStartError)) {
          this.opts.log(`the browser of ${agent.handle} didn't start: ${err instanceof Error ? err.message : err}`);
        }
        const failed = err instanceof ChromeStartError ? err : null;
        const error = new RunnerError(
          "browser_unavailable",
          failed?.profile
            ? CHROME_FAILURES.profile
            : failed?.missing.length
              ? `${CHROME_FAILURES.start} ${missingLibrariesText(failed.missing)}`
              : failed?.why
                ? `${CHROME_FAILURES.start} ${failed.why}`
                : CHROME_FAILURES.start,
        );
        if (failed && failed.missing.length === 0) {
          session.startFails = (session.startFails ?? 0) + 1;
          if (session.startFails >= START_FAILS) {
            session.startCooling = { until: this.now() + START_COOL_MS, error };
            this.opts.log(
              `the browser of ${agent.handle} closed while starting ${session.startFails} times in a row: not started again for ${START_COOL_MS / 1000} s`,
            );
          }
        }
        throw error;
      }
      session.startFails = 0;
      session.startCooling = undefined;
      session.chrome = chrome;
      // Opened again once; a start that failed keeps the record for the next one.
      if (reopened) this.dropTabs(session);
      session.version = version ?? undefined;
      session.outdatedAt = undefined;
      session.headed = chrome.display !== undefined;
      session.aliveAt = null;
      session.tab = undefined;
      session.tabsSeen = undefined;
      session.openers.clear();
      session.pointerCorner = undefined;
      session.memory = this.memoryCounters();
      await this.rememberChrome(chrome.pid, profile, chrome.display);
      const launchedAt = this.now();
      void chrome.exited.then(() => {
        void this.forgetChrome(chrome.pid);
        if (session.chrome !== chrome) return;
        // With a fixed debugging port, a start handed to a Chrome already on the profile answers on that Chrome's
        // port and its own process exits: the next start stops that Chrome first (`clearStaleLock`).
        if (this.now() - launchedAt < CHROME_HANDOFF_MS) {
          this.opts.log(`the browser of ${agent.handle} closed as it started: another Chrome may hold its profile`);
        }
        // It closed under us (a crash, the person quit it): the next command starts it again.
        session.chrome = undefined;
        session.aliveAt = null;
        this.changed();
      });
      await this.countTraffic(session, chrome);
      if (reopened) await this.openBehind(session, chrome, reopened.slice(1));
      this.mark(setup, "launch", startedAt);
      return chrome;
    })();
    session.chromeStarting = starting;
    try {
      return await starting;
    } finally {
      if (session.chromeStarting === starting) session.chromeStarting = undefined;
    }
  }

  /** A new Chrome's traffic is counted from its first command on: the counter attaches first (1 s at most). */
  private async countTraffic(session: Session, chrome: OwnChrome) {
    if (!chrome.wsPath) return;
    const counter = countChromeTraffic(
      `ws://127.0.0.1:${chrome.port}${chrome.wsPath}`,
      this.opts.connectDevtools,
      (page) => this.pageCrashed(session, chrome, page),
      (targetId, popup, openerId) => {
        session.openers.set(targetId, openerId);
        session.tabsSeen = undefined;
        // Between two commands of the process running now, so the next one is in the agent's tab again.
        if (session.holding && session.running && session.tab && !this.openedFrom(session, targetId))
          void this.goBack(session);
        this.followTab(session, targetId, true);
        if (!popup && !this.personsTurn(session.agentId)) return;
        session.keptTabs ??= new Set();
        session.keptTabs.add(targetId);
      },
      (targetId) => {
        session.tabsSeen = undefined;
        this.followTab(session, targetId, false);
      },
      (contextId) => this.layoutContexts.has(contextId),
      (code) =>
        this.opts.log(
          `the browser of ${session.name}: the runner's connection to Chrome closed (${code ?? "no code"}) while it ran, and was made again`,
        ),
      (first) => this.startPageScript(session, first),
      chrome.display === undefined
        ? headlessIdentity(chromeUserAgent(session.version ?? null), session.version ?? null)
        : null,
    );
    this.counters.set(chrome, counter);
    if (session.viewport) counter.emulate(emulationCommands(session.viewport, session.version ?? null));
    void chrome.exited.then(() => {
      const last = counter.take();
      this.trafficLeft.up += last.up;
      this.trafficLeft.down += last.down;
      counter.close();
      this.counters.delete(chrome);
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([counter.attached, new Promise((r) => (timer = setTimeout(r, TRAFFIC_ATTACH_MS)))]);
    clearTimeout(timer);
    this.hideTabs(session.agentId);
  }

  /** `agentes:viewport` (protocol 52): every tab of the session's Chrome shows its page at that size, or its own. */
  private setViewport(session: Session, viewport: BrowserViewport): BrowserAnswer {
    const counter = session.chrome ? this.counters.get(session.chrome) : undefined;
    if (!counter) return { success: false, data: null, error: "This computer's browser can't change its page size" };
    session.viewport = viewport ?? undefined;
    counter.emulate(viewport ? emulationCommands(viewport, session.version ?? null) : null);
    return { success: true, data: viewport ?? { device: "desktop" } };
  }

  /**
   * A tab's page died: opened again once, and the agent's next action is told. One that dies again before the
   * agent heard of it shows our notice instead, once: a page that can't even start there (the slice's last task
   * taken, or its memory held by another process) would die again at once, and from then on it stays on Chrome's
   * own page, so nothing starts again and again while the agent isn't there. It ran out of memory when the agents'
   * memory, which they share, reached its limit since its Chrome started or a page last died. A page that dies while a
   * newer Chrome waits on disk died because the update replaced Chrome's files under it: Chrome restarts on the new
   * one instead, on that page, after what the agent is doing now.
   */
  private pageCrashed(session: Session, chrome: OwnChrome, page: CrashedPage) {
    if (session.chrome !== chrome) return;
    const before = session.memory;
    const now = this.memoryCounters();
    session.memory = now;
    const memory = !!before && !!now && OUT_OF_MEMORY.some((k) => (now[k] ?? 0) > (before[k] ?? 0));
    const times = (session.crashes.get(page.targetId) ?? 0) + 1;
    session.crashes.set(page.targetId, times);
    const disk = times === 1 ? this.diskVersion(true) : null;
    const updated = !!disk && !!session.version && disk !== session.version && session.updatedTo !== disk;
    if (updated) {
      session.updatedTo = disk;
      void this.enqueue(session, () => this.restartOnUpdate(session, disk, true)).catch(() => undefined);
    } else if (times === 1) page.reopen();
    else if (times === 2) page.show(crashPage(memory, this.opts.locale?.(session.agent)));
    session.crash = { memory, again: times > 1 };
    const left = updated
      ? "restarting on the new Chrome"
      : times === 1
        ? "reloaded"
        : times === 2
          ? "left on our notice"
          : "left on Chrome's page";
    this.opts.log(`the browser of ${session.name}: a page ${memory ? "ran out of memory" : "crashed"}, ${left}`);
  }

  private memoryCounters(): Record<string, number> | null {
    const files = this.opts.memoryEvents;
    if (!files) return null;
    const [agent, agents] = [cgroupCounters(files.agent), cgroupCounters(files.agents)];
    return agent || agents ? { oom_kill: agent?.oom_kill ?? 0, oom: agents?.oom ?? 0 } : null;
  }

  /**
   * How the agent's page died since it last heard, said once: after it, a page that dies is reloaded again. Not
   * while a person has its browser or is asked to take it: what comes then is theirs or the server's (a person
   * opening a site), and the agent hears it at its first action after their turn.
   */
  private takeCrash(session: Session, ran: boolean): BrowserAnswer | null {
    const crash = session.crash;
    if (!crash || this.handoffs.has(session.agentId)) return null;
    session.crash = undefined;
    session.crashes.clear();
    return { success: false, data: null, error: crashNotice(crash, ran) };
  }

  /** What the agents' Chromes sent and received since the last call, those that are gone included (protocol 23). */
  takeTraffic(): { up: number; down: number } {
    const total = this.trafficLeft;
    this.trafficLeft = { up: 0, down: 0 };
    for (const counter of this.counters.values()) {
      const t = counter.take();
      total.up += t.up;
      total.down += t.down;
    }
    return total;
  }

  /**
   * The agent's Chrome stops (the profile, and so its logins, stay). It is asked to close itself first, as a person
   * quits it, so what it holds reaches the profile: measured 2026-10-31 on Chrome for Testing 155, cookies set a
   * second and a half before a SIGTERM were gone at the next start, the "remember me" one too in three runs of four
   * (a sign-in just before the browser moved to or from the agent's desktop); 35 s before it, or with
   * `Browser.close`, they stayed. One that doesn't close in time is signaled, then killed.
   */
  private async stopChrome(session: Session) {
    const chrome = session.chrome ?? (await session.chromeStarting?.catch(() => undefined));
    session.chrome = undefined;
    session.aliveAt = null;
    if (!chrome) return;
    // Closed while the runner runs (idle, stopped, reclaimed), it starts on its one page next time, on any boot. A
    // runner that is stopping (a reboot stops both at once) keeps its tabs for the next boot.
    if (!this.closed) this.dropTabs(session);
    const counter = this.counters.get(chrome);
    if (counter) {
      counter.quit();
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([chrome.exited, new Promise((r) => (timer = setTimeout(r, CHROME_QUIT_MS)))]);
      clearTimeout(timer);
    }
    chrome.kill();
    await chrome.exited;
    await this.forgetChrome(chrome.pid);
  }

  /**
   * The agent's desktop for a headed Chrome, started when it isn't running.
   * Null when it can't be there now: Chrome runs headless meanwhile, and a
   * desktop that failed to start isn't tried again for a while (each try can
   * take seconds). A person who `asked` from that desktop gets it tried at once,
   * and its refusal. A desktop that had to start is timed into `setup`.
   */
  private async desktopFor(
    agent: AgentScope,
    session: Session,
    asked = false,
    setup?: BrowserSetup,
  ): Promise<ChromeDisplay | null> {
    const desktops = this.opts.desktops;
    if (!desktops) return null;
    const failedAt = session.desktopFailedAt;
    if (!asked && failedAt !== undefined && this.now() - failedAt < DESKTOP_RETRY_MS) return null;
    const since = this.now();
    try {
      const ensured = await desktops.ensure(agent, { chrome: true });
      if (ensured?.started) this.mark(setup, "desktop", since);
    } catch (err) {
      session.desktopFailedAt = this.now();
      if (asked) throw err;
      this.opts.log(
        `the browser of ${agent.handle} runs headless: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
    session.desktopFailedAt = undefined;
    const on = desktops.session(agent.id);
    return on ? { display: on.display, xauthority: on.xauthority } : null;
  }

  /** Someone may be looking at the agent's Chrome, or working in it (`watched`), or its agent holds it. */
  private inView(session: Session) {
    return this.watched(session) || this.opts.kept?.(session.agentId) === true;
  }

  /** Its Chrome runs with no window although it belongs on the agent's desktop: the server is told. */
  private offDesktop(session: Session, desktop: boolean) {
    const off = desktop && session.chrome?.display === undefined && !!session.chrome && !isProfileKey(session.agentId);
    return off ? { offDesktop: true as const } : {};
  }

  /** Its live view, a person's turn, its desktop's viewers. */
  private watched(session: Session) {
    return (
      !!session.stream || !!session.streamOpening || this.personsTurn(session.agentId) || this.desktopWatched(session)
    );
  }

  /** The agent's Chrome is on its desktop, and someone watches or controls that desktop. */
  private desktopWatched(session: Session) {
    if (session.chrome?.display === undefined) return false;
    return (this.opts.desktops?.status({ id: session.agentId }).streams ?? 0) > 0;
  }

  /**
   * Whether the agent's Chrome is on its desktop and in use (a command within
   * the idle time, its live view, a person's turn): its desktop doesn't stop
   * as idle under it.
   */
  onDesktopInUse(agentId: string): boolean {
    const s = this.sessions.get(agentId);
    if (!s || s.chrome?.display === undefined) return false;
    return !!s.stream || !!s.streamOpening || this.held(agentId) || this.now() - s.lastUsed < this.idleMs;
  }

  /**
   * Idle browsers close: no command (or frame) for the idle time, nobody
   * watching, and no help request open for that agent.
   */
  async sweep() {
    for (const [agentId, s] of this.sessions) {
      // A person on its desktop may be working in it without a command: that counts as use.
      if (this.desktopWatched(s)) s.lastUsed = this.now();
      if (s.stream || s.streamOpening || this.held(agentId)) {
        // Someone on the page holds an update off for a while after; its agent's own hold only as `updateDue` says.
        if (this.watched(s)) s.heldAt = this.now();
        // Kept for good (ADR 0176), its tabs would pile up from run to run: once each idle spell, its duplicates and
        // blank tabs close.
        else if (s.chrome && (s.tidiedAt ?? 0) <= s.lastUsed && this.now() - s.lastUsed >= TIDY_IDLE_MS) {
          s.tidiedAt = this.now();
          void this.enqueue(s, () => this.tidyTabs(s, "idle")).catch(() => undefined);
        }
        // `agent-browser` stops on its own idle timeout: a command keeps it up for whoever is still on the page.
        // Not a use: once nobody holds it, its idle time counts from the last real one.
        if (s.chrome && this.now() - (s.commandAt ?? 0) >= this.idleMs - 2 * SWEEP_MS) {
          await this.enqueue(s, () =>
            this.run(s, ["stream", "status"], { timeoutMs: QUICK_TIMEOUT_MS, notUse: true }),
          ).catch(() => undefined);
        }
      } else if (this.now() - s.lastUsed >= this.idleMs) {
        this.sessions.delete(agentId);
        this.changed();
        await this.enqueue(s, async () => {
          if (s.chrome) await this.run(s, ["close"], { timeoutMs: QUICK_TIMEOUT_MS }).catch(() => undefined);
          await this.stopChrome(s);
        }).catch(() => undefined);
        continue;
      }
      const disk = this.diskVersion();
      if (disk && this.updateDue(s, disk)) {
        s.updatedTo = disk;
        void this.enqueue(s, () => this.restartOnUpdate(s, disk)).catch(() => undefined);
      }
    }
  }

  /** The browser `reclaimIdle` would close: a running Chrome nobody holds, no command under way, unused for a while. */
  private reclaimable() {
    let best: Session | null = null;
    for (const [agentId, s] of this.sessions) {
      if (!s.chrome || s.queued || s.chromeStarting || this.inView(s) || this.held(agentId)) continue;
      // Someone watching it a moment ago may come back to the page: that counts as use here.
      if (this.now() - Math.max(s.lastUsed, s.heldAt ?? 0) < BROWSER_RECLAIM_IDLE_MS) continue;
      if (!best || s.lastUsed < best.lastUsed) best = s;
    }
    return best;
  }

  /**
   * The server hosting the computer is short of memory: every running Chrome nobody is on, with no command under way
   * and unused for `BROWSER_RECLAIM_IDLE_MS`, closes its duplicate and blank tabs (`tidyTabs`) and frees what it can
   * without closing a tab (`TrafficCounter.ease`). One its agent holds (ADR 0176) is only tidied: a background page of
   * it may have to stay live. How many.
   */
  async easeIdle(): Promise<number> {
    let eased = 0;
    for (const [agentId, s] of [...this.sessions]) {
      const counter = s.chrome ? this.counters.get(s.chrome) : undefined;
      if (!counter || s.queued || s.chromeStarting || this.watched(s)) continue;
      if (this.now() - Math.max(s.lastUsed, s.heldAt ?? 0) < BROWSER_RECLAIM_IDLE_MS) continue;
      const kept = this.opts.kept?.(agentId) === true;
      eased++;
      await this.enqueue(s, async () => {
        s.tidiedAt = this.now();
        await this.tidyTabs(s, "idle").catch(() => undefined);
        if (!kept) counter.ease();
      }).catch(() => undefined);
    }
    return eased;
  }

  /** When the browser `reclaimIdle` would close was last used; null: none may close. */
  reclaimCandidate(): number | null {
    return this.reclaimable()?.lastUsed ?? null;
  }

  /** A turn needs memory: the least recently used idle browser closes (`reclaimable`); false when none could. */
  async reclaimIdle(): Promise<boolean> {
    const s = this.reclaimable();
    if (!s) return false;
    this.sessions.delete(s.agentId);
    this.changed();
    await this.enqueue(s, async () => {
      await this.run(s, ["close"], { timeoutMs: QUICK_TIMEOUT_MS }).catch(() => undefined);
      await this.stopChrome(s);
    }).catch(() => undefined);
    return true;
  }

  /**
   * Whether the agent's Chrome restarts now on the newer `disk` version (it updated itself): once per version, and
   * only while nobody needs it, so a browser is never restarted mid-task: no command, nobody watching it and no
   * person's turn for `UPDATE_IDLE_MS`. One that idles out first simply starts on the new version next time. Its
   * agent's hold keeps it off for `KEPT_UPDATE_WAIT_MS` at most from when the newer one was first seen here.
   */
  private updateDue(s: Session, disk: string) {
    if (!s.chrome || !s.version || s.version === disk || s.updatedTo === disk) return false;
    s.outdatedAt ??= this.now();
    const kept = this.opts.kept?.(s.agentId) === true && this.now() - s.outdatedAt < KEPT_UPDATE_WAIT_MS;
    return !kept && !this.watched(s) && this.now() - Math.max(s.lastUsed, s.heldAt ?? 0) >= UPDATE_IDLE_MS;
  }

  /**
   * In the session's queue (nothing else runs meanwhile): its Chrome restarts on the version now on disk, where it
   * was (its desktop or headless), on the page it showed, with its profile. `crashed`: its page died under the
   * update, so it restarts whatever else holds. Not a use: its idle time keeps counting from the last one.
   */
  private async restartOnUpdate(s: Session, version: string, crashed = false) {
    if (!crashed && !this.updateDue({ ...s, updatedTo: undefined }, version)) {
      // Used again meanwhile: a later sweep tries again.
      if (s.updatedTo === version) s.updatedTo = undefined;
      return;
    }
    if (!s.chrome || this.closed) return;
    this.opts.log(`the browser of ${s.name} restarts on Google Chrome ${version} (was ${s.version ?? "unknown"})`);
    await this.ensureOwnChrome(s.agent, s, s.chrome.display !== undefined, s.allowed ?? [], false, undefined, true);
  }

  private readPids(): Promise<ChromeEntry[]> {
    return readFile(this.pidFile, "utf8")
      .then((text) => {
        const v = JSON.parse(text) as unknown;
        return Array.isArray(v)
          ? v.filter((e): e is ChromeEntry => isRecord(e) && Number.isInteger(e.pid) && typeof e.profile === "string")
          : [];
      })
      .catch(() => []);
  }

  private writePids(change: (list: ChromeEntry[]) => ChromeEntry[]) {
    const write = this.pidWrites.then(async () => {
      const next = change(await this.readPids());
      await mkdir(path.dirname(this.pidFile), { recursive: true, mode: 0o700 });
      await writeFile(this.pidFile, `${JSON.stringify(next)}\n`, { mode: 0o600 });
    });
    this.pidWrites = write.catch(() => undefined);
    return write.catch(() => undefined);
  }

  private async rememberChrome(pid: number, profile: string, display?: number) {
    const started = await (this.opts.startedAt ?? processStartedAt)(pid);
    return this.writePids((list) => [
      ...list.filter((e) => e.pid !== pid),
      { pid, profile, ...(display !== undefined ? { display } : {}), ...(started !== null ? { started } : {}) },
    ]);
  }

  private forgetChrome(pid: number) {
    return this.writePids((list) => list.filter((e) => e.pid !== pid));
  }

  /** Whether a pid from `chromes.json` is still a Chrome on that profile (a pid can be reused). */
  private async isOurChrome({ pid, profile, started }: ChromeEntry): Promise<boolean> {
    if (this.opts.isOurChrome) return this.opts.isOurChrome(pid, profile);
    try {
      process.kill(pid, 0);
    } catch {
      return false;
    }
    // Windows reuses pids at once and shows no command line cheaply: only the start time recorded with the pid tells
    // our Chrome from the person's own. A pid recorded without one is left alone.
    if (process.platform === "win32" || started !== undefined) {
      return started !== undefined && (await (this.opts.startedAt ?? processStartedAt)(pid)) === started;
    }
    const out = await this.spawn(["ps"], ["-p", String(pid), "-o", "command="], {
      timeoutMs: QUICK_TIMEOUT_MS,
      cwd: this.opts.home,
    });
    return out.stdout.includes(`--user-data-dir=${profile}`);
  }

  /**
   * Before a launch, nothing holds the profile. A Chrome still running on it is held by no session (an overlapping
   * runner's, a stop still under way, one started outside the runner): a Chrome started beside it hands it the start
   * page as one more tab and exits, so a few restarts left a pile of start pages there. It is stopped first, whether
   * `chromes.json` lists it or only the profile's lock names it. Chrome's `Singleton*` files name the host and pid that
   * holds a profile; restored onto another computer they make Chrome exit with 21 (in use elsewhere), so they go too.
   * True when a Chrome was stopped.
   */
  private async clearStaleLock(profile: string): Promise<boolean> {
    const locked = await this.killLockHolder(profile);
    const listed = await this.killLeftovers(profile);
    await Promise.all(
      ["SingletonLock", "SingletonCookie", "SingletonSocket"].map((f) => rm(path.join(profile, f), { force: true })),
    );
    return listed || locked;
  }

  /** The Chrome the profile's `SingletonLock` (a link to `<host>-<pid>`) names, stopped when it still runs on it. */
  private async killLockHolder(profile: string): Promise<boolean> {
    const target = await readlink(path.join(profile, "SingletonLock")).catch(() => "");
    const pid = Number(/-(\d+)$/.exec(target)?.[1]);
    if (!Number.isInteger(pid) || pid <= 0 || this.livePids().has(pid)) return false;
    // A pid chromes.json lists is judged by its record (its start time, on Windows); one it doesn't list has no start
    // time, so on Windows it is left alone.
    const entry = (await this.readPids()).find((e) => e.pid === pid) ?? { pid, profile };
    if (!(await this.isOurChrome(entry).catch(() => false))) return false;
    await stopPid(pid);
    return true;
  }

  private livePids() {
    return new Set([...this.sessions.values()].map((s) => s.chrome?.pid).filter((p) => p !== undefined));
  }

  /** A browser profile's folder: under the runner's home, outside every agent's folder. */
  profileFolder(profileId: string) {
    return path.join(this.opts.home, "browser-profiles", profileId);
  }

  /** `browser.profile.delete`: its Chrome stops and its folder goes (logins with it). */
  async deleteProfile(agent: AgentScope, folder: string): Promise<{ deleted: boolean }> {
    await this.stop(agent);
    await rm(folder, { recursive: true, force: true });
    return { deleted: true };
  }

  /** Chromes a previous run of this runner home left (it crashed or was killed), or only `on` that profile: stopped. */
  private async killLeftovers(on?: string): Promise<boolean> {
    const live = this.livePids();
    let stopped = false;
    for (const entry of await this.readPids()) {
      const { pid, profile } = entry;
      if (live.has(pid) || (on !== undefined && profile !== on)) continue;
      if (await this.isOurChrome(entry).catch(() => false)) {
        await stopPid(pid);
        stopped = true;
      }
      await this.forgetChrome(pid);
    }
    return stopped;
  }

  private enqueue<T>(session: Session, fn: () => Promise<T>): Promise<T> {
    session.queued = (session.queued ?? 0) + 1;
    const run = session.queue.catch(() => undefined).then(fn);
    session.queue = run
      .catch(() => undefined)
      .finally(() => {
        session.queued = (session.queued ?? 1) - 1;
      });
    return run;
  }

  /** Flags the runner sets on every command of a session: it connects to the agent's running Chrome. */
  private sessionFlags(session: Session, chrome: OwnChrome): string[] {
    return [
      "--cdp",
      String(chrome.port),
      "--namespace",
      this.namespace,
      "--session",
      session.name,
      "--config",
      this.configFile,
      "--json",
      "--content-boundaries",
      "--max-output",
      String(MAX_OUTPUT_CHARS),
      "--idle-timeout",
      `${Math.round(this.idleMs / 1000)}s`,
      "--no-webmcp",
      "--download-path",
      path.join(session.folder, "downloads"),
      "--screenshot-dir",
      path.join(session.folder, "screenshots"),
    ];
  }

  private async run(
    session: Session,
    args: string[],
    opts: { timeoutMs: number; signal?: AbortSignal; stdin?: string; notUse?: boolean },
  ): Promise<BrowserAnswer> {
    // Also stopped by the queue's deadline (`deadlined`), which only the `act` or `batch` running now sets: a call from
    // outside the queue meanwhile is stopped with it only once that browser is stuck anyway.
    const deadline = session.deadline?.signal;
    const signal = opts.signal && deadline ? AbortSignal.any([opts.signal, deadline]) : (opts.signal ?? deadline);
    // An abort only reaches a process that is running: one that came first would not stop this.
    if (signal?.aborted) return { success: false, data: null, error: "Stopped" };
    const command = this.presentCommand() ?? (await this.ensureReady());
    if (!opts.notUse) session.lastUsed = this.now();
    // Never without our Chrome: `agent-browser` would launch its own, with the automation markers.
    const chrome = session.chrome;
    if (!chrome) return NOT_OPEN;
    session.commandAt = this.now();
    session.running = (session.running ?? 0) + 1;
    const out = await this.spawn(command, [...this.sessionFlags(session, chrome), ...args], {
      timeoutMs: opts.timeoutMs,
      cwd: session.folder,
      ...(signal ? { signal } : {}),
      ...(opts.stdin !== undefined ? { stdin: opts.stdin } : {}),
    }).finally(() => {
      session.running = (session.running ?? 1) - 1;
    });
    if (out.timedOut) {
      return {
        success: false,
        data: null,
        error: `${NO_ANSWER} within ${Math.round(opts.timeoutMs / 1000)} s`,
      };
    }
    return parseAnswer(out.stdout, out.stderr, out.exitCode);
  }

  /** Its `agent-browser` just answered, and hasn't been idle long enough to stop since. */
  private answering(session: Session) {
    return session.aliveAt !== null && this.now() - session.aliveAt < this.idleMs - ALIVE_MARGIN_MS;
  }

  /**
   * Whether the session's Chrome is up and reachable (`stream status` never
   * launches one). No Chrome of ours running: not open. The reachability check
   * is skipped when the last command just succeeded.
   */
  private async browserOpen(session: Session, signal?: AbortSignal): Promise<boolean> {
    if (!session.chrome) return false;
    if (this.answering(session)) return true;
    const status = await this.run(session, ["stream", "status"], {
      timeoutMs: QUICK_TIMEOUT_MS,
      ...(signal ? { signal } : {}),
    });
    const open = status.success && isRecord(status.data) && status.data.connected === true;
    session.aliveAt = open ? this.now() : null;
    return open;
  }

  /** The agent's tabs for its answer, tidied first (`tidyTabs`), with what was closed since it last heard. */
  private async tabsNow(session: Session, close: TabsClosing = "all"): Promise<{ tabs?: BrowserTabs }> {
    const tabs = await this.tidyTabs(session, close).catch(() => undefined);
    if (!tabs) return {};
    const closed = session.tabsClosed ?? [];
    session.tabsClosed = undefined;
    return { tabs: { ...tabs, ...(closed.length > 0 ? { closed } : {}) } };
  }

  /**
   * The agent's tabs, most recently used first, after closing its empty tabs (start pages, blank ones) and, past
   * `BROWSER_TABS_KEPT`, its least recently used ones; `idle` (a kept browser nobody used for a while): its empty tabs
   * and the older copies of a page open twice, never more; `none`: only listed. Never closed: the tab its commands act on (every tab on that
   * page, as which of them is its own isn't known), popups and the tabs a person opened (`keptTabs`), the tab shown to
   * someone watching, and nothing at all while a person's turn is open (a sign-in may be under way). What closed goes
   * in `tabsClosed`. Undefined when Chrome can't be asked, or without its DevTools connection (popups unknown).
   */
  private async tidyTabs(session: Session, close: TabsClosing): Promise<Omit<BrowserTabs, "closed"> | undefined> {
    const chrome = session.chrome;
    if (!chrome || !this.counters.has(chrome)) return undefined;
    const deadline = session.deadline?.signal;
    const pages = await this.pages(chrome, deadline);
    if (!pages) return undefined;
    // Not for a browser nobody uses now: whoever looks at its desktop may have another tab in front.
    if (close !== "idle") await this.workTab(session, { pages });
    const held = pages.find((p) => p.id === session.tab);
    const current =
      held?.url ?? (pages.length > 1 ? await this.pageUrl(session, undefined, true) : (pages[0]?.url ?? null));
    const shown = this.watched(session) ? pages[0]?.id : undefined;
    const closable = (p: (typeof pages)[number]) =>
      close !== "none" &&
      current !== null &&
      !this.personsTurn(session.agentId) &&
      p.url !== current &&
      p.id !== shown &&
      p.url !== session.stream?.url &&
      !session.keptTabs?.has(p.id);
    const closing = new Set(pages.filter((p) => isEmptyTab(p.url) && closable(p)).map((p) => p.id));
    if (close === "idle") {
      const seen = new Set<string>();
      for (const p of pages) {
        if (seen.has(p.url) && closable(p)) closing.add(p.id);
        seen.add(p.url);
      }
    } else if (close === "all") {
      for (const p of [...pages].reverse()) {
        if (pages.length - closing.size <= BROWSER_TABS_KEPT) break;
        if (closable(p)) closing.add(p.id);
      }
    }
    const closed = new Set<string>();
    for (const p of pages) {
      if (!closing.has(p.id)) continue;
      if (!(await this.chromeCall(chrome, `close/${p.id}`, deadline).catch(() => null))?.ok) continue;
      closed.add(p.id);
      session.tabsClosed = [...(session.tabsClosed ?? []), tabLabel(p.url)];
    }
    const open = pages.filter((p) => !closed.has(p.id));
    this.recordTabs(session, open);
    const own = open.findIndex((p) => (held ? p === held : p.url === current));
    return {
      count: open.length,
      open: open.slice(0, BROWSER_TABS_LISTED).map((p, i) => ({
        title: typeof p.title === "string" ? p.title.slice(0, BROWSER_LIMITS.title) : "",
        host: tabLabel(p.url),
        ...(i === own ? { current: true } : {}),
      })),
    };
  }

  /**
   * The agent's tabs as they are now (`tabsToReopen`), kept in its profile with the computer's boot, for a start
   * after the computer restarted or moved (`reopenedTabs`). Never a popup or a tab a person opened (`keptTabs`), nor a
   * shared profile's. Written when they changed; the addresses never go in the log. A Chrome the runner closes itself
   * forgets them (`stopChrome`), as a start on the same boot would.
   */
  private recordTabs(session: Session, open: readonly { id: string; url: string }[]) {
    if (isProfileKey(session.agentId)) return;
    const urls = tabsToReopen(open.filter((p) => !session.keptTabs?.has(p.id)).map((p) => p.url));
    const text = JSON.stringify(urls);
    if (text === session.tabsRecorded) return;
    try {
      const profile = path.join(session.folder, AGENT_BROWSER_PROFILE);
      mkdirSync(profile, { recursive: true, mode: 0o700 });
      writeJson(path.join(profile, TABS_FILE), { urls, boot: this.bootId() });
      session.tabsRecorded = text;
    } catch {
      // the next answer writes it
    }
  }

  /**
   * The tabs `recordTabs` kept on another boot of the computer (it restarted, or the agent's folder moved to another
   * one), those the agent may reach. Null on a start on the same boot (a first one, one after an idle stop or a crash),
   * where the boot can't be told (`bootId` is empty), or with nothing kept: Chrome starts on its one page.
   */
  private reopenedTabs(profile: string, allowed: readonly string[]): string[] | null {
    const kept = readSmallJson(path.join(profile, TABS_FILE), TABS_FILE_BYTES);
    if (!isRecord(kept) || typeof kept.boot !== "string" || !Array.isArray(kept.urls)) return null;
    const boot = this.bootId();
    if (!kept.boot || !boot || kept.boot === boot) return null;
    const urls = tabsToReopen(kept.urls).filter((u) => domainAllowed(u, allowed));
    return urls.length > 0 ? urls : null;
  }

  /** What `recordTabs` kept goes. */
  private dropTabs(session: Session) {
    session.tabsRecorded = undefined;
    try {
      rmSync(path.join(session.folder, AGENT_BROWSER_PROFILE, TABS_FILE), { force: true });
    } catch {
      // the next tidy writes it again, on this boot
    }
  }

  private bootId() {
    return (this.opts.bootId ?? bootId)();
  }

  /** The active tab's address, or null when the browser can't say. */
  private async pageUrl(session: Session, signal?: AbortSignal, notUse = false): Promise<string | null> {
    const got = await this.run(session, ["get", "url"], {
      timeoutMs: QUICK_TIMEOUT_MS,
      notUse,
      ...(signal ? { signal } : {}),
    });
    return isRecord(got.data) && typeof got.data.url === "string" ? got.data.url : null;
  }

  /**
   * The active page left the allowed sites → it goes back, and when going back
   * doesn't help (a new tab has no history, a redirect loops) the tab goes to
   * the blank page, so nothing outside the list stays open to read. Returns
   * what to tell the agent (null when the page is still inside).
   */
  private async leftAllowedSites(session: Session, allowed: string[], signal?: AbortSignal): Promise<string | null> {
    const url = await this.pageUrl(session, signal);
    if (!url || domainAllowed(url, allowed)) return null;
    await this.run(session, ["back"], { timeoutMs: QUICK_TIMEOUT_MS });
    const after = await this.pageUrl(session);
    if (after && domainAllowed(after, allowed)) {
      return `The page went to ${hostOf(url)}, outside the sites this agent may use; it went back`;
    }
    await this.run(session, ["open", "about:blank"], { timeoutMs: QUICK_TIMEOUT_MS });
    return `The page went to ${hostOf(url)}, outside the sites this agent may use; that tab is now blank`;
  }

  /**
   * `agentes:type_secret [ref, NAME, site, ...moreRefs]`: types a secret delivered with `request_secret` into a
   * password or one-time-code field. The value goes to `agent-browser` on stdin (never on a command line) and never
   * back. Protocol 45 (ADR 0144): with more refs, a code goes one character per field, in order (`typeCode`). A
   * secret asked as a code also goes whole into one text, tel or number field (`typeCode`'s checks): sign-in pages
   * often render a code field as one plain text input. A password never does.
   */
  private async typeSecret(
    agent: AgentScope,
    session: Session,
    args: string[],
    timeoutMs: number,
    signal?: AbortSignal,
    actor: AgentScope = agent,
  ): Promise<BrowserAnswer> {
    const [, name, rawSite] = args;
    const refs = parseSecretRefs(args);
    const ref = refs?.[0];
    if (!refs || !ref || typeof name !== "string" || !SECRET_NAME.test(name)) {
      throw new RunnerError(
        "bad_request",
        "agentes:type_secret takes a ref (@e3) and a secret name (DB_PASSWORD), then its site, then one more ref for each other field of a code",
      );
    }
    // The one site the secret was asked for (the person saw it): never typed anywhere else.
    const site = typeof rawSite === "string" ? originOf(rawSite) : null;
    if (!site) {
      throw new RunnerError("bad_request", "agentes:type_secret needs the site the secret is for (https://host)");
    }
    const held = await this.opts.secret(agent, name);
    if (held === null) {
      // ADR 0144 §6: a site's password lives in this process's memory only, for `SITE_SECRET_TTL_MS`, and not past a
      // restart of the runner: one given earlier is gone, and the agent is told so plainly.
      return {
        success: false,
        data: null,
        error: `There is no ${name} on this computer now. A site's password from request_secret is kept in its memory only, for ${SITE_SECRET_TTL_MS / 60_000} minutes after it was given (and not past a restart of the runner), so it is gone. Ask for it again with request_secret, or ask the person to save it to the Vault so you can sign in with it next time.`,
      };
    }
    // The site the person sealed it to, on this computer, wins over the one the request names.
    if (held.site && held.site !== site) {
      return {
        success: false,
        data: null,
        error: `${name} is only for ${new URL(held.site).host}, not ${new URL(site).host}; it wasn't typed`,
      };
    }
    const { value } = held;
    if (!(await this.browserOpen(session, signal))) {
      return { success: false, data: null, error: "The browser isn't open: open a page first" };
    }
    const at = await this.pageUrl(session, signal);
    if (!at || originOf(at) !== site) {
      return {
        success: false,
        data: null,
        error: `${name} is only for ${new URL(site).host}, and the page is on ${at ? hostOf(at) : "no site"}; it wasn't typed`,
      };
    }
    if (refs.length > 1) return this.typeCode(actor, session, name, value, refs, site, timeoutMs, signal);
    const attr = async (a: string) => {
      const got = await this.run(session, ["get", "attr", ref, a], {
        timeoutMs: QUICK_TIMEOUT_MS,
        ...(signal ? { signal } : {}),
      });
      return got.success && isRecord(got.data) && typeof got.data.value === "string"
        ? got.data.value.toLowerCase()
        : "";
    };
    const type = await attr("type");
    const autocomplete = type === "password" ? "" : await attr("autocomplete");
    if (type !== "password" && !/\b(current-password|new-password|one-time-code)\b/.test(autocomplete)) {
      // `code` rides outside the AAD, so it isn't trusted alone: only a value shaped like the card's code goes here.
      if (held.code && CODE_VALUE.test(value)) {
        return this.typeCode(actor, session, name, value, refs, site, timeoutMs, signal);
      }
      return {
        success: false,
        data: null,
        error: `${ref} isn't a password or one-time-code field; secrets are only typed into those`,
      };
    }
    // A password (not a one-time code) is guarded from leaving in an address, armed before it is typed (ADR 0144).
    const password = type === "password" || /\b(current-password|new-password)\b/.test(autocomplete);
    const guard = password ? await this.guardBeforeTyping(session, value) : NO_GUARD;
    if ("success" in guard) return guard;
    this.typed(session, actor, name, value);
    const out = await this.run(session, ["batch", "--bail"], {
      timeoutMs,
      stdin: JSON.stringify([["fill", ref, value]]),
      ...(signal ? { signal } : {}),
    });
    const first = Array.isArray(out.data) && isRecord(out.data[0]) ? out.data[0] : null;
    const ok = first ? first.success === true : out.success;
    const error = first && typeof first.error === "string" ? first.error : out.error;
    const clean = (s: string) => s.split(value).join("[secret]");
    if (!ok) {
      guard.release();
      return { success: false, data: null, error: clean(error ?? "Couldn't type the secret") };
    }
    return { success: true, data: { typed: name, into: ref } };
  }

  /**
   * A code from `request_secret` split over one field per character (ADR 0144): each field checked in the page
   * where it is typed (a text, number or one-time-code input, in a frame on the secret's site) and filled with its
   * character, all in one `agent-browser` invocation (`fillChecked`).
   */
  private async typeCode(
    actor: AgentScope,
    session: Session,
    name: string,
    value: string,
    refs: string[],
    site: string,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<BrowserAnswer> {
    const chars = refs.length === 1 ? [value] : Array.from(value);
    if (chars.length !== refs.length) {
      return {
        success: false,
        data: null,
        error: `${name} doesn't have one character for each of the ${refs.length} fields given, so it wasn't typed: several fields at once are for a code split in boxes. A password goes in one field at a time, one type_secret for each`,
      };
    }
    // Redacted from what the browser answers from before it is typed (a code isn't guarded from addresses).
    this.typed(session, actor, name, value);
    const result = await this.fillChecked(
      session,
      refs.map((ref, i) => ({ ref, text: chars[i] as string })),
      { exact: site, domain: null, top: site, field: "code" },
      timeoutMs,
      signal,
    );
    if (!result.ok) {
      const host = new URL(site).host;
      const at = result.ref ?? refs[0];
      switch (result.verdict) {
        case "wrong_site":
          return refused(
            "wrong_site",
            `${name} is only for ${host}, and ${at} is in a frame on another site; the code wasn't typed there`,
          );
        case "in_frame":
          return refused(
            "in_frame",
            `${at} is inside an embedded frame, where a code isn't typed; it wasn't typed there`,
          );
        case "not_code_field":
        case "not_password_field":
        case "get_form":
          return refused(
            "not_code_field",
            `${at} isn't a text, number or one-time-code field; a code is only typed into those`,
          );
        default:
          // Its own words could hold a character of the code: only where it stopped.
          return { success: false, data: null, error: `Couldn't type the code into ${at}` };
      }
    }
    return { success: true, data: { typed: name, into: refs[0], fields: refs } };
  }

  /**
   * `agentes:type_vault [ref, rule, boxJson]` (protocol 45, ADR 0144): a Vault login's password, sealed to one of
   * `actor`'s one-use keys for this rule, typed into a password field on a page the rule allows. The page's own
   * address (`get url`, from the browser, not the page) must match the rule; the guard that stops a request carrying
   * the password in its address is armed, and acknowledged by Chrome, before anything is typed
   * (`guardBeforeTyping`); then, in one invocation, the field is focused, checked in the page (`vaultFieldScript`:
   * the frame that owns it and every frame around it on the rule's sites, a password field, no form or submit button
   * sending with `get`) and filled (`fillChecked`). Refusals answer a `code` and a plain reason; the value never comes
   * back, and a refused fill takes the guard back.
   */
  private async typeVault(
    actor: AgentScope,
    session: Session,
    args: string[],
    timeoutMs: number,
    opening: VaultOpening,
    signal?: AbortSignal,
  ): Promise<BrowserAnswer> {
    const { ref, rule, ruleText, keyId, box } = parseTypeVault(args);
    const agentId = String(actor.id ?? "");
    if (!agentId || isProfileKey(agentId)) {
      throw new RunnerError("bad_request", "agentes:type_vault needs the agent whose turn it is");
    }
    const label = vaultRuleLabel(rule);
    if (!(await this.browserOpen(session, signal))) {
      return { success: false, data: null, error: "The browser isn't open: open a page first" };
    }
    const at = await this.pageUrl(session, signal);
    const top = at ? originOf(at) : null;
    if (!top || !vaultRuleMatches(rule, top)) {
      return refused(
        "wrong_site",
        `This login is for ${label}, and the page is on ${at ? hostOf(at) : "no site"}. It wasn't typed.`,
      );
    }
    let value: string;
    try {
      value = await opening.open(keyId, box, { kind: "fill", rule: ruleText }, VAULT_PASSWORD);
    } catch (err) {
      if (err instanceof VaultRefusal) return refused(err.code, err.message);
      throw err;
    }
    const want = fieldWant(rule, top, "password");
    const guard = await this.guardBeforeTyping(session, value);
    if ("success" in guard) return guard;
    const result = await this.fillChecked(session, [{ ref, text: value }], want, timeoutMs, signal);
    // The top frame saw the frame the field is in: checked and typed in that frame itself.
    const framed = !result.ok && result.verdict === "in_frame" ? await this.fillInFrame(session, want, value) : null;
    if (framed === "typed") {
      this.typed(session, actor, VAULT_PASSWORD, value);
      return { success: true, data: { typed: "vault", into: ref, origin: top } };
    }
    if (!result.ok) {
      guard.release();
      switch (framed ?? result.verdict) {
        case "wrong_site":
          return refused(
            "wrong_site",
            `This login is for ${label}, and ${ref} is in a frame on another site. It wasn't typed.`,
          );
        case "in_frame":
          return refused(
            "in_frame",
            `${ref} is inside an embedded frame where its field couldn't be checked. It wasn't typed.`,
          );
        case "not_password_field":
        case "not_code_field":
          return refused("not_password_field", `${ref} isn't a password field. A saved login is only typed into one.`);
        case "get_form":
          return refused(
            "get_form",
            `The form of ${ref} would send the password in the page's address. It wasn't typed.`,
          );
        default:
          return { success: false, data: null, error: result.error.split(value).join("[secret]") };
      }
    }
    this.typed(session, actor, VAULT_PASSWORD, value);
    return { success: true, data: { typed: "vault", into: ref, origin: top } };
  }

  /**
   * A Vault login for a field inside a frame (`vaultFrameScript`), once `ref` has the focus: the frame whose focused
   * element is a field is found through this Chrome's DevTools (the one that holds the focus, when several have one),
   * checked there by the same rule and typed there. `typed`, or the verdict that refused it; null when no single frame
   * has a focused field, or this Chrome has no DevTools socket of ours.
   */
  private async fillInFrame(
    session: Session,
    want: VaultFieldWant,
    value: string,
  ): Promise<VaultFieldVerdict | "typed" | null> {
    const counter = session.chrome ? this.counters.get(session.chrome) : undefined;
    if (!counter) return null;
    const found = (await counter.eachFrame(vaultFrameScript(want))).filter((f) => isRecord(f.value));
    const focused = found.filter((f) => isRecord(f.value) && f.value.focus === true);
    const [one, other] = focused.length > 0 ? focused : found;
    if (!one || other) return null;
    const asked = isRecord(one.value) ? fieldRefusalOf(`${FIELD_REFUSAL_MARK}${String(one.value.refusal)}`) : null;
    if (asked) return asked;
    const done = await counter.inFrame(one.at, vaultFrameScript(want, value));
    if (!isRecord(done)) return null;
    return done.typed === true ? "typed" : fieldRefusalOf(`${FIELD_REFUSAL_MARK}${String(done.refusal)}`);
  }

  /**
   * Types `fields` (a ref and its text each) in ONE `agent-browser` invocation (ADR 0144): each field is focused,
   * checked in the page and marked there with a one-time attribute (`vaultFieldScript`), then filled by that mark,
   * not by its ref (which `fill` would look up again: a page that navigated meanwhile, or a ref now pointing
   * elsewhere, has no element with the mark, so nothing is typed), and the mark is taken off. `--bail` stops at the
   * first check that throws, before its fill. The texts go on stdin and never come back; a failure says which field
   * and, for a check, its verdict.
   */
  private async fillChecked(
    session: Session,
    fields: { ref: string; text: string }[],
    want: VaultFieldWant,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<{ ok: true } | { ok: false; verdict: VaultFieldVerdict | null; error: string; ref: string | null }> {
    const commands = fields.flatMap((f) => {
      const mark = newFillMark();
      return [
        ["focus", f.ref],
        ["eval", vaultFieldScript(want, mark)],
        ["fill", fillMarkSelector(mark), f.text],
        ["eval", fillUnmarkScript(mark)],
      ];
    });
    const out = await this.run(session, ["batch", "--bail"], {
      timeoutMs,
      stdin: JSON.stringify(commands),
      ...(signal ? { signal } : {}),
    });
    // One answer per command it ran (`--bail`: up to the first failure); without them, the invocation's own.
    const results = batchResults(out);
    const done = (r: unknown) => isRecord(r) && r.success === true;
    // Typed once every fill went through. Taking the mark off never decides it: a page may move on the moment its
    // field changes (a sign-in that sends itself), and the mark goes with the page then.
    const filled = results ? results.filter((r, i) => i % FILL_STEPS === FILL_AT && done(r)).length : 0;
    if (results ? filled === fields.length : out.success) return { ok: true };
    const failed = results ? results.findIndex((r, i) => i % FILL_STEPS !== FILL_STEPS - 1 && !done(r)) : -1;
    const at = failed >= 0 ? failed : results ? results.length : 0;
    const entry = results && failed >= 0 ? results[failed] : null;
    const said = isRecord(entry) && typeof entry.error === "string" ? entry.error : (out.error ?? "");
    const verdict = said.includes(FIELD_REFUSAL_MARK) ? fieldRefusalOf(said) : null;
    return {
      ok: false,
      verdict,
      error: (said || "Couldn't type it").slice(0, 2000),
      ref: fields[Math.floor(at / FILL_STEPS)]?.ref ?? null,
    };
  }

  /**
   * A value typed, or about to be (ADR 0144): redacted from what this agent's browser (and a profile's session)
   * sends back for 10 minutes.
   */
  private typed(session: Session, actor: AgentScope, name: string, value: string) {
    for (const id of new Set([String(actor.id ?? ""), session.agentId])) this.vault.arm(id, name, value);
  }

  /**
   * Before a password is typed (ADR 0144): its Chrome stops, for 2 minutes, any request that would carry it in an
   * address (`GET_BLOCKED`, told at the next action's answer). Armed and acknowledged by Chrome on every session
   * before the fill, so a page that sends the form the moment the field changes can't get the password out in
   * between. A refusal when Chrome didn't confirm it: then nothing is typed. When that is because the connection to
   * Chrome is gone and can't be made again, Chrome restarts on its page first, and the refusal tells the agent to type
   * again there. A Chrome started without a DevTools endpoint (no traffic counter) has no guard, as before; the caller
   * releases it when the fill is refused.
   */
  private async guardBeforeTyping(session: Session, value: string): Promise<{ release(): void } | BrowserAnswer> {
    const chrome = session.chrome;
    const counter = chrome ? this.counters.get(chrome) : undefined;
    if (!chrome || !counter) return NO_GUARD;
    const guard = counter.guard([value], GET_GUARD_MS, () => {
      session.guardBlocked = true;
      this.opts.log(`the browser of ${session.name} stopped a page sending a typed password in an address`);
    });
    if (await guard.ready) return guard;
    guard.release();
    const failure = guard.failure();
    this.opts.log(
      `the browser of ${session.name}: a password wasn't typed, its guard wasn't ready (${[failure?.why, failure?.detail].filter(Boolean).join(", ")})`,
    );
    // Only the Chrome this guard was for: one started meanwhile (moved to a desktop, started again) isn't restarted.
    if (failure?.why !== "down" || session.chrome !== chrome) return refused("unguarded", UNGUARDED);
    const onDesktop = chrome.display !== undefined;
    await this.ensureOwnChrome(session.agent, session, onDesktop, session.allowed ?? [], false, undefined, true);
    return refused("browser_restarted", BROWSER_RESTARTED);
  }

  /** The GET guard stopped a request since the agent last heard: its next action's answer says so, once. */
  private takeBlocked(session: Session): BrowserAnswer | null {
    if (!session.guardBlocked) return null;
    session.guardBlocked = false;
    return refused("get_blocked", GET_BLOCKED);
  }

  /** What one request opens from the Vault, for the agent whose turn it is (a profile's session redacts it too). */
  private vaultOpening(actor: AgentScope, session: Session): VaultOpening {
    const agentId = String(actor.id ?? "");
    return new VaultOpening(this.vault, agentId, session.agentId !== agentId ? [session.agentId] : []);
  }

  private get vault(): RunnerVault {
    return this.opts.vault ?? runnerVault;
  }

  /** `browser.stop`: closes the agent's browser (its profile stays). */
  async stop(agent: AgentScope): Promise<MachineReplies["browser.stop"]> {
    const agentId = String(agent.id ?? "");
    const session = this.sessions.get(agentId);
    if (!session) return { stopped: false };
    this.endStream(session, "stopped");
    this.sessions.delete(agentId);
    this.changed();
    await this.enqueue(session, async () => {
      if (session.chrome) await this.run(session, ["close"], { timeoutMs: QUICK_TIMEOUT_MS });
      await this.stopChrome(session);
    }).catch(() => undefined);
    return { stopped: true };
  }

  /**
   * Browser on the agent's desktop (`desktop-browser.ts`): its own Chrome there, in front, for the person who
   * clicked it, answered once its window is on the desktop (`windowShown`). `agent-browser` is downloaded first
   * when it isn't here yet (`installing` says so). A Chrome running headless moves there even while someone
   * watches it or a person's turn is open: a person asked, from that desktop. A desktop that can't take it fails
   * the click with its own reason: a click never starts one headless. The click carries no address and no flag, so
   * the browser reaches nothing new. Each click's outcome goes in the log (a failure in the caller's).
   *
   * A Chrome already there comes to the front only for a click that reaches the runner: the apps menu's Browser, a
   * middle or Shift click on docklike's, or the panel's own launcher where docklike isn't installed. A plain click
   * on docklike's Browser while Chrome has a window there never comes here: docklike raises that window itself (or
   * hides it, when it is the active one), and nothing is logged.
   */
  async show(agent: AgentScope, folder: string, installing: () => void): Promise<void> {
    const clickedAt = this.now();
    if (!this.recentFailure() && !this.presentCommand()) installing();
    const session = await this.session(agent, folder);
    const outcome = await this.enqueue(session, async () => {
      const before = session.chrome;
      const shown = await this.ensureOwnChrome(agent, session, true, [], true);
      session.lastUsed = this.now();
      if (shown === before) {
        return (await this.activate(shown, NEW_TAB_URL))
          ? "already open: brought to the front"
          : "already open; it didn't come to the front";
      }
      await this.windowShown(session, shown);
      return `opened in ${((this.now() - clickedAt) / 1000).toFixed(1)} s`;
    });
    this.opts.log(`Browser on the desktop of ${agent.handle}: ${outcome}`);
    this.changed();
  }

  /**
   * Waits for the window of a Chrome just started for Browser: Chrome answers its debugging endpoint's list only
   * once it is done starting, which shows its first window, and lists that window's page; then the time it takes
   * to draw it. One that shows none in time is stopped, and one that closes meanwhile is gone: the click failed.
   */
  private async windowShown(session: Session, chrome: OwnChrome) {
    const until = Date.now() + (this.opts.windowMs ?? WINDOW_MS);
    let gone = false;
    void chrome.exited.then(() => {
      gone = true;
    });
    while (!gone && Date.now() < until) {
      const listed = await (this.opts.fetch ?? fetch)(`http://127.0.0.1:${chrome.port}/json/list`, {
        redirect: "error",
        signal: AbortSignal.timeout(Math.max(1, until - Date.now())),
      })
        .then((res) => res.json() as Promise<unknown>)
        .then((targets) => Array.isArray(targets) && targets.some((t) => isRecord(t) && t.type === "page"))
        .catch(() => false);
      if (listed) {
        await new Promise((r) => setTimeout(r, this.opts.windowDrawMs ?? WINDOW_DRAW_MS));
        return;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    if (gone) throw new RunnerError("internal", "Chrome closed before its window showed");
    await this.stopChrome(session);
    throw new RunnerError("internal", "Chrome's window didn't show in time");
  }

  /**
   * Chrome's window in front, on its most recent tab, through Chrome's own debugging endpoint; a Chrome with no
   * tab left gets a new one on `page`, in a window of its own. False when Chrome didn't take it.
   */
  private async activate(chrome: OwnChrome, page: string): Promise<boolean> {
    try {
      const tab = (await this.pages(chrome))?.[0];
      // Chrome takes a new tab only by PUT.
      return (
        await (tab
          ? this.chromeCall(chrome, `activate/${tab.id}`)
          : this.chromeCall(chrome, `new?${encodeURIComponent(page)}`, undefined, "PUT"))
      ).ok;
    } catch {
      // It stays where it is: on the desktop, behind whatever is in front.
      return false;
    }
  }

  // ── For the desktop app ────────────────────────────────────────────────────

  /** What the last command tells the app: what the agent did, the page's host, the conversation. */
  private noteAct(session: Session, command: string, args: string[], answer: BrowserAnswer, link?: unknown) {
    if (isLink(link)) session.link = link;
    const doing = DOING[command];
    if (doing) session.doing = doing;
    session.actedAt = this.now();
    const url =
      answer.success && isRecord(answer.data) && typeof answer.data.url === "string"
        ? answer.data.url
        : command === "open" && answer.success
          ? args[0]
          : undefined;
    const host = url ? pageHost(url) : null;
    if (host) session.host = host;
    if (url && isWebPage(url)) session.url = url;
    this.changed();
  }

  /** `browser.handoff` from the server: a request waiting, a person in control, or none (null). */
  setHandoff(agentId: string, handoff: BrowserHandoffInfo | null) {
    if (handoff?.status === "active") this.stopInput(agentId);
    const session = this.sessions.get(agentId);
    // Not on the server only saying again that nobody has it, as after each reconnect.
    if (session && (handoff || this.personsTurn(agentId))) session.tab = undefined;
    this.heldUntil.delete(agentId);
    if (handoff && (handoff.status === "pending" || handoff.status === "active")) {
      this.handoffs.set(agentId, {
        status: handoff.status,
        ...(typeof handoff.controller === "string" ? { controller: handoff.controller.slice(0, 120) } : {}),
        ...(typeof handoff.request === "string" ? { request: handoff.request.slice(0, 300) } : {}),
        ...(isLink(handoff.link) ? { link: handoff.link } : {}),
      });
    } else this.handoffs.delete(agentId);
    this.hideTabs(agentId);
    this.changed();
  }

  /**
   * While a live call shows the agent's desktop, its Chrome there is full screen: the titles of its other tabs are for
   * nobody in the call, nor in its recording. A person in control gets them back, to work in the browser. Not while
   * another app is in front: the window manager puts a window that goes full screen above it, so it waits.
   */
  hideTabs(agentId: string) {
    const session = this.sessions.get(agentId);
    const chrome = session?.chrome;
    const counter = chrome && this.counters.get(chrome);
    if (!session || !counter || chrome.display === undefined) return;
    const hidden = () =>
      session.chrome === chrome &&
      this.opts.desktops?.inCall?.(agentId) === true &&
      this.handoffs.get(agentId)?.status !== "active";
    const set = (on: boolean) => {
      session.tabsHidden = on ? chrome : undefined;
      // The page's corner on that screen moves with it.
      session.pointerCorner = undefined;
      counter.fullScreen(on);
    };
    clearTimeout(session.tabsLook);
    if (!hidden()) return set(false);
    const on = this.opts.desktops?.session(agentId);
    if (!on || session.tabsHidden === chrome) return;
    void (this.opts.frontWindowPid ?? frontWindowPid)(on).then((pid) => {
      if (!hidden()) return;
      if (pid === null || pid === chrome.pid) return set(true);
      clearTimeout(session.tabsLook);
      session.tabsLook = setTimeout(() => this.hideTabs(agentId), FRONT_LOOK_MS);
      session.tabsLook.unref?.();
    });
  }

  /**
   * A person took control: the agent's command under way stops (its pointer path or typing at the next step, a read
   * or a wait at once), and the ones it queued never run (`calls`). `agent-browser` sends a batch's commands one by
   * one from its own process, so killing that leaves only the one in flight in the daemon, which the daemon still
   * runs to its end (`DAEMON_HOLD_MS`: the person's input waits for it there). What it typed isn't known: the agent
   * reads the page before it acts again (`requirePageRead`).
   */
  stopInput(agentId: string) {
    const session = this.sessions.get(agentId);
    if (session) this.takeOver(session);
  }

  private takeOver(session: Session) {
    for (const call of session.calls) call.abort();
    session.calls.clear();
    // Only an agent's (or the server's) command cut off mid-way holds the daemon on: a screenshot for the live view,
    // or taking control again (each `browser.handoff` while active says so), never makes the person's input wait.
    if ((session.agentRunning ?? 0) > 0 && (session.running ?? 0) > 0) {
      session.daemonBusyUntil = this.now() + DAEMON_HOLD_MS;
    }
  }

  /** A person's turn is open on the agent's browser, or was when the server connection dropped. */
  private personsTurn(agentId: string) {
    return this.handoffs.has(agentId) || (this.heldUntil.get(agentId) ?? 0) > this.now();
  }

  /** A person's turn, or the agent holds its browser. */
  private held(agentId: string) {
    return this.personsTurn(agentId) || this.opts.kept?.(agentId) === true;
  }

  /** The agent's Chrome process while it runs: its window on the agent's desktop is the browser's, not the desktop's. */
  chromePid(agentId: string): number | null {
    return this.sessions.get(agentId)?.chrome?.pid ?? null;
  }

  /** The server connection dropped: what it told about handoffs is stale (it says again on reconnect). */
  clearHandoffs() {
    if (this.handoffs.size === 0) return;
    for (const agentId of this.handoffs.keys()) this.heldUntil.set(agentId, this.now() + this.idleMs);
    this.handoffs.clear();
    this.changed();
  }

  /**
   * The agents' browsers the tray shows: open ones (answered within the idle
   * window, or being watched) and any with a person's turn, sorted by agent.
   */
  states(): ControlBrowser[] {
    const ids = new Set([...this.sessions.keys(), ...this.handoffs.keys()]);
    const out: ControlBrowser[] = [];
    for (const agentId of [...ids].sort()) {
      // The tray lists agents (Ver, Parar): a profile is the workspace's, watched from its page.
      if (isProfileKey(agentId)) continue;
      const s = this.sessions.get(agentId);
      const handoff = this.handoffs.get(agentId);
      const open = !!s && (!!s.stream || (s.aliveAt !== null && this.now() - s.lastUsed < this.idleMs));
      if (!open && !handoff) continue;
      const host = (s?.stream?.url && pageHost(s.stream.url)) || s?.host;
      out.push({
        agentId,
        open,
        ...(host ? { host } : {}),
        ...(s?.doing ? { doing: s.doing } : {}),
        ...(s?.actedAt ? { actedAt: new Date(s.actedAt).toISOString() } : {}),
        ...(s?.stream ? { mode: s.stream.mode } : {}),
        ...(handoff ? { handoff: { ...handoff } } : {}),
        ...(s?.link ? { link: s.link } : {}),
      });
    }
    return out;
  }

  private changed() {
    this.opts.onChange?.();
  }

  /** Every browser of this runner home closes (the switch went off, the runner stops, or it just started). */
  async closeAll() {
    this.closes++;
    const sessions = [...this.sessions.values()];
    for (const s of sessions) this.endStream(s, "closed");
    this.sessions.clear();
    this.changed();
    const run = (async () => {
      const command = this.presentCommand();
      if (command) {
        // The daemons let go first.
        await this.spawn(command, ["--namespace", this.namespace, "--json", "close", "--all"], {
          timeoutMs: QUICK_TIMEOUT_MS,
          cwd: this.opts.home,
        }).catch(() => undefined);
      }
      await Promise.all(sessions.map((s) => this.stopChrome(s).catch(() => undefined)));
      await this.killLeftovers().catch(() => undefined);
    })();
    this.closing = Promise.all([this.closing, run.catch(() => undefined)]).then(() => undefined);
    await run;
  }

  /** The runner stops: streams end, browsers close, nothing new starts. */
  async close() {
    this.closed = true;
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    this.sweepTimer = null;
    if (this.infoTimer) clearInterval(this.infoTimer);
    this.infoTimer = null;
    await this.closeAll();
  }

  // ── Live view ──────────────────────────────────────────────────────────────

  /** `browser.stream.start`: relays the session's frames until `stop` (or changes the mode). */
  async streamStart(agent: AgentScope, mode: BrowserStreamMode): Promise<MachineReplies["browser.stream.start"]> {
    if (mode !== "watch" && mode !== "control") throw new RunnerError("bad_request", "mode must be watch or control");
    const session = this.sessions.get(String(agent.id ?? ""));
    if (!session) throw new RunnerError("browser_closed", "The agent's browser isn't open");
    session.lastUsed = this.now();
    const turn = this.streamTurn;
    // Before the wait: opening a stream queues behind the very command this stops.
    if (mode === "control") this.takeOver(session);
    // One socket per session: a start while another opens waits for it, then only changes the mode.
    while (session.streamOpening) await session.streamOpening.catch(() => undefined);
    if (session.stream) {
      if (session.stream.mode !== mode) {
        if (mode === "watch") this.letGo(session, session.stream);
        session.stream.mode = mode;
        // Pacing again too: a config that leaves it out may put the stream back on its default.
        session.stream.socket.send(JSON.stringify({ type: "config", pacing: "ack", maxFps: STREAM_FPS[mode] }));
        this.changed();
      }
      // The server asks again when it lost the page (a new process, a stop that failed): an idle page sends it again.
      session.stream.framed = false;
      // And a frame still waiting for room comes at once: a new view (or none) is behind this start.
      this.ackSource(session.stream);
      void this.firstFrame(session, session.stream);
      return { mode };
    }
    const opening = this.openStream(agent, session, mode, turn);
    session.streamOpening = opening;
    try {
      await opening;
    } finally {
      if (session.streamOpening === opening) session.streamOpening = undefined;
    }
    return { mode };
  }

  private async openStream(agent: AgentScope, session: Session, mode: BrowserStreamMode, turn: number): Promise<void> {
    const port = await this.enqueue(session, async () => {
      // Closed anyway while a person's help is asked for (Chrome crashed or was quit, or `agent-browser` let go of
      // it): open again where it was, when that page is still on the agent's allowed sites.
      const held = this.held(session.agentId);
      let reopened = false;
      const reopen = async () => {
        reopened = true;
        const url = session.url;
        const page = url && session.allowed && domainAllowed(url, session.allowed) ? url : "about:blank";
        await this.run(session, ["open", page], { timeoutMs: QUICK_TIMEOUT_MS * 4 });
      };
      if (!session.chrome && session.url && held) {
        await this.ensureOwnChrome(agent, session, session.headed === true, []);
        await reopen();
      }
      if (!session.chrome) return null;
      const disconnected = (a: BrowserAnswer) => isRecord(a.data) && a.data.connected !== true;
      // A browser that didn't answer isn't closed: the viewers are told so, in its words.
      const streamStatus = async () => {
        // Behind an agent command taking control cut off, which the daemon still finishes (`DAEMON_HOLD_MS`).
        const behind = Math.max(0, (session.daemonBusyUntil ?? 0) - this.now());
        const a = await this.run(session, ["stream", "status"], { timeoutMs: QUICK_TIMEOUT_MS + behind });
        if (a.error?.startsWith(NO_ANSWER)) throw new RunnerError("browser_unavailable", a.error);
        return a;
      };
      let status = await streamStatus();
      if (disconnected(status)) {
        if (!held || reopened) return null;
        await reopen();
        status = await streamStatus();
        if (disconnected(status)) return null;
      }
      // A tab in the background sends no picture: the person would watch a still page.
      await this.workTab(session, { person: true });
      if (mode === "control") session.tab = undefined;
      if (!isRecord(status.data) || status.data.enabled !== true) {
        await this.run(session, ["stream", "enable"], { timeoutMs: QUICK_TIMEOUT_MS });
        status = await streamStatus();
      }
      const reported = isRecord(status.data) && typeof status.data.port === "number" ? status.data.port : null;
      if (this.opts.fixedPorts && reported !== this.opts.fixedPorts.stream) {
        throw new RunnerError("browser_unavailable", "The browser's live view is outside its isolated port");
      }
      return reported;
    });
    if (port === null) throw new RunnerError("browser_closed", "The agent's browser isn't open");
    // `pacing=ack` (ADR 0040 §7.1): one frame at a time, the newest, each sent once the last one is acknowledged
    // (`ackSource`); on the URL, so it covers the first frame too.
    const url = `ws://127.0.0.1:${port}/?pacing=ack&maxFps=${STREAM_FPS[mode]}`;
    const socket = (this.opts.connectStream ?? ((u: string) => new WebSocket(u) as unknown as StreamSocket))(url);
    const stream: Stream = {
      socket,
      port,
      mode,
      input: { held: new Set() },
      inputQueue: Promise.resolve(),
      closing: false,
      owed: null,
      owedTimer: null,
    };
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        socket.onopen = null;
        socket.close();
        reject(new RunnerError("internal", "The browser's live view didn't open"));
      }, STREAM_OPEN_MS);
      socket.onopen = () => {
        clearTimeout(timer);
        resolve();
      };
      socket.onerror = () => {
        clearTimeout(timer);
        reject(new RunnerError("internal", "The browser's live view didn't open"));
      };
    });
    // The server's connection dropped while this opened (`stopStreams` found no stream yet): its frames have nowhere
    // to go, and a stream kept here would hold the browser open. The server asks again when it is back.
    if (turn !== this.streamTurn) {
      socket.close();
      throw new RunnerError("browser_closed", "The live view was stopped while it opened");
    }
    // Never two sockets: one left over (it shouldn't be) is closed quietly.
    const old = session.stream;
    if (old) {
      old.closing = true;
      this.settleSource(old);
      this.closePage(old);
      try {
        old.socket.close();
      } catch {
        // already closed
      }
    }
    session.stream = stream;
    this.changed();
    socket.onmessage = (event) => this.onStreamMessage(session, stream, event.data);
    void this.firstFrame(session, stream);
    socket.onerror = () => undefined;
    socket.onclose = () => {
      this.settleSource(stream);
      this.closePageAfterInput(stream);
      if (session.stream !== stream) return;
      session.stream = undefined;
      this.changed();
      if (!stream.closing) {
        // The browser closed under the stream: the next read checks again.
        session.aliveAt = null;
        this.opts.send({ type: "browser.stream.ended", agentId: session.agentId, reason: "closed" });
      }
    };
  }

  /** The folder of the agent's start page, under the runner's home. */
  private startDir(agent: AgentScope): string {
    return path.join(this.opts.home, "start", agentFolderName(agent).suffix);
  }

  /** What shows the start page in a blank tab, as its file says now; null for a tab that has a page to open. */
  private startPageScript(session: Session, first: boolean): string | null {
    if (!session.startPage || (first && session.reopenedPage)) return null;
    try {
      return writeStartPage(readFileSync(session.startPage, "utf8"));
    } catch {
      return null;
    }
  }

  updateStartPages() {
    if (this.opts.startPageDirectory) return;
    for (const session of this.sessions.values()) {
      prepareStartPage(this.startDir(session.agent), session.agent, this.opts.startPageData?.(session.agent));
    }
  }

  private onStreamMessage(session: Session, stream: Stream, raw: unknown) {
    if (session.stream !== stream) return;
    let msg: unknown;
    try {
      msg = JSON.parse(typeof raw === "string" ? raw : Buffer.from(raw as ArrayBuffer).toString("utf8"));
    } catch {
      return;
    }
    if (!isRecord(msg)) return;
    const setUrl = (raw: string) => {
      const url = raw.slice(0, BROWSER_LIMITS.url);
      if (url === stream.url) return;
      const before = stream.url ? pageHost(stream.url) : null;
      stream.url = url;
      if (isWebPage(url)) session.url = url;
      // Another page: its title comes with the next tab list.
      stream.title = undefined;
      if (pageHost(url) !== before) this.changed();
    };
    if (msg.type === "url" && typeof msg.url === "string") {
      setUrl(msg.url);
      return;
    }
    // Sent on connect and after every command: the active tab's address and title.
    if (msg.type === "tabs" && Array.isArray(msg.tabs)) {
      const active = msg.tabs.find((t) => isRecord(t) && t.active === true);
      if (isRecord(active) && typeof active.targetId === "string" && TARGET_ID.test(active.targetId)) {
        stream.targetId = active.targetId;
      }
      if (isRecord(active) && typeof active.url === "string") {
        setUrl(active.url);
        if (typeof active.title === "string" && active.title) {
          stream.title = active.title.slice(0, BROWSER_LIMITS.title);
        }
      }
      return;
    }
    if (msg.type === "status") {
      const width = Number(msg.viewportWidth);
      const height = Number(msg.viewportHeight);
      if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
        stream.viewport = { width, height };
      }
      return;
    }
    if (msg.type !== "frame") return;
    const seq = Number(msg.seq);
    if (!Number.isFinite(seq)) {
      // Unusable, and acknowledged all the same (`pacing=ack`): none comes after it until it is.
      stream.owed = stream.lastSeq ?? 0;
      this.ackSource(stream);
      return;
    }
    stream.lastSeq = seq;
    const m = isRecord(msg.metadata) ? msg.metadata : {};
    const width = Number(m.deviceWidth);
    const height = Number(m.deviceHeight);
    if (
      typeof msg.data !== "string" ||
      msg.data.length > BROWSER_LIMITS.frameBytes ||
      !Number.isFinite(width) ||
      !Number.isFinite(height)
    ) {
      // Skipped, and acknowledged all the same: none comes after it until it is.
      stream.owed = seq;
      this.ackSource(stream);
      return;
    }
    const scale = Number(m.pageScaleFactor);
    const shown = this.shownSize(session, stream, msg.data) ?? { width, height };
    session.lastUsed = this.now();
    stream.framed = true;
    // Newest wins: the live view's window (`BrowserViews`) holds only the newest while the link is busy.
    this.opts.send({
      type: "browser.frame",
      agentId: session.agentId,
      seq,
      data: msg.data,
      metadata: {
        deviceWidth: shown.width,
        deviceHeight: shown.height,
        ...(Number.isFinite(scale) ? { pageScaleFactor: scale } : {}),
        capturedAt: captureTime(m.timestamp) ?? this.now(),
        ...pageMeta(session, stream),
      },
    });
    // The next one once there is room for it (after the send: the view counts this one first).
    stream.owed = seq;
    if (this.opts.frameRoom?.(session.agentId) ?? true) return this.ackSource(stream);
    if (stream.owedTimer) return;
    stream.owedTimer = setTimeout(() => this.ackSource(stream), this.opts.sourceAckMs ?? SOURCE_ACK_MS);
    (stream.owedTimer as { unref?: () => void }).unref?.();
  }

  /**
   * The size of the page a frame shows, which is where a person's click on it lands. `agent-browser` labels every
   * frame 1280×720 whatever the page's size (a 500 pixel wide sign-in window, a 1264 pixel wide tab), so a click
   * mapped with its label lands somewhere else on the page. The picture's own pixels are the page's on a screen of
   * density 1 that fits the stream (headless and the agents' desktops); while a person drives, the tab says its
   * size itself, read once per tab and picture size. Null when the picture can't be read: the label stays.
   */
  private shownSize(session: Session, stream: Stream, data: string): { width: number; height: number } | null {
    // The start of the file holds its size: 64 KiB of it at most.
    const picture = jpegSize(Buffer.from(data.slice(0, 87_380), "base64"));
    if (!picture) return null;
    const key = `${stream.targetId ?? ""}:${picture.width}x${picture.height}`;
    if (stream.shown?.key === key) return stream.shown;
    if (this.driving(session) && stream.measuring !== key) void this.measureShown(session, stream, key);
    return picture;
  }

  private async measureShown(session: Session, stream: Stream, key: string) {
    stream.measuring = key;
    try {
      const link = await this.pageLink(session, stream);
      const metrics = link
        ? await this.pageCall(link, { method: "Page.getLayoutMetrics", params: {} }, QUICK_TIMEOUT_MS)
        : null;
      const layout = metrics && isRecord(metrics.result) ? metrics.result.cssLayoutViewport : null;
      const size = isRecord(layout) ? pageSize(layout.clientWidth, layout.clientHeight) : null;
      if (size && session.stream === stream) stream.shown = { key, ...size };
    } catch {
      // not read: the picture's own size stays
    } finally {
      if (stream.measuring === key) stream.measuring = undefined;
    }
  }

  /**
   * An agent's live view has room for its next frame again, or it ended (`BrowserViews.onRoom`; in system mode
   * root's `browser.room`): its stream's frame waiting for that is acknowledged, and `agent-browser` sends the newest.
   */
  room(agentId: string) {
    for (const s of this.sessions.values()) {
      if (s.agentId === agentId && s.stream) this.ackSource(s.stream);
    }
  }

  /** `agent-browser` may send the stream's next frame (`pacing=ack`: it holds only the newest meanwhile). */
  private ackSource(stream: Stream) {
    if (stream.owedTimer) clearTimeout(stream.owedTimer);
    stream.owedTimer = null;
    const seq = stream.owed;
    if (seq === null || stream.closing) return;
    stream.owed = null;
    try {
      stream.socket.send(JSON.stringify({ type: "ack", seq }));
    } catch {
      // closed: its close says so
    }
  }

  /** A stream that ends owes nothing any more. */
  private settleSource(stream: Stream) {
    if (stream.owedTimer) clearTimeout(stream.owedTimer);
    stream.owedTimer = null;
    stream.owed = null;
  }

  /**
   * Chrome doesn't reliably send a screencast frame for a page that isn't
   * repainting (`agent-browser` seeds its own recordings for that reason), and
   * its stream only replays a frame it already has: an idle page would show
   * nothing. A stream still without a frame after `FIRST_FRAME_MS` sends one
   * screenshot as its first (in the session's queue, after the agent's command).
   */
  private async firstFrame(session: Session, stream: Stream) {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, this.opts.firstFrameMs ?? FIRST_FRAME_MS);
      (timer as { unref?: () => void }).unref?.();
    });
    const waiting = () => session.stream === stream && !stream.framed && !this.closed && !!stream.viewport;
    if (!waiting()) return;
    // The picture is of the page as it is, so its size is the page's own: the stream's `status` says 1280×720 for a
    // page of any size (a 500 pixel wide sign-in window among them), and a click on a picture labelled with a width
    // the page doesn't have lands somewhere else on it.
    const sendShot = (data: string, page: { width: number; height: number } | null) => {
      const size = page ?? stream.viewport;
      if (!data || data.length > BROWSER_LIMITS.frameBytes || !size || !waiting()) return;
      stream.framed = true;
      this.opts.send({
        type: "browser.frame",
        agentId: session.agentId,
        seq: 0,
        data,
        metadata: {
          deviceWidth: size.width,
          deviceHeight: size.height,
          capturedAt: this.now(),
          ...pageMeta(session, stream),
        },
      });
    };
    // A person drives it: the picture comes from the tab's own socket (`PageLink`), never held in the daemon's queue
    // in front of their input, nor holding that queue while they type.
    const link = this.driving(session) ? await this.pageLink(session, stream) : null;
    if (link) {
      const [shot, metrics] = await Promise.all([
        this.pageCall(
          link,
          { method: "Page.captureScreenshot", params: { format: "jpeg", quality: 70 } },
          QUICK_TIMEOUT_MS,
        ),
        this.pageCall(link, { method: "Page.getLayoutMetrics", params: {} }, QUICK_TIMEOUT_MS),
      ]);
      const data = shot && isRecord(shot.result) && typeof shot.result.data === "string" ? shot.result.data : "";
      const layout = metrics && isRecord(metrics.result) ? metrics.result.cssLayoutViewport : null;
      if (data) return sendShot(data, isRecord(layout) ? pageSize(layout.clientWidth, layout.clientHeight) : null);
      if (!waiting()) return;
    }
    const file = path.join(this.opts.home, "browser", `${session.name}-frame.jpg`);
    await this.enqueue(session, async () => {
      if (!waiting()) return;
      try {
        const shot = await this.run(
          session,
          ["screenshot", file, "--screenshot-format", "jpeg", "--screenshot-quality", "70"],
          { timeoutMs: QUICK_TIMEOUT_MS },
        );
        if (!shot.success) return;
        const seen = await this.run(session, ["eval", VIEWPORT], { timeoutMs: QUICK_TIMEOUT_MS });
        const read = seen.success && isRecord(seen.data) ? seen.data.result : null;
        const [width, height] = Array.isArray(read) ? read : [];
        sendShot((await readFile(file)).toString("base64"), pageSize(width, height));
      } finally {
        await rm(file, { force: true }).catch(() => undefined);
      }
    }).catch(() => undefined);
  }

  /** `browser.stream.stop` (after a stream still opening, so it doesn't outlive the stop). */
  async streamStop(agent: AgentScope): Promise<MachineReplies["browser.stream.stop"]> {
    const session = this.sessions.get(String(agent.id ?? ""));
    while (session?.streamOpening) await session.streamOpening.catch(() => undefined);
    if (!session?.stream) return { stopped: false };
    this.letGo(session, session.stream);
    this.endStream(session, "stopped");
    return { stopped: true };
  }

  /** The connection to the server dropped: frames have nowhere to go; the server asks again when it is back. */
  stopStreams() {
    this.streamTurn++;
    for (const s of this.sessions.values()) {
      if (!s.stream) continue;
      s.stream.closing = true;
      this.settleSource(s.stream);
      this.closePageAfterInput(s.stream);
      s.stream.socket.close();
      s.stream = undefined;
    }
    this.changed();
  }

  private endStream(session: Session, reason: "stopped" | "closed") {
    const stream = session.stream;
    if (!stream) return;
    stream.closing = true;
    this.settleSource(stream);
    this.closePageAfterInput(stream);
    session.stream = undefined;
    try {
      stream.socket.close();
    } catch {
      // already closed
    }
    this.opts.send({ type: "browser.stream.ended", agentId: session.agentId, reason });
    this.changed();
  }

  /**
   * `browser.input`: a person's input during a take over, in order, on the
   * active tab's own DevTools socket (`toPage`; the daemon's command relay
   * when that can't open), each one confirmed before the next, a drag with the gaps the person made (`dragDelay`), never more
   * than `DRAG_LAG_MAX_MS` behind. The stream socket only carries frames. Text with nothing on the page to take it
   * is said (`nowhere`), and the picture taken again: an idle page may be showing what was there before.
   */
  async input(agent: AgentScope, events: unknown[]): Promise<MachineReplies["browser.input"]> {
    const session = this.sessions.get(String(agent.id ?? ""));
    const stream = session?.stream;
    if (!session || !stream) throw new RunnerError("bad_request", "Nobody is viewing this agent's browser");
    if (!Array.isArray(events) || events.length > BROWSER_LIMITS.inputEvents) {
      throw new RunnerError("bad_request", `At most ${BROWSER_LIMITS.inputEvents} events at once`);
    }
    session.lastUsed = this.now();
    const until = this.now() + DRAG_LAG_MAX_MS;
    const parsed = events.map((raw) => parseBrowserInputEvent(raw)).filter((e) => e !== null);
    // Nothing queued reaches the page once the stream ended (the browser closed under it) or is back to watching:
    // the person's control ended, and the server checks control only as it forwards a batch.
    const driving = () => session.stream === stream && stream.mode === "control";
    const run = stream.inputQueue.then(async () => {
      let accepted = 0;
      let failed = 0;
      let asked = false;
      let nowhere = false;
      let copied: string | undefined;
      for (const e of parsed) {
        const wait = driving() ? dragDelay(e, stream.input, this.now(), until) : 0;
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
        if (!driving()) {
          failed += 1;
          continue;
        }
        // Before the keys: a cut takes the selection away.
        if (copiesSelection(e)) {
          const seen = await this.toPage(session, stream, { action: "evaluate", script: SELECTED_TEXT });
          // Capped here as well: the script runs in the page's own world, where the page can replace `slice`.
          copied =
            isRecord(seen?.data) && typeof seen.data.result === "string"
              ? seen.data.result.slice(0, BROWSER_LIMITS.copiedText)
              : "";
        }
        let ok = true;
        for (const command of relayCommands(e, stream.input)) {
          if (!(await this.toPage(session, stream, command))) ok = false;
        }
        if (e.kind === "text" && !asked) {
          asked = true;
          const seen = await this.toPage(session, stream, { action: "evaluate", script: TAKES_TEXT });
          nowhere = isRecord(seen?.data) && seen.data.result === false;
        }
        if (stream.input.pointer) session.pointer = stream.input.pointer;
        if (ok) accepted += 1;
        else failed += 1;
      }
      if (nowhere && stream.framed) {
        stream.framed = false;
        void this.firstFrame(session, stream);
      }
      return {
        accepted,
        ...(failed > 0 ? { failed } : {}),
        ...(nowhere ? { nowhere } : {}),
        ...(copied !== undefined ? { copied } : {}),
      };
    });
    stream.inputQueue = run.catch(() => undefined);
    return run;
  }

  /**
   * While a person drives, a tab opened or closed (a sign-in popup, a link's new tab, a popup that closed once signed
   * in). `agent-browser` makes it its active tab when it next reads Chrome's events, but moves its stream there and
   * says so (`tabs`) only after a command, and the person's input goes on the tab's own socket, never as a command.
   * Their clicks and keys would go on to a tab in the background or one that is gone: Chrome holds a pointer move for
   * a hidden tab until it draws again (it doesn't), so each one fails after `INPUT_TIMEOUT_MS`, and the view stays on
   * the old picture. A tab list on the relay moves both, and the input after it waits for it. Asked again while the
   * list doesn't show the change yet (`agent-browser` hears of it on its own socket, maybe later than this one).
   */
  private followTab(session: Session, targetId: string, opened: boolean) {
    const stream = session.stream;
    if (stream?.mode !== "control" || stream.closing) return;
    stream.inputQueue = stream.inputQueue
      .then(async () => {
        for (let i = 0; i < FOLLOW_TAB_TRIES && session.stream === stream && !stream.closing; i++) {
          if (i > 0) await new Promise((r) => setTimeout(r, FOLLOW_TAB_RETRY_MS));
          // Not behind the agent's command the daemon may still finish: the stream's `tabs` says it when it gets there.
          const answer = await this.relayAnswer(stream.port, { action: "tab_list" });
          const tabs = isRecord(answer?.data) && Array.isArray(answer.data.tabs) ? answer.data.tabs : null;
          if (!tabs) return;
          if (tabs.some((t) => isRecord(t) && t.targetId === targetId) !== opened) continue;
          const active = tabs.find((t) => isRecord(t) && t.active === true);
          if (isRecord(active) && typeof active.targetId === "string" && TARGET_ID.test(active.targetId)) {
            stream.targetId = active.targetId;
          }
          return;
        }
      })
      .catch(() => undefined);
  }

  /**
   * The person's control ended (back to watching, or nobody watches): a button they still hold lets go where their
   * pointer was, after the input queued before, so the agent doesn't go on with it held.
   */
  private letGo(session: Session, stream: Stream) {
    stream.inputQueue = stream.inputQueue.then(async () => {
      for (const command of releaseHeld(stream.input)) await this.toPage(session, stream, command);
    });
  }

  /**
   * One of the person's commands on the page, and its answer (null: it didn't run). On the tab's own DevTools socket
   * when it opens (`PageLink`), so nothing that holds `agent-browser`'s daemon holds it; on the daemon's relay
   * otherwise. A command the socket took and that failed or timed out there isn't sent again on the relay: it may have
   * reached the page.
   */
  private async toPage(
    session: Session,
    stream: Stream,
    command: Record<string, unknown>,
  ): Promise<Record<string, unknown> | null> {
    const calls = pageCalls(command);
    const link = calls ? await this.pageLink(session, stream) : null;
    if (!calls || !link) return this.relayAnswer(stream.port, command, session);
    let last: Record<string, unknown> = {};
    for (const call of calls) {
      const answer = await this.pageCall(link, call, this.opts.inputTimeoutMs ?? INPUT_TIMEOUT_MS);
      if (!answer || answer.error !== undefined) return null;
      last = isRecord(answer.result) ? answer.result : {};
    }
    if (command.action !== "evaluate") return { success: true };
    // As the relay answers an `evaluate`: its value under `data.result`.
    if (last.exceptionDetails !== undefined) return null;
    return { success: true, data: { result: isRecord(last.result) ? last.result.value : undefined } };
  }

  /**
   * The active tab's own DevTools socket (`PageLink`), opened (or opened again for another tab) as needed; null while
   * there is none to open (no target known yet, no Chrome of ours) or one failed less than `PAGE_RETRY_MS` ago.
   */
  private async pageLink(session: Session, stream: Stream): Promise<PageLink | null> {
    const targetId = stream.targetId;
    const port = session.chrome?.port;
    if (!targetId || !port || stream.closing || session.stream !== stream) return null;
    let link = stream.page;
    if (link && link.targetId !== targetId) link = this.closePage(stream);
    if (link && link.failedAt !== undefined) {
      if (this.now() - link.failedAt < PAGE_RETRY_MS) return null;
      link = this.closePage(stream);
    }
    link ??= this.openPage(stream, port, targetId);
    return (await link.ready) ? link : null;
  }

  private openPage(stream: Stream, port: number, targetId: string): PageLink {
    const link: PageLink = {
      targetId,
      socket: null as unknown as StreamSocket,
      ready: Promise.resolve(false),
      open: false,
      nextId: 1,
      waiting: new Map(),
    };
    stream.page = link;
    link.ready = new Promise<boolean>((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const fail = () => {
        clearTimeout(timer);
        link.open = false;
        link.failedAt ??= this.now();
        for (const done of [...link.waiting.values()]) done(null);
        link.waiting.clear();
        resolve(false);
      };
      try {
        const url = `ws://127.0.0.1:${port}/devtools/page/${targetId}`;
        link.socket = (this.opts.connectPage ?? ((u: string) => new WebSocket(u) as unknown as StreamSocket))(url);
      } catch {
        fail();
        return;
      }
      const socket = link.socket;
      timer = setTimeout(() => {
        fail();
        try {
          socket.close();
        } catch {
          // already closed
        }
      }, PAGE_OPEN_MS);
      (timer as { unref?: () => void }).unref?.();
      socket.onopen = () => {
        clearTimeout(timer);
        if (link.failedAt !== undefined) return;
        link.open = true;
        resolve(true);
      };
      socket.onerror = fail;
      socket.onclose = fail;
      socket.onmessage = (event) => {
        let msg: unknown;
        try {
          const raw = event.data;
          msg = JSON.parse(typeof raw === "string" ? raw : Buffer.from(raw as ArrayBuffer).toString("utf8"));
        } catch {
          return;
        }
        // Answers carry the id they were asked under; events (none asked for) carry none.
        if (isRecord(msg) && typeof msg.id === "number") link.waiting.get(msg.id)?.(msg);
      };
    });
    return link;
  }

  /** One DevTools call on the tab's socket: Chrome's answer (`result` or `error`), null if none came in `timeoutMs`. */
  private pageCall(link: PageLink, call: PageCall, timeoutMs: number): Promise<Record<string, unknown> | null> {
    if (!link.open) return Promise.resolve(null);
    const id = link.nextId++;
    return new Promise((resolve) => {
      const done = (answer: Record<string, unknown> | null) => {
        clearTimeout(timer);
        link.waiting.delete(id);
        resolve(answer);
      };
      const timer = setTimeout(() => done(null), timeoutMs);
      (timer as { unref?: () => void }).unref?.();
      link.waiting.set(id, done);
      try {
        link.socket.send(JSON.stringify({ id, method: call.method, params: call.params }));
      } catch {
        done(null);
      }
    });
  }

  /** The tab's socket closes (the stream ended, or another tab is active): undefined, for `pageLink`. */
  private closePage(stream: Stream): undefined {
    const link = stream.page;
    if (!link) return undefined;
    stream.page = undefined;
    link.failedAt ??= this.now();
    link.open = false;
    for (const done of [...link.waiting.values()]) done(null);
    link.waiting.clear();
    try {
      link.socket.onclose = null;
      link.socket.onerror = null;
      link.socket.close();
    } catch {
      // already closed
    }
    return undefined;
  }

  /** Once the input queued on a stream that ended has run, its tab's socket closes. */
  private closePageAfterInput(stream: Stream) {
    void stream.inputQueue.then(() => this.closePage(stream));
  }

  /**
   * One command on the daemon's relay (`POST /api/command` on the stream port): its answer, null if it didn't run.
   * While the daemon may still be running an agent command that taking control cut off (`daemonBusyUntil`), it waits
   * that long: the daemon runs it after that command, and failing it sooner would say it never reached the page.
   */
  private async relayAnswer(
    port: number,
    command: Record<string, unknown>,
    session?: Session,
  ): Promise<Record<string, unknown> | null> {
    const origin = `http://127.0.0.1:${port}`;
    const busy = (session?.daemonBusyUntil ?? 0) - this.now();
    try {
      const res = await (this.opts.fetch ?? fetch)(`${origin}/api/command`, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(Math.max(this.opts.inputTimeoutMs ?? INPUT_TIMEOUT_MS, busy)),
        // The relay only takes a same-origin request.
        headers: { "Content-Type": "application/json", Origin: origin },
        body: JSON.stringify({ id: randomUUID(), ...command }),
      });
      const body = (await res.json().catch(() => null)) as unknown;
      // The daemon answered: nothing of the agent's holds it any longer.
      if (session) session.daemonBusyUntil = undefined;
      return res.ok && isRecord(body) && body.success !== false && !body.error ? body : null;
    } catch {
      // Timed out (the command may still be queued in the daemon) or the port closed.
      return null;
    }
  }

  // ── Processes ──────────────────────────────────────────────────────────────

  /** Runs `agent-browser` with a clean environment (none of its own settings from ours or the person's shell). */
  private spawn(
    command: string[],
    args: string[],
    opts: { timeoutMs: number; cwd: string; signal?: AbortSignal; stdin?: string },
  ): Promise<{ stdout: string; stderr: string; exitCode: number | null; timedOut: boolean }> {
    const env: NodeJS.ProcessEnv = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (k.startsWith("AGENT_BROWSER_") || k.startsWith("AI_GATEWAY_")) continue;
      env[k] = v;
    }
    env.AGENT_BROWSER_STREAM_QUALITY = "60";
    // A frame larger than the panel that draws it is bytes nobody sees (a high-density screen doubles both sides).
    env.AGENT_BROWSER_STREAM_MAX_WIDTH = "1280";
    env.AGENT_BROWSER_STREAM_MAX_HEIGHT = "1280";
    if (this.opts.fixedPorts) env.AGENT_BROWSER_STREAM_PORT = String(this.opts.fixedPorts.stream);
    const [bin, ...pre] = command as [string, ...string[]];
    return new Promise((resolve) => {
      const child = spawn(bin, [...pre, ...args], {
        cwd: opts.cwd,
        env,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
      let stdout = "";
      let stderr = "";
      let size = 0;
      let timedOut = false;
      let done = false;
      let exitDrain: ReturnType<typeof setTimeout> | undefined;
      let killDrain: ReturnType<typeof setTimeout> | undefined;
      const finish = (exitCode: number | null) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (exitDrain) clearTimeout(exitDrain);
        if (killDrain) clearTimeout(killDrain);
        opts.signal?.removeEventListener("abort", onAbort);
        resolve({ stdout, stderr, exitCode, timedOut });
      };
      const kill = () => {
        try {
          child.kill("SIGKILL");
        } catch {
          // gone
        }
        // On Windows, a background child (such as a daemon started by the CLI) may inherit stdout/stderr handles so
        // `close` never fires even after killing the direct child; settle shortly after `kill()` as well.
        if (!killDrain) {
          killDrain = setTimeout(() => finish(null), 200);
          killDrain.unref?.();
        }
      };
      const timer = setTimeout(() => {
        timedOut = true;
        kill();
      }, opts.timeoutMs);
      const onAbort = () => kill();
      opts.signal?.addEventListener("abort", onAbort, { once: true });
      child.stdout.on("data", (chunk: Buffer) => {
        size += chunk.byteLength;
        if (size <= MAX_STDOUT) stdout += chunk.toString("utf8");
        else kill();
      });
      child.stderr.on("data", (chunk: Buffer) => {
        if (stderr.length < 8192) stderr += chunk.toString("utf8");
      });
      // Through EventEmitter: some @types/node versions lose ChildProcess's event methods.
      const events = child as unknown as EventEmitter;
      events.on("error", (err: Error) => {
        stderr += err.message;
        finish(null);
      });
      // On Windows, when `agent-browser` launches or restarts its background daemon, the daemon inherits stdout/stderr
      // pipe handles so `"close"` stays blocked for the daemon's lifetime even after the CLI exits. Drain after
      // `"exit"` so buffered stdio chunks arrive without hanging until timeout; 500 ms leaves a loaded box time to flush a
      // large snapshot, and the normal path still settles on `"close"`.
      events.on("exit", (code: number | null) => {
        if (!exitDrain) {
          exitDrain = setTimeout(() => finish(code), 500);
          exitDrain.unref?.();
        }
      });
      events.on("close", (code: number | null) => finish(code));
      child.stdin.on("error", () => undefined);
      child.stdin.end(opts.stdin ?? "");
    });
  }
}

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname || url.slice(0, 80);
  } catch {
    return url.slice(0, 80);
  }
};
