/** Shapes of calls (ADR 0298) shared by the engine, the routes, the voice bridge and the apps' mirrors. */

export type CallKind = "dm" | "channel";
export type CallParticipantState = "ringing" | "joining" | "in" | "left" | "declined" | "missed";
export type CallEndReason = "empty" | "idle" | "service" | "deleted" | "stale";
export type CallVoice = "on" | "capped";

export type CallParticipantView = {
  kind: "person" | "agent";
  id: string;
  state: CallParticipantState;
  /** Agents only: `capped` once the workspace's voice time for the month is used up. */
  voice: CallVoice | null;
};

export type CallView = {
  id: string;
  channelId: string;
  kind: CallKind;
  state: "live" | "ended";
  startedAt: string;
  endedAt: string | null;
  endReason: CallEndReason | null;
  participants: CallParticipantView[];
};

/** Someone in a live call; `channelId` only for a channel the asker reads (a DM is never named). */
export type CallPresence = { kind: "person" | "agent"; id: string; channelId: string | null };

/** What an app needs to join the call's media room. */
export type CallJoin = { url: string; token: string; expiresAt: string };

export type CallOwner = { kind: "person" | "agent"; id: string };

/** `meta.callRecap` on the recap message the right hand posts in the call's channel when an agent took part. */
export type CallRecapCard = {
  v: 1;
  callId: string;
  title: string;
  startedAt: string;
  endedAt: string;
  durationMs: number;
  participants: { kind: "person" | "agent"; id: string; name: string }[];
  actionItems: { id: string; text: string; owner: CallOwner | null; due: string | null; taskNumber: number | null }[];
  decisions: string[];
  sections: { title: string; text: string; atMs: number | null }[];
  words: number;
  /** writing: posted as the call ended, its job still summing up; failed: the job gave up, the transcript stays. */
  state: "writing" | "posted" | "tasks_made" | "failed";
};

export type CallUtteranceView = {
  speaker: string;
  kind: "person" | "agent";
  id: string;
  startMs: number;
  endMs: number;
  text: string;
  lang: string | null;
};

/** What the voice service reports to core (`POST /api/voice/v1/events`); each one is safe to send twice. */
export type VoiceEvent =
  | { id: string; type: "participant"; callId: string; identity: string; joined: boolean; at: string }
  | {
      id: string;
      type: "agent_state";
      callId: string;
      agentId: string;
      state: "joining" | "joined" | "left";
      voice: CallVoice;
    }
  | { id: string; type: "activity"; callId: string; at: string }
  | {
      id: string;
      type: "utterances";
      callId: string;
      items: { speaker: string; startMs: number; endMs: number; text: string; lang: string | null }[];
    }
  | { id: string; type: "transcript_closed"; callId: string }
  | { id: string; type: "room_finished"; callId: string }
  | {
      /** A UUID: the usage row's own id, so a batch sent again writes it once. */
      id: string;
      type: "speech";
      callId: string;
      agentId: string;
      /** A hosted voice's provider and model: the service's own names. */
      provider: string;
      model: string;
      characters: number;
      costNanoUsd: number;
    };
