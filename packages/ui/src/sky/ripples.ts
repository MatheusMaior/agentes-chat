/**
 * An agent's call tile sky, "voice ripples": a quiet field from the surface into the agent's light tones (`callTones`),
 * lighter behind the face. Speaking, three dithered rings travel out from behind the face, as strong as its voice;
 * listening, they pass slowly and faint; thinking, three pixel motes circle the face; joining, the field alone.
 * DOM-free: the web's `CallTileSky` draws it on the pixel sky, the phone's `ripples` dither draws the same steps in SkSL.
 */

export type RippleMode = "quiet" | "listening" | "speaking" | "thinking";

/** Where the face's middle sits on the tile, as a share of its height from the top. */
export const RIPPLE_FACE_V = 0.47;

/** How far the rings travel (a share of the tile's height) before they have faded out. */
const REACH = 0.95;

/**
 * The field at (u, v) in 0..1 at time `t` seconds, for a tile `aspect` (width over height) wide: 0 the surface, 1 the
 * color's deep end. `level`: the voice's level, 0..1, read while it speaks.
 */
export function ripplesField(u: number, v: number, t: number, mode: RippleMode, level: number, aspect: number): number {
  const d = Math.hypot((u - 0.5) * aspect, v - RIPPLE_FACE_V);
  let f = 0.3 + 0.35 * Math.max(0, 1 - d * 1.6) + 0.04 * Math.sin(u * 3 + t * 0.4);
  const amp = mode === "speaking" ? 0.25 + level * 0.9 : mode === "listening" ? 0.35 : 0;
  if (!amp) return f;
  const period = mode === "speaking" ? 0.9 : 4;
  for (let k = 0; k < 3; k++) {
    const r = (((t / period + k / 3) % 1) + 1) % 1;
    const at = r * REACH;
    const e = (d - at) / 0.035;
    f += amp * (1 - r) * Math.exp(-(e * e));
  }
  return f;
}

/**
 * Where the three thinking motes stand at `t` on a `w`×`h` sky (each the top-left of a 2×2 square). A still sky draws
 * them at t = 0, spread round the face with none behind its middle.
 */
export function ripplesMotes(t: number, w: number, h: number): [number, number][] {
  const out: [number, number][] = [];
  for (let k = 0; k < 3; k++) {
    const a = (t + 0.6) * 1.4 + (k * Math.PI * 2) / 3;
    out.push([Math.round(w / 2 + Math.cos(a) * h * 0.42), Math.round(h * RIPPLE_FACE_V + Math.sin(a) * h * 0.3)]);
  }
  return out;
}
