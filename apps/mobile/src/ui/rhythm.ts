import { space } from "@agenteschat/tokens";
import { Platform } from "react-native";
import { BAR_BEFORE_26, BAR_BUTTON, glassBars } from "./bar-button";
import type { OS } from "./type-scale";

/**
 * The phone's page rhythm: a screen's content 16 from its sides, a card's content 16 inside it, a toolbar's controls
 * (Segmented, Filters) 32 tall with their target grown to a finger's (`TOUCH`). Grouped rows are 52 with 10 above and
 * below and 16 at the sides, as the system's own grouped lists on the current iOS (taller than the web's 44: a finger,
 * not a pointer, and an icon's tile with room around it). A row whose text wraps starts its label where a one-line
 * row's sits: its 22-point line centred in 52. Whatever leads a row (an icon's tile, a face) sits in one 36-point
 * column, so the text and the hairline over the row start together at 64 (16 + 36 + the row's 12 gap).
 */
export const SCREEN_X = 16;
/**
 * The spacing steps, the web's `--space-N` (4, 8, 12, 16, 24, 32): every padding, margin and gap is one of them.
 * `test/rhythm.test.ts` holds each file's count of other values to what it is (`spacing-ratchet.json`), never more.
 */
export const SPACE = space;
export const CARD_PAD = 16;
/** Side inset for a card in a conversation without bubbles. */
export const MESSAGE_CARD_X = 16;
/** Words, names, captions and card titles share a left edge in a bubble. */
export const BUBBLE_X = SPACE[3] + SPACE[1] / 2;
/** A request and a background job use the same text column and vertical rhythm. */
export const CHAT_CARD_EDGES = {
  bubbles: { x: BUBBLE_X, y: 10 },
  lines: { x: MESSAGE_CARD_X, y: SPACE[3] },
} as const;
/**
 * A request's own room (ADR 0273, addendum of 2026-12-22), the same from its words to its decision: on a page and over
 * the field 20 from its sides, clear of its round corners, and 16 from its top; in bubbles on the edge its bubbles'
 * words share.
 */
export const REQUEST_EDGES = {
  bubbles: { x: BUBBLE_X, y: SPACE[3] },
  lines: { x: SPACE[4] + SPACE[1], y: SPACE[4] },
} as const;
export const TOOL_H = 32;
/** A small control over a list in the message field's own surface: the words over Conversas, the round menu beside them. */
export const FLOAT = 40;
/**
 * A finger's target, the least a control answers to, per system: Apple's 44 points; Android's 48dp, the minimum its
 * accessibility guide asks of every control and the room Material 3 lays a control out in
 * (`minimumInteractiveComponentSize`). A smaller control grows to it with slop, or with room around it.
 */
export const TOUCH_OF: Readonly<Record<OS, number>> = { ios: 44, android: 48 };
/** The running system's `TOUCH_OF`. */
export const TOUCH = TOUCH_OF[Platform.OS === "android" ? "android" : "ios"];
/**
 * A grouped row's measures, per system: iOS's as above. Android's is Material 3's list item: 56 tall with one line, 16
 * at the sides and 10 above and below, whatever leads it in the 40 column of the list's avatar, and a label that wraps
 * starting where a one-line row's sits, its 24 line centred in 56 ((56 - 24) / 2). Screens that build a row of their
 * own on these (a field, an editor's row) follow on each system.
 */
export const GROUPED_ROW_OF = {
  ios: { minHeight: 52, padX: 16, padY: 10, tallPadY: (52 - 22) / 2, lead: 36 },
  android: { minHeight: 56, padX: 16, padY: 10, tallPadY: (56 - 24) / 2, lead: 40 },
} as const;
/** The running system's `GROUPED_ROW_OF`. */
export const GROUPED_ROW = GROUPED_ROW_OF[Platform.OS === "android" ? "android" : "ios"];
/**
 * An Android menu's corners: Material 3's current menus (its "large" shape). Compose still draws the older 4 by itself,
 * which read as another app's beside our cards and fields.
 */
export const ANDROID_MENU_CORNER = 16;

/**
 * A sheet's content sits as far from its sides as a screen's (every sheet: the ones a screen opens, their steps and the
 * ones that are routes), with 12 between its blocks (a title, a field, a list).
 */
export const SHEET_X = SCREEN_X;
export const SHEET_GAP = 12;

/**
 * The bar of a task sheet (`SheetBar`), as the system's own bar lays it out in a sheet, so its close stands where the
 * system's does and its title sits on the same middle line: on iOS 26 the bar button's row (`BAR_BUTTON`), 44
 * tall and 16 under the sheet's top edge (clear of the grabber, 5 tall and 5 from the top); before it the navigation
 * bar's (`BAR_BEFORE_26`), 56 tall from the edge, its middle 28 under it.
 */
export const SHEET_BAR_OF = {
  glass: { height: BAR_BUTTON.size, top: BAR_BUTTON.edge },
  before26: { height: BAR_BEFORE_26.row, top: 0 },
} as const;
/** The running system's `SHEET_BAR_OF`. */
export const SHEET_BAR = glassBars(Platform.OS, Platform.Version) ? SHEET_BAR_OF.glass : SHEET_BAR_OF.before26;
