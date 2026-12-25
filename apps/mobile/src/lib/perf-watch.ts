import { Platform, Settings } from "react-native";
import { makeMutable, type SharedValue } from "react-native-reanimated";
import { scheduleOnRN, scheduleOnUI } from "react-native-worklets";
import { openChatRow } from "@/features/chats/push";
import { stage } from "@/features/preview/stage";
import { barHref } from "@/features/tabs/bar";
import { hasLaunched } from "@/lib/after-launch";
import { msSinceStart } from "@/lib/perf";
import { type FrameStats, frameStats, logPerf, PERF_BENCH } from "@/lib/perf-bench";
import { TOUR, type TourStep } from "@/lib/perf-tour";
import { router } from "@/ui/navigation";

/**
 * Measuring builds only (`PERF_BENCH`): how both threads keep up. The JavaScript thread's frames show when it was too
 * busy to answer (a gap between two of its animation frames is time nothing else could run there: a press, a list's
 * next rows); the UI thread's show what the person sees stutter (a push, a scroll, a commit too large for one frame).
 * At launch, the JS thread's gaps over its first seconds (`jsBlocks`). With `-perfTour <conversation id>` as a launch
 * argument, once the launch is over, a scripted walk through the app (open that conversation, back, each place, the
 * conversation again: `TOUR`), each step logged with both threads' frames and when the JS thread was free again.
 * Nothing here runs outside a measuring build.
 */

type Now = { now(): number };
const now = () => (globalThis.performance as unknown as Now).now();

/** A JS frame gap longer than this counts as the thread being blocked (three frames at 60 Hz). */
const BLOCK_MS = 50;
/** The launch's watch: from the bundle's start until this long after it. */
const LAUNCH_WATCH_MS = 15000;

/** The JS thread's frame intervals while a watch runs, and its gaps over `BLOCK_MS` as [start, length] from `from`. */
interface JsWatch {
  intervals: number[];
  blocks: [number, number][];
  stop(): void;
}

function watchJs(from: number): JsWatch {
  const watch: JsWatch = { intervals: [], blocks: [], stop: () => {} };
  let last = 0;
  let on = true;
  const step = (time: number) => {
    if (!on) return;
    if (last) {
      const gap = time - last;
      watch.intervals.push(gap);
      if (gap > BLOCK_MS) watch.blocks.push([Math.round(last - from), Math.round(gap)]);
    }
    last = time;
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
  watch.stop = () => {
    on = false;
  };
  return watch;
}

/** The UI thread's frame intervals: sampled there by its own animation frames while `uiOn` is set (made on first use). */
let uiOn: SharedValue<boolean> | null = null;
let uiDone: ((intervals: number[]) => void) | null = null;

/** Called from the UI thread with what it sampled (a function of this thread's, as `scheduleOnRN` needs). */
function uiReport(intervals: number[]) {
  const done = uiDone;
  uiDone = null;
  done?.(intervals);
}

function uiSample(on: SharedValue<boolean>) {
  "worklet";
  const intervals: number[] = [];
  let last = 0;
  const step = (time: number) => {
    if (last > 0) intervals.push(time - last);
    last = time;
    if (on.value) globalThis.requestAnimationFrame(step);
    else scheduleOnRN(uiReport, intervals);
  };
  // The UI runtime's own frame callback (`globalThis`, so it is never taken for this thread's).
  globalThis.requestAnimationFrame(step);
}

/** Starts sampling the UI thread's frames; the returned function stops and hands them over. */
function watchUi(): () => Promise<number[]> {
  uiOn ??= makeMutable(false);
  const on = uiOn;
  on.set(true);
  scheduleOnUI(uiSample, on);
  return () =>
    new Promise((resolve) => {
      // A UI thread that never answers still lets the walk go on.
      const fallback = setTimeout(() => uiReport([]), 2000);
      uiDone = (intervals) => {
        clearTimeout(fallback);
        resolve(intervals);
      };
      on.set(false);
    });
}

/** The few numbers of a run of frames that tell whether it stuttered. */
function brief(stats: FrameStats) {
  return { frames: stats.frames, p95: stats.p95Ms, max: stats.maxMs, over25: stats.over25, over50: stats.over50 };
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// ── The launch's JS gaps ──
let launchWatchDone = false;
if (PERF_BENCH) {
  const from = now();
  const startedAt = msSinceStart();
  const watch = watchJs(from);
  setTimeout(() => {
    watch.stop();
    const blocked = watch.blocks.reduce((sum, [, ms]) => sum + ms, 0);
    // Gaps as [ms since the app's start, length], on the launch marks' clock (`firstRows`, `launched`).
    logPerf("jsBlocks", {
      blockedMs: blocked,
      longestMs: Math.max(0, ...watch.blocks.map(([, ms]) => ms)),
      blocks: watch.blocks.filter(([, ms]) => ms >= 100).map(([at, ms]) => [at + startedAt, ms]),
    });
    launchWatchDone = true;
  }, LAUNCH_WATCH_MS);
}

// ── The walk ──
interface Step {
  name: string;
  go(): void;
  /** How long its frames are watched after `go` (ms). */
  watchMs: number;
}

/** The pause between steps, so one's tail never lands in the next. */
const STEP_GAP_MS = 1500;

async function runStep(step: Step) {
  const from = now();
  const js = watchJs(from);
  const stopUi = watchUi();
  step.go();
  await wait(step.watchMs);
  js.stop();
  const ui = await stopUi();
  // When the JS thread was free again: the end of its last gap over `BLOCK_MS` after the step began.
  const lastBlock = js.blocks[js.blocks.length - 1];
  logPerf(`tour.${step.name}`, {
    busyUntilMs: lastBlock ? lastBlock[0] + lastBlock[1] : 0,
    jsBlockedMs: js.blocks.reduce((sum, [, ms]) => sum + ms, 0),
    js: brief(frameStats(js.intervals)),
    ui: brief(frameStats(ui)),
  });
}

/** How long each kind of step's frames are watched (ms). */
const WATCH_MS: Record<TourStep["go"], number> = { chat: 2000, back: 1200, tab: 1200 };

async function runTour(conversation: string) {
  const go = (step: TourStep) => {
    if (step.go === "chat") {
      openChatRow(conversation, () => router.push(`/chat/${conversation}` as never));
    } else if (step.go === "back") router.back();
    // By the bar's own door; where the system's bar stands (a wide window), by the place's path.
    else if (stage.place) stage.place(step.place);
    else router.navigate(barHref(step.place) as never);
  };
  const steps = TOUR.map((step): Step => ({ name: step.name, go: () => go(step), watchMs: WATCH_MS[step.go] }));
  for (const step of steps) {
    try {
      await runStep(step);
    } catch (error) {
      logPerf(`tour.${step.name}`, { failed: String(error) });
    }
    await wait(STEP_GAP_MS);
  }
  logPerf("tour.done", steps.length);
}

if (PERF_BENCH && Platform.OS === "ios") {
  let conversation: unknown = null;
  try {
    conversation = Settings.get("perfTour");
  } catch {
    conversation = null;
  }
  if (typeof conversation === "string" && /^[\w-]+$/.test(conversation)) {
    const id = conversation;
    // After the launch (and its watch) is over, and a moment for the home to settle.
    const begin = () => {
      if (hasLaunched() && launchWatchDone) setTimeout(() => void runTour(id), 2000);
      else setTimeout(begin, 500);
    };
    begin();
  }
}
