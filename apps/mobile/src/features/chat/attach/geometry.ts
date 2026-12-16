/**
 * Where the attachment panel sits, in window points (pure: no React Native, so it is tested). The panel is one
 * surface with three frames: the circle of the composer's "+" it grows out of, the menu beside it, and the sheet of
 * photos or the camera the menu grows into. The functions marked `worklet` also run on the UI thread, each frame.
 */

/** A rectangle in window points. */
export interface Frame {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const PANEL = {
  /** From the screen's edges. */
  edge: 12,
  /** The panel's left edge this far left of the "+": the menu's icons line up under its glyph. */
  lead: 4,
  /** The widest the sheet gets (a conversation on an iPad): four columns of photos. */
  maxWidth: 480,
  menuWidth: 264,
  /** A menu row: an icon and its label, more than a finger's height. */
  row: 52,
  /** Above the first row and under the last. */
  menuPad: 8,
  menuRadius: 28,
  /** The menu's middle this far under the "+"'s: it reads as coming out of it, not hanging over it. */
  centerOffset: 7,
  /** The sheet takes at least this share of the screen's height. */
  sheetShare: 0.66,
  /** Its corners never tighter than this (a screen with square corners). */
  sheetMinRadius: 28,
  /** The round controls over the sheet (back, ⋯, the camera's options), and the pill's height. */
  control: 48,
  /** The shutter. */
  shutter: 72,
} as const;

/** The photo grid: square cells, a hairline of the panel between them. */
export const GRID = {
  /** The panel showing between two cells. */
  between: 2,
  /** The narrowest a cell gets before a column goes. */
  minCell: 110,
  minColumns: 3,
} as const;

export interface PanelFrames {
  circle: Frame;
  menu: Frame;
  sheet: Frame;
  radius: { circle: number; menu: number; sheet: number };
}

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi));

export const menuHeight = (rows: number) => rows * PANEL.row + PANEL.menuPad * 2;

/**
 * The panel's three frames, from the "+" as measured on the screen. The menu is centred on the "+" (a little under
 * it) and kept on the screen; the sheet keeps the menu's left edge, runs to `edge` above the screen's bottom (over the
 * keyboard, which stays up under it) and is at least `sheetShare` of the screen tall. Its corners follow the screen's
 * own, `edge` in from them.
 */
export function panelFrames({
  screen,
  insets,
  plus,
  rows,
  displayRadius,
}: {
  screen: { w: number; h: number };
  insets: { top: number; bottom: number };
  plus: Frame;
  rows: number;
  displayRadius: number;
}): PanelFrames {
  const e = PANEL.edge;
  const top = insets.top + e;
  const floor = screen.h - Math.max(e, insets.bottom);
  const menuW = Math.min(PANEL.menuWidth, screen.w - e * 2);
  const menuH = Math.min(menuHeight(rows), floor - top);
  const menu: Frame = {
    x: clamp(plus.x - PANEL.lead, e, screen.w - e - menuW),
    y: clamp(plus.y + plus.h / 2 + PANEL.centerOffset - menuH / 2, top, floor - menuH),
    w: menuW,
    h: menuH,
  };
  const sheetW = Math.min(PANEL.maxWidth, screen.w - e * 2);
  const bottom = screen.h - e;
  const sheetY = Math.max(top, Math.min(menu.y, bottom - screen.h * PANEL.sheetShare));
  const sheet: Frame = {
    x: clamp(plus.x - PANEL.lead, e, screen.w - e - sheetW),
    y: sheetY,
    w: sheetW,
    h: bottom - sheetY,
  };
  return {
    circle: plus,
    menu,
    sheet,
    radius: {
      circle: Math.min(plus.w, plus.h) / 2,
      menu: PANEL.menuRadius,
      sheet: Math.max(PANEL.sheetMinRadius, displayRadius - e),
    },
  };
}

/** The "+"'s circle from where its middle was measured: its own size, whatever a press had shrunk it to. */
export function circleAt(measured: Frame, size: number): Frame {
  const cx = measured.x + measured.w / 2;
  const cy = measured.y + measured.h / 2;
  return { x: cx - size / 2, y: cy - size / 2, w: size, h: size };
}

/** How far in from the sheet's bottom corners its controls sit: on the arc of its corner, as the screen's are. */
export const barInset = (sheetRadius: number) => Math.max(PANEL.edge, Math.round(sheetRadius - PANEL.control / 2));

export const gridColumns = (width: number) => Math.max(GRID.minColumns, Math.floor(width / GRID.minCell));

/** A photo's cell in the grid, from the grid's top left corner, scrolled `scrollY` down. */
export function cellFrame(index: number, columns: number, width: number, scrollY: number): Frame {
  const slot = width / columns;
  return {
    x: (index % columns) * slot,
    y: Math.floor(index / columns) * slot - scrollY,
    w: slot - GRID.between,
    h: slot - GRID.between,
  };
}

/**
 * Where a picked photo leaves from: its cell in the window while the cell is on the sheet; one scrolled out of sight
 * leaves from the sheet's middle, where the sheet is collapsing to.
 */
export function leavingFrame(cell: Frame, sheet: Frame): Frame {
  const seen = cell.y + cell.h > 0 && cell.y < sheet.h;
  if (seen) return { x: sheet.x + cell.x, y: sheet.y + cell.y, w: cell.w, h: cell.h };
  return { x: sheet.x + (sheet.w - cell.w) / 2, y: sheet.y + (sheet.h - cell.w) / 2, w: cell.w, h: cell.h };
}

/**
 * Where a file's card is before it has said so itself: in the field's row of cards over the words, which starts where
 * the "+" does and ends 8 over it, one card per file already there. The card's own frame replaces it as soon as it is
 * laid out.
 */
export function landingGuess(plus: Frame, slot: number, card: { w: number; h: number }): Frame {
  return { x: plus.x + slot * (card.w + 8), y: plus.y - card.h - 8, w: card.w, h: card.h };
}

/** The landing kept on the screen: a thumbnail past the strip's right edge is landed on at that edge. */
export function onScreen(to: Frame, screenW: number): Frame {
  "worklet";
  return { x: Math.max(PANEL.edge, Math.min(to.x, screenW - PANEL.edge - to.w)), y: to.y, w: to.w, h: to.h };
}

export function mix(t: number, a: number, b: number) {
  "worklet";
  return a + (b - a) * t;
}

/** A photo on its way from the panel to its thumbnail in the field. */
export interface Flight {
  /** The thumbnail's id (`PendingFile.id`). */
  id: string;
  /** The picture it shows. */
  uri: string;
  from: Frame;
  fromRadius: number;
  /** Where it goes until its thumbnail is measured. */
  guess: Frame;
}

/**
 * What the field's thumbnails need from a flight: which of them wait unseen for their copy (by `PendingFile.id`, read
 * by the strip alone, so a flight starting or landing draws nothing else), and where each one sits.
 */
export interface AttachLanding {
  flying: {
    get: () => ReadonlySet<string>;
    subscribe: (listener: () => void) => () => void;
  };
  onFrame: (id: string, frame: Frame) => void;
}
