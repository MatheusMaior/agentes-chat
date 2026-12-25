/**
 * How a hold to confirm goes by (`HoldButton`), frame by frame on the UI thread, without React Native's views, so it is
 * tested as a value.
 */

/**
 * A frame counts for this much of the hold at most (ms). A phone that stood still shows neither the fill nor a finger
 * that left meanwhile: what nobody saw go by isn't a yes.
 */
const FRAME = 100;

/** Light taps while held, closer together as the fill speeds up (shares of the hold: 190 to 620 of its 700 ms). */
const TAPS = [190, 340, 460, 550, 620].map((ms) => ms / 700);

/** How much of the hold went by (ms), and whether it is confirmed. */
export interface HoldTick {
  at: number;
  done: boolean;
}

/**
 * `passed` ms after the frame before. Full, it is confirmed a frame later: after one that came late, the finger's own
 * news is only now heard.
 */
export function holdTick(at: number, passed: number, long: number): HoldTick {
  "worklet";
  if (at >= long) return { at, done: true };
  return { at: Math.min(long, at + Math.min(passed, FRAME)), done: false };
}

/** How many of its taps are due with `at` ms of it gone by. */
export function holdTaps(at: number, long: number): number {
  "worklet";
  let due = 0;
  for (const share of TAPS) if (at >= share * long) due++;
  return due;
}
