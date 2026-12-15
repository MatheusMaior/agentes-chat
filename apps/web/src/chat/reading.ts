import type { TimelineItem } from "@agenteschat/client/lib/timeline";

/**
 * Long answers open at their start.
 *
 * While the person follows the bottom of the conversation, a new agent answer
 * (or a streamed one growing) that is taller than the list lands with its
 * first line at the top, a little air above it, instead of showing only its
 * last paragraph. Short answers keep sticking to the bottom.
 */

/** Air above the first line of a long answer. */
export const READING_TOP_PAD = 12;

export interface ReadingGeometry {
  /** The list's current scroll position, visible height and content height. */
  scrollTop: number;
  clientHeight: number;
  scrollHeight: number;
  /** The answer's top, in the list's content coordinates (0 = top of the content). */
  rowTop: number;
  rowHeight: number;
}

/**
 * Where to scroll for the newest answer: `held` when it is taller than the
 * list (its start at the top, the rest below the fold), else the bottom.
 * Never past the bottom nor above the top.
 */
export function readingLanding(g: ReadingGeometry, pad = READING_TOP_PAD): { top: number; held: boolean } {
  const bottom = Math.max(0, g.scrollHeight - g.clientHeight);
  if (g.rowHeight + pad <= g.clientHeight) return { top: bottom, held: false };
  const start = Math.max(0, Math.min(bottom, g.rowTop - pad));
  return start < bottom ? { top: start, held: true } : { top: bottom, held: false };
}

/**
 * A conversation pinned to its end draws the last screen first. Twenty short rows fill a tall
 * window. In a long answer or a code block, about three hard line breaks take the space of
 * another row. Keep at least twelve items even if Markdown collapses lines or a reply is folded.
 * The rest follow in a transition. A scroll up or a jump always draws the whole page.
 */
export function firstTimelineRow(items: readonly TimelineItem[]): number {
  const target = 20;
  const minimum = 12;
  const linesPerRow = 3;
  const limit = (target - minimum) * linesPerRow;
  if (items.length <= target) return 0;
  let breaks = 0;
  for (let count = 1; count < target; count++) {
    const item = items[items.length - count];
    if (item?.kind === "message" && breaks < limit) {
      const body = item.message.body;
      for (let at = body.indexOf("\n"); at !== -1 && breaks < limit; at = body.indexOf("\n", at + 1)) breaks++;
    }
    if (count >= minimum && count + Math.floor(breaks / linesPerRow) >= target) return items.length - count;
  }
  return items.length - target;
}
