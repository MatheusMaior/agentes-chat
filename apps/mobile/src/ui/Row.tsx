import type { ReactNode } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { Disclosure, ROW_MARK } from "./RowMarks";
import { RowPressable } from "./RowPressable";
import { CARD_PAD } from "./rhythm";
import { rippleOf } from "./ripple";
import { Text, textLineOf } from "./Text";
import { useFontScale } from "./text-scale";
import { useTheme } from "./theme";
import { leadBox } from "./type-scale";

const ANDROID = Platform.OS === "android";

/**
 * The leading column: a tile or face of up to 36 pt, centered in it; on Android the 40dp column of Material's list
 * avatar.
 */
const LEAD = ANDROID ? 40 : 36;
/** A faded row's face and words, as the web's Offline rows. */
const FADED = 0.45;
/**
 * Android's list item, Material 3's (ListTokens): 56 tall with one line, 72 with one under the title, 88 with two, 10
 * above and below; the title in body large (16/24, regular weight).
 */
const M3_ROW = { oneLine: 56, twoLine: 72, threeLine: 88, padY: 10 } as const;
const TITLE = ANDROID ? "body" : "title";

export interface RowProps {
  leading?: ReactNode;
  title: string;
  /** Lines the title may take. Zero lets a full question wrap. */
  titleLines?: number;
  subtitle?: string;
  /** Lines the subtitle may take (default 1). */
  subtitleLines?: number;
  /** Right side: a time, a badge (`<Count inverted />`)… */
  meta?: ReactNode;
  chevron?: boolean;
  onPress?: () => void;
  /** A hairline above (Card adds it between rows). */
  divider?: boolean;
  /** Under the text, in its column (a plan's meter, a note). */
  below?: ReactNode;
  /** Someone off for now (a members list's Offline): the face and the words dimmed, the meta as it is. */
  faded?: boolean;
}

/** A list row: leading avatar or tile, title in ink, a muted line, meta on the right. */
export function Row({
  leading,
  title,
  titleLines = 1,
  subtitle,
  subtitleLines = 1,
  meta,
  chevron = false,
  onPress,
  divider = false,
  below,
  faded = false,
}: RowProps) {
  const { colors } = useTheme();
  const fontScale = useFontScale();
  // Wrapping text or something under it: the leading sits at the top and the meta and chevron on the
  // title's line (centred on the whole row they floated between lines). A title over a one-line subtitle stays centred,
  // as a two-line row is on both systems: on the title's line the lead stood above the words.
  const tall = titleLines !== 1 || subtitleLines !== 1 || Boolean(below);
  const line = tall ? textLineOf(TITLE, fontScale) : null;
  // Android: Material's heights, by the lines under the title (none, one, two).
  const under = (subtitle ? 1 : 0) + (below ? 1 : 0);
  const body = (
    <View
      style={[
        {
          flexDirection: "row",
          alignItems: tall ? "flex-start" : "center",
          gap: 12,
          paddingHorizontal: CARD_PAD,
          paddingVertical: 14,
          minHeight: 60,
        },
        ANDROID
          ? {
              paddingVertical: M3_ROW.padY,
              minHeight: under === 0 ? M3_ROW.oneLine : under === 1 ? M3_ROW.twoLine : M3_ROW.threeLine,
            }
          : null,
      ]}
    >
      {divider ? (
        <View
          style={[
            {
              position: "absolute",
              top: 0,
              left: leading ? CARD_PAD + LEAD + 12 : CARD_PAD,
              right: 0,
              height: StyleSheet.hairlineWidth,
              backgroundColor: colors.separator,
            },
            // Material's divider: 1dp, 16 in from both of the card's sides (ListTokens' divider spaces).
            ANDROID ? { left: CARD_PAD, right: CARD_PAD, height: 1 } : null,
          ]}
        />
      ) : null}
      {/* One column for whatever leads (a 30 or 36 tile or face): the text and the hairline above start together. */}
      {leading ? (
        <View style={{ width: LEAD, alignItems: "center", opacity: faded ? FADED : 1 }}>{leading}</View>
      ) : null}
      <View style={{ flex: 1, minWidth: 0, opacity: faded ? FADED : 1 }}>
        <Text variant={TITLE} numberOfLines={titleLines}>
          {title}
        </Text>
        {subtitle ? (
          <Text variant="small" numberOfLines={subtitleLines}>
            {subtitle}
          </Text>
        ) : null}
        {below}
      </View>
      {meta ? (
        <View style={{ alignItems: "flex-end", gap: 4, minHeight: line?.height, justifyContent: "center" }}>
          {meta}
        </View>
      ) : null}
      {/* Android's lists never mark a row that opens a screen: it opens it. */}
      {chevron && !ANDROID ? (
        <View style={line ? leadBox(line, ROW_MARK.disclosure) : null}>
          <Disclosure />
        </View>
      ) : null}
    </View>
  );
  if (!onPress) return body;
  // Lit as the system's lists light a row; one that opens a screen stays lit until that screen covers it. Android's
  // row ripples under the finger instead, and none stays lit.
  return (
    <RowPressable
      onPress={onPress}
      android_ripple={rippleOf(colors.ripple)}
      hold={chevron && !ANDROID}
      accessibilityRole="button"
      accessibilityLabel={subtitle ? `${title}, ${subtitle}` : title}
    >
      {body}
    </RowPressable>
  );
}
