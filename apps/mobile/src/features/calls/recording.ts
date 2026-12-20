/**
 * A call's recording, as the server sends it: the live one on the call (`CallView.recording`), the person's own
 * `call.recording` event as it starts or stops, and the card posted in the call's conversation (`meta.callRecording`).
 * Read from untrusted data field by field: anything else is null. Mirrors `packages/engine/src/calls/types.ts`.
 */

export type RecordingState = "starting" | "recording" | "processing" | "ready" | "failed";

export interface CallRecordingView {
  id: string;
  callId: string;
  state: RecordingState;
  startedBy: string | null;
  /** When capture began (the mark's clock); null while it starts. */
  startedAt: string | null;
  stoppedAt: string | null;
}

/** The recording running on a call (`CallView.recording`). */
export interface LiveRecording {
  id: string;
  startedAt: string | null;
  state: "starting" | "recording";
}

export type RecordingReason = "person" | "call_ended" | "max_length" | "no_start" | "recorder" | "disk";

/** `call.recording`, to each person in the call. */
export interface RecordingEvent {
  callId: string;
  channelId: string;
  change: "started" | "stopped" | "failed";
  /** Who started or stopped it (the agent a person asked aloud); null when the call ended, the limit came or the recorder failed. */
  by: RecordingActor | null;
  reason: RecordingReason | null;
  recording: CallRecordingView;
}

export interface RecordingActor {
  kind: "person" | "agent";
  id: string;
}

export type RecordingCardReason = "recorder" | "upload" | "disk" | "storage";

/** `meta.callRecording` on the card the server posts as a recording stops. */
export interface CallRecordingCard {
  recordingId: string;
  callId: string;
  title: string;
  by: (RecordingActor & { name: string }) | null;
  startedAt: string;
  endedAt: string;
  durationMs: number | null;
  state: "processing" | "ready" | "failed";
  artifactId: string | null;
  size: number | null;
  width: number | null;
  height: number | null;
  reason: RecordingCardReason | null;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const oneOf = <T extends string>(list: readonly T[], v: unknown): T | null => list.find((x) => x === v) ?? null;

const STATES = ["starting", "recording", "processing", "ready", "failed"] as const;
const REASONS = ["person", "call_ended", "max_length", "no_start", "recorder", "disk"] as const;
const CARD_STATES = ["processing", "ready", "failed"] as const;
const CARD_REASONS = ["recorder", "upload", "disk", "storage"] as const;

function viewOf(v: unknown): CallRecordingView | null {
  if (!isObj(v)) return null;
  const id = str(v.id);
  const callId = str(v.callId);
  const state = oneOf(STATES, v.state);
  if (!id || !callId || !state) return null;
  return { id, callId, state, startedBy: str(v.startedBy), startedAt: str(v.startedAt), stoppedAt: str(v.stoppedAt) };
}

/** The recording running on a call, or null (none, or a server that doesn't record). */
export function liveRecordingOf(call: unknown): LiveRecording | null {
  if (!isObj(call) || !isObj(call.recording)) return null;
  const r = call.recording;
  const id = str(r.id);
  const state = r.state === "starting" || r.state === "recording" ? r.state : null;
  return id && state ? { id, startedAt: str(r.startedAt), state } : null;
}

/** What a recording's own view says runs on its call now (null once it stopped). */
export const liveOfView = (v: CallRecordingView): LiveRecording | null =>
  v.state === "starting" || v.state === "recording" ? { id: v.id, startedAt: v.startedAt, state: v.state } : null;

/** A recording that is capturing now: the mark shows, with its clock. */
export const isCapturing = (r: LiveRecording | null): r is LiveRecording & { startedAt: string } =>
  r?.state === "recording" && r.startedAt !== null;

const actorOf = (v: unknown): RecordingActor | null => {
  const kind = isObj(v) ? oneOf(["person", "agent"] as const, v.kind) : null;
  const id = kind && isObj(v) ? str(v.id) : null;
  return kind && id ? { kind, id } : null;
};

export function recordingEventOf(event: unknown): RecordingEvent | null {
  if (!isObj(event) || event.type !== "call.recording") return null;
  const callId = str(event.callId);
  const channelId = str(event.channelId);
  const change = oneOf(["started", "stopped", "failed"] as const, event.change);
  const recording = viewOf(event.recording);
  if (!callId || !channelId || !change || !recording) return null;
  return { callId, channelId, change, by: actorOf(event.by), reason: oneOf(REASONS, event.reason), recording };
}

export function callRecordingOf(meta: unknown): CallRecordingCard | null {
  if (!isObj(meta) || !isObj(meta.callRecording)) return null;
  const c = meta.callRecording;
  const recordingId = str(c.recordingId);
  const callId = str(c.callId);
  const startedAt = str(c.startedAt);
  const endedAt = str(c.endedAt);
  if (!recordingId || !callId || !startedAt || !endedAt) return null;
  const by = actorOf(c.by);
  const artifactId = str(c.artifactId);
  // Ready means there's a file to play: a card that says ready with none waits as if still saving.
  const state = oneOf(CARD_STATES, c.state) ?? "processing";
  return {
    recordingId,
    callId,
    title: str(c.title) ?? "",
    by: by && isObj(c.by) ? { ...by, name: str(c.by.name) ?? "" } : null,
    startedAt,
    endedAt,
    durationMs: num(c.durationMs),
    state: state === "ready" && !artifactId ? "processing" : state,
    artifactId,
    size: num(c.size),
    width: num(c.width),
    height: num(c.height),
    reason: oneOf(CARD_REASONS, c.reason),
  };
}

/**
 * `call_recording.updated`: a recording card's new state, for the message's cached meta. `recording` is the card as
 * the server sent it, checked readable: the cache keeps the server's shape, read again by `callRecordingOf`.
 */
export function callRecordingUpdateOf(
  event: unknown,
): { channelId: string; messageId: string; recording: Record<string, unknown> } | null {
  if (!isObj(event) || event.type !== "call_recording.updated") return null;
  const channelId = str(event.channelId);
  const messageId = str(event.messageId);
  const recording = event.recording;
  if (!channelId || !messageId || !isObj(recording) || !callRecordingOf({ callRecording: recording })) return null;
  return { channelId, messageId, recording };
}

export type RecordingSound = "recordingStart" | "recordingStop";

/**
 * What the phone says and plays for a `call.recording` event: the toast's words (a key under
 * `mobile.phoneCall.recording.toast`, with `name` when someone else did it) and the sound. A start that never captured
 * plays nothing: nobody heard it start.
 */
export function recordingNotice(
  e: RecordingEvent,
  meId: string,
): { key: string; named: boolean; sound: RecordingSound | null; failed: boolean } {
  const mine = e.by?.kind === "person" && e.by.id === meId;
  const began = e.recording.startedAt !== null;
  if (e.change === "started")
    return { key: mine ? "youStarted" : "started", named: !mine, sound: "recordingStart", failed: false };
  if (e.change === "stopped") {
    if (e.reason === "call_ended") return { key: "callEnded", named: false, sound: "recordingStop", failed: false };
    if (e.reason === "max_length") return { key: "limit", named: false, sound: "recordingStop", failed: false };
    // The recorder broke while filming: what it filmed still saves, so it reads as a stop with its cause.
    if (e.reason === "recorder") return { key: "recorder", named: false, sound: "recordingStop", failed: false };
    if (e.by) return { key: mine ? "youStopped" : "stopped", named: !mine, sound: "recordingStop", failed: false };
    return { key: "stoppedOther", named: false, sound: "recordingStop", failed: false };
  }
  const key = !began ? "noStart" : e.reason === "disk" ? "disk" : "recorder";
  return { key, named: false, sound: began ? "recordingStop" : null, failed: true };
}
