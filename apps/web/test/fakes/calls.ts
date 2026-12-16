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
  CallsApi,
  CallTranscriptItem,
  CallView,
  CallVoiceOption,
} from "@agenteschat/client";
import { ApiError } from "@agenteschat/client";
import { callIdentity } from "@agenteschat/client/lib/call-card";
import type { Caption } from "@agenteschat/client/lib/call-faces";
import type { CallAgentActivity, CallMember } from "@agenteschat/client/lib/call-store";
import { CallMediaError, type CallMediaHandlers, type ConnectCallMedia } from "../../src/calls/media";

/** How the fake media room looks: who speaks, what each agent does, its captions. */
export interface FakeRoom {
  speaking?: string[];
  activity?: Record<string, CallAgentActivity>;
  /** The workspace's voice time is used up: agents show the muted mark. */
  capped?: boolean;
  captions?: Caption[];
  /** People who show their camera (no picture in the fake). */
  camera?: string[];
  /** The media connection fails this way (after the server started the call). */
  fail?: "connect" | "no_webrtc";
  /** The media connection never answers: the call stays connecting. */
  hang?: boolean;
  /** The voice service doesn't answer: a fresh join (a rejoin) fails as busy. */
  down?: boolean;
}

export interface FakeVoiceCalls {
  available: boolean;
  room?: FakeRoom;
  live: CallView[];
  voices: CallVoiceOption[];
  transcripts: Record<string, CallTranscriptItem[]>;
  /** Recaps by call id: Make tasks numbers their items. */
  recaps: Record<string, CallRecapCard>;
}

export const FAKE_MEDIA_URL = "wss://media.example.com";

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
  const join = (callId: string): CallJoin => ({
    url: FAKE_MEDIA_URL,
    token: `fake:${callId}`,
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
    available: async () => ({ available: calls().available }),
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
      return { call, join: join(call.id) };
    },
    token: async (_orgId, callId) => {
      record("calls.token", callId);
      find(callId);
      if (calls().room?.down) throw new ApiError(503, "call.service_down", "Calls aren't answering");
      return join(callId);
    },
    leave: async (_orgId, callId) => {
      record("calls.leave", callId);
      const call = find(callId);
      set(call, { participants: call.participants.filter((p) => !(p.kind === "person" && p.id === me())) });
    },
    decline: async (_orgId, callId) => void record("calls.decline", callId),
    activity: async (_orgId, callId) => void record("calls.activity", callId),
    inviteAgent: async (_orgId, callId, agentId) => {
      record("calls.inviteAgent", callId, agentId);
      const call = find(callId);
      return set(call, {
        participants: [...call.participants, { kind: "agent", id: agentId, state: "joining", voice: "on" }],
      });
    },
    removeAgent: async (_orgId, callId, agentId) => {
      record("calls.removeAgent", callId, agentId);
      const call = find(callId);
      return set(call, { participants: call.participants.filter((p) => !(p.kind === "agent" && p.id === agentId)) });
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
    voices: async () => calls().voices,
    voicePreviewUrl: (orgId, voiceId, lang) => `/api/app/organizations/${orgId}/voices/${voiceId}/preview?lang=${lang}`,
  };
  fakeRooms.set(client, calls);
  return client;
}

const fakeRooms = new WeakMap<CallsApi, () => FakeVoiceCalls>();

/** Each room the fake media connected, newest last: a test drops its call through one (`status("lost")`). */
export const fakeMediaRooms: CallMediaHandlers[] = [];

/**
 * The media side of calls in tests and stories: the room is the fake server's call (its people and agents "in"),
 * dressed by `voiceCalls.room`; nothing is sent anywhere.
 */
export function fakeCallMedia(api: ApiClient): ConnectCallMedia {
  return async (join, { on }) => {
    const calls = fakeRooms.get(api.calls)?.();
    const call = await api.calls.get("", join.token.replace(/^fake:/, ""));
    const room = calls?.room ?? {};
    if (room.fail) throw new CallMediaError(room.fail);
    if (room.hang) return new Promise<never>(() => {});
    fakeMediaRooms.push(on);
    const members = (): CallMember[] =>
      call.participants
        .filter((p) => p.state === "in")
        .map((p) => {
          const identity = callIdentity(p.kind, p.id);
          return {
            identity,
            kind: p.kind,
            id: p.id,
            speaking: room.speaking?.includes(identity) ?? false,
            micOn: true,
            cameraOn: room.camera?.includes(identity) ?? false,
            screenOn: false,
            activity: p.kind === "agent" ? (room.activity?.[identity] ?? "listening") : null,
            voice: p.kind === "agent" ? (room.capped ? "capped" : "on") : null,
          };
        });
    queueMicrotask(() => {
      on.members(members());
      for (const caption of room.captions ?? []) on.caption(caption);
    });
    const level = { current: 0 };
    return {
      setMic: async () => {},
      setCamera: async () => {},
      setScreen: async () => {},
      attachVideo: () => () => {},
      level: () => level,
      disconnect: () => {},
    };
  };
}
