import { PAGE_X } from "./page";
import type { OS } from "./type-scale";

/**
 * Where a full-width list row (`ListRow`) puts what stands beside its words (pure: unit-tested): the face (or the tile,
 * the icon) that leads it, and the unread dot and the chevron that end it. Each stands in a column that reaches down
 * the row's words no further than a band at their top (`listRowBand`), centred in it. So words no taller than the face
 * (one line) are centred on it, as before; taller words keep the face on their first line, never on their middle, and
 * the dot and the chevron with it.
 */

/** A list, its loading rows and its footer all share the same text edge. */
export const SIDE = 16;
export const GAP = 12;
function rowSize(avatar: number, minHeight: number, side: number, gap: number) {
  return {
    avatar,
    gap,
    side,
    /** Where the words start: a hairline, a footer and a "See all" start there too. */
    inset: side + avatar + gap,
    row: { minHeight, paddingVertical: 12, paddingHorizontal: side },
    portrait: { width: avatar, height: avatar, borderRadius: Math.round(avatar * 0.3) },
  };
}
export const LIST_ROW = rowSize(40, 72, SIDE, GAP);
/**
 * A conversation's row (ADR 0035, addendum of 2026-12-22): its face is a step larger and stands on the conversation's
 * own margins, so the list and what it opens share one edge; 26 from one face to the next, with no hairline between.
 */
export const ROOMY_ROW = rowSize(50, 76, PAGE_X, 14);

/** A line of words as `textLineOf` gives it: its height and where the eye reads it, from its top. */
export interface LineBox {
  height: number;
  middle: number;
}

/** The row's words as the band reads them. */
export interface ListRowWords {
  /** The title's line (line 1: the name, the time on it). */
  title: LineBox;
  /** The common two-line row's words, as tall as they are drawn: the title's line, the gap, the preview's line. */
  twoLine: number;
  /** Lines the words take as laid out (the title's, the faint line over the preview, the preview's); 3 or more. */
  lines: number;
}

/**
 * Whether words laid out `height` tall take three lines or more, read off their height whatever draws them (a title or
 * a preview that wraps, the faint line over the preview, a line of the caller's own): past the common two lines
 * (`twoLine`) by more than half a preview line (`previewLine`). A name over its preview, or a name that wraps once, is
 * under it; the name over the faint line and the preview, or a preview that wraps, is past it. Android reads it (its
 * three-line item tops what leads and ends it); iOS has no need.
 */
export function pastTwoLines(height: number, twoLine: number, previewLine: number): boolean {
  return height > twoLine + previewLine / 2;
}

/**
 * The band at the top of a row's words that its lead and its ends are centred in (points).
 *
 * On the first line: a lead taller than where the eye reads that line twice over (a 40 face beside the name's 22
 * line) has its top with the line's; a smaller one (an icon, a check) has its middle on the line's reading middle;
 * at a large text size the face comes down to that middle too. Words no taller than the band are centred on the lead
 * (a one-line row stays centred).
 *
 * Android follows Material 3's list item (ListItem.kt): what leads and ends it is centred in one- and two-line items
 * and at the top in three-line ones, so there the band takes the two-line words whole until the words take three
 * lines.
 */
export function listRowBand(os: OS, lead: number, words: ListRowWords): number {
  const first = Math.max(lead, 2 * words.title.middle);
  return os === "android" && words.lines < 3 ? Math.max(first, words.twoLine) : first;
}

/**
 * A full-title link can give all its width to the words. Keep conversation faces next to their previews. The air
 * between two faces parts the rows on both systems: the iPhone's hairline comes back only at the largest text
 * (`fullWidth`), where a row's words take many lines.
 */
export function listRowAccessories(
  os: OS,
  {
    fullWidth,
    titleLines,
    chevron,
    divider,
  }: { fullWidth: boolean; titleLines: number; chevron: boolean; divider: boolean },
) {
  const separate = fullWidth && titleLines === 0 && chevron;
  return {
    separate,
    showDivider: os === "ios" && divider && fullWidth,
    showChevron: os === "ios" && chevron,
  };
}

/** The first line can align an iOS row's icon or switch only when the two share a line. */
export function alignToLabel(os: OS, multiline: boolean, separate: boolean) {
  return os === "ios" && multiline && !separate;
}

/**
 * Where a lead `lead` tall stands in a row whose words are `text` tall, from the top of the taller of the two (the row
 * is centred on its 72 points at least, around that): what `ListRow`'s columns do with the band, for the tests and for
 * whoever reads the numbers. `words` is where the words start.
 */
export function listRowPlaces(lead: number, text: number, band: number) {
  const line = Math.max(lead, text);
  const column = Math.min(line, band);
  return { lead: (column - lead) / 2, words: (line - text) / 2, end: column / 2 };
}

/**
 * A grouped row's word button (`GroupedRow`'s `action`) leaves the words' side once it squeezes the label or the small
 * line past two lines: it goes under them, at their start, and they have the row's width. `words` is what the lines were
 * counted on (the row's words and width), and the button stays there while they are the same: with the width back they
 * take fewer lines, which would call it beside them again. Null: beside them.
 */
export const buttonUnder = (was: string | null, words: string, lines: number) =>
  was === words || lines > 2 ? words : null;

/**
 * A grouped row's name asked whole (`wholeValue`) leaves the row's end for the line under the label once it takes more
 * than one line there, and stays there while the words and the width it was counted on (`words`) are the same.
 */
export const valueUnder = (was: string | null, words: string, lines: number) =>
  was === words || lines > 1 ? words : null;
