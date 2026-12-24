import {
  type AnyHref,
  BASE_GROUP,
  type Conversation,
  type MenuSection,
  type Place,
  placeOf,
  routeConversation,
  sectionSheetHref,
  withPath,
} from "./logic";

/**
 * What the app's router needs to know about the section sheets (`/(sheet)/section/<name>`), kept by the views that know
 * it and read by the router when a link is followed, apart from React Native so it can be tested:
 * - a section sheet is up while its stack is mounted (`holdSectionSheet`), from its first frame until the sheet has
 *   left and its route is gone, including while it slides away: until then expo-router still takes it as the screen
 *   in front, and a link without a group would land in it;
 * - the toolbar stands in the tab bar's place while a tab root carries it (`holdDocked`);
 * - which conversation is in front on the screens under the sheets, if one is (`noteBaseStack`).
 */
let sheets = 0;
let docked = 0;
/** The conversation in front on the screens under the sheets, null when another screen is (`noteBaseStack`). */
let under: Conversation | null = null;
/** What waits for the sheets to be gone (`afterSheets`). */
let waiting: (() => void)[] = [];
/**
 * How each sheet up is left, the latest last (`leaveSectionSheet`): it asks about what in it isn't saved, and runs `go`,
 * with what closes it, only once nothing holds it.
 */
type LeaveSheet = (go: (close: () => void) => void) => void;
const leavers: LeaveSheet[] = [];

/** A held count, given back by the returned function (once, however often it is called). */
function hold(change: (by: number) => void): () => void {
  change(1);
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    change(-1);
  };
}

/**
 * A section sheet's stack is mounted (its layout's effect: the returned function lets go). `leave`: how a link leaves
 * it (`leaveSectionSheet`).
 */
export function holdSectionSheet(leave: LeaveSheet = (go) => go(() => {})): () => void {
  leavers.push(leave);
  const release = hold((by) => {
    sheets = Math.max(0, sheets + by);
    if (sheets > 0) return;
    const run = waiting;
    waiting = [];
    for (const next of run) next();
  });
  return () => {
    const at = leavers.lastIndexOf(leave);
    if (at >= 0) leavers.splice(at, 1);
    release();
  };
}

/**
 * A link leaves the section sheet up (the latest, were there more), now or never: where the person stays to save
 * something, `go` is dropped, or the link would open by itself whenever they close the sheet.
 */
export function leaveSectionSheet(go: Parameters<LeaveSheet>[0]) {
  leavers.at(-1)?.(go);
}

/** A tab root carries the toolbar (its docked form's effect: the returned function lets go). */
export function holdDocked(): () => void {
  return hold((by) => {
    docked = Math.max(0, docked + by);
  });
}

export const sectionSheetUp = (): boolean => sheets > 0;
export const isDocked = (): boolean => docked > 0;

/** A navigator's state, as much of it as the router reads. */
export interface StackState {
  index: number;
  routes: readonly { name: string; params?: object }[];
}

/**
 * The stack of the screens under the sheets has a new state (its `state` event, whatever changed it, a link followed
 * from a sheet included): the conversation in front there, if one is, by its route's params (its channel, and its
 * thread, which tells a thread from its channel), which places a conversation followed from a section sheet
 * (`placeOf`'s `under`). Nothing known yet: none.
 */
export function noteBaseStack(state: StackState | undefined) {
  const route = state?.routes[state.index];
  under = route ? routeConversation(route) : null;
}

/**
 * `run` once no section sheet is up: now, or as the last one leaving is gone. Opening one from the screens under the
 * sheets waits for one still sliding away: pushed meanwhile, it would land in the sheet that is leaving and go with it.
 */
export function afterSheets(run: () => void) {
  if (sheets === 0) run();
  else waiting.push(run);
}

/** Where a link the app follows goes on this phone now (`placeOf` with what is up, and what is in front under it). */
export const placeNow = (href: AnyHref): Place =>
  placeOf(href, { docked: isDocked(), sheetUp: sectionSheetUp(), under });

/** How the router follows a link that opens a section's sheet. */
export interface SheetOpen {
  /** Over the screen in front, or in the sheet up (a section pushed inside it). */
  push(href: AnyHref): void;
  /** Inside the sheet up: to that section, the screen in front taking it if it is one. */
  navigate(href: AnyHref): void;
  /** Down to that section: inside the sheet up, its first screen; else Chats under it first. */
  dismissTo(href: AnyHref): void;
}

/**
 * A link to a section's tab root (`placeOf`'s "sheet") opened as that section's sheet, its query kept. `how`: what the
 * link asked for. A push or a navigation opens the sheet over the screen in front, or in the sheet up. Leaving a screen
 * for the section (a dismiss down to it, a replace, the screens that land on a tab's root: `landOn`) goes down to it:
 * inside the sheet up, to its first screen; from the screens under the sheets, down to Chats and the sheet over it.
 */
export function openSectionLink(
  href: AnyHref,
  section: MenuSection,
  how: "push" | "navigate" | "dismissTo" | "replace",
  router: SheetOpen,
) {
  const sheet = withPath(href, sectionSheetHref(section));
  if (how === "push") return router.push(sheet);
  if (how === "navigate") return sectionSheetUp() ? router.navigate(sheet) : router.push(sheet);
  if (sectionSheetUp()) return router.dismissTo(sheet);
  router.dismissTo(`/${BASE_GROUP}`);
  router.push(sheet);
}
