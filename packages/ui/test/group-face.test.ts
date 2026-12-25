import { expect, test } from "bun:test";
import { bodyTones, type Ctx2D, drawBlock, EYE_COLOR } from "../src/agent/engine.js";
import { groupAir, groupBlocks, groupCell } from "../src/agent/group";

test("a pair shares a background, meeting at the shoulders without covering either face's centre", () => {
  const first = groupCell(2, 0, 40);
  const second = groupCell(2, 1, 40);
  expect(first.width).toBe(second.width);
  expect(first.height).toBe(second.height);
  expect(second.top).toBeGreaterThan(first.top);
  expect(second.left).toBeLessThan(first.left + first.width);
  expect(second.left).toBeGreaterThan(first.left + first.width * 0.75);
  expect(second.top + second.height).toBeLessThan(40);
  expect(second.left + second.width).toBeLessThan(40);
});

test("the mosaic fills every tile with no gaps or overlaps on either platform", () => {
  for (const side of [18, 25, 32, 40, 48, 64, 88, 100]) {
    for (const n of [1, 3, 4]) {
      const cells = Array.from({ length: n }, (_, i) => groupCell(n, i, side));
      expect(cells.reduce((area, c) => area + c.width * c.height, 0)).toBe(side * side);
      for (const [i, c] of cells.entries()) {
        expect(c.left + c.width).toBeLessThanOrEqual(side);
        expect(c.top + c.height).toBeLessThanOrEqual(side);
        for (const other of cells.slice(0, i)) {
          expect(
            c.left >= other.left + other.width || c.top >= other.top + other.height || other.left >= c.left + c.width,
          ).toBe(true);
        }
      }
    }
  }
  expect(groupCell(3, 0, 40)).toEqual({ left: 0, top: 0, width: 20, height: 40 });
  expect(groupCell(4, 3, 40)).toEqual({ left: 20, top: 20, width: 20, height: 20 });
});

/** Every size the phone draws a group at, on its screens' own pixels. */
const DRAWN = [18, 28, 30, 32, 40, 50, 64, 88].flatMap((side) => [1.5, 2, 2.625, 3].map((px) => [side, px] as const));

test("a group's blocks fill the square but for the air between them, every edge on a whole pixel", () => {
  for (const [side, px] of DRAWN) {
    const S = Math.round(side * px);
    const air = Math.round(groupAir(side, px) * px);
    expect(air).toBeGreaterThanOrEqual(2);
    for (const n of [1, 2, 3, 4]) {
      const blocks = groupBlocks(n, side, px).map((b) => ({
        x: b.left * px,
        y: b.top * px,
        w: b.width * px,
        h: b.height * px,
      }));
      expect(blocks).toHaveLength(n);
      for (const [i, b] of blocks.entries()) {
        for (const v of Object.values(b)) expect(Math.abs(v - Math.round(v))).toBeLessThan(1e-6);
        expect(b.x + b.w).toBeLessThanOrEqual(S + 1e-6);
        expect(b.y + b.h).toBeLessThanOrEqual(S + 1e-6);
        // Exactly the air to each neighbour, and never over one.
        for (const o of blocks.slice(0, i)) {
          const gap = Math.max(b.x - (o.x + o.w), o.x - (b.x + b.w), b.y - (o.y + o.h), o.y - (b.y + b.h));
          expect(Math.round(gap)).toBe(air);
        }
      }
    }
  }
});

test("two stand side by side, three are a tall one and two squares, four a grid, none a pixel off its neighbour", () => {
  const shape = (n: number) => groupBlocks(n, 50, 3).map((b) => (b.height > b.width * 1.4 ? "tall" : "square"));
  expect(shape(1)).toEqual(["square"]);
  expect(shape(2)).toEqual(["tall", "tall"]);
  expect(shape(3)).toEqual(["tall", "square", "square"]);
  expect(shape(4)).toEqual(["square", "square", "square", "square"]);
  const [a, b] = groupBlocks(2, 50, 3);
  expect(Math.abs((a?.width ?? 0) - (b?.width ?? 0))).toBeLessThanOrEqual(1 / 3 + 1e-6);
});

test("the square keeps a face's corners and the ones where blocks meet are small", () => {
  const [first, second, third, fourth] = groupBlocks(4, 50, 3);
  const [outer, inner] = [15, 4.5];
  expect(first?.corners).toEqual([outer, inner, inner, inner]);
  expect(second?.corners).toEqual([inner, outer, inner, inner]);
  expect(third?.corners).toEqual([inner, inner, inner, outer]);
  expect(fourth?.corners).toEqual([inner, inner, outer, inner]);
  // A tall one has both corners of its side.
  expect(groupBlocks(2, 50, 3)[0]?.corners).toEqual([outer, inner, inner, outer]);
  expect(groupBlocks(1, 50, 3)[0]?.corners).toEqual([outer, outer, outer, outer]);
});

/** What `drawBlock` fills, as rectangles, and the ovals its eyes are made of. */
function drawn(w: number, h: number, eyes = "round") {
  const rects: { x: number; y: number; w: number; h: number; color: string }[] = [];
  const inks = new Set<string>();
  const ctx: Record<string, unknown> = { fillStyle: "", strokeStyle: "" };
  for (const op of ["save", "restore", "beginPath", "closePath", "roundRect", "clip", "ellipse", "moveTo", "lineTo"])
    ctx[op] = () => undefined;
  for (const op of ["bezierCurveTo", "quadraticCurveTo", "translate", "scale"]) ctx[op] = () => undefined;
  ctx.fill = () => inks.add(ctx.fillStyle as string);
  ctx.stroke = () => inks.add(ctx.strokeStyle as string);
  ctx.fillRect = (x: number, y: number, rw: number, rh: number) =>
    rects.push({ x, y, w: rw, h: rh, color: ctx.fillStyle as string });
  drawBlock(ctx as unknown as Ctx2D, 0, 0, w, h, { color: "teal", eyes });
  return { rects, inks };
}

test("an agent fills its whole block in its own tones, lit from the top, with its white eyes", () => {
  const tones = bodyTones("teal");
  for (const [w, h] of [
    [72, 72],
    [72, 150],
    [21, 21],
    [21, 45],
  ] as const) {
    const { rects, inks } = drawn(w, h);
    expect([...inks]).toEqual([EYE_COLOR]);
    // Every pixel of the block, once.
    const seen = new Uint8Array(w * h);
    for (const r of rects) {
      expect(tones.slice(1)).toContain(r.color);
      for (let y = r.y; y < Math.min(h, r.y + r.h); y++)
        for (let x = r.x; x < Math.min(w, r.x + r.w); x++) seen[y * w + x] = (seen[y * w + x] ?? 0) + 1;
    }
    expect(seen.every((n) => n === 1)).toBe(true);
    const at = (y: number) => rects.find((r) => r.x === 0 && r.y <= y && y < r.y + r.h)?.color ?? "";
    expect(tones.indexOf(at(0))).toBeGreaterThan(tones.indexOf(at(h - 1)));
  }
});
