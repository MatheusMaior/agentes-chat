/** Shapes of calls (ADR 0298) shared by the engine, the routes, the voice bridge and the apps' mirrors. */

import type { CallMediaList } from "@agenteschat/adapters";
import type { LiveKind } from "@agenteschat/live";
import type { NoAiReason } from "../ai-status";

export type CallKind = "dm" | "channel";
export type CallParticipantState = "ringing" | "joining" | "in" | "left" | "declined" | "missed";
export type CallEndReason = "empty" | "idle" | "service" | "deleted" | "stale";
export type CallVoice = "on" | "capped";

/**
 * Why an agent's AI can't answer in a call now. `not_yours`: its plan doesn't answer that person; `getting_ready`: its
 * computer is coming back; `offline`: its computer is off; `failing`: it gave no answer.
 */
export type CallAiCode = "no_ai" | "limit" | "budget" | "not_yours" | "getting_ready" | "offline" | "failing";

/** `reason`: the cause in more detail; `resetsAt` (ISO): when a limit ends; `people`: the only user ids it can't answer (absent: everyone). */
export type CallAgentAi = { code: CallAiCode; reason?: NoAiReason; resetsAt?: string; people?: string[] };

export type CallParticipantView = {
  kind: "person" | "agent";
  id: string;
  state: CallParticipantState;
  /**
   * When they first came in, kept as they come back from a drop; null: not yet. An agent `joining` without it is still
   * being called.
   */
  joinedAt: string | null;
  /** Agents only: `capped` once the workspace's voice time for the month is used up. */
  voice: CallVoice | null;
  /** Agents only: its office group (`officeGroups`); null keeps its own room. */
  office?: string | null;
  /** Agents only: someone asked for its screen, so it goes before one its work opened by itself. */
  screenAsked?: boolean;
  /** Agents only: the person in control of its desktop from this call; null while nobody is. */
  controlledBy?: string | null;
  /** Agents only: why its AI can't answer now; null while it can. */
  ai?: CallAgentAi | null;
  /** People only: brought into a direct conversation's call from outside it. */
  guest?: true;
} & CallMediaView;

/**
 * What someone's device last said about its microphone, camera and shared screen while they are in the call (null: not
 * said yet). The sidebar shows it to people outside the call, who don't see the room.
 */
export type CallMediaView = { micOn: boolean | null; cameraOn: boolean | null; screenOn: boolean | null };

/** An agent's live file on the call's stage: everyone in the call sees it there, following the agent. */
export type CallWork = {
  agentId: string;
  fileId: string;
  kind: LiveKind;
};

export type CallView = {
  id: string;
  channelId: string;
  kind: CallKind;
  state: "live" | "ended";
  startedAt: string;
  /** Who started it (null: their account or agent is gone, or a guest who reads this doesn't see them in it). */
  startedBy: { kind: "person" | "agent"; id: string } | null;
  endedAt: string | null;
  endReason: CallEndReason | null;
  participants: CallParticipantView[];
  work: CallWork | null;
  /** The call's recording while one runs (`starting`: asked for, not filming yet); null: none. */
  recording: { id: string; startedAt: string | null; state: "starting" | "recording" } | null;
  /** The call is an outside meeting (`CallMeetingCard` has the rest): people only watch it. Null: an ordinary call. */
  meetingId: string | null;
  /** Whoever reads this is a guest of the call: `participants` and `work` are only what they may see. */
  guest?: true;
};

/** Someone in a live call; `channelId` only for a channel the asker reads (a DM is never named). */
export type CallPresence = { kind: "person" | "agent"; id: string; channelId: string | null };

export type {
  CallJoin,
  CallMediaList,
  CallTrack,
  IceServer,
  Layer,
  MediaRequest,
  MediaResponse,
  Sdp,
  TrackName,
} from "@agenteschat/adapters";

/** An agent's face moving, as each device draws it. Mirrors `FaceEvent` in packages/client/src/lib/call-faces.ts. */
export type CallFace =
  | { k: "gaze"; to: string | null }
  | { k: "nod"; amp: number }
  | { k: "speak"; p: "pre" | "start" | "end" }
  | { k: "expr"; e: "happy"; ms: number }
  /** A reaction its camera plays (a smile, a nod yes, a wave hello). */
  | { k: "react"; r: string }
  /** It walks to another agent's desk in their shared office from `at` (ms), or back (`to` null). */
  | { k: "walk"; to: string | null; at: number };

/** A line of live captions. Mirrors `Caption` in packages/client/src/lib/call-faces.ts. */
export type CallCaption = { id: string; speaker: string; text: string; final: boolean; lang: string | null };

/** What an agent in the call shows the people in it, live and never stored (`call.room`). `from`: `a:<agentId>`. */
export type CallRoomEvent =
  | { from: string; kind: "face"; face: CallFace }
  | { from: string; kind: "caption"; caption: CallCaption }
  | { from: string; kind: "activity"; activity: "listening" | "addressed" | "thinking" | "working" | "speaking" };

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
  /** The call's recordings, each a card of its own in the conversation. */
  recordings?: { recordingId: string; messageId: string; artifactId: string | null; durationMs: number | null }[];
  /**
   * Why no agent's AI could write it (`agentId`: the one whose AI that is). While `writing`: it is tried again later.
   * Absent otherwise.
   */
  ai?: CallAgentAi & { agentId: string };
  /** Of an outside meeting; absent: an ordinary call. */
  outside?: true;
  /** People of that meeting nothing proved to be the workspace's, by the name it showed: they own nothing here. */
  outsiders?: { name: string }[];
};

/**
 * `meta.callMissed` on the line a direct call leaves in its conversation for someone it rang who never came in
 * (`missed-line.ts`). Mirrors `CallMissedLine` in packages/client/src/calls/types.ts.
 *
 * `from` an agent: on an ordinary message of its own, whose text is what it called to say. Who asked for the call for
 * someone else is in the message's `agentDm.byUserId`.
 */
export type CallMissedLine = {
  v: 1;
  callId: string;
  from: CallOwner & { name: string };
  to: CallOwner & { name: string };
  /**
   * An agent's call: how its ring ended, why it called (as the ring said it), and their own words that asked for it.
   * `answered`: on a line of its own (`writeAnsweredLine`), nobody's words.
   */
  how?: "missed" | "declined" | "answered";
  reason?: string;
  words?: string;
};

/**
 * `meta.agentCall` on what a call an agent placed left in its conversation (its message when nobody answered, else the
 * call's recap, or a line where it has none): whom it called, why, and whether they asked not to be called for that
 * again (`closeAgentCall`). Mirrors `AgentCallMark` in packages/client/src/calls/types.ts.
 */
export type AgentCallMark = { callId: string; personId: string; reason: string; closed?: true };

export type CallRecordingState = "starting" | "recording" | "processing" | "ready" | "failed";

export type CallRecordingView = {
  id: string;
  callId: string;
  state: CallRecordingState;
  startedBy: string | null;
  /** When filming began (the mark's clock); null while starting. */
  startedAt: string | null;
  stoppedAt: string | null;
};

/** `meta.callRecording` on the card the right hand posts when a recording stops. */
export type CallRecordingCard = {
  v: 1;
  recordingId: string;
  callId: string;
  title: string;
  by: { kind: "person" | "agent"; id: string; name: string } | null;
  startedAt: string;
  endedAt: string;
  durationMs: number | null;
  state: "processing" | "ready" | "failed";
  artifactId: string | null;
  size: number | null;
  width: number | null;
  height: number | null;
  reason: "no_start" | "recorder" | "upload" | "disk" | "storage" | null;
};

/** Why a recording stopped or failed, as the apps' toasts say it. */
export type CallRecordingReason =
  | "person"
  | "call_ended"
  | "max_length"
  | "no_start"
  | "recorder"
  | "upload"
  | "disk"
  | "storage";

/** To each person in the call (`call.recording` on their own topic): the toast, the sound and the mark. */
export type CallRecordingEvent = {
  type: "call.recording";
  callId: string;
  channelId: string;
  change: "started" | "stopped" | "failed";
  /**
   * Who started or stopped it (the agent, when a person asked one aloud); null when the call ended, the length limit
   * came, or the recorder failed.
   */
  by: { kind: "person" | "agent"; id: string } | null;
  reason: CallRecordingReason | null;
  recording: CallRecordingView;
};

/**
 * What a transcript row marks beyond words: `cut`, an agent's line cut short by someone talking (its text is what
 * played); `hand` and `hand_down`, a raised hand going up or down (no words of its own).
 */
export const UTTERANCE_MARKS = ["cut", "hand", "hand_down"] as const;
export type UtteranceMark = (typeof UTTERANCE_MARKS)[number];

export type CallUtteranceView = {
  speaker: string;
  kind: "person" | "agent";
  id: string;
  startMs: number;
  endMs: number;
  text: string;
  lang: string | null;
  mark: UtteranceMark | null;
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
      /** Why it left; `asked_to_leave`: someone in the call told it to go. */
      reason?: string;
    }
  | { id: string; type: "activity"; callId: string; at: string }
  | ({ id: string; type: "media"; callId: string; identity: string; screenAsked?: boolean } & CallMediaView)
  | {
      id: string;
      type: "utterances";
      callId: string;
      items: {
        speaker: string;
        startMs: number;
        endMs: number;
        text: string;
        lang: string | null;
        mark?: UtteranceMark;
        /** In an outside meeting, the tile that was lit and the name it showed. */
        by?: string;
        name?: string;
        /** How the line was spoken and carried: logged by the bridge, never stored. */
        stats?: Record<string, number | string | null>;
      }[];
    }
  | { id: string; type: "transcript_closed"; callId: string }
  /** The call's media list changed (`sfu` calls): passed on to the people in it, never stored. */
  | { id: string; type: "media"; callId: string; list: CallMediaList }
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
    }
  | VoiceRecordingEvent;

/** The voice service's word on a recording it runs: filming, the file uploaded, or failed. A state never goes back. */
export type VoiceRecordingEvent =
  | { id: string; type: "recording"; callId: string; recordingId: string; state: "recording"; at: string }
  | {
      /** Filming ended by itself: the view saw the call end, the length limit came, or the recorder broke. */
      id: string;
      type: "recording";
      callId: string;
      recordingId: string;
      state: "stopped";
      reason: "ended" | "max_length" | "recorder";
      at?: string | null;
    }
  | {
      id: string;
      type: "recording";
      callId: string;
      recordingId: string;
      state: "uploaded";
      size: number;
      sha256: string;
      durationMs: number;
      width: number;
      height: number;
      contentType: "video/mp4";
    }
  | {
      id: string;
      type: "recording";
      callId: string;
      recordingId: string;
      state: "failed";
      reason: "no_start" | "recorder" | "upload" | "disk";
    };

/** How long a call rings on the people it rings before it counts as missed. */
export const RING_MS = 45_000;

/** The phone app's first release that joins calls through the forwarding unit (`room-sfu.ts`): older ones can't join. */
export const PHONE_CALLS_SINCE = "0.1.30";

const atLeast = (version: string | null, since: string) =>
  version !== null && version.localeCompare(since, "en", { numeric: true }) >= 0;

/** A phone app at `version` (its `X-Agentes-App-Version`; null: a build from before the header) can join calls. */
export const phoneJoinsCalls = (version: string | null) => atLeast(version, PHONE_CALLS_SINCE);

/**
 * The Android app's first release that rings by itself: one push with `endsAt` starts the ring, `call_ring_over` stops
 * it. No release does yet, so this stands above any: the release that brings it puts its own version here.
 */
export const ANDROID_RINGS_ALONE_SINCE = "999.0.0";

/** This phone keeps a call ringing by itself, so it is told once that it rings and once that it is over. */
export const phoneRingsAlone = (phone: { platform: string; appVersion: string | null }) =>
  phone.platform === "android" && atLeast(phone.appVersion, ANDROID_RINGS_ALONE_SINCE);
