import { describe, expect, test } from "bun:test";
import type { Ctx2D } from "../src/agent/engine.js";
import {
  DAY_CELL,
  dayAt,
  dayLeft,
  daySquares,
  dayTop,
  hourStep,
  planDays,
  recordPlace,
  squaresOf,
} from "../src/usage/days";
import { dotNumber, type Pen, type PenGroup, type PenText } from "../src/usage/pen";
import {
  drawPoster,
  linesOf,
  POSTER_SIZES,
  type PosterData,
  type PosterFormat,
  type PosterId,
  postersOf,
} from "../src/usage/posters";

/** The usage page's columns and the pictures people share (ADR 0296, addendum of 2026-12-23). */

interface Said {
  words: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A pen that keeps what it was asked to write, each line in the picture's own pixels. */
function recorder() {
  const said: Said[] = [];
  let at = { x: 0, y: 0, scale: 1 };
  let hidden = false;
  // Wider than the product's faces: words that keep apart here keep apart on a device.
  const measure = (words: string, o: Pick<PenText, "font" | "weight" | "size" | "track">) =>
    [...words].length * (o.size * (o.font === "sans" ? 0.54 : 0.6) + (o.track ?? 0));
  const pen: Pen = {
    rect: () => {},
    rects: () => {},
    shape: () => {},
    agent: (_x: number, _y: number, _paint: (ctx: Ctx2D) => void) => {},
    pixels: () => {},
    shot: () => ({ shot: null }),
    stamp: () => {},
    measure,
    text(words, x, y, style) {
      if (hidden) return;
      const w = measure(words, style);
      const left = style.align === "center" ? x - w / 2 : style.align === "right" ? x - w : x;
      const { scale } = at;
      said.push({
        words,
        x: at.x + left * scale,
        y: at.y + (y - style.size * 0.68) * scale,
        w: w * scale,
        h: style.size * 0.68 * scale,
      });
    },
    group(o: PenGroup, paint) {
      const before = at;
      const was = hidden;
      hidden ||= o.alpha === 0;
      at = { x: at.x + (o.x ?? 0) * at.scale, y: at.y + (o.y ?? 0) * at.scale, scale: at.scale * (o.scale ?? 1) };
      paint();
      at = before;
      hidden = was;
    },
  };
  return { pen, said };
}

const DAYS = Array.from({ length: 31 }, (_, i) => 400_000 + ((i * 7_919) % 13) * 210_000);
const agents = (names: readonly string[]) =>
  names.map((name, i) => ({
    id: name,
    name,
    color: "violet" as const,
    share: 0.5 / (i + 1),
    tokens: 20_000_000 / (i + 1),
    responses: 2_400 - i * 300,
    days: DAYS.map((d) => (d * 0.4) / (i + 1)),
    night: [30, 24, 18, 9, 4, 12, 26],
  }));
const data = (over: Partial<PosterData> = {}): PosterData => ({
  agents: agents(["Ada", "Atlas", "Bea", "Caio", "Dara"]),
  rest: { tokens: 3_000_000, responses: 120 },
  tokens: 53_600_000,
  responses: 4_812,
  days: DAYS,
  record: 12,
  night: [90, 70, 52, 30, 14, 40, 81],
  words: {
    workspace: "Estúdio Aurora",
    period: "dezembro de 2026",
    number: (n) => new Intl.NumberFormat("pt-BR").format(Math.round(n)),
    tokens: (n) => `${(n / 1e6).toFixed(1)} mi`,
    percent: (share) => `${Math.round(share * 100)}%`,
    unit: "tokens na conta do nosso time de IA",
    line: "4.812 respostas em 31 dias",
    cost: "≈ US$ 526",
    record: "Dia recorde",
    recordDay: "13 de dez.",
    recordTokens: "2,9 mi",
    lead: "Ada carregou o time nas costas.",
    leadAnonymous: "Um agente carregou o time nas costas.",
    leadLine: "2.400 das 4.812 respostas do time",
    agent: (n) => `Agente ${n}`,
    others: "Outros",
    night: "respostas enquanto a gente dormia.",
    hours: ["00:00", "01:00", "02:00", "03:00", "04:00", "05:00", "06:00"],
    receipt: {
      title: "RECIBO",
      bill: "A conta do nosso time de IA.",
      agent: "AGENTE",
      responses: "RESP.",
      tokens: "TOKENS",
      night: "Na madrugada",
      cost: "Pelo preço da API",
      sleep: "Horas de sono",
      total: "TOTAL",
      thanks: "obrigado, volte sempre",
    },
  },
  ...over,
});
const LOOK = { night: true, workspace: true, names: true, cost: true };

function draw(id: PosterId, format: PosterFormat, d: PosterData, look: Partial<typeof LOOK> = {}) {
  const { pen, said } = recorder();
  drawPoster(pen, id, format, d, { ...LOOK, ...look });
  return said;
}
const hit = (a: Said, b: Said) =>
  a.x + a.w > b.x + 1 && b.x + b.w > a.x + 1 && a.y + a.h > b.y + 1 && b.y + b.h > a.y + 1;

describe("the pictures", () => {
  const LONG = data({
    agents: agents([
      "Assistente de Relacionamento com Clientes",
      "Wolfeschlegelsteinhausenberger",
      "日本語のとても長い名前のエージェント",
      "Ada",
      "Coordenadora de Lançamentos Internacionais",
    ]),
    tokens: 1_234_567_800_000,
    words: {
      ...data().words,
      workspace: "Associação Brasileira de Desenvolvimento de Produtos Digitais e Inteligência Artificial",
      lead: "Assistente de Relacionamento com Clientes carregou o time nas costas.",
    },
  });
  for (const id of ["city", "team", "night", "receipt"] as const)
    for (const format of ["post", "story", "wide", "tall"] as const)
      test(`${id}, ${format}: every word inside the picture and none over another, long names too`, () => {
        const { w, h } = POSTER_SIZES[format];
        for (const d of [data(), LONG, data({ agents: agents(["Ada"]), rest: null })]) {
          const said = draw(id, format, d).filter((s) => s.words !== "·");
          expect(said.length).toBeGreaterThan(5);
          expect(said.filter((s) => s.x < 0 || s.y < 0 || s.x + s.w > w || s.y + s.h > h)).toEqual([]);
          const over = said.flatMap((a, i) =>
            said.slice(i + 1).flatMap((b) => (hit(a, b) ? [[a.words, b.words]] : [])),
          );
          expect(over).toEqual([]);
        }
      });

  test("the city's legend says each name whole, and leaves out who used the least when they don't all fit", () => {
    const said = (names: string[]) => draw("city", "post", data({ agents: agents(names) })).map((l) => l.words);
    expect(said(["Ada", "Lodi", "Iris", "Pensadora", "Theo"])).toEqual(
      expect.arrayContaining(["Ada", "Lodi", "Iris", "Pensadora", "Theo"]),
    );
    const names = ["Pesquisadora", "Atendimento", "Financeiro", "Coordenadora", "Theo"];
    const some = said(names);
    expect(some).toEqual(expect.arrayContaining(names.slice(0, 3)));
    expect(some).not.toContain("Theo");
  });

  test("what the person left out is on none of them", () => {
    for (const id of ["city", "team", "night", "receipt"] as const) {
      const words = draw(id, "post", data(), { workspace: false, names: false, cost: false })
        .map((s) => s.words)
        .join(" ");
      for (const secret of ["Aurora", "Ada", "Atlas", "US$"]) expect(words).not.toContain(secret);
    }
  });

  test("no picture of a night without answers, nor of a team out of sight", () => {
    expect(postersOf(data())).toEqual(["city", "team", "night", "receipt"]);
    expect(postersOf(data({ agents: [], night: [0, 0, 0, 0, 0, 0, 0] }))).toEqual(["city", "receipt"]);
  });

  test("words break by words, and inside one too long for a line", () => {
    const { pen } = recorder();
    const style = { font: "sans", weight: 400, size: 10, color: "#000" } as const;
    expect(linesOf(pen, "um dois três", 45, style)).toEqual(["um dois", "três"]);
    expect(linesOf(pen, "長い名前です", 17, style)).toEqual(["長い名", "前です"]);
  });

  test("a full stop in the dot face stands on the line, its digits where they were", () => {
    const { pen, said } = recorder();
    const style: PenText = { font: "dot", weight: 900, size: 100, color: "#000", align: "right" };
    dotNumber(pen, "4.812", 1_000, 200, style);
    expect(said.map((s) => [s.words, Math.round(s.x), s.y > 132])).toEqual([
      ["4", 700, false],
      ["·", 760, true],
      ["812", 820, false],
    ]);
  });
});

describe("the columns", () => {
  const size = { width: 700, height: 240 };
  const INK = { on: "on", rest: "rest", ahead: "ahead" };

  test("the tallest day fits, any use shows a square, and a day under the finger is found", () => {
    const totals = [0, 1, 500_000, 9_000_000];
    const plan = planDays(size, totals);
    expect(dayTop(plan, 9_000_000)).toBeGreaterThanOrEqual(0);
    expect(totals.map((n) => squaresOf(plan, n) > 0)).toEqual([false, true, true, true]);
    expect(dayAt(plan, dayLeft(plan, 2) + 1)).toBe(2);
    expect(dayAt(plan, size.width - 1)).toBeNull();
    // A month in a phone's width still has a column a day.
    const narrow = planDays({ width: 320, height: 200 }, DAYS);
    expect(dayLeft(narrow, 1) - dayLeft(narrow, 0)).toBeGreaterThan(DAY_CELL);
  });

  test("a day's squares are split by who used it and add up to its column, one alone lit over the rest", () => {
    const days = [{ total: 1_000, ahead: false }];
    const plan = planDays(size, [1_000]);
    const count = (rects: number[]) => rects.length / 4;
    const all = squaresOf(plan, 1_000);
    const series = [
      { tone: "a", days: [600] },
      { tone: "b", days: [300] },
    ];
    const split = Object.fromEntries(
      daySquares(plan, { days, series, ink: INK }).map((g) => [g.color, count(g.rects)]),
    );
    expect((split.a ?? 0) + (split.b ?? 0) + (split.rest ?? 0)).toBe(all);
    expect((split.a ?? 0) / all).toBeCloseTo(0.6, 1);
    expect((split.rest ?? 0) / all).toBeCloseTo(0.1, 1);
    const alone = daySquares(plan, { days, series, focus: series[1], ink: INK });
    expect(alone.map((g) => g.color)).toEqual(["b", "rest"]);
  });

  test("the pointer on a day fades the others, on a day nobody used none", () => {
    const days = [1_000, 0, 500].map((total) => ({ total, ahead: false }));
    const plan = planDays(size, [1_000, 0, 500]);
    const alphas = (hot: number | null) =>
      new Set(daySquares(plan, { days, series: [], hot, ink: INK }).map((g) => g.alpha));
    expect(alphas(0).size).toBe(2);
    expect(alphas(1)).toEqual(alphas(null));
  });

  test("the record's number never lands on a taller day beside it", () => {
    const at = (totals: number[], day: number) => {
      const plan = planDays(size, totals);
      const own = dayTop(plan, totals[day] ?? 0);
      const { top, before } = recordPlace(plan, totals, day);
      return { raised: top < own, before };
    };
    const month = (tall: Record<number, number>) => Array.from({ length: 30 }, (_, i) => tall[i] ?? 10);
    // Free on both sides, a taller day after it, taller ones on both sides, and no room after the last day.
    expect(at(month({ 15: 100 }), 15)).toEqual({ raised: false, before: false });
    expect(at(month({ 15: 60, 16: 100 }), 15)).toEqual({ raised: false, before: true });
    expect(at(month({ 14: 100, 15: 60, 16: 90 }), 15)).toEqual({ raised: true, before: false });
    expect(at(month({ 29: 100 }), 29)).toEqual({ raised: false, before: true });
  });

  test("an hour with any answer stands out from an empty one, and only the busiest is full", () => {
    expect([0, 1, 50, 100].map((n) => hourStep(n, 100))).toEqual([0, 1, 3, 5]);
    expect(hourStep(0, 0)).toBe(0);
  });
});
