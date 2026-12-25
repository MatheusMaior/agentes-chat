/**
 * A row's swipe, as numbers and decisions (pure; the worklets run on the UI thread): where it may start, what it
 * uncovers on the iPhone, and what letting go does. `SwipeRow` moves the row with them.
 */

/** Keep the system back gesture free. On Android it can start from either edge. */
export function swipeInsets(android: boolean) {
  return android ? { left: -32, right: -32 } : { left: -24 };
}

/**
 * The row takes a move this far to its side, and gives it up once the finger went `SWIPE_OFF` up or down first: a scroll
 * that drifts stays a scroll. A row that waits open takes a shorter one, so a drag back is its own before it is the
 * screen's (Conversas' pull to the menu takes 12, `features/menu`).
 */
const SIDEWAYS = { ios: 12, android: 16 } as const;
const SIDEWAYS_OPEN = 9;
export const SWIPE_OFF = 8;
export const swipeSlop = (android: boolean, open: boolean): number =>
  open ? SIDEWAYS_OPEN : SIDEWAYS[android ? "android" : "ios"];

/**
 * Where a drag takes hold of what stands `at`: the points it took to be a drag (`slop`) are left out, so nothing jumps
 * as it starts, and past them the finger is followed point for point. `went` is how far it is from where it came down: a
 * quick one is well past the slop by the first event, and the iPhone's gesture starts its own count over as it is taken
 * (`counted`, its translation then), so what it had gone by then would be lost and what it drags left that far behind.
 */
export function holdFrom(at: number, went: number, counted: number, slop: number): number {
  "worklet";
  return at + went - Math.max(-slop, Math.min(slop, went)) - counted;
}
// Gesture Handler takes a numeric bound on each side. Keep an unused direction outside the screen.
const OUT_OF_REACH = 1e6;

/**
 * Where the drag starts, to the left and to the right: a closed row leaves a pull toward a side with nothing on it to
 * the screen, even when a fast event crosses both thresholds. A row waiting open needs both, one of them to close it.
 */
export function swipeOffsets(
  android: boolean,
  hasLeft: boolean,
  hasRight: boolean,
  open: boolean,
): [toLeft: number, toRight: number] {
  const start = swipeSlop(android, open);
  return [open || hasRight ? -start : -OUT_OF_REACH, open || hasLeft ? start : OUT_OF_REACH];
}

/** A key's room, and the air past the outermost one: its plate so ends 20 from the edge, where the rows' times do. */
export const KEY_W = 68;
const KEYS_END = 8;
/** A key's plate. The outermost one's stands at the end of its room, the others' in the middle of theirs. */
export const PLATE = { width: 44, height: 38, radius: 19 } as const;
export const LEAD_END = KEYS_END + (KEY_W - PLATE.width) / 2;
/** A key's word needs a row this tall; a shorter one shows the plates alone. */
export const WORD_FROM = 64;
/** The letters that fit under a plate, at the one size the words have. */
export const WORD_MAX = 10;
/** The row uncovers this much of a key before the key starts to come in. */
const COMES_IN = 14;
/** Past its keys the outermost plate follows the row at half its pace, up to this much wider. */
const LEAD_GROWS = 40;
/** What stays around the plate that fills the row's way: 20 at the edge, 8 before the row. */
const LEAD_AIR = LEAD_END + 8;

/** Where a row rests open on this many keys. */
export const keysWidth = (count: number): number => (count > 0 ? count * KEY_W + KEYS_END : 0);
/** Where the room of the key at this place starts, from the edge (0: the outermost). */
export const keyEnd = (place: number): number => KEYS_END + place * KEY_W;

/** How much of the key at this place shows with the row `moved` off it, 0 to 1: each comes in as it is uncovered. */
export function keyShown(moved: number, place: number): number {
  "worklet";
  return Math.max(0, Math.min(1, (moved - KEY_W * place - COMES_IN) / (KEY_W - COMES_IN)));
}

/**
 * How wide the outermost plate is: its own size over its keys, growing a little as the row goes past them, and the whole
 * way of the row once letting go would do it (`taken`, 0 to 1).
 */
export function leadWidth(moved: number, open: number, taken: number): number {
  "worklet";
  const resting = PLATE.width + Math.min(Math.max(0, moved - open) / 2, LEAD_GROWS);
  const whole = Math.max(PLATE.width, moved - LEAD_AIR);
  return resting + (whole - resting) * taken;
}

/**
 * Whether letting go does the outermost key at once: past 62% of the row's width, or 140 past its keys where that comes
 * first (one key, a wide row), never before they all show. A finger resting on the line never flickers it.
 */
export function fullSwipe(moved: number, open: number, row: number, was: boolean): boolean {
  "worklet";
  const line = Math.max(open + 24, Math.min(row * 0.62, open + 140));
  return moved >= line - (was ? 24 : 0);
}

/** A row whose keys all have to be pressed (none is a full swipe's): past them it follows the finger at a third. */
export function heldAt(moved: number, open: number): number {
  "worklet";
  return moved <= open ? moved : open + (moved - open) / 3;
}

/**
 * Let go short of that: whether the row waits open on its keys. A flick decides; else a whole key uncovered opens it
 * (half the way with one key alone) and as much of the way back closes it (`was`: it waited open). Whoever sees the key
 * they came for finds it there once the finger lifts.
 */
export function staysOpen(moved: number, speed: number, open: number, was: boolean): boolean {
  "worklet";
  if (Math.abs(speed) > 350) return speed > 0;
  const turns = Math.min(open / 2, KEY_W);
  return moved > (was ? open - turns : turns);
}

/**
 * Android: Material 3's swipe to act (SwipeToDismissBox). Letting go past 56, its default positional threshold, or with a
 * fling that would cross it, does the row's one action on that side.
 */
export const ACT_AT = 56;
/** How far a fling carries, in seconds of travel at the speed it is let go at. */
const TOSS_S = 0.05;

/** Whether a swipe stands past the line that acts. A small reversal near it shouldn't play another tick. */
export function swipeArmed(moved: number, line: number, was: boolean): boolean {
  "worklet";
  return moved >= line - (was ? 12 : 0);
}

/** Whether letting go acts. */
export function swipeActs(moved: number, speed: number, armed: boolean): boolean {
  "worklet";
  return swipeArmed(moved + speed * TOSS_S, ACT_AT, armed);
}
