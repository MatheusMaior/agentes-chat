/** A box's edges on screen, as `getBoundingClientRect` gives them. */
type Edges = { top: number; bottom: number };

/**
 * How far down to scroll a column so `block` shows whole above `footRoom` (a fade at the column's foot), never so far
 * that `anchor` (the row `block` hangs from) leaves the top's `headRoom`. 0 when it already shows.
 */
export function revealBy(column: Edges, block: Edges, anchor: Edges, room: { head: number; foot: number }): number {
  const over = block.bottom - (column.bottom - room.foot);
  if (over <= 0) return 0;
  return Math.max(0, Math.min(over, anchor.top - (column.top + room.head)));
}

/** The fade a column draws at its top or foot now, from its custom property (`0` for none). */
export const fadeOf = (column: HTMLElement, name: string) =>
  Number.parseFloat(getComputedStyle(column).getPropertyValue(name)) || 0;
