import type { ComputerQueue, LiveConsult, LiveRun, ManagedTask, QueueWaiting } from "@agenteschat/client";
import { useLocalSearchParams } from "expo-router";
import { useHeaderHeight } from "expo-router/react-navigation";
import { type ComponentRef, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Platform, Text as RNText, StyleSheet, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { barLayout, isBarVariant, workRows } from "@/features/chat/bar-layout";
import { centredRoom, pillRoom } from "@/features/chat/pill-room";
import { MenuBar } from "@/features/chat/screen/ChatHeader";
import { DmPill } from "@/features/chat/screen/pills";
import { useTour } from "@/features/preview/tour";
import { DmQueueButton } from "@/features/queue/QueueSheet";
import { PushedHeader } from "@/features/shared/parts";
import { SheetHostProvider } from "@/features/shared/SheetHost";
import { AgentTasksButton } from "@/features/task-manager/AgentTasksButton";
import type { AgentTaskView } from "@/features/task-manager/logic";
import { needsHeaderBlur } from "@/lib/nav";
import { logPerf } from "@/lib/perf-bench";
import { type HeaderAction, SCREEN_X } from "@/ui";
import { useTheme } from "@/ui/theme";

/** iOS 26's glass bar (the pill's room on iOS before it keeps its own numbers). */
const LIQUID = Platform.OS === "ios" && !needsHeaderBlur(Platform.OS, Platform.Version);

/** The stand-in agent and its DM: the kit's own stand-in name, no directory row (its face's default look). */
const AGENT = "preview-agent";
const CHANNEL = "preview-dm";
const NO_RUNS: LiveRun[] = [];
const NO_CONSULTS: LiveConsult[] = [];
const BUBBLES = ["Bom dia! O relatório de vendas está no Drive.", "Quer que eu mande para o time?"];
const noop = () => {};
const round1 = (n: number) => Math.round(n * 10) / 10;

/** What the agent has at one step of the walk. */
interface Stage {
  /** Its tasks, here and elsewhere. */
  tasks: number;
  /** How many of them work now. */
  working: number;
  /** How many wait on the reader. */
  you: number;
  /** Turns waiting for its computer. */
  queue: number;
  /** It works in this conversation (a run here). */
  here: boolean;
  /** A long name. */
  long: boolean;
}

const REST: Stage = { tasks: 4, working: 0, you: 0, queue: 0, here: false, long: false };

/** The walk, each step from `REST`; a picture is taken after each. */
const WALK: [string, Partial<Stage>][] = [
  // Four tasks in line, the computer free.
  ["rest", {}],
  // One of them runs elsewhere: the aura on the face, on both bars (today's tasks count beside it, no mark of work).
  ["working", { working: 1 }],
  // It runs here: its aura, and nothing else moves (the step is the conversation's own working line).
  ["here", { working: 1, here: true }],
  // One waits on the reader: "…" carries it in amber (today: the waiting mark).
  ["you", { you: 1 }],
  // One works while another waits on the reader: today's widest lead.
  ["working-you", { working: 1, you: 1 }],
  // No tasks, three turns waiting for the computer.
  ["queue", { tasks: 0, queue: 3 }],
  // Tasks and turns waiting for the computer at once: today draws both counts side by side.
  ["tasks-queue", { queue: 3 }],
  // How the slot cuts a long name.
  ["long", { long: true }],
];

/**
 * Measuring builds only: an agent's DM bar on iOS, as the app lays it out (`?v=menu`, the default: `MenuBar`, the
 * conversation's own bar, with the real pill, "…"'s menu and its options' rows) or as it was before (`?v=today`, to
 * compare: the agent's tasks and its computer's line drawn first in the right group, then the computer and "…"), over a
 * ruler at the screen's middle. Opened from the kit's root (`preview/kit?header=<v>`) so it has the system's back
 * button. It walks the agent through its states and, after each, measures where the pill's slot stands (the note at
 * the foot and `[perf] headerCentre`): Δ is its middle less the screen's, 0 when the bar centres it. The slot keeps
 * the width it is given, so only Δ and the pictures (the pill's glass against the bar's items) tell how the bar laid
 * it out.
 */
export default function PreviewKitHeader() {
  const params = useLocalSearchParams<{ v?: string }>();
  const v = isBarVariant(params.v) ? params.v : "menu";
  const { t } = useTranslation();
  const { colors } = useTheme();
  const { width } = useWindowDimensions();
  const inset = useSafeAreaInsets();
  const headerHeight = useHeaderHeight();
  const [stage, setStage] = useState<Stage>(REST);
  const step = useTour([
    ...WALK.map(([name, change]) => ({ name, ms: 3000, run: () => setStage({ ...REST, ...change }) })),
    { name: "done", ms: 0 },
  ]);

  // Where the agent's things stand, as the conversation's bar lays them out.
  const bar = barLayout(v, {
    agentDm: true,
    tasks: stage.tasks,
    working: stage.working,
    you: stage.you,
    queue: stage.queue,
    computer: true,
  });

  // The stand-ins: the tasks, the computer's line, a run here.
  const view = useMemo<AgentTaskView | null>(
    () =>
      stage.tasks > 0
        ? {
            rows: Array.from({ length: stage.tasks }, () => ({ task: {} as ManagedTask, here: false })),
            working: stage.working,
            waiting: stage.you,
            you: stage.you,
            stoppable: [],
          }
        : null,
    [stage.tasks, stage.working, stage.you],
  );
  const queue = useMemo<ComputerQueue | null>(
    () =>
      stage.queue > 0
        ? {
            machineId: "preview-computer",
            name: t("agentComputer.button"),
            working: [],
            waiting: Array.from({ length: stage.queue }, () => ({}) as QueueWaiting),
          }
        : null,
    [stage.queue, t],
  );
  const runs = useMemo<LiveRun[]>(
    () =>
      stage.here
        ? [{ runId: "preview-run", agentId: AGENT, channelId: CHANNEL, threadId: "", status: "running" }]
        : NO_RUNS,
    [stage.here],
  );

  // The agent and its line: the kit's stand-in names, the words of its presence.
  const name = stage.long ? "Assistente de Vendas" : "Atlas";
  const roleLine = stage.long ? `${t("presence.out")} · ${t("taskManager.wait.workLineNext")}` : t("presence.out");
  const moreLabel = t("mobile.chat.options");

  // Today's drawn views first in the right group, measured: the pill's room gives up their width (`pillRoom`).
  const [leadWidth, setLeadWidth] = useState(0);
  const lead = bar.lead.length ? (
    <View style={styles.barLead} onLayout={(e) => setLeadWidth(Math.round(e.nativeEvent.layout.width))}>
      {bar.lead.includes("tasks") && view ? <AgentTasksButton agentId={AGENT} view={view} onPress={noop} /> : null}
      {bar.lead.includes("queue") && queue ? <DmQueueButton agentId={AGENT} queue={queue} onPress={noop} /> : null}
    </View>
  ) : undefined;
  const leadRoom = bar.lead.length ? leadWidth : 0;
  // Today's buttons: the computer while no line shows, then "…", the app's sheet.
  const todayActions: HeaderAction[] = [
    ...bar.right.map(
      (): HeaderAction => ({ icon: "laptop", sf: "laptopcomputer", label: t("agentComputer.button"), onPress: noop }),
    ),
    { icon: "more", sf: "ellipsis", label: moreLabel, onPress: noop },
  ];
  // The bar's own: what has no room on it leads "…"'s menu, each saying what stays until someone acts (`workRows`):
  // the computer, free or at work in every step of the walk, says nothing under its name.
  const work = workRows(
    t,
    bar.menu,
    { agent: name, you: stage.you, computer: null, queue: stage.queue },
    { search: noop, tasks: noop, computer: noop, queue: noop },
  );

  // The pill's slot: centred between the sides, or today's room beside the buttons.
  const sides = bar.sides ?? undefined;
  const room = sides
    ? centredRoom(width - inset.left - inset.right, sides.left, sides.right, LIQUID)
    : pillRoom(width, bar.extraActions, leadRoom, LIQUID);
  const aura = bar.aura;
  const extraActions = bar.extraActions;
  const holdHint = t("mobile.chat.switchHint");
  const probe = useRef<ComponentRef<typeof View>>(null);
  const pill = useMemo(
    () => (
      // The probe: as wide as the pill's slot, the pill in its middle.
      <View ref={probe} collapsable={false}>
        <DmPill
          name={name}
          withType="agent"
          withId={AGENT}
          agentId={AGENT}
          says
          roleLine={roleLine}
          runs={runs}
          consults={NO_CONSULTS}
          consultData={undefined}
          extraActions={extraActions}
          leadRoom={leadRoom}
          sides={sides}
          aura={aura}
          inView
          onPress={noop}
          onHold={noop}
          holdHint={holdHint}
        />
      </View>
    ),
    [name, roleLine, runs, extraActions, leadRoom, sides, aura, holdHint],
  );

  // Where the slot stands once the bar has laid it out: its middle less the screen's.
  const [seen, setSeen] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => {
      probe.current?.measureInWindow((x, _y, slot) => {
        const delta = round1(x + slot / 2 - width / 2);
        setSeen(`Δ ${delta}`);
        logPerf("headerCentre", { v, step, width, x: round1(x), delta, room });
      });
    }, 700);
    return () => clearTimeout(timer);
  }, [v, step, width, room]);

  return (
    <SheetHostProvider>
      <View style={[styles.fill, { backgroundColor: colors.bg }]}>
        {v === "menu" ? (
          // The conversation's own bar on iOS (`ChatHeader`): an agent's DM, its options read as their sheet reads them.
          <MenuBar
            title={name}
            pill={pill}
            label={moreLabel}
            work={work}
            options={{ kind: "conversation", channelId: CHANNEL, agentId: AGENT, onPins: noop, onSearch: noop }}
            waiting={bar.moreBadge}
            onPress={noop}
          />
        ) : (
          <PushedHeader title={pill} plate solid={false} actions={todayActions} lead={lead} />
        )}
        <View style={[styles.messages, { paddingTop: headerHeight + 28 }]}>
          {BUBBLES.map((line) => (
            <View key={line} style={[styles.bubble, { backgroundColor: colors.plate }]}>
              <RNText style={{ color: colors.ink, fontSize: 16 }}>{line}</RNText>
            </View>
          ))}
        </View>
        {/* The screen's middle, from its top to just under the bar: where the pill's middle should stand. */}
        <View pointerEvents="none" style={[styles.ruler, { left: width / 2 - 0.5, height: headerHeight + 12 }]} />
        <View pointerEvents="none" style={[styles.note, { bottom: inset.bottom + 8 }]}>
          <RNText allowFontScaling={false} style={styles.words}>
            {`${v} · ${step} · ${seen}`}
          </RNText>
        </View>
      </View>
    </SheetHostProvider>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  messages: { gap: 8, paddingHorizontal: SCREEN_X },
  bubble: { alignSelf: "flex-start", borderRadius: 18, paddingHorizontal: 14, paddingVertical: 10, maxWidth: "80%" },
  barLead: { flexDirection: "row", alignItems: "center" },
  ruler: { position: "absolute", top: 0, width: 1, backgroundColor: "#ff2d95" },
  note: { position: "absolute", left: 16, right: 16, alignItems: "center" },
  words: { fontSize: 11, color: "#000000", backgroundColor: "#ffe14d", paddingHorizontal: 4 },
});
