import { describe, expect, test } from "bun:test";
import type { WidgetSpec } from "@agenteschat/client";
import { contrastOf } from "@agenteschat/ui/agent/engine";
import { exampleWidgetSpec, WIDGET_KINDS } from "@agenteschat/ui/widgets/spec";
import { exampleWordsOf, widgetTones } from "../../src/features/dashboards/logic";
import { type CardSource, homeCard } from "../../src/features/home-widgets/card";
import { AGENT_COLORS } from "../../src/features/shared/logic";

const name = (key: string) => key;
const source: CardSource = {
  title: "  Orders  ",
  kind: "kpi",
  spec: null,
  status: "ok",
  wait: null,
  refreshedAt: "2026-04-05T12:34:00Z",
};
const show = (spec: WidgetSpec, locale = "en") =>
  homeCard("pick", { ...source, spec, kind: spec.kind }, "teal", locale, name);

describe("the dashboard data on the Home Screen", () => {
  test("every kind can be read in a small space, with numbers and a date in the phone's language", () => {
    for (const kind of WIDGET_KINDS) {
      const card = show(exampleWidgetSpec(kind, exampleWordsOf(name)));
      expect(card.value || card.lines[0]).toBeTruthy();
      expect(card.lines.length).toBeLessThanOrEqual(4);
      expect(card.title).toBe("Orders");
      expect(card.stamp).toContain("Apr");
      expect(card.light).toMatch(/^#[0-9a-f]{6}$/i);
      expect(card.dark).not.toEqual(card.light);
      expect(card.status).toBe("");
      for (const point of card.chart?.points ?? []) {
        expect(point).toBeGreaterThanOrEqual(0);
        expect(point).toBeLessThanOrEqual(1);
      }
    }
    expect(show({ kind: "kpi", prefix: "R$", value: 18420 }, "pt-BR").value).toBe("R$ 18.420");
  });

  test("highlighted chart labels stay readable in both themes, including custom colors and background updates", () => {
    const spec: WidgetSpec = { kind: "bars", labels: ["Mon", "Tue"], values: [2, 5], alertIndex: 0 };
    const w = { ...source, spec, kind: spec.kind };
    for (const color of [...AGENT_COLORS, "#05057d", "#c3c32d", "#111111", "#ffffff"] as const) {
      const card = homeCard("pick", w, color, "en", name);
      expect(contrastOf(card.dark, "#202020")).toBeGreaterThanOrEqual(4.5);
      expect(contrastOf(card.light, "#ffffff")).toBeGreaterThanOrEqual(4.5);
      expect(homeCard("pick", w, card, "en", name)).toEqual(card);
    }
    const blue = homeCard("pick", w, "sky", "en", name);
    expect(blue.dark).toBe(widgetTones("sky", true).stroke);
    expect(blue.light).toBe(widgetTones("sky", false).stroke);
  });

  test("shows the latest reading, a bar called out by the agent, and a goal even when it went past 100%", () => {
    expect(show({ kind: "line", labels: ["Mon", "Tue", "Wed"], values: [-2, 4, 1], unit: "ms" })).toMatchObject({
      value: "1 ms",
      lines: ["Wed"],
      chart: { style: "line", points: [0, 1, 0.5] },
    });
    expect(show({ kind: "bars", labels: ["Mon", "Tue"], values: [8, 10], alertIndex: 0 })).toMatchObject({
      value: "8",
      lines: ["Mon"],
      chart: { style: "bars", points: [0.8, 1], labels: ["Mon", "Tue"], readings: ["8", "10"], focus: 0 },
    });
    expect(show({ kind: "goal", line: "12 of 10", pct: 120 })).toMatchObject({
      value: "120%",
      lines: ["12 of 10"],
      chart: { style: "goal", points: [1] },
    });
    expect(show({ kind: "kpi", value: 0, spark: [0, 0] }).chart?.points).toEqual([0.5, 0.5]);
    // The chart kit's monotone curve reaches the peak without overshooting it.
    expect(show({ kind: "kpi", value: 2, spark: [1, 3, 1] }).chart?.controls).toEqual([0.5, 1, 1, 0.5]);
    expect(show({ kind: "bars", labels: ["A", "B"], values: [-3, 1] }).chart).toEqual({
      style: "bars",
      points: [0, 1],
      zero: 0.75,
      labels: ["A", "B"],
      readings: ["-3", "1"],
    });
    expect(show({ kind: "days", end: "2026-01-01", values: Array(182).fill(0) }).chart?.points).toEqual(
      Array(14).fill(0),
    );
  });

  test("preserves comparison, agent and chart labels for native rendering and later background reads", () => {
    const look = { agent: "Atlas", face: "png", dark: "#ffffff", light: "#000000", internal: "PRIVATE" };
    const spec = { kind: "kpi", value: 42, delta: { text: "+8%", up: true }, note: "vs. yesterday" } as const;
    const card = homeCard("pick", { ...source, spec }, look, "en", name);
    expect(card).toMatchObject({ agent: "Atlas", face: "png", value: "42", lines: [spec.note], delta: spec.delta });
    expect(JSON.stringify(card)).not.toContain("PRIVATE");
    const bars = { kind: "bars" as const, labels: ["Seg", "Ter"], values: [1.5, 2], unit: "kg" };
    const next = homeCard("pick", { ...source, kind: "bars", spec: bars }, card, "pt-BR", name);
    expect(next).toMatchObject({
      agent: "Atlas",
      face: "png",
      chart: { labels: bars.labels, readings: ["1,5", "2"], unit: "kg" },
    });
    expect(next.delta).toBeUndefined();
  });

  test("puts the most urgent check first, caps long summaries and keeps shares adding up to 100", () => {
    const rows = [
      { label: "Site", value: "100%", state: "ok" as const, checks: [1] },
      { label: "API", value: "Down", state: "down" as const, checks: [0] },
    ];
    expect(show({ kind: "status", rows }).lines).toEqual(["API · Down", "Site · 100%"]);
    expect(rows[0]?.state).toBe("ok");
    const items = ["**Weather**\nreport", "😀".repeat(99), "3", "4", "5"];
    const lines = show({ kind: "text", items }).lines;
    expect(lines[0]).toBe("Weather report");
    expect(lines[1]?.length).toBeLessThanOrEqual(128);
    expect(lines[1]).toMatch(/😀…$/u);
    expect(lines).toHaveLength(4);
    const parts = ["A", "B", "C"].map((label) => ({ label, value: 1 }));
    expect(show({ kind: "share", parts }).lines).toEqual(["A · 34%", "B · 33%", "C · 33%"]);
  });

  test("never shares the prompt, internal IDs or error detail, and keeps the last reading through a failure", () => {
    const w = {
      ...source,
      title: "",
      prompt: "PRIVATE",
      agentId: "PRIVATE",
      failure: { detail: "PRIVATE" },
      history: ["PRIVATE"],
    };
    const empty = homeCard("pick", { ...w, status: "building", refreshedAt: null }, "sky", "en", name);
    expect(empty).toMatchObject({ title: "widgets.kinds.kpi", status: "widgets.doing.building", stamp: "", lines: [] });
    expect(JSON.stringify(empty)).not.toContain("PRIVATE");
    const failed = homeCard("pick", { ...w, status: "failed", spec: { kind: "kpi", value: 31 } }, "sky", "en", name);
    expect(failed).toMatchObject({ value: "31", status: "widgets.status.failed" });
    expect(JSON.stringify(failed)).not.toContain("PRIVATE");
    const waiting = homeCard(
      "pick",
      {
        ...w,
        status: "updating",
        wait: {
          code: "budget",
          source: null,
          scope: null,
          model: null,
          resetsAt: null,
          since: null,
          canContinue: false,
        },
      },
      "sky",
      "en",
      name,
    );
    expect(waiting.status).toBe("agora.sections.waiting");
  });
});
