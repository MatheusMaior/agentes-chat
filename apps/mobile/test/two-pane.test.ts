import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { activeFold, foldInside, paneFrames } from "../src/ui/two-pane";

describe("two panes on a wide window (ADR 0212)", () => {
  test("with no fold: the list's share, the hairline, then the detail takes the rest", () => {
    // 40% of 600 is 240: the list's narrowest.
    expect(paneFrames(600, null)).toEqual({ list: { x: 0, width: 300 }, gap: 1, detail: { x: 301, width: 299 } });
    // 40% of 850 is 340, between the two.
    expect(paneFrames(850, null)).toEqual({ list: { x: 0, width: 340 }, gap: 1, detail: { x: 341, width: 509 } });
    // To the point: 40% of 801 is 320.4.
    expect(paneFrames(801, null).list.width).toBe(320);
    // 40% of 1200 is 480: the list's widest.
    expect(paneFrames(1200, null)).toEqual({ list: { x: 0, width: 380 }, gap: 1, detail: { x: 381, width: 819 } });
  });

  test("a fold inside the row: the list ends where it starts, the detail starts where it ends", () => {
    expect(paneFrames(960, { x: 460, width: 40 })).toEqual({
      list: { x: 0, width: 460 },
      gap: 40,
      detail: { x: 500, width: 460 },
    });
    // A row that doesn't start at the screen's edge sees the fold off its middle, in its own points.
    expect(paneFrames(800, { x: 300.5, width: 40 })).toEqual({
      list: { x: 0, width: 300.5 },
      gap: 40,
      detail: { x: 340.5, width: 459.5 },
    });
  });

  test("a fold at an edge of the row or outside it divides nothing: the list's share again", () => {
    const plain = paneFrames(960, null);
    const outside = [
      { x: 0, width: 40 },
      { x: -40, width: 40 },
      { x: 920, width: 40 },
      { x: 960, width: 40 },
      { x: 1200, width: 40 },
    ];
    for (const fold of outside) {
      expect(foldInside(960, fold)).toBe(false);
      expect(paneFrames(960, fold)).toEqual(plain);
    }
    expect(foldInside(960, { x: 460, width: 40 })).toBe(true);
    expect(foldInside(960, null)).toBe(false);
  });

  test("no width is ever negative, and the list is never wider than the row", () => {
    for (const width of [-10, 0, 120, 299, 300, 301, 600]) {
      const { list, gap, detail } = paneFrames(width, null);
      expect([list.width, gap, detail.width].every((w) => w >= 0)).toBe(true);
      expect(list.width).toBeLessThanOrEqual(Math.max(0, width));
    }
    expect(paneFrames(0, null)).toEqual({ list: { x: 0, width: 0 }, gap: 1, detail: { x: 1, width: 0 } });
    expect(paneFrames(120, null)).toEqual({ list: { x: 0, width: 120 }, gap: 1, detail: { x: 121, width: 0 } });
  });

  test("only an active fold moves the panes: opened flat it is reported, inactive", () => {
    expect(activeFold(null)).toBeNull();
    expect(activeFold(undefined)).toBeNull();
    expect(activeFold({ x: 460, y: 0, width: 40, height: 700, active: false })).toBeNull();
    expect(activeFold({ x: 460, y: 0, width: 40, height: 700, active: true })).toEqual({ x: 460, width: 40 });
  });
});

describe("the readable column on a large screen", () => {
  test("content stays at most READABLE_MAX wide, centred; nothing changes on a phone or a narrow pane", async () => {
    const { READABLE_MAX, readableSide } = await import("../src/ui/readable");
    expect(readableSide(430)).toBe(0);
    expect(readableSide(READABLE_MAX)).toBe(0);
    expect(readableSide(1024)).toBe(152);
    expect(readableSide(1366)).toBe(323);
    // The page components keep their content in it; covers stay edge to edge.
    const read = (f: string) => readFileSync(join(import.meta.dir, "../src", f), "utf8");
    expect(read("features/shared/PushedLargeTitle.tsx")).toContain("<ReadableColumn>{children}</ReadableColumn>");
    expect(read("ui/LargeTitleScreen.tsx")).toContain("<ReadableColumn>{children}</ReadableColumn>");
    expect(read("features/settings/parts.tsx")).toContain("paddingHorizontal: BODY_SIDE + side");
    // The screens before the app (sign-in, sign-up, invites, the first run, the server's address): the sky edge to edge.
    expect(read("ui/auth/AuthScaffold.tsx")).toContain("paddingHorizontal: 16 + side");
    expect(read("features/agents/AgentProfileScreen.tsx")).toContain("<View style={[styles.prof, sides]}>");
  });
});
