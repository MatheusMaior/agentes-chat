import { type FileRef, mediaViewOf } from "../../files/logic";

/**
 * Holding a message (ADR 0310): the app's own lift on both systems, the message in focus over the blurred conversation
 * with its reactions above and a short menu under it. What the menu shows first, where each part stands and what a
 * finger dragged from the hold is over, as values.
 */

/** A finger resting this long on a message lifts it (the row's own press waited as long). */
export const HOLD_DELAY = 380;
/** Resting this long, it starts to press the message in: a tap and the start of a scroll never do. */
export const PRESS_AFTER = 120;
/** How much shorter a message's longer side gets under the finger, and the smallest a short one goes. */
const PRESS_BY = 10;
const PRESS_LEAST = 0.95;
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

/**
 * What stands between the menu and the app's screens under it: the iPhone's own material, Android's blur of the
 * screens themselves as they are drawn (from Android 12 on), or a deeper veil alone where a phone has neither. The veil
 * is in the theme's ground: the menu reads over any conversation.
 */
export type HoldBehind = "material" | "blur" | "veil";
export const holdBehindOf = (os: string, version: number): HoldBehind =>
  os === "ios" ? "material" : version >= 31 ? "blur" : "veil";
export const HOLD_VEIL: Record<HoldBehind, { light: number; dark: number }> = {
  material: { light: 0.32, dark: 0.38 },
  blur: { light: 0.32, dark: 0.38 },
  veil: { light: 0.78, dark: 0.74 },
};
/** The screens' blur (in points) once the menu is in, and on its way there. None at all while nothing is held. */
const HOLD_BLUR = 18;
export function holdBlurAt(progress: number): { blur: number }[] {
  "worklet";
  return progress > 0 ? [{ blur: HOLD_BLUR * Math.min(progress, 1) }] : [];
}

/** The actions first in the menu, in this order: answering, the album's pictures, then passing it on and keeping it. */
const FIRST = ["reply", "album", "save", "thread", "copy", "forward", "pin", "resolve", "remind", "mission"];
/** A message whose pictures are what it holds: its caption's copy and a mission from it wait behind "More". */
const FIRST_ALBUM = ["reply", "album", "save", "thread", "forward", "pin", "resolve", "remind", "copy", "mission"];
/** What is rarely reached for: behind "More", whatever the room. */
const LATER = ["select", "work", "report", "link", "dashboard", "agent"];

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

/** A message pressed in under the finger: how small it goes, around the point that stays where it is. */
export interface HoldPress {
  scale: number;
  x: number;
  y: number;
}

/**
 * How a message gives way under a finger about to lift it: its edges come in by the same few points whatever its size
 * (a short one's by less), around the finger, so the words under it never slide. A finger beside a bubble, on its row's
 * empty part, presses the bubble's nearest edge.
 */
export function pressOf(message: HoldBox, finger: { x: number; y: number }): HoldPress {
  return {
    scale: Math.max(PRESS_LEAST, 1 - PRESS_BY / Math.max(message.width, message.height)),
    x: Math.min(Math.max(finger.x, message.x), message.x + message.width),
    y: Math.min(Math.max(finger.y, message.y), message.y + message.height),
  };
}

/** How far a view scaled around its own middle moves for the pressed point to stay where it is. */
export function pressShift(box: HoldBox, press: HoldPress): { x: number; y: number } {
  return {
    x: (1 - press.scale) * (press.x - (box.x + box.width / 2)),
    y: (1 - press.scale) * (press.y - (box.y + box.height / 2)),
  };
}

/**
 * A box measured in a row pressed in, as it is at rest. The system measures the row as it is drawn or as it is laid
 * out, by how its moves reach the screen: its width `now` beside the one it had tells which, and by how much. `at` is
 * the pressed point from the row's corner.
 */
export function atRest(box: HoldBox, now: HoldBox, width: number, at: { x: number; y: number }): HoldBox {
  const seen = now.width / width;
  const x = now.x + seen * at.x;
  const y = now.y + seen * at.y;
  return {
    x: x + (box.x - x) / seen,
    y: y + (box.y - y) / seen,
    width: box.width / seen,
    height: box.height / seen,
  };
}

/**
 * The ground words with no bubble get as they lift: how far it reaches past them, above and under them, and how far it
 * stays from their row's sides.
 */
export const HOLD_GROUND = { reach: 12, side: 8, radius: 24 };

export interface HoldLift {
  /** Where its bubble and its files start and end across: the reactions and the menu line up with them. */
  anchor: { left: number; right: number };
  /** How much of the row is left out of the lifted picture at its start (the face beside someone's bubble) and end. */
  crop: { start: number; end: number };
  /** How much of its top is left out: the gap above it, and on a page the line that names who speaks. */
  top: number;
  /** How much of that is the line: it stays where it is and fades, as the message leaves it. */
  head: number;
  /** How far its ground reaches past it, above and under it. 0: none, its bubble is one. */
  reach: number;
}

export interface HoldLiftInput {
  /** The row where it was drawn. */
  row: HoldBox;
  /** Its bubble and its files, where it has them. */
  content: HoldBox | null;
  /** The line that names who speaks, over the words on a page. */
  head: HoldBox | null;
  /** Its words stand on the page itself, no bubble behind them. */
  bare: boolean;
  mine: boolean;
  /** The gap above it, empty: it only parts it from the message before. */
  emptyTop: number;
}

/**
 * What of a held row is lifted: its message (its bubble and its files) without the face beside it, the reactions and
 * the menu lined up with it. Words that stand on the page lift without the line that names who said them, on a ground
 * of their own: over the blurred conversation they would read as part of it. None keeps the empty gap above it, so the
 * reactions sit as close over the message as the menu under it.
 */
export function holdLiftOf({ row, content, head, bare, mine, emptyTop }: HoldLiftInput): HoldLift {
  const right = row.x + row.width;
  const most = Math.max(row.height - 1, 0);
  const gap = Math.min(Math.max(emptyTop, 0), most);
  if (bare) {
    const { side, reach } = HOLD_GROUND;
    const top = Math.min(Math.max(gap, head ? head.y + head.height - row.y : 0), most);
    return {
      anchor: { left: row.x + side, right: right - side },
      crop: { start: side, end: side },
      top,
      head: top - gap,
      reach,
    };
  }
  const whole = { top: gap, head: 0, reach: 0 };
  if (!content) return { anchor: { left: row.x, right }, crop: { start: 0, end: 0 }, ...whole };
  const left = Math.min(Math.max(content.x, row.x), right);
  const end = Math.min(Math.max(content.x + content.width, left), right);
  return { anchor: { left, right: end }, crop: { start: mine ? 0 : left - row.x, end: 0 }, ...whole };
}

/** Where a conversation's rows go under its bar, in the window: gone at `at`, whole `reach` under it (0: cut there). */
export interface HoldEdge {
  at: number;
  reach: number;
}

/** What a held message asks of the list its row is in, as it lifts and as it goes back. */
export interface HoldList {
  edge: () => Promise<HoldEdge | null>;
  /** How far it stands from its end while it holds that; null where it holds what is being read instead. */
  toEnd: () => number | null;
}

/**
 * Where a held row rests once a reaction has made it taller or shorter: `was` and `toEnd`, its place and its list's
 * (`HoldList`) before that. A list that holds its end makes room above the row, so it goes up by what it gained; else
 * its top stays. Known at once, while the list still takes a moment to get there.
 */
export function restOf(was: HoldBox, now: HoldBox, toEnd: number | null): HoldBox {
  const gained = now.height - was.height;
  return toEnd === null || Math.abs(gained) < 1 ? now : { ...now, y: was.y - gained - toEnd };
}

/**
 * Whether a row that stood at `was` still has some way to go to where it rests. There, or taken past it (a message came
 * under it meanwhile), it has none.
 */
export function onItsWay(was: number, now: number, rest: number): boolean {
  const left = rest - now;
  return Math.abs(left) >= 1 && left * (rest - was) > 0;
}

/**
 * Where a held message is still cut by the bar its row goes under (`HoldEdge.at`) on its way out (`out`, 0 to 1): the
 * cut goes up out of its way, so one in full view never meets it.
 */
export function barCutAt(at: number, out: number): number {
  "worklet";
  return at * (1 - out);
}

/**
 * How much of the page's colour still lies over a held message right under that cut, as over its row: one that stood
 * there (`from`, its top over its row) sheds it as it leaves.
 */
export function barFadeAt(edge: HoldEdge, from: number, out: number): number {
  "worklet";
  return from < edge.at + edge.reach ? Math.max(0, 1 - 3 * out) : 0;
}

/** The line that names who said it, where it is in the row. */
export const headBox = (row: HoldBox, lift: HoldLift): HoldBox => ({
  x: row.x,
  y: row.y + lift.top - lift.head,
  width: row.width,
  height: lift.head,
});

/** The lifted message where its row was: what is left out of the row taken off, its ground's reach put on. */
export function liftedBox(row: HoldBox, lift: HoldLift): HoldBox {
  return {
    x: row.x + lift.crop.start,
    y: row.y + lift.top - lift.reach,
    width: row.width - lift.crop.start - lift.crop.end,
    height: row.height - lift.top + 2 * lift.reach,
  };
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

export interface MorePlaceInput {
  /** The overlay's size. */
  screen: { width: number; height: number };
  /** What stays clear at the top and the bottom (the system's bars and a margin). */
  clear: { top: number; bottom: number };
  /** The menu where it was placed, at its size. */
  menu: HoldBox;
  /** "More"'s own card at its own size, never taller than the room between the clear edges. */
  more: { width: number; height: number };
  /** My own message: the menu lines up with its bubble's end, and "More" with the menu's. */
  mine: boolean;
  /** How far in from the menu's side and up from its foot. */
  gap: number;
  /** From the screen's sides. */
  side: number;
}

/**
 * Where "More" opens: a card of its own, at its own width, over the menu's foot, `gap` in from the side the menu lines
 * up with and its foot `gap` above the menu's, as the system's menus open a submenu over theirs. Taller than the menu,
 * it starts at the menu's top and reaches down to the clear foot, then rises over the message; always on the screen.
 */
export function placeMore(i: MorePlaceInput): { x: number; y: number } {
  const top = i.clear.top;
  const bottom = i.screen.height - i.clear.bottom;
  const start = i.mine ? i.menu.x + i.menu.width - i.gap - i.more.width : i.menu.x + i.gap;
  const x = Math.min(Math.max(start, i.side), Math.max(i.side, i.screen.width - i.side - i.more.width));
  const y = i.menu.y + Math.max(0, i.menu.height - i.more.height - i.gap);
  return { x, y: Math.max(top, Math.min(y, bottom - i.more.height)) };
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
