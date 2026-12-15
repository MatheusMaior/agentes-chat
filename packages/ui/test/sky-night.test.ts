import { describe, expect, test } from "bun:test";
import { setupDom } from "../testing/dom";
import { canvasPage } from "../testing/frames";

setupDom();

import { AGENT_GRADIENTS } from "../src/agent/engine.js";
import { type SkyFrame, startSky } from "../src/sky/engine";
import { contrastRatio, parseColor, pixelOf } from "../src/sky/math";
import {
  agentNight,
  drawStars,
  NIGHT_AT_WORDS,
  NIGHT_WORDS,
  type NightMode,
  nightField,
  nightStars,
  nightTones,
  starWake,
} from "../src/sky/night";

const COLORS = [...Object.keys(AGENT_GRADIENTS), "#ffff00", "#00ffff", "#ff00ff", "#ffffff"];
const lum = (c: string) => parseColor(c).reduce((a, b) => a + b, 0);

describe("the agent's night", () => {
  test("its tones climb from almost black toward the agent's deep color, never reaching it", () => {
    for (const color of COLORS) {
      const tones = nightTones(color as never);
      expect(tones).toHaveLength(8);
      for (let i = 1; i < tones.length; i++)
        expect(lum(tones[i] as string)).toBeGreaterThan(lum(tones[i - 1] as string));
      expect(lum(tones[0] as string)).toBeLessThan(60);
    }
    // Each night is its agent's: two colors never share one.
    expect(nightTones("rose")).not.toEqual(nightTones("teal"));
  });

  test("white words read on every tone, and well on those the words stand on", () => {
    for (const color of COLORS) {
      const tones = nightTones(color as never);
      for (const tone of tones) expect(contrastRatio("#ffffff", tone)).toBeGreaterThanOrEqual(4.5);
      for (const tone of tones.slice(0, 4)) expect(contrastRatio("#ffffff", tone)).toBeGreaterThanOrEqual(12);
    }
  });

  test("deep at the top, between tones 2 and 3 at the words, rising to its dawn under them", () => {
    const levels = 7;
    expect(nightField(0, 0.88, 0.8)).toBeLessThan(1 / levels);
    expect(nightField(0.88, 0.88, 0.8)).toBeCloseTo(NIGHT_AT_WORDS, 5);
    expect(NIGHT_AT_WORDS * levels).toBeGreaterThan(2);
    // The field's slow wave never lifts the words' ground to tone 3 whole.
    expect((NIGHT_AT_WORDS + 0.03) * levels).toBeLessThan(3);
    expect(nightField(1, 0.88, 0.8)).toBeCloseTo(0.8, 5);
    let last = -1;
    for (let v = 0; v <= 1; v += 0.01) {
      const f = nightField(v, 0.88, 0.9);
      expect(f).toBeGreaterThanOrEqual(last);
      last = f;
    }
  });

  test("words placed anywhere keep the field whole: no division by nothing at the top or the foot", () => {
    for (const words of [0, 0.02, 1, 1.5, -1]) {
      for (const v of [0, 0.5, 1]) expect(Number.isFinite(nightField(v, words, 0.9))).toBe(true);
    }
  });
});

describe("its stars", () => {
  test("about one sky pixel in a thousand, none in the dawn's last seventh", () => {
    const stars = nightStars(427, 267);
    const share = stars.length / (427 * 267 * 0.86);
    expect(share).toBeGreaterThan(0.0004);
    expect(share).toBeLessThan(0.002);
    for (const s of stars) expect(s.y).toBeLessThan(267 * 0.86);
  });

  test("a resize moves none: a larger night keeps every star of the smaller one where it was", () => {
    const small = nightStars(200, 120);
    const large = nightStars(300, 200);
    const at = new Set(large.map((s) => `${s.x},${s.y}`));
    for (const s of small) expect(at.has(`${s.x},${s.y}`)).toBe(true);
    expect(nightStars(200, 120)).toEqual(small);
  });

  /** A frame of the night's first tone, wider than the pointer wakes, the pointer at (px, py), still `idle` seconds. */
  const W = 200;
  const frameOf = (still: boolean, idle: number, px = 10, py = 10): SkyFrame => {
    const tones = nightTones("rose").map(pixelOf);
    return {
      buf: new Uint32Array(W * 20).fill(tones[0] as number),
      w: W,
      h: 20,
      t: 4.2,
      tones,
      still,
      pointer: { x: px, y: py, idle },
    };
  };
  const ink = { bright: pixelOf("#ffffff"), mid: pixelOf("#ffeef3"), dim: pixelOf("#401528") };
  const lit = (f: SkyFrame) => [...f.buf].filter((p) => p !== f.tones[0]).length;

  test("drawn only on the night's dark tones: never on a pixel agent or the dawn", () => {
    const f = frameOf(true, Number.POSITIVE_INFINITY);
    const stars = [
      { x: 3, y: 3, ph: 0, sp: 1, big: true },
      { x: 8, y: 3, ph: 0, sp: 1, big: true },
    ];
    f.buf[3 * W + 3] = f.tones[5] as number;
    drawStars(f, stars, ink);
    expect(f.buf[3 * W + 3]).toBe(f.tones[5] as number);
    // Held still, every star shows at one fixed moment.
    expect(f.buf[3 * W + 8]).toBe(ink.mid);
  });

  test("the pointer wakes those it passes, a moment after it stops they sleep again; never when held still", () => {
    expect(starWake(frameOf(false, 0))).toBe(1);
    expect(starWake(frameOf(false, 1.5))).toBeGreaterThan(0);
    expect(starWake(frameOf(false, 1.5))).toBeLessThan(1);
    expect(starWake(frameOf(false, 2))).toBe(0);
    expect(starWake(frameOf(true, 0))).toBe(0);
    // A star out of its twinkle (asleep) shows where the pointer is, and only there.
    const asleep = (x: number) => ({ x, y: 10, ph: -Math.PI / 2 - 4.2, sp: 1, big: false });
    const stars = [asleep(10), asleep(190)];
    const woken = frameOf(false, 0);
    drawStars(woken, stars, ink);
    expect(woken.buf[10 * W + 10]).not.toBe(woken.tones[0]);
    expect(woken.buf[10 * W + 190]).toBe(woken.tones[0] as number);
    const left = frameOf(false, 5);
    drawStars(left, stars, ink);
    expect(lit(left)).toBe(0);
  });
});

describe("the night's sky", () => {
  const state = (mode: NightMode, words: number | null = 0.9) => ({ color: "rose" as const, mode, words });

  test("held by a person: graphite, still, no agents and no light", () => {
    const o = agentNight(() => state("held"))();
    expect(o.still).toBe(true);
    expect(o.sprites).toBe(0);
    expect(o.light).toBe(0);
    expect(o.palette).toEqual(nightTones("graphite"));
  });

  test("working: more of the team, rising faster, than idle; both in the agent's color", () => {
    const working = agentNight(() => state("working"))();
    const idle = agentNight(() => state("idle"))();
    expect(working.palette).toEqual(nightTones("rose"));
    expect(idle.palette).toEqual(nightTones("rose"));
    const most = (o: typeof working) => (typeof o.sprites === "object" ? o.sprites.max : (o.sprites ?? 0));
    expect(most(working)).toBeGreaterThan(most(idle));
    expect((working.rise ?? 1) * (working.speed ?? 1)).toBeGreaterThan((idle.rise ?? 1) * (idle.speed ?? 1));
    expect(working.still).toBe(false);
    expect(working.light).toBeGreaterThan(0);
  });

  test("its field is the night's: the same value per row, with no words named at the full screen's line", () => {
    const named = agentNight(() => state("idle", NIGHT_WORDS))();
    const unnamed = agentNight(() => state("idle", null))();
    for (const v of [0, 0.3, 0.88, 1]) {
      expect(unnamed.base(0.5, v, 1)).toBeCloseTo(named.base(0.5, v, 1), 6);
      expect(Math.abs(named.base(0.25, v, 1) - nightField(v, NIGHT_WORDS, 0.8))).toBeLessThanOrEqual(0.031);
    }
  });

  test("drawn: dark at the top, its dawn at the foot, stars only above it", async () => {
    await new Promise((r) => setTimeout(r, 100));
    const page = canvasPage({ width: 600, height: 420, reduced: true });
    const stop = startSky(
      page.canvas,
      agentNight(() => state("idle")),
    );
    try {
      page.frames(100);
      const image = page.image();
      expect(image).not.toBeNull();
      if (!image) return;
      const { pixels, w, h } = image;
      const tones = nightTones("rose").map(pixelOf);
      const toneOf = (p: number) => tones.indexOf(p);
      const rowMean = (y: number) => {
        let sum = 0;
        let n = 0;
        for (let x = 0; x < w; x++) {
          const i = toneOf(pixels[y * w + x] as number);
          if (i >= 0) {
            sum += i;
            n++;
          }
        }
        return n ? sum / n : -1;
      };
      expect(rowMean(1)).toBeLessThan(1);
      expect(rowMean(h - 1)).toBeGreaterThan(4);
      // Off the palette: the stars, and the team's white eyes. None in the dawn's last rows.
      const bottom = Math.floor(h * 0.9);
      for (let y = bottom; y < h; y++)
        for (let x = 0; x < w; x++) {
          const p = pixels[y * w + x] as number;
          if (toneOf(p) < 0) expect(p).toBe(pixelOf("#ffffff"));
        }
    } finally {
      stop();
      page.frames(100);
      page.close();
    }
  });
});
