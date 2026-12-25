import { describe, expect, test } from "bun:test";
import {
  type CustomWidgetSpec,
  clockOf,
  countdownDelay,
  customActionKind,
  DAY_MS,
  fillText,
  initialsOf,
  parseGoTarget,
  pressCustom,
  primaryIndex,
  safeOpenUrl,
  withKeptData,
} from "../src/widgets/custom";
import { specHeadline, validateWidgetSpec, WIDGET_KINDS } from "../src/widgets/spec";

/** Days without an incident: a number read from data, its record, a reset and the tape. */
const days = {
  kind: "custom",
  parts: [
    { type: "number", key: "days", unit: "dias" },
    { type: "caption", text: "Recorde: {record} dias" },
    { type: "tape" },
  ],
  buttons: [{ label: "Zerar", action: { set: { days: 0 } } }],
  data: { days: 12, record: 41 },
};

const check = (raw: unknown) => validateWidgetSpec(raw);
const errorOf = (raw: unknown) => {
  const out = validateWidgetSpec(raw);
  return out.ok ? null : out.error;
};

describe("the custom kind", () => {
  test("is a kind like the others", () => {
    expect(WIDGET_KINDS).toContain("custom");
  });

  test("keeps its parts, buttons and data, trimmed", () => {
    const out = check({
      ...days,
      parts: [{ type: "number", key: "days", unit: " dias ", color: "red" }, ...days.parts.slice(1)],
      note: "Leio o Sentry de hora em hora",
    });
    expect(out).toEqual({
      ok: true,
      spec: {
        kind: "custom",
        parts: [
          { type: "number", key: "days", unit: "dias" },
          { type: "caption", text: "Recorde: {record} dias" },
          { type: "tape" },
        ],
        buttons: [{ label: "Zerar", action: { set: { days: 0 } } }],
        data: { days: 12, record: 41 },
        note: "Leio o Sentry de hora em hora",
      },
    });
  });

  test("draws every part a widget may hold", () => {
    const out = check({
      kind: "custom",
      parts: [
        { type: "countdown", to: "2026-12-15T15:00:00-03:00", done: "Agora" },
        { type: "word", key: "chosen" },
        { type: "progress", value: 72 },
        { type: "bars", values: [1, 4, 2], labels: ["a", "b", "c"] },
        { type: "line", values: [1, 2, 3] },
        { type: "dots", values: [1, 0, 0.5, 2, -1], columns: 5 },
        { type: "people", key: "names", caption: "{names} pessoas" },
        { type: "stars", value: 9 },
      ],
      buttons: [{ label: "Sortear", primary: true, action: { pick: "names", into: "chosen" } }],
      data: { names: ["Walter", "Marina"], chosen: "Marina" },
    });
    expect(out.ok).toBe(true);
    if (!out.ok || out.spec.kind !== "custom") return;
    expect(out.spec.parts[5]).toEqual({ type: "dots", values: [1, 0, 0.5, 1, 0], columns: 5 });
    expect(out.spec.parts[7]).toEqual({ type: "stars", value: 5 });
  });

  test("says what's wrong in words an agent can fix", () => {
    expect(errorOf({ kind: "custom", parts: [] })).toContain("1 to 8");
    expect(errorOf({ kind: "custom", parts: [{ type: "gauge" }] })).toContain("one of number, word");
    expect(errorOf({ kind: "custom", parts: [{ type: "tape" }] })).toContain("besides the tape");
    expect(errorOf({ ...days, data: { days: 12 } })).toContain("{record}");
    expect(errorOf({ ...days, data: { days: "12", record: 41 } })).toContain("as a number");
    expect(errorOf({ ...days, data: { Days: 1 } })).toContain("lowercase");
    expect(errorOf({ kind: "custom", parts: [{ type: "countdown", to: "amanhã às 3" }] })).toContain("ISO time");
    expect(errorOf({ kind: "custom", parts: [{ type: "checklist", key: "todo" }], data: { todo: 3 } })).toContain(
      "as a checks",
    );
  });

  test("a button opens https only, goes to a place of the app, or asks an agent", () => {
    const button = (action: unknown) =>
      errorOf({ kind: "custom", parts: [{ type: "word", text: "Reunião" }], buttons: [{ label: "Ir", action }] });
    expect(button({ open: "https://meet.example.com/abc" })).toBeNull();
    expect(button({ open: "http://meet.example.com/abc" })).toContain("https");
    expect(button({ open: "javascript:alert(1)" })).toContain("https");
    expect(button({ open: "https://user:pass@example.com" })).toContain("https");
    expect(button({ go: "@ada" })).toBeNull();
    expect(button({ go: "#vendas" })).toBeNull();
    expect(button({ go: "tasks" })).toBeNull();
    expect(button({ go: "board:0190d8e2-6b4a-7000-8000-000000000001" })).toBeNull();
    expect(button({ go: "settings" })).toContain("@handle");
    expect(button({ ask: "@nina", text: "Me dá o resumo da reunião" })).toBeNull();
    expect(button({ ask: "nina", text: "oi" })).toContain("@handle");
    expect(button({ launch: "rockets" })).toContain("one of open");
  });

  test("a button changes only values its data holds, of their kind", () => {
    const button = (action: unknown, data: Record<string, unknown> = { n: 1, who: "Ana", names: ["Ana", "Bia"] }) =>
      errorOf({ kind: "custom", parts: [{ type: "number", key: "n" }], buttons: [{ label: "Ir", action }], data });
    expect(button({ set: { n: 0, who: "Bia" } })).toBeNull();
    expect(button({ set: { n: "zero" } })).toContain("number only");
    expect(button({ set: { gone: 1 } })).toContain("isn't in `data`");
    expect(button({ add: { n: 1 } })).toBeNull();
    expect(button({ add: { who: 1 } })).toContain("isn't a number");
    expect(button({ add: { n: 0 } })).toContain("other than 0");
    expect(button({ pick: "names", into: "who" })).toBeNull();
    expect(button({ pick: "who", into: "names" })).toContain("as a names");
  });

  test("two buttons at most, one of them filled", () => {
    const b = { label: "x", action: { go: "home" } };
    const base = { kind: "custom", parts: [{ type: "word", text: "Oi" }] };
    expect(errorOf({ ...base, buttons: [b, b, b] })).toContain("at most 2");
    expect(
      errorOf({
        ...base,
        buttons: [
          { ...b, primary: true },
          { ...b, primary: true },
        ],
      }),
    ).toContain("one button");
    expect(primaryIndex([b, { ...b, primary: true }])).toBe(1);
    expect(primaryIndex([b, b])).toBe(0);
  });
});

describe("a press", () => {
  const spec = check(days);
  const custom = (spec.ok ? spec.spec : null) as CustomWidgetSpec;

  test("sets, adds and picks in the widget's own data", () => {
    const reset = pressCustom(custom, { button: 0 });
    expect(reset.ok && reset.spec.data).toEqual({ days: 0, record: 41 });
    const counter: CustomWidgetSpec = {
      kind: "custom",
      parts: [{ type: "number", key: "cafes" }],
      buttons: [{ label: "+1", action: { add: { cafes: 0.1 } } }],
      data: { cafes: 0.2 },
    };
    const more = pressCustom(counter, { button: 0 });
    expect(more.ok && more.spec.data?.cafes).toBe(0.3);
  });

  test("a pick never repeats the last name when it has another", () => {
    const lunch: CustomWidgetSpec = {
      kind: "custom",
      parts: [{ type: "word", key: "chosen" }],
      buttons: [{ label: "Sortear", action: { pick: "names", into: "chosen" } }],
      data: { names: ["Ana", "Bia"], chosen: "Ana" },
    };
    for (const r of [0, 0.5, 0.99]) {
      const out = pressCustom(lunch, { button: 0 }, () => r);
      expect(out.ok && out.spec.data?.chosen).toBe("Bia");
    }
  });

  test("ticks a checklist's item, and only a listed checklist", () => {
    const list: CustomWidgetSpec = {
      kind: "custom",
      parts: [{ type: "checklist", key: "todo" }],
      data: {
        todo: [
          { text: "Testes", done: false },
          { text: "Changelog", done: true },
        ],
        other: [],
      },
    };
    const out = pressCustom(list, { check: { key: "todo", index: 0 } });
    expect(out.ok && out.spec.data?.todo).toEqual([
      { text: "Testes", done: true },
      { text: "Changelog", done: true },
    ]);
    expect(pressCustom(list, { check: { key: "todo", index: 5 } })).toEqual({ ok: false, error: "no_such_item" });
    expect(pressCustom(list, { check: { key: "other", index: 0 } })).toEqual({ ok: false, error: "no_such_item" });
  });

  test("opening, going and asking are the app's, never a change", () => {
    const go: CustomWidgetSpec = { ...custom, buttons: [{ label: "Abrir", action: { go: "tasks" } }] };
    expect(pressCustom(go, { button: 0 })).toEqual({ ok: false, error: "not_a_change" });
    expect(pressCustom(go, { button: 3 })).toEqual({ ok: false, error: "no_such_button" });
    expect(customActionKind({ open: "https://example.com" })).toBe("open");
    expect(customActionKind({ add: { n: 1 } })).toBe("change");
  });

  test("a refresh keeps the values its agent leaves out, while its parts still read them", () => {
    const before: CustomWidgetSpec = { ...custom, data: { days: 3, record: 41, gone: "x" } };
    const next = withKeptData({ ...days, data: { record: 42 } }, before);
    expect(next).toEqual({ ...days, data: { record: 42, days: 3 } });
    expect(check(next).ok).toBe(true);
    // Not a custom spec, or nothing kept: as it came.
    const kpi = { kind: "kpi", value: 1 };
    expect(withKeptData(kpi, before)).toBe(kpi);
    expect(withKeptData(days, null)).toBe(days);
    // What the agent gives wins.
    expect(withKeptData({ ...days, data: { days: 9, record: 42 } }, before)).toEqual({
      ...days,
      data: { days: 9, record: 42 },
    });
  });
});

describe("reading a custom widget", () => {
  test("text reads its values in the reader's language", () => {
    expect(fillText("Recorde: {record} dias", { record: 1041 }, (n) => n.toLocaleString("pt-BR"))).toBe(
      "Recorde: 1.041 dias",
    );
    expect(fillText("{names} já mandaram", { names: ["a", "b"] })).toBe("2 já mandaram");
    expect(fillText("{gone}", {})).toBe("{gone}");
  });

  test("its headline is its number and its caption", () => {
    const spec = check(days);
    expect(spec.ok && specHeadline(spec.spec)).toBe("12 dias · Recorde: 41 dias");
  });

  test("places, addresses and initials", () => {
    expect(parseGoTarget("@Ada")).toEqual({ kind: "agent", handle: "ada" });
    expect(parseGoTarget("#suporte-n1")).toEqual({ kind: "channel", name: "suporte-n1" });
    expect(parseGoTarget("#영업")).toEqual({ kind: "channel", name: "영업" });
    expect(parseGoTarget("# x")).toBeNull();
    expect(safeOpenUrl(" https://example.com/a?b=1 ")).toBe("https://example.com/a?b=1");
    expect(safeOpenUrl("https://localhost")).toBeNull();
    expect(initialsOf("Walter Lima")).toBe("WL");
    expect(initialsOf("ana")).toBe("A");
  });
});

describe("a countdown", () => {
  test("keeps three columns, with minutes in the last one until the last day", () => {
    expect(clockOf(102 * DAY_MS + 2 * 3_600_000 + 18 * 60_000)?.label).toBe("102:02:18");
    expect(clockOf(DAY_MS)?.groups.map((g) => g.key)).toEqual(["d", "h", "m"]);
    expect(clockOf(DAY_MS - 1)?.label).toBe("23:59:59");
    expect(clockOf((25 * 60 + 40) * 1000)?.label).toBe("00:25:40");
    expect(clockOf(470)?.label).toBe("00:00:01");
    expect(clockOf(0)).toBeNull();
  });

  test("draws when the next group changes, down to the last millisecond", () => {
    expect(countdownDelay(321)).toBe(321);
    expect(countdownDelay(90_750)).toBe(751);
    expect(countdownDelay(DAY_MS + 500)).toBe(501);
    expect(countdownDelay(DAY_MS)).toBe(1);
    expect(countdownDelay(3 * DAY_MS + 59_999)).toBe(60_000);
    expect(countdownDelay(0)).toBeNull();
  });
});
