import { type ReactNode, useState } from "react";
import { type LayoutChangeEvent, Platform, type PressableProps, StyleSheet, type TextStyle, View } from "react-native";
import { Icon } from "./Icon";
import { listRowAccessories, listRowBand, pastTwoLines } from "./list-row";
import { Disclosure } from "./RowMarks";
import { RowPressable } from "./RowPressable";
import { rippleOf } from "./ripple";
import { os, Text, textLineOf } from "./Text";
import { useRowType } from "./text-scale";
import { useTheme } from "./theme";
import { weights } from "./type-scale";

/**
 * The avatar column of a full-width list row: 40pt, and every face fills it the same (an agent's sky tile, a person's
 * photo, a channel's faces), so names and hairlines start on one line whoever leads the row. Under the row's two lines
 * of text (44 tall), not over them: at 48 the faces outweighed the names, most of all beside Android's smaller type.
 */
export const LIST_AVATAR = 40;
/** The row's side margin: the screen's 16, as every list and card. */
const SIDE = 16;
/** The gap between the avatar and the text. */
const GAP = 12;
/** The gap between the title's line and what is under it (`tx`). */
const LINE_GAP = 2;
/** Where the hairline between rows starts: the text column (16 + 40 + 12 = 68). */
export const LIST_INSET = SIDE + LIST_AVATAR + GAP;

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
 * medium 0.5 apart (`ANDROID_TIME`; label medium, a step over label small's 11 so it reads at a glance).
 */
const TIME_VARIANT = IOS ? "footnote" : "caption";
const ANDROID_TIME: TextStyle = { fontWeight: weights.medium, letterSpacing: 0.5 };
/** Line 1's name: the semibold headline on iOS; Material's list label on Android, body large at the regular weight. */
export const TITLE_VARIANT = ANDROID ? "body" : "title";

export interface ListRowProps extends Omit<PressableProps, "style" | "children"> {
  /** The avatar column's content (`LIST_AVATAR`). */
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
  /** Lines of the title (default 1). */
  titleLines?: number;
  /** On the right of line 1 (the time, faint; darker when unread). */
  time?: string | null;
  /** A small faint line under the title (what and where: "Missão · #canal"). */
  over?: ReactNode;
  /** Line 2 (a string is drawn in the readable secondary color, up to two lines). */
  sub?: ReactNode;
  /** Lines of a string `sub` (default 2, 0: all of it). */
  subLines?: number;
  /**
   * On the right of line 2 (a count badge, a state), centred on it: a taller one (the 22-point badge) overhangs it, so
   * line 2 stays the preview's height and an unread row's face sits where a read one's does.
   */
  trailing?: ReactNode;
  /** A hairline above, inset to the text column (every row but the first; none on Android, whose lists have none). */
  divider?: boolean;
  /**
   * A red dot on the right (unread), as messaging apps do: under the time, where a count badge stands (`trailing`), so
   * every row's time ends on one edge.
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
 * state on line 2, hairlines inset to the text column at 68, 72pt tall with a one-line preview. Unread: bold name,
 * darker time and preview. Conversas, Atividade and Agentes use it. On Android Material 3's list item: the name in body
 * large (bold when unread), the time in a label, no hairlines, a small badge's 6dp dot in the error color.
 *
 * The face, the dot and the chevron stand on the words' first lines (`listRowBand`): centred on a row of one line,
 * their top with the name's line beside more (a place's three lines, a preview that wraps), never in the middle of the
 * words. Android's are centred in a two-line row too and at the top past it, as Material's list item has them.
 */
export function ListRow({
  leading,
  leadingSize = LIST_AVATAR,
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
  const { separate, showDivider, showChevron } = listRowAccessories(os, { fullWidth, titleLines, chevron, divider });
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
  const band = { maxHeight: listRowBand(os, leadingSize, { title: titleBox, twoLine, lines: pastTwo ? 3 : 2 }) };
  const dotMark = dot ? (
    <View style={[styles.dot, ANDROID ? m3.dot : null, { backgroundColor: ANDROID ? c.danger : c.badge }]} />
  ) : null;
  const end = trailing ?? (sub ? dotMark : null);
  // A row with no second line has the dot on its title's line instead, before the time (a line of its own for it made
  // the row taller; after the time it moved that time off the list's right edge).
  const dotOnTitle = end === null ? dotMark : null;
  return (
    <RowPressable
      android_ripple={rippleOf(c.ripple)}
      {...press}
      hold={opens && !ANDROID}
      style={[styles.row, background ? { backgroundColor: background } : null]}
    >
      {showDivider ? (
        <View style={[styles.divider, separate && styles.fullDivider, { backgroundColor: c.separator }]} />
      ) : null}
      {/* The row's parts on one line, as tall as the taller of the face and the words, centred in the row's 72. */}
      <View style={separate ? styles.column : styles.line}>
        {separate ? (
          <View style={styles.marks}>
            {leading}
            {showChevron ? <Disclosure /> : null}
          </View>
        ) : (
          <View style={[styles.avatar, band]}>{leading}</View>
        )}
        <View style={separate ? styles.wideText : styles.tx} {...measure}>
          <View style={styles.l1}>
            {typeof title === "string" && titleAside ? (
              <View style={[styles.shrink, styles.titleRow, { height: titleLine }]}>
                <Text
                  variant={TITLE_VARIANT}
                  numberOfLines={1}
                  style={[styles.titleFirst, unread && styles.unreadName]}
                >
                  {title}
                </Text>
                {titleAside}
              </View>
            ) : typeof title === "string" ? (
              <Text
                variant={TITLE_VARIANT}
                numberOfLines={titleLines}
                style={[styles.shrink, unread && styles.unreadName]}
              >
                {title}
              </Text>
            ) : (
              <View style={styles.shrink}>{title}</View>
            )}
            {time || pinned || dotOnTitle ? (
              <View style={[styles.time, styles.timeRow, { minHeight: titleLine }]}>
                {dotOnTitle}
                {pinned ? <Icon name="pin" size={12} color={c.faint} /> : null}
                {time ? (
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
                  <Text variant="small" tone={unread ? "ink2" : "muted"} numberOfLines={subLines} style={LIST_PREVIEW}>
                    {sub}
                  </Text>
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
  row: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 12,
    paddingHorizontal: SIDE,
    minHeight: 72,
  },
  // The face, the words and what ends the row, as tall as the taller of the face and the words; the words centred in
  // it, so a line shorter than the face sits on the face's middle.
  line: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: GAP },
  column: { flex: 1, minWidth: 0, gap: 8 },
  marks: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  wideText: { gap: LINE_GAP },
  fullDivider: { left: SIDE },
  divider: { position: "absolute", top: 0, left: LIST_INSET, right: 0, height: StyleSheet.hairlineWidth },
  dot: { width: 10, height: 10, borderRadius: 5 },
  // The face's column, down the words as far as its band (`listRowBand`), the face in the band's middle: the words'
  // first line, never their middle.
  avatar: { width: LIST_AVATAR, alignSelf: "stretch", alignItems: "center", justifyContent: "center" },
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
  time: { flexShrink: 0, marginLeft: "auto", justifyContent: "center" },
  timeRow: { flexDirection: "row", alignItems: "center", gap: 4 },
  unreadTime: { fontWeight: weights.medium },
});

/** Android's look over `styles`. */
const m3 = StyleSheet.create({
  // Material's small badge (BadgeTokens.Size): a 6dp dot.
  dot: { width: 6, height: 6, borderRadius: 3 },
});
