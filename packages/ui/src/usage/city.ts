import { type AgentColorName, gradientOf } from "../agent/engine.js";
import { bayerAt } from "../sky/bayer";
import { ditherIndex, mix, pixelOf } from "../sky/math";
import { cellHash } from "../sky/workspace";
import { easeOut, roundUp } from "./days";
import type { Box, Pen, PixelArt } from "./pen";

/*
 * The usage posters' city (ADR 0296, addendum of 2026-12-23): a building a day, a lit window a round number of tokens,
 * each agent's windows in its own colour, under a dithered sky and over the water.
 */

const FLOOR = "#07080f";
const BODY = "#090b14";

/** The night, from almost black to the city's own colour at the horizon. */
export function nightTones(color: AgentColorName) {
  const [top, deep] = gradientOf(color);
  return [...[0.03, 0.07, 0.13, 0.21, 0.32, 0.46, 0.62, 0.8].map((k) => mix(FLOOR, deep, k)), mix(deep, top, 0.25)];
}

/** The drawings made of whole pixels, kept: a scene that moves draws them again every frame. */
const kept = new Map<string, PixelArt>();
const KEPT = 24;
function artOf(key: string, w: number, h: number, paint: (data: Uint32Array) => void): PixelArt {
  const found = kept.get(key);
  if (found) return found;
  const art = { w, h, data: new Uint32Array(w * h) };
  paint(art.data);
  if (kept.size >= KEPT) kept.clear();
  kept.set(key, art);
  return art;
}

export interface SkyLook {
  color: AgentColorName;
  px: number;
  /** Where the city's light rises from (0 to 1 of the height), how strong, and how many stars. */
  horizon: number;
  glow: number;
  stars: number;
  /** Where words go: no stars there. */
  quiet: readonly Box[];
}

export function nightSky(pen: Pen, width: number, height: number, o: SkyLook) {
  const w = Math.ceil(width / o.px);
  const h = Math.ceil(height / o.px);
  const quiet = o.quiet.map((b) => [b.x, b.y, b.x + b.w, b.y + b.h].map((v) => Math.round(v / o.px)));
  const key = ["night", o.color, o.px, w, h, o.horizon.toFixed(3), o.glow, o.stars, ...quiet.flat()].join("|");
  const art = artOf(key, w, h, (data) => {
    const shades = nightTones(o.color);
    const tones = shades.map(pixelOf);
    const star = pixelOf(mix("#ffffff", gradientOf(o.color)[0], 0.12));
    const dim = pixelOf(mix(shades[4] ?? FLOOR, "#ffffff", 0.35));
    for (let y = 0; y < h; y++) {
      const v = Math.min(1, y / (h * o.horizon));
      for (let x = 0; x < w; x++) {
        const u = x / w;
        const f = 0.02 + o.glow * v ** 2.7 * (0.86 + 0.14 * Math.sin(u * 5.1 + 0.8)) + 0.035 * Math.sin(u * 7 + v * 4);
        const at = y * w + x;
        data[at] = tones[ditherIndex(f, tones.length - 1, x, y)] ?? 0;
        if (v >= 0.72 || cellHash(x, y) <= 1 - o.stars) continue;
        if (quiet.some(([l = 0, t = 0, r = 0, b = 0]) => x >= l && x <= r && y >= t && y <= b)) continue;
        const big = x > 1 && y > 1 && cellHash(x + 13, y + 307) < 0.1;
        data[at] = big || cellHash(x + 7, y + 3) > 0.55 ? star : dim;
        if (big) {
          data[at - 1] = dim;
          data[at - w] = dim;
        }
      }
    }
  });
  pen.pixels(art, 0, 0, o.px);
}

/** The Bayer 8×8 thresholds, for the day's and the receipt's wide, slow fades. */
const BAYER8 = (() => {
  const grow = (m: number[][]) => {
    const n = m.length;
    const step = [
      [0, 2],
      [3, 1],
    ];
    return Array.from({ length: n * 2 }, (_, y) =>
      Array.from(
        { length: n * 2 },
        (_, x) => 4 * (m[y % n]?.[x % n] ?? 0) + (step[Math.floor(y / n)]?.[Math.floor(x / n)] ?? 0),
      ),
    );
  };
  return grow(
    grow([
      [0, 2],
      [3, 1],
    ]),
  )
    .flat()
    .map((v) => (v + 0.5) / 64);
})();
export const fineBayer = (x: number, y: number) => BAYER8[(y & 7) * 8 + (x & 7)] ?? 0.5;

export const PAPER = "#fbfaf7";
const DAY_PX = 6;

/** The day: the page's own paper, the city's colour rising faintly from the horizon. */
export function dayGround(pen: Pen, width: number, height: number, base: number, color: AgentColorName) {
  const w = Math.ceil(width / DAY_PX);
  const h = Math.ceil(height / DAY_PX);
  const key = ["day", color, w, h, base].join("|");
  const art = artOf(key, w, h, (data) => {
    const [light] = gradientOf(color);
    const paper = pixelOf(PAPER);
    const faint = pixelOf(mix(PAPER, light, 0.13));
    const more = pixelOf(mix(PAPER, light, 0.24));
    const from = base * 0.62;
    for (let y = 0; y < h; y++) {
      const v = y * DAY_PX < base ? ((y * DAY_PX - from) / (base - from)) * 0.95 : 0;
      for (let x = 0; x < w; x++) {
        const t = fineBayer(x, y);
        data[y * w + x] = v > t ? (v - 0.55 > t ? more : faint) : paper;
      }
    }
  });
  pen.pixels(art, 0, 0, DAY_PX);
}

/** The receipt's ground: two tones, lighter from the top. */
export function receiptGround(pen: Pen, width: number, height: number, deep: string, light: string) {
  const w = Math.ceil(width / DAY_PX);
  const h = Math.ceil(height / DAY_PX);
  const art = artOf(["receipt", deep, light, w, h].join("|"), w, h, (data) => {
    const [a, b] = [pixelOf(deep), pixelOf(light)];
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const k = 0.95 * (1 - y / h) ** 1.5 + 0.12 * Math.sin((x / w - 0.5) * 5 + 1);
        data[y * w + x] = k > fineBayer(x, y) ? b : a;
      }
  });
  pen.pixels(art, 0, 0, DAY_PX);
}

export interface Tower {
  total: number;
  /** Who lit it, from the ground up. */
  parts: { color: readonly [string, string]; value: number }[];
}

export interface CityPlan {
  box: Box;
  cell: number;
  gap: number;
  cols: number;
  /** What one window stands for. */
  unit: number;
  pitch: number;
  width: number;
}

/** Where each building stands. `least`: a window never stands for less (1, where a window is an answer). */
export function planCity(box: Box, towers: readonly Tower[], cell: number, fill: number, least = 0): CityPlan {
  const pitch = box.w / Math.max(1, towers.length);
  const gap = Math.max(1, Math.round(cell / 4));
  // A few days share the width: a building stays a building, not a wall.
  const cols = Math.max(1, Math.min(9, Math.floor((pitch * fill + gap) / cell)));
  const rows = Math.max(1, Math.floor(box.h / cell));
  const max = Math.max(1, ...towers.map((t) => t.total));
  return { box, cell, gap, cols, pitch, unit: Math.max(least, roundUp(max / (rows * cols))), width: cols * cell - gap };
}
export const towerLeft = (p: CityPlan, i: number) => Math.round(p.box.x + p.pitch * i + (p.pitch - p.width) / 2);
export const towerTop = (p: CityPlan, total: number) =>
  p.box.y + p.box.h - Math.ceil(Math.round(total / p.unit) / p.cols) * p.cell;

/** The buildings, `reveal` of the way up (0 to 1). By day their windows stand on the paper; at night, on their walls. */
export function paintCity(pen: Pen, plan: CityPlan, towers: readonly Tower[], reveal: number, day: boolean) {
  const { box, cell, gap, cols, unit } = plan;
  const base = box.y + box.h;
  const size = cell - gap;
  const walls: number[] = [];
  const windows = new Map<string, number[]>();
  const light = (color: string, x: number, y: number) => {
    const list = windows.get(color);
    if (list) list.push(x, y, size, size);
    else windows.set(color, [x, y, size, size]);
  };
  towers.forEach((tower, i) => {
    const n = tower.total > 0 ? Math.max(1, Math.round(tower.total / unit)) : 0;
    if (n === 0) return;
    const x = towerLeft(plan, i);
    const own = easeOut(reveal * 1.9 - (i / towers.length) * 0.9);
    const lit = Math.round(n * own);
    // Half of them end their last floor from the right: a street, not a chart.
    const flip = cellHash(i + 5, 91) > 0.5;
    if (!day) {
      const rows = Math.ceil(n / cols);
      const full = Math.floor(n / cols);
      const up = Math.ceil(rows * own);
      const solid = Math.min(full, up);
      if (solid > 0) walls.push(x - gap, base - solid * cell - gap, plan.width + 2 * gap, solid * cell + gap);
      if (up > full) {
        const w = (n - full * cols) * cell + gap;
        walls.push(flip ? x + plan.width + gap - w : x - gap, base - rows * cell - gap, w, cell + gap);
      }
    }
    let from = 0;
    let sum = 0;
    tower.parts.forEach((part, p) => {
      sum += part.value;
      const to = Math.min(lit, Math.round((sum / tower.total) * n));
      const tones = windowTones(part.color, p, day);
      for (let k = from; k < to; k++) {
        const col = k % cols;
        const row = Math.floor(k / cols);
        const r = cellHash(i * 31 + col, row * 17 + 3);
        const tone = tones[r < 0.52 ? 0 : r < 0.8 ? 1 : r < 0.87 ? 2 : 3] ?? part.color[0];
        light(tone, x + (flip ? cols - 1 - col : col) * cell, base - (row + 1) * cell);
      }
      from = Math.max(from, to);
    });
  });
  if (walls.length > 0) pen.rects(walls, BODY);
  for (const [color, rects] of windows) pen.rects(rects, color);
}

/** One agent lighter, the next deeper: two neighbours stay apart without their hues. */
function windowTones([light, deep]: readonly [string, string], i: number, day: boolean): string[] {
  if (day) {
    const k = i % 2 ? 0.96 : 0.2;
    const tone = mix(light, deep, k);
    return [tone, tone, tone, mix(light, deep, k - 0.16)];
  }
  const step = i % 2 ? 0.56 : -0.08;
  const tone = (k: number) => (k < 0 ? mix(light, "#ffffff", -k) : mix(light, deep, Math.min(1, k)));
  return [tone(0.22 + step), tone(step), mix(light, "#ffffff", 0.5), tone(0.5 + step)];
}

const WATER_PX = 5;
/** The city in the water: the same picture upside down, frayed in rows, under a veil the words read on. */
export function paintWater(pen: Pen, box: Box, color: AgentColorName, strength: number, veil: string) {
  const shot = pen.shot();
  const rows = Math.ceil(box.h / WATER_PX);
  pen.rect(box.x, box.y, box.w, box.h, nightTones(color)[1] ?? FLOOR);
  pen.group({ clip: box }, () => {
    for (let r = 0; r < rows; r++) {
      const from = box.y - (r + 1) * WATER_PX * 1.6;
      if (from < 0) break;
      const shift = Math.round(Math.sin(r * 1.7) * (0.6 + r / 9)) * WATER_PX;
      pen.stamp(
        shot,
        { x: box.x, y: from, w: box.w, h: WATER_PX },
        { x: box.x + shift, y: box.y + r * WATER_PX, w: box.w, h: WATER_PX },
        strength * (1 - r / rows) ** 1.3 * (r % 2 ? 0.62 : 1),
      );
    }
  });
  pen.rect(box.x, box.y, box.w, box.h, veil);
}

/** A crescent of whole pixels around (cx, cy). */
export function paintMoon(pen: Pen, cx: number, cy: number, radius: number, px: number) {
  const n = Math.ceil(radius / px);
  const [lit, shade]: [number[], number[]] = [[], []];
  for (let y = -n; y <= n; y++)
    for (let x = -n; x <= n; x++) {
      const d = Math.hypot(x + 0.5, y + 0.5) / n;
      if (d > 1 || Math.hypot(x + 0.5 + n * 0.64, y + 0.5 - n * 0.18) / n < 0.98) continue;
      (bayerAt(x + 64, y + 64) < (1 - d) * 1.5 + 0.35 ? lit : shade).push(cx + x * px, cy + y * px, px, px);
    }
  pen.rects(lit, "#fdf8e6");
  pen.rects(shade, "#d9d3f0");
}
