import type { OS } from "./type-scale";

/**
 * A large title that scrolls away (`LargeTitleScreen`, `PushedLargeTitle`): it fades out over the first `gone` points
 * of scroll while the bar's own title fades in, and it never rests half faded, as the system's large titles don't.
 * Pure, so the tests read the rule.
 */

/**
 * How a large title folds into the bar: the scroll (from rest) by which it has faded out under the bar, and the stretch
 * over which the bar's own title fades in as it leaves.
 */
export interface TitleFold {
  gone: number;
  barFrom: number;
  barTo: number;
}

/**
 * iOS: as the system's large titles. Android: Material 3's medium flexible app bar, whose 48 points under the 64-point
 * bar (the large title's line and its room) fold into it, the bar's title coming in over the second half.
 */
const FOLDS: Record<OS, TitleFold> = {
  ios: { gone: 40, barFrom: 28, barTo: 48 },
  android: { gone: 48, barFrom: 24, barTo: 48 },
};

/**
 * Whether a tab's large title is the system's own: on iOS, unless it is drawn with the art behind it, or the screen is
 * in a pane, which has no navigation bar to hold it (ADR 0212). Android's bar has none.
 */
export const systemHoldsTitle = (os: OS, { drawn, inPane }: { drawn: boolean; inPane: boolean }) =>
  os === "ios" && !drawn && !inPane;

/** The fold on `os`. */
export const titleFold = (os: OS): TitleFold => FOLDS[os];

/** iOS's fold (`titleFold("ios")`): the scroll by which the large title has faded out under the bar. */
export const TITLE_GONE = FOLDS.ios.gone;
/** iOS's fold: the bar's title fades in over this stretch, as the large title leaves. */
export const BAR_TITLE_FROM = FOLDS.ios.barFrom;
export const BAR_TITLE_TO = FOLDS.ios.barTo;

/**
 * Where a scroll that came to rest at `at` (points from rest, as `useCoverScroll`'s `y`) goes on: the nearer of the
 * title whole (0) and the title gone (`gone`, the fold's) when it stopped with the title half faded, else null (it
 * stays). `end` is how far from rest the list can scroll at all: one too short to fold the title away stays where it
 * ends.
 */
export function titleSnap(at: number, end: number, gone = TITLE_GONE): number | null {
  if (!(at > 0.5 && at < gone - 0.5)) return null;
  if (!(end >= gone)) return null;
  return at < gone / 2 ? 0 : gone;
}
