import { type Rejoiner, rejoinIsOver, startReconnectSounds, startRejoin } from "@agenteschat/client/lib/call-reconnect";
import {
  callSoundsBetween,
  RING_BACK_FIRST_MS,
  RING_EVERY_MS,
  RING_GIVE_UP_MS,
  ringsBack,
} from "@agenteschat/client/lib/call-sounds";
import { playSound } from "@agenteschat/client/lib/sounds";
import { requestRecordingPermissionsAsync } from "expo-audio";
import { Camera } from "expo-camera";
import * as Network from "expo-network";
import * as Notifications from "expo-notifications";
import { useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { callAudio, endCallAudio } from "@/lib/audio-mode";
import { i18n } from "@/providers/i18n";
import { stopPlayback } from "../voice/playback";
import type { CallsApi } from "./api";
import { startCallService, stopCallService } from "./call-service";
import {
  activityDue,
  type CaptionLine,
  captionOf,
  captionsAfter,
  faceEventOf,
  type IdlePhase,
  idlePhase,
  peopleIn,
  type RoomMember,
} from "./logic";
import type { RoomControl } from "./room";
import type { CallJoin } from "./types";

/**
 * The one call this phone is in (ADR 0297): its room, its controls and what the screens draw from it, kept outside
 * React so the call bar, the call screen and the chat read the same call as they come and go. One call at a time:
 * joining another leaves this one first.
 */

/**
 * `reconnecting`: the connection dropped and comes back by itself (`call-reconnect.ts`); `lost`: it didn't within the
 * limit, and the person chooses Try again or Leave.
 */
export type CallStatus = "connecting" | "connected" | "reconnecting" | "lost" | "ended";
export type CallEnd = "left" | "idle" | "ended" | "failed";

export interface FaceState {
  gaze: string | null;
  /** When it last nodded (ms since the epoch), for a nod drawn once. */
  nodAt: number;
  /** Until when it smiles. */
  happyUntil: number;
}

export interface CallSession {
  orgId: string;
  callId: string;
  channelId: string;
  /** This person's own identity in the room (`u:<id>`). */
  me: string;
  startedAt: number;
  status: CallStatus;
  /** When the connection dropped (ms since the epoch), while it reconnects. */
  droppedAt: number | null;
  end: CallEnd | null;
  members: RoomMember[];
  mic: boolean;
  camera: boolean;
  speaker: boolean;
  captions: boolean;
  captionLines: CaptionLine[];
  faces: Readonly<Record<string, FaceState>>;
  lastActiveAt: number;
  idle: IdlePhase;
  /** The microphone was refused: the call goes on listen-only, and the screen offers Settings. */
  micBlocked: boolean;
}

let current: CallSession | null = null;
let room: RoomControl | null = null;
let api: CallsApi | null = null;
let lastPosted: number | null = null;
let idleTimer: ReturnType<typeof setInterval> | null = null;
const listeners = new Set<() => void>();
/** The call's kind when this phone started it (a DM rings back until someone comes), else null. */
let startedKind: string | null = null;
/** Someone besides me was in the room: no more ringing back, even if they leave. */
let met = false;
let ringBack: { first: ReturnType<typeof setTimeout>; every: ReturnType<typeof setInterval> } | null = null;
/** Our own rejoin while it runs. */
let rejoiner: Rejoiner | null = null;
/** Each room connected gets the next number: a room let go of can't move the call any more. */
let generation = 0;
let stopDropSounds: ((back: boolean) => void) | null = null;
let networkWatch: { remove(): void } | null = null;

/** The caller's ring, while I wait alone in a DM I called (stops by itself when the server would have given up). */
function ringBackWhile(on: boolean) {
  if (on === (ringBack !== null)) return;
  if (ringBack) {
    clearTimeout(ringBack.first);
    clearInterval(ringBack.every);
    ringBack = null;
    return;
  }
  const started = Date.now();
  const ring = () => {
    if (Date.now() - started < RING_GIVE_UP_MS) playSound("ringBack");
  };
  ringBack = { first: setTimeout(ring, RING_BACK_FIRST_MS), every: setInterval(ring, RING_EVERY_MS) };
}

const set = (patch: Partial<CallSession>) => {
  if (!current) return;
  const prev = current;
  current = { ...current, ...patch };
  // The call's sounds: in, out, who came or went, and the caller's ring.
  for (const sound of callSoundsBetween(prev, current, current.me)) playSound(sound);
  if (current.status === "reconnecting" && prev.status !== "reconnecting")
    stopDropSounds = startReconnectSounds(playSound, { heard: prev.status === "lost" });
  else if (prev.status === "reconnecting" && current.status !== "reconnecting") {
    stopDropSounds?.(current.status === "connected");
    stopDropSounds = null;
  }
  if (current.members.some((m) => m.identity !== current?.me)) met = true;
  ringBackWhile(!met && ringsBack(startedKind, current, current.me));
  for (const l of listeners) l();
};

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

export const callNow = () => current;

/** The call this phone is in, or null. */
export const useCallSession = () => useSyncExternalStore(subscribe, callNow, callNow);

/** This person spoke or tapped: the quiet clock starts again, and the server hears it at most every 30 s. */
export function markActive() {
  if (!current) return;
  const now = Date.now();
  set({ lastActiveAt: now, idle: "awake" });
  if (api && activityDue(lastPosted, now)) {
    lastPosted = now;
    void api.activity(current.orgId, current.callId).catch(() => undefined);
  }
}

function onData(topic: string, from: string, text: string) {
  if (!current) return;
  if (topic === "captions") {
    const c = captionOf(text);
    if (c) set({ captionLines: captionsAfter(current.captionLines, c, Date.now()) });
    return;
  }
  if (topic !== "face") return;
  const e = faceEventOf(text);
  if (!e) return;
  const was = current.faces[from] ?? { gaze: null, nodAt: 0, happyUntil: 0 };
  const now = Date.now();
  const next =
    e.k === "gaze"
      ? { ...was, gaze: e.to }
      : e.k === "nod"
        ? { ...was, nodAt: now }
        : e.k === "expr"
          ? { ...was, happyUntil: now + Math.min(e.ms, 4000) }
          : was;
  if (next !== was) set({ faces: { ...current.faces, [from]: next } });
}

async function endNotice(reason: CallEnd) {
  // Ended by the quiet while the app is away: the person learns it from a notification, not from a silent phone.
  if (reason !== "idle" || AppState.currentState === "active") return;
  await Notifications.scheduleNotificationAsync({
    content: { title: i18n.t("mobile.phoneCall.endedTitle"), body: i18n.t("mobile.phoneCall.endedIdle") },
    trigger: null,
  }).catch(() => undefined);
}

function tick() {
  if (!current || current.status === "ended") return;
  const phase = idlePhase(peopleIn(current.members), current.lastActiveAt, Date.now());
  if (phase === "leave") void leaveCall("idle");
  else if (phase !== current.idle) set({ idle: phase });
}

/**
 * Joins the call: the microphone asked first (refused, the call goes on listen-only), the audio session taken from the
 * voice messages, the room connected, and on Android the call's ongoing notification, which keeps the microphone open
 * with the app in the background.
 */
export async function joinCall(input: {
  calls: CallsApi;
  orgId: string;
  callId: string;
  channelId: string;
  meId: string;
  join: CallJoin;
  /** The call's kind, when this phone started it. */
  kind?: string;
}) {
  if (current?.callId === input.callId && current.status !== "ended") return;
  if (current) await leaveCall("left");
  api = input.calls;
  lastPosted = null;
  startedKind = input.kind ?? null;
  met = false;
  const now = Date.now();
  current = {
    orgId: input.orgId,
    callId: input.callId,
    channelId: input.channelId,
    me: `u:${input.meId}`,
    startedAt: now,
    status: "connecting",
    droppedAt: null,
    end: null,
    members: [],
    mic: true,
    camera: false,
    speaker: true,
    captions: false,
    captionLines: [],
    faces: {},
    lastActiveAt: now,
    idle: "awake",
    micBlocked: false,
  };
  for (const l of listeners) l();
  const callId = input.callId;
  // Left (or another call joined) while this one waited: it must not take the room or the audio session back.
  const stale = () => current?.callId !== callId || current.status === "ended";
  const mic = await requestRecordingPermissionsAsync().catch(() => ({ granted: false }));
  if (stale()) return;
  if (!mic.granted) set({ micBlocked: true, mic: false });
  callAudio(stopPlayback);
  try {
    const joined = await connectMedia(input.join, mic.granted);
    if (stale()) {
      await joined.disconnect().catch(() => undefined);
      return;
    }
    room = joined;
    startCallService(i18n.t("mobile.phoneCall.ongoing"), mic.granted, false);
    idleTimer = setInterval(tick, 5_000);
  } catch {
    if (!stale()) await leaveCall("failed");
  }
}

/** The room for a join, its events moving the call until another room takes over. */
function connectMedia(join: CallJoin, mic: boolean): Promise<RoomControl> {
  const gen = ++generation;
  const live = () => gen === generation && current !== null && current.status !== "ended";
  const { connectRoom } = require("./room") as typeof import("./room");
  return connectRoom(join.url, join.token, mic, {
    onMembers: (members) => {
      if (live()) set({ members });
    },
    onLocalSpeech: () => {
      if (live()) markActive();
    },
    onData: (topic, from, text) => {
      if (live()) onData(topic, from, text);
    },
    // While a rejoin runs, a room that failed to connect is that try's failure, not a new drop.
    onStatus: (status) => {
      if (live() && !rejoiner) onRoomStatus(status);
    },
  });
}

function onRoomStatus(status: "connected" | "reconnecting" | "lost" | "gone" | "ended") {
  const now = current;
  if (!now) return;
  if (status === "reconnecting") {
    if (now.status === "connected") set({ status: "reconnecting", droppedAt: Date.now() });
  } else if (status === "connected") {
    set({ status: "connected", droppedAt: null });
  } else if (status === "ended") {
    void leaveCall("ended");
  } else if (status === "lost") {
    rejoin(now.droppedAt ?? Date.now());
  } else if (api) {
    // Core deletes the room when the call ends: asked first, a normal end never shows as a drop. A room gone while the
    // call is live (the media server restarted) is rejoined.
    const since = now.droppedAt ?? Date.now();
    const same = () => current?.callId === now.callId && current.status !== "ended";
    api.get(now.orgId, now.callId).then(
      (call) => {
        if (!same()) return;
        if (call.state === "live") rejoin(since);
        else void leaveCall("ended");
      },
      (error: unknown) => {
        if (!same()) return;
        if (rejoinIsOver(error)) void leaveCall("ended");
        else rejoin(since);
      },
    );
  }
}

function stopRejoin() {
  rejoiner?.stop();
  rejoiner = null;
  networkWatch?.remove();
  networkWatch = null;
}

/**
 * Back into the same call after the room was lost: a fresh join from core and a new room, with the mic, camera and
 * speaker as they were and the captions kept, retried with a growing wait up to the limit (then Couldn't reconnect).
 */
function rejoin(since: number) {
  const was = current;
  const calls = api;
  if (!was || !calls || was.status === "ended") return;
  stopRejoin();
  generation++;
  const old = room;
  room = null;
  void old?.disconnect().catch(() => undefined);
  set({ status: "reconnecting", droppedAt: since });
  const same = () => current?.callId === was.callId && current.status !== "ended";
  rejoiner = startRejoin({
    since,
    attempt: async () => {
      const join = await calls.token(was.orgId, was.callId);
      if (!same() || !current) return;
      const joined = await connectMedia(join, !current.micBlocked && current.mic);
      if (!same() || !current) {
        await joined.disconnect().catch(() => undefined);
        return;
      }
      room = joined;
      if (current.camera) await joined.setCamera(true).catch(() => set({ camera: false }));
      if (!current.speaker) await joined.setSpeaker(false).catch(() => undefined);
    },
    onBack: () => {
      stopRejoin();
      set({ status: "connected", droppedAt: null });
    },
    onOver: () => {
      stopRejoin();
      void leaveCall("ended");
    },
    onGiveUp: () => {
      stopRejoin();
      set({ status: "lost" });
    },
  });
  // Back on a network: the next try goes at once instead of waiting out its backoff.
  networkWatch = Network.addNetworkStateListener((state) => {
    if (state.isConnected) rejoiner?.now();
  });
}

/** Try again after Couldn't reconnect: another round of rejoins, as long as the first. */
export function reconnectCall() {
  if (current?.status === "lost") rejoin(Date.now());
}

/** Leaves the call: the room, the server, the audio session back to the app's sounds, the notification gone. */
export async function leaveCall(reason: CallEnd = "left") {
  const was = current;
  if (!was || was.status === "ended") return;
  if (idleTimer) clearInterval(idleTimer);
  idleTimer = null;
  stopRejoin();
  set({ status: "ended", end: reason, idle: "awake", droppedAt: null });
  const r = room;
  room = null;
  await r?.disconnect().catch(() => undefined);
  if (reason !== "ended" && api) await api.leave(was.orgId, was.callId).catch(() => undefined);
  stopCallService();
  await endCallAudio();
  await endNotice(reason);
}

/** Picture builds only (apps/mobile/pictures): this phone in a call, with no room or sounds behind it. */
export function showCallForPictures(session: CallSession) {
  current = session;
  for (const l of listeners) l();
}

/** The ended call's state goes, once its screen said so. */
export function forgetCall() {
  if (current?.status !== "ended") return;
  current = null;
  for (const l of listeners) l();
}

/** The connection dropped: what the person turns on or off now applies when the call comes back. */
const dropped = () => current?.status === "reconnecting" || current?.status === "lost";

export async function setMic(on: boolean) {
  if (!current || current.micBlocked || (!room && !dropped())) return;
  playSound(on ? "unmute" : "mute");
  if (!room) return set({ mic: on });
  set({ mic: on });
  markActive();
  await room.setMic(on).catch(() => set({ mic: !on }));
}

export async function setCamera(on: boolean) {
  if (!current || (!room && !dropped())) return;
  if (on) {
    const access = await Camera.requestCameraPermissionsAsync().catch(() => ({ granted: false }));
    if (!access.granted) return false;
  }
  set({ camera: on });
  markActive();
  if (!room) return true;
  await room.setCamera(on).catch(() => set({ camera: !on }));
  // The ongoing notification's types follow what the call uses: Android lets a camera run in the background only so.
  startCallService(i18n.t("mobile.phoneCall.ongoing"), !current.micBlocked, current.camera);
  return true;
}

export async function setSpeaker(on: boolean) {
  if (!room || !current) return;
  set({ speaker: on });
  markActive();
  await room.setSpeaker(on).catch(() => set({ speaker: !on }));
}

export function setCaptions(on: boolean) {
  set({ captions: on });
  markActive();
}

/** A person's camera (or this phone's own) to draw in a tile. */
export const videoOf = (identity: string) => room?.videoOf(identity) ?? null;
