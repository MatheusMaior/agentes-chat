/**
 * An agent's call tile sky, "voice ripples": a quiet field from the surface into the agent's light tones (`callTones`),
 * lighter behind the face. Speaking, three dithered rings travel out from behind the face, as strong as its voice, and
 * fade as it goes quiet; thinking, three pixel motes circle the face; listening or joining, the field alone.
 * DOM-free: the web's `CallTileSky` draws it on the pixel sky, the phone's `ripples` dither draws the same steps in SkSL.
 */

export type RippleMode = "quiet" | "listening" | "speaking" | "thinking";

/**
 * Whether a tile's sky moves: only while its agent speaks or thinks. A call holds many tiles, and every moving one is
 * drawn again on every frame; a listening or joining one is drawn once.
 */
export const ripplesMove = (mode: RippleMode) => mode === "speaking" || mode === "thinking";

/** Where the face's middle sits on the tile, as a share of its height from the top. */
export const RIPPLE_FACE_V = 0.47;

/** How far the rings travel (a share of the tile's height) before they have faded out. */
const REACH = 0.95;

/** How long the rings take to come as an agent starts to speak, and to go as it stops. */
export const RINGS_FADE_MS = 200;

/** How much of the rings shows, 0..1, `since` ms after the agent started to speak (or stopped). */
export function ringsShown(mode: RippleMode, since: number): number {
  const done = Math.min(1, Math.max(0, since / RINGS_FADE_MS));
  return mode === "speaking" ? done : 1 - done;
}

/**
 * The field at (u, v) in 0..1 at time `t` seconds, for a tile `aspect` (width over height) wide: 0 the surface, 1 the
 * color's deep end. `rings`: how much of the voice's rings shows (`ringsShown`), `level` the voice's level, both 0..1.
 */
export function ripplesField(u: number, v: number, t: number, rings: number, level: number, aspect: number): number {
  const d = Math.hypot((u - 0.5) * aspect, v - RIPPLE_FACE_V);
  let f = 0.3 + 0.35 * Math.max(0, 1 - d * 1.6) + 0.04 * Math.sin(u * 3 + t * 0.4);
  if (!rings) return f;
  const amp = rings * (0.25 + level * 0.9);
  for (let k = 0; k < 3; k++) {
    const r = (((t / 0.9 + k / 3) % 1) + 1) % 1;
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
