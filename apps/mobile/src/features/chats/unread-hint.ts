import type { Span } from "@agenteschat/client/lib/unread";
import type { ListSight } from "@/ui";

type ListSides = Pick<ListSight, "top" | "bottom" | "lead">;

/** The edges of a list an unread row is past, wholly out of sight: none, one, or both at once. */
export const PAST = { none: 0, above: 1, below: 2 } as const;

/** What of the list is in sight now, in the points its rows are placed in; the bar at the foot gives back `lift`. */
export function sightNow(y: number, screen: number, edges: Pick<ListSight, "top" | "bottom">, lift: number): Span {
  "worklet";
  return { top: y, bottom: y + screen - edges.top - edges.bottom - lift };
}

/**
 * Where a press takes a list that has gone `y`, `way` points further, in its own points: never past either end. The
 * iPhone's goes wherever it is told, past its ends too (`scrollToOverflowEnabled`, for its page that waits pulled down).
 */
export function goesTo(y: number, way: number, screen: number, content: number, edges: ListSides): number {
  const { top, bottom, lead } = edges;
  // Where the bars' room is not in the content itself, the list goes on under them by as much.
  const end = content - screen + (lead === 0 ? top + bottom : 0);
  return Math.min(Math.max(y + way, 0), Math.max(end, 0)) - (top - lead);
}

/**
 * Which edges have an unread row past them (`PAST`), as `unreadOutOfView` finds the closest one each way: read on the UI
 * thread at every frame of a scroll, so it only counts. `words`, the ones over the list, count what is unread in it:
 * while any of them shows there is nothing to add at the list's foot.
 */
export function pastEdges(rows: readonly Span[], words: Span | null, sight: Span): number {
  "worklet";
  const said = words !== null && words.bottom > sight.top && words.top < sight.bottom;
  let past: number = PAST.none;
  for (const row of rows) {
    if (row.bottom <= sight.top) past |= PAST.above;
    else if (row.top >= sight.bottom && !said) past |= PAST.below;
  }
  return past;
}
