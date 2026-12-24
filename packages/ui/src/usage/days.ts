/**
 * The usage chart's columns (ADR 0296, addendum of 2026-12-23): a column a day made of squares, each one a round number
 * of tokens. DOM-free: the web paints the rectangles on a canvas and the phone on a Skia picture, so a month looks the
 * same on both.
 */

/** A square and the gap after it. */
export const DAY_CELL = 5;
const GAP = 1;
/** A week's columns stop here: past it they would read as blocks, not as days. */
const MAX_COLS = 10;
/** Room for the day's words under the columns, for a face and its number over the tallest, and for the marks' numbers. */
const FOOT = 26;
const HEAD = 44;
const SIDE = 52;
/** The first day alone stands at a third of the chart: a full column would say the month is over. */
const FIRST_DAY = 3.2;

const NICE = [1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];

/** The round number at or over `v` ("a square is 100 thousand tokens"). */
export function roundUp(v: number) {
  const power = 10 ** Math.floor(Math.log10(Math.max(v, 1e-9)));
  return (NICE.find((n) => n * power >= v - 1e-9) ?? 10) * power;
}

export interface DayPlan {
  width: number;
  height: number;
  /** The squares' floor. */
  base: number;
  /** Where the days end: the marks' numbers come after. */
  right: number;
  /** Squares side by side in a day, and how many days share the width. */
  cols: number;
  count: number;
  pitch: number;
  barWidth: number;
  /** The tokens a square stands for; 0 before the box has a width. */
  unit: number;
}

export function planDays(size: { width: number; height: number }, totals: readonly number[], first = false): DayPlan {
  const { width, height } = size;
  const right = width - SIDE;
  const base = height - FOOT;
  const count = Math.max(1, totals.length);
  const pitch = Math.max(0, right) / count;
  const cols = Math.min(MAX_COLS, Math.max(1, Math.floor((pitch - 2) / DAY_CELL)));
  const rows = Math.max(1, Math.floor((base - HEAD) / DAY_CELL));
  const max = Math.max(0, ...totals) * (first ? FIRST_DAY : 1);
  const unit = right > 0 && max > 0 ? Math.max(1, roundUp(max / (rows * cols))) : 0;
  return { width, height, base, right, cols, count, pitch, barWidth: cols * DAY_CELL - GAP, unit };
}

/** A day's left edge, on a whole pixel. */
export const dayLeft = (p: DayPlan, i: number) => Math.round(p.pitch * i + (p.pitch - p.barWidth) / 2);
export const dayMiddle = (p: DayPlan, i: number) => dayLeft(p, i) + p.barWidth / 2;
/** The day under `x`; null past the last one. */
export const dayAt = (p: DayPlan, x: number) => {
  const i = Math.floor(x / Math.max(p.pitch, 1e-9));
  return p.pitch > 0 && i >= 0 && i < p.count ? i : null;
};
/** How many squares stand for `tokens`: any use at all shows one. */
export const squaresOf = (p: DayPlan, tokens: number) =>
  p.unit > 0 && tokens > 0 ? Math.max(1, Math.round(tokens / p.unit)) : 0;
/** The top of a column of `tokens`. */
export const dayTop = (p: DayPlan, tokens: number) => p.base - Math.ceil(squaresOf(p, tokens) / p.cols) * DAY_CELL;

/** What the record's number takes on one side of its face, air included. */
const RECORD_ROOM = 96;

/**
 * Where the record day's face and number stand: on its column, the number on the side where no column is taller (after
 * the face when both are free, `before` it else), over the taller ones when neither is.
 */
export function recordPlace(p: DayPlan, totals: readonly number[], at: number): { top: number; before: boolean } {
  const middle = dayMiddle(p, at);
  const over = (from: number, to: number) => {
    if (from < 0 || to > p.right) return Number.NEGATIVE_INFINITY;
    return totals.reduce(
      (top, total, i) =>
        dayLeft(p, i) < to && dayLeft(p, i) + p.barWidth > from ? Math.min(top, dayTop(p, total)) : top,
      dayTop(p, totals[at] ?? 0),
    );
  };
  const [after, before] = [over(middle, middle + RECORD_ROOM), over(middle - RECORD_ROOM, middle)];
  const top = Math.max(after, before);
  return { top: Number.isFinite(top) ? top : dayTop(p, totals[at] ?? 0), before: before > after };
}

export interface DayColumn {
  total: number;
  /** Still to come: faint, at the usual of its weekday. */
  ahead: boolean;
}

export interface DaySeries {
  tone: string;
  /** Tokens by day. */
  days: readonly number[];
}

export interface DayLook {
  days: readonly DayColumn[];
  /** Who fills the columns, from the floor up; none: every square in `ink.on`. */
  series: readonly DaySeries[];
  /** One of them alone: its squares lit from the floor over the rest. */
  focus?: DaySeries | null;
  /** The day under the pointer: the others fade, unless it has nothing to show. */
  hot?: number | null;
  ink: DayInk;
  /** 0 to 1: the columns rising, the focus lighting up. */
  rise?: number;
  lit?: number;
}

export interface DayInk {
  on: string;
  rest: string;
  ahead: string;
}

/** Rectangles of one colour: x, y, width and height, one after the other. */
export interface Rects {
  color: string;
  alpha: number;
  rects: number[];
}

export const easeOut = (x: number) => 1 - (1 - Math.min(1, Math.max(0, x))) ** 3;
/** How much the other days fade under the pointer. */
const FADED = 0.35;

/** Every square of the chart, by colour. */
export function daySquares(plan: DayPlan, look: DayLook): Rects[] {
  const groups = new Map<string, Rects>();
  const add = (color: string, alpha: number, x: number, y: number) => {
    const key = `${color}|${alpha}`;
    let group = groups.get(key);
    if (!group) {
      group = { color, alpha, rects: [] };
      groups.set(key, group);
    }
    group.rects.push(x, y, DAY_CELL - GAP, DAY_CELL - GAP);
  };
  const { cols, base } = plan;
  const rise = look.rise ?? 1;
  const lit = easeOut(look.lit ?? 1);
  const hot = look.hot != null && (look.days[look.hot]?.total ?? 0) > 0 ? look.hot : null;
  look.days.forEach((day, i) => {
    const n = squaresOf(plan, day.total);
    const shown = Math.round(n * easeOut(rise * 1.8 - (i / Math.max(1, look.days.length)) * 0.8));
    const mine = look.focus && !day.ahead ? Math.round(squaresOf(plan, look.focus.days[i] ?? 0) * lit) : 0;
    const x = dayLeft(plan, i);
    const faded = hot !== null && hot !== i && !day.ahead;
    let k = 0;
    const fill = (to: number, color: string) => {
      for (; k < Math.min(to, shown); k++)
        add(color, faded ? FADED : 1, x + (k % cols) * DAY_CELL, base - (Math.floor(k / cols) + 1) * DAY_CELL + 1);
    };
    if (day.ahead) fill(n, look.ink.ahead);
    else if (look.focus) fill(mine, look.focus.tone);
    else {
      let sum = 0;
      for (const s of look.series) {
        sum += s.days[i] ?? 0;
        fill(Math.round((n * sum) / day.total), s.tone);
      }
    }
    // What nobody named used (or, with one alone, the rest of the day).
    fill(n, look.focus || look.series.length > 0 ? look.ink.rest : look.ink.on);
  });
  return [...groups.values()];
}

/** The faint dots at a round number of tokens, a mark to read the columns by. */
export function markDots(plan: DayPlan, tokens: number): number[] {
  const y = markTop(plan, tokens);
  const out: number[] = [];
  for (let x = 0; x < plan.right; x += 6) out.push(x, y, 2, 1);
  return out;
}
export const markTop = (plan: DayPlan, tokens: number) =>
  plan.unit > 0 ? plan.base - Math.round(tokens / plan.unit / plan.cols) * DAY_CELL : plan.base;

// ── The week's hours ─────────────────────────────────────────────────────────

/** The week as the chart lays it, Monday first, each as the hours' own first index (Sunday's midnight is 0). */
export const WEEK_ROWS = [1, 2, 3, 4, 5, 6, 0].map((day) => day * 24);

/** How dark an hour's square is, 0 (the lightest) to 5 (the busiest): by the root, so a quiet hour still shows. */
export function hourStep(count: number, max: number) {
  if (max <= 0 || count <= 0) return 0;
  const k = Math.sqrt(count / max);
  return k > 0.95 ? 5 : Math.min(4, Math.max(1, Math.floor(k * 5.3)));
}
/** How much of the ink each step takes over the page. */
export const HOUR_STEPS = [0.07, 0.18, 0.34, 0.54, 0.76, 1];
