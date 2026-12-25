/**
 * Our own pull to refresh (./PullDown), as numbers: Android's brings a disc down over a list that stays where it is, and
 * one with art behind its bar goes down with the finger, as the iPhone's does. Worklets.
 */

/** The finger's way before it is a pull: less than the 8 at which Android's list starts to scroll, which ends it. */
export const PULL_START = 7;
/** Pulled this far down, it refreshes: right there on the iPhone, let go on Android, as each system's lists do. */
export const PULL_ARMS = 70;
/** Going back up, a finger changes its mind this much later. */
export const PULL_KEEPS = 8;
/** Where the page waits while it loads. */
export const PULL_HOLDS = 82;

/** How much of the finger's way the page goes along with at first. */
const GIVES = 0.6;

/** How far down the page stands under a finger that went `way`: the further, the less it gives, as the iPhone's. */
export function rubber(way: number, screen: number): number {
  "worklet";
  return way <= 0 ? 0 : (1 - 1 / ((way * GIVES) / screen + 1)) * screen;
}

/** The finger's way that has the page this far down: one caught on its way back goes on from where it is. */
export function unrubber(down: number, screen: number): number {
  "worklet";
  const share = Math.min(Math.max(down, 0) / screen, 0.9);
  return ((1 / (1 - share) - 1) * screen) / GIVES;
}
