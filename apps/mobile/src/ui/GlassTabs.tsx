import { type ReactNode, useEffect, useRef, useState } from "react";
import { Platform, Text as RNText, StyleSheet, View } from "react-native";
import Animated, {
  LayoutAnimationConfig,
  LinearTransition,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";
import { Count } from "./Count";
import { FADE_OUT, POP_IN } from "./entrances";
import { Glass } from "./Glass";
import { haptics } from "./haptics";
import { Pressable } from "./Pressable";
import { PAGE_X } from "./page";
import { FLOAT, SPACE, TOUCH } from "./rhythm";
import { rippleOf } from "./ripple";
import { SideScroll } from "./SideScroll";
import { systemText } from "./Text";
import { motion, useTheme } from "./theme";
import { CHROME_MAX_SCALE, weights } from "./type-scale";
import { useFieldGlass } from "./useFieldSurface";

const ANDROID = Platform.OS === "android";
/** The plate stands this far inside the capsule, all around. */
const INSET = 3;
const PLATE_H = FLOAT - 2 * INSET;
/** What the plate lacks of a finger's target, above and below it. */
const SLOP = (TOUCH - PLATE_H) / 2;
/** A list window wider than a phone's: the words don't drift apart across it. */
const MOST = 440;
const WORDS = systemText("subhead", weights.medium);
/** The count's figures, a step under the word's. */
const FIGURES = 12;
/** Past this the count says "99+": how many more changes nothing, and the words keep their room. */
const MOST_COUNTED = 99;

/** The plate's edge in front gets there first and the one behind follows: it stretches on its way, and settles whole. */
const LEADS = { duration: 260, dampingRatio: 0.9 } as const;
const FOLLOWS = { duration: 400, dampingRatio: 0.9 } as const;
/** The words make room for a count that comes, and take it back. */
const SHIFTS = LinearTransition.duration(motion.base).easing(motion.easeOut);

export interface GlassTab<K extends string = string> {
  key: K;
  label: string;
  /** How many it holds, after its word; nothing at zero. */
  count?: number;
}

export interface GlassTabsProps<K extends string = string> {
  /** What they choose, for TalkBack ("Which chats to show"): VoiceOver reads nothing of what only holds others. */
  label: string;
  items: readonly GlassTab<K>[];
  value: K;
  onChange: (key: K) => void;
  /** Beside the capsule, at the row's end (the list's view menu, `RowMenu`'s `float`). */
  end?: ReactNode;
}

/**
 * Which part of a list shows, as words over it, a plate sliding under the one in effect. Where the iPhone has Liquid
 * Glass they stand in one capsule of it, as wide as the row, and share its width. Elsewhere they are flat on the page,
 * each as wide as its word, the first one's plate on the list's own edge: with no glass to look through, a capsule was
 * one more white box with a shadow, over a list that floats over nothing. A count stands after its word in a faint round
 * of its own: the words say what is there, and how many is one glance more. Where they don't fit (large text, high
 * counts) they scroll, the one in effect always whole in sight.
 */
export function GlassTabs<K extends string>({ label, items, value, onChange, end }: GlassTabsProps<K>) {
  const { colors, reducedMotion } = useTheme();
  const glass = useFieldGlass();
  const [boxes, setBoxes] = useState<Record<string, TabBox>>({});
  const at = boxes[value];
  return (
    <View style={[styles.row, glass ? styles.beside : null]}>
      <LayoutAnimationConfig skipEntering skipExiting>
        <Bed glass={glass}>
          <SideScroll
            {...(glass ? { fade: null } : {})}
            reveal={at}
            alwaysBounceHorizontal={false}
            style={[styles.strip, glass ? styles.inGlass : null]}
            contentContainerStyle={styles.words}
          >
            <View style={styles.tabs} {...(ANDROID ? { accessibilityRole: "tablist", accessibilityLabel: label } : {})}>
              {at ? <Plate at={at} color={colors.tonal} /> : null}
              {items.map((item) => {
                const on = item.key === value;
                return (
                  // The clip keeps a ripple inside the plate's round ends, the slop reaches a finger's target past it.
                  <Animated.View
                    key={item.key}
                    layout={reducedMotion ? undefined : SHIFTS}
                    hitSlop={VERTICAL_SLOP}
                    style={[styles.clip, glass ? styles.shares : null]}
                    onLayout={(e) => {
                      const { x, width } = e.nativeEvent.layout;
                      setBoxes((b) =>
                        b[item.key]?.x === x && b[item.key]?.width === width ? b : { ...b, [item.key]: { x, width } },
                      );
                    }}
                  >
                    <Pressable
                      onPress={() => {
                        if (on) return;
                        haptics.selection();
                        onChange(item.key);
                      }}
                      accessibilityRole="tab"
                      accessibilityLabel={item.count ? `${item.label}, ${item.count}` : item.label}
                      accessibilityState={{ selected: on }}
                      hitSlop={VERTICAL_SLOP}
                      android_ripple={rippleOf(colors.ripple)}
                      style={({ pressed }) => [
                        styles.tab,
                        glass ? null : styles.onPage,
                        // Until its place is known, the word in effect holds the plate itself.
                        on && !at ? { backgroundColor: colors.tonal } : null,
                        // The glass lights up under a finger by itself.
                        pressed && !on && !ANDROID && !glass ? styles.pressed : null,
                      ]}
                    >
                      <RNText
                        maxFontSizeMultiplier={CHROME_MAX_SCALE}
                        numberOfLines={1}
                        style={[WORDS, { color: on ? colors.ink : colors.muted }]}
                      >
                        {item.label}
                      </RNText>
                      {item.count ? (
                        <Animated.View
                          entering={reducedMotion ? undefined : POP_IN}
                          exiting={reducedMotion ? undefined : FADE_OUT}
                        >
                          <Count
                            value={item.count}
                            inverted
                            inRow
                            size={FIGURES}
                            weight={weights.medium}
                            max={MOST_COUNTED}
                            fill={colors.chip}
                            color={colors.ink2}
                          />
                        </Animated.View>
                      ) : null}
                    </Pressable>
                  </Animated.View>
                );
              })}
            </View>
          </SideScroll>
        </Bed>
      </LayoutAnimationConfig>
      {end}
    </View>
  );
}

/** What the words stand on: the capsule of glass, or the page itself. */
function Bed({ glass, children }: { glass: boolean; children: ReactNode }) {
  return glass ? (
    <Glass liquid style={[styles.bed, styles.capsule]}>
      {children}
    </Glass>
  ) : (
    <View style={styles.bed}>{children}</View>
  );
}

type TabBox = { x: number; width: number };

/** The one plate, under the words: it starts on its word and slides to the next one picked. */
function Plate({ at, color }: { at: TabBox; color: string }) {
  const { reducedMotion } = useTheme();
  const from = useRef(at.x);
  const left = useSharedValue(at.x);
  const right = useSharedValue(at.x + at.width);
  useEffect(() => {
    const onward = at.x > from.current;
    from.current = at.x;
    left.set(reducedMotion ? at.x : withSpring(at.x, onward ? FOLLOWS : LEADS));
    right.set(reducedMotion ? at.x + at.width : withSpring(at.x + at.width, onward ? LEADS : FOLLOWS));
  }, [at, left, right, reducedMotion]);
  const place = useAnimatedStyle(() => ({
    transform: [{ translateX: left.get() }],
    width: Math.max(PLATE_H, right.get() - left.get()),
  }));
  return <Animated.View pointerEvents="none" style={[styles.plate, { backgroundColor: color }, place]} />;
}

const VERTICAL_SLOP = { top: SLOP, bottom: SLOP };

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", paddingHorizontal: PAGE_X },
  beside: { gap: SPACE[2] },
  bed: { flexGrow: 1, flexShrink: 1, flexBasis: 0, maxWidth: MOST, height: FLOAT },
  // Not clipped to its box: the shadow the system draws around its glass is what lifts it.
  capsule: { borderRadius: FLOAT / 2, borderCurve: "continuous", overflow: "visible" },
  // A touch never reaches past its scroll view, so the strip is a finger's target tall, over the capsule's edges.
  strip: { height: TOUCH, marginVertical: (FLOAT - TOUCH) / 2 },
  inGlass: { marginHorizontal: INSET, borderRadius: TOUCH / 2, overflow: "hidden" },
  words: { flexGrow: 1, paddingVertical: SLOP },
  tabs: { flexGrow: 1, flexDirection: "row" },
  clip: { borderRadius: PLATE_H / 2, overflow: "hidden" },
  shares: { flexGrow: 1 },
  tab: {
    minHeight: PLATE_H,
    paddingHorizontal: SPACE[2],
    borderRadius: PLATE_H / 2,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: SPACE[1] + SPACE[1] / 2,
  },
  // On the page its word needs the plate's round ends off it: no capsule's edge is there to do it.
  onPage: { paddingHorizontal: SPACE[2] + SPACE[1] / 2 },
  pressed: { opacity: 0.6 },
  plate: { position: "absolute", left: 0, top: 0, bottom: 0, borderRadius: PLATE_H / 2 },
});
