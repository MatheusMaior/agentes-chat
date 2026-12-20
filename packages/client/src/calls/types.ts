/**
 * Calls with agents (ADR 0297): the shapes of the server's `/api/app/organizations/{orgId}/calls…` routes and of the
 * `call.*` events. The media itself goes to the media server named in a join answer, never through core.
 */

import type { CallMarks } from "../lib/call-room";
import type { CallAgentActivity } from "../lib/call-store";

export type CallKind = "dm" | "channel";
export type CallState = "live" | "ended";
export type CallParticipantKind = "person" | "agent";
export type CallParticipantState = "ringing" | "joining" | "in" | "left" | "declined" | "missed";
/** `capped`: the workspace's voice time for the month is used up; the agent still listens and answers in chat. */
export type CallVoice = "on" | "capped";
/** How much an agent's face reacts in a call. */
export type CallLook = "calm" | "natural" | "expressive";
export const CALL_LOOKS: readonly CallLook[] = ["calm", "natural", "expressive"];

/**
 * What someone's device last said about its microphone, camera and shared screen in the call (null: not said yet;
 * absent from a server older than it).
 */
export interface CallMediaState {
  micOn?: boolean | null;
  cameraOn?: boolean | null;
  screenOn?: boolean | null;
}

export interface CallParticipant extends CallMediaState {
  kind: CallParticipantKind;
  /** A person's user id or an agent's id. */
  id: string;
  state: CallParticipantState;
  voice: CallVoice | null;
  /**
   * Agents only: its office group. Agents of one group whose rooms are offices sit in one office on camera
   * (`callOffices`); null keeps its own room. Absent from an older server: none.
   */
  office?: string | null;
}

/** An agent's live file on the call's stage: everyone in the call sees it there, following the agent. */
export interface CallWork {
  agentId: string;
  fileId: string;
  kind: "spreadsheet" | "slides" | "canvas" | "document";
}

export interface CallView {
  id: string;
  channelId: string;
  kind: CallKind;
  state: CallState;
  startedAt: string;
  endedAt: string | null;
  endReason: string | null;
  participants: CallParticipant[];
  /** Absent from a server older than live work on the stage. */
  work?: CallWork | null;
  /** The call's recording going on now (absent from a server from before: none). */
  recording?: CallViewRecording | null;
}

/** Someone in a live call (`GET …/calls/presence`): `channelId` only for a channel I read or may join, never a DM. */
export interface CallPresence {
  kind: CallParticipantKind;
  id: string;
  channelId: string | null;
}

/** An ICE server for this device's peer connection, as the server hands it out (never from the web's env). */
export interface CallIceServer {
  urls: string | string[];
  username?: string;
  credential?: string;
}

/** Joining through the call's selective forwarding unit: SDP goes through core's `…/media` route, ICE servers come here. */
export interface CallJoinSfu {
  kind: "sfu";
  iceServers: CallIceServer[];
  expiresAt: string;
}

/** Where and how this device joins the call's media. */
export type CallJoin = CallJoinSfu;

export type TrackName = "mic" | "camera" | "screen";
/** A simulcast layer: full, half and quarter size. */
export type Layer = "f" | "h" | "q";
export type Sdp = { type: "offer" | "answer"; sdp: string };

/** A published track as every device sees it; `gen` grows each time it is published again (resubscribe). */
export interface CallTrack {
  identity: string;
  name: TrackName;
  gen: number;
  muted: boolean;
  layers: Layer[];
}

/** Who is in the call's media and what they publish; `version` orders lists (older ones are ignored). */
export interface CallMediaList {
  version: number;
  members: string[];
  tracks: CallTrack[];
  /** Each one's marks (a raised hand, an agent quieted, on its screen or camera), read with `marksOf`. */
  marks?: Record<string, Partial<CallMarks>>;
}

export type MediaRequest =
  | {
      op: "open";
      /** The session this device is rebuilding: if the person's other device took the call, `call.media_replaced`. */
      sessionId?: string;
      offer?: Sdp;
      tracks?: { mid: string; name: TrackName; layers?: Layer[] }[];
    }
  | { op: "publish"; sessionId: string; offer: Sdp; tracks: { mid: string; name: TrackName; layers?: Layer[] }[] }
  | { op: "unpublish"; sessionId: string; offer: Sdp; mids: string[] }
  | { op: "subscribe"; sessionId: string; tracks: { identity: string; name: TrackName; layer?: Layer }[] }
  | { op: "answer"; sessionId: string; answer: Sdp }
  | { op: "unsubscribe"; sessionId: string; mids: string[] }
  | { op: "layer"; sessionId: string; mid: string; layer: Layer }
  | {
      op: "state";
      sessionId: string;
      mic: boolean;
      camera: boolean;
      screen: boolean;
      /** My raised hand (when it went up, ms), null while down. */
      hand?: number | null;
    }
  /** Turns an agent's camera on or off for everyone in the call. */
  | { op: "agent_camera"; sessionId: string; agentId: string; on: boolean }
  | { op: "close"; sessionId?: string };

export type MediaResponse =
  | ({ op: "open"; sessionId: string; answer: Sdp | null } & CallMediaList)
  | { op: "publish" | "unpublish"; answer: Sdp }
  | {
      op: "subscribe";
      offer: Sdp | null;
      tracks: { identity: string; name: TrackName; mid: string | null; error?: string }[];
    }
  | ({ op: "state" } & CallMediaList)
  | { op: "answer" | "unsubscribe" | "layer" | "agent_camera" | "close" };

/** An agent's face, caption or activity, relayed by core (`call.room`); `face` and `caption` as in `lib/call-faces`. */
export type CallRoomEvent =
  | { from: string; kind: "face"; face: unknown }
  | { from: string; kind: "caption"; caption: unknown }
  | { from: string; kind: "activity"; activity: CallAgentActivity };

export interface CallStarted {
  call: CallView;
  join: CallJoin;
}

/** A voice an agent can speak with; `word` is one of `CALL_VOICE_WORDS`. */
export interface CallVoiceOption {
  id: string;
  word: string;
  /** Other voices that sound as this one does, and stand under it in a picker. */
  also?: string[];
}

/** The words voices are named by (`call.voiceWords.*`). */
export const CALL_VOICE_WORDS = [
  "clear",
  "warm",
  "bright",
  "soft",
  "steady",
  "calm",
  "crisp",
  "deep",
  "light",
  "lively",
  "gentle",
  "bold",
] as const;
export type CallVoiceWord = (typeof CALL_VOICE_WORDS)[number];

export type CallPreviewLang = "en" | "pt" | "es";

export interface CallTranscriptItem {
  /** `u:<userId>` or `a:<agentId>`. */
  speaker: string;
  startMs: number;
  endMs: number;
  text: string;
  lang: string | null;
}

export interface CallRecapOwner {
  kind: CallParticipantKind;
  id: string;
}

export interface CallRecapItem {
  id: string;
  text: string;
  owner: CallRecapOwner | null;
  due: string | null;
  taskNumber: number | null;
}

/** A recap message's `meta.callRecap`, posted when a call with an agent ends. */
export interface CallRecapCard {
  v: 1;
  callId: string;
  title: string;
  startedAt: string;
  endedAt: string;
  durationMs: number;
  participants: { kind: CallParticipantKind; id: string; name: string }[];
  actionItems: CallRecapItem[];
  decisions: string[];
  sections: { title: string; text: string; atMs: number | null }[];
  words: number;
  /** writing: posted as the call ended, still being summed up; failed: it couldn't be, the transcript stays. */
  state: CallRecapState;
  /** The call's recordings, each its own card in the conversation (absent from a server from before). */
  recordings?: { recordingId: string; messageId: string; artifactId: string | null; durationMs: number | null }[];
}

export type CallRecapState = "writing" | "posted" | "tasks_made" | "failed";

/** A recording's life: the recorder is starting, it records, the file is being saved, saved, or it failed. */
export type CallRecordingState = "starting" | "recording" | "processing" | "ready" | "failed";

/** The recording on a live call: `startedAt` is when the picture began (the mark's clock), null while starting. */
export interface CallViewRecording {
  id: string;
  startedAt: string | null;
  state: "starting" | "recording";
}

export interface CallRecordingView {
  id: string;
  callId: string;
  state: CallRecordingState;
  /** Who started it (a user id). */
  startedBy: string | null;
  startedAt: string | null;
  stoppedAt: string | null;
}

/** Why a recording failed, as its card says it. */
export type CallRecordingFailure = "recorder" | "upload" | "disk" | "storage";

/** A recording card's `meta.callRecording`, posted in the call's conversation when the recording stops. */
export interface CallRecordingCard {
  v: 1;
  recordingId: string;
  callId: string;
  title: string;
  by: { kind: "person" | "agent"; id: string; name: string } | null;
  startedAt: string;
  endedAt: string;
  durationMs: number | null;
  state: "processing" | "ready" | "failed";
  /** The video in the Drive, once saved. */
  artifactId: string | null;
  size: number | null;
  width: number | null;
  height: number | null;
  reason: CallRecordingFailure | null;
}

/** A recording that started or stopped, said to everyone in the call (`call.recording`). */
export interface CallRecordingEvent {
  type: "call.recording";
  callId: string;
  channelId: string;
  change: "started" | "stopped" | "failed";
  /**
   * Who pressed Record or Stop, or the agent a person asked aloud; null when the call ended, the 3-hour limit came, or
   * the recorder failed.
   */
  by: { kind: "person" | "agent"; id: string } | null;
  reason: "person" | "call_ended" | "max_length" | "no_start" | "recorder" | "disk" | null;
  recording: CallRecordingView;
}

/** An agent as the recording view's tiles draw it: the directory's own agent row, cut to what a tile reads. */
export interface RecorderAgent {
  id: string;
  name: string;
  handle: string;
  role: string;
  /** Its look (colour, eyes, accessory), as on `Agent`: what the face and the sky read. */
  appearance?: unknown;
  /** Its own camera room, as on `Agent`: the call's room for it, when there is one, wins. */
  cameraScene?: string | null;
}

/** What the hidden recording view loads (`GET /api/recorder/v1/session`), with the recorder's token. */
export interface RecorderSession {
  recordingId: string;
  orgId: string;
  locale: string;
  theme: "light" | "dark";
  captions: boolean;
  call: CallView;
  channel: { id: string; kind: "channel" | "dm"; title: string };
  /** `image`: a data: URL, so the page fetches no picture from elsewhere. */
  people: { id: string; name: string; image: string | null }[];
  agents: RecorderAgent[];
  /** Its own join: hidden and receive-only, as `r:<recordingId>`. */
  join: CallJoin;
}

/** Channel events about the channel's call. */
export const CALL_CHANNEL_EVENTS = ["call.started", "call.updated", "call.ended"] as const;
/** User events: a call rings me, or stopped ringing me. */
export const CALL_RINGING = "call.ringing";
export const CALL_RING_ENDED = "call.ring_ended";
/** Channel event: a recap card's message changed (`{ messageId, recap }`). */
export const CALL_RECAP_UPDATED = "call_recap.updated";
/** User event to each person in the call: its recording started or stopped. */
export const CALL_RECORDING = "call.recording";
/** Channel event: a recording card's message changed (`{ messageId, recording }`). */
export const CALL_RECORDING_UPDATED = "call_recording.updated";
/** Org broadcast, id-free: some call started, changed or ended (the sidebar's rosters ask again). */
export const CALLS_CHANGED = "calls.changed";

/** User events for a call I am in: its media list changed; agents' faces, captions and activity. */
export const CALL_MEDIA = "call.media";
export const CALL_ROOM = "call.room";

/** `call.ringing`: who calls me, from which conversation. */
export interface CallRinging {
  callId: string;
  channelId: string;
  /** A DM's call, or a channel's someone was invited to. Absent from a server from before: a DM's. */
  kind?: CallKind;
  from: { kind: CallParticipantKind; id: string };
}
