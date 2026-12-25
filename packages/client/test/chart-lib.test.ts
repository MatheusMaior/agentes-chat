import { describe, expect, test } from "bun:test";
import {
  barPointText,
  barSegments,
  chartData,
  chartShares,
  chartTable,
  formatChartValue,
  parseChart,
} from "../src/lib/chart";

const BAR = {
  type: "bar",
  title: "Conversão por gatilho",
  subtitle: "Compras ÷ exibições",
  unit: "%",
  labels: ["first_trip_soft", "generic", "trip_limit"],
  series: [{ name: "Taxa", values: [15, 6.7, 5] }],
};

describe("parseChart", () => {
  test("a valid block becomes a chart", () => {
    expect(parseChart(JSON.stringify(BAR))).toEqual(BAR as never);
  });

  test("what can't be drawn as written is not a chart", () => {
    const bad: unknown[] = [
      "not json",
      "[1,2]",
      { ...BAR, type: "radar" },
      { ...BAR, series: [{ name: "Taxa", values: [15, 6.7] }] },
      { ...BAR, series: [{ name: "Taxa", values: [15, "6,7", 5] }] },
      { ...BAR, series: [] },
      {
        ...BAR,
        labels: Array.from({ length: 30 }, (_, i) => `d${i}`),
        series: [{ name: "x", values: Array(30).fill(1) }],
      },
      { ...BAR, type: "pie", series: [{ name: "x", values: [1, -2, 3] }] },
      { type: "number", title: "Taxa geral", labels: [], series: [] },
    ];
    for (const b of bad) expect(parseChart(typeof b === "string" ? b : JSON.stringify(b))).toBeNull();
  });

  test("numbers written as text are drawn when they read one way only", () => {
    const values = (v: unknown[]) => parseChart(JSON.stringify({ ...BAR, series: [{ values: v }] }))?.series[0]?.values;
    expect(values(["15", " 6.7", 5])).toEqual([15, 6.7, 5]);
    for (const odd of ["1.500", "6,7", "15%", "007", "", null]) expect(values([15, odd, 5])).toBeUndefined();
  });

  test("with no title, its subtitle or its series' names lead it", () => {
    const untitled = { ...BAR, title: undefined };
    expect(parseChart(JSON.stringify(untitled))).toMatchObject({ title: "Compras ÷ exibições" });
    expect(parseChart(JSON.stringify(untitled))?.subtitle).toBeUndefined();
    expect(parseChart(JSON.stringify({ ...untitled, subtitle: "" }))?.title).toBe("Taxa");
  });

  test("a number is drawn whatever its labels hold", () => {
    const odd = { type: "number", title: "Orders", value: "42", labels: [null], series: [{ values: [1, 2] }] };
    expect(parseChart(JSON.stringify(odd))).toEqual({
      type: "number",
      title: "Orders",
      value: 42,
      labels: [],
      series: [],
    });
  });

  test("a number needs a value; its line under it is optional; kpi is an alias", () => {
    const spec = parseChart(
      JSON.stringify({
        type: "kpi",
        title: "Conversão",
        unit: "%",
        value: 5.1,
        delta: "+0,8 pp",
        labels: [],
        series: [],
      }),
    );
    expect(spec).toMatchObject({ type: "number", value: 5.1, delta: "+0,8 pp" });
  });
});

describe("chartData", () => {
  const data = (extra: Record<string, unknown>) =>
    chartData(JSON.stringify({ ...BAR, ...extra }), "pt-BR", { item: "Item" });

  test("a block that can't be drawn is a table of what it holds, nothing filled in", () => {
    expect(data({ type: "radar", series: [{ name: "Taxa", values: [15, "6,7", null, 5] }] })).toEqual({
      title: "Conversão por gatilho",
      subtitle: "Compras ÷ exibições",
      header: ["Item", "Taxa"],
      rows: [
        ["first_trip_soft", "15%"],
        ["generic", "6,7"],
        ["trip_limit", ""],
        ["", "5%"],
      ],
    });
    expect(data({ type: "number", value: "about 5" })?.rows).toEqual([["about 5"]]);
  });

  test("no values, or one a cell can't say: null, the code shows", () => {
    expect(chartData("{not json", "en", { item: "Item" })).toBeNull();
    expect(data({ series: [] })).toBeNull();
    expect(data({ series: [1, 2, 3] })).toBeNull();
    expect(data({ series: [{ name: "x", values: [{ x: 1 }, 2, 3] }] })).toBeNull();
  });
});

describe("formatting and the table", () => {
  test("a unit too long to be a symbol or suffix is dropped, never cut", () => {
    expect(parseChart(JSON.stringify({ ...BAR, unit: "downloads" }))?.unit).toBeUndefined();
    expect(parseChart(JSON.stringify({ ...BAR, unit: "ms" }))?.unit).toBe("ms");
  });

  test("units as people read them", () => {
    expect(formatChartValue(6.7, "%", "pt-BR")).toBe("6,7%");
    expect(formatChartValue(1200, "R$", "pt-BR")).toBe("R$ 1.200");
    expect(formatChartValue(120, "ms", "en")).toBe("120 ms");
    expect(formatChartValue(435, undefined, "en")).toBe("435");
  });

  test("a pie's table adds the share", () => {
    const pie = parseChart(
      JSON.stringify({
        type: "pie",
        title: "Compras",
        labels: ["a", "b"],
        series: [{ name: "Compras", values: [3, 1] }],
      }),
    );
    if (!pie) throw new Error("expected a chart");
    expect(chartShares(pie)).toEqual([0.75, 0.25]);
    expect(chartTable(pie, "pt-BR", { share: "Parte" })).toEqual({
      header: ["", "Compras", "Parte"],
      rows: [
        ["a", "3", "75%"],
        ["b", "1", "25%"],
      ],
    });
  });

  const orders = (extra: Record<string, unknown>) =>
    parseChart(
      JSON.stringify({
        type: "bar",
        title: "Orders",
        labels: ["Mon", "Tue"],
        series: [
          { name: "Online", values: [6, 3] },
          { name: "In store", values: [2, 1] },
        ],
        ...extra,
      }),
    );

  test("a bar chart of several series keeps all of them: stacked, vertical, or side by side", () => {
    const stacked = orders({ stacked: true, vertical: true });
    expect(stacked).toMatchObject({ stacked: true, vertical: true });
    if (!stacked) throw new Error("expected a chart");
    // Stacked, the tallest stack (6 + 2) fills the scale and each part starts where the last ended.
    expect(barSegments(stacked)).toEqual([
      [
        { series: 0, value: 6, from: 0, to: 0.75, end: false },
        { series: 1, value: 2, from: 0.75, to: 1, end: true },
      ],
      [
        { series: 0, value: 3, from: 0, to: 0.375, end: false },
        { series: 1, value: 1, from: 0.375, to: 0.5, end: true },
      ],
    ]);
    // Side by side, each bar starts at zero and the tallest bar fills the scale.
    const grouped = orders({});
    if (!grouped) throw new Error("expected a chart");
    expect(grouped.stacked).toBeUndefined();
    expect(barSegments(grouped)[0]).toEqual([
      { series: 0, value: 6, from: 0, to: 1, end: true },
      { series: 1, value: 2, from: 0, to: 2 / 6, end: true },
    ]);
    expect(barPointText(grouped, 1, "pt-BR")).toBe("Tue · Online 3 · In store 1");
    // A stack whose last part is zero ends on the part under it: that one carries the rounded top.
    const gap = orders({
      stacked: true,
      series: [
        { name: "Online", values: [6, 3] },
        { name: "In store", values: [2, 0] },
      ],
    });
    if (!gap) throw new Error("expected a chart");
    expect(barSegments(gap)[1]?.map((b) => b.end)).toEqual([true, false]);
    // The words people use for it read the same.
    expect(orders({ layout: "stacked", orientation: "vertical" })).toMatchObject({ stacked: true, vertical: true });
  });

  test("a stack takes no negative part, and one series doesn't stack", () => {
    const negative = parseChart(
      JSON.stringify({
        type: "bar",
        title: "Saldo",
        labels: ["a", "b"],
        series: [
          { name: "Entradas", values: [5, 4] },
          { name: "Saídas", values: [-2, -3] },
        ],
        stacked: true,
      }),
    );
    expect(negative?.stacked).toBeUndefined();
    const one = parseChart(
      JSON.stringify({
        type: "bar",
        title: "X",
        labels: ["a", "b"],
        series: [{ name: "X", values: [1, 2] }],
        stacked: true,
      }),
    );
    if (!one) throw new Error("expected a chart");
    expect(one.stacked).toBeUndefined();
    expect(barPointText(one, 0, "pt-BR")).toBe("a · 1");
    // Only a bar chart reads these.
    const line = parseChart(
      JSON.stringify({
        type: "line",
        title: "X",
        labels: ["a", "b"],
        series: [{ name: "X", values: [1, 2] }],
        vertical: true,
      }),
    );
    expect(line?.vertical).toBeUndefined();
  });
});
