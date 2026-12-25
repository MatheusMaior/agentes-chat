import type { ReactNode } from "react";
import { useWindowDimensions, View } from "react-native";
import { Icon, type IconProps } from "./Icon";
import { type TextVariant, textLineOf } from "./Text";
import { useFontScale } from "./text-scale";
import { CONTENT_MAX_SCALE, capsMiddle, leadBox } from "./type-scale";

export type LineIconProps = {
  /** The text beside it (default body). */
  variant?: TextVariant;
  /** The text's own size, when it sets one over its variant (e.g. `LIST_PREVIEW`). */
  text?: { fontSize?: number; lineHeight?: number };
  /** That size already carries the app's text size (a conversation's words): only the system's is still to come. */
  grown?: boolean;
} & (
  | IconProps
  | {
      /** In place of the icon (a maker's mark, a working orbit), `size` points tall. */
      children: ReactNode;
      size: number;
      /** A mark beside words (an orbit, the waiting mark, a spinner): on the capitals' middle (`capsMiddle`). */
      mark?: boolean;
    }
);

/**
 * An icon (or a maker's mark) before a line of text: a box as tall as the text's first line (it grows with the
 * text size setting), the icon centered where the eye reads the letters, a hair under the line's middle; a `mark` on
 * the capitals' middle. In a row aligned to the top it sits on the first line of wrapping text; in a centered row, on
 * its only line.
 */
export function LineIcon({ variant = "body", text, grown = false, ...lead }: LineIconProps) {
  const both = useFontScale();
  const { fontScale: system } = useWindowDimensions();
  const size = lead.size ?? 20;
  const line = textLineOf(variant, grown ? Math.min(system, CONTENT_MAX_SCALE) : both, text);
  const mark = "children" in lead && lead.mark;
  return (
    <View style={leadBox(mark ? { ...line, middle: capsMiddle(line.height) } : line, size)}>
      {"children" in lead ? lead.children : <Icon {...lead} size={size} />}
    </View>
  );
}
