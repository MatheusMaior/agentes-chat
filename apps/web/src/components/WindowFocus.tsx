import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { nearerEsc } from "@/hooks/useEscClose";

/**
 * `children` in their place, or (`on`) alone over the whole window with the rest of the app inert under them. Esc
 * leaves, unless a layer open over them (a menu, a dialog) or something inside them took the key first
 * (`preventDefault`). The children are never remounted on the way: they always render into one element of their own,
 * which moves between this spot and <body>, so a zoom, a filter or a picked item stays as it was.
 */
export function WindowFocus({ on, onLeave, children }: { on: boolean; onLeave: () => void; children: ReactNode }) {
  const [host] = useState(() => {
    const el = document.createElement("div");
    el.className = "window-focus";
    return el;
  });
  const spot = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    // Moving an element drops the keyboard focus inside it: it goes back where it was (the button that was pressed).
    const held = document.activeElement;
    (on ? document.body : spot.current)?.append(host);
    host.toggleAttribute("data-on", on);
    if (held instanceof HTMLElement && held !== document.activeElement && host.contains(held))
      held.focus({ preventScroll: true });
    // `fixed` in <body> is the window's whatever the page's boxes do; everything else, #root, goes inert under it.
    const root = on ? document.getElementById("root") : null;
    if (root) root.inert = true;
    return () => {
      if (root) root.inert = false;
    };
  }, [on, host]);
  useLayoutEffect(() => () => host.remove(), [host]);
  const leave = useRef(onLeave);
  leave.current = onLeave;
  useEffect(() => {
    if (!on) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || nearerEsc(e)) return;
      e.preventDefault();
      leave.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [on]);
  return (
    <div ref={spot} className="window-focus__spot">
      {createPortal(children, host)}
    </div>
  );
}
