import type { ViewStyle } from "react-native";

/** Narrower than this beside an action, words would be a sliver (about 24 characters of the small text). */
export const ACT_TEXT_MIN = 170;

/**
 * Words and their actions (a team check and Abrir, an approval and its buttons, a header and its way on), as the web
 * kit's `.ac-actline`: one row that wraps, the words growing from their own one-line width, so the actions sit beside
 * them only while the words fit on one line there, else on a row of their own under them, from the words' start. A
 * lead icon and a close × stay outside it: in it, wrapped words would drop under the icon. `row` on the line, `text`
 * on the words; the line keeps its own gap.
 *
 * The words never shrink: React Native's layout starts a line's one child that both grows and shrinks from no width at
 * all, so the line would never wrap and the words would be squeezed beside the action. They stop at the line's width
 * instead: words with a mark after them (an ⓘ) measure as the words on one line and the mark, wider than the line.
 */
export const ACT_LINE = {
  row: { flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-start" },
  text: { flexGrow: 1, flexShrink: 0, flexBasis: "auto", minWidth: 0, maxWidth: "100%" },
} as const satisfies Record<string, ViewStyle>;
