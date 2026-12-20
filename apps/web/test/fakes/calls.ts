/**
 * Test fake — calls (ADR 0297): the same shapes as the server's `…/calls*`, `…/channels/{id}/call` and `…/voices*`
 * routes, over `state.voiceCalls`. Calls are off until a test or story turns them on (`available: true`). Starting a
 * call puts me in it (one live call per conversation) and answers a join for the media server at example.com; the
 * media itself is the test's (`CallProvider`'s `connect`). Writes are logged (`record`); reads are not.
 */
import type {
  ApiClient,
  CallJoin,
  CallRecapCard,
  CallRecordingView,
  CallsApi,
  CallTranscriptItem,
  CallView,
  CallVoiceOption,
} from "@agenteschat/client";
import { ApiError } from "@agenteschat/client";
import { callIdentity } from "@agenteschat/client/lib/call-card";
import type { Caption } from "@agenteschat/client/lib/call-faces";
import type { CallAgentActivity, CallMember } from "@agenteschat/client/lib/call-store";
import type { CameraReaction } from "@agenteschat/ui";
import { CallMediaError, type CallMediaHandlers, type ConnectCallMedia, savedBackground } from "../../src/calls/media";

/** How the fake media room looks: who speaks, what each agent does, its captions. */
export interface FakeRoom {
  speaking?: string[];
  activity?: Record<string, CallAgentActivity>;
  /** The workspace's voice time is used up: agents show the muted mark. */
  capped?: boolean;
  captions?: Caption[];
  /** People who show their camera (no picture in the fake). */
  camera?: string[];
  /** Agents whose camera someone turned off (an agent's is on by default). */
  cameraOff?: string[];
  /** A reaction each agent plays as the room opens. */
  reactions?: Record<string, CameraReaction>;
  /** People with their microphone off. */
  micOff?: string[];
  /** Who shares a screen: a person's track, or an agent's computer. */
  screens?: string[];
  /** The media connection fails this way (after the server started the call). */
  fail?: "connect" | "no_webrtc";
  /** The media connection never answers: the call stays connecting. */
  hang?: boolean;
  /** The voice service doesn't answer: a fresh join (a rejoin) fails as busy. */
  down?: boolean;
  /** Once in, the same person joins from another device: the room lets this tab go. */
  moved?: boolean;
  /** Raised hands: when each went up (ms). */
  hands?: Record<string, number>;
  /** Agents walking over to another's desk in their shared office: to whom, and how long ago they set off (ms). */
  walks?: Record<string, { to: string; ago: number }>;
  /** Agents someone stopped from speaking. */
  quiet?: string[];
  /** Each turn of my microphone the app asked for, in order (filled in by the fake). */
  mics?: boolean[];
  /** Each device the app moved to, in order (filled in by the fake). */
  devices?: string[];
  /** The connection's round trip (ms); 42 when left out. */
  rtt?: number;
  /** Who speaks now, said once the room is up (my own identity too): for the small window and my caption line. */
  speakingLater?: string[];
  /**
   * Once the room is up the media server lets me go: `out`, an owner or admin took me out (my seat is left first, as
   * core does); `seat`, my newer device took the seat (it stays mine).
   */
  letGo?: "out" | "seat";
  /** Once the room is up an owner or admin turns my microphone off. */
  mutedByHost?: boolean;
  /** Camera backgrounds picked on this device, in order; `backgroundFails`: this browser can't run one. */
  backgrounds?: string[];
  /** Previews of my camera open now (each a `<video>` shown it), and the cameras picked on this device, in order. */
  previews?: HTMLVideoElement[];
  /** How many times a preview was opened, closed ones included. */
  previewsOpened?: number;
  cameras?: string[];
  backgroundFails?: boolean;
}

export interface FakeVoiceCalls {
  available: boolean;
  room?: FakeRoom;
  live: CallView[];
  voices: CallVoiceOption[];
  transcripts: Record<string, CallTranscriptItem[]>;
  /** Recaps by call id: Make tasks numbers their items. */
  recaps: Record<string, CallRecapCard>;
  /**
   * How Record answers: the recorder starts at once (`recording`, the default), stays starting (`starting`), or the
   * server refuses with this code (`recording.busy`, `recording.forbidden`…).
   */
  recordAnswer?: "recording" | "starting" | `recording.${string}`;
  /** Whether the server records calls (`GET …/calls/available`'s `recording`); true unless a test turns it off. */
  recordable?: boolean;
}

export const fakeVoiceCalls = (patch: Partial<FakeVoiceCalls> = {}): FakeVoiceCalls => ({
  available: true,
  live: [],
  voices: [
    { id: "v-warm", word: "warm" },
    { id: "v-clear", word: "clear" },
    { id: "v-bright", word: "bright" },
    { id: "v-warm-2", word: "warm" },
  ],
  transcripts: {},
  recaps: {},
  ...patch,
});

export function createFakeCalls(
  state: { voiceCalls?: FakeVoiceCalls; me?: { user: { id: string } } | null },
  record: (method: string, ...args: unknown[]) => void,
): CallsApi {
  const calls = () => (state.voiceCalls ??= fakeVoiceCalls({ available: false }));
  const join = (): CallJoin => ({
    kind: "sfu",
    iceServers: [{ urls: "stun:stun.example.com:3478" }],
    expiresAt: new Date(Date.now() + 600_000).toISOString(),
  });
  const find = (callId: string) => {
    const call = calls().live.find((c) => c.id === callId);
    if (!call) throw new ApiError(404, "call.not_found", "This call ended");
    return call;
  };
  const me = () => state.me?.user.id ?? "me";
  const set = (call: CallView, patch: Partial<CallView>) => {
    const next = { ...call, ...patch };
    calls().live = calls().live.map((c) => (c.id === call.id ? next : c));
    return next;
  };
  const client: CallsApi = {
    available: async () => ({
      available: calls().available,
      recording: calls().available && calls().recordable !== false,
    }),
    live: async () => calls().live.filter((c) => c.state === "live"),
    presence: async () =>
      calls()
        .live.filter((c) => c.state === "live")
        .flatMap((c) =>
          c.participants
            .filter((p) => p.state === "in" || p.state === "joining")
            .map((p) => ({ kind: p.kind, id: p.id, channelId: c.kind === "dm" ? null : c.channelId })),
        ),
    get: async (_orgId, callId) => find(callId),
    start: async (_orgId, channelId, clientId) => {
      record("calls.start", channelId, clientId);
      if (!calls().available) throw new ApiError(409, "call.unavailable", "Calls are off");
      let call = calls().live.find((c) => c.channelId === channelId && c.state === "live");
      if (!call) {
        call = {
          id: `call-${channelId}`,
          channelId,
          kind: "channel",
          state: "live",
          startedAt: new Date().toISOString(),
          endedAt: null,
          endReason: null,
          participants: [],
        };
        calls().live = [...calls().live, call];
      }
      const people = call.participants.filter((p) => !(p.kind === "person" && p.id === me()));
      call = set(call, { participants: [...people, { kind: "person", id: me(), state: "in", voice: null }] });
      return { call, join: join() };
    },
    token: async (_orgId, callId) => {
      record("calls.token", callId);
      find(callId);
      if (calls().room?.down) throw new ApiError(503, "call.service_down", "Calls aren't answering");
      return join();
    },
    media: async (_orgId, callId, request) => {
      record("calls.media", callId, request.op);
      throw new ApiError(409, "call.media_gone", "This call's media is elsewhere");
    },
    leave: async (_orgId, callId) => {
      record("calls.leave", callId);
      const call = find(callId);
      set(call, { participants: call.participants.filter((p) => !(p.kind === "person" && p.id === me())) });
    },
    decline: async (_orgId, callId) => void record("calls.decline", callId),
    activity: async (_orgId, callId) => void record("calls.activity", callId),
    marks: async (_orgId, callId, media) => void record("calls.marks", callId, media),
    inviteAgent: async (_orgId, callId, agentId) => {
      record("calls.inviteAgent", callId, agentId);
      const call = find(callId);
      return set(call, {
        participants: [...call.participants, { kind: "agent", id: agentId, state: "joining", voice: "on" }],
      });
    },
    invitePerson: async (_orgId, callId, userId) => {
      record("calls.invitePerson", callId, userId);
      const call = find(callId);
      const rest = call.participants.filter((p) => !(p.kind === "person" && p.id === userId));
      return set(call, { participants: [...rest, { kind: "person", id: userId, state: "ringing", voice: null }] });
    },
    removeAgent: async (_orgId, callId, agentId) => {
      record("calls.removeAgent", callId, agentId);
      const call = find(callId);
      return set(call, { participants: call.participants.filter((p) => !(p.kind === "agent" && p.id === agentId)) });
    },
    quietAgent: async (_orgId, callId, agentId, quiet) => {
      record("calls.quietAgent", callId, agentId, quiet);
      return find(callId);
    },
    removePerson: async (_orgId, callId, userId) => {
      record("calls.removePerson", callId, userId);
      const call = find(callId);
      return set(call, { participants: call.participants.filter((p) => !(p.kind === "person" && p.id === userId)) });
    },
    mutePerson: async (_orgId, callId, userId) => {
      record("calls.mutePerson", callId, userId);
      return find(callId);
    },
    transcript: async (_orgId, callId) => ({ items: calls().transcripts[callId] ?? [] }),
    makeTasks: async (_orgId, callId) => {
      record("calls.makeTasks", callId);
      const card = calls().recaps[callId];
      if (!card) throw new ApiError(404, "call.not_found", "This call ended");
      if (card.state === "tasks_made") throw new ApiError(409, "call.tasks_made", "Tasks were made already");
      const made: CallRecapCard = {
        ...card,
        state: "tasks_made",
        actionItems: card.actionItems.map((item, i) => ({ ...item, taskNumber: 100 + i })),
      };
      calls().recaps[callId] = made;
      return made;
    },
    startRecording: async (_orgId, callId, input) => {
      record("calls.startRecording", callId, input);
      const call = find(callId);
      const answer = calls().recordAnswer ?? "recording";
      if (answer !== "recording" && answer !== "starting") throw new ApiError(409, answer, "Recording refused");
      if (call.recording) throw new ApiError(409, "recording.already", "This call is being recorded already");
      const now = new Date().toISOString();
      const view: CallRecordingView = {
        id: `rec-${callId}`,
        callId,
        state: answer,
        startedBy: me(),
        startedAt: answer === "recording" ? now : null,
        stoppedAt: null,
      };
      set(call, { recording: { id: view.id, startedAt: view.startedAt, state: answer } });
      return view;
    },
    stopRecording: async (_orgId, callId, recordingId) => {
      record("calls.stopRecording", callId, recordingId);
      const call = find(callId);
      set(call, { recording: null });
      return {
        id: recordingId,
        callId,
        state: "processing",
        startedBy: me(),
        startedAt: call.recording?.startedAt ?? null,
        stoppedAt: new Date().toISOString(),
      };
    },
    voices: async () => calls().voices,
    voicePreviewUrl: (orgId, voiceId, lang) => `/api/app/organizations/${orgId}/voices/${voiceId}/preview?lang=${lang}`,
  };
  fakeRooms.set(client, { calls, me });
  return client;
}

const fakeRooms = new WeakMap<CallsApi, { calls: () => FakeVoiceCalls; me: () => string }>();

/** What each test's media did on this device: who it turned down ("Mute for me"). */
export const fakeVolumes = new WeakMap<ApiClient, Record<string, number>>();

/** Each room the fake media connected, newest last: a test drops its call through one (`status("lost")`). */
export const fakeMediaRooms: CallMediaHandlers[] = [];

/**
 * The media side of calls in tests and stories: the room is the fake server's call (its people and agents "in"),
 * dressed by `voiceCalls.room`; nothing is sent anywhere.
 */
export function fakeCallMedia(api: ApiClient): ConnectCallMedia {
  return async (_join, { on, callId }) => {
    const fake = fakeRooms.get(api.calls);
    const calls = fake?.calls();
    const call = await api.calls.get("", callId);
    const room = calls?.room ?? {};
    if (room.fail) throw new CallMediaError(room.fail);
    if (room.hang) return new Promise<never>(() => {});
    fakeMediaRooms.push(on);
    let speaking = room.speaking ?? [];
    let hands = { ...room.hands };
    const members = (): CallMember[] =>
      call.participants
        .filter((p) => p.state === "in")
        .map((p) => {
          const identity = callIdentity(p.kind, p.id);
          return {
            identity,
            kind: p.kind,
            id: p.id,
            speaking: speaking.includes(identity),
            micOn: !room.micOff?.includes(identity),
            cameraOn:
              p.kind === "agent" ? !room.cameraOff?.includes(identity) : (room.camera?.includes(identity) ?? false),
            screenOn: room.screens?.includes(identity) ?? false,
            activity: p.kind === "agent" ? (room.activity?.[identity] ?? "listening") : null,
            voice: p.kind === "agent" ? (room.capped ? "capped" : "on") : null,
            hand: hands[identity] ?? null,
            quiet: room.quiet?.includes(identity) ?? false,
          };
        });
    queueMicrotask(() => {
      on.members(members());
      for (const caption of room.captions ?? []) on.caption(caption);
      if (room.speakingLater) {
        speaking = room.speakingLater;
        on.members(members());
      }
      for (const [identity, r] of Object.entries(room.reactions ?? {})) on.face(identity, { k: "react", r });
      for (const [identity, w] of Object.entries(room.walks ?? {}))
        on.face(identity, { k: "walk", to: w.to, at: Date.now() - w.ago });
    });
    if (room.moved) setTimeout(() => on.status("moved"), 0);
    // After the app took the room as connected (its own mic on first), as a host's action or a drop comes.
    setTimeout(() => {
      if (room.mutedByHost) on.micOff();
      if (room.letGo && fake && calls) {
        if (room.letGo === "out") {
          const mine = (p: CallView["participants"][number]) => p.kind === "person" && p.id === fake.me();
          calls.live = calls.live.map((c) =>
            c.id === call.id
              ? { ...c, participants: c.participants.map((p) => (mine(p) ? { ...p, state: "left" as const } : p)) }
              : c,
          );
        }
        on.status("removed");
      }
    }, 0);
    const level = { current: 0 };
    const volumes: Record<string, number> = {};
    fakeVolumes.set(api, volumes);
    return {
      setMic: async (on) => {
        room.mics = [...(room.mics ?? []), on];
      },
      setDevice: async (kind, id) => {
        room.devices = [...(room.devices ?? []), `${kind}:${id ?? "system"}`];
      },
      rtt: async () => room.rtt ?? 42,
      // Mirrors the room: a camera turning on with a background this browser can't run comes on plain, said once.
      setCamera: async (next) => {
        if (next && room.backgroundFails && savedBackground().kind !== "off") on.backgroundFailed();
      },
      setScreen: async () => {},
      setBackground: async (b) => {
        if (room.backgroundFails && b.kind !== "off") throw new Error("not supported");
        room.backgrounds = [...(room.backgrounds ?? []), b.id];
      },
      previewCamera: async (el) => {
        room.previews = [...(room.previews ?? []), el];
        room.previewsOpened = (room.previewsOpened ?? 0) + 1;
        return () => {
          room.previews = (room.previews ?? []).filter((x) => x !== el);
        };
      },
      setCameraDevice: async (deviceId) => {
        room.cameras = [...(room.cameras ?? []), deviceId];
      },
      attachVideo: () => () => {},
      // The voice service turns it and every device hears the new attribute: here, at once.
      setAgentCamera: async (agentId, cameraOn) => {
        const identity = callIdentity("agent", agentId);
        const off = (room.cameraOff ?? []).filter((id) => id !== identity);
        room.cameraOff = cameraOn ? off : [...off, identity];
        if (calls) calls.room = room;
        on.members(members());
      },
      level: () => level,
      setVolume: (identity, volume) => {
        volumes[identity] = volume;
      },
      setHand: async (up) => {
        const mine = callIdentity("person", fake?.me() ?? "me");
        hands = { ...hands };
        if (up) hands[mine] = Date.now();
        else delete hands[mine];
        on.members(members());
      },
      disconnect: () => {},
    };
  };
}
