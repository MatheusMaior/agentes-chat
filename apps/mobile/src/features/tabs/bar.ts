import type { GroundStops } from "@/ui/tab-foot";
import type { TabGlyph } from "@/ui/tabGlyphs";
import type { OS } from "@/ui/type-scale";

/**
 * The bar at the foot of the phone's tabs (ADR 0035, addendum of 2026-12-22): the search's field, "New" at its end,
 * over the four places. Its measures, where each place stands and which one a finger is on, when the places step aside
 * for a list being read, and how the field rides the keyboard. Pure, so the tests read the rules; what the UI thread asks
 * on a frame is a worklet.
 */

/** The places, left to right. The search has the field. */
export const BAR_TABS = ["chats", "drive", "agents", "activity"] as const satisfies readonly TabGlyph[];
export type BarTab = (typeof BAR_TABS)[number];
const LAST = BAR_TABS.length - 1;

const HREF: Record<BarTab, string> = { chats: "/", drive: "/drive", agents: "/agents", activity: "/activity" };

/** A place's root, for a link. */
export const barHref = (tab: BarTab): string => HREF[tab];

/** A place's own route among the tabs (its folder under `(tabs)`), which the bar asks them for (`useGoToPlace`). */
export const BAR_ROUTE = {
  chats: "(chats)",
  drive: "drive",
  agents: "agents",
  activity: "activity",
} as const satisfies Record<BarTab, string>;

/**
 * In points. The field starts on the page's edges; its height is the message field's. A place is a plate a finger wide
 * and more, its glyph in the middle; `step` is from one's middle to the next's.
 */
export const BAR = {
  side: 20,
  field: 48,
  plate: { width: 66, height: 40 },
  step: 80,
  /** Between the field and the places, and between the field and the keyboard. */
  gap: 8,
} as const;

/** How far the field comes down once the places step aside: onto their own place. */
export const TRAVEL = BAR.plate.height + BAR.gap;

/** With no inset under it (an iPhone with a button, a phone whose system bar is hidden). */
const LEAST_FOOT = 12;

/**
 * Where the bar's parts stand over the screen's bottom edge, on a phone whose bottom inset is `inset`: the foot of the
 * places, the foot of the field and the bar's top. The iPhone's home indicator is a line in the middle of its inset, so
 * the places reach 8 into it, as the system's own bars do; Android's inset holds its gesture bar or its three buttons.
 */
export function barParts(os: OS, inset: number): { places: number; field: number; top: number } {
  const places = inset <= 0 ? LEAST_FOOT : os === "ios" ? Math.max(LEAST_FOOT, inset - 8) : inset + 4;
  const field = places + TRAVEL;
  return { places, field, top: field + BAR.field };
}
export type BarParts = ReturnType<typeof barParts>;

/**
 * The room the lists keep at their end for it, so no row stays under it: on the iPhone what it takes over the bottom
 * inset, which the system already keeps; on Android all of it.
 */
export const barRoom = (os: OS, inset: number, parts: BarParts): number =>
  os === "ios" ? parts.top - inset : parts.top;

/** Where the places stand across a screen: the first one's middle, and how far the next is. */
export interface Places {
  first: number;
  step: number;
}

/** On a narrow screen they come closer, the outer ones never past the field's ends. */
export function placesAcross(width: number): Places {
  const step = Math.min(BAR.step, (width - 2 * BAR.side - BAR.plate.width) / LAST);
  return { first: width / 2 - (step * LAST) / 2, step };
}

/** How far past the outer places a finger still pulls the plate, in places. */
const GIVE = 0.3;

/** The place a finger at `x` is on, between two of them too; past the outer ones it gives less and less. */
export function placeUnder(x: number, at: Places): number {
  "worklet";
  const place = (x - at.first) / at.step;
  if (place < 0) return (GIVE * place) / (1 - place);
  if (place > LAST) return LAST + (GIVE * (place - LAST)) / (1 + place - LAST);
  return place;
}

/** The place the plate would settle on from `aim`. */
export function nearestPlace(aim: number): number {
  "worklet";
  return Math.max(0, Math.min(LAST, Math.round(aim)));
}

/** How lit the place `i` is with the plate at `aim`: whole under it, gone a place away. */
export function litAt(aim: number, i: number): number {
  "worklet";
  return Math.max(0, 1 - Math.abs(aim - i));
}

/** How much wider the plate is on its way from one place to another: it stretches as it goes and arrives as it left. */
export function stretchAt(aim: number, from: number, to: number): number {
  "worklet";
  if (from === to) return 1;
  const way = Math.max(0, Math.min(1, (aim - from) / (to - from)));
  return 1 + 0.72 * way * (1 - way);
}

/**
 * When the places step aside for a list being read (`foldAfter`): this far down, back this far up. Never at the list's
 * top; nor with little left to read, or in a list that hardly moves. At the list's end they stay as they were: come back
 * by themselves as it ran out and bounced, they moved under a finger that had asked for nothing.
 */
export const FOLD = { down: 24, up: 12, top: 8, left: 120, least: 160 } as const;

/** Whether the places are aside, and where the list last turned: the lowest it went, or the highest since. */
export interface Fold {
  aside: boolean;
  turn: number;
}

/** In place, with nothing known of the list yet: wherever it stands is where it turns. */
export const IN_PLACE: Fold = { aside: false, turn: 1e9 };

/** After the list in front moved to `y` (from its top) of the `end` it can go to. A bounce past either is no move. */
export function foldAfter(was: Fold, y: number, end: number): Fold {
  "worklet";
  const at = Math.max(0, Math.min(end, y));
  if (end < FOLD.least || at <= FOLD.top) return { aside: false, turn: at };
  if (was.aside) {
    const turn = Math.max(was.turn, at);
    return turn - at >= FOLD.up ? { aside: false, turn: at } : { aside: true, turn };
  }
  const turn = Math.min(was.turn, at);
  return at - turn >= FOLD.down && end - at > FOLD.left ? { aside: true, turn: at } : { aside: false, turn };
}

/**
 * How far over its place the field stands. `fold`: how far aside the places are, 0 to 1, the field coming down onto
 * their place. `keyboard`, how tall it stands from the screen's bottom edge, and `up`, how much of its way it has come:
 * the field rises with it, point for point, and ends `BAR.gap` over it wherever it started.
 */
export function liftAt(fold: number, keyboard: number, up: number, foot: number): number {
  "worklet";
  return keyboard + up * (BAR.gap - foot) - (1 - up) * fold * TRAVEL;
}

/** What the mark at the field's end does. */
export type EndMark = "new" | "clear" | "close";

/**
 * The mark at the field's end: "New" over the places. In the search one × for both things a × says there: while words
 * are being typed it empties them, the keyboard staying up for others; with none, or with the keyboard put away to read
 * what was found, it closes the search.
 */
export const endMark = (searching: boolean, typing: boolean, words: string): EndMark =>
  searching ? (typing && words !== "" ? "clear" : "close") : "new";

/** How much of the places shows with the bar folded this far and the search this far open: gone before the field is on them. */
export function placesShow(fold: number, search: number): number {
  "worklet";
  return Math.max(0, 1 - Math.max(fold, search) * 1.7);
}

/** The page's color at the foot of a list, by how far over the bar's top each stop stands (`[over, alpha]`). */
const GROUND = {
  // Rows still pass under the glass's upper edge: it is glass because something is seen through it. By the line of the
  // field's words they are nearly gone, and none is cut in half below it.
  glass: [
    [10, 0],
    [-8, 0.2],
    [-18, 0.6],
    [-28, 0.88],
    [-BAR.field, 1],
  ],
  // A field with a fill of its own: the rows are gone by the time they reach it. Its round ends show what is behind
  // them, and a face passing there drew a colored corner on the field.
  solid: [
    [40, 0],
    [20, 0.4],
    [4, 0.9],
    [-6, 1],
  ],
} as const satisfies Record<string, readonly (readonly [number, number])[]>;

/** What the bar stands on over a list (`FootGround`). */
export function barGround(parts: BarParts, glass: boolean): GroundStops {
  const stops = glass ? GROUND.glass : GROUND.solid;
  const height = parts.top + stops[0][0];
  return {
    height,
    alphas: [...stops.map(([, alpha]) => alpha), 1],
    locations: [...stops.map(([over]) => (stops[0][0] - over) / height), 1],
  };
}
