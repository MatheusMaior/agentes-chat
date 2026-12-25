/** Room below the final message when the conversation is at rest. */
export const LIST_END_AIR = 22;
/** The transition from the conversation to the composer's background, in points. */
export const DOCK_FADE = 16;
const EDGE_LEAD = 32;

/**
 * The glass field floats over the list. UIKit handles its scroll edge, so there is no backdrop to draw.
 * Solid controls keep the old transition, starting below the working line when it is docked.
 */
export function dockFade({ lead, glass }: { lead: boolean; glass: boolean }) {
  if (glass) return null;
  if (!lead) return { top: 0, height: DOCK_FADE };
  return { top: -EDGE_LEAD, height: EDGE_LEAD + DOCK_FADE };
}

/**
 * Where the way back's circle stands: its bottom edge over the composer's box, whose field starts `boxTop` down. With a
 * pill on the field (`DockPill`, `touch` tall and `gap` over it) the circle is on the pill's row, beside it (so the
 * number goes below zero). It is as far over the field either way: a pill coming or going never moves it.
 */
export function jumpRise(at: { pill: boolean; touch: number; jump: number; boxTop: number; gap: number }): number {
  const overField = at.gap + (at.touch - at.jump) / 2;
  return overField - at.boxTop - (at.pill ? at.touch + at.gap : 0);
}

/**
 * The conversation's dock height (the composer's box with the lines over it), kept outside the screen's state: what is
 * drawn from it (the keyboard's gesture area, an empty conversation's greeting, the skeleton) redraws alone when it
 * changes, never the whole conversation, which a field growing a line or the working line coming and going redrew each
 * time. Pure, so it is tested without a screen.
 */
export interface DockHeight {
  get(): number;
  /** The box's height as it was just laid out; nobody is told when it is the same. */
  set(height: number): void;
  subscribe(listener: () => void): () => void;
}

/** The dock's height as last laid out in any conversation with nothing waiting in it (0 before the first). */
let lastDock = 0;
/** The same in each conversation where something waits, by its place: a request's card is as tall as what it asks. */
const askedDock = new Map<string, number>();

/**
 * What a conversation opening now starts its dock's height at: its own as it was last open, with a request waiting in
 * it, else the one laid out last anywhere, or a one-line composer over the home indicator (`resting`). The list places
 * its end above the dock before the dock has measured itself. Peeked at from the list there is no dock, and nothing
 * would ever correct the guess: its last message ends the plate.
 */
export function openingDockHeight(resting: number, peeking = false, place = ""): number {
  if (peeking) return 0;
  return askedDock.get(place) ?? (lastDock > 0 ? lastDock : resting);
}

/**
 * One with `requests` waiting in it, or a pill for one, isn't what the next conversation opens with: most have none. It
 * is what this one (`place`) opens with again.
 */
export function rememberDockHeight(height: number, requests = 0, place = ""): void {
  if (height <= 0) return;
  if (requests > 0) {
    if (place) askedDock.set(place, height);
    return;
  }
  lastDock = height;
  askedDock.delete(place);
}

export function createDockHeight(): DockHeight {
  let height = 0;
  const listeners = new Set<() => void>();
  return {
    get: () => height,
    set(next) {
      if (next === height) return;
      height = next;
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/**
 * How far above its resting place the dock rides for the keyboard library's values (`KeyboardStickyView` with
 * `offset={{ opened: lift }}`, the height negative while open): the keyboard's height less the share of the composer's
 * bottom padding hidden behind the keys. A worklet.
 */
export function composerLift(height: number, progress: number, lift: number): number {
  "worklet";
  return Math.max(0, -height - lift * progress);
}

/**
 * The keyboard's room in the conversation's list as `KeyboardChatScrollView` takes it (its `getEffectiveHeight`): the
 * height the keyboard reached, less `offset` in the share it holds of the open keyboard's height (`target`). A worklet.
 */
export function listKeyboardRoom(height: number, target: number, offset: number): number {
  "worklet";
  if (offset === 0 || target === 0) return height;
  return (height * Math.max(target - offset, 0)) / target;
}
