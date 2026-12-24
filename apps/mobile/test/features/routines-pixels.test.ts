import { describe, expect, test } from "bun:test";
import { AGENT_GRADIENTS } from "@agenteschat/ui/agent/engine";
import { type RunPixel, STRIP_ROWS, stripCells, stripRunAt, stripWidth } from "../../src/features/routines/run-pixels";

const tones = { raised: "#ffffff", danger: "#b42a20", warn: "#9a5b00", dot: "#cfcfc9" };
type Runs = { color: string; cells: number[] }[];
const count = (runs: Runs) => runs.reduce((n, r) => n + r.cells.length / 2, 0);
const cellsOf = (runs: Runs, color: string) =>
  runs.filter((r) => r.color === color).reduce((n, r) => n + r.cells.length / 2, 0);
const xsOf = (runs: Runs, keep: (color: string) => boolean) =>
  runs.filter((r) => keep(r.color)).flatMap((r) => r.cells.filter((_, i) => i % 2 === 0));
const inside = (runs: Runs, w: number, h: number) =>
  runs.every((r) => r.cells.every((v, i) => v >= 0 && v < (i % 2 === 0 ? w : h)));

const AT = "2026-10-28T12:00:00.000Z";
const px = (status: RunPixel["status"], weight?: number): RunPixel =>
  weight === undefined ? { status, at: AT } : { status, weight, at: AT };
const SLOTS = 14;
const W = stripWidth(SLOTS);

describe("a routine's last runs as a pixel strip (the web's RunStrip as cells)", () => {
  test("a tap picks the run under the finger, else the nearest drawn one; the newest slot is the run at work", () => {
    // A slot is 8 points: 2 runs sit in the last two slots (12 and 13), oldest left.
    expect(stripRunAt(13 * 8 + 3, 2, SLOTS, false)).toBe(0);
    expect(stripRunAt(12 * 8 + 3, 2, SLOTS, false)).toBe(1);
    expect(stripRunAt(0, 2, SLOTS, false)).toBe(1);
    expect(stripRunAt(13 * 8 + 3, 2, SLOTS, true)).toBe(-1);
    expect(stripRunAt(12 * 8 + 3, 2, SLOTS, true)).toBe(0);
    expect(stripRunAt(40, 0, SLOTS, false)).toBeNull();
    expect(stripRunAt(40, 30, SLOTS, false)).toBe(13 - 5);
  });

  test("14 slots of 3 cells and a gap: 55 cells wide, 10 rows; no runs is a dotted line", () => {
    expect(W).toBe(55);
    const runs = stripCells([], "sky", tones, { slots: SLOTS });
    expect(count(runs)).toBe(14);
    expect(cellsOf(runs, tones.dot)).toBe(14);
    expect(inside(runs, W, STRIP_ROWS)).toBe(true);
  });

  test("a run that told people is as tall as its cost; nothing new a stub; a failure the whole column", () => {
    expect(count(stripCells([px("ok", 1)], "violet", tones, { slots: SLOTS }))).toBe(13 + 3 * 10);
    expect(count(stripCells([px("ok", 0)], "violet", tones, { slots: SLOTS }))).toBe(13 + 3 * 4);
    expect(count(stripCells([px("ok")], "violet", tones, { slots: SLOTS }))).toBe(13 + 3 * 10);
    expect(count(stripCells([px("silent")], "violet", tones, { slots: SLOTS }))).toBe(13 + 3 * 2);
    const failed = stripCells([px("failed")], "violet", tones, { slots: SLOTS });
    expect(cellsOf(failed, tones.danger)).toBeGreaterThan(0);
    expect(count(failed)).toBe(13 + 3 * 10);
    const skipped = stripCells([px("skipped")], "violet", tones, { slots: SLOTS });
    expect(cellsOf(skipped, tones.warn)).toBeGreaterThan(0);
    expect(count(skipped)).toBe(13 + 3 * 4);
    // The agent's own tones never draw a failure, and a failure never takes them.
    expect(cellsOf(stripCells([px("ok")], "violet", tones, { slots: SLOTS }), tones.danger)).toBe(0);
  });

  test("newest on the right; only the last 14 fit", () => {
    const runs = stripCells([px("failed"), px("ok")], "green", tones, { slots: SLOTS });
    expect(Math.min(...xsOf(runs, (c) => c === tones.danger))).toBe(52);
    const full = stripCells(
      Array.from({ length: 20 }, () => px("ok", 1)),
      "green",
      tones,
      { slots: SLOTS },
    );
    expect(count(full)).toBe(14 * 30);
    expect(cellsOf(full, tones.dot)).toBe(0);
    expect(inside(full, W, STRIP_ROWS)).toBe(true);
  });

  test("a run at work flickers in the newest slot, in the sky's light", () => {
    const working = stripCells([], "sky", tones, { slots: SLOTS, running: true, t: 0 });
    expect(cellsOf(working, tones.dot)).toBe(13);
    // At t = 0 the column is 7 cells tall, 5 of its 21 cells left out by the flicker.
    expect(count(working)).toBe(13 + 16);
    const sky = new Set<string>(AGENT_GRADIENTS.sky);
    expect(Math.min(...xsOf(working, (c) => c !== tones.dot))).toBe(52);
    expect(working.some((r) => sky.has(r.color))).toBe(true);
    const withOne = stripCells([px("ok", 1)], "sky", tones, { slots: SLOTS, running: true, t: 0 });
    expect(count(withOne)).toBe(12 + 30 + 16);
    expect(inside(withOne, W, STRIP_ROWS)).toBe(true);
  });
});
