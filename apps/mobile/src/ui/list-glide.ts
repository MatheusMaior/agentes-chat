import { createContext, useMemo } from "react";
import { type NativeScrollEvent, type NativeSyntheticEvent, Platform } from "react-native";
import type Animated from "react-native-reanimated";
import { type AnimatedRef, type SharedValue, useEvent, useSharedValue } from "react-native-reanimated";
import { useListEvents } from "./list-events";

/**
 * Said when a finger let go of the list and it goes on by itself. Android says that a glide begins for the app's own
 * scrolls too (a list that follows a reply being written), so there it is the finger's leaving, whose end always comes.
 * The iPhone says no end for a list that stays where it was let go.
 */
const ANDROID = Platform.OS === "android";
const GOES = ANDROID ? "onScrollEndDrag" : "onMomentumScrollBegin";
const TOLD = ["onScroll", GOES, "onScrollBeginDrag", "onMomentumScrollEnd"];

/** Slower than this (points a second), what the finger lands on is what the person went for. */
const AIMED = 60;

/** The finger that lands ends the glide, and the list may say so before the part under it hears of the finger (ms). */
const JUST = 50;

/** How a list goes on after a finger let go of it, as the UI thread sees it. */
export interface Glide {
  /** Points a second, by the last two places it was seen in. `Infinity` before that. */
  speed: SharedValue<number>;
  /** When it came to rest, or a finger took it (ms). `Infinity` while it goes. */
  over: SharedValue<number>;
}

/** The glide of the list a part stands in. Null outside a list that tells it. */
export const ListGlide = createContext<Glide | null>(null);

/**
 * The list's own glide, for the parts in it that a finger holds (`HoldButton`, a message's own hold), through
 * `ListGlide`. A finger that lands on a list going by only stops it, on either system. Our gestures still get that
 * finger: resting where the list stopped, it held the "Hold to approve" that happened to come under it. A list about to
 * stop is one a person aims at already, so there a hold is a hold. Read on the UI thread, where a gesture begins:
 * JavaScript, busy with the rows that come, hears of a glide late.
 *
 * Only for a list that hears `onMomentumScrollEnd` itself: Android tells of the end to no other.
 */
export function useListGlide(list: AnimatedRef<Animated.ScrollView>): Glide {
  const speed = useSharedValue(0);
  const over = useSharedValue(0);
  const place = useSharedValue(0);
  /** When it was there (ms), 0 before the glide's first place. */
  const at = useSharedValue(0);
  const handler = useEvent<NativeSyntheticEvent<NativeScrollEvent>>((e) => {
    "worklet";
    const now = Date.now();
    if (e.eventName.endsWith(GOES)) {
      // A finger that stops it at once, on a phone slow to draw, lands before it was seen in two places. The speed
      // Android says it was let go at is no answer: a flick of few frames is told as 0, and goes.
      speed.value = Infinity;
      at.value = 0;
      over.value = Infinity;
    } else if (!e.eventName.endsWith("onScroll")) {
      over.value = Math.min(over.value, now);
    } else if (over.value > now) {
      const { y } = e.contentOffset;
      const took = now - at.value;
      // The same place told twice in one frame isn't a list that stopped.
      if (took < 4) return;
      if (at.value > 0) speed.value = (Math.abs(y - place.value) * 1000) / took;
      place.value = y;
      at.value = now;
    }
  }, TOLD);
  useListEvents(list, handler, true);
  return useMemo(() => ({ speed, over }), [speed, over]);
}

/** Whether a finger landing now only stops the list. */
export function isGliding(glide: Glide | null): boolean {
  "worklet";
  return glide !== null && glide.speed.value > AIMED && Date.now() - glide.over.value < JUST;
}
