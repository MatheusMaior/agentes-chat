import { View } from "react-native";
import { Icon, type IconName } from "./Icon";
import { SPACE } from "./rhythm";
import { type TextVariant, variantStyle } from "./Text";
import { useFontScale } from "./text-scale";
import { CAPS_MIDDLE, CHROME_MAX_SCALE } from "./type-scale";

/**
 * Our icon inside a line of words, as the web's `Icon inline` (an agent's status, ADR 0084 addendum of 2026-12-13):
 * as tall as the letters' size, its middle on the capitals' middle, 4 before the words after it. Both platforms stand
 * a view inside a `Text` on the baseline, so it is lowered from there. Always our own drawing, never the system's
 * symbol: it stands where an emoji stood, in the app's own voice. Only inside a `Text` of `variant`.
 */
export function InlineIcon({
  name,
  variant,
  color,
  cap = CHROME_MAX_SCALE,
}: {
  name: IconName;
  variant: TextVariant;
  color?: string;
  /** The text's own cap on the text size (its `maxFontSizeMultiplier`). */
  cap?: number;
}) {
  const scale = Math.min(useFontScale(), cap);
  const size = Math.round((variantStyle(variant).fontSize ?? 15) * scale);
  const drop = size / 2 - CAPS_MIDDLE * size;
  return (
    <View style={{ width: size + SPACE[1], height: size, transform: [{ translateY: drop }] }}>
      <Icon name={name} size={size} own {...(color ? { color } : {})} />
    </View>
  );
}
