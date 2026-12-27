import {
  browserHandoffOf,
  browserTrailOf,
  type CodingTask,
  cacheContinued,
  codeSuggestionOf,
  codingAcknowledged,
  codingUpdateLabel,
  desktopTrailOf,
  isPinnedSelection,
  keys,
  type Message,
  type MessageReceipt,
  messageLiveRef,
  type ReplyRef,
  type RunConsultation,
  resolvedOf,
  type ScreenKind,
  type SurfaceLinks,
  type ThreadInfo,
  useApi,
  useArtifact,
  useContinuedRun,
  useWaiting,
  type WorkView,
} from "@agenteschat/client";
import { actionCardOf, agentProposalOf, costlyProposalOf, teamProposalOf } from "@agenteschat/client/lib/action-cards";
import { wentOnOf } from "@agenteschat/client/lib/ai-accounts";
import { APP_BRANDS } from "@agenteschat/client/lib/apps";
import { artifactRefs, talkFileOf } from "@agenteschat/client/lib/artifacts";
import { managesAgent } from "@agenteschat/client/lib/audience";
import { agentMissedOf } from "@agenteschat/client/lib/call-card";
import { channelRefsOf } from "@agenteschat/client/lib/channel-refs";
import { type RunPosition, runAround } from "@agenteschat/client/lib/chat";
import { mineOnRight } from "@agenteschat/client/lib/chat-look";
import { choiceReplyLine, choiceReplyRows } from "@agenteschat/client/lib/choices";
import type { ConsultPairItem } from "@agenteschat/client/lib/consult-group";
import { spilledText } from "@agenteschat/client/lib/devices";
import {
  CONTINUE_ERRORS,
  errorCode,
  errorText,
  filesTextOnlyOf,
  runErrorText,
  sendFailureText,
  sendNeedsEdit,
} from "@agenteschat/client/lib/errors";
import { feedbackOfferOf } from "@agenteschat/client/lib/feedback-offer";
import { formatPercent } from "@agenteschat/client/lib/format";
import { forwardedOf } from "@agenteschat/client/lib/forward";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { chippedTasksOf, issueWorkOf } from "@agenteschat/client/lib/issues";
import { failedContinuable, inWorkThread, workIsOver, workRequester } from "@agenteschat/client/lib/long-work";
import { brainUnavailableOf, messageToolOff } from "@agenteschat/client/lib/machine-outages";
import { isMediaAfterReply, messageMediaOf } from "@agenteschat/client/lib/media";
import { memberRoleColor } from "@agenteschat/client/lib/member-groups";
import { missionSetupOf } from "@agenteschat/client/lib/missions";
import { noAiCardOf } from "@agenteschat/client/lib/no-ai";
import { isTalkerReply, talkerWaited } from "@agenteschat/client/lib/notices";
import { modelStandInText } from "@agenteschat/client/lib/plan-usage";
import { messageProposalCards } from "@agenteschat/client/lib/proposals";
import { reachHandoffs, reachOf } from "@agenteschat/client/lib/reach";
import { outsideQuotesOf, replyOf } from "@agenteschat/client/lib/reply";
import {
  isReminderMessage,
  leadingMention,
  reminderOf,
  reminderWords,
  routineReplyOf,
} from "@agenteschat/client/lib/routines";
import { viewRefsOf } from "@agenteschat/client/lib/surface-view";
import { teamChecksOf } from "@agenteschat/client/lib/team-checks";
import { replyChipsOf } from "@agenteschat/client/lib/team-plan";
import { usagePauseCardOf, usageWaitOf } from "@agenteschat/client/lib/usage-pause";
import { appAuthor, appVia, askedBy, surfaceVia } from "@agenteschat/client/lib/via";
import { voiceOf } from "@agenteschat/client/lib/voice";
import type { ReplyStop } from "@agenteschat/client/lib/work";
import { useShowsWork } from "@agenteschat/client/lib/work-context";
import { type AgentColorName, mixHex } from "@agenteschat/ui/agent/engine";
import { useQueryClient } from "@tanstack/react-query";
import { memo, type ReactNode, useContext, useEffect, useMemo, useRef, useState } from "react";
import { type GestureResponderEvent, Keyboard, Platform, StyleSheet, View } from "react-native";
import Animated, {
  Easing,
  type EntryExitAnimationFunction,
  FadeOut,
  Keyframe,
  LayoutAnimationConfig,
  LinearTransition,
  withTiming,
} from "react-native-reanimated";
import { serverUrl } from "@/lib/server";
import { readValueSync, STORED, writeValueSync } from "@/lib/storage";
import {
  Button,
  CHROME_MAX_SCALE,
  Count,
  EventPillAction,
  EventPillStart,
  EventPillUnderName,
  haptics,
  Icon,
  InkOrbit,
  LineIcon,
  MarkIcon,
  Pressable,
  PressScale,
  ProviderLogo,
  Text,
  useReducedMotion,
  useTheme,
  useToast,
} from "@/ui";
import { AppMark } from "@/ui/AppMark";
import { Shake } from "@/ui/auth/Shake";
import { router } from "@/ui/navigation";
import { RADIUS } from "@/ui/radius";
import { BUBBLE_X, SPACE } from "@/ui/rhythm";
import { InstructionProposals } from "../agents/InstructionProposalCard";
import { ProposalCard } from "../agents/ProposalCard";
import { CostlyProposalCard } from "../ai/CostlyProposalCard";
import { NoAiCard } from "../ai/NoAiCard";
import { OfferCard } from "../ai/OfferCard";
import { UsagePauseCard, UsageWaitCancel } from "../ai/UsagePauseCard";
import { HandoffCard } from "../browser/HandoffCard";
import { TrailCard } from "../browser/TrailCard";
import { AgentMissedCall } from "../calls/MissedCall";
import { CodeSuggestionCard } from "../coding/SuggestionCard";
import { SessionCard } from "../coding/session/SessionCard";
import { MentionedSessions } from "../coding/session/SessionMention";
import { iconUri } from "../connectors/logic";
import { ReplyWidgets } from "../dashboards/ReplyWidgets";
import { DeviceWait } from "../devices/DeviceWait";
import { deviceWaitOf } from "../devices/logic";
import { WaitToolOffAction } from "../devices/ToolOneClick";
import { type LocalFile, localFilesOf } from "../files/local-files";
import { photoCaption } from "../files/logic";
import { LocalFiles, MessageFiles } from "../files/MessageFiles";
import { canCancelUpload, useUploadPercent } from "../files/upload-progress";
import { consultationHref, routineHref } from "../links/logic";
import { openLink } from "../links/open-link";
import { MessageAbout, ResolvedLine } from "../live-files/talk/AboutLine";
import { surfaceTagText } from "../me/surface";
import { DecisionCard, MissionCard, PlanCard, ReviewCard, SetupFailedCard } from "../missions/cards";
import { NoInternetFoot } from "../outages/NoInternet";
import { AwayPill, BrainWait } from "../outages/WaitCard";
import { SettingsProposals } from "../right-hand/SettingsCard";
import { ReplyChips, TeamCard } from "../right-hand/TeamCard";
import { TeamWeek } from "../right-hand/TeamWeekCard";
import { type BubblePart, BubblePartContext, bubbleCorners, MY_BUBBLE_CORNERS } from "../shared/bubble-part";
import { AgentFace, Face, withAgentFaces } from "../shared/Face";
import { useColors, useOrgId } from "../shared/hooks";
import { agentLook } from "../shared/logic";
import { ownsIn } from "../shared/owner";
import { tapHaptic } from "../shared/parts";
import { VOICE_MAX_W, VoiceMessage } from "../voice/VoiceMessage";
import { FailureActions, FilesTextOnlyFix, ReceiptMark } from "./AgentReceipts";
import { secretRequestOf } from "./ask-store";
import { useBubbleCap } from "./bubble-cap";
import { ChatMedia } from "./ChatMedia";
import { ClippedMessage, OpenedMessagesContext, useRowGrows } from "./ClippedMessage";
import { ConsultPairRow, useRunConsults } from "./ConsultGroup";
import { ApprovalInline, QuestionCard, ThreadLink, ThreadReplyingLink } from "./cards";
import { ContactOfferRow, FeedbackOfferRow } from "./FeedbackOffer";
import { ForwardedBlock, ForwardedFrom } from "./ForwardedBlock";
import { type NativeView, useFlightTo, useHoldParts } from "./hold/store";
import { HandedTaskChips, IssueWorkCard, ViewChips } from "./issue-work";
import { keepOpen, keptOpen } from "./kept-sizes";
import { LinkPreviews } from "./LinkPreviews";
import { LocationCard } from "./LocationCard";
import {
  approvalIdOf,
  artifactsOf,
  BUBBLE_FACE_SIZE,
  BUBBLES_EDGE,
  bareLineInset,
  bodyKeyOf,
  bubbleAt,
  bubbleFaceAt,
  bubbleInk,
  CHAT_TEXT_MAX_SCALE,
  COMPACT_FACE,
  cardMaterial,
  chatNameOf,
  chatTimeOf,
  codingLaunchOf,
  consultationsOf,
  DOUBLE_TAP_MS,
  endsInWords,
  eventRowFrame,
  HEADING_FACE,
  hangsUnder,
  incomingFill,
  isPage,
  mayStopRun,
  mentionPlateFrame,
  missionCardRef,
  missionLinkOf,
  missionPlanOf,
  nameInk,
  PAGE_FACE,
  PAGE_UNDER_NAME,
  pageNameOf,
  pageTimeOf,
  postedCardLayout,
  questionOf,
  ROW_BODY_INSET,
  reactionPills,
  readMessageAsOne,
  recoveryActions,
  replyCards,
  rowFrame,
  rowGapOf,
  showBubbleAuthor,
  tintsMention,
  workPlaceOf,
  workStepsOf,
} from "./logic";
import { liftedEdge, lookRows, RowPartContext, useRhythm, useRowLook, WordsSurfaceContext } from "./look";
import { MessageText } from "./MessageText";
import { PageHead } from "./PageHead";
import { aboveInset, QuoteAbove, QuoteLine, QuotePlate } from "./QuoteLine";
import { ReachLines } from "./ReachLines";
import { Receipts } from "./Receipts";
import { ReportLine, type ReportSays, ReportWords, RoutineName } from "./RoutineReport";
import { answeredReport, keepReading, reportLineKey, reportOf, reportPartsOf } from "./routine-report";
import {
  useRowConsultsPart,
  useRowDirectory,
  useRowMeId,
  useRowMyHandle,
  useRowNamesComputers,
  useRowOrgId,
  useRowOrgSummary,
  useRowRoles,
} from "./row-data";
import { useRowEnv } from "./row-env";
import { useCachedReactions, useRowReactionToggle } from "./row-reactions";
import { rowMentionsMe, rowTalkOf, rowWideOf, rowWordsOf } from "./row-text";
import { SecretCard } from "./SecretCard";
import { SecretItemsCard } from "./SecretItemsCard";
import { ModelStandInLine, SpeedFallbackLine, SpilledLine, StopPill, WentOnLine } from "./StoppedLine";
import { useStopMovedOn, useStoppedRun } from "./stopped-runs";
import { RowLanes, SwipeSlide, SwipeTime } from "./swipe-time";
import { TalkAskLines } from "./TalkAsks";
import { TeamChecks } from "./TeamChecks";
import { keptWorkVia, SavedTools, savedWorkVia, TurnTools, WorkViaLine } from "./ToolCalls";
import { ThreadBubbleVeil, ThreadRootMark, useLandingEntrance } from "./thread-open";
import { keptTurn, stoppedOf, turnOpener } from "./turn";
import { HandedWorkLines, MessageWorkLine, RoutineRunBubble } from "./WorkLine";

/** A run's message asks whether a take over still holds its browser only this recently (older: events only). */
const TRAIL_RECENT_MS = 12 * 60 * 60_000;
/** Only messages containing an `https://` address can produce link preview cards (`previewLinks`). */
const HTTPS_LINK_RE = /https:\/\//i;
/**
 * One message: the face and name (dropped when grouped), a pin mark when
 * pinned, what it consulted, its text, the cards it carries and the reactions. Long press opens its
 * actions (the screen's sheet). An agent's reply takes its live block's place: its tools stay one closed
 * line under its words and what it changed ("Usou N ferramentas"), the same place live, kept and saved, and a
 * stopped one says so with "Continuar". A person's message's
 * receipt is a mark in a line the row already has (`ReceiptMark`): after my newest message's time, whether an agent
 * read it ("lê na próxima pausa", "leu") or who read it in a DM; at the end of someone else's name line, the agents'
 * receipt of their latest message.
 *
 * On a page (`isPage`, ADR 0259, addendum of 2026-12-22) what others say stands on the page itself, under a line with
 * their face, their name and the time, and mine in one quiet bubble on the right.
 *
 * What the row holds when it mounts just shows (`skipEntering`): the list mounts a row again each time it comes back
 * into view, and a part that fades in when it changes (a receipt's mark, a decided request's outcome, an undone
 * action's line) faded in again on every scroll. What changes while the row shows still fades in.
 *
 * "See more" opening its message mounts the row again the same way, at its whole height from its first frame (the
 * words' height and a table's columns are kept): grown in place, the bubble's frame stayed taller than its words, an
 * empty block under the last line that pushed what follows away (seen on a phone).
 */
export const MessageRow = memo(function MessageRow(props: RowProps) {
  const { id } = props.message;
  const opened = useContext(OpenedMessagesContext)?.has(id) === true;
  // The routine's own report, opened from the message's menu on a page (`ChatMessage`'s `onReport`).
  const drawn = bodyKeyOf(opened, keptOpen(`report:${id}`), props.reportAsked ?? 0);
  const reduced = useReducedMotion();
  const entering = useLandingEntrance(reduced);
  const body = (
    <LayoutAnimationConfig key={drawn} skipEntering>
      <RowBody {...props} />
    </LayoutAnimationConfig>
  );
  const row = props.thread ? <ThreadRootMark threadId={props.thread.id}>{body}</ThreadRootMark> : body;
  // A row of a thread's first load, as its screen opens: it fades in after the one above it.
  return entering ? <Animated.View entering={entering}>{row}</Animated.View> : row;
});

interface RowProps {
  message: Message;
  grouped: boolean;
  /** Which of this speaker's bubbles are next to this one. */
  run?: RunPosition;
  /** The message it groups under, and whether that one shows its thread's link: what hangs under it ends the run. */
  above?: Message;
  aboveThread?: boolean;
  meId: string | null;
  /** Its thread, when it is the root of one the conversation shows as a link. */
  thread?: ThreadInfo;
  /** With no `thread` yet: the agents replying in the thread under it, comma-joined (ADR 0214). */
  replying?: string | undefined;
  /** Absent where it is read only. */
  onLongPress?: (m: Message) => void;
  onRetry?: (m: Message) => void;
  /** "Apagar gravação" on a voice note that didn't go. */
  onDiscard?: (m: Message) => void;
  /** A tap on what it answers. */
  onQuote?: (reply: ReplyRef) => void;
  /** The agents' receipt its mark shows: the latest person's message's, on it or on its turn's first row. */
  receipt?: MessageReceipt;
  /** A DM between people: who read this message, my latest. */
  seenBy?: string;
  /** Shown where the person can't act on it (two agents' conversation): no long press, reactions or block. */
  readOnly?: boolean;
  /** Archived threads and people who cannot post may still read a connected task. */
  canReply?: boolean;
  /** On its thread's own screen: a long message between agents is read whole there. */
  inThread?: boolean;
  /** The works its run handed over whose cards it draws, and its run's questions drawn elsewhere (`placeConsults`). */
  works?: readonly WorkView[] | undefined;
  elsewhere?: string | undefined;
  /** Its tasks a hand-off card here follows, space-joined: they draw no chip (`chippedTasksOf`). */
  linedTasks?: string | undefined;
  answeredChoiceId?: string | undefined;
  /** The exchanges right above that its first hand-off card stands for. */
  before?: readonly ConsultPairItem[] | undefined;
  /** The conversation's last message: on a page mine says under it when it went and who read it, until an answer. */
  tail?: boolean;
  /** A routine's message gone to (a search, a pin, a quote): its reports show open, every one. */
  lit?: boolean;
  /** How many times its menu asked for the routine's own report. */
  reportAsked?: number;
}

function RowBody({
  message: m,
  grouped: groupedIn,
  meId,
  thread: threadIn,
  replying: replyingIn,
  onLongPress,
  onRetry,
  onDiscard,
  onQuote,
  receipt,
  seenBy,
  readOnly = false,
  canReply = false,
  inThread = false,
  run: runAt = "solo",
  above,
  aboveThread = false,
  works,
  elsewhere,
  linedTasks,
  answeredChoiceId,
  before,
  tail = false,
  lit = false,
}: RowProps) {
  // The app's words, language and clock, read once for every row (`RowEnv`).
  const { t, language, when, fontScale } = useRowEnv();
  // Its hold lines the reactions and the menu up with the painted bubble (ADR 0310).
  const holdParts = useHoldParts();
  // Mine and not sent for lack of a connection: it waits and goes by itself when the connection is back.
  const offline = useWaiting(m.local === "failed" ? m.clientId : null);
  // The moment a send fails (not a row drawn already failed, nor one waiting for the connection): the row shakes
  // once and the phone says so, once. A row that was ever on its way keeps the shaking view, so the saved copy
  // taking its place never mounts the row again.
  const failedNow = m.local === "failed" && !offline;
  const sendId = m.clientId ?? m.id;
  const failSeen = useRef({ id: sendId, failed: failedNow });
  const [shook, setShook] = useState(false);
  const [shakes, setShakes] = useState(Boolean(m.local));
  if (m.local && !shakes) setShakes(true);
  useEffect(() => {
    const seen = failSeen.current;
    failSeen.current = { id: sendId, failed: failedNow };
    if (!failedNow) setShook(false);
    else if (seen.id === sendId && !seen.failed) {
      haptics.error();
      setShook(true);
    }
  }, [sendId, failedNow]);
  const shaking = (row: ReactNode) => (shakes ? <Shake when={shook}>{row}</Shake> : row);
  const dir = useRowDirectory();
  const c = useColors();
  const isAgent = m.author.type === "agent";
  const agent = isAgent && m.author.id ? dir.agentById.get(m.author.id) : undefined;
  const accent = agent ? agentLook(agent).color : undefined;
  const color = agentLook(agent).color;
  const meta = m.meta;
  // An integration app's message (ADR 0251): its mark, its name and an "App" tag, never a person's face or profile.
  const app = m.author.type === "app" ? appAuthor(meta) : null;
  const name = app?.name ?? (dir.nameOf(m.author) || t("mobile.chat.someone"));
  const standIn = modelStandInText(t, meta);
  // What a routine found, told by its agent (as on the web): a small tag, and the report it answers on demand
  // (that report's own line folds into this message). Unfolded, it comes back unfolded with its row (`keptOpen`).
  const routine = routineReplyOf(m);
  const [reportOpen, setReportOpen] = useState(() => keptOpen(`report:${m.id}`));
  const grows = useRowGrows();
  const toggleReport = () => {
    grows?.(!reportOpen);
    keepOpen(`report:${m.id}`, !reportOpen);
    setReportOpen(!reportOpen);
  };
  // A done reply's work, opened from its quiet line (`WorkViaLine`): it comes back open with its row.
  const [workOpen, setWorkOpen] = useState(() => keptOpen(`tools:${m.id}`));
  const toggleWork = () => {
    grows?.(!workOpen);
    keepOpen(`tools:${m.id}`, !workOpen);
    setWorkOpen(!workOpen);
  };
  const qc = useQueryClient();
  const orgId = useRowOrgId();
  let source = codingUpdateLabel(m);
  if (source === "" && meta?.codingUpdate) {
    // Old relays lack a provider. Reuse only this task's cached label, never another session in the thread.
    const id = (meta.codingUpdate as { id: string }).id;
    const task = qc.getQueryData<CodingTask>(keys.codingTask(orgId, id));
    if (task?.id === id && task.threadId === m.threadId) source = codingUpdateLabel(m, task.provider);
  }
  const org = useRowOrgSummary();
  const spilled = isAgent ? spilledText(t, meta, org) : null;
  const wentOn = isAgent ? wentOnOf(meta) : null;
  const shows = useShowsWork(org);
  const report = answeredReport(qc, orgId, m);
  // A plain reminder: the agent's own message (the server's prefix dropped), "Lembrete" and whom it is for on its name's
  // line (`ReminderNote`).
  const reminder = isReminderMessage(meta);
  // A short reply it gave while its task kept working (the talker): its message, "enquanto trabalha".
  const talker = isAgent && isTalkerReply(meta);
  // A person's message sent through a connected AI app (ADR 0119): "via Claude".
  const via = m.author.type === "person" ? appVia(meta) : null;
  const viaMark = via?.brand ? APP_BRANDS[via.brand] : undefined;
  // An agent's message a person asked it to send here from another conversation: "on behalf of Ana".
  const askerId = isAgent ? askedBy(meta) : null;
  const asker = askerId ? dir.nameOf({ type: "person", id: askerId }) : "";
  // Written on the outside chat surface (ADR 0187): "via <surface>", or that it was forwarded there.
  // Only query `keys.surfaceLinks` when the message actually carries surface metadata.
  const surfaceTag =
    m.author.type === "person"
      ? surfaceTagText(
          t,
          meta,
          name,
          surfaceVia(meta) ? qc.getQueryData<SurfaceLinks>(keys.surfaceLinks) : undefined,
          language,
        )
      : null;
  // The words it shows, in the person's language, worked out once for the message (`rowWordsOf`): where a task ran is
  // said only where the workspace has more than one computer.
  const names = useRowNamesComputers();
  const look = useRowLook();
  const { body: rowBody } = rowWordsOf(m, t, language, names);
  // A reminder says whom it is for on its name's line, in every look (ADR 0273, addendum of 2026-12-14, the second
  // round): its words lose the mentions they open with.
  const reminding = reminder ? reminderOf(meta) : null;
  const reminderRoutine = reminding?.routineId ?? null;
  const acknowledged = codingAcknowledged(m);
  const coding = inThread && acknowledged ? null : codingLaunchOf(m);
  const body = reminding && rowBody ? reminderWords(rowBody) : rowBody;
  const workOver = Boolean(m.longWork && workIsOver(m.longWork));
  // The person's picks on a choice card (ADR 0124): compact lines, not a bubble.
  // Another's message it passes on (ADR 0337): its words a part of this one's, on a plate; a photo or a GIF alone is
  // this message's own, under whose it was.
  const passedOn = forwardedOf(meta);
  const passedWords = passedOn?.body.trim() ? passedOn : null;
  const passedFrom = passedOn && !passedWords ? passedOn : null;
  const choiceReply = meta?.choiceReply && body ? <ChoiceReply body={body} meta={meta} /> : null;
  const consulted = isAgent && m.author.id ? consultationsOf(meta) : [];
  // A long message from one agent to another (ADR 0034): its first paragraph and "Ver mais", which opens the rest in
  // place. On its thread's screen, and where it is read only, it stays whole. Who it talks to is found among every
  // agent, unlisted ones too, by their handles, once per directory (`rowTalkOf`).
  const talk = isAgent && !inThread && !readOnly && !m.local ? rowTalkOf(m, t, language, names, dir.agentById) : null;
  // A GIF or a sticker (ADR 0091); with no words, the message is the picture alone (no empty bubble).
  const media = messageMediaOf(meta);
  // The one an agent adds after its own reply carries the reply's run: the run's tools, questions and stop line
  // stay on the reply, never shown twice.
  const mediaAfter = isAgent && isMediaAfterReply(meta);
  // It asked other agents first (its run's questions on the run's first message here, and the ones its
  // `meta.consulted` names): quoted at the top of its words, as a reply quotes a message. With no words to sit in (a
  // reply that is only cards), the quote stands on its own right before it, and the reply shows its face and name
  // again under it.
  const reached = useMemo(() => reachHandoffs(m.meta), [m.meta]);
  const rhythm = useRhythm();
  const consults = useRunConsults(
    isAgent && !m.local && !readOnly && !mediaAfter ? m.agentRunId : null,
    m,
    m.id,
    consulted,
    reached,
  );
  // Each question is one card here: not in this one when its work's card or the answer far below has it.
  const left = elsewhere?.split(" ");
  const paired = left ? consults.filter((c) => !left.includes(c.id)) : consults;
  // A task it handed on whose work has its card here: that card is the task, not a chip too.
  const tasks = isAgent ? chippedTasksOf(meta, new Set(linedTasks?.split(" "))) : [];
  // The agents it asked first: the talk line before the reply (its face and name again under it).
  const pairRow = isAgent && m.author.id && paired.length > 0;
  // What it called to say, when nobody answered: how that call ended, on a line of its own over the message.
  const missedCall = agentMissedOf(m);
  const lineOver = pairRow || missedCall !== null;
  const grouped = groupedIn && !lineOver;
  // A question to another agent (in their DM) carries the asking run: its work shows on that run's reply.
  const ownWork = isAgent && Boolean(m.agentRunId) && !meta?.consultation && !mediaAfter;
  const steps = ownWork ? workStepsOf(meta) : null;
  // Posted by a run answering another agent's question from here (its approval, question, secret): whom it helps. Only
  // that question: the row draws again when it changes, not on every reload of the conversation's questions.
  const helpingRun = isAgent && m.agentRunId && !readOnly && !mediaAfter ? m.agentRunId : null;
  const helping = useRowConsultsPart(m.channelId, (list) =>
    helpingRun ? list.byConsultedRun.get(helpingRun) : undefined,
  );
  // No `onLongPress` but with a screen reader: a hold is the row's own gesture (`useMessageHold`, ADR 0310).
  const press =
    readOnly || !onLongPress
      ? undefined
      : () => {
          tapHaptic();
          onLongPress(m);
        };
  // Two taps on a message send the thumbs up without opening anything: one light tap, the emoji pops where the
  // finger was and the pill grows in under the words; holding still opens the menu with every reaction. The line
  // "Toque duplo = 👍" sits under one agent's message until it has been seen once.
  const reduced = useReducedMotion();
  // Read once for the row: its pills (`Reactions`) and the double tap take these. The cache's (`useCachedReactions`,
  // no query of its own) over the message's; the toggle mounts with the row's first reaction (`useRowReactionToggle`).
  const cachedReactions = useCachedReactions(orgId, m.id);
  const reactions = cachedReactions ?? m.reactions;
  const reacting = useRowReactionToggle(m.id);
  const lastTap = useRef(0);
  const [pop, setPop] = useState<{ x: number; y: number; at: number } | null>(null);
  const canReact = !readOnly && !m.local;
  // The row takes the tap, so the list (`keyboardShouldPersistTaps="handled"`) never puts the keyboard away for it:
  // the row does, as a tap on the conversation does in any chat.
  const onTap = (e: GestureResponderEvent) => {
    Keyboard.dismiss();
    if (!canReact) return;
    const at = Date.now();
    if (at - lastTap.current > DOUBLE_TAP_MS) {
      lastTap.current = at;
      return;
    }
    lastTap.current = 0;
    haptics.light();
    const mine = reactionPills(reactions, meId).find((p) => p.reaction === THUMBS)?.mine ?? false;
    reacting.toggle({ reaction: THUMBS, on: !mine });
    setPop({ x: e.nativeEvent.locationX, y: e.nativeEvent.locationY, at });
    teachDoubleTap();
  };
  useEffect(() => {
    if (!pop) return;
    const timer = setTimeout(() => setPop(null), POP_MS);
    return () => clearTimeout(timer);
  }, [pop]);
  const popNode = pop ? (
    <Animated.View
      key={pop.at}
      pointerEvents="none"
      entering={reduced ? undefined : POP_IN}
      exiting={reduced ? undefined : POP_OUT}
      style={[styles.pop, { left: pop.x - POP / 2, top: pop.y - POP / 2 }]}
    >
      <Text style={styles.popEmoji} maxFontSizeMultiplier={CHROME_MAX_SCALE}>
        👍
      </Text>
    </Animated.View>
  ) : null;
  const hint = useDoubleTapHint(canReact && isAgent && !groupedIn ? m.id : null);
  const hintNode = hint ? (
    <Text variant="caption" tone="faint" style={styles.hint}>
      {t("mobile.chat.doubleTapHint")}
    </Text>
  ) : null;
  const stopped = isAgent && m.agentRunId && !mediaAfter ? stoppedOf(meta) : null;
  // A long work's end after its AI provider failed, or an answer cut off midway: Continuar under it too.
  const providerCut = isAgent && m.agentRunId && !stopped ? failedContinuable(meta) : null;
  const approvalId = approvalIdOf(meta);
  const question = isAgent ? questionOf(meta) : null;
  // An agent asks a person for a secret for its computer (ADR 0027).
  const secret = isAgent ? secretRequestOf(meta) : null;
  // The agent needs a person in its browser (ADR 0040): the request, live.
  const handoff = isAgent ? browserHandoffOf(meta) : null;
  const { keepTurn, cardRow } = postedCardLayout(
    { coding, actionCard: meta?.actionCard, approvalId, question, secret, handoff },
    body,
    Boolean(media),
  );
  // This reply just took its live block's place here: the same tools (and the messages it read) stay, also each time
  // the row comes back into view (`keptTurn`). Only the reply: a card took the work so far, its running call read as
  // stopped, kept it for the whole session, and the reply showed it all again.
  const [kept] = useState(() =>
    ownWork && m.agentRunId && keepTurn ? keptTurn(m.id, m.agentRunId, Date.now()) : null,
  );
  // The line its block opened with stays above the tools, where it was, instead of moving into them (`turnOpener`).
  const opened = kept ? turnOpener(kept.items, body) : null;
  const review = missionCardRef(meta, "missionReview");
  const decision = missionCardRef(meta, "missionDecision");
  const plan = missionPlanOf(meta);
  // Preparing the mission's copy of the project failed (ADR 0044): the card with "Tentar de novo".
  const setup = missionSetupOf(meta);
  const link = missionLinkOf(meta);
  // A code session it suggested for a change asked here (ADR 0215 §11): the person's card under the reply.
  const suggestion = m.author.type === "agent" && !m.local ? codeSuggestionOf(meta) : null;
  const refs = artifactsOf(meta);
  const files = answeredChoiceId ? refs.filter((r) => r.id !== answeredChoiceId) : refs;
  // One picture, video, PDF or page: its comments are the message's talk, the only line under it (ADR 0199).
  const one = files.length === 1 && !files[0]?.deleted ? files[0] : undefined;
  const oneFile = useArtifact(orgId, one?.id ?? null).data;
  const talkFile = talkFileOf(artifactRefs(meta), () => oneFile);
  const thread = talkFile ? undefined : threadIn;
  const replying = talkFile ? undefined : replyingIn;
  // Mine, just sent: drawn from the phone while they upload.
  const localFiles = localFilesOf(meta);
  // The message above's reactions as the cache has them (never fetched here); with no message above, nothing to follow.
  const aboveReactions = useCachedReactions(orgId, above?.id);
  const hasFooter = hangsUnder(m, Boolean(thread || replying), cachedReactions, meId);
  const readAsOne = Platform.OS !== "ios" || readMessageAsOne(m, hasFooter, Boolean(works?.length || kept));
  const run = runAround(runAt, above ? hangsUnder(above, aboveThread, aboveReactions, meId) : false, hasFooter);
  // Settings it proposes, a workspace action it asks for or a rule to pick: their card (`SettingsProposals`).
  const actionKind = actionCardOf(meta)?.kind;
  const settingsCard =
    actionKind === "settings_proposal" || actionKind === "workspace_action" || actionKind === "rule_choice";
  // In bubbles every part of a message (a bubble, a card, its thread, its reactions) stands the one gap off the part
  // above it, as consecutive bubbles do, and so does a card in a row of its own: nothing joins closer, nothing stands
  // further. The other looks give a card more room under loose words (`rhythmOf`'s `card`).
  const cardGap = rhythm.card;
  // My own message. In the styles that keep it apart, a bubble on the right with no face or name; in the others, a row
  // like anyone's.
  const mine = m.author.type === "person" && Boolean(meId) && m.author.id === meId;
  const onRight = mine && mineOnRight(look.style);
  const page = isPage(look.style);
  // Closer to the line of the call it was left for than that line is to what came before.
  const rowGap = missedCall
    ? Math.max(SPACE[2], rhythm.part)
    : rowGapOf(look.style, { grouped, card: cardRow, mine: onRight });
  const plateGap = rowGap < rhythm.turn || runAt === "start" || runAt === "mid" ? rhythm.part : rhythm.turn;
  const cardTop = body || passedWords || media ? cardGap - rhythm.part : 0;
  // Where it browsed, or what it did on its desktop, after the run (as on the web): the steps' card.
  // Step summaries, no picture: activity, so the person's setting hides them like the tool block.
  const trails =
    isAgent && m.author.id && !m.local && shows
      ? (() => {
          const browser = browserTrailOf(meta);
          const desktop = desktopTrailOf(meta);
          if (browser.length === 0 && desktop.length === 0) return null;
          return {
            browser,
            desktop,
            recent: Date.now() - Date.parse(m.createdAt) < TRAIL_RECENT_MS,
          };
        })()
      : null;
  // Calls that have their own card under the message (where it browsed, its desktop) stay out of its tools.
  const onCards: ScreenKind[] = [
    ...(trails?.browser.length ? (["browser"] as const) : []),
    ...(trails?.desktop.length ? (["desktop"] as const) : []),
  ];
  // "Esperando o MacBook Air voltar": its brain's computer is offline (the card, when it says which computer).
  // Waiting for a device someone brought (a phone, another computer): its own pill, with what can be done about it.
  const deviceWait = isAgent && deviceWaitOf(meta) !== null;
  const brainWait = isAgent && !deviceWait && Boolean(brainUnavailableOf(meta)?.machineId);
  // The root of an issue's work thread (asked an agent to implement it): the issue card.
  const issueWork = issueWorkOf(meta);
  const bubbled = look.style === "bubbles";
  // The name over the words and its time follow the person's Tamanho do texto, as the words do.
  const nameSize = look.text ? (page ? pageNameOf(look.text) : chatNameOf(look.text, bubbled)) : undefined;
  const timeSize = look.text ? (page ? pageTimeOf(look.text) : chatTimeOf(look.text)) : undefined;
  const compact = look.style === "compact";
  const { scheme } = useTheme();
  // On a page a routine's report reads at a glance (`ReportWords`), and what it added to it the same day each on its
  // own: the earlier ones a line each, the latest open under them. Null where its words show as any message's.
  const reports = routine && page && body ? reportPartsOf(m, body) : null;
  const latest = reports?.at(-1) ?? null;
  const news = latest ? reportOf(latest.body) : null;
  const earlier = reports ? reports.slice(0, -1) : [];
  // Before its lines draw, so the one being read as the routine said more stands open from its first frame.
  const linesShown = useRef(earlier.length);
  if (earlier.length > linesShown.current) keepReading(m.id, linesShown.current, earlier.length);
  linesShown.current = earlier.length;
  // Over a background: someone else's bubble lifted off it, every bubble with the cards' light edge (`liftedEdge`).
  const lifted = look.wallpaper === true;
  const bubbleEdge = lifted ? liftedEdge(scheme) : null;
  const roles = useRowRoles();
  const member = bubbled && m.author.type === "person" && m.author.id ? dir.memberById.get(m.author.id) : undefined;
  const roleColor = member ? memberRoleColor(member, roles ?? []) : undefined;
  const nameColor = roleColor ? nameInk(roleColor as AgentColorName, scheme === "dark") : undefined;
  const voiceColor = bubbled && isAgent ? nameInk(color, scheme === "dark") : nameColor;
  const solidInk = bubbled ? bubbleInk(look.tone, c) : undefined;
  // My words that asked for the call it left this for, over its own.
  const asked = missedCall?.to?.id === meId ? missedCall?.words : undefined;
  // ponytail: a message from an outside surface shows the first post it replied to or quoted (`outsideQuotesOf`) in
  // the reply's place, the web all of them. Several lines here once a surface sends more than one.
  const quote = asked ? t("call.missed.asked", { words: asked }) : (replyOf(meta) ?? outsideQuotesOf(meta)[0] ?? null);
  // The picture and caption meet at the speaker's side. Replies still lead with what they answer.
  const captioned =
    bubbled &&
    Boolean(body) &&
    !passedOn &&
    !media &&
    !choiceReply &&
    !quote &&
    !voiceOf(meta) &&
    !brainWait &&
    !deviceWait &&
    photoCaption(files, localFiles);
  const shape = bubbled ? bubbleCorners(captioned ? "end" : run, onRight) : MY_BUBBLE_CORNERS;
  const align = onRight ? "end" : "start";
  const attachments =
    files.length || localFiles.length ? (
      <>
        {files.length > 0 ? <MessageFiles files={files} align={align} captioned={captioned} message={m} /> : null}
        {localFiles.length > 0 ? (
          <LocalFiles files={localFiles} align={align} captioned={captioned} sending={m.local === "pending"} />
        ) : null}
      </>
    ) : null;
  // A card on either side has the same neutral face, even when the words carry a mention's tint.
  const otherFill = incomingFill(c, scheme, lifted);
  const bubblePart = bubbled ? { fill: otherFill, edge: bubbleEdge } : null;
  // About part of a live file (ADR 0199): its line over the message, a tap shows that part in the file.
  const liveRef = messageLiveRef(m);
  // A comment with a pin on a picture, a video or a PDF, resolved (ADR 0208): who did it, under it.
  const resolved = liveRef && !m.local && isPinnedSelection(liveRef.selection) ? resolvedOf(meta) : null;
  const myHandle = useRowMyHandle();
  const mentionsMe = !mine && rowMentionsMe(m, t, language, names, myHandle);
  const tintsMe = mentionsMe && tintsMention(reminder, page);

  // The cards it carries: above an agent's tools, which come last.
  const cards = (
    <>
      {issueWork ? (
        <IssueWorkCard work={issueWork} authorId={m.author.type === "person" ? (m.author.id ?? null) : null} />
      ) : null}
      {meta?.missionStart ? <MissionCard threadId={m.id} /> : null}
      {link ? <MissionCard missionId={link.missionId} /> : null}
      {suggestion ? <CodeSuggestionCard message={m} suggestion={suggestion} /> : null}
      {plan ? <PlanCard missionId={plan.missionId} goal={plan.goal} /> : null}
      {review ? <ReviewCard missionId={review.missionId} reviewId={review.id} /> : null}
      {setup ? (
        <SetupFailedCard
          {...(setup.missionId ? { missionId: setup.missionId } : {})}
          threadId={m.threadId}
          error={setup.error}
          {...(setup.reason === "branch_missing" ? { lostBranch: setup.branch ?? null } : {})}
        />
      ) : null}
      {/* The widgets it made in this reply, as they are now (ADR 0324 §6). */}
      {isAgent && !m.local ? <ReplyWidgets meta={meta} /> : null}
    </>
  );
  const missionDecision = decision ? <DecisionCard missionId={decision.missionId} decisionId={decision.id} /> : null;
  // Under everything: who resolved it (a comment on a file), the thread it started, its reactions and whether it went
  // out.
  const foot = (
    <>
      {resolved ? <ResolvedLine resolved={resolved} end={onRight} /> : null}
      {coding ? (
        <SessionCard
          id={coding}
          channelId={m.channelId}
          rootId={m.threadId ?? m.id}
          inThread={inThread}
          readOnly={readOnly || !canReply || (!!thread && thread.state !== "open")}
        />
      ) : thread && !meta?.missionStart && (!inWorkThread(m.longWork) || workOver) ? (
        <View style={onRight ? styles.meEnd : undefined}>
          <ThreadLink thread={thread} />
        </View>
      ) : replying ? (
        <View style={onRight ? styles.meEnd : undefined}>
          <ThreadReplyingLink channelId={m.channelId} threadId={m.id} agentIds={replying.split(",")} />
        </View>
      ) : null}
      {readOnly ? null : (
        <Reactions
          message={m}
          reactions={reactions}
          meId={meId}
          end={onRight}
          fill={bubbled ? otherFill : cardMaterial("lines", c, scheme).fill}
          onToggle={reacting.toggle}
        />
      )}
      {m.local === "pending" && meta?.voiceAccepted === true ? null : m.local === "pending" ||
        (m.local === "failed" && offline) ? (
        <Sending
          offline={offline}
          end={onRight}
          files={localFiles}
          clientId={m.clientId}
          onCancel={() => onDiscard?.(m)}
        />
      ) : m.local === "failed" ? (
        <View>
          <Text variant="caption" tone="danger" style={onRight ? styles.meStatus : undefined}>
            {sendFailureText(t, m.sendFailure, language)}
          </Text>
          {/* Why, as it came: a voice note that never left says what stopped it instead of waiting in silence. */}
          {typeof meta?.sendError === "string" ? (
            <Text variant="caption" tone="faint" numberOfLines={2} style={onRight ? styles.meStatus : undefined}>
              {meta.sendError}
            </Text>
          ) : null}
          <View style={[styles.unsentActs, onRight ? styles.meEnd : undefined]}>
            {/* 16-point captions: 14 of slop above and below gives each its 44-point target. */}
            <Pressable
              onPress={() => onRetry?.(m)}
              accessibilityRole="button"
              hitSlop={UNSENT_SLOP}
              style={({ pressed }) => pressed && styles.pressedDim}
            >
              <Text variant="caption" tone="ink" style={styles.retry}>
                {t(sendNeedsEdit(m.sendFailure) ? "channel.editSend" : "channel.retrySend")}
              </Text>
            </Pressable>
            {/* A recording that didn't go stays until it goes or the person lets it go. */}
            {onDiscard && voiceOf(meta) && !sendNeedsEdit(m.sendFailure) ? (
              <Pressable
                onPress={() => onDiscard(m)}
                accessibilityRole="button"
                hitSlop={UNSENT_SLOP}
                style={({ pressed }) => pressed && styles.pressedDim}
              >
                <Text variant="caption" tone="ink" style={styles.retry}>
                  {t("voice.discard")}
                </Text>
              </Pressable>
            ) : null}
          </View>
        </View>
      ) : null}
    </>
  );
  // Someone else's bubble never taller than what it holds (`useBubbleCap`).
  const bubbleCap = useBubbleCap();
  // A table or code in someone else's bubble takes the bubbles' whole column, to where they end (`BUBBLES_END`): at the
  // width of its words a table showed two of its columns on a phone (the web's bubble widens the same way). Never to
  // the screen's edge: a bubble there read as a page, not a message (ADR 0259).
  const wide = bubbled && rowWideOf(m, t, language, names);

  // What it came through, beside its time as on the web: "via Claude Code · 14:02". A run of rows shares its app
  // (`sameByline`), so that line stands once, where the run's time is: under its last bubble or my last row, else on
  // its first row's name line. A chat app's stands on each row (its rows group with any other).
  const lastOfRun = run === "end" || run === "solo";
  const viaText: ViaText | null = via
    ? {
        lead: viaMark ? <ProviderLogo id={viaMark} size="xs" /> : <Icon name="sparkle" size={12} color={c.muted} />,
        label: t("apps.via", { name: via.name }),
        hint: t("apps.viaTip", { person: name, name: via.name }),
      }
    : surfaceTag
      ? {
          lead: surfaceVia(meta)?.forwarded ? (
            <Icon name="quote" size={12} color={c.muted} />
          ) : (
            <MarkIcon uri={iconUri(serverUrl(), surfaceTag.mark)} fallback="chat" size={12} color={c.muted} />
          ),
          label: surfaceTag.label,
          hint: surfaceTag.hint,
          href: surfaceTag.href,
        }
      : null;
  const viaFoot = viaText && (!via || lastOfRun) ? viaText : null;

  // A voice message keeps its player and its words together in one bubble, under the byline.
  const voiced = bubbled && Boolean(voiceOf(meta)) && !brainWait && !deviceWait && !choiceReply;
  const inBubble = (bubbled && Boolean(body || passedWords) && !brainWait && !deviceWait && !choiceReply) || voiced;
  // On a page a quote opens the message that answers it, under its writer's name.
  const quoteAbove = Boolean(quote && !inBubble && !page);
  // In bubbles the time is the bubble's, after its words with the receipt beside it (where a phone's chat puts it),
  // always seen: in every bubble whose typed words end it. On their last line when they keep its room (`endsInWords`),
  // that line's height up; else on a line of its own (and under the message it passes on, `passedStamp`). A picture, a GIF, a sticker or a file someone else sent with no
  // words holds its own under it (`bareTime`). Anything else (a card, a voice message) keeps the pull.
  const stamped =
    bubbled &&
    Boolean(body || passedWords) &&
    !voiceOf(meta) &&
    !brainWait &&
    !deviceWait &&
    !choiceReply &&
    !(isAgent && meta?.bodyCode === "no_internet") &&
    m.local !== "failed";
  const stampLift =
    stamped && !passedWords && endsInWords(body)
      ? (look.text?.lineHeight ?? 24) * Math.min(fontScale, CHAT_TEXT_MAX_SCALE)
      : 0;
  const stampWords =
    stamped && !passedWords ? { time: when.time(m.createdAt), marks: Boolean(receipt || seenBy || mine) } : undefined;
  const timeMark = (ownRow: boolean, spoken: boolean, ink?: string, alone = false) => (
    <View style={[styles.stamp, alone && styles.stampAlone]}>
      <Text
        variant="caption"
        tone="muted"
        style={ink ? { color: ink } : undefined}
        {...(spoken
          ? {}
          : { accessibilityElementsHidden: true, importantForAccessibility: "no-hide-descendants" as const })}
      >
        {when.time(m.createdAt)}
      </Text>
      {receipt || seenBy || ownRow ? (
        <ReceiptMark message={m} mine={ownRow} receipt={receipt} seenBy={seenBy} {...(ink ? { ink } : {})} />
      ) : null}
    </View>
  );
  // The words' room (`MessageText`'s `stamp`) is text a screen reader reads with them: the time shown is then not read.
  const stampOf = (ownRow: boolean, ink?: string) =>
    stamped && !passedWords ? (spoken: boolean) => timeMark(ownRow, spoken, ink) : undefined;
  // The message it passes on, the last thing in the bubble but its time.
  const passed = (on: string, under: boolean, ink?: string) =>
    passedWords ? (
      <>
        <ForwardedBlock id={m.id} forwarded={passedWords} on={on} ink={ink} under={under} accent={accent} />
        {stamped ? <View style={styles.passedStamp}>{timeMark(mine, true, ink)}</View> : null}
      </>
    ) : null;
  // The gap above the row, empty: its hold lifts the message without it (ADR 0310). Someone's mention of me has a
  // plate reaching into its lower half, and a consultation's line stands a turn under what is above.
  const plated = !onRight && tintsMe && !inBubble && !quoteAbove && liveRef === null;
  const emptyTop = lineOver ? Math.min(rowGap, rhythm.turn) : plated ? rowGap - plateGap / 2 : rowGap;
  const bare = !bubbled && !onRight;
  useEffect(() => {
    if (!holdParts) return;
    holdParts.top.current = emptyTop;
    holdParts.bare.current = bare;
  }, [holdParts, emptyTop, bare]);

  if (onRight) {
    const swipeTime =
      m.local !== "failed" && !stamped ? (
        <SwipeTime said={page && tail}>
          <Text variant="caption" tone="muted">
            {when.time(m.createdAt)}
          </Text>
          <ReceiptMark message={m} mine receipt={receipt} seenBy={seenBy} />
        </SwipeTime>
      ) : null;
    // A voice message stands in my bubble, wherever mine is one (ADR 0100, addendum of 2026-12-14): the player and its
    // words are the bubble's own lines, under the words typed beside it, in my bubble's colors.
    const myFill = (bubbled && look.fill) || c.bubble;
    const player = voiceOf(meta) ? (
      <VoiceMessage
        message={m}
        bare
        under={Boolean(body || quote)}
        own={solidInk ? { ink: solidInk, fill: myFill } : undefined}
        behind={[myFill]}
      />
    ) : null;
    const quoted = !quote ? null : page ? (
      <View style={styles.myQuote}>
        <QuoteLine block reply={quote} onJump={onQuote} />
      </View>
    ) : (
      <QuotePlate reply={quote} onJump={onQuote} {...(solidInk ? { ink: solidInk } : {})} />
    );
    // A choice's answer or my bubble. Media and files keep their own place even when there are no typed words.
    const lead = choiceReply ? (
      <View style={styles.meFiles}>{choiceReply}</View>
    ) : body || player || passedWords ? (
      <View
        ref={holdParts?.bubble}
        style={[
          bubbled ? lookRows.bubble : styles.bubble,
          styles.bubbleEnd,
          player && styles.myVoice,
          shape,
          { backgroundColor: myFill },
          bubbleEdge,
        ]}
      >
        <ThreadBubbleVeil corners={shape} />
        {quoted}
        {body ? (
          <ClippedMessage id={m.id} behind={[myFill]} ink={solidInk} stamp={stampOf(true, solidInk)} lift={stampLift}>
            <MentionedSessions meta={m.meta} readOnly={readOnly}>
              <MessageText
                body={body}
                selectable={false}
                accent={accent}
                channelRefs={channelRefsOf(m.meta)}
                everyone={m.meta?.mentionsEveryone === true}
                {...(solidInk ? { ink: solidInk } : {})}
                {...(stampWords ? { stamp: stampWords } : {})}
              />
            </MentionedSessions>
          </ClippedMessage>
        ) : null}
        {player}
        {passed(myFill, Boolean(body || player || quote), solidInk)}
      </View>
    ) : null;
    return shaking(
      <Pressable
        accessible={readAsOne}
        onPress={onTap}
        onLongPress={press}
        delayLongPress={380}
        accessibilityHint={press ? t("mobile.chat.longPressHint") : undefined}
        style={({ pressed }) => [
          styles.me,
          bubbled ? lookRows.myBubbles : lookRows.myPage,
          rowFrame(rhythm.block, rowGap),
          bubbled && styles.ownBox,
          pressed && press && styles.mePressed,
        ]}
      >
        <SwipeSlide on={!stamped} style={styles.meSlide}>
          <RowParts top={cardTop} part={bubblePart}>
            <View style={[styles.meParts, { gap: rhythm.part }]}>
              {/* No name stands over my own words: a screen reader says whose they are, once a turn, as it does others'. */}
              {grouped ? null : (
                <View
                  collapsable={false}
                  accessible={!readAsOne}
                  accessibilityLabel={t("common.you")}
                  style={styles.heard}
                />
              )}
              {m.pinned ? (
                <View style={[styles.pinLine, styles.meEnd, { marginBottom: PIN_GAP - rhythm.part }]}>
                  <PinMark />
                  <Text variant="caption" tone="faint">
                    {t("mobile.pins.mark")}
                  </Text>
                </View>
              ) : null}
              {liveRef ? <MessageAbout liveRef={liveRef} messageId={m.id} end /> : null}
              {/* With no words there is no bubble to hold it. */}
              {quote && ((!body && !player && !passedWords) || choiceReply) ? (
                <View style={styles.meEnd}>
                  {page ? (
                    <QuoteLine block reply={quote} onJump={onQuote} />
                  ) : (
                    <QuotePlate reply={quote} onJump={onQuote} />
                  )}
                </View>
              ) : null}
              {captioned ? attachments : null}
              {lead}
              {body && !m.local && HTTPS_LINK_RE.test(body) ? (
                <LinkPreviews body={body} messageId={m.id} align="end" />
              ) : null}
              {passedFrom ? (
                <View style={styles.meEnd}>
                  <ForwardedFrom forwarded={passedFrom} />
                </View>
              ) : null}
              {media ? (
                <View style={styles.meFiles}>
                  <ChatMedia media={media} align="end" liveId={m.id} />
                </View>
              ) : null}
              {captioned ? null : attachments}
              {/* The time waits on the pull: what it came through stays under it. */}
              {viaFoot ? (
                <View style={styles.meEnd}>
                  <ViaLine via={viaFoot} />
                </View>
              ) : null}
              {m.mentionedAgentIds.length > 0 ? <TalkAskLines message={m} end /> : null}
              {cards}
              {missionDecision}
              {foot}
            </View>
          </RowParts>
          {/* Under my newest message on a page, until something is said after it: when it went, the receipt's mark
            ending its line. A send in flight has it too (its own clock), so nothing moves when the server's copy
            lands. A pull to the left shows every other message's. */}
          {m.local !== "failed" && page && tail ? (
            <View style={styles.meTime}>
              <Text variant="caption" tone="muted">
                {when.time(m.createdAt)}
              </Text>
              <ReceiptMark message={m} mine receipt={receipt} seenBy={seenBy} />
            </View>
          ) : null}
        </SwipeSlide>
        {swipeTime}
        {popNode}
        {reacting.node}
      </Pressable>,
    );
  }

  // Only the name gives way on a long byline. The clock stays beside it, and tags can wrap below both.
  const authorName = (
    <Text
      variant="footnote"
      tone={bubbled ? "muted" : page ? "ink" : "ink2"}
      style={[styles.name, nameSize, nameColor ? { color: nameColor } : undefined]}
      numberOfLines={1}
      accessibilityLabel={name}
      maxFontSizeMultiplier={nameSize ? CHAT_TEXT_MAX_SCALE : undefined}
    >
      {name}
    </Text>
  );
  const clock = (
    <Text
      variant="footnote"
      numberOfLines={1}
      tone="muted"
      style={[styles.clock, timeSize]}
      maxFontSizeMultiplier={timeSize ? CHAT_TEXT_MAX_SCALE : undefined}
    >
      {when.time(latest?.at ?? m.createdAt)}
    </Text>
  );
  // On a page the routine is a quiet word between the name and the time (`RoutineName`), and the report it answers is
  // in its menu; in the other looks both are the tag after them (`RoutineNote`).
  const routineName = routine && page ? <RoutineName id={routine.id} name={routine.name} /> : null;
  // Keep the face with the author's name when a long source wraps onto a second line.
  const relayFace = source !== null && !look.faces ? <Face who={m.author} size={HEADING_FACE} live={false} /> : null;
  // In channels each turn gets one byline: the name, then its time. DMs keep just the tags that carry information.
  // Compact names every turn, on its words' first line.
  const named = source !== null || showBubbleAuthor(look.names, Boolean(helping));
  const who = () => (
    <View
      style={[styles.who, source !== null && styles.relayRow, m.author.type === "person" && page && styles.whoRoom]}
    >
      {compact ? (
        <>
          {relayFace}
          {authorName}
        </>
      ) : named ? (
        <View style={[styles.byline, source !== null && styles.relayRow]}>
          {relayFace}
          {authorName}
          {routineName}
          {/* A done reply's work, right after the name (`workPlaceOf`). */}
          {workAt === "name" ? workLine : null}
          {look.names && !faceLane ? clock : null}
        </View>
      ) : routineName ? (
        // A DM names nobody: the routine heads its words, with the time only its latest report has.
        <View style={styles.byline}>
          {routineName}
          {earlier.length > 0 ? clock : null}
        </View>
      ) : workAt === "name" ? (
        workLine
      ) : null}
      {source !== null ? (
        <View style={styles.source}>
          <Icon name="redo" size={14} color={c.muted} />
          <Text
            variant="footnote"
            tone="muted"
            style={[styles.shrink, timeSize]}
            maxFontSizeMultiplier={CHAT_TEXT_MAX_SCALE}
          >
            {source ? t("coding.relayed", { app: source }) : t("coding.update")}
          </Text>
        </View>
      ) : null}
      {app ? <Tag icon="bolt" label={t("integrations.badge")} hint={t("integrations.appTip", { name })} /> : null}
      {app?.sender ? (
        <Tag
          icon="person"
          label={t("integrations.sender", { sender: app.sender })}
          hint={t("integrations.senderTip", { sender: app.sender, name })}
        />
      ) : null}
      {reminding ? (
        <ReminderNote
          onOpen={reminderRoutine ? () => router.push(routineHref(reminderRoutine)) : null}
          forName={remindsMe ? null : reminds || leadingMention(rowBody) || t("channel.unknownPerson")}
        />
      ) : null}
      {asker ? (
        <Tag
          icon="person"
          label={askerId === meId ? t("chat.notice.askedByYou") : t("chat.notice.askedBy", { person: asker })}
          hint={t("chat.notice.askedByTip", { person: asker, agent: name })}
        />
      ) : null}
      {routine && !routineName ? (
        <RoutineNote
          name={routine.name}
          onOpen={() => router.push(routineHref(routine.id))}
          report={report ? { open: reportOpen, onToggle: toggleReport } : null}
        />
      ) : null}
      {talker ? (
        <Text
          variant="footnote"
          tone="faint"
          numberOfLines={1}
          style={styles.shrink}
          accessibilityHint={t(talkerWaited(meta) ? "chat.notice.talkerWaitingTip" : "chat.notice.talkerTip")}
        >
          {t(talkerWaited(meta) ? "chat.notice.talkerWaiting" : "chat.notice.talker")}
        </Text>
      ) : null}
      {helping ? <HelpingTag consultation={helping} channelId={m.channelId} /> : null}
      {viaText && !bubbled ? <ViaLine via={viaText} /> : null}
      {/* A done reply's work, after the time and what the message is (`workPlaceOf`). */}
      {workAt === "time" ? workLine : null}
      {brainWait ? <AwayPill message={m} /> : null}
      {m.pinned ? <PinMark /> : null}
      {(receipt || seenBy) && !m.local && !bubbled ? (
        <View style={compact ? undefined : [styles.whoMark, nameSize ? { height: nameSize.lineHeight } : null]}>
          <ReceiptMark message={m} mine={mine} receipt={receipt} seenBy={seenBy} />
        </View>
      ) : null}
    </View>
  );
  const pinLine =
    grouped && m.pinned ? (
      <View style={[styles.pinLine, { marginBottom: PIN_GAP }]}>
        <PinMark />
        <Text variant="caption" tone="faint">
          {t("mobile.pins.mark")}
        </Text>
      </View>
    ) : null;
  // Someone else's bubble: the gray, lifted off a background; a mention of me tints it amber.
  const otherBubble = tintsMe ? mixHex(otherFill, c.amber, AMBER_TINT) : otherFill;
  // A fold's fade, a table's fixed column and the text all sit on the same surface.
  const behindWords = bubbled ? [otherBubble] : tintsMe ? [c.bg, `${c.amber}17`] : [c.bg];
  const wordsSurface = bubbled ? otherBubble : tintsMe ? mixHex(c.bg, c.amber, 0x17 / 0xff) : c.bg;
  const channelRefs = body ? channelRefsOf(m.meta) : undefined;
  const everyone = m.meta?.mentionsEveryone === true;
  const saying = (text: string, stamp?: { time: string; marks: boolean }) => (
    <MentionedSessions meta={m.meta} readOnly={readOnly}>
      <MessageText
        body={text}
        muted={workOver}
        selectable={false}
        {...(stamp ? { stamp } : {})}
        accent={accent}
        channelRefs={channelRefs}
        everyone={everyone}
      />
    </MentionedSessions>
  );
  const says: ReportSays = { accent, channelRefs, everyone };
  const waitFallback = () =>
    body ? (
      <MessageText body={body} selectable={false} accent={accent} channelRefs={channelRefs} everyone={everyone} />
    ) : null;
  const said = deviceWait ? (
    <DeviceWait message={m} fallback={waitFallback()} />
  ) : brainWait ? (
    <BrainWait message={m} fallback={waitFallback()} />
  ) : isAgent && meta?.bodyCode === "no_internet" && body ? (
    // No internet: its words, then the way out or the card it ended as (`NoInternetFoot`).
    <View>
      {saying(body)}
      <NoInternetFoot message={m} />
    </View>
  ) : choiceReply ? (
    choiceReply
  ) : latest ? (
    <>
      {earlier.map((part, i) => (
        <ReportLine
          key={part.at}
          kept={reportLineKey(m.id, i)}
          at={part.at}
          body={part.body}
          lit={lit}
          says={says}
          onLongPress={press}
        />
      ))}
      <View style={earlier.length > 0 ? styles.latest : null}>
        {/* Its own words and its own height: under an earlier, longer one's it stood cut with nothing more to show. */}
        <ClippedMessage
          key={latest.at}
          id={m.id}
          part={latest.at}
          behind={behindWords}
          lead={news?.start ? <ReportWords report={news} folded says={says} /> : undefined}
        >
          {news ? <ReportWords report={news} says={says} /> : saying(latest.body)}
        </ClippedMessage>
      </View>
    </>
  ) : body ? (
    <ClippedMessage
      id={m.id}
      behind={behindWords}
      lead={talk ? saying(talk.lead) : undefined}
      // In a bubble, where its words end keeps the bubble no taller than them (`useBubbleCap`).
      onEnd={bubbled && !voiceOf(meta) && !passedWords ? bubbleCap.onEnd : undefined}
      stamp={stampOf(mine)}
      lift={stampLift}
    >
      {saying(body, stampWords)}
    </ClippedMessage>
  ) : null;
  const words = said ? <WordsSurfaceContext.Provider value={wordsSurface}>{said}</WordsSurfaceContext.Provider> : null;
  const passedPart = passed(wordsSurface, Boolean(words));
  // What a message is says itself on its name's line, quiet (a routine it answers, a reminder, an app, who asked it):
  // a DM's bubbles, which name nobody, show that line for it.
  const tagged = Boolean(
    source !== null || app || (viaText && !bubbled) || asker || reminder || routine || talker || helping || m.pinned,
  );
  // Whom a reminder is for: me, or someone the workspace names (else the handle its words opened with).
  const remindsMe = reminding?.forUserId ? reminding.forUserId === meId : mentionsMe;
  const reminds = reminding?.forUserId ? dir.nameOf({ type: "person", id: reminding.forUserId }) : "";
  const opener = opened?.said ? <MessageText body={opened.said} selectable={false} accent={accent} /> : null;
  // Outside a bubble the line it opened with is a part of its own, as the web's second text.
  const openerPart = opener && words ? <View style={{ marginBottom: rhythm.part }}>{opener}</View> : opener;
  const reportOpened =
    report && reportOpen ? (
      <View
        style={[
          styles.report,
          // On a plate a step off what is around it, never a bar at its left edge.
          { backgroundColor: c.plate },
          (inBubble || opener || words) && { marginBottom: rhythm.part },
        ]}
      >
        <MessageText body={report} />
        {routineName ? (
          // Opened from its menu: closed from here.
          <Pressable
            onPress={toggleReport}
            accessibilityRole="button"
            hitSlop={NAME_LINE_SLOP}
            style={({ pressed }) => [styles.reportHide, pressed && styles.pressedDim]}
          >
            <Text variant="footnote" tone="muted">
              {t("channel.routineReportHide")}
            </Text>
          </Pressable>
        ) : null}
      </View>
    ) : null;

  // A DM's bubbles name nobody (`look.names` off): a card that comes alone (a question, the browser) carries no name
  // line either, unless a tag has something to say.
  const nameLine = !grouped && !(bubbled && !look.names && !tagged);
  // A done reply's work (ADR 0273, addendum of 2026-12-14, the second round): a quiet line where `workPlaceOf` puts
  // it, its lines a card under that line once opened (before the words, after them in Compact). Left open, it comes
  // back open (`keptOpen`).
  const workAt = workPlaceOf(look.style, nameLine);
  const workAgent = agent?.name ?? name;
  const workVia = kept
    ? keptWorkVia(t, language, workAgent, opened?.lines ?? kept.items, shows)
    : steps && m.agentRunId && !meta?.workUpdate
      ? savedWorkVia(t, language, workAgent, meta, onCards, shows)
      : null;
  const workLine = workVia ? (
    <WorkViaLine via={workVia} open={workOpen} onToggle={toggleWork} color={color} text={timeSize} />
  ) : null;
  const workFold =
    !workVia || !workOpen ? null : kept ? (
      <TurnTools items={opened?.lines ?? kept.items} agentName={workAgent} color={color} done settled quiet />
    ) : m.agentRunId ? (
      <SavedTools
        runId={m.agentRunId}
        messageId={m.id}
        meta={meta}
        agentName={workAgent}
        color={color}
        skipScreens={onCards}
        quiet
      />
    ) : null;
  // Opened under the name's line on a page: the name stands as far over its lines as they stand over the words.
  const foldUnderName = workAt === "time" && workFold !== null;
  // The words, receipts, work updates, summary and requests can occupy several bubbles in this row. They share a turn
  // with the neighbouring rows. Keep file tiles and reaction pills outside that run.
  const summary = isAgent && actionKind === "team_week";
  const requests = Number(Boolean(approvalId)) + Number(Boolean(question)) + Number(Boolean(secret));
  const { receipts, work, routines, workIndex, routineIndex, summaryIndex, requestIndex, cardCount } = replyCards(
    m,
    requests,
    summary,
    meId,
  );
  const hasBubble = inBubble || (bubbled && cardCount > 0);
  const count = Number(inBubble) + cardCount;
  const textShape = inBubble && cardCount ? bubbleCorners(bubbleAt(run, 0, count), false) : shape;
  const placement = bubbled && look.faces ? bubbleFaceAt(runAt) : null;
  const faceLane = placement === "base" || placement === "space";
  const bareTime = bubbled && !hasBubble && (attachments || media) && m.local !== "failed";
  const face = (size: number) =>
    app ? (
      <AppMark color={app.color} name={app.name} size={size} />
    ) : (
      <Face who={m.author} size={size} live={false} author />
    );
  const endFace = placement === "base" ? <View style={lookRows.bubbleFace}>{face(BUBBLE_FACE_SIZE)}</View> : null;
  // Only the card gets these corners. A file or the work log in the same row keeps its own frame.
  const cardAt = (node: ReactNode, index: number, key?: string) => (
    <BubblePartContext.Provider
      key={key}
      value={
        bubblePart && {
          ...bubblePart,
          corners: bubbleCorners(bubbleAt(run, Number(inBubble) + index, count), false),
          face: index === cardCount - 1 ? endFace : null,
        }
      }
    >
      {node}
    </BubblePartContext.Provider>
  );
  const speaker =
    bubbled && nameLine ? (
      <View style={[lookRows.bubbleHead, faceLane && lookRows.bubbleLabel]}>
        <View style={lookRows.bubbleAuthor}>{who()}</View>
      </View>
    ) : null;
  const quoteUnder = page && quote ? <QuoteLine block reply={quote} onJump={onQuote} /> : null;
  // A stopped reply with no words: its line is the first thing under the name (or a bubble's byline), where the words
  // would start.
  const stopFirst =
    !compact &&
    !inBubble &&
    !quoteUnder &&
    !words &&
    !passedOn &&
    !pinLine &&
    !reportOpened &&
    !opener &&
    !media &&
    !captioned &&
    !workFold &&
    !(bubbled && viaFoot) &&
    !(voiceOf(meta) && !voiced) &&
    !(isAgent && (meta?.speedFallback === true || standIn)) &&
    !spilled &&
    !wentOn;
  // On a page a DM's row says nothing over its words but what they need (a routine, the work done): with none of it
  // there is no line, not an empty one.
  const headed =
    nameLine &&
    (!page || look.names || tagged || workLine !== null || brainWait || Boolean((receipt || seenBy) && !m.local));
  // Whether that line has the time: a screen reader hears it there, not again on the pull's.
  const clocked = headed && !compact && (named ? look.names && !faceLane : routineName !== null && earlier.length > 0);
  const stopUnderName = headed && stopFirst;
  const pageHead =
    page && headed ? (
      <PageHead
        face={look.faces ? face(PAGE_FACE) : null}
        // An agent's face says it is one.
        named={named && m.author.type !== "agent"}
        // A report's first line has its own room under the name.
        over={
          Boolean(words || passedPart || opener || reportOpened || quoteUnder) &&
          !foldUnderName &&
          (earlier.length === 0 || Boolean(opener || reportOpened || quoteUnder))
        }
      >
        {who()}
      </PageHead>
    ) : null;
  // In Bolhas that line, with no bubble behind it, starts where the name does (a grouped row's where its turn's words do).
  const stopInset = bubbled && stopFirst ? bareLineInset(placement, BUBBLE_X) : 0;
  const nameOrWords = Boolean(
    inBubble || (headed && !bubbled) || pinLine || reportOpened || opener || quoteUnder || words || passedPart,
  );
  return (
    <>
      {pairRow && m.author.id ? (
        <View style={{ marginTop: rhythm.turn }}>
          <ConsultPairRow askerId={m.author.id} channelId={m.channelId} items={paired} />
        </View>
      ) : null}
      {missedCall ? (
        <View style={eventRowFrame(rhythm.turn)}>
          <AgentMissedCall message={m} line={missedCall} canWrite={canReply} readOnly={readOnly} />
        </View>
      ) : null}
      {liveRef ? (
        <View style={[styles.aboutAbove, { paddingLeft: aboveInset(look), marginTop: rowGap }]}>
          <MessageAbout liveRef={liveRef} messageId={m.id} />
        </View>
      ) : null}
      {quote && quoteAbove ? (
        <QuoteAbove look={look} reply={quote} onJump={onQuote} gap={liveRef ? 0 : rowGap} />
      ) : null}
      <Pressable
        accessible={readAsOne}
        onPress={onTap}
        onLongPress={press}
        delayLongPress={380}
        accessibilityHint={press ? t("mobile.chat.longPressHint") : undefined}
        style={({ pressed }) => [
          styles.msg,
          page && lookRows.pageRow,
          bubbled && lookRows.bubblesRow,
          faceLane && lookRows.bubbleTurn,
          // A bubble row paints nothing past its own box: the list puts the next row right under it, and a bubble
          // drawn taller than its row (its frame lagging its layout) covered the messages after it.
          bubbled && styles.ownBox,
          compact && lookRows.compactRow,
          rowFrame(rhythm.block, rowGap),
          // On the quote it answers (or the line about a file's part), its plate never over it.
          quoteAbove && styles.replied,
          liveRef !== null && styles.replied,
          pressed && press && { backgroundColor: c.sunken },
        ]}
      >
        {/* A mention of me in a compact row: a plate in the amber tint says it, with round corners, off the screen's
            edges and clear of the words (`mentionPlateFrame`); no accent bar on its left edge. In bubbles the bubble
            says it. */}
        {tintsMe && !inBubble ? (
          <View
            pointerEvents="none"
            style={[
              styles.mentionPlate,
              mentionPlateFrame(rhythm.block, plateGap, quoteAbove || liveRef !== null),
              { backgroundColor: `${c.amber}17` },
            ]}
          />
        ) : null}
        {/* Its face and its body move together with the pull to the times (`RowLanes`): in bubbles they give way only
            when the bubble is too wide for them (its bubbles end sooner than mine at the screen's edge, so that much
            room is there before it moves), so the bubble never runs under the face; a page's words and a compact row
            run to the screen's edge, and slide over for their time. A bubble that holds its time stays. */}
        <RowLanes
          move={!bubbled ? "slide" : stamped ? null : "giveWay"}
          bubble={cardCount ? "card" : inBubble ? "text" : null}
          spare={ROW_BODY_INSET.bubbles.right - BUBBLES_EDGE}
          slot={
            look.faces && compact
              ? {
                  style: [styles.avslot, lookRows.compactSlot],
                  face: grouped ? (
                    // A grouped row's receipt in its face's place, on its first line: a tap opens who it went to.
                    (receipt || seenBy) && !m.local && !inBubble ? (
                      <View style={[styles.slotMark, { height: look.text?.lineHeight ?? 24 }]}>
                        <ReceiptMark message={m} mine={mine} receipt={receipt} seenBy={seenBy} />
                      </View>
                    ) : null
                  ) : (
                    face(COMPACT_FACE)
                  ),
                }
              : null
          }
          bodyStyle={[styles.body, { gap: rhythm.part }]}
        >
          {(lane) => (
            <>
              {/* Its event lines (stopped, a stand-in, a request) start where its words start, as on the web. */}
              <EventPillStart.Provider value>
                <RowParts top={cardTop} part={bubblePart}>
                  {speaker}
                  {workAt === "line" && workLine ? (
                    <View style={bubbled ? styles.workOnBubble : null}>{workLine}</View>
                  ) : null}
                  {workAt === "line" || workAt === "name" ? workFold : null}
                  {!hasBubble && endFace}
                  {captioned ? attachments : null}
                  {nameOrWords ? (
                    <View onLayout={inBubble ? lane.onArea : undefined}>
                      {inBubble ? (
                        <>
                          {cardCount === 0 && endFace}
                          {pinLine}
                          {reportOpened}
                          <View
                            ref={holdParts?.bubble}
                            onLayout={(e) => {
                              lane.onBubble?.(e);
                              bubbleCap.onBubble(e);
                            }}
                            style={[
                              lookRows.bubble,
                              wide && styles.wideBubble,
                              voiced && styles.voicedBubble,
                              textShape,
                              { backgroundColor: otherBubble },
                              bubbleEdge,
                              !voiced && !passedWords && bubbleCap.capStyle,
                            ]}
                          >
                            <ThreadBubbleVeil corners={textShape} />
                            {quote ? <QuotePlate reply={quote} onJump={onQuote} /> : null}
                            {opener}
                            {words}
                            {passedPart}
                            {voiced ? (
                              <VoiceMessage
                                message={m}
                                bare
                                under={Boolean(quote || opener || words)}
                                behind={[otherBubble]}
                                {...(voiceColor ? { tone: voiceColor } : {})}
                              />
                            ) : null}
                          </View>
                        </>
                      ) : compact && !grouped ? (
                        <>
                          <View style={styles.compactLine}>
                            {who()}
                            {!reportOpened && !opener ? words : null}
                          </View>
                          {reportOpened}
                          {openerPart}
                          {reportOpened || opener ? words : null}
                          {passedPart}
                        </>
                      ) : (
                        <>
                          {pageHead}
                          {foldUnderName ? (
                            <View
                              style={{
                                marginTop: rhythm.part,
                                marginBottom:
                                  reportOpened || opener || quoteUnder || words || passedPart ? rhythm.part : 0,
                              }}
                            >
                              {workFold}
                            </View>
                          ) : null}
                          {pinLine}
                          {quoteUnder ? (
                            <View style={words || passedPart || opener || reportOpened ? styles.quoteOver : null}>
                              {quoteUnder}
                            </View>
                          ) : null}
                          {reportOpened}
                          {openerPart}
                          {words}
                          {passedPart}
                        </>
                      )}
                    </View>
                  ) : null}
                  {passedFrom ? <ForwardedFrom forwarded={passedFrom} /> : null}
                  {media ? <ChatMedia media={media} liveId={m.id} /> : null}
                  {bubbled && viaFoot ? <ViaLine via={viaFoot} /> : null}
                  {body && words && !m.local && HTTPS_LINK_RE.test(body) ? (
                    <LinkPreviews body={body} messageId={m.id} />
                  ) : null}
                  {voiceOf(meta) && !voiced ? <VoiceMessage message={m} /> : null}
                  {isAgent && meta?.speedFallback === true ? <SpeedFallbackLine message={m} /> : null}
                  {isAgent && standIn ? <ModelStandInLine message={m} text={standIn} /> : null}
                  {spilled ? <SpilledLine text={spilled} /> : null}
                  {wentOn ? <WentOnLine account={wentOn} /> : null}
                  {(stopped || providerCut) && m.agentRunId ? (
                    <EventPillUnderName.Provider
                      value={stopUnderName ? (bubbled ? 0 : rhythm.part - PAGE_UNDER_NAME) : null}
                    >
                      <StoppedLine
                        message={m}
                        runId={m.agentRunId}
                        inset={stopInset}
                        stopped={
                          stopped ?? {
                            byUserId: null,
                            byAgentId: null,
                            code: null,
                            continuedRunId: providerCut?.continuedRunId ?? null,
                          }
                        }
                        limit={providerCut ? "failed" : undefined}
                      />
                    </EventPillUnderName.Provider>
                  ) : null}
                  {receipts.length
                    ? cardAt(<Receipts message={m} list={receipts} onTap={onTap} onLongPress={press} />, 0)
                    : null}
                  {tasks.length > 0 ? <HandedTaskChips tasks={tasks} /> : null}
                  {isAgent && viewRefsOf(meta).length > 0 ? <ViewChips message={m} /> : null}
                  {isAgent && teamChecksOf(meta, m.author.id).length > 0 ? <TeamChecks message={m} /> : null}
                  {isAgent && reachOf(meta).length > 0 ? <ReachLines message={m} /> : null}
                  {m.author.type === "person" && m.mentionedAgentIds.length > 0 ? <TalkAskLines message={m} /> : null}
                  {isAgent && feedbackOfferOf(meta) ? <FeedbackOfferRow message={m} /> : null}
                  {isAgent && meta?.contactOffer ? <ContactOfferRow message={m} /> : null}
                  {work ? cardAt(<MessageWorkLine message={m} threaded={Boolean(thread)} />, workIndex) : null}
                  {routines.map((ref, i) => cardAt(<RoutineRunBubble routineRef={ref} />, routineIndex + i, ref.runId))}
                  {!m.local && works?.length ? <HandedWorkLines message={m} works={works} before={before} /> : null}
                  {captioned ? null : attachments}
                  {bareTime ? timeMark(mine, true, undefined, true) : null}
                  {trails && m.author.id && trails.browser.length > 0 ? (
                    <TrailCard
                      agentId={m.author.id}
                      runId={m.agentRunId ?? null}
                      steps={trails.browser}
                      stopped={stopped}
                      recent={trails.recent}
                    />
                  ) : null}
                  {trails && m.author.id && trails.desktop.length > 0 ? (
                    <TrailCard
                      agentId={m.author.id}
                      runId={m.agentRunId ?? null}
                      steps={trails.desktop}
                      stopped={stopped}
                      screen="desktop"
                    />
                  ) : null}
                  {cards}
                  {/* Compact's work: its quiet line after the words and their cards, its lines under it. */}
                  {workAt === "after" ? workLine : null}
                  {workAt === "after" ? workFold : null}
                  {/* What waits for a person's click comes last, after the words and the tools. Each card with work of its
                    own before it knows it has nothing to show (queries, the directory, a clock) is drawn only on a
                    message that carries it: under every agent's message, a scroll paid for all of them on each row.
                    A card that draws nothing for a message without it isn't mounted on one either. */}
                  {isAgent && noAiCardOf(meta) ? <NoAiCard message={m} /> : null}
                  {isAgent && costlyProposalOf(meta) ? <CostlyProposalCard message={m} /> : null}
                  {isAgent && usagePauseCardOf(meta) ? <UsagePauseCard message={m} /> : null}
                  {isAgent && usageWaitOf(meta) ? <UsageWaitCancel message={m} /> : null}
                  {isAgent && messageToolOff(meta) ? <WaitToolOffAction message={m} /> : null}
                  {isAgent && agentProposalOf(meta) ? <ProposalCard message={m} /> : null}
                  {isAgent && teamProposalOf(meta) ? <TeamCard message={m} /> : null}
                  {isAgent && replyChipsOf(meta) ? <ReplyChips message={m} /> : null}
                  {isAgent && actionCardOf(meta) ? <OfferCard message={m} /> : null}
                  {isAgent && filesTextOnlyOf(meta) ? <FilesTextOnlyFix message={m} /> : null}
                  {isAgent && messageProposalCards(meta).length > 0 ? <InstructionProposals message={m} /> : null}
                  {isAgent && settingsCard ? <SettingsProposals message={m} /> : null}
                  {summary ? cardAt(<TeamWeek message={m} />, summaryIndex) : null}
                  {approvalId
                    ? cardAt(<ApprovalInline approvalId={approvalId} messageId={m.id} />, requestIndex)
                    : null}
                  {handoff ? <HandoffCard handoff={handoff} /> : null}
                  {question
                    ? cardAt(
                        question.kind === "location" ? (
                          <LocationCard key={`${question.id}:${question.status}`} question={question} />
                        ) : (
                          <QuestionCard
                            key={`${question.id}:${question.status}`}
                            question={question}
                            asker={helping ? (agent?.name ?? name) : undefined}
                            why={typeof meta?.why === "string" ? meta.why : undefined}
                          />
                        ),
                        requestIndex + (approvalId ? 1 : 0),
                      )
                    : null}
                  {secret
                    ? cardAt(
                        secret.items ? (
                          <SecretItemsCard key={`${secret.id}:${secret.status}`} request={secret} />
                        ) : (
                          <SecretCard key={secret.id} request={secret} />
                        ),
                        cardCount - 1,
                      )
                    : null}
                  {missionDecision}
                  {foot}
                </RowParts>
              </EventPillStart.Provider>
              {hintNode}
            </>
          )}
        </RowLanes>
        {/* A pull to the left shows its time, in the row's gutter (a page's and a compact row's mark stays on its first
            line). A bubble whose words end with it, and a bare file, have none to show. */}
        {!bubbled || (hasBubble && !stamped) ? (
          <SwipeTime said={clocked}>
            <Text variant="caption" tone="muted">
              {when.time(m.createdAt)}
            </Text>
            {inBubble && (receipt || seenBy) ? (
              <ReceiptMark message={m} mine={mine} receipt={receipt} seenBy={seenBy} />
            ) : null}
          </SwipeTime>
        ) : null}
        {popNode}
        {reacting.node}
      </Pressable>
    </>
  );
}

/** Reactions are stored by name: the thumbs up is `+1` (feedback to the agent). */
const THUMBS = "+1";
/** The emoji that pops where the finger was: its box, and how long it stays. */
const POP = 24;
const POP_MS = 420;

let taught: boolean | null = null;
const isTaught = () => {
  if (taught === null) taught = readValueSync(STORED.doubleTapTaught) === "1";
  return taught;
};
function teachDoubleTap() {
  if (taught === true) return;
  taught = true;
  writeValueSync(STORED.doubleTapTaught, "1");
}
/** The one row that carries the hint this time (the first agent's row to ask for it). */
let hintOwner: string | null = null;
/** How long the hint has to be on screen to count as seen. */
const HINT_SEEN_MS = 6000;

/**
 * Whether this row shows "Toque duplo = 👍": one row per app run, never again once it has been on screen for a
 * while or the person double tapped anywhere.
 */
function useDoubleTapHint(id: string | null): boolean {
  const [shown] = useState(() => {
    if (!id || isTaught()) return false;
    if (hintOwner === null) hintOwner = id;
    return hintOwner === id;
  });
  useEffect(() => {
    if (!shown) return;
    const timer = setTimeout(teachDoubleTap, HINT_SEEN_MS);
    return () => clearTimeout(timer);
  }, [shown]);
  return shown;
}

/** Past this long with no answer from the server (ms), a send says "Sending" under it. */
const SLOW_SEND_MS = 2000;

/**
 * My message on its way reads as sent the moment it is (its words in ink, its time): "Sending" only when the server is
 * really slow to take it (`SLOW_SEND_MS`); offline, a clock and when it will go. With large files, how much of them went
 * and its Cancel.
 */
function Sending({
  offline,
  end,
  files,
  clientId,
  onCancel,
}: {
  offline: boolean;
  end: boolean;
  files: LocalFile[];
  clientId: Message["clientId"];
  onCancel: () => void;
}) {
  const { t, language } = useRowEnv();
  const c = useColors();
  const percent = useUploadPercent(files);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), SLOW_SEND_MS);
    return () => clearTimeout(timer);
  }, []);
  if (!offline && !slow) return null;
  return (
    <View style={[styles.status, end && styles.statusEnd]}>
      {offline ? <Icon name="clock" size={12} color={c.faint} /> : <InkOrbit size={10} color={c.faint} />}
      <Text variant="caption" tone="faint">
        {offline ? t("mobile.chat.offlineWait") : t("mobile.chat.sending")}
        {!offline && percent !== null ? ` ${formatPercent(language, percent)}` : null}
      </Text>
      {!offline && percent !== null && canCancelUpload(clientId) ? (
        <Pressable
          onPress={onCancel}
          accessibilityRole="button"
          hitSlop={UNSENT_SLOP}
          style={({ pressed }) => [styles.cancelSend, pressed && styles.pressedDim]}
        >
          <Text variant="caption" tone="ink" style={styles.retry}>
            {t("common.cancel")}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/**
 * A reply someone stopped: what it wrote stays, with one pill under it, "You stopped Ada · 14:16 | Continue" (Continue
 * alone under a long work's end its AI provider cut off). The run's stop notice, when the
 * conversation has it, gives the pill its words (who, the reason given with the stop) and draws nothing
 * itself (`stoppedRunsOf`). Continue picks up from where it stopped (a new run) and goes away once it did, for
 * everyone.
 */
function StoppedLine({
  message: m,
  runId,
  stopped,
  limit,
  inset = 0,
}: {
  message: Message;
  runId: string;
  /** From the words' edge to where the name starts, when no bubble is behind the line (Bolhas). */
  inset?: number;
  stopped: ReplyStop & { continuedRunId: string | null };
  /** Its long work failed on its AI provider (the end's text already says so, so the actions stand alone): nobody stopped it. */
  limit?: "failed";
}) {
  const { t } = useRowEnv();
  const orgId = useOrgId();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const meId = useRowMeId();
  const dir = useRowDirectory();
  const [busy, setBusy] = useState(false);
  // The stop's notice, when it is in this conversation: who stopped it, the reason, its time.
  const stop = useStoppedRun(limit ? null : runId);
  // Continued here or on another device (`run.continued`), or already in the message's meta.
  const continued = useContinuedRun(m.id) ?? stopped.continuedRunId;
  const by = limit ? null : stop?.notice.byUserId || stopped.byUserId;
  const byMe = Boolean(meId) && by === meId;
  // The pill names whoever it can (`stopLine`); these are its words when it can't: the plain stop, or its cause when
  // no person stopped it (an archived agent, a closed workspace).
  const fallback = limit
    ? null
    : by
      ? t("mobile.chat.stopped.plain")
      : (runErrorText(t, stopped.code) ?? t("mobile.chat.stopped.plain"));
  const author = m.author.id ? dir.agentById.get(m.author.id) : undefined;
  const owner = author?.ownerUserId ?? null;
  // Holding the role that answers for it counts as its owner (ADR 0085, addendum of 2026-11-21).
  const owns = ownsIn(dir.memberById, meId, author);
  const loaded = [
    ...(qc.getQueryData<Message[]>(keys.messages(orgId, m.channelId)) ?? []),
    ...((m.threadId && qc.getQueryData<Message[]>(keys.thread(orgId, m.channelId, m.threadId))) || []),
  ];
  // Same people who may stop it (the server checks again): who manages the agent, its owner, or who asked.
  const may =
    byMe ||
    Boolean(meId && workRequester(m, loaded) === meId) ||
    mayStopRun(
      { agentId: m.author.id ?? "", threadId: m.threadId ?? m.id, triggerMessageId: m.meta?.workEnd ? m.id : null },
      { meId, manageAgents: managesAgent(author), agentOwnerId: owner, owns, messages: loaded },
    );
  // The agent works here again, or wrote after the stop: it went on, the stop offers nothing.
  const movedOn = useStopMovedOn(runId);
  // Only a stop a person made (also through the right hand) or a provider-cut work picks up again: never the system's.
  const recovery = recoveryActions({ limit, by, may, continued, busy, movedOn });
  const onContinue = () => {
    setBusy(true);
    api.agents
      .continueRun(orgId, runId)
      .then(({ runId: newRunId }) => cacheContinued(qc, orgId, m.channelId, m.id, newRunId))
      .catch((err: unknown) => {
        setBusy(false);
        // Refused for a reason it can say (already continued, the agent busy here, not allowed): say it.
        // The event or a refetch hides the button when it has no job left.
        const code = errorCode(err);
        if (code === "run.not_continuable") {
          const key = m.threadId ? keys.thread(orgId, m.channelId, m.threadId) : keys.messages(orgId, m.channelId);
          void qc.invalidateQueries({ queryKey: key });
        }
        toast({
          title: code && CONTINUE_ERRORS.has(code) ? errorText(t, err) : t("mobile.chat.stopped.failed"),
          icon: "x",
        });
      });
  };
  if (fallback === null) {
    // A provider failure has one place to continue, change the model or key, or report the issue.
    if (!recovery) return null;
    return (
      <View style={[styles.recovery, inset ? { paddingLeft: inset } : null]}>
        {recovery.showContinue ? (
          <Button
            variant="secondary"
            size="sm"
            label={t("mobile.chat.stopped.continue")}
            loading={busy}
            onPress={onContinue}
          />
        ) : null}
        {m.author.id ? (
          <FailureActions
            failedAgent={m.author.id}
            code={failedContinuable(m.meta)?.code}
            params={failedContinuable(m.meta)?.params}
            runId={runId}
          />
        ) : null}
      </View>
    );
  }
  const agentName = dir.nameOf(m.author) || t("channel.unknownAgent");
  return (
    <View style={[styles.stopped, inset ? { paddingLeft: inset } : null]}>
      <StopPill
        agent={agentName}
        notice={stop?.notice}
        at={stop?.message.createdAt}
        byUserId={by}
        byAgentId={limit ? null : stopped.byAgentId}
        fallback={fallback}
        cont={
          recovery?.showContinue ? (
            <EventPillAction
              key="continue"
              lead="play"
              label={t("mobile.chat.stopped.continue")}
              loading={busy}
              onPress={onContinue}
            />
          ) : null
        }
      />
    </View>
  );
}

/** The person's pick sent from a choice card (ADR 0124): a check and what they picked. */
/**
 * The person's picks on a choice card, as the web draws them: the check on the first line, then a line per question,
 * the question quiet and the answer standing out. A reply that doesn't carry them apart is one line.
 */
function ChoiceReply({ body, meta }: { body: string; meta: Record<string, unknown> | undefined }) {
  const c = useColors();
  const rows = choiceReplyRows(body, meta);
  return (
    <View style={styles.choiceReply}>
      <LineIcon name="check" size={13} color={c.muted} variant="footnote" />
      {rows ? (
        <View style={styles.choiceRows}>
          {rows.map((r, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the card's questions in their order, never reordered
            <Text key={i} variant="footnote" tone="muted">
              {r.question}{" "}
              <Text variant="footnote" tone="ink" style={styles.medium}>
                {r.answer}
              </Text>
            </Text>
          ))}
        </View>
      ) : (
        <Text variant="footnote" tone="ink" style={[styles.medium, styles.shrink]}>
          {choiceReplyLine(body)}
        </Text>
      )}
    </View>
  );
}

/**
 * What a message is, beside its author's name (an app, who asked it, where it was written, a routine, a reminder):
 * quiet, as a done reply's work there (`WorkViaLine`, ADR 0273, addendum of 2026-12-14, the second round), its icon
 * and words faint and regular, with no plate. With `onPress` it opens what it stands for (the routine a message
 * answers).
 */
function Tag({
  icon,
  label,
  onPress,
  hint,
}: {
  icon: "bell" | "clock" | "bolt" | "person";
  label: string;
  onPress?: () => void;
  hint?: string;
}) {
  const c = useColors();
  const chip = (
    <View style={styles.tag} accessibilityHint={onPress ? undefined : hint}>
      <Icon name={icon} size={12} color={c.faint} />
      <Text variant="footnote" tone="faint" numberOfLines={1} style={styles.tagWords}>
        {label}
      </Text>
    </View>
  );
  if (!onPress) return chip;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityHint={hint}
      hitSlop={NAME_LINE_SLOP}
      style={({ pressed }) => [styles.tagPress, pressed && styles.pressedDim]}
    >
      {chip}
    </Pressable>
  );
}

/**
 * The routine a message answers (ADR 0053 §7), on its name's line as a done reply's work is (ADR 0273, addendum of
 * 2026-12-14, the second round): its mark and name, quiet, opening the routine; "Ver relatório" after them unfolds the
 * report it answers, when that report is here.
 */
function RoutineNote({
  name,
  onOpen,
  report,
}: {
  name: string;
  onOpen: () => void;
  report: { open: boolean; onToggle: () => void } | null;
}) {
  const { t } = useRowEnv();
  return (
    <View style={styles.notes}>
      <Tag icon="clock" label={name} onPress={onOpen} hint={t("channel.routineTagTip")} />
      {report ? (
        <Pressable
          onPress={report.onToggle}
          accessibilityRole="button"
          accessibilityState={{ expanded: report.open }}
          hitSlop={NAME_LINE_SLOP}
          style={({ pressed }) => [styles.shrink, pressed && styles.pressedDim]}
        >
          <Text variant="footnote" tone="faint" numberOfLines={1}>
            {`· ${t(report.open ? "channel.routineReportHide" : "channel.routineReport")}`}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/**
 * A reminder, on its name's line as a routine is: "Lembrete", opening the routine behind it when it has one, then whom
 * it is for (`forName` null: the viewer). Its words lose the mentions they open with: this says it.
 */
function ReminderNote({ onOpen, forName }: { onOpen: (() => void) | null; forName: string | null }) {
  const { t } = useRowEnv();
  return (
    <View style={styles.notes}>
      <Tag
        icon="bell"
        label={t("channel.reminder")}
        {...(onOpen ? { onPress: onOpen, hint: t("channel.reminderTip") } : {})}
      />
      <Text variant="footnote" tone="faint" numberOfLines={1} style={styles.shrink}>
        {`· ${forName ? t("channel.reminderFor", { name: forName }) : t("channel.reminderForYou")}`}
      </Text>
    </View>
  );
}

interface ViaText {
  lead: ReactNode;
  label: string;
  hint: string;
  /** The page it came from (a public post), which a tap opens in place of the sentence. */
  href?: string | null;
}

/**
 * "via Claude Code" beside a message's time, quiet as the time; a tap says the whole sentence ("Sent by Ana through
 * Claude Code"), which a screen reader hears too, or opens the post it came from. `dot`: the time follows on its line.
 */
function ViaLine({ via, dot }: { via: ViaText; dot?: boolean }) {
  const toast = useToast();
  const { href } = via;
  return (
    <Pressable
      onPress={() => (href ? openLink(href) : toast({ title: via.hint }))}
      // A tap opens the post: the whole sentence stays on a long press, as the web's tip.
      onLongPress={href ? () => toast({ title: via.hint }) : undefined}
      accessibilityRole={href ? "link" : undefined}
      accessibilityLabel={via.label}
      accessibilityHint={via.hint}
      hitSlop={NAME_LINE_SLOP}
      style={({ pressed }) => [styles.via, pressed && styles.pressedDim]}
    >
      {via.lead}
      <Text variant="caption" tone="muted" style={styles.shrink}>
        {dot ? `${via.label} ·` : via.label}
      </Text>
    </Pressable>
  );
}

/** On a card this agent posted while answering another agent's question: "ajudando o Theo · Ver conversa". */
function HelpingTag({ consultation: c, channelId }: { consultation: RunConsultation; channelId: string }) {
  const { t } = useRowEnv();
  const dir = useRowDirectory();
  const from = agentGrammar(dir.agentById.get(c.agentId)?.name ?? t("mobile.chat.someone"));
  return (
    <>
      <Text variant="footnote" tone="faint" numberOfLines={1} style={styles.shrink}>
        {withAgentFaces(t("chat.consultPanel.helping", { name: from.name, context: from.context }), [
          { name: from.name, agentId: c.agentId },
        ])}
      </Text>
      <Pressable
        onPress={() => router.push(consultationHref(c.id, channelId))}
        accessibilityRole="button"
        hitSlop={NAME_LINE_SLOP}
        style={({ pressed }) => [styles.shrink, pressed && styles.pressedDim]}
      >
        <Text variant="label" tone="muted" numberOfLines={1}>
          {t("chat.consultPanel.see")}
        </Text>
      </Pressable>
    </>
  );
}

/** Pinned: a small neutral pin (no colored dot). */
function PinMark() {
  const { t } = useRowEnv();
  const c = useColors();
  return (
    <View style={styles.pin} accessible accessibilityLabel={t("mobile.pins.mark")}>
      <Icon name="pin" size={12} color={c.faint} />
    </View>
  );
}

/**
 * People's pills show a count (mine outlined); an agent that reacted shows its face. Handed the row's reactions and
 * its toggle: the row reads them once.
 */
function Reactions({
  message: m,
  reactions,
  meId,
  end,
  fill,
  onToggle,
}: {
  message: Message;
  reactions: Message["reactions"];
  meId: string | null;
  end: boolean;
  /** The message's own tone: a bubble's gray in bubbles, a card's a step off a page. */
  fill: string;
  onToggle: (input: { reaction: string; on: boolean }) => void;
}) {
  const { t } = useRowEnv();
  const { colors: c, reducedMotion: reduced } = useTheme();
  const pills = reactionPills(reactions, meId);
  const shown = pills.length > 0 && !m.local;
  // Where each pill is: a reaction picked from the held message flies to its own (ADR 0310).
  const places = useHoldParts()?.pills.current;
  // A pill someone adds or takes back while the row shows fades and the others slide aside; those there when the row
  // mounts (scrolling to it) just show, and none lingers when the row goes.
  const motion = reduced ? {} : { entering: PILL_IN, exiting: PILL_OUT, layout: PILL_MOVE };
  return (
    <LayoutAnimationConfig skipEntering skipExiting>
      {shown ? (
        <View style={[styles.reacts, end && styles.meEnd]}>
          {pills.flatMap((p) => [
            ...(p.people > 0
              ? [
                  <Animated.View
                    key={`p:${p.reaction}`}
                    ref={(pill: NativeView | null) => {
                      if (pill) places?.set(p.reaction, pill);
                      else places?.delete(p.reaction);
                    }}
                    {...motion}
                  >
                    {/* The press's own light tap is the toggle's haptic. */}
                    <PressScale
                      onPress={() => onToggle({ reaction: p.reaction, on: !p.mine })}
                      fill={false}
                      // 30 drawn, 44 to the finger; not sideways, where the next pill is 6 away.
                      hitSlop={REACT_SLOP}
                      accessibilityRole="button"
                      accessibilityLabel={t("mobile.chat.reactionLabel", { emoji: p.emoji, count: p.people })}
                      accessibilityState={{ selected: p.mine }}
                      contentStyle={[styles.react, { backgroundColor: fill }, p.mine && { borderColor: c.outline }]}
                    >
                      <PillEmoji messageId={m.id} reaction={p.reaction} emoji={p.emoji} />
                      <Count value={p.people} size={14} />
                    </PressScale>
                  </Animated.View>,
                ]
              : []),
            ...p.agentIds.map((agentId) => (
              <Animated.View
                key={`a:${p.reaction}:${agentId}`}
                {...motion}
                accessible
                accessibilityLabel={t("mobile.chat.agentReacted", { emoji: p.emoji })}
                style={[styles.react, { backgroundColor: fill }]}
              >
                <Text variant="subhead" maxFontSizeMultiplier={CHROME_MAX_SCALE}>
                  {p.emoji}
                </Text>
                <AgentFace agentId={agentId} size={16} live={false} />
              </Animated.View>
            )),
          ])}
        </View>
      ) : null}
    </LayoutAnimationConfig>
  );
}

/** A pill's emoji: out of sight while the one just picked flies to it, a little larger for a moment as it lands. */
function PillEmoji({ messageId, reaction, emoji }: { messageId: string; reaction: string; emoji: string }) {
  const flight = useFlightTo(messageId, reaction);
  const words = (
    <Text variant="subhead" maxFontSizeMultiplier={CHROME_MAX_SCALE}>
      {emoji}
    </Text>
  );
  if (flight === null) return words;
  return (
    <Animated.View
      key={flight}
      style={flight === "air" ? styles.away : null}
      {...(flight === "landed" ? { entering: LANDED } : {})}
    >
      {words}
    </Animated.View>
  );
}

const REACT_SLOP = { top: 7, bottom: 7 };
const UNSENT_SLOP = { top: 14, bottom: 14, left: 12, right: 12 };
const EASE_OUT = Easing.bezier(0.23, 1, 0.32, 1);
/** A pill arriving: from 0.95 and clear to whole, in 150 ms (never from nothing). */
const PILL_IN: EntryExitAnimationFunction = () => {
  "worklet";
  return {
    initialValues: { opacity: 0, transform: [{ scale: 0.95 }] },
    animations: {
      opacity: withTiming(1, { duration: 150, easing: EASE_OUT }),
      transform: [{ scale: withTiming(1, { duration: 150, easing: EASE_OUT }) }],
    },
  };
};
const PILL_OUT = FadeOut.duration(120);
/** The emoji that flew to the pill, on it. */
const LANDED = new Keyframe({
  0: { transform: [{ scale: 1.24 }] },
  60: { transform: [{ scale: 0.96 }], easing: EASE_OUT },
  100: { transform: [{ scale: 1 }], easing: EASE_OUT },
}).duration(300);
const PILL_MOVE = LinearTransition.duration(200);
/** The emoji at the finger: in at once, rising a little as it leaves. */
const POP_IN: EntryExitAnimationFunction = () => {
  "worklet";
  return {
    initialValues: { opacity: 0, transform: [{ translateY: 0 }, { scale: 0.95 }] },
    animations: {
      opacity: withTiming(1, { duration: 120, easing: EASE_OUT }),
      transform: [
        { translateY: withTiming(-10, { duration: 300, easing: EASE_OUT }) },
        { scale: withTiming(1, { duration: 150, easing: EASE_OUT }) },
      ],
    },
  };
};
const POP_OUT = FadeOut.duration(160);

/** A row under the quote it answers: they read as one. */
const QUOTE_GAP = 2;
/** A pin's caption stays on its message, as a name on its words. */
const PIN_GAP = 2;

/** A mention's amber over a lifted bubble, as much as its tint (`21`, hex) shows over the gray. */
const AMBER_TINT = 0x21 / 0xff;

/**
 * A row's parts' context: how far a card stands off what is above it (`RowPartContext`), and in bubbles that it is a
 * bubble of this message (`BubblePartContext`).
 */
function RowParts({ top, part, children }: { top: number; part: BubblePart | null; children: ReactNode }) {
  return (
    <RowPartContext.Provider value={top}>
      <BubblePartContext.Provider value={part}>{children}</BubblePartContext.Provider>
    </RowPartContext.Provider>
  );
}

const styles = StyleSheet.create({
  msg: { flexDirection: "row" },
  replied: { marginTop: 0, paddingTop: QUOTE_GAP },
  mentionPlate: { position: "absolute", borderRadius: 14 },
  ownBox: { overflow: "hidden" },
  // The bubbles' whole column, to where they end (`BUBBLES_END`).
  wideBubble: { alignSelf: "stretch" },
  // A voice note's bubble takes the column, up to the player's widest and the bubble's own sides: its words alone
  // would leave the wave a few columns.
  voicedBubble: { alignSelf: "stretch", maxWidth: VOICE_MAX_W + 28 },
  // My bubble holding a voice: as wide as the column gives it up to the player's, 8 over and under, as in Bolhas.
  myVoice: { width: "100%", maxWidth: VOICE_MAX_W + 28, paddingVertical: SPACE[2] },
  aboutAbove: { paddingRight: 16 },
  avslot: { alignItems: "center" },
  body: { flex: 1, minWidth: 0 },
  // A long pick wraps: the check stays on its first line.
  choiceReply: { flexDirection: "row", alignItems: "flex-start", gap: 6, paddingVertical: 2 },
  choiceRows: { flexShrink: 1, gap: 2 },
  // Wraps on a narrow phone: a routine's tag and "Ver relatório" go to the next line instead of off the edge.
  who: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "baseline",
    columnGap: 8,
    rowGap: 4,
  },
  quoteOver: { marginBottom: SPACE[2] },
  // A person's name line keeps room at its end for the receipt's mark, with or without one, so a mark that comes
  // never wraps the line.
  whoRoom: { paddingRight: 40 },
  whoMark: { position: "absolute", top: 0, right: 0, height: 19, justifyContent: "center" },
  // On the words' first line: the slot's 2 over the words' own 1.
  slotMark: { marginTop: -1, justifyContent: "center" },
  byline: { flexDirection: "row", alignItems: "baseline", gap: SPACE[2], maxWidth: "100%", flexShrink: 1 },
  // Faces and the forwarding icon have no text baseline.
  relayRow: { alignItems: "center" },
  source: { flexDirection: "row", alignItems: "center", gap: SPACE[1], flexShrink: 1 },
  bubbleEnd: { alignSelf: "flex-end" },
  retry: { fontWeight: "600", textDecorationLine: "underline" },
  // A row of actions on touch: 24 apart.
  unsentActs: { flexDirection: "row", flexWrap: "wrap", columnGap: 24, rowGap: 8 },
  compactLine: { flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", columnGap: 6 },
  name: { fontWeight: "600", fontSize: 14, lineHeight: 19, flexShrink: 1 },
  clock: { fontVariant: ["tabular-nums"] },
  me: { alignItems: "flex-end" },
  meParts: { alignSelf: "stretch" },
  /** Heard and never seen, out of the row's own room: a screen reader passes over what has no size at all. */
  heard: { position: "absolute", width: 1, height: 1 },
  // What slides with a pull to the left (`SwipeSlide`): the row's whole width, as its parts were.
  meSlide: { alignSelf: "stretch" },
  // The bubble's time, at its end after the words: 8 off them, its receipt 4 after it, on the line's foot.
  stamp: { flexDirection: "row", alignItems: "flex-end", alignSelf: "flex-end", gap: 4, marginLeft: 8 },
  // The bubble's time under the message it passes on.
  passedStamp: { marginTop: SPACE[1] },
  // Under a picture or a file with no bubble to hold it, where they start, nearer to it than to the turn's next row.
  stampAlone: { alignSelf: "flex-start", marginLeft: 0, marginVertical: SPACE[1] },
  meTime: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 4,
    minHeight: 16,
    marginTop: SPACE[2],
    marginRight: SPACE[1],
  },
  mePressed: { opacity: 0.7 },
  meEnd: { alignSelf: "flex-end" },
  // Mine on a page: one line of words 46 tall, the bubble round to its middle.
  bubble: { maxWidth: "100%", paddingVertical: 10, paddingHorizontal: SPACE[4] },
  // What it answers, over its words: no wider than a glance, so a short answer keeps a short bubble.
  myQuote: { maxWidth: 240, marginTop: SPACE[1] / 2, marginBottom: SPACE[2] },
  meFiles: { alignSelf: "stretch" },
  meStatus: { textAlign: "right" },
  status: { flexDirection: "row", alignItems: "center", gap: 4, minHeight: 18 },
  statusEnd: { alignSelf: "flex-end" },
  cancelSend: { marginStart: 8 },
  // The stop's pill (or Continue alone) under the reply's words; the body sets its top.
  stopped: { alignItems: "flex-start" },
  recovery: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: SPACE[2] },
  medium: { fontWeight: "600" },
  pressedDim: { opacity: 0.6 },
  shrink: { flexShrink: 1 },
  // A note's own shrink only works if what holds it can shrink too (a long routine name ends in "…"). On the name's
  // baseline, as the note it holds (`tag`).
  tagPress: { flexShrink: 1, maxWidth: "100%" },
  pin: { alignSelf: "center" },
  // The routine report a message answers, unfolded under its name (like the notice line's text).
  // A plate in the words, as a quote's: the scale's item corner, the plates' room.
  report: { marginTop: 2, paddingHorizontal: 12, paddingVertical: 10, borderRadius: RADIUS.md },
  reportHide: { alignSelf: "flex-start", marginTop: SPACE[2] },
  // A routine's latest report under the lines of its earlier ones.
  latest: { marginTop: SPACE[4] },
  // A note on the name's line, with no plate: its words on the name's baseline (the line's own alignment, read off
  // them: `tagWords`), its icon or mark on their line's middle.
  tag: { flexDirection: "row", alignItems: "center", gap: SPACE[1], flexShrink: 1 },
  tagWords: { flexShrink: 1, alignSelf: "baseline" },
  // A note and what follows it after a dot ("Resumo das 9h · Ver relatório"), on one baseline.
  notes: { flexDirection: "row", alignItems: "baseline", gap: SPACE[1], flexShrink: 1 },
  // A done reply's work on a line of its own in a DM's bubbles: on the bubbles' words' edge.
  workOnBubble: { paddingLeft: SPACE[3] + SPACE[1] / 2 },
  via: { flexDirection: "row", alignItems: "center", gap: SPACE[1], flexShrink: 1 },
  pinLine: { flexDirection: "row", alignItems: "center", gap: 4 },
  reacts: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  // The thumbs up where the finger was, over the row.
  pop: { position: "absolute", width: POP, height: POP, alignItems: "center", justifyContent: "center" },
  popEmoji: { fontSize: 22, lineHeight: 26 },
  hint: { marginTop: 4 },
  away: { opacity: 0 },
  // The outline is always there (clear unless it is mine), so a pill keeps its size when I add or take mine.
  react: {
    minHeight: 30,
    paddingHorizontal: 10,
    borderRadius: 999,
    borderWidth: 1.5,
    borderColor: "transparent",
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
});

/** Taps on the name line's small words and chips (16 to 20 points tall) reach 44 points without spreading them. */
const NAME_LINE_SLOP = { top: 14, bottom: 14, left: 6, right: 6 };
