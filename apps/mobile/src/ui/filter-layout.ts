/** Scroll only as far as needed to reveal a selected filter. A very long label starts at the leading margin. */
export function revealFilter(
  box: { x: number; width: number },
  offset: number,
  viewport: number,
  margin: number,
): number | null {
  "worklet";
  if (viewport <= 0 || box.width <= 0) return null;
  const start = Math.max(0, box.x - margin);
  const end = box.x + box.width + margin - viewport;
  const next = Math.min(start, Math.max(offset, end));
  return Math.abs(next - offset) < 1 ? null : next;
}

/** The check replaces part of the inset so selecting a filter never pushes its neighbours sideways. */
export const FILTER_CHIP = { outline: 1, side: 20, checkSide: 8, check: 16, gap: 8 } as const;
