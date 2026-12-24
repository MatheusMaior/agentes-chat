import { type Span, scrollToReveal } from "@agenteschat/client/lib/unread";
import { scrollMotion } from "@agenteschat/ui";
import { fadeOf } from "@/lib/reveal-in";

export type RowSpan = Span & { el: HTMLElement };

/**
 * The sidebar list's conversation rows with an unread or a mention mark: a channel, a DM, a group, a favourite (a muted
 * channel only with its mention count). The inbox and the tools above the conversations are left out.
 */
export const unreadRowsIn = (list: HTMLElement) =>
  Array.from(list.querySelectorAll<HTMLElement>(".sidebar__item")).filter(
    (row) =>
      (row.dataset.unread === "true" || row.querySelector(".sidebar__unread, .sidebar__face-count") !== null) &&
      !row.closest(".sidebar__tools"),
  );

/** Where each row stands on screen. A row a closed section hides has no box, so it is left out. */
export const spansOf = (rows: readonly HTMLElement[]): RowSpan[] =>
  rows.flatMap((el) => {
    const r = el.getBoundingClientRect();
    return r.height > 0 ? [{ el, top: r.top, bottom: r.bottom }] : [];
  });

/** The list's clear part: a row still under an edge's fade is not seen yet, so the hint stays until it is out of it. */
export const viewOf = (list: HTMLElement): Span => {
  const r = list.getBoundingClientRect();
  return { top: r.top + fadeOf(list, "--sidebar-fade-top"), bottom: r.bottom - fadeOf(list, "--sidebar-fade-bottom") };
};

/** Scrolls the list until `row` stands wholly in view, a row's height in from the edge (at once under reduced motion). */
export function revealRow(list: HTMLElement, row: Span) {
  const by = scrollToReveal(row, viewOf(list));
  if (by !== 0) list.scrollBy({ top: by, behavior: scrollMotion() });
}

/**
 * The unread row before (-1) or after (1) the focused row, or the open conversation's when the focus is elsewhere; from
 * the list's start or end when neither is in it.
 */
export function unreadNextTo(list: HTMLElement, step: -1 | 1): HTMLElement | null {
  const rows = spansOf(unreadRowsIn(list)).map((r) => r.el);
  const focused = document.activeElement?.closest<HTMLElement>(".sidebar__item");
  const from =
    (focused && list.contains(focused) ? focused : null) ??
    list.querySelector<HTMLElement>('.sidebar__item[data-status="active"]');
  if (!from) return (step > 0 ? rows[0] : rows.at(-1)) ?? null;
  const after = (r: HTMLElement) => (from.compareDocumentPosition(r) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
  return (step > 0 ? rows.find((r) => r !== from && after(r)) : rows.findLast((r) => r !== from && !after(r))) ?? null;
}
