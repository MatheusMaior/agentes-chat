import type { CallAgentAi, CallIceServer as IceServer } from "@agenteschat/client";
/**
 * The calls contract as the server answers it (`/api/app/organizations/{orgId}/calls/*`, ADR 0297). Kept here until the
 * shared client carries it; the shapes are the server's, field for field.
 */

export type CallKind = "dm" | "channel";
export type ParticipantState = "ringing" | "joining" | "in" | "left" | "declined" | "missed";
export type VoiceState = "on" | "capped";

/**
 * What someone's device last said about its microphone, camera and shared screen in the call (null: not said yet;
 * absent from a server older than it).
 */
export interface CallMedia {
  micOn?: boolean | null;
  cameraOn?: boolean | null;
  screenOn?: boolean | null;
}

export interface CallParticipant extends CallMedia {
  kind: "person" | "agent";
  id: string;
  state: ParticipantState;
  voice: VoiceState | null;
  /** When they were first in the call; null while they weren't yet. Absent from an older server. */
  joinedAt?: string | null;
  /** Agents only: its office group (shared offices on camera); null or absent keeps its own room. */
  office?: string | null;
  /**
   * Agents only: someone asked for its screen, so it goes before one its work opened by itself. Absent from an older
   * server.
   */
  screenAsked?: boolean;
  /** Agents only: the person in control of its computer from this call (null: nobody). Absent from an older server. */
  controlledBy?: string | null;
  /** Agents only: why its AI can't answer now (null: it can). Absent from an older server. */
  ai?: CallAgentAi | null;
  /** People only: brought into this direct call without being in its conversation, for everyone in the call to see. */
  guest?: true;
}

export interface CallView {
  id: string;
  channelId: string;
  kind: CallKind;
  state: "live" | "ended";
  startedAt: string;
  /** Who placed it; null: nobody does. Absent from an older server. */
  startedBy?: { kind: "person" | "agent"; id: string } | null;
  endedAt: string | null;
  endReason: string | null;
  participants: CallParticipant[];
  /** The live file an agent in the call works in, on the call's stage (absent from an older server). */
  work?: CallWork | null;
  /** The recording running on it (`recording.ts`); absent from a server that doesn't record calls. */
  recording?: { id: string; startedAt: string | null; state: "starting" | "recording" } | null;
  /** The call is this outside meeting, which people only watch; null, or absent from an older server: none. */
  meetingId?: string | null;
  /** I am a guest in it: in this call while it is live, and never in its direct conversation, which I can't open. */
  guest?: true;
}

export interface CallWork {
  agentId: string;
  fileId: string;
  kind: "spreadsheet" | "slides" | "canvas" | "document";
}

/** Someone in a live call (`GET …/calls/presence`): `channelId` only for a channel I read or may join, never a DM. */
export interface CallPresence {
  kind: "person" | "agent";
  id: string;
  channelId: string | null;
}

/** A join through our own signaling (`…/calls/{callId}/media/steps`): plain WebRTC, the ICE servers short-lived. */
export interface SfuJoin {
  kind: "sfu";
  iceServers: IceServer[];
  expiresAt: string;
}

export type CallJoin = SfuJoin;

export type {
  CallIceServer as IceServer,
  CallMediaList,
  CallTrack,
  Layer,
  MediaRequest,
  MediaResponse,
  Sdp,
  TrackName,
} from "@agenteschat/client";

export interface CallStart {
  call: CallView;
  join: CallJoin;
}

export interface VoiceOption {
  id: string;
  /** One of the public voice words (`mobile.phoneCall.voiceWords.*`). */
  word: string;
  /** Other voices that sound as this one does, and stand under it. */
  also?: string[];
}

export interface TranscriptItem {
  speaker: string;
  startMs: number;
  endMs: number;
  text: string;
  /** `cut`: a line cut short by someone talking; `hand`, `hand_down`: a raised hand, no words. */
  mark?: "cut" | "hand" | "hand_down" | null;
  /** In an outside meeting, the name it showed as this was said; absent: nobody could tell who spoke. */
  name?: string;
}

export type CallLook = "calm" | "natural" | "expressive";

export interface RecapOwner {
  kind: "person" | "agent";
  id: string;
}

/** `meta.callRecap` on the recap message Lodi posts when a call with an agent ends. */
export interface CallRecapCard {
  v: 1;
  callId: string;
  title: string;
  startedAt: string;
  endedAt: string;
  durationMs: number;
  participants: { kind: "person" | "agent"; id: string; name: string }[];
  actionItems: {
    id: string;
    text: string;
    owner: RecapOwner | null;
    due: string | null;
    taskNumber: number | null;
  }[];
  decisions: string[];
  sections: { title: string; text: string; atMs: number | null }[];
  words: number;
  /** writing: posted as the call ended, still being summed up; failed: it couldn't be, the transcript stays. */
  state: "writing" | "posted" | "tasks_made" | "failed";
  /** Why no agent's AI could write it, and whose (`agentId`). While `writing`: it is tried again later. */
  ai?: CallAgentAi & { agentId: string };
  /** Of a meeting held elsewhere, with people from outside. */
  outside?: boolean;
  /** Its people who aren't of the workspace, by the name it showed. */
  outsiders?: { name: string }[];
}

/**
 * An agent's slow state in the call, set by the voice service. `working`: its own run is doing what someone asked out
 * loud; the answer is spoken when it ends.
 */
export type AgentRoomState = "listening" | "addressed" | "thinking" | "speaking" | "working";

/** Small events an agent's worker sends: the device draws them. */
export type FaceEvent =
  | { k: "gaze"; to: string | null }
  | { k: "nod"; amp: number }
  | { k: "speak"; p: "pre" | "start" | "end" }
  | { k: "expr"; e: "happy"; ms: number }
  /** A reaction to what was said (`CAMERA_REACTIONS`). */
  | { k: "react"; r: string }
  /** It walks to another agent's desk in their shared office from `at` (ms), or back to its own (`to` null). */
  | { k: "walk"; to: string | null; at: number };

/** A line of what someone says, on the room's `captions` topic. */
export interface Caption {
  id: string;
  speaker: string;
  text: string;
  final: boolean;
  lang: string | null;
}
