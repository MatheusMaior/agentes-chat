/**
 * Calls with agents (ADR 0297): the shapes of the server's `/api/app/organizations/{orgId}/calls…` routes and of the
 * `call.*` events. The media itself goes to the media server named in a join answer, never through core.
 */

export type CallKind = "dm" | "channel";
export type CallState = "live" | "ended";
export type CallParticipantKind = "person" | "agent";
export type CallParticipantState = "ringing" | "joining" | "in" | "left" | "declined" | "missed";
/** `capped`: the workspace's voice time for the month is used up; the agent still listens and answers in chat. */
export type CallVoice = "on" | "capped";
/** How much an agent's face reacts in a call. */
export type CallLook = "calm" | "natural" | "expressive";
export const CALL_LOOKS: readonly CallLook[] = ["calm", "natural", "expressive"];

export interface CallParticipant {
  kind: CallParticipantKind;
  /** A person's user id or an agent's id. */
  id: string;
  state: CallParticipantState;
  voice: CallVoice | null;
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
}

/** Someone in a live call (`GET …/calls/presence`): `channelId` only for a channel I read or may join, never a DM. */
export interface CallPresence {
  kind: CallParticipantKind;
  id: string;
  channelId: string | null;
}

/** Where and how this device joins the call's media: the address comes from the server, never from the web's env. */
export interface CallJoin {
  url: string;
  token: string;
  expiresAt: string;
}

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
}

export type CallRecapState = "writing" | "posted" | "tasks_made" | "failed";

/** Channel events about the channel's call. */
export const CALL_CHANNEL_EVENTS = ["call.started", "call.updated", "call.ended"] as const;
/** User events: a call rings me, or stopped ringing me. */
export const CALL_RINGING = "call.ringing";
export const CALL_RING_ENDED = "call.ring_ended";
/** Channel event: a recap card's message changed (`{ messageId, recap }`). */
export const CALL_RECAP_UPDATED = "call_recap.updated";
/** Org broadcast, id-free: some call started, changed or ended (the sidebar's rosters ask again). */
export const CALLS_CHANGED = "calls.changed";

/** `call.ringing`: who calls me, from which conversation. */
export interface CallRinging {
  callId: string;
  channelId: string;
  from: { kind: CallParticipantKind; id: string };
}
