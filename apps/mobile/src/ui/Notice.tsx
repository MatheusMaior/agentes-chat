import type { ReactNode } from "react";
import { type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";
import { FadeInDown, FadeOut } from "react-native-reanimated";
import { ACT_LINE } from "./ActLine";
import { BUTTON_SIZES, Button } from "./Button";
import { Icon, type IconName } from "./Icon";
import { LineIcon } from "./LineIcon";
import { withAlpha } from "./palette";
import { Text } from "./Text";
import { useWide } from "./TwoPane";
import { useReducedMotion, useTheme } from "./theme";
import { OnGlass, Rises, useFieldSurface } from "./useFieldSurface";

/**
 * A notice and its way out (an agent with no AI and Connect above the box, a session that failed and Try again), as
 * the web kit's `Notice`: its icon on the words' first line, its corners round all around and concentric with its
 * button's, on the content's edge. On a phone the action goes under the words, as wide as the notice, the primary:
 * the tonal fill vanished into the notice's own. On a wide screen it sits beside them while they fit on one line
 * (`ACT_LINE`), the icon and their first line on the button's middle. A quiet one has no fill, a hairline on the page
 * (a gray box read heavier than its one sentence), a failure stands on its tint. Over a conversation (`floats`) it
 * stands on the message field's glass, where the iPhone has it: the messages pass under it and never through its words.
 */
export function Notice({
  tone = "neutral",
  icon,
  action,
  floats = false,
  style,
  children,
}: {
  tone?: "neutral" | "danger";
  icon: IconName;
  action?: { label: string; onPress: () => void; loading?: boolean };
  /** By the message field, over what scrolls under it. */
  floats?: boolean;
  /** Where it stands: above the box by default. */
  style?: StyleProp<ViewStyle>;
  /** The words, in the small type. */
  children: ReactNode;
}) {
  const { colors } = useTheme();
  const field = useFieldSurface(RADIUS, true);
  const glass = floats && field.glass;
  const Words = glass ? OnGlass : View;
  const reduced = useReducedMotion();
  const beside = useWide() && action !== undefined;
  const danger = tone === "danger";
  const sign = danger ? colors.danger : colors.ink2;
  // Bare words in a view: Android draws none of them.
  const words =
    typeof children === "string" ? (
      <Text variant="small" tone="ink2">
        {children}
      </Text>
    ) : (
      children
    );
  const button = action ? (
    <Button
      variant="primary"
      size="sm"
      wide={!beside}
      // Under the words it may name an account of any length; beside them, words this long never fit.
      wrap={!beside}
      label={action.label}
      loading={action.loading}
      onPress={action.onPress}
    />
  ) : null;
  return (
    <Rises
      glass={glass}
      entering={COMES}
      exiting={reduced ? undefined : FadeOut.duration(160)}
      accessibilityRole={danger ? "alert" : undefined}
      accessibilityLiveRegion="polite"
      style={[
        styles.notice,
        danger
          ? { backgroundColor: withAlpha(colors.danger, 0.09) }
          : { borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line2 },
        glass && styles.onGlass,
        style,
      ]}
    >
      {glass ? field.back : null}
      {beside ? (
        <Words style={styles.row}>
          <View style={styles.atButton}>
            <Icon name={icon} size={15} color={sign} />
          </View>
          <View style={[ACT_LINE.row, styles.line]}>
            <View style={[ACT_LINE.text, styles.atButtonText]}>{words}</View>
            {button}
          </View>
        </Words>
      ) : (
        <Words style={styles.stack}>
          <View style={styles.row}>
            <LineIcon variant="small" name={icon} size={15} color={sign} />
            <View style={styles.words}>{words}</View>
          </View>
          {button}
        </Words>
      )}
    </Rises>
  );
}

const COMES = FadeInDown.duration(220);

/** The notice's room around its button: its corner is the button's and this much more (rounded inside rounded). */
const PAD = 8;
const RADIUS = BUTTON_SIZES.sm.radius + PAD;

const styles = StyleSheet.create({
  notice: {
    marginBottom: 8,
    padding: PAD,
    borderRadius: RADIUS,
  },
  stack: { gap: 8 },
  // The glass has an edge of its own.
  onGlass: { borderWidth: 0 },
  // The words 12 in from the edge, as the web's: the button keeps the notice's 8.
  row: { flexDirection: "row", alignItems: "flex-start", gap: 8, paddingLeft: 4 },
  words: { flex: 1, minWidth: 0 },
  line: { flex: 1, minWidth: 0, rowGap: 8, columnGap: 16 },
  // The small button's height: the first line (20) and the icon sit on its middle.
  atButton: { height: BUTTON_SIZES.sm.height, justifyContent: "center" },
  atButtonText: { paddingTop: (BUTTON_SIZES.sm.height - 20) / 2 },
});
