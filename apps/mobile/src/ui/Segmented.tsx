import { useEffect, useState } from "react";
import { Platform, Text as RNText, View, type ViewStyle } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { Count } from "./Count";
import type { FiltersProps } from "./Filters";
import { haptics } from "./haptics";
import { Icon } from "./Icon";
import { Pressable } from "./Pressable";
import { controlRadius } from "./radius";
import { TOUCH } from "./rhythm";
import { rippleOf } from "./ripple";
import { systemText } from "./Text";
import { useFontScale } from "./text-scale";
import { useTheme } from "./theme";
import { CHROME_MAX_SCALE, stackSegmentCounts, weights } from "./type-scale";

export type SegmentedProps = FiltersProps & {
  /**
   * As wide as its box, the segments sharing it evenly (a screen's views, as the tasks' List · Board).
   * `fit`: each as wide as its words first, so long labels stay on one line (a form's choice).
   */
  wide?: boolean | "fit";
  /** A whole screen's views: a 44pt track on iOS and 48dp secondary tabs on Android. */
  size?: "page";
};

/** The track's inset around the segments. */
const PAD = 3;
/** A segment's height inside the track: 34 (40 with the track), a screen's views 38 (44, a finger's target whole). */
const SEGMENT_H = 34;
const PAGE_SEGMENT_H = 38;

const ANDROID = Platform.OS === "android";

/**
 * On iOS the raised selection slides along a tonal track. Android uses an indicator under page tabs
 * and separate buttons for compact choices, both with a native ripple.
 * The corners stay the same as the choice changes, including while a finger is down.
 */
export function Segmented(props: SegmentedProps) {
  return ANDROID && props.size !== "page" ? <ConnectedButtons {...props} /> : <SlidingSegments {...props} />;
}

function SlidingSegments({ items, value, onChange, wide = false, size }: SegmentedProps) {
  const stack = stackSegmentCounts(useFontScale(), items);
  const page = size === "page";
  const segment = ANDROID ? TOUCH : page ? PAGE_SEGMENT_H : SEGMENT_H;
  const inset = ANDROID ? 0 : PAD;
  const height = segment + 2 * inset;
  const radius = controlRadius(height);
  const insetRadius = radius - inset;
  const { colors, shadows } = useTheme();
  const [boxes, setBoxes] = useState<Record<string, SegmentBox>>({});
  const at = boxes[value];
  const selection = ANDROID
    ? { bottom: 0, height: 2, backgroundColor: colors.ink }
    : {
        top: PAD,
        bottom: PAD,
        borderRadius: insetRadius,
        backgroundColor: colors.raised,
        boxShadow: `${shadows.e1}, ${shadows.top}`,
      };
  return (
    <View
      style={{
        flexDirection: "row",
        padding: inset,
        ...(!ANDROID && { borderRadius: radius, backgroundColor: colors.tonal }),
        alignSelf: wide || stack ? "stretch" : "flex-start",
      }}
      accessibilityRole="tablist"
    >
      {ANDROID ? (
        <View
          pointerEvents="none"
          style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: 1, backgroundColor: colors.line }}
        />
      ) : null}
      {at ? <SlidingMark at={at} style={selection} /> : null}
      {items.map((item) => {
        const on = item.key === value;
        const off = item.disabled === true && !on;
        return (
          <Pressable
            key={item.key}
            disabled={off}
            onPress={() => {
              if (!on) haptics.selection();
              onChange(item.key);
            }}
            // UIKit exposes each segment as a selectable button. RN's tab maps to a generic iOS element.
            accessibilityRole={ANDROID ? "tab" : "button"}
            android_ripple={rippleOf(colors.ripple)}
            accessibilityState={{ selected: on, disabled: off }}
            accessibilityLabel={item.accessibilityLabel}
            onLayout={(e) => {
              const { x: left, width: w } = e.nativeEvent.layout;
              setBoxes((b) =>
                b[item.key]?.x === left && b[item.key]?.width === w ? b : { ...b, [item.key]: { x: left, width: w } },
              );
            }}
            style={({ pressed }) => [
              segmentWidth(stack && !wide ? "fit" : wide),
              !ANDROID && pressed && !on ? { opacity: 0.6 } : null,
            ]}
            // The slop gives a segment the 44 a finger needs, past the track's own padding.
            hitSlop={{
              top: Math.max(0, (TOUCH - height) / 2) + inset,
              bottom: Math.max(0, (TOUCH - height) / 2) + inset,
            }}
          >
            <View
              style={[
                {
                  flexGrow: 1,
                  minHeight: segment,
                  paddingHorizontal: items.length > 2 ? 8 : 12,
                  borderRadius: insetRadius,
                  flexDirection: stack ? "column" : "row",
                  paddingVertical: stack ? 4 : 0,
                  alignItems: "center",
                  justifyContent: "center",
                  gap: stack ? 0 : 6,
                },
              ]}
            >
              {on && !at ? (
                <View
                  pointerEvents="none"
                  style={[{ position: "absolute", left: 0, right: 0 }, selection, !ANDROID && { top: 0, bottom: 0 }]}
                />
              ) : null}
              {item.icon ? <Icon name={item.icon} size={13} color={on ? colors.ink : colors.muted} /> : null}
              <RNText
                maxFontSizeMultiplier={CHROME_MAX_SCALE}
                style={[
                  systemText("subhead", off ? weights.regular : weights.semibold),
                  { color: on ? colors.ink : off ? colors.muted : colors.ink2, textAlign: "center", flexShrink: 1 },
                ]}
              >
                {item.label}
              </RNText>
              {item.count !== undefined ? (
                <Count value={item.count} max={item.max} size={15} color={colors.muted} />
              ) : null}
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}

type SegmentBox = { x: number; width: number };

/** The first measured frame has the same size as the selection already inside the pressed segment.
 * Start at that box so there is no frame with a zero-width mark while JS catches up. */
function SlidingMark({ at, style }: { at: SegmentBox; style: ViewStyle }) {
  const { motion, reducedMotion } = useTheme();
  const x = useSharedValue(at.x);
  const width = useSharedValue(at.width);
  useEffect(() => {
    const timing = { duration: motion.base, easing: motion.easeOut };
    x.value = reducedMotion ? at.x : withTiming(at.x, timing);
    width.value = reducedMotion ? at.width : withTiming(at.width, timing);
  }, [at, x, width, reducedMotion, motion]);
  const plate = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }], width: width.value }));
  return <Animated.View pointerEvents="none" style={[{ position: "absolute", left: 0 }, style, plate]} />;
}

/** Fit to the labels first, but keep long translations inside the control and let them wrap. */
function segmentWidth(wide: boolean | "fit") {
  if (wide === true) return { flex: 1, minWidth: 0 };
  return { flexGrow: wide ? 1 : 0, flexShrink: 1, minWidth: 0 };
}

const GROUP = { height: 40, gap: 4, icon: 20, iconGap: 8 } as const;
const GROUP_RADIUS = controlRadius(GROUP.height);
const SLOP = (TOUCH - GROUP.height) / 2;
const GROUP_SLOP = { top: SLOP, bottom: SLOP };
const LABEL_LARGE = {
  ...systemText("subhead", weights.medium),
  textAlign: "center",
  flexShrink: 1,
} as const;

function ConnectedButtons({ items, value, onChange, wide = false }: SegmentedProps) {
  const { colors } = useTheme();
  const stack = stackSegmentCounts(useFontScale(), items);
  return (
    <View
      hitSlop={GROUP_SLOP}
      style={{ flexDirection: "row", gap: GROUP.gap, alignSelf: wide || stack ? "stretch" : "flex-start" }}
      accessibilityRole="tablist"
    >
      {items.map((item) => {
        const on = item.key === value;
        const off = item.disabled === true && !on;
        const ink = on ? colors.bg : off ? colors.muted : colors.ink2;
        return (
          <Pressable
            key={item.key}
            disabled={off}
            onPress={() => onChange(item.key)}
            accessibilityRole="tab"
            accessibilityState={{ selected: on, disabled: off }}
            accessibilityLabel={item.accessibilityLabel}
            hitSlop={GROUP_SLOP}
            android_ripple={rippleOf(colors.ripple, { foreground: true })}
            style={[
              segmentWidth(stack && !wide ? "fit" : wide),
              {
                minHeight: GROUP.height,
                paddingHorizontal: items.length > 2 ? 8 : 16,
                flexDirection: stack ? "column" : "row",
                paddingVertical: stack ? 4 : 0,
                alignItems: "center",
                justifyContent: "center",
                gap: stack ? 0 : GROUP.iconGap,
                borderRadius: GROUP_RADIUS,
                overflow: "hidden",
                backgroundColor: on ? colors.ink : off ? colors.plate : colors.tonal,
              },
            ]}
          >
            {item.icon ? <Icon name={item.icon} size={GROUP.icon} color={ink} /> : null}
            <RNText
              maxFontSizeMultiplier={CHROME_MAX_SCALE}
              style={[LABEL_LARGE, { color: ink }, off ? { fontWeight: weights.regular } : null]}
            >
              {item.label}
            </RNText>
            {item.count !== undefined ? (
              <Count value={item.count} max={item.max} size={14} weight={weights.medium} color={ink} />
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}
