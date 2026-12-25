import { useEffect } from "react";
import type Animated from "react-native-reanimated";
import type { AnimatedRef } from "react-native-reanimated";

/** What `useEvent` hands back at run time: the handler an animated component registers on its own view. */
interface ViewEvents {
  workletEventHandler?: {
    registerForEvents(tag: number): void;
    unregisterFromEvents(tag: number): void;
  };
}

/**
 * Puts a handler of the list's own scroll events (`useEvent`) on its view, through its ref: beside the one the screen
 * has on it already, so it follows no prop of the screen's. Not `on`, nothing is listened to.
 */
export function useListEvents(list: AnimatedRef<Animated.ScrollView>, handler: unknown, on: boolean): void {
  useEffect(() => {
    const events = (handler as ViewEvents).workletEventHandler;
    if (!on || !events) return;
    return list.observe((tag) => {
      if (!tag) return;
      events.registerForEvents(tag);
      return () => events.unregisterFromEvents(tag);
    });
  }, [list, handler, on]);
}
