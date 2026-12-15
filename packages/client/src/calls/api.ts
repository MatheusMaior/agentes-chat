import { enc, type Requester } from "../api/http";
import { withoutTrailingSlashes } from "../lib/server";
import type {
  CallJoin,
  CallPresence,
  CallPreviewLang,
  CallRecapCard,
  CallStarted,
  CallTranscriptItem,
  CallView,
  CallVoiceOption,
} from "./types";

/** The calls routes (ADR 0297), `/api/app/organizations/{orgId}/…`. */
export interface CallsApi {
  /** Whether calls show at all in this workspace (the voice service is set up and on for it, and it is paying). */
  available(orgId: string): Promise<{ available: boolean }>;
  /** Live calls in conversations I can read: the sidebar's rosters. */
  live(orgId: string): Promise<CallView[]>;
  /** Who is in a live call now; the call's channel only where I may see it (never a DM). */
  presence(orgId: string): Promise<CallPresence[]>;
  get(orgId: string, callId: string): Promise<CallView>;
  /** Starts the conversation's call, or joins the one going on. `clientId` names this tab. */
  start(orgId: string, channelId: string, clientId: string): Promise<CallStarted>;
  /** A fresh join for a call I am in (the old one expired, or the media connection dropped). */
  token(orgId: string, callId: string): Promise<CallJoin>;
  leave(orgId: string, callId: string): Promise<void>;
  decline(orgId: string, callId: string): Promise<void>;
  /** I spoke or pressed Stay: the call isn't idle. */
  activity(orgId: string, callId: string): Promise<void>;
  inviteAgent(orgId: string, callId: string, agentId: string): Promise<CallView>;
  removeAgent(orgId: string, callId: string, agentId: string): Promise<CallView>;
  transcript(orgId: string, callId: string): Promise<{ items: CallTranscriptItem[] }>;
  /** "Make tasks" on a recap: one task per action item, once. */
  makeTasks(orgId: string, callId: string): Promise<CallRecapCard>;
  voices(orgId: string): Promise<CallVoiceOption[]>;
  /** The address of a voice's sample, for an `<audio>` (same origin on the web). */
  voicePreviewUrl(orgId: string, voiceId: string, lang: CallPreviewLang): string;
}

const org = (orgId: string) => `/api/app/organizations/${enc(orgId)}`;

export function createCallsApi(request: Requester, options: { base?: string } = {}): CallsApi {
  const base = withoutTrailingSlashes(options.base ?? "");
  const call = (orgId: string, callId: string) => `${org(orgId)}/calls/${enc(callId)}`;
  return {
    available: (orgId) => request<{ available: boolean }>(`${org(orgId)}/calls/available`),
    live: (orgId) => request<CallView[]>(`${org(orgId)}/calls/live`),
    presence: (orgId) => request<CallPresence[]>(`${org(orgId)}/calls/presence`),
    get: (orgId, callId) => request<CallView>(call(orgId, callId)),
    start: (orgId, channelId, clientId) =>
      request<CallStarted>(`${org(orgId)}/channels/${enc(channelId)}/call`, { json: { clientId } }),
    token: (orgId, callId) => request<CallJoin>(`${call(orgId, callId)}/token`, { json: {} }),
    leave: (orgId, callId) => request<void>(`${call(orgId, callId)}/leave`, { json: {} }),
    decline: (orgId, callId) => request<void>(`${call(orgId, callId)}/decline`, { json: {} }),
    activity: (orgId, callId) => request<void>(`${call(orgId, callId)}/activity`, { json: {} }),
    inviteAgent: (orgId, callId, agentId) => request<CallView>(`${call(orgId, callId)}/agents`, { json: { agentId } }),
    removeAgent: (orgId, callId, agentId) =>
      request<CallView>(`${call(orgId, callId)}/agents/${enc(agentId)}`, { method: "DELETE" }),
    transcript: (orgId, callId) => request<{ items: CallTranscriptItem[] }>(`${call(orgId, callId)}/transcript`),
    makeTasks: (orgId, callId) => request<CallRecapCard>(`${call(orgId, callId)}/recap/tasks`, { json: {} }),
    voices: (orgId) => request<CallVoiceOption[]>(`${org(orgId)}/voices`),
    voicePreviewUrl: (orgId, voiceId, lang) => `${base}${org(orgId)}/voices/${enc(voiceId)}/preview?lang=${lang}`,
  };
}
