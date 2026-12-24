import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  boardPairLayout,
  daysGrid,
  funnelSteps,
  MOSAIC_STEP,
  mosaicRuns,
  noteOf,
  parseDay,
  rankShares,
  scoreFontRatio,
  shareParts,
  snapHeight,
  statColumns,
  statSize,
  tickOf,
  weeksThatFit,
} from "../../src/features/dashboards/kinds";
import { cellPixels, WIDGET_CELL, widgetAgentLayout, widgetHasNotice } from "../../src/features/dashboards/logic";

const src = (path: string) => readFileSync(join(import.meta.dir, "../../src/features/dashboards", path), "utf8");

describe("the newer widget kinds on the phone (ADR 0135)", () => {
  test("every kind may carry the agent's one line; none, or blank, says nothing", () => {
    expect(noteOf({ kind: "rank", rows: [], note: " Up this week. " })).toBe("Up this week.");
    expect(noteOf({ kind: "text", items: ["a"] })).toBe("");
    expect(noteOf({ kind: "kpi", value: 1, note: "  " })).toBe("");
    expect(noteOf(null)).toBe("");
  });

  test("a ranking's bars: each a share of the largest; nothing to show, none", () => {
    expect(rankShares([7867, 937, 87])).toEqual([1, 937 / 7867, 87 / 7867]);
    expect(rankShares([0, 0])).toEqual([0, 0]);
    expect(rankShares([-3, 6])).toEqual([0, 1]);
  });

  test("a funnel: kept and lost as shares of the first step, and how many of the step before went on", () => {
    const steps = funnelSteps([
      { label: "Visited", value: 5295 },
      { label: "Signed up", value: 612 },
      { label: "Connected", value: 389 },
      { label: "Paid", value: 74 },
    ]);
    expect(steps.map((s) => s.went)).toEqual([null, 12, 64, 19]);
    expect(steps[0]?.kept).toBe(1);
    expect(steps[0]?.lost).toBe(0);
    // The second step kept 612 of 5295 and lost the rest of the first.
    expect(steps[1]?.kept).toBeCloseTo(612 / 5295, 6);
    expect(steps[1]?.lost).toBeCloseTo((5295 - 612) / 5295, 6);
    // Kept and lost never run past the track.
    for (const s of steps) expect(s.kept + s.lost).toBeLessThanOrEqual(1 + 1e-9);
    // A step that grows (a bad count) loses nothing and keeps the whole track at most.
    const odd = funnelSteps([
      { label: "a", value: 10 },
      { label: "b", value: 15 },
    ]);
    expect(odd[1]).toMatchObject({ kept: 1, lost: 0, went: 150 });
    expect(funnelSteps([{ label: "a", value: 0 }])[0]).toMatchObject({ kept: 0, lost: 0, went: null });
  });

  test("parts of a whole: whole percents that add up to 100, the largest remainders rounding up", () => {
    const parts = shareParts([
      { label: "Team", value: 41 },
      { label: "Personal", value: 33 },
      { label: "Company", value: 12 },
      { label: "Free", value: 14 },
    ]);
    expect(parts.map((p) => p.pct)).toEqual([41, 33, 12, 14]);
    const thirds = shareParts([
      { label: "a", value: 1 },
      { label: "b", value: 1 },
      { label: "c", value: 1 },
    ]);
    expect(thirds.map((p) => p.pct)).toEqual([34, 33, 33]);
    expect(thirds.reduce((s, p) => s + p.pct, 0)).toBe(100);
    expect(shareParts([{ label: "a", value: 0 }]).map((p) => p.pct)).toEqual([0]);
  });

  test("a calendar of days: a column a week, Monday on top, levels by quarters of the busiest day, the last marked", () => {
    expect(parseDay("2026-12-02")?.getUTCDay()).toBe(3);
    expect(parseDay("02/12/2026")).toBeNull();
    // 14 days to Wednesday 2026-12-02: from Thursday 2026-11-19.
    const values = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 16];
    const grid = daysGrid(values, "2026-12-02");
    expect(grid.weeks).toBe(3);
    const first = grid.cells[0];
    expect(first).toMatchObject({ week: 0, day: 3, level: 0, value: 0 });
    const last = grid.cells.at(-1);
    expect(last).toMatchObject({ week: 2, day: 2, level: 4, today: true });
    expect(grid.cells.filter((c) => c.today)).toHaveLength(1);
    // 4 of 16 is a quarter: level 2; just under a quarter: level 1.
    expect(daysGrid([4, 16], "2026-12-02").cells[0]?.level).toBe(2);
    expect(daysGrid([3, 16], "2026-12-02").cells[0]?.level).toBe(1);
    // Fewer weeks than the values span: the latest ones.
    const late = daysGrid(values, "2026-12-02", 1);
    expect(late.weeks).toBe(1);
    expect(late.cells.map((c) => c.day)).toEqual([0, 1, 2]);
    // Months where a week starts in them (and the first column), spaced so their words never touch.
    const half = daysGrid(Array(182).fill(1), "2026-12-02");
    expect(half.months[0]?.week).toBe(0);
    for (let i = 1; i < half.months.length; i++)
      expect((half.months[i]?.week ?? 0) - (half.months[i - 1]?.week ?? 0)).toBeGreaterThanOrEqual(3);
    expect(daysGrid([], "2026-12-02")).toEqual({ weeks: 0, cells: [], months: [] });
  });

  test("as many weeks as fit cells of 9 points: a whole row holds half a year, a half-width card a couple of months", () => {
    expect(weeksThatFit(311)).toBe(27);
    expect(weeksThatFit(130)).toBe(10);
    expect(weeksThatFit(0)).toBe(1);
  });

  test("a check as a tick: passed, slow or down", () => {
    expect([1, 0.5, 0, 1.2].map(tickOf)).toEqual(["ok", "slow", "down", "ok"]);
  });

  test("numbers side by side: one row on a wide card, two by two on a half one; smaller the more there are", () => {
    expect(statColumns(3, true)).toBe(3);
    expect(statColumns(3, false)).toBe(2);
    expect(statColumns(2, false)).toBe(2);
    expect([2, 3, 4].map(statSize)).toEqual([28, 24, 20]);
  });

  test("the board fits both numbers together and keeps the smaller side legible on half a row", () => {
    const wide = boardPairLayout("1.280", "12", 300);
    const narrow = boardPairLayout("1.280", "12", 116);
    expect(narrow.size).toBeLessThan(wide.size);
    expect(narrow.size).toBe(boardPairLayout("12", "1.280", 116).size);
    expect(narrow.widths[0]).toBeGreaterThan(narrow.widths[1]);
    expect(boardPairLayout("28", "4", 116).size).toBeGreaterThan(narrow.size);
    const withLabels = boardPairLayout("1.280", "12", 116, ["Resolvidos hoje", "Em atendimento"]);
    expect(withLabels.widths[0]).toEqual(withLabels.widths[1]);
    expect(withLabels.size).toBeLessThan(narrow.size);
  });

  test("both flaps fit the longest formatted score regardless of which side it is on", () => {
    const short = scoreFontRatio(["4", "2"], "mono");
    expect(scoreFontRatio(["28", "4"], "mono")).toBe(short);
    const grouped = scoreFontRatio(["1.280", "12"], "mono");
    expect(grouped).toBe(scoreFontRatio(["12", "1.280"], "mono"));
    expect(grouped).toBeLessThan(scoreFontRatio(["1280", "12"], "mono"));
    expect(scoreFontRatio(["28 kg", "4 kg"], "mono")).toBe(grouped);
    expect(grouped * 5 * 0.6).toBeCloseTo(0.8);
    expect(scoreFontRatio(["1.280", "12"], "display")).toBeLessThan(grouped);
  });

  test("the mosaic: heights in steps of 24 with the gap counted in, so near neighbors end on one line", () => {
    expect(MOSAIC_STEP).toBe(24);
    // 255 and 262 tall: both 278 with a gap of 10 (288 a step).
    expect(snapHeight(255, 10)).toBe(278);
    expect(snapHeight(262, 10)).toBe(278);
    // A card a step taller is taller by a whole step.
    expect(snapHeight(280, 10)).toBe(302);
    expect(snapHeight(0, 10)).toBe(0);
  });

  test("the mosaic: half widgets in two columns in order, a wide one closing the run and taking its row", () => {
    const runs = mosaicRuns([
      { id: "a", w: 2 },
      { id: "b", w: 2 },
      { id: "c", w: 2 },
      { id: "d", w: 4 },
      { id: "e", w: 2 },
      { id: "f", w: 8 },
    ]);
    expect(runs).toEqual([
      {
        left: [
          { id: "a", w: 2 },
          { id: "c", w: 2 },
        ],
        right: [{ id: "b", w: 2 }],
      },
      { wide: { id: "d", w: 4 } },
      { left: [{ id: "e", w: 2 }], right: [] },
      { wide: { id: "f", w: 8 } },
    ]);
  });
});

describe("the card's new parts", () => {
  test("a queued or skipped update gets the agent's line until a new run or failure replaces it", () => {
    const lastRun = { status: "skipped", code: "previous_running", at: "2026-10-02T09:00:00Z" } as const;
    expect(widgetHasNotice({ status: "ok", lastRun }, false)).toBe(true);
    expect(widgetHasNotice({ status: "ok", lastRun: { ...lastRun, status: "queued" } }, false)).toBe(true);
    expect(widgetHasNotice({ status: "ok" }, false)).toBe(false);
    expect(widgetHasNotice({ status: "failed", lastRun }, false)).toBe(false);
    expect(widgetHasNotice({ status: "updating", lastRun }, false)).toBe(false);
    expect(widgetHasNotice({ status: "updating" }, true)).toBe(true);
  });

  test("a board keeps one agent by the title, leaving the foot free except for refresh notices", () => {
    const board = { showAgent: true, byTitle: true, waiting: false, speaking: false };
    for (const hasLook of [true, false]) {
      for (const speaking of [true, false]) {
        expect(widgetAgentLayout({ ...board, hasLook, speaking })).toEqual({
          anchored: true,
          rests: false,
          trendLast: true,
        });
      }
      expect(widgetAgentLayout({ ...board, hasLook, waiting: true })).toEqual({
        anchored: true,
        rests: true,
        trendLast: false,
      });
    }
  });

  test("a plain card keeps its idle agent below the trend and a custom footer has no second agent", () => {
    const card = { showAgent: true, byTitle: false, hasLook: false, waiting: false, speaking: false };
    expect(widgetAgentLayout(card)).toEqual({ anchored: false, rests: true, trendLast: false });
    expect(widgetAgentLayout({ ...card, hasLook: true }).rests).toBe(false);
    expect(widgetAgentLayout({ ...card, speaking: true })).toEqual({ anchored: false, rests: false, trendLast: true });
    expect(widgetAgentLayout({ ...card, byTitle: true, showAgent: false })).toEqual({
      anchored: false,
      rests: false,
      trendLast: true,
    });
  });

  test("light charts: every dither one image of 1-point cells, sampled nearest and still clipped; thinner lines (ADR 0135 §22)", () => {
    // A pixel per cell in its value's tone; no tone (or below 0, the ring's empty cells) stays clear.
    const px = cellPixels(Uint8Array.from([0, 1, 2, 1]), 2, 2, [null, "#ff0000", "#00ff00"]);
    expect([...px]).toEqual([0, 0, 0, 0, 255, 0, 0, 255, 0, 255, 0, 255, 255, 0, 0, 255]);
    expect([...cellPixels(Int8Array.from([-1, 3]), 2, 1, ["#ffffff"])]).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
    expect(cellPixels([], 0, 0, []).length).toBe(0);
    expect(WIDGET_CELL).toBe(1);
    const image = src("cell-image.tsx");
    expect(image).toContain("Skia.Image.MakeImage(");
    expect(image).toContain("Skia.Data.fromBytes(cellPixels(cells, cols, rows, tones))");
    expect(image).toContain("{ filter: FilterMode.Nearest, mipmap: MipmapMode.None }");
    expect(image).toContain('width={cols * cell} height={rows * cell} fit="fill" sampling={NEAREST}');
    // Every field of cells through it: the trend, the dither shapes, the chat's bar rail, line and ring.
    for (const [path, uses] of [
      ["WidgetView.tsx", 1],
      ["Dither.tsx", 1],
      ["../chat/ChartCard.tsx", 4],
    ] as const) {
      const text = src(path);
      expect({ path, paths: text.includes("cellPaths(") }).toEqual({ path, paths: false });
      expect({ path, uses: text.match(/<CellImage\b/g)?.length }).toEqual({ path, uses });
    }
    // Still cut by the shape, at half density as the web's tile.
    const dither = src("Dither.tsx");
    expect(dither).toContain("<Group clip={clip}>\n          <CellImage");
    expect(dither).toContain("density = 0.5,");
    // The lines a hair thinner, and the columns' outline (only theirs).
    const view = src("WidgetView.tsx");
    expect(view).toContain('strokeWidth={1.8} strokeCap="round" strokeJoin="round"');
    expect(src("../chat/ChartCard.tsx")).toContain("strokeWidth={big ? 2.4 : 1.8}");
    expect(view).toContain("const COLUMN_EDGE = 1;");
    expect(view.match(/strokeWidth=\{COLUMN_EDGE\}/g)?.length).toBe(2);
    expect(dither).toContain("strokeWidth = 1.5,");
  });
});
