import {
  type CodeSession,
  codeSessionOf,
  fileConversationOf,
  type LiveConsult,
  type LiveRun,
  useArtifact,
  useCodeSession,
} from "@agenteschat/client";
import { joinNames } from "@agenteschat/client/lib/format";
import { groupFaceOf } from "@agenteschat/client/lib/group-conversations";
import { issueWorkOf, taskConversationOf } from "@agenteschat/client/lib/issues";
import { textOrMedia } from "@agenteschat/client/lib/media";
import { isPersonal } from "@agenteschat/client/lib/workspace-mode";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Platform, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { markChatOpening, PERF_BENCH } from "@/lib/perf-bench";
import { useOrg } from "@/providers/org";
import { type HeaderAction, type HeaderMenuItem, PressScale, TOUCH } from "@/ui";
import { router } from "@/ui/navigation";
import { usePane } from "@/ui/pane";
import { useCallEntry } from "../../calls/entry";
import { threadTitle } from "../../chats/logic";
import { sessionBranch, sessionCodeHref, sessionStateKey } from "../../coding/logic";
import { useSessionMenu } from "../../coding/menu";
import { DmQueueButton, QueueButton, useAgentsQueue, useOpenQueue } from "../../queue/QueueSheet";
import { GroupFace } from "../../shared/GroupFace";
import { type Directory, useOrgId } from "../../shared/hooks";
import { previewOf } from "../../shared/logic";
import { useMoreMembers } from "../../shared/MoreMembers";
import { PushedHeader } from "../../shared/parts";
import { AgentTasksButton, useDmAgentTasks } from "../../task-manager/AgentTasksButton";
import { agentTasksHref } from "../../task-manager/logic";
import { barLayout, moreMenu, workRows } from "../bar-layout";
import { DmComputerWords, dmComputerAction, openDmComputer } from "../DmComputerButton";
import { useGroupConversation } from "../GroupCover";
import { useRowMeId } from "../row-data";
import { optionMenuItem, useChannelOptionRows, useThreadOptionRows } from "../sheets";
import { MemberButton } from "./HeaderWho";
import { useLatest } from "./hooks";
import { ChannelName, ChannelPill, ChannelWho, DmName, DmPill, DmWho, stateLed, ThreadPill, who } from "./pills";
import type { ChatData } from "./useChatData";
import type { ChatRows } from "./useChatRows";
import type { ConversationActions, ConversationOptionsOf } from "./useConversationActions";
import type { FollowEnd } from "./useFollowEnd";
import { ANDROID_TILE, channelPortrait, nameTopOf } from "./who-logic";

const IOS = Platform.OS === "ios";

/** No work handed to the header's pill (a channel's, a thread's, a person's DM): the same lists each time. */
const NO_RUNS: LiveRun[] = [];
const NO_LINE: LiveConsult[] = [];
/** Android: room between the members and "⋮". */
const MEMBERS_END = 8;

/**
 * A code session's line under its name (ADR 0215): its state in words and its branch once its worktree stands, as the
 * web's header says them (the branch without its agent's prefix: the room is the pill's).
 */
function codeSessionLine(t: ReturnType<typeof useTranslation>["t"], s: CodeSession) {
  const state = sessionStateKey(s);
  return [state.pr !== null ? t(state.key, { number: state.pr }) : t(state.key), sessionBranch(s)]
    .filter(Boolean)
    .join(" · ");
}

/**
 * The conversation's title and the line under it, from where it is (a channel, a DM, a thread, a task's, a file's, a
 * code session's).
 */
export function useChatTitle({
  threadId,
  orgId,
  t,
  dir,
  data,
}: {
  threadId: string | null;
  orgId: string;
  t: ReturnType<typeof useTranslation>["t"];
  dir: Directory;
  data: Pick<
    ChatData,
    "channel" | "dm" | "dmAgentId" | "isThread" | "list" | "mission" | "rightHand" | "roster" | "thread"
  >;
}) {
  const { channel, dm, dmAgentId, isThread, list, mission, rightHand, roster, thread } = data;
  const { org } = useOrg();
  const groupConversation = Boolean(channel && isPersonal(org) && groupFaceOf(channel));
  // ── Header ──
  // The header is glass over the conversation: the system's
  // back and "…" circles, and in the middle a pill with who or where, its sky and what the agent is doing. On Android
  // it is Material 3's top app bar: the back arrow, the face with the name and its line, then the icon buttons.
  const info = thread.data;
  // A task's work thread: its root was written by the server in one language ("Issue #1: …"); the card's
  // number and title, in the reader's.
  const root = isThread ? list.find((m) => m.id === threadId) : undefined;
  const rootWork = issueWorkOf(root?.meta);
  // A task's conversation (ADR 0145): "Conversa da tarefa", the task under it.
  const rootTask = taskConversationOf(root?.meta);
  // A live file's (ADR 0199): "Canvas conversation", who took part under it (the file's name until someone writes).
  const rootFile = fileConversationOf(root?.meta);
  const fileTalk = useArtifact(orgId, rootFile?.artifactId ?? null).data?.conversation;
  // A code session's (ADR 0215): its name, and its project under it. The bar reads the session itself (its name as
  // renamed, its state and branch), so a change of state redraws the bar alone.
  const rootCode = codeSessionOf(root?.meta);
  const title = isThread
    ? rootTask
      ? t("issues.conversation.title")
      : rootFile
        ? t(`live.conversation.title.${rootFile.kind}`)
        : rootCode
          ? rootCode.title
          : rootWork
            ? t("issues.open", { number: rootWork.number, title: rootWork.title })
            : info
              ? // A thread on a GIF or a sticker has no words of its own to title it (ADR 0091).
                threadTitle(info) ||
                previewOf(root ? textOrMedia(t, root.body, root.meta) : "") ||
                t("mobile.chat.thread")
              : ""
    : dm
      ? dm.with.name
      : channel
        ? // A personal workspace's group conversation goes by its name as written (ADR 0159), from a server that
          // keeps it so.
          groupConversation
          ? channel.name
          : `#${channel.name}`
        : "";
  const agentsHere = (roster.data ?? []).filter((r) => r.type === "agent").length;
  const line = isThread
    ? rootTask
      ? `#${rootTask.number} · ${rootTask.title}`
      : rootFile
        ? fileTalk?.participants.length
          ? joinNames(fileTalk.participants.map(dir.nameOf).filter(Boolean), t)
          : rootFile.title || undefined
        : rootCode
          ? rootCode.repo
          : info
            ? info.channelKind === "dm"
              ? // A DM's channel name is internal ("dm-…"): the thread says who it is with.
                t(
                  mission
                    ? "mobile.chat.missionWith"
                    : info.state === "closed"
                      ? "mobile.chat.closedThreadWith"
                      : "mobile.chat.threadWith",
                  { name: dm?.with.name ?? "" },
                )
              : t(
                  mission
                    ? "mobile.chat.missionIn"
                    : info.state === "closed"
                      ? "mobile.chat.closedThreadIn"
                      : "mobile.chat.threadIn",
                  {
                    channel: info.channelName,
                  },
                )
            : undefined
    : dmAgentId
      ? rightHand
        ? // Its presence leads the line on the phone's bar: "acts with your permissions" after it was cut mid-word,
          // and the greeting atop the DM says it.
          t("rightHand.label")
        : dir.agentById.get(dmAgentId)?.role || undefined
      : channel && roster.data
        ? // People and agents counted apart: "1 pessoa · 3 agentes", never "4 membros · 3 agentes".
          `${t("mobile.chat.people", { count: roster.data.length - agentsHere })} · ${t("mobile.chat.agentsHere", { count: agentsHere })}`
        : undefined;
  // "Closed thread in #eng" says it itself; every other line of a thread that isn't open is led by its state.
  const saysClosed = info?.state === "closed" && !mission && !rootTask && !rootFile && !rootCode;
  const subtitle = isThread && line && !saysClosed ? stateLed(t, info?.state, line) : line;
  // The ⋯ of a DM with a person says how they appear (`ConversationOptions`), their line in a card under it.
  const personDm = dm && !dmAgentId && !isThread ? dm.with.id : null;
  return { codeId: rootCode?.sessionId ?? null, info, personDm, rootFile, rootTask, subtitle, title };
}

/**
 * The conversation's bar: its pill (who or where, its sky and what the agent does) and its buttons. On its own: what
 * only the bar shows (the computer's words, the queue, the agent's tasks, its buttons' width) redraws the bar alone.
 *
 * Outside a pane every conversation's bar has "…" as its only button (`MenuBar`): what had a button of its own (an
 * agent's tasks and its computer, a channel's search and its computer's line, a code session's computer) leads "…"'s
 * menu, and the options its sheet listed follow; while a task waits on the reader "…" carries the count in amber. A
 * person's DM and a thread had nothing but "…": it stays the app's sheet. On iOS the bar is the system's back button,
 * the pill and "…", one item a side, so it stands the pill in the middle of the screen (`ONE_A_SIDE`), each row saying
 * how it stands; on Android it is Material 3's top app bar, the title at its start and "⋮" at its end, its menu
 * Material's (`BarMenu`). In a pane's bar (ADR 0212: ours, which centres the pill by itself) they stay buttons, "…" the
 * app's sheet.
 */
export function ChatHeader({
  channelId,
  sliding,
  threadId,
  title,
  subtitle,
  codeId,
  info,
  isThread,
  dm,
  dmAgentId,
  channel,
  roster,
  member,
  runs,
  lineBase,
  consultData,
  far,
  unseen,
  focused,
  peeking,
  searchPlace,
  options,
  openOptions,
  openMembers,
  openSearch,
  onHoldPill,
  leavePlace,
}: Pick<ChatData, "isThread" | "dm" | "dmAgentId" | "channel" | "roster" | "member" | "runs" | "focused" | "peeking"> &
  Pick<ChatRows, "lineBase" | "consultData"> &
  Pick<FollowEnd, "far" | "unseen"> & {
    channelId: string;
    sliding: boolean;
    threadId: string | null;
    title: string;
    subtitle: string | undefined;
    /** The code session this thread is (ADR 0215), if it is one's. */
    codeId: string | null;
    info: ChatData["thread"]["data"];
    searchPlace: ConversationActions["searchPlace"];
    /** What the conversation's options are about: iOS's "…" menu lists them as its sheet does. */
    options: ConversationOptionsOf;
    openOptions: () => void;
    openMembers: () => void;
    openSearch: () => void;
    onHoldPill: () => void;
    leavePlace: () => void;
  }) {
  // Measuring builds only: where the bar's part of the screen's first render starts (`perf-bench`).
  if (PERF_BENCH) markChatOpening("header");
  const { t } = useTranslation();
  const orgId = useOrgId();
  // Outside a pane, "…" alone holds what had a button (`MenuBar`), on both platforms; iOS's own bar also stands the
  // pill in the middle: back · pill · "…".
  const pane = usePane();
  const insets = useSafeAreaInsets();
  const menuBar = pane === null;
  const centred = IOS && menuBar;
  // iOS's own bar, a DM's and a channel's: who it is with on the bar (`DmWho`, `ChannelWho`), its name and line in a
  // pill under it (`DmName`, `ChannelName`). A thread, a code session and a pane's bar keep the pill. The conversation
  // keeps the room under the bar for the name by the same rule (`nameDropOf`, `ChatScreen`).
  const whoBar = centred && !isThread;
  // A code session's conversation (ADR 0215): the session's name and its state and branch in the pill, which opens its
  // code (its mark the code's); in the bar its agent's computer (where it shows what it builds) and the session's "…"
  // (outside a pane the computer leads the session's menu). One button besides "…" at most: with two, the pill kept
  // room for a few letters of the name on a 393-point phone.
  const codeQuery = useCodeSession(orgId, codeId);
  const codeSession = codeQuery.data ?? null;
  const codeMore = useSessionMenu(codeSession);
  const [codeComputerWords, setCodeComputerWords] = useState<string | null>(null);
  const [codeComputerLine, setCodeComputerLine] = useState<string | null>(null);
  // Its agent's run here says "working" at once; when it ends, the session is read again for what came of it.
  const codeBusy = codeId !== null && runs.length > 0;
  const refetchCode = codeQuery.refetch;
  useEffect(() => {
    if (codeId && !codeBusy) void refetchCode();
  }, [codeId, codeBusy, refetchCode]);
  const pillTitle = codeSession?.title ?? title;
  const pillSubtitle = codeSession
    ? stateLed(t, info?.state, codeSessionLine(t, codeBusy ? { ...codeSession, work: "working" } : codeSession))
    : subtitle;
  const pressCode = useLatest(() => {
    if (!codeId) return;
    leavePlace();
    router.push(sessionCodeHref(codeId) as never);
  });
  // The computer this conversation's agents share, while turns wait for it: the bar's way into its line.
  const queueAgents = useMemo(
    () => (dmAgentId ? [dmAgentId] : (roster.data ?? []).filter((r) => r.type === "agent").map((r) => r.id)),
    [dmAgentId, roster.data],
  );
  const { machineId: queueMachineId, queue: barQueue } = useAgentsQueue(queueAgents);
  const openQueue = useOpenQueue();
  const queueShown = Boolean(queueMachineId && barQueue?.waiting.length && !isThread);
  // An agent's DM header counts its tasks, here and elsewhere (ADR 0128); a tap opens them, pushed like a thread.
  const agentTasks = useDmAgentTasks(member && !isThread ? dmAgentId : null);
  const holdHint = t("mobile.chat.switchHint");
  // The pill is drawn in the header, outside this screen: a new element for each of its redraws drew the header again.
  // It is made anew only when what it shows changes (`ThreadPill`, `DmPill`, `ChannelPill`), and its presses keep
  // their identity, reading the screen as it is when pressed.
  const pressOptions = useLatest(openOptions);
  const pressMembers = useLatest(openMembers);
  const pressAgent = useCallback(() => {
    if (dmAgentId) router.push(`/agent/${dmAgentId}`);
  }, [dmAgentId]);
  const pillKind = isThread && info ? "thread" : dm ? "dm" : channel ? "channel" : null;
  // An agent's DM says what the agent does from the work here: only its pill is handed that work.
  const pillRuns = pillKind === "dm" && dmAgentId ? runs : NO_RUNS;
  const pillConsults = pillKind === "dm" && dmAgentId ? lineBase : NO_LINE;
  // What stands in a pane's bar beside "…", which the pill makes room for: our counted views first, as wide as they lay
  // out (`barLead`, measured), then the system's buttons (the computer, search). Outside a pane they are rows of "…"'s
  // menu, the computer's saying how it stands for people (`computerLine`, `STANDING`).
  const [computerWords, setComputerWords] = useState<string | null>(null);
  const [computerLine, setComputerLine] = useState<string | null>(null);
  const queueInBar = Boolean(queueShown && barQueue && queueMachineId);
  const tasksInBar = Boolean(dmAgentId && agentTasks);
  const [leadWidth, setLeadWidth] = useState(0);
  const leadRoom = queueInBar || tasksInBar ? leadWidth : 0;
  const computerInBar = Boolean(dmAgentId && !isThread && computerWords && !queueInBar);
  const dmExtra = computerInBar ? 1 : 0;
  const channelExtra = searchPlace ? 1 : 0;
  const codeComputer = codeSession && codeComputerWords ? codeSession.agentId : null;
  const threadExtra = channelExtra + (codeComputer ? 1 : 0);
  // iOS's bar (`barLayout`): one item a side, so the pill stands in the middle of the screen; what has no room on it
  // leads "…"'s menu, the agent's tasks whatever their count (whoever reads its DM sees them), and "…" carries what
  // waits on the reader. On every bar the agent's face wears its aura while any of its tasks works (ADR 0084 §26).
  const layout = barLayout("menu", {
    agentDm: Boolean(dmAgentId && member && !isThread),
    tasks: agentTasks?.rows.length ?? 0,
    working: agentTasks?.working ?? 0,
    you: agentTasks?.you ?? 0,
    queue: queueInBar && barQueue ? barQueue.waiting.length : 0,
    computer: Boolean((dmAgentId && !isThread && computerWords) || codeComputer),
    search: Boolean(searchPlace && !dm),
  });
  const sides = centred ? (layout.sides ?? undefined) : undefined;
  const aura = layout.aura;
  // How many are in it, in words ("10 members"), as the channel's settings say it.
  const me = useRowMeId();
  const face = useMemo(
    () => (pillKind === "channel" && channel ? channelPortrait(channel, roster.data, me) : null),
    [channel, pillKind, roster.data, me],
  );
  const total =
    roster.data?.length ??
    (face && channel?.agentCount !== undefined && channel.personCount !== undefined ? face.count + 1 : undefined);
  const more = useMoreMembers(channelId, channel?.name ?? "", face, openMembers);
  const pressFace = useLatest(more?.open ?? openMembers);
  const hereLine = total !== undefined ? t("channel.memberCount", { count: total }) : undefined;
  // A personal workspace's group conversation (ADR 0159), from a server that lists its agents: its agents as its face
  // and who is in it under its name ("Você, Ana, Teo e Rita"), as the web's header.
  const groupTalk = useGroupConversation(channel, roster.data);
  const group = useMemo(
    () => (groupTalk ? { agentIds: groupTalk.agentIds, count: groupTalk.count } : null),
    [groupTalk],
  );
  const groupLine = groupTalk?.who;
  // Keep the title clear of the single picture before Android's menu.
  const barMembers = !IOS && menuBar && !group ? face : null;
  const membersRoom = barMembers ? TOUCH + MEMBERS_END : 0;
  // Reading far up, a DM's pill closes to the face (the screen is the messages); a new reply opens it again.
  const quietBelow = unseen.messages === 0;
  const pillInView = focused || peeking;
  const coding = options.kind === "thread" ? options.coding : null;
  const readOnly = options.kind === "thread" && !!options.readOnly;
  const pill = useMemo(
    () =>
      pillKind === "thread" ? (
        <ThreadPill
          coding={coding}
          readOnly={readOnly}
          state={info?.state}
          title={pillTitle}
          subtitle={pillSubtitle}
          onPress={codeId ? pressCode : pressOptions}
          icon={codeId ? "code" : "reply"}
          extraActions={menuBar ? 0 : threadExtra}
          leadRoom={leadRoom}
          sides={sides}
          onHold={onHoldPill}
          holdHint={holdHint}
          label={t(codeId ? "mobile.coding.pill" : "mobile.chat.headerChannel", {
            who: who(pillTitle, pillSubtitle ?? ""),
          })}
        />
      ) : pillKind === "dm" && dm ? (
        <DmPill
          name={dm.with.name}
          withType={dm.with.type}
          withId={dm.with.id}
          agentId={dmAgentId}
          says={!isThread}
          roleLine={subtitle}
          runs={pillRuns}
          consults={pillConsults}
          consultData={consultData}
          far={far}
          quietBelow={quietBelow}
          extraActions={menuBar ? 0 : dmExtra}
          leadRoom={leadRoom}
          sides={sides}
          aura={aura}
          inView={pillInView}
          onPress={dmAgentId ? pressAgent : pressOptions}
          onHold={onHoldPill}
          holdHint={holdHint}
        />
      ) : pillKind === "channel" && channel ? (
        <ChannelPill
          title={channel.name}
          locked={channel.visibility === "private"}
          subtitle={groupLine ?? hereLine}
          group={group}
          face={face}
          onPress={pressMembers}
          extraActions={menuBar ? 0 : channelExtra}
          leadRoom={leadRoom + membersRoom}
          sides={sides}
          onHold={onHoldPill}
          holdHint={holdHint}
          // A channel's pill opens who is in it, and says so (its "…" holds the options).
          label={t("mobile.chat.headerMembers", { who: who(title, subtitle ?? "") })}
        />
      ) : null,
    [
      pillKind,
      title,
      subtitle,
      pillTitle,
      pillSubtitle,
      coding,
      readOnly,
      info?.state,
      codeId,
      pressCode,
      threadExtra,
      pressOptions,
      onHoldPill,
      holdHint,
      t,
      dm,
      dmAgentId,
      isThread,
      pillRuns,
      pillConsults,
      consultData,
      far,
      quietBelow,
      dmExtra,
      pillInView,
      pressAgent,
      channel,
      hereLine,
      group,
      groupLine,
      face,
      pressMembers,
      channelExtra,
      menuBar,
      leadRoom,
      sides,
      aura,
      membersRoom,
    ],
  );
  const working = whoBar && pillKind === "channel" ? runs : NO_RUNS;
  // The whole picture sits behind the name. UIKit owns only the touch target above it.
  const layered = whoBar && pillKind === "channel" && !peeking;
  const memberButton = useMemo(
    () => (layered ? <MemberButton onPress={pressFace} onHold={onHoldPill} label={more?.label} /> : null),
    [layered, pressFace, onHoldPill, more?.label],
  );
  const whoPill = useMemo(
    () =>
      !whoBar ? null : pillKind === "dm" && dm ? (
        <DmWho
          agentId={dmAgentId}
          withType={dm.with.type}
          withId={dm.with.id}
          says={!isThread}
          runs={pillRuns}
          consults={pillConsults}
          consultData={consultData}
          inView={pillInView}
          aura={aura}
          onPress={pressOptions}
        />
      ) : pillKind === "channel" && channel ? (
        <ChannelWho face={face} runs={working} />
      ) : null,
    [
      whoBar,
      pillKind,
      dm,
      dmAgentId,
      isThread,
      pillRuns,
      pillConsults,
      consultData,
      pillInView,
      aura,
      pressOptions,
      channel,
      face,
      working,
    ],
  );
  // An agent's DM also opens its tasks (ADR 0128), pushed like a thread (a button while it has some in a pane; a row of
  // "…"'s menu whatever their count everywhere else), and its computer (as the web's DM header) for whoever may
  // watch it: one entry, the line while turns wait for the computer (the way on to it inside), else the computer.
  const dmComputer = dmAgentId && !isThread ? { agentId: dmAgentId, onOpen: leavePlace } : undefined;
  const openTasks = () => {
    if (!dmAgentId) return;
    leavePlace();
    router.push(agentTasksHref(dmAgentId, { channelId, threadId }));
  };
  const hasBar = Boolean((isThread && info) || dm || channel);
  const nameTop = nameTopOf(insets.top, layered);
  const namePill =
    !whoBar || peeking || !hasBar ? null : pillKind === "dm" && dm ? (
      <DmName
        name={dm.with.name}
        withType={dm.with.type}
        withId={dm.with.id}
        agentId={dmAgentId}
        says={!isThread}
        roleLine={subtitle}
        runs={pillRuns}
        consults={pillConsults}
        consultData={consultData}
        top={nameTop}
        onPress={dmAgentId ? pressAgent : pressOptions}
        onHold={onHoldPill}
        holdHint={holdHint}
      />
    ) : pillKind === "channel" && channel ? (
      <ChannelName
        portraits={layered ? whoPill : null}
        title={channel.name}
        subtitle={hereLine ?? groupLine}
        locked={channel.visibility === "private"}
        group={Boolean(group)}
        top={nameTop}
        label={t("mobile.chat.headerMembers", { who: who(title, subtitle ?? "") })}
        onPress={pressMembers}
        onHold={onHoldPill}
        holdHint={holdHint}
      />
    ) : null;
  const membersLead = barMembers ? (
    <View style={styles.barMembers} aria-hidden={Boolean(pill) && !more}>
      <PressScale
        onPress={pressFace}
        accessibilityRole="button"
        accessibilityLabel={more?.label ?? t("mobile.chat.headerMembers", { who: who(title, subtitle ?? "") })}
        ripple={{ borderless: true }}
        style={styles.memberTarget}
        contentStyle={styles.center}
      >
        <GroupFace {...barMembers} size={ANDROID_TILE} />
      </PressScale>
    </View>
  ) : undefined;
  // Outside a pane what has no room on the bar leads "…"'s menu, each saying under its name only what stays until
  // someone acts (`workRows`: iOS's rows show it; Material's menu rows are one line): what waits on the reader, how the
  // computer stands for people, its line.
  // A DM's or a voice channel's call (ADR 0297), first in "…" where calls are on; in a pane, a button of the bar.
  const callEntry = useCallEntry({
    channelId,
    thread: isThread,
    dm: Boolean(dm),
    voice: Boolean((channel as { voice?: boolean } | undefined)?.voice),
    agentId: dmAgentId,
  });
  const work0 =
    menuBar && hasBar
      ? workRows(
          t,
          layout.menu,
          {
            agent: dm?.with.name ?? "",
            you: agentTasks?.you ?? 0,
            computer: codeComputer ? codeComputerLine : computerLine,
            queue: queueInBar && barQueue ? barQueue.waiting.length : 0,
          },
          {
            search: openSearch,
            tasks: openTasks,
            computer: () => {
              const agent = dmComputer?.agentId ?? codeComputer;
              if (agent) openDmComputer(agent, leavePlace);
            },
            queue: () => {
              if (queueMachineId) openQueue(queueMachineId, dmComputer);
            },
          },
        )
      : [];
  const work = callEntry && menuBar && hasBar ? [callEntry, ...work0] : work0;
  // The bar's buttons, Android's and a pane's: one group, whatever shows. First our own counted views, which have no
  // system button (the agent's tasks, the computer's line; `lead`), then the system's own buttons (the computer, search,
  // "…"; on Android all of them icon buttons in one row, the counts in Material 3's badges, "…" last). Never two ways of
  // drawing it: a bar that switched to our views while a count showed drew its buttons apart one moment and together
  // the next. At most two buttons stand before "…": the computer gives way to the line, and a DM searches from "…".
  const queueButton =
    queueShown && barQueue && queueMachineId ? (
      dmComputer ? (
        <DmQueueButton
          agentId={dmComputer.agentId}
          queue={barQueue}
          onPress={() => openQueue(queueMachineId, dmComputer)}
        />
      ) : (
        <QueueButton queue={barQueue} onPress={() => openQueue(queueMachineId)} />
      )
    ) : null;
  const tasksButton =
    dmAgentId && agentTasks ? <AgentTasksButton agentId={dmAgentId} view={agentTasks} onPress={openTasks} /> : null;
  const barLead =
    hasBar && !menuBar && (tasksButton || queueButton) ? (
      <View style={styles.barLead} onLayout={(e) => setLeadWidth(Math.round(e.nativeEvent.layout.width))}>
        {tasksButton}
        {queueButton}
      </View>
    ) : undefined;
  const barActions: HeaderAction[] | undefined = hasBar
    ? [
        ...(callEntry
          ? [
              {
                icon: "call" as const,
                sf: "phone" as const,
                label: [callEntry.label, callEntry.sub].filter(Boolean).join(", "),
                onPress: callEntry.onPress,
              },
            ]
          : []),
        // Its AI and model are changed on its profile ("Pensa com"), not from the bar. The computer's line, while it
        // shows, is the way to the computer.
        ...(dmComputer && computerWords && !queueButton
          ? [dmComputerAction(dmComputer.agentId, computerWords, leavePlace)]
          : []),
        // A code session's agent's computer (its code is the pill's).
        ...(codeComputer && codeComputerWords ? [dmComputerAction(codeComputer, codeComputerWords, leavePlace)] : []),
        // A DM searches from its "…" (its name and the agent's own buttons keep the room).
        ...(searchPlace && !dm
          ? [
              {
                icon: "search" as const,
                sf: "magnifyingglass" as const,
                label: t("searchPage.searchHere"),
                onPress: openSearch,
              },
            ]
          : []),
        codeMore ?? { icon: "more", sf: "ellipsis", label: t("mobile.chat.options"), onPress: openOptions },
      ]
    : undefined;
  return (
    <>
      {/* Panes and iOS float the header over the conversation. A native Android stack keeps its
          opaque bar above the list, including on the way back from a thread. */}
      {menuBar ? (
        <MenuBar
          title={title}
          pill={memberButton ?? whoPill ?? pill}
          lead={membersLead}
          shown={hasBar}
          label={codeMore?.label ?? t("mobile.chat.options")}
          work={work}
          options={options}
          session={codeMore?.menu}
          waiting={layout.moreBadge}
          onPress={codeMore?.onPress ?? openOptions}
        />
      ) : (
        <PushedHeader
          title={pill ?? title}
          plate
          solid={false}
          {...(barActions ? { actions: barActions, lead: barLead } : {})}
        />
      )}
      {namePill}
      {/* Reading the computer adds another item to the native menu and rebuilds the bar.
          A plain iPhone push can wait until the menu is interactive. */}
      {dmComputer && !sliding ? (
        <DmComputerWords
          agentId={dmComputer.agentId}
          onWords={setComputerWords}
          onLine={menuBar ? setComputerLine : undefined}
        />
      ) : null}
      {codeSession ? (
        <DmComputerWords
          agentId={codeSession.agentId}
          onWords={setCodeComputerWords}
          onLine={menuBar ? setCodeComputerLine : undefined}
        />
      ) : null}
    </>
  );
}

/**
 * A conversation's bar outside a pane (`ChatHeader`): on iOS the system's back button, the pill (`HeaderPill`, its slot
 * the room the bar centres a title in for one item a side) and "…" alone (`moreMenu`); on Android Material 3's top app
 * bar, the title at its start and "⋮" alone at its end. While something has no room on the bar (`work`: an agent's DM,
 * a channel) or the conversation has a menu of its own (a code session's, ADR 0215: its terminal, who is in it, its
 * pull request, closing it), "…" is a menu (the system's on iOS, Material's on Android: `BarMenu`): `work` first,
 * then the options read as their sheet reads them, or the session's menu. Otherwise (a person's DM, a thread, a mission's, a
 * task's or a file's conversation) "…" opens the app's sheet, as before, which also shows what a menu can't: its title,
 * a person's status (ADR 0084), what each choice does; their rows are then asked nothing for the menu. One component
 * whatever it lists, so the bar and its pill are never made anew as the conversation's thread or session loads. The
 * preview of the bar (`app/preview/kit/header.tsx`) draws it too.
 */
export function MenuBar({
  title,
  pill,
  lead,
  shown = true,
  label,
  work,
  options,
  session,
  waiting,
  onPress,
}: {
  title: string;
  pill: ReactNode;
  /** Android: our own view before "⋮" (a channel's members). */
  lead?: ReactNode;
  /** "…" stands on the bar (not while the conversation's place is unknown: the system's title alone). */
  shown?: boolean;
  /** "…"'s name ("Options", a code session's own). */
  label: string;
  /** What has no room on the bar, first in "…"'s menu (`workRows`). */
  work: HeaderMenuItem[];
  options: ConversationOptionsOf;
  /** A code session's own menu, in place of the options. */
  session?: HeaderMenuItem[] | undefined;
  /** What waits on the reader: "…"'s amber count. */
  waiting: number;
  /** What "…" opens where the bar draws its own buttons (a pane): the app's sheet. */
  onPress: () => void;
}) {
  const { t } = useTranslation();
  // The options' rows only where "…" is the system's menu and lists them (not a session's, which has its own).
  const lists = work.length > 0 && !session;
  const [first, second] = useThreadOptionRows(lists && options.kind === "thread" ? options : null);
  const rows = useChannelOptionRows(lists && options.kind === "conversation" ? options : null);
  const listed = session
    ? session.map((m) => ({ ...m, section: "session" }))
    : [
        ...first.map((row) => optionMenuItem(row, "thread")),
        ...second.map((row) => optionMenuItem(row, "manage")),
        ...rows.map((row) => optionMenuItem(row, "options")),
      ];
  const more = moreMenu({ t, label, work, options: listed, waiting, onPress });
  return (
    <PushedHeader
      title={pill ?? title}
      plate={IOS}
      solid={!IOS}
      {...(shown ? { actions: [more] } : {})}
      {...(shown && lead ? { lead } : {})}
    />
  );
}

const styles = StyleSheet.create({
  // The counted buttons side by side, first in the bar's group (`barLead`).
  barLead: { flexDirection: "row", alignItems: "center" },
  // Android: a channel's members, `MEMBERS_END` before "⋮".
  barMembers: { paddingRight: MEMBERS_END },
  memberTarget: { width: TOUCH, height: TOUCH },
  center: { alignItems: "center", justifyContent: "center" },
});
