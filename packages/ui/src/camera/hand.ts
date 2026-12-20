/**
 * An agent's raised hand, the pixel hand: an open palm with its thumb toward the face, on the body's own dither grid
 * so its pixels are the face's size. It slides out from behind the body's right side and stops beside the top of its
 * head, bobbing a cell now and then, the face glancing at it. The camera draws it (`drawHandBehind`), the camera-off
 * tile and the marks draw the same sprite (`PixelHand`). No DOM here.
 */
import { type AgentColorName, bodyTones, ditherCells } from "../agent/engine.js";

/** o outline, a skin, h light, d the shade between the fingers. */
export const HAND = [
  "...oo.oo.oo.",
  "..ohaohaohao",
  "..oaaoaaoaao",
  "..oaaoaaoaao",
  ".ooaaoaaoaao",
  "oaoaaaaaaado",
  "oaaaaaaaaado",
  ".oaaaaaaaado",
  "..oaaaaaado.",
  "...oaaaaao..",
  "....ooooo...",
] as const;
export const HAND_COLS = 12;
export const HAND_ROWS = HAND.length;

/** The colour of a cell of `HAND` in an agent's tones. */
export const handInk = (tones: readonly string[], ch: string) =>
  (ch === "o" ? tones[0] : ch === "h" ? tones[4] : ch === "d" ? tones[2] : tones[3]) as string;

/** The hand's cells as one rectangle list per colour, for a picture of it (an SVG path, a Skia path). */
export function handCells(color: AgentColorName): { ink: string; cells: [number, number][] }[] {
  const tones = bodyTones(color) as string[];
  const by = new Map<string, [number, number][]>();
  HAND.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      const ch = row[x] as string;
      if (ch === ".") continue;
      const ink = handInk(tones, ch);
      by.set(ink, [...(by.get(ink) ?? []), [x, y]]);
    }
  });
  return [...by].map(([ink, cells]) => ({ ink, cells }));
}

/** A hand going up or coming down: since `at` (ms on the caller's clock). */
export interface HandMotion {
  up: boolean;
  at: number;
}
export const HAND_UP_MS = 500;
export const HAND_DOWN_MS = 350;

/**
 * The hand after the call said it is `up` (or not) at `now`: unchanged, the same object. A hand that is already up
 * when first seen (`prev` undefined) shows up at once, never rising for someone who joins late.
 */
export function handAfter(prev: HandMotion | null | undefined, up: boolean, now: number): HandMotion | null {
  if (prev === undefined) return up ? { up, at: now - HAND_UP_MS } : null;
  if ((prev?.up ?? false) === up) return prev;
  return { up, at: now };
}

/** 0..1: how far up the hand is at `now`; `still` (reduced motion): all the way, or not at all, at once. */
export function handLevel(h: HandMotion | null | undefined, now: number, still = false): number {
  if (!h) return 0;
  if (still) return h.up ? 1 : 0;
  return h.up
    ? Math.min(1, Math.max(0, (now - h.at) / HAND_UP_MS))
    : Math.max(0, 1 - Math.max(0, now - h.at) / HAND_DOWN_MS);
}

const easeOut = (k: number) => 1 - (1 - Math.min(1, Math.max(0, k))) ** 3;

/** Where the face looks while its hand is `k` up: toward the hand, up and to its right. */
export const handGaze = (k: number): [number, number] => [0.3 * easeOut(k), -0.3 * easeOut(k)];

/**
 * The hand on the actor's canvas before the body is drawn on it, so it comes out from behind it. `pad` the actor's
 * margin, `s` the body's size, `k` 0..1 how far up, `t` the clock in seconds (0: still, no bob).
 */
export function drawHandBehind(
  a: CanvasRenderingContext2D,
  pad: number,
  s: number,
  k: number,
  color: AgentColorName,
  t: number,
) {
  const tones = bodyTones(color) as string[];
  const p = s / ditherCells(s);
  const snap = (v: number) => pad + Math.round(v / p) * p;
  const u = easeOut(k);
  const bob = t && k >= 1 ? Math.round(Math.sin(t * 2.6) * 0.62) : 0;
  const x = snap(s - 11 * p + 9 * p * u);
  const y = snap(s * 0.34 - (s * 0.34 + 4 * p) * u) + bob * p;
  HAND.forEach((row, r) => {
    for (let c = 0; c < row.length; c++) {
      const ch = row[c] as string;
      if (ch === ".") continue;
      a.fillStyle = handInk(tones, ch);
      const x0 = Math.round(x + c * p);
      const y0 = Math.round(y + r * p);
      a.fillRect(x0, y0, Math.round(x + (c + 1) * p) - x0 + 0.5, Math.round(y + (r + 1) * p) - y0 + 0.5);
    }
  });
}

/** The margin the actor's canvas needs round the body: a raised hand reaches half a body past its side. */
export const actorPad = (s: number, hand: boolean) => Math.ceil(s * (hand ? 0.55 : 0.25));
