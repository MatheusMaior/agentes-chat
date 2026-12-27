import os from "node:os";
import { isNewTabPage } from "@agenteschat/adapters/browser-start";
import { BROWSER_DEVICE_SIZES, type BrowserViewport, isObject } from "@agenteschat/adapters/machine-protocol";
import type { StreamSocket } from "./browser";
import { urlCarries } from "./vault";

/**
 * What one agent's Chrome sends and receives (protocol 23), from its own
 * DevTools network events: one connection to its browser endpoint, attached
 * (flat sessions) to every page, frame and worker it opens, Chrome's own UI
 * left out and nothing paused, with network events on and no bodies kept for
 * us. Never the rest of the computer, never a URL or a header kept or logged.
 *
 * At the browser's level it attaches to each target Chrome tells it of
 * (`Target.setDiscoverTargets`, then `Target.attachToTarget`), never with
 * `Target.setAutoAttach` there: measured on Chrome 156 with `agent-browser`
 * 0.39.1, while any client auto-attaches at the browser's level, a press that
 * opens a new window (`window.open`) never hears of its release, and the
 * agent's click answered "CDP command timed out" 30 s later though it had
 * landed. Under a page its frames and workers are still auto-attached, which
 * does not do that.
 *
 * - Received: each finished response's encoded size (headers included); for
 *   one that failed, what had arrived; nothing for a response a service worker
 *   served (the worker's own fetch is counted on its target).
 * - Sent: each request's headers and its `Content-Length`.
 * - WebSocket frames: their payload (UTF-8 text, or binary).
 * - Not seen: a file Chrome saves as a download (only its request: its body
 *   reaches no network event).
 *
 * Measured 2026-10-27 on Chrome for Testing 155 against local servers: within
 * 0.2% of the bytes they sent and received (the headers). Chrome keeps no byte
 * count of its own to read instead: its histograms moved for neither way.
 *
 * The same connection says when a tab's page died (`Inspector.targetCrashed`
 * on its session: Chrome's sad tab) and opens it again or shows another page
 * there (`onCrash`), and asks Chrome to quit (`quit`), so each Chrome has one
 * socket of ours.
 *
 * It also holds the page size the agent asked for (`emulate`, protocol 52) on every tab.
 *
 * It also guards a password about to be typed (ADR 0144, `guard`): for a
 * while, every request of that Chrome pauses (`Fetch.enable` on each of its
 * sessions, new ones too) and one whose address carries the password fails
 * (`Fetch.failRequest`) instead of leaving; the rest go on at once. The guard
 * is ready once Chrome acknowledged `Fetch.enable` on every session it has
 * then (ones that attached since the last guard too), and the runner types only
 * then. An error in answer leaves that session unpaused, so the guard isn't
 * ready, unless the session is gone. Only while armed: nothing is paused
 * otherwise. A dedicated worker has no `Fetch` of its own ("'Fetch.enable' wasn't
 * found"), and what it requests pauses on its page's session (measured on Chrome
 * for Testing 155 and 157, nested workers too): it isn't asked. reCAPTCHA starts
 * one, so a sign-in page with it could never be guarded otherwise. An audio or paint
 * worklet is the same: no `Fetch`, no network of its own, and the modules it adds or
 * imports pause on its page's session (measured on Chrome for Testing 155 and 158).
 *
 * A connection that closes while Chrome runs is made again, at once for a guard: the
 * new one attaches to every tab, with the page size, the passkey refusal and the
 * guards still armed. Only `close` ends it.
 *
 * It also refuses passkeys and security keys on every tab (ADR 0040 addendum): a
 * headless Chrome has no authenticator and no prompt anyone sees, so a page's
 * `navigator.credentials.get()` or `create()` waited forever ("Verifying your
 * identity…" on Google's and ChatGPT's sign-in) and the site never offered its
 * other ways in. Each tab gets a virtual authenticator that never consents
 * (`NO_PASSKEYS`): both calls fail at once with `NotAllowedError`, so nothing is
 * signed in with nor enrolled on a key that would vanish with this browser.
 * Measured 2026-11-18 on Chrome for Testing 156: rejected within 40 ms, popups
 * too; back to hanging once this socket closed (Chrome drops a session's
 * authenticators when it detaches).
 *
 * It also takes a new tab a person opens (Chrome's + or its shortcut) to the
 * agent's start page (`startPage`): a tab that opened while this connection
 * was up and whose first address is Chrome's own new tab page goes to a blank
 * page with `Page.navigate`, while its current entry is still that page (or
 * blank), and the start page is written into it, as into the blank tab Chrome
 * starts on: neither shows an address of this computer. No
 * flag, policy or extension: what sites see of the browser stays the same. A
 * tab whose first address is anything else, or that the person already moved
 * on, is never touched, nor one that was open before this connection.
 */

/** What Chrome tells of at the browser's level: every target but its own UI and the tabs' wrappers. */
const DISCOVER = {
  discover: true,
  filter: [{ type: "browser_ui", exclude: true }, { type: "tab", exclude: true }, {}],
};
/** The targets attached at the browser's level. A frame or a dedicated worker is attached under its page instead. */
const TOP_LEVEL = new Set(["page", "background_page", "webview", "service_worker", "shared_worker"]);
/**
 * Under a page, frame or worker: its frames and dedicated workers. Service and shared workers are the
 * browser's own targets, attached once above: attached again under each page they serve, their bytes would
 * count twice (a service worker's fetch did).
 */
const AUTO_ATTACH_RELATED = {
  autoAttach: true,
  waitForDebuggerOnStart: false,
  flatten: true,
  filter: [{ type: "service_worker", exclude: true }, { type: "shared_worker", exclude: true }, {}],
};
/** Bodies never cross the socket, and Chrome buffers none of them for this client. */
const NETWORK = { maxPostDataSize: 1, maxResourceBufferSize: 1, maxTotalBufferSize: 1 };
/** A virtual authenticator that refuses every request (`isUserConsenting: false`), with Chrome's own UI off. */
const NO_PASSKEYS: CdpCommand[] = [
  { method: "WebAuthn.enable", params: { enableUI: false } },
  {
    method: "WebAuthn.addVirtualAuthenticator",
    params: {
      options: {
        protocol: "ctap2",
        ctap2Version: "ctap2_1",
        transport: "internal",
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: false,
        isUserConsenting: false,
      },
    },
  },
];
/** Chrome's answer to a command sent to a session it no longer has. */
const sessionGone = (error: string | null) => error !== null && /session with given id not found/i.test(error);
/** The GET guard pauses every request before it is sent (its address is all it reads). */
const FETCH = { patterns: [{ urlPattern: "*", requestStage: "Request" }] };
/** How long a guard waits for Chrome to acknowledge `Fetch.enable` on its sessions before it gives up. */
export const GUARD_READY_MS = 3_000;
/** A window whose state was set is looked at once more after this (`fullScreen`). */
const WINDOW_SETTLES_MS = 1000;
/** A connection that closed is made again after this long, twice as long each time it closes again, up to the second. */
const RECONNECT_MS = 250;
const RECONNECT_MAX_MS = 30_000;
/** The same while a guard waits for it or is armed. */
const GUARD_RECONNECT_MS = 100;
/** Targets with no `Fetch` and no requests of their own: what they load pauses on their page's session. */
const NO_FETCH = new Set(["worker", "worklet"]);

/** One guarded value set (ADR 0144): until when, and who hears of a request it stopped. */
interface Guard {
  values: string[];
  until: number;
  onBlocked: () => void;
}

/**
 * Why a guard isn't ready. `down`: the connection to Chrome closed and couldn't be made again in time, or Chrome has
 * no tab; `slow`: Chrome didn't answer in time over an open connection; `refused`: a target still there can't be
 * paused. `detail` is for the log: the target's type and Chrome's error, never an address.
 */
export interface GuardFailure {
  why: "down" | "slow" | "refused";
  detail?: string;
}

/** A guard just armed: `ready` once Chrome paused every session's requests (false: it couldn't), `release` to undo. */
export interface ArmedGuard {
  /**
   * True once Chrome acknowledged `Fetch.enable` on every session it has (including ones that attached after an
   * earlier guard's, or meanwhile), over a new connection when the last one closed; false when a session still there
   * answered with an error, or it took longer than `readyMs`. Type nothing before it is true.
   */
  ready: Promise<boolean>;
  /** Why `ready` was false. */
  failure(): GuardFailure | null;
  /** Takes these values back out (a fill that was refused); the guard ends when no value is left. */
  release(): void;
}

export interface TrafficCounter {
  /** Settles once Chrome told of the targets it has and each was attached (or couldn't be), or the socket failed. */
  attached: Promise<void>;
  /** The bytes counted since the last call. */
  take(): { up: number; down: number };
  /** Asks Chrome to quit as a person quits it (`Browser.close`): it writes what it holds to its profile first. */
  quit(): void;
  /**
   * Chrome acts as it would under the computer's own memory pressure (`Memory.simulatePressureNotification`): it drops
   * caches and garbage in every process, and may discard background tabs, which stay in the strip and load again when
   * shown.
   */
  ease(): void;
  /**
   * For `ms` from now, fails every request whose address carries one of `values` (raw or encoded) and calls
   * `onBlocked` for each (ADR 0144). Arm it before typing and type once `ready` is true.
   */
  guard(values: string[], ms: number, onBlocked: () => void, readyMs?: number): ArmedGuard;
  /**
   * Sends `commands` (`emulationCommands`) to every tab now and to each tab that opens later, on this connection's
   * own session with it, which stays attached while Chrome runs: Chrome drops a session's overrides when it detaches.
   * Null ends it on every tab.
   */
  emulate(commands: CdpCommand[] | null): void;
  /**
   * Every window with tabs goes full screen, those that open later too, so nothing shows but its page; off, each goes
   * back to how it was. A sign-in window has no tabs: it stays over the page as it is.
   */
  fullScreen(on: boolean): void;
  /**
   * Runs `expression` in an isolated world (`FRAME_WORLD`) of every frame of every tab: a tab's own frames on its
   * session, a frame of another site on its own. The page's scripts share the DOM there but can't patch what the
   * expression reads. Answers each value that isn't null, with where it ran, for `inFrame`.
   */
  eachFrame(expression: string, timeoutMs?: number): Promise<{ at: FrameWorld; value: unknown }[]>;
  /** Runs `expression` where `eachFrame` ran it: its value, null when it threw or Chrome didn't answer. */
  inFrame(at: FrameWorld, expression: string, timeoutMs?: number): Promise<unknown>;
  close(): void;
}

/** One frame's isolated world: the DevTools session of its tab or out-of-process frame, and its context there. */
export interface FrameWorld {
  sessionId: string;
  contextId: number;
}

/** The isolated world `eachFrame` runs in: one per frame, made again on each call (Chrome reuses nothing by name). */
const FRAME_WORLD = "agentes-frames";
/** How long one DevTools call of `eachFrame` waits for Chrome. */
const FRAME_CALL_MS = 3_000;

/** The ids of a frame tree's frames (`Page.getFrameTree`): a tab's own, never an out-of-process frame's. */
export function frameIds(node: unknown): string[] {
  if (!isObject(node)) return [];
  const frame = isObject(node.frame) && typeof node.frame.id === "string" ? [node.frame.id] : [];
  const children = Array.isArray(node.childFrames) ? node.childFrames : [];
  return [...frame, ...children.flatMap(frameIds)];
}

export interface CdpCommand {
  method: string;
  params: Record<string, unknown>;
}

/** An empty user agent is no override: the one Chrome started with again. */
const NO_USER_AGENT: CdpCommand = { method: "Emulation.setUserAgentOverride", params: { userAgent: "" } };
const CLEAR_EMULATION: CdpCommand[] = [
  { method: "Emulation.clearDeviceMetricsOverride", params: {} },
  { method: "Emulation.setTouchEmulationEnabled", params: { enabled: false } },
  NO_USER_AGENT,
];

/**
 * What makes a tab show its page as `viewport` (`agentes:viewport`, protocol 52). A phone or a tablet is mobile
 * (the page's `<meta name="viewport">` applies, scrollbars overlay), takes touch, and says it is Chrome on Android of
 * this Chrome's major version (`version`), as Chrome on Android reduces its user agent, with the client hints to
 * match; without the version only its size changes. A desktop size changes the size alone.
 */
export function emulationCommands(viewport: NonNullable<BrowserViewport>, version: string | null): CdpCommand[] {
  const mobile = viewport.device !== "desktop";
  const scale = viewport.device === "desktop" ? 0 : BROWSER_DEVICE_SIZES[viewport.device].scale;
  const { width, height } = viewport;
  const commands: CdpCommand[] = [
    {
      method: "Emulation.setDeviceMetricsOverride",
      params: { width, height, deviceScaleFactor: scale, mobile, screenWidth: width, screenHeight: height },
    },
    {
      method: "Emulation.setTouchEmulationEnabled",
      params: mobile ? { enabled: true, maxTouchPoints: 5 } : { enabled: false },
    },
  ];
  const major = version ? /^(\d+)\./.exec(version)?.[1] : undefined;
  if (!mobile || !major || !version) return [...commands, NO_USER_AGENT];
  const phone = viewport.device === "phone";
  return [
    ...commands,
    {
      method: "Emulation.setUserAgentOverride",
      params: {
        userAgent: `Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 ${phone ? "Mobile " : ""}Safari/537.36`,
        platform: "Linux armv8l",
        userAgentMetadata: {
          brands: chromeBrands(version),
          fullVersionList: chromeBrands(version, true),
          fullVersion: version,
          platform: "Android",
          platformVersion: "10.0.0",
          architecture: "",
          model: "K",
          mobile: phone,
        },
      },
    },
  ];
}

/**
 * Google Chrome's client hint brands for `version`, in Chrome's own order and with its own GREASE brand for that major
 * version (Chromium's `GenerateBrandVersionList`, seeded by the major version): Chrome 131 says "Google Chrome" 131,
 * "Chromium" 131, "Not_A Brand" 24. `full`: full versions, as `fullVersionList` has them.
 */
export function chromeBrands(version: string, full = false): { brand: string; version: string }[] {
  const seed = Number.parseInt(version, 10);
  const grease = [" ", "(", ":", "-", ".", "/", ")", ";", "=", "?", "_"];
  const greaseVersion = ["8", "99", "24"][seed % 3] as string;
  const brands = [
    {
      brand: `Not${grease[seed % grease.length]}A${grease[(seed + 1) % grease.length]}Brand`,
      version: full ? `${greaseVersion}.0.0.0` : greaseVersion,
    },
    { brand: "Chromium", version: full ? version : String(seed) },
    { brand: "Google Chrome", version: full ? version : String(seed) },
  ];
  const order = [
    [0, 1, 2],
    [0, 2, 1],
    [1, 0, 2],
    [1, 2, 0],
    [2, 0, 1],
    [2, 1, 0],
  ][seed % 6] as number[];
  const shuffled = [...brands];
  brands.forEach((b, i) => {
    shuffled[order[i] as number] = b;
  });
  return shuffled;
}

/**
 * What a headless Chrome says of itself, made to match the user agent it is started with (`--user-agent`): its client
 * hints otherwise still name "HeadlessChrome", which sites compare with the user agent. Sent to every page (with the
 * computer's time zone, which a headless Chrome may not read on a server) and, as `Network.setUserAgentOverride`, to
 * every frame and worker. Null without Chrome's version.
 */
export function headlessIdentity(
  userAgent: string | null,
  version: string | null,
  platform: string = process.platform,
  arch: string = process.arch,
  osRelease: string = os.release(),
  timeZone: string | undefined = Intl.DateTimeFormat().resolvedOptions().timeZone,
): CdpCommand[] | null {
  if (!userAgent || !version || !/^\d+\.\d+\.\d+\.\d+$/.test(version)) return null;
  const [major = 0, minor = 0] = osRelease.split(/[.-]/).map((n) => Number.parseInt(n, 10) || 0);
  const mac = platform === "darwin";
  const windows = platform === "win32";
  const params = {
    userAgent,
    platform: mac ? "MacIntel" : windows ? "Win32" : arch === "arm64" ? "Linux aarch64" : "Linux x86_64",
    userAgentMetadata: {
      brands: chromeBrands(version),
      fullVersionList: chromeBrands(version, true),
      fullVersion: version,
      platform: mac ? "macOS" : windows ? "Windows" : "Linux",
      // Darwin 24.6 is macOS 15.6 and Darwin 25.6 macOS 26.6; Windows 11 (build 22000 on) says 15.0.0, Windows 10 10.0.0.
      platformVersion: mac
        ? `${major >= 25 ? major + 1 : Math.max(major - 9, 10)}.${minor}.0`
        : windows
          ? Number.parseInt(osRelease.split(".")[2] ?? "0", 10) >= 22000
            ? "15.0.0"
            : "10.0.0"
          : osRelease.split("-")[0],
      architecture: arch === "arm64" ? "arm" : "x86",
      model: "",
      mobile: false,
      bitness: "64",
      wow64: false,
    },
  };
  return [
    { method: "Emulation.setUserAgentOverride", params },
    ...(timeZone ? [{ method: "Emulation.setTimezoneOverride", params: { timezoneId: timeZone } }] : []),
    { method: "Network.setUserAgentOverride", params },
  ];
}

/** A tab whose page died. */
export interface CrashedPage {
  targetId: string;
  /**
   * Goes to the address it was on again: a page that was a form's answer is fetched again, never sent again (a
   * reload would post the form a second time without asking, as Chrome's own Reload asks).
   */
  reopen(): void;
  /** Shows `url` there instead. */
  show(url: string): void;
}

type Params = Record<string, unknown>;
/** One session's `Fetch.enable` while armed: `ok` null until Chrome answers (true: paused there; false: it isn't). */
interface FetchState {
  ok: boolean | null;
  /** Chrome's error, when it answered with one. */
  error?: string;
  acked: Promise<boolean>;
}
/** Chrome's byte counts: a component extension's worker says -1. */
const bytes = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);

/** A WebSocket frame's payload: text as UTF-8, binary as Chrome hands it (base64). */
function framePayload(response: unknown): number {
  if (!isObject(response) || typeof response.payloadData !== "string") return 0;
  const data = response.payloadData;
  if (response.opcode === 1) return Buffer.byteLength(data);
  if (response.opcode !== 2) return 0;
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((data.length * 3) / 4) - padding);
}

/** A request's headers as they go out, `name: value` lines, plus the body its `Content-Length` says. */
function requestBytes(headers: unknown): number {
  if (!isObject(headers)) return 0;
  let n = 0;
  for (const [name, value] of Object.entries(headers)) {
    const text = String(value);
    n += Buffer.byteLength(name) + Buffer.byteLength(text) + 4;
    if (name.toLowerCase() === "content-length") n += bytes(Number(text));
  }
  return n;
}

/**
 * Counts the Chrome whose browser endpoint is `wsUrl` (`ws://127.0.0.1:<port>/devtools/browser/<id>`). `onPage` hears
 * of each tab it has or opens, whether another page opened it and can be reached from it (a popup: `window.open`, a
 * sign-in window), and which tab opened it (a link's new tab names it too; null: none did);
 * `onPageClosed` of each that closes. `skipContext`: browser contexts that aren't the agent's (a screen's layout, ADR
 * 0276), whose targets it never attaches to, counts or resizes. `onReconnect` hears, the first time only, that the
 * connection had closed under a Chrome still running and was made again, with the close code. `startPage`: the script
 * that shows the start page in a blank tab (null: the tab stays as it is); `first` for the one Chrome started on.
 */
export function countChromeTraffic(
  wsUrl: string,
  open: (url: string) => StreamSocket = (url) => new WebSocket(url) as unknown as StreamSocket,
  onCrash?: (page: CrashedPage) => void,
  onPage?: (targetId: string, popup: boolean, openerId: string | null) => void,
  onPageClosed?: (targetId: string) => void,
  skipContext?: (browserContextId: string) => boolean,
  onReconnect?: (code: number | null) => void,
  startPage?: (first: boolean) => string | null,
  /** `headlessIdentity`: on every page first, its `Network` command on every other session too. */
  identity?: CdpCommand[] | null,
): TrafficCounter {
  let up = 0;
  let down = 0;
  let nextId = 1;
  /** Per session (`""`: the browser's own): each unfinished response's bytes so far, and whether a service worker served it. */
  const sessions = new Map<string, Map<string, { bytes: number; fromWorker: boolean }>>([["", new Map()]]);
  /** The tabs' own sessions (pages attached at the browser's level), with their target. */
  const pages = new Map<string, string>();
  /** The targets attached at the browser's level, by their session. */
  const topLevel = new Map<string, string>();
  /** The tabs `onPage` heard of: a new connection tells of them again, and it doesn't. */
  const told = new Set<string>();
  /** What waits on an answer, by the id it was asked under. */
  const answers = new Map<number, (result: Params) => void>();
  /** What waits only for Chrome to answer, told its error (null: none), by the id it was asked under. */
  const acks = new Map<number, (error: string | null) => void>();
  /** Guards waiting on acknowledgements: told when the socket closes (they never come then). */
  const closeWaiters = new Set<() => void>();
  /** `close` was called: nothing connects again. */
  let closed = false;
  /** This connection settled (`TrafficCounter.attached`). */
  let settle = () => {};
  let attached: Promise<void> = Promise.resolve();
  /** Null between connections. */
  let socket: StreamSocket | null = null;
  let connectedAt = 0;
  let retryMs = RECONNECT_MS;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  /** The connection that closed, until `onReconnect` heard of one. */
  let lost: { code: number | null } | null = null;
  let saidLost = false;
  /** The GET guard's value sets while armed (empty: disarmed), and whether `Fetch` is on for every session. */
  let guards: Guard[] = [];
  let fetchOn = false;
  /** Each session's `Fetch.enable` while armed. One that failed (or never answered) is asked again by the next guard. */
  const fetchStates = new Map<string, FetchState>();
  let guardTimer: ReturnType<typeof setTimeout> | undefined;
  /** What each new tab gets (`emulate`), while a size is emulated. */
  let emulation: CdpCommand[] | null = null;
  /** `fullScreen`, and the tabs whose page another one opened and can reach. */
  let full = false;
  const popups = new Set<string>();
  /** The windows it made full screen, and whether each was maximized before. */
  const made = new Map<number, boolean>();
  const setFullScreen = (targets: readonly string[], again = true) => {
    const done = new Set<unknown>();
    // Chrome says how a window was until the window manager has changed it, and one still opening may show at its own
    // size after it was asked.
    if (again) {
      const later = setTimeout(() => setFullScreen(targets, false), WINDOW_SETTLES_MS);
      (later as { unref?: () => void }).unref?.();
    }
    for (const targetId of targets) {
      send("Browser.getWindowForTarget", { targetId }, undefined, ({ windowId, bounds }) => {
        const state = isObject(bounds) ? bounds.windowState : undefined;
        if (typeof windowId !== "number" || done.has(windowId)) return;
        const show = (windowState: string, then?: () => void) =>
          send("Browser.setWindowBounds", { windowId, bounds: { windowState } }, undefined, then);
        if (full) {
          if (state === "fullscreen" || (popups.has(targetId) && state !== "maximized")) return;
          done.add(windowId);
          made.set(windowId, made.get(windowId) || state === "maximized");
          show("fullscreen");
        } else if (made.has(windowId)) {
          done.add(windowId);
          const maximized = made.get(windowId);
          if (state === "fullscreen") show("normal", () => maximized && show("maximized"));
          else if (!again) {
            made.delete(windowId);
            if (maximized && state === "normal") show("maximized");
          }
        }
      });
    }
  };
  const pageIdentity = (identity ?? []).filter((c) => c.method.startsWith("Emulation."));
  const otherIdentity = (identity ?? []).filter((c) => c.method.startsWith("Network."));
  /** Dropping a size's user agent goes back to this Chrome's own identity, not to what headless Chrome says. */
  const ownUserAgent = (commands: CdpCommand[]) =>
    commands.map((c) => (c === NO_USER_AGENT ? (pageIdentity[0] ?? c) : c));
  const send = (
    method: string,
    params: Params,
    sessionId?: string,
    then?: (result: Params) => void,
    ack?: (error: string | null) => void,
  ) => {
    const id = nextId++;
    if (then) answers.set(id, then);
    if (ack) acks.set(id, ack);
    try {
      socket?.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    } catch {
      // closing: what was counted stays
    }
    return id;
  };
  const crashed = (sessionId: string, targetId: string): CrashedPage => ({
    targetId,
    reopen: () =>
      send("Page.getNavigationHistory", {}, sessionId, (history) => {
        const entries = Array.isArray(history.entries) ? history.entries : [];
        const current: unknown = entries[typeof history.currentIndex === "number" ? history.currentIndex : -1];
        if (isObject(current) && typeof current.url === "string" && current.url) {
          send("Page.navigate", { url: current.url }, sessionId);
        }
      }),
    show: (url) => send("Page.navigate", { url }, sessionId),
  });
  let first = 0;
  /** Chrome answered `first`: it has told of every target it had then. */
  let discovered = false;
  /** Targets asked to be attached and not answered yet. */
  let attaching = 0;
  const isAttached = () => socket !== null && discovered && attaching === 0;
  /** This connection has said which tabs closed while there was none. */
  let looked = false;
  const ready = () => {
    if (!isAttached()) return;
    settle();
    if (looked) return;
    looked = true;
    const open = new Set(pages.values());
    for (const id of [...told]) if (!open.has(id)) pageClosed(id);
  };
  const pageClosed = (targetId: string) => {
    opening.delete(targetId);
    newTabs.delete(targetId);
    popups.delete(targetId);
    if (told.delete(targetId)) onPageClosed?.(targetId);
  };
  /** Tabs that opened while connected whose first address isn't known yet, and new tabs not attached yet. */
  const opening = new Set<string>();
  const newTabs = new Set<string>();
  const toStartPage = (sessionId: string) => {
    const expression = startPage?.(false);
    if (!expression) return;
    send("Page.getNavigationHistory", {}, sessionId, (history) => {
      const entries = Array.isArray(history.entries) ? history.entries : [];
      const current: unknown = entries[typeof history.currentIndex === "number" ? history.currentIndex : 0];
      const at = isObject(current) && typeof current.url === "string" ? current.url : "";
      if (at === "" || at === "about:blank" || isNewTabPage(at)) {
        send("Page.navigate", { url: "about:blank", transitionType: "auto_toplevel" }, sessionId, () =>
          send("Runtime.evaluate", { expression }, sessionId),
        );
      }
    });
  };
  /** A tab that opened while connected has its first address: a new tab page goes to the start page. */
  const firstAddress = (targetId: string, url: unknown) => {
    if (!opening.has(targetId) || typeof url !== "string" || url === "" || url === "about:blank") return;
    opening.delete(targetId);
    if (!isNewTabPage(url)) return;
    const sessionId = [...pages].find(([, t]) => t === targetId)?.[0];
    if (sessionId) toStartPage(sessionId);
    else newTabs.add(targetId);
  };
  const attach = (targetId: string) => {
    attaching++;
    send("Target.attachToTarget", { targetId, flatten: true }, undefined, undefined, () => {
      attaching--;
      ready();
    });
  };
  /** Dedicated workers and worklets (`NO_FETCH`): no `Fetch` to enable there. */
  const workers = new Set<string>();
  /** Each session's target type, for the log. */
  const types = new Map<string, string>();
  /** Tabs and out-of-process frames: where `eachFrame` looks. */
  const framed = new Set<string>();
  /** One call and Chrome's result; null on an error, a closed socket or no answer within `ms`. */
  const ask = (method: string, params: Params, sessionId: string, ms: number) =>
    new Promise<Params | null>((resolve) => {
      if (closed || !socket) return resolve(null);
      const timer = setTimeout(() => resolve(null), ms);
      (timer as { unref?: () => void }).unref?.();
      send(
        method,
        params,
        sessionId,
        (result) => {
          clearTimeout(timer);
          resolve(result);
        },
        (error) => {
          if (error === null) return;
          clearTimeout(timer);
          resolve(null);
        },
      );
    });
  const evaluate = async (at: FrameWorld, expression: string, ms: number) => {
    const r = await ask(
      "Runtime.evaluate",
      { expression, contextId: at.contextId, returnByValue: true },
      at.sessionId,
      ms,
    );
    // An exception's details are never read: they may quote the expression.
    if (!r || r.exceptionDetails !== undefined || !isObject(r.result)) return null;
    return r.result.value ?? null;
  };
  const targets = () => [...sessions.keys()].filter((id) => id !== "" && !workers.has(id));
  const live = () => guards.filter((g) => g.until > Date.now());
  const disarm = () => {
    guards = [];
    clearTimeout(guardTimer);
    if (!fetchOn) return;
    fetchOn = false;
    fetchStates.clear();
    for (const id of targets()) send("Fetch.disable", {}, id);
  };
  /** Ends the guard when its last value set expires. */
  const schedule = () => {
    clearTimeout(guardTimer);
    guards = live();
    if (guards.length === 0) {
      disarm();
      return;
    }
    const last = Math.max(...guards.map((g) => g.until));
    guardTimer = setTimeout(schedule, Math.max(0, last - Date.now()));
    (guardTimer as { unref?: () => void }).unref?.();
  };
  /**
   * `Fetch.enable` on one session, tracked: paused once Chrome answers with a result. An error leaves it unpaused,
   * unless the session is gone meanwhile (nothing left there to pause); a closed socket, too.
   */
  const enableFetchOn = (sessionId: string): FetchState => {
    const state: FetchState = { ok: null, acked: Promise.resolve(false) };
    state.acked = new Promise<boolean>((resolve) => {
      const onClose = () => {
        state.ok = false;
        resolve(false);
      };
      closeWaiters.add(onClose);
      send("Fetch.enable", FETCH, sessionId, undefined, (error) => {
        closeWaiters.delete(onClose);
        // A frame or worker Chrome dropped without telling (a reload under a page whose frames hold their own
        // workers, as reCAPTCHA's do): nothing left there to pause, so it's forgotten like a detached one. A tab or
        // worker of the browser's level is attached again, in case only our session with it went.
        if (sessionGone(error)) {
          const targetId = topLevel.get(sessionId);
          forget(sessionId, targetId !== undefined);
          if (targetId) attach(targetId);
        }
        state.ok = error === null || !sessions.has(sessionId);
        if (!state.ok) state.error = `${types.get(sessionId) ?? "target"}: ${error}`;
        resolve(state.ok);
      });
    });
    fetchStates.set(sessionId, state);
    return state;
  };
  /**
   * Every session paused: each one's `Fetch.enable` asked (again, for one that failed or never answered) and waited
   * for, then those of the sessions that attached meanwhile. A connection that isn't there, or closes meanwhile, is
   * made again first. Null once Chrome acknowledged each; why not, on an error or after `readyMs`. `armed`: whether
   * the guard is still wanted.
   */
  const fetchReady = async (readyMs: number, armed: () => boolean): Promise<GuardFailure | null> => {
    const deadline = Date.now() + readyMs;
    const within = <T>(wait: Promise<T>) =>
      new Promise<T | null>((resolve) => {
        const timer = setTimeout(() => resolve(null), Math.max(0, deadline - Date.now()));
        (timer as { unref?: () => void }).unref?.();
        void wait.then((value) => {
          clearTimeout(timer);
          resolve(value);
        });
      });
    while (!closed && armed()) {
      connect();
      if (!isAttached()) await within(attached);
      // With no tab or frame of ours attached, nothing would be paused.
      if (!isAttached() || framed.size === 0) {
        // A connection that opened, where Chrome hasn't told of its targets yet, is a busy Chrome: not restarted.
        if (Date.now() >= deadline) return { why: socket && connectedAt > 0 && !isAttached() ? "slow" : "down" };
        await within(new Promise((r) => setTimeout(r, GUARD_RECONNECT_MS)));
        continue;
      }
      const on = socket;
      const states = targets().map((id) => {
        const known = fetchStates.get(id);
        return known && known.ok !== false ? known : enableFetchOn(id);
      });
      const answered = await within(Promise.all(states.map((state) => state.acked)));
      if (socket !== on) continue;
      if (!answered) {
        // Still unanswered: asked again by the next guard.
        for (const state of states) if (state.ok === null) state.ok = false;
        return { why: "slow" };
      }
      const refused = states.find((state) => !state.ok);
      if (refused) return { why: "refused", ...(refused.error ? { detail: refused.error } : {}) };
      if (isAttached() && targets().every((id) => fetchStates.get(id)?.ok)) return null;
    }
    return { why: "down" };
  };
  /** A session that ended: detached, or one Chrome says it no longer has (`again`: its target is attached again). */
  const forget = (sessionId: string, again = false) => {
    const tab = pages.get(sessionId);
    sessions.delete(sessionId);
    pages.delete(sessionId);
    topLevel.delete(sessionId);
    types.delete(sessionId);
    workers.delete(sessionId);
    framed.delete(sessionId);
    fetchStates.delete(sessionId);
    if (tab && !again) pageClosed(tab);
  };
  const entry = (sessionId: string, requestId: unknown) => {
    const requests = sessions.get(sessionId);
    if (!requests || typeof requestId !== "string") return null;
    let e = requests.get(requestId);
    if (!e) {
      e = { bytes: 0, fromWorker: false };
      requests.set(requestId, e);
    }
    return e;
  };
  const end = (sessionId: string, requestId: unknown) => {
    const e = entry(sessionId, requestId);
    sessions.get(sessionId)?.delete(String(requestId));
    return e;
  };

  const onMessage = (raw: unknown) => {
    let msg: unknown;
    try {
      msg = JSON.parse(typeof raw === "string" ? raw : Buffer.from(raw as ArrayBuffer).toString("utf8"));
    } catch {
      return;
    }
    if (!isObject(msg)) return;
    if (msg.id === first) {
      discovered = true;
      if (lost && !saidLost) {
        saidLost = true;
        onReconnect?.(lost.code);
      }
      ready();
    }
    if (typeof msg.id === "number") {
      const then = answers.get(msg.id);
      answers.delete(msg.id);
      const ack = acks.get(msg.id);
      acks.delete(msg.id);
      if (typeof ack === "function") {
        ack(
          msg.error === undefined
            ? null
            : isObject(msg.error) && typeof msg.error.message === "string"
              ? msg.error.message.slice(0, 200)
              : "error",
        );
      }
      if (typeof then === "function" && isObject(msg.result)) then(msg.result);
      return;
    }
    const p = isObject(msg.params) ? msg.params : {};
    const sessionId = typeof msg.sessionId === "string" ? msg.sessionId : "";
    switch (msg.method) {
      case "Target.targetCreated": {
        const target = isObject(p.targetInfo) ? p.targetInfo : {};
        if (sessionId || typeof target.targetId !== "string" || !TOP_LEVEL.has(String(target.type))) return;
        if (typeof target.browserContextId === "string" && skipContext?.(target.browserContextId)) return;
        // Chrome tells of the targets it already has before it answers `first`: only those after are new.
        if (discovered && target.type === "page") {
          opening.add(target.targetId);
          firstAddress(target.targetId, target.url);
        }
        attach(target.targetId);
        return;
      }
      case "Target.targetInfoChanged": {
        const target = isObject(p.targetInfo) ? p.targetInfo : {};
        if (!sessionId && typeof target.targetId === "string") firstAddress(target.targetId, target.url);
        return;
      }
      case "Target.attachedToTarget": {
        if (typeof p.sessionId !== "string") return;
        sessions.set(p.sessionId, new Map());
        const target = isObject(p.targetInfo) ? p.targetInfo : {};
        types.set(p.sessionId, String(target.type));
        if (!sessionId && typeof target.targetId === "string") topLevel.set(p.sessionId, target.targetId);
        if (!sessionId && target.type === "page" && typeof target.targetId === "string") {
          pages.set(p.sessionId, target.targetId);
          if (!told.has(target.targetId)) {
            const start = told.size === 0 && (!target.url || target.url === "about:blank") ? startPage?.(true) : null;
            if (start) send("Runtime.evaluate", { expression: start }, p.sessionId);
            told.add(target.targetId);
            // A link's new tab (noopener, as `target=_blank` is by default) names its opener too, but can't reach it.
            const openerId = typeof target.openerId === "string" && target.openerId ? target.openerId : null;
            const popup = openerId !== null && target.canAccessOpener !== false;
            if (popup) popups.add(target.targetId);
            onPage?.(target.targetId, popup, openerId);
          }
          // Off too: the connection may have been down when it ended.
          if (full || made.size > 0) setFullScreen([target.targetId]);
          for (const c of [...pageIdentity, ...NO_PASSKEYS, ...ownUserAgent(emulation ?? [])]) {
            send(c.method, c.params, p.sessionId);
          }
          if (newTabs.delete(target.targetId)) toStartPage(p.sessionId);
          else firstAddress(target.targetId, target.url);
        }
        if (NO_FETCH.has(String(target.type))) workers.add(p.sessionId);
        if (target.type === "page" || target.type === "iframe") framed.add(p.sessionId);
        send("Network.enable", NETWORK, p.sessionId);
        if (!(!sessionId && target.type === "page"))
          for (const c of otherIdentity) send(c.method, c.params, p.sessionId);
        // First, so Chrome tells of the frames it has there before it answers `Fetch.enable`: `fetchReady` waits for them.
        send("Target.setAutoAttach", AUTO_ATTACH_RELATED, p.sessionId);
        // A page or frame that opens while a password is guarded is guarded too; the next guard waits for it.
        if (fetchOn && !workers.has(p.sessionId)) enableFetchOn(p.sessionId);
        return;
      }
      case "Fetch.requestPaused": {
        if (typeof p.requestId !== "string") return;
        const url = isObject(p.request) && typeof p.request.url === "string" ? p.request.url : "";
        const hits = live().filter((g) => g.values.some((v) => urlCarries(url, v)));
        if (hits.length > 0) {
          send("Fetch.failRequest", { requestId: p.requestId, errorReason: "BlockedByClient" }, sessionId);
          for (const g of new Set(hits.map((h) => h.onBlocked))) {
            try {
              g();
            } catch {
              // the request is stopped either way
            }
          }
          return;
        }
        // Every paused request goes on, also one paused just before the guard ended.
        send("Fetch.continueRequest", { requestId: p.requestId }, sessionId);
        return;
      }
      case "Target.detachedFromTarget":
        if (typeof p.sessionId === "string") forget(p.sessionId);
        return;
      case "Inspector.targetCrashed": {
        const targetId = pages.get(sessionId);
        if (targetId) onCrash?.(crashed(sessionId, targetId));
        return;
      }
      case "Network.requestWillBeSentExtraInfo":
        up += requestBytes(p.headers);
        return;
      case "Network.responseReceived": {
        const e = entry(sessionId, p.requestId);
        if (e && isObject(p.response) && p.response.fromServiceWorker === true) e.fromWorker = true;
        return;
      }
      case "Network.dataReceived": {
        const e = entry(sessionId, p.requestId);
        if (e) e.bytes += bytes(p.encodedDataLength);
        return;
      }
      case "Network.loadingFinished": {
        const e = end(sessionId, p.requestId);
        if (e && !e.fromWorker) down += bytes(p.encodedDataLength);
        return;
      }
      case "Network.loadingFailed": {
        const e = end(sessionId, p.requestId);
        if (e && !e.fromWorker) down += e.bytes;
        return;
      }
      case "Network.webSocketFrameSent":
        up += framePayload(p.response);
        return;
      case "Network.webSocketFrameReceived":
        down += framePayload(p.response);
        return;
    }
  };

  /** The connection closed (or couldn't be made): what it held goes, the guards and the page size stay for the next. */
  const drop = (code: number | null) => {
    socket = null;
    for (const waiter of [...closeWaiters]) waiter();
    for (const held of [
      closeWaiters,
      fetchStates,
      pages,
      topLevel,
      types,
      workers,
      framed,
      answers,
      acks,
      opening,
      newTabs,
    ])
      held.clear();
    sessions.clear();
    sessions.set("", new Map());
    settle();
    if (closed) return;
    lost = { code };
    if (connectedAt > 0 && Date.now() - connectedAt > RECONNECT_MAX_MS) retryMs = RECONNECT_MS;
    retryTimer = setTimeout(connect, live().length > 0 ? GUARD_RECONNECT_MS : retryMs);
    (retryTimer as { unref?: () => void }).unref?.();
    retryMs = Math.min(retryMs * 2, RECONNECT_MAX_MS);
  };
  /** Connects unless there is a connection already (or one being made). */
  function connect() {
    if (closed || socket) return;
    clearTimeout(retryTimer);
    nextId = 1;
    first = 0;
    discovered = false;
    looked = false;
    attaching = 0;
    connectedAt = 0;
    attached = new Promise<void>((resolve) => {
      settle = resolve;
    });
    try {
      const s = open(wsUrl);
      socket = s;
      s.onopen = () => {
        if (socket !== s) return;
        connectedAt = Date.now();
        first = send("Target.setDiscoverTargets", DISCOVER);
      };
      s.onmessage = (event) => {
        if (socket === s) onMessage(event.data);
      };
      s.onerror = () => {
        if (socket === s) settle();
      };
      s.onclose = (event?: { code?: unknown }) => {
        if (socket === s) drop(typeof event?.code === "number" ? event.code : null);
      };
    } catch {
      drop(null);
    }
  }
  connect();

  return {
    attached,
    take() {
      const out = { up, down };
      up = 0;
      down = 0;
      return out;
    },
    quit() {
      connect();
      if (isAttached()) send("Browser.close", {});
      else void attached.then(() => send("Browser.close", {}));
    },
    ease() {
      send("Memory.simulatePressureNotification", { level: "critical" });
    },
    guard(values, ms, onBlocked, readyMs = GUARD_READY_MS) {
      const kept = [...new Set(values.filter((v) => v.length >= 4))];
      // Too short to tell apart from ordinary addresses: nothing to guard (redaction leaves them too).
      if (kept.length === 0 || ms <= 0) {
        return { ready: Promise.resolve(true), failure: () => null, release: () => {} };
      }
      const entry: Guard = { values: kept, until: Date.now() + ms, onBlocked };
      guards = [...live(), entry];
      fetchOn = true;
      // Every session now, those already paused included: one that attached since, or failed, is waited for too.
      let failure: GuardFailure | null = null;
      const ready = fetchReady(readyMs, () => guards.includes(entry)).then((failed) => {
        failure = failed;
        return failed === null;
      });
      schedule();
      return {
        ready,
        failure: () => failure,
        release: () => {
          if (!guards.includes(entry)) return;
          guards = guards.filter((g) => g !== entry);
          schedule();
        },
      };
    },
    emulate(commands) {
      emulation = commands;
      for (const id of pages.keys())
        for (const c of ownUserAgent(commands ?? CLEAR_EMULATION)) send(c.method, c.params, id);
    },
    fullScreen(on) {
      if (on === full) return;
      full = on;
      setFullScreen([...pages.values()]);
    },
    async eachFrame(expression, ms = FRAME_CALL_MS) {
      const found: { at: FrameWorld; value: unknown }[] = [];
      await Promise.all(
        [...framed].map(async (sessionId) => {
          const tree = await ask("Page.getFrameTree", {}, sessionId, ms);
          for (const frameId of frameIds(tree?.frameTree)) {
            const world = await ask("Page.createIsolatedWorld", { frameId, worldName: FRAME_WORLD }, sessionId, ms);
            if (typeof world?.executionContextId !== "number") continue;
            const at = { sessionId, contextId: world.executionContextId };
            const value = await evaluate(at, expression, ms);
            if (value !== null) found.push({ at, value });
          }
        }),
      );
      return found;
    },
    inFrame(at, expression, ms = FRAME_CALL_MS) {
      return evaluate(at, expression, ms);
    },
    close() {
      closed = true;
      disarm();
      clearTimeout(retryTimer);
      try {
        socket?.close();
      } catch {
        // already closed
      }
    },
  };
}
