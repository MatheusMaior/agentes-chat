import type { QueryClient } from "@tanstack/react-query";
import { callRecapOf, callRecordingOf } from "../lib/call-card";
import { callKeys } from "./queries";
import {
  CALL_CHANNEL_EVENTS,
  CALL_MEDIA,
  CALL_RECAP_UPDATED,
  CALL_RECORDING,
  CALL_RECORDING_UPDATED,
  CALL_RING_ENDED,
  CALL_RINGING,
  CALL_ROOM,
  CALLS_CHANGED,
  type CallMediaList,
  type CallRecapCard,
  type CallRecordingCard,
  type CallRecordingEvent,
  type CallRecordingView,
  type CallRinging,
  type CallRoomEvent,
  type CallView,
} from "./types";

const CHANNEL = new Set<string>(CALL_CHANNEL_EVENTS);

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
  // The whole call comes with it: the list and the call's own row take it as is.
  qc.setQueryData<CallView[]>(callKeys.live(orgId), (list) => {
    if (!list) return list;
    const rest = list.filter((c) => c.id !== call.id);
    return call.state === "live" ? [...rest, call] : rest;
  });
  qc.setQueryData(callKeys.one(orgId, call.id), call);
  return true;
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

const RECORDING_STATES = new Set<string>(["starting", "recording", "processing", "ready", "failed"]);
const RECORDING_CHANGES = new Set<string>(["started", "stopped", "failed"]);
const RECORDING_REASONS = new Set<string>(["person", "call_ended", "max_length", "no_start", "recorder", "disk"]);
const strOrNull = (v: unknown) => (typeof v === "string" ? v : null);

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

/** `call.media` for this call: its media list (null for any other event or call). */
export function callMediaOf(event: { type: string }, callId: string): CallMediaList | null {
  const e = event as { type: string; callId?: unknown; list?: Partial<CallMediaList> };
  if (e.type !== CALL_MEDIA || e.callId !== callId || !e.list) return null;
  const { version, members, tracks, marks } = e.list;
  if (typeof version !== "number" || !Array.isArray(members) || !Array.isArray(tracks)) return null;
  return { version, members, tracks, ...(marks && typeof marks === "object" ? { marks } : {}) };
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
