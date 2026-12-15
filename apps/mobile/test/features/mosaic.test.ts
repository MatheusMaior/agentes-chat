import { describe, expect, test } from "bun:test";
import { ALBUM_TILES } from "@agenteschat/client/lib/artifacts";
import { fileRoute } from "../../src/features/files/logic";
import { albumLayout } from "../../src/features/files/mosaic";

describe("the album in a message", () => {
  test("pairs share one row, a trio leads with a large photo, the rest read left to right", () => {
    const pair = albumLayout(2, 300);
    expect(pair.cells).toEqual([
      { left: 0, top: 0, width: 149, height: 168 },
      { left: 151, top: 0, width: 149, height: 168 },
    ]);
    const trio = albumLayout(3, 300);
    expect(trio.cells).toEqual([
      { left: 0, top: 0, width: 179, height: 210 },
      { left: 181, top: 0, width: 119, height: 104 },
      { left: 181, top: 106, width: 119, height: 104 },
    ]);
    const grid = albumLayout(4, 300);
    expect(grid.cells.map(({ left, top }) => [left, top])).toEqual([
      [0, 0],
      [151, 0],
      [0, 127],
      [151, 127],
    ]);
    expect(albumLayout(40, 300).cells).toEqual(grid.cells);
  });

  test("cropped photos fill the frame, with a single two-point seam and room to tap each", () => {
    for (const width of [160, 199, 241.5, 279, 299, 300]) {
      for (const n of [2, 3, 4, 5, 7, 50]) {
        const { height, cells, more } = albumLayout(n, width);
        expect(cells.length).toEqual(Math.min(n, ALBUM_TILES));
        expect(cells.length + more).toBe(n);
        for (const cell of cells) {
          expect(Math.min(cell.width, cell.height)).toBeGreaterThanOrEqual(48);
          expect(cell.left === 0 || cell.left + cell.width === width).toBe(true);
          expect(cell.top === 0 || cell.top + cell.height === height).toBe(true);
          for (const other of cells) {
            if (cell === other) continue;
            const gap = Math.max(
              cell.left - other.left - other.width,
              other.left - cell.left - cell.width,
              cell.top - other.top - other.height,
              other.top - cell.top - cell.height,
            );
            expect(gap).toBe(2);
          }
        }
      }
    }
  });

  test("every visible cell opens its own picture, with even the folded pictures still in order", () => {
    const files = Array.from({ length: 9 }, (_, i) => ({ id: String(i), title: "Photo", contentType: "image/jpeg" }));
    for (const [i, file] of files.slice(0, ALBUM_TILES).entries()) {
      const route = fileRoute(file, files);
      expect(route.pathname).toBe("/images");
      if (route.pathname === "/images") {
        expect(route.params.at).toBe(String(i));
        expect(route.params.files.split(",")).toHaveLength(files.length);
      }
    }
  });
});
