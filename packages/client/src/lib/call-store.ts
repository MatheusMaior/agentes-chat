import { useSyncExternalStore } from "react";
import type { CallAgentAi, CallKind, CallVoice } from "../calls/types";
import { CALL_AUDIO_DEFAULT, type CallAudio, type MicTrouble } from "./call-audio";
import { parseCallIdentity } from "./call-card";
import {
  CAPTION_WAIT_MS,
  type Caption,
  type CaptionLine,
  captionWaiting,
  type FaceState,
  withoutWaitsBefore,
} from "./call-faces";
import type { CallIdleStage } from "./call-idle";
import { type CallAgentActivity, MY_SPEECH_IDLE, type MySpeech, mySpeechAfter, stampSpeakers } from "./call-room";
import type { CallNoAnswer } from "./call-seat";
import { nearBottom } from "./chat";

export type { CallAgentActivity } from "./call-room";

/**
 * The call this device is in (ADR 0297), as one store: who is in the room and what each is doing, my mic, camera and
 * screen, faces and captions. Fast, frequent changes go here, not through React Query; screens read slices with
 * `useCallSnapshot(store, select)`. Audio levels never go through it (they are refs read by the faces' loop).
 */

/** This device asked "Record this call?" once and was answered Record: later presses record at once. */
export const RECORD_CONFIRMED_KEY = "agentes.call.recordConfirmed";

export interface CallMember {
  /** `u:<userId>` / `a:<agentId>`. */
  identity: string;
  kind: "person" | "agent";
  id: string;
  speaking: boolean;
  micOn: boolean;
  /** An agent's camera (its room, drawn by each device) is on unless someone turned it off. */
  cameraOn: boolean;
  screenOn: boolean;
  /** Agents only: the room its camera shows in this call, when it changed it here (else its own, `Agent.cameraScene`). */
  scene?: string | null;
  /** Agents only. */
  activity: CallAgentActivity | null;
  voice: CallVoice | null;
  /** A raised hand: when it went up (ms), null while down. */
  hand: number | null;
  /** Someone else whose connection to the call dropped: nothing comes from them, and their seat is still theirs. */
  reconnecting?: boolean;
  /** Someone else on a poor connection, as their device, the room or this device's own readings say (`weakVoicesStep`). */
  weak?: boolean;
  /** Agents only: someone stopped it from speaking (it still listens and answers in the chat). */
  quiet: boolean;
  /** People only: brought into a direct call without being in its conversation (`CallParticipant.guest`). */
  guest?: true;
  /** Not in the call yet, being called or on their way in (`callSeats`); the screens say it, never the room. */
  waits?: "calling" | "connecting";
  /** Agents only: why its AI can't answer this person now (`callAiFor`); the call says it, never the room. */
  ai?: CallAgentAi | null;
}

/**
 * `reconnecting`: the connection dropped and comes back by itself (`call-reconnect.ts`); `lost`: it didn't within the
 * limit, and the person chooses Try again or Leave. Both are still the call: its tiles, mic and captions stay.
 */
export type CallStatus = "idle" | "connecting" | "connected" | "reconnecting" | "lost" | "ended";
/** Why this device couldn't join or stay: each has one way out on screen. */
export type CallProblem = "mic_blocked" | "no_webrtc" | "connect" | "unavailable" | "service";

export interface CallSnapshot {
  status: CallStatus;
  orgId: string | null;
  callId: string | null;
  channelId: string | null;
  kind: CallKind | null;
  /** I am a guest in it (`CallView.guest`): in the call alone, never in the conversation it is of. */
  guest: boolean;
  startedAt: string | null;
  /** When the connection dropped (ms since the epoch), while it reconnects: the banner's elapsed time. */
  droppedAt: number | null;
  /** My microphone as it is now: what `audio` wants, off while deafened or when it couldn't start. */
  micOn: boolean;
  /** What this device joins with and hears through, in and out of a call (`call-audio.ts`). */
  audio: CallAudio;
  cameraOn: boolean;
  screenOn: boolean;
  captionsOn: boolean;
  /** My connection has been poor for a while: my tile says so. */
  poorLink: boolean;
  /** My microphone is on but nobody can hear me well: the call says so, with the microphones to pick from. */
  micTrouble: MicTrouble | null;
  /** My camera is on but sends nothing: my tile says others can't see it. */
  cameraStuck: boolean;
  members: CallMember[];
  faces: Record<string, FaceState>;
  /** The newest captions, oldest first. */
  captions: CaptionLine[];
  idle: CallIdleStage;
  /** Who I turned down on this device only ("Mute for me"): room identities. */
  silenced: string[];
  /** When each room identity last spoke (ms): the small window shows the latest. */
  spokeAt: Record<string, number>;
  /** My own speech, for my caption line that waits for its words. */
  mySpeech: MySpeech;
  problem: CallProblem | null;
  /** Why the last call ended on this device: shown once, then cleared. */
  ended: "left" | "idle" | "ended" | "moved" | "removed" | null;
  /** Who a direct call rang and never got, with `ended`. */
  noAnswer: CallNoAnswer | null;
}

export const CALL_IDLE_SNAPSHOT: CallSnapshot = {
  status: "idle",
  orgId: null,
  callId: null,
  channelId: null,
  kind: null,
  guest: false,
  startedAt: null,
  droppedAt: null,
  micOn: true,
  audio: CALL_AUDIO_DEFAULT,
  cameraOn: false,
  screenOn: false,
  captionsOn: false,
  poorLink: false,
  micTrouble: null,
  cameraStuck: false,
  members: [],
  faces: {},
  captions: [],
  idle: "active",
  silenced: [],
  spokeAt: {},
  mySpeech: MY_SPEECH_IDLE,
  problem: null,
  ended: null,
  noAnswer: null,
};

/** Captions kept: the call's recent lines, scrolled back in their box; older ones are in the recap's transcript. */
export const CAPTIONS_KEPT = 50;

export interface CallStore {
  get(): CallSnapshot;
  set(patch: Partial<CallSnapshot> | ((s: CallSnapshot) => Partial<CallSnapshot>)): void;
  subscribe(listener: () => void): () => void;
}

export function createCallStore(initial: CallSnapshot = CALL_IDLE_SNAPSHOT): CallStore {
  let snapshot = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => snapshot,
    set(patch) {
      const next = typeof patch === "function" ? patch(snapshot) : patch;
      snapshot = { ...snapshot, ...next };
      for (const l of [...listeners]) l();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

const isPerson = (identity: string) => parseCallIdentity(identity)?.kind === "person";

/**
 * Where a new line of `speaker` goes: at the end, or, while other people are still talking, right after the speaker's
 * own last line when only theirs follow it. Two people talking at once then read as two runs of lines, not as one line
 * of each in turn. Speaking over an agent, or it over someone, answers what was said: those lines keep their order.
 */
function captionPlace(list: readonly CaptionLine[], speaker: string): number {
  if (!isPerson(speaker)) return list.length;
  let at = list.length;
  while (at > 0) {
    const last = list[at - 1];
    if (!last || last.speaker === speaker) return at;
    // Said and done: what comes now answers it.
    if (last.final || !isPerson(last.speaker)) break;
    while (at > 0 && list[at - 1]?.speaker === last.speaker) at--;
  }
  return list.length;
}

/**
 * A caption added or replaced (same id: a line growing while its speaker talks), keeping the newest `CAPTIONS_KEPT`. A
 * final line with no words (a sound the hearing found none in) takes its line away.
 */
export function withCaption(list: readonly CaptionLine[], caption: Caption, now: number): CaptionLine[] {
  if (caption.final && !caption.text.trim()) return list.filter((c) => c.id !== caption.id);
  const line = { ...caption, at: now };
  const i = list.findIndex((c) => c.id === caption.id);
  if (i >= 0) return list.map((c, j) => (j === i ? line : c));
  const at = captionPlace(list, line.speaker);
  const next = [...list.slice(0, at), line, ...list.slice(at)];
  return next.slice(-CAPTIONS_KEPT);
}

/**
 * A caption arrived: `update` gets it, and, for a line still waiting for its words, a check `CAPTION_WAIT_MS` later
 * that takes the bars away if that line heard nothing since.
 */
export function receiveCaption(
  caption: Caption,
  update: (next: (lines: readonly CaptionLine[]) => CaptionLine[]) => void,
): void {
  update((lines) => withCaption(lines, caption, Date.now()));
  if (captionWaiting(caption))
    setTimeout(() => update((lines) => withoutWaitsBefore(lines, Date.now() - CAPTION_WAIT_MS)), CAPTION_WAIT_MS);
}

/** The captions' end, about one of their lines: a nudge of the wheel or the finger is not reading back. */
const CAPTIONS_END_PX = 32;

/** Whether the captions follow the newest line, and where their box was scrolled when that was last read. */
export interface CaptionsAt {
  follows: boolean;
  top: number;
}

/**
 * Whether the captions follow the newest line after a scroll: until the person scrolls up past a line, and again once
 * they come back near the end. On the way down to a new line they still do, or a line growing meanwhile would stop
 * them halfway. The web and the phone.
 */
export function captionsFollow(
  was: CaptionsAt,
  box: { scrollHeight: number; scrollTop: number; clientHeight: number },
): CaptionsAt {
  const top = box.scrollTop;
  return { follows: nearBottom(box, CAPTIONS_END_PX) || (was.follows && top >= was.top), top };
}

/** The room's members now, with who last spoke and my own speech followed (`me`: my room identity). */
export function withMembers(
  s: Pick<CallSnapshot, "spokeAt" | "mySpeech">,
  members: CallMember[],
  me: string,
  now: number,
): Pick<CallSnapshot, "members" | "spokeAt" | "mySpeech"> {
  const mine = members.find((m) => m.identity === me);
  return {
    members,
    spokeAt: stampSpeakers(s.spokeAt, members, now),
    mySpeech: mySpeechAfter(s.mySpeech, Boolean(mine?.speaking), now),
  };
}

/** Who the room has, as one text that changes only with them; null while this device isn't in it. */
export const roomIdentities = (s: Pick<CallSnapshot, "callId" | "status" | "members">) =>
  s.callId === null || s.status === "connecting" || s.members.length === 0
    ? null
    : s.members.map((m) => m.identity).join(" ");

/** People in the room now, me included (agents never count for idle). */
export const peopleIn = (s: Pick<CallSnapshot, "members">) => s.members.filter((m) => m.kind === "person").length;

export function useCallSnapshot<T>(store: CallStore, select: (s: CallSnapshot) => T): T {
  return useSyncExternalStore(
    store.subscribe,
    () => select(store.get()),
    () => select(store.get()),
  );
}
