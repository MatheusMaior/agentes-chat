import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  opensPlace,
  type TeamWeekRow,
  teamWeekCardOf,
  teamWeekRowText,
  teamWeekSectionKey,
} from "@agenteschat/client/lib/team-week";
import { resources } from "@agenteschat/i18n";
import i18next, { type TFunction } from "i18next";

/**
 * Lodi's weekly card on the phone (ADR 0137 §9), as on the web: the same card (rows that open a place, then the
 * suggestions marked under each agent's face and one button for them), and its schedule in Settings.
 */

const src = (f: string) => readFileSync(new URL(`../../src/features/${f}`, import.meta.url), "utf8");

const tOf = (lng: string) => {
  const instance = i18next.createInstance();
  void instance.init({ lng, fallbackLng: "en", resources, initAsync: false });
  return instance.t.bind(instance) as unknown as TFunction;
};

test("the day's card: what waits opens Atividade, what is stuck its conversation or task, and neither is applied", () => {
  const card = src("right-hand/TeamWeekCard.tsx");
  expect(card).toContain("const place = teamWeekRowPlace(row);");
  expect(card).toContain('? "/activity"');
  expect(card).toContain("? `/issues/");
  expect(card).toContain(": chatHref(place.channelId)) as never,");
  // Still open only while the inbox says so, and the head counts suggestions alone.
  expect(card).toContain("waiting: waiting.data?.items.map((i) => i.id),");
  expect(card).toContain('t("teamWeek.suggestions", { count: suggested.length })');
  const meta = {
    actionCard: {
      kind: "team_week",
      forUserId: "u1",
      period: "day",
      from: "2026-11-05",
      to: "2026-11-06",
      timezone: "UTC",
      stats: { done: 0, stuck: 1, waiting: 1, spentNanoUsd: 0, budgetNanoUsd: 0 },
      rows: [],
      moreRows: [
        { id: "s", kind: "stuck", agentId: "a", channelId: "c", dm: true, code: "computer", count: 2, held: false },
        { id: "waiting", kind: "waiting", count: 3, ids: ["n"], agentId: null, since: "2026-11-05T12:00:00Z" },
      ],
    },
  };
  const parsed = teamWeekCardOf(meta);
  expect(parsed?.rows.map((r) => r.kind)).toEqual(["waiting", "stuck"]);
  if (!parsed) throw new Error("Expected a daily summary");
  expect(teamWeekSectionKey(parsed)).toBe("teamWeek.needsYou");
  expect(teamWeekSectionKey({ ...parsed, rows: parsed.rows.slice(0, 1) })).toBeNull();
  const names = {
    agent: () => "Ada",
    handle: () => null,
    channel: () => "geral",
    usd: () => "",
    join: (l: string[]) => l.join(", "),
    since: () => "qui., 09:00",
  };
  expect(teamWeekRowText(tOf("pt-BR"), "pt-BR", parsed?.rows[1] as never, names)).toEqual({
    title: "Ada parou com erro 2 vezes",
    line: "O computador não respondeu.",
    action: "Abrir conversa",
  });
});

test("a number the reader named: its value and how it moved, in their language, opening where it comes from", () => {
  const row = {
    id: "kpi:k",
    kind: "kpi",
    kpiId: "k",
    name: "Sales",
    value: 3600,
    prefix: "$",
    before: 4000,
    change: -10,
    higherIsBetter: true,
    place: { to: "board", dashboardId: "d" },
  } satisfies TeamWeekRow;
  const names = {
    agent: () => "",
    handle: () => null,
    channel: () => "",
    usd: () => "",
    join: (l: string[]) => l.join(", "),
    since: () => "",
  };
  expect(teamWeekRowText(tOf("en"), "en", row, names)).toEqual({
    title: "Sales: $3,600",
    line: "Down 10% on last week",
    action: "Open where it comes from",
  });
  expect(teamWeekRowText(tOf("pt-BR"), "pt-BR", { ...row, before: null, change: null }, names).line).toBe(
    "Ainda nada da semana passada para comparar",
  );
  expect(opensPlace(row)).toBe(true);
  const card = src("right-hand/TeamWeekCard.tsx");
  expect(card).toContain('place.to === "board"');
  expect(card).toContain("lessLabel={t(teamWeekLessOf(row).key)}");
});
