import {
  type DirectMessage,
  type LiveConsult,
  type LiveRun,
  type RunConsultation,
  type ThreadState,
  useCodingTask,
} from "@agenteschat/client";
import { activityVerb } from "@agenteschat/client/lib/activity";
import { capitalize } from "@agenteschat/client/lib/format";
import type { GroupFaceMembers } from "@agenteschat/client/lib/group-conversations";
import type { TFunction } from "i18next";
import { memo, type ReactNode, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Platform, StyleSheet, View } from "react-native";
import { LivePause } from "@/agent/live";
import { markChatOpening, PERF_BENCH } from "@/lib/perf-bench";
import { Icon, type IconName, ProviderLogo, Text } from "@/ui";
import { type CodingRoot, codingStatus } from "../../coding/logic";
import { AgentFace, Face } from "../../shared/Face";
import { GroupFace } from "../../shared/GroupFace";
import { useColors, useDirectory, useOrgId } from "../../shared/hooks";
import { useDmStatusLine } from "../../status/hooks";
import { type StatusWords, wordsOf } from "../../status/logic";
import { HeaderPill, LEAD, LEAD_AURA, LEAD_RADIUS } from "../HeaderPill";
import { workingEntries } from "../logic";
import { DmBody, DmPersonFace, NamePill } from "./HeaderWho";
import { useValueOf, type ValueStore } from "./hooks";
import { BAR_ROW, FRONT_TILE } from "./who-logic";
import { useLineConsults } from "./work-line";

const ANDROID = Platform.OS === "android";

/** "Revisor, Dev" for a screen reader, or just "Revisor" while there is no role or status (never "Revisor, ."). */
export const who = (name: string, status: StatusWords) => {
  const said = wordsOf(status);
  return said ? `${name}, ${said}` : name;
};

/** What every header pill of a conversation is handed: its presses keep their identity (`useLatest`). */
interface PillHands {
  onPress: () => void;
  /** Our counted views' width first in the bar's buttons (`pillRoom`, and a pane's bar's room). */
  leadRoom: number;
  /**
   * The bar's items on each side (`HeaderPill`'s `sides`): iOS's own bar holds one a side, the back button and "…",
   * so it stands every conversation's pill in the middle of the screen.
   */
  sides?: { left: number; right: number } | undefined;
  /** The conversation switcher ("Switch conversation"). */
  onHold: () => void;
  holdHint: string;
}

/**
 * The pills in the header (`HeaderPill`), each on its own: the header shows them outside the screen, and the
 * conversation redrawing (an agent's step, someone typing) handed the header a new element each time. Each redraws
 * when what it shows changes.
 */
interface ThreadWords extends PillHands {
  title: string;
  subtitle: string | undefined;
  label: string;
  extraActions: number;
  /** Its mark: a thread's reply, a code session's code (ADR 0215), whose pill opens its code. */
  icon?: IconName;
}

export const ThreadPill = memo(function ThreadPill({
  coding,
  readOnly = false,
  state,
  ...props
}: ThreadWords & { coding?: CodingRoot | null | undefined; readOnly?: boolean; state?: ThreadState | undefined }) {
  return coding ? (
    <CodingThreadPill root={coding} readOnly={readOnly} state={state} {...props} />
  ) : (
    <ThreadWordsPill {...props} />
  );
});

/** The line opens with "Closed" or "Archived": at the end, a narrow phone's pill cut it off. */
export const stateLed = (t: TFunction, state: ThreadState | undefined, line: string) =>
  state && state !== "open" ? `${t(`threads.status.${state}`)} · ${line}` : line;

function CodingThreadPill({
  root,
  readOnly,
  state,
  ...props
}: ThreadWords & { root: CodingRoot; readOnly: boolean; state: ThreadState | undefined }) {
  const { t } = useTranslation();
  const { data, task } = useCodingTask(useOrgId(), root.id);
  const name = useDirectory().agentById.get(root.agentId)?.name;
  if (!data || data.id !== root.id || data.threadId !== root.threadId || task.isError)
    return <ThreadWordsPill {...props} />;
  const subtitle = stateLed(t, state, codingStatus(t, data, readOnly, name));
  return (
    <ThreadWordsPill
      {...props}
      subtitle={subtitle}
      provider={data.provider}
      label={t("mobile.chat.headerChannel", { who: who(props.title, subtitle) })}
    />
  );
}

function ThreadWordsPill({
  title,
  subtitle,
  label,
  icon = "reply",
  provider,
  ...hands
}: ThreadWords & { provider?: string }) {
  if (PERF_BENCH) markChatOpening("pill");
  const c = useColors();
  const lead = useMemo(
    () => (provider ? <ProviderLogo id={provider} size="xs" /> : <Icon name={icon} size={18} color={c.muted} />),
    [c.muted, icon, provider],
  );
  return <HeaderPill lead={lead} title={title} subtitle={subtitle} label={label} {...hands} />;
}

/** What a DM's header is handed to say how the other side is and what the agent does here. */
interface DmWordsOf {
  withType: DirectMessage["with"]["type"];
  withId: string;
  /** An agent's DM: the agent. */
  agentId: string | null;
  /** Its own line (not a thread of the DM, whose pill shows while the thread loads). */
  says: boolean;
  /** An agent's role, or the right hand's line: what shows while it says nothing more. */
  roleLine: string | undefined;
  runs: LiveRun[];
  consults: LiveConsult[];
  consultData: RunConsultation[] | undefined;
}

/**
 * What a DM's header says under or after its name: an agent's step while it works here (from its runs here and the
 * questions it asks), else how the other side is (ADR 0084: an agent's presence and line, a person's status), else the
 * agent's role. `doing`: the step, while there is one.
 */
function useDmWords({ withType, withId, agentId, says, roleLine, runs, consults, consultData }: DmWordsOf) {
  const { t, i18n } = useTranslation();
  const dir = useDirectory();
  const lineConsults = useLineConsults(consults, consultData);
  const doing = useMemo(() => {
    if (!agentId || !says) return null;
    const entry = workingEntries(runs, lineConsults, (id) => dir.agentById.get(id)?.name ?? "").find(
      (e) => e.type === "agent" && e.id === agentId,
    );
    if (!entry) return null;
    return capitalize(activityVerb(t, entry.activity), i18n.language);
  }, [agentId, says, runs, lineConsults, dir.agentById, t, i18n.language]);
  const line = useDmStatusLine(says ? { type: withType, id: withId } : null, doing, agentId ? roleLine : undefined);
  return { doing, line, said: line ?? doing ?? roleLine };
}

/** Android's face beside the conversation's name: as tall as the name and its line (28 + 16), the app's tile. */
const BAR_FACE = 44;
/** Android: from that face to the words (a list item's avatar is 16 off; a face this big sits closer). */
const BAR_FACE_GAP = 12;
/**
 * A DM's face: in the glass pill (iOS's pane) round in the pill's curve; on Android's bar the app's tile (30% corners),
 * as tall as the name and its line beside it. Its aura is drawn for its side.
 */
const DM_FACE = ANDROID ? BAR_FACE : LEAD;
const DM_CORNER = ANDROID ? undefined : LEAD_RADIUS;
const DM_AURA = ANDROID ? BAR_FACE : LEAD_AURA;

/**
 * A DM's pill: who it is with and how they are (ADR 0084), an agent's presence and what it does (its step, from its
 * runs here and the questions it asks), a person's line. The face moves only while the screen shows:
 * the header is drawn outside the screen's pause (`FocusLive`), and it moved under every screen pushed over it.
 * The agent's face wears its aura while any of its tasks works (`aura`) or it works here, and its "working" badge goes:
 * one sign of work on a face, as in the lists, on every bar (ADR 0084 §26). In the glass pill (iOS's pane) its face (a
 * person's too) is round, in its sky, with its aura round around it, so both follow the pill's curve (`LEAD_RADIUS`,
 * `LEAD_AURA`); on Android's bar it is the app's tile, as tall as the name and its line beside it (`BAR_FACE`). Either
 * way in a frame the face keeps as the aura comes and goes. iOS's own bar shows a DM as `DmWho` over `DmName`.
 */
export const DmPill = memo(function DmPill({
  name,
  withType,
  withId,
  agentId,
  says,
  roleLine,
  runs,
  consults,
  consultData,
  far,
  quietBelow,
  extraActions,
  inView,
  aura,
  ...hands
}: PillHands & {
  name: string;
  withType: DirectMessage["with"]["type"];
  withId: string;
  /** An agent's DM: the agent. */
  agentId: string | null;
  /** Its own line (not a thread of the DM, whose pill shows while the thread loads). */
  says: boolean;
  /** An agent's role, or the right hand's line: what shows while it says nothing more. */
  roleLine: string | undefined;
  runs: LiveRun[];
  consults: LiveConsult[];
  consultData: RunConsultation[] | undefined;
  /** More than a screen above the end (`far`) with nothing new below (`quietBelow`): only the face stays. */
  far: ValueStore<boolean>;
  quietBelow: boolean;
  extraActions: number;
  inView: boolean;
  /** Any of the agent's tasks at work here or elsewhere (ADR 0128): its face wears its aura, as at work here. */
  aura: boolean;
}) {
  // Measuring builds only: the bar draws the pill in its own pass, right after the screen's commit (`perf-bench`).
  if (PERF_BENCH) markChatOpening("pill");
  const { t } = useTranslation();
  const c = useColors();
  // An agent's DM while it works: the pill's quiet line says what it does (its current step).
  const { doing, line } = useDmWords({ withType, withId, agentId, says, roleLine, runs, consults, consultData });
  const isFar = useValueOf(far);
  const busy = Boolean(doing);
  // The presence badge's ring is what the face stands on: the pill's glass on iOS, the bar itself on Android (its
  // opaque band, in the bars' tone).
  const ring = Platform.OS === "android" ? c.chrome : c.glassSolid;
  // The aura comes and goes with the agent's work, here at the start and end of each reply.
  const glowing = Boolean(agentId) && (aura || busy);
  const lead = useMemo(() => {
    if (!agentId)
      return (
        <Face
          who={{ type: withType, id: withId }}
          size={DM_FACE}
          live={false}
          presence
          ring={ring}
          radius={DM_CORNER}
        />
      );
    // Sized for the pill's curve, the face keeps one frame whether it wears its aura or not (`auraSize`, `inAura`):
    // its aura and its "working" badge come and go in it, and it is never made anew.
    const face = (
      <AgentFace
        agentId={agentId}
        size={DM_FACE}
        framed
        radius={DM_CORNER}
        mode={busy ? "run" : "idle"}
        presence
        ring={ring}
        live={inView}
        aura={glowing}
        auraSize={DM_AURA}
      />
    );
    // The bar draws the pill outside the screen's pause (`FocusLive`): the aura holds still while it doesn't show.
    // Always in the pause, aura or not, so the pause itself never comes and goes around the face.
    return <LivePause paused={!inView}>{face}</LivePause>;
  }, [agentId, busy, ring, inView, glowing, withType, withId]);
  return (
    <HeaderPill
      lead={lead}
      {...(ANDROID ? { leadSize: BAR_FACE, leadGap: BAR_FACE_GAP } : {})}
      title={name}
      subtitle={line ?? doing ?? roleLine}
      working={busy}
      collapsed={isFar && quietBelow}
      extraActions={extraActions}
      label={
        agentId
          ? t("mobile.chat.headerAgent", { who: who(name, line ?? doing ?? roleLine ?? "") })
          : t("mobile.chat.headerChannel", { who: who(name, line ?? "") })
      }
      {...hands}
    />
  );
});

/**
 * A channel's pill: its name, how many are in it and the first faces; a tap opens who is in it. A personal workspace's
 * group conversation (`group`, ADR 0159) leads with its agents as its face, where a DM's face is, and has no faces after
 * its name. Plain glass: the sky is an agent's, and a channel is no one agent's (one of its agents' colors read as a
 * stray tint behind the faces).
 */
export const ChannelPill = memo(function ChannelPill({
  title,
  subtitle,
  label,
  group,
  face,
  extraActions,
  locked = false,
  ...hands
}: PillHands & {
  title: string;
  subtitle: string | undefined;
  /** A private channel: a lock where a public one has its #. */
  locked?: boolean;
  label: string;
  group: { agentIds: string[]; count: number } | null;
  face: GroupFaceMembers | null;
  extraActions: number;
}) {
  if (PERF_BENCH) markChatOpening("pill");
  const c = useColors();
  // Android: the channel's "#" (a lock when private) is part of its name in the title, muted (`ChannelMark`); iOS's
  // pill leads with it.
  const lead = useMemo(
    () =>
      group ? (
        <GroupFace agentIds={group.agentIds} count={group.count} size={32} />
      ) : ANDROID ? undefined : (
        <Icon name={locked ? "lock" : "hash"} size={18} color={c.muted} />
      ),
    [c.muted, group, locked],
  );
  const mark = useMemo(() => (!group && ANDROID ? <ChannelMark locked={locked} /> : undefined), [group, locked]);
  const trailing = useMemo(
    () => (!group && !ANDROID && face ? <GroupFace {...face} size={32} /> : undefined),
    [group, face],
  );
  return (
    <HeaderPill
      lead={lead}
      mark={mark}
      title={title}
      subtitle={subtitle}
      trailing={trailing}
      extraActions={extraActions}
      label={label}
      {...hands}
    />
  );
});

/**
 * A channel's "#" (a lock when it is private) before its name in a title, quieter than the name: Android's bar title,
 * in its Title Large, and iOS's name under the bar, in its own size.
 */
function ChannelMark({ locked, size = "bar" }: { locked: boolean; size?: "bar" | "name" }) {
  const c = useColors();
  if (locked)
    return size === "bar" ? (
      <View style={styles.barMarkIcon}>
        <Icon name="lock" size={20} color={c.muted} />
      </View>
    ) : (
      <Icon name="lock" size={16} color={c.muted} />
    );
  return size === "bar" ? (
    <Text variant="title2" tone="muted" maxFontSizeMultiplier={1.2} style={styles.barMark}>
      #
    </Text>
  ) : (
    <Icon name="hash" size={16} color={c.muted} />
  );
}

/** What iOS's bar holds over a DM's name and a channel's (`DmWho`, `ChannelWho`): no pill, who it is with. */
interface WhoHands {
  onPress: () => void;
}

/**
 * Who an iOS DM is with, on the bar over its name (`DmName`): the agent's own body (`DmBody`, in its aura while it
 * works here or on any of its tasks, ADR 0128), or a person's face with their presence. The bar draws it outside the
 * screen: it moves only while the conversation shows (`inView`).
 */
export const DmWho = memo(function DmWho({
  agentId,
  inView,
  aura,
  onPress,
  ...words
}: WhoHands &
  Omit<DmWordsOf, "roleLine"> & {
    inView: boolean;
    /** Any of the agent's tasks at work (ADR 0128): its aura, as at work here. */
    aura: boolean;
  }) {
  if (PERF_BENCH) markChatOpening("pill");
  const { doing } = useDmWords({ ...words, agentId, roleLine: undefined });
  const busy = Boolean(doing);
  if (!agentId) return <DmPersonFace who={{ type: words.withType, id: words.withId }} onPress={onPress} />;
  return <DmBody agentId={agentId} busy={busy} glowing={aura || busy} inView={inView} />;
});

/**
 * An iOS DM's name and line under the bar (`NamePill`): the line says what the agent does while it works, how the
 * other side is, or the agent's role (`useDmWords`). It stays while the conversation scrolls: it is the screen's title.
 */
export const DmName = memo(function DmName({
  name,
  top,
  onPress,
  onHold,
  holdHint,
  ...words
}: DmWordsOf & {
  name: string;
  top: number;
  onPress: () => void;
  onHold: () => void;
  holdHint: string;
}) {
  const { t } = useTranslation();
  const { line, said } = useDmWords(words);
  return (
    <NamePill
      name={name}
      line={said}
      top={top}
      label={
        words.agentId
          ? t("mobile.chat.headerAgent", { who: who(name, said ?? "") })
          : t("mobile.chat.headerChannel", { who: who(name, line ?? "") })
      }
      onPress={onPress}
      onHold={onHold}
      holdHint={holdHint}
    />
  );
});

/** A single picture behind the glass name on iOS. Working agents keep their aura. */
export const ChannelWho = memo(function ChannelWho({ face, runs }: { face: GroupFaceMembers | null; runs: LiveRun[] }) {
  if (PERF_BENCH) markChatOpening("pill");
  const working = useMemo(() => runs.map((r) => r.agentId), [runs]);
  return (
    <View style={styles.portrait}>
      {face ? <GroupFace {...face} size={FRONT_TILE} working={working} header /> : null}
    </View>
  );
});

/** An iOS channel's name under the bar (`NamePill`): its "#" or lock, its name, and how many are in it ("10 members"). */
export const ChannelName = memo(function ChannelName({
  title,
  portraits,
  subtitle,
  locked,
  group,
  top,
  label,
  onPress,
  onHold,
  holdHint,
}: {
  title: string;
  portraits?: ReactNode;
  subtitle: string | undefined;
  locked: boolean;
  /** A group conversation has no "#": its agents are its face. */
  group: boolean;
  top: number;
  label: string;
  onPress: () => void;
  onHold: () => void;
  holdHint: string;
}) {
  return (
    <NamePill
      portraits={portraits}
      mark={group ? undefined : <ChannelMark locked={locked} size="name" />}
      name={title}
      line={subtitle}
      top={top}
      label={label}
      onPress={onPress}
      onHold={onHold}
      holdHint={holdHint}
    />
  );
});

const styles = StyleSheet.create({
  portrait: { height: BAR_ROW, alignItems: "center", justifyContent: "center" },
  // Android's title: the "#" a space's width before the name, in the name's line.
  barMark: { fontWeight: "400", letterSpacing: 0, marginRight: 4 },
  barMarkIcon: { marginRight: 4 },
});
