import { StyleSheet } from "react-native";
import Animated, {
  interpolateColor,
  type SharedValue,
  useAnimatedStyle,
  useDerivedValue,
  withTiming,
} from "react-native-reanimated";
import { Icon } from "./Icon";
import type { SwipeAction } from "./SwipeRow";
import { ACT_AT } from "./swipe";
import { motion, useTheme } from "./theme";

const ICON = 24;
/** The icon sits this far in from the edge the row leaves, where a list row's own start. */
const INSET = 16;
const TAKES_MS = 140;

/**
 * Android: what a swipe uncovers, Material 3's way (SwipeToDismissBox): one action, its 24dp icon 16 in from the edge the
 * row leaves, growing in as the row nears the line. The way is quiet until letting go would do it, then takes the
 * action's own fill, the ink (red where it destroys), so the eye knows with the hand.
 */
export function SwipeBehind({
  action,
  toward,
  x,
  armed,
}: {
  action: SwipeAction;
  toward: 1 | -1;
  x: SharedValue<number>;
  armed: SharedValue<boolean>;
}) {
  const { colors, reducedMotion } = useTheme();
  const fill = action.danger ? colors.danger : colors.ink;
  const taken = useDerivedValue<number>(() =>
    withTiming(armed.get() ? 1 : 0, { duration: TAKES_MS, easing: motion.easeOut }),
  );
  const way = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(taken.get(), [0, 1], [colors.chrome, fill]),
  }));
  const near = useAnimatedStyle(() => {
    const p = Math.max(0, Math.min(1, (x.get() * toward) / ACT_AT));
    return { opacity: p, transform: [{ scale: reducedMotion ? 1 : 0.7 + 0.3 * p }] };
  });
  const before = useAnimatedStyle(() => ({ opacity: 1 - taken.get() }));
  const after = useAnimatedStyle(() => ({ opacity: taken.get() }));
  return (
    <Animated.View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[StyleSheet.absoluteFill, styles.way, toward === 1 ? styles.start : styles.end, way]}
    >
      <Animated.View style={near}>
        <Animated.View style={before}>
          <Icon name={action.icon} filled={action.filled ?? false} size={ICON} color={fill} />
        </Animated.View>
        <Animated.View style={[StyleSheet.absoluteFill, after]}>
          <Icon name={action.icon} filled={action.filled ?? false} size={ICON} color={colors.bg} />
        </Animated.View>
      </Animated.View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  way: { justifyContent: "center", paddingHorizontal: INSET },
  start: { alignItems: "flex-start" },
  end: { alignItems: "flex-end" },
});
