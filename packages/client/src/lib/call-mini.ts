/**
 * The call's small window over the pages (web and desktop): where it sits, how big it is and how many faces it shows.
 * It is dragged anywhere and, let go, pulls to the nearer side like a magnet (and into a corner when near the top or
 * the bottom); it is resized from its inner corner and shows more faces as it grows.
 */

export interface MiniBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface MiniView {
  width: number;
  height: number;
}

/** Room kept between the window and the page's edges. */
export const MINI_MARGIN = 16;
/** This close to the top or the bottom, a dropped window goes into the corner. */
export const MINI_SNAP = 64;
export const MINI_MIN = { w: 240, h: 180 } as const;
export const MINI_DEFAULT = { w: 300, h: 220 } as const;
/** A face's least room in the window: under it, fewer faces show. */
const TILE_MIN = { w: 160, h: 100 } as const;
/** Inside the window: its padding, the gap between faces and over the bar, and the bar's height (a small control's). */
export const MINI_PAD = 12;
export const MINI_GAP = 8;
const MINI_BAR = 32;
/** The window's bar under the faces (its controls) and its padding. */
export const MINI_CHROME = { w: MINI_PAD * 2, h: MINI_PAD * 2 + MINI_GAP + MINI_BAR } as const;
const CHROME = MINI_CHROME;

/** The largest the window grows: most of the page, never past it. */
export function miniMax(view: MiniView): { w: number; h: number } {
  return {
    w: Math.max(MINI_MIN.w, Math.min(view.width - 2 * MINI_MARGIN, Math.round(view.width * 0.6))),
    h: Math.max(MINI_MIN.h, Math.min(view.height - 2 * MINI_MARGIN, Math.round(view.height * 0.7))),
  };
}

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi));

/** The window kept whole inside the page: its size within its limits, its place within the margins. */
export function clampMini(box: MiniBox, view: MiniView): MiniBox {
  const max = miniMax(view);
  const w = clamp(box.w, MINI_MIN.w, max.w);
  const h = clamp(box.h, MINI_MIN.h, max.h);
  return {
    w,
    h,
    x: clamp(box.x, MINI_MARGIN, view.width - w - MINI_MARGIN),
    y: clamp(box.y, MINI_MARGIN, view.height - h - MINI_MARGIN),
  };
}

/** Where it starts: the bottom right corner, at its default size. */
export function miniStart(view: MiniView, size: { w: number; h: number } = MINI_DEFAULT): MiniBox {
  return clampMini({ ...size, x: view.width - size.w - MINI_MARGIN, y: view.height - size.h - MINI_MARGIN }, view);
}

/**
 * Let go: the window pulls to the nearer side (its middle's side of the page), and into the top or bottom corner when
 * dropped near that edge; elsewhere it keeps its height on that side.
 */
export function snapMini(box: MiniBox, view: MiniView): MiniBox {
  const kept = clampMini(box, view);
  const left = kept.x + kept.w / 2 < view.width / 2;
  const top = MINI_MARGIN;
  const bottom = view.height - kept.h - MINI_MARGIN;
  const y = kept.y - top < MINI_SNAP ? top : bottom - kept.y < MINI_SNAP ? bottom : kept.y;
  return { ...kept, x: left ? MINI_MARGIN : view.width - kept.w - MINI_MARGIN, y };
}

/** The corner a resize starts from: the one facing the page's middle, so the window grows into the page. */
export function miniGrip(box: MiniBox, view: MiniView): { left: boolean; top: boolean } {
  return { left: box.x + box.w / 2 >= view.width / 2, top: box.y + box.h / 2 >= view.height / 2 };
}

/** The window as its grip is dragged by (dx, dy): the far sides stay put, the grip's sides follow the pointer. */
export function resizeMini(start: MiniBox, dx: number, dy: number, view: MiniView): MiniBox {
  const grip = miniGrip(start, view);
  const max = miniMax(view);
  const w = clamp(start.w + (grip.left ? -dx : dx), MINI_MIN.w, max.w);
  const h = clamp(start.h + (grip.top ? -dy : dy), MINI_MIN.h, max.h);
  return clampMini(
    { w, h, x: grip.left ? start.x + start.w - w : start.x, y: grip.top ? start.y + start.h - h : start.y },
    view,
  );
}

/** How many faces a window this big shows, side by side and in rows: at least one. */
export function miniTileCount(size: { w: number; h: number }): { columns: number; count: number } {
  const columns = Math.max(1, Math.floor((size.w - CHROME.w) / TILE_MIN.w));
  const rows = Math.max(1, Math.floor((size.h - CHROME.h) / TILE_MIN.h));
  return { columns, count: columns * rows };
}

/**
 * The floating window as the person sized it (`w`, and `h` for how many rows of faces), its height made to fit: as
 * many 16:9 faces as fit side by side, the rows the asked height comes nearest to (no more than `count` needs, none
 * past `maxH`), the bar under them. No band left empty under the faces, no face squashed.
 */
export function miniFit(w: number, h: number, count: number, maxH: number): { h: number; shown: number } {
  const inner = w - CHROME.w;
  const columns = clamp(Math.floor((inner + MINI_GAP) / (TILE_MIN.w + MINI_GAP)), 1, Math.max(1, count));
  const tileH = ((inner - MINI_GAP * (columns - 1)) / columns) * (9 / 16);
  const height = (rows: number) => Math.round(CHROME.h + rows * tileH + (rows - 1) * MINI_GAP);
  let rows = clamp(
    Math.round((h - CHROME.h + MINI_GAP) / (tileH + MINI_GAP)),
    1,
    Math.max(1, Math.ceil(count / columns)),
  );
  while (rows > 1 && height(rows) > maxH) rows--;
  return { h: height(rows), shown: Math.max(1, Math.min(count, columns * rows)) };
}
