import { useSyncExternalStore } from "react";
import type { CallKind, CallVoice } from "../calls/types";
import type { Caption, FaceState } from "./call-faces";
import type { CallIdleStage } from "./call-idle";

/**
 * The call this device is in (ADR 0297), as one store: who is in the room and what each is doing, my mic, camera and
 * screen, faces and captions. Fast, frequent changes go here, not through React Query; screens read slices with
 * `useCallSnapshot(store, select)`. Audio levels never go through it (they are refs read by the faces' loop).
 */

/** An agent's slow state, from its participant attributes. */
export type CallAgentActivity = "listening" | "addressed" | "thinking" | "speaking";

export interface CallMember {
  /** `u:<userId>` / `a:<agentId>`. */
  identity: string;
  kind: "person" | "agent";
  id: string;
  speaking: boolean;
  micOn: boolean;
  cameraOn: boolean;
  screenOn: boolean;
  /** Agents only. */
  activity: CallAgentActivity | null;
  voice: CallVoice | null;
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
  micOn: boolean;
  cameraOn: boolean;
  screenOn: boolean;
  captionsOn: boolean;
  /** The stage is open (else the strip or the small window shows). */
  expanded: boolean;
  members: CallMember[];
  faces: Record<string, FaceState>;
  /** The newest captions, oldest first. */
  captions: Caption[];
  idle: CallIdleStage;
  problem: CallProblem | null;
  /** Why the last call ended on this device: shown once, then cleared. */
  ended: "left" | "idle" | "ended" | null;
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
  cameraOn: false,
  screenOn: false,
  captionsOn: true,
  expanded: false,
  members: [],
  faces: {},
  captions: [],
  idle: "active",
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

/** People in the room now, me included (agents never count for idle). */
export const peopleIn = (s: Pick<CallSnapshot, "members">) => s.members.filter((m) => m.kind === "person").length;

export function useCallSnapshot<T>(store: CallStore, select: (s: CallSnapshot) => T): T {
  return useSyncExternalStore(
    store.subscribe,
    () => select(store.get()),
    () => select(store.get()),
  );
}
