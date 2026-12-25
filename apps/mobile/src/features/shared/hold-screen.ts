import { usePreventRemove } from "expo-router";
import { useCallback, useEffect, useLayoutEffect, useRef } from "react";

/**
 * What a screen held does as it would go: it asks, or nothing. `repeat` lets it go. `away`: more than a step back takes
 * it (a notification or a link that moves the app).
 */
export type OnLeave = (leaving: { repeat: () => void; away?: boolean }) => void;

/** Every screen held now, the one in front last. */
let held: OnLeave[] = [];
const letGoOf = (ask: OnLeave) => {
  held = held.filter((other) => other !== ask);
};

/** Whether anything on this phone would be lost, or asked about, were its screens to go now. */
export const somethingHeld = () => held.length > 0;

/** Runs `go` once each screen held let go, asked in turn, the one in front first: one that stays drops it. */
export function leaveHeldScreens(go: () => void) {
  const ask = held.at(-1);
  if (!ask) return go();
  ask({
    away: true,
    repeat: () => {
      letGoOf(ask);
      leaveHeldScreens(go);
    },
  });
}

/**
 * While `on`, this screen doesn't go: back, the edge's swipe or a link that takes it off the stack call `onLeave`
 * instead, and so does whatever is about to put another workspace on screen (`leaveHeldScreens`).
 */
export function useHoldScreen(on: boolean, onLeave: OnLeave) {
  const letGo = usePreventRemove(on, onLeave);
  const latest = useRef(onLeave);
  useLayoutEffect(() => {
    latest.current = onLeave;
  });
  useLayoutEffect(() => {
    if (!on) return;
    const ask: OnLeave = ({ repeat, away }) =>
      latest.current({
        away,
        repeat: () => {
          letGo();
          repeat();
        },
      });
    held.push(ask);
    return () => letGoOf(ask);
  }, [on, letGo]);
}

/**
 * While `busy` (it sends, it saves), this screen doesn't go, and has nothing to ask: back does nothing, and what would
 * take it away waits (the last one, of several). The function returned is called once it went through, with the
 * screen's own way back if it leaves then: what waits goes in its place. When it isn't called (it failed), the screen
 * stays with what wasn't sent, and nothing opens later.
 */
export function useHoldWhileBusy(busy: boolean) {
  const through = useRef(false);
  const waiting = useRef<(() => void) | null>(null);
  useHoldScreen(busy, ({ repeat, away }) => {
    if (through.current) repeat();
    else if (away) waiting.current = repeat;
  });
  useEffect(() => {
    if (busy) return;
    through.current = false;
    waiting.current = null;
  }, [busy]);
  return useCallback((back?: () => void) => {
    // Called before the screen has seen it end: still held.
    through.current = true;
    (waiting.current ?? back)?.();
  }, []);
}
