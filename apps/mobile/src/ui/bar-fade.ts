/**
 * The ground of a bar that floats over what scrolls under it: the page's own color, whole through the bar, so no line is
 * read through its title, and gone over the points right under it, so what passes there dissolves instead of being cut by
 * a ruler. Pure: `BarFade` draws it.
 */

/** How far under the bar its ground is gone: the first thing under the bar rests there, clear of it. */
export const BAR_FADE = 24;

/** The ground's height for a bar this tall, and the share of it that is whole: what the bar stands on. */
export function barFade(bar: number, reach: number = BAR_FADE): { band: number; hold: number } {
  const band = bar + reach;
  return { band, hold: bar / band };
}

const STEPS = 6;

/**
 * The gradient's stops, from the top down: whole as far as `hold`, then out, eased at both ends, so neither where it
 * starts to go nor where it ends reads as a line.
 */
export function barFadeStops(hold: number): { alphas: number[]; locations: number[] } {
  const out = Array.from({ length: STEPS + 1 }, (_, i) => i / STEPS);
  const alphas = out.map((t) => 1 - t * t * (3 - 2 * t));
  const locations = out.map((t) => hold + (1 - hold) * t);
  return hold > 0 ? { alphas: [1, ...alphas], locations: [0, ...locations] } : { alphas, locations };
}
