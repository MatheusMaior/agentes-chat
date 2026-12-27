/**
 * The list holds its place where the browser doesn't.
 *
 * Rows off screen are drawn late (`content-visibility: auto`), so one above what the person reads can change height
 * after they scrolled past where it will be. Browsers with scroll anchoring move the list by as much, so nothing on
 * screen shifts. Safari has none: there the list is moved by hand, by what `anchorShift` says.
 */

const centering = new WeakMap<HTMLElement, HTMLElement>();
/** Frames a jump is looked after for: the rows it brings on screen have their heights by then, on a slow computer too. */
const LOOKS = 12;

/**
 * Rows outside the viewport can still have estimated heights. Lay out the list before the jump so
 * Chromium can anchor it, then center again as the frames after it draw the surrounding rows.
 * A smooth scroll across skipped rows can stop at the old position, leaving the choices offscreen.
 * Only glide to a target already overlapping the viewport. A newer jump wins on the same list.
 */
export function centerChatItem(list: HTMLElement, item: HTMLElement, smooth = false) {
  void list.scrollHeight;
  centering.delete(list);
  if (smooth) {
    const view = list.getBoundingClientRect();
    const box = item.getBoundingClientRect();
    if (box.bottom > view.top && box.top < view.bottom) {
      item.scrollIntoView?.({ block: "center", behavior: "smooth" });
      return;
    }
  }
  landChatItem(list, item, "center");
}

/** Takes the list to `item` at once, and keeps it there while the rows around it take their heights. */
export function landChatItem(list: HTMLElement, item: HTMLElement, block: "center" | "start") {
  item.scrollIntoView?.({ block });
  centering.set(list, item);
  // Layout follows the frame callbacks. Wait for a task after the frame, as the card can grow then. The rows above can
  // take their heights frames later still, and the browser lets go of the place when the list itself is resized in that
  // frame (the bar that led here leaves): look a while longer, and go back only for a list that changed. A person who
  // moves it meanwhile keeps it where they take it.
  const over = new AbortController();
  for (const gesture of ["wheel", "touchstart", "pointerdown", "keydown"])
    list.addEventListener(gesture, () => over.abort(), { passive: true, signal: over.signal });
  let size = "";
  const look = (left: number) =>
    requestAnimationFrame(() =>
      setTimeout(() => {
        if (centering.get(list) !== item) return over.abort();
        if (!left || over.signal.aborted || !list.contains(item)) {
          over.abort();
          return void centering.delete(list);
        }
        const now = `${list.scrollHeight} ${list.clientHeight}`;
        if (now !== size) item.scrollIntoView?.({ block });
        size = now;
        look(left - 1);
      }, 0),
    );
  look(LOOKS);
}

/** A row whose height changed: its top now, in the list's content (0 = the content's top), and its height before and now. */
export interface RowResize {
  top: number;
  before: number;
  after: number;
}

/**
 * How far to scroll so what is on screen stays where it was: the growth of every row that ended above the list's
 * top edge before it changed. A row crossing that edge, or below it, is what the person looks at: it grows in place.
 * `rows` in any order, each `top` as laid out after all of them changed.
 */
export function anchorShift(rows: readonly RowResize[], scrollTop: number): number {
  let shift = 0;
  for (const row of [...rows].sort((a, b) => a.top - b.top)) {
    // Where it ended before any of this: its top now, less what the rows above it grew by.
    const endedAt = row.top - shift + row.before;
    if (endedAt <= scrollTop) shift += row.after - row.before;
  }
  return shift;
}

/** The browser keeps the list's place itself (scroll anchoring). */
export const anchorsScroll = () =>
  typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("overflow-anchor", "auto");

const newest = new WeakMap<HTMLElement, Element[]>();

/**
 * The newest three messages keep their real heights even before scrolling to them (layout.css).
 * Counting from the end in CSS made a single append invalidate every older row. Walk back only
 * to the third message, skipping dividers and other controls, and write only the changed edges.
 */
export function markNewest(list: HTMLElement) {
  const next: Element[] = [];
  for (let row = list.lastElementChild; row && next.length < 3; row = row.previousElementSibling) {
    if (row.classList.contains("ac-msg")) next.push(row);
  }
  const before = newest.get(list) ?? [];
  for (const row of before) if (!next.includes(row)) row.removeAttribute("data-newest");
  for (const row of next) if (!before.includes(row)) row.setAttribute("data-newest", "");
  newest.set(list, next);
}

/**
 * Scroll anchoring keeps the first row on screen where it is. A row the browser never drew stands at its placeholder's
 * height (layout.css) and, once drawn, grows down from its top: as the anchor, it pushes what the person reads down by
 * as much. A list moved by hand brings such rows on screen: an older page landing at its very top, where Chromium
 * doesn't anchor. Marks each row once drawn (`data-sized`), and the list (`data-anchor-drawn`) never anchors on a row
 * skipped and not drawn since; a browser that never says which rows it drew, on any row. Returns the cleanup.
 */
export function markDrawn(list: HTMLElement) {
  if (typeof ContentVisibilityAutoStateChangeEvent === "undefined") return undefined;
  const drawn = (e: Event) => {
    if ((e as ContentVisibilityAutoStateChangeEvent).skipped) return;
    const row = e.target as HTMLElement;
    // A row can cross the viewport many times. Rewriting the same attribute still invalidates styles in WebKit.
    if (row.dataset.sized === undefined) row.dataset.sized = "";
  };
  list.dataset.anchorDrawn = "";
  // Captured: the event doesn't bubble.
  list.addEventListener("contentvisibilityautostatechange", drawn, true);
  return () => list.removeEventListener("contentvisibilityautostatechange", drawn, true);
}

/**
 * Whether the browser has a row on screen to keep the list's place by: one it may anchor to (`overflow-anchor`,
 * layout.css). Rows that just came on screen aren't marked drawn yet (`markDrawn`): rows landing above them then push
 * what is read down, the browser holding nothing. Read after the landing's layout.
 */
export function anchorOnScreen(list: HTMLElement) {
  const box = list.getBoundingClientRect();
  for (const row of list.children) {
    const r = row.getBoundingClientRect();
    if (r.bottom <= box.top) continue;
    if (r.top >= box.bottom) break;
    if (getComputedStyle(row).overflowAnchor !== "none") return true;
  }
  return false;
}

/** Where `row` stands in `list`'s content (0 = its top): what scrolling never changes, nor a held shift. */
export const topInList = (list: HTMLElement, row: HTMLElement) =>
  row.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop + (movers.get(list)?.held ?? 0);

/** How long after a touch scroll's last scroll event its momentum is taken to be over. */
export const SCROLL_QUIET_MS = 100;

export interface ListMover {
  /** Scrolls the list by `dy` (down when positive), now or once a touch scroll is quiet. */
  by(dy: number): void;
  /** What `by` still holds back: the list reads as scrolled this much further than its `scrollTop`. */
  readonly held: number;
}

interface MoverEnv {
  now(): number;
  later(run: () => void, ms: number): unknown;
  anchorsScroll(): boolean;
}

const browserEnv: MoverEnv = { now: () => performance.now(), later: (run, ms) => setTimeout(run, ms), anchorsScroll };
const movers = new WeakMap<HTMLElement, ListMover>();

/**
 * Moves a list by hand without stopping the person's scroll. On iOS, writing `scrollTop` while a finger drags the
 * list or its momentum runs stops it dead: the list stutters. Meanwhile the shift is held as a `translate` on its rows
 * (`--anchor-held` under `data-anchor-held`, layout.css), which moves what is on screen just as far, and handed to
 * `scrollTop` once no finger is down and no scroll came for `SCROLL_QUIET_MS`. Wheels, trackpads and keys move it at
 * once, and so does every touch where the browser anchors scroll itself. One per list: its touch listeners go on with
 * the first call, so call it as the list mounts.
 */
export function listMover(list: HTMLElement, env: MoverEnv = browserEnv): ListMover {
  const known = movers.get(list);
  if (known) return known;
  // A finger is down, or the scroll it started still runs.
  let touchScroll = false;
  let fingers = false;
  let lastMove = 0;
  let waiting = false;
  let held = 0;
  const paint = () => {
    if (held === 0) {
      delete list.dataset.anchorHeld;
      list.style.removeProperty("--anchor-held");
    } else {
      list.dataset.anchorHeld = "";
      list.style.setProperty("--anchor-held", `${-held}px`);
    }
  };
  const settle = () => {
    waiting = false;
    if (fingers) return;
    const wait = lastMove + SCROLL_QUIET_MS - env.now();
    if (wait > 0) {
      waiting = true;
      env.later(settle, wait);
      return;
    }
    touchScroll = false;
    if (held === 0) return;
    // In one go with the translate, which goes first: scrollTop is clamped to the extent the rows span untranslated.
    const dy = held;
    held = 0;
    paint();
    list.scrollTop += dy;
  };
  const settleSoon = () => {
    if (waiting) return;
    waiting = true;
    env.later(settle, SCROLL_QUIET_MS);
  };
  const lift = (e: Event) => {
    fingers = ((e as TouchEvent).touches?.length ?? 0) > 0;
    lastMove = env.now();
    if (!fingers) settleSoon();
  };
  // With scroll anchoring (Chromium, Firefox) a write doesn't stop a fling, and a translate changing on the rows would
  // suppress the browser's own adjustment in that frame: moved at once there, as ever.
  if (!env.anchorsScroll()) {
    list.addEventListener(
      "touchstart",
      () => {
        fingers = true;
        touchScroll = true;
      },
      { passive: true },
    );
    list.addEventListener("touchend", lift, { passive: true });
    list.addEventListener("touchcancel", lift, { passive: true });
    list.addEventListener(
      "scroll",
      () => {
        if (touchScroll) lastMove = env.now();
      },
      { passive: true },
    );
  }
  const mover: ListMover = {
    by(dy) {
      if (dy === 0) return;
      if (!touchScroll) {
        list.scrollTop += dy;
        return;
      }
      held += dy;
      paint();
    },
    get held() {
      return held;
    },
  };
  movers.set(list, mover);
  return mover;
}
