import type { ReactNode } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { BarButton, drawsBarButton } from "./BarButton";
import { BAR_BUTTON, barGlassTint } from "./bar-button";
import { Glass, liquidHere } from "./Glass";
import { Icon, type IconName } from "./Icon";
import { Pressable } from "./Pressable";
import { PressScale } from "./PressScale";
import { TOOL_H, TOUCH } from "./rhythm";
import { useTheme } from "./theme";

const ANDROID = Platform.OS === "android";
/** A bar button's glass on this system (`barGlassTint`), for the small plate's. */
const GLASS_TINT = barGlassTint(Platform.OS, Platform.Version);

export interface IconButtonProps {
  icon: IconName;
  /** Drawn in place of the icon (a maker's logo). */
  mark?: ReactNode;
  onPress: () => void;
  /** For screen readers (always required: the button has no visible text). */
  label: string;
  /**
   * A floating button (over a sheet's content, a picture or the sky): on iOS 26 the system's bar button (`BarButton`:
   * its glass circle and symbol, as `bar`; `small`, that glass and press at the toolbar's 32); before iOS 26 a blurred
   * circle; on Android an opaque one.
   */
  plate?: boolean;
  /**
   * The close or back of a sheet's own bar (`SheetBar`): the system's bar button on iOS (`BarButton`: the glass circle
   * on iOS 26, the symbol alone before it, as a native bar draws its buttons); a plain icon button on Android.
   */
  bar?: boolean;
  /** In a row or a list's heading: the toolbar's 32, its target still a finger's (`TOUCH`). */
  small?: boolean;
  disabled?: boolean;
}

/** The round button's circle: 40, Material 3's icon button container on Android too (32 `small`, its extra small). */
const CIRCLE = 40;
/**
 * Its side: a bar that holds more of them on one side than the other balances with an empty one this wide. On Android
 * the 48 target Material lays every icon button out in, its circle in the middle; on iOS the circle itself.
 */
export const ICON_BUTTON_SIZE = ANDROID ? TOUCH : CIRCLE;

/**
 * A 40-point icon button (32 in a row, `small`): transparent, a floating circle (`plate`) or a sheet bar's button
 * (`bar`). On iOS a plate and a bar's button are the system's own bar button (`BarButton`), drawn by the system: the
 * same 44 glass circle, symbol, tint and press as a native bar's on iOS 26, so a sheet's × or a plate over the sky is
 * the one a native bar shows (a small plate keeps the toolbar's 32 in that glass); before iOS 26 a bar's
 * button is the symbol alone, as a native bar draws it, and a plate the blur circle. Otherwise one press on every
 * system: the kit's scale on iOS. On Android it is Material 3's standard icon button: laid out in its 48 target (no slop
 * for a clipping parent to cut), a 24 glyph (20 `small`) in Material's icon color, the press a ripple circle as wide as
 * the button, and a disabled glyph at 38%.
 */
export function IconButton({
  icon,
  mark,
  onPress,
  label,
  plate = false,
  bar = false,
  small = false,
  disabled = false,
}: IconButtonProps) {
  const { colors, scheme } = useTheme();
  const side = small ? TOOL_H : CIRCLE;
  if (ANDROID) {
    // Material's icon color (OnSurfaceVariant), the theme's nearest: `muted` in light, `ink2` in dark.
    const glyph = mark ?? (
      <Icon name={icon} size={small ? 20 : 24} color={scheme === "dark" ? colors.ink2 : colors.muted} />
    );
    const content = disabled ? <View style={styles.off}>{glyph}</View> : glyph;
    return (
      <PressScale
        onPress={onPress}
        disabled={disabled}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ disabled }}
        ripple={{ borderless: true, radius: side / 2 }}
        style={styles.target}
        contentStyle={styles.middle}
      >
        {plate ? (
          <Glass
            liquid
            interactive={false}
            style={[styles.middle, { width: side, height: side, borderRadius: side / 2 }]}
          >
            {content}
          </Glass>
        ) : (
          content
        )}
      </PressScale>
    );
  }
  // The system's bar button: a sheet bar's always, a plate where the system draws its glass (iOS 26).
  if ((bar || (plate && liquidHere)) && !small && !mark && drawsBarButton(icon)) {
    return <BarButton icon={icon} label={label} onPress={onPress} disabled={disabled} />;
  }
  const glyph = small ? 18 : 20;
  // A small plate on iOS 26 (a card's tool over a picture, in the toolbar's 32): the bar buttons' glass (tinted as
  // theirs), whose own answer is the press's only one, and their ink and weight on the kit's small glyph; its target
  // still a finger's.
  if (plate && small && liquidHere) {
    return (
      <Pressable
        onPress={onPress}
        disabled={disabled}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ disabled }}
        hitSlop={(TOUCH - TOOL_H) / 2}
        style={[styles.small, disabled ? styles.dim : null]}
      >
        <Glass liquid tint={GLASS_TINT} style={styles.smallGlass}>
          {mark ?? <Icon name={icon} size={glyph} color={colors.ink} weight={BAR_BUTTON.symbol.weight} />}
        </Glass>
      </Pressable>
    );
  }
  return (
    <PressScale
      to={0.9}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={small ? (TOUCH - TOOL_H) / 2 : 4}
      style={{ width: side, height: side, borderRadius: side / 2 }}
    >
      {plate ? (
        <Glass
          liquid
          interactive={false}
          intensity={40}
          style={{ flexGrow: 1, borderRadius: side / 2, alignItems: "center", justifyContent: "center" }}
        >
          {mark ?? <Icon name={icon} size={glyph} color={colors.ink2} />}
        </Glass>
      ) : (
        <View style={{ flexGrow: 1, alignItems: "center", justifyContent: "center" }}>
          {mark ?? <Icon name={icon} size={glyph} color={colors.ink2} />}
        </View>
      )}
    </PressScale>
  );
}

const styles = StyleSheet.create({
  target: { width: TOUCH, height: TOUCH },
  middle: { alignItems: "center", justifyContent: "center" },
  small: { width: TOOL_H, height: TOOL_H },
  smallGlass: { flexGrow: 1, borderRadius: TOOL_H / 2, alignItems: "center", justifyContent: "center" },
  // Disabled: faded, as the system fades a disabled bar button.
  dim: { opacity: 0.35 },
  // Material's disabled icon (DisabledOpacity 0.38).
  off: { opacity: 0.38 },
});
