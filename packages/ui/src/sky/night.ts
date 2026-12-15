/**
 * The agent's night (ADR 0058 §19): the ground round an agent's computer at full screen, on the shared sky engine.
 * Deep at the top, the agent's color rising toward the foot (the dock); at the words under the screen it is as dark as
 * the flat ground was there (tones 2 and 3 of 8), one gradient across the width with no shape round them. A few of the
 * team's pixel agents rise at its sides, never in front of what it holds (`clear`), their bodies a little over the
 * night so their white eyes show first. Stars sit on its dark part and wake where the pointer passes. Working, its dawn
 * breathes and its agents rise faster; idle, they are fewer and slower; held by a person, it is graphite, with no
 * agents and no light, and still.
 *
 * DOM-free but for the elements its caller names: `NightGround` draws it behind the full screen.
 */
import { type AgentColorName, gradientOf } from "../agent/engine.js";
import type { SkyOptions } from "./engine";
import { mix, pixelOf, type SkyFrame } from "./math";
import { cellHash } from "./workspace";

/** The agent at work, waiting, or its computer held by a person. */
export type NightMode = "working" | "idle" | "held";

/** Almost black with a touch of blue: the night's floor, whatever the agent's color. */
const FLOOR = "#090a0f";
/** How far each tone goes from the floor into the agent's deep color: never past two thirds of it. */
const STEPS = [0.035, 0.08, 0.135, 0.2, 0.28, 0.38, 0.5, 0.66];

/** The agent's night: eight tones from almost black into its deep color, white words reading on every one. */
export function nightTones(color: AgentColorName = "sky"): string[] {
  const deep = gradientOf(color)[1];
  return STEPS.map((k) => mix(FLOOR, deep, k));
}

/** The field at the top: the floor, a few of its pixels a step up. */
const NIGHT_TOP = 0.03;
/** The field at the words' middle: between tones 2 and 3 of 8, as dark as the flat ground was under them. */
export const NIGHT_AT_WORDS = 0.34;
/** Where the words are when the caller names none: a full screen's line under its screen, over the dock. */
export const NIGHT_WORDS = 0.88;

const smooth = (a: number, b: number, x: number) => {
  const k = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return k * k * (3 - 2 * k);
};

/**
 * The night's field at height `v` (0 the top, 1 the foot), the words' middle at `words` (the same units): deep down to
 * them, slowly and then faster, `NIGHT_AT_WORDS` at their middle; under them it rises to `peak` at the foot.
 */
export function nightField(v: number, words: number, peak: number): number {
  const at = Math.min(0.98, Math.max(0.05, words));
  if (v <= at) return NIGHT_TOP + (NIGHT_AT_WORDS - NIGHT_TOP) * (Math.max(0, v) / at) ** 2.4;
  return NIGHT_AT_WORDS + (peak - NIGHT_AT_WORDS) * smooth(at, 1, v);
}

/** The dawn at the foot: it breathes while the agent works. */
const peakOf = (mode: NightMode, t: number) => (mode === "working" ? 0.9 + 0.05 * Math.sin(t * 0.9) : 0.8);

/** The night's sky pixel: 3 screen pixels, as fine as the bursts it lets out. */
export const NIGHT_PIXEL = 3;

/* ---------- stars ---------- */

export interface NightStar {
  x: number;
  y: number;
  /** Its twinkle's phase and pace. */
  ph: number;
  sp: number;
  /** A big one: a small cross while it shines. */
  big: boolean;
}

/** One sky pixel in a thousand holds a star, over the dawn's last seventh (which has none). */
const STAR_SHARE = 0.001;
const STAR_FLOOR = 0.86;

/** The stars of a `w`×`h` night: on the same sky pixels at every size (the shaders' cell hash), so a resize moves none. */
export function nightStars(w: number, h: number): NightStar[] {
  const out: NightStar[] = [];
  const bottom = Math.floor(h * STAR_FLOOR);
  for (let y = 0; y < bottom; y++)
    for (let x = 0; x < w; x++) {
      if (cellHash(x, y) < 1 - STAR_SHARE) continue;
      out.push({
        x,
        y,
        ph: cellHash(x + 101, y + 37) * Math.PI * 2,
        sp: 0.5 + 1.4 * cellHash(x + 59, y + 211),
        big: cellHash(x + 13, y + 307) < 0.08,
      });
    }
  return out;
}

/** How far the pointer wakes the stars (sky pixels: 150 screen pixels), and for how long after it last moved. */
const WAKE_R = 50;
const WAKE_HOLD_S = 1.2;
const WAKE_FADE_S = 0.6;

/** How awake the stars near the pointer are (0..1): fully while it moves, fading out a moment after it stops. */
export const starWake = (f: Pick<SkyFrame, "still" | "pointer">) =>
  f.still || !f.pointer ? 0 : Math.min(1, Math.max(0, (WAKE_HOLD_S + WAKE_FADE_S - f.pointer.idle) / WAKE_FADE_S));

/** Draws the stars on the frame's dark tones only (the first four): never on a pixel agent or the dawn. */
export function drawStars(f: SkyFrame, stars: readonly NightStar[], ink: { bright: number; mid: number; dim: number }) {
  const dark = new Set(f.tones.slice(0, 4));
  const put = (x: number, y: number, c: number) => {
    if (x < 0 || y < 0 || x >= f.w || y >= f.h) return;
    const i = y * f.w + x;
    if (dark.has(f.buf[i] as number)) f.buf[i] = c;
  };
  const wake = starWake(f);
  const r2 = 1 / (WAKE_R * WAKE_R);
  for (const s of stars) {
    let tw = f.still ? 0.7 : 0.5 + 0.5 * Math.sin(f.t * s.sp + s.ph);
    if (wake && f.pointer) {
      const dx = s.x - f.pointer.x;
      const dy = s.y - f.pointer.y;
      tw = Math.min(1, tw + 0.8 * wake * Math.exp(-(dx * dx + dy * dy) * r2));
    }
    if (tw < 0.35) continue;
    put(s.x, s.y, tw > 0.85 ? ink.bright : tw > 0.6 ? ink.mid : ink.dim);
    if (s.big && tw > 0.7) {
      put(s.x - 1, s.y, ink.dim);
      put(s.x + 1, s.y, ink.dim);
      put(s.x, s.y - 1, ink.dim);
      put(s.x, s.y + 1, ink.dim);
    }
  }
}

/* ---------- the night's sky ---------- */

/** What the night reads on every frame. */
export interface NightState {
  color: AgentColorName;
  mode: NightMode;
  /** The words' middle as a share of the height (0 the top, 1 the foot); null: `NIGHT_WORDS`. */
  words: number | null;
  /** What the night holds: no pixel agent passes in front of these. */
  clear?: () => (Element | null | undefined)[];
}

/** Columns of the field's slow wave, worked out once a frame (its rows once a row): a lookup per sky pixel. */
const WAVE_N = 512;

/**
 * The night as the sky engine's options, `read` once a frame. Every number the field needs per sky pixel is worked out
 * once a frame or once a row, and the stars once a size, so a full screen's sky costs about what a small one does.
 */
export function agentNight(read: () => NightState): () => SkyOptions {
  let toneKey = "";
  let tones: string[] = [];
  let ink = { bright: 0, mid: 0, dim: 0 };
  let starKey = "";
  let stars: NightStar[] = [];
  let waveAt = Number.NaN;
  const wave = new Float32Array(WAVE_N + 1);
  return () => {
    const s = read();
    const color = s.mode === "held" ? "graphite" : s.color;
    if (color !== toneKey) {
      toneKey = color;
      tones = nightTones(color);
      const top = gradientOf(color)[0];
      ink = {
        bright: pixelOf(mix("#ffffff", top, 0.15)),
        mid: pixelOf(mix("#ffffff", top, 0.55)),
        dim: pixelOf(tones[4] as string),
      };
    }
    const working = s.mode === "working";
    const held = s.mode === "held";
    const words = s.words ?? NIGHT_WORDS;
    // A row's value, kept while the engine walks that row: this object serves one frame.
    let rowAt = Number.NaN;
    let row = 0;
    let rowWave = 0;
    return {
      pixel: NIGHT_PIXEL,
      palette: tones,
      still: held,
      speed: working ? 1 : 0.45,
      // A few of the team, rising at the sides: never in front of the screen, the dock or the words.
      sprites: held ? 0 : working ? { area: 2600, max: 6 } : { area: 6000, max: 3 },
      near: 0,
      faint: 0,
      body: tones[4],
      rise: working ? 0.75 : 0.4,
      light: held ? 0 : 0.42,
      lightR: 0.22,
      clear: s.clear,
      base: (u, v, t) => {
        if (t !== waveAt) {
          waveAt = t;
          for (let i = 0; i <= WAVE_N; i++) wave[i] = Math.sin((i / WAVE_N) * 5.3 + t * 0.11);
        }
        if (v !== rowAt) {
          rowAt = v;
          row = nightField(v, words, peakOf(s.mode, t));
          rowWave = 0.03 * Math.sin(v * 3.7 - t * 0.07 + 1.3);
        }
        return row + rowWave * (wave[(u * WAVE_N + 0.5) | 0] ?? 0);
      },
      after: (f) => {
        const key = `${f.w}x${f.h}`;
        if (key !== starKey) {
          starKey = key;
          stars = nightStars(f.w, f.h);
        }
        drawStars(f, stars, ink);
      },
    };
  };
}
