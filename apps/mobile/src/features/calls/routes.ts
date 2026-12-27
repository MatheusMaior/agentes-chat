import { type CallPace, type CallsRinging, enc, type Requester } from "@agenteschat/client";
import type {
  CallJoin,
  CallLook,
  CallMedia,
  CallPresence,
  CallStart,
  CallView,
  MediaRequest,
  MediaResponse,
  TranscriptItem,
  VoiceOption,
} from "./types";

export interface AgentVoicePatch {
  voiceId?: string;
  callPace?: CallPace;
  callLook?: CallLook;
  cameraScene?: string;
  shareOffice?: boolean;
}

/** The calls routes (`/api/app/organizations/{orgId}/…`, ADR 0297). */
export interface CallsApi {
  /** `guests`: people outside a direct conversation may be invited into its call. Absent from an older server: no. */
  available(orgId: string): Promise<{ available: boolean; guests?: boolean; ownAi?: boolean }>;
  live(orgId: string): Promise<CallView[]>;
  /** Who is in a live call now; the call's channel only where I may see it (never a DM). */
  presence(orgId: string): Promise<CallPresence[]>;
  get(orgId: string, callId: string): Promise<CallView>;
  /** Starts the conversation's call, or joins the one already live there. */
  start(orgId: string, channelId: string, clientId: string): Promise<CallStart>;
  token(orgId: string, callId: string): Promise<CallJoin>;
  /** `ago`: how long since the person left, where it is told again: a seat a device of theirs took since stays. */
  leave(orgId: string, callId: string, ago?: number): Promise<void>;
  decline(orgId: string, callId: string): Promise<void>;
  /**
   * What rings me now, in any workspace of mine; `over`: how the ring asked about ended, null while it goes on. A server
   * older than it answers 404.
   */
  ringing(ringId?: string): Promise<CallsRinging>;
  activity(orgId: string, callId: string): Promise<void>;
  /** This phone's microphone, camera and screen now, for the sidebars of people outside the call. */
  marks(orgId: string, callId: string, media: CallMedia): Promise<void>;
  /** This device's media signaling for a call it is in (offers, answers, subscriptions, its state). */
  media(orgId: string, callId: string, req: MediaRequest): Promise<MediaResponse>;
  addAgent(orgId: string, callId: string, agentId: string): Promise<CallView>;
  /** Rings a person into the call on every device of theirs. */
  invitePerson(orgId: string, callId: string, userId: string): Promise<CallView>;
  removeAgent(orgId: string, callId: string, agentId: string): Promise<void>;
  /** Stops an agent speaking for everyone (it still listens and answers in the chat), or lets it speak again. */
  quietAgent(orgId: string, callId: string, agentId: string, quiet: boolean): Promise<unknown>;
  /** Takes an agent's screen off the call for everyone, until someone asks to see it again. */
  stopAgentScreen(orgId: string, callId: string, agentId: string): Promise<unknown>;
  /** Takes a person out of the call (owners and admins; a guest, anyone of the conversation). */
  removePerson(orgId: string, callId: string, userId: string): Promise<unknown>;
  /** Turns a person's microphone off for everyone (owners and admins); they turn it back on themselves. */
  mutePerson(orgId: string, callId: string, userId: string): Promise<unknown>;
  transcript(orgId: string, callId: string): Promise<{ items: TranscriptItem[] }>;
  makeTasks(orgId: string, callId: string): Promise<unknown>;
  voices(orgId: string): Promise<VoiceOption[]>;
  /** The address of a voice's short sample (audio) at a speaking pace, fetched with the session. */
  previewUrl(orgId: string, voiceId: string, lang: string, pace: CallPace): string;
  /** An agent's voice, how fast it speaks and how it reacts on camera. */
  setAgentVoice(orgId: string, agentId: string, patch: AgentVoicePatch): Promise<unknown>;
}

const org = (orgId: string) => `/api/app/organizations/${enc(orgId)}`;

/** The calls routes over `request`, a server's at `base` (`previewUrl` is an address the player fetches). */
export function callsOver(request: Requester, base: string): CallsApi {
  const call = (orgId: string, callId: string) => `${org(orgId)}/calls/${enc(callId)}`;
  return {
    available: (orgId) => request(`${org(orgId)}/calls/available`),
    live: (orgId) => request(`${org(orgId)}/calls/live`),
    presence: (orgId) => request(`${org(orgId)}/calls/presence`),
    get: (orgId, callId) => request(call(orgId, callId)),
    start: (orgId, channelId, clientId) =>
      request(`${org(orgId)}/channels/${enc(channelId)}/call`, { method: "POST", json: { clientId } }),
    token: (orgId, callId) => request(`${call(orgId, callId)}/token`, { method: "POST", json: {} }),
    leave: (orgId, callId, ago) =>
      request(`${call(orgId, callId)}/leave`, { method: "POST", json: {}, query: { ago } }),
    decline: (orgId, callId) => request(`${call(orgId, callId)}/decline`, { method: "POST", json: {} }),
    ringing: (ringId) => request(`/api/app/calls/ringing${ringId ? `?ring=${enc(ringId)}` : ""}`),
    activity: (orgId, callId) => request(`${call(orgId, callId)}/activity`, { method: "POST", json: {} }),
    marks: (orgId, callId, media) => request(`${call(orgId, callId)}/media`, { method: "POST", json: media }),
    media: (orgId, callId, req) => request(`${call(orgId, callId)}/media/steps`, { method: "POST", json: req }),
    addAgent: (orgId, callId, agentId) =>
      request(`${call(orgId, callId)}/agents`, { method: "POST", json: { agentId } }),
    invitePerson: (orgId, callId, userId) =>
      request(`${call(orgId, callId)}/people`, { method: "POST", json: { userId } }),
    removeAgent: (orgId, callId, agentId) =>
      request(`${call(orgId, callId)}/agents/${enc(agentId)}`, { method: "DELETE" }),
    quietAgent: (orgId, callId, agentId, quiet) =>
      request(`${call(orgId, callId)}/agents/${enc(agentId)}/quiet`, { method: "POST", json: { quiet } }),
    stopAgentScreen: (orgId, callId, agentId) =>
      request(`${call(orgId, callId)}/agents/${enc(agentId)}/screen`, { method: "DELETE" }),
    removePerson: (orgId, callId, userId) =>
      request(`${call(orgId, callId)}/people/${enc(userId)}`, { method: "DELETE" }),
    mutePerson: (orgId, callId, userId) =>
      request(`${call(orgId, callId)}/people/${enc(userId)}/mute`, { method: "POST", json: {} }),
    transcript: (orgId, callId) => request(`${call(orgId, callId)}/transcript`),
    makeTasks: (orgId, callId) => request(`${call(orgId, callId)}/recap/tasks`, { method: "POST", json: {} }),
    voices: (orgId) => request(`${org(orgId)}/voices`),
    previewUrl: (orgId, voiceId, lang, pace) =>
      `${base}${org(orgId)}/voices/${enc(voiceId)}/preview?lang=${enc(lang)}&pace=${pace}`,
    setAgentVoice: (orgId, agentId, patch) =>
      request(`${org(orgId)}/agents/${enc(agentId)}`, { method: "PATCH", json: patch }),
  };
}
