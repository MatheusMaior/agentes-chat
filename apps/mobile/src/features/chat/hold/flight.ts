/*
 * The way a picked reaction flies from a held message's capsule to its pill (`ReactionFlight`, ADR 0310), as values.
 */

/** How much of the flight goes up, off the capsule. */
export const RISE = 0.36;
/** How far over the higher of its two ends it rises. */
const OVER = 26;
/** Its size at the top, and on the pill, whose emoji is a small line's (15) while the capsule's is 28. */
const TOP = 1.3;
const LANDS = 15 / 28;
/** The middle of a pill's emoji from the pill's start: its outline, its side and half an emoji. */
export const PILL_EMOJI_X = 21;

/**
 * Where the emoji is at `t` (0 to 1) on the way to a pill `dx`, `dy` from where it was picked, and how large, from the
 * size it leaves at (`leaves`: a finger that slid onto it grew it): up off the capsule, slowing, then down onto the
 * pill, faster and smaller.
 */
export function flightAt(t: number, dx: number, dy: number, leaves: number): { x: number; y: number; scale: number } {
  "worklet";
  const midX = dx * 0.35;
  const midY = Math.min(0, dy) - OVER;
  if (t < RISE) {
    const k = 1 - (1 - t / RISE) ** 3;
    return { x: midX * k, y: midY * k, scale: leaves + (TOP - leaves) * k };
  }
  const k = ((t - RISE) / (1 - RISE)) ** 1.8;
  return { x: midX + (dx - midX) * k, y: midY + (dy - midY) * k, scale: TOP + (LANDS - TOP) * k };
}

/** The pixels of the landing: twelve, all around, some farther and some larger, so they never read as a ring. */
export const BITS = Array.from({ length: 12 }, (_, i) => {
  const angle = (i / 12) * Math.PI * 2 + (i % 2 ? 0.22 : -0.1);
  const far = 23 + (i % 3) * 9;
  return { x: Math.cos(angle) * far, y: Math.sin(angle) * far, size: i % 3 === 0 ? 5 : 4 };
});
