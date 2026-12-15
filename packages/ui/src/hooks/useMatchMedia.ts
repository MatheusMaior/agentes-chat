import { useEffect, useState } from "react";

/** A touch screen: the main pointer is a finger. */
export const TOUCH = "(pointer: coarse)";

/** A window as narrow as a phone's (the app's layout keeps the same number). */
export const PHONE_QUERY = "(max-width: 640px)";

/** A screen whose main pointer can't rest over anything (a phone, a tablet): no hover, so no tooltip shows. */
export const HOVERLESS = "(hover: none)";

/** Whether `query` (a CSS media query) matches at this moment. */
export const matchesNow = (query: string) =>
  typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(query).matches;

/** Whether `query` (a CSS media query) matches now, kept current as the window changes. */
export function useMatchMedia(query: string | null) {
  const [matches, setMatches] = useState(() => query !== null && matchesNow(query));
  useEffect(() => {
    if (query === null || typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const list = window.matchMedia(query);
    const update = () => setMatches(list.matches);
    update();
    list.addEventListener?.("change", update);
    return () => list.removeEventListener?.("change", update);
  }, [query]);
  return query !== null && matches;
}

/**
 * Where a layer meant beside its trigger opens: under it on a phone, where neither side has the room a menu or a card
 * needs (Radix flips it over the trigger when there is no room under it either).
 */
export function useSideWithRoom<S extends "top" | "bottom" | "left" | "right">(side: S) {
  // Top and bottom menus keep their side on phones. Avoid a viewport listener on every message in a chat.
  const phone = useMatchMedia(side === "left" || side === "right" ? PHONE_QUERY : null);
  return phone ? "bottom" : side;
}
