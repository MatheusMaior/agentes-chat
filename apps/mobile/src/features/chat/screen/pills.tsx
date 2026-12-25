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
import { memo, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Platform } from "react-native";
import { LivePause } from "@/agent/live";
import { markChatOpening, PERF_BENCH } from "@/lib/perf-bench";
import { Icon, type IconName, ProviderLogo } from "@/ui";
import { type CodingRoot, codingStatus } from "../../coding/logic";
import { AgentFace, Face } from "../../shared/Face";
import { GroupFace } from "../../shared/GroupFace";
import { useColors, useDirectory, useOrgId } from "../../shared/hooks";
import { useDmLine } from "../../status/hooks";
import { type StatusWords, wordsOf } from "../../status/logic";
import { type BarSides, HeaderPill } from "../HeaderPill";
import { workingEntries } from "../logic";
import { PILL } from "../pill-room";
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
  sides?: BarSides | undefined;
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
 * What a DM's header says (`useDmLine`): `line` under its name, only what the face can't say, and `said`, all of it, for
 * a screen reader. `busy`: the agent works here (its runs here, the questions it asks), which its face's aura says and
 * the line at the conversation's end tells step by step.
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
  const { line, said } = useDmLine(says ? { type: withType, id: withId } : null, doing, agentId ? roleLine : undefined);
  return { busy: Boolean(doing), line, said: said ?? doing ?? roleLine };
}

/** Android's lead beside the conversation's name: as tall as a name and its line (28 + 16), the app's tile. */
const BAR_FACE = 44;
/** Android: from that lead to the words (a list item's avatar is 16 off; one this big sits closer). */
const BAR_FACE_GAP = 12;
/** Who the conversation is with, on its header: a face and a channel's members in the same tile, at the same size. */
const LEAD_SIZE = ANDROID ? BAR_FACE : PILL.lead;
/** On Android a lead of that size, closer to the name; the glass pill has its own numbers (`PILL`). */
const BIG_LEAD = ANDROID ? { leadSize: BAR_FACE, leadGap: BAR_FACE_GAP } : {};

/**
 * A DM's title: who it is with, and under the name only what their face can't say (ADR 0084, addendum of 2026-12-22):
 * an agent's own line, that it waits for you or is away; a person's own line. The face moves only while the screen
 * shows: the header is drawn outside the screen's pause (`FocusLive`), and it moved under every screen pushed over it.
 * The agent's face wears its aura while any of its tasks works (`aura`) or it works here, and its "working" badge goes:
 * one sign of work on a face, as in the lists, on every bar (ADR 0084 §26), in a frame the face keeps as the aura comes
 * and goes.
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
  extraActions,
  inView,
  aura,
  ...hands
}: PillHands &
  DmWordsOf & {
    name: string;
    extraActions: number;
    inView: boolean;
    /** Any of the agent's tasks at work here or elsewhere (ADR 0128): its face wears its aura, as at work here. */
    aura: boolean;
  }) {
  // Measuring builds only: the bar draws the pill in its own pass, right after the screen's commit (`perf-bench`).
  if (PERF_BENCH) markChatOpening("pill");
  const { t } = useTranslation();
  const c = useColors();
  const { busy, line, said } = useDmWords({
    withType,
    withId,
    agentId,
    says,
    roleLine,
    runs,
    consults,
    consultData,
  });
  // The presence badge's ring is what the face stands on: the pill's glass on iOS, the bar itself on Android (the
  // page's color).
  const ring = ANDROID ? c.bg : c.glassSolid;
  // The aura comes and goes with the agent's work, here at the start and end of each reply.
  const glowing = Boolean(agentId) && (aura || busy);
  const lead = useMemo(() => {
    if (!agentId)
      return <Face who={{ type: withType, id: withId }} size={LEAD_SIZE} live={false} presence ring={ring} />;
    // Sized for its aura, the face keeps one frame whether it wears it or not (`auraSize`, `inAura`): its aura and its
    // "working" badge come and go in it, and it is never made anew.
    const face = (
      <AgentFace
        agentId={agentId}
        size={LEAD_SIZE}
        framed
        mode={busy ? "run" : "idle"}
        presence
        ring={ring}
        live={inView}
        aura={glowing}
        auraSize={LEAD_SIZE}
      />
    );
    // The bar draws the pill outside the screen's pause (`FocusLive`): the aura holds still while it doesn't show.
    // Always in the pause, aura or not, so the pause itself never comes and goes around the face.
    return <LivePause paused={!inView}>{face}</LivePause>;
  }, [agentId, busy, ring, inView, glowing, withType, withId]);
  return (
    <HeaderPill
      lead={lead}
      {...BIG_LEAD}
      title={name}
      subtitle={line}
      extraActions={extraActions}
      label={t(agentId ? "mobile.chat.headerAgent" : "mobile.chat.headerChannel", { who: who(name, said ?? "") })}
      {...hands}
    />
  );
});

/**
 * A channel's title: its members in one tile (`GroupFace`, whoever works there in their aura) and its name, nothing
 * more; a tap opens who is in it, which is where how many they are is said. A private one has a small lock after its
 * name. A channel whose members aren't known here (one read without being in it) leads with its "#" or its lock. A
 * personal workspace's group conversation (ADR 0159) is the same.
 */
export const ChannelPill = memo(function ChannelPill({
  title,
  label,
  face,
  runs,
  inView,
  extraActions,
  locked = false,
  ...hands
}: PillHands & {
  title: string;
  /** A private channel. */
  locked?: boolean;
  label: string;
  face: GroupFaceMembers | null;
  /** Its agents at work here. */
  runs: LiveRun[];
  inView: boolean;
  extraActions: number;
}) {
  if (PERF_BENCH) markChatOpening("pill");
  const c = useColors();
  const members = face && face.count > 0 ? face : null;
  const working = useMemo(() => runs.map((r) => r.agentId), [runs]);
  const lead = useMemo(
    () =>
      members ? (
        <LivePause paused={!inView}>
          <GroupFace agentIds={members.agentIds} personIds={members.personIds} size={LEAD_SIZE} working={working} />
        </LivePause>
      ) : (
        <Icon name={locked ? "lock" : "hash"} size={18} color={c.muted} />
      ),
    [c.muted, inView, locked, members, working],
  );
  return (
    <HeaderPill
      lead={lead}
      {...(members ? BIG_LEAD : {})}
      title={title}
      mark={members && locked ? "lock" : undefined}
      extraActions={extraActions}
      label={label}
      {...hands}
    />
  );
});
