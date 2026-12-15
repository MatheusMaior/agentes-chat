import { expect, test } from "bun:test";
import { groupCell } from "../src/agent/group";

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
