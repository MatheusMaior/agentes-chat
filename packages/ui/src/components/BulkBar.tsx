import { type ReactNode, useCallback, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { cx } from "../cx";
import { Button } from "./Button";
import { Checkbox } from "./Checkbox";

/**
 * A list's picked rows by id: only ids the list still shows count, so a row gone (closed, deleted, filtered out) never
 * stays picked unseen. `all` is the select-all box's state.
 */
export function useSelection(ids: readonly string[]) {
  const [held, setHeld] = useState<ReadonlySet<string>>(() => new Set());
  const picked = useMemo(() => new Set(ids.filter((id) => held.has(id))), [ids, held]);
  const all: boolean | "indeterminate" =
    picked.size === 0 ? false : picked.size === ids.length ? true : "indeterminate";
  const toggle = useCallback(
    (id: string, on?: boolean) =>
      setHeld((was) => {
        const next = new Set(was);
        if (on ?? !next.has(id)) next.add(id);
        else next.delete(id);
        return next;
      }),
    [],
  );
  const set = useCallback((next: Iterable<string>) => setHeld(new Set(next)), []);
  const clear = useCallback(() => setHeld(new Set()), []);
  const selectAll = useCallback(() => setHeld(new Set(ids)), [ids]);
  return {
    picked,
    count: picked.size,
    all,
    has: (id: string) => picked.has(id),
    toggle,
    set,
    clear,
    selectAll,
    /** The select-all box pressed: every row, or none once all are picked. */
    toggleAll: () => (all === true ? clear() : selectAll()),
  };
}

export interface BulkBarProps {
  /** The bar's name ("Selected threads"). */
  label: string;
  /** "3 selected". */
  count: ReactNode;
  /** The select-all box: its name ("Select all 12") and state; `useSelection`'s `all` and `toggleAll`. */
  selectAll?: { label: string; checked: boolean | "indeterminate"; onToggle: () => void };
  /** Ends the selection ("Clear"). */
  clear: { label: string; onClear: () => void };
  /** Where it floats: a work area's own box (it centres on it); the page's body by default. */
  container?: Element | null;
  className?: string;
  /** The actions on the picked rows (small buttons). */
  children: ReactNode;
}

/**
 * On a bar at the screen's foot: toasts rise over it while it is mounted.
 *
 * The toolbar lives in a portal. Signal it only on mount and unmount so an unrelated message arriving
 * needn't invalidate the whole document through :root:has(). Two bars can overlap during a page change.
 */
const bars = new WeakMap<Document, number>();
export function reserveRoom(bar: HTMLDivElement | null) {
  if (!bar) return;
  const doc = bar.ownerDocument;
  bars.set(doc, (bars.get(doc) ?? 0) + 1);
  doc.documentElement.toggleAttribute("data-bulkbar", true);
  return () => {
    const left = (bars.get(doc) ?? 1) - 1;
    bars.set(doc, left);
    if (!left) doc.documentElement.removeAttribute("data-bulkbar");
  };
}

/**
 * The one bar of a multi-select: the count, select all (with its in-between state), the actions and Clear, floating at
 * the foot of its work area, no separators. While it shows, a list with `.ac-bulkbar-room` gets room under its last row
 * (`--bulkbar-room`), and toasts rise over it.
 */
export function BulkBar({ label, count, selectAll, clear, container, className, children }: BulkBarProps) {
  const bar = (
    <div ref={reserveRoom} className={cx("ac-bulkbar", className)} role="toolbar" aria-label={label}>
      {selectAll && (
        <Checkbox
          className="ac-bulkbar__all"
          checked={selectAll.checked}
          onCheckedChange={selectAll.onToggle}
          aria-label={selectAll.label}
        />
      )}
      <span className="ac-bulkbar__count">{count}</span>
      <span className="ac-bulkbar__acts">{children}</span>
      <Button size="sm" variant="ghost" icon="close" className="ac-bulkbar__clear" onClick={clear.onClear}>
        {clear.label}
      </Button>
    </div>
  );
  if (typeof document === "undefined") return bar;
  return createPortal(bar, container ?? document.body);
}
