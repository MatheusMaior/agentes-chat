import { useState } from "react";
import { StyleSheet, View } from "react-native";
import Animated, {
  type DerivedValue,
  type SharedValue,
  useAnimatedReaction,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import { Icon } from "./Icon";
import { Pressable } from "./Pressable";
import type { SwipeAction } from "./SwipeRow";
import { KEY_W, keyEnd, keyShown, keysWidth, LEAD_END, leadWidth, PLATE, WORD_FROM } from "./swipe";
import { Text } from "./Text";
import { motion, useTheme } from "./theme";

const ICON = 20;
/** The outermost plate taking the whole way, or giving it back. */
const TAKES_MS = 180;
const SMALL = 0.6;

interface KeyProps {
  action: SwipeAction;
  /** From the edge, 0 the outermost. */
  place: number;
  /** 1: the row moved right and the keys stand at its start; -1: it moved left and they stand at its end. */
  toward: 1 | -1;
  x: SharedValue<number>;
  /** How much the outermost has the whole way to itself, 0 to 1. */
  taken: DerivedValue<number>;
  word: boolean;
  onPress: () => void;
}

/**
 * The iPhone's keys under a swiped row, each a round plate with its word under it, coming in as the row uncovers it: the
 * outermost in the ink (red where it destroys), the one a full swipe does, the others quiet. No color fills the row's
 * way: what stands there is what may be pressed. They are made when a finger moves the row, never with the list.
 */
export function SwipeKeys({
  actions,
  full,
  toward,
  x,
  armed,
  row,
  open,
  onKey,
}: {
  /** From the row to the edge: the last is the outermost. */
  actions: readonly SwipeAction[];
  /** A full swipe does the outermost; off, it is a quiet key like the others. */
  full: boolean;
  toward: 1 | -1;
  x: SharedValue<number>;
  armed: SharedValue<boolean>;
  /** The row's width, said here once they are laid out. */
  row: SharedValue<number>;
  open: boolean;
  onKey: (action: SwipeAction) => void;
}) {
  // What they say, and do, stays as the finger found it while the row closes over them.
  const [{ keys, leads }] = useState({ keys: actions, leads: full });
  const [word, setWord] = useState(false);
  const taken = useDerivedValue<number>(() =>
    withTiming(armed.get() ? 1 : 0, { duration: TAKES_MS, easing: motion.easeOut }),
  );
  return (
    <View
      style={StyleSheet.absoluteFill}
      aria-hidden={!open}
      onLayout={(e) => {
        const { width, height } = e.nativeEvent.layout;
        row.set(width);
        setWord(height >= WORD_FROM);
      }}
    >
      {keys.map((action, i) => {
        const place = keys.length - 1 - i;
        const key = { action, place, toward, x, taken, word, onPress: () => onKey(action) };
        return place === 0 && leads ? (
          <LeadKey key={action.icon} {...key} armed={armed} open={keysWidth(keys.length)} />
        ) : (
          <QuietKey key={action.icon} {...key} />
        );
      })}
    </View>
  );
}

function QuietKey({ action, place, toward, x, taken, word, onPress }: KeyProps) {
  const { colors, reducedMotion } = useTheme();
  const comes = useAnimatedStyle(() => {
    const shown = keyShown(x.get() * toward, place);
    return {
      opacity: shown * (1 - taken.get()),
      transform: [{ scale: reducedMotion ? 1 : SMALL + (1 - SMALL) * shown }],
    };
  });
  return (
    <Animated.View style={[styles.key, sideOf(toward, keyEnd(place)), { width: KEY_W }, comes]}>
      <Pressable
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={action.label}
        style={({ pressed }) => [styles.press, pressed ? styles.pressed : null]}
      >
        <View style={[styles.plate, { width: PLATE.width, backgroundColor: colors.tonal }]}>
          <Icon
            name={action.icon}
            filled={action.filled ?? false}
            size={ICON}
            color={action.danger ? colors.danger : colors.ink}
          />
        </View>
        {word ? <Word>{action.word ?? action.label}</Word> : null}
      </Pressable>
    </Animated.View>
  );
}

function LeadKey({
  action,
  place,
  toward,
  x,
  taken,
  word,
  onPress,
  armed,
  open,
}: KeyProps & { armed: SharedValue<boolean>; open: number }) {
  const { colors, reducedMotion } = useTheme();
  const comes = useAnimatedStyle(() => {
    const moved = x.get() * toward;
    const shown = keyShown(moved, place);
    return {
      width: leadWidth(moved, open, taken.get()),
      opacity: shown,
      transform: [{ scale: reducedMotion ? 1 : SMALL + (1 - SMALL) * shown }],
    };
  });
  // Its icon stands up as the plate takes the way: from here letting go is enough.
  const stands = useSharedValue(1);
  useAnimatedReaction(
    () => armed.get(),
    (now, before) => {
      if (!now || before !== false || reducedMotion) return;
      stands.set(withSequence(withTiming(1.25, { duration: 90 }), withTiming(1, { duration: 130 })));
    },
    [reducedMotion],
  );
  const icon = useAnimatedStyle(() => ({ transform: [{ scale: stands.get() }] }));
  return (
    <Animated.View style={[styles.key, sideOf(toward, LEAD_END), comes]}>
      <Pressable
        onPress={onPress}
        hitSlop={toward === 1 ? LEAD_SLOP_START : LEAD_SLOP}
        accessibilityRole="button"
        accessibilityLabel={action.label}
        style={({ pressed }) => [styles.press, pressed ? styles.pressed : null]}
      >
        <View style={[styles.plate, styles.whole, { backgroundColor: action.danger ? colors.danger : colors.ink }]}>
          <Animated.View style={icon}>
            <Icon name={action.icon} filled={action.filled ?? false} size={ICON} color={colors.bg} />
          </Animated.View>
        </View>
        {word ? <Word>{action.word ?? action.label}</Word> : null}
      </Pressable>
    </Animated.View>
  );
}

/** A key's word, centred under its plate and wider than it where it has to be: one size, whatever the word. */
function Word({ children }: { children: string }) {
  return (
    <Text variant="caption" numberOfLines={1} maxFontSizeMultiplier={1} style={styles.word}>
      {children}
    </Text>
  );
}

const sideOf = (toward: 1 | -1, end: number) => (toward === 1 ? { left: end } : { right: end });

/** A finger's room around the outermost plate: to the edge, and to the next key's. */
const LEAD_SLOP = { left: (KEY_W - PLATE.width) / 2, right: LEAD_END };
const LEAD_SLOP_START = { left: LEAD_SLOP.right, right: LEAD_SLOP.left };
const styles = StyleSheet.create({
  key: { position: "absolute", top: 0, bottom: 0 },
  press: { flex: 1, alignItems: "center", justifyContent: "center", gap: 4 },
  pressed: { opacity: 0.6 },
  plate: { height: PLATE.height, borderRadius: PLATE.radius, alignItems: "center", justifyContent: "center" },
  whole: { alignSelf: "stretch" },
  word: { width: KEY_W - 4, textAlign: "center" },
});
