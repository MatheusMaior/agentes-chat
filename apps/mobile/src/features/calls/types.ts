/**
 * The calls contract as the server answers it (`/api/app/organizations/{orgId}/calls/*`, ADR 0297). Kept here until the
 * shared client carries it; the shapes are the server's, field for field.
 */

export type CallKind = "dm" | "channel";
export type ParticipantState = "ringing" | "joining" | "in" | "left" | "declined" | "missed";
export type VoiceState = "on" | "capped";

export interface CallParticipant {
  kind: "person" | "agent";
  id: string;
  state: ParticipantState;
  voice: VoiceState | null;
}

export interface CallView {
  id: string;
  channelId: string;
  kind: CallKind;
  state: "live" | "ended";
  startedAt: string;
  endedAt: string | null;
  endReason: string | null;
  participants: CallParticipant[];
}

/** Someone in a live call (`GET …/calls/presence`): `channelId` only for a channel I read or may join, never a DM. */
export interface CallPresence {
  kind: "person" | "agent";
  id: string;
  channelId: string | null;
}

/** Where and how this device joins the call's room: the media server's address and a short-lived token. */
export interface CallJoin {
  url: string;
  token: string;
  expiresAt: string;
}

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
}

/** An agent's slow state in the room (its participant attributes, set by the voice service). */
export type AgentRoomState = "listening" | "addressed" | "thinking" | "speaking";

/** Small events an agent's worker sends on the room's `face` topic: the device draws them. */
export type FaceEvent =
  | { k: "gaze"; to: string | null }
  | { k: "nod"; amp: number }
  | { k: "speak"; p: "pre" | "start" | "end" }
  | { k: "expr"; e: "happy"; ms: number };

/** A line of what someone says, on the room's `captions` topic. */
export interface Caption {
  id: string;
  speaker: string;
  text: string;
  final: boolean;
  lang: string | null;
}
