/**
 * How far past what shows the list draws rows while it opens (pt): the rows it draws first are the ones the person
 * sees. Opening at its end the list keeps one and a half times this above the screen (its reach leans toward where a
 * scroll will go), and every row there was mounted before the conversation could show: a short reach, so the push ends
 * with the messages in view. Once placed and once the push has ended it grows to a screen's height, a step at a time
 * (`reachOf`), and a drag takes it there at once.
 */
export const OPEN_DRAW_DISTANCE = 100;
/** The list's last reach step (`reachOf`): a screen's height. */
export const REACH_LAST = 2;
/** The last step requests the outer rows. Their measurements arrive after that render.
 * One more idle turn releases the opening position without increasing the draw distance. */
export const REACH_SETTLED = REACH_LAST + 1;
/** A step started from `whenIdle` waits at least this long (a few frames), then for an idle moment (ms). */
const IDLE_GAP_MS = 50;
/** How long that idle moment is waited for before the step runs anyway (ms). */
const IDLE_MAX_MS = 500;

/** The list's reach at a step: `OPEN_DRAW_DISTANCE`, then half a screen's height, then a screen's height. */
export const reachOf = (step: number, windowHeight: number) =>
  step <= 0
    ? OPEN_DRAW_DISTANCE
    : step < REACH_LAST
      ? Math.max(OPEN_DRAW_DISTANCE, Math.round(windowHeight / 2))
      : Math.round(windowHeight);

/**
 * Whether the list has a scroll bar yet. Android shows it by itself each time code moves a list, so the one that takes
 * the conversation to where it opens drew it beside a skeleton: none until the reach first grows, once the push has
 * ended or at the first drag.
 */
export const showsBar = (os: string, step: number) => os !== "android" || step > 0;

/** Only the unchanged tail of the opening page needs silent corrections. A drag settles
 * the reach at once, and a send or the jump button starts its own glide immediately. */
export function placingEnd(step: number, first: string | undefined, last: string | undefined, glide: number) {
  return step < REACH_SETTLED && first !== undefined && first === last && glide === 0;
}

/** The room the list will fill. A pinned card or a preview can take some of it, so those measure for themselves. */
export interface ListBox {
  width: number;
  height: number;
}

interface OpeningLayout {
  listUp: boolean;
  size: ListBox | null;
}

/** A plain iPhone push can mount the visible rows with the screen. A jump, preview or pane
 * waits for layout. Android always mounts the list with the screen and measures it itself. */
export function initialListFrame(ios: boolean, fullPush: boolean, windowSize: () => ListBox): OpeningLayout {
  if (!ios) return { listUp: true, size: null };
  const waiting = { listUp: false, size: null };
  return fullPush ? firstListFrame(waiting, windowSize()) : waiting;
}

/**
 * Give the list the first usable viewport from the full-screen window or the screen's layout, so the rows can
 * start measuring without a second trip through native layout. A zero-size pass during navigation is provisional.
 * A missed layout (null) releases the list without a hint. Later resizes belong to the mounted list.
 */
export function firstListFrame(opening: OpeningLayout, size: ListBox | null): OpeningLayout {
  if (opening.listUp || (size && !(size.width > 0 && size.height > 0))) return opening;
  return { listUp: true, size };
}

/**
 * `run` at an idle moment, at least `IDLE_GAP_MS` from now (`requestIdleCallback` where the platform has one, else
 * right after the gap). Returns what cancels it.
 */
export function whenIdle(run: () => void): () => void {
  const idle = globalThis as {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    cancelIdleCallback?: (handle: number) => void;
  };
  let handle: number | undefined;
  const timer = setTimeout(() => {
    if (idle.requestIdleCallback) handle = idle.requestIdleCallback(run, { timeout: IDLE_MAX_MS });
    else run();
  }, IDLE_GAP_MS);
  return () => {
    clearTimeout(timer);
    if (handle !== undefined) idle.cancelIdleCallback?.(handle);
  };
}
