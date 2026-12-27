import {
  ApiError,
  applyCallEvent,
  type CallJoin,
  type CallView,
  callEndedIn,
  callKeys,
  callRemovedIn,
  followMySeat,
  giveUpMySeat,
  holdMySeat,
  releaseMySeat,
  useApi,
  useCallsAvailable,
  useChannelCall,
} from "@agenteschat/client";
import {
  type CallAudio,
  heardVolume,
  micLive,
  type NoiseSuppression,
  withDeafenPressed,
  withMicPressed,
} from "@agenteschat/client/lib/call-audio";
import type { CallBackground } from "@agenteschat/client/lib/call-backgrounds";
import { applyFaceEvent, FACE_IDLE, withoutWaitsBefore } from "@agenteschat/client/lib/call-faces";
import {
  agentKeepsCallAwake,
  CALL_ACTIVITY_EVERY_MS,
  type CallIdleState,
  callIdleActivity,
  callIdleNextCheck,
  callIdlePeople,
  callIdleStage,
  callIdleStart,
} from "@agenteschat/client/lib/call-idle";
import {
  dropShown,
  RECONNECT_LIMIT_MS,
  type Rejoiner,
  rejoinIsOver,
  startReconnectSounds,
  startRejoin,
} from "@agenteschat/client/lib/call-reconnect";
import type { HeardRing } from "@agenteschat/client/lib/call-rings";
import { HAND_SPEECH_MS, handComesDown, seatHeld, takenOut } from "@agenteschat/client/lib/call-room";
import { callMediaReporter } from "@agenteschat/client/lib/call-roster";
import { callSeats, whoDidNotPickUp } from "@agenteschat/client/lib/call-seat";
import {
  callSoundsBetween,
  RING_BACK_FIRST_MS,
  RING_EVERY_MS,
  RING_GIVE_UP_MS,
} from "@agenteschat/client/lib/call-sounds";
import {
  CALL_IDLE_SNAPSHOT,
  type CallProblem,
  type CallSnapshot,
  type CallStore,
  createCallStore,
  peopleIn,
  receiveCaption,
  roomIdentities,
  useCallSnapshot,
  withMembers,
} from "@agenteschat/client/lib/call-store";
import { errorText } from "@agenteschat/client/lib/errors";
import { playSound } from "@agenteschat/client/lib/sounds";
import { stopVoicePlayback } from "@agenteschat/ui";
import { useQueryClient } from "@tanstack/react-query";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useNoticesElsewhere } from "@/hooks/useNoticesElsewhere";
import { holdReload } from "@/lib/app-version";
import { useToast } from "@/lib/toast";
import { type CallEvents, useRealtimeConnection } from "@/realtime/context";
import {
  type CallMedia,
  CallMediaContext,
  CallMediaError,
  type CallMediaStatus,
  createVideoViews,
  type EarlyMic,
  openMicEarly,
  saveAudio,
  saveBackground,
  saveCamera,
  savedAudio,
  type VideoSource,
  webrtcMissing,
} from "./media";
import { useRecordingSignals } from "./recording";
import { tellRing, useRingWindow } from "./ring-window";
import { useRings } from "./ringing";
import "./calls.css";

export interface CallsValue {
  store: CallStore;
  /** The call's events where they don't come over the app's own connection (the recording view). */
  events?: CallEvents;
  /** Calls show in this workspace (the server says so; rechecked every minute). */
  available: boolean;
  /** Starts the conversation's call, or joins the one going on there; `guestId`: rings them into it too (Call again). */
  start(channelId: string, guestId?: string): Promise<void>;
  leave(reason?: "left" | "idle"): void;
  /** In a call or out of one: out of one, it is what the next call starts with. */
  toggleMic(): void;
  /** Silences every voice in the call on this device, the microphone with them; kept for the next calls too. */
  toggleDeafen(): void;
  /** The microphone or the speaker this device uses for calls (null: the system's), now and for the next calls. */
  setDevice(kind: "audioinput" | "audiooutput", deviceId: string | null): void;
  /** How much noise this device's microphone takes out, now and for the next calls. */
  setNoise(noise: NoiseSuppression): void;
  /** The call's round trip now (ms), or null outside a call or before one is measured. */
  rtt(): Promise<number | null>;
  toggleCamera(): void;
  toggleScreen(): void;
  toggleCaptions(): void;
  /** Raises or lowers my hand for everyone in the call. */
  toggleHand(): void;
  /** Turns someone down on this device only ("Mute for me"), or back up. */
  silence(identity: string, on: boolean): void;
  /** Kept on this device for the next calls; refused (thrown) where the browser can't cut a person out. */
  setBackground(background: CallBackground): Promise<void>;
  /** "Stay" on Still here?, or any tap in the call: it isn't idle. */
  stay(): void;
  retryMic(): void;
  /** The microphone's warning put away: it comes back only if the microphone is heard and lost again, or changes. */
  dismissMicTrouble(): void;
  /** Try again after Couldn't reconnect: another round of rejoins, as long as the first. */
  reconnect(): void;
  clearEnded(): void;
  /** A call ringing me now, if any, in whichever workspace of mine. */
  ringing: HeardRing | null;
  /** Stops it on this device alone: it goes on ringing on my others, and whoever calls hears nothing of it. */
  silenceRing(): void;
  decline(): void;
  /** Joins the call that rings; `open` shows its page, in its own workspace, once its conversation is known. */
  answer(open: (orgId: string, channelId: string) => void): Promise<void>;
  /** A ring by its notification: shown again, or why it is over. False when the server couldn't say. */
  openRing(ringId: string): Promise<boolean>;
  /** Turns an agent's camera on or off for everyone in the call. */
  setAgentCamera(agentId: string, on: boolean): void;
  /** Shows a participant's camera or screen (from the room), or nothing yet. */
  attachVideo(identity: string, source: VideoSource, el: HTMLVideoElement): () => void;
  /** My camera in `el` for me alone while it is off (nothing is sent); returns the stop. */
  previewCamera(el: HTMLVideoElement): Promise<() => void>;
  /** The camera this device uses in calls, kept for the next ones. */
  setCameraDevice(deviceId: string): Promise<void>;
  level(identity: string): { current: number };
  /** Conversations on screen now that show their call (the small window shows only away from them): `useCallShown`. */
  shown: ShownCalls;
  /** A conversation's call is on screen until the returned cleanup. */
  markShown(channelId: string): () => void;
}

/**
 * The conversations on screen that show their call, a store of its own and not state in the context's value: one comes
 * into view or leaves with every switch between conversations, and a new value there would have every reader of the
 * calls drawn again, the whole workspace's tree walked to find them.
 */
interface ShownCalls {
  has(channelId: string): boolean;
  subscribe(listener: () => void): () => void;
}

function createShownCalls(): ShownCalls & { mark(channelId: string): () => void } {
  let list: string[] = [];
  const listeners = new Set<() => void>();
  const changed = (next: string[]) => {
    list = next;
    for (const listener of listeners) listener();
  };
  return {
    has: (channelId) => list.includes(channelId),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    mark: (channelId) => {
      changed([...list, channelId]);
      return () => {
        const i = list.indexOf(channelId);
        if (i >= 0) changed([...list.slice(0, i), ...list.slice(i + 1)]);
      };
    },
  };
}

/** The calls of this tab: `CallProvider`'s, or the recording view's own stand-in. */
export const CallsContext = createContext<CallsValue | null>(null);

/** The calls of this tab, or null outside a workspace (and in tests that mount a page alone). */
export const useCalls = () => useContext(CallsContext);

const IDLE_STORE = createCallStore();

/** A slice of this tab's call (the idle snapshot outside a workspace). */
export function useCallState<T>(select: (s: CallSnapshot) => T): T {
  return useCallSnapshot(useCalls()?.store ?? IDLE_STORE, select);
}

/** Whether this tab is in a call: the voice-note recorder steps aside meanwhile (one owner of the mic). */
export const useInCall = () => useCallState((s) => s.callId !== null);

const NONE_SHOWN: ShownCalls = { has: () => false, subscribe: () => () => {} };

/** Whether a conversation on screen shows the call of `channelId` now (`markShown`). */
export function useCallShown(channelId: string | null): boolean {
  const shown = useCalls()?.shown ?? NONE_SHOWN;
  return useSyncExternalStore(shown.subscribe, () => channelId !== null && shown.has(channelId));
}

const problemOf = (error: unknown): CallProblem =>
  error instanceof CallMediaError && error.problem !== "device"
    ? error.problem
    : error instanceof ApiError && error.code === "call.unavailable"
      ? "unavailable"
      : error instanceof ApiError && error.code === "call.service_down"
        ? "service"
        : "connect";

/** The server's word that a call is over, or that nothing of it is mine to see any more. */
const isCallOver = (error: unknown) =>
  error instanceof ApiError && (error.code === "call.ended" || error.code === "call.not_found");

const ZERO = { current: 0 };
/** Between calls: the idle call, with the microphone and the sound as this device keeps them. */
const idleSnapshot = (audio: CallAudio): CallSnapshot => ({ ...CALL_IDLE_SNAPSHOT, audio, micOn: micLive(audio) });
const tabId = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : String(Math.random());

/**
 * One call at a time for the whole tab (ADR 0297): the room, my mic, camera and screen, the roster, faces, captions,
 * idle auto-end, and calls ringing me. Screens read `store` and call the actions; the media code loads only when a
 * call starts (`connect`, which tests and stories replace).
 */
export function CallProvider({ orgId, children }: { orgId: string; children: ReactNode }) {
  const connect = useContext(CallMediaContext);
  const api = useApi();
  const { t } = useTranslation();
  const toast = useToast();
  const qc = useQueryClient();
  const connection = useRealtimeConnection();
  const available = useCallsAvailable(orgId);
  const store = useMemo(() => createCallStore(idleSnapshot(savedAudio())), []);
  const media = useRef<CallMedia | null>(null);
  const videos = useMemo(createVideoViews, []);
  /** Our own rejoin while it runs (`call-reconnect.ts`). */
  const rejoiner = useRef<Rejoiner | null>(null);
  /** Each room this tab connects gets the next number: a room let go of can't move the call any more. */
  const generation = useRef(0);
  /** Aborts the media of the room this tab is in, or still connecting to, once it lets go of it. */
  const dial = useRef<AbortController | null>(null);
  /** Each join gets the next number: one left (or replaced) while it was still connecting stops there. */
  const joins = useRef(0);
  /** Joining a call my other device is in: until this one connects, leaving here must not take the seat from it. */
  const seatElsewhere = useRef(false);
  const onMediaStatus = useRef<(status: CallMediaStatus) => void>(() => {});
  /** The media's own last word was Reconnecting: the browser back online doesn't end the drop by itself. */
  const mediaDown = useRef(false);
  /** The browser said it went offline: the call shows Reconnecting, whatever the media says, until it's back. */
  const offline = useRef(false);
  /** Reconnecting or connected, from the network and the media's own last word (`dropShown`). */
  const showDrop = useRef(() => {});
  /** The call's media listens to my user events through here, whatever socket carries them now. */
  const callEvents = useMemo(() => new Set<(event: { type: string }) => void>(), []);
  /** The microphone's toggle, for the muted-speech toast's Unmute (made before the toggle is). */
  const pressMic = useRef(() => {});
  const idle = useRef<CallIdleState>(callIdleStart(Date.now()));
  const lastPosted = useRef(0);
  const clientId = useMemo(tabId, []);
  const meId = useOrg().me.user.id;
  const me = `u:${meId}`;
  const {
    ringing,
    others: othersRing,
    end: endRing,
    open: openRing,
  } = useRings(
    orgId,
    useCallback(() => store.get().callId, [store]),
  );
  useRingWindow(ringing?.since ?? null);
  useNoticesElsewhere(orgId);
  const shown = useMemo(createShownCalls, []);
  const markShown = shown.mark;

  const postActivity = useCallback(
    (force = false) => {
      const { callId, orgId: callOrg } = store.get();
      const now = Date.now();
      if (!callId || (!force && now - lastPosted.current < CALL_ACTIVITY_EVERY_MS)) return;
      lastPosted.current = now;
      void api.calls.activity(callOrg ?? orgId, callId).catch(() => {});
    },
    [api, orgId, store],
  );

  /** Lets go of the last room's media, and of a microphone opened for it; what aborts the next one's. */
  const newDial = useCallback(() => {
    dial.current?.abort();
    dial.current = new AbortController();
    return dial.current.signal;
  }, []);

  /** The room for this call's join, its events feeding the store until another room takes over. */
  const connectMedia = useCallback(
    (join: CallJoin, callId: string, signal: AbortSignal, mic?: EarlyMic) => {
      const gen = ++generation.current;
      const current = () => gen === generation.current;
      const callOrg = store.get().orgId ?? orgId;
      return connect(join, {
        callId,
        identity: me,
        signal,
        ...(mic ? { mic } : {}),
        media: (request) => api.calls.media(callOrg, callId, request),
        refresh: () => api.calls.token(callOrg, callId),
        events: (listener) => {
          callEvents.add(listener);
          return () => void callEvents.delete(listener);
        },
        on: {
          members: (members) => {
            if (!current()) return;
            store.set((s) => withMembers(s, members, me, Date.now()));
            // Someone who left and came back (or just came, while deafened) is a new participant, at full volume.
            const { silenced, audio } = store.get();
            for (const m of members)
              if (m.identity !== me && heardVolume(m.identity, { deafened: audio.deafened, silenced }) === 0)
                media.current?.setVolume(m.identity, 0);
          },
          face: (identity, event) => {
            if (!current()) return;
            store.set((s) => ({
              faces: { ...s.faces, [identity]: applyFaceEvent(s.faces[identity] ?? FACE_IDLE, event, Date.now()) },
            }));
          },
          caption: (caption) => {
            if (!current()) return;
            receiveCaption(caption, (next) => store.set((s) => ({ captions: next(s.captions) })));
          },
          // While a rejoin runs, a room that failed to connect is that try's failure, not a new drop. Being let go
          // (taken out, or for my newer device) is never one.
          status: (status) => {
            if (current() && (!rejoiner.current || status === "removed" || status === "moved"))
              onMediaStatus.current(status);
          },
          speaking: () => {
            idle.current = callIdleActivity(idle.current, Date.now());
            if (store.get().idle !== "active") store.set({ idle: "active" });
            postActivity();
          },
          micOff: () => {
            if (current()) store.set({ micOn: false });
          },
          // The call's own buttons follow: a share stopped from the browser's bar no longer reads as sharing.
          videoEnded: (source) => {
            if (current()) store.set(source === "camera" ? { cameraOn: false } : { screenOn: false });
          },
          backgroundFailed: () => toast.show(t("call.background.failed"), "error"),
          mutedSpeech: () => {
            if (!current() || store.get().micOn) return;
            toast.show(
              t("call.voice.mutedSpeech"),
              "info",
              { label: t("call.voice.unmute"), run: () => pressMic.current() },
              undefined,
              "micOff",
            );
          },
          micTrouble: (micTrouble) => {
            if (current()) store.set({ micTrouble });
          },
          noiseFellBack: () => {
            if (!current()) return;
            // Kept as standard, so the setting shows what the call uses and the next call doesn't try again.
            const audio = { ...store.get().audio, noise: "standard" as const };
            saveAudio(audio);
            store.set({ audio });
            toast.show(t("call.voice.noiseFailed"), "error");
          },
          link: ({ poor, cameraStuck }) => {
            if (current()) store.set({ poorLink: poor, cameraStuck });
          },
        },
      });
    },
    [api, callEvents, connect, me, orgId, postActivity, store, t, toast],
  );

  const finish = useCallback(
    (ended: CallSnapshot["ended"], call?: CallView) => {
      rejoiner.current?.stop();
      rejoiner.current = null;
      generation.current++;
      joins.current++;
      dial.current?.abort();
      media.current?.disconnect();
      media.current = null;
      videos.set(null);
      const { channelId, audio, callId, orgId: callOrg, guest } = store.get();
      // As it ended, or as this device last had it: the media may say it ended before the server does.
      const last =
        call ?? qc.getQueryData<CallView[]>(callKeys.live(callOrg ?? orgId))?.find((c) => c.id === callId) ?? null;
      const noAnswer = ended === "ended" ? whoDidNotPickUp(last, meId) : null;
      // Out of it on the server already: a list still on its way that seats me is from before.
      if (callId && channelId && (ended === "ended" || ended === "removed"))
        holdMySeat({ orgId: callOrg ?? orgId, channelId, callId, meId, ended: ended === "ended" })();
      store.set({ ...idleSnapshot(audio), ...(ended ? { channelId, guest } : {}), ended, noAnswer });
      void qc.invalidateQueries({ queryKey: callKeys.live(callOrg ?? orgId) });
    },
    [meId, orgId, qc, store, videos],
  );

  /** Gives my seat up on the server (`first`: unless that says it is my other device's), off every list from now on. */
  const giveUpSeat = useCallback(
    (at: { orgId: string; channelId: string; callId: string }, first?: () => Promise<boolean>) => {
      void giveUpMySeat(holdMySeat({ ...at, meId }), async (ago) => {
        if (!(await first?.())) await api.calls.leave(at.orgId, at.callId, ago);
      });
    },
    [api, meId],
  );

  const leave = useCallback(
    (reason: "left" | "idle" = "left") => {
      // The call's own workspace: the person may have switched to another one since it started.
      const { callId, channelId, orgId: callOrg, status } = store.get();
      if (callId && channelId && !seatElsewhere.current) {
        // Past Couldn't reconnect this device has no seat left: one still held is my other device's, and stays with it.
        const elsewhere = () =>
          api.calls.get(callOrg ?? orgId, callId).then(
            (call) => seatHeld(call, me),
            () => false,
          );
        giveUpSeat({ orgId: callOrg ?? orgId, channelId, callId }, status === "lost" ? elsewhere : undefined);
      }
      finish(reason);
    },
    [api, finish, giveUpSeat, me, orgId, store],
  );

  const start = useCallback(
    async (channelId: string, guestId?: string, rung?: Pick<HeardRing, "orgId" | "callId">) => {
      // A call that rang me is where it rang from, whichever workspace is on screen.
      const callOrg = rung?.orgId ?? orgId;
      const now = store.get();
      if (now.channelId === channelId && (now.callId || now.status === "connecting")) return;
      if (now.callId) leave();
      const mine = ++joins.current;
      const current = () => mine === joins.current;
      seatElsewhere.current = false;
      stopVoicePlayback();
      // Known before the server answers where it is listed: a call that ended meanwhile still never opens its conversation.
      const listed = qc.getQueryData<CallView[]>(callKeys.live(callOrg))?.find((c) => c.channelId === channelId);
      const guest = listed?.guest === true;
      store.set({ ...idleSnapshot(now.audio), orgId: callOrg, channelId, guest, status: "connecting" });
      const signal = newDial();
      const early = webrtcMissing() ? undefined : openMicEarly(signal);
      try {
        // A call that rang me is joined by its own id: once it is over, starting would call the caller back.
        const { call, join } = rung
          ? { join: await api.calls.token(callOrg, rung.callId), call: await api.calls.get(callOrg, rung.callId) }
          : await api.calls.start(orgId, channelId, clientId);
        const held = seatHeld(call, me);
        if (!current()) {
          // Left (or moved to another call) while this one was starting. Joined again meanwhile, the seat is that
          // join's.
          const s = store.get();
          const again = s.channelId === channelId && (s.callId !== null || s.status === "connecting");
          if (!held && !again) giveUpSeat({ orgId: callOrg, channelId, callId: call.id });
          return;
        }
        seatElsewhere.current = held;
        releaseMySeat(channelId);
        // Who it calls shows with the answer, before the list is read again.
        qc.setQueryData<CallView[]>(callKeys.live(callOrg), (list) => [
          ...(list ?? []).filter((c) => c.id !== call.id),
          call,
        ]);
        // Over before its answer came (its agent refused at once), no word of it is left to come: the list says so.
        void qc.invalidateQueries({ queryKey: callKeys.live(callOrg) });
        store.set({ callId: call.id, kind: call.kind, guest: call.guest === true, startedAt: call.startedAt });
        idle.current = callIdleStart(Date.now());
        if (guestId)
          void api.calls
            .invitePerson(callOrg, call.id, guestId)
            .catch((error) => toast.show(errorText(t, error), "error"));
        const handle = await connectMedia(join, call.id, signal, early);
        if (!current()) {
          handle.disconnect();
          return;
        }
        seatElsewhere.current = false;
        media.current = handle;
        videos.set(handle);
        mediaDown.current = false;
        store.set({ status: "connected" });
        void qc.invalidateQueries({ queryKey: callKeys.live(callOrg) });
        // As the person left it, in this call or before it (pressed while it connected too).
        const mic = store.get().micOn;
        await handle.setMic(mic).catch((error) => store.set({ micOn: false, problem: mic ? problemOf(error) : null }));
      } catch (error) {
        if (!current()) return;
        if (rung && isCallOver(error)) {
          // Wherever they are: a guest of that call has no conversation to say it in.
          toast.show(t("call.ended.ended"), "info");
          return finish(null);
        }
        dial.current?.abort();
        media.current?.disconnect();
        media.current = null;
        videos.set(null);
        // Started on the server but never connected here: leave it, or it rings and holds a seat for nobody. A seat my
        // other device holds stays with it.
        const started = store.get().callId;
        if (started && !seatElsewhere.current) giveUpSeat({ orgId: callOrg, channelId, callId: started });
        const problem = problemOf(error);
        // The server's no to this person: its reason, never their connection.
        const refused = problem === "connect" && error instanceof ApiError && error.status === 403;
        if (refused) toast.show(errorText(t, error), "error");
        store.set({ status: "idle", callId: null, problem: refused ? null : problem });
      }
    },
    [api, clientId, connectMedia, finish, giveUpSeat, leave, me, newDial, orgId, qc, store, t, toast, videos],
  );

  // A recording of the call started or stopped: the toast, the sound and the mark.
  useRecordingSignals(orgId, store);

  /**
   * Back into the same call after the room was lost: a fresh join from core and a new room, with the mic and camera
   * as they were and the captions kept, retried with a growing wait up to the limit (then Couldn't reconnect).
   */
  const rejoin = useCallback(
    (since: number) => {
      rejoiner.current?.stop();
      const { callId, orgId: callOrg } = store.get();
      if (!callId) return;
      const seat = joins.current;
      generation.current++;
      dial.current?.abort();
      media.current?.disconnect();
      media.current = null;
      videos.set(null);
      // A line's final may be lost with the old room: its bars go now, not after their wait.
      store.set((s) => ({
        status: "reconnecting",
        droppedAt: since,
        micTrouble: null,
        captions: withoutWaitsBefore(s.captions, Date.now()),
      }));
      rejoiner.current = startRejoin({
        since,
        attempt: async () => {
          const join = await api.calls.token(callOrg ?? orgId, callId);
          // Left meanwhile, or in a call again: this one would open a microphone for nobody, or close that call's.
          if (seat !== joins.current) return;
          const handle = await connectMedia(join, callId, newDial());
          if (store.get().callId !== callId) return handle.disconnect();
          media.current = handle;
          videos.set(handle);
          const was = store.get();
          // Off too: a new connection may start with the microphone open.
          await handle
            .setMic(was.micOn)
            .catch((error) => store.set({ micOn: false, problem: was.micOn ? problemOf(error) : null }));
          if (was.cameraOn) await handle.setCamera(true).catch(() => store.set({ cameraOn: false }));
          // A shared screen needs the person's own press again: browsers ask for it each time.
          if (was.screenOn) store.set({ screenOn: false });
        },
        onBack: () => {
          rejoiner.current = null;
          mediaDown.current = false;
          store.set({ status: "connected", droppedAt: null });
        },
        onOver: () => finish("ended"),
        onGiveUp: () => {
          rejoiner.current = null;
          store.set({ status: "lost" });
        },
      });
    },
    [api, connectMedia, finish, newDial, orgId, store, videos],
  );

  showDrop.current = () => {
    const next = dropShown(store.get().status, { offline: offline.current, mediaDown: mediaDown.current });
    if (next === "reconnecting") store.set({ status: "reconnecting", droppedAt: Date.now() });
    else if (next === "connected") store.set({ status: "connected", droppedAt: null });
  };

  onMediaStatus.current = (status) => {
    const now = store.get();
    if (status === "reconnecting" || status === "connected") {
      mediaDown.current = status === "reconnecting";
      showDrop.current();
    } else if (status === "ended" || status === "moved") {
      finish(status);
    } else if (status === "removed") {
      // The same drop when someone takes me out and when my newer device takes the seat: the call tells which.
      const callId = now.callId;
      if (!callId) return;
      const settle = (why: "removed" | "moved" | "ended") => store.get().callId === callId && finish(why);
      void api.calls.get(now.orgId ?? orgId, callId).then(
        (call) => settle(takenOut(call, me) ? "removed" : "moved"),
        // A guest taken out sees nothing of the call any more; its end comes as `ended`.
        () => settle(now.guest ? "removed" : "ended"),
      );
    } else if (status === "lost") {
      rejoin(now.droppedAt ?? Date.now());
    } else if (status === "away") {
      // Past the limit already: it gives up at once, and the person is asked.
      rejoin(Date.now() - RECONNECT_LIMIT_MS);
    } else if (now.callId) {
      // Core deletes the room when the call ends: asked first, a normal end never shows as a drop. A room gone while
      // the call is live (the media server restarted) is rejoined.
      const since = now.droppedAt ?? Date.now();
      const callId = now.callId;
      api.calls.get(now.orgId ?? orgId, callId).then(
        (call) => {
          if (store.get().callId !== callId) return;
          if (call.state === "live") rejoin(since);
          else finish("ended", call);
        },
        (error) => {
          if (store.get().callId !== callId) return;
          if (rejoinIsOver(error)) finish("ended");
          else rejoin(since);
        },
      );
    }
  };

  const callId = useCallSnapshot(store, (s) => s.callId);
  // The browser offline: Reconnecting at once, though the media may not have noticed yet. Back online: a rejoin
  // tries at once instead of waiting out its backoff, and a call whose media held on is back.
  useEffect(() => {
    if (!callId) return;
    offline.current = navigator.onLine === false;
    const goOffline = () => {
      offline.current = true;
      showDrop.current();
    };
    const goOnline = () => {
      offline.current = false;
      if (rejoiner.current) rejoiner.current.now();
      else showDrop.current();
    };
    window.addEventListener("offline", goOffline);
    window.addEventListener("online", goOnline);
    return () => {
      window.removeEventListener("offline", goOffline);
      window.removeEventListener("online", goOnline);
    };
  }, [callId]);

  // The media can go on retrying for ever, with the microphone open: past the limit the rejoin takes over and gives up.
  const droppedAt = useCallSnapshot(store, (s) => (s.status === "reconnecting" ? s.droppedAt : null));
  useEffect(() => {
    if (droppedAt === null) return;
    const left = droppedAt + RECONNECT_LIMIT_MS - Date.now();
    const timer = setTimeout(() => !rejoiner.current && rejoin(droppedAt), Math.max(0, left));
    return () => clearTimeout(timer);
  }, [droppedAt, rejoin]);

  // Holds the tab on its version while in a call: an update's reload would drop it.
  useEffect(() => (callId ? holdReload() : undefined), [callId]);
  // Signing out or leaving the workspace's pages ends the call here: never a microphone left on with no screen.
  const leaveRef = useRef(leave);
  leaveRef.current = leave;
  useEffect(
    () => () => {
      const now = store.get();
      if (now.callId || now.status === "connecting") leaveRef.current();
    },
    [store],
  );

  // After the one that leaves as this goes away: it hears that too.
  useEffect(() => followMySeat(qc, callKeys), [qc]);

  // My microphone, camera and screen go to the server too: the sidebar shows them to people outside the call.
  useEffect(() => {
    const reporter = callMediaReporter((id, m) => api.calls.marks(store.get().orgId ?? orgId, id, m));
    const sync = () => {
      const s = store.get();
      if (s.status === "connected" && s.callId)
        reporter.report(s.callId, { micOn: s.micOn, cameraOn: s.cameraOn, screenOn: s.screenOn });
      else if (s.status === "idle" || s.status === "ended") reporter.reset();
    };
    sync();
    return store.subscribe(sync);
  }, [api, orgId, store]);

  // Idle auto-end: alone and quiet, "Still here?" at 4 minutes, leaving at 5.
  const stage = useCallSnapshot(store, (s) => s.idle);
  const people = useCallSnapshot(store, peopleIn);
  useEffect(() => {
    if (!callId) return;
    idle.current = callIdlePeople(idle.current, people, Date.now());
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      const now = Date.now();
      if (people === 1 && store.get().members.some((m) => m.kind === "agent" && agentKeepsCallAwake(m))) {
        idle.current = callIdleActivity(idle.current, now);
        postActivity();
      }
      const next = callIdleStage(idle.current, now);
      if (next !== store.get().idle) store.set({ idle: next });
      if (next === "leave") return leave("idle");
      const wait = callIdleNextCheck(idle.current, now);
      timer = setTimeout(check, wait === null ? 15_000 : Math.max(250, Math.min(wait, 15_000)));
    };
    check();
    return () => clearTimeout(timer);
  }, [callId, leave, store, people, postActivity]);
  useEffect(() => {
    if (stage === "prompt") playSound("attention");
  }, [stage]);

  // The caller's ring, while a direct call is calling someone.
  const callOrg = useCallSnapshot(store, (s) => s.orgId) ?? orgId;
  const callPlace = useCallSnapshot(store, (s) => (s.callId ? s.channelId : null));
  // Only the device that placed it: a server from before doesn't say who did.
  const rings = useCallSnapshot(store, (s) => s.status === "connected" && s.kind === "dm");
  const room = useCallSnapshot(store, roomIdentities);
  const mine = useChannelCall(callOrg, callPlace);
  const ringingBack = useMemo(
    () => rings && room !== null && callSeats(mine, new Set(room.split(" ")), meId).tone,
    [rings, mine, room, meId],
  );
  // The call's sounds: in, out, and who came or went.
  useEffect(() => {
    let prev = store.get();
    let stopDropSounds: ((back: boolean) => void) | null = null;
    const unsubscribe = store.subscribe(() => {
      const next = store.get();
      // Deafened, the call's own sounds are silenced with its voices.
      if (!next.audio.deafened) for (const sound of callSoundsBetween(prev, next, me)) playSound(sound);
      if (next.status === "reconnecting" && prev.status !== "reconnecting")
        stopDropSounds = startReconnectSounds(playSound, { heard: prev.status === "lost" });
      else if (prev.status === "reconnecting" && next.status !== "reconnecting") {
        stopDropSounds?.(next.status === "connected");
        stopDropSounds = null;
      }
      prev = next;
    });
    return () => {
      unsubscribe();
      stopDropSounds?.(false);
    };
  }, [me, store]);
  useEffect(() => {
    if (!ringingBack) return;
    const ring = () => playSound("ringBack");
    // After the call's start, never over it.
    const first = setTimeout(ring, RING_BACK_FIRST_MS);
    const timer = setInterval(ring, RING_EVERY_MS);
    const giveUp = setTimeout(() => clearInterval(timer), RING_GIVE_UP_MS);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
      clearTimeout(giveUp);
    };
  }, [ringingBack]);

  // My raised hand comes down once I have the floor: speaking for a moment after raising it.
  const myHand = useCallSnapshot(store, (s) => s.members.find((m) => m.identity === me)?.hand ?? null);
  const mySpeechSince = useCallSnapshot(store, (s) => (s.mySpeech.speaking ? s.mySpeech.since : null));
  useEffect(() => {
    if (myHand === null || mySpeechSince === null || mySpeechSince < myHand) return;
    const timer = setTimeout(
      () => {
        if (handComesDown(myHand, mySpeechSince, Date.now())) void media.current?.setHand(false).catch(() => {});
      },
      Math.max(0, mySpeechSince + HAND_SPEECH_MS - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [myHand, mySpeechSince]);

  const stay = useCallback(() => {
    idle.current = callIdleActivity(idle.current, Date.now());
    store.set({ idle: "active" });
    postActivity(true);
  }, [postActivity, store]);

  // The call ended for everyone: said on its conversation's topic, which this device follows while it is in the call. A
  // guest may not follow it: theirs comes with their own events.
  const callChannel = useCallSnapshot(store, (s) => (s.callId && !s.guest ? s.channelId : null));
  useEffect(() => {
    if (!connection || !callId || !callChannel) return;
    return connection.subscribe(callChannel, (event) => {
      if (callEndedIn(event, callId) && store.get().callId === callId)
        finish("ended", (event as { call?: CallView }).call);
    });
  }, [callChannel, callId, connection, finish, store]);

  // My call's own events, and the workspace's id-free `calls.changed` for the sidebar's rosters.
  useEffect(() => {
    if (!connection) return;
    return connection.onUserEvent((event) => {
      for (const listener of callEvents) listener(event);
      applyCallEvent(qc, orgId, event);
      const mine = store.get().callId;
      if (mine && callEndedIn(event, mine)) finish("ended", (event as { call?: CallView }).call);
      else if (mine && callRemovedIn(event, mine)) finish("removed");
    });
  }, [callEvents, connection, finish, orgId, qc, store]);

  const toggle = useCallback(
    (key: "micOn" | "cameraOn" | "screenOn", run: (m: CallMedia, on: boolean) => Promise<void>) => {
      const m = media.current;
      const next = !store.get()[key];
      if (!m) {
        // Reconnecting: the rejoin turns the mic and camera back as the person last left them.
        const dropped = store.get().status === "reconnecting" || store.get().status === "lost";
        if (dropped && key !== "screenOn") store.set({ [key]: next });
        return;
      }
      store.set({ [key]: next });
      run(m, next).catch((error) => {
        const problem = problemOf(error);
        store.set({ [key]: false, problem: key === "micOn" && problem === "mic_blocked" ? problem : null });
      });
    },
    [store],
  );

  /** The microphone to `on` now, on the call's media if there is one (else the join or the rejoin turns it so). */
  const turnMic = useCallback(
    (on: boolean) => {
      store.set({ micOn: on });
      media.current?.setMic(on).catch((error) => {
        const problem = problemOf(error);
        store.set({ micOn: false, problem: problem === "mic_blocked" ? problem : null });
      });
    },
    [store],
  );

  /** A new choice of microphone and sound, kept for the next calls and applied to this one. */
  const setAudio = useCallback(
    (audio: CallAudio) => {
      const was = store.get();
      saveAudio(audio);
      store.set({ audio });
      if (audio.deafened !== was.audio.deafened) {
        playSound(audio.deafened ? "mute" : "unmute");
        for (const m of was.members)
          if (m.identity !== me)
            media.current?.setVolume(
              m.identity,
              heardVolume(m.identity, { deafened: audio.deafened, silenced: was.silenced }),
            );
      } else if (micLive(audio) !== was.micOn) playSound(was.micOn ? "mute" : "unmute");
      if (micLive(audio) !== was.micOn) turnMic(micLive(audio));
    },
    [me, store, turnMic],
  );

  pressMic.current = () => {
    const s = store.get();
    // Pressed while the microphone couldn't start (or an admin turned it off): it is wanted on again.
    setAudio(withMicPressed(s.audio.deafened || s.micOn === s.audio.mic ? s.audio : { ...s.audio, mic: s.micOn }));
  };

  const value = useMemo<CallsValue>(
    () => ({
      store,
      available,
      start,
      leave,
      toggleMic: () => pressMic.current(),
      toggleDeafen: () => setAudio(withDeafenPressed(store.get().audio)),
      setDevice: (kind, deviceId) => {
        const audio = store.get().audio;
        setAudio(kind === "audioinput" ? { ...audio, input: deviceId } : { ...audio, output: deviceId });
        media.current
          ?.setDevice?.(kind, deviceId)
          .catch((error) =>
            toast.show(
              t(
                error instanceof CallMediaError && error.problem === "device"
                  ? "call.voice.deviceFellBack"
                  : "call.voice.deviceFailed",
              ),
              "error",
            ),
          );
      },
      setNoise: (noise) => {
        setAudio({ ...store.get().audio, noise });
        media.current?.setNoise?.(noise).catch(() => toast.show(t("call.voice.deviceFailed"), "error"));
      },
      rtt: () => media.current?.rtt?.() ?? Promise.resolve(null),
      toggleCamera: () => toggle("cameraOn", (m, on) => m.setCamera(on)),
      toggleScreen: () => toggle("screenOn", (m, on) => m.setScreen(on)),
      toggleCaptions: () => store.set((s) => ({ captionsOn: !s.captionsOn })),
      toggleHand: () => {
        const up = store.get().members.find((m) => m.identity === me)?.hand != null;
        void media.current?.setHand(!up).catch(() => {});
      },
      silence: (identity, on) => {
        media.current?.setVolume(identity, on || store.get().audio.deafened ? 0 : 1);
        store.set((s) => ({
          silenced: on ? [...new Set([...s.silenced, identity])] : s.silenced.filter((x) => x !== identity),
        }));
      },
      setBackground: async (background) => {
        await media.current?.setBackground(background);
        saveBackground(background);
      },
      stay,
      retryMic: () => {
        store.set({ problem: null });
        const m = media.current;
        if (!m) return;
        m.setMic(true)
          .then(() => store.set({ micOn: true }))
          .catch((error) => store.set({ micOn: false, problem: problemOf(error) }));
      },
      dismissMicTrouble: () => store.set({ micTrouble: null }),
      reconnect: () => rejoin(Date.now()),
      clearEnded: () => store.set({ ended: null, problem: null, ...(store.get().callId ? {} : { channelId: null }) }),
      ringing,
      openRing,
      silenceRing: () => {
        if (ringing) endRing(ringing);
      },
      decline: () => {
        if (!ringing) return;
        if (!othersRing) tellRing("declined");
        void api.calls.decline(ringing.orgId, ringing.callId).catch(() => {});
        endRing(ringing);
      },
      answer: async (open) => {
        if (!ringing) return;
        tellRing("answered");
        endRing(ringing);
        const rung = ringing;
        try {
          // A guest's ring from another workspace names no conversation: the call does.
          const channelId = rung.channelId ?? (await api.calls.get(rung.orgId, rung.callId)).channelId;
          open(rung.orgId, channelId);
          await start(channelId, undefined, rung);
        } catch (error) {
          if (isCallOver(error)) toast.show(t("call.ended.ended"), "info");
          else toast.show(errorText(t, error), "error");
        }
      },
      setAgentCamera: (agentId, on) => void media.current?.setAgentCamera(agentId, on).catch(() => {}),
      attachVideo: videos.attach,
      previewCamera: async (el) => (await media.current?.previewCamera(el)) ?? (() => {}),
      setCameraDevice: async (deviceId) => {
        saveCamera(deviceId);
        await media.current?.setCameraDevice(deviceId);
      },
      level: (identity) => media.current?.level(identity) ?? ZERO,
      shown,
      markShown,
    }),
    [
      api,
      available,
      endRing,
      leave,
      markShown,
      me,
      openRing,
      othersRing,
      rejoin,
      ringing,
      setAudio,
      shown,
      start,
      stay,
      store,
      t,
      toast,
      toggle,
      videos,
    ],
  );

  return <CallsContext.Provider value={value}>{children}</CallsContext.Provider>;
}
