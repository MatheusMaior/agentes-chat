import { describe, expect, test } from "bun:test";
import { viewerToolbar } from "../src/features/files/logic";
import {
  activeWindowFold,
  besideFold,
  FOLD_GAP,
  foldRoom,
  insetPastFold,
  NO_FOLD,
  padPastFold,
  sameWindowFold,
  sidesPastFold,
  TOAST_SIDE,
  toastInsets,
  windowFoldOf,
} from "../src/ui/fold-room";

/** The inner display folded like a book: a window 960 wide, the curve 40 wide in its middle. */
const WIDTH = 960;
const FOLD = { x: 460, width: 40 };
const report = (fold: { x: number; width: number }, active: boolean) => ({ ...fold, y: 0, height: 700, active });

describe("the window's fold (ADR 0212)", () => {
  test("a report's fold in the window's points: none, there but inactive (opened flat), or active", () => {
    expect(NO_FOLD).toEqual({ fold: null, active: false, hasFold: false });
    expect(windowFoldOf(null)).toBe(NO_FOLD);
    expect(windowFoldOf(undefined)).toBe(NO_FOLD);
    // Opened flat the region is reported inactive and without width: the device has a fold all the same.
    expect(windowFoldOf(report({ x: 480, width: 0 }, false))).toEqual({
      fold: { x: 480, width: 0 },
      active: false,
      hasFold: true,
    });
    expect(windowFoldOf(report(FOLD, true))).toEqual({ fold: FOLD, active: true, hasFold: true });
  });

  test("only an active fold moves anything", () => {
    expect(activeWindowFold(NO_FOLD)).toBeNull();
    expect(activeWindowFold({ fold: FOLD, active: false, hasFold: true })).toBeNull();
    expect(activeWindowFold({ fold: FOLD, active: true, hasFold: true })).toBe(FOLD);
  });

  test("a report that changed only the size class reads as the same fold, anything else does not", () => {
    const folded = windowFoldOf(report(FOLD, true));
    expect(sameWindowFold(folded, windowFoldOf(report(FOLD, true)))).toBe(true);
    expect(sameWindowFold(NO_FOLD, windowFoldOf(null))).toBe(true);
    expect(sameWindowFold(folded, windowFoldOf(report(FOLD, false)))).toBe(false);
    expect(sameWindowFold(folded, windowFoldOf(report({ x: 461, width: 40 }, true)))).toBe(false);
    expect(sameWindowFold(folded, windowFoldOf(report({ x: 460, width: 38 }, true)))).toBe(false);
    expect(sameWindowFold(folded, NO_FOLD)).toBe(false);
    expect(sameWindowFold(NO_FOLD, windowFoldOf(report({ x: 0, width: 0 }, false)))).toBe(false);
  });
});

describe("the room past the fold (ADR 0212)", () => {
  test("folded like a book, the trailing side: from the fold's end to the window's", () => {
    expect(foldRoom(WIDTH, FOLD)).toEqual({ left: 500, right: 0, side: "trailing" });
    // Two sides equal to the point, whatever their fractions: the trailing one.
    expect(foldRoom(WIDTH, { x: 459.5, width: 41 })).toEqual({ left: 500.5, right: 0, side: "trailing" });
    expect(foldRoom(WIDTH, { x: 459.75, width: 40.25 })).toEqual({ left: 500, right: 0, side: "trailing" });
  });

  test("a fold off the window's middle: the wider side", () => {
    expect(foldRoom(WIDTH, { x: 700, width: 40 })).toEqual({ left: 0, right: 260, side: "leading" });
    expect(foldRoom(WIDTH, { x: 200, width: 40 })).toEqual({ left: 240, right: 0, side: "trailing" });
  });

  test("no fold dividing the window, none at an edge or past it: nothing moves", () => {
    const outside = [null, { x: 0, width: 40 }, { x: -40, width: 40 }, { x: 920, width: 40 }, { x: 1200, width: 40 }];
    for (const fold of outside) expect(foldRoom(WIDTH, fold)).toBeNull();
  });
});

describe("what keeps clear of the fold (ADR 0212)", () => {
  const trailing = { left: 500, right: 0, side: "trailing" as const };
  const leading = { left: 0, right: 260, side: "leading" as const };

  test("a centered control moves beside the fold, at the fold's edge of its side, the least that clears it", () => {
    expect(FOLD_GAP).toBe(12);
    expect(besideFold(trailing)).toEqual({ left: 500, right: 0, alignItems: "flex-start", paddingLeft: 12 });
    expect(besideFold(leading)).toEqual({ left: 0, right: 260, alignItems: "flex-end", paddingRight: 12 });
  });

  test("a bar across the screen keeps its controls to the side past the fold, its own sides kept inside it", () => {
    expect(padPastFold(trailing, 16)).toEqual({ paddingLeft: 516, paddingRight: 16 });
    expect(padPastFold(leading, 16)).toEqual({ paddingLeft: 16, paddingRight: 276 });
    expect(insetPastFold(trailing, 16)).toEqual({ left: 516, right: 16 });
    expect(insetPastFold(leading, 0)).toEqual({ left: 0, right: 260 });
  });

  test("the viewer fits navigation, discussion and sharing in the half clear of the fold and notch", () => {
    const { left, right } = sidesPastFold({ left: 47, right: 47 }, trailing);
    const width = WIDTH - left - right - 2 * 16;
    const { counter, talk } = viewerToolbar(width, 48, "8 de 8", 1);
    expect(talk).toBe("label");
    expect(width - counter - 3 * 48 - 2 * 8).toBeGreaterThanOrEqual(120);
  });

  test("the safe area's side insets and the fold's room: the larger on each side", () => {
    const insets = { left: 0, right: 0 };
    expect(sidesPastFold(insets, null)).toBe(insets);
    expect(sidesPastFold({ left: 47, right: 47 }, trailing)).toEqual({ left: 500, right: 47 });
    expect(sidesPastFold({ left: 47, right: 300 }, leading)).toEqual({ left: 47, right: 300 });
  });
});

describe("a toast and the fold (ADR 0212)", () => {
  test("no fold: 12 from each side of the window, the toast centered between them", () => {
    expect(TOAST_SIDE).toBe(12);
    expect(toastInsets(WIDTH, null)).toEqual({ left: 12, right: 12 });
    expect(toastInsets(390, null)).toEqual({ left: 12, right: 12 });
  });

  test("folded like a book: in the middle of the trailing half, never wider than it", () => {
    const sides = toastInsets(WIDTH, FOLD);
    expect(sides).toEqual({ left: 512, right: 12 });
    // The layer's middle is the half's ((500 + 960) / 2), and it is the half less its sides wide at most.
    expect((sides.left + WIDTH - sides.right) / 2).toBe(730);
    expect(WIDTH - sides.left - sides.right).toBe(436);
  });

  test("a fold at an edge or past it leaves the toast where it was; one off the middle sends it to the wider side", () => {
    expect(toastInsets(WIDTH, { x: 0, width: 40 })).toEqual({ left: 12, right: 12 });
    expect(toastInsets(WIDTH, { x: 960, width: 40 })).toEqual({ left: 12, right: 12 });
    expect(toastInsets(WIDTH, { x: 700, width: 40 })).toEqual({ left: 12, right: 272 });
  });
});
