import { Popover as RPopover } from "radix-ui";
import { Fragment, type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { cx } from "../cx";
import { EDGE_ROOM } from "../floating";
import { Icon } from "../icons/Icon";
import { SearchField } from "./Toolbar";

/** A suggestion under the field. */
export interface SearchSuggestOption {
  /** Its key in the list. */
  value: string;
  /** Its name; the part that matches what was typed may be marked (`<b>`). */
  label: ReactNode;
  /** Before the name, in a face's room (24): a service's mark, an icon. Hidden from screen readers. */
  leading?: ReactNode;
  /** Quiet words at the row's end (its category, its state). */
  side?: ReactNode;
  /** One line under the name (the address a row connects). */
  description?: ReactNode;
  /** Consecutive suggestions with the same group get its heading. */
  group?: string;
  /** Shown, never taken (a service coming soon): say why in `side`. */
  disabled?: boolean;
}

export interface SearchSuggestLabels {
  /** The field's accessible name ("Buscar apps"). */
  search: string;
  /** The list's ("Sugestões"). */
  list: string;
  /** The ×'s ("Limpar busca"). */
  clear: string;
}

export interface SearchSuggestProps {
  value: string;
  onValueChange: (value: string) => void;
  /** What matches what is typed, in order: shown under the field while something is typed and it has the focus. */
  options: readonly SearchSuggestOption[];
  /** A suggestion taken: Enter on it, or a click. The list closes. */
  onPick: (option: SearchSuggestOption) => void;
  /** Enter with no suggestion in focus, or the list's last row: every result for what is typed. The list closes. */
  onSubmit: (query: string) => void;
  /** The last row's words ("Ver os 12 resultados"); without it the list has no such row, Enter still submits. */
  submitLabel?: ReactNode;
  /** Nothing matched ("Nenhum app com “zzz”"): said on top, over what `options` offers instead, if anything. */
  emptyText?: ReactNode;
  /** A group's heading; default: the group as given. */
  groupLabel?: (group: string) => string;
  labels: SearchSuggestLabels;
  placeholder?: string;
  /** `sm`: the 32 field of a dialog's tools or a panel; default 40, a side list's. */
  size?: "md" | "sm";
  /** The suggestions for `value` showing from the start, as if it had just been typed. */
  defaultOpen?: boolean;
  id?: string;
  className?: string;
}

/**
 * A search field that suggests as it is typed (the app store's): a glass list floats under it, at least 360 wide, so
 * nothing below moves; its rows in their groups, a mark in a face's room, the name with what was typed marked, quiet
 * words at the end, and a last row for every result. Combobox semantics with `aria-activedescendant`: the focus stays
 * in the field, Down and Up move through the rows (Up from the first goes back to the field), Enter takes the row in
 * focus or, with none, submits what is typed, Esc closes the list (with it closed, Esc goes on to the dialog), leaving
 * the field closes it too.
 */
export function SearchSuggest({
  value,
  onValueChange,
  options,
  onPick,
  onSubmit,
  submitLabel,
  emptyText,
  groupLabel = (group) => group,
  labels,
  placeholder,
  size = "md",
  defaultOpen = false,
  id,
  className,
}: SearchSuggestProps) {
  const listId = useId();
  const box = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(defaultOpen);
  // -1: no row in focus, the field's own Enter submits.
  const [active, setActive] = useState(-1);
  const typed = value.trim().length > 0;
  const shown = open && typed;
  const rows = submitLabel ? options.length + 1 : options.length;
  const rowId = (i: number) => `${listId}-o${i}`;

  // Typing starts over from the field; the row in focus stays in view.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when what is typed changes
  useEffect(() => setActive(-1), [value]);
  useEffect(() => {
    if (shown && active >= 0) document.getElementById(rowId(active))?.scrollIntoView?.({ block: "nearest" });
  });

  const close = () => {
    setOpen(false);
    setActive(-1);
  };
  const take = (i: number) => {
    const option = options[i];
    if (option?.disabled) return;
    close();
    if (option) onPick(option);
    else onSubmit(value);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (!typed || rows === 0) return;
      e.preventDefault();
      if (!shown) {
        setOpen(true);
        setActive(e.key === "ArrowDown" ? 0 : -1);
        return;
      }
      setActive((a) => (e.key === "ArrowDown" ? Math.min(rows - 1, a + 1) : Math.max(-1, a - 1)));
    } else if (e.key === "Enter") {
      if (!typed) return;
      e.preventDefault();
      if (shown && active >= 0) take(active);
      else {
        close();
        onSubmit(value);
      }
    }
  };

  // A row: a suggestion, or (at `options.length`) the last row, every result.
  const rowAt = (i: number, option: SearchSuggestOption | null) => (
    // biome-ignore lint/a11y/useFocusableInteractive: rows are reached through aria-activedescendant
    // biome-ignore lint/a11y/useKeyWithClickEvents: the field handles the keys
    <div
      key={option?.value ?? "~all"}
      id={rowId(i)}
      role="option"
      aria-selected={i === active}
      aria-disabled={option?.disabled || undefined}
      data-active={i === active || undefined}
      className={cx("ac-tz__option ac-searchsuggest__option", !option && "ac-searchsuggest__all")}
      onPointerMove={() => setActive(i)}
      onClick={() => take(i)}
    >
      <span className="ac-searchsuggest__lead" aria-hidden="true">
        {option ? option.leading : <Icon name="search" size={16} />}
      </span>
      <span className="ac-menu__label ac-searchsuggest__label">
        <span className="ac-searchsuggest__name">{option ? option.label : submitLabel}</span>
        {option?.description && <span className="ac-menu__desc">{option.description}</span>}
      </span>
      {option?.side && <span className="ac-searchsuggest__side">{option.side}</span>}
    </div>
  );
  let index = -1;
  const row = (option: SearchSuggestOption) => {
    index += 1;
    return rowAt(index, option);
  };
  // Runs of consecutive suggestions by group.
  const groups: [string | undefined, SearchSuggestOption[]][] = [];
  for (const o of options) {
    const last = groups[groups.length - 1];
    if (last && last[0] === o.group) last[1].push(o);
    else groups.push([o.group, [o]]);
  }

  return (
    <RPopover.Root open={shown} onOpenChange={(o) => !o && close()}>
      <RPopover.Anchor asChild>
        <span ref={box} className={cx("ac-searchsuggest", className)}>
          <SearchField
            id={id}
            size={size}
            role="combobox"
            aria-label={labels.search}
            aria-expanded={shown}
            aria-controls={shown ? listId : undefined}
            aria-autocomplete="list"
            aria-activedescendant={shown && active >= 0 ? rowId(active) : undefined}
            placeholder={placeholder}
            value={value}
            onChange={(e) => {
              onValueChange(e.target.value);
              setOpen(true);
            }}
            onKeyDown={onKeyDown}
            onBlur={close}
            onClear={() => {
              onValueChange("");
              close();
            }}
            clearLabel={labels.clear}
          />
        </span>
      </RPopover.Anchor>
      <RPopover.Portal>
        <RPopover.Content
          // The popup is the list the field controls, not a dialog (Radix's default role for a popover).
          role="presentation"
          className="ac-menu ac-searchsuggest__menu"
          align="start"
          sideOffset={4}
          collisionPadding={EDGE_ROOM}
          onOpenAutoFocus={(e) => e.preventDefault()}
          onCloseAutoFocus={(e) => e.preventDefault()}
          onPointerDownOutside={(e) => {
            if (e.target instanceof Node && box.current?.contains(e.target)) e.preventDefault();
          }}
          onFocusOutside={(e) => {
            if (e.target instanceof Node && box.current?.contains(e.target)) e.preventDefault();
          }}
          // The focus stays in the field: a press on a row takes it without moving the focus.
          onMouseDown={(e) => e.preventDefault()}
        >
          <div className="ac-tz__list ac-searchsuggest__list" role="listbox" id={listId} aria-label={labels.list}>
            {emptyText && <p className="ac-tz__empty">{emptyText}</p>}
            {groups.map(([group, list], g) =>
              group ? (
                // biome-ignore lint/a11y/useSemanticElements: a listbox group
                <div key={group} role="group" aria-label={groupLabel(group)}>
                  <div className="ac-menu__heading" aria-hidden="true">
                    {groupLabel(group)}
                  </div>
                  {list.map(row)}
                </div>
              ) : (
                // biome-ignore lint/suspicious/noArrayIndexKey: ungrouped runs have nothing else to tell them apart
                <Fragment key={`~${g}`}>{list.map(row)}</Fragment>
              ),
            )}
            {submitLabel && (
              <>
                {options.length > 0 && <div className="ac-menu__separator" role="presentation" />}
                {rowAt(options.length, null)}
              </>
            )}
          </div>
        </RPopover.Content>
      </RPopover.Portal>
    </RPopover.Root>
  );
}
