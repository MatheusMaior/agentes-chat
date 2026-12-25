import { useFocusEffect } from "expo-router";
import { useCallback } from "react";
import { PERF_BENCH } from "@/lib/perf-bench";
import type { BarTab } from "../tabs/bar";

/**
 * Measuring builds only (`PERF_BENCH`): what the scripted preview (`app/preview`) reaches on the screens under the
 * bar. The first tab's list hands its scroll view here, so the script can take it to its end and hold it pulled past
 * it; a page in front hands its own (`useStageScroll`), so the script can take it under the bar.
 */
interface Scrolls {
  scrollToEnd(options?: { animated?: boolean }): void;
  scrollTo(options: { x?: number; y?: number; animated?: boolean }): void;
}

/** The menu under the home, as the preview uncovers it and puts the home back over it. */
interface Menu {
  open(): void;
  close(): void;
}

/** The search in the bar at the tabs' foot, as the preview drives it. */
interface Search {
  focus(): void;
  type(text: string): void;
  /** What the × at the field's end does while the search is open. */
  cancel(): void;
}

export const stage: {
  scroll: { current: Scrolls | null } | null;
  menu: Menu | null;
  search: Search | null;
  /** A tap on one of the places at the tabs' foot, as a finger gives it. */
  place: ((tab: BarTab) => void) | null;
  /**
   * The list under a peek held as a finger holds it, or let go (`usePullPastEnd`): held, an offset the walk sets past
   * the list's end reads as a pull, so the pictures show what a pull raises.
   */
  hold: ((on: boolean) => void) | null;
  /** Chats held this many points past its end, its team up (the preview's `PreviewRows`). */
  pullPastEnd: ((by: number) => void) | null;
} = {
  scroll: null,
  menu: null,
  search: null,
  place: null,
  hold: null,
  pullPastEnd: null,
};

/**
 * Measuring builds only: a page hands its scroll view to the preview's walk (`stage.scroll`) while it is in front, and
 * takes it back as it leaves. Nothing in any other build.
 */
export function useStageScroll(ref: { current: unknown }) {
  useFocusEffect(
    useCallback(() => {
      if (!PERF_BENCH) return;
      const scroll = ref as { current: Scrolls | null };
      stage.scroll = scroll;
      return () => {
        if (stage.scroll === scroll) stage.scroll = null;
      };
    }, [ref]),
  );
}
