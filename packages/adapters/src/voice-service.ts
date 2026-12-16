/**
 * The voice service for calls (ADR 0298): a separate server that hosts the calls' media, gives agents a voice and
 * hears what is said. Core talks to it over HTTP with `VOICE_SERVICE_URL` + `VOICE_SERVICE_TOKEN`, and holds none of
 * its media secrets: it asks for a room per call and a join token per person.
 */

import { withoutTrailingSlashes } from "./product-analytics";

export type VoiceServiceConfig = { calls: "off" | "on"; orgs: "all" | string[] };

/** What an app needs to join a call's room. `expiresAt` is ISO time. */
export type VoiceJoin = { url: string; token: string; expiresAt: string };

export type CallLook = "calm" | "natural" | "expressive";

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
  locale: string;
};

/** `joining`: no slot free yet, the agent joins on its own when one frees. `capped`: no voice left this month. */
export type VoiceAgentAnswer = { state: "joined" | "joining"; voice: "on" | "capped"; voiceId: string };

/** `also`: other voice ids that sound as this one does for the workspace, listed under it. */
export type VoiceWord = { id: string; word: string; also?: string[] };

export class VoiceServiceError extends Error {
  constructor(
    message: string,
    /** The service's HTTP status; 0 when it couldn't be reached. */
    readonly status: number,
  ) {
    super(message);
    this.name = "VoiceServiceError";
  }
}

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
      kind: "person";
      publish: { audio: boolean; video: boolean; screen: boolean };
    },
  ): Promise<VoiceJoin>;
  addAgent(orgId: string, callId: string, input: VoiceAgentJoin): Promise<VoiceAgentAnswer>;
  removeAgent(orgId: string, callId: string, agentId: string): Promise<void>;
  /** Speaks a finished run's reply in the call when the room goes quiet. */
  say(orgId: string, callId: string, agentId: string, text: string): Promise<void>;
  /**
   * Whether the service still holds the call's room (`GET /v1/calls/{callId}`). Anything but a clear 404 counts as
   * yes: a call is never ended on a doubt.
   */
  hasCall(orgId: string, callId: string): Promise<boolean>;
  /** Ends the call for everyone. `gone`: the service had no such room. */
  endCall(orgId: string, callId: string): Promise<"ended" | "gone">;
  /** The voices a workspace's agents can have: the service may give each workspace its own engine and list. */
  voices(orgId: string): Promise<VoiceWord[]>;
  /** A short sample of a voice as that workspace's agents would sound (`audio/mpeg`); null when there is no such voice. */
  preview(orgId: string, voiceId: string, lang: string): Promise<{ body: ArrayBuffer; contentType: string } | null>;
}

const TIMEOUT_MS = 5000;

export function createVoiceService(options: {
  url?: string;
  token?: string;
  fetch?: typeof fetch;
}): VoiceService | null {
  if (!options.url || !options.token) return null;
  const base = withoutTrailingSlashes(options.url);
  const token = options.token;
  const http = options.fetch ?? fetch;

  async function send(method: string, path: string, init: { orgId?: string; body?: unknown } = {}) {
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
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch (err) {
        if (attempt === 0) {
          await jitter();
          continue;
        }
        throw new VoiceServiceError(`voice service unreachable: ${(err as Error).message}`, 0);
      }
      if (res.status >= 500 && attempt === 0) {
        await jitter();
        continue;
      }
      return res;
    }
  }

  async function json<T>(method: string, path: string, init: { orgId?: string; body?: unknown } = {}): Promise<T> {
    const res = await send(method, path, init);
    if (!res.ok) throw new VoiceServiceError(`voice service ${method} ${path}: ${res.status}`, res.status);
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
    token: (orgId, callId, input) => json("POST", `${call(callId)}/tokens`, { orgId, body: input }),
    addAgent: (orgId, callId, input) => json("POST", `${call(callId)}/agents`, { orgId, body: input }),
    async removeAgent(orgId, callId, agentId) {
      const res = await send("DELETE", `${call(callId)}/agents/${encodeURIComponent(agentId)}`, { orgId });
      if (!res.ok && res.status !== 404)
        throw new VoiceServiceError(`voice service remove agent: ${res.status}`, res.status);
    },
    async say(orgId, callId, agentId, text) {
      await json("POST", `${call(callId)}/agents/${encodeURIComponent(agentId)}/say`, { orgId, body: { text } });
    },
    async hasCall(orgId, callId) {
      return (await send("GET", call(callId), { orgId })).status !== 404;
    },
    async endCall(orgId, callId) {
      const res = await send("DELETE", call(callId), { orgId });
      if (res.status === 404) return "gone";
      if (!res.ok) throw new VoiceServiceError(`voice service end call: ${res.status}`, res.status);
      return "ended";
    },
    voices: (orgId) => json("GET", "/v1/voices", { orgId }),
    async preview(orgId, voiceId, lang) {
      const res = await send(
        "GET",
        `/v1/voices/${encodeURIComponent(voiceId)}/preview?lang=${encodeURIComponent(lang)}`,
        { orgId },
      );
      if (res.status === 404) return null;
      if (!res.ok) throw new VoiceServiceError(`voice service preview: ${res.status}`, res.status);
      return { body: await res.arrayBuffer(), contentType: res.headers.get("content-type") ?? "audio/mpeg" };
    },
  };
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
  said: { callId: string; agentId: string; text: string }[];
  tokens: { callId: string; identity: string }[];
};

/** In memory, for tests and the picture builds: calls on for every workspace unless told otherwise. */
export function createFakeVoiceService(initial?: Partial<VoiceServiceConfig>): FakeVoiceService {
  let config: VoiceServiceConfig = { calls: "on", orgs: "all", ...initial };
  let answer: Omit<VoiceAgentAnswer, "voiceId"> = { state: "joined", voice: "on" };
  const words: VoiceWord[] = [
    { id: "v1", word: "clear" },
    { id: "v2", word: "warm" },
    { id: "v3", word: "bright" },
  ];
  const fake: FakeVoiceService = {
    rooms: new Set(),
    agentsIn: new Map(),
    said: [],
    tokens: [],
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
      fake.tokens.push({ callId, identity: input.identity });
      return {
        url: "wss://media.example.com",
        token: `fake-token-${callId}-${input.identity}`,
        expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
      };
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
    async say(_orgId, callId, agentId, text) {
      fake.said.push({ callId, agentId, text });
    },
    hasCall: async (_orgId, callId) => fake.rooms.has(callId),
    async endCall(_orgId, callId) {
      const had = fake.rooms.delete(callId);
      fake.agentsIn.delete(callId);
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
