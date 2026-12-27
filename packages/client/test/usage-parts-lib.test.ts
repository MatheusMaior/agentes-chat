import { describe, expect, test } from "bun:test";
import { resources } from "@agenteschat/i18n";
import i18next from "i18next";
import type { AgentGroup, UsageOverview } from "../src/api/types";
import { overviewSources } from "../src/lib/usage-overview";
import {
  compareLine,
  dayMarks,
  dayParts,
  firstDay,
  hourTip,
  matchCuts,
  nightAnswers,
  periodTitle,
  posterAlt,
  posterData,
  posterFile,
  recordUse,
  splitsDays,
  tokensIn,
  type UsageWay,
  usageCuts,
  usageFacts,
  usageHours,
  usageKinds,
} from "../src/lib/usage-parts";

/** Consumo as one page (ADR 0296, addendum of 2026-12-23): its parts, its readings and the pictures' words. */

const lang = (lng: string) => {
  const instance = i18next.createInstance();
  void instance.init({ lng, fallbackLng: "en", resources, initAsync: false, interpolation: { escapeValue: false } });
  return instance.t;
};
const pt = lang("pt-BR");
const plain = (s: string | null | undefined) => s?.replace(/\u00a0/g, " ") ?? null;

/** A week of answers, all of them at one weekday's hour. */
const at = (day: number, hour: number, count: number) =>
  Array.from({ length: 168 }, (_, i) => (i === day * 24 + hour ? count : 0));
const both = (a: number[], b: number[]) => a.map((n, i) => n + (b[i] ?? 0));

const AGENTS = ["Ada", "Atlas", "Bea", "Caio", "Dara", "Júlia"];
const opus = { key: "claude-opus-5-5", label: "Claude Opus 5.5", provider: "anthropic" };
const gpt = { key: "gpt-5.5", label: "GPT-5.5", provider: "openai" };

/** Three days: Ada used half of them, the others less and less, and 10% by agents the reader doesn't see. */
const view = (over: Partial<UsageOverview> = {}): UsageOverview => ({
  period: "month",
  from: "2026-12-01",
  to: "2026-12-31",
  today: "2026-12-03",
  money: true,
  tokens: 1_000,
  kinds: { input: 100, output: 50, cacheRead: 800, cacheWrite: 50 },
  responses: 100,
  before: 800,
  usd: 38.49,
  billedUsd: 38.49,
  savedUsd: 210,
  hours: both(at(2, 15, 60), at(6, 3, 40)),
  days: [100, 700, 200].map((total, i) => ({
    date: `2026-12-0${i + 1}`,
    tokens: { [opus.key]: total * 0.8, [gpt.key]: total * 0.2 },
    agents: { "agent-0": i === 2 ? 0 : total * 0.5, "agent-1": i === 2 ? 120 : total * 0.2 },
  })),
  models: [
    { ...opus, tokens: 800, responses: 80, agents: ["agent-0", "agent-1", "agent-2"] },
    { ...gpt, tokens: 200, responses: 20, agents: ["agent-1", "hidden"] },
  ],
  agents: AGENTS.map((name, i) => ({
    agentId: `agent-${i}`,
    name,
    tokens: [500, 200, 100, 50, 30, 20][i] ?? 0,
    responses: [50, 20, 10, 5, 3, 2][i] ?? 0,
    ...(i === 0 ? { hours: at(6, 3, 40), usd: 38.49, savedUsd: 120 } : {}),
  })),
  outlook: null,
  accounts: [],
  api: null,
  ...over,
});
const cuts = (by: UsageWay, v = view(), groups: AgentGroup[] = []) =>
  usageCuts(pt, "pt-BR", v, overviewSources(pt, v.sources ?? []), by, groups);
const group = (id: string, ...agentIds: string[]): AgentGroup => ({ id, name: `Setor ${id}`, agentIds });

describe("the period by who used it", () => {
  test("past five agents, four rows and one for the others with those out of sight; the full list keeps them all", () => {
    const { shown, rest, all } = cuts("agents");
    expect(shown.map((c) => [c.name, c.sub, Math.round(c.share * 100)])).toEqual([
      ["Ada", "50 respostas", 50],
      ["Atlas", "20 respostas", 20],
      ["Bea", "10 respostas", 10],
      ["Caio", "5 respostas", 5],
    ]);
    // Dara and Júlia used 50, and agents the reader doesn't see 100.
    expect(rest).toMatchObject({ tokens: 150, responses: 15 });
    expect(all).toHaveLength(6);
    const parts = shown.reduce((sum, c) => sum + c.share, rest?.share ?? 0);
    expect(parts).toBeCloseTo(1);
  });

  test("a model names up to two who used it, then counts them, never one out of sight", () => {
    const { shown, rest } = cuts("models");
    expect(shown.map((c) => [c.name, c.sub])).toEqual([
      ["Opus 5.5", "3 agentes"],
      ["GPT-5.5", "Atlas"],
    ]);
    expect(rest).toBeNull();
  });

  test("by department: each the sum of its agents, those in none with a row, and all of it adds up to the period", () => {
    const kinds = { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 };
    const v = view();
    v.agents = v.agents.map((a) => ({ ...a, kinds, hours: at(1, 9, a.responses ?? 0) }));
    const list = cuts("departments", v, [group("b", "agent-2", "agent-4"), group("a", "agent-0", "agent-1")]);
    expect(list.shown.map((c) => [c.name, c.sub, c.tokens, c.mark])).toEqual([
      ["Setor a", "70 respostas", 700, { color: "graphite", icon: "person" }],
      ["Setor b", "13 respostas", 130, { color: "graphite", icon: "person" }],
      ["Sem setor", "7 respostas", 70, { color: "graphite", icon: "person" }],
    ]);
    // Agents the reader doesn't see are no department's.
    expect(list.rest).toMatchObject({ name: "outros agentes", tokens: 100, responses: 10 });
    expect(list.shown.reduce((sum, c) => sum + c.tokens, list.rest?.tokens ?? 0)).toBe(v.tokens);
    const [first] = list.shown;
    expect(first).toMatchObject({ days: [70, 490, 120], kinds: { input: 2, output: 4, cacheRead: 6, cacheWrite: 8 } });
    expect(first?.hours[33]).toBe(70);
    // Tokens and shares alone, though a key was charged for Ada.
    expect(JSON.stringify(list)).not.toMatch(/usd/i);
    expect(usageFacts(pt, "pt-BR", v, first ?? null).map((f) => f.key)).toEqual(["record", "night", "each"]);
    expect(recordUse(list, [100, 700, 200], null)).toMatchObject({ at: 1, best: { key: "a" } });
  });

  test("many departments fold into one row, never the agents in none; an empty department has no row", () => {
    const agents = Array.from({ length: 8 }, (_, i) => ({ agentId: `agent-${i}`, name: `A${i}`, tokens: 200 - i }));
    const groups = [...Array.from({ length: 7 }, (_, i) => group(`${i}`, `agent-${i}`)), group("empty", "gone")];
    const list = cuts("departments", view({ tokens: 1_572, agents }), groups);
    expect(list.shown.map((c) => c.name)).toEqual(["Setor 0", "Setor 1", "Setor 2", "Sem setor"]);
    expect(list.rest?.name).toBe("+4 setores");
    expect(list.all).toHaveLength(8);
    expect(matchCuts(list, "setor 5").rows.map((c) => c.name)).toEqual(["Setor 5"]);
  });

  test("the search is there for a long list alone, and finds a model by its maker", () => {
    expect(matchCuts(cuts("agents"), "julia")).toMatchObject({ searchable: false });
    expect(matchCuts(cuts("agents"), "julia").rows).toHaveLength(6);
    const many = view({
      models: Array.from({ length: 8 }, (_, i) => ({
        key: `id-${i}`,
        label: `Model ${i}`,
        provider: i === 7 ? "xai" : "openai",
        tokens: 100 - i,
      })),
    });
    expect(matchCuts(cuts("models", many), " XAI ").rows.map((c) => c.name)).toEqual(["Model 7"]);
    expect(matchCuts(cuts("models", many), "openai 3").rows.map((c) => c.name)).toEqual(["Model 3"]);
  });

  test("a day's parts, the biggest first, and last what nobody in sight used, however much", () => {
    const list = cuts("agents");
    expect(dayParts(list, 1, 5).map((p) => p.tokens)).toEqual([350, 140, 210]);
    expect(dayParts(list, 2, 3).map((p) => p.tokens)).toEqual([120, 80]);
    expect(dayParts(list, 1, 1).map((p) => p.name)).toEqual(["Ada"]);
  });

  test("an older server, which doesn't say who used each day, has a record day and nobody to show for it", () => {
    const old = view({ days: view().days.map(({ date, tokens }) => ({ date, tokens })) });
    const list = cuts("agents", old);
    expect(splitsDays(list)).toBe(false);
    expect(dayParts(list, 1, 3)).toEqual([]);
    expect(recordUse(list, [100, 700, 200], null)).toEqual({ at: 1, tokens: 700, best: null });
  });

  test("the record day belongs to who used it the most, and to one alone when picked", () => {
    const list = cuts("agents");
    expect(recordUse(list, [100, 700, 200], null)).toMatchObject({ at: 1, best: { name: "Ada" } });
    expect(recordUse(list, [100, 700, 200], list.shown[1] ?? null)).toMatchObject({ at: 1, tokens: 140 });
    expect(recordUse(list, [0, 0, 0], null)).toBeNull();
  });
});

describe("the page's words", () => {
  test("the period, its answers and how it compares with the one before", () => {
    expect(periodTitle(pt, "pt-BR", view())).toBe("Dezembro até agora");
    expect(periodTitle(pt, "pt-BR", view({ period: "lastMonth", from: "2026-11-01" }))).toBe("Novembro");
    expect(periodTitle(pt, "pt-BR", view({ period: "last7" }))).toBe("Últimos 7 dias");
    expect(tokensIn(pt, "pt-BR", 1)).toBe("tokens em 1 resposta");
    expect(tokensIn(pt, "pt-BR", undefined)).toBe("tokens");
    expect(compareLine(pt, "pt-BR", view(), null)).toContain("25%");
    expect(compareLine(pt, "pt-BR", view(), null)).toContain("novembro");
    expect(compareLine(pt, "pt-BR", view({ before: null }), null)).toBeNull();
    expect(compareLine(pt, "pt-BR", view({ before: 1_005 }), null)).not.toContain("%");
    expect(compareLine(pt, "pt-BR", view(), cuts("agents").shown[0] ?? null)).toBe("50% do uso do time");
  });

  test("the first day of use is a first day only with nothing before it", () => {
    const one = view({ before: null, days: view().days.slice(0, 1) });
    expect(firstDay(one)).toBe(true);
    expect(firstDay({ ...one, before: 10 })).toBe(false);
    expect(firstDay(view({ before: null }))).toBe(false);
  });

  test("the facts: what the keys charged for who sees money, nothing on plans alone, nothing the server left out", () => {
    const facts = (v: UsageOverview) => usageFacts(pt, "pt-BR", v, null);
    expect(facts(view()).map((f) => [f.key, plain(f.value)])).toEqual([
      ["record", "2 de dezembro"],
      ["night", "40 respostas"],
      ["each", "10 tokens"],
      ["cost", "US$ 38,49"],
    ]);
    expect(facts(view()).at(-1)?.label).toBe("Pago pela chave");
    // An older server adds the plans' use at the API's price: only what was paid shows.
    expect(plain(facts(view({ usd: 526 })).at(-1)?.value)).toBe("US$ 38,49");
    const [ada] = cuts("agents").shown;
    const last = (cut: typeof ada) => usageFacts(pt, "pt-BR", view(), cut ?? null).at(-1)?.key;
    expect(last(ada)).toBe("cost");
    expect(last(ada && { ...ada, usd: 300, estimate: true })).toBe("each");
    expect(facts(view({ usd: null, billedUsd: 0 })).map((f) => f.key)).toEqual(["record", "night", "each"]);
    expect(facts(view({ usd: undefined, billedUsd: undefined, hours: undefined })).map((f) => f.key)).toEqual([
      "record",
      "each",
    ]);
  });

  test("the week's hours: its peak, and what falls out of office hours", () => {
    const hours = usageHours(pt, "pt-BR", view(), null);
    expect(hours?.max).toBe(60);
    expect(hours?.line).toContain("terça-feira");
    expect(hours?.line).toContain("40%");
    expect(usageHours(pt, "pt-BR", view({ hours: undefined }), null)).toBeNull();
    expect(hourTip(pt, "pt-BR", 2 * 24 + 15, 60)).toContain("60 respostas");
    expect(nightAnswers(at(6, 3, 40))).toEqual([0, 0, 0, 40, 0, 0, 0]);
  });

  test("the cache's part in money for who sees it, else in percent", () => {
    expect(plain(usageKinds(pt, "pt-BR", view(), null)?.line)).toContain("US$ 210");
    expect(usageKinds(pt, "pt-BR", view({ savedUsd: undefined }), null)?.line).toContain("%");
    expect(
      usageKinds(pt, "pt-BR", view({ kinds: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }), null),
    ).toBeNull();
  });

  test("the chart's marks are round numbers no taller than the tallest day", () => {
    expect(dayMarks(700)).toEqual([500]);
    expect(dayMarks(9_000_000)).toEqual([5_000_000]);
    expect(dayMarks(6_000_000)).toEqual([2_000_000, 4_000_000, 6_000_000]);
  });
});

describe("the pictures people share", () => {
  const look = () => ({ color: "violet", eyes: "round" });

  test("everything the reader sees, the agents out of sight as the others, and no cost for who sees no money", () => {
    const data = posterData(pt, "pt-BR", view(), "Estúdio Aurora", look);
    expect(data).toMatchObject({ record: 1, night: [0, 0, 0, 40, 0, 0, 0], rest: { tokens: 120, responses: 12 } });
    expect(data?.agents.map((a) => a.name)).toEqual(AGENTS.slice(0, 5));
    expect(data?.words).toMatchObject({
      period: "dezembro de 2026",
      lead: "Ada carregou o time nas costas.",
      leadLine: "50 das 100 respostas do time",
    });
    expect([plain(data?.words.cost), data?.words.receipt.cost]).toEqual(["US$ 38,49", "Pago pela chave"]);
    expect(posterData(pt, "pt-BR", view({ usd: null, billedUsd: 0 }), "", look)?.words.cost).toBeNull();
  });

  test("a period nobody used has no picture", () => {
    const empty = view({ tokens: 0, days: [{ date: "2026-12-01", tokens: {} }], agents: [], models: [] });
    expect(posterData(pt, "pt-BR", empty, "", look)).toBeNull();
  });

  test("a picture's words for who can't see it, and its file's name in no language", () => {
    const data = posterData(pt, "pt-BR", view(), "", look);
    if (!data) throw new Error("no data");
    expect(posterAlt(pt, data, "night")).toContain("40 respostas enquanto a gente dormia.");
    expect(posterAlt(pt, data, "team")).toContain("Ada carregou o time nas costas.");
    expect(posterAlt(pt, data, "team", false)).toContain("Um agente carregou o time nas costas.");
    expect(posterFile(view(), "city")).toBe("agentes-chat-2026-12-city.png");
    expect(posterFile(view({ period: "last7" }), "team")).toBe("agentes-chat-2026-12-03-team.png");
  });
});
