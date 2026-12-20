import { useSyncExternalStore } from "react";
import type { CallKind, CallVoice } from "../calls/types";
import { CALL_AUDIO_DEFAULT, type CallAudio } from "./call-audio";
import type { Caption, FaceState } from "./call-faces";
import type { CallIdleStage } from "./call-idle";
import { type CallAgentActivity, MY_SPEECH_IDLE, type MySpeech, mySpeechAfter, stampSpeakers } from "./call-room";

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
  /** Agents only: someone stopped it from speaking (it still listens and answers in the chat). */
  quiet: boolean;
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
  members: CallMember[];
  faces: Record<string, FaceState>;
  /** The newest captions, oldest first. */
  captions: Caption[];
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
}

export const CALL_IDLE_SNAPSHOT: CallSnapshot = {
  status: "idle",
  orgId: null,
  callId: null,
  channelId: null,
  kind: null,
  startedAt: null,
  droppedAt: null,
  micOn: true,
  audio: CALL_AUDIO_DEFAULT,
  cameraOn: false,
  screenOn: false,
  captionsOn: true,
  members: [],
  faces: {},
  captions: [],
  idle: "active",
  silenced: [],
  spokeAt: {},
  mySpeech: MY_SPEECH_IDLE,
  problem: null,
  ended: null,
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

/** A caption added or replaced (same id: a partial line growing), keeping the newest `CAPTIONS_KEPT`. */
export function withCaption(list: readonly Caption[], caption: Caption): Caption[] {
  const i = list.findIndex((c) => c.id === caption.id);
  const next = i >= 0 ? list.map((c, j) => (j === i ? caption : c)) : [...list, caption];
  return next.slice(-CAPTIONS_KEPT);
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

/** People in the room now, me included (agents never count for idle). */
export const peopleIn = (s: Pick<CallSnapshot, "members">) => s.members.filter((m) => m.kind === "person").length;

export function useCallSnapshot<T>(store: CallStore, select: (s: CallSnapshot) => T): T {
  return useSyncExternalStore(
    store.subscribe,
    () => select(store.get()),
    () => select(store.get()),
  );
}
