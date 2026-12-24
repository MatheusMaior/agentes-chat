import { useCallback, useEffect, useRef, useState } from "react";
import { flipToFit, pullToFit } from "../floating";

type Side = "top" | "bottom";

/**
 * A floating layer that shows whole when the window holds it: one taller than the room on its side opens on the other
 * side of its trigger when that holds it (`flipToFit`), else moves over what it opens from by what it lacks
 * (`pullToFit`) and scrolls only past the window's own height. `room` names the Radix variable with that room
 * (`--radix-popover-content-available-height`); `scroller`, what scrolls inside it when not the layer itself (a select's
 * viewport); `flip: false` for one placed by another box than its trigger. `ref` goes on the content, `side` (once it
 * flips) over its own and `pull` comes off its `sideOffset`. A resize of the window places it again from scratch.
 */
export function usePullToFit(room: string, { scroller, flip = true }: { scroller?: string; flip?: boolean } = {}) {
  const [pull, setPull] = useState(0);
  const [side, setSide] = useState<Side | undefined>(undefined);
  const pulled = useRef({ now: 0, base: 0, flipped: false });
  const watch = useRef<ResizeObserver | null>(null);
  const ref = useCallback(
    (el: HTMLElement | null) => {
      watch.current?.disconnect();
      watch.current = null;
      if (!el) {
        pulled.current = { now: 0, base: 0, flipped: false };
        setPull(0);
        setSide(undefined);
        return;
      }
      if (typeof ResizeObserver === "undefined") return;
      const check = () => {
        const now = Number.parseFloat(getComputedStyle(el).getPropertyValue(room));
        if (!pulled.current.now) pulled.current.base = now;
        const box = (scroller && el.querySelector<HTMLElement>(scroller)) || el;
        // Measured without its scrollbar: the narrower rows wrap a line more than the layer shows once it fits.
        const was = box.style.overflowY;
        box.style.overflowY = "hidden";
        const fit = {
          scroll: box.scrollHeight,
          client: box.clientHeight,
          height: el.offsetHeight,
          room: now,
          base: pulled.current.base,
          window: window.innerHeight,
        };
        box.style.overflowY = was;
        // Once, before any pull: the room there is measured from the trigger's place with the layer's own gap.
        if (flip && !pulled.current.now && !pulled.current.flipped && el.id) {
          const trigger = [...document.querySelectorAll("[aria-controls]")].find(
            (t) => t.getAttribute("aria-controls") === el.id,
          );
          const other =
            trigger &&
            flipToFit(fit, el.getAttribute("data-side"), trigger.getBoundingClientRect(), window.innerHeight);
          if (other) {
            pulled.current.flipped = true;
            setSide(other);
            return;
          }
        }
        // A search narrowed the list to what fits under its trigger: back there, never a small layer left over it.
        if (pulled.current.now && fit.scroll <= fit.client && fit.height <= pulled.current.base) {
          pulled.current.now = 0;
          setPull(0);
          return;
        }
        const want = pullToFit(fit);
        if (want > pulled.current.now) {
          pulled.current.now = want;
          setPull(want);
        }
      };
      watch.current = new ResizeObserver(check);
      // Its rows too: words loading into a layer already at its cap grow what overflows, not the layer.
      for (const box of [el, ...el.querySelectorAll(":scope > *, :scope > * > *")]) watch.current.observe(box);
    },
    [room, scroller, flip],
  );
  useEffect(() => {
    if (!pull && !side) return;
    const again = () => {
      pulled.current = { now: 0, base: 0, flipped: false };
      setPull(0);
      setSide(undefined);
    };
    window.addEventListener("resize", again);
    return () => window.removeEventListener("resize", again);
  }, [pull, side]);
  return { ref, pull, side };
}
