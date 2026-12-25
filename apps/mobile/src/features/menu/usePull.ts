import { useEffect, useMemo } from "react";
import { Platform } from "react-native";
import { type PanGestureConfig, usePanGesture } from "react-native-gesture-handler";
import { type SharedValue, useSharedValue } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { haptics } from "@/ui/haptics";
import { heldTouch } from "@/ui/held-touch";
import type { StartPull } from "@/ui/start-pull";
import { holdFrom } from "@/ui/swipe";
import { closeWaitingRows, useRowWaitingOpen } from "@/ui/swipe-open";
import type { MenuControl } from "./control";
import { ANDROID_EDGE, armedAt, follow, goesThrough, SHELF_START, START, START_OFF } from "./logic";
import { settle } from "./settle";

const ANDROID = Platform.OS === "android";
const SYSTEM = ANDROID ? "android" : "ios";
const FAR = 1e6;
/** A finger on the home has the menu look for news again (`wake`) this long after the last one that did. */
const WAKE_MS = 30_000;

/** The line crossed on the way through, and back over it: a tap going in, a tick changing one's mind. */
const through = ANDROID ? haptics.selection : haptics.light;
const back = haptics.selection;

/**
 * The finger that moves the home: off the menu (`opening`, on Conversas) or back over it (on the menu itself). It takes
 * a move of `START` to its side and leaves a scroll to the list; from there the home is under the finger, point for
 * point, and a finger that catches it on its way takes it from where it is. Everything that moves is read and set on
 * the UI thread; the JS thread hears of the line being crossed (`ARM`), of a touch after a while with none, and of
 * where it settles.
 *
 * On Conversas a row waiting open on its swipe is closed first and the menu stays where it is, as the system's lists do
 * on the next touch; and a finger that held a row, whose menu is over the screen, no longer moves the home. `shelf`: the
 * pull is one of its shelves', at its start (`shelfPull`).
 */
export function usePull(
  menu: MenuControl,
  { opening, enabled, shelf = false }: { opening: boolean; enabled: boolean | SharedValue<boolean>; shelf?: boolean },
) {
  const start = (shelf ? SHELF_START : START)[SYSTEM];
  /** Where the finger came down, and where the home stands less what the gesture counts. */
  const down = useSharedValue(0);
  const from = useSharedValue(0);
  const crossed = useSharedValue(false);
  /** When a finger last had the menu look for news. */
  const woken = useSharedValue(0);
  const rowOpen = useRowWaitingOpen();
  const rowWaits = useSharedValue(false);
  /** The touch is a row's, not the menu's. */
  const refused = useSharedValue(false);
  useEffect(() => {
    rowWaits.set(opening && rowOpen);
  }, [opening, rowOpen, rowWaits]);
  // One config for as long as the menu is the same: a new one sends every setting and callback over again.
  const config = useMemo((): PanGestureConfig => {
    const { x, width, awake, fades, shown, told, wake } = menu;
    return {
      enabled,
      // Offsets are [to the left, to the right]: only a move its own way starts it.
      activeOffsetX: opening ? [-FAR, start] : [-start, FAR],
      failOffsetX: opening ? [-START_OFF, FAR] : [-FAR, START_OFF],
      failOffsetY: [-START_OFF, START_OFF],
      ...(ANDROID && opening ? { hitSlop: { left: -ANDROID_EDGE } } : {}),
      onBegin: (e) => {
        "worklet";
        heldTouch.set(false);
        down.set(e.absoluteX);
        const now = Date.now();
        if (now - woken.get() < WAKE_MS) return;
        woken.set(now);
        scheduleOnRN(wake);
      },
      onActivate: (e) => {
        "worklet";
        const closes = rowWaits.get();
        refused.set(closes || heldTouch.get());
        if (closes) scheduleOnRN(closeWaitingRows);
        if (refused.get()) return;
        crossed.set(false);
        from.set(holdFrom(x.get(), e.absoluteX - down.get(), e.translationX, start));
        if (opening) scheduleOnRN(wake);
      },
      onUpdate: (e) => {
        "worklet";
        if (refused.get()) return;
        const at = from.get() + e.translationX;
        x.set(follow(at, width));
        const next = armedAt(opening ? at : width - at, crossed.get());
        if (next === crossed.get()) return;
        crossed.set(next);
        awake.set(next === opening);
        scheduleOnRN(next ? through : back);
      },
      onDeactivate: (e) => {
        "worklet";
        if (refused.get()) return;
        const at = from.get() + e.translationX;
        const was = crossed.get();
        crossed.set(false);
        const goes = !e.canceled && goesThrough(opening ? at : width - at, opening ? e.velocityX : -e.velocityX, was);
        // A flick goes through without having crossed the line: its tap comes with the release.
        if (goes && !was) scheduleOnRN(through);
        settle({ x, width, awake, fades, shown, told }, goes === opening, e.velocityX);
      },
    };
  }, [menu, opening, enabled, start, down, from, crossed, woken, rowWaits, refused]);
  return usePanGesture(config);
}

/** The pull that opens the menu, for the shelves of the home that stand at their start (`SideScroll`). */
export const shelfPull = (menu: MenuControl): StartPull =>
  function useShelfPull(atStart) {
    return usePull(menu, { opening: true, enabled: atStart, shelf: true });
  };
