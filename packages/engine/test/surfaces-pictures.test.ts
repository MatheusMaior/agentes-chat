import { afterAll, beforeAll, expect, test } from "bun:test";
import { type ChartSpec, parseChart } from "@agenteschat/ui/chart-block";
import { z } from "zod";
import { enableSvgRasterizer, setSvgRasterizer } from "../src/live";
import { brandFonts } from "../src/pdf";
import {
  axisLabels,
  chartFileId,
  chartLines,
  chartOfFile,
  chartPng,
  chartSvg,
  SURFACE_PICTURE_LIMIT,
  SURFACE_PICTURE_WIDTH,
  surfaceCharts,
} from "../src/surfaces/pictures";

const TEAL: [string, string] = ["#4cd0c0", "#0f8f86"];

beforeAll(async () => {
  expect(await enableSvgRasterizer()).toBe(true);
});
afterAll(() => setSvgRasterizer(null));

const chart = (raw: Record<string, unknown>): ChartSpec => {
  const spec = parseChart(JSON.stringify(raw));
  if (!spec) throw new Error("not a chart");
  return spec;
};

const DAYS = [
  ["Nov 24", 412],
  ["Nov 25", 388],
  ["Nov 26", 431],
  ["Nov 27", 467],
  ["Nov 28", 502],
  ["Nov 29", 455],
  ["Nov 30", 398],
  ["Dec 1", 441],
  ["Dec 2", 1284],
  ["Dec 3", 692],
  ["Dec 4", 534],
  ["Dec 5", 498],
  ["Dec 6", 476],
  ["Dec 7", 521],
] as const;

const VISITORS = {
  type: "line",
  title: "Daily visitors",
  subtitle: "Last 14 days",
  labels: DAYS.map(([day]) => day),
  series: [{ name: "Visitors", values: DAYS.map(([, count]) => count) }],
};

const WEEK = ["Mon", "Tue", "Wed", "Thu"];
const TWO = [
  { name: "Online", values: [32, 41, 38, 52] },
  { name: "In store", values: [18, 22, 19, 24] },
];

/** Each kind the apps draw, with words every one of them must show. */
const KINDS: [string, Record<string, unknown>, string[]][] = [
  ["line", VISITORS, ["Daily visitors", "Last 14 days", "Dec 7", "1,284", "521"]],
  [
    "line of two series",
    { type: "line", title: "Orders", labels: WEEK, series: TWO },
    ["Orders", "Mon", "Thu", "52", "Online", "In store"],
  ],
  [
    "bar",
    {
      type: "bar",
      title: "Sign-ups by source",
      unit: "%",
      labels: ["Search", "Referrals"],
      series: [{ values: [15, 6.7] }],
    },
    ["Sign-ups by source", "Search", "Referrals", "15%", "6.7%"],
  ],
  [
    "bars side by side",
    { type: "bar", title: "Plan vs actual", labels: WEEK, series: TWO },
    ["Plan vs actual", "Mon", "32 · 18", "Online", "In store"],
  ],
  [
    "stacked bars",
    { type: "bar", stacked: true, title: "Orders by day", labels: WEEK, series: TWO },
    ["Orders by day", "Thu", "76", "Online"],
  ],
  [
    "columns",
    { type: "bar", vertical: true, title: "Tickets closed", labels: WEEK, series: [{ values: [14, 22, 19, 27] }] },
    ["Tickets closed", "Mon", "Thu", "14", "27"],
  ],
  [
    "columns side by side",
    { type: "bar", vertical: true, title: "Plan vs actual", labels: WEEK, series: TWO },
    ["Plan vs actual", "Tue", "41", "22", "In store"],
  ],
  [
    "stacked columns",
    { type: "bar", vertical: true, stacked: true, title: "Customers", labels: WEEK, series: TWO },
    ["Customers", "Wed", "50", "76", "Online"],
  ],
  [
    "pie",
    {
      type: "pie",
      title: "Where the time went",
      unit: "h",
      labels: ["Features", "Bugs"],
      series: [{ name: "Hours", values: [30, 10] }],
    },
    ["Where the time went", "Features", "Bugs", "30 h", "75%", "25%", "40 h", "Hours"],
  ],
  [
    "number",
    { type: "number", title: "Conversion rate", unit: "%", value: 6.7, delta: "+0.8 pp vs last week" },
    ["Conversion rate", "6.7%", "+0.8 pp vs last week"],
  ],
  [
    "number with its trend",
    { type: "kpi", title: "Revenue", unit: "$", value: 48250, labels: WEEK, series: [{ values: [8, 9, 8.5, 11] }] },
    ["Revenue", "$ 48,250"],
  ],
];

/** The words an SVG draws, in order. */
const wordsOf = (svg: string) => [...svg.matchAll(/<text [^>]*>([^<]*)<\/text>/g)].map((m) => m[1] ?? "");

test.each(KINDS)("a %s chart as an SVG: its title, labels and values, and no broken number", (_, raw, expected) => {
  const svg = chartSvg(chart(raw), "en", TEAL);
  if (!svg) throw new Error("not drawn");
  const words = wordsOf(svg);
  for (const word of expected) expect(words).toContain(word);
  expect(svg).not.toMatch(/NaN|undefined|Infinity/);
  expect(svg).toStartWith(`<svg xmlns="http://www.w3.org/2000/svg" width="${SURFACE_PICTURE_WIDTH}"`);
});

/** Data at the edges of what the parser lets through. */
const EDGES: [string, Record<string, unknown>][] = [
  ["a line below zero", { type: "line", title: "Balance", labels: WEEK, series: [{ values: [-40, -12, 8, -3] }] }],
  ["a flat line", { type: "line", title: "Flat", labels: WEEK, series: [{ values: [5, 5, 5, 5] }] }],
  ["a line of zeros", { type: "line", title: "Nothing", labels: WEEK, series: [{ values: [0, 0, 0, 0] }] }],
  ["bars below zero", { type: "bar", title: "Change", labels: WEEK, series: [{ values: [-4, 6, -2, 0] }] }],
  [
    "columns below zero",
    { type: "bar", vertical: true, title: "Change", labels: WEEK, series: [{ values: [-4, 6, -2, 0] }] },
  ],
  [
    "columns of zeros side by side",
    {
      type: "bar",
      vertical: true,
      title: "Nothing",
      labels: WEEK,
      series: TWO.map((s) => ({ ...s, values: [0, 0, 0, 0] })),
    },
  ],
  ["a pie with an empty part", { type: "pie", title: "Parts", labels: ["All", "None"], series: [{ values: [9, 0] }] }],
  [
    "a number with one point",
    { type: "number", title: "Count", value: -3, labels: ["Now"], series: [{ values: [7] }] },
  ],
  ["a number with an empty series", { type: "number", title: "Count", value: 0, series: [{ values: [] }] }],
];

test.each(EDGES)("%s is drawn with no broken number", (_, raw) => {
  const svg = chartSvg(chart(raw), "en", TEAL);
  if (!svg) throw new Error("not drawn");
  expect(wordsOf(svg)).toContain(String(raw.title));
  expect(svg).not.toMatch(/NaN|undefined|Infinity/);
});

test("a line or bars of one point, or of no series, are no chart", () => {
  expect(
    parseChart(JSON.stringify({ type: "line", title: "One", labels: ["Mon"], series: [{ values: [1] }] })),
  ).toBeNull();
  expect(parseChart(JSON.stringify({ type: "bar", title: "None", labels: WEEK, series: [] }))).toBeNull();
});

test("numbers are written for the reader's locale", () => {
  const svg = chartSvg(chart(VISITORS), "pt-BR", TEAL) ?? "";
  expect(wordsOf(svg)).toContain("1.284");
  expect(wordsOf(svg)).not.toContain("1,284");
});

test("a 14-day axis keeps only the labels that fit, the last one among them, none touching the next", () => {
  const svg = chartSvg(chart(VISITORS), "en", TEAL) ?? "";
  const axis = /<g class="x-axis">(.*?)<\/g>/.exec(svg)?.[1] ?? "";
  const font = brandFonts()?.F1;
  if (!font) throw new Error("no brand fonts");
  const boxes = [...axis.matchAll(/<text x="([\d.]+)" [^>]*font-size="([\d.]+)"[^>]*>([^<]*)<\/text>/g)].map((m) => {
    const size = Number(m[2]);
    const units = [...(m[3] ?? "")].reduce((a, ch) => a + font.advance(font.glyphOf(ch.codePointAt(0) ?? 0)), 0);
    return { text: m[3], from: Number(m[1]), to: Number(m[1]) + (units * size) / font.unitsPerEm };
  });
  expect(boxes.length).toBeGreaterThan(2);
  expect(boxes.length).toBeLessThan(14);
  expect(boxes.at(-1)?.text).toBe("Dec 7");
  boxes.forEach((box, i) => {
    const next = boxes[i + 1];
    // The picture's coordinates keep two decimals.
    if (next) expect(next.from - box.to).toBeGreaterThan(7.9);
  });
});

test("axis labels: all of them when they fit, else every nth from the last, inside the axis", () => {
  const width = (text: string) => text.length * 10;
  const centers = [0, 50, 100, 150, 200];
  expect(axisLabels(["a", "b", "c", "d", "e"], centers, width, 0, 200).map((l) => l.index)).toEqual([0, 1, 2, 3, 4]);
  const long = axisLabels(["aaaaa", "bbbbb", "ccccc", "ddddd", "eeeee"], centers, width, 0, 200);
  expect(long.map((l) => l.index)).toEqual([0, 2, 4]);
  expect(long.map((l) => l.x)).toEqual([0, 75, 150]);
  expect(axisLabels(["a label wider than the axis", "another"], [0, 200], width, 0, 200).map((l) => l.index)).toEqual([
    1,
  ]);
  expect(axisLabels([], [], width, 0, 200)).toEqual([]);
});

test("a chart as a PNG: the picture's width, and another color is another drawing", async () => {
  const spec = chart(VISITORS);
  const png = await chartPng(spec, "en", TEAL);
  if (!png) throw new Error("not drawn");
  expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  expect(new DataView(png.buffer, png.byteOffset).getUint32(16)).toBe(SURFACE_PICTURE_WIDTH);
  expect(png.byteLength).toBeLessThan(2 * 1024 * 1024);
  const blue = await chartPng(spec, "en", ["#8cc3ff", "#0063d1"]);
  expect(blue && Buffer.compare(blue, png) !== 0).toBe(true);
});

const fence = (raw: Record<string, unknown>) => `\`\`\`chart\n${JSON.stringify(raw)}\n\`\`\``;
const BARS = { type: "bar", title: "Sales", unit: "$", labels: ["North", "South"], series: [{ values: [1200, 800] }] };

test("a message's charts: one picture each, by an id that is the same for the same message and place", async () => {
  const message = {
    id: crypto.randomUUID(),
    body: `Here it is.\n\n${fence(BARS)}\n\nAnd over time:\n\n${fence(VISITORS)}`,
  };
  const first = await surfaceCharts(message, "en", TEAL);
  const again = await surfaceCharts(message, "en", TEAL);
  expect(first.pictures.map((p) => p.title)).toEqual(["Sales", "Daily visitors"]);
  expect(first.pictures.map((p) => p.id)).toEqual([chartFileId(message.id, 0), chartFileId(message.id, 1)]);
  expect(again.pictures.map((p) => p.id)).toEqual(first.pictures.map((p) => p.id));
  expect(again.pictures.map((p) => p.png)).toEqual(first.pictures.map((p) => p.png));
  // A drawn chart's block stays where it was written: the service decides what stands there beside the picture.
  expect(first.text).toBe(message.body);
  const ids = [...first.pictures.map((p) => p.id), chartFileId(crypto.randomUUID(), 0)];
  expect(new Set(ids).size).toBe(3);
  for (const id of ids) expect(z.uuid().safeParse(id).success).toBe(true);
});

test("the same chart asked for twice at once is drawn once", async () => {
  const spec = chart({ ...BARS, title: "Drawn once" });
  const [one, two] = await Promise.all([chartPng(spec, "en", TEAL), chartPng(spec, "en", TEAL)]);
  expect(one).not.toBeNull();
  expect(two).toBe(one);
});

test("a chart by its file id: found by its place alone, past the limit too, and no other id finds one", () => {
  const charts = [1, 2, 3, 4].map((k) => ({ ...BARS, title: `Sales ${k}` }));
  const message = { id: crypto.randomUUID(), body: `\`\`\`chart\n{not json}\n\`\`\`\n${charts.map(fence).join("\n")}` };
  expect(chartOfFile(message, chartFileId(message.id, 0))).toBeNull();
  expect(chartOfFile(message, chartFileId(message.id, 1))?.title).toBe("Sales 1");
  expect(chartOfFile(message, chartFileId(message.id, 4))?.title).toBe("Sales 4");
  expect(chartOfFile(message, chartFileId(message.id, 5))).toBeNull();
  expect(chartOfFile(message, chartFileId(crypto.randomUUID(), 1))).toBeNull();
  expect(chartOfFile(message, crypto.randomUUID())).toBeNull();
});

test("past the limit a chart goes as text, and a block that isn't a chart is left alone", async () => {
  const charts = [1, 2, 3, 4].map((k) => ({ ...BARS, title: `Sales ${k}` }));
  const broken = "```chart\n{not json}\n```";
  const body = `${broken}\n${charts.map(fence).join("\n")}\n\`\`\`json\n{"type":"bar"}\n\`\`\``;
  const { text, pictures } = await surfaceCharts({ id: crypto.randomUUID(), body }, "en", TEAL);
  expect(pictures.map((p) => p.title)).toEqual(["Sales 1", "Sales 2", "Sales 3"]);
  expect(pictures).toHaveLength(SURFACE_PICTURE_LIMIT);
  expect(text).toBe(
    `${broken}\n${charts.slice(0, 3).map(fence).join("\n")}\n**Sales 4**\n\n- North · $ 1,200\n- South · $ 800\n\`\`\`json\n{"type":"bar"}\n\`\`\``,
  );
});

test("a block the apps show as a table of its data goes as its lines", async () => {
  const odd = {
    type: "radar",
    title: "Orders",
    labels: ["Mon", "Tue"],
    series: [{ name: "Online", values: [3, null] }],
  };
  const read = async (body: string) => (await surfaceCharts({ id: crypto.randomUUID(), body }, "en", TEAL)).text;
  expect(await read(fence(odd))).toBe("**Orders**\n\n- Mon · 3\n- Tue");
  const two = { ...odd, series: [...odd.series, { name: "In store", values: ["about 5", 2] }] };
  expect(await read(fence(two))).toBe("**Orders**\n\n- Mon · Online 3 · In store about 5\n- Tue · In store 2");
  expect(await read(fence({ type: "number", title: "Rate", value: "6,7%" }))).toBe("**Rate**\n6,7%");
});

test("words in a script the fonts don't cover: no picture, the data as text; a mark with no glyph is only left out", async () => {
  const kana = { ...BARS, title: "うりあげ", labels: ["きた", "みなみ"] };
  expect(chartSvg(chart(kana), "ja", TEAL)).toBeNull();
  const { text, pictures } = await surfaceCharts({ id: crypto.randomUUID(), body: fence(kana) }, "ja", TEAL);
  expect(pictures).toEqual([]);
  expect(text).toBe("**うりあげ**\n\n- きた · $ 1,200\n- みなみ · $ 800");
  // A currency with no glyph would leave the amounts bare: no picture either.
  expect(chartSvg(chart({ ...BARS, unit: "₹" }), "en", TEAL)).toBeNull();
  const marked = chartSvg(chart({ ...BARS, title: "Sales 📈 up" }), "en", TEAL) ?? "";
  expect(wordsOf(marked)).toContain("Sales up");
  expect(wordsOf(chartSvg(chart({ ...BARS, title: "Продажи, ação" }), "en", TEAL) ?? "")).toContain("Продажи, ação");
});

test("a chart as text: every series by its name, a pie's parts, a number with its line", () => {
  expect(
    chartLines(
      chart({
        type: "bar",
        title: "Orders",
        labels: WEEK.slice(0, 2),
        series: TWO.map((s) => ({ ...s, values: s.values.slice(0, 2) })),
      }),
      "en",
    ),
  ).toBe("**Orders**\n\n- Mon · Online 32 · In store 18\n- Tue · Online 41 · In store 22");
  expect(chartLines(chart({ type: "number", title: "Rate", unit: "%", value: 6.7, delta: "+0.8 pp" }), "pt-BR")).toBe(
    "**Rate**\n6,7% · +0.8 pp",
  );
});

// Last: the rasterizer loads once a process, so nothing after this draws.
test("with nothing to draw it: a chart drawn before is the kept picture, any other its title and data as short lines", async () => {
  const kept = await chartPng(chart(VISITORS), "en", TEAL);
  setSvgRasterizer(null);
  expect(kept).not.toBeNull();
  expect(await chartPng(chart(VISITORS), "en", TEAL)).toBe(kept);
  const body = `Numbers:\n\n${fence({ ...BARS, title: "Not drawn", subtitle: "This week" })}`;
  const { text, pictures } = await surfaceCharts({ id: crypto.randomUUID(), body }, "pt-BR", TEAL);
  expect(pictures).toEqual([]);
  expect(text).toBe("Numbers:\n\n**Not drawn**\nThis week\n\n- North · $ 1.200\n- South · $ 800");
});
