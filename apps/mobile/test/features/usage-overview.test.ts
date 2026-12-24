import { describe, expect, test } from "bun:test";
import { keys } from "@agenteschat/client";
import { OTHER_MODELS, overviewDays, overviewLists, overviewMatches } from "@agenteschat/client/lib/usage-overview";
import { axisOffsets } from "@agenteschat/ui/sky/chart";
import { QueryClient } from "@tanstack/react-query";
import {
  agentTones,
  compactUsage,
  dayAt,
  dayReading,
  monthDays,
  outlookReading,
  overviewShown,
  personValue,
  restOffset,
  stepReading,
  tabKeys,
  usageTabOf,
  visiblePerson,
} from "../../src/features/usage/logic";
import { translator } from "./fixtures";

describe("IA e uso's tabs", () => {
  test("its usage address opens on how much was used, or on the tab it names", () => {
    expect([undefined, "", "agents", "people", "accounts", "x"].map(usageTabOf)).toEqual([
      "usage",
      "usage",
      "agents",
      "people",
      "usage",
      "usage",
    ]);
  });

  test("a pull reads what the tab in view shows, the queries under each key too", () => {
    const qc = new QueryClient();
    const shown = {
      hub: keys.aiAccounts("o"),
      order: keys.accountOrder("o"),
      apiKeys: keys.credentials("o"),
      status: keys.aiStatus("o"),
      agents: keys.agents("o"),
      settings: keys.settings("o"),
      plans: keys.planUsage("o"),
      overview: keys.usageOverview("o", "month", "a1"),
      composio: keys.composioUsage("o"),
      report: keys.usageReport("o"),
      people: keys.peopleUsage("o"),
      mine: keys.personUsage("o", "u1"),
      other: keys.aiAccounts("o2"),
    };
    for (const key of Object.values(shown)) qc.setQueryData(key, 1);
    const read = (tab: Parameters<typeof tabKeys>[0]) => {
      const found = tabKeys(tab, "o", "u1").flatMap((queryKey) => qc.getQueryCache().findAll({ queryKey }));
      return Object.entries(shown).flatMap(([name, key]) =>
        found.some((q) => JSON.stringify(q.queryKey) === JSON.stringify(key)) ? [name] : [],
      );
    };
    expect(read("accounts")).toEqual(["hub", "order", "apiKeys", "status", "agents", "settings", "plans", "overview"]);
    expect(read("agents")).toEqual(["hub", "order", "apiKeys", "status", "agents"]);
    expect(read("usage")).toEqual(["plans", "overview", "composio", "report"]);
    expect(read("people")).toEqual(["people", "mine"]);
  });
});

describe("reading a usage chart on the phone", () => {
  test("the picker, API totals and legend all make room for a narrow pane or large text", () => {
    expect(compactUsage(360, 1)).toBe(false);
    expect(compactUsage(320, 1)).toBe(true);
    expect(compactUsage(412, 2)).toBe(true);
    expect(compactUsage(768, 2)).toBe(false);
  });

  test("the edges and the gaps pick the nearest day, never a projection", () => {
    // Four 12 pt columns separated by three 3 pt gaps.
    const at = (x: number) => dayAt(x, 57, 4, 3);
    expect([0, 13, 14, 29, 43, 44, 57].map(at)).toEqual([0, 0, 1, 2, 2, null, null]);
    expect(dayAt(57, 57, 4, 4)).toBe(3);
    expect(dayAt(0, 0, 4, 3)).toBeNull();
    expect(dayAt(2, 180, 0, 0)).toBeNull();
    expect(at(-1)).toBeNull();
    expect(dayAt(58, 57, 4, 4)).toBeNull();
  });

  test("the screen reader starts on the last reading and stays between the first and last", () => {
    expect(stepReading(null, 0, 1)).toBeNull();
    expect(stepReading(null, 1, -1)).toBe(0);
    expect(stepReading(null, 7, -1)).toBe(5);
    expect(stepReading(0, 7, -1)).toBe(0);
    expect(stepReading(2, 7, 1)).toBe(3);
    expect(stepReading(6, 7, 1)).toBe(6);
  });

  test("today's reading includes all tokens and the three largest displayed series, grouping the smaller models", async () => {
    const t = await translator("pt-BR");
    const { models } = overviewLists(t, {
      agents: [],
      models: ["a", "b", "c", "d", "e", "f", "g"].map((key) => ({
        key,
        label: key.toUpperCase(),
        provider: "",
        tokens: 20,
      })),
    });
    // F is searchable on its own, but its daily tokens still count towards Other in the chart.
    expect(overviewMatches(models, "f").rows.map((m) => m.name)).toEqual(["F"]);
    const series = models.rows.map((m) => ({ ...m, color: m.key }));
    const keys = series.map((m) => m.key).filter((k) => k !== OTHER_MODELS);
    const { days } = overviewDays(
      {
        period: "month",
        today: "2026-12-08",
        to: "2026-12-09",
        days: [
          { date: "2026-12-07", tokens: { a: 20 } },
          { date: "2026-12-08", tokens: { a: 1, b: 4, c: 0, d: 8, e: 3, f: 2 } },
        ],
      },
      keys,
    );
    const readings = days.map((day) => dayReading(t, "pt-BR", day, series, String));
    expect(readings[0]?.title).not.toContain("até agora");
    expect(readings[1]?.title).toContain("até agora: 18");
    expect(readings[1]?.parts.map((part) => [part.key, part.value])).toEqual([
      ["d", 8],
      [OTHER_MODELS, 5],
      ["b", 4],
    ]);
    expect(readings[1]?.spoken).toContain("D · 8");
    expect(readings[2]).toBeNull();
  });

  test("a plan is a percent, and the API's points use UTC and only show money when the server sends a budget", () => {
    const point = { at: "2026-12-01T00:15:00.000Z", percent: 25 };
    expect(outlookReading("en", { kind: "plan" }, point)).toEndWith(" · 25%");
    expect(outlookReading("en", { kind: "api" }, point)).toStartWith("Dec 1 ");
    expect(outlookReading("en", { kind: "api" }, point)).toEndWith(" · 25%");
    expect(outlookReading("en", { kind: "api", budgetUsd: 30 }, point)).toEndWith(" · $7.50");
  });

  test("measured ticks stay within the plot and leave room for today, even with large text", () => {
    const first = { x: 3, label: "1 de outubro" };
    const next = { x: 72, label: "8" };
    const today = { x: 114, label: "hoje", today: true };
    const last = { x: 199, label: "29" };
    const ticks = [first, next, today, last];
    expect(axisOffsets(ticks, {}, 200).size).toBe(0);
    const offsets = axisOffsets(ticks, { "1 de outubro": 80, "8": 16, hoje: 60, "29": 28 }, 200, 4);
    expect(offsets.get(first)).toBe(0);
    expect(offsets.has(next)).toBe(false);
    expect(offsets.get(today)).toBe(84);
    expect(offsets.get(last)).toBe(172);
    expect(axisOffsets([first], { "1 de outubro": 80 }, 50).size).toBe(0);
  });
});

describe("every account, or one", () => {
  test("every account, the one the numbers on screen are for, or the overview as it was for an older server", () => {
    const sources = [{ key: "m1:claude_code:a1" }, { key: "api" }];
    expect(overviewShown({ account: null }, sources)).toEqual({ mode: "legacy" });
    expect(overviewShown({ account: null, sources: [] }, sources)).toEqual({ mode: "all" });
    expect(overviewShown({ account: "api", sources: [] }, sources)).toEqual({
      mode: "account",
      source: { key: "api" },
    });
    // One the server no longer lists: every account, until the screen picks every account again.
    expect(overviewShown({ account: "m9:codex:a9", sources: [] }, sources)).toEqual({ mode: "all" });
  });

  test("a row down the page brings the account's view from where the page rests: under iOS's bar, else at 0", () => {
    expect(restOffset(true, false, 96)).toBe(-96);
    // A pane's bar stands above the page (ADR 0212); Android lays the page out under its bar.
    expect(restOffset(true, true, 52)).toBe(0);
    expect(restOffset(false, false, 64)).toBe(0);
  });
});

describe("use by person", () => {
  test("agents sharing a color have distinct shades and keep other agents' colors intact", () => {
    for (const dark of [false, true]) {
      const colors = agentTones(["sky", "rose", "sky", "sky"], dark);
      expect(new Set(colors).size).toBe(4);
      expect(colors.slice(0, 2)).toEqual(agentTones(["sky", "rose"], dark));
    }
  });

  test("only viewers can open another person's report and invalid route ids never start a query", () => {
    expect(visiblePerson("me", "me", false)).toBe("me");
    expect(visiblePerson("other", "me", false)).toBeNull();
    expect(visiblePerson("other", null, false)).toBeNull();
    expect(visiblePerson("other", "me", true)).toBe("other");
    expect(visiblePerson("../settings", "me", true)).toBeNull();
  });

  test("a sparse month keeps idle days, includes leap day, and marks only the future as ahead", () => {
    const days = monthDays(
      "2028-02",
      "2028-02-28",
      new Map([
        ["2028-02-02", { ada: 1, atlas: 2 }],
        ["2028-02-28", { ada: 4, atlas: 1 }],
      ]),
    );
    expect(days).toHaveLength(29);
    expect(days[0]).toMatchObject({ date: "2028-02-01", total: 0, ahead: false });
    expect(days[1]).toMatchObject({ total: 3, parts: { ada: 1, atlas: 2 } });
    expect(days[27]).toMatchObject({ total: 5, today: true });
    expect(days[28]).toMatchObject({ date: "2028-02-29", ahead: true, today: false });
    expect(monthDays("2026-02", "2026-02-01", new Map())).toHaveLength(28);
  });

  test("a member reads a share, a viewer reads the cost and whether it is estimated", async () => {
    const t = await translator("en");
    expect(personValue(t, "en", { money: false, estimated: true }, 4.5)).toBe("4.5%");
    expect(personValue(t, "en", { money: false, estimated: false }, 0.1)).toBe("<1%");
    expect(personValue(t, "en", { money: true, estimated: true }, 4.5)).toBe("≈ $4.50");
    expect(personValue(t, "en", { money: true, estimated: false }, 4.5)).toBe("$4.50");
  });
});
