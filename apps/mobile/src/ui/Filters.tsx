import { type ReactNode, useCallback, useEffect, useRef } from "react";
import { Platform, Text as RNText, ScrollView, type ScrollViewInstance, View } from "react-native";
import { Count } from "./Count";
import { filterSurface } from "./field-surface";
import { FILTER_CHIP as CHIP, revealFilter } from "./filter-layout";
import { haptics } from "./haptics";
import { Icon } from "./Icon";
import type { IconName } from "./icons.data";
import { Pressable } from "./Pressable";
import { useRowSize } from "./RoomyPage";
import { controlRadius } from "./radius";
import { TOOL_H, TOUCH } from "./rhythm";
import { rippleOf } from "./ripple";
import { systemText } from "./Text";
import { useTheme } from "./theme";
import { CHROME_MAX_SCALE, weights } from "./type-scale";

const ANDROID = Platform.OS === "android";
const CHIP_RADIUS = controlRadius(TOOL_H);
const SLOP = (TOUCH - TOOL_H) / 2;
const LABEL_LARGE = systemText("subhead", weights.medium);

export interface FilterItem {
  key: string;
  /** Words, or text of its own sizes inside the label's (Segmented only: Tamanho do texto's growing A's). */
  label: ReactNode;
  count?: number;
  /** Past this the count shows "max+" (Segmented only). */
  max?: number;
  /** A small icon before the label (Segmented only). */
  icon?: IconName;
  /** What a screen reader says where the label doesn't say it in words (Segmented only). */
  accessibilityLabel?: string;
  /** Can't be chosen here; the screen says why beside it (Segmented only). */
  disabled?: boolean;
}

export interface FiltersProps {
  items: FilterItem[];
  value: string;
  onChange: (key: string) => void;
}

/**
 * Horizontal filters over a list; the selected one is ink, and the row follows it when it changes from outside. On
 * Android they are Material's filter chips: outlined, the chosen one in the tonal fill with a check.
 */
export function Filters({ items, value, onChange }: FiltersProps) {
  const { colors, reducedMotion, fieldEdges } = useTheme();
  const { side } = useRowSize();
  const row = useRef<ScrollViewInstance>(null);
  const boxes = useRef(new Map<string, { x: number; width: number }>());
  const offset = useRef(0);
  const viewport = useRef(0);
  const reveal = useCallback(
    (animated: boolean) => {
      const box = boxes.current.get(value);
      if (!box) return;
      const x = revealFilter(box, offset.current, viewport.current, side);
      if (x === null) return;
      offset.current = x;
      row.current?.scrollTo({ x, animated: animated && !reducedMotion });
    },
    [value, reducedMotion, side],
  );
  useEffect(() => reveal(true), [reveal]);
  const measure = (key: string, box: { x: number; width: number }) => {
    boxes.current.set(key, box);
    if (key === value) reveal(false);
  };
  return (
    <ScrollView
      ref={row}
      horizontal
      onLayout={(e) => {
        viewport.current = e.nativeEvent.layout.width;
        reveal(false);
      }}
      onScrollEndDrag={(e) => {
        offset.current = e.nativeEvent.contentOffset.x;
      }}
      onMomentumScrollEnd={(e) => {
        offset.current = e.nativeEvent.contentOffset.x;
      }}
      showsHorizontalScrollIndicator={false}
      // The horizontal list must pass the first tap on a filter through too (LargeTitleScreen).
      keyboardShouldPersistTaps="handled"
      // A ScrollView grows and shrinks by default: in a screen's column beside another one, the chips took half the
      // height, and under a list that fills the rest (the tasks board) they were squeezed and cut at the bottom.
      // A touch never reaches past its scroll view, so the row takes in the pills' whole target above and below
      // (`SLOP`) and gives it back in its margins: it sits and spaces the screen as the 32 pills with 4 under them.
      style={{ flexGrow: 0, flexShrink: 0, marginTop: -SLOP, marginBottom: 4 - SLOP }}
      contentContainerStyle={{ gap: 8, paddingHorizontal: side, paddingVertical: SLOP }}
    >
      {items.map((item) => {
        const on = item.key === value;
        const pick = () => onChange(item.key);
        if (ANDROID) {
          const ink = on ? colors.ink : colors.muted;
          return (
            // The clip carries the chip's corners (a ripple fills its view's box) and the slop, so the touch reaches in.
            <View
              key={item.key}
              hitSlop={{ top: SLOP, bottom: SLOP }}
              onLayout={(e) => measure(item.key, e.nativeEvent.layout)}
              style={{ borderRadius: CHIP_RADIUS, overflow: "hidden" }}
            >
              <Pressable
                onPress={pick}
                accessibilityRole="button"
                accessibilityState={{ selected: on }}
                hitSlop={{ top: SLOP, bottom: SLOP }}
                android_ripple={rippleOf(colors.ripple)}
                style={{
                  minHeight: TOOL_H,
                  paddingHorizontal: (on ? CHIP.checkSide : CHIP.side) - CHIP.outline,
                  borderRadius: CHIP_RADIUS,
                  borderWidth: CHIP.outline,
                  ...filterSurface(colors, fieldEdges, "android", on),
                  flexDirection: "row",
                  alignItems: "center",
                  gap: CHIP.gap,
                }}
              >
                {on ? <Icon name="check" size={CHIP.check} color={colors.ink} /> : null}
                <RNText maxFontSizeMultiplier={CHROME_MAX_SCALE} style={[LABEL_LARGE, { color: ink }]}>
                  {item.label}
                </RNText>
                {item.count !== undefined ? (
                  <Count value={item.count} size={14} weight={weights.medium} color={ink} />
                ) : null}
              </Pressable>
            </View>
          );
        }
        const color = on ? colors.bg : colors.muted;
        return (
          <Pressable
            key={item.key}
            onLayout={(e) => measure(item.key, e.nativeEvent.layout)}
            onPress={() => {
              if (!on) haptics.selection();
              pick();
            }}
            accessibilityRole="button"
            accessibilityState={{ selected: on }}
            // The slop makes the pill's target the 44 a finger needs without spacing the row out.
            hitSlop={{ top: SLOP, bottom: SLOP }}
            style={({ pressed }) => (pressed && !on ? { opacity: 0.6 } : null)}
          >
            <View
              style={{
                minHeight: TOOL_H,
                minWidth: TOUCH,
                justifyContent: "center",
                paddingHorizontal: 14,
                borderRadius: CHIP_RADIUS,
                ...filterSurface(colors, fieldEdges, "ios", on),
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
              }}
            >
              <RNText
                maxFontSizeMultiplier={CHROME_MAX_SCALE}
                style={[systemText("subhead", weights.semibold), { color }]}
              >
                {item.label}
              </RNText>
              {item.count !== undefined ? <Count value={item.count} size={15} color={color} /> : null}
            </View>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}
