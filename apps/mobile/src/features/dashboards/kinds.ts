import type { WidgetSpec } from "@agenteschat/client";
import { pairWidths, type WidgetVoice } from "@agenteschat/ui/widgets/look";
import { phoneSpan } from "@agenteschat/ui/widgets/spec";

/**
 * The newer widget kinds on the phone (ADR 0135), without React: what each draws from its spec (rows with their share,
 * a funnel's steps, the parts of a whole, a calendar of days), the card's foot and the board's mosaic.
 */

export type StatsSpec = Extract<WidgetSpec, { kind: "stats" }>;
export type RankSpec = Extract<WidgetSpec, { kind: "rank" }>;
export type DaysSpec = Extract<WidgetSpec, { kind: "days" }>;
export type StatusSpec = Extract<WidgetSpec, { kind: "status" }>;
export type FunnelSpec = Extract<WidgetSpec, { kind: "funnel" }>;
export type ShareSpec = Extract<WidgetSpec, { kind: "share" }>;

/** What the agent says about its widget, under it: every kind may carry one line. */
export function noteOf(spec: WidgetSpec | null | undefined): string {
  if (!spec || !("note" in spec)) return "";
  return (spec.note ?? "").trim();
}

// ── The board's mosaic ───────────────────────────────────────────────────────

/** The board's step: cards that nearly match stand side by side with their feet on one line. */
export const MOSAIC_STEP = 24;

/**
 * A card's height on the board: its own, up to the next step (the gap between cards counted in), so two neighbors a few
 * points apart end on one line; a card is only taller when what it shows is.
 */
export function snapHeight(natural: number, gap: number, step = MOSAIC_STEP): number {
  if (natural <= 0) return 0;
  return Math.ceil((natural + gap) / step) * step - gap;
}

/**
 * Half-width widgets of a board in two columns, in order (left, right, left…): a widget half the board wide or more
 * (`phoneSpan`) closes the run and takes the row; the next ones start a new pair of columns under it.
 */
export function mosaicRuns<T extends { w: number }>(items: readonly T[]): ({ wide: T } | { left: T[]; right: T[] })[] {
  const runs: ({ wide: T } | { left: T[]; right: T[] })[] = [];
  let open: { left: T[]; right: T[] } | null = null;
  for (const item of items) {
    if (phoneSpan(item.w) === 2) {
      open = null;
      runs.push({ wide: item });
      continue;
    }
    if (!open) {
      open = { left: [], right: [] };
      runs.push(open);
    }
    if (open.left.length <= open.right.length) open.left.push(item);
    else open.right.push(item);
  }
  return runs;
}

// ── A ranking ────────────────────────────────────────────────────────────────

/** Each row's bar as a share of the largest value (a sliver, never nothing, for the smallest). */
export function rankShares(values: readonly number[]): number[] {
  const max = Math.max(0, ...values);
  if (max <= 0) return values.map(() => 0);
  return values.map((v) => Math.max(0, v) / max);
}

// ── A funnel ─────────────────────────────────────────────────────────────────

/**
 * A funnel's steps on one track the first step wide: `kept` those who got here, `lost` those this step lost (from where
 * the previous one ended), both as shares of the first; `went` how many of the previous step went on, in whole percent
 * (null on the first step).
 */
export function funnelSteps(
  steps: readonly { label: string; value: number }[],
): { label: string; value: number; kept: number; lost: number; went: number | null }[] {
  const first = Math.max(0, steps[0]?.value ?? 0);
  return steps.map((s, i) => {
    const value = Math.max(0, s.value);
    const prev = i > 0 ? Math.max(0, steps[i - 1]?.value ?? 0) : value;
    const kept = first > 0 ? Math.min(1, value / first) : 0;
    const lost = first > 0 ? Math.max(0, Math.min(1 - kept, (prev - value) / first)) : 0;
    const went = i === 0 ? null : prev > 0 ? Math.round((value / prev) * 100) : 0;
    return { label: s.label, value, kept, lost, went };
  });
}

// ── Parts of a whole ─────────────────────────────────────────────────────────

/**
 * The parts' shares of their sum and their whole percents, which add up to 100 (the largest remainders round up), so
 * the legend never reads 99 or 101.
 */
export function shareParts(
  parts: readonly { label: string; value: number }[],
): { label: string; value: number; share: number; pct: number }[] {
  const values = parts.map((p) => Math.max(0, p.value));
  const total = values.reduce((s, v) => s + v, 0);
  if (total <= 0) return parts.map((p) => ({ label: p.label, value: Math.max(0, p.value), share: 0, pct: 0 }));
  const exact = values.map((v) => (v / total) * 100);
  const pct = exact.map(Math.floor);
  let left = 100 - pct.reduce((s, v) => s + v, 0);
  const order = exact.map((v, i) => ({ i, rest: v - Math.floor(v) })).sort((a, b) => b.rest - a.rest || a.i - b.i);
  for (const { i } of order) {
    if (left <= 0) break;
    pct[i] = (pct[i] ?? 0) + 1;
    left -= 1;
  }
  return parts.map((p, i) => ({
    label: p.label,
    value: values[i] ?? 0,
    share: (values[i] ?? 0) / total,
    pct: pct[i] ?? 0,
  }));
}

/** The dither's density for the parts of a whole, the largest densest; and a calendar's levels, faint to full. */
export const PART_DENSITY = [0.9, 0.55, 0.3, 0.16, 0.07] as const;
export const DAY_DENSITY = [0.16, 0.3, 0.55, 0.9] as const;

// ── Days ─────────────────────────────────────────────────────────────────────

export interface DayCell {
  /** Its column (the week, oldest first) and row (Monday first). */
  week: number;
  day: number;
  /** 0: nothing that day; 1–4: how much, against the busiest day. */
  level: 0 | 1 | 2 | 3 | 4;
  value: number;
  today: boolean;
}

const DAY_MS = 86_400_000;

/** A `YYYY-MM-DD` day at noon UTC (no time zone moves it to another day), or null. */
export function parseDay(day: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return null;
  const at = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12));
  return Number.isNaN(at.getTime()) ? null : at;
}

/**
 * A calendar of days, a column a week (Monday on top), the last `weeks` weeks that fit: each day's cell with its level
 * (a quarter of the busiest day each), the last one marked, and where each month starts (its first full week's column,
 * or the first column).
 */
export function daysGrid(
  values: readonly number[],
  end: string,
  weeks?: number,
): { weeks: number; cells: DayCell[]; months: { week: number; month: number }[] } {
  const last = parseDay(end);
  if (!last || values.length === 0) return { weeks: 0, cells: [], months: [] };
  // Monday = 0.
  const lastDay = (last.getUTCDay() + 6) % 7;
  const total = Math.ceil((values.length + (6 - lastDay)) / 7);
  const shown = Math.max(1, Math.min(total, weeks ?? total));
  // The first shown week's Monday.
  const firstMonday = last.getTime() - (lastDay + (shown - 1) * 7) * DAY_MS;
  const max = Math.max(0, ...values);
  const cells: DayCell[] = [];
  values.forEach((raw, i) => {
    const at = last.getTime() - (values.length - 1 - i) * DAY_MS;
    if (at < firstMonday) return;
    const k = Math.round((at - firstMonday) / DAY_MS);
    const value = Math.max(0, raw);
    const share = max > 0 ? value / max : 0;
    const level = value <= 0 ? 0 : share >= 0.75 ? 4 : share >= 0.5 ? 3 : share >= 0.25 ? 2 : 1;
    cells.push({ week: Math.floor(k / 7), day: k % 7, level, value, today: i === values.length - 1 });
  });
  const months: { week: number; month: number }[] = [];
  for (let w = 0; w < shown; w++) {
    const monday = new Date(firstMonday + w * 7 * DAY_MS);
    if (w === 0 || monday.getUTCDate() <= 7) months.push({ week: w, month: monday.getUTCMonth() });
  }
  // A month's word needs room: one that starts a column or two after the previous word is left out.
  const spaced = months.filter((m, i) => i === 0 || m.week - (months[i - 1]?.week ?? 0) >= 3);
  return { weeks: shown, cells, months: spaced };
}

/** How many weeks fit `width` points with cells at least `minCell` wide, `gap` apart, after the weekdays' column. */
export function weeksThatFit(width: number, minCell = 9, gap = 2, labels = 14): number {
  return Math.max(1, Math.floor((width - labels + gap) / (minCell + gap)));
}

// ── A service's checks ───────────────────────────────────────────────────────

/** A check as a tick: passed, slow (part of it failed), or down. */
export const tickOf = (check: number): "ok" | "slow" | "down" => (check >= 1 ? "ok" : check > 0 ? "slow" : "down");

// ── Numbers side by side ─────────────────────────────────────────────────────

/** The numbers' size by how many stand in a row: two big, four smaller, so each stays whole in its column. */
export const statSize = (columns: number): number => (columns <= 2 ? 28 : columns === 3 ? 24 : 20);

/** Start at the board's large number size, then fit both sides to the space outside the middle gap. */
export function boardPairLayout(left: string, right: string, space: number, labels?: readonly string[]) {
  const widths = pairWidths(left, right, labels);
  const places = widths[0] + widths[1];
  const size = space > 0 ? Math.max(16, Math.min(40, Math.floor(space / (places * 0.6)))) : 40;
  return { widths, size };
}

/** Both plates use the longer reading, including grouping and units. Leave room for the hinges on either side. */
export function scoreFontRatio(values: readonly string[], voice: WidgetVoice): number {
  const places = Math.max(1, ...values.map((value) => Array.from(value).length));
  const advance = voice === "mono" ? 0.6 : 0.72;
  return Math.min(0.54, 0.8 / (places * advance));
}

/** On a half-width card three or four numbers go two by two; a wide card keeps them in one row. */
export const statColumns = (count: number, wide: boolean): number => (wide || count <= 2 ? count : 2);
