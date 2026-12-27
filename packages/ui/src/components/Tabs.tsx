import { Tabs as RTabs } from "radix-ui";
import { type CSSProperties, type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { cx } from "../cx";
import { useCentreCurrent } from "../hooks/useCentreCurrent";
import { useScrollEdges } from "../hooks/useScrollEdges";
import { Icon, type IconName } from "../icons/Icon";
import { tabsOver } from "../tabs-over";
import { Menu, MenuItem } from "./Menu";

export interface TabItem<V extends string> {
  value: V;
  label: ReactNode;
  /** Shown after the label in tabular numbers. */
  count?: number;
  /** Its mark in the "More" menu. */
  icon?: IconName;
}

/** A "More" menu at the strip's end (`Tabs`' `more`). */
export interface TabsMore<V extends string> {
  /** The menu's name, and its button's words. */
  label: string;
  /** Tabs that live in the menu. The chosen one of them shows in the strip, after the strip's own. */
  items: TabItem<V>[];
  /** After the button's words, from the tabs the menu holds now (their unsaved changes, say). */
  badge?: (held: V[]) => ReactNode;
}

/**
 * Tabs (Radix: arrow keys between tabs, `tablist`/`tab`/`tabpanel`). `segmented`: the tabs look like the
 * Segmented control (a track, the raised pill slides under the chosen tab), e.g. under the agent's card.
 */
export function Tabs<V extends string>({
  value,
  onValueChange,
  items,
  label,
  variant = "line",
  more,
  children,
}: {
  value: V;
  onValueChange: (value: V) => void;
  items: TabItem<V>[];
  label: string;
  variant?: "line" | "segmented";
  /**
   * A "More" menu at the strip's end. The strip then never slides: the tabs that don't fit its width go into the menu,
   * the last ones first, and the chosen tab always stays in the strip, whole. Without it, a strip too narrow for its
   * tabs slides sideways, fading at the side with more.
   */
  more?: TabsMore<V>;
  children: ReactNode;
}) {
  const seg = variant === "segmented";
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const list = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const extra = more?.items.find((i) => i.value === value);
  const strip = extra ? [...items, extra] : items;
  const [over, setOver] = useState<V[]>([]);
  // A tab going into More leaves the row without resizing anything the fades watch: measured again then.
  useScrollEdges(list, [strip.length, over], "x");
  // The chosen tab in the middle of a strip that slides, clear of its fades, also when a link chose it.
  useCentreCurrent(list, value, '[aria-selected="true"]');
  const inMenu = (v: V) => v !== value && over.includes(v);
  const held = [...strip.filter((i) => inMenu(i.value)), ...(more?.items.filter((i) => i.value !== value) ?? [])];
  const [pill, setPill] = useState<{ x: number; w: number } | null>(null);
  const index = Math.max(
    0,
    strip.findIndex((i) => i.value === value),
  );
  // As in Segmented: measured after every render, and again when the chosen tab resizes (a badge arriving).
  useLayoutEffect(() => {
    if (!seg) return;
    const el = refs.current[index];
    if (!el) return;
    const measure = () =>
      setPill((p) =>
        p && p.x === el.offsetLeft && p.w === el.offsetWidth ? p : { x: el.offsetLeft, w: el.offsetWidth },
      );
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  });
  // With More, which tabs fit, from the widths of all of them: a tab in the menu keeps its place in the strip, out of
  // the row and unseen, so its width is known when it may come back. After every render (a badge changes a width),
  // and when the strip or a tab resizes (the window, the web font arriving).
  const fit = useRef(() => {});
  useLayoutEffect(() => {
    fit.current = () => {
      const el = list.current;
      if (!more || !el) return;
      const s = getComputedStyle(el);
      const room = el.clientWidth - (parseFloat(s.paddingLeft) || 0) - (parseFloat(s.paddingRight) || 0);
      // Not laid out (a test's DOM): every tab stays in the strip.
      if (!(room > 0)) return;
      // The first tab shown after those in the menu gives up its start padding (its label on the content's edge).
      // Every tab but the first is measured with it, as wide as its end padding: measured without, the tab that room
      // lets back in would push it out again, without end.
      const widths = strip.map((_, i) => {
        const tab = refs.current[i];
        if (!tab) return 0;
        const pad = getComputedStyle(tab);
        const lost = i > 0 ? (parseFloat(pad.paddingInlineEnd) || 0) - (parseFloat(pad.paddingInlineStart) || 0) : 0;
        return tab.getBoundingClientRect().width + lost;
      });
      const next = tabsOver(
        widths,
        room,
        parseFloat(s.columnGap) || 0,
        button.current?.getBoundingClientRect().width ?? 0,
        strip.findIndex((i) => i.value === value),
        more.items.length > (extra ? 1 : 0),
      ).flatMap((i) => strip[i]?.value ?? []);
      setOver((now) => (now.length === next.length && now.every((v, i) => v === next[i]) ? now : next));
    };
    fit.current();
  });
  const hasMore = Boolean(more);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the strip's tabs are watched again when they change
  useLayoutEffect(() => {
    const el = list.current;
    if (!hasMore || !el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => fit.current());
    for (const box of [el, ...Array.from(el.children)]) ro.observe(box);
    return () => ro.disconnect();
  }, [hasMore, strip.length]);
  return (
    <RTabs.Root value={value} onValueChange={(v) => onValueChange(v as V)} style={{ display: "contents" }}>
      <RTabs.List ref={list} className={seg ? "ac-seg ac-tabs--seg" : "ac-tabs"} aria-label={label}>
        {seg && pill && (
          <span
            className="ac-seg__pill"
            aria-hidden="true"
            style={{ "--x": `${pill.x}px`, "--w": `${pill.w}px` } as CSSProperties}
          />
        )}
        {strip.map((item, i) => (
          <RTabs.Trigger
            key={item.value}
            ref={(el) => {
              refs.current[i] = el;
            }}
            value={item.value}
            className={seg ? "ac-seg__item" : "ac-tab"}
            data-on={(seg && item.value === value) || undefined}
            data-over={inMenu(item.value) || undefined}
          >
            {item.label}
            {item.count !== undefined && (
              <>
                {" "}
                <span className="ac-tab__count">{item.count}</span>
              </>
            )}
          </RTabs.Trigger>
        ))}
        {more && (
          <Menu
            align="end"
            label={more.label}
            trigger={
              <button
                ref={button}
                type="button"
                className="ac-tab ac-tabs__more"
                data-over={held.length === 0 || undefined}
              >
                {more.label}
                {more.badge?.(held.map((i) => i.value))}
                <Icon name="chevronDown" size={14} />
              </button>
            }
          >
            {held.map((i) => (
              <MenuItem key={i.value} icon={i.icon} hint={i.count} onSelect={() => onValueChange(i.value)}>
                {i.label}
              </MenuItem>
            ))}
          </Menu>
        )}
      </RTabs.List>
      {children}
    </RTabs.Root>
  );
}

/** Its layout is in the stylesheet: an inline `display` would beat the `hidden` Radix puts on an inactive panel. */
export function TabPanel({
  value,
  fill = false,
  children,
}: {
  value: string;
  /** Takes the height its column has left, so what is inside scrolls and the page doesn't (a conversation). */
  fill?: boolean;
  children: ReactNode;
}) {
  return (
    <RTabs.Content value={value} className={cx("ac-tabpanel", fill && "ac-tabpanel--fill")}>
      {children}
    </RTabs.Content>
  );
}
