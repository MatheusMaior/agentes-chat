import type { HeaderAction } from "@/ui/headerActions";
import { CHROME_MAX_SCALE, type OS } from "../../ui/type-scale";

/** A tab's main action belongs in the bar, clear of previews, badges and file controls even at large text sizes. */
export function tabCreateAction(action: Pick<HeaderAction, "label" | "onPress" | "disabled" | "menu">): HeaderAction {
  return { icon: "plus", sf: "plus", ...action };
}

/**
 * Whether a tab's list keeps its own room under the bar: Conversas, whose title is drawn (`LargeTitleScreen`'s
 * `drawnTitle`). On iOS the tabs' library hands the insets of a tab's first list to the system, which counted the bar's
 * height again: back at its top, the list rested a whole bar too low. On Android the same word is about its own bar.
 */
export function keepsOwnInsets(os: OS, tab: string): boolean {
  return os === "ios" && tab === "(chats)";
}

/**
 * Material's native labels are in sp and have no maxFontSizeMultiplier. Let them grow with the system up to the
 * kit's chrome limit and the space in a tab (64 dp at normal size for "Conversas"). Keep both states the same size
 * so the neighbouring labels stay put when selecting a tab.
 */
export function androidTabLabels(colors: { muted: string; ink: string }, tabWidth: number, fontScale: number) {
  const limit = Math.min(CHROME_MAX_SCALE, Math.max(1, tabWidth / 64));
  const fontSize = 12 * Math.min(1, limit / fontScale);
  return {
    default: { color: colors.muted, fontSize, fontFamily: "sans-serif-medium" },
    selected: { color: colors.ink, fontSize },
  };
}
