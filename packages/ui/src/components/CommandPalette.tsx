import { Dialog as RDialog } from "radix-ui";
import { type ReactNode, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { cx } from "../cx";
import { Kbd } from "./Kbd";

export interface PaletteItem {
  key: string;
  /** "Ir para", "Pedir a um agente". Consecutive items share the heading. */
  group: string;
  label: string;
  /** "canal", "agente · PM", "configurações". */
  sub?: string;
  /** A time at the row's end ("12 min"): every row's ends on one edge. */
  trail?: string;
  /** A small leading mark (an avatar, an icon). */
  mark?: ReactNode;
  /** Extra words to match ("settings", the handle). */
  keywords?: string;
  /** Shown only for a typed query (an agent's tabs, a setting's options): the open palette stays short. */
  searchOnly?: boolean;
  /**
   * Whose option it is (an agent's name and handle, on each of its tabs and settings): a query of these words alone
   * finds the subject, not every option of it, so "ada" lists Ada once; one more word ("ada model") finds the option.
   */
  subject?: string;
  onSelect: () => void;
}

const fold = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

// More than two full screens of options, even at the palette's maximum height.
const PAGE = 32;

function indexPalette(items: PaletteItem[]) {
  return items.map((item) => ({
    item,
    hay: fold(`${item.label} ${item.sub ?? ""} ${item.keywords ?? ""}`),
    subject: item.subject ? fold(item.subject) : null,
  }));
}

function matches(index: ReturnType<typeof indexPalette>, words: string[]) {
  return index
    .filter(
      ({ hay, subject }) =>
        words.every((word) => hay.includes(word)) && (!subject || !words.every((word) => subject.includes(word))),
    )
    .map(({ item }) => item);
}

/**
 * Items whose label, sub or keywords contain every word of the query (accents and case ignored), but not an option
 * whose `subject` holds every word of it. With no query, everything but the `searchOnly` ones.
 */
export function filterPalette(items: PaletteItem[], query: string): PaletteItem[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return items.filter((i) => !i.searchOnly);
  return matches(indexPalette(items), words);
}

/**
 * ⌘K: go anywhere or ask an agent. Glass over the app; type to filter,
 * arrows to move, Enter to go, Esc to close. `extra(q)` adds items built from
 * the query ("Pedir à Ada: …"), after the filtered ones.
 */
export function CommandPalette({
  open,
  onOpenChange,
  items,
  extra,
  label,
  placeholder,
  listLabel,
  emptyText,
  closeHint = "esc",
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  items: PaletteItem[];
  extra?: (query: string) => PaletteItem[];
  label: string;
  placeholder: string;
  listLabel: string;
  emptyText: (query: string) => ReactNode;
  closeHint?: string;
}) {
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const [limit, setLimit] = useState(PAGE);
  const listId = useId();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const movedByKey = useRef(false);
  // Cleared while it opens, not in an effect after: one would wipe the letters typed before it ran.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setQ("");
      setActive(0);
      setLimit(PAGE);
    }
  }
  // Opening needs no search index. Once the person types, fold each label just once across keystrokes.
  const searching = open && q.trim().length > 0;
  const indexed = useMemo(() => (searching ? indexPalette(items) : []), [searching, items]);
  const shown = useMemo(() => {
    if (!open) return [];
    const words = fold(q).split(/\s+/).filter(Boolean);
    const matched = words.length === 0 ? items.filter((i) => !i.searchOnly) : matches(indexed, words);
    return [...matched, ...(extra ? extra(q) : [])];
  }, [open, items, indexed, extra, q]);
  const current = Math.min(active, Math.max(0, shown.length - 1));
  const choose = (item: PaletteItem | undefined) => {
    if (!item) return;
    onOpenChange(false);
    item.onSelect();
  };
  const optionId = (i: number) => `${listId}-${i}`;
  // Search and arrow keys always reach the full result set. Only mount the rows the person can
  // see soon, including the active descendant in the same commit when an arrow wraps around.
  const visible = shown.slice(0, limit);
  const hasMarks = useMemo(() => shown.some((item) => Boolean(item.mark)), [shown]);
  const activeId = optionId(current);
  useLayoutEffect(() => {
    if (!movedByKey.current) return;
    movedByKey.current = false;
    document.getElementById(activeId)?.scrollIntoView?.({ block: "nearest" });
  }, [activeId]);
  return (
    <RDialog.Root open={open} onOpenChange={onOpenChange}>
      <RDialog.Portal>
        <RDialog.Overlay className="ac-palette__scrim" />
        <RDialog.Content
          className="ac-palette ac-glass"
          aria-describedby={undefined}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            input.current?.focus();
          }}
        >
          <RDialog.Title className="ac-visually-hidden">{label}</RDialog.Title>
          <div className="ac-palette__q">
            <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true" className="ac-palette__icon">
              <circle cx="8" cy="8" r="5.5" stroke="currentColor" strokeWidth="1.7" />
              <path d="m12.5 12.5 3 3" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
            </svg>
            <input
              ref={input}
              role="combobox"
              aria-label={label}
              aria-expanded={shown.length > 0}
              aria-controls={listId}
              aria-activedescendant={shown.length > 0 ? activeId : undefined}
              aria-autocomplete="list"
              placeholder={placeholder}
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
                setActive(0);
                setLimit(PAGE);
                if (list.current) list.current.scrollTop = 0;
              }}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                  e.preventDefault();
                  if (shown.length < 2) return;
                  const step = e.key === "ArrowDown" ? 1 : -1;
                  const next = (current + step + shown.length) % shown.length;
                  movedByKey.current = true;
                  setActive(next);
                  if (next >= limit) setLimit(next + PAGE);
                } else if (e.key === "Enter") {
                  e.preventDefault();
                  choose(shown[current]);
                }
              }}
            />
            <Kbd>{closeHint}</Kbd>
          </div>
          <div
            className="ac-palette__list"
            role="listbox"
            ref={list}
            data-has-marks={hasMarks || undefined}
            id={listId}
            aria-label={listLabel}
            onScroll={(e) => {
              if (limit >= shown.length) return;
              const el = e.currentTarget;
              if (el.scrollHeight - el.scrollTop <= el.clientHeight * 2) setLimit(limit + PAGE);
            }}
          >
            {shown.length === 0 ? (
              // "Nothing matches" answers a typed query: with none typed, the list just stays empty.
              q.trim() ? (
                <p className="ac-palette__empty">{emptyText(q)}</p>
              ) : null
            ) : (
              visible.map((item, i) => {
                const heading = item.group !== shown[i - 1]?.group;
                return (
                  <div key={item.key} role="presentation">
                    {heading && (
                      <div className="ac-menu__heading" role="presentation">
                        {item.group}
                      </div>
                    )}
                    <div
                      id={optionId(i)}
                      role="option"
                      tabIndex={-1}
                      aria-posinset={i + 1}
                      aria-setsize={shown.length}
                      aria-selected={i === current}
                      data-active={i === current || undefined}
                      className={cx("ac-menu__item", "ac-palette__item")}
                      onPointerMove={() => {
                        if (i !== current) setActive(i);
                      }}
                      onClick={() => choose(item)}
                      onKeyDown={() => {}}
                    >
                      <span className="ac-menu__leading ac-palette__mark">{item.mark}</span>
                      <span className="ac-palette__text">
                        <span className="ac-palette__label">{item.label}</span>
                        {item.sub && <span className="ac-palette__sub">{item.sub}</span>}
                      </span>
                      {i === current && <Kbd className="ac-palette__enter">↵</Kbd>}
                      {item.trail && <span className="ac-palette__trail">{item.trail}</span>}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </RDialog.Content>
      </RDialog.Portal>
    </RDialog.Root>
  );
}
