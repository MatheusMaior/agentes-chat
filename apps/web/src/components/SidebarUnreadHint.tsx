import { unreadOutOfView } from "@agenteschat/client/lib/unread";
import { Button, Icon, OPEN_LAYER } from "@agenteschat/ui";
import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { holdsText, unreadStep } from "@/lib/keys";
import { revealRow, spansOf, unreadNextTo, unreadRowsIn, viewOf } from "@/lib/sidebar-unread";

type Edge = "above" | "below";

/**
 * "Não lidas ↓" in the fade at the list's bottom while an unread conversation is wholly out of view (or still under the fade) below it, and
 * "Não lidas ↑" at its top for one above. A press scrolls the list to the closest one; it opens nothing. No count: the
 * rows carry theirs. Alt+↓ / Alt+↑ open the next or previous unread conversation from anywhere.
 */
export function SidebarUnreadHint({ listRef }: { listRef: RefObject<HTMLElement | null> }) {
  const { t } = useTranslation();
  const [shown, setShown] = useState({ above: false, below: false });
  const topRef = useRef<HTMLButtonElement>(null);
  const bottomRef = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    let rows: HTMLElement[] | null = null;
    let frame = 0;
    const check = () => {
      frame = 0;
      rows ??= unreadRowsIn(list);
      const edges = unreadOutOfView(spansOf(rows), viewOf(list));
      const above = edges.above !== null;
      const below = edges.below !== null;
      setShown((s) => (s.above === above && s.below === below ? s : { above, below }));
      // Out of the list (its mask would fade them too), over its edges: placed from where the list stands.
      const top = `${list.offsetTop}px`;
      const bottom = `${list.offsetTop + list.offsetHeight}px`;
      if (topRef.current && topRef.current.style.top !== top) topRef.current.style.top = top;
      if (bottomRef.current && bottomRef.current.style.top !== bottom) bottomRef.current.style.top = bottom;
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(check);
    };
    check();
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    const watch = () => {
      ro?.disconnect();
      ro?.observe(list);
      for (const block of Array.from(list.children)) ro?.observe(block);
    };
    watch();
    // A row read or written to, a section opened or closed, a row added or gone.
    const mo = new MutationObserver((records) => {
      rows = null;
      if (records.some((r) => r.target === list && r.type === "childList")) watch();
      schedule();
    });
    mo.observe(list, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["data-unread", "data-open", "data-fade-top", "data-fade-bottom"],
    });
    // The edge fades grow and shrink over a transition: looked at again once they settle.
    const onFade = (e: TransitionEvent) => {
      if (e.target === list) schedule();
    };
    list.addEventListener("scroll", schedule, { passive: true });
    list.addEventListener("transitionend", onFade);
    return () => {
      cancelAnimationFrame(frame);
      ro?.disconnect();
      mo.disconnect();
      list.removeEventListener("scroll", schedule);
      list.removeEventListener("transitionend", onFade);
    };
  }, [listRef]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const step = unreadStep(e);
      const list = listRef.current;
      // A field with words in it keeps Alt+↑/↓ (the caret's paragraph moves), a select its list.
      if (!step || !list || e.defaultPrevented || e.target instanceof HTMLSelectElement || holdsText(e.target)) return;
      // Not behind an open dialog or menu.
      if (document.querySelector(OPEN_LAYER)) return;
      const row = unreadNextTo(list, step);
      if (!row) return;
      e.preventDefault();
      const [span] = spansOf([row]);
      if (span) revealRow(list, span);
      row.click();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [listRef]);

  const go = (edge: Edge) => {
    const list = listRef.current;
    if (!list) return;
    const row = unreadOutOfView(spansOf(unreadRowsIn(list)), viewOf(list))[edge];
    if (row) revealRow(list, row);
  };
  const hint = (edge: Edge) => {
    const label = t(edge === "below" ? "shell.unreadHintNext" : "shell.unreadHintPrevious");
    return (
      <Button
        ref={edge === "below" ? bottomRef : topRef}
        variant="bare"
        className="sidebar__hint"
        data-edge={edge}
        // Off, it is hidden (CSS): out of the tab order and unread by screen readers, faded out rather than cut.
        data-on={shown[edge] || undefined}
        aria-label={label}
        aria-keyshortcuts={edge === "below" ? "Alt+ArrowDown" : "Alt+ArrowUp"}
        title={label}
        onClick={() => go(edge)}
      >
        <Icon name={edge === "below" ? "arrowDown" : "arrowUp"} size={14} />
        <span>{t("shell.unreadHint")}</span>
      </Button>
    );
  };
  return (
    <>
      {hint("above")}
      {hint("below")}
    </>
  );
}
