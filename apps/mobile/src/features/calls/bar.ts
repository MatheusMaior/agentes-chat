import { useIsFocused } from "expo-router";
import { useEffect, useSyncExternalStore } from "react";
import { TOUCH } from "@/ui/rhythm";

/** The height of the call's bar, under the status bar: a finger's. */
export const CALL_BAR = TOUCH;

const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
/** One entry for each that holds it. */
const held = { up: new Set<object>(), off: new Set<object>() };
function hold(what: keyof typeof held) {
  const own = {};
  const tell = () => {
    for (const l of listeners) l();
  };
  held[what].add(own);
  tell();
  return () => {
    held[what].delete(own);
    tell();
  };
}

/** Said by the bar while it is drawn. */
export const holdCallBar = () => hold("up");

/**
 * What takes the whole screen, status bar and all (a computer lying down, slides shown), has no call bar over it. A page
 * opened from it has.
 */
export function useNoCallBar(on: boolean) {
  const whole = useIsFocused() && on;
  useEffect(() => (whole ? hold("off") : undefined), [whole]);
}
const off = () => held.off.size > 0;
export const useCallBarOff = () => useSyncExternalStore(subscribe, off, off);

/** The room the bar takes under the status bar: what lies over the screens' top starts below it. */
const room = () => (held.up.size > 0 ? CALL_BAR : 0);
export const useCallBarRoom = () => useSyncExternalStore(subscribe, room, room);
