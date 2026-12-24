/**
 * The Bayer 4×4 ordered dither, on its own and without imports: the sky draws with it, and a widget's look
 * (`widgets/look.ts`, shared with `@agenteschat/client`) steps its colours in with it.
 */

/** Bayer 4×4 thresholds (row-major), each in 0..1. */
export const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16);

/** The dither threshold at pixel (x, y). */
export const bayerAt = (x: number, y: number) => BAYER[((y & 3) << 2) | (x & 3)] ?? 0.5;
