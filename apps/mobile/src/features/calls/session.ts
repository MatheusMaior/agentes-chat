import { callRemovedIn } from "@agenteschat/client";
import { heardVolume, type MicTrouble } from "@agenteschat/client/lib/call-audio";
import { applyFaceEvent, type CaptionLine, FACE_IDLE, withoutWaitsBefore } from "@agenteschat/client/lib/call-faces";
import {
  dropShown,
  type Rejoiner,
  rejoinIsOver,
  startReconnectSounds,
  startRejoin,
} from "@agenteschat/client/lib/call-reconnect";
import {
  HAND_SPEECH_MS,
  handComesDown,
  MY_SPEECH_IDLE,
  type MySpeech,
  mySpeechAfter,
  seatHeld,
  takenOut,
} from "@agenteschat/client/lib/call-room";
import { callMediaReporter } from "@agenteschat/client/lib/call-roster";
import {
  callSoundsBetween,
  RING_BACK_FIRST_MS,
  RING_EVERY_MS,
  RING_GIVE_UP_MS,
} from "@agenteschat/client/lib/call-sounds";
import { receiveCaption } from "@agenteschat/client/lib/call-store";
import { mediaViews } from "@agenteschat/client/lib/call-views";
import { answerWithin, deviceFailure } from "@agenteschat/client/lib/errors";
import { playSound } from "@agenteschat/client/lib/sounds";
import { requestRecordingPermissionsAsync } from "expo-audio";
import { Camera } from "expo-camera";
import * as Network from "expo-network";
import * as Notifications from "expo-notifications";
import { useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { callAudio, endCallAudio } from "@/lib/audio-mode";
import { reportError } from "@/lib/error-reports";
import { i18n } from "@/providers/i18n";
import { stopPlayback } from "../voice/playback";
import type { CallsApi } from "./api";
import { onCallHangUp, startCallService, stopCallService } from "./call-service";
import {
  activityDue,
  agentsBusy,
  type CallEnd,
  captionOf,
  endTellsServer,
  faceEventOf,
  type IdlePhase,
  idlePhase,
  peopleIn,
  type RoomMember,
} from "./logic";
import type { CallRealtime, CameraFacing, RoomControl, RoomHandlers, VideoName } from "./room-sfu";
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
export type { CallEnd } from "./logic";

export interface FaceState {
  gaze: string | null;
  /** When it last nodded (ms since the epoch), for a nod drawn once. */
  nodAt: number;
  /** Until when it smiles. */
  happyUntil: number;
  /** Its last reaction and when it came (ms since the epoch). */
  reaction?: { id: string; at: number };
  /** Its walk to another agent's desk in their shared office: when it set off and started back (ms). */
  walk?: { to: string; at: number; back: number | null } | null;
}

export interface CallSession {
  orgId: string;
  callId: string;
  channelId: string;
  /** I am a guest in it: in the call alone, never in the conversation it is of. */
  guest: boolean;
  /** This person's own identity in the room (`u:<id>`). */
  me: string;
  startedAt: number;
  /** Joined with the conversation's Call button, which starts one when none is live: Try again does the same. */
  started: boolean;
  status: CallStatus;
  /** When the connection dropped (ms since the epoch), while it reconnects. */
  droppedAt: number | null;
  end: CallEnd | null;
  members: RoomMember[];
  mic: boolean;
  camera: boolean;
  /** Which camera: the front one unless the person switched. */
  facing: CameraFacing;
  speaker: boolean;
  captions: boolean;
  captionLines: CaptionLine[];
  faces: Readonly<Record<string, FaceState>>;
  lastActiveAt: number;
  idle: IdlePhase;
  /** The microphone was refused: the call goes on listen-only, and the screen offers Settings. */
  micBlocked: boolean;
  /** My connection has been poor for a while: the screen says so. */
  poorLink: boolean;
  /** My camera is on but sends nothing: the screen says others can't see it. */
  cameraStuck: boolean;
  /** My microphone is on and brings nothing, or only a very faint voice: the screen says so. */
  micTrouble: MicTrouble | null;
  /** Who this phone turned down ("Mute for me"): room identities. */
  silenced: string[];
  /** Every voice in the call silenced on this phone, the microphone off with them. */
  deafened: boolean;
  /** My own speech, for my raised hand coming down. */
  mySpeech: MySpeech;
}

let current: CallSession | null = null;
let room: RoomControl | null = null;
/** The videos on screen, watched again on each room: one drawn before the room connected, or kept over a rejoin, shows. */
const watched = mediaViews<RoomControl, { identity: string; width: number; name: VideoName }>((r, v) =>
  r.watch(v.identity, v.width, v.name),
);
/**
 * The room being joined, to stop on leaving: `done` settles once it let go of the microphone and the audio session.
 * `seated`: the media server gave this phone the person's seat.
 */
let connecting: { stop(): void; done: Promise<unknown>; seated: boolean } | null = null;
let api: CallsApi | null = null;
let lastPosted: number | null = null;
let idleTimer: ReturnType<typeof setInterval> | null = null;
const listeners = new Set<() => void>();
let ringBack: { first: ReturnType<typeof setTimeout>; every: ReturnType<typeof setInterval> } | null = null;
/** Our own rejoin while it runs. */
let rejoiner: Rejoiner | null = null;
/** The workspace's realtime connection, for a call through our own media signaling. */
let realtime: CallRealtime | null = null;
/** Each room connected gets the next number: a room let go of can't move the call any more. */
let generation = 0;
let stopDropSounds: ((back: boolean) => void) | null = null;
let networkWatch: { remove(): void } | null = null;
/** For the whole call: the phone offline shows Reconnecting at once, though the media may not have noticed yet. */
let offlineWatch: { remove(): void } | null = null;
let offline = false;
/** For the whole call, a rejoin included: someone taking me out is told on my own events. */
let removedWatch: (() => void) | undefined;
/** The media's own last word was Reconnecting: the phone back online doesn't end the drop by itself. */
let mediaDown = false;
/** The microphone as it was when the person deafened: it comes back so. */
let micBeforeDeafen = true;

/** The caller's ring, while a direct call I placed is calling someone (it stops by itself after the server's limit). */
export function ringBackWhile(on: boolean) {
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

/** This phone's microphone and camera go to the server too: the sidebar shows them to people outside the call. */
const media = callMediaReporter((callId, m) => api?.marks(current?.orgId ?? "", callId, m) ?? Promise.resolve());

const set = (patch: Partial<CallSession>) => {
  if (!current) return;
  const prev = current;
  current = { ...current, ...patch };
  if (current.status === "connected") {
    media.report(current.callId, { micOn: current.mic, cameraOn: current.camera, screenOn: false });
  } else if (current.status === "ended") media.reset();
  // The call's sounds: in, out, who came or went, and the caller's ring; deafened, none.
  if (!current.deafened) for (const sound of callSoundsBetween(prev, current, current.me)) playSound(sound);
  if (current.status === "reconnecting" && prev.status !== "reconnecting")
    stopDropSounds = startReconnectSounds(playSound, { heard: prev.status === "lost" });
  else if (prev.status === "reconnecting" && current.status !== "reconnecting") {
    stopDropSounds?.(current.status === "connected");
    stopDropSounds = null;
  }
  if (current.status === "ended") ringBackWhile(false);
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

const inCallNow = () => current !== null && current.status !== "ended";
/** Whether this phone is in a call: its reader isn't drawn again with each change of the call. */
export const useInCall = () => useSyncExternalStore(subscribe, inCallNow, inCallNow);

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
    if (c) receiveCaption(c, (next) => current && set({ captionLines: next(current.captionLines) }));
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
          : e.k === "react"
            ? { ...was, reaction: { id: e.r, at: now } }
            : e.k === "walk"
              ? { ...was, walk: applyFaceEvent({ ...FACE_IDLE, walk: was.walk ?? null }, e, now).walk }
              : was;
  if (next !== was) set({ faces: { ...current.faces, [from]: next } });
}

/** The call's ongoing notification was asked for: never before the person answered whether the microphone is allowed. */
let ongoing = false;
/** Its title and clock, as `OngoingCallNotice` last said them. */
let shown = { place: "", since: 0 };

/** The call's ongoing notification as the call is now. */
function showOngoing() {
  if (!ongoing || !current || current.status === "ended") return;
  const text = i18n.t("mobile.phoneCall.ongoing");
  startCallService({
    callId: current.callId,
    text,
    // Android throws at a call with no name.
    place: shown.place || text,
    since: shown.since,
    mic: !current.micBlocked,
    camera: current.camera,
  });
}

/** Where the call is, in words, and where its clock counts from (0: no clock yet), for its ongoing notification. */
export function noteOngoing(place: string, since: number) {
  if (shown.place === place && shown.since === since) return;
  shown = { place, since };
  showOngoing();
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
  if (peopleIn(current.members) === 1 && agentsBusy(current.members)) markActive();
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
  /** I am a guest in it (`CallView.guest`). */
  guest?: boolean | undefined;
  /** The workspace's realtime connection: the call's media list and room events come over it. */
  realtime?: CallRealtime | null;
}) {
  if (current?.callId === input.callId && current.status !== "ended") return;
  if (current) {
    void leaveCall("left");
    await callLeft();
  }
  realtime = input.realtime ?? null;
  api = input.calls;
  lastPosted = null;
  connecting = null;
  shown = { place: "", since: 0 };
  const now = Date.now();
  current = {
    orgId: input.orgId,
    callId: input.callId,
    channelId: input.channelId,
    guest: input.guest === true,
    me: `u:${input.meId}`,
    startedAt: now,
    started: input.kind !== undefined,
    status: "connecting",
    droppedAt: null,
    end: null,
    members: [],
    mic: true,
    camera: false,
    facing: "user",
    speaker: true,
    captions: false,
    captionLines: [],
    faces: {},
    lastActiveAt: now,
    idle: "awake",
    micBlocked: false,
    poorLink: false,
    cameraStuck: false,
    micTrouble: null,
    silenced: [],
    deafened: false,
    mySpeech: MY_SPEECH_IDLE,
  };
  for (const l of listeners) l();
  const callId = input.callId;
  removedWatch = realtime?.onUserEvent((event) => {
    if (callRemovedIn(event, callId)) void leaveCall("removed");
  });
  // Left (or another call joined) while this one waited: it must not take the room or the audio session back.
  const stale = () => current?.callId !== callId || current.status === "ended";
  const mic = await requestRecordingPermissionsAsync().catch(() => ({ granted: false }));
  if (stale()) return;
  if (!mic.granted) set({ micBlocked: true, mic: false });
  callAudio(stopPlayback);
  // Before it connects: Android refuses a microphone service started from the background, and the person may lock the
  // phone meanwhile.
  ongoing = true;
  showOngoing();
  try {
    const joined = await connectMedia(input.join, mic.granted);
    if (stale()) {
      await joined.disconnect().catch(() => undefined);
      return;
    }
    room = joined;
    watched.set(joined);
    mediaDown = false;
    watchOffline();
    idleTimer = setInterval(tick, 5_000);
  } catch (error) {
    if (stale()) return;
    if (deviceFailure(error)) reportError(error, { where: "call.join" });
    await leaveCall("failed");
  }
}

/** The room for a join, its events moving the call until another room takes over. */
function connectMedia(join: CallJoin, mic: boolean, muted = false): Promise<RoomControl> {
  const gen = ++generation;
  const live = () => gen === generation && current !== null && current.status !== "ended";
  const handlers: RoomHandlers = {
    onMembers: (members) => {
      if (!live() || !current) return;
      const mine = members.find((m) => m.identity === current?.me);
      set({ members, mySpeech: mySpeechAfter(current.mySpeech, Boolean(mine?.speaking), Date.now()) });
      // Someone who left and came back (or just came, while deafened) is a new participant, at full volume.
      for (const m of members)
        if (m.identity !== current.me && heardVolume(m.identity, current) === 0) room?.setVolume(m.identity, 0);
      lowerHandAfterSpeech();
    },
    onLocalSpeech: () => {
      if (live()) markActive();
    },
    onData: (topic, from, text) => {
      if (live()) onData(topic, from, text);
    },
    onStatus: (status) => {
      const now = current;
      if (!live() || !now) return;
      if (status === "moved") void leaveCall("moved");
      else if (status === "removed") {
        if (api) void whyLetGo(api, now, () => !live());
        else void leaveCall("ended");
      }
      // While a rejoin runs, a room that failed to connect is that try's failure, not a new drop.
      else if (!rejoiner) onRoomStatus(status);
    },
    onMicOff: () => {
      if (live()) set({ mic: false });
    },
    onLink: ({ poor, cameraStuck }) => {
      if (live()) set({ poorLink: poor, cameraStuck });
    },
    onMicTrouble: (micTrouble) => {
      if (live()) set({ micTrouble });
    },
  };
  const call = current;
  const calls = api;
  if (!call || !calls) return Promise.reject(new Error("no call to connect"));
  const { connectSfuRoom } = require("./room-sfu") as typeof import("./room-sfu");
  const abort = new AbortController();
  const attempt = { stop: () => abort.abort(), done: Promise.resolve() as Promise<unknown>, seated: false };
  const opened = connectSfuRoom(
    {
      join,
      callId: call.callId,
      channelId: call.channelId,
      guest: call.guest,
      me: call.me,
      mic,
      muted,
      media: async (req) => {
        const answer = await calls.media(call.orgId, call.callId, req);
        if (answer.op === "open") attempt.seated = true;
        return answer;
      },
      refresh: () => calls.token(call.orgId, call.callId),
      realtime,
      signal: abort.signal,
    },
    handlers,
  );
  attempt.done = opened.catch(() => undefined);
  connecting = attempt;
  return opened;
}

/** Reconnecting or connected, from the network and the media's own last word. */
function showDrop() {
  if (!current || rejoiner) return;
  const next = dropShown(current.status, { offline, mediaDown });
  if (next === "reconnecting") set({ status: "reconnecting", droppedAt: Date.now() });
  else if (next === "connected") set({ status: "connected", droppedAt: null });
}

function watchOffline() {
  offlineWatch?.remove();
  offline = false;
  offlineWatch = Network.addNetworkStateListener((state) => {
    offline = state.isConnected === false;
    showDrop();
  });
}

function onRoomStatus(status: "connected" | "reconnecting" | "lost" | "gone" | "ended") {
  const now = current;
  if (!now) return;
  if (status === "reconnecting" || status === "connected") {
    mediaDown = status === "reconnecting";
    // The room's first word: the call is on.
    if (status === "connected" && now.status === "connecting") set({ status: "connected", droppedAt: null });
    else showDrop();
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
  watched.set(null);
  void old?.disconnect().catch(() => undefined);
  // A line's final may be lost with the old room: its bars go now, not after their wait.
  set({
    status: "reconnecting",
    droppedAt: since,
    captionLines: withoutWaitsBefore(was.captionLines, Date.now()),
    micTrouble: null,
  });
  const same = () => current?.callId === was.callId && current.status !== "ended";
  rejoiner = startRejoin({
    since,
    attempt: async () => {
      const join = await calls.token(was.orgId, was.callId);
      if (!same() || !current) return;
      const muted = !current.mic;
      const joined = await connectMedia(join, !current.micBlocked, muted);
      if (!same() || !current) {
        await joined.disconnect().catch(() => undefined);
        return;
      }
      room = joined;
      watched.set(joined);
      // Turned on or off while it connected.
      if (current.mic === muted) await joined.setMic(current.mic).catch(() => undefined);
      await joined.setFacing(current.facing).catch(() => undefined);
      if (current.camera) await joined.setCamera(true).catch(() => set({ camera: false }));
      if (!current.speaker) await joined.setSpeaker(false).catch(() => undefined);
    },
    onBack: () => {
      stopRejoin();
      mediaDown = false;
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

/**
 * Try again after Couldn't reconnect: another round of rejoins, as long as the first. With a microphone nobody hears,
 * the same: back in the call with the audio session and the microphone opened anew.
 */
export function reconnectCall() {
  if (current?.status === "lost" || current?.micTrouble) rejoin(Date.now());
}

/** Let go by the media server: taken out by an owner or admin, or my other device took the seat (no removal). */
async function whyLetGo(calls: CallsApi, was: CallSession, stale: () => boolean) {
  const why = await calls.get(was.orgId, was.callId).then(
    (now): CallEnd => (takenOut(now, was.me) ? "removed" : "moved"),
    // A guest taken out sees nothing of the call any more; its end comes as `ended`.
    (): CallEnd => (was.guest ? "removed" : "ended"),
  );
  if (!stale()) await leaveCall(why);
}

/** The last call's leaving, settled once the server knows and the audio session is the app's again. */
let leaving: Promise<void> = Promise.resolve();

/** How long the next join waits for the last leave: with no network, its request may never be answered. */
const LEAVE_WAIT_MS = 5_000;

/** Awaited before asking for a seat again: a leave landing after it would take this phone out of the call. */
export const callLeft = () => answerWithin(leaving, LEAVE_WAIT_MS).catch(() => undefined);

/** Leaves the call: the room, the audio session back to the app's sounds, the notification gone, the server told. */
export function leaveCall(reason: CallEnd = "left"): Promise<void> {
  if (current && current.status !== "ended") leaving = letGo(current, reason);
  return leaving;
}

async function letGo(was: CallSession, reason: CallEnd) {
  if (idleTimer) clearInterval(idleTimer);
  idleTimer = null;
  stopRejoin();
  offlineWatch?.remove();
  offlineWatch = null;
  removedWatch?.();
  removedWatch = undefined;
  set({ status: "ended", end: reason, idle: "awake", droppedAt: null });
  const r = room;
  const calls = api;
  const attempt = connecting;
  room = null;
  watched.set(null);
  attempt?.stop();
  await attempt?.done;
  await r?.disconnect().catch(() => undefined);
  ongoing = false;
  stopCallService();
  await endCallAudio();
  if (calls && endTellsServer(reason)) {
    // Left before this phone had its seat, it may be my other device's: a leave would take the call from that one.
    const seatElsewhere =
      was.status === "connecting" &&
      !attempt?.seated &&
      (await calls.get(was.orgId, was.callId).then(
        (call) => seatHeld(call, was.me),
        () => false,
      ));
    if (!seatElsewhere) await calls.leave(was.orgId, was.callId).catch(() => undefined);
  }
  await endNotice(reason);
}

onCallHangUp((callId) => {
  if (current?.callId === callId) void leaveCall("left");
});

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
  // Talking again while deafened: the call's voices come back too.
  if (on && current.deafened) {
    set({ deafened: false });
    hearAll();
  }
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
  showOngoing();
  return true;
}

/** The front camera to the back one and back, while the camera is on; it turns on with that one next. */
export async function flipCamera() {
  if (!room || !current?.camera) return;
  const facing = current.facing === "user" ? "environment" : "user";
  markActive();
  await room
    .setFacing(facing)
    .then(() => set({ facing }))
    .catch(() => undefined);
}

export async function setSpeaker(on: boolean) {
  if (!room || !current) return;
  set({ speaker: on });
  markActive();
  await room.setSpeaker(on).catch(() => set({ speaker: !on }));
}

/** Turns an agent's camera on or off for everyone in the call: the voice service hears it and every phone follows. */
export async function setAgentCamera(agentId: string, on: boolean) {
  if (!room || !current) return;
  markActive();
  await room.setAgentCamera(agentId, on).catch(() => undefined);
}

export function setCaptions(on: boolean) {
  set({ captions: on });
  markActive();
}

/** My hand is up: raised or lowered for everyone in the call. */
export const myHand = (s: CallSession) => s.members.find((m) => m.identity === s.me)?.marks.hand ?? null;

export async function setHand(up: boolean) {
  if (!room || !current) return;
  markActive();
  await room.setHand(up).catch(() => undefined);
}

let handTimer: ReturnType<typeof setTimeout> | null = null;

/** My raised hand comes down once I have the floor: speaking a moment after raising it. */
function lowerHandAfterSpeech() {
  if (handTimer) clearTimeout(handTimer);
  handTimer = null;
  const s = current;
  if (!s?.mySpeech.speaking || s.mySpeech.since === null) return;
  const hand = myHand(s);
  const since = s.mySpeech.since;
  if (hand === null || since < hand) return;
  handTimer = setTimeout(
    () => {
      handTimer = null;
      if (current && handComesDown(myHand(current), current.mySpeech.speaking ? since : null, Date.now()))
        void setHand(false);
    },
    Math.max(0, since + HAND_SPEECH_MS - Date.now()),
  );
}

/** Each voice at its volume: none while deafened, those turned down here silent. */
function hearAll() {
  const s = current;
  if (!s) return;
  for (const m of s.members) if (m.identity !== s.me) room?.setVolume(m.identity, heardVolume(m.identity, s));
}

/** Silences every voice in the call on this phone and the microphone with them; back on, the microphone is as it was. */
export async function setDeafened(on: boolean) {
  if (!current || current.deafened === on) return;
  playSound(on ? "mute" : "unmute");
  if (on) micBeforeDeafen = current.mic;
  set({ deafened: on });
  hearAll();
  markActive();
  const mic = !on && micBeforeDeafen && !current.micBlocked;
  if (mic === current.mic) return;
  set({ mic });
  await room?.setMic(mic).catch(() => set({ mic: !mic }));
}

/** Turns someone down on this phone only ("Mute for me"), or back up. */
export function silence(identity: string, on: boolean) {
  if (!current) return;
  room?.setVolume(identity, on || current.deafened ? 0 : 1);
  set({
    silenced: on ? [...new Set([...current.silenced, identity])] : current.silenced.filter((x) => x !== identity),
  });
}

/** A person's camera (or this phone's own), or the screen they share, to draw. */
export const videoOf = (identity: string, name: VideoName) => room?.videoOf(identity, name) ?? null;

/** A view shows this person's camera at `width`, or their screen; the returned function says it stopped. */
export const watchVideo = (identity: string, width: number, name: VideoName) => watched.add({ identity, width, name });
