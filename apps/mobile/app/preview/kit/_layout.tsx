import { type NativeStackNavigationOptions, Stack } from "expo-router";
import { useMemo } from "react";
import { PERF_BENCH } from "@/lib/perf-bench";
import { PreviewOrg } from "@/providers/org";
import {
  chatBarOptions,
  coverBarOptions,
  LandOn,
  useLargeTitleOptions,
  usePushedOptions,
  useScrollUnderPushedOptions,
} from "@/ui/navigation";
import { sheetColors } from "@/ui/palette";
import { useTheme } from "@/ui/theme";

/**
 * Measuring builds only: the app's own pieces on stand-in words, set up as the app sets its screens up (a tab root
 * under its large title, pages pushed over it with the system's bar), so a script can picture them on a real system
 * (`-perfOpen agenteschat://preview/kit`). A store build has none of this: the route leaves for the app's start.
 */
export default function PreviewKitStack() {
  return PERF_BENCH ? <KitStack /> : <LandOn href="/" />;
}

function KitStack() {
  const { colors, scheme } = useTheme();
  const large = useLargeTitleOptions();
  const pushed = usePushedOptions();
  const scrollUnder = useScrollUnderPushedOptions();
  const page = useMemo(
    (): NativeStackNavigationOptions => ({
      contentStyle: { backgroundColor: colors.bg },
      gestureEnabled: true,
      ...pushed,
      ...scrollUnder,
    }),
    [colors, pushed, scrollUnder],
  );
  const grouped = useMemo(() => ({ ...page, contentStyle: { backgroundColor: colors.grouped } }), [page, colors]);
  const sheet = useMemo(
    () => ({ headerShown: false, contentStyle: { backgroundColor: sheetColors(colors, scheme).grouped } }),
    [colors, scheme],
  );
  const chat = useMemo(() => ({ ...pushed, ...chatBarOptions }), [pushed]);
  // A page over a full-bleed cover, as the app's stack pushes You and an agent's page: the pushed bar, clear.
  const cover = useMemo(
    (): NativeStackNavigationOptions => ({
      contentStyle: { backgroundColor: colors.bg },
      gestureEnabled: true,
      ...pushed,
      ...coverBarOptions,
    }),
    [colors, pushed],
  );
  // A stand-in workspace around the whole stack: the navigator draws a bar's title and buttons in its own tree, outside
  // the screen, and the conversation's pill and the agent's tasks there read the workspace (`header`).
  return (
    <PreviewOrg>
      <Stack screenOptions={page}>
        <Stack.Screen name="index" options={{ ...large, title: "Ajustes" }} />
        <Stack.Screen name="controls" options={grouped} />
        <Stack.Screen name="chat" options={chat} />
        <Stack.Screen name="dock" options={page} />
        <Stack.Screen name="widget" options={grouped} />
        <Stack.Screen name="header" options={chat} />
        <Stack.Screen name="approval" options={page} />
        <Stack.Screen name="thread" options={chat} />
        <Stack.Screen name="team-week" options={page} />
        <Stack.Screen name="rows" options={page} />
        <Stack.Screen name="me" options={cover} />
        <Stack.Screen name="ring" options={sheet} />
      </Stack>
    </PreviewOrg>
  );
}
