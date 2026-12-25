import { TOUCH } from "@/ui/rhythm";

/**
 * How the request dock moves and how a finger folds it (`AskDock`), without React Native's views, so each is tested as
 * a value.
 */

/**
 * A card or the pill of the dock coming or going: the first request (`arrive`), the one behind the one that left
 * (`next`), the card out of its pill (`unfold`), the answered one, alone (`leave`) or with another taking its place
 * (`pass`), the card into its pill (`fold`), the pill itself, coming (`pill`) and giving its place back (`unpill`).
 */
export type DockMove = "arrive" | "next" | "unfold" | "leave" | "pass" | "fold" | "pill" | "unpill";

/** Where it starts from (coming) or ends (going), away from its place, and how it gets there. */
export interface Move {
  /** Into its place, or out of it. */
  comes: boolean;
  /** Points under its place (over it, negative). */
  y: number;
  scale: number;
  opacity: number;
  /** Milliseconds: the wait before it moves (none by default), its way, and its opacity's part of that way. */
  after?: number;
  duration: number;
  fade: number;
  /** A cubic Bézier's two points. */
  curve: readonly [number, number, number, number];
  /**
   * Its words come or go by themselves on its surface, where something else is said in the same place: what goes falls
   * silent before what comes speaks, so two texts are never read one over the other. Without it, with the card.
   */
  words?: { after: number; takes: number };
}

/** Off at once and long to settle, a sheet's curve. */
const SETTLES = [0.32, 0.72, 0, 1] as const;
/** Going for good: it gathers speed. */
const GOES = [0.4, 0, 1, 1] as const;

/** How long what goes takes to fall silent, and from when what takes its place may speak (ms). */
const HUSH = 100;
/** The pill's glass takes this to go (`OnGlass`): its words, a little less. */
const PILL_GOES = 140;

const comes = (move: Omit<Move, "comes" | "curve" | "opacity">): Move => ({
  comes: true,
  opacity: 0,
  curve: SETTLES,
  ...move,
});
const goes = (move: Omit<Move, "comes" | "curve" | "opacity">): Move => ({
  comes: false,
  opacity: 0,
  curve: GOES,
  ...move,
});

const MOVES: Record<DockMove, Move> = {
  arrive: comes({ y: 40, scale: 1, duration: 420, fade: 300 }),
  // Its surface is whole while the one that leaves still covers it.
  next: comes({ y: -8, scale: 0.94, duration: 420, fade: 120, words: { after: HUSH, takes: 200 } }),
  unfold: comes({ y: 36, scale: 0.96, duration: 360, fade: 250, words: { after: PILL_GOES, takes: 180 } }),
  leave: goes({ y: 56, scale: 0.96, duration: 260, fade: 260 }),
  pass: goes({ y: 56, scale: 0.96, duration: 260, fade: 260, words: { after: 0, takes: HUSH } }),
  fold: goes({ y: 36, scale: 0.96, duration: 180, fade: 180, words: { after: 0, takes: HUSH } }),
  pill: comes({ y: -30, scale: 0.9, after: HUSH, duration: 300, fade: 200 }),
  unpill: goes({ y: -12, scale: 0.96, duration: PILL_GOES, fade: PILL_GOES }),
};

export const dockMove = (move: DockMove): Move => MOVES[move];

/** How far down a finger takes the card for it to fold when let go, and how far back up for it to stay. */
const FOLDS_AT = 50;
const STAYS_AT = 40;
/** Points a second: a flick down folds it from anywhere, one up keeps it. */
const FLICK = 500;

/** Where the card stands while a finger holds it `by` points from where it took it: almost with it down, barely up. */
export function dockPull(by: number): number {
  "worklet";
  return by > 0 ? by * 0.9 : by * 0.15;
}

/** Whether letting go here folds it: past the line, and still so until the finger is well back over it. */
export function dockArmed(by: number, armed: boolean): boolean {
  "worklet";
  return by > (armed ? STAYS_AT : FOLDS_AT);
}

/** Let go: past the line, or flicked down; never flicked back up. */
export function dockFolds(armed: boolean, speed: number): boolean {
  "worklet";
  return speed > FLICK || (armed && speed > -FLICK);
}

/**
 * How much of the card's top takes the pull: all its words while they fit, only a finger's height at its top once they
 * scroll. Never its keys: a finger holding one to approve may drift.
 */
export const dockGrip = ({ shown, full }: { shown: number; full: number }) =>
  full > shown + 1 ? TOUCH : Math.max(TOUCH, shown);

/**
 * The tallest the card gets: this share of what the keyboard leaves of the window, so the conversation's header stays
 * in sight over it, and never less than where its title and its decision still fit.
 */
const SHARE = 0.45;
const LEAST = 200;
export const dockRoom = (window: number, keyboard: number) => Math.max(LEAST, (window - keyboard) * SHARE);
