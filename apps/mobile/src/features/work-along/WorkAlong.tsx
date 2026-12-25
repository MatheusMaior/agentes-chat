import { useTaskManager } from "@agenteschat/client";
import { markedPieces, markInk } from "@agenteschat/client/lib/activity";
import { taskTitle, todayStart } from "@agenteschat/client/lib/task-manager";
import type { WorkItem } from "@agenteschat/client/lib/working";
import { useIsFocused } from "expo-router";
import { NativeTabs } from "expo-router/native-tabs";
import { useMemo, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { AppState, Platform, StyleSheet, View } from "react-native";
import Animated, { Easing, SlideInDown, SlideOutDown } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { LivePause } from "@/agent/live";
import {
  CHROME_MAX_SCALE,
  FADE_OUT,
  haptics,
  POP_IN,
  Pressable,
  PressScale,
  Text,
  TextCap,
  useReducedMotion,
  useTheme,
  weights,
} from "@/ui";
import { router } from "@/ui/navigation";
import { rippleOf } from "@/ui/ripple";
import { CallLine, useCallOn } from "../calls/CallLine";
import { useWaitingItems } from "../chats/useWaitingItems";
import { chooseAction } from "../settings/parts";
import { AgentFace } from "../shared/Face";
import { useDirectory, useOrgId } from "../shared/hooks";
import { useActiveWork } from "../shared/queries";
import { askToStop, useStopper } from "../task-manager/hooks";
import {
  alongHref,
  alongRunId,
  alongStrip,
  alongStripBottom,
  alongWords,
  alongWork,
  givesWay,
  runMenuItems,
  workAlong,
} from "./logic";

/** How often the line looks again at how long each piece of work has gone on (a run shows once it is long). */
const ALONG_TICK_MS = 15_000;

const ANDROID = Platform.OS === "android";

/** The strip's height on this system (`alongStrip`): the tab roots keep as much room at their lists' end. */
export const STRIP_HEIGHT = alongStrip(Platform.OS);

/**
 * The strip's motion on Android, Material's: in on the emphasized decelerate curve over 300ms, out on the emphasized
 * accelerate one over 200ms (MotionTokens). iOS keeps its plain 200ms slide.
 */
const STRIP_IN = SlideInDown.duration(300).easing(Easing.bezier(0.05, 0.7, 0.1, 1));
const STRIP_OUT = SlideOutDown.duration(200).easing(Easing.bezier(0.3, 0, 0.8, 0.15));

/**
 * One clock for the line and for whether there is one: the tabs' layout and the line read the same moment, so the
 * layout never holds a place for a line that isn't there yet. It ticks only while something listens and the app is in
 * use; back in front it reads the time at once, as work may have grown long meanwhile.
 */
const alongClock = (() => {
  let now = Date.now();
  let timer: ReturnType<typeof setInterval> | null = null;
  let appSub: { remove(): void } | null = null;
  const listeners = new Set<() => void>();
  const tick = () => {
    now = Date.now();
    for (const l of [...listeners]) l();
  };
  // `again`: coming back from the background, the time kept is old; on the first listener it is just read.
  const follow = (again: boolean, app: string | null | undefined = AppState.currentState) => {
    const run = listeners.size > 0 && app !== "background" && app !== "inactive";
    if (run && timer === null) {
      if (again) tick();
      else now = Date.now();
      timer = setInterval(tick, ALONG_TICK_MS);
    } else if (!run && timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  };
  return {
    now: () => now,
    subscribe(listener: () => void) {
      listeners.add(listener);
      appSub ??= AppState.addEventListener("change", (state) => follow(true, state));
      follow(false);
      return () => {
        listeners.delete(listener);
        follow(false);
        if (listeners.size === 0) {
          appSub?.remove();
          appSub = null;
        }
      };
    },
  };
})();

/** The work the line may show (`alongWork`): mine to answer first, then the rest. */
function useAlongPool() {
  const mine = useWaitingItems().items;
  const work = useActiveWork();
  return useMemo(() => alongWork(work, mine), [work, mine]);
}

/** The work the line carries across the tabs, or null: the accessory and the tab roots' strip read it. */
export function useWorkAlong() {
  const pool = useAlongPool();
  return workAlong(pool, useSyncExternalStore(alongClock.subscribe, alongClock.now));
}

/**
 * Whether there is a line at all, for the tabs' layout: it changes only when a line comes or goes, so the layout (and
 * the system tab bar it draws) isn't drawn again at every tick of the line's clock.
 */
export function useHasWorkAlong(): boolean {
  const pool = useAlongPool();
  // A call this phone is in takes the line (ADR 0297): it goes with you across the tabs too.
  const call = useCallOn() !== null;
  const line = useSyncExternalStore(alongClock.subscribe, () => workAlong(pool, alongClock.now()) !== null);
  return call || line;
}

/**
 * The line that goes with you, the phone's Agora: who works and on what ("Atlas · ajudando a Ada"), with the orbit in
 * their tones, or "Theo · esperando você" a weight heavier, in the ink as Conversas' own rows (ADR 0084 §40);
 * "+2" when more are at it. A tap opens that work's place, or the task manager when there are several. A long press offers "Ver
 * passos" and "Parar" for a run the task manager shows the reader, else opens its place. `inline`: the short copy
 * beside iOS 26's folded tab bar. On Android it is Material's list item: 16 between the face and the words, the
 * system's ripple when pressed.
 */
export function WorkAlongLine({ lead, others, inline = false }: { lead: WorkItem; others: number; inline?: boolean }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const dir = useDirectory();
  const runMenu = useRunMenu();
  // Its face and orbit move only while the screen it is on shows (a tab root's strip, or the tabs under a pushed
  // screen for the accessory).
  const focused = useIsFocused();
  const agent = dir.anyAgent(lead.agentId);
  // An agent the directory doesn't know yet (just made, or gone) still reads as a sentence.
  const name = agent?.name ?? t("mobile.along.agent");
  const forName = lead.forAgentId ? dir.anyAgent(lead.forAgentId)?.name : undefined;
  const words = alongWords(t, lead, name, forName);
  // A long name or title gives way ("…"), the words between them and a short name stay whole: "Ada · ajudando o
  // Bartolomeu…".
  const pieces = markedPieces(alongWords(t, lead, name, forName, markInk));
  const runId = alongRunId(lead);
  return (
    <LivePause paused={!focused}>
      {/* The strip's height is its own at every text size: its words stop growing with it. */}
      <TextCap max={CHROME_MAX_SCALE}>
        <Pressable
          onPress={() => router.push(alongHref(lead, others))}
          onLongPress={runId ? () => void runMenu(lead, runId, words) : undefined}
          accessibilityRole="button"
          accessibilityLabel={others > 0 ? `${words}, ${t("mobile.along.more", { count: others })}` : words}
          android_ripple={rippleOf(colors.ripple)}
          style={({ pressed }) => [styles.row, inline && styles.inline, pressed && !ANDROID && styles.pressed]}
        >
          <AgentFace agentId={lead.agentId} size={24} mode={lead.waiting ? "idle" : "run"} live />
          <View style={styles.words}>
            {pieces.map((p, i) => (
              <Text
                // biome-ignore lint/suspicious/noArrayIndexKey: the pieces of one sentence, in order
                key={i}
                variant="subhead"
                numberOfLines={1}
                style={[givesWay(p) ? styles.give : styles.keep, lead.waiting && styles.waits]}
              >
                {p.text}
              </Text>
            ))}
          </View>
          {/* Its face in its aura says it works (ADR 0084 §26): after the words, only how many more. */}
          {!inline && others > 0 ? (
            <Text variant="footnote" tone="muted" style={styles.count}>
              {t("mobile.along.more", { count: others })}
            </Text>
          ) : null}
        </Pressable>
      </TextCap>
    </LivePause>
  );
}

/**
 * iOS 26's tab bar accessory: the system draws two copies, the full line over the bar and a short one beside it. It
 * reads the line itself, so its clock redraws only it.
 */
export function AccessoryLine() {
  const placement = NativeTabs.BottomAccessory.usePlacement();
  const along = useWorkAlong();
  const call = useCallOn();
  if (call) return <CallLine session={call} inline={placement === "inline"} />;
  if (!along) return null;
  return <WorkAlongLine lead={along.lead} others={along.others} inline={placement === "inline"} />;
}

/**
 * Android and iOS before 26 (no accessory there): the same line in a strip on the tab bar's top edge, on the tab roots,
 * sliding up from behind the bar. The lists keep its height at their end (`STRIP_HEIGHT`). It reads the line itself, so
 * its clock redraws only it. iOS: 48 points, raised, a hairline over it. Android: 56dp on the navigation bar's own
 * tonal surface with no divider, one block with the bar, as Material's bars are.
 */
export function AlongStrip() {
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const safe = useSafeAreaInsets();
  const along = useWorkAlong();
  const call = useCallOn();
  if (!along && !call) return null;
  return (
    <View pointerEvents="box-none" style={[styles.room, { bottom: alongStripBottom(Platform.OS, safe.bottom) }]}>
      <Animated.View
        entering={reduced ? undefined : ANDROID ? STRIP_IN : SlideInDown.duration(200)}
        exiting={reduced ? undefined : ANDROID ? STRIP_OUT : SlideOutDown.duration(200)}
        style={[
          styles.strip,
          ANDROID
            ? { backgroundColor: colors.chrome }
            : { backgroundColor: colors.raised, borderTopColor: colors.line },
        ]}
      >
        {call ? <CallLine session={call} /> : along ? <WorkAlongLine lead={along.lead} others={along.others} /> : null}
      </Animated.View>
    </View>
  );
}

/** The face's side in the bar's field, and how much more a finger has around it. */
const FACE_IN_BAR = 28;
const FACE_REACH = 8;

/**
 * In the bar at the tabs' foot (`features/tabs`), the line is the face alone of who is at work, in the aura that says so
 * (ADR 0084 §26), at the end of the search's field: a tap opens the work, or the task manager when there are several,
 * and a long press its steps and "Parar", as the line's own. What waits on you isn't work going on: the list and the
 * Inbox's dot say it. Nothing when nobody is at work. It reads its own clock, so its ticks redraw only it.
 */
export function AlongFace() {
  const { t } = useTranslation();
  const dir = useDirectory();
  const runMenu = useRunMenu();
  const reduced = useReducedMotion();
  const focused = useIsFocused();
  const pool = useAlongPool();
  const working = useMemo(() => pool.filter((w) => !w.waiting), [pool]);
  const along = workAlong(working, useSyncExternalStore(alongClock.subscribe, alongClock.now));
  if (!along) return null;
  const { lead, others } = along;
  const name = dir.anyAgent(lead.agentId)?.name ?? t("mobile.along.agent");
  const words = alongWords(t, lead, name, lead.forAgentId ? dir.anyAgent(lead.forAgentId)?.name : undefined);
  const runId = alongRunId(lead);
  return (
    <LivePause paused={!focused}>
      <Animated.View entering={reduced ? undefined : POP_IN} exiting={reduced ? undefined : FADE_OUT}>
        <PressScale
          to={0.92}
          onPress={() => router.push(alongHref(lead, others))}
          onLongPress={runId ? () => void runMenu(lead, runId, words) : undefined}
          hitSlop={FACE_REACH}
          accessibilityRole="button"
          accessibilityLabel={others > 0 ? `${words}, ${t("mobile.along.more", { count: others })}` : words}
          ripple={{ borderless: true, radius: FACE_IN_BAR / 2 + FACE_REACH / 2 }}
        >
          <AgentFace agentId={lead.agentId} size={FACE_IN_BAR} mode="run" live />
        </PressScale>
      </Animated.View>
    </LivePause>
  );
}

/**
 * A long press on the line: "Ver passos" (the task's screen) and, for who may, "Parar" with the system's confirm, from
 * the task manager's list (asked again unless it was read in the last half minute). A run that list doesn't show the
 * reader opens its place instead (`runMenuItems`).
 */
function useRunMenu() {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const dir = useDirectory();
  const tasks = useTaskManager(orgId, { since: todayStart(), enabled: false, pollMs: false });
  const { stop } = useStopper();
  return async (lead: WorkItem, runId: string, words: string) => {
    // Android's own feedback for a long press; the selection tick on iOS.
    if (ANDROID) haptics.medium();
    else haptics.selection();
    const fresh = Date.now() - tasks.dataUpdatedAt < 30_000;
    const view = fresh ? tasks.data : (await tasks.refetch()).data;
    const task = view?.tasks.find((x) => x.runId === runId);
    const items = runMenuItems(task);
    if (items.length === 0 || !task) {
      router.push(alongHref(lead, 0));
      return;
    }
    const name = dir.anyAgent(task.agentId)?.name || t("mobile.along.agent");
    chooseAction(
      words,
      items.map((item) =>
        item === "steps"
          ? {
              icon: "list" as const,
              label: t("taskManager.actions.steps"),
              onPress: () => router.push(`/task-manager/${runId}`),
            }
          : {
              icon: "stop" as const,
              label: t("taskManager.actions.stop"),
              destructive: true,
              onPress: () => askToStop(t, task, taskTitle(t, task), name, stop),
            },
      ),
      t("mobile.common.cancel"),
    );
  };
}

const styles = StyleSheet.create({
  // Android: Material's list item, 16 between the face and the words (ListTokens).
  row: { flex: 1, flexDirection: "row", alignItems: "center", gap: ANDROID ? 16 : 8, paddingHorizontal: 16 },
  inline: { paddingHorizontal: 12, gap: 8 },
  pressed: { opacity: 0.6 },
  words: { flex: 1, minWidth: 0, flexDirection: "row" },
  give: { flexShrink: 1 },
  keep: { flexShrink: 0 },
  waits: { fontWeight: ANDROID ? weights.medium : weights.semibold },
  count: { fontVariant: ["tabular-nums"] },
  // Clips the strip while it slides up from behind the tab bar.
  room: { position: "absolute", left: 0, right: 0, height: STRIP_HEIGHT, overflow: "hidden" },
  strip: ANDROID
    ? { height: STRIP_HEIGHT, flexDirection: "row" }
    : { height: STRIP_HEIGHT, borderTopWidth: StyleSheet.hairlineWidth, flexDirection: "row" },
});
