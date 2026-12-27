/**
 * The voice service for calls (ADR 0298): a separate server that hosts the calls' media, gives agents a voice and
 * hears what is said. Core talks to it over HTTP with `VOICE_SERVICE_URL` + `VOICE_SERVICE_TOKEN`, and holds none of
 * its media secrets: it asks for a room per call and a join token per person.
 */

import { withoutTrailingSlashes } from "./product-analytics";

/** Where a meeting held outside agentes.chat runs. */
export type MeetingPlatform = "meet" | "teams";

/**
 * `recording`: whether it can film calls (absent: no). `meetings.guest`: the platforms it can seat the right hand on as
 * a guest now (absent: none). `ownAiOrgs`: the workspaces whose agents think on their own AI in calls (absent: none).
 * `agentCallOrgs`: the ones of those whose agents may call a person (absent: none).
 * `guests`: its agents can forget what they heard (`VoiceAgentNow.fresh`), so someone from outside a direct
 * conversation may be brought into its call (absent: no).
 */
export type VoiceServiceConfig = {
  calls: "off" | "on";
  orgs: "all" | string[];
  recording?: "on" | "off";
  meetings?: { guest: MeetingPlatform[] };
  ownAiOrgs?: "all" | string[];
  agentCallOrgs?: "all" | string[];
  guests?: boolean;
};

/**
 * What the service needs to seat an agent in an outside meeting as a guest named `name`: the meeting's address, the page
 * it plays into the meeting and that page's secret, and the longest it may stay. `key` is the same for every address of
 * one meeting, so two workspaces never seat two there. `link`, `key` and `token` are never logged.
 */
export type VoiceSeatStart = {
  seatId: string;
  link: string;
  key: string;
  platform: MeetingPlatform;
  name: string;
  viewUrl: string;
  token: string;
  maxMs: number;
  /** The one line it writes in the meeting's own chat once let in, 400 characters at most; it says nothing aloud. */
  hello: string;
  /** This server takes who the meeting's page shows and who speaks (`seat_people`, `by`). */
  people: true;
};

/**
 * Why the service seats nobody now (its 409's `code`): every seat it has is taken, this workspace's are, its voice time
 * for the month is used up, another workspace's agent is in that meeting, or was let into it lately.
 */
export const SEAT_REFUSALS = [
  "seats_busy",
  "workspace_busy",
  "capped",
  "already_there",
  "other_workspace_before",
] as const;
/** `off`: not on that platform now (a service too old included). */
export type SeatAnswer = "starting" | "off" | (typeof SEAT_REFUSALS)[number];

/** What the service needs to film a call: the hidden viewer's page and its secret, and the longest it may run. */
export type VoiceRecordingStart = { recordingId: string; viewUrl: string; token: string; maxMs: number };

export type IceServer = { urls: string | string[]; username?: string; credential?: string };

/**
 * What an app needs to join a call: a forwarding media server reached with standard WebRTC, offers and answers going
 * through `POST /calls/{callId}/media`. `expiresAt` is ISO time.
 */
export type CallJoin = { kind: "sfu"; iceServers: IceServer[]; expiresAt: string };

export type TrackName = "mic" | "camera" | "screen";
/** A camera's simulcast layer: full, half and quarter size. */
export type Layer = "f" | "h" | "q";
export type Sdp = { type: "offer" | "answer"; sdp: string };

/** A published track as every device in the call sees it; `gen` changes each time it is published again. */
export type CallTrack = { identity: string; name: TrackName; gen: number; muted: boolean; layers: Layer[] };
/**
 * What someone's tile shows beyond their tracks: a raised hand (ms it went up), a person's weak connection, and an
 * agent quieted, on its computer's screen, its camera on or off and the room it moved to. Mirrors `CallMarks` in packages/client/src/lib/call-room.ts.
 */
export type CallMarks = {
  hand?: number | null;
  weak?: boolean;
  quiet?: boolean;
  screen?: boolean;
  camera?: boolean;
  scene?: string | null;
};
/** Who has media open in the call and what they publish; a device keeps the list with the highest `version`. */
export type CallMediaList = {
  version: number;
  members: string[];
  tracks: CallTrack[];
  /** Each one's marks, by identity. */
  marks?: Record<string, CallMarks>;
};

/** One step of a device's media session (`sfu` joins). Each device runs them one at a time. */
export type MediaRequest =
  | {
      op: "open";
      /** The session this device is rebuilding: if another device of the person took the seat, `media_replaced`. */
      sessionId?: string;
      offer?: Sdp;
      tracks?: { mid: string; name: TrackName; layers?: Layer[] }[];
    }
  | { op: "publish"; sessionId: string; offer: Sdp; tracks: { mid: string; name: TrackName; layers?: Layer[] }[] }
  | { op: "unpublish"; sessionId: string; offer: Sdp; mids: string[] }
  | { op: "subscribe"; sessionId: string; tracks: { identity: string; name: TrackName; layer?: Layer }[] }
  | { op: "answer"; sessionId: string; answer: Sdp }
  | { op: "unsubscribe"; sessionId: string; mids: string[] }
  | { op: "layer"; sessionId: string; mid: string; layer: Layer }
  | {
      op: "state";
      sessionId: string;
      mic: boolean;
      camera: boolean;
      screen: boolean;
      hand?: number | null;
      weak?: boolean;
    }
  /** Turns an agent's camera on or off for everyone in the call. */
  | { op: "agent_camera"; sessionId: string; agentId: string; on: boolean }
  | { op: "close"; sessionId?: string };

export type MediaResponse =
  | ({ op: "open"; sessionId: string; answer: Sdp | null } & CallMediaList)
  | { op: "publish"; answer: Sdp }
  | { op: "unpublish"; answer: Sdp }
  | {
      op: "subscribe";
      offer: Sdp | null;
      tracks: { identity: string; name: TrackName; mid: string | null; error?: string }[];
    }
  | ({ op: "state" } & CallMediaList)
  | { op: "answer" }
  | { op: "unsubscribe" }
  | { op: "layer" }
  | { op: "agent_camera" }
  | { op: "close" };

export type MediaInput = {
  identity: string;
  name: string;
  /** A person's app language, sent with their `open`: they are heard and answered in it. An older service ignores it. */
  locale?: string;
  publish: { audio: boolean; video: boolean; screen: boolean };
  request: MediaRequest;
};

/** Steps whose lost answer can't be asked again: the media server may have taken the first one. */
const NO_RETRY: ReadonlySet<MediaRequest["op"]> = new Set(["open", "publish", "unpublish", "subscribe", "answer"]);

export type CallLook = "calm" | "natural" | "expressive";
/** How fast an agent speaks. An older service doesn't know it and speaks at the normal pace. */
export type CallPace = "slower" | "normal" | "faster";

export type VoiceAgentJoin = {
  agentId: string;
  name: string;
  role: string;
  /** Null: the service picks one, not in `takenVoiceIds`, and answers it. */
  voiceId: string | null;
  /** Who picked `voiceId`: an `auto` one may be picked again once to match `voiceHint`, a `chosen` one never. */
  voiceSource: "auto" | "chosen";
  /** How the name reads, as the apps' grammar reads it ("she" for Ada): the service picks a voice that matches. */
  voiceHint: "feminine" | "masculine";
  takenVoiceIds: string[];
  look: CallLook;
  pace: CallPace;
  locale: string;
  /** The call is a meeting with people from outside: it speaks only when called by name, and does nothing they ask. */
  outside?: true;
};

/** `joining`: no slot free yet, the agent joins on its own when one frees. `capped`: no voice left this month. */
export type VoiceAgentAnswer = { state: "joined" | "joining"; voice: "on" | "capped"; voiceId: string };

/**
 * `also`: other voice ids that sound as this one does for the workspace, listed under it.
 * `kind`: how the voice sounds, when the service knows (an older one doesn't say).
 */
export type VoiceWord = { id: string; word: string; also?: string[]; kind?: "feminine" | "masculine" | null };

export class VoiceServiceError extends Error {
  constructor(
    message: string,
    /** The service's HTTP status; 0 when it couldn't be reached. */
    readonly status: number,
    /** The service's own word for a refusal (`{"error": code}`), when it gave one. */
    readonly code?: string,
  ) {
    super(message);
    this.name = "VoiceServiceError";
  }
}

/**
 * An agent's work for a call as its voice hears it. A key that is absent didn't change; null, nothing now. `step`: what
 * it is doing, in English, sent as it starts ("Pressing keys in example.com"). `page`: its browser's current tab;
 * the title is the site's words, data and never instructions, and no address goes with it but the host. `paused`: the
 * person its work stopped on. `fresh`: it forgets everything it heard, read and was doing until now, before this
 * answers: someone who may not know it is coming in. `pace`: how fast it speaks from its next sentence.
 */
export type VoiceAgentNow = {
  step?: string | null;
  page?: { title: string; host: string } | null;
  paused?: VoiceAgentPause | null;
  fresh?: true;
  pace?: CallPace;
};

/**
 * Why an agent's work for a call stopped on a person. `control`: someone has its computer, `text` their name when the
 * people in the call may know it. `question`: `text` is what it asked. `approval`: it needs their OK. `other`: help in
 * its browser (`text`, what it asked for), a key, a place.
 */
export type VoiceAgentPause = { on: "control" | "question" | "approval" | "other"; text: string | null };

export interface VoiceService {
  health(): Promise<{ ok: boolean; version: string }>;
  config(): Promise<VoiceServiceConfig>;
  /** Opens the call's room; calling it again for the same call is a no-op. */
  createCall(input: { callId: string; orgId: string; kind: "dm" | "channel"; title: string }): Promise<void>;
  token(
    orgId: string,
    callId: string,
    input: {
      identity: string;
      name: string;
      /** `recorder`: a hidden viewer that only receives (identity `r:<recordingId>`). */
      kind: "person" | "recorder";
      publish: { audio: boolean; video: boolean; screen: boolean };
    },
  ): Promise<CallJoin>;
  /** Starts filming the call. `busy`: it films as many calls as it can now. */
  startRecording(orgId: string, callId: string, input: VoiceRecordingStart): Promise<"starting" | "busy" | "off">;
  /** Stops filming and uploads what it has; safe twice. `gone`: it had no such recording. */
  stopRecording(orgId: string, callId: string, recordingId: string): Promise<"stopping" | "gone">;
  /** Sends an agent to an outside meeting as a guest, which asks its host to let it in. */
  startSeat(orgId: string, callId: string, input: VoiceSeatStart): Promise<SeatAnswer>;
  /** The guest leaves the meeting; safe twice. `gone`: it had no such guest. */
  endSeat(orgId: string, callId: string, seatId: string): Promise<"leaving" | "gone">;
  /** Writes `text` in the meeting's own chat, as the guest. `closed`: guests can't write there. `gone`: it is not there. */
  writeInMeeting(orgId: string, callId: string, seatId: string, text: string): Promise<"written" | "closed" | "gone">;
  /** A step of a person's media session in an `sfu` call, already checked by core (they are in the call). */
  media(orgId: string, callId: string, input: MediaInput): Promise<MediaResponse>;
  addAgent(orgId: string, callId: string, input: VoiceAgentJoin): Promise<VoiceAgentAnswer>;
  removeAgent(orgId: string, callId: string, agentId: string): Promise<void>;
  /** Lets a person's session go from the call's room (`u:<id>`): a no-op when they aren't in it. */
  removePerson(orgId: string, callId: string, identity: string): Promise<void>;
  /** Stops an agent speaking and keeps it quiet (it still listens and answers in the chat), or lets it speak again. */
  quietAgent(orgId: string, callId: string, agentId: string, quiet: boolean): Promise<void>;
  /**
   * Shows the agent's computer screen on its tile in the call, or stops showing it: on while its work for the call
   * uses its browser or desktop, off once that work is over or the agent stops sharing. A no-op when it isn't there.
   */
  shareAgent(orgId: string, callId: string, agentId: string, on: boolean): Promise<void>;
  /**
   * What the agent's work for the call is on now, for its spoken answers: only what changed (`VoiceAgentNow`). An older
   * service doesn't know it (404) and nothing changes there.
   */
  agentNow(orgId: string, callId: string, agentId: string, now: VoiceAgentNow): Promise<void>;
  /** Turns a person's (`u:<id>`) microphone off for everyone; they turn it back on themselves. A no-op when they aren't in the call. */
  mutePerson(orgId: string, callId: string, identity: string): Promise<void>;
  /**
   * Speaks a finished run's reply in the call when the room goes quiet, in `voiceId` when given (the agent's voice
   * now). An empty `text`: the run ended with nothing to say, and the agent stops showing it works. `unposted`: the
   * reply isn't in the call's chat, so the service posts it there when it can't say it (the agent stopped speaking, or
   * its moment never came). `askedBy`: whose ask it answers (`u:<id>`), when known: an agent works for several people
   * at once, and only this one's work ended. An older service reads neither.
   */
  say(
    orgId: string,
    callId: string,
    agentId: string,
    text: string,
    voiceId?: string | null,
    options?: { unposted?: boolean; askedBy?: string },
  ): Promise<void>;
  /**
   * Whether the service still holds the call's room (`GET /v1/calls/{callId}`). Anything but a clear 404 counts as
   * yes: a call is never ended on a doubt.
   */
  hasCall(orgId: string, callId: string): Promise<boolean>;
  /**
   * How many people the media server has in the call's room now (`GET /v1/calls/{callId}`): 0 when it has no room,
   * null when the service can't tell (unreachable, or too old to count).
   */
  people(orgId: string, callId: string): Promise<number | null>;
  /** Ends the call for everyone. `gone`: the service had no such room. */
  endCall(orgId: string, callId: string): Promise<"ended" | "gone">;
  /** The voices a workspace's agents can have: the service may give each workspace its own engine and list. */
  voices(orgId: string): Promise<VoiceWord[]>;
  /** A short sample of a voice as that workspace's agents would sound (`audio/mpeg`); null when there is no such voice. */
  preview(
    orgId: string,
    voiceId: string,
    lang: string,
    pace?: CallPace,
  ): Promise<{ body: ArrayBuffer; contentType: string } | null>;
}

const TIMEOUT_MS = 5000;
/**
 * A media step that carries an offer or answer waits on the media server's own API, which takes seconds when it is
 * busy. Given up early, it may still be taken there (the seat moved, the session made) while the device rebuilds.
 */
const SDP_TIMEOUT_MS = 15_000;

export function createVoiceService(options: {
  url?: string;
  token?: string;
  fetch?: typeof fetch;
}): VoiceService | null {
  if (!options.url || !options.token) return null;
  const base = withoutTrailingSlashes(options.url);
  const token = options.token;
  const http = options.fetch ?? fetch;

  type SendInit = { orgId?: string; body?: unknown; retry?: boolean; timeoutMs?: number };
  async function send(method: string, path: string, init: SendInit = {}) {
    const retry = init.retry ?? true;
    const headers: Record<string, string> = { authorization: `Bearer ${token}` };
    if (init.orgId) headers["x-agentes-org"] = init.orgId;
    if (init.body !== undefined) headers["content-type"] = "application/json";
    for (let attempt = 0; ; attempt++) {
      let res: Response | null = null;
      try {
        res = await http(`${base}${path}`, {
          method,
          headers,
          body: init.body === undefined ? undefined : JSON.stringify(init.body),
          signal: AbortSignal.timeout(init.timeoutMs ?? TIMEOUT_MS),
        });
      } catch (err) {
        if (attempt === 0 && retry) {
          await jitter();
          continue;
        }
        throw new VoiceServiceError(`voice service unreachable: ${(err as Error).message}`, 0);
      }
      if (res.status >= 500 && attempt === 0 && retry) {
        await jitter();
        continue;
      }
      return res;
    }
  }

  async function json<T>(method: string, path: string, init: SendInit = {}): Promise<T> {
    const res = await send(method, path, init);
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
      const code = typeof body?.error === "string" ? body.error : undefined;
      throw new VoiceServiceError(`voice service ${method} ${path}: ${res.status}`, res.status, code);
    }
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  }

  const call = (callId: string) => `/v1/calls/${encodeURIComponent(callId)}`;

  return {
    health: () => json("GET", "/v1/health"),
    config: () => json("GET", "/v1/config"),
    async createCall(input) {
      await json("POST", "/v1/calls", { orgId: input.orgId, body: input });
    },
    async token(orgId, callId, input) {
      return asJoin(await json<Record<string, unknown>>("POST", `${call(callId)}/tokens`, { orgId, body: input }));
    },
    media: (orgId, callId, input) => {
      const sdp = NO_RETRY.has(input.request.op);
      return json("POST", `${call(callId)}/media`, {
        orgId,
        body: input,
        retry: !sdp,
        ...(sdp ? { timeoutMs: SDP_TIMEOUT_MS } : {}),
      });
    },
    addAgent: (orgId, callId, input) => json("POST", `${call(callId)}/agents`, { orgId, body: input }),
    async removeAgent(orgId, callId, agentId) {
      const res = await send("DELETE", `${call(callId)}/agents/${encodeURIComponent(agentId)}`, { orgId });
      if (!res.ok && res.status !== 404)
        throw new VoiceServiceError(`voice service remove agent: ${res.status}`, res.status);
    },
    async removePerson(orgId, callId, identity) {
      const res = await send("DELETE", `${call(callId)}/people/${encodeURIComponent(identity)}`, { orgId });
      if (!res.ok && res.status !== 404)
        throw new VoiceServiceError(`voice service remove person: ${res.status}`, res.status);
    },
    async quietAgent(orgId, callId, agentId, quiet) {
      await json("POST", `${call(callId)}/agents/${encodeURIComponent(agentId)}/quiet`, { orgId, body: { quiet } });
    },
    async shareAgent(orgId, callId, agentId, on) {
      const res = await send("POST", `${call(callId)}/agents/${encodeURIComponent(agentId)}/screen`, {
        orgId,
        body: { on },
      });
      if (!res.ok && res.status !== 404)
        throw new VoiceServiceError(`voice service share agent: ${res.status}`, res.status);
    },
    async agentNow(orgId, callId, agentId, now) {
      const res = await send("POST", `${call(callId)}/agents/${encodeURIComponent(agentId)}/now`, { orgId, body: now });
      if (!res.ok && res.status !== 404)
        throw new VoiceServiceError(`voice service agent now: ${res.status}`, res.status);
    },
    async mutePerson(orgId, callId, identity) {
      const res = await send("POST", `${call(callId)}/people/${encodeURIComponent(identity)}/mute`, { orgId });
      if (!res.ok && res.status !== 404)
        throw new VoiceServiceError(`voice service mute person: ${res.status}`, res.status);
    },
    async say(orgId, callId, agentId, text, voiceId, options) {
      await json("POST", `${call(callId)}/agents/${encodeURIComponent(agentId)}/say`, {
        orgId,
        body: {
          text,
          ...(voiceId ? { voiceId } : {}),
          ...(options?.unposted ? { unposted: true } : {}),
          ...(options?.askedBy ? { askedBy: options.askedBy } : {}),
        },
      });
    },
    async hasCall(orgId, callId) {
      return (await send("GET", call(callId), { orgId })).status !== 404;
    },
    async people(orgId, callId) {
      const res = await send("GET", call(callId), { orgId });
      if (res.status === 404) return 0;
      if (!res.ok) return null;
      const body = (await res.json().catch(() => null)) as { people?: unknown } | null;
      return typeof body?.people === "number" ? body.people : null;
    },
    async endCall(orgId, callId) {
      const res = await send("DELETE", call(callId), { orgId });
      if (res.status === 404) return "gone";
      if (!res.ok) throw new VoiceServiceError(`voice service end call: ${res.status}`, res.status);
      return "ended";
    },
    async startRecording(orgId, callId, input) {
      const res = await send("POST", `${call(callId)}/recordings`, { orgId, body: input });
      if (res.status === 409) {
        const body = (await res.json().catch(() => null)) as { code?: unknown } | null;
        return body?.code === "recording_off" ? "off" : "busy";
      }
      if (!res.ok) throw new VoiceServiceError(`voice service start recording: ${res.status}`, res.status);
      return "starting";
    },
    async stopRecording(orgId, callId, recordingId) {
      const res = await send("DELETE", `${call(callId)}/recordings/${encodeURIComponent(recordingId)}`, { orgId });
      if (res.status === 404) return "gone";
      if (!res.ok) throw new VoiceServiceError(`voice service stop recording: ${res.status}`, res.status);
      return "stopping";
    },
    async startSeat(orgId, callId, input) {
      const res = await send("POST", `${call(callId)}/seat`, { orgId, body: input, retry: false });
      if (res.status === 404) return "off";
      if (res.status === 409) {
        const { code } = ((await res.json().catch(() => null)) ?? {}) as { code?: unknown };
        return SEAT_REFUSALS.find((c) => c === code) ?? "seats_busy";
      }
      if (!res.ok) throw new VoiceServiceError(`voice service start seat: ${res.status}`, res.status);
      return "starting";
    },
    async endSeat(orgId, callId, seatId) {
      const res = await send("DELETE", `${call(callId)}/seat/${encodeURIComponent(seatId)}`, { orgId });
      if (res.status === 404) return "gone";
      if (!res.ok) throw new VoiceServiceError(`voice service end seat: ${res.status}`, res.status);
      return "leaving";
    },
    async writeInMeeting(orgId, callId, seatId, text) {
      const path = `${call(callId)}/seat/${encodeURIComponent(seatId)}/write`;
      const res = await send("POST", path, { orgId, body: { text }, retry: false });
      if (res.status === 404) return "gone";
      if (res.status === 409) return "closed";
      if (!res.ok) throw new VoiceServiceError(`voice service write in meeting: ${res.status}`, res.status);
      return "written";
    },
    voices: (orgId) => json("GET", "/v1/voices", { orgId }),
    async preview(orgId, voiceId, lang, pace = "normal") {
      const query = new URLSearchParams({ lang, ...(pace === "normal" ? {} : { pace }) });
      const res = await send("GET", `/v1/voices/${encodeURIComponent(voiceId)}/preview?${query}`, { orgId });
      if (res.status === 404) return null;
      if (!res.ok) throw new VoiceServiceError(`voice service preview: ${res.status}`, res.status);
      return { body: await res.arrayBuffer(), contentType: res.headers.get("content-type") ?? "audio/mpeg" };
    },
  };
}

function asJoin(raw: Record<string, unknown>): CallJoin {
  if (raw.kind !== "sfu") throw new VoiceServiceError(`voice service join: unsupported kind ${String(raw.kind)}`, 502);
  return { kind: "sfu", iceServers: (raw.iceServers ?? []) as IceServer[], expiresAt: String(raw.expiresAt ?? "") };
}

function jitter() {
  return new Promise((resolve) => setTimeout(resolve, 100 + Math.random() * 300));
}

export type FakeVoiceService = VoiceService & {
  /** Change what `config()` answers. */
  setConfig(config: VoiceServiceConfig): void;
  /** The answer `addAgent` gives from now on (the voice id stays the one asked for, or the first free word). */
  setAgentAnswer(answer: Partial<Omit<VoiceAgentAnswer, "voiceId">>): void;
  rooms: Set<string>;
  agentsIn: Map<string, Set<string>>;
  said: { callId: string; agentId: string; text: string; voiceId?: string | null; unposted?: true; askedBy?: string }[];
  /** Agents kept quiet, as `callId:agentId`. */
  quiet: Set<string>;
  /** Agents' screens turned on or off by `shareAgent`, in order. */
  shared: { callId: string; agentId: string; on: boolean }[];
  /** What `agentNow` told of the agents in a call, in order. */
  nows: VoiceAgentNow[];
  /** Microphones turned off by `mutePerson`, in order. */
  muted: { callId: string; identity: string }[];
  tokens: { callId: string; identity: string; kind: "person" | "recorder" }[];
  /** Sessions let go by `removePerson`, in order. */
  removed: { callId: string; identity: string }[];
  /** What `people` answers for an open room; unset, the service can't tell (null). */
  peopleInRoom: Map<string, number>;
  /** What `startRecording` answers from now on. */
  setRecordingAnswer(answer: "starting" | "busy" | "off"): void;
  recordings: (VoiceRecordingStart & { callId: string; stopped: boolean })[];
  /** What `startSeat` answers from now on. */
  setSeatAnswer(answer: SeatAnswer): void;
  seats: (VoiceSeatStart & { callId: string; ended: boolean })[];
  /** What was written in meetings' own chats, in order. */
  written: { seatId: string; text: string }[];
  /** Every media step asked for, in order. */
  mediaSteps: { callId: string; identity: string; op: MediaRequest["op"] }[];
  /** Each call's media list as the fake keeps it. */
  mediaLists: Map<string, CallMediaList>;
};

type FakeMediaRoom = {
  list: CallMediaList;
  sessions: Map<string, string>;
  mids: Map<string, TrackName>;
  /** Sessions another device of the same person took over. */
  replaced: Set<string>;
};

const FAKE_ANSWER: Sdp = { type: "answer", sdp: "v=0 fake answer" };
const FAKE_OFFER: Sdp = { type: "offer", sdp: "v=0 fake offer" };

/** The fake's media server: sessions per identity, the track list, canned SDP; an unknown session is a 404. */
function fakeMedia(room: FakeMediaRoom, input: MediaInput): MediaResponse {
  const { identity, request: req } = input;
  const { list } = room;
  const snapshot = () => ({
    version: list.version,
    members: [...list.members],
    tracks: list.tracks.map((t) => ({ ...t })),
    marks: { ...list.marks },
  });
  const changed = () => {
    list.version++;
    list.members = [...new Set(room.sessions.values())];
  };
  const publish = (tracks: { mid: string; name: TrackName; layers?: Layer[] }[]) => {
    for (const t of tracks) {
      room.mids.set(t.mid, t.name);
      list.tracks = list.tracks.filter((x) => !(x.identity === identity && x.name === t.name));
      list.tracks.push({ identity, name: t.name, gen: list.version + 1, muted: false, layers: t.layers ?? [] });
    }
  };
  const drop = (sessionIds: string[]) => {
    for (const sid of sessionIds) room.sessions.delete(sid);
    if (![...room.sessions.values()].includes(identity)) {
      list.tracks = list.tracks.filter((t) => t.identity !== identity);
      if (list.marks) delete list.marks[identity];
    }
  };
  const mine = [...room.sessions].filter(([, who]) => who === identity).map(([sid]) => sid);
  const replaced = () => new VoiceServiceError("taken over by another device", 409, "media_replaced");
  if (req.op === "open") {
    if (req.sessionId && room.replaced.has(req.sessionId)) throw replaced();
    for (const sid of mine) if (sid !== req.sessionId) room.replaced.add(sid);
    drop(mine);
    const sessionId = `fake-session-${crypto.randomUUID()}`;
    room.sessions.set(sessionId, identity);
    publish(req.tracks ?? []);
    changed();
    return { op: "open", sessionId, answer: req.offer ? FAKE_ANSWER : null, ...snapshot() };
  }
  if (req.op === "close") {
    drop(req.sessionId ? mine.filter((sid) => sid === req.sessionId) : mine);
    changed();
    return { op: "close" };
  }
  if (!mine.includes(req.sessionId)) {
    if (room.replaced.has(req.sessionId)) throw replaced();
    throw new VoiceServiceError("no such media session", 404, "media_gone");
  }
  switch (req.op) {
    case "publish":
      publish(req.tracks);
      changed();
      return { op: "publish", answer: FAKE_ANSWER };
    case "unpublish": {
      const names = req.mids.flatMap((mid) => room.mids.get(mid) ?? []);
      list.tracks = list.tracks.filter((t) => !(t.identity === identity && names.includes(t.name)));
      changed();
      return { op: "unpublish", answer: FAKE_ANSWER };
    }
    case "subscribe": {
      const tracks = req.tracks.map((want, i) =>
        list.tracks.some((t) => t.identity === want.identity && t.name === want.name)
          ? { identity: want.identity, name: want.name, mid: String(100 + i) }
          : { identity: want.identity, name: want.name, mid: null, error: "not_found" },
      );
      return { op: "subscribe", offer: tracks.some((t) => t.mid) ? FAKE_OFFER : null, tracks };
    }
    case "state": {
      const on = { mic: req.mic, camera: req.camera, screen: req.screen };
      for (const t of list.tracks) if (t.identity === identity) t.muted = !on[t.name];
      const hand = req.hand === undefined ? (list.marks?.[identity]?.hand ?? null) : req.hand;
      if (hand !== null || req.hand !== undefined || req.weak !== undefined)
        list.marks = { ...list.marks, [identity]: { hand, ...(req.weak ? { weak: true } : {}) } };
      changed();
      return { op: "state", ...snapshot() };
    }
    case "answer":
      return { op: "answer" };
    case "unsubscribe":
      return { op: "unsubscribe" };
    case "layer":
      return { op: "layer" };
    case "agent_camera":
      return { op: "agent_camera" };
  }
}

/** In memory, for tests: calls on for every workspace unless told otherwise. */
export function createFakeVoiceService(initial?: Partial<VoiceServiceConfig>): FakeVoiceService {
  let config: VoiceServiceConfig = { calls: "on", orgs: "all", recording: "on", ...initial };
  let recordingAnswer: "starting" | "busy" | "off" = "starting";
  let seatAnswer: SeatAnswer = "starting";
  let answer: Omit<VoiceAgentAnswer, "voiceId"> = { state: "joined", voice: "on" };
  const words: VoiceWord[] = [
    { id: "v1", word: "clear", kind: "feminine" },
    { id: "v2", word: "warm", kind: "masculine" },
    { id: "v3", word: "bright", kind: "feminine" },
  ];
  const rooms = new Map<string, FakeMediaRoom>();
  const fake: FakeVoiceService = {
    rooms: new Set(),
    agentsIn: new Map(),
    said: [],
    quiet: new Set(),
    shared: [],
    nows: [],
    muted: [],
    tokens: [],
    removed: [],
    peopleInRoom: new Map(),
    recordings: [],
    setRecordingAnswer: (next) => {
      recordingAnswer = next;
    },
    seats: [],
    written: [],
    setSeatAnswer: (next) => {
      seatAnswer = next;
    },
    mediaSteps: [],
    mediaLists: new Map(),
    setConfig: (next) => {
      config = next;
    },
    setAgentAnswer: (next) => {
      answer = { ...answer, ...next };
    },
    health: async () => ({ ok: true, version: "fake" }),
    config: async () => config,
    async createCall({ callId }) {
      fake.rooms.add(callId);
      if (!fake.agentsIn.has(callId)) fake.agentsIn.set(callId, new Set());
    },
    async token(_orgId, callId, input) {
      if (!fake.rooms.has(callId)) throw new VoiceServiceError("no such call", 404);
      fake.tokens.push({ callId, identity: input.identity, kind: input.kind });
      const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();
      return { kind: "sfu", iceServers: [{ urls: "stun:stun.example.com:3478" }], expiresAt };
    },
    async media(_orgId, callId, input) {
      if (!fake.rooms.has(callId)) throw new VoiceServiceError("no such call", 404);
      // As the service does: only a recording's viewer (`r:`) has no name.
      if (!input.name && !input.identity.startsWith("r:")) throw new VoiceServiceError("name", 400);
      fake.mediaSteps.push({ callId, identity: input.identity, op: input.request.op });
      let room = rooms.get(callId);
      if (!room) {
        room = {
          list: { version: 0, members: [], tracks: [] },
          sessions: new Map(),
          mids: new Map(),
          replaced: new Set(),
        };
        rooms.set(callId, room);
        fake.mediaLists.set(callId, room.list);
      }
      return fakeMedia(room, input);
    },
    async addAgent(_orgId, callId, input) {
      if (!fake.rooms.has(callId)) throw new VoiceServiceError("no such call", 404);
      fake.agentsIn.get(callId)?.add(input.agentId);
      const voiceId = input.voiceId ?? words.find((w) => !input.takenVoiceIds.includes(w.id))?.id ?? "v1";
      return { ...answer, voiceId };
    },
    async removeAgent(_orgId, callId, agentId) {
      fake.agentsIn.get(callId)?.delete(agentId);
    },
    async removePerson(_orgId, callId, identity) {
      fake.removed.push({ callId, identity });
    },
    async quietAgent(_orgId, callId, agentId, quiet) {
      if (!fake.agentsIn.get(callId)?.has(agentId)) throw new VoiceServiceError("no such agent in the call", 404);
      if (quiet) fake.quiet.add(`${callId}:${agentId}`);
      else fake.quiet.delete(`${callId}:${agentId}`);
    },
    async shareAgent(_orgId, callId, agentId, on) {
      if (fake.agentsIn.get(callId)?.has(agentId)) fake.shared.push({ callId, agentId, on });
    },
    async agentNow(_orgId, callId, agentId, now) {
      if (fake.agentsIn.get(callId)?.has(agentId)) fake.nows.push(now);
    },
    async mutePerson(_orgId, callId, identity) {
      fake.muted.push({ callId, identity });
    },
    async say(_orgId, callId, agentId, text, voiceId, options) {
      fake.said.push({
        callId,
        agentId,
        text,
        ...(voiceId ? { voiceId } : {}),
        ...(options?.unposted ? { unposted: true } : {}),
        ...(options?.askedBy ? { askedBy: options.askedBy } : {}),
      });
    },
    async startRecording(_orgId, callId, input) {
      if (!fake.rooms.has(callId)) throw new VoiceServiceError("no such call", 404);
      if (recordingAnswer === "starting") fake.recordings.push({ ...input, callId, stopped: false });
      return recordingAnswer;
    },
    async stopRecording(_orgId, _callId, recordingId) {
      const r = fake.recordings.find((x) => x.recordingId === recordingId);
      if (!r) return "gone";
      r.stopped = true;
      return "stopping";
    },
    async startSeat(_orgId, callId, input) {
      if (!fake.rooms.has(callId)) throw new VoiceServiceError("no such call", 404);
      if (seatAnswer === "starting") fake.seats.push({ ...input, callId, ended: false });
      return seatAnswer;
    },
    async endSeat(_orgId, _callId, seatId) {
      const seat = fake.seats.find((s) => s.seatId === seatId);
      if (!seat) return "gone";
      seat.ended = true;
      return "leaving";
    },
    async writeInMeeting(_orgId, _callId, seatId, text) {
      if (!fake.seats.some((s) => s.seatId === seatId && !s.ended)) return "gone";
      fake.written.push({ seatId, text });
      return "written";
    },
    hasCall: async (_orgId, callId) => fake.rooms.has(callId),
    people: async (_orgId, callId) => (fake.rooms.has(callId) ? (fake.peopleInRoom.get(callId) ?? null) : 0),
    async endCall(_orgId, callId) {
      const had = fake.rooms.delete(callId);
      fake.agentsIn.delete(callId);
      rooms.delete(callId);
      fake.mediaLists.delete(callId);
      return had ? "ended" : "gone";
    },
    voices: async () => words,
    preview: async (_orgId, voiceId) =>
      words.some((w) => w.id === voiceId)
        ? { body: new Uint8Array([0xff, 0xfb]).buffer, contentType: "audio/mpeg" }
        : null,
  };
  return fake;
}
