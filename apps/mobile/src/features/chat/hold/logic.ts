import { type FileRef, mediaViewOf } from "../../files/logic";

/**
 * Holding a message (ADR 0310): the app's own lift on both systems, the message in focus over the blurred conversation
 * with its reactions above and a short menu under it. What the menu shows first, where each part stands and what a
 * finger dragged from the hold is over, as values.
 */

/** A finger resting this long on a message lifts it (the row's own press waited as long). */
export const HOLD_DELAY = 380;
/**
 * Lifting the finger picks what it is over only once it moved this far after the lift: the menu can open under a
 * finger that never moved, and lifting it there picks nothing.
 */
export const HOLD_DEAD = 10;
/** At most this many actions before "More", in two groups of three; five on a message with an album. */
export const HOLD_FIRST = 6;
/** A message that needs the room for itself keeps at least this many before "More". */
export const HOLD_FEWEST = 3;
/** Taller than this share of the screen, a message is lifted by its start, not whole. */
export const HOLD_TALL = 1.2;

/** The actions first in the menu, in this order: answering, the album's pictures, then keeping it. */
const FIRST = ["reply", "album", "save", "thread", "copy", "pin", "resolve", "remind", "mission"];
/** A message whose pictures are what it holds: its caption's copy and a mission from it wait behind "More". */
const FIRST_ALBUM = ["reply", "album", "save", "thread", "pin", "resolve", "remind", "copy", "mission"];
/** What is rarely reached for: behind "More", whatever the room. */
const LATER = ["select", "link", "dashboard", "agent"];

export interface HoldMenu<T> {
  /** The menu's groups, a divider between them. */
  groups: T[][];
  /** Behind "More" (none: no "More"). */
  more: T[];
}

/** The most actions a held message's menu shows before "More": five where an album's two lead, else six. */
export function holdMostOf(actions: readonly { key: string }[]): number {
  return actions.some((a) => a.key === "album" || a.key === "save") ? HOLD_FIRST - 1 : HOLD_FIRST;
}

/**
 * The menu of a held message: up to `most` actions in groups of three, the rest behind "More". A "More" would hold
 * a single action: it shows with the others instead.
 */
export function holdMenuOf<T extends { key: string }>(actions: readonly T[], most = holdMostOf(actions)): HoldMenu<T> {
  const order = actions.some((a) => a.key === "album" || a.key === "save") ? FIRST_ALBUM : FIRST;
  const rank = (key: string) => {
    const at = order.indexOf(key);
    return at >= 0 ? at : order.length;
  };
  const first = actions
    .map((a, i) => ({ a, i }))
    .filter(({ a }) => !LATER.includes(a.key))
    .sort((x, y) => rank(x.a.key) - rank(y.a.key) || x.i - y.i)
    .map(({ a }) => a);
  let shown = first.slice(0, most);
  let more = [...first.slice(most), ...actions.filter((a) => LATER.includes(a.key))];
  if (more.length === 1) {
    shown = [...shown, ...more];
    more = [];
  }
  return { groups: [shown.slice(0, 3), shown.slice(3)].filter((g) => g.length > 0), more };
}

export interface HoldRowsInput {
  /** Every action the message has. */
  actions: readonly { key: string }[];
  /** The height between the screen's clear top and bottom. */
  room: number;
  /** The reactions' capsule (0: none). */
  reactions: number;
  /** The lifted message. */
  message: number;
  gap: number;
  /** The menu as drawn: a row, its padding above and under the rows, a divider with the room around it. */
  menu: { row: number; pad: number; rule: number };
}

/**
 * How many actions the menu shows before "More" for the whole message to stay in sight: the most it may
 * (`holdMostOf`), fewer as the message needs the room, never under `HOLD_FEWEST` (then the message shows its start).
 */
export function holdRowsFor(i: HoldRowsInput): number {
  const most = holdMostOf(i.actions);
  const above = i.reactions > 0 ? i.reactions + i.gap : 0;
  const free = i.room - above - i.message - i.gap;
  for (let n = most; n > HOLD_FEWEST; n--) {
    const { groups, more } = holdMenuOf(i.actions, n);
    const rows = groups.reduce((sum, g) => sum + g.length, 0) + (more.length > 0 ? 1 : 0);
    const rules = groups.length - 1 + (more.length > 0 ? 1 : 0);
    if (2 * i.menu.pad + rows * i.menu.row + rules * i.menu.rule <= free) return n;
  }
  return HOLD_FEWEST;
}

/** How "See all" names an album: its photos, its videos, or both. */
export function albumWordOf(files: readonly FileRef[]): "seePhotos" | "seeVideos" | "seeAll" {
  const videos = files.filter((f) => mediaViewOf(f) === "video").length;
  return videos === 0 ? "seePhotos" : videos === files.length ? "seeVideos" : "seeAll";
}

/** The album's own actions on its message: see them all (two or more), save them to Photos (any). */
export function albumActionsOf(count: number): ("album" | "save")[] {
  if (count >= 2) return ["album", "save"];
  return count === 1 ? ["save"] : [];
}

export interface HoldBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The box both boxes fill, or the one there is. */
export function unionBox(a: HoldBox | null, b: HoldBox | null): HoldBox | null {
  if (!a || !b) return a ?? b;
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
}

export interface HoldLift {
  /** Where its bubble and its files start and end across: the reactions and the menu line up with them. */
  anchor: { left: number; right: number };
  /** How much of the row's start is left out of the lifted picture: the face beside someone's bubble. */
  crop: number;
  /** How much of the row's top is left out: the gap above it, which only parts it from the message before. */
  top: number;
}

/**
 * What of a held row is lifted: in bubbles, its message (its bubble and its files) without the face beside it, the
 * reactions and the menu lined up with it; a row of the other looks is the message itself, lifted whole. Neither
 * keeps the empty gap above it (`emptyTop`), so the reactions sit as close over the message as the menu under it.
 */
export function holdLiftOf(
  row: HoldBox,
  content: HoldBox | null,
  bubbles: boolean,
  mine: boolean,
  emptyTop: number,
): HoldLift {
  const right = row.x + row.width;
  const top = Math.min(Math.max(emptyTop, 0), Math.max(row.height - 1, 0));
  if (!bubbles || !content) return { anchor: { left: row.x, right }, crop: 0, top };
  const left = Math.min(Math.max(content.x, row.x), right);
  const end = Math.min(Math.max(content.x + content.width, left), right);
  return { anchor: { left, right: end }, crop: mine ? 0 : left - row.x, top };
}

export interface HoldPlaceInput {
  /** The overlay's size. */
  screen: { width: number; height: number };
  /** What stays clear at the top and the bottom (the system's bars and a margin). */
  clear: { top: number; bottom: number };
  /** The held row where it was drawn. */
  row: HoldBox;
  /** Where the message's bubble starts and ends across: the reactions and the menu line up with it. */
  anchor: { left: number; right: number };
  /** My own message: they line up with its right edge. */
  mine: boolean;
  /** The reactions' capsule (no height: none, a message still on its way). */
  reactions: { width: number; height: number };
  menu: { width: number; height: number };
  /** Between the reactions, the message and the menu. */
  gap: number;
  /** From the screen's sides. */
  side: number;
}

export interface HoldPlace {
  /** Where the lifted row's top goes. */
  rowY: number;
  /** How much of the row shows: all of it, or its start when it can't fit between its reactions and its menu. */
  shown: number;
  reactions: { x: number; y: number };
  menu: { x: number; y: number };
}

/**
 * Where a held message, its reactions and its menu go: the message stays where it was, moved only as far as needed
 * for the reactions to fit above it and the menu under it; one too tall shows its start. Across, both line up with
 * the bubble's start (its end for mine), kept on the screen.
 */
export function placeHold(i: HoldPlaceInput): HoldPlace {
  const top = i.clear.top;
  const bottom = i.screen.height - i.clear.bottom;
  const above = i.reactions.height > 0 ? i.reactions.height + i.gap : 0;
  const under = i.menu.height + i.gap;
  const room = bottom - top - above - under;
  const shown = Math.max(Math.min(i.row.height, room), Math.min(i.row.height, 2 * i.gap));
  const highest = top + above;
  const lowest = Math.max(highest, bottom - under - shown);
  const rowY = Math.min(Math.max(i.row.y, highest), lowest);
  const along = (width: number) => {
    const most = Math.max(i.side, i.screen.width - i.side - width);
    const start = i.mine ? i.anchor.right - width : i.anchor.left;
    return Math.min(Math.max(start, i.side), most);
  };
  return {
    rowY,
    shown,
    reactions: { x: along(i.reactions.width), y: rowY - above },
    menu: { x: along(i.menu.width), y: rowY + shown + i.gap },
  };
}

export interface HoldTarget {
  key: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What a finger at (x, y) is over: a reaction or a menu's row, in the same coordinates. */
export function targetAt(targets: readonly HoldTarget[], x: number, y: number): string | null {
  "worklet";
  for (const t of targets) {
    if (x >= t.x && x < t.x + t.width && y >= t.y && y < t.y + t.height) return t.key;
  }
  return null;
}

/**
 * The finger moved `dead` (`HOLD_DEAD`) or more from where the lift started, for lifting it to pick. A worklet takes
 * what it reads as arguments: a default reading this module's constant is not carried to the UI thread with it.
 */
export function movedPast(from: { x: number; y: number }, to: { x: number; y: number }, dead: number): boolean {
  "worklet";
  return Math.hypot(to.x - from.x, to.y - from.y) >= dead;
}
