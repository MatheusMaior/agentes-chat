/*
 * Where the usage chart's words go on its plot (ADR 0296): "agora · 40%" beside its point and the end's words
 * ("~72%", "sáb ~00:00", "renova seg 20:00") beside theirs, never over each other, the limit's tag or the plot's
 * edges. Plain numbers in, boxes out, so a test can hold it.
 */

export interface MarkBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The room kept between two words, and between a word and its point. */
const GAP = 4;
const OFF = 8;

const meets = (a: MarkBox, b: MarkBox) =>
  a.left < b.left + b.width + GAP &&
  b.left < a.left + a.width + GAP &&
  a.top < b.top + b.height &&
  b.top < a.top + a.height;

/**
 * The boxes of the chart's words. `now` goes up and to the left of its point (to the right of it near the plot's
 * left edge, under it where the limit's tag is), clear of the dashed line going on to the right. The end goes over
 * its point (`end`) unless the limit's line would strike them through, else under it, else nowhere: the point stays, and
 * its words are in the chart's tip and label.
 * At the limit there is no dashed line (`renew`): when it renews goes low in the red stretch, at its end, over the
 * bars it would sit on (today's, where the limit was reached).
 */
export function burnMarks({
  width,
  height,
  line,
  now,
  nowWidth,
  end,
  endWidth,
  renew,
  tag,
  limit = null,
  bars = [],
}: {
  width: number;
  height: number;
  /** The words' line height. */
  line: number;
  now: readonly [number, number] | null;
  nowWidth: number;
  /** The dashed line's last point; null at the limit. */
  end: readonly [number, number] | null;
  endWidth: number;
  /** At the limit: say when it renews. */
  renew: boolean;
  /** The limit's tag, at the plot's left over the limit's line. */
  tag: MarkBox | null;
  /** How far down the limit's line is. */
  limit?: number | null;
  /** The bars as drawn: when it renews keeps off them. */
  bars?: readonly MarkBox[];
}): { now: MarkBox | null; end: MarkBox | null } {
  const inside = (b: MarkBox) => b.left >= 0 && b.left + b.width <= width && b.top >= 0 && b.top + b.height <= height;
  const clear = (b: MarkBox, ...others: (MarkBox | null)[]) => inside(b) && others.every((o) => !o || !meets(b, o));
  let nowBox: MarkBox | null = null;
  if (now) {
    const [x, y] = now;
    const up = { left: x - OFF - nowWidth, top: y - 2 - line, width: nowWidth, height: line };
    const right = { ...up, left: x + OFF };
    const under = { ...up, left: Math.max(0, Math.min(x - nowWidth / 2, width - nowWidth)), top: y + OFF };
    nowBox = [up, right, under].find((b) => clear(b, tag)) ?? null;
  }
  if (renew) {
    const low = { left: width - endWidth, top: height - line - OFF, width: endWidth, height: line };
    const below = bars.filter((b) => meets({ ...low, top: 0, height }, b));
    const lifted = { ...low, top: Math.min(low.top, ...below.map((b) => b.top - GAP - line)) };
    return { now: nowBox, end: clear(lifted, nowBox, tag) ? lifted : null };
  }
  if (!end) return { now: nowBox, end: null };
  const [x, y] = end;
  const left = Math.max(0, Math.min(x - endWidth / 2, width - endWidth));
  const over = { left, top: y - OFF - 2 - line, width: endWidth, height: line };
  const under = { ...over, top: y + OFF };
  const struck = (b: MarkBox) => limit !== null && b.top < limit && limit < b.top + b.height;
  const fits = [over, under].filter((b) => clear(b, nowBox, tag));
  return { now: nowBox, end: fits.find((b) => !struck(b)) ?? fits[0] ?? null };
}
