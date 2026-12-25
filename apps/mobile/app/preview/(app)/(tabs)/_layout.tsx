import { useGlobalSearchParams } from "expo-router";
import { useState } from "react";
import { Text as RNText, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { PEEK_AT } from "@/features/chat/peek";
import { stage } from "@/features/preview/stage";
import { type TourStep, useTour } from "@/features/preview/tour";
import { AppTabs } from "@/features/tabs/AppTabs";
import type { BarTab } from "@/features/tabs/bar";
import { PERF_BENCH } from "@/lib/perf-bench";
import { PreviewOrg } from "@/providers/org";
import { LandOn, router } from "@/ui/navigation";

/** What the bar says is waiting, in the preview. */
const COUNTS = { chats: 3, waiting: 2, along: false, onCall: false };

/** Where the preview's tabs stand. */
const BASE = "/preview";
const go = (path: string) => () => router.navigate(`${BASE}${path}` as never);
/** A tap on one of the bar's places. */
const tap = (place: BarTab) => () => stage.place?.(place);

/** How far past its end the peek's walk holds Chats: past the line where the last face of the team is up. */
const TEAM_UP = PEEK_AT + 24;
/** How long each step of the peek's walk stays (`TOURS.peek`). */
const PEEK_STEP_MS = 20000;
/** How long a sheet of the close walk rests: a picture on the slowest runner took up to ten seconds to land. */
const SHEET_REST = 14000;

/**
 * The walks, by the link's `tour`. Each step is said in the device log once done (`[perf] previewStep "<name>"`): the
 * script that takes the pictures waits for it, lets the screen settle and takes one.
 */
const TOURS: Record<string, TourStep[]> = {
  // The bar at the tabs' foot: at rest, its places aside for a list being read and back at the list's end, on each
  // place, the search open over it, typed in and left, the search opened by a link, and the menu under the home.
  bar: [
    { name: "bar-rest", ms: 3600 },
    { name: "bar-reading", ms: 4200, run: () => stage.scroll?.current?.scrollTo({ y: 420, animated: true }) },
    { name: "bar-end", ms: 4200, run: () => stage.scroll?.current?.scrollToEnd({ animated: true }) },
    { name: "bar-drive", ms: 4200, run: tap("drive") },
    { name: "bar-agents", ms: 4200, run: tap("agents") },
    { name: "bar-inbox", ms: 4200, run: tap("activity") },
    { name: "bar-chats", ms: 4200, run: tap("chats") },
    { name: "bar-search", ms: 4200, run: () => stage.search?.focus() },
    { name: "bar-typed", ms: 4200, run: () => stage.search?.type("relatório de vendas") },
    { name: "bar-left", ms: 4200, run: () => stage.search?.cancel() },
    { name: "bar-linked", ms: 4200, run: go("/search") },
    { name: "bar-linked-left", ms: 3600, run: () => stage.search?.cancel() },
    { name: "bar-menu", ms: 5000, run: () => stage.menu?.open() },
    { name: "bar-menu-closed", ms: 3600, run: () => stage.menu?.close() },
    { name: "done", ms: 0 },
  ],
  // Chats' team past its end, up from behind the field: at rest, at the list's end, then held pulled past it as a
  // finger holds it, far enough that the whole team is up, and still held a step later. Each step stays 20 s: on the
  // iOS 26 runner a picture took longer than 9, and the next step came before it.
  peek: [
    { name: "peek-rest", ms: PEEK_STEP_MS },
    { name: "peek-end", ms: PEEK_STEP_MS, run: () => stage.scroll?.current?.scrollToEnd({ animated: false }) },
    { name: "peek-pulled", ms: PEEK_STEP_MS, run: () => stage.pullPastEnd?.(TEAM_UP) },
    { name: "peek-held", ms: PEEK_STEP_MS },
    { name: "done", ms: 0 },
  ],
  // The sheets' close side by side: "New" at its two thirds and "Share" (`SheetBar`). Each rests long enough for its
  // picture on a busy runner; one closes before the next opens, quietly (no picture of that).
  close: [
    { name: "cl-new", ms: SHEET_REST, run: () => router.push("/preview/new" as never) },
    { name: "cl-new-closed", ms: 1500, run: () => router.back(), quiet: true },
    { name: "cl-share", ms: SHEET_REST, run: () => router.push("/preview/share" as never) },
    { name: "done", ms: 0 },
  ],
};

/** When a walk starts: the close walk waits for a slow runner's script to be watching before its first sheet. */
const START: Record<string, number> = { close: 5000 };

/**
 * Measuring builds only (the Simulator and emulator builds of CI: `PERF_BENCH`): tabs that stand for the app's, opened
 * with nobody at the screen (`agenteschat://preview?tour=bar`) and walked by a script, so the bar at their foot
 * (`AppTabs`, the app's own) is looked at on a real system before a build reaches anyone. A store build has none of
 * this: the route leaves for the app's start.
 */
export default function PreviewTabs() {
  return PERF_BENCH ? <Preview /> : <LandOn href="/" />;
}

function Preview() {
  const safe = useSafeAreaInsets();
  // The link's choice, kept from the first screen: moving between the preview's tabs drops it from the route.
  const { tour } = useGlobalSearchParams<{ tour?: string }>();
  const [asked] = useState(tour ?? "bar");
  const step = useTour(TOURS[asked] ?? [], START[asked]);
  return (
    <PreviewOrg>
      <AppTabs {...COUNTS} />
      <View pointerEvents="none" style={[styles.note, { top: safe.top + 2 }]}>
        <RNText allowFontScaling={false} style={styles.words}>
          {step}
        </RNText>
      </View>
    </PreviewOrg>
  );
}

const styles = StyleSheet.create({
  note: { position: "absolute", left: 60, right: 60, alignItems: "center" },
  words: { fontSize: 9, color: "#000000", backgroundColor: "#ffe14d", paddingHorizontal: 4 },
});
