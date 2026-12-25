/**
 * Charts in messages: an agent writes a ```chart block with a
 * small JSON of data; the web and the phone app draw it, and the server draws it as a picture for a reply read
 * outside the apps. This is the shared half: reading and checking the block (data only, never code: what can't be
 * drawn as written shows as a table of its data, `chartData`, and what holds none as plain code), formatting values,
 * and the same data as a table (the card's "Tabela" and the full screen).
 */

export type ChartType = "bar" | "line" | "pie" | "number";

export interface ChartSeries {
  name: string;
  values: number[];
}

export interface ChartSpec {
  type: ChartType;
  title: string;
  subtitle?: string;
  /** "%", "R$", "$", "€" or a short suffix ("ms", "h"). */
  unit?: string;
  labels: string[];
  series: ChartSeries[];
  /** `number`: the big value and a line under it ("+0,8 pp vs semana anterior"). */
  value?: number;
  delta?: string;
  /** `bar`: columns going up, instead of rows going right. */
  vertical?: boolean;
  /** `bar` of several series: one on top of another (parts of each label's total), instead of side by side. */
  stacked?: boolean;
}

/** Points per chart: past this, the data belongs in a Drive table. */
export const CHART_MAX_POINTS = 24;
const MAX_SERIES = 3;
const TYPES: readonly ChartType[] = ["bar", "line", "pie", "number"];

const text = (v: unknown, max: number): string | null =>
  typeof v === "string" && v.trim() ? v.trim().slice(0, max) : typeof v === "number" ? String(v) : null;

/**
 * A value as a number: one written as text too ("15", "6.7"), when it reads one way only. "1.500" is a thousand and a
 * half or one and a half, "6,7" and "15%" are words: null.
 */
function numberOf(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v !== "string" || !/^-?(0|[1-9]\d*)(\.\d+)?$/.test(v.trim()) || /^-?[1-9]\d{0,2}\.\d{3}$/.test(v.trim()))
    return null;
  return Number(v);
}

/** The JSON's own fields, or null when it isn't an object. */
function fieldsOf(source: string): Record<string, unknown> | null {
  try {
    const raw: unknown = JSON.parse(source);
    return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** A longer unit is a word that cut short would misread ("downloads" as "download"): the chart goes without it. */
function unitOf(o: Record<string, unknown>): string | undefined {
  const unit = text(o.unit, 9);
  return unit && unit.length <= 8 ? unit : undefined;
}

/** The block's JSON as a chart, or null when it isn't one we can draw honestly. */
export function parseChart(source: string): ChartSpec | null {
  const o = fieldsOf(source);
  if (!o) return null;
  const type = (o.type === "kpi" ? "number" : o.type) as ChartType;
  if (!TYPES.includes(type)) return null;
  const own = text(o.title, 120);
  const subtitle = text(o.subtitle, 160);
  const unit = unitOf(o);
  if (type === "number") {
    const title = own ?? subtitle;
    const value = numberOf(o.value);
    if (!title || value === null) return null;
    const spec: ChartSpec = { type, title, labels: [], series: [], value };
    if (own && subtitle) spec.subtitle = subtitle;
    if (unit) spec.unit = unit;
    const delta = text(o.delta, 60);
    if (delta) spec.delta = delta;
    return spec;
  }
  const labels = Array.isArray(o.labels) ? o.labels.map((l) => text(l, 60)) : [];
  if (labels.some((l) => l === null) || labels.length > CHART_MAX_POINTS) return null;
  const series: ChartSeries[] = [];
  for (const s of Array.isArray(o.series) ? o.series : []) {
    if (!s || typeof s !== "object") return null;
    const values = (s as { values?: unknown }).values;
    if (!Array.isArray(values) || values.length !== labels.length) return null;
    const numbers = values.map(numberOf);
    if (numbers.includes(null)) return null;
    series.push({ name: text((s as { name?: unknown }).name, 40) ?? "", values: numbers as number[] });
  }
  if (series.length > MAX_SERIES) return null;
  // With no title of its own, what else it says it shows leads it.
  const names = series.map((s) => s.name).filter(Boolean);
  const title = own ?? subtitle ?? text(names.join(" · "), 120);
  if (!title) return null;
  const spec: ChartSpec = { type, title, labels: labels as string[], series };
  if (own && subtitle) spec.subtitle = subtitle;
  if (unit) spec.unit = unit;
  if (labels.length < 2 || series.length === 0) return null;
  if (type === "pie") {
    const values = series[0]?.values ?? [];
    if (series.length !== 1 || values.some((v) => v < 0) || values.reduce((a, b) => a + b, 0) <= 0) return null;
  }
  if (type === "bar") {
    if (o.vertical === true || o.orientation === "vertical") spec.vertical = true;
    // A negative part has no place in a stack: those series sit side by side instead.
    if (
      (o.stacked === true || o.layout === "stacked") &&
      series.length > 1 &&
      series.every((s) => s.values.every((v) => v >= 0))
    )
      spec.stacked = true;
  }
  return spec;
}

/** A block's data as a table (`chartData`). */
export interface ChartData {
  title: string | null;
  subtitle: string | null;
  header: string[];
  rows: string[][];
}

/**
 * The data of a block `parseChart` turns down (too many points, a value missing or in words, a type we don't draw), as
 * a table: every value as it is written, a missing one left empty. Null when the JSON holds no values, or one that a
 * cell can't say: the code then shows it whole.
 */
export function chartData(source: string, locale: string, words: { item: string }): ChartData | null {
  const o = fieldsOf(source);
  if (!o) return null;
  const unit = unitOf(o);
  const title = text(o.title, 120);
  const subtitle = text(o.subtitle, 160);
  const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
  const cell = (v: unknown) => {
    const n = numberOf(v);
    return n === null ? (text(v, 200) ?? "") : formatChartValue(n, unit, locale);
  };
  const value = cell(o.value);
  if (value) {
    const delta = text(o.delta, 60);
    return { title: null, subtitle, header: [title ?? words.item], rows: [[value], ...(delta ? [[delta]] : [])] };
  }
  const labels = list(o.labels);
  const series = list(o.series).map((s) => {
    const { name, values } = (s ?? {}) as { name?: unknown; values?: unknown };
    return { name: text(name, 40) ?? words.item, values: list(values) };
  });
  const said = (v: unknown) => v === null || v === undefined || typeof v === "string" || typeof v === "number";
  if (
    !series.length ||
    series.some((s) => !s.values.length) ||
    ![labels, ...series.map((s) => s.values)].flat().every(said)
  )
    return null;
  return {
    title,
    subtitle,
    header: [words.item, ...series.map((s) => s.name)],
    rows: Array.from({ length: Math.max(labels.length, ...series.map((s) => s.values.length)) }, (_, i) => [
      text(labels[i], 60) ?? "",
      ...series.map((s) => cell(s.values[i])),
    ]),
  };
}

/** One series' bar at one label, as shares of the chart's scale (0..1): it runs from `from` to `to`. */
export interface BarSegment {
  series: number;
  value: number;
  from: number;
  to: number;
  /** The bar's free end: the top of its stack (the last part with any length), or every bar side by side. */
  end: boolean;
}

/**
 * A bar chart's bars per label: one per series, side by side (each from zero) or stacked (each where the last ended),
 * on one scale, the tallest stack or bar filling it. Negative values draw as nothing, as one series' bars always have.
 */
export function barSegments(spec: ChartSpec): BarSegment[][] {
  const part = (v: number | undefined) => Math.max(0, v ?? 0);
  const ends = spec.labels.map((_, i) =>
    spec.stacked
      ? spec.series.reduce((a, s) => a + part(s.values[i]), 0)
      : Math.max(0, ...spec.series.map((s) => part(s.values[i]))),
  );
  const max = Math.max(0, ...ends) || 1;
  return spec.labels.map((_, i) => {
    let at = 0;
    const top = spec.series.reduce((last, s, k) => (part(s.values[i]) > 0 ? k : last), -1);
    return spec.series.map((s, k) => {
      const v = part(s.values[i]);
      const from = spec.stacked ? at : 0;
      at += v;
      return {
        series: k,
        value: s.values[i] ?? 0,
        from: from / max,
        to: (from + v) / max,
        end: !spec.stacked || k === top,
      };
    });
  });
}

/** What a bar or line chart says of one label: its value, or each series' ("Mon · Online 3 · In store 1"). */
export function barPointText(spec: ChartSpec, i: number, locale: string): string {
  const one = spec.series.length === 1;
  const parts = spec.series.map((s) => {
    const v = formatChartValue(s.values[i] ?? 0, spec.unit, locale);
    return one || !s.name ? v : `${s.name} ${v}`;
  });
  return [spec.labels[i] ?? "", ...parts].join(" · ");
}

const PREFIX = new Set(["R$", "US$", "$", "€", "£"]);

/** 15 → "15%", 1200 → "R$ 1.200", 6.7 → "6,7%" (pt-BR), 120 with "ms" → "120 ms". */
export function formatChartValue(value: number, unit: string | undefined, locale: string): string {
  const n = new Intl.NumberFormat(locale, { maximumFractionDigits: Math.abs(value) < 10 ? 2 : 1 }).format(value);
  if (!unit) return n;
  if (unit === "%") return `${n}%`;
  return PREFIX.has(unit) ? `${unit} ${n}` : `${n} ${unit}`;
}

/** The pie's shares, 0..1, in order. */
export function chartShares(spec: ChartSpec): number[] {
  const values = spec.series[0]?.values ?? [];
  const total = values.reduce((a, b) => a + b, 0);
  return values.map((v) => (total > 0 ? v / total : 0));
}

/** The same data as a table: the labels, then one column per series (and the share, for a pie). */
export function chartTable(
  spec: ChartSpec,
  locale: string,
  words: { share: string },
): { header: string[]; rows: string[][] } {
  const header = ["", ...spec.series.map((s) => s.name || "")];
  const shares = spec.type === "pie" ? chartShares(spec) : null;
  if (shares) header.push(words.share);
  const rows = spec.labels.map((label, i) => {
    const row = [label, ...spec.series.map((s) => formatChartValue(s.values[i] ?? 0, spec.unit, locale))];
    if (shares) row.push(formatChartValue(Math.round((shares[i] ?? 0) * 1000) / 10, "%", locale));
    return row;
  });
  return { header, rows };
}
