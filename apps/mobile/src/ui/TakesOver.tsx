import { type ReactNode, useEffect, useState } from "react";
import { StyleSheet } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { LivePause } from "@/agent/live";
import { closeWaitingRows } from "./swipe-open";
import { motion, useTheme } from "./theme";

/** How much of it shows on its first frame. */
const FROM = 0.4;

/**
 * What comes in where something else just stood (a row's new words, the list as another choice of it), under a key of
 * its own: read from its first frame, so the place is never empty between the two. It is a value we drive and not an
 * `entering`, which hides its view until it starts to run, a frame after what stood there is gone.
 */
export function TakesOver({ children }: { children: ReactNode }) {
  const { reducedMotion } = useTheme();
  const [from] = useState(reducedMotion ? 1 : FROM);
  const shown = useSharedValue(from);
  useEffect(() => {
    if (from < 1) shown.set(withTiming(1, { duration: motion.base, easing: motion.easeOut }));
  }, [shown, from]);
  const look = useAnimatedStyle(() => ({ opacity: shown.get() }));
  return <Animated.View style={look}>{children}</Animated.View>;
}

/**
 * What gives its place to something else and takes it back (a whole list, while a part of it stands there): kept as it
 * is meanwhile, off the screen and out of reach, so it is there again at once however long it is. Mounted again, two
 * dozen rows held the main thread for as long as what the finger pressed was moving. It comes back as `TakesOver`
 * comes in, its opacity waiting there from the moment it left.
 */
export function StepsAside({ aside, children }: { aside: boolean; children: ReactNode }) {
  const { reducedMotion } = useTheme();
  const shown = useSharedValue(1);
  useEffect(() => {
    if (aside) {
      closeWaitingRows();
      if (!reducedMotion) shown.set(FROM);
    } else shown.set(withTiming(1, { duration: motion.base, easing: motion.easeOut }));
  }, [aside, reducedMotion, shown]);
  const look = useAnimatedStyle(() => ({ opacity: shown.get() }));
  return (
    <Animated.View
      collapsable={false}
      pointerEvents={aside ? "none" : "auto"}
      accessibilityElementsHidden={aside}
      importantForAccessibility={aside ? "no-hide-descendants" : "auto"}
      style={[aside ? styles.aside : null, look]}
    >
      <LivePause paused={aside}>{children}</LivePause>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  // As wide as it was, so nothing in it is laid out again. Not `display: "none"`: the iPhone takes those views away.
  aside: { position: "absolute", top: 0, left: 0, right: 0, transform: [{ translateX: 10_000 }] },
});
