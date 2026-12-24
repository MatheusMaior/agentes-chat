import { describe, expect, test } from "bun:test";
import { resources } from "@agenteschat/i18n";
import i18next from "i18next";
import type { PlanAccountInfo, UsageOutlook, UsageOverview, UsageOverviewSource } from "../src/api/types";
import { formatTokensShort } from "../src/lib/format";
import {
  accountLine,
  accountLost,
  accountSubline,
  apiPace,
  barParts,
  barWords,
  burnAxis,
  burnBars,
  burnLabels,
  cacheShare,
  costLine,
  dayAxis,
  limitFrom,
  limitSegments,
  limitState,
  modelName,
  niceStep,
  OTHER_MODELS,
  outlookSource,
  outlookWords,
  overviewAccounts,
  overviewDays,
  overviewLists,
  overviewMatches,
  overviewModels,
  overviewSources,
  partLine,
  renewsIn,
  sourceLine,
  sourceNote,
  sourceSeries,
  sourceState,
  sourceSubline,
  totalLine,
  totalUnit,
  whoElse,
  whoUsed,
} from "../src/lib/usage-overview";

/** Configurações › IA e uso › Uso (ADR 0296): the words and the chart's data the web and the phone share. */

const lang = (lng: string) => {
  const instance = i18next.createInstance();
  void instance.init({ lng, fallbackLng: "en", resources, initAsync: false, interpolation: { escapeValue: false } });
  return instance.t;
};
const pt = lang("pt-BR");
const en = lang("en");
const HOUR = 3_600_000;
/** Intl writes a no-break space between "US$" and the amount. */
const plain = (s: string | null) => s?.replace(/\u00a0/g, " ") ?? null;
/** A plan window as a source carries it, with the agents that used it. */
type Window = NonNullable<UsageOverviewSource["usage"]>["windows"][number];

const account: PlanAccountInfo = {
  key: "m1:claude_code:a1",
  machineId: "m1",
  machineName: "MacBook",
  kind: "claude_code",
  accountId: "a1",
  label: "Claude do time",
  plan: "max",
  provider: null,
  ownerName: "Ana",
  mine: false,
  email: null,
  signedOut: false,
} as PlanAccountInfo;

const view = (over: Partial<UsageOverview> = {}): UsageOverview => ({
  period: "month",
  from: "2026-12-01",
  to: "2026-12-31",
  today: "2026-12-11",
  money: true,
  days: [],
  tokens: 70_900_000,
  kinds: { input: 52_300_000, output: 6_100_000, cacheRead: 1_210_000_000, cacheWrite: 12_500_000 },
  responses: 1_284,
  before: 60_000_000,
  usd: 526,
  billedUsd: 38.49,
  models: [],
  agents: [],
  outlook: null,
  accounts: [],
  api: null,
  ...over,
});

test("a model by its catalog name without its maker's, else as the program wrote it", () => {
  expect(modelName({ key: "claude-opus-5-5", label: "Claude Opus 5.5" })).toBe("Opus 5.5");
  expect(modelName({ key: "gpt-5.5", label: "GPT-5.5" })).toBe("GPT-5.5");
  expect(modelName({ key: "some-model", label: null })).toBe("some-model");
  // A computer brain that named no model: its program.
  expect(modelName({ key: "opencode", label: null })).toBe("OpenCode");
});

test("past five models the four largest keep their own series and the rest are priced together", () => {
  const models = ["a", "b", "c", "d", "e", "f"].map((key, i) => ({
    key,
    label: null,
    provider: "anthropic",
    tokens: 100 - i,
    usd: 1,
    estimate: i === 5,
  }));
  const shown = overviewModels(pt, models);
  expect(shown.map((m) => [m.key, m.name, m.tokens])).toEqual([
    ["a", "a", 100],
    ["b", "b", 99],
    ["c", "c", 98],
    ["d", "d", 97],
    [OTHER_MODELS, "Outros 2 modelos", 96 + 95],
  ]);
  expect(shown.at(-1)).toMatchObject({ usd: 2, estimate: true });
  expect(overviewModels(pt, models.slice(0, 5)).map((m) => m.key)).toEqual(["a", "b", "c", "d", "e"]);
});

test("both summaries stop at five, but search covers each original model and visible agent in order", () => {
  const data = view({
    models: Array.from({ length: 7 }, (_, i) => ({
      key: `id-${i}`,
      label: `Claude Model ${i}`,
      provider: "anthropic",
      tokens: 100 - i,
    })),
    agents: ["Ada", "Atlas", "Bea", "Caio", "Dara", "Eli", "Júlia"].map((name, i) => ({
      agentId: `agent-${i}`,
      name,
      tokens: 100 - i,
    })),
  });
  const { models, agents } = overviewLists(pt, data);
  expect(models.rows.at(-1)?.name).toBe("Outros 3 modelos");
  expect(agents.rows).toEqual(data.agents.slice(0, 5));
  expect(overviewMatches(agents, "julia").rows).toEqual(data.agents.slice(-1));
  expect(overviewMatches(models, "claude 4").rows.map((m) => m.name)).toEqual(["Model 4"]);
  expect(overviewMatches(models, "anthropic 5").rows.map((m) => m.name)).toEqual(["Model 5"]);
  expect(overviewMatches(models, "  5  CLAUDE  anthropic ").rows.map((m) => m.name)).toEqual(["Model 5"]);
  expect(overviewMatches(models, "id-6").rows[0]).toMatchObject({ name: "Model 6", tokens: 94 });
  expect(overviewMatches(models, " ").rows.map((m) => m.tokens)).toEqual(data.models.map((m) => m.tokens));
  expect(overviewMatches(agents, "absent").rows).toEqual([]);
});

test("the chart's days: the models past the shown ones as one, this month's days to come at the usual of their kind", () => {
  // Mon 7 to Thu 10 Dec 2026 at 100 each, Sat 5 and Sun 6 at 10, Fri 11 (today, still going) at 40.
  const tokens: Record<string, number> = { "2026-12-05": 10, "2026-12-06": 10, "2026-12-11": 40 };
  const days = ["05", "06", "07", "08", "09", "10", "11"].map((d) => ({
    date: `2026-12-${d}`,
    tokens: { opus: (tokens[`2026-12-${d}`] ?? 100) - 1, haiku: 1 },
  }));
  const { days: shown, average } = overviewDays({ period: "month", days, to: "2026-12-14", today: "2026-12-11" }, [
    "opus",
  ]);
  // Today isn't over: the weekday's usual is of the whole ones.
  expect(average).toBe(100);
  expect(shown.find((d) => d.date === "2026-12-07")?.parts).toEqual({ opus: 99, [OTHER_MODELS]: 1 });
  expect(shown.find((d) => d.today)?.date).toBe("2026-12-11");
  expect(shown.filter((d) => d.ahead).map((d) => [d.date, d.total, d.weekend])).toEqual([
    ["2026-12-12", 10, true],
    ["2026-12-13", 10, true],
    ["2026-12-14", 100, false],
  ]);
});

test("the last weekday of a finished month counts in the average and is never today", () => {
  const days = [
    { date: "2026-12-30", tokens: { opus: 40 } },
    { date: "2026-12-31", tokens: { opus: 80 } },
  ];
  const view = { days, to: "2026-12-31", today: "2026-12-31" };
  const closed = overviewDays({ ...view, period: "lastMonth" }, ["opus"]);
  expect(closed.average).toBe(60);
  expect(closed.days.some((d) => d.today || d.ahead)).toBe(false);
  for (const period of ["month", "last7", "last30"] as const) {
    const open = overviewDays({ ...view, period }, ["opus"]);
    expect(open.average).toBe(40);
    expect(open.days.at(-1)?.today).toBe(true);
  }
});

test("the axis: the first day, every seventh and today; a week by its days' names", () => {
  const month = Array.from({ length: 31 }, (_, i) => ({
    date: `2026-12-${String(i + 1).padStart(2, "0")}`,
    today: i === 10,
  }));
  const labels = dayAxis(pt, "pt-BR", month);
  expect(labels[0]).toBe("1 dez");
  expect([labels[7], labels[10], labels[14], labels[21], labels[28]]).toEqual(["8", "hoje", "15", "22", "29"]);
  expect(labels.filter(Boolean)).toHaveLength(6);
  const week = dayAxis(en, "en", month.slice(4, 11));
  expect(week).toEqual(["Sat", "Sun", "Mon", "Tue", "Wed", "Thu", "today"]);
});

test("the number's words, the change against the span before and the cost", () => {
  expect(totalUnit(pt, "pt-BR", view())).toBe("tokens em dezembro");
  expect(totalUnit(pt, "pt-BR", view({ period: "last7" }))).toBe("tokens nos últimos 7 dias");
  expect(totalLine(pt, "pt-BR", view())).toBe("1.284 respostas · 18% a mais que nos mesmos dias de novembro");
  expect(totalLine(pt, "pt-BR", view({ before: null }))).toBe("1.284 respostas");
  expect(totalLine(en, "en", view({ responses: 1, before: 80_000_000 }))).toBe(
    "1 response · 11% less than the same days of November",
  );
  expect(plain(costLine(pt, "pt-BR", view()))).toBe(
    "≈ US$ 526 pelo preço da API: US$ 38,49 pagos pela chave, o resto já vem nos planos.",
  );
  expect(plain(costLine(pt, "pt-BR", view({ usd: 38.49 })))).toBe("US$ 38,49 cobrados pela chave de API.");
  expect(plain(costLine(pt, "pt-BR", view({ billedUsd: 0 })))).toBe(
    "≈ US$ 526 pelo preço da API, que os planos já cobrem.",
  );
  // Without money, no cost at all.
  expect(costLine(pt, "pt-BR", view({ usd: undefined }))).toBeNull();
});

test("a list row's share and cost; the cache's part of what the models read; billions", () => {
  expect(plain(partLine("pt-BR", { tokens: 42, usd: 396, estimate: true }, 100))).toBe("42% · ≈ US$ 396");
  expect(plain(partLine("pt-BR", { tokens: 42, usd: 12.5 }, 100))).toBe("42% · US$ 12,50");
  expect(partLine("pt-BR", { tokens: 42 }, 100)).toBe("42%");
  expect(Math.round(cacheShare(view().kinds) ?? 0)).toBe(95);
  expect(cacheShare({ input: 0, output: 5, cacheRead: 0, cacheWrite: 0 })).toBeNull();
  expect(formatTokensShort(pt, "pt-BR", 1_210_000_000)).toBe("1,2 bi");
  expect(formatTokensShort(en, "en", 70_900_000)).toBe("70.9M");
});

test("grid steps are 2, 5 or 10 times a power of ten", () => {
  expect(niceStep(9_000_000, 3)).toBe(5_000_000);
  expect(niceStep(1_500, 3)).toBe(500);
  expect(niceStep(0, 3)).toBe(1);
});

describe("the answer in words", () => {
  const now = new Date("2026-12-11T15:00:00Z");
  const plan = (over: Partial<UsageOutlook> = {}): UsageOutlook => ({
    kind: "plan",
    short: false,
    account,
    window: "seven_day",
    start: new Date(now.getTime() - 96 * HOUR).toISOString(),
    end: new Date(now.getTime() + 72 * HOUR).toISOString(),
    used: 30,
    points: [],
    full: null,
    ends: 52.5,
    agents: [
      { agentId: "a", name: "Ada" },
      { agentId: "b", name: "Atlas" },
    ],
    ...over,
  });

  test("a plan that runs out: when, how long before it renews, and who thinks with it", () => {
    const full = new Date(now.getTime() + 24 * HOUR + 20 * 60_000).toISOString();
    const words = outlookWords(pt, "pt-BR", plan({ short: true, full, used: 80 }), 1, now);
    expect(words.short).toBe(true);
    expect(words.at).toBe(false);
    expect(words.state).toBe("Vai faltar");
    expect(words.verdict).toMatch(/^Claude do time chega ao limite amanhã, por volta das \d\d:00\.$/);
    expect(words.why[0]).toMatch(/^2 dias antes de renovar, /);
    expect(words.why[1]).toBe("Ada e Atlas pensam com essa conta.");
  });

  test("a plan that lasts; several plans say so together", () => {
    const one = outlookWords(pt, "pt-BR", plan(), 1, now);
    expect(one).toMatchObject({ short: false, state: "Tudo certo", verdict: "Claude do time aguenta até renovar." });
    expect(one.why[0]).toMatch(/^No ritmo de agora, chega a cerca de 53% quando renovar, /);
    expect(outlookWords(pt, "pt-BR", plan(), 2, now).verdict).toBe("Os planos aguentam até renovar.");
  });

  test("the API's month: the amount it ends at with money, the budget's percent without", () => {
    const api = plan({
      kind: "api",
      account: null,
      window: null,
      start: "2026-12-01T00:00:00.000Z",
      end: "2027-01-01T00:00:00.000Z",
      used: 25,
      ends: 73,
    });
    const money = outlookWords(pt, "pt-BR", { ...api, spentUsd: 38.49, budgetUsd: 150 }, 0, now);
    expect(plain(money.verdict)).toBe("No ritmo de hoje, dezembro fecha em cerca de US$ 110.");
    expect(money.why.map(plain)).toEqual(["Os orçamentos dos agentes na API somam US$ 150 por mês."]);
    expect(outlookWords(pt, "pt-BR", api, 0, now).verdict).toBe(
      "No ritmo de hoje, dezembro fecha em cerca de 73% do orçamento.",
    );
  });

  test("the day and the hour of one instant: 23:40 is the next day's 00:00", () => {
    // On the reader's clock: Sunday 23:40, three days from a Thursday.
    const thursday = new Date(2026, 11, 10, 15, 0);
    const late = new Date(2026, 11, 13, 23, 40);
    const words = outlookWords(pt, "pt-BR", plan({ short: true, full: late.toISOString(), used: 80 }), 1, thursday);
    expect(words.verdict).toBe("Claude do time chega ao limite segunda-feira, por volta das 00:00.");
    const labels = burnLabels(pt, "pt-BR", plan({ short: true, full: late.toISOString(), used: 80 }), thursday);
    expect(labels).toMatchObject({ end: "seg ~00:00", atLimit: false });
  });

  test("at the limit the chart ends on when it renews, and the red stretch starts where it got there", () => {
    const end = new Date(now.getTime() + 30 * HOUR).toISOString();
    const at = plan({ short: true, used: 100, full: now.toISOString(), end, ends: 100 });
    // Already there, not on its way: "No limite", never "Vai faltar".
    expect(outlookWords(pt, "pt-BR", at, 1, now)).toMatchObject({ short: true, at: true, state: "No limite" });
    const labels = burnLabels(pt, "pt-BR", at, now);
    expect(labels.atLimit).toBe(true);
    expect(labels.end).toMatch(/^renova amanhã \d\d:\d\d$/);
    expect(labels.now).toBe("agora · 100%");
    const points = [
      { at: new Date(now.getTime() - 30 * HOUR).toISOString(), percent: 40 },
      { at: new Date(now.getTime() - 20 * HOUR).toISOString(), percent: 100 },
      { at: now.toISOString(), percent: 100 },
    ];
    expect(limitFrom({ ...at, points })).toBe(now.getTime() - 20 * HOUR);
    // A last point a hair under it, where the percent says it is there: from now.
    expect(limitFrom({ ...at, points: points.map((p) => ({ ...p, percent: 99 })) })).toBe(now.getTime());
    const soon = new Date(now.getTime() + 5 * HOUR).toISOString();
    const under = points.map((p) => ({ ...p, percent: (p.percent * 80) / 100 }));
    expect(limitFrom(plan({ short: true, used: 80, full: soon, points: under }))).toBe(Date.parse(soon));
    expect(limitFrom(plan({ points: points.slice(0, 1) }))).toBeNull();
    expect(burnLabels(pt, "pt-BR", plan(), now)).toMatchObject({ end: "~53%", atLimit: false });
  });
});

describe("the chart's time", () => {
  test("a week: a line at each midnight, each day's name in the middle of its part, today's marked", () => {
    // Wednesday 16:00 to the next one: Wednesday's 8 hours have no room for a name, the last one's 16 do.
    const start = new Date(2026, 11, 9, 16, 0);
    const end = new Date(2026, 11, 16, 16, 0);
    const sunday = new Date(2026, 11, 13, 12, 0).getTime();
    const axis = burnAxis("pt-BR", { start: start.toISOString(), end: end.toISOString() }, sunday);
    expect(axis.lines).toHaveLength(7);
    expect(axis.lines.every((at) => new Date(at).getHours() === 0 && new Date(at).getMinutes() === 0)).toBe(true);
    expect(axis.labels.map((l) => l.label)).toEqual(["qui", "sex", "sáb", "dom", "seg", "ter", "qua"]);
    expect(axis.labels.filter((l) => l.today).map((l) => l.label)).toEqual(["dom"]);
    // Each name in the middle of its day: Thursday's noon.
    expect(axis.labels[0]?.at).toBe(new Date(2026, 11, 10, 12, 0).getTime());
  });

  test("a month: every seventh midnight, its date where the month changes, its number after", () => {
    // The API's month is UTC's: on any clock it starts on the 1st, never the evening before.
    const api = burnAxis("pt-BR", { kind: "api", start: "2026-12-01T00:00:00.000Z", end: "2027-01-01T00:00:00.000Z" });
    expect(api.labels.map((l) => l.label.split(" ")[0])).toEqual(["1", "8", "15", "22", "29"]);
    expect(api.labels[1]?.label).toBe("8");
    // No line on the plot's own edge.
    expect(api.lines).toEqual(api.labels.slice(1).map((l) => l.at));
    const plan = burnAxis("pt-BR", {
      start: new Date(2026, 10, 18, 14, 0).toISOString(),
      end: new Date(2026, 11, 18, 14, 0).toISOString(),
    });
    expect(plan.labels.map((l) => l.label.split(" ")[0])).toEqual(["19", "26", "3", "10", "17"]);
    expect(plan.labels[2]?.label).not.toBe("3");
  });
});

describe("the chart's bars", () => {
  const parts = [
    { agentId: "clara", name: "Clara", percent: 23 },
    { agentId: "mel", name: "Mel", percent: 13 },
    { agentId: "rosa", name: "Rosa", percent: 8.4 },
    { agentId: "lia", name: "Lia", percent: 6.3 },
  ];
  const week = {
    kind: "plan" as const,
    start: new Date(2026, 11, 9, 16, 0).toISOString(),
    end: new Date(2026, 11, 16, 16, 0).toISOString(),
    parts,
  };
  const step = (at: Date, agents: Record<string, number>, others?: number) => ({
    at: at.toISOString(),
    agents,
    ...(others ? { others } : {}),
  });

  test("a week: a bar a day up to now, each agent in the order of who used most, the others on top", () => {
    const sunday = new Date(2026, 11, 13, 12, 0).getTime();
    const bars = burnBars(
      {
        ...week,
        steps: [
          // An hour that began before the window did counts in its first day.
          step(new Date(2026, 11, 9, 15, 0), { mel: 0.1 }),
          step(new Date(2026, 11, 12, 10, 0), { mel: 4, clara: 9 }),
          step(new Date(2026, 11, 12, 23, 0), { rosa: 3 }, 1.5),
          step(new Date(2026, 11, 13, 9, 0), { lia: 6.3, clara: 14 }),
        ],
      },
      sunday,
    );
    // Wednesday's evening to Sunday: five days so far, none past now.
    expect(bars.map((b) => new Date(b.from).getDate())).toEqual([9, 10, 11, 12, 13]);
    expect(bars.map((b) => b.total)).toEqual([0.1, 0, 0, 17.5, 20.3]);
    expect(bars[3]?.parts.map((p) => [p.name, p.percent])).toEqual([
      ["Clara", 9],
      ["Mel", 4],
      ["Rosa", 3],
    ]);
    expect(bars[3]?.others).toBe(1.5);
    expect(bars.map((b) => b.now)).toEqual([false, false, false, false, true]);
    expect(bars.every((b) => b.span === "day")).toBe(true);
    // An older server sends no steps: no bars.
    expect(burnBars(week, sunday)).toEqual([]);
  });

  test("a month: a bar a week, between the chart's lines", () => {
    const api = {
      kind: "api" as const,
      start: "2026-12-01T00:00:00.000Z",
      end: "2027-01-01T00:00:00.000Z",
      parts,
      steps: [
        step(new Date("2026-12-02T00:00:00Z"), { clara: 2 }),
        step(new Date("2026-12-07T00:00:00Z"), { mel: 1 }),
        step(new Date("2026-12-08T00:00:00Z"), { clara: 3 }),
      ],
    };
    const bars = burnBars(api, Date.parse("2026-12-13T12:00:00Z"));
    expect(bars.map((b) => [new Date(b.from).toISOString().slice(0, 10), b.total, b.now, b.span])).toEqual([
      ["2026-12-01", 3, false, "week"],
      ["2026-12-08", 3, true, "week"],
    ]);
  });

  test("a bar's tip: its day or its week and what it added, its biggest three, the rest folded", () => {
    const bar = {
      from: new Date(2026, 11, 12).getTime(),
      to: new Date(2026, 11, 13).getTime(),
      span: "day" as const,
      parts: [
        { agentId: "clara", name: "Clara", percent: 9 },
        { agentId: "mel", name: "Mel", percent: 4 },
        { agentId: "rosa", name: "Rosa", percent: 3 },
        { agentId: "lia", name: "Lia", percent: 0.4 },
      ],
      others: 1.5,
      total: 17.9,
      now: false,
    };
    const words = barWords(pt, "pt-BR", { kind: "plan" }, bar);
    expect(words.head).toBe("sábado: +18%");
    expect(words.parts.map((p) => p.text)).toEqual(["Clara 9%", "Mel 4%", "Rosa 3%"]);
    expect(words.rest).toBe("+1 agente · 1,9%");
    expect(barWords(en, "en", { kind: "plan" }, { ...bar, parts: bar.parts.slice(0, 1), others: 0, total: 9 })).toEqual(
      { head: "Saturday: +9%", parts: [{ agentId: "clara", text: "Clara 9%" }], rest: null },
    );
    // A week on the API with money: its dates, and dollars.
    const api = { kind: "api" as const, budgetUsd: 400 };
    const month = barWords(pt, "pt-BR", api, {
      ...bar,
      from: Date.parse("2026-12-01T00:00:00Z"),
      to: Date.parse("2026-12-08T00:00:00Z"),
      span: "week",
    });
    expect(plain(month.head)).toBe("1 – 7 de dez.: +US$ 71,60");
  });
});

describe("who used it", () => {
  const part = (agentId: string, percent: number) => ({ agentId, name: agentId.toUpperCase(), percent });

  test("the biggest five, the rest folded with what agents out of sight used; a single one left shows as itself", () => {
    const seven = [12, 30, 8, 5, 20, 4, 3].map((p, i) => part(`a${i}`, p));
    const who = whoUsed(seven, 82);
    expect(who.shown.map((p) => p.percent)).toEqual([30, 20, 12, 8, 5]);
    expect(who).toMatchObject({ more: 2, rest: 7 });
    expect(whoElse(pt, "pt-BR", who)).toBe("+2 agentes · 7%");
    expect(whoUsed(seven.slice(0, 6), 79)).toMatchObject({ more: 0, rest: 0 });
    expect(whoUsed(seven.slice(0, 6), 79).shown).toHaveLength(6);
    // On the API a member sees only some agents' spend: the rest is the others'.
    const seen = whoUsed([part("a", 30)], 42);
    expect(whoElse(pt, "pt-BR", seen)).toBe("outros agentes · 12%");
    expect(whoElse(pt, "pt-BR", whoUsed([part("a", 42)], 42))).toBeNull();
  });

  test("an account's parts are its bar's window's, never a stale or empty one's", () => {
    const at = new Date().toISOString();
    const usage = {
      at,
      source: "turn" as const,
      windows: [
        { kind: "five_hour" as const, usedPercent: 12, agents: [part("a", 12)] },
        { kind: "seven_day" as const, usedPercent: 73, agents: [part("a", 50), part("b", 23)] },
      ],
    };
    expect(barParts(usage)).toEqual({ parts: [part("a", 50), part("b", 23)], used: 73 });
    const old = new Date(Date.now() - 9 * HOUR).toISOString();
    expect(barParts({ ...usage, at: old })).toBeNull();
    expect(barParts({ at, source: "turn", windows: [{ kind: "seven_day", usedPercent: 0, agents: [] }] })).toBeNull();
    // An older server sends no parts.
    expect(barParts({ at, windows: [{ kind: "seven_day", usedPercent: 40 }] } as never)).toBeNull();
    expect(barParts(null)).toBeNull();
  });
});

describe("the other accounts", () => {
  const row = (over: Partial<PlanAccountInfo>, agents: string[] = [], at = "2026-12-11T12:00:00.000Z") => ({
    account: { ...account, ...over },
    usage: { at, source: "turn" as const, windows: [{ kind: "seven_day" as const, usedPercent: 10, agents: [] }] },
    agents: agents.map((name) => ({ agentId: name.toLowerCase(), name })),
  });

  test("one seat's logins as one row, the newest reading and every agent; two of one name by computer or owner", () => {
    // Two of one name keep it, and say under it which is which.
    const rows = overviewAccounts(pt, [
      row({ key: "m1:a1", seat: "s1" }, ["Ada"]),
      row({ key: "m1:a2", seat: "s1" }, ["Atlas"], "2026-12-11T14:00:00.000Z"),
      row({ key: "m2:a3", machineId: "m2", machineName: "Mac mini", seat: "s2" }),
      row({ key: "m3:a4", machineId: "m3", machineName: "Servidor", seat: null, ownerName: "Bia" }),
      row({ key: "m3:a5", machineId: "m3", machineName: "Servidor", seat: null, ownerName: "Caio" }),
    ]);
    expect(rows.map((r) => [r.name, r.where, r.logins, r.inUse])).toEqual([
      ["Claude do time", "no MacBook", 2, true],
      ["Claude do time", "no Mac mini", 1, false],
      ["Claude do time", "de Bia", 1, false],
      ["Claude do time", "de Caio", 1, false],
    ]);
    expect(rows[0]?.usage?.at).toBe("2026-12-11T14:00:00.000Z");
    expect(rows[0]?.agents.map((a) => a.name)).toEqual(["Ada", "Atlas"]);
    expect(rows[0] && accountSubline(pt, rows[0])).toBe("Max · no MacBook · usada por Ada e Atlas · 2 logins");
    // Two of one name sit together, where the first of them was.
    const apart = overviewAccounts(pt, [
      row({ key: "m1:a1", seat: "s1" }),
      row({ key: "m4:a6", machineId: "m4", kind: "codex", label: "ChatGPT", named: true, plan: "plus", seat: "s3" }),
      row({ key: "m2:a3", machineId: "m2", machineName: "Mac mini", seat: "s2" }),
    ]);
    expect(apart.map((r) => [r.name, r.where])).toEqual([
      ["Claude do time", "no MacBook"],
      ["Claude do time", "no Mac mini"],
      ["ChatGPT", null],
    ]);
    // One of its name needs no more.
    const [one] = overviewAccounts(pt, [row({}, ["Ada"])]);
    expect([one?.name, one?.where]).toEqual(["Claude do time", null]);
    expect(one && accountSubline(pt, one)).toBe("Max · usada por Ada");
  });

  test("who thinks with an account: up to three by name, more by how many (the faces under its bar name the biggest)", () => {
    const agents = (...names: string[]) => names.map((name) => ({ name }));
    expect(accountLine(pt, [])).toBeNull();
    expect(accountLine(pt, agents("Ada", "Bia", "Caio"))).toBe("usada por Ada, Bia e Caio");
    expect(accountLine(pt, agents("Ada", "Bia", "Caio", "Dora", "Eli", "Fábio", "Gil", "Hana"))).toBe(
      "usada por 8 agentes",
    );
    expect(accountLine(en, agents("Ada", "Bia", "Caio", "Dora"))).toBe("used by 4 agents");
  });

  test("the API's month at this pace: where it ends, or the day it passes the budgets", () => {
    const now = new Date("2026-12-11T15:00:00Z");
    expect(plain(apiPace(pt, "pt-BR", { ends: 6.2, full: null, budgetUsd: 100 }, now)?.text ?? null)).toBe(
      "~US$ 6,20 no fim do mês",
    );
    expect(apiPace(pt, "pt-BR", { ends: 62, full: null }, now)?.text).toBe("~62% no fim do mês");
    expect(apiPace(pt, "pt-BR", { ends: 130, full: "2026-12-12T20:00:00Z" }, now)).toEqual({
      short: true,
      text: "passa do orçamento amanhã",
    });
    // An older server says neither.
    expect(apiPace(pt, "pt-BR", {}, now)).toBeNull();
  });
});

describe("every account, or one", () => {
  const source = (over: Partial<UsageOverviewSource>): UsageOverviewSource => ({
    key: account.key,
    type: "plan",
    kind: "claude_code",
    account,
    removed: false,
    logins: 1,
    agents: [],
    usage: null,
    budget: null,
    tokens: 0,
    responses: 0,
    ...over,
  });
  const api = (over: Partial<UsageOverviewSource> = {}) =>
    source({ key: "api", type: "api", kind: null, account: null, ...over });
  const on = (key: string, over: Partial<PlanAccountInfo> = {}) => ({ key, account: { ...account, key, ...over } });

  test("each source by name, the API, a removed account and a plan's old use; two of one name told apart", () => {
    const rows = overviewSources(pt, [
      source({ ...on("m1:claude_code:a1"), tokens: 600, logins: 2, agents: [{ agentId: "ada", name: "Ada" }] }),
      api({ tokens: 300, agents: [{ agentId: "bia", name: "Bia" }] }),
      source({ ...on("m2:claude_code:a3", { machineId: "m2", machineName: "Mac mini" }), tokens: 50 }),
      source({ key: "m9:codex:a9", kind: "codex", account: null, removed: true, tokens: 40 }),
      source({ key: "plan:claude_code", account: null, tokens: 10 }),
    ]);
    expect(rows.map((r) => [r.name, r.where])).toEqual([
      ["Claude do time", "no MacBook"],
      ["Chave de API", null],
      ["Claude do time", "no Mac mini"],
      ["Conta removida", null],
      ["Claude Code, de antes das contas", null],
    ]);
    expect(rows.map((r) => sourceSubline(pt, r))).toEqual([
      "Max · no MacBook · usada por Ada · 2 logins",
      "usada por Bia",
      "Max · no Mac mini",
      "Não está mais em nenhum computador",
      "Uso de antes de registrarmos a conta",
    ]);
  });

  test("the chart by account: past five, the biggest four and the rest as one; only the accounts the period used", () => {
    const rows = overviewSources(
      pt,
      Array.from({ length: 7 }, (_, i) =>
        source({ ...on(`m${i}:claude_code:a`, { label: `Conta ${i}` }), tokens: i < 6 ? 100 - i : 0 }),
      ),
    );
    expect(sourceSeries(pt, rows).map((s) => s.name)).toEqual([
      "Conta 0",
      "Conta 1",
      "Conta 2",
      "Conta 3",
      "Outras 2 contas",
    ]);
    expect(sourceSeries(pt, rows.slice(0, 5)).map((s) => s.key)).toEqual(rows.slice(0, 5).map((s) => s.key));
    // Each day by account, the accounts past the shown ones as one; an older server's days have none.
    const day = { date: "2026-12-11", tokens: { m: 10 }, sources: { "m0:claude_code:a": 6, "m5:claude_code:a": 4 } };
    const shown = ["m0:claude_code:a"];
    expect(
      overviewDays(view({ period: "last7", to: "2026-12-11", days: [day] }), shown, "sources").days[0]?.parts,
    ).toEqual({ "m0:claude_code:a": 6, other: 4 });
    const older = { date: "2026-12-11", tokens: { m: 10 } };
    expect(
      overviewDays(view({ period: "last7", to: "2026-12-11", days: [older] }), shown, "sources").days[0],
    ).toMatchObject({ parts: {}, total: 0 });
  });

  test("a source's line: its share of the period, what it cost and its answers", () => {
    expect(plain(sourceLine(pt, "pt-BR", source({ tokens: 250, responses: 3, usd: 12.5, estimate: true }), 1000))).toBe(
      "25% · ≈ US$ 12,50 · 3 respostas",
    );
    expect(sourceLine(en, "en", source({ tokens: 1000, responses: 1 }), 1000)).toBe("100% · 1 response");
  });

  test("where a source stands now: a plan's windows and alert, the API's month and pace, why none shows", () => {
    const now = new Date("2026-12-11T15:00:00Z");
    const usage = (usedPercent: number) => ({
      at: "2026-12-11T14:58:00.000Z",
      source: "turn" as const,
      windows: [{ kind: "seven_day" as const, usedPercent, resetsAt: "2026-12-14T19:00:00.000Z", agents: [] }],
    });
    expect(sourceState(pt, "pt-BR", source({ usage: usage(40) }), now)).toEqual({ text: "semana 40%", level: "ok" });
    const full = sourceState(pt, "pt-BR", source({ usage: usage(100) }), now);
    expect(full?.level).toBe("limited");
    expect(full?.text.startsWith("semana 100% · No limite até ")).toBe(true);
    expect(sourceState(pt, "pt-BR", api({ budget: { percent: 20, ends: 62, full: null } }), now)).toEqual({
      text: "20% do orçamento · ~62% no fim do mês",
      level: "ok",
    });
    const short = api({
      budget: { percent: 70, ends: 130, full: "2026-12-12T20:00:00Z", spentUsd: 7, budgetUsd: 10 },
    });
    const shortState = sourceState(pt, "pt-BR", short, now);
    expect([plain(shortState?.text ?? null), shortState?.level]).toEqual([
      "US$ 7,00 de US$ 10,00 · passa do orçamento amanhã",
      "almost",
    ]);
    expect(sourceState(pt, "pt-BR", api({ budget: { percent: 104, ends: 130, full: null } }), now)?.level).toBe(
      "limited",
    );
    // A Grok Build account never tells; one in use not read yet waits for its next use (a Gemini one too); one nobody
    // uses says nothing.
    const grok = source({ kind: "grok", account: { ...account, kind: "grok" } });
    expect(sourceState(pt, "pt-BR", grok, now)?.text).toBe("Grok Build não mostra o uso por aqui.");
    const gemini = source({
      kind: "antigravity",
      account: { ...account, kind: "antigravity" },
      agents: [{ agentId: "ada", name: "Ada" }],
    });
    expect(sourceState(pt, "pt-BR", gemini, now)?.text).toBe("O limite aparece depois do próximo uso desta conta.");
    expect(sourceState(pt, "pt-BR", source({ agents: [{ agentId: "ada", name: "Ada" }] }), now)?.text).toBe(
      "O limite aparece depois do próximo uso desta conta.",
    );
    expect(sourceState(pt, "pt-BR", source({}), now)).toBeNull();
    expect(sourceState(pt, "pt-BR", source({ account: null, removed: true }), now)).toBeNull();
    expect(sourceState(pt, "pt-BR", api(), now)).toBeNull();
  });

  test("how long until a window renews, as the tag at the end of its bar says it", () => {
    const MIN = 60_000;
    const times = [10_000, 35 * MIN, 3 * HOUR, 2 * HOUR + 40 * MIN, 72 * HOUR, 28 * HOUR + 20 * MIN];
    expect(times.map((ms) => renewsIn(pt, ms))).toEqual(["1 min", "35 min", "3 h", "2 h 40 min", "3 d", "1 d 4 h"]);
  });

  test("a plan's bars: what is left of each window, the shortest first, where its time stands and when it renews", () => {
    const now = new Date("2026-12-11T15:00:00Z");
    const at = (hours: number) => new Date(now.getTime() + hours * HOUR).toISOString();
    const usage = (...windows: Window[]) => ({ at: at(-0.05), source: "turn" as const, windows });
    const bars = limitSegments(
      pt,
      "pt-BR",
      source({
        usage: usage(
          { kind: "seven_day", usedPercent: 41, resetsAt: at(72), agents: [] },
          { kind: "other", label: "Gemini Models · 5h", usedPercent: 30, resetsAt: at(1), agents: [] },
          { kind: "five_hour", usedPercent: 62, resetsAt: at(2), agents: [] },
          // Paid extra usage is no limit to draw.
          { kind: "other", label: "Extra usage", usedPercent: 10, agents: [] },
        ),
      }),
      now,
    );
    expect(bars.map((b) => [b.label, b.left, b.level])).toEqual([
      ["5 horas: 38% livre, renova em 2 h", 38, "ok"],
      ["Semana: 59% livre, renova em 3 d", 59, "ok"],
      ["Gemini · 5 horas: 70% livre, renova em 1 h", 70, "ok"],
    ]);
    // The time still to come in each window: 2 of 5 hours, 3 of 7 days, 1 of 5 hours.
    expect(bars.map((b) => Math.round(b.pace ?? -1))).toEqual([40, 43, 20]);

    // Near the limit and at it; a window whose reset passed is whole again, with nothing to count down.
    const tight = limitSegments(
      pt,
      "pt-BR",
      source({
        usage: usage(
          { kind: "five_hour", usedPercent: 85, resetsAt: at(1), agents: [] },
          { kind: "seven_day", usedPercent: 100, resetsAt: at(30), agents: [] },
          { kind: "monthly", usedPercent: 90, resetsAt: at(-1), agents: [] },
        ),
      }),
      now,
    );
    expect(tight.map((b) => [b.label, b.level, b.pace === null])).toEqual([
      ["5 horas: 15% livre, renova em 1 h", "almost", false],
      ["Semana: 0% livre, renova em 1 d 6 h", "limited", false],
      ["Mês: 100% livre", "ok", true],
    ]);

    // A window read too long ago says only when that was: no amount, no time and no mark to trust.
    const old = usage({ kind: "seven_day", usedPercent: 50, resetsAt: at(48), at: at(-10), agents: [] });
    const [stale] = limitSegments(pt, "pt-BR", source({ usage: old }), now);
    expect(stale).toMatchObject({ name: "Semana", left: null, pace: null, renews: null, level: "ok" });
    expect(stale?.label.startsWith("Semana: ")).toBe(true);

    // Nothing known to draw: no reading yet, an account no longer on any computer.
    expect(limitSegments(pt, "pt-BR", source({}), now)).toEqual([]);
    expect(limitSegments(pt, "pt-BR", source({ account: null, removed: true, usage: old }), now)).toEqual([]);
  });

  test("the API's bar: its month against the budgets, renewing with the next UTC month", () => {
    const now = new Date("2026-12-11T15:00:00Z");
    const [month] = limitSegments(pt, "pt-BR", api({ budget: { percent: 20, ends: 62, full: null } }), now);
    expect(month).toMatchObject({ name: "Orçamento", amount: "80% livre", left: 80, renews: "20 d 9 h", level: "ok" });
    // 20 days and 9 hours of December's 31 days still to come.
    expect(Math.round(month?.pace ?? -1)).toBe(66);
    const over = limitSegments(pt, "pt-BR", api({ budget: { percent: 104, ends: 130, full: null } }), now);
    expect(over.map((b) => [b.amount, b.level])).toEqual([["0% livre", "limited"]]);
    const edge = limitSegments(pt, "pt-BR", api({ budget: { percent: 99.6, ends: 100, full: null } }), now);
    expect(edge[0]?.amount).toBe("<1% livre");
    expect(limitSegments(pt, "pt-BR", api(), now)).toEqual([]);
  });

  test("beside the bars only what they can't say: the plan's alert and its reading's age, else the source's state", () => {
    const now = new Date("2026-12-11T15:00:00Z");
    const at = (hours: number) => new Date(now.getTime() + hours * HOUR).toISOString();
    const usage = (read: number, ...windows: Window[]) => ({
      at: at(read),
      source: "turn" as const,
      windows,
    });
    const fine = usage(-0.05, { kind: "seven_day", usedPercent: 40, resetsAt: at(72), agents: [] });
    expect(limitState(pt, "pt-BR", source({ usage: fine }), now)).toBeNull();
    const almost = usage(-0.05, { kind: "five_hour", usedPercent: 85, resetsAt: at(1), agents: [] });
    expect(limitState(pt, "pt-BR", source({ usage: almost }), now)).toEqual({
      text: pt("aiAccounts.usage.almost"),
      level: "almost",
    });
    // At the limit how old the reading is always shows, and an old one says so by itself.
    const full = limitState(
      pt,
      "pt-BR",
      source({ usage: usage(-0.05, { kind: "seven_day", usedPercent: 100, resetsAt: at(30), agents: [] }) }),
      now,
    );
    expect(full?.level).toBe("limited");
    expect(full?.text).toMatch(/^No limite até .+ · /);
    const older = usage(-0.5, { kind: "seven_day", usedPercent: 40, resetsAt: at(72), agents: [] });
    expect(limitState(pt, "pt-BR", source({ usage: older }), now)?.level).toBe("ok");
    expect(limitState(pt, "pt-BR", source({ usage: older }), now)?.text).not.toContain("40%");
    // The API, and an account that never tells, keep the state they had.
    const budget = api({ budget: { percent: 20, ends: 62, full: null } });
    expect(limitState(pt, "pt-BR", budget, now)).toEqual(sourceState(pt, "pt-BR", budget, now));
    const grok = source({ kind: "grok", account: { ...account, kind: "grok" } });
    expect(limitState(pt, "pt-BR", grok, now)?.text).toBe("Grok Build não mostra o uso por aqui.");
  });

  test("the source the answer speaks of: its account's seat under its first login, or the API", () => {
    const sources = [
      source({ ...on("m1:claude_code:a0", { seat: "s1" }) }),
      source({ ...on("m2:codex:a2", { kind: "codex", seat: null }) }),
      api(),
    ];
    const outlook = { kind: "plan", account: { ...account, key: "m1:claude_code:a1", seat: "s1" } } as UsageOutlook;
    expect(outlookSource({ outlook, sources })).toBe("m1:claude_code:a0");
    expect(outlookSource({ outlook: { ...outlook, account: { ...account, key: "m2:codex:a2" } }, sources })).toBe(
      "m2:codex:a2",
    );
    expect(outlookSource({ outlook: { ...outlook, kind: "api", account: null }, sources })).toBe("api");
    expect(outlookSource({ outlook: null, sources })).toBeNull();
    // An older server lists no sources.
    expect(outlookSource({ outlook })).toBeNull();
  });

  test("why one account's view has no answer: the API with no agent, a plan not read, one removed, the old use", () => {
    const ada = [{ agentId: "ada", name: "Ada" }];
    expect(sourceNote(pt, api())).toBe("Nenhum agente pensa pela API agora.");
    expect(sourceNote(pt, api({ agents: ada }))).toBeNull();
    expect(sourceNote(pt, source({ agents: ada }))).toBe("O limite aparece depois do próximo uso desta conta.");
    expect(sourceNote(pt, source({}))).toBe(pt("usageViews.unused"));
    const gemini = source({ kind: "antigravity", account: { ...account, kind: "antigravity" }, agents: ada });
    expect(sourceNote(pt, gemini)).toBe("O limite aparece depois do próximo uso desta conta.");
    const read = { at: "2026-12-11T14:58:00.000Z", source: "turn" as const, windows: [] };
    expect(sourceNote(pt, source({ usage: read }))).toBeNull();
    expect(sourceNote(pt, source({ account: null, removed: true }))).toBe(
      "Esta conta não está mais em nenhum computador. O uso dela continua contado aqui.",
    );
    expect(sourceNote(pt, source({ key: "plan:claude_code", account: null }))).toBe(
      "Uso de antes de registrarmos as contas, então não dá para saber por qual conta foi.",
    );
  });

  test("an account picked that is gone shows every account again, never while the last view stands in", () => {
    const sources = [{ key: "m1:claude_code:a1" }, { key: "api" }];
    expect(accountLost("m9:codex:a9", { account: "m9:codex:a9" }, false, sources)).toBe(true);
    // The last view's numbers while the account's load, the server's answer for another, one it lists, none picked.
    expect(accountLost("m9:codex:a9", { account: null }, true, sources)).toBe(false);
    expect(accountLost("m9:codex:a9", { account: "api" }, false, sources)).toBe(false);
    expect(accountLost("api", { account: "api" }, false, sources)).toBe(false);
    expect(accountLost(null, { account: null }, false, sources)).toBe(false);
    expect(accountLost("api", undefined, false, sources)).toBe(false);
  });
});
