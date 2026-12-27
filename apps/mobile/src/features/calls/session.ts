import {
  callRemovedIn,
  giveUpMySeat,
  holdMySeat,
  RealtimeConnection,
  realtimeUrl,
  releaseMySeat,
} from "@agenteschat/client";
import { heardVolume, type MicTrouble } from "@agenteschat/client/lib/call-audio";
import { parseCallIdentity } from "@agenteschat/client/lib/call-card";
import { applyFaceEvent, type CaptionLine, FACE_IDLE, withoutWaitsBefore } from "@agenteschat/client/lib/call-faces";
import {
  dropShown,
  RECONNECT_LIMIT_MS,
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
import { playSound, type SoundName } from "@agenteschat/client/lib/sounds";
import { requestRecordingPermissionsAsync } from "expo-audio";
import { Camera } from "expo-camera";
import * as Network from "expo-network";
import * as Notifications from "expo-notifications";
import { useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { callAudio, endCallAudio } from "@/lib/audio-mode";
import { lastCookie, readCookie } from "@/lib/auth";
import { watchOtherCall } from "@/lib/call-audio";
import { reportError } from "@/lib/error-reports";
import { createHolder } from "@/lib/push-payload";
import { placeAccounts } from "@/lib/server";
import { serverOf } from "@/lib/server-choice";
import { createSocketFactory } from "@/lib/socket";
import { i18n } from "@/providers/i18n";
import { pushFace } from "../push-faces/native";
import { stopPlayback } from "../voice/playback";
import type { CallsApi } from "./api";
import {
  leaveEar,
  noteAtCall,
  phoneHasEar,
  routeToSpeaker,
  soundNow,
  stopCallAudioSession,
  watchSound,
} from "./audio-route";
import { type OngoingCall, onCallHangUp, onCallMute, startCallService, stopCallService } from "./call-service";
import {
  activityDue,
  agentsBusy,
  type CallEnd,
  captionOf,
  endTellsServer,
  faceEventOf,
  type IdlePhase,
  idlePhase,
  JOIN_LIMIT_MS,
  peopleIn,
  type RoomMember,
  STILL_HERE_KIND,
} from "./logic";
import { isRingDrawn } from "./rings";
import type { CameraFacing, RoomControl, RoomHandlers, VideoName } from "./room-sfu";
import { type CallFrom, startsOnSpeaker } from "./sound-rules";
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
  /** Where the call is, whatever the app has on screen: the server and account it was joined as, and the workspace. */
  place: string;
  orgId: string;
  /** Its conversation in words, for where its workspace's lists aren't; empty until something knew it. */
  name: string;
  /** The saved face of whoever a direct call is with (a file's address), for its notification; empty for none. */
  face: string;
  callId: string;
  channelId: string;
  /** I am a guest in it: in the call alone, never in the conversation it is of. */
  guest: boolean;
  /** This person's own identity in the room (`u:<id>`). */
  me: string;
  /** Where its clock counts from, on every surface: this phone's connection, or a later pick-up of a call it placed. */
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
  /** It sounds from the loudspeaker now: what the phone says, never what was pressed. */
  speaker: boolean;
  /**
   * The phone is on another call (a phone call): meanwhile this one sends no voice and plays none. `mic` stays what the
   * person chose, and goes for when that call ends.
   */
  onHold: boolean;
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
/** The call's own live connection: the app's is of the workspace on screen, and stops as the app leaves it. */
let realtime: RealtimeConnection | null = null;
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
/** For the whole call: a phone call answered in the middle of it. */
let otherCallWatch: (() => void) | undefined;
/** Views open full size over this call: a phone somebody looks at is not at the ear. */
let fullSize = 0;

const micOpen = (s: CallSession) => s.mic && !s.onHold;
/** How loud someone plays here: not at all while the call is on hold. */
const volumeOf = (identity: string, s: CallSession) => (s.onHold ? 0 : heardVolume(identity, s));

/** The call's own sounds: none over a phone call. */
const sounds = (sound: SoundName) => {
  if (!current?.onHold) playSound(sound);
};

/** What the screen that goes dark at the ear has to know of the call. */
const noteSound = () => {
  if (current)
    noteAtCall({
      running: current.status !== "ended" && !current.onHold,
      camera: current.camera,
      fullScreen: fullSize > 0,
    });
};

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
    if (Date.now() - started < RING_GIVE_UP_MS) sounds("ringBack");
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
    media.report(current.callId, { micOn: micOpen(current), cameraOn: current.camera, screenOn: false });
  } else if (current.status === "ended") media.reset();
  // The call's sounds: in, out, who came or went, and the caller's ring; deafened, none.
  if (!current.deafened) for (const sound of callSoundsBetween(prev, current, current.me)) sounds(sound);
  if (current.status === "reconnecting" && prev.status !== "reconnecting")
    stopDropSounds = startReconnectSounds(sounds, { heard: prev.status === "lost" });
  else if (prev.status === "reconnecting" && current.status !== "reconnecting") {
    stopDropSounds?.(current.status === "connected");
    stopDropSounds = null;
  }
  if (current.status === "ended") ringBackWhile(false);
  if (prev.idle === "prompt" && current.idle !== "prompt")
    void Notifications.dismissNotificationAsync(asking).catch(() => undefined);
  showOngoing();
  noteSound();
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

/** The call's name, for its own conversation alone: its reader isn't drawn again with each change of the call. */
export const useCallNameIn = (channelId: string | undefined) => {
  const name = () => (current && current.channelId === channelId ? current.name : "");
  return useSyncExternalStore(subscribe, name, name);
};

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

/** They opened this call, or pressed its "Still here?". */
export function hereInCall(callId: string) {
  if (current?.callId === callId && current.status !== "ended") markActive();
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
/** A direct call this phone placed and nobody picked up yet has no clock. */
let ringing = false;
/** The notification as it was last posted, as text. */
let posted = "";

/** The call's ongoing notification as the call is now. */
function showOngoing() {
  if (!ongoing || !current || current.status === "ended") return;
  const text = i18n.t("mobile.phoneCall.ongoing");
  const next: OngoingCall = {
    callId: current.callId,
    text,
    // Android throws at a call with no name.
    place: current.name || text,
    face: current.face,
    since: ringing || current.status === "connecting" ? 0 : current.startedAt,
    mic: current.micBlocked ? "blocked" : current.mic ? "on" : "off",
    mute: i18n.t(current.mic ? "mobile.phoneCall.mute" : "mobile.phoneCall.unmute"),
    camera: current.camera,
  };
  if (JSON.stringify(next) === posted) return;
  posted = JSON.stringify(next);
  startCallService(next);
}

/**
 * What a surface that knows the call says of it: where it is, in words (empty: it doesn't know, and what was said
 * before stays), where its clock counts from (0: no clock yet), and the id of whom a direct one is with.
 */
export function noteOngoing(name: string, since: number, face = "") {
  if (!current || current.status === "ended") return;
  ringing = since === 0;
  const said = name ? { name, face: pushFace(face) ?? current.face } : {};
  set({ ...said, startedAt: Math.max(current.startedAt, since) });
}

const away = () => AppState.currentState !== "active";

async function endNotice(reason: CallEnd) {
  // Ended by itself while the app is away: the person learns it from a notification, not from a silent phone.
  if ((reason !== "idle" && reason !== "lost") || !away()) return;
  await Notifications.scheduleNotificationAsync({
    content: {
      title: i18n.t("mobile.phoneCall.endedTitle"),
      body: i18n.t(reason === "lost" ? "call.drop.lost" : "mobile.phoneCall.endedIdle"),
    },
    trigger: null,
  }).catch(() => undefined);
}

/**
 * A page of the call in front of the person: "Still here?" and Stay are on it. `overLock`: over the lock screen, where
 * the app itself counts as away; it holds this only for as long as that page is on screen.
 */
const inFront = createHolder<{ callId: string; overLock: boolean }>();
export const holdCallInFront = (callId: string, { overLock = false } = {}) => inFront.hold({ callId, overLock });
export const isCallInFront = (callId: string) => inFront.get()?.callId === callId;

/** "Still here?" as a notification, named anew each time: a tap on one is taken once, and the next is another. */
let asking = "";

/** Asks with a sound where the call's own page isn't in front of anyone. A tap is being here, and opens the call. */
async function askStillHere(call: CallSession) {
  if (isCallInFront(call.callId) && (!away() || inFront.get()?.overLock)) return;
  asking = `call-still-here-${Date.now()}`;
  await Notifications.scheduleNotificationAsync({
    identifier: asking,
    content: {
      title: i18n.t("mobile.phoneCall.stillHereTitle"),
      body: i18n.t("mobile.phoneCall.stillHereText"),
      sound: true,
      data: {
        kind: STILL_HERE_KIND,
        server: serverOf(call.place),
        user: placeAccounts()[call.place]?.id,
        orgId: call.orgId,
        callId: call.callId,
      },
    },
    trigger: { channelId: "default" },
  }).catch(() => undefined);
}

/** A call that couldn't reconnect waits this long for Try again before it ends by itself, if the app is behind then. */
const LOST_LEAVE_MS = 60_000;

function tick() {
  if (!current || current.status === "ended") return;
  const { status, droppedAt } = current;
  const down = droppedAt === null ? 0 : Date.now() - droppedAt;
  // The media tries for ever, its microphone open: past the limit it lets go, and the person is asked.
  if (status === "reconnecting" && !rejoiner && down >= RECONNECT_LIMIT_MS) return rejoin(droppedAt ?? Date.now());
  const behind = AppState.currentState === "background";
  if (status === "lost" && down >= RECONNECT_LIMIT_MS + LOST_LEAVE_MS && behind) return void leaveCall("lost");
  if (peopleIn(current.members) === 1 && agentsBusy(current.members)) markActive();
  const phase = idlePhase(peopleIn(current.members), current.lastActiveAt, Date.now());
  if (phase === "leave") void leaveCall("idle");
  else if (phase !== current.idle) {
    set({ idle: phase });
    if (phase === "prompt") void askStillHere(current);
  }
}

function openRealtime(place: string, orgId: string) {
  const connection = new RealtimeConnection({
    url: realtimeUrl(serverOf(place), orgId),
    createSocket: createSocketFactory(() => lastCookie(place)),
    browserFrameSockets: false,
  });
  void readCookie(place).then(() => {
    if (realtime === connection) connection.start();
  });
  return connection;
}

/**
 * Joins the call: the microphone asked first (refused, the call goes on listen-only), the audio session taken from the
 * voice messages, the room connected, and on Android the call's ongoing notification, which keeps the microphone open
 * with the app in the background.
 */
export async function joinCall(input: {
  /** The server and account it is joined as (`placeKey`): its live connection goes there, as `calls` do. */
  place: string;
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
  /** How it was joined, where the caller knows better than `kind` and this phone's rings: a direct call come back to. */
  from?: CallFrom;
  /** The microphone is allowed already: with the app itself not on screen Android never answers whether it is. */
  micAllowed?: boolean;
}) {
  const joined = () => current?.callId === input.callId && current.status !== "ended";
  if (joined()) return;
  if (current)
    do {
      void leaveCall("left");
      await callLeft();
      // Another join waited here too, and its call is on now: the same one, or one to leave as well.
      if (joined()) return;
    } while (inCallNow());
  realtime = openRealtime(input.place, input.orgId);
  api = input.calls;
  lastPosted = null;
  connecting = null;
  ringing = false;
  posted = "";
  const now = Date.now();
  const from = input.from ?? (input.kind === "dm" ? "direct" : isRingDrawn(input.callId) ? "ring" : "channel");
  const speaker = startsOnSpeaker({ from, tablet: !phoneHasEar() });
  current = {
    place: input.place,
    orgId: input.orgId,
    name: "",
    face: "",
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
    speaker,
    onHold: false,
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
  noteSound();
  for (const l of listeners) l();
  releaseMySeat(input.channelId);
  const callId = input.callId;
  otherCallWatch = watchOtherCall((on) => void hold(on));
  removedWatch = realtime.onUserEvent((event) => {
    if (callRemovedIn(event, callId)) void leaveCall("removed");
  });
  // Left (or another call joined) while this one waited: it must not take the room or the audio session back.
  const stale = () => current?.callId !== callId || current.status === "ended";
  const mic = input.micAllowed
    ? { granted: true }
    : await requestRecordingPermissionsAsync().catch(() => ({ granted: false }));
  if (stale()) return;
  if (!mic.granted) set({ micBlocked: true, mic: false });
  callAudio(stopPlayback);
  // Before it connects: Android refuses a microphone service started from the background, and the person may lock the
  // phone meanwhile.
  ongoing = true;
  showOngoing();
  try {
    const joined = await connectMedia(input.join, { speaker });
    if (stale()) {
      await joined.disconnect(true).catch(() => undefined);
      return;
    }
    room = joined;
    watched.set(joined);
    hearAll();
    mediaDown = false;
    watchOffline();
    idleTimer = setInterval(tick, 5_000);
  } catch (error) {
    if (stale()) return;
    if (deviceFailure(error)) reportError(error, { where: "call.join" });
    await leaveCall("failed");
  }
}

/**
 * The room for a join, its events moving the call until another room takes over, with my microphone as it is now. `how`:
 * where the call starts to sound, or that it comes back and sounds where it did.
 */
async function connectMedia(join: CallJoin, how: { speaker: boolean } | { again: true }): Promise<RoomControl> {
  const gen = ++generation;
  const live = () => gen === generation && current !== null && current.status !== "ended";
  const handlers: RoomHandlers = {
    onMembers: (members) => {
      if (!live() || !current) return;
      const mine = members.find((m) => m.identity === current?.me);
      set({ members, mySpeech: mySpeechAfter(current.mySpeech, Boolean(mine?.speaking), Date.now()) });
      // Someone who left and came back (or just came, while deafened) is a new participant, at full volume.
      for (const m of members)
        if (m.identity !== current.me && volumeOf(m.identity, current) === 0) room?.setVolume(m.identity, 0);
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
  if (!call || !calls) throw new Error("no call to connect");
  const muted = !micOpen(call);
  const { connectSfuRoom } = require("./room-sfu") as typeof import("./room-sfu");
  const abort = new AbortController();
  let connected = false;
  const attempt = { stop: () => abort.abort(), done: Promise.resolve() as Promise<unknown>, seated: false };
  const opened = connectSfuRoom(
    {
      join,
      callId: call.callId,
      channelId: call.channelId,
      guest: call.guest,
      me: call.me,
      mic: !call.micBlocked,
      muted,
      ...how,
      media: async (req) => {
        const asked = calls.media(call.orgId, call.callId, req);
        // The first open is under the connecting's own limit, which closes one answered after it.
        const first = req.op === "open" && !connected;
        const answer = await (first ? asked : answerWithin(asked, JOIN_LIMIT_MS));
        if (answer.op === "open") attempt.seated = true;
        return answer;
      },
      refresh: () => answerWithin(calls.token(call.orgId, call.callId), JOIN_LIMIT_MS),
      realtime,
      signal: abort.signal,
    },
    handlers,
  );
  attempt.done = opened.catch(() => undefined);
  connecting = attempt;
  const joined = await opened;
  connected = true;
  // Turned on or off while it connected.
  if (live() && current && micOpen(current) === muted) await joined.setMic(micOpen(current)).catch(() => undefined);
  return joined;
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
    if (!offline) realtime?.checkAlive();
    showDrop();
  });
}

function onRoomStatus(status: "connected" | "reconnecting" | "lost" | "gone" | "ended" | "away") {
  const now = current;
  if (!now) return;
  if (status === "reconnecting" || status === "connected") {
    mediaDown = status === "reconnecting";
    // The room's first word: the call is on.
    if (status === "connected" && now.status === "connecting")
      set({ status: "connected", droppedAt: null, startedAt: Date.now() });
    else showDrop();
  } else if (status === "ended") {
    void leaveCall("ended");
  } else if (status === "lost") {
    rejoin(now.droppedAt ?? Date.now());
  } else if (status === "away") {
    // Past the limit already: it gives up at once, and the person is asked.
    rejoin(Date.now() - RECONNECT_LIMIT_MS);
  } else if (api) {
    // Core deletes the room when the call ends: asked first, a normal end never shows as a drop. A room gone while the
    // call is live (the media server restarted) is rejoined.
    const since = now.droppedAt ?? Date.now();
    const same = () => current?.callId === now.callId && current.status !== "ended";
    answerWithin(api.get(now.orgId, now.callId), JOIN_LIMIT_MS).then(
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
  // With a microphone nobody hears, the audio session may be what fails: it starts anew too.
  void old?.disconnect(!was.micTrouble).catch(() => undefined);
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
      const join = await answerWithin(calls.token(was.orgId, was.callId), JOIN_LIMIT_MS);
      if (!same() || !current) return;
      const joined = await connectMedia(join, { again: true });
      if (!same() || !current) {
        await joined.disconnect(true).catch(() => undefined);
        return;
      }
      room = joined;
      watched.set(joined);
      hearAll();
      await joined.setFacing(current.facing).catch(() => undefined);
      if (current.camera) await joined.setCamera(true).catch(() => set({ camera: false }));
      // Turned on, or something opened, while no session was there to move.
      if (current.camera || fullSize > 0) await leaveEar().catch(() => undefined);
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
      // No try is left to take it over: the phone, and the person's music, get it back until Try again.
      void stopCallAudioSession().catch(() => undefined);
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
  const why = await answerWithin(calls.get(was.orgId, was.callId), JOIN_LIMIT_MS).then(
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

/** Signing out of `place`: its call goes first, while the server still takes the word of it. */
export async function leaveCallOf(place: string) {
  if (current?.place !== place) return;
  void leaveCall("left");
  await callLeft();
}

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
  otherCallWatch?.();
  otherCallWatch = undefined;
  // Before it ends here, so nothing on screen reads the seat it had as another device's. Moved, it is one.
  const { orgId, callId, channelId } = was;
  const meId = parseCallIdentity(was.me)?.id ?? "";
  const seat =
    reason === "moved" ? undefined : holdMySeat({ orgId, callId, channelId, meId, ended: reason === "ended" });
  if (!endTellsServer(reason)) seat?.();
  set({ status: "ended", end: reason, idle: "awake", droppedAt: null });
  const r = room;
  const calls = api;
  const attempt = connecting;
  const live = realtime;
  room = null;
  realtime = null;
  watched.set(null);
  attempt?.stop();
  await attempt?.done;
  await r?.disconnect().catch(() => undefined);
  // A call that ends between two tries has no room to stop it.
  await stopCallAudioSession().catch(() => undefined);
  live?.stop();
  ongoing = false;
  stopCallService();
  await endCallAudio();
  // Before the server is told: with no network, that may never be answered.
  await endNotice(reason);
  if (!calls || !seat || !endTellsServer(reason)) return seat?.();
  await giveUpMySeat(seat, async (ago) => {
    // Left before this phone had its seat, or after it couldn't reconnect, it may be my other device's: a leave would
    // take the call from that one.
    const seatElsewhere =
      (was.status === "lost" || (was.status === "connecting" && !attempt?.seated)) &&
      (await calls.get(orgId, callId).then(
        (call) => seatHeld(call, was.me),
        () => false,
      ));
    if (!seatElsewhere) await calls.leave(orgId, callId, ago);
  });
}

onCallHangUp((callId) => {
  if (current?.callId === callId) void leaveCall("left");
});
onCallMute((callId) => {
  if (current?.callId === callId) void setMic(!current.mic);
});
watchSound(() => {
  const speaker = soundNow().now === "speaker";
  if (inCallNow() && current?.speaker !== speaker) set({ speaker });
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
  // With no room yet, or none for now, it applies as the call connects.
  if (!current || current.micBlocked || current.status === "ended") return;
  sounds(on ? "unmute" : "mute");
  // Talking again while deafened: the call's voices come back too.
  if (on && current.deafened) {
    set({ deafened: false });
    hearAll();
  }
  if (!room) return set({ mic: on });
  set({ mic: on });
  markActive();
  await room.setMic(micOpen(current)).catch(() => set({ mic: !on }));
}

/** The phone took another call, or is back from it: this one goes quiet both ways, then is as it was. */
async function hold(on: boolean) {
  if (!current || current.status === "ended" || current.onHold === on) return;
  set({ onHold: on });
  hearAll();
  if (!on) markActive();
  await room?.setMic(micOpen(current)).catch(() => undefined);
}

export async function setCamera(on: boolean) {
  if (!current || (!room && !dropped())) return;
  if (on) {
    const access = await Camera.requestCameraPermissionsAsync().catch(() => ({ granted: false }));
    if (!access.granted) return false;
  }
  set({ camera: on });
  if (on) void leaveEar().catch(() => undefined);
  markActive();
  if (!room) return true;
  await room.setCamera(on).catch(() => set({ camera: !on }));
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
  markActive();
  await routeToSpeaker(on).catch(() => undefined);
}

/** Something of this call opened full size (a screen, an agent's computer, slides). The function returned closes it. */
export function holdFullSize(): () => void {
  fullSize++;
  noteSound();
  if (inCallNow()) void leaveEar().catch(() => undefined);
  let open = true;
  return () => {
    if (!open) return;
    open = false;
    fullSize--;
    noteSound();
  };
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

/** Each voice at its volume: none while deafened or on hold, those turned down here silent. */
function hearAll() {
  const s = current;
  if (!s) return;
  for (const m of s.members) if (m.identity !== s.me) room?.setVolume(m.identity, volumeOf(m.identity, s));
}

/** Silences every voice in the call on this phone and the microphone with them; back on, the microphone is as it was. */
export async function setDeafened(on: boolean) {
  if (!current || current.deafened === on) return;
  sounds(on ? "mute" : "unmute");
  if (on) micBeforeDeafen = current.mic;
  set({ deafened: on });
  hearAll();
  markActive();
  const mic = !on && micBeforeDeafen && !current.micBlocked;
  if (mic === current.mic) return;
  set({ mic });
  await room?.setMic(micOpen(current)).catch(() => set({ mic: !mic }));
}

/** Turns someone down on this phone only ("Mute for me"), or back up. */
export function silence(identity: string, on: boolean) {
  if (!current) return;
  set({
    silenced: on ? [...new Set([...current.silenced, identity])] : current.silenced.filter((x) => x !== identity),
  });
  room?.setVolume(identity, volumeOf(identity, current));
}

/** A person's camera (or this phone's own), or the screen they share, to draw. */
export const videoOf = (identity: string, name: VideoName) => room?.videoOf(identity, name) ?? null;

/** A view shows this person's camera at `width`, or their screen; the returned function says it stopped. */
export const watchVideo = (identity: string, width: number, name: VideoName) => watched.add({ identity, width, name });
