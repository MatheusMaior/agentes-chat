import { space } from "@agenteschat/tokens";
import { MATERIAL_PANE_BAR, materialCentredTitle, paneCapsuleWidth, paneTitleRoom } from "@/ui/pane-bar";

/**
 * The glass pill a conversation's title is on iOS (`HeaderPill`): as tall as the bar's own buttons, its face or its
 * members' tile 8 from the top, the foot and the end, the name 8 after it and 16 from the other end. `min`: a finger's
 * room for a name of two letters.
 */
export const PILL = { height: 44, lead: 28, gap: space[2], end: space[4], min: 80 } as const;
/** From the pill's edge to its lead, the same on three sides. */
export const PILL_INSET = (PILL.height - PILL.lead) / 2;
/** A small mark right after the name (a private channel's lock), and the room it takes with the gap before it. */
export const NAME_MARK = { size: 14, gap: space[1] } as const;
export const NAME_MARK_ROOM = NAME_MARK.size + NAME_MARK.gap;

/** The pill's width past its words: its ends, its lead and the mark after its name. */
export function pillChrome({ lead, mark }: { lead: boolean; mark: boolean }): number {
  return (lead ? PILL_INSET + PILL.lead + PILL.gap : PILL.end) + (mark ? NAME_MARK_ROOM : 0) + PILL.end;
}

/**
 * iOS 26's bar as it lays out (measured on a device): 20 from each side, the back button 44 wide, the title 20 from what
 * stands beside it, and the right buttons 44 each and 16 apart in one glass group (our counted views first, as wide as
 * they measure).
 */
const GLASS_BAR = { side: 20, button: 44, gap: 20, between: 16 } as const;
/** iOS before 26: the bar's 16-point margins, our 44-point buttons side by side, 16 before the title. */
const LEGACY_BAR = { side: 16, button: 44, gap: 16 } as const;
/** The narrowest the pill gets: its face and a few letters, never under the buttons. */
export const PILL_MIN = 96;
/**
 * Air on each side of a centred slot: the slot is this much narrower than the room on both sides, so a rounding in the
 * bar's own layout never tips UIKit into laying the title by the back button.
 */
const CENTRED_AIR = 2;

/**
 * How much wider than a button the system's back button is with a count beside its arrow ("3", "99+"): the capsule's
 * own room before the figures and ten points for each of them (17-point type). Nothing without one.
 */
export const backGrows = (count: string | null) => (count ? 8 + 10 * count.length : 0);

/**
 * How far a side of the bar holding `items` reaches in from its edge, to where a title may start: the bar's margin,
 * the items (one glass group of 44-point items 16 apart on iOS 26, our 44-point buttons side by side before) and the
 * title's gap. A side with nothing on it keeps only the margin.
 */
function sideReach(items: number, liquid: boolean): number {
  if (!liquid) return items > 0 ? LEGACY_BAR.side + items * LEGACY_BAR.button + LEGACY_BAR.gap : LEGACY_BAR.side;
  const { side, button, gap, between } = GLASS_BAR;
  return items > 0 ? side + items * button + (items - 1) * between + gap : side;
}

/**
 * The room UIKit centres a title view in, between `left` items (the back button first) and `right` items ("…" last):
 * the screen less the wider side mirrored on both, and 2 points of air each side. A title view wider than that is laid
 * after the back button instead (no API asks the bar to centre it; `headerTitleAlign` is not iOS's), so this is the
 * conversation pill's slot when it must stand in the middle of the screen (`HeaderPill`'s `sides`). Every item more on
 * the wider side takes 120 points from it. Never clamped up to `PILL_MIN`: a slot wider than this is laid off centre,
 * so an item folds into "…" instead (`barLayout`). `screen` is the window's width less its side insets; `liquid`:
 * iOS 26's glass bar (`GLASS_BAR`), else iOS before it; `back`: how much wider than a button its count makes the back
 * button (`backGrows`). Pure, so its numbers are tested.
 */
export function centredRoom(screen: number, left: number, right: number, liquid = true, back = 0): number {
  const wider = Math.max(sideReach(left, liquid) + back, sideReach(right, liquid));
  return Math.max(0, screen - 2 * (wider + CENTRED_AIR));
}

/**
 * The conversation pill's room between the back button and the right buttons (`HeaderPill` on iOS): `extra` system
 * buttons besides "…" and `lead` points of our own views first in their group. `liquid`: iOS 26's glass bar; otherwise
 * 44-point buttons side by side (iOS before 26). Android's title has no pill to size: it takes the room its native bar
 * gives a title, from the back arrow to the buttons, as Material 3's does (in a pane, `materialPanePill`). Pure, so its
 * numbers are tested.
 */
export function pillRoom(screen: number, extra: number, lead: number, liquid: boolean): number {
  if (liquid) {
    const { side, button, gap, between } = GLASS_BAR;
    const items = extra + 1 + (lead > 0 ? 1 : 0);
    const group = lead + (extra + 1) * button + (items - 1) * between;
    return Math.max(PILL_MIN, screen - (side + button + gap) - (gap + group + side));
  }
  // The bar's margins, the back and "…" circles and a gap on each side; the buttons 44 each, the counted views as wide
  // as they are.
  return Math.max(PILL_MIN, screen - 152 - extra * 44 - lead);
}

/**
 * The pill's room in a pane's bar on iOS (ADR 0212: a conversation beside the list on the iPhone Duo's inner display):
 * centred on the pane, with no back button, kept clear on both sides of the capsule at its end ("…", `extra` buttons
 * besides it and `lead` points of our own views first). Never under the pill's face and a few letters.
 */
export function panePillRoom(pane: number, extra: number, lead: number): number {
  return Math.max(PILL_MIN, paneTitleRoom(pane, paneCapsuleWidth(extra + 1, lead)));
}

/**
 * The conversation's title in a pane's bar on Android (Material 3's small app bar, `BarTitle`): centred on the pane as
 * the pill is on iOS, with Material's numbers (the 16-point keyline, 48-point icon buttons: "…", `extra` buttons
 * besides it and `lead` points of our own views first). `room` is its box's width, `shift` how far past the keyline
 * the box starts; short of room it keeps clear of the buttons. Never under the face and a few letters.
 */
export function materialPanePill(pane: number, extra: number, lead: number): { room: number; shift: number } {
  return materialCentredTitle(pane, extra + 1, lead, PILL_MIN);
}

/**
 * Where the conversation's title starts on Android's own bar (the navigator's Material toolbar): right past the back
 * arrow's 56. The title is a view of ours, so the native title is empty and the toolbar drops its 72 inset for a title
 * after a navigation icon (react-native-screens' `isTitleEmpty`); Material 3's small app bar starts its title there too.
 */
export const MATERIAL_BAR_TITLE_START = 56;

/**
 * The conversation's title's room on Android's own bar (`HeaderPill`'s `BarTitle`, outside a pane): from where the bar
 * starts a title (`MATERIAL_BAR_TITLE_START`) to its buttons at the end, as Material 3's small app bar lays them
 * (`MATERIAL_PANE_BAR`: "⋮" and `extra` 48-point icon buttons besides it, `lead` points of our own views first, 4 from
 * the edge, 4 of room before them). The native bar handed a long title (a thread's first words) the room under "⋮"
 * too. `screen` is the window's width less its side insets. Never under the face and a few letters. Pure, so its
 * numbers are tested.
 */
export function materialBarTitleRoom(screen: number, extra: number, lead: number): number {
  const { edge, titleGap, button } = MATERIAL_PANE_BAR;
  const end = edge + (Math.max(0, extra) + 1) * button + Math.max(0, lead) + titleGap;
  return Math.max(PILL_MIN, screen - MATERIAL_BAR_TITLE_START - end);
}
