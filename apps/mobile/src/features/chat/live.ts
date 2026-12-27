import {
  type AgentQuestion,
  ApiError,
  agentCallUpdateOf,
  applyBrowserHandoff,
  applyChannelEvent,
  applyConsultEvent,
  applyConversationEvent,
  applyLiveEvent,
  applyMembershipEvent,
  applyReceiptEvent,
  applyTypingEvent,
  type BlockState,
  type ChannelEvent,
  type ConsultsState,
  cacheActionCard,
  cacheAgentProposal,
  cacheApproval,
  cacheCallMeeting,
  cacheCardDelegate,
  cacheCodeSuggestion,
  cacheContinued,
  cacheDmRead,
  cacheMeetingInvite,
  cacheMessage,
  cacheMessageActions,
  cacheMessageMeta,
  cacheMessageWork,
  cacheMovedMessages,
  cachePinned,
  cacheReceipts,
  cacheResolved,
  cacheTeamCard,
  callMeetingUpdateOf,
  callRecapUpdateOf,
  catchUpChannel,
  consultSeeds,
  consultsIn,
  dismissRun,
  dropProvisional,
  emptyStreams,
  expectReply,
  expireTyping,
  guessedFrom,
  guessReceipt,
  keys,
  type LiveConsult,
  type LiveRun,
  type Message,
  markStopping,
  meetingInviteUpdateOf,
  noteCaptchaAttempt,
  noteCaptchaRunFinished,
  type OpenConsult,
  openConversation,
  quietRunsByChannel,
  type ReactionCount,
  type ReceiptsState,
  readConversationListsOncePerBurst,
  readMeetingInvite,
  recheckRuns,
  reconcileConsults,
  reconcileRuns,
  refreshRepliedThread,
  repliedThread,
  retargetProvisional,
  runsInChannel,
  type SecretRequest,
  type StreamsState,
  seedReceipt,
  seedReceipts,
  staleProvisional,
  startThreadCache,
  TYPING_LINGER_MS,
  type TypingKind,
  type TypingState,
  typingThrottle,
  unmarkStopping,
  useApi,
} from "@agenteschat/client";
import { type AgentUnavailableEvent, isAgentUnavailable } from "@agenteschat/client/lib/audience";
import { newerBlockState } from "@agenteschat/client/lib/blocks";
import { callMeetingOf, inviteMayChange, meetingInviteOf } from "@agenteschat/client/lib/call-card";
import { deviceWaitEventOf } from "@agenteschat/client/lib/devices";
import { isReturnLine } from "@agenteschat/client/lib/notices";
import { playSound } from "@agenteschat/client/lib/sounds";
import { isTalkRefusal } from "@agenteschat/client/lib/talk-asks";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { callRecordingUpdateOf } from "../calls/recording";
import { useConnection, useMeId } from "../shared/hooks";

/**
 * A conversation, live: subscribes to its channel while the screen is open,
 * keeps the message caches current (new messages, reactions, approvals,
 * agents' questions and secret requests, threads, missions) and holds the runs in progress (streaming text, who is
 * working, agents asking agents), who is typing, and the agents' receipts on people's messages (who saw it,
 * who answers; `receipts.ts`, as on the web). The database stays the truth: on open and after a reconnect the
 * active runs come from the server, and the lists' receipts seed the rest.
 */

interface LiveState {
  streams: StreamsState;
  consults: ConsultsState;
  receipts: ReceiptsState;
  /** Who is typing (`user.typing`), only while it lasts: what ran out is swept on time. */
  typing: TypingState;
  /** Agents I named here that won't answer me (`agent.unavailable`): only for me, never stored. */
  notices: AgentUnavailableEvent[];
}

type Action =
  | { type: "event"; event: ChannelEvent; at: number }
  | { type: "reconcile"; channelId: string; active: Parameters<typeof reconcileRuns>[2]; at: number; askedAt: number }
  | { type: "consults"; channelId: string; open: OpenConsult[]; at: number; askedAt: number }
  | { type: "expect"; channelId: string; threadId: string; messageId: string; agentIds: string[]; at: number }
  /** `before`: the receipts when the read was asked for; one that hasn't changed since takes the read as it is. */
  | { type: "seed"; messages: readonly Message[]; before?: ReceiptsState }
  | { type: "stopping"; runId: string; byUserId: string }
  | { type: "unstopping"; runId: string }
  | { type: "dismiss"; runId: string }
  /** The server's active runs, asked about runs gone quiet (`recheckRuns`). */
  | { type: "recheck"; runIds: string[]; active: Parameters<typeof recheckRuns>[2]; at: number }
  | { type: "sweep"; at: number }
  | { type: "typed"; at: number }
  | { type: "unavailable"; event: AgentUnavailableEvent }
  | { type: "retarget"; from: string; to: string }
  /** `receipt`: its receipt goes too (it was never sent); else only its "pensando…" (it went into work going on). */
  | { type: "forget"; messageId: string; receipt: boolean };

/** A "pensando…" the server never confirmed is dropped after this long (the web's `PROVISIONAL_TTL_MS`). */
export const PROVISIONAL_TTL_MS = 20_000;

const NO_WORKING: Readonly<Record<string, LiveRun>> = {};

/** The id of my message's copy while it is on its way (`usePostMessage`'s optimistic copy). */
const localIdOf = (clientId: string) => `local-${clientId}`;

/**
 * My message got its server id: its "pensando…" and its receipt, started on its copy on the way, move there (the web's
 * `retarget`). The same state when nothing hangs off that copy.
 */
function retargeted(state: LiveState, from: string, to: string): LiveState {
  const guessed = Object.values(state.streams.runs).some((r) => r.provisional && guessedFrom(r) === from);
  const moving = state.receipts[from];
  if (!guessed && !moving) return state;
  let receipts = state.receipts;
  if (moving) {
    const { [from]: _moved, ...rest } = state.receipts;
    receipts = rest[to] ? rest : { ...rest, [to]: moving };
  }
  return { ...state, streams: guessed ? retargetProvisional(state.streams, from, to) : state.streams, receipts };
}

function reduce(state: LiveState, action: Action): LiveState {
  switch (action.type) {
    case "event": {
      const { event } = action;
      // My message's copy from the server, over the socket before the answer to its request: what hangs off its copy on
      // the way moves to it in this same update, so its "pensando…" never drops out for the moment between the two.
      const sent = event.type === "message.created" ? event.message : undefined;
      const base = sent?.clientId ? retargeted(state, localIdOf(sent.clientId), sent.id) : state;
      const streams = applyChannelEvent(base.streams, event, action.at);
      const consults = applyConsultEvent(state.consults, event, action.at);
      // A person's new message starts its receipt before the event itself lands on it (as on the web).
      const seeded = sent ? seedReceipt(base.receipts, sent) : base.receipts;
      const receipts = applyReceiptEvent(seeded, event);
      const typing = applyTypingEvent(state.typing, event, action.at);
      // An event that changes none of them doesn't re-render.
      return streams === state.streams &&
        consults === state.consults &&
        receipts === state.receipts &&
        typing === state.typing
        ? state
        : { ...state, streams, consults, receipts, typing };
    }
    case "retarget":
      return retargeted(state, action.from, action.to);
    case "forget": {
      const kept = Object.entries(state.streams.runs).filter(
        ([, r]) => !(r.provisional && guessedFrom(r) === action.messageId),
      );
      const dropRuns = kept.length < Object.keys(state.streams.runs).length;
      const dropReceipt = action.receipt && state.receipts[action.messageId] !== undefined;
      if (!dropRuns && !dropReceipt) return state;
      const { [action.messageId]: _gone, ...receipts } = state.receipts;
      return {
        ...state,
        streams: dropRuns ? { ...state.streams, runs: Object.fromEntries(kept) } : state.streams,
        receipts: dropReceipt ? receipts : state.receipts,
      };
    }
    // The agent won't answer me: its "pensando…" on that message goes, and the line says why, once per agent.
    case "unavailable": {
      const e = action.event;
      const notices = [...state.notices.filter((n) => n.agentId !== e.agentId), e];
      return {
        ...state,
        notices,
        streams: dismissRun(state.streams, `pending:${e.agentId}:${e.threadId ?? e.messageId}`),
      };
    }
    case "typed": {
      const typing = expireTyping(state.typing, action.at);
      return typing === state.typing ? state : { ...state, typing };
    }
    case "seed": {
      const receipts = seedReceipts(state.receipts, action.messages, action.before);
      // Read from the server, my message says it itself, under it (`TalkAskLines`).
      const kept = state.notices.filter(
        (n) =>
          !isTalkRefusal(n.code) ||
          !action.messages.some((m) => m.id === n.messageId && m.receipts?.blocked?.includes(n.agentId)),
      );
      const notices = kept.length === state.notices.length ? state.notices : kept;
      return receipts === state.receipts && notices === state.notices ? state : { ...state, receipts, notices };
    }
    // The server's list said what we knew already (no run here, the usual): nothing to draw again.
    case "reconcile": {
      const streams = reconcileRuns(state.streams, action.channelId, action.active, action.at, action.askedAt);
      return streams === state.streams ? state : { ...state, streams };
    }
    case "consults": {
      const consults = reconcileConsults(state.consults, action.channelId, action.open, action.askedAt, action.at);
      return consults === state.consults ? state : { ...state, consults };
    }
    case "expect": {
      let streams = state.streams;
      for (const agentId of action.agentIds)
        streams = expectReply(
          streams,
          { channelId: action.channelId, threadId: action.threadId, agentId, messageId: action.messageId },
          action.at,
        );
      // The message's receipt guesses the same agents until the server says (unconfirmed; the sweep drops it).
      return { ...state, streams, receipts: guessReceipt(state.receipts, action.messageId, action.agentIds) };
    }
    case "stopping":
      return { ...state, streams: markStopping(state.streams, action.runId, action.byUserId) };
    case "unstopping":
      return { ...state, streams: unmarkStopping(state.streams, action.runId) };
    case "dismiss":
      return { ...state, streams: dismissRun(state.streams, action.runId) };
    case "recheck":
      return { ...state, streams: recheckRuns(state.streams, action.runIds, action.active, action.at) };
    case "sweep": {
      const stale = staleProvisional(state.streams, action.at, PROVISIONAL_TTL_MS);
      if (stale.length === 0) return state;
      const asked = new Set(stale.map(guessedFrom));
      // A guess the server never confirmed goes with its "pensando…" (the conversation resyncs right after).
      const receipts = Object.fromEntries(
        Object.entries(state.receipts).filter(([id, r]) => !(asked.has(id) && !r.confirmed)),
      );
      return { ...state, streams: dropProvisional(state.streams, new Set(stale.map((r) => r.threadId))), receipts };
    }
  }
}

/** Reactions changed for everyone: the message's pills in every loaded list, and the reactions cache. */
function cacheReactions(
  qc: QueryClient,
  orgId: string,
  channelId: string,
  messageId: string,
  reactions: ReactionCount[],
) {
  qc.setQueryData(keys.reactions(orgId, messageId), reactions);
  qc.setQueriesData({ queryKey: ["org", orgId, "channel", channelId] }, (data: unknown) => {
    if (!Array.isArray(data)) return data;
    const list = data as Message[];
    if (!list.some((m) => m && m.id === messageId)) return data;
    return list.map((m) => (m.id === messageId ? { ...m, reactions } : m));
  });
}

/**
 * A question was asked or answered: its card (`meta.question`) in every loaded list of the channel. Answered here, its
 * own answer goes in at once: over the field the card that took it leaves, and the one in the conversation asked again
 * until the event came.
 */
export function cacheQuestion(qc: QueryClient, orgId: string, channelId: string, question: AgentQuestion) {
  if (!question.messageId) return;
  qc.setQueriesData({ queryKey: ["org", orgId, "channel", channelId] }, (data: unknown) => {
    if (!Array.isArray(data)) return data;
    const list = data as Message[];
    if (!list.some((m) => m && m.id === question.messageId)) return data;
    return list.map((m) => (m.id === question.messageId ? { ...m, meta: { ...m.meta, question } } : m));
  });
}

/**
 * A secret was asked for, or the request closed (delivered, declined, expired, canceled; ADR 0027): its card
 * (`meta.secretRequest`) in every loaded list of the channel, threads included, so the card and the line above the
 * composer follow an answer given elsewhere.
 */
export function cacheSecret(qc: QueryClient, orgId: string, channelId: string, secretRequest: SecretRequest) {
  if (!secretRequest.messageId) return;
  cacheMessageMeta(qc, orgId, channelId, secretRequest.messageId, () => ({ secretRequest }));
}

/**
 * A channel's message lists read again: one thread's (`threadId`), the conversation's (null), or, when the event
 * doesn't say (undefined), the conversation's and its threads'. Only the lists: the rest under the channel's key
 * (members, roster, permissions, pins, questions) reads again only where its own events say so.
 */
function refreshMessageLists(qc: QueryClient, orgId: string, channelId: string, threadId?: string | null) {
  if (threadId) {
    void qc.invalidateQueries({ queryKey: keys.thread(orgId, channelId, threadId) });
    return;
  }
  void qc.invalidateQueries({ queryKey: keys.messages(orgId, channelId) });
  if (threadId === undefined) void qc.invalidateQueries({ queryKey: ["org", orgId, "channel", channelId, "thread"] });
}

/** What each event changes in the caches (the run rows are the reducer's). `meId`: who reads here. */
function applyToCache(qc: QueryClient, orgId: string, channelId: string, event: ChannelEvent, meId: string | null) {
  // Who is in one of the conversation's live files changed: its cards ask again (ADR 0196 §5).
  if (applyLiveEvent(qc, orgId, event)) return;
  // A call's recap card was written, gave up, or its items became tasks: the card in place.
  const recap = callRecapUpdateOf(event);
  if (recap) cacheMessageMeta(qc, orgId, recap.channelId, recap.messageId, () => ({ callRecap: recap.recap }));
  // A call's recording card moved on: saved and playable, or it failed.
  const recording = callRecordingUpdateOf(event);
  if (recording)
    cacheMessageMeta(qc, orgId, recording.channelId, recording.messageId, () => ({
      callRecording: recording.recording,
    }));
  // What an agent's call left: no more calls about that, or taken back, as the person said on another device.
  const asked = agentCallUpdateOf(event);
  if (asked) cacheMessageMeta(qc, orgId, asked.channelId, asked.messageId, () => ({ agentCall: asked.agentCall }));
  // Lodi's outside meeting moved on: let in, showing something, or over.
  const met = callMeetingUpdateOf(event);
  if (met) cacheCallMeeting(qc, orgId, met);
  const invited = meetingInviteUpdateOf(event);
  if (invited) cacheMeetingInvite(qc, orgId, invited);
  switch (event.type) {
    // A question to another agent went out, came back or waits on a person: the reply that asked redraws it, and its
    // thread's link says how the work stands.
    case "agent.consulting":
    case "agent.consulted":
    case "agent.consultation":
      void qc.invalidateQueries({ queryKey: keys.consultations(orgId, channelId) });
      void qc.invalidateQueries({ queryKey: keys.channelThreads(orgId, channelId, "all") });
      break;
    case "message.created": {
      if (event.message) cacheMessage(qc, orgId, event.message);
      // Too big for its event: the list it lands in reads again (its thread's, or the conversation's), not the
      // channel's members, roster, pins and the rest under its key.
      else refreshMessageLists(qc, orgId, channelId, event.threadId);
      // A return set, canceled or come: the dock's line reads its list again.
      if (event.message && isReturnLine(event.message.meta))
        void qc.invalidateQueries({ queryKey: keys.followUps(orgId, channelId) });
      // A new top-level message may get agent replies in its thread: start that list.
      if (event.message) startThreadCache(qc, orgId, event.message);
      // A reply: its root's "2 respostas" link and the thread's header.
      const threadId = repliedThread(event);
      if (threadId) refreshRepliedThread(qc, orgId, threadId);
      // The conversation list's last line: anyone else's message comes with its `channel.activity` on my topic, which
      // puts it in the row; my own reaches no topic of mine, so the lists read once per burst.
      const author = event.message ? event.message.author : { type: "person", id: event.authorUserId ?? null };
      if (author.type === "person" && author.id === meId) readConversationListsOncePerBurst(qc, orgId);
      break;
    }
    // A DM between people: the other one read it ("Visto" moves).
    case "channel.read":
      cacheDmRead(qc, orgId, event);
      break;
    case "message.pinned":
    case "message.unpinned":
      cachePinned(qc, orgId, channelId, event.messageId, event.type === "message.pinned");
      void qc.invalidateQueries({ queryKey: keys.pins(orgId, channelId) });
      break;
    // A suggested code session was opened, kept here, or waits again (ADR 0215 §11): its card under the reply.
    case "code.suggestion":
      cacheCodeSuggestion(qc, orgId, event.channelId, event.messageId, event.suggestion);
      break;
    // A comment on a picture, a video or a PDF was resolved or opened again (ADR 0208): its line and its pin follow.
    case "message.resolved":
      cacheResolved(qc, orgId, event.channelId, event.messageId, event.resolved);
      break;
    case "message.reactions":
      cacheReactions(qc, orgId, channelId, event.messageId, event.reactions);
      break;
    case "poll.updated":
      qc.setQueryData(keys.poll(orgId, event.poll.id), event.poll);
      break;
    case "block.state":
      qc.setQueryData<BlockState>(keys.blockState(orgId, event.block.id, event.block.version), (old) =>
        newerBlockState(old, event.block),
      );
      break;
    case "choices.updated":
      qc.setQueryData(keys.choices(orgId, event.choices.id), event.choices);
      break;
    case "coding.session":
      void qc.invalidateQueries({ queryKey: keys.codingTask(orgId, event.sessionId) });
      break;
    case "message.actions":
      // An agent's receipts changed (undone, redone, a new one): replace the list.
      cacheMessageActions(qc, orgId, channelId, event.messageId, event.actions);
      break;
    case "run.continued":
      cacheContinued(qc, orgId, channelId, event.messageId, event.newRunId);
      break;
    case "agent.work":
      // A long work moved, updated or ended (ADR 0121): its anchor's line redraws.
      cacheMessageWork(qc, orgId, channelId, event.work);
      break;
    case "approval.created":
    case "approval.decided":
      cacheApproval(qc, orgId, event.approval);
      break;
    case "thread.updated":
      // The thread lists, which hold the links under their roots (`linkThreads`): a thread made or opened by a reply
      // changes nothing else here (its root comes as a message of its own).
      void qc.invalidateQueries({ queryKey: keys.threads(orgId) });
      void qc.invalidateQueries({ queryKey: keys.conversationCoding(orgId, channelId) });
      // Messages left the conversation for a thread or came back (moved, returned, a thread taken apart), or a range's
      // root changed: the message lists read again, and the pins, which list messages wherever they are. The rest under
      // the channel's key (members, roster, questions) is untouched by a thread.
      if (event.change === "moved" || event.change === "returned") {
        cacheMovedMessages(qc, orgId, event.channelId, event.threadId, event.change === "moved", event);
        // Another device may have changed the conversation that an approval opens.
        void qc.invalidateQueries({ queryKey: keys.approvals(orgId) });
      }
      if (["context", "moved", "returned", "deleted"].includes(event.change)) {
        refreshMessageLists(qc, orgId, event.channelId);
        void qc.invalidateQueries({ queryKey: keys.pins(orgId, event.channelId) });
      }
      break;
    case "mission.updated":
      void qc.invalidateQueries({ queryKey: keys.missions(orgId) });
      if (event.change === "suggestion" || event.change === "closed" || event.change === "done")
        void qc.invalidateQueries({ queryKey: keys.thread(orgId, event.channelId, event.threadId) });
      break;
    case "question.asked":
    case "question.answered":
      cacheQuestion(qc, orgId, channelId, event.question);
      break;
    case "secret.requested":
    case "secret.updated":
      cacheSecret(qc, orgId, channelId, event.secretRequest);
      break;
    case "card.delegate":
      cacheCardDelegate(qc, orgId, event, event.delegate);
      break;
    case "agent.proposal.updated":
      // An agent's proposal of a new agent was created or denied (by anyone): its card.
      cacheAgentProposal(qc, orgId, event, event);
      break;
    case "team.proposal.updated":
      // The right hand's team card changed (created, failed, adjusted, dismissed, undone): the whole card.
      cacheTeamCard(qc, orgId, event, event.card);
      break;
    case "calendar.proposal.updated":
      // An agent's event proposal was confirmed or dismissed: its card says so.
      cacheMessageMeta(qc, orgId, channelId, event.messageId, () => ({ calendarProposal: event.proposal }));
      break;
    case "feedback_offer.updated":
      // A report an agent offered was sent or put away (on another device of the person's): its row follows.
      cacheMessageMeta(qc, orgId, channelId, event.messageId, () => ({ feedbackOffer: event.offer }));
      break;
    case "action_card.updated":
      // A right hand's card of a workspace change was applied, dismissed or sent on: the whole card.
      cacheActionCard(qc, orgId, event, event.card);
      break;
    case "browser.handoff.updated": {
      const { handoff } = event;
      // An agent's browser request changed (ADR 0040): its card, the live view, the agent's open request.
      applyBrowserHandoff(qc, orgId, handoff, { channelId: event.channelId, threadId: event.threadId });
      // The card's own copy too (`meta.browserHandoff`, as the server keeps it): one that ended is no longer asked
      // about. Its message has the request's id; a take over has no card.
      if (handoff.kind === "ask")
        cacheMessageMeta(qc, orgId, channelId, handoff.id, () => ({ browserHandoff: handoff }));
      break;
    }
    case "browser.captcha.updated":
      // An agent's automatic verification: its run's browser card stays while it solves, then says how it ended.
      noteCaptchaAttempt(event);
      break;
    case "run.finished":
      // The run's closed trail takes over from its live verification card.
      noteCaptchaRunFinished(event);
      break;
    case "machine.task":
      if (event.task.threadId) void qc.invalidateQueries({ queryKey: keys.threadTasks(orgId, event.task.threadId) });
      if (event.task.missionId) void qc.invalidateQueries({ queryKey: keys.mission(orgId, event.task.missionId) });
      break;
    default: {
      // An agent's wait for a device ended (or changed): its card says how, without a reload.
      const wait = deviceWaitEventOf(event);
      if (wait) {
        cacheMessageMeta(qc, orgId, wait.channelId, wait.messageId, () => ({ deviceWait: wait.deviceWait }));
        if (wait.threadId) void qc.invalidateQueries({ queryKey: keys.thread(orgId, wait.channelId, wait.threadId) });
      }
      break;
    }
  }
}

/**
 * The conversation's live state, kept outside React: each part is read where it is drawn (`useSyncExternalStore`), so
 * a change redraws who reads that part only. Someone typing redraws the working line, never the conversation.
 * `stateRef.current` is always the latest state.
 */
interface LiveStore {
  current: LiveState;
  /**
   * The runs as drawn: `current.streams`, but a command's output (`agent.tool.output`, many times a second) reaches it
   * at most once a frame. Any other change brings it up to date at once, so a run that ends leaves with its message.
   */
  shownStreams: StreamsState;
  dispatch: (action: Action) => void;
  subscribe: (listener: () => void) => () => void;
  /**
   * The screen out of view (another one pushed over it): the state keeps up with every event, and nothing is drawn
   * again until it is back, then once if anything changed.
   */
  hold: (held: boolean) => void;
}

/** Events that only add to a run's work while it goes on: drawn at most once a frame. */
const FRAME_PACED: ReadonlySet<string> = new Set(["agent.tool.output"]);

/** The action changed only the runs, with an event drawn once a frame. */
const framePaced = (action: Action, before: LiveState, next: LiveState) =>
  action.type === "event" &&
  FRAME_PACED.has(action.event.type) &&
  next.consults === before.consults &&
  next.receipts === before.receipts &&
  next.typing === before.typing &&
  next.notices === before.notices;

function createLiveStore(): LiveStore {
  const listeners = new Set<() => void>();
  let held = false;
  let missed = false;
  let frame: number | null = null;
  // Everything heard so far goes on screen, output still waiting for its frame included.
  const show = () => {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    store.shownStreams = store.current.streams;
    for (const listener of [...listeners]) listener();
  };
  const store: LiveStore = {
    current: { streams: emptyStreams, consults: {}, receipts: {}, typing: {}, notices: [] },
    shownStreams: emptyStreams,
    dispatch(action) {
      const before = store.current;
      const next = reduce(before, action);
      // An event that changes nothing doesn't re-render.
      if (next === before) return;
      store.current = next;
      if (held) missed = true;
      else if (!framePaced(action, before, next)) show();
      else if (frame === null)
        frame = requestAnimationFrame(() => {
          frame = null;
          if (held) missed = true;
          else show();
        });
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    hold(on) {
      held = on;
      if (on || !missed) return;
      missed = false;
      show();
    },
  };
  return store;
}

/** Who is typing or recording here, read only where the line that says it is drawn (`useLiveTyping`). */
export interface LiveTyping {
  channelId: string;
  get: () => TypingState;
  subscribe: (listener: () => void) => () => void;
  /** Someone's last frame ran out: they leave the line. */
  expire: (at: number) => void;
}

/**
 * Who is typing in the conversation, for the line that says it: it redraws alone when someone starts or stops, and
 * someone who stops typing without sending leaves the line `TYPING_LINGER_MS` after their last frame runs out.
 */
export function useLiveTyping(typing: LiveTyping): TypingState {
  const state = useSyncExternalStore(typing.subscribe, typing.get, typing.get);
  const typingEnds = Math.min(...Object.values(state[typing.channelId] ?? {}).map((x) => x.until)) + TYPING_LINGER_MS;
  useEffect(() => {
    if (!Number.isFinite(typingEnds)) return;
    // A beat past the end, so the sweep never runs a hair early and finds it still on.
    const timer = setTimeout(
      () => typing.expire(Date.now() - TYPING_LINGER_MS),
      Math.max(0, typingEnds - Date.now()) + 50,
    );
    return () => clearTimeout(timer);
  }, [typingEnds, typing]);
  return state;
}

export interface ChatLive {
  /** Runs in this channel, oldest first. */
  runs: LiveRun[];
  /** Long work's runs as they go, by run id (`workRunOf`): what each work's line says it does now. */
  working: Readonly<Record<string, LiveRun>>;
  /** Agents asking agents right now. */
  consults: LiveConsult[];
  /** Agents' receipts on people's messages, by message id (`receiptView` reads one). */
  receipts: ReceiptsState;
  /** Right after sending: "pensando…" for the agents that will answer (an agent DM), on `messageId`'s receipt too. */
  expect: (threadId: string, agentIds: string[], messageId?: string) => void;
  /** My message's copy on the way got its server id: what was guessed for it moves there. */
  retarget: (fromId: string, toId: string) => void;
  /**
   * What was guessed for a message of mine goes: its "pensando…" (it went into work going on), and its receipt too with
   * `receipt` (it was never sent).
   */
  forget: (messageId: string, receipt: boolean) => void;
  /** Messages loaded over HTTP: their receipts (`message.receipts`) start or catch up. */
  seed: (messages: readonly Message[]) => void;
  /** My message just sent where agents may pick it up: the clock until the router decides. */
  picking: (messageId: string) => void;
  /** "Parar" (as on the web): "Parando…" until the run's event; a run that already ended just leaves. */
  stop: (runId: string, byUserId: string) => void;
  /**
   * Who is typing or recording now, read with `useLiveTyping` where the line is drawn (`typingIn` reads it for the
   * conversation or one of its threads).
   */
  typing: LiveTyping;
  /**
   * "I'm typing" (or `voice`: recording, with `keepAlive` while it uploads) here or in a thread, throttled (at most one
   * frame every 3 s, `typingThrottle`).
   */
  sendTyping: (threadId: string | null, text?: string, kind?: TypingKind, keepAlive?: boolean) => void;
  /** Agents I named here that won't answer me, newest last (`agent.unavailable`). */
  notices: AgentUnavailableEvent[];
}

/**
 * How many of the latest messages the catch-up after a subscription reads first: the page was read a moment before,
 * and what it may lack is the little said meanwhile (`catchUpChannel` reads the whole page when this doesn't reach it).
 */
const CATCH_UP_RECENT = 30;

/**
 * `inView`: the screen shows (not under a pushed one). Out of view it keeps listening and keeping the caches current,
 * and draws nothing until it is back (`LiveStore.hold`): a conversation left under another screen redrew with every
 * step of every agent in it.
 */
export function useChatLive(orgId: string, channelId: string, enabled: boolean, inView = true): ChatLive {
  const connection = useConnection();
  const qc = useQueryClient();
  const api = useApi();
  const [store] = useState(createLiveStore);
  const stateRef = store;
  const { dispatch } = store;
  const streams = useSyncExternalStore(store.subscribe, () => store.shownStreams);
  const consultsState = useSyncExternalStore(store.subscribe, () => store.current.consults);
  const receipts = useSyncExternalStore(store.subscribe, () => store.current.receipts);
  const notices = useSyncExternalStore(store.subscribe, () => store.current.notices);
  // Before anything else is drawn with it: events heard while it was away are drawn once, in the first frame back.
  useLayoutEffect(() => store.hold(!inView), [store, inView]);
  const meId = useMeId();
  const meRef = useRef(meId);
  meRef.current = meId;
  // The messages heard live since the server last confirmed the subscription: no proof of what came before them.
  const heard = useRef(new Set<string>());

  // Questions agents asked from here still out (the "asking…" line), listed with the active runs.
  useEffect(
    () =>
      consultSeeds.subscribe((id, open, askedAt) => {
        if (id === channelId) dispatch({ type: "consults", channelId, open, at: Date.now(), askedAt });
      }),
    [channelId, dispatch],
  );

  // On open and after every reconnect: the server's active runs replace what we guessed. The channel's events reach
  // us only once the server confirms its subscription (the first, and after every reconnect): then the runs are
  // checked again and what the lists missed before then (an answer posted while the conversation opened) is added,
  // from a short read of the latest messages when that reaches what the lists already hold.
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const check = () => {
      const askedAt = Date.now();
      api.agents
        .activeRuns(orgId, channelId)
        .then((active) => {
          if (alive && active) dispatch({ type: "reconcile", channelId, active, at: Date.now(), askedAt });
        })
        .catch(() => {});
    };
    check();
    // The conversation's lists read again with everything else on a reconnect (`RealtimeProvider`).
    const off = connection?.onReconnect(check);
    const offSubscribed = connection?.onSubscribed((id) => {
      if (id !== channelId) return;
      check();
      heard.current = new Set();
      const before = stateRef.current.receipts;
      void catchUpChannel(api, qc, orgId, channelId, { recent: CATCH_UP_RECENT, heard: heard.current }).then((read) => {
        if (!alive) return;
        dispatch({ type: "seed", messages: read, before });
        cacheReceipts(qc, orgId, channelId, read);
        // An invitation's card too moves by its events alone. Only its newest message, known once the catch-up is in:
        // the ones before it keep how they ended.
        const asked = new Set<string>();
        const newest = [...(qc.getQueryData<Message[]>(keys.messages(orgId, channelId)) ?? [])].reverse();
        for (const { id: messageId, meta } of newest) {
          const card = meetingInviteOf(meta);
          if (!card || asked.has(card.inviteId)) continue;
          asked.add(card.inviteId);
          if (inviteMayChange(card, Date.now()))
            void readMeetingInvite(api, qc, orgId, { channelId, messageId }).catch(() => {});
        }
      });
      // A meeting's card moves by its events alone and the catch-up only adds messages: one whose end was missed would
      // run its clock on.
      for (const { id: messageId, meta } of qc.getQueryData<Message[]>(keys.messages(orgId, channelId)) ?? []) {
        const card = callMeetingOf(meta);
        if (!card || card.state === "ended") continue;
        void api.calls.meeting(orgId, card.meetingId).then(
          (meeting) => cacheCallMeeting(qc, orgId, { channelId, messageId, meeting }),
          () => {},
        );
      }
      // The lines of its computers too: a `computer.queue` it missed leaves a wait's place unsaid.
      void qc.invalidateQueries({ queryKey: [...keys.machines(orgId), "queue"] });
    });
    return () => {
      alive = false;
      off?.();
      offSubscribed?.();
    };
  }, [api, connection, enabled, orgId, channelId, qc, dispatch, stateRef]);

  // On my own topic, as on the web: an agent my message here named won't answer me.
  useEffect(() => {
    if (!connection || !enabled) return;
    return connection.onUserEvent((event) => {
      if (isAgentUnavailable(event) && event.channelId === channelId) dispatch({ type: "unavailable", event });
    });
  }, [connection, enabled, channelId, dispatch]);

  useEffect(() => {
    if (!connection || !enabled) return;
    const close = openConversation(qc, orgId, channelId);
    const off = connection.subscribe(channelId, (event) => {
      // The server sends my own typing back to me too: never shown, so it never redraws.
      if (event.type === "user.typing" && event.userId === meRef.current) return;
      if (event.type === "message.created") heard.current.add(event.messageId);
      dispatch({ type: "event", event, at: Date.now() });
      applyToCache(qc, orgId, channelId, event, meRef.current);
      applyMembershipEvent(qc, orgId, event);
      // The task counts, a file's cards and an agent's memory list, as on the web.
      applyConversationEvent(qc, orgId, event, api);
    });
    // Left: shown again, it reads what it missed, as on the web. Back from the background, `onSubscribed` above does.
    return () => {
      off();
      close();
    };
  }, [connection, enabled, orgId, channelId, qc, dispatch, api]);

  // Safety net, as on the web: a "pensando…" the server never confirmed doesn't spin forever; the
  // conversation resyncs instead. A run gone quiet is asked about, unseen: its end may never have reached the phone, and
  // its row would stay at work with the reply already posted (checked every 5 s while a run is here).
  const hasLive = Object.values(streams.runs).some((r) => r.channelId === channelId && r.status !== "failed");
  useEffect(() => {
    if (!hasLive) return;
    const checking = new Set<string>();
    const timer = setInterval(() => {
      const at = Date.now();
      if (staleProvisional(stateRef.current.streams, at, PROVISIONAL_TTL_MS).length > 0) {
        dispatch({ type: "sweep", at });
        void qc.invalidateQueries({ queryKey: ["org", orgId, "channel", channelId] });
      }
      const quiet = quietRunsByChannel(stateRef.current.streams, at, checking).get(channelId);
      if (!quiet) return;
      for (const id of quiet) checking.add(id);
      api.agents
        .activeRuns(orgId, channelId)
        .then((active) => {
          dispatch({ type: "recheck", runIds: quiet, active: active ?? undefined, at: Date.now() });
          if (active && quiet.some((id) => !active.some((a) => a.runId === id)))
            void qc.invalidateQueries({ queryKey: ["org", orgId, "channel", channelId] });
        })
        .catch(() => dispatch({ type: "recheck", runIds: quiet, active: undefined, at: Date.now() }))
        .finally(() => {
          for (const id of quiet) checking.delete(id);
        });
    }, 5000);
    return () => clearInterval(timer);
  }, [hasLive, api, qc, orgId, channelId, dispatch, stateRef]);

  const typing = useMemo<LiveTyping>(
    () => ({
      channelId,
      get: () => store.current.typing,
      subscribe: store.subscribe,
      expire: (at) => dispatch({ type: "typed", at }),
    }),
    [channelId, store, dispatch],
  );
  const throttle = useMemo(() => typingThrottle(), []);
  const sendTyping = useCallback(
    (threadId: string | null, text?: string, kind?: TypingKind, keepAlive?: boolean) => {
      if (connection && throttle(Date.now(), text, kind, keepAlive)) connection.sendTyping(channelId, threadId, kind);
    },
    [connection, channelId, throttle],
  );

  const expect = useCallback(
    (threadId: string, agentIds: string[], messageId: string = threadId) => {
      if (agentIds.length > 0) dispatch({ type: "expect", channelId, threadId, messageId, agentIds, at: Date.now() });
    },
    [channelId, dispatch],
  );
  // Only a read that brings what the receipts don't know yet: a dispatch draws the whole conversation again, even one
  // that changes nothing, and every message that lands is such a read.
  const seed = useCallback(
    (messages: readonly Message[]) => {
      if (seedReceipts(stateRef.current.receipts, messages) === stateRef.current.receipts) return;
      dispatch({ type: "seed", messages });
    },
    [stateRef, dispatch],
  );
  const retarget = useCallback((from: string, to: string) => dispatch({ type: "retarget", from, to }), [dispatch]);
  const forget = useCallback(
    (messageId: string, receipt: boolean) => dispatch({ type: "forget", messageId, receipt }),
    [dispatch],
  );
  // My message just sent where agents may pick it up: the clock at once, as the router's own `message.routing` says.
  const picking = useCallback(
    (messageId: string) =>
      dispatch({
        type: "event",
        event: { type: "message.routing", channelId, messageId, step: "plan" },
        at: Date.now(),
      }),
    [channelId, dispatch],
  );

  const stop = useCallback(
    (runId: string, byUserId: string) => {
      dispatch({ type: "stopping", runId, byUserId });
      playSound("stop");
      api.agents.cancelRun(orgId, runId).catch((err: unknown) => {
        // 409 `run_finished`: it ended on its own meanwhile; its message is on the way (or already here).
        if (err instanceof ApiError && err.status === 409) {
          dispatch({ type: "dismiss", runId });
          void qc.invalidateQueries({ queryKey: ["org", orgId, "channel", channelId] });
        } else dispatch({ type: "unstopping", runId });
      });
    },
    [api, orgId, channelId, qc, dispatch],
  );

  // Each list keeps its identity until its own part changes: someone typing redraws the line, not the timeline.
  // From the rows alone: a long work's step (`aside`) redraws its line, not the timeline.
  const rows = streams.runs;
  const runs = useMemo(() => runsInChannel({ ...emptyStreams, runs: rows }, channelId), [rows, channelId]);
  const working = streams.aside ?? NO_WORKING;
  const consults = useMemo(() => consultsIn(consultsState, channelId), [consultsState, channelId]);
  return useMemo(
    () => ({
      runs,
      working,
      consults,
      receipts,
      expect,
      retarget,
      forget,
      seed,
      picking,
      stop,
      typing,
      sendTyping,
      notices,
    }),
    [runs, working, consults, receipts, typing, expect, retarget, forget, seed, picking, stop, sendTyping, notices],
  );
}
