import { describe, expect, test } from "bun:test";
import type { WidgetSpec } from "@agenteschat/client";
import { contrastOf } from "@agenteschat/ui/agent/engine";
import type { CustomWidgetSpec } from "@agenteschat/ui/widgets/custom";
import { groundTones } from "@agenteschat/ui/widgets/look";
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

describe("a widget's look and a custom widget on the Home Screen (ADR 0324 §7)", () => {
  const NOW = Date.parse("2026-12-15T12:00:00Z");
  const launch: CustomWidgetSpec = {
    kind: "custom",
    parts: [
      { type: "countdown", key: "launch", done: "We're live" },
      { type: "caption", text: "Doors open at 3 PM" },
    ],
    buttons: [
      { label: "Ask Ada", action: { ask: "@ada", text: "How is the launch?" } },
      { label: "Open the plan", primary: true, action: { open: "https://example.com/launch" } },
    ],
    data: { launch: "2026-12-15T17:42:00Z" },
  };
  const custom = (spec: CustomWidgetSpec, now = NOW, locale = "en") =>
    homeCard("pick", { ...source, kind: "custom", spec }, "teal", locale, name, now);

  test("carries its ground's colours in both themes, its voice and its texture, and none for the standard look", () => {
    const look = { ground: "night", voice: "display", texture: "dots" } as const;
    const w = { ...source, spec: { kind: "kpi", value: 42 } as const, look };
    const card = homeCard("pick", w, "teal", "en", name);
    expect(card.look).toMatchObject({ voice: "display", texture: "dots" });
    for (const dark of [false, true]) {
      const tones = groundTones("night", dark);
      const shown = card.look?.[dark ? "dark" : "light"];
      expect(shown).toMatchObject({ ground: tones.ground, ink: tones.ink, muted: tones.muted, go: tones.go });
      // Only what the native views draw with goes to the system, each colour one they read.
      expect(Object.keys(shown ?? {}).sort()).toEqual(
        ["accent", "bad", "go", "goInk", "good", "ground", "ink", "line", "muted"].sort(),
      );
      for (const color of Object.values(shown ?? {})) expect(color).toMatch(/^#[0-9a-f]{6}$/i);
      // The texture's cells, see-through on the web and the phone, are laid over the ground.
      expect(shown?.line).not.toBe(tones.ground);
    }
    // A background read keeps the agent's ink and redraws the same card.
    expect(homeCard("pick", w, card, "en", name)).toEqual(card);
    expect(homeCard("pick", { ...w, look: null }, "teal", "en", name).look).toBeUndefined();
  });

  test("only a healthy standalone reading asks for the agent portrait and the note", () => {
    const look = { ground: "night", voice: "display", texture: "dots" } as const;
    const spec = { ...launch, note: "Invitations sent.", data: { ...launch.data, private: "PRIVATE" } };
    const w = { ...source, spec, kind: spec.kind, look };
    let draws = 0;
    const colors = {
      light: "#1144cc",
      dark: "#4488ff",
      makePortrait: () => {
        draws++;
        return "portrait";
      },
    };
    const card = homeCard("pick", w, colors, "en", name, NOW);
    expect(card.note).toBe("Invitations sent.");
    expect(card.lines).toEqual(["Doors open at 3 PM"]);
    expect(card.layout).toBe("agent");
    expect(card.portrait).toBe("portrait");
    // A background wake has only the last pinned card, without a directory or drawing context.
    expect(homeCard("pick", w, card, "en", name, NOW)).toEqual(card);
    expect(JSON.stringify(card)).not.toContain("PRIVATE");
    expect(custom(spec).layout).toBeUndefined();
    const failed = homeCard("pick", { ...w, status: "failed" }, colors, "en", name, NOW);
    expect(failed.note).toBeUndefined();
    expect(failed.layout).toBeUndefined();
    const chart = homeCard(
      "pick",
      { ...w, kind: "kpi", spec: { kind: "kpi", value: 12, spark: [1, 2, 3] } },
      colors,
      "en",
      name,
      NOW,
    );
    expect(chart.layout).toBeUndefined();
    for (const layout of ["score", "simple"] as const) {
      const alternate = homeCard("pick", { ...w, look: { ...look, layout } }, colors, "en", name, NOW);
      expect(alternate.layout).toBe(layout);
      expect(alternate.portrait).toBeUndefined();
      expect(alternate.countdown).toEqual(card.countdown);
      expect(alternate.button).toEqual(card.button);
    }
    expect(draws).toBe(1);
  });

  test("a single score sends separate wheels for plain digits and keeps the native fallback", () => {
    const look = { ground: "lime", layout: "score", voice: "mono", texture: "plain" } as const;
    const spec = { kind: "kpi", value: 128 } as const;
    const w = { ...source, spec, kind: spec.kind, look };
    const card = homeCard("pick", w, "sky", "pt-BR", name);
    expect(card.scores?.map((it) => it.value)).toEqual(["1", "2", "8"]);
    expect(card.value).toBe("128");
    for (const other of [
      { ...spec, prefix: "R$" },
      { ...spec, value: -128 },
      { ...spec, value: 1280 },
    ]) {
      expect(homeCard("pick", { ...w, spec: other }, card, "pt-BR", name).scores).toBeUndefined();
    }
  });

  test("a paired score includes both labels, formatted values and the plain rows for a narrow host", () => {
    const spec: WidgetSpec = {
      kind: "stats",
      items: [
        { label: "Resolved", value: 1280 },
        { label: "Open", value: 12 },
      ],
      note: "I took the rest.",
    };
    const look = { ground: "lime", layout: "score", voice: "display", texture: "plain" } as const;
    const w = { ...source, spec, kind: spec.kind, look };
    const card = homeCard("pick", w, "sky", "pt-BR", name);
    expect(card).toMatchObject({
      layout: "score",
      scores: [
        { label: "Resolved", value: "1.280" },
        { label: "Open", value: "12" },
      ],
      lines: ["Resolved · 1.280", "Open · 12"],
      note: spec.note,
    });
    expect(card.portrait).toBeUndefined();
    expect(homeCard("pick", { ...w, status: "failed" }, card, "pt-BR", name).scores).toBeUndefined();
    expect(homeCard("pick", { ...w, look: null }, card, "pt-BR", name).scores).toBeUndefined();
  });

  test("the update stamp and countdown use the phone's hour format", () => {
    const morning = new Date(2026, 11, 16, 8, 5);
    const iso = morning.toISOString();
    const spec = { ...launch, data: { launch: iso } };
    const widget = { ...source, kind: spec.kind, spec, refreshedAt: iso };
    for (const [locale, hour] of [
      ["en-US", "numeric"],
      ["pt-BR", "2-digit"],
    ] as const) {
      const card = homeCard("pick", widget, "teal", locale, name, morning.getTime() - 60_000);
      const expected = morning.toLocaleString(locale, { day: "numeric", month: "short", hour, minute: "2-digit" });
      expect(card.stamp).toBe(expected);
      expect(card.value).toBe(expected);
    }
  });

  test("a countdown runs by the system's clock: the card says its time and stays the same as time passes", () => {
    const card = custom(launch);
    expect(card.countdown).toEqual({ to: "2026-12-15T17:42:00.000Z", done: "We're live" });
    expect(card.value).toBe(
      new Date("2026-12-15T17:42:00Z").toLocaleString("en", {
        day: "numeric",
        month: "short",
        hour: "numeric",
        minute: "2-digit",
      }),
    );
    expect(card.lines).toEqual(["Doors open at 3 PM"]);
    // The store reloads the system's widgets only for a changed card.
    expect(custom(launch, NOW + 60_000)).toEqual(card);
    // Once its time came it says its agent's words, else the reader's "Now".
    const after = Date.parse("2026-12-15T18:00:00Z");
    expect(custom(launch, after).value).toBe("We're live");
    const plain = { ...launch, parts: [{ type: "countdown", to: "2026-12-15T17:42:00Z" }] } as CustomWidgetSpec;
    expect(custom(plain).countdown?.done).toBe("widgets.kindWords.leftDone");
    expect(custom(plain, after).value).toBe("widgets.kindWords.leftDone");
    // A first number or word is the reading: the countdown after it isn't.
    const first = { ...launch, parts: [{ type: "number", value: 12, unit: "days" }, ...launch.parts] };
    expect(custom(first as CustomWidgetSpec)).toMatchObject({ value: "12 days" });
    expect(custom(first as CustomWidgetSpec).countdown).toBeUndefined();
    // A time it can't read is no countdown.
    expect(custom({ ...launch, data: { launch: "soon" } }).countdown).toBeUndefined();
  });

  test("its main button keeps its words, and only a safe address it opens", () => {
    expect(custom(launch).button).toEqual({ label: "Open the plan", url: "https://example.com/launch" });
    const ask = { ...launch, buttons: [{ label: "Ask Ada", action: { ask: "@ada", text: "Status?" } }] };
    expect(custom(ask as CustomWidgetSpec).button).toEqual({ label: "Ask Ada" });
    const bad = { ...launch, buttons: [{ label: "Run", action: { open: "javascript:alert(1)" } }] };
    expect(custom(bad).button).toEqual({ label: "Run" });
    expect(custom({ ...launch, buttons: [] }).button).toBeUndefined();
    expect(show({ kind: "kpi", value: 1 }).button).toBeUndefined();
  });
});
