import {
  type AppPresence,
  createVitals,
  STARTUP_WINDOW_MS,
  type StartupPhases,
  sampleVital,
} from "@agenteschat/client/lib/vitals";
import { AppState, Platform } from "react-native";

/**
 * How fast this app runs where people use it (`@agenteschat/client/lib/vitals`): the cold start to the splash leaving
 * and to the first rows, how late the JavaScript thread ran, the heap, the reads after each return to the app, the
 * socket's reconnects, and once the launch phase by phase (`StartupPhases`).
 */

type RnPerformance = {
  now(): number;
  // React Native's own (`ReactNativeStartupTiming`): the native start and the bundle's first run, on `now()`'s clock.
  rnStartupTiming?: { startTime?: number | null; executeJavaScriptBundleEntryPointStart?: number | null };
  memory?: { usedJSHeapSize?: number | null };
};
const perf = globalThis.performance as unknown as RnPerformance;

/**
 * Measuring builds only (a Release build made with `EXPO_PUBLIC_PERF_LOG=1`, never a store build): each launch mark
 * also goes to the device's log as one line, `[perf] <mark> <ms>`, so a run on a simulator or a phone can be timed from
 * its log without a server. Off, nothing is logged.
 */
const PERF_LOG = process.env.EXPO_PUBLIC_PERF_LOG === "1";

/** The app's start: the native one when React Native knows it, else this module's first run (early in the bundle). */
const loadedAt = perf.now();
/** Launched in the background (a push, the system starting it ahead): nobody waited through this start. */
const warm = AppState.currentState === "background";

function nativeTiming(): RnPerformance["rnStartupTiming"] {
  try {
    return perf.rnStartupTiming;
  } catch {
    return undefined;
  }
}

function startedAt(): number {
  const native = nativeTiming()?.startTime;
  return typeof native === "number" && native > 0 && native <= loadedAt ? native : loadedAt;
}

/** Milliseconds from the start to `now`, on the clock the reports use. */
const sinceStart = (now = perf.now()) => Math.round(now - startedAt());

/** Milliseconds since the app's start, on the launch marks' clock (the measuring builds' frame watch, `perf-watch`). */
export const msSinceStart = (): number => sinceStart();

/** The bundle's first run: React Native's when it says, else this module's (a moment later). */
function bundleStart(): number {
  const at = nativeTiming()?.executeJavaScriptBundleEntryPointStart;
  return typeof at === "number" && at >= startedAt() && at <= loadedAt ? sinceStart(at) : sinceStart(loadedAt);
}

/** The launch's marks, each the first time it happens (ms since the start). */
const marks: { firstFrame?: number; ready?: number; launched?: number; firstRows?: number } = {};

/** The home's saved copy at launch (`snapshotStats`) and the requests of the launch's first seconds. */
export interface StoreCounts {
  snapshot: { hit: boolean; bytes: number; parseMs: number };
  requests: number;
}

let storeCounts: (() => StoreCounts) | null = null;

/**
 * Where the launch's report reads the store's and the API's counts: handed over by the app's root, so this module (one
 * of the first to load) brings neither the storage nor the network stack with it.
 */
export function countStartupFrom(read: () => StoreCounts): void {
  storeCounts = read;
}

/** Those counts as the report says them; left out when they can't be read (a measure never breaks the app). */
function storeFields(): Pick<StartupPhases, "snapshotHit" | "snapshotBytes" | "snapshotParseMs" | "requestsFirst5s"> {
  try {
    const counts = storeCounts?.();
    if (!counts) return {};
    return {
      snapshotHit: counts.snapshot.hit,
      snapshotBytes: counts.snapshot.bytes,
      snapshotParseMs: Math.round(counts.snapshot.parseMs),
      requestsFirst5s: counts.requests,
    };
  } catch {
    return {};
  }
}

/** The launch phase by phase, as the first report sends it. */
function startupPhases(): StartupPhases {
  return {
    bundleStartMs: bundleStart(),
    ...(marks.firstFrame !== undefined ? { firstFrameMs: marks.firstFrame } : {}),
    ...(marks.ready !== undefined ? { readyMs: marks.ready } : {}),
    ...(marks.launched !== undefined ? { launchedMs: marks.launched } : {}),
    ...(marks.firstRows !== undefined ? { firstRowsMs: marks.firstRows } : {}),
    ...storeFields(),
    warm,
  };
}

const log = (line: string) => {
  if (PERF_LOG) console.log(`[perf] ${line}`);
};

/**
 * The `startup` line, once the first rows are in: written when the launch's window (`STARTUP_WINDOW_MS`) is over, so
 * its request count is the whole window's, as the report's.
 */
let startupLogged = false;
function logStartup() {
  if (!PERF_LOG || startupLogged) return;
  startupLogged = true;
  const write = () => log(`startup ${JSON.stringify(startupPhases())}`);
  const wait = STARTUP_WINDOW_MS - (perf.now() - startedAt());
  if (wait > 0) setTimeout(write, wait);
  else write();
}

/** The notification shade and the app switcher (`inactive`) are no return: only the background is. */
const presenceOf = (state: string | null | undefined): AppPresence =>
  state === "active" ? "front" : state === "background" ? "away" : "between";

const vitals = createVitals({
  platform: Platform.OS === "ios" ? "ios" : "android",
  now: () => perf.now(),
  startedAt,
  heapBytes: () => perf.memory?.usedJSHeapSize,
  presence: () => presenceOf(AppState.currentState),
  onPresence: (listener) => {
    const sub = AppState.addEventListener("change", (state) => listener(presenceOf(state)));
    return () => sub.remove();
  },
  startup: startupPhases,
});

/** The launch splash's first frame is up: the native launch image hands over to it. */
export function markFirstFrame(): void {
  marks.firstFrame ??= sinceStart();
}

/** The session and the workspace are known: the splash may leave. */
export function markReady(): void {
  marks.ready ??= sinceStart();
}

/** The splash began to leave: the app is in view. The cold start (`coldStartMs`) ends here, its exit left out. */
export const markInView = (): void => vitals.markInView();

/** The launch splash left: the app is in use (`launchedMs`; the cold start, when nothing marked the view before). */
export function markLaunchedAt(): void {
  if (marks.launched !== undefined) return;
  marks.launched = sinceStart();
  vitals.markLaunchedAt();
  log(`launched ${marks.launched}`);
}

/** The first list with rows is on screen. */
export function markFirstRows(): void {
  if (marks.firstRows !== undefined) return;
  marks.firstRows = sinceStart();
  vitals.markFirstRows();
  log(`firstRows ${marks.firstRows}`);
  logStartup();
}

/** The realtime socket came back. */
export const countReconnect = vitals.countReconnect;
/** Starts measuring for this place's API and cache; returns the stop. */
export const startPerfReports = vitals.start;

/** When the conversation on its way began to open (its screen's first render); null once it showed. */
let chatOpenAt: number | null = null;

/** A conversation's screen rendered for the first time: its opening is timed from here (`chatOpenMs`). */
export function startChatOpen(): void {
  chatOpenAt = perf.now();
}

/** The conversation's messages are in view: its opening goes to the speed report, once. */
export function chatOpenShown(): void {
  if (chatOpenAt === null) return;
  sampleVital("chatOpenMs", perf.now() - chatOpenAt);
  chatOpenAt = null;
}
