/*
 * The agent's cursor over the picture of its page or its desktop (ADR 0040 §7.2), shared by the web and the phone:
 * its pixel arrow, its timing, and where it lands on a view. Points are shares (0 to 1) of the picture. The functions
 * the phone runs on its UI thread carry the "worklet" directive, a plain string anywhere else.
 */
import { fitFrame } from "./input";
import { type BrowserPointer, parseBrowserPointer } from "./live";

/**
 * The arrow, one character a pixel, drawn one CSS pixel (one point on the phone) a pixel: `X` its edge, `o` its body
 * in the agent's color. Its tip is the top left pixel. 10×17 with its 1 px hard shadow 11×18, the size of the
 * system's own arrow at 1x (macOS's measures 10×17 without its soft shadow), crisp at 2x and 3x.
 */
export const AGENT_ARROW = [
  "X.........",
  "XX........",
  "XoX.......",
  "XooX......",
  "XoooX.....",
  "XooooX....",
  "XoooooX...",
  "XooooooX..",
  "XoooooooX.",
  "XooooooooX",
  "XoooooXXXX",
  "XooXooX...",
  "XoX.XooX..",
  "XX..XooX..",
  ".....XooX.",
  ".....XooX.",
  "......XX..",
] as const;

/**
 * What the arrow shows beside its head while a gesture goes on, drawn as the arrow is (`-` a faint body pixel): a text
 * caret while it types, two chevrons in the way a page scrolls (drawn scrolling down), a spinner while it waits, an
 * arrow on its way to a page, a shield with a tick while an automatic verification solves.
 */
export const CURSOR_MARKS = {
  caret: [
    "XXXXXXX",
    "XoooooX",
    "XXXoXXX",
    "..XoX..",
    "..XoX..",
    "..XoX..",
    "..XoX..",
    "..XoX..",
    "..XoX..",
    "XXXoXXX",
    "XoooooX",
    "XXXXXXX",
  ],
  scroll: [
    ".XX.....XX.",
    "XooX...XooX",
    ".XooX.XooX.",
    "..XooXooX..",
    "...XoooX...",
    ".XX.XXX.XX.",
    "XooX...XooX",
    ".XooX.XooX.",
    "..XooXooX..",
    "...XoooX...",
    "....XXX....",
  ],
  spin: [
    "....XXX....",
    "..XX-ooXX..",
    ".X---ooooX.",
    ".X--XXXooX.",
    "X--X...XooX",
    "X--X...XooX",
    "X--X...X--X",
    ".X--XXX--X.",
    ".X-------X.",
    "..XX---XX..",
    "....XXX....",
  ],
  open: [
    ".....XX.....",
    ".....XoX....",
    ".....XooX...",
    "XXXXXXoooX..",
    "XoooooooooX.",
    "XooooooooooX",
    "XoooooooooX.",
    "XXXXXXoooX..",
    ".....XooX...",
    ".....XoX....",
    ".....XX.....",
  ],
  shield: [
    "XXXXXXXXXXX",
    "XoooooooooX",
    "XoooooooXoX",
    "XooooooXooX",
    "XoXoooXoooX",
    "XooXoXooooX",
    ".XooXooooX.",
    ".XoooooooX.",
    "..XoooooX..",
    "...XoooX...",
    "....XoX....",
    ".....X.....",
  ],
} as const;
export type CursorMarkKind = keyof typeof CURSOR_MARKS;

/** The cells of a pixel grid that draw: `edge` (`X`), `body` (`o`) or a faint body (`-`). */
export const pixelCells = (rows: readonly string[]) =>
  rows.flatMap((row, y) =>
    [...row].flatMap((c, x) => (c === "." ? [] : [{ x, y, kind: c === "X" ? "edge" : c === "o" ? "body" : "faint" }])),
  ) as { x: number; y: number; kind: "edge" | "body" | "faint" }[];

/** The words the bubble says for a gesture under way, under `browser.cursor` in every language. */
export type CursorWords = "click" | "double" | "type" | "scroll" | "drag" | "wait" | "open" | "solve";

/**
 * How the cursor looks for one gesture (`act`): rings a press leaves (two for a double click), the arrow held down
 * while it drags, the mark beside its head turned `turn` degrees (a scroll's way), and the words in its bubble; null
 * words show the agent's name, as a plain move and a cursor at rest do. Only the gesture's kind ever reaches the
 * bubble, never what the page says or what is typed.
 */
export interface CursorLook {
  presses: 0 | 1 | 2;
  held: boolean;
  mark: CursorMarkKind | null;
  turn: 0 | 90 | 180 | 270;
  words: CursorWords | null;
}

const LOOKS: Record<BrowserPointer["act"], CursorLook> = {
  move: { presses: 0, held: false, mark: null, turn: 0, words: null },
  click: { presses: 1, held: false, mark: null, turn: 0, words: "click" },
  double: { presses: 2, held: false, mark: null, turn: 0, words: "double" },
  type: { presses: 0, held: false, mark: "caret", turn: 0, words: "type" },
  "scroll-down": { presses: 0, held: false, mark: "scroll", turn: 0, words: "scroll" },
  "scroll-left": { presses: 0, held: false, mark: "scroll", turn: 90, words: "scroll" },
  "scroll-up": { presses: 0, held: false, mark: "scroll", turn: 180, words: "scroll" },
  "scroll-right": { presses: 0, held: false, mark: "scroll", turn: 270, words: "scroll" },
  drag: { presses: 0, held: true, mark: null, turn: 0, words: "drag" },
  wait: { presses: 0, held: false, mark: "spin", turn: 0, words: "wait" },
  open: { presses: 0, held: false, mark: "open", turn: 0, words: "open" },
  solve: { presses: 0, held: false, mark: "shield", turn: 0, words: "solve" },
};

export const cursorLook = (act: BrowserPointer["act"]): CursorLook => LOOKS[act];

/**
 * Whether the cursor shows an automatic verification solving (`solve`'s look, never dimmed): since `since`
 * (`captchaSolvingSince`), on the widget the computer pointed it at, or where it rested before (an older computer
 * points nowhere). A gesture after that start is the agent at work again.
 */
export const cursorSolves = (p: Pick<CountedPointer, "act" | "at">, since: number | null) =>
  since !== null && (p.act === "solve" || p.at <= since);

/** After this long with no gesture the cursor rests where it was, dimmed; the next one brings it back to full strength. */
export const CURSOR_IDLE_MS = 4000;
/** The resting cursor's opacity: seen over the page, quiet enough to read through (web: `.brw-cur.is-idle`). */
export const CURSOR_REST_OPACITY = 0.45;
/**
 * Points from the tip to the far side of the widest bubble (its offset, its face, its words up to their 110 and its
 * padding): with less room than this to the box's right the bubble opens to the arrow's left.
 */
export const CURSOR_TAG_WIDE = 152;
/** Points from the tip to the bottom of the bubble hung below the arrow (its offset, height and shadow). */
export const CURSOR_TAG_BELOW = 38;

/** Whether the bubble opens to the arrow's left: the tip at `tipX` leaves it no room before the box's right edge. */
export const cursorTagFlips = (tipX: number, boxWidth: number) => boxWidth > 0 && tipX > boxWidth - CURSOR_TAG_WIDE;

/** Whether the bubble opens above the arrow: the tip `tipY` points down a box `boxHeight` tall leaves no room below. */
export const cursorTagLifts = (tipY: number, boxHeight: number) => boxHeight > 0 && tipY > boxHeight - CURSOR_TAG_BELOW;

export type CursorSpot = { x: number; y: number };

/**
 * A pointer and how many gestures came before it: `n` changes with every one, also two clicks on one point. `at` is
 * when it came (ms), so a view that shows it later can tell a gesture long over from one under way; 0 for the last
 * one the server sent again as the view opened.
 */
export type CountedPointer = Omit<BrowserPointer, "replay"> & { n: number; at: number };

const samePoint = (a: Omit<BrowserPointer, "replay">, b: BrowserPointer) =>
  a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height && a.act === b.act;

export function nextPointer(was: CountedPointer | null, to: BrowserPointer, at = Date.now()): CountedPointer {
  const { replay, ...point } = to;
  // Sent again to every view as one opens: those already showing it keep it as it is.
  if (replay && was && samePoint(was, to)) return was;
  return { ...point, n: (was?.n ?? 0) + 1, at: replay ? 0 : at };
}

/** A gesture over by `now`: shown later (a view opened, control handed back) it is placed at rest, never replayed. */
export const pointerAtRest = (p: CountedPointer, now: number) => now - p.at > CURSOR_IDLE_MS;

/**
 * The pointer in a desktop's `agent.desktop.pointer` user event (ADR 0062), for that agent only, and for the right
 * hand on the seat the view shows (`shared`: its shared one, ADR 0175), as a person may have both open.
 */
export function desktopPointerOf(
  event: { type: string; agentId?: unknown; shared?: unknown; pointer?: unknown },
  agentId: string,
  shared = false,
): BrowserPointer | null {
  if (event.type !== "agent.desktop.pointer" || event.agentId !== agentId) return null;
  if ((event.shared === true) !== shared) return null;
  return parseBrowserPointer(event.pointer);
}

/** How long the cursor takes to cross `dist` (a share of the picture's width): 0.28 s to 0.64 s. */
export const glideMs = (dist: number) => Math.min(640, 280 + dist * 620);

/**
 * Where the cursor is `t` (0 to 1) of the way from `from` to `to`, both as shares of the picture: eased, on a
 * slight arc. `ratio` is the picture's height over its width, so the arc bends the same on any shape.
 */
export function glidePoint(from: CursorSpot, to: CursorSpot, t: number, ratio: number): CursorSpot {
  "worklet";
  const e = t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
  const dx = to.x - from.x;
  const dy = (to.y - from.y) * ratio;
  const dist = Math.hypot(dx, dy) || 1;
  const arc = Math.sin(Math.PI * e) * dist * 0.14 * (dx >= 0 ? 1 : -1);
  return {
    x: from.x + dx * e - (dy / dist) * arc,
    y: from.y + (to.y - from.y) * e + ((dx / dist) * arc) / ratio,
  };
}

/** Its first gesture comes in from a little off the point, not from a corner it never was in. */
export const glideStart = (at: CursorSpot | null, to: CursorSpot): CursorSpot =>
  at ?? { x: Math.min(1, to.x + 0.1), y: Math.min(1, to.y + 0.14) };

/** Where the pointer is, as a share of the screen it was said on. */
export const pointerShare = (p: BrowserPointer): CursorSpot => ({ x: p.x / p.width, y: p.y / p.height });

/**
 * How a view shows the picture: `width`×`height` in the picture's units, `x`,`y` the picture point at the view's top
 * left, `s` points per unit. A desktop under a pinch and pan is its camera; a letterboxed page is drawn at scale 1.
 */
export interface PointerView {
  s: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A share of the picture → a point on the view, where the picture draws it. */
export function pointerInView(share: CursorSpot, view: PointerView): CursorSpot {
  "worklet";
  return { x: (share.x * view.width - view.x) * view.s, y: (share.y * view.height - view.y) * view.s };
}

/** A page picture drawn `contain` in `box`: its drawn size, offset by the letterbox bands. */
export function frameView(
  box: { width: number; height: number },
  meta: { deviceWidth: number; deviceHeight: number },
): PointerView {
  const drawn = fitFrame(box, meta);
  return { s: 1, x: -drawn.left, y: -drawn.top, width: drawn.width, height: drawn.height };
}
