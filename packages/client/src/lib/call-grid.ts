/**
 * The call's stage on the web and the phone: how many columns make its tiles biggest in the room they get, how many a
 * small screen shows before a "+N" tile, and who is listed first.
 */

export interface TileFit {
  columns: number;
  /** Each tile's width and height, whole pixels. */
  width: number;
  height: number;
}

/**
 * The columns that make `count` tiles of `ratio` (width over height) biggest in a box, `gap` apart. Tiles never go
 * under `minWidth`: past that, as many columns as fit at that width, and the box scrolls.
 */
export function fitTiles(
  box: { width: number; height: number },
  count: number,
  { ratio, gap, minWidth = 0, minColumns = 1 }: { ratio: number; gap: number; minWidth?: number; minColumns?: number },
): TileFit {
  const n = Math.max(1, count);
  const from = Math.max(1, minColumns);
  let best: TileFit = { columns: from, width: 0, height: 0 };
  for (let c = from; c <= Math.max(n, from); c++) {
    const rows = Math.ceil(n / c);
    const w = Math.min((box.width - gap * (c - 1)) / c, ((box.height - gap * (rows - 1)) / rows) * ratio);
    if (w > best.width) best = { columns: c, width: w, height: w / ratio };
  }
  if (best.width < minWidth) {
    const columns = Math.max(1, Math.min(n, Math.floor((box.width + gap) / (minWidth + gap))));
    const width = Math.max(0, (box.width - gap * (columns - 1)) / columns);
    best = { columns, width, height: width / ratio };
  }
  return { columns: best.columns, width: Math.floor(best.width), height: Math.floor(best.height) };
}

/**
 * A phone-wide stage's square tiles, `gap` apart: two columns at least while it is wider than tall, and one under the
 * other when it is taller (two tiles side by side there would leave most of it empty).
 */
export const fitSquares = (box: { width: number; height: number }, count: number, gap: number): TileFit =>
  fitTiles(box, count, { ratio: 1, gap, minColumns: box.height > box.width ? 1 : 2 });

/** At most `cap` tiles: past it, the last place goes to a "+N" tile standing for the rest. */
export function capTiles<T>(list: readonly T[], cap: number): { shown: T[]; more: T[] } {
  return list.length > cap
    ? { shown: list.slice(0, cap - 1), more: list.slice(cap - 1) }
    : { shown: [...list], more: [] };
}

/** Raised hands, in the order they went up. */
export function raisedHands<T extends { hand: number | null }>(members: readonly T[]): T[] {
  return members.filter((m) => m.hand !== null).sort((a, b) => (a.hand ?? 0) - (b.hand ?? 0));
}

/**
 * Who shares a screen, in the order they started, the newest last: `before`'s order kept for those still sharing, the
 * ones who just started after them. Mine counts too: what I share takes my stage, as a meeting app shows the presenter.
 */
export function screenOrder(
  before: readonly string[],
  members: readonly { identity: string; screenOn: boolean }[],
): string[] {
  const sharing = new Set(members.filter((m) => m.screenOn).map((m) => m.identity));
  const kept = before.filter((id) => sharing.has(id));
  return [...kept, ...[...sharing].filter((id) => !kept.includes(id))];
}
