import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BAR_TITLE_FROM, BAR_TITLE_TO, TITLE_GONE, titleFold, titleSnap } from "../src/ui/title-snap";

const src = (path: string) => readFileSync(join(import.meta.dir, "../src", path), "utf8");

describe("large titles settle", () => {
  test("a scroll that stops with the title half faded goes on to the nearer of whole and gone", () => {
    expect(TITLE_GONE).toBe(40);
    expect(titleSnap(10, 500)).toBe(0);
    expect(titleSnap(19, 500)).toBe(0);
    expect(titleSnap(21, 500)).toBe(TITLE_GONE);
    expect(titleSnap(39, 500)).toBe(TITLE_GONE);
    // At rest, gone, past it, or pulled down: it stays.
    for (const at of [0, 0.4, 39.6, 40, 120, -30]) expect({ at, to: titleSnap(at, 500) }).toEqual({ at, to: null });
    // A list too short to fold the title away rests where it ends.
    expect(titleSnap(25, 30)).toBeNull();
  });

  test("Android's title folds as Material 3's medium flexible bar: its 48 under the 64 bar, the bar's title over the second half", () => {
    expect(titleFold("ios")).toEqual({ gone: TITLE_GONE, barFrom: BAR_TITLE_FROM, barTo: BAR_TITLE_TO });
    expect(titleFold("android")).toEqual({ gone: 48, barFrom: 24, barTo: 48 });
    // 112 in all once the 48 under the bar are counted (AppBarMediumFlexibleTokens.ContainerHeight).
    expect(64 + titleFold("android").gone).toBe(112);
    const { gone } = titleFold("android");
    expect(titleSnap(23, 500, gone)).toBe(0);
    expect(titleSnap(25, 500, gone)).toBe(gone);
    for (const at of [0, 47.6, 48, -10]) expect({ at, to: titleSnap(at, 500, gone) }).toEqual({ at, to: null });
    expect(titleSnap(25, 40, gone)).toBeNull();
    // The head: Headline Medium (28/36 regular) on Android, its line from the bar's foot with 12 under it.
    const head = src("ui/LargeTitleHead.tsx");
    expect(head).toContain(
      '<Text variant={ANDROID ? "display2" : "display"} accessibilityRole="header" numberOfLines={1}>',
    );
    expect(head).toContain(
      "...(ANDROID ? { paddingTop: 0, paddingBottom: 12 } : { paddingTop: 2, paddingBottom: 10 }),",
    );
    expect(head).toContain("const fade = useScrollFade(y, 0, FOLD.gone);");
    expect(head).toContain("const FOLD = titleFold(os);");
  });
});
