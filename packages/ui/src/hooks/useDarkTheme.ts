import { createContext, useContext, useSyncExternalStore } from "react";
import { PAINT_ATTRS } from "../theme";

const subscribeTheme = (onChange: () => void) => {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: PAINT_ATTRS });
  return () => observer.disconnect();
};

/**
 * A surface drawn dark or light whatever the page's theme (a widget's ground, ADR 0324): what is drawn on it picks its
 * colors for it. Null: the page's theme.
 */
export const DarkSurface = createContext<boolean | null>(null);

/**
 * The page's theme as drawn (`data-theme` on <html>), for drawings that pick colors in script: the chat's charts,
 * widgets and their dither tiles. Inside a `DarkSurface`, that surface's.
 */
export function useDarkTheme(): boolean {
  const surface = useContext(DarkSurface);
  const page = useSyncExternalStore(
    subscribeTheme,
    () => document.documentElement.dataset.theme === "dark",
    () => false,
  );
  return surface ?? page;
}
