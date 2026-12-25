import { type CodingStep, type Stretch, TRACE_ROWS, type TraceCell, traceColumns } from "@agenteschat/client";
import { type AppColors, withAlpha } from "@/ui/palette";

/** A square and the air after it, the web's trace. */
export const TRACE_STEP = 7;
export const TRACE_SQUARE = 5;
export const TRACE_H = (TRACE_ROWS - 1) * TRACE_STEP + TRACE_SQUARE;

export type TraceTone = TraceCell | "ask" | "road";
export interface TraceSquare {
  x: number;
  y: number;
  tone: TraceTone;
}
export interface TracePlan {
  columns: (Stretch | null)[];
  /** The still squares, in points. */
  squares: TraceSquare[];
  /** The column at work or asking, drawn apart because it moves. Null when the session rests. */
  now: { x: number; cells: TraceTone[]; key: string } | null;
}

const ASKING: TraceTone[] = new Array<TraceTone>(TRACE_ROWS).fill("ask");

/** A session's trace in `width` points: the whole of it, however long it went on. */
export function tracePlan(steps: CodingStep[], width: number, { live = false, asking = false } = {}): TracePlan {
  const cols = Math.max(12, Math.floor((width + TRACE_STEP - TRACE_SQUARE) / TRACE_STEP));
  const room = cols - (asking ? 1 : 0);
  const columns = traceColumns(steps, room);
  const squares: TraceSquare[] = [];
  const last = columns.length - 1;
  const moving = live ? columns[last] : null;
  columns.forEach((column, i) => {
    if (!column || (moving && i === last)) return;
    column.cells.forEach((tone, row) => {
      squares.push({ x: i * TRACE_STEP, y: TRACE_H - TRACE_SQUARE - row * TRACE_STEP, tone });
    });
  });
  const taken = columns.length + (asking ? 1 : 0);
  // The room left ahead, while there is more to come.
  if (live || asking)
    for (let i = taken; i < cols; i++) squares.push({ x: i * TRACE_STEP, y: TRACE_H - TRACE_SQUARE, tone: "road" });
  const now = moving
    ? { x: last * TRACE_STEP, cells: moving.cells, key: `${moving.steps.at(-1)?.position}` }
    : asking
      ? { x: columns.length * TRACE_STEP, cells: ASKING, key: "ask" }
      : null;
  return { columns, squares, now };
}

/** The stretch of work under a finger, the nearest one when it is past the end or between two days. */
export function stretchAt(columns: readonly (Stretch | null)[], x: number): Stretch | null {
  if (!columns.length) return null;
  const i = Math.min(columns.length - 1, Math.max(0, Math.floor(x / TRACE_STEP)));
  return columns[i] ?? columns[i + 1] ?? null;
}

export const traceColor = (c: AppColors, tone: TraceTone) =>
  ({
    read: withAlpha(c.ink, 0.26),
    run: withAlpha(c.ink, 0.52),
    edit: c.ok,
    fail: c.danger,
    ship: c.ink,
    ask: c.amber,
    road: withAlpha(c.ink, 0.09),
  })[tone];
