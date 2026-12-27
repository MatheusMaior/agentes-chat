import type { QueryClient } from "@tanstack/react-query";
import type { ApiClient } from "../api/client";
import { keys } from "../api/keys";
import { cacheMessageMeta } from "../api/queries";
import type { Me } from "../api/types";
import { agentCallMarkOf, callMeetingOf, callRecapOf, callRecordingOf, meetingInviteOf } from "../lib/call-card";
import { SHARED_SEAT, screenId } from "../lib/seat";
import { callsWithoutMySeat } from "./my-seat";
import { callKeys } from "./queries";
import {
  AGENT_CALL_UPDATED,
  type AgentCallMark,
  CALL_CHANNEL_EVENTS,
  CALL_DESKTOP_POINTER,
  CALL_MEDIA,
  CALL_MEETING_UPDATED,
  CALL_RECAP_UPDATED,
  CALL_RECORDING,
  CALL_RECORDING_UPDATED,
  CALL_RING,
  CALL_RING_ENDED,
  CALL_RING_OVER,
  CALL_RINGING,
  CALL_ROOM,
  CALLS_CHANGED,
  type CallMediaList,
  type CallMeetingCard,
  type CallPointer,
  type CallRecapCard,
  type CallRecordingCard,
  type CallRecordingEvent,
  type CallRecordingView,
  type CallRing,
  type CallRinging,
  type CallRingOver,
  type CallRingOverReason,
  type CallRoomEvent,
  type CallView,
  MEETING_INVITE_UPDATED,
  type MeetingInviteCard,
} from "./types";

const CHANNEL = new Set<string>(CALL_CHANNEL_EVENTS);
const strOrNull = (v: unknown) => (typeof v === "string" ? v : null);

/**
 * A call event from the realtime socket (ADR 0297): `call.started|updated|ended` on a conversation, and the org's
 * id-free `calls.changed`, ask the call lists again. True when it was one. The web and the phone call it with every
 * channel and org event, like `applyLiveEvent`; the call session reads its own room from the media server.
 */
export function applyCallEvent(qc: QueryClient, orgId: string, event: { type: string }): boolean {
  if (event.type === CALLS_CHANGED) {
    void qc.invalidateQueries({ queryKey: callKeys.live(orgId) });
    return true;
  }
  if (!CHANNEL.has(event.type)) return false;
  const call = (event as { call?: CallView }).call;
  if (!call || typeof call.id !== "string") {
    void qc.invalidateQueries({ queryKey: callKeys.live(orgId) });
    return true;
  }
  desktopsShown(qc, orgId, call);
  // The whole call comes with it: the list and the call's own row take it as is.
  qc.setQueryData<CallView[]>(callKeys.live(orgId), (list) => {
    if (!list) return list;
    const rest = list.filter((c) => c.id !== call.id);
    return call.state === "live" ? [...rest, ...callsWithoutMySeat([call])] : rest;
  });
  qc.setQueryData(callKeys.one(orgId, call.id), call);
  return true;
}

/**
 * What decides whether I see an agent's computer in the call: who controls it, whether it is shared, and whether I am
 * there while it is (I may see it through the call alone).
 */
function screenIn(call: CallView | undefined, agentId: string, meId: string | undefined): string {
  const agent = call?.participants?.find((p) => p.kind === "agent" && p.id === agentId);
  const here = call?.participants?.some((p) => p.kind === "person" && p.id === meId && p.state === "in");
  return JSON.stringify([agent?.controlledBy ?? null, agent?.screenOn === true, agent?.screenOn === true && here]);
}

/** An agent's computer changed hands in the call, or is shared or not: whether I see it now is asked again. */
function desktopsShown(qc: QueryClient, orgId: string, call: CallView) {
  const before =
    qc.getQueryData<CallView>(callKeys.one(orgId, call.id)) ??
    qc.getQueryData<CallView[]>(callKeys.live(orgId))?.find((c) => c.id === call.id);
  const meId = qc.getQueryData<Me>(keys.me)?.user.id;
  for (const p of call.participants ?? []) {
    if (p.kind !== "agent") continue;
    if (screenIn(call, p.id, meId) === screenIn(before, p.id, meId)) continue;
    for (const seat of [null, SHARED_SEAT] as const) {
      void qc.invalidateQueries({ queryKey: keys.agentDesktop(orgId, screenId(p.id, seat)), exact: true });
    }
  }
}

/** `call_recap.updated`: a recap card's new state (its items became tasks), for the message's cached meta. */
export function callRecapUpdateOf(event: {
  type: string;
}): { channelId: string; messageId: string; recap: CallRecapCard } | null {
  if (event.type !== CALL_RECAP_UPDATED) return null;
  const e = event as { channelId?: unknown; messageId?: unknown; recap?: unknown };
  if (typeof e.channelId !== "string" || typeof e.messageId !== "string") return null;
  const recap = callRecapOf({ callRecap: e.recap });
  return recap ? { channelId: e.channelId, messageId: e.messageId, recap } : null;
}

/** `agent_call.updated`: closed, or taken back, for the cached meta of what the call left in the conversation. */
export function agentCallUpdateOf(event: {
  type: string;
}): { channelId: string; messageId: string; agentCall: AgentCallMark } | null {
  if (event.type !== AGENT_CALL_UPDATED) return null;
  const e = event as { channelId?: unknown; messageId?: unknown; agentCall?: unknown };
  if (typeof e.channelId !== "string" || typeof e.messageId !== "string") return null;
  const agentCall = agentCallMarkOf(e);
  return agentCall ? { channelId: e.channelId, messageId: e.messageId, agentCall } : null;
}

/** `call.ringing` for me: who calls, from where (null for any other event). */
export function callRingingOf(event: { type: string }): CallRinging | null {
  if (event.type !== CALL_RINGING) return null;
  const e = event as Partial<CallRinging>;
  const from = e.from;
  if (typeof e.callId !== "string" || typeof e.channelId !== "string") return null;
  if (!from || (from.kind !== "person" && from.kind !== "agent") || typeof from.id !== "string") return null;
  const kind = e.kind === "dm" || e.kind === "channel" ? e.kind : undefined;
  return {
    callId: e.callId,
    channelId: e.channelId,
    ...(kind ? { kind } : {}),
    from: { kind: from.kind, id: from.id },
  };
}

/** `call.ring_ended`: the call that stopped ringing me (answered elsewhere, declined, or the caller gave up). */
export function callRingEndedOf(event: { type: string }): string | null {
  if (event.type !== CALL_RING_ENDED) return null;
  const callId = (event as { callId?: unknown }).callId;
  return typeof callId === "string" ? callId : null;
}

/** `call.ring`: a call that rings me, in any workspace (null for any other event, or a broken one). */
export function callRingOf(event: { type: string }): CallRing | null {
  if (event.type !== CALL_RING) return null;
  const e = event as Partial<CallRing>;
  const from = e.from;
  if (typeof e.ringId !== "string" || typeof e.callId !== "string" || typeof e.orgId !== "string") return null;
  if (typeof e.endsAt !== "string" || Number.isNaN(Date.parse(e.endsAt))) return null;
  if (!from || (from.kind !== "person" && from.kind !== "agent") || typeof from.id !== "string") return null;
  return {
    ringId: e.ringId,
    callId: e.callId,
    orgId: e.orgId,
    orgName: strOrNull(e.orgName) ?? "",
    ...(typeof e.channelId === "string" ? { channelId: e.channelId } : {}),
    kind: e.kind === "channel" ? "channel" : "dm",
    from: {
      kind: from.kind,
      id: from.id,
      name: strOrNull(from.name) ?? "",
      image: strOrNull(from.image),
      ...(from.appearance ? { appearance: from.appearance } : {}),
    },
    ...(typeof e.reason === "string" ? { reason: e.reason } : {}),
    endsAt: e.endsAt,
    ...(typeof e.alert === "boolean" ? { alert: e.alert } : {}),
  };
}

const RING_OVER = new Set<string>(["answered", "declined", "missed", "ended", "removed"]);

/** `call.ring_over`: the ring of mine that stopped. A reason this app doesn't know reads as the call's end. */
export function callRingOverOf(event: { type: string }): CallRingOver | null {
  if (event.type !== CALL_RING_OVER) return null;
  const { ringId, callId, orgId, reason } = event as Partial<CallRingOver>;
  if (typeof ringId !== "string" || typeof callId !== "string" || typeof orgId !== "string") return null;
  return { ringId, callId, orgId, reason: reason && RING_OVER.has(reason) ? (reason as CallRingOverReason) : "ended" };
}

/**
 * `call.ring_ended` as `removed`: someone took me out of this call. Said to me alone, and only then, while a refusal may
 * as well be the call's end: it answers a guest without a seat the same.
 */
export function callRemovedIn(event: { type: string }, callId: string): boolean {
  return callRingEndedOf(event) === callId && (event as { reason?: unknown }).reason === "removed";
}

const RECORDING_STATES = new Set<string>(["starting", "recording", "processing", "ready", "failed"]);
const RECORDING_CHANGES = new Set<string>(["started", "stopped", "failed"]);
const RECORDING_REASONS = new Set<string>(["person", "call_ended", "max_length", "no_start", "recorder", "disk"]);

/** `call.recording` for me: a recording of my call started or stopped (null for any other event, or a broken one). */
export function callRecordingEventOf(event: { type: string }): CallRecordingEvent | null {
  if (event.type !== CALL_RECORDING) return null;
  const e = event as Record<string, unknown>;
  const r = e.recording as Record<string, unknown> | null | undefined;
  if (typeof e.callId !== "string" || typeof e.channelId !== "string") return null;
  if (typeof e.change !== "string" || !RECORDING_CHANGES.has(e.change)) return null;
  if (!r || typeof r.id !== "string" || typeof r.state !== "string" || !RECORDING_STATES.has(r.state)) return null;
  const by = e.by as { kind?: unknown; id?: unknown } | null | undefined;
  const recording: CallRecordingView = {
    id: r.id,
    callId: e.callId,
    state: r.state as CallRecordingView["state"],
    startedBy: strOrNull(r.startedBy),
    startedAt: strOrNull(r.startedAt),
    stoppedAt: strOrNull(r.stoppedAt),
  };
  return {
    type: CALL_RECORDING,
    callId: e.callId,
    channelId: e.channelId,
    change: e.change as CallRecordingEvent["change"],
    by:
      (by?.kind === "person" || by?.kind === "agent") && typeof by.id === "string"
        ? { kind: by.kind, id: by.id }
        : null,
    reason:
      typeof e.reason === "string" && RECORDING_REASONS.has(e.reason)
        ? (e.reason as CallRecordingEvent["reason"])
        : null,
    recording,
  };
}

/**
 * A recording that started or stopped, on the call's cached rows: the mark shows on every screen of the call at once,
 * before the call's own `call.updated` arrives.
 */
export function applyCallRecording(qc: QueryClient, orgId: string, event: CallRecordingEvent) {
  const live = event.recording.state === "starting" || event.recording.state === "recording";
  const recording = live
    ? {
        id: event.recording.id,
        startedAt: event.recording.startedAt,
        state: event.recording.state as "starting" | "recording",
      }
    : null;
  const patch = (call: CallView | undefined) =>
    call && call.id === event.callId
      ? // A late `stopped` never clears a newer recording of the same call.
        !recording && call.recording && call.recording.id !== event.recording.id
        ? call
        : { ...call, recording }
      : call;
  qc.setQueryData<CallView[]>(callKeys.live(orgId), (list) => list?.map((c) => patch(c) ?? c));
  qc.setQueryData<CallView>(callKeys.one(orgId, event.callId), patch);
}

/** `call_recording.updated`: a recording card's new state (saved, or failed), for the message's cached meta. */
export function callRecordingUpdateOf(event: {
  type: string;
}): { channelId: string; messageId: string; recording: CallRecordingCard } | null {
  if (event.type !== CALL_RECORDING_UPDATED) return null;
  const e = event as { channelId?: unknown; messageId?: unknown; recording?: unknown };
  if (typeof e.channelId !== "string" || typeof e.messageId !== "string") return null;
  const recording = callRecordingOf({ callRecording: e.recording });
  return recording ? { channelId: e.channelId, messageId: e.messageId, recording } : null;
}

/** `call_meeting.updated`: an outside meeting's card as it is now, for its message's cached meta. */
export function callMeetingUpdateOf(event: {
  type: string;
}): { channelId: string; messageId: string; meeting: CallMeetingCard } | null {
  if (event.type !== CALL_MEETING_UPDATED) return null;
  const e = event as { channelId?: unknown; messageId?: unknown; meeting?: unknown };
  if (typeof e.channelId !== "string" || typeof e.messageId !== "string") return null;
  const meeting = callMeetingOf({ callMeeting: e.meeting });
  return meeting ? { channelId: e.channelId, messageId: e.messageId, meeting } : null;
}

/**
 * An outside meeting's card into its message, from an event, an action's answer or a read: one that left the server
 * before the state held here (an answer slower than the event of the meeting's end) changes nothing.
 */
export function cacheCallMeeting(
  qc: QueryClient,
  orgId: string,
  { channelId, messageId, meeting }: { channelId: string; messageId: string; meeting: CallMeetingCard },
) {
  cacheMessageMeta(qc, orgId, channelId, messageId, (meta) => {
    const held = callMeetingOf(meta);
    return held && Date.parse(held.stateAt) > Date.parse(meeting.stateAt) ? {} : { callMeeting: meeting };
  });
}

/** `meeting_invite.updated`: a calendar invitation's card as it is now, for its message's cached meta. */
export function meetingInviteUpdateOf(event: {
  type: string;
}): { channelId: string; messageId: string; invite: MeetingInviteCard } | null {
  if (event.type !== MEETING_INVITE_UPDATED) return null;
  const e = event as { channelId?: unknown; messageId?: unknown; invite?: unknown };
  if (typeof e.channelId !== "string" || typeof e.messageId !== "string") return null;
  const invite = meetingInviteOf({ meetingInvite: e.invite });
  return invite ? { channelId: e.channelId, messageId: e.messageId, invite } : null;
}

/** A calendar invitation's card into its message, from an event, an answer or a read. */
export const cacheMeetingInvite = (
  qc: QueryClient,
  orgId: string,
  { channelId, messageId, invite }: { channelId: string; messageId: string; invite: MeetingInviteCard },
) => cacheMessageMeta(qc, orgId, channelId, messageId, () => ({ meetingInvite: invite }));

/**
 * Reads an invitation's card again where its events may have been missed: from its own message, never the invitation,
 * which goes on to its next date in a newer message while this one keeps how it ended.
 */
export async function readMeetingInvite(
  api: ApiClient,
  qc: QueryClient,
  orgId: string,
  { channelId, messageId }: { channelId: string; messageId: string },
  signal?: AbortSignal,
): Promise<MeetingInviteCard | null> {
  const [message] = await api.chat.messages(orgId, channelId, { around: messageId, limit: 1 });
  const invite = meetingInviteOf(message?.meta);
  if (invite && !signal?.aborted) cacheMeetingInvite(qc, orgId, { channelId, messageId, invite });
  return invite;
}

/** `call.media` for this call: its media list (null for any other event or call). */
export function callMediaOf(event: { type: string }, callId: string): CallMediaList | null {
  const e = event as { type: string; callId?: unknown; list?: Partial<CallMediaList> };
  if (e.type !== CALL_MEDIA || e.callId !== callId || !e.list) return null;
  const { version, members, tracks, marks } = e.list;
  if (typeof version !== "number" || !Array.isArray(members) || !Array.isArray(tracks)) return null;
  return { version, members, tracks, ...(marks && typeof marks === "object" ? { marks } : {}) };
}

/**
 * `call.desktop.pointer` of an agent's computer in this call: where the person in control points (null for any other
 * event, call or agent). `shared`: the right hand's shared seat's (ADR 0175).
 */
export function callPointerOf(
  event: { type: string },
  callId: string,
  agentId: string,
  shared = false,
): CallPointer | null {
  const e = event as Record<string, unknown>;
  if (e.type !== CALL_DESKTOP_POINTER || e.callId !== callId || e.agentId !== agentId) return null;
  if ((e.shared === true) !== shared) return null;
  const { userId, x, y, act } = e;
  if (typeof userId !== "string" || (act !== "move" && act !== "click")) return null;
  const share = (v: unknown): v is number => typeof v === "number" && v >= 0 && v <= 1;
  return share(x) && share(y) ? { userId, x, y, act } : null;
}

/** `call.room` for this call: agents' faces, captions and activity, still to be read one by one. */
export function callRoomOf(event: { type: string }, callId: string): CallRoomEvent[] | null {
  const e = event as { type: string; callId?: unknown; events?: unknown };
  if (e.type !== CALL_ROOM || e.callId !== callId || !Array.isArray(e.events)) return null;
  return e.events as CallRoomEvent[];
}

/** `call.ended` of this call on its conversation's topic: the media server may not say so to the device itself. */
export function callEndedIn(event: unknown, callId: string): boolean {
  if (!event || typeof event !== "object") return false;
  const e = event as { type?: unknown; call?: { id?: unknown } };
  return e.type === "call.ended" && e.call?.id === callId;
}
