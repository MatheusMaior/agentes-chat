import { expect, test } from "bun:test";
import { WORK_AURA, workAuraColors, workAuraWidth } from "@agenteschat/ui/agent/aura";
import { groupAir, groupBlocks } from "@agenteschat/ui/agent/group";
import { auraLayout, auraNumbers, auraOf, blockAura, tileAura } from "../src/agent/aura-layout";
import { argb } from "../src/agent/drawing-numbers";

test("a custom aura on a framed face stays centred", () => {
  const aura = auraLayout(40, 36);
  expect(aura.width).toBe(workAuraWidth(36));
  expect(aura.left + aura.box / 2).toBe(20);
  expect(aura.top + aura.box / 2).toBe(20);
});

test("a face's aura is a line right outside its tile, corners and all, round when the tile is", () => {
  for (const side of [24, 28, 50]) {
    const { width, box } = auraLayout(side, side);
    for (const round of [false, true]) {
      const { inner, outer } = tileAura(side, width, box, round);
      const corner = round ? side / 2 : side * 0.3;
      expect(inner).toEqual({
        x: (box - side) / 2,
        y: (box - side) / 2,
        width: side,
        height: side,
        corners: [corner, corner, corner, corner],
      });
      expect(outer.x).toBeCloseTo(inner.x - width);
      expect(outer.width).toBeCloseTo(side + width * 2);
      for (const c of outer.corners) expect(c).toBeCloseTo(corner + width);
      // Its smoothed edge has a point to spare in the box.
      expect(outer.x).toBeGreaterThanOrEqual(1);
    }
  }
});

test("Android's own view gets an aura as numbers, in the order it reads them", () => {
  const edges = tileAura(28, 2, 34, false);
  const aura = auraOf("teal", true, edges, 17, 17, 1.4);
  const n = auraNumbers(aura);
  const tones = workAuraColors("teal", true);
  expect(n.slice(0, 8)).toEqual([edges.outer.x, edges.outer.y, 32, 32, ...edges.outer.corners]);
  expect(n.slice(8, 16)).toEqual([edges.inner.x, edges.inner.y, 28, 28, ...edges.inner.corners]);
  expect(n.slice(16, 22)).toEqual([17, 17, 1.4, WORK_AURA.lap, ...WORK_AURA.breathe]);
  expect(n.slice(22, 25)).toEqual([argb(tones.glow), WORK_AURA.glow, WORK_AURA.stillGlow]);
  // The light: where each colour stands on the turn, from nothing at its trail's end to its whole head.
  expect(n[25]).toBe(aura.stops.length);
  const stops = n.slice(26);
  expect(stops).toHaveLength(aura.stops.length * 2);
  expect(stops.filter((_, i) => i % 2 === 0)).toEqual(aura.stops.map((s) => s.at));
  expect(stops[1]).toBe(argb(tones.tail) & 0xffffff);
  expect(stops.at(-1)).toBe(argb(tones.head));
});

test("a group's agent at work wears its aura round its own block, never over its neighbour", () => {
  for (const [side, px] of [
    [30, 3],
    [32, 2.625],
    [50, 3],
    [88, 3],
  ] as const) {
    const air = groupAir(side, px);
    for (const n of [1, 2, 3, 4]) {
      const blocks = groupBlocks(n, side, px);
      for (const [i, block] of blocks.entries()) {
        const { width, inner, outer } = blockAura(block, air);
        // It starts on the block's edge, corners and all, and grows by its line on every side.
        expect(inner).toEqual({
          x: block.left,
          y: block.top,
          width: block.width,
          height: block.height,
          corners: block.corners,
        });
        expect(outer.width - inner.width).toBeCloseTo(width * 2);
        for (const c of [0, 1, 2, 3] as const) expect(outer.corners[c]).toBeCloseTo((block.corners[c] ?? 0) + width);
        expect(width).toBeGreaterThan(0);
        for (const [j, other] of blocks.entries()) {
          if (i === j) continue;
          const over =
            Math.min(outer.x + outer.width, other.left + other.width) - Math.max(outer.x, other.left) > 1e-6 &&
            Math.min(outer.y + outer.height, other.top + other.height) - Math.max(outer.y, other.top) > 1e-6;
          expect(over).toBe(false);
        }
      }
    }
  }
});
