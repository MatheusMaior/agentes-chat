import type { ReactNode } from "react";
import { Platform, type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";
import { haptics } from "./haptics";
import { Icon } from "./Icon";
import { Pressable } from "./Pressable";
import { rippleOf } from "./ripple";
import { useTheme } from "./theme";

const ANDROID = Platform.OS === "android";

/**
 * The web's `OptionCard` (`.ac-option`): a raised choice that, chosen, sinks into the page in both themes (the sunken
 * face and an inner shadow, the web's `--chosen-*`) inside an ink edge, with the ink check in its corner. A new choice
 * ticks as the system's pickers do (`haptics.selection`); the one already chosen gives nothing. On Android it is a
 * Material selectable card: its 12 corner (CornerMedium), its 1 dp edge in the separator's tone (an outlined card's, as
 * `Card` draws it: the elevations there have no ring, and a white tile on the light page had no edge), Material's
 * ripple over it in place of the scale, and no tick (Material's cards play none).
 */
export function OptionTile({
  pressed,
  onPress,
  children,
  label,
  style,
}: {
  pressed: boolean;
  onPress: () => void;
  children: ReactNode;
  /** What a screen reader says (the tile's words). */
  label: string;
  style?: StyleProp<ViewStyle>;
}) {
  const { colors, shadows, fieldEdges } = useTheme();
  const face = pressed
    ? {
        backgroundColor: colors.sunken,
        boxShadow: `inset 0px 2px 5px rgba(0, 0, 0, 0.16), inset 0px 1px 1.5px rgba(0, 0, 0, 0.12), inset 0px 0px 0px 1.5px ${colors.ink}`,
      }
    : {
        backgroundColor: colors.raised,
        ...(fieldEdges?.[ANDROID ? "border" : "shadow"] ?? { boxShadow: `${shadows.e1}, ${shadows.top}` }),
      };
  return (
    <Pressable
      onPress={() => {
        if (!pressed && !ANDROID) haptics.selection();
        onPress();
      }}
      accessibilityRole="button"
      accessibilityState={{ selected: pressed }}
      accessibilityLabel={label}
      // Over the content, so the tile's own clip keeps it in its corners.
      android_ripple={rippleOf(colors.ripple, { foreground: true })}
      style={({ pressed: down }) =>
        ANDROID
          ? [styles.tile, styles.material, { borderWidth: 1, borderColor: colors.separator }, face, style]
          : [styles.tile, face, down && !pressed && styles.down, style]
      }
    >
      {children}
      {pressed ? (
        <View style={[styles.check, { backgroundColor: colors.ink }]}>
          <Icon name="check" size={12} color={colors.bg} />
        </View>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  tile: { borderRadius: 14, padding: 12 },
  // Material's card corner (CornerMedium), the ripple clipped to it.
  material: { borderRadius: 12, overflow: "hidden" },
  down: { transform: [{ scale: 0.98 }] },
  check: {
    position: "absolute",
    top: 10,
    right: 10,
    width: 18,
    height: 18,
    borderRadius: 9,
    alignItems: "center",
    justifyContent: "center",
  },
});
