import { type ReactNode, useState } from "react";
import { type LayoutChangeEvent, Platform, type PressableProps, StyleSheet, type TextStyle, View } from "react-native";
import { Icon } from "./Icon";
import { LIST_ROW, listRowAccessories, listRowBand, pastTwoLines, ROOMY_ROW, SIDE } from "./list-row";
import { useRowSize } from "./RoomyPage";
import { Disclosure } from "./RowMarks";
import { RowPressable } from "./RowPressable";
import { rippleOf } from "./ripple";
import { os, Text, textLineOf } from "./Text";
import { useRowType } from "./text-scale";
import { useTheme } from "./theme";
import { rowLines, weights } from "./type-scale";

/** The standard list's face and text inset. Conversas uses the roomier row throughout its list. */
export const LIST_AVATAR = LIST_ROW.avatar;
export const LIST_INSET = LIST_ROW.inset;
const LINE_GAP = 2;

const IOS = Platform.OS === "ios";
const ANDROID = Platform.OS === "android";

/**
 * A row's second line on the app's type ruler: the `small` variant (15/20 on iOS, the subhead; Android its 14/20 body
 * medium) on a 20 line. For any text that sits in that line (a preview, what an agent is doing). It sets no size of
 * its own, so it grows with the person's text size like the rest of the row.
 */
export const LIST_PREVIEW: TextStyle = { lineHeight: 20 };
/** The time on line 1: the meta size (`TIME_VARIANT`), tabular figures. */
export const LIST_TIME: TextStyle = { fontVariant: ["tabular-nums"] };
/**
 * The time's variant: the 13-point footnote on iOS; on Android Material's label for a list item's trailing text, 12/16
 * medium (`ANDROID_TIME`; label medium, a step over label small's 11 so it reads at a glance).
 */
const TIME_VARIANT = IOS ? "footnote" : "caption";
const ANDROID_TIME: TextStyle = { fontWeight: weights.medium };
/** Line 1's name: the semibold headline on iOS; Material's list label on Android, body large at the regular weight. */
export const TITLE_VARIANT = ANDROID ? "body" : "title";

export interface ListRowProps extends Omit<PressableProps, "style" | "children"> {
  /**
   * A conversation's row (`ROOMY_ROW`): a 50-point face on the conversation's own margins, the name in one weight and
   * the time in one quiet tone whether it was read or not (its preview and its count say what is new), no hairline.
   * Unsaid, its page's (`RoomyPage`).
   */
  roomy?: boolean;
  /** The avatar column's content. */
  leading: ReactNode;
  /**
   * How tall `leading` is when it isn't a face of the column's 40 (a 30 tile, a task's check): the row keeps it on the
   * title's first line by it (`listRowBand`).
   */
  leadingSize?: number;
  /** Line 1 (a string is drawn as the semibold name; bold when unread). */
  title: ReactNode;
  /** Right after a title in words, on its line (an agent's role as a `Tag`): whole, or not shown when there's no room. */
  titleAside?: ReactNode;
  /** Lines of the title (default 1, and one more at the accessibility text sizes: `rowLines`). */
  titleLines?: number;
  /** On the right of line 1 (the time, faint; darker when unread). */
  time?: string | null;
  /** A small faint line under the title (what and where: "Missão · #canal"). */
  over?: ReactNode;
  /** Line 2 (a string is drawn in the readable secondary color, up to two lines), or it given how many lines it has. */
  sub?: ReactNode | ((lines: number) => ReactNode);
  /** Lines of a string `sub` (default 2, 0: all of it). */
  subLines?: number;
  /**
   * On the right of line 2 (a count badge, a state), centred on it: a taller one (the 22-point badge) overhangs it, so
   * line 2 stays the preview's height and an unread row's face sits where a read one's does.
   */
  trailing?: ReactNode;
  /**
   * Not the first of its list: at the iPhone's largest text it has a hairline above, inset to the text column
   * (`listRowAccessories`).
   */
  divider?: boolean;
  /**
   * A dot on the right (unread), as messaging apps do: in the ink, as every count of what is new, under the time, where
   * a count badge stands (`trailing`), so every row's time ends on one edge.
   */
  dot?: boolean;
  /** Something new in it: the name bold, the time and the preview darker. */
  unread?: boolean;
  /** The row's own background (in a white card on grouped gray: `raised`). Default: clear. */
  background?: string;
  /** A chevron on the right, beside the face: the row opens a screen of its own (iOS; Android marks none). */
  chevron?: boolean;
  /**
   * The row opens a screen (default true: a conversation, an agent, what happened): it stays lit while that screen
   * comes in and goes out once covered, so the list is plain again on the way back. A press that opens nothing lets it
   * go. Android's row ripples under the finger instead, and none stays lit.
   */
  opens?: boolean;
  /** Pinned on top: a small pin before the time, so what the person pinned reads as pinned. */
  pinned?: boolean;
}

/**
 * One full-width row of a list: no card, the
 * 40pt avatar, the semibold 17 name and the time (13) on line 1, the preview (15/20, up to two lines) with a badge or
 * state on line 2, 72pt tall with a one-line preview, the air between two faces parting the rows. Unread: bold name,
 * darker time and preview. Conversas, Atividade and Agentes use it. On Android Material 3's list item: the name in body
 * large (bold when unread), the time in a label.
 *
 * The face, the dot and the chevron stand on the words' first lines (`listRowBand`): centred on a row of one line,
 * their top with the name's line beside more (a place's three lines, a preview that wraps), never in the middle of the
 * words. Android's are centred in a two-line row too and at the top past it, as Material's list item has them.
 */
export function ListRow({
  leading,
  roomy: asked,
  leadingSize,
  title,
  titleLines = 1,
  titleAside,
  time,
  over,
  sub,
  subLines = 2,
  trailing,
  divider = false,
  dot = false,
  unread = false,
  background,
  chevron = false,
  pinned = false,
  opens = true,
  ...press
}: ListRowProps) {
  const { colors: c } = useTheme();
  const { fontScale, fullWidth } = useRowType();
  const size = useRowSize(asked);
  const roomy = size === ROOMY_ROW;
  const { separate, showDivider, showChevron } = listRowAccessories(os, {
    fullWidth,
    titleLines,
    chevron,
    divider: divider && !roomy,
  });
  // The badge or state stays on the preview's first line: centred on a two-line preview it sat between lines. It takes
  // that line's height, no more: as tall as itself it made an unread row's words 2 taller than a read one's.
  const previewLine = textLineOf("small", fontScale, LIST_PREVIEW).height;
  // The time likewise stays on the title's first line when the title takes two (Activity's sentences).
  const titleBox = textLineOf(TITLE_VARIANT, fontScale);
  const titleLine = titleBox.height;
  const twoLine = titleLine + LINE_GAP + previewLine;
  // Android reads whether its words take three lines or more off their height as laid out (Material's three-line item
  // tops its face), so a line of the caller's own that wraps counts as a string's does (a task's line in Tasks: who has
  // it, its state under them). iOS needs none: its face's band is the same whatever the words take.
  const [pastTwo, setPastTwo] = useState(false);
  const measure = ANDROID
    ? {
        onLayout: (e: LayoutChangeEvent) => setPastTwo(pastTwoLines(e.nativeEvent.layout.height, twoLine, previewLine)),
      }
    : {};
  const band = {
    maxHeight: listRowBand(os, leadingSize ?? size.avatar, { title: titleBox, twoLine, lines: pastTwo ? 3 : 2 }),
  };
  const dotMark = dot ? <View style={[styles.dot, { backgroundColor: c.ink }]} /> : null;
  // A conversation's pin stands where its count would, so the line of its name holds the name and the time alone.
  const pinMark = pinned ? <Icon name="pin" filled size={roomy ? 15 : 14} color={c.faint} /> : null;
  const end = trailing ?? (sub ? (dotMark ?? (roomy ? pinMark : null)) : null);
  // A row with no second line has the dot on its title's line instead, before the time (a line of its own for it made
  // the row taller; after the time it moved that time off the list's right edge).
  const dotOnTitle = end === null ? dotMark : null;
  // Read or not, a conversation's name keeps one weight: a list of bold and lighter names reads as noise.
  const name = roomy ? styles.roomyName : unread ? styles.unreadName : null;
  return (
    <RowPressable
      android_ripple={rippleOf(c.ripple)}
      {...press}
      hold={opens && !ANDROID}
      style={[styles.row, size.row, background ? { backgroundColor: background } : null]}
    >
      {showDivider ? (
        <View style={[styles.divider, separate && styles.fullDivider, { backgroundColor: c.separator }]} />
      ) : null}
      {/* The row's parts on one line, as tall as the taller of the face and the words, centred in the row. */}
      <View style={separate ? styles.column : [styles.line, { gap: size.gap }]}>
        {separate ? (
          <View style={styles.marks}>
            {leading}
            {showChevron ? <Disclosure /> : null}
          </View>
        ) : (
          <View style={[styles.avatar, { width: size.avatar }, band]}>{leading}</View>
        )}
        <View style={separate ? styles.wideText : styles.tx} {...measure}>
          <View style={styles.l1}>
            {typeof title === "string" && titleAside ? (
              <View style={[styles.shrink, styles.titleRow, { height: titleLine }]}>
                <Text variant={TITLE_VARIANT} numberOfLines={1} style={[styles.titleFirst, name]}>
                  {title}
                </Text>
                {titleAside}
              </View>
            ) : typeof title === "string" ? (
              <Text
                variant={TITLE_VARIANT}
                numberOfLines={rowLines(fontScale, titleLines)}
                style={[styles.shrink, name]}
              >
                {title}
              </Text>
            ) : (
              <View style={styles.shrink}>{title}</View>
            )}
            {time || (pinMark && !roomy) || dotOnTitle ? (
              <View style={[styles.time, styles.timeRow, { minHeight: titleLine }]}>
                {dotOnTitle}
                {roomy ? null : pinMark}
                {time && roomy ? (
                  <Text variant="footnote" tone="muted" style={LIST_TIME}>
                    {time}
                  </Text>
                ) : time ? (
                  <Text
                    variant={TIME_VARIANT}
                    // The secondary ink on Android, as Material's trailing text; darker when unread on both.
                    tone={unread ? "ink2" : ANDROID ? "muted" : "faint"}
                    style={[LIST_TIME, ANDROID ? ANDROID_TIME : null, unread && styles.unreadTime]}
                  >
                    {time}
                  </Text>
                ) : null}
              </View>
            ) : null}
          </View>
          {over}
          {sub || end ? (
            <View style={styles.l2}>
              <View style={styles.grow}>
                {typeof sub === "string" ? (
                  <Text
                    variant="small"
                    tone={unread ? "ink2" : "muted"}
                    numberOfLines={rowLines(fontScale, subLines)}
                    style={LIST_PREVIEW}
                  >
                    {sub}
                  </Text>
                ) : typeof sub === "function" ? (
                  sub(rowLines(fontScale))
                ) : (
                  sub
                )}
              </View>
              {end ? <View style={[styles.trailing, { height: previewLine }]}>{end}</View> : null}
            </View>
          ) : null}
        </View>
        {/* The chevron stands beside the face, on the same band of the words' first lines. */}
        {showChevron && !separate ? (
          <View style={[styles.end, band]}>
            <Disclosure />
          </View>
        ) : null}
      </View>
    </RowPressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center" },
  // The face, the words and what ends the row, as tall as the taller of the face and the words; the words centred in
  // it, so a line shorter than the face sits on the face's middle.
  line: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center" },
  column: { flex: 1, minWidth: 0, gap: 8 },
  marks: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  wideText: { gap: LINE_GAP },
  fullDivider: { left: SIDE },
  divider: { position: "absolute", top: 0, left: LIST_INSET, right: 0, height: StyleSheet.hairlineWidth },
  dot: { width: 10, height: 10, borderRadius: 5 },
  // The face's column, down the words as far as its band (`listRowBand`), the face in the band's middle: the words'
  // first line, never their middle.
  avatar: { alignSelf: "stretch", alignItems: "center", justifyContent: "center" },
  // The dot's and the chevron's, on the same band.
  end: { alignSelf: "stretch", justifyContent: "center" },
  tx: { flex: 1, minWidth: 0, gap: LINE_GAP },
  // The time and the badge stay on their line's first row when the name or the preview wraps.
  l1: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  l2: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
  trailing: { justifyContent: "center" },
  grow: { flex: 1, minWidth: 0 },
  shrink: { flexShrink: 1 },
  // A title and what stands after it on its line, whole or not at all: short of room the aside wraps onto a second
  // line the row's one-line height hides, so the title is never cut for it and it never ends in "…".
  titleRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", columnGap: 6, overflow: "hidden" },
  titleFirst: { flexShrink: 1 },
  unreadName: { fontWeight: weights.bold },
  roomyName: { fontWeight: weights.semibold },
  time: { flexShrink: 0, marginLeft: "auto", justifyContent: "center" },
  timeRow: { flexDirection: "row", alignItems: "center", gap: 4 },
  unreadTime: { fontWeight: weights.medium },
});
