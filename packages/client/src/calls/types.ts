/**
 * Calls with agents (ADR 0297): the shapes of the server's `/api/app/organizations/{orgId}/calls…` routes and of the
 * `call.*` events. The media itself goes to the media server named in a join answer, never through core.
 */

import type { AiStatus } from "../api/types";
import type { CallMarks } from "../lib/call-room";
import type { CallAgentActivity } from "../lib/call-store";

export type CallKind = "dm" | "channel";
export type CallState = "live" | "ended";
export type CallParticipantKind = "person" | "agent";
export type CallParticipantState = "ringing" | "joining" | "in" | "left" | "declined" | "missed";
/** `capped`: the workspace's voice time for the month is used up; the agent still listens and answers in chat. */
export type CallVoice = "on" | "capped";

/**
 * Why an agent's AI can't answer in a call now. `not_yours`: its plan doesn't answer that person; `getting_ready`: its
 * computer is coming back; `offline`: its computer is off; `failing`: it gave no answer.
 */
export type CallAiCode = "no_ai" | "limit" | "budget" | "not_yours" | "getting_ready" | "offline" | "failing";

export interface CallAgentAi {
  code: CallAiCode;
  /** The cause in more detail. */
  reason?: AiStatus["agents"][number]["reason"];
  /** When a limit ends (ISO). */
  resetsAt?: string;
  /** The only user ids it can't answer: they alone see it. Absent: everyone. */
  people?: string[];
}

/** How much an agent's face reacts in a call. */
export type CallLook = "calm" | "natural" | "expressive";
export const CALL_LOOKS: readonly CallLook[] = ["calm", "natural", "expressive"];

/** How fast an agent speaks in a call. */
export type CallPace = "slower" | "normal" | "faster";
export const CALL_PACES: readonly CallPace[] = ["slower", "normal", "faster"];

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
  /**
   * When they first came in, kept as they come back from a drop (null: not yet). Absent from an older server. What the
   * screens show of it is `call-seat.ts`'s.
   */
  joinedAt?: string | null;
  voice: CallVoice | null;
  /**
   * Agents only: its office group. Agents of one group whose rooms are offices sit in one office on camera
   * (`callOffices`); null keeps its own room. Absent from an older server: none.
   */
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
  /** Who started it. Null when their account is gone, or for a guest when they aren't in it; absent from an older server. */
  startedBy?: { kind: CallParticipantKind; id: string } | null;
  endedAt: string | null;
  endReason: string | null;
  participants: CallParticipant[];
  /** Absent from a server older than live work on the stage. */
  work?: CallWork | null;
  /** The call's recording going on now (absent from a server from before: none). */
  recording?: CallViewRecording | null;
  /** The call is this outside meeting (`CallMeetingCard`): people only watch it. Null, or absent from an older server: none. */
  meetingId?: string | null;
  /**
   * I am a guest in it: in this call while it is live, and never in its direct conversation. `channelId` opens nothing
   * for me, and who isn't in the call now is left out of `participants`.
   */
  guest?: true;
}

/** What `GET …/calls/available` answers. */
export interface CallsAvailability {
  available: boolean;
  recording?: boolean;
  /** People from outside a direct conversation may be invited into its call. Absent from an older server: no. */
  guests?: boolean;
  /** Agents here speak on their own AI in calls. Absent from an older server: no. */
  ownAi?: boolean;
  /** Agents here may call a person. Absent from an older server: no. */
  agentCalls?: boolean;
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
  /** Each one's marks (a raised hand, a weak connection, an agent quieted, on its screen or camera), read with `marksOf`. */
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
      /** My connection has been poor for a while: everyone sees it by my name. */
      weak?: boolean;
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
  /** `cut`: a line cut short by someone talking (`text` is what played); `hand`, `hand_down`: a hand, no words. */
  mark?: "cut" | "hand" | "hand_down" | null;
  /** In an outside meeting, the name it showed as this was said; absent: nobody could tell who spoke. */
  name?: string;
  /** Said by someone there who isn't known to be of the workspace. */
  outside?: boolean;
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
  /** Why no agent's AI could write it, and whose (`agentId`). While `writing`: it is tried again later. */
  ai?: CallAgentAi & { agentId: string };
  /** The call's recordings, each its own card in the conversation (absent from a server from before). */
  recordings?: { recordingId: string; messageId: string; artifactId: string | null; durationMs: number | null }[];
  /** Of a meeting held elsewhere, with people from outside. */
  outside?: boolean;
  /** Its people who aren't of the workspace, by the name it showed (absent from a server from before, or none). */
  outsiders?: { name: string }[];
}

/**
 * `meta.callMissed`: the line a direct call leaves, where it was missed, for someone it rang who never came in. `from` an
 * agent, it is on that agent's own message, whose words are what it called to say (`agentMissedOf`).
 */
export interface CallMissedLine {
  from: { kind: CallParticipantKind; id: string };
  to?: { kind: CallParticipantKind; id: string };
  /**
   * An agent's call: how its ring ended, why it called (as the ring said it), and their own words that asked for it.
   * `answered`: the line stands alone, over no message.
   */
  how?: "missed" | "declined" | "answered";
  reason?: string;
  words?: string;
}

/** `meta.agentCall`: whom an agent called and why, and whether they asked not to be called for that again (`agentCallOf`). */
export interface AgentCallMark {
  callId: string;
  personId: string;
  /** Absent from a server from before. */
  reason?: string;
  closed?: boolean;
}

export type CallRecapState = "writing" | "posted" | "tasks_made" | "failed";

export type MeetingPlatform = "meet" | "teams";
/** Lodi is on the way, asks its host to be let in, is in the meeting, or is out of it (`reason`). */
export const MEETING_STATES = ["starting", "waiting", "in", "ended"] as const;
export type MeetingState = (typeof MEETING_STATES)[number];
/** Why Lodi is out of a meeting. Mirrors `MeetingReason` in packages/db/src/schema/call-meetings.ts. */
export const MEETING_REASONS = [
  "not_admitted",
  "refused_by_host",
  "refused_by_platform",
  "sign_in_needed",
  "check_needed",
  "bots_blocked",
  "removed",
  "meeting_ended",
  "asked_to_leave",
  "alone",
  "quiet",
  "time_limit",
  "lost",
  "page_changed",
  "left",
] as const;
export type MeetingReason = (typeof MEETING_REASONS)[number];

/** Lodi in a meeting held elsewhere: `meta.callMeeting` of its card's message, and what the meetings routes answer. */
export interface CallMeetingCard {
  v: 1;
  meetingId: string;
  callId: string;
  /** Lodi, as an agent of this workspace. */
  agentId: string;
  /** Who sent Lodi there; null: gone since. */
  byUserId: string | null;
  platform: MeetingPlatform;
  state: MeetingState;
  /** Why it ended; null until then, or for a reason newer than this build. */
  reason: MeetingReason | null;
  /** What people in the meeting see now: a file, or an agent's screen (`id` is that agent's). */
  shown: { kind: "file" | "screen"; id: string } | null;
  startedAt: string;
  /** When `state` last changed: a wait's clock starts here. */
  stateAt: string;
  /** When Lodi got in: the meeting's clock starts here. */
  joinedAt: string | null;
  endedAt: string | null;
  /** Until when `byUserId` may ask again with one press (`meetingAgain`); null: this end offers no such thing. */
  againUntil: string | null;
}

/**
 * An invitation's life: it waits for an answer, Lodi goes, the person said no, skipped this date, its link or organizer
 * changed (a new card asks), it was called off, Lodi couldn't go (`error`), or it is over.
 */
export const MEETING_INVITE_STATES = ["asked", "going", "no", "skipped", "changed", "off", "failed", "past"] as const;
export type MeetingInviteState = (typeof MEETING_INVITE_STATES)[number];

/** Lodi put on someone's calendar event: `meta.meetingInvite` of its message, and what the invitation's routes answer. */
export interface MeetingInviteCard {
  inviteId: string;
  platform: MeetingPlatform;
  /** The event's, written by whoever made it: only ever shown as plain text. "" when it has none. */
  title: string;
  startsAt: string;
  endsAt: string | null;
  repeats: boolean;
  /** Who this person is at the meeting. */
  role: "organizer" | "guest";
  /** The organizer's address, for a guest. */
  organizer: string | null;
  state: MeetingInviteState;
  /** What makes Lodi go: this meeting's yes, or the person's standing one. */
  by: "yes" | "always" | null;
  /** The line said just before the start, rather than the question. */
  soon: boolean;
  /** Lodi was already sent to this date's meeting: that meeting's own card has what may still be done. */
  joined: boolean;
  /** Why Lodi couldn't, when `failed`. */
  error: { code: string; params?: Record<string, unknown> } | null;
}

export type MeetingInviteAnswer = "yes" | "no" | "always" | "undo" | "skip" | "ask_first";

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

/** An agent as people in an outside meeting see it. */
export type MeetingAgent = Pick<RecorderAgent, "id" | "name" | "appearance">;

/** What an outside meeting's page loads (`GET /api/meeting/v1/session`), with its meeting's token. */
export interface MeetingSession {
  orgId: string;
  /** Who the page is in the call's media: it sends the meeting's sound and hears agents. */
  identity: string;
  meeting: CallMeetingCard;
  locale: string;
  agent: MeetingAgent & { camera: { scene: string } };
  join: CallJoin;
}

/** Channel events about the channel's call. */
export const CALL_CHANNEL_EVENTS = ["call.started", "call.updated", "call.ended"] as const;
/** User events: a call rings me, or stopped ringing me. */
export const CALL_RINGING = "call.ringing";
export const CALL_RING_ENDED = "call.ring_ended";
/** The same two for every workspace I have open, naming the ring (`CallRing`). A server from before says only those. */
export const CALL_RING = "call.ring";
export const CALL_RING_OVER = "call.ring_over";
/** Channel event: a recap card's message changed (`{ messageId, recap }`). */
export const CALL_RECAP_UPDATED = "call_recap.updated";
/** Channel event: the person an agent called closed what it called about, or took it back (`{ messageId, agentCall }`). */
export const AGENT_CALL_UPDATED = "agent_call.updated";
/** User event to each person in the call: its recording started or stopped. */
export const CALL_RECORDING = "call.recording";
/** Channel event: a recording card's message changed (`{ messageId, recording }`). */
export const CALL_RECORDING_UPDATED = "call_recording.updated";
/** Channel event: an outside meeting's card changed (`{ messageId, meeting }`). */
export const CALL_MEETING_UPDATED = "call_meeting.updated";
/** Channel event: a meeting invitation's card changed (`{ messageId, invite }`). */
export const MEETING_INVITE_UPDATED = "meeting_invite.updated";
/** Org broadcast, id-free: some call started, changed or ended (the sidebar's rosters ask again). */
export const CALLS_CHANGED = "calls.changed";

/** User events for a call I am in: its media list changed; agents' faces, captions and activity. */
export const CALL_MEDIA = "call.media";
export const CALL_ROOM = "call.room";
/** User event while I watch an agent's computer in a call: the pointer of the person in control of it. */
export const CALL_DESKTOP_POINTER = "call.desktop.pointer";

/** Where the person in control of an agent's computer points, as shares (0 to 1) of its screen. */
export interface CallPointer {
  userId: string;
  x: number;
  y: number;
  act: "move" | "click";
}

/** `call.ringing`: who calls me, from which conversation. */
export interface CallRinging {
  callId: string;
  channelId: string;
  /** A DM's call, or a channel's someone was invited to. Absent from a server from before: a DM's. */
  kind?: CallKind;
  from: { kind: CallParticipantKind; id: string };
}

/** `call.ring`: a call rings me, in whichever workspace (`orgId`), with all it takes to draw and answer it from another. */
export interface CallRing {
  /** This ring alone: being rung again is another. Its push has it as `notificationId`. */
  ringId: string;
  callId: string;
  orgId: string;
  orgName: string;
  /** Absent as a guest: the conversation isn't mine. */
  channelId?: string;
  kind: CallKind;
  from: {
    kind: CallParticipantKind;
    id: string;
    name: string;
    image: string | null;
    /** An agent's look, as `Agent.appearance`: its workspace may not be the one open here. */
    appearance?: unknown;
  };
  /** Why, in my language: one line, when an agent calls. */
  reason?: string;
  /** When it stops by itself (ISO). */
  endsAt: string;
  /** Said with the event alone. False: I turned such notifications off there, so only the app itself rings. */
  alert?: boolean;
}

/** `removed`: someone took me out of the call. `ended`: the caller hung up first. */
export type CallRingOverReason = "answered" | "declined" | "missed" | "ended" | "removed";

/** `call.ring_over`: that ring stopped, on every device of mine. */
export interface CallRingOver {
  ringId: string;
  callId: string;
  orgId: string;
  reason: CallRingOverReason;
}

/** What `GET /api/app/calls/ringing` answers. `over`: how the ring asked about (`?ring=`) ended, null while it goes on. */
export interface CallsRinging {
  rings: CallRing[];
  over: CallRingOverReason | null;
}
