import { useCallback, useRef } from "react";

/** Longer than any opening, so a layer placed a frame late still learns where its trigger is. */
const OPENING_MS = 400;

/**
 * A layer that opens from its trigger learns where the trigger is once Radix has placed it (Radix holds every animation
 * until then): before its first frame, and again on each frame while it opens, so one that flips, moves or fills in as
 * it opens still opens from it. `trigger` goes on the trigger, `content` on the layer.
 *
 * - `cover` (Menu `head`): the layer moves (`--head-x`, `--head-y`) so its head row, the trigger's own look, lies
 *   exactly on the trigger: its start edge on the trigger's, its top on the trigger's top, or its foot on the trigger's
 *   foot when it opens up and the head is its last row. With `card` (Menu `onCard`) the trigger is a row of a card,
 *   its parent: the layer is as wide as the card (`--head-card-width`) and opens from the card's box.
 * - `grow` (the kit's `ac-grow`): where its opening starts, the trigger's box moved into its own by the least it takes
 *   (on the trigger when it covers it, else on its edge nearest the trigger), as insets of its box (`--grow-top`,
 *   `--grow-right`, `--grow-bottom`, `--grow-left`), with the trigger's corner (`--grow-round`). Without them it only
 *   fades in. Its rows (the head's aside, a group's opened up) are counted from the trigger's side (`--row` on each,
 *   marked `data-grow-row`), so they come in one after another as the layer reaches them; one that arrives while it
 *   opens takes the next count.
 */
export function useOpenFrom<T extends HTMLElement = HTMLElement>({
  grow,
  cover,
  card,
}: {
  grow?: boolean;
  cover?: boolean;
  card?: boolean;
}) {
  const trigger = useRef<T | null>(null);
  const stop = useRef(() => {});
  const content = useCallback(
    (el: HTMLElement | null) => {
      stop.current();
      stop.current = () => {};
      if (!el || !(grow || cover)) return;
      let frame = 0;
      let until = 0;
      let rows = 0;
      const set = (name: string, px: number) => {
        const value = `${Math.round(px * 100) / 100}px`;
        if (el.style.getPropertyValue(name) !== value) el.style.setProperty(name, value);
      };
      const place = (now: number) => {
        until ||= now + OPENING_MS;
        frame = now < until ? requestAnimationFrame(place) : 0;
        // Radix places the layer on its wrapper and holds its animation (`none`) until then.
        const from = trigger.current;
        const box = el.parentElement;
        if (!from || !box || el.style.animationName === "none" || el.style.animation === "none") return;
        const t = from.getBoundingClientRect();
        const b = box.getBoundingClientRect();
        // The card the trigger is a row of: the layer takes its width, and opens from it.
        const holder = card ? from.parentElement : null;
        const k = holder?.getBoundingClientRect();
        // A card can still be hidden on the first measurement. Keep the menu's natural width until it has a box.
        if (k?.width) set("--head-card-width", k.width);
        let dx = 0;
        let dy = 0;
        const head = cover ? el.querySelector<HTMLElement>(":scope > [data-menu-head]") : null;
        if (head) {
          // The head where it is with the layer at its place: its own move counts in both rects, so it cancels.
          const c = el.getBoundingClientRect();
          const h = head.getBoundingClientRect();
          const left = b.left + h.left - c.left;
          const top = b.top + h.top - c.top;
          const align = el.dataset.align;
          dx =
            align === "end"
              ? t.right - (left + h.width)
              : align === "center"
                ? t.left + t.width / 2 - (left + h.width / 2)
                : t.left - left;
          dy = el.dataset.side === "top" ? t.bottom - (top + h.height) : t.top - top;
          set("--head-x", dx);
          set("--head-y", dy);
        }
        if (!grow) return;
        // Its rows from the trigger's side: from the top going down, from the foot going up.
        if (now < until) {
          const list = el.querySelector(":scope > [data-menu-body]") ?? el;
          const fresh = [...list.children].flatMap((c) => (c.getAttribute("role") === "group" ? [...c.children] : [c]));
          if (el.dataset.side === "top") fresh.reverse();
          for (const row of fresh) {
            if (!(row instanceof HTMLElement) || row.hasAttribute("data-grow-row")) continue;
            row.style.setProperty("--row", String(rows++));
            row.setAttribute("data-grow-row", "");
          }
        }
        const clamp = (v: number, most: number) => Math.min(Math.max(v, 0), Math.max(most, 0));
        const o = k?.width ? k : t;
        const x = clamp(o.left - b.left - dx, b.width - o.width);
        const y = clamp(o.top - b.top - dy, b.height - o.height);
        const corner = getComputedStyle(holder ?? from).borderTopLeftRadius;
        set("--grow-top", y);
        set("--grow-right", b.width - x - o.width);
        set("--grow-bottom", b.height - y - o.height);
        set("--grow-left", x);
        set(
          "--grow-round",
          corner.endsWith("%")
            ? (Number.parseFloat(corner) / 100) * Math.min(o.width, o.height)
            : Number.parseFloat(corner) || 0,
        );
      };
      frame = requestAnimationFrame(place);
      // The window can change size after the opening. Radix follows the trigger, but the card's width is ours.
      const resize =
        cover && typeof ResizeObserver !== "undefined"
          ? new ResizeObserver(() => {
              if (!frame) frame = requestAnimationFrame(place);
            })
          : null;
      resize?.observe(el);
      if (trigger.current) resize?.observe(trigger.current);
      if (card && trigger.current?.parentElement) resize?.observe(trigger.current.parentElement);
      stop.current = () => {
        cancelAnimationFrame(frame);
        resize?.disconnect();
      };
    },
    [grow, cover, card],
  );
  return { trigger, content };
}
