import { describe, expect, test } from "bun:test";
import { mixHex } from "../src/agent/engine";
import {
  contrast,
  figurePieces,
  GROUND_STEPS,
  goalCells,
  groundCells,
  groundTones,
  isDarkGround,
  layoutForReading,
  pairWidths,
  readingLayoutOf,
  readingLayoutsFor,
  restTone,
  sameLook,
  scoreDigits,
  validateWidgetLook,
  WIDGET_GROUNDS,
  widgetCardLook,
  widgetLookOf,
  withGround,
  withReadingLayout,
} from "../src/widgets/look";

describe("a reader's display choice per widget", () => {
  const spec = { kind: "kpi", value: 128 } as const;

  test("a standard card borrows a color by kind only when this widget is colorful on the board", () => {
    const legacy = widgetCardLook(spec, undefined, "colorful");
    expect(legacy.lit).toBe(true);
    expect(legacy.look?.ground).toBe("sea");
    expect(legacy.reading).toBeNull();
    expect(widgetCardLook({ ...spec, value: 129 }, null, "colorful")).toEqual(legacy);
    expect(widgetCardLook(spec, null, "clean").look).toBeNull();
    expect(widgetCardLook(spec, undefined).look).toBeNull();
    expect(widgetCardLook(null, null, "colorful").look).toBeNull();
  });

  test("the palette, voice and compatible score survive switching. Portraits stay in the open widget", () => {
    const saved = { ground: "lime", voice: "mono", texture: "dots", layout: "score" } as const;
    expect(widgetCardLook(spec, saved, "clean")).toEqual({ look: saved, lit: false, resting: true, reading: null });
    expect(widgetCardLook(spec, saved, "colorful")).toEqual({
      look: saved,
      lit: true,
      resting: false,
      reading: "score",
    });
    expect(widgetCardLook({ ...spec, spark: [1, 5] }, saved, "colorful").reading).toBeNull();
    const portrait = { ...saved, layout: "agent" } as const;
    expect(widgetCardLook(spec, portrait, "colorful").reading).toBeNull();
    expect(widgetCardLook(spec, portrait).reading).toBe("agent");
  });
});

describe("paired readings on a board", () => {
  test("short values line up, while a grouped value can borrow space from either side", () => {
    const short = pairWidths("28", "4");
    expect(short[0]).toBe(short[1]);
    const [left, right] = pairWidths("1.280", "12");
    expect(left).toBeGreaterThan(right);
    expect(pairWidths("12", "1,280")).toEqual([right, left]);
    expect(pairWidths("1\u202f280", "12")).toEqual([left, right]);
    expect(left).toBeGreaterThan(pairWidths("1280", "12")[0]);
    expect(left).toBeLessThan(pairWidths("12800", "12")[0]);
    const [small, large] = pairWidths("4", "R$ 123.456,78");
    expect(small / (small + large)).toBeCloseTo(0.4);
  });

  test("a short value keeps its half if its label needs the space", () => {
    const [a, b] = pairWidths("1.280", "12", ["Resolvidos hoje", "Em atendimento"]);
    expect(a).toEqual(b);
    expect(pairWidths("12", "1.280", ["Em atendimento", "Resolvidos hoje"])).toEqual([b, a]);
    expect(pairWidths("1.280", "12", ["Resolvidos", "Abertos"])).toEqual(pairWidths("1.280", "12"));
  });
});

describe("validateWidgetLook", () => {
  test("null, absent or standard is the standard look", () => {
    expect(validateWidgetLook(null)).toEqual({ ok: true, look: null });
    expect(validateWidgetLook(undefined)).toEqual({ ok: true, look: null });
    expect(validateWidgetLook("standard")).toEqual({ ok: true, look: null });
  });

  test("a ground alone takes the app's font and no texture, and drops what it doesn't know", () => {
    expect(validateWidgetLook({ ground: "sun", color: "#ff0000" })).toEqual({
      ok: true,
      look: { ground: "sun", voice: "sans", texture: "plain" },
    });
    expect(validateWidgetLook({ ground: "night", voice: "dots", texture: "dots" })).toEqual({
      ok: true,
      look: { ground: "night", voice: "dots", texture: "dots" },
    });
  });

  test("refuses a ground, voice or texture of its own", () => {
    expect(validateWidgetLook({ ground: "#ffd84a" }).ok).toBe(false);
    expect(validateWidgetLook({ ground: "sun", voice: "comic" }).ok).toBe(false);
    expect(validateWidgetLook({ ground: "sun", texture: "stripes" }).ok).toBe(false);
    expect(validateWidgetLook("sun").ok).toBe(false);
    expect(validateWidgetLook([{ ground: "sun" }]).ok).toBe(false);
  });

  test("stored data reads back as a look or as none", () => {
    expect(widgetLookOf({ ground: "sea", voice: "mono" })).toEqual({ ground: "sea", voice: "mono", texture: "plain" });
    expect(widgetLookOf({ ground: "pink" })).toBeNull();
    expect(sameLook(null, undefined)).toBe(true);
    expect(sameLook(widgetLookOf({ ground: "sea" }), { ground: "sea", voice: "sans", texture: "plain" })).toBe(true);
    expect(sameLook(widgetLookOf({ ground: "sea" }), null)).toBe(false);
  });
});

describe("every ground stays legible", () => {
  for (const ground of WIDGET_GROUNDS) {
    for (const dark of [false, true]) {
      const theme = dark ? "dark" : "light";
      test(`${ground}, ${theme}: its text, its numbers and its main button`, () => {
        const t = groundTones(ground, dark);
        expect(contrast(t.ink, t.ground)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(t.muted, t.ground)).toBeGreaterThanOrEqual(4.5);
        // Large numbers: 3:1 for large text.
        expect(contrast(t.accent, t.ground)).toBeGreaterThanOrEqual(3);
        expect(contrast(t.goInk, t.go)).toBeGreaterThanOrEqual(4.5);
        // The main button stands out from the card.
        expect(contrast(t.go, t.ground)).toBeGreaterThanOrEqual(3);
        // Deltas and the agent's bubble are small text on the board.
        expect(contrast(t.good, t.ground)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(t.bad, t.ground)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(t.muted, mixHex(t.ground, t.ink, 0.05))).toBeGreaterThanOrEqual(4.5);
      });
      test(`${ground}, ${theme}: at rest its charts' tone reads on the standard card`, () => {
        const card = dark ? "#1c1c1b" : "#ffffff";
        expect(contrast(restTone(ground, dark), card)).toBeGreaterThanOrEqual(4.3);
      });
    }
  }

  test("dark grounds are the ones light ink is written on", () => {
    expect(isDarkGround("night", false)).toBe(true);
    expect(isDarkGround("sun", false)).toBe(false);
    expect(isDarkGround("sun", true)).toBe(true);
    expect(isDarkGround("paper", false)).toBe(false);
  });
});

describe("drawing a look, the same on every surface", () => {
  test("the ground comes in two cells a step, keeping the ones before, all sixteen at the last step", () => {
    const lit = (step: number) => groundCells(step).filter(Boolean).length;
    expect(lit(0)).toBe(0);
    expect(lit(GROUND_STEPS)).toBe(16);
    for (let step = 1; step <= GROUND_STEPS; step++) {
      expect(lit(step)).toBe(step * 2);
      const before = groundCells(step - 1);
      expect(groundCells(step).filter((on, i) => before[i] && !on)).toEqual([]);
    }
  });

  test("a figure's separators come apart, in every locale's marks", () => {
    expect(figurePieces("18,420.5")).toEqual([
      { text: "18", sep: false },
      { text: ",", sep: true },
      { text: "420", sep: false },
      { text: ".", sep: true },
      { text: "5", sep: false },
    ]);
    expect(figurePieces("1\u202f234").map((p) => p.sep)).toEqual([false, true, false]);
    expect(figurePieces("312")).toEqual([{ text: "312", sep: false }]);
  });

  test("a share fills the cells it reaches, the last dithered when it reaches it only in part", () => {
    expect(goalCells(0)).toEqual({ cells: 0, part: false });
    expect(goalCells(62)).toEqual({ cells: 7, part: true });
    expect(goalCells(70)).toEqual({ cells: 7, part: false });
    expect(goalCells(100)).toEqual({ cells: 10, part: false });
    expect(goalCells(130)).toEqual({ cells: 10, part: false });
  });
});

describe("layouts for standalone readings", () => {
  test("one wheel per digit, and no discarded sign, unit or locale-specific grouping", () => {
    expect(scoreDigits("128")).toEqual(["1", "2", "8"]);
    expect(scoreDigits("٠٧")).toEqual(["٠", "٧"]);
    for (const value of ["", "1,23", "1.234", "12 kg", "23%", "-8", "1234567", "12 300", "R$ 7"]) {
      expect(scoreDigits(value)).toBeNull();
    }
  });
  test("single readings with optional captions offer all three layouts", () => {
    const number = { type: "number", value: 3 } as const;
    expect(readingLayoutsFor({ kind: "custom", parts: [number, { type: "caption", text: "Today" }] })).toEqual([
      "agent",
      "score",
      "simple",
    ]);
    expect(readingLayoutsFor({ kind: "custom", parts: [{ type: "countdown", to: "2026-12-25T12:00:00Z" }] })).toEqual([
      "agent",
      "score",
      "simple",
    ]);
    expect(readingLayoutsFor({ kind: "custom", parts: [number, { type: "progress", value: 0.3 }] })).toEqual([]);
    expect(readingLayoutsFor({ kind: "kpi", value: 43, spark: [1, 2, 3] })).toEqual([]);
    expect(readingLayoutsFor(null)).toEqual([]);
  });

  test("a pair keeps each label with its value and leaves charts alone", () => {
    const items = [
      { label: "Open", value: 2 },
      { label: "Done", value: 8 },
    ];
    const pair = { kind: "stats", items } as const;
    const score = { ground: "lime", layout: "score", voice: "display", texture: "plain" } as const;
    expect(readingLayoutsFor(pair)).toEqual(["score", "simple"]);
    expect(layoutForReading(pair, score)).toBe("score");
    expect(layoutForReading(pair, { ...score, layout: "agent" })).toBe("simple");
    expect(layoutForReading({ ...pair, items: [...items, { label: "Waiting", value: 1 }] }, score)).toBeNull();
    expect(layoutForReading({ ...pair, items: items.map((it) => ({ ...it, spark: [0, 1] })) }, score)).toBeNull();
  });
  test("an existing look keeps the agent by default, a colour change preserves the chosen layout", () => {
    const first = widgetLookOf({ ground: "night", voice: "dots", texture: "dots" });
    expect(readingLayoutOf(first)).toBe("agent");
    expect(sameLook(first, widgetLookOf({ ...first, layout: "agent" }))).toBe(true);
    const score = withReadingLayout(first, "score");
    expect(sameLook(first, score)).toBe(false);
    expect(withGround(score, "lime")).toEqual({ ground: "lime", voice: "dots", texture: "dots", layout: "score" });
    expect(withGround(score, "standard")).toBeNull();
    expect(withReadingLayout(null, "simple")).toBeNull();
    expect(withReadingLayout(null, "score")).toEqual({
      ground: "paper",
      voice: "sans",
      texture: "plain",
      layout: "score",
    });
    expect(validateWidgetLook({ ground: "night", layout: "invalid" }).ok).toBe(false);
  });
});
