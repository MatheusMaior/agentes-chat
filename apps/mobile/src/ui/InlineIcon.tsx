import { useWindowDimensions, View } from "react-native";
import { Icon, type IconName } from "./Icon";
import { SPACE } from "./rhythm";
import { type TextVariant, variantStyle } from "./Text";
import { useFontScale, useTextCap } from "./text-scale";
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
  text,
  color,
  cap = CHROME_MAX_SCALE,
  after = false,
}: {
  name: IconName;
  variant: TextVariant;
  /** The words' own size over the variant's (a conversation's words), which already carries the app's text size. */
  text?: { fontSize: number };
  color?: string;
  /** The text's own cap on the text size (its `maxFontSizeMultiplier`). */
  cap?: number;
  /** It ends its words instead of leading them: a space that never breaks before it, so it goes with the last one. */
  after?: boolean;
}) {
  const { fontScale } = useWindowDimensions();
  const grown = useFontScale();
  const scale = Math.min(text ? fontScale : grown, cap, useTextCap() ?? cap);
  const size = Math.round((text?.fontSize ?? variantStyle(variant).fontSize ?? 15) * scale);
  const drop = size / 2 - CAPS_MIDDLE * size;
  return (
    <>
      {after ? "\u00a0" : null}
      <View style={{ width: after ? size : size + SPACE[1], height: size, transform: [{ translateY: drop }] }}>
        <Icon name={name} size={size} own {...(color ? { color } : {})} />
      </View>
    </>
  );
}
