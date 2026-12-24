/**
 * Widgets (ADR 0135), without React: what a widget shows (`WidgetSpec`), checked the same way by the server, the
 * agents' tools and the apps, plus the small rules every surface shares (schedules, sizes, the chat chart block as a
 * widget). The web draws a spec with the components in this folder; the phone with its own renderer. The custom kind's
 * parts and buttons are in `custom.ts`, a widget's look in `look.ts` (ADR 0324).
 */

import { type CustomWidgetSpec, checkCustom, customHeadline } from "./custom";

export type {
  CustomAction,
  CustomButton,
  CustomCheck,
  CustomListRow,
  CustomPart,
  CustomPartType,
  CustomPress,
  CustomValue,
  CustomWidgetSpec,
} from "./custom";

/** What a widget draws. */
export const WIDGET_KINDS = [
  "kpi",
  "goal",
  "bars",
  "line",
  "list",
  "text",
  "stats",
  "rank",
  "days",
  "status",
  "funnel",
  "share",
  "custom",
] as const;
export type WidgetKind = (typeof WIDGET_KINDS)[number];

/** What a person asks for: a kind, or `auto` (the agent picks the kind that shows the ask best). */
export const WIDGET_FORMATS = ["auto", ...WIDGET_KINDS] as const;
export type WidgetFormat = (typeof WIDGET_FORMATS)[number];

/** How often its agent redoes it: every 30 minutes at the least (the floor), or only when asked. */
export const WIDGET_SCHEDULES = ["half", "hour", "day", "week", "manual"] as const;
export type WidgetSchedule = (typeof WIDGET_SCHEDULES)[number];

/**
 * A widget's size in the board's cells, width × height (ADR 0135 §23): a quarter of the board, half of it or all of it,
 * 2, 3 or 4 rows tall. The card is as big as its cells, never as what it holds, so cards side by side always line up.
 */
export const WIDGET_WIDTHS = [2, 4, 8] as const;
export type WidgetWidth = (typeof WIDGET_WIDTHS)[number];
export const WIDGET_HEIGHTS = [2, 3, 4] as const;
export type WidgetHeight = (typeof WIDGET_HEIGHTS)[number];
export const WIDGET_SIZES = ["2x2", "2x3", "2x4", "4x2", "4x3", "4x4", "8x2", "8x3", "8x4"] as const;
export type WidgetSize = (typeof WIDGET_SIZES)[number];

/** Where a widget stands: its first run, data shown, a refresh running (the last data stays), or it failed. */
export const WIDGET_STATUSES = ["building", "ok", "updating", "failed"] as const;
export type WidgetStatus = (typeof WIDGET_STATUSES)[number];

/**
 * The board on the web: 8 columns (4 on a narrow window, 2 on a phone-sized one: a wider widget takes the row) and
 * rows `BOARD_ROW` high, `BOARD_GAP` between cells both ways. The phone's app shows 2 columns: a widget 4 or more cells
 * wide takes the whole row (`phoneSpan`).
 */
export const BOARD_COLUMNS = 8;
export const BOARD_ROW = 120;
export const BOARD_GAP = 12;
export const PHONE_COLUMNS = 2;

export interface WidgetLayout {
  /** Order on the board, lowest first (tiles and widgets share it on the home board). */
  position: number;
  w: WidgetWidth;
  h: WidgetHeight;
}

/** How a number moved: "+12%". `up` true = the good direction (drawn in the up tone), whatever the sign. */
export interface WidgetDelta {
  text: string;
  up: boolean;
}

/** One big number: "$18,420", "4 open", with how it moved and a small trend line. */
export interface KpiWidgetSpec {
  kind: "kpi";
  value: number;
  /** Before the number: a currency ("R$", "US$", "$", "€", "£"). */
  prefix?: string;
  /** After the number: "%", "min", "open". */
  suffix?: string;
  /** How it moved: "+12%". `up` true = the good direction (drawn in the up tone), whatever the sign. */
  delta?: { text: string; up: boolean };
  /** The line under it: "vs. yesterday so far". */
  note?: string;
  /** A small trend, oldest first. */
  spark?: number[];
  /** What each `spark` point is (its date, mostly), one per number: hover or tap on the trend shows it with the value. */
  sparkLabels?: string[];
}

/** Progress towards a goal. */
export interface GoalWidgetSpec {
  kind: "goal";
  /** 0–100 (more is drawn full). */
  pct: number;
  /** "$248k of $400k". */
  line: string;
  /** "At this pace, it gets there on the 27th." */
  note?: string;
}

/** A ranking or a count per category. */
export interface BarsWidgetSpec {
  kind: "bars";
  labels: string[];
  values: number[];
  /** The bar to call out (the one the alert is about), by index. */
  alertIndex?: number;
  /**
   * What every value counts, once for the whole chart ("%", "R$", "runs per day"): shown as a tag above the bars,
   * never repeated in each bar's label, which reads only the number.
   */
  unit?: string;
  note?: string;
}

/** Something over time, oldest first. */
export interface LineWidgetSpec {
  kind: "line";
  labels: string[];
  values: number[];
  /** What the values count, once for the whole chart ("ms", "orders"): a tag above the line. */
  unit?: string;
  /** "1,320 yesterday · +33% this week". */
  note?: string;
}

export type ListTone = "ok" | "warn";

/** A short list of things with a word each: pull requests, late orders. */
export interface ListWidgetSpec {
  kind: "list";
  rows: { text: string; meta?: string; tone?: ListTone }[];
}

/** A few sentences the agent writes again on every update. */
export interface TextWidgetSpec {
  kind: "text";
  items: string[];
}

/** Two to four numbers side by side ("visitors, page views, sessions"), each with its name, move and trend. */
export interface StatsWidgetSpec {
  kind: "stats";
  items: {
    label: string;
    value: number;
    prefix?: string;
    suffix?: string;
    delta?: WidgetDelta;
    /** A small trend, oldest first. */
    spark?: number[];
  }[];
  note?: string;
}

/** A ranking: a name per row, its number at the end and a bar lying down; long names fit, small values still show. */
export interface RankWidgetSpec {
  kind: "rank";
  rows: { label: string; value: number; delta?: WidgetDelta }[];
  /** What every value counts, once ("sessions"): the head of the numbers' column. */
  unit?: string;
  note?: string;
}

/** Days as pixels: one value per day, oldest first, up to `end`; a column per week, darker the more it had. */
export interface DaysWidgetSpec {
  kind: "days";
  /** The last day, "YYYY-MM-DD". */
  end: string;
  values: number[];
  unit?: string;
  note?: string;
}

/** How a service stands: fine, slow or failing. */
export type StatusState = "ok" | "warn" | "down";

/** Services and their checks: a row each, its last checks as ticks (1 fine, 0 down, between slow), its state in words. */
export interface StatusWidgetSpec {
  kind: "status";
  rows: {
    label: string;
    state: StatusState;
    /** "99.98%", "slow for 40 min". */
    value: string;
    /** The last checks, oldest first, each 0 to 1. */
    checks: number[];
  }[];
  note?: string;
}

/** Steps that lose people on the way (visited, signed up, paid): how many reached each one. */
export interface FunnelWidgetSpec {
  kind: "funnel";
  steps: { label: string; value: number }[];
  note?: string;
}

/** Parts of a whole: one bar cut into its parts, the legend with each one's share. */
export interface ShareWidgetSpec {
  kind: "share";
  parts: { label: string; value: number }[];
  unit?: string;
  note?: string;
}

export type WidgetSpec =
  | KpiWidgetSpec
  | GoalWidgetSpec
  | BarsWidgetSpec
  | LineWidgetSpec
  | ListWidgetSpec
  | TextWidgetSpec
  | StatsWidgetSpec
  | RankWidgetSpec
  | DaysWidgetSpec
  | StatusWidgetSpec
  | FunnelWidgetSpec
  | ShareWidgetSpec
  | CustomWidgetSpec;

/** How much a spec may hold: past this the data belongs in a Drive table. */
export const WIDGET_LIMITS = {
  /** Labels of a bars or line widget (as a chat chart's points). */
  points: 24,
  spark: 24,
  rows: 8,
  items: 6,
  title: 80,
  label: 40,
  rowText: 120,
  rowMeta: 40,
  item: 280,
  /**
   * One short sentence, on one line of the card's foot: an agent's longer note is refused, never cut
   * (`validateWidgetSpec`). On a card a quarter of the board wide it gets `noteSmall` (`noteLimitFor`).
   */
  note: 72,
  noteSmall: 28,
  line: 120,
  delta: 40,
  affix: 12,
  /** A bars or line widget's unit: a short tag above the chart ("runs per day"), not a suffix on every value. */
  unit: 32,
  /** A stats widget's numbers. */
  statsMin: 2,
  statsMax: 4,
  /** A days widget's values: half a year. */
  days: 182,
  /** A status widget's rows, its checks per row and its state's words. */
  statusRows: 6,
  checks: 40,
  statusValue: 28,
  /** A funnel's steps. */
  stepsMin: 2,
  stepsMax: 6,
  /** A share widget's parts. */
  partsMin: 2,
  partsMax: 5,
} as const;

/** How long a note may be on a card `w` cells wide: one line of its foot. */
export const noteLimitFor = (w: number): number => (w >= 4 ? WIDGET_LIMITS.note : WIDGET_LIMITS.noteSmall);

/** Scheduled widgets a workspace may keep at once (`manual` ones don't count). */
export const WIDGET_SCHEDULED_MAX = 60;
/** Widgets on one board. */
export const WIDGETS_PER_DASHBOARD_MAX = 24;
/** Boards in one workspace (people's homes don't count). */
export const DASHBOARDS_MAX = 200;
/** Updates kept per widget (its history). */
export const WIDGET_HISTORY_KEPT = 20;

/** Runs a day of each schedule (`week`: one in seven days). */
export const SCHEDULE_RUNS_PER_DAY: Record<WidgetSchedule, number> = {
  half: 48,
  hour: 24,
  day: 1,
  week: 1 / 7,
  manual: 0,
};

export const scheduleRunsPerDay = (schedule: WidgetSchedule): number => SCHEDULE_RUNS_PER_DAY[schedule] ?? 0;

/**
 * The cron of each schedule, read in the time zone of whoever set it up (its routine's): every 30 minutes, every
 * hour on the hour, every day at 08:00, every Monday at 08:00. `manual` has none.
 */
export const WIDGET_SCHEDULE_CRON: Record<Exclude<WidgetSchedule, "manual">, string> = {
  half: "*/30 * * * *",
  hour: "0 * * * *",
  day: "0 8 * * *",
  week: "0 8 * * 1",
};

export const isWidgetKind = (v: unknown): v is WidgetKind =>
  typeof v === "string" && (WIDGET_KINDS as readonly string[]).includes(v);
export const isWidgetFormat = (v: unknown): v is WidgetFormat =>
  typeof v === "string" && (WIDGET_FORMATS as readonly string[]).includes(v);
export const isWidgetSchedule = (v: unknown): v is WidgetSchedule =>
  typeof v === "string" && (WIDGET_SCHEDULES as readonly string[]).includes(v);
export const isWidgetSize = (v: unknown): v is WidgetSize =>
  typeof v === "string" && (WIDGET_SIZES as readonly string[]).includes(v);

/** A size as a board's width and height in cells: "4x3" → 4 wide, 3 tall. */
export function sizeToLayout(size: WidgetSize): { w: WidgetWidth; h: WidgetHeight } {
  const [w = "4", h = "2"] = size.split("x");
  return { w: fitWidth(Number(w)), h: fitHeight(Number(h)) };
}

/** A board's width and height as a size, each snapped to the nearest one a widget can take. */
export function layoutToSize(layout: { w: number; h: number }): WidgetSize {
  return `${fitWidth(layout.w)}x${fitHeight(layout.h)}` as WidgetSize;
}

/** A width in cells as one a widget can take: 2, 4 or 8 (up to 2 is 2, up to 4 is 4). */
export function fitWidth(w: number): WidgetWidth {
  return !(w > 2) ? 2 : w <= 4 ? 4 : 8;
}

/** A height in rows as one a widget can take: 2, 3 or 4. */
export function fitHeight(h: number): WidgetHeight {
  return !(h > 2) ? 2 : h < 4 ? 3 : 4;
}

/** A size as people read it: "4 × 3" (width, then height, in cells). */
export const sizeText = (size: WidgetSize): string => size.replace("x", " × ");

/** How tall a card `h` rows high is on the web's board, in pixels: its rows and the gaps between them. */
export const boardHeight = (h: number): number => h * BOARD_ROW + (h - 1) * BOARD_GAP;

/** Kinds that list rows or draw tall (days as a grid of weeks): 3 rows at half the board, not 2. */
export const TALL_KINDS: readonly WidgetKind[] = ["list", "rank", "status", "funnel", "text", "days"];

/**
 * The size a new widget of a kind starts at: one number or a goal fits a quarter of the board, 2 rows; the tall kinds
 * (`TALL_KINDS`) 3 rows at half the board; charts and the rest 2.
 */
export function defaultSize(kind: WidgetKind | null): WidgetSize {
  if (kind === "kpi" || kind === "goal") return "2x2";
  if (kind && TALL_KINDS.includes(kind)) return "4x3";
  return "4x2";
}

/** Columns a widget takes on the phone's 2-column board: one half the board wide or more takes the whole row. */
export const phoneSpan = (w: number): 1 | 2 => (w >= 4 ? 2 : 1);

// ── Checking a spec ──────────────────────────────────────────────────────────

export type SpecCheck = { ok: true; spec: WidgetSpec } | { ok: false; error: string };

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * `text` at most `max` characters long: a longer one ends at the last whole word that fits, with "…" (cut inside a
 * word only when one word alone is longer than half of `max`). Nothing is ever cut mid-word to fit a box, nor between
 * an emoji's two halves (Postgres refuses jsonb with a lone surrogate).
 */
export function clipText(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, Math.max(0, max - 1)).replace(/[\uD800-\uDBFF]$/, "");
  const space = cut.lastIndexOf(" ");
  const kept = space >= max / 2 ? cut.slice(0, space) : cut;
  return `${kept.replace(/[\s,;:–—-]+$/, "")}…`;
}

/** A trimmed string clipped to `max` (`clipText`), or null when it isn't text. Numbers are taken as text ("2024"). */
function str(v: unknown, max: number): string | null {
  if (typeof v === "number" && Number.isFinite(v)) return clipText(String(v), max);
  if (typeof v !== "string") return null;
  const t = v.replace(/\s+/g, " ").trim();
  return t ? clipText(t, max) : null;
}

const noteTooLong = (max: number): SpecCheck => ({
  ok: false,
  error: `A \`note\` is one short sentence on one line, at most ${max} characters on this widget: write a shorter one.`,
});

/** A spec's `note`: null when absent, false when longer than `max` (unless `clip`, for stored data). */
function noteOf(v: unknown, clip: boolean, max: number): string | null | false {
  const t = str(v, Number.POSITIVE_INFINITY);
  if (t === null || t.length <= max) return t;
  return clip ? clipText(t, WIDGET_LIMITS.note) : false;
}

/** A `delta` (`{ text, up }`), null when absent, false when it isn't one. */
function deltaOf(v: unknown): WidgetDelta | null | false {
  if (v === undefined || v === null) return null;
  if (!isObject(v)) return false;
  const text = str(v.text, WIDGET_LIMITS.delta);
  if (text === null || typeof v.up !== "boolean") return false;
  return { text, up: v.up };
}

/** Rows of `{ label, value }` (the label a short name, the value a number), `min` to `max` of them, or null. */
function namedValues(
  v: unknown,
  min: number,
  max: number,
): { label: string; value: number; raw: Record<string, unknown> }[] | null {
  if (!Array.isArray(v) || v.length < min || v.length > max) return null;
  const out: { label: string; value: number; raw: Record<string, unknown> }[] = [];
  for (const r of v) {
    if (!isObject(r)) return null;
    const label = str(r.label, WIDGET_LIMITS.label);
    const value = num(r.value);
    if (label === null || value === null) return null;
    out.push({ label, value, raw: r });
  }
  return out;
}

/** A calendar day, "YYYY-MM-DD", that exists. */
const isDay = (v: unknown): v is string => {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
};

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

function numbers(v: unknown, max: number): number[] | null {
  if (!Array.isArray(v) || v.length > max) return null;
  const out: number[] = [];
  for (const x of v) {
    const n = num(x);
    if (n === null) return null;
    out.push(n);
  }
  return out;
}

function labels(v: unknown): string[] | null {
  if (!Array.isArray(v) || v.length > WIDGET_LIMITS.points) return null;
  const out: string[] = [];
  for (const x of v) {
    const s = str(x, WIDGET_LIMITS.label);
    if (s === null) return null;
    out.push(s);
  }
  return out;
}

/** Sets `key` on `out` only when there is a value (the stored JSON holds only what is set). */
function put<T extends object, K extends keyof T>(out: T, key: K, value: T[K] | null | undefined) {
  if (value !== null && value !== undefined) out[key] = value;
}

/**
 * A spec as the server keeps it, or why not: the kind's fields only, text trimmed and clipped to its limit at a word's
 * end, numbers finite, one value per label. Anything unknown is dropped. A `note` longer than `options.noteMax`
 * (default `WIDGET_LIMITS.note`; `noteLimitFor` the card's width) is refused so its agent writes a shorter one
 * (`options.clipNotes`: clipped instead, for data read back). Never throws.
 */
export function validateWidgetSpec(raw: unknown, options: { clipNotes?: boolean; noteMax?: number } = {}): SpecCheck {
  const clip = options.clipNotes === true;
  const noteMax = Math.min(options.noteMax ?? WIDGET_LIMITS.note, WIDGET_LIMITS.note);
  const NOTE_TOO_LONG = noteTooLong(noteMax);
  if (!isObject(raw)) return { ok: false, error: "The widget's data must be an object with a `kind`." };
  const kind = raw.kind;
  if (!isWidgetKind(kind)) return { ok: false, error: `Unknown kind: use one of ${WIDGET_KINDS.join(", ")}.` };
  switch (kind) {
    case "kpi": {
      const value = num(raw.value);
      if (value === null) return { ok: false, error: "A kpi needs a numeric `value`." };
      const spec: KpiWidgetSpec = { kind, value };
      put(spec, "prefix", str(raw.prefix, WIDGET_LIMITS.affix));
      put(spec, "suffix", str(raw.suffix, WIDGET_LIMITS.affix));
      if (raw.delta !== undefined && raw.delta !== null) {
        if (!isObject(raw.delta)) return { ok: false, error: "`delta` is `{ text, up }`." };
        const text = str(raw.delta.text, WIDGET_LIMITS.delta);
        if (text === null || typeof raw.delta.up !== "boolean") {
          return { ok: false, error: "`delta` is `{ text, up }`." };
        }
        spec.delta = { text, up: raw.delta.up };
      }
      const note = noteOf(raw.note, clip, noteMax);
      if (note === false) return NOTE_TOO_LONG;
      put(spec, "note", note);
      if (raw.spark !== undefined && raw.spark !== null) {
        const spark = numbers(raw.spark, WIDGET_LIMITS.spark);
        if (spark === null) return { ok: false, error: `\`spark\` is at most ${WIDGET_LIMITS.spark} numbers.` };
        if (spark.length >= 2) spec.spark = spark;
      }
      if (spec.spark && raw.sparkLabels !== undefined && raw.sparkLabels !== null) {
        const names = labels(raw.sparkLabels);
        if (names === null || names.length !== spec.spark.length) {
          return {
            ok: false,
            error: "`sparkLabels` names each `spark` number (its date, mostly): one label per number.",
          };
        }
        spec.sparkLabels = names;
      }
      return { ok: true, spec };
    }
    case "goal": {
      const pct = num(raw.pct);
      const line = str(raw.line, WIDGET_LIMITS.line);
      if (pct === null || line === null) return { ok: false, error: "A goal needs `pct` (0–100) and `line`." };
      const spec: GoalWidgetSpec = { kind, pct: Math.max(0, Math.min(100, pct)), line };
      const note = noteOf(raw.note, clip, noteMax);
      if (note === false) return NOTE_TOO_LONG;
      put(spec, "note", note);
      return { ok: true, spec };
    }
    case "bars":
    case "line": {
      const ls = labels(raw.labels);
      const values = numbers(raw.values, WIDGET_LIMITS.points);
      if (ls === null || values === null || ls.length !== values.length || ls.length < (kind === "line" ? 2 : 1)) {
        return {
          ok: false,
          error: `A ${kind} widget needs \`labels\` and \`values\` of one length (at most ${WIDGET_LIMITS.points}).`,
        };
      }
      const note = noteOf(raw.note, clip, noteMax);
      if (note === false) return NOTE_TOO_LONG;
      if (kind === "bars") {
        const spec: BarsWidgetSpec = { kind, labels: ls, values };
        const at = num(raw.alertIndex);
        if (at !== null && Number.isInteger(at) && at >= 0 && at < values.length) spec.alertIndex = at;
        put(spec, "unit", str(raw.unit, WIDGET_LIMITS.unit));
        put(spec, "note", note);
        return { ok: true, spec };
      }
      const spec: LineWidgetSpec = { kind, labels: ls, values };
      put(spec, "unit", str(raw.unit, WIDGET_LIMITS.unit));
      put(spec, "note", note);
      return { ok: true, spec };
    }
    case "list": {
      if (!Array.isArray(raw.rows) || raw.rows.length === 0 || raw.rows.length > WIDGET_LIMITS.rows) {
        return { ok: false, error: `A list needs 1 to ${WIDGET_LIMITS.rows} \`rows\`.` };
      }
      const rows: ListWidgetSpec["rows"] = [];
      for (const r of raw.rows) {
        const text = isObject(r) ? str(r.text, WIDGET_LIMITS.rowText) : str(r, WIDGET_LIMITS.rowText);
        if (text === null) return { ok: false, error: "Every row needs `text`." };
        const row: ListWidgetSpec["rows"][number] = { text };
        if (isObject(r)) {
          put(row, "meta", str(r.meta, WIDGET_LIMITS.rowMeta));
          if (r.tone === "ok" || r.tone === "warn") row.tone = r.tone;
        }
        rows.push(row);
      }
      return { ok: true, spec: { kind, rows } };
    }
    case "text": {
      if (!Array.isArray(raw.items) || raw.items.length === 0 || raw.items.length > WIDGET_LIMITS.items) {
        return { ok: false, error: `A summary needs 1 to ${WIDGET_LIMITS.items} \`items\`.` };
      }
      const items: string[] = [];
      for (const x of raw.items) {
        const s = str(x, WIDGET_LIMITS.item);
        if (s === null) return { ok: false, error: "Every item is a sentence." };
        items.push(s);
      }
      return { ok: true, spec: { kind, items } };
    }
    case "stats": {
      const { statsMin, statsMax } = WIDGET_LIMITS;
      const rows = namedValues(raw.items, statsMin, statsMax);
      if (rows === null) {
        return {
          ok: false,
          error: `A stats widget needs ${statsMin} to ${statsMax} \`items\` of \`{ label, value }\`.`,
        };
      }
      const items: StatsWidgetSpec["items"] = [];
      for (const { label, value, raw: r } of rows) {
        const item: StatsWidgetSpec["items"][number] = { label, value };
        put(item, "prefix", str(r.prefix, WIDGET_LIMITS.affix));
        put(item, "suffix", str(r.suffix, WIDGET_LIMITS.affix));
        const delta = deltaOf(r.delta);
        if (delta === false) return { ok: false, error: "An item's `delta` is `{ text, up }`." };
        put(item, "delta", delta);
        if (r.spark !== undefined && r.spark !== null) {
          const spark = numbers(r.spark, WIDGET_LIMITS.spark);
          if (spark === null)
            return { ok: false, error: `An item's \`spark\` is at most ${WIDGET_LIMITS.spark} numbers.` };
          if (spark.length >= 2) item.spark = spark;
        }
        items.push(item);
      }
      const note = noteOf(raw.note, clip, noteMax);
      if (note === false) return NOTE_TOO_LONG;
      const spec: StatsWidgetSpec = { kind, items };
      put(spec, "note", note);
      return { ok: true, spec };
    }
    case "rank": {
      const named = namedValues(raw.rows, 1, WIDGET_LIMITS.rows);
      if (named === null) {
        return { ok: false, error: `A rank widget needs 1 to ${WIDGET_LIMITS.rows} \`rows\` of \`{ label, value }\`.` };
      }
      const rows: RankWidgetSpec["rows"] = [];
      for (const { label, value, raw: r } of named) {
        const row: RankWidgetSpec["rows"][number] = { label, value };
        const delta = deltaOf(r.delta);
        if (delta === false) return { ok: false, error: "A row's `delta` is `{ text, up }`." };
        put(row, "delta", delta);
        rows.push(row);
      }
      const note = noteOf(raw.note, clip, noteMax);
      if (note === false) return NOTE_TOO_LONG;
      const spec: RankWidgetSpec = { kind, rows };
      put(spec, "unit", str(raw.unit, WIDGET_LIMITS.unit));
      put(spec, "note", note);
      return { ok: true, spec };
    }
    case "days": {
      const values = numbers(raw.values, WIDGET_LIMITS.days);
      if (!isDay(raw.end) || values === null || values.length === 0) {
        return {
          ok: false,
          error: `A days widget needs \`end\` (its last day, "YYYY-MM-DD") and \`values\` (one number per day, oldest first, at most ${WIDGET_LIMITS.days}).`,
        };
      }
      const note = noteOf(raw.note, clip, noteMax);
      if (note === false) return NOTE_TOO_LONG;
      const spec: DaysWidgetSpec = { kind, end: raw.end, values };
      put(spec, "unit", str(raw.unit, WIDGET_LIMITS.unit));
      put(spec, "note", note);
      return { ok: true, spec };
    }
    case "status": {
      const { statusRows, checks: checksMax, statusValue } = WIDGET_LIMITS;
      if (!Array.isArray(raw.rows) || raw.rows.length === 0 || raw.rows.length > statusRows) {
        return { ok: false, error: `A status widget needs 1 to ${statusRows} \`rows\`.` };
      }
      const rows: StatusWidgetSpec["rows"] = [];
      for (const r of raw.rows) {
        const label = isObject(r) ? str(r.label, WIDGET_LIMITS.label) : null;
        const value = isObject(r) ? (str(r.value, statusValue) ?? "") : null;
        const state = isObject(r) ? r.state : null;
        const checks = isObject(r) ? numbers(r.checks ?? [], checksMax) : null;
        if (
          label === null ||
          value === null ||
          checks === null ||
          (state !== "ok" && state !== "warn" && state !== "down")
        ) {
          return {
            ok: false,
            error: `Every row is \`{ label, state: "ok" | "warn" | "down", value, checks: [at most ${checksMax} numbers, 0 to 1, oldest first] }\`.`,
          };
        }
        rows.push({ label, state, value, checks: checks.map((c) => Math.max(0, Math.min(1, c))) });
      }
      const note = noteOf(raw.note, clip, noteMax);
      if (note === false) return NOTE_TOO_LONG;
      const spec: StatusWidgetSpec = { kind, rows };
      put(spec, "note", note);
      return { ok: true, spec };
    }
    case "funnel": {
      const { stepsMin, stepsMax } = WIDGET_LIMITS;
      const named = namedValues(raw.steps, stepsMin, stepsMax);
      if (named === null || named.some((s) => s.value < 0)) {
        return {
          ok: false,
          error: `A funnel needs ${stepsMin} to ${stepsMax} \`steps\` of \`{ label, value }\` (how many reached each one, first step first).`,
        };
      }
      const note = noteOf(raw.note, clip, noteMax);
      if (note === false) return NOTE_TOO_LONG;
      const spec: FunnelWidgetSpec = { kind, steps: named.map(({ label, value }) => ({ label, value })) };
      put(spec, "note", note);
      return { ok: true, spec };
    }
    case "share": {
      const { partsMin, partsMax } = WIDGET_LIMITS;
      const named = namedValues(raw.parts, partsMin, partsMax);
      if (named === null || named.some((p) => p.value < 0) || named.every((p) => p.value === 0)) {
        return {
          ok: false,
          error: `A share widget needs ${partsMin} to ${partsMax} \`parts\` of \`{ label, value }\` (each part's size, not all zero).`,
        };
      }
      const note = noteOf(raw.note, clip, noteMax);
      if (note === false) return NOTE_TOO_LONG;
      const spec: ShareWidgetSpec = { kind, parts: named.map(({ label, value }) => ({ label, value })) };
      put(spec, "unit", str(raw.unit, WIDGET_LIMITS.unit));
      put(spec, "note", note);
      return { ok: true, spec };
    }
    case "custom": {
      const custom = checkCustom(raw);
      if (!custom.ok) return { ok: false, error: custom.error };
      const note = noteOf(raw.note, clip, noteMax);
      if (note === false) return NOTE_TOO_LONG;
      const spec: CustomWidgetSpec = custom.value;
      put(spec, "note", note);
      return { ok: true, spec };
    }
  }
}

/** The spec, or null when it isn't one (for stored data read back). */
export const widgetSpecOf = (raw: unknown): WidgetSpec | null => {
  const checked = validateWidgetSpec(raw, { clipNotes: true });
  return checked.ok ? checked.spec : null;
};

// ── The chat's chart block as a widget ───────────────────────────────────────

/** Units a chart writes before its number (as the chat's chart does). */
const PREFIX_UNITS = new Set(["R$", "US$", "$", "€", "£"]);

/**
 * A delta as the chat writes it ("+0.8 pp vs the week before", "−4% vs. last week") split into what moved and
 * the words after it: a first word that starts with a sign or a digit is the move, the rest the note. A move that
 * starts with a minus reads as down.
 */
export function splitDelta(delta: string): { text: string; up: boolean; note?: string } {
  const t = delta.replace(/\s+/g, " ").trim();
  const m = /^([+\-−–]?\s?[\d.,]+\s?(?:%|pp|p\.p\.)?)(?:\s+(.*))?$/.exec(t);
  const down = /^[-−–]/.test(t);
  if (!m?.[1]) return { text: clipText(t, WIDGET_LIMITS.delta), up: !down };
  const out: { text: string; up: boolean; note?: string } = {
    text: clipText(m[1].trim(), WIDGET_LIMITS.delta),
    up: !down,
  };
  if (m[2]) out.note = clipText(m[2], WIDGET_LIMITS.note);
  return out;
}

/**
 * A chat ```chart block (its JSON text, or the object) as a widget: `number` → kpi (the unit as prefix or suffix,
 * the delta split, the first series as its trend), `bar` and `pie` → bars, `line` → line (the first series; a
 * chart of several series keeps the first, a stacked bar chart each label's total). The chart's title is the widget's. Null when the block isn't a chart the
 * chat would draw.
 */
export function chartBlockToWidgetSpec(chart: unknown): { title: string; spec: WidgetSpec } | null {
  let raw = chart;
  if (typeof chart === "string") {
    try {
      raw = JSON.parse(chart);
    } catch {
      return null;
    }
  }
  if (!isObject(raw)) return null;
  const type = raw.type === "kpi" ? "number" : raw.type;
  const title = str(raw.title, WIDGET_LIMITS.title);
  if (!title) return null;
  const unit = str(raw.unit, WIDGET_LIMITS.unit) ?? undefined;
  const series = Array.isArray(raw.series) ? raw.series : [];
  const first = isObject(series[0]) ? series[0].values : undefined;
  const subtitle = str(raw.subtitle, WIDGET_LIMITS.note) ?? undefined;
  let candidate: Record<string, unknown>;
  if (type === "number") {
    const value = num(raw.value);
    if (value === null) return null;
    candidate = { kind: "kpi", value };
    if (unit && PREFIX_UNITS.has(unit)) candidate.prefix = unit;
    else if (unit) candidate.suffix = unit;
    const delta = str(raw.delta, 120);
    if (delta) {
      const split = splitDelta(delta);
      candidate.delta = { text: split.text, up: split.up };
      if (split.note) candidate.note = split.note;
    } else if (subtitle) candidate.note = subtitle;
    const spark = numbers(first, WIDGET_LIMITS.spark);
    if (spark && spark.length >= 2) {
      candidate.spark = spark;
      const names = labels(raw.labels);
      if (names && names.length === spark.length) candidate.sparkLabels = names;
    }
  } else if (type === "bar" || type === "pie") {
    // A stacked chart's bars are each label's total: the widget keeps those, not the first part alone.
    const totals =
      type === "bar" && raw.stacked === true && series.length > 1 && Array.isArray(first)
        ? first.map((_, i) =>
            series.reduce(
              (a: number, s) => a + (isObject(s) && Array.isArray(s.values) ? Number(s.values[i]) || 0 : 0),
              0,
            ),
          )
        : first;
    candidate = { kind: "bars", labels: raw.labels, values: totals, unit, note: subtitle };
  } else if (type === "line") {
    candidate = { kind: "line", labels: raw.labels, values: first, unit, note: subtitle };
  } else return null;
  // A chat chart's subtitle was written for the chat: clipped at a word's end rather than refused.
  const checked = validateWidgetSpec(candidate, { clipNotes: true });
  return checked.ok ? { title, spec: checked.spec } : null;
}

/** A ```chart fence in a message body: its first group is the JSON text. */
export const CHART_FENCE = /```chart[^\S\n]*\n([\s\S]*?)\n?```/g;

/** The ```chart fences of a message body, in order (their JSON text). */
export function chartBlocksOf(body: string): string[] {
  const out: string[] = [];
  for (const m of body.matchAll(CHART_FENCE)) if (m[1]?.trim()) out.push(m[1].trim());
  return out;
}

// ── Examples for a preview ───────────────────────────────────────────────────

/** The words of an example, in the reader's language (the apps pass them from `widgets.example.*`). */
export interface ExampleWords {
  /** Seven short day names, oldest first. */
  days: string[];
  vsYesterday: string;
  goalLine: string;
  goalNote: string;
  lineNote: string;
  rows: [string, string, string];
  rowMeta: [string, string, string];
  items: [string, string];
  /** The newer kinds' words; without them their examples use neutral letters (A, B, C…). */
  stats?: [string, string, string];
  rank?: [string, string, string, string, string];
  status?: [string, string, string];
  /** A status row's slow state ("slow for 40 min"). */
  statusSlow?: string;
  funnel?: [string, string, string, string];
  share?: [string, string, string, string];
  /** The custom kind's example: a count's unit, its caption (with `{record}`) and its button ("days", "Record: {record} days", "Reset"). */
  custom?: [string, string, string];
}

const LETTERS = ["A", "B", "C", "D", "E"];
const wordsOr = <T extends string[]>(words: T | undefined, n: number): string[] =>
  words && words.length >= n ? words : LETTERS.slice(0, n);

/** Example data of a kind, for the new widget's preview before the agent has built it ("example data"). */
export function exampleWidgetSpec(kind: WidgetKind, words: ExampleWords): WidgetSpec {
  const week = words.days.slice(0, 7);
  switch (kind) {
    case "kpi":
      return {
        kind,
        value: 1284,
        delta: { text: "+8%", up: true },
        note: words.vsYesterday,
        spark: [4, 5, 4, 6, 7, 6, 8, 9],
      };
    case "goal":
      return { kind, pct: 48, line: words.goalLine, note: words.goalNote };
    case "bars":
      return { kind, labels: week.slice(0, 5), values: [12, 18, 9, 22, 16] };
    case "line":
      return { kind, labels: week, values: [12, 18, 9, 22, 31, 27, 40], note: words.lineNote };
    case "list":
      return {
        kind,
        rows: words.rows.map((text, i) => ({ text, meta: words.rowMeta[i] ?? "" })),
      };
    case "text":
      return { kind, items: [...words.items] };
    case "stats": {
      const [a = "", b = "", c = ""] = wordsOr(words.stats, 3);
      return {
        kind,
        items: [
          { label: a, value: 1284, delta: { text: "+8%", up: true }, spark: [9, 10, 9, 11, 12, 11, 13] },
          { label: b, value: 312, delta: { text: "−3%", up: false }, spark: [12, 11, 12, 10, 11, 10, 9] },
          { label: c, value: 47, delta: { text: "+12%", up: true }, spark: [3, 4, 4, 5, 4, 6, 7] },
        ],
      };
    }
    case "rank":
      return {
        kind,
        rows: wordsOr(words.rank, 5).map((label, i) => ({ label, value: [482, 315, 204, 128, 61][i] ?? 0 })),
      };
    case "days": {
      const end = new Date();
      const day = `${end.getFullYear()}-${String(end.getMonth() + 1).padStart(2, "0")}-${String(end.getDate()).padStart(2, "0")}`;
      return {
        kind,
        end: day,
        values: Array.from({ length: 84 }, (_, i) =>
          Math.max(0, Math.round(3 + 2 * Math.sin(i / 3) + (i % 7 > 4 ? -3 : 0))),
        ),
      };
    }
    case "status": {
      const [a = "", b = "", c = ""] = wordsOr(words.status, 3);
      const all = (n: number) => Array.from({ length: 30 }, (_, i) => (i === n ? 0 : 1));
      return {
        kind,
        rows: [
          { label: a, state: "ok", value: "100%", checks: all(-1) },
          { label: b, state: "ok", value: "99%", checks: all(17) },
          {
            label: c,
            state: "warn",
            value: words.statusSlow ?? "",
            checks: Array.from({ length: 30 }, (_, i) => (i > 26 ? 0.5 : 1)),
          },
        ],
      };
    }
    case "funnel":
      return {
        kind,
        steps: wordsOr(words.funnel, 4).map((label, i) => ({ label, value: [1000, 320, 180, 64][i] ?? 0 })),
      };
    case "share":
      return {
        kind,
        parts: wordsOr(words.share, 4).map((label, i) => ({ label, value: [46, 28, 16, 10][i] ?? 0 })),
        unit: "%",
      };
    case "custom": {
      const [unit = "", caption = "{record}", button = "0"] = words.custom ?? [];
      return {
        kind,
        parts: [
          { type: "number", key: "days", ...(unit ? { unit } : {}) },
          { type: "caption", text: caption.includes("{record}") ? caption : "{record}" },
        ],
        buttons: [{ label: button, action: { set: { days: 0 } } }],
        data: { days: 12, record: 41 },
      };
    }
  }
}

/** A number's value `n` (formatted) with its prefix and its suffix, as words read it: "R$ 1.800", "7%", "$ 45.3 k". */
export const kpiText = (spec: KpiWidgetSpec, n: string): string =>
  `${spec.prefix ? `${spec.prefix} ` : ""}${n}${!spec.suffix ? "" : spec.suffix === "%" ? "%" : ` ${spec.suffix}`}`;

/** One line for a history row or a notification: the spec's headline in plain words (numbers unformatted). */
export function specHeadline(spec: WidgetSpec): string {
  switch (spec.kind) {
    case "kpi": {
      const value = `${spec.prefix ? `${spec.prefix} ` : ""}${spec.value}${spec.suffix ? ` ${spec.suffix}` : ""}`;
      return spec.delta ? `${value} · ${spec.delta.text}` : value;
    }
    case "goal":
      return `${Math.round(spec.pct)}% · ${spec.line}`;
    case "bars":
    case "line":
      return spec.labels.map((l, i) => `${l} ${spec.values[i]}`).join(", ");
    case "list":
      return spec.rows.map((r) => r.text).join(" · ");
    case "text":
      return spec.items[0] ?? "";
    case "stats":
      return spec.items
        .map((i) => `${i.label} ${i.prefix ? `${i.prefix} ` : ""}${i.value}${i.suffix ? ` ${i.suffix}` : ""}`)
        .join(" · ");
    case "rank":
      return spec.rows.map((r) => `${r.label} ${r.value}`).join(", ");
    case "days":
      return `${spec.end}: ${spec.values[spec.values.length - 1] ?? 0}${spec.unit ? ` ${spec.unit}` : ""}`;
    case "status":
      return spec.rows.map((r) => `${r.label} ${r.value}`).join(" · ");
    case "funnel":
      return spec.steps.map((s) => `${s.label} ${s.value}`).join(" → ");
    case "share":
      return spec.parts.map((p) => `${p.label} ${p.value}${spec.unit === "%" ? "%" : ""}`).join(", ");
    case "custom":
      return customHeadline(spec);
  }
}

/** What the agent says about its data, for the card's foot (the kinds without one say nothing). */
export function noteOfSpec(spec: WidgetSpec | null): string | undefined {
  if (!spec || spec.kind === "list" || spec.kind === "text") return undefined;
  return spec.note;
}
