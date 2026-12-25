import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { alignToLabel, listRowAccessories } from "../src/ui/list-row";
import { shiftOf } from "../src/ui/reorder";

const src = (path: string) => readFileSync(join(import.meta.dir, "../src", path), "utf8");
/** A function's text, from its signature to the next top-level declaration. */
const body = (source: string, start: string, end: string) => {
  const from = source.indexOf(start);
  expect(from).toBeGreaterThan(-1);
  return source.slice(from, source.indexOf(end, from + start.length));
};

describe("Android's grouped lists are Material 3's lists", () => {
  const grouped = src("ui/Grouped.tsx");

  test("rows are 56, 72 and 88 tall by their lines, 16 at the sides, the lead in a 40 column and 12 before the words", () => {
    // Material 3's list item (ListTokens): 10 above and below and 12 between its slots, as a sheet's action rows.
    expect(grouped).toMatch(
      /const M3_ROW = \{\s*oneLine: 56,\s*twoLine: 72,\s*threeLine: 88,\s*padX: 16,\s*padY: 10,\s*lead: 40,\s*icon: 24,\s*gap: 12,\s*\} as const;/,
    );
    expect(grouped).toContain(
      "const m3Height = underLines === 0 ? M3_ROW.oneLine : underLines === 1 ? M3_ROW.twoLine : M3_ROW.threeLine;",
    );
    expect(grouped).toContain("ANDROID ? [m3.row, { minHeight: m3Height }] : null,");
    expect(grouped).toContain(
      "row: { gap: M3_ROW.gap, paddingHorizontal: M3_ROW.padX, paddingVertical: M3_ROW.padY },",
    );
    expect(grouped).toContain("const LEAD_COLUMN = ANDROID ? M3_ROW.lead : LEAD;");
    expect(grouped).toContain('lead: { width: LEAD_COLUMN, alignItems: "center", justifyContent: "center" },');
    // Past two lines of text everything starts at the top, 10 down, as Material's list has it.
    expect(grouped).toContain('tall: { alignItems: "flex-start", paddingVertical: M3_ROW.padY },');
    // Android centres one and two lines (Material's two-line item); iOS's own first-line rows don't touch it.
    expect(alignToLabel("android", true, false)).toBe(false);
    expect(alignToLabel("android", true, true)).toBe(false);
    expect(alignToLabel("ios", true, false)).toBe(true);
    expect(alignToLabel("ios", false, false)).toBe(false);
    expect(alignToLabel("ios", true, true)).toBe(false);
    expect(grouped).toContain("const headFirst = flat && laid.label > (ANDROID ? 2 : 1);");
    // A tree's portrait starts at that top too, where its lines meet it.
    expect(grouped).toContain("const TREE_TOP = ANDROID ? M3_ROW.padY : GROUPED_ROW.tallPadY;");
  });
});

describe("Android's other lists and cards", () => {
  test("only full-title links move their faces above the words, keeping each system's marks", () => {
    for (const os of ["android", "ios"] as const) {
      for (const fullWidth of [false, true]) {
        const link = { fullWidth, titleLines: 0, chevron: true, divider: true };
        // The air between two faces parts the rows: a hairline comes back only at the iPhone's largest text.
        const marks = { showChevron: os === "ios", showDivider: os === "ios" && fullWidth };
        expect(listRowAccessories(os, link)).toEqual({ ...marks, separate: fullWidth });
        expect(listRowAccessories(os, { ...link, titleLines: 1 })).toEqual({ ...marks, separate: false });
        expect(listRowAccessories(os, { ...link, chevron: false, divider: false })).toEqual({
          separate: false,
          showChevron: false,
          showDivider: false,
        });
      }
    }
  });

  test("a list that reorders is Material 3's segmented list: each row its own container, 2 apart, cornered where it shows", () => {
    const reorder = src("ui/ReorderList.tsx");
    // The segments of `GroupedList`'s Android list.
    expect(reorder).toContain("const SEGMENT = { gap: 2, outer: 16, inner: 4 } as const;");
    expect(src("ui/Grouped.tsx")).toContain("const SEGMENT = { gap: 2, outer: 16, inner: 4 } as const;");
    expect(reorder).toContain("const GAP = ANDROID ? SEGMENT.gap : 0;");
    expect(reorder).toContain("segments: { gap: SEGMENT.gap },");
    // `GroupedList` holds the whole list in one container: the page's gray laid over its fill shows between the rows.
    expect(reorder).toContain("<View style={ANDROID ? [styles.segments, { backgroundColor: colors.grouped }] : null}>");
    expect(reorder).toContain("style={[style, { backgroundColor: colors.raised }, ANDROID ? styles.segment : null]}");
    expect(reorder).toContain('segment: { overflow: "hidden" },');
    // A row steps by its height and the gap after it, so a drop lands where the rows it passed stood.
    expect(reorder).toContain("const h = e.nativeEvent.layout.height + GAP;");
    // The list's round corners at its two ends and the nearly square ones between, where each row shows on screen.
    const corners = body(reorder, "function cornersAt(", "\n}\n");
    expect(corners).toContain("const top = slot === 0 ? SEGMENT.outer : SEGMENT.inner;");
    expect(corners).toContain("const bottom = slot === last ? SEGMENT.outer : SEGMENT.inner;");
    // A row it passed takes its new place's corners; the held row is Material 3's dragged item, round all around.
    expect(reorder).toContain(": cornersAt(index + shiftOf(index, from, to, 1), last)");
    const heldCorners = body(reorder, "...(ANDROID", ": cornersAt(");
    expect(heldCorners).toContain("? held");
    expect(heldCorners.match(/: SEGMENT\.outer,/g)).toHaveLength(4);
    expect(reorder).toContain("last={items.length - 1}");
    // Mid-drag the held row shows where it would land and each row it passed a place up or down: every place once.
    const slots = (count: number, from: number, to: number) =>
      Array.from({ length: count }, (_, i) => (i === from ? to : i + shiftOf(i, from, to, 1)));
    expect(slots(4, -1, -1)).toEqual([0, 1, 2, 3]);
    expect(slots(4, 1, 1)).toEqual([0, 1, 2, 3]);
    expect(slots(4, 0, 2)).toEqual([2, 0, 1, 3]);
    expect(slots(4, 3, 1)).toEqual([0, 2, 3, 1]);
  });
});
