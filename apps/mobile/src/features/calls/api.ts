import { type ApiClient, createRequester, enc } from "@agenteschat/client";
import { authedFetch } from "@/lib/auth";
import { serverUrl } from "@/lib/server";
import type { CallJoin, CallLook, CallPresence, CallStart, CallView, TranscriptItem, VoiceOption } from "./types";

/** The calls routes (`/api/app/organizations/{orgId}/…`, ADR 0297). */
export interface CallsApi {
  available(orgId: string): Promise<{ available: boolean }>;
  live(orgId: string): Promise<CallView[]>;
  /** Who is in a live call now; the call's channel only where I may see it (never a DM). */
  presence(orgId: string): Promise<CallPresence[]>;
  get(orgId: string, callId: string): Promise<CallView>;
  /** Starts the conversation's call, or joins the one already live there. */
  start(orgId: string, channelId: string, clientId: string): Promise<CallStart>;
  token(orgId: string, callId: string): Promise<CallJoin>;
  leave(orgId: string, callId: string): Promise<void>;
  decline(orgId: string, callId: string): Promise<void>;
  activity(orgId: string, callId: string): Promise<void>;
  addAgent(orgId: string, callId: string, agentId: string): Promise<CallView>;
  removeAgent(orgId: string, callId: string, agentId: string): Promise<void>;
  transcript(orgId: string, callId: string): Promise<{ items: TranscriptItem[] }>;
  makeTasks(orgId: string, callId: string): Promise<unknown>;
  voices(orgId: string): Promise<VoiceOption[]>;
  /** The address of a voice's short sample (audio), fetched with the session. */
  previewUrl(orgId: string, voiceId: string, lang: string): string;
  /** An agent's voice and how it reacts on camera. */
  setAgentVoice(orgId: string, agentId: string, patch: { voiceId?: string; callLook?: CallLook }): Promise<unknown>;
}

const org = (orgId: string) => `/api/app/organizations/${enc(orgId)}`;

/** The calls over the app's own session, for a server whose shared client doesn't carry them yet. */
function httpCalls(): CallsApi {
  const request = createRequester({ baseUrl: serverUrl(), fetch: (url, init) => authedFetch(url, init) });
  const call = (orgId: string, callId: string) => `${org(orgId)}/calls/${enc(callId)}`;
  return {
    available: (orgId) => request(`${org(orgId)}/calls/available`),
    live: (orgId) => request(`${org(orgId)}/calls/live`),
    presence: (orgId) => request(`${org(orgId)}/calls/presence`),
    get: (orgId, callId) => request(call(orgId, callId)),
    start: (orgId, channelId, clientId) =>
      request(`${org(orgId)}/channels/${enc(channelId)}/call`, { method: "POST", json: { clientId } }),
    token: (orgId, callId) => request(`${call(orgId, callId)}/token`, { method: "POST", json: {} }),
    leave: (orgId, callId) => request(`${call(orgId, callId)}/leave`, { method: "POST", json: {} }),
    decline: (orgId, callId) => request(`${call(orgId, callId)}/decline`, { method: "POST", json: {} }),
    activity: (orgId, callId) => request(`${call(orgId, callId)}/activity`, { method: "POST", json: {} }),
    addAgent: (orgId, callId, agentId) =>
      request(`${call(orgId, callId)}/agents`, { method: "POST", json: { agentId } }),
    removeAgent: (orgId, callId, agentId) =>
      request(`${call(orgId, callId)}/agents/${enc(agentId)}`, { method: "DELETE" }),
    transcript: (orgId, callId) => request(`${call(orgId, callId)}/transcript`),
    makeTasks: (orgId, callId) => request(`${call(orgId, callId)}/recap/tasks`, { method: "POST", json: {} }),
    voices: (orgId) => request(`${org(orgId)}/voices`),
    previewUrl: (orgId, voiceId, lang) =>
      `${serverUrl()}${org(orgId)}/voices/${enc(voiceId)}/preview?lang=${enc(lang)}`,
    setAgentVoice: (orgId, agentId, patch) =>
      request(`${org(orgId)}/agents/${enc(agentId)}`, { method: "PATCH", json: patch }),
  };
}

/** The shared client's calls when it has them, else the app's own requests to the same routes. */
export function callsApiOf(api: ApiClient): CallsApi {
  return (api as ApiClient & { calls?: CallsApi }).calls ?? httpCalls();
}
