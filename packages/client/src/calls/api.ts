import { enc, type Requester } from "../api/http";
import { withoutTrailingSlashes } from "../lib/server";
import type {
  CallJoin,
  CallMediaState,
  CallMeetingCard,
  CallPace,
  CallPresence,
  CallPreviewLang,
  CallRecapCard,
  CallRecordingView,
  CallStarted,
  CallsAvailability,
  CallsRinging,
  CallTranscriptItem,
  CallView,
  CallVoiceOption,
  MediaRequest,
  MediaResponse,
  MeetingInviteAnswer,
  MeetingInviteCard,
  MeetingPlatform,
} from "./types";

/** The calls routes (ADR 0297), `/api/app/organizations/{orgId}/…`. */
export interface CallsApi {
  /** Whether calls show at all in this workspace (the voice service is set up and on for it, and it is paying). */
  available(orgId: string): Promise<CallsAvailability>;
  /** What rings me now, in any workspace of mine; `ringId`: how that ring ended too (`over`). */
  ringing(ringId?: string): Promise<CallsRinging>;
  /** Live calls in conversations I can read: the sidebar's rosters. */
  live(orgId: string): Promise<CallView[]>;
  /** Who is in a live call now; the call's channel only where I may see it (never a DM). */
  presence(orgId: string): Promise<CallPresence[]>;
  get(orgId: string, callId: string): Promise<CallView>;
  /** Starts the conversation's call, or joins the one going on. `clientId` names this tab. */
  start(orgId: string, channelId: string, clientId: string): Promise<CallStarted>;
  /** A fresh join for a call I am in (the old one expired, or the media connection dropped). */
  token(orgId: string, callId: string): Promise<CallJoin>;
  /** Signaling for the call's media on this device (SDP, subscriptions, mic/camera/screen state), for an `sfu` join. */
  media(orgId: string, callId: string, request: MediaRequest): Promise<MediaResponse>;
  /** `ago`: how long since the person left, where it is told again: a seat a device of theirs took since stays. */
  leave(orgId: string, callId: string, ago?: number): Promise<void>;
  decline(orgId: string, callId: string): Promise<void>;
  /** I spoke or pressed Stay: the call isn't idle. */
  activity(orgId: string, callId: string): Promise<void>;
  /** My microphone, camera and screen now, for the sidebars of people outside the call. */
  marks(orgId: string, callId: string, media: CallMediaState): Promise<void>;
  inviteAgent(orgId: string, callId: string, agentId: string): Promise<CallView>;
  /**
   * Rings a person into the call on every device of theirs (added to the channel first when I may add them). Someone
   * outside a direct conversation joins its call as a guest (`CallsAvailability.guests`).
   */
  invitePerson(orgId: string, callId: string, userId: string): Promise<CallView>;
  removeAgent(orgId: string, callId: string, agentId: string): Promise<CallView>;
  /** Stops an agent speaking in the call for everyone (it still listens and answers in the chat), or lets it speak. */
  quietAgent(orgId: string, callId: string, agentId: string, quiet: boolean): Promise<CallView>;
  /** Takes an agent's screen off the call for everyone, until someone asks to see it again. */
  stopAgentScreen(orgId: string, callId: string, agentId: string): Promise<CallView>;
  /** Takes a person out of the call (owners and admins; a guest, anyone of the conversation). */
  removePerson(orgId: string, callId: string, userId: string): Promise<CallView>;
  /** Turns a person's microphone off for everyone (owners and admins); they turn it back on themselves. */
  mutePerson(orgId: string, callId: string, userId: string): Promise<CallView>;
  transcript(orgId: string, callId: string): Promise<{ items: CallTranscriptItem[] }>;
  /** "Make tasks" on a recap: one task per action item, once. */
  makeTasks(orgId: string, callId: string): Promise<CallRecapCard>;
  /** "Don't call me for this", about what an agent called me for (`closed` false takes it back). */
  closeAgentCall(orgId: string, callId: string, closed: boolean): Promise<void>;
  /** Starts recording the call for everyone in it; the server refuses with the cause (`recording.*`). */
  startRecording(
    orgId: string,
    callId: string,
    input: { captions: boolean; theme: "light" | "dark" },
  ): Promise<CallRecordingView>;
  /** Stops it; a recording already stopped answers as it is. */
  stopRecording(orgId: string, callId: string, recordingId: string): Promise<CallRecordingView>;
  /** Where Lodi can join a meeting held elsewhere, from here now; empty: nowhere (a self-hosted server too). */
  meetingWays(orgId: string): Promise<{ guest: MeetingPlatform[] }>;
  /** Sends Lodi to a meeting by its link; the server refuses with the cause (`meeting.*`). */
  startMeeting(
    orgId: string,
    channelId: string,
    input: { link: string; brief?: string; fileIds?: string[] },
  ): Promise<CallMeetingCard>;
  meeting(orgId: string, meetingId: string): Promise<CallMeetingCard>;
  leaveMeeting(orgId: string, meetingId: string): Promise<CallMeetingCard>;
  /** Asks to join it once more, as a new meeting with a card of its own; only who sent it, until `againUntil`. */
  meetingAgain(orgId: string, meetingId: string): Promise<CallMeetingCard>;
  /** Shows one file to everyone in the meeting; null stops showing. */
  showInMeeting(orgId: string, meetingId: string, fileId: string | null): Promise<CallMeetingCard>;
  /** The person's answer to an invitation; one that no longer fits is refused with `meeting.invite_changed`. */
  answerMeetingInvite(orgId: string, inviteId: string, answer: MeetingInviteAnswer): Promise<MeetingInviteCard>;
  voices(orgId: string): Promise<CallVoiceOption[]>;
  /** The address of a voice's sample, for an `<audio>` (same origin on the web). */
  voicePreviewUrl(orgId: string, voiceId: string, lang: CallPreviewLang, pace?: CallPace): string;
}

const org = (orgId: string) => `/api/app/organizations/${enc(orgId)}`;

export function createCallsApi(request: Requester, options: { base?: string } = {}): CallsApi {
  const base = withoutTrailingSlashes(options.base ?? "");
  const call = (orgId: string, callId: string) => `${org(orgId)}/calls/${enc(callId)}`;
  const meeting = (orgId: string, meetingId: string) => `${org(orgId)}/meetings/${enc(meetingId)}`;
  return {
    available: (orgId) => request<CallsAvailability>(`${org(orgId)}/calls/available`),
    ringing: (ringId) => request<CallsRinging>(`/api/app/calls/ringing${ringId ? `?ring=${enc(ringId)}` : ""}`),
    live: (orgId) => request<CallView[]>(`${org(orgId)}/calls/live`),
    presence: (orgId) => request<CallPresence[]>(`${org(orgId)}/calls/presence`),
    get: (orgId, callId) => request<CallView>(call(orgId, callId)),
    start: (orgId, channelId, clientId) =>
      request<CallStarted>(`${org(orgId)}/channels/${enc(channelId)}/call`, { json: { clientId } }),
    token: (orgId, callId) => request<CallJoin>(`${call(orgId, callId)}/token`, { json: {} }),
    media: (orgId, callId, body) => request<MediaResponse>(`${call(orgId, callId)}/media/steps`, { json: body }),
    leave: (orgId, callId, ago) => request<void>(`${call(orgId, callId)}/leave`, { json: {}, query: { ago } }),
    decline: (orgId, callId) => request<void>(`${call(orgId, callId)}/decline`, { json: {} }),
    activity: (orgId, callId) => request<void>(`${call(orgId, callId)}/activity`, { json: {} }),
    marks: (orgId, callId, media) => request<void>(`${call(orgId, callId)}/media`, { json: media }),
    inviteAgent: (orgId, callId, agentId) => request<CallView>(`${call(orgId, callId)}/agents`, { json: { agentId } }),
    invitePerson: (orgId, callId, userId) => request<CallView>(`${call(orgId, callId)}/people`, { json: { userId } }),
    removeAgent: (orgId, callId, agentId) =>
      request<CallView>(`${call(orgId, callId)}/agents/${enc(agentId)}`, { method: "DELETE" }),
    quietAgent: (orgId, callId, agentId, quiet) =>
      request<CallView>(`${call(orgId, callId)}/agents/${enc(agentId)}/quiet`, { json: { quiet } }),
    stopAgentScreen: (orgId, callId, agentId) =>
      request<CallView>(`${call(orgId, callId)}/agents/${enc(agentId)}/screen`, { method: "DELETE" }),
    removePerson: (orgId, callId, userId) =>
      request<CallView>(`${call(orgId, callId)}/people/${enc(userId)}`, { method: "DELETE" }),
    mutePerson: (orgId, callId, userId) =>
      request<CallView>(`${call(orgId, callId)}/people/${enc(userId)}/mute`, { json: {} }),
    transcript: (orgId, callId) => request<{ items: CallTranscriptItem[] }>(`${call(orgId, callId)}/transcript`),
    makeTasks: (orgId, callId) => request<CallRecapCard>(`${call(orgId, callId)}/recap/tasks`, { json: {} }),
    closeAgentCall: (orgId, callId, closed) =>
      request<void>(`${call(orgId, callId)}/agent-call`, { method: "PUT", json: { closed } }),
    startRecording: (orgId, callId, input) =>
      request<CallRecordingView>(`${call(orgId, callId)}/recordings`, { json: input }),
    stopRecording: (orgId, callId, recordingId) =>
      request<CallRecordingView>(`${call(orgId, callId)}/recordings/${enc(recordingId)}`, { method: "DELETE" }),
    meetingWays: (orgId) => request<{ guest: MeetingPlatform[] }>(`${org(orgId)}/meetings/ways`),
    startMeeting: (orgId, channelId, input) =>
      request<CallMeetingCard>(`${org(orgId)}/channels/${enc(channelId)}/meetings`, { json: input }),
    meeting: (orgId, meetingId) => request<CallMeetingCard>(meeting(orgId, meetingId)),
    leaveMeeting: (orgId, meetingId) =>
      request<CallMeetingCard>(`${meeting(orgId, meetingId)}/leave`, { method: "POST" }),
    meetingAgain: (orgId, meetingId) =>
      request<CallMeetingCard>(`${meeting(orgId, meetingId)}/again`, { method: "POST" }),
    showInMeeting: (orgId, meetingId, fileId) =>
      request<CallMeetingCard>(`${meeting(orgId, meetingId)}/file`, { method: "PUT", json: { fileId } }),
    answerMeetingInvite: (orgId, inviteId, answer) =>
      request<MeetingInviteCard>(`${org(orgId)}/meeting-invites/${enc(inviteId)}`, { json: { answer } }),
    voices: (orgId) => request<CallVoiceOption[]>(`${org(orgId)}/voices`),
    voicePreviewUrl: (orgId, voiceId, lang, pace = "normal") =>
      `${base}${org(orgId)}/voices/${enc(voiceId)}/preview?lang=${lang}&pace=${pace}`,
  };
}
