/**
 * Test fake — calls (ADR 0297): the same shapes as the server's `…/calls*`, `…/channels/{id}/call` and `…/voices*`
 * routes, over `state.voiceCalls`. Calls are off until a test or story turns them on (`available: true`). Starting a
 * call puts me in it (one live call per conversation) and answers a join for the media server at example.com; the
 * media itself is the test's (`CallProvider`'s `connect`). Writes are logged (`record`); reads are not.
 */
import type {
  ApiClient,
  CallJoin,
  CallMeetingCard,
  CallRecapCard,
  CallRecordingView,
  CallRing,
  CallRingOverReason,
  CallsApi,
  CallTranscriptItem,
  CallView,
  CallVoiceOption,
  MeetingInviteAnswer,
  MeetingInviteCard,
  Message,
} from "@agenteschat/client";
import { ApiError } from "@agenteschat/client";
import { callIdentity, meetingInviteOf } from "@agenteschat/client/lib/call-card";
import type { Caption } from "@agenteschat/client/lib/call-faces";
import { forgetCallSeats } from "@agenteschat/client/lib/call-seat";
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
  /** What stops the media once this tab lets go of the room (filled in by the fake). */
  signal?: AbortSignal;
  /** The voice service doesn't answer: a fresh join (a rejoin) fails as busy. */
  down?: boolean;
  /** Once in, the same person joins from another device: the room lets this tab go. */
  moved?: boolean;
  /** People whose connection to the call dropped. */
  away?: string[];
  /** People on a weak connection. */
  weak?: string[];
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
  /** Each noise suppression the app asked for, in order (filled in by the fake). */
  noises?: string[];
  /** The connection's round trip (ms); 42 when left out. */
  rtt?: number;
  /** Who speaks now, said once the room is up (my own identity too): for the small window and my caption line. */
  speakingLater?: string[];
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
  /** What rings me now, in any workspace (`GET /calls/ringing`), and how a ring asked about ended (`ended` unless said). */
  rings?: CallRing[];
  ringsOver?: Record<string, CallRingOverReason>;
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
  /** Whether people outside a direct conversation may be invited into its call (a server from before: no). */
  guests?: boolean;
  /** Agents here speak on their own AI in calls (its `ownAi`); false unless a test turns it on. */
  ownAi?: boolean;
  /** Agents here may call people (its `agentCalls`); left out, as an older server does, unless a test turns it on. */
  agentCalls?: boolean;
  /** Outside meetings by id, on a server that offers them; `meetingRefuses` refuses what is asked with this code. */
  meetings?: Record<string, CallMeetingCard>;
  meetingRefuses?: `meeting.${string}`;
  /** What that refusal says with it (`params`). */
  meetingRefusal?: Record<string, unknown>;
}

export const fakeVoiceCalls = (patch: Partial<FakeVoiceCalls> = {}): FakeVoiceCalls => {
  // Its calls share ids with the last ones made.
  forgetCallSeats();
  return {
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
  };
};

export function createFakeCalls(
  state: { voiceCalls?: FakeVoiceCalls; me?: { user: { id: string } } | null; messages?: Message[] },
  record: (method: string, ...args: unknown[]) => void,
): CallsApi {
  const calls = () => (state.voiceCalls ??= fakeVoiceCalls({ available: false }));
  const join = (): CallJoin => ({
    kind: "sfu",
    iceServers: [{ urls: "stun:stun.example.com:3478" }],
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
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
  const meeting = (id: string, patch: Partial<CallMeetingCard> = {}) => {
    const card = calls().meetings?.[id];
    const code = calls().meetingRefuses ?? "meeting.off";
    if (!card || calls().meetingRefuses) throw new ApiError(409, code, "Refused", calls().meetingRefusal);
    return { ...card, ...patch };
  };
  const client: CallsApi = {
    available: async () => ({
      available: calls().available,
      recording: calls().available && calls().recordable !== false,
      ...(calls().guests === undefined ? {} : { guests: calls().guests }),
      ...(calls().ownAi && { ownAi: true }),
      ...(calls().agentCalls && { agentCalls: true }),
    }),
    ringing: async (ringId) => {
      const rings = calls().rings ?? [];
      const on = rings.some((r) => r.ringId === ringId);
      return { rings, over: ringId && !on ? (calls().ringsOver?.[ringId] ?? "ended") : null };
    },
    live: async () => calls().live.filter((c) => c.state === "live"),
    presence: async () =>
      calls()
        .live.filter((c) => c.state === "live")
        .flatMap((c) =>
          c.participants
            .filter((p) => p.state === "in" || (p.state === "joining" && (p.kind === "person" || p.joinedAt)))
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
      const mine = (p: CallView["participants"][number]) => p.kind === "person" && p.id === me();
      // As the server answers: on my way, unless my other device is in already. The media server's word that I
      // arrived follows at once here.
      const already = call.participants.find(mine)?.state === "in";
      const people = call.participants.filter((p) => !mine(p));
      call = set(call, { participants: [...people, { kind: "person", id: me(), state: "in", voice: null }] });
      const answer = already
        ? call
        : { ...call, participants: call.participants.map((p) => (mine(p) ? { ...p, state: "joining" as const } : p)) };
      return { call: answer, join: join() };
    },
    token: async (_orgId, callId) => {
      record("calls.token", callId);
      const call = find(callId);
      if (calls().room?.down) throw new ApiError(503, "call.service_down", "Calls aren't answering");
      // As the server does: whoever asks takes a seat.
      if (!call.participants.some((p) => p.kind === "person" && p.id === me()))
        set(call, { participants: [...call.participants, { kind: "person", id: me(), state: "in", voice: null }] });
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
    stopAgentScreen: async (_orgId, callId, agentId) => {
      record("calls.stopAgentScreen", callId, agentId);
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
    closeAgentCall: async (_orgId, callId, closed) => record("calls.closeAgentCall", callId, closed),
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
    // Off unless a test gives `meetings`, as on a server that offers none.
    meetingWays: async () => ({ guest: calls().meetings ? ["meet", "teams"] : [] }),
    startMeeting: noMeetings,
    meeting: async (_orgId, id) => meeting(id),
    leaveMeeting: async (_orgId, id) => {
      record("calls.leaveMeeting", id);
      return meeting(id, { state: "ended", reason: "left", shown: null });
    },
    meetingAgain: async (_orgId, id) => {
      record("calls.meetingAgain", id);
      return { ...meeting(id), meetingId: `${id}-again`, state: "starting", reason: null };
    },
    showInMeeting: async (_orgId, id, fileId) => {
      record("calls.showInMeeting", id, fileId);
      return meeting(id, { shown: fileId ? { kind: "file", id: fileId } : null });
    },
    answerMeetingInvite: async (_orgId, id, answer) => {
      record("calls.answerMeetingInvite", id, answer);
      // On the newest message that speaks of it, as the server keeps it.
      const message = state.messages?.findLast((m) => meetingInviteOf(m.meta)?.inviteId === id);
      const card = meetingInviteOf(message?.meta);
      const code = calls().meetingRefuses;
      if (!message || !card || code)
        throw new ApiError(409, code ?? "meeting.not_found", "Refused", calls().meetingRefusal);
      const next = { ...card, ...ANSWERED[answer](card) };
      message.meta = { ...message.meta, meetingInvite: next };
      return next;
    },
    voices: async () => calls().voices,
    voicePreviewUrl: (orgId, voiceId, lang, pace = "normal") =>
      `/api/app/organizations/${orgId}/voices/${voiceId}/preview?lang=${lang}&pace=${pace}`,
  };
  fakeRooms.set(client, { calls, me });
  return client;
}

const ANSWERED: Record<MeetingInviteAnswer, (card: MeetingInviteCard) => Partial<MeetingInviteCard>> = {
  yes: () => ({ state: "going", by: "yes" }),
  always: () => ({ state: "going", by: "always" }),
  no: () => ({ state: "no" }),
  skip: () => ({ state: "skipped" }),
  undo: (card) => (card.state === "skipped" ? { state: "going" } : { state: "asked", by: null }),
  ask_first: () => ({ by: null }),
};

const noMeetings = async (): Promise<never> => {
  throw new ApiError(409, "meeting.off", "Lodi can't join outside meetings on this server yet.");
};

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
  return async (_join, { on, callId, signal }) => {
    const fake = fakeRooms.get(api.calls);
    const calls = fake?.calls();
    const call = await api.calls.get("", callId);
    const room = calls?.room ?? {};
    room.signal = signal;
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
            reconnecting: room.away?.includes(identity) ?? false,
            weak: room.weak?.includes(identity) ?? false,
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
    // After the app took the room as connected (its own mic on first), as a host's action comes.
    setTimeout(() => {
      if (room.mutedByHost) on.micOff();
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
      setNoise: async (noise) => {
        room.noises = [...(room.noises ?? []), noise];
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
      attachVideo: (identity, source, el) => {
        el.dataset.shows = `${identity} ${source}`;
        return () => {
          delete el.dataset.shows;
        };
      },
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
