import { type MediaInput, VoiceServiceError } from "@agenteschat/adapters";
import { and, eq, isNull, or, schema, sql } from "@agenteschat/db";
import { ConflictError, ForbiddenError, ValidationError } from "../errors";
import { personLocale } from "../requester";
import { followAgentRing } from "./agent-rings";
import {
  type CallsDeps,
  callHere,
  MEETING_NAME,
  meetingIdentity,
  notInCall,
  outsideMeetingOf,
  PERSON_PUBLISH,
  personLeft,
  personName,
  personSeated,
  WATCH_ONLY,
} from "./calls";
import { MEETING_PUBLISH, type MeetingRow, meetingAuth } from "./meetings";
import { recorderAuth } from "./recordings";
import { JOIN_GRACE_MS, REJOIN_GRACE_MS } from "./seats";
import type { CallMediaList, MediaRequest, MediaResponse } from "./types";

const { callParticipants } = schema;

/**
 * One step of a person's media session in an `sfu` call (ADR 0298): checked here (the call is live and the person is
 * in it or on the way), then handed to the voice service, which owns the media server and refuses any track outside this call.
 * A device that can't go on learns why from the code: `call.media_gone`, nothing was heard of it for a while or the
 * service lost its session, so it joins anew by itself; `call.media_replaced`, the person's other device took the seat,
 * whether or not they are still there; `call.not_in`, they left or were taken out, or (`dropped` in its details)
 * nothing was heard of it for longer than a reconnect goes on for: joining again is the person's to choose.
 */
export async function callMediaStep(
  deps: CallsDeps,
  userId: string,
  orgId: string,
  callId: string,
  request: MediaRequest,
): Promise<MediaResponse> {
  const { call } = await callHere(deps, userId, orgId, callId);
  if (call.state !== "live") throw new ConflictError("This call has ended", "call.ended");
  const people = await deps.db
    .select({
      userId: callParticipants.userId,
      state: callParticipants.state,
      dropped: callParticipants.dropped,
      mediaSessions: callParticipants.mediaSessions,
      leftAt: callParticipants.leftAt,
      updatedAt: callParticipants.updatedAt,
    })
    .from(callParticipants)
    .where(and(eq(callParticipants.callId, call.id), eq(callParticipants.kind, "person")));
  const me = people.find((p) => p.userId === userId);
  // A join on its way (`joining`) takes its steps too: its first `open` is how it reaches the call.
  const seated = me?.state === "in" || me?.state === "joining";
  // The voice service forgets who took whose seat once it lets a silent device go: core remembers.
  const moved = !!request.sessionId && !!me?.mediaSessions && !me.mediaSessions.includes(request.sessionId);
  if (moved && (!seated || request.op === "open")) throw mediaReplaced();
  const now = (deps.now?.() ?? new Date()).getTime();
  // An app from before `dropped` joins anew at every `media_gone`, however long it slept, with its microphone as it was.
  // From the drop on: ringing the person again, or that ring missed, moves `updatedAt`.
  if (!seated && me?.dropped)
    throw now - (me.leftAt ?? me.updatedAt).getTime() <= REJOIN_GRACE_MS ? mediaGone() : longGone();
  if (!seated) throw notInCall();
  const meeting = await outsideMeetingOf(deps.db, call);
  // From before the service is asked: whoever takes a seat meanwhile may not be on the list it answers with.
  const seatedBy = new Date(now - JOIN_GRACE_MS);
  const answer = await mediaStep(deps, call, {
    identity: `u:${userId}`,
    name: await personName(deps.db, userId),
    ...(request.op === "open" ? { locale: await personLocale(deps.db, userId) } : {}),
    publish: meeting ? WATCH_ONLY : PERSON_PUBLISH,
    request,
  }).catch((error) => {
    if (moved && error instanceof ConflictError && error.code === "call.media_gone") throw mediaReplaced();
    throw error;
  });
  if (answer.op === "open") {
    await seatSession(deps, call, userId, answer.sessionId, request.sessionId);
    await personSeated(deps, call, userId);
  }
  if (answer.op === "answer" && call.agentRing?.personId === userId) await followAgentRing(deps, call.id);
  if (answer.op === "state") await clearGone(deps, call, people, answer.members, seatedBy);
  return answer;
}

/** Notes the session a device opened. One that rebuilt `replaces` while another device took the seat isn't the seat's. */
async function seatSession(
  deps: Pick<CallsDeps, "db">,
  call: { id: string },
  userId: string,
  sessionId: string,
  replaces?: string,
) {
  const { mediaSessions } = callParticipants;
  await deps.db
    .update(callParticipants)
    .set({ mediaSessions: replaces ? [replaces, sessionId] : [sessionId] })
    .where(
      and(
        eq(callParticipants.callId, call.id),
        eq(callParticipants.userId, userId),
        replaces ? or(isNull(mediaSessions), sql`${replaces} = any(${mediaSessions})`) : undefined,
      ),
    );
}

const mediaGone = () => new ConflictError("The call's media was reset, reconnecting", "call.media_gone");
const longGone = () => new ForbiddenError("You aren't in this call", "call.not_in", { dropped: true });
const mediaReplaced = () => new ConflictError("You joined this call from another device", "call.media_replaced");

/** A step of the meeting's own media session from a guest's page, opened by its secret. */
export async function guestMediaStep(deps: CallsDeps, token: string, request: MediaRequest): Promise<MediaResponse> {
  const { meeting, call } = await meetingAuth(deps, token);
  return meetingStep(deps, call, meeting, request);
}

const isAgent = (identity: string) => identity.startsWith("a:");
const agentsOnly = <T extends { identity: string }>(list: T[]) => list.filter((x) => isAgent(x.identity));

/**
 * A media list as a meeting's page gets it: the agents and itself, never who of the workspace watches. Without itself
 * it would take its own microphone as unheard after a reconnect, and send it a second time. An agent's camera is off
 * there until its mark says on: it enters the list before its marks do, and a camera with no mark counts as on.
 */
export function meetingMediaList<L extends CallMediaList>(list: L, meetingId: string): L {
  const shown = (who: string) => isAgent(who) || who === meetingIdentity(meetingId);
  const members = list.members.filter(shown);
  return {
    ...list,
    members,
    tracks: list.tracks.filter((t) => shown(t.identity)),
    marks: Object.fromEntries(members.map((who) => [who, { camera: false, ...list.marks?.[who] }])),
  };
}

/**
 * The meeting's session sends the meeting's sound and hears agents alone: what people of the workspace say in the call
 * never reaches the meeting, nor does who they are.
 */
async function meetingStep(
  deps: CallsDeps,
  call: { orgId: string; id: string },
  meeting: Pick<MeetingRow, "id">,
  request: MediaRequest,
): Promise<MediaResponse> {
  const { op } = request;
  if (op === "agent_camera" || (op === "subscribe" && agentsOnly(request.tracks).length !== request.tracks.length)) {
    throw new ForbiddenError("A meeting only hears its agent", "meeting.media");
  }
  const answer = await mediaStep(deps, call, {
    identity: meetingIdentity(meeting.id),
    name: MEETING_NAME,
    publish: MEETING_PUBLISH,
    request,
  });
  if (answer.op !== "open" && answer.op !== "state") return answer;
  return meetingMediaList(answer, meeting.id);
}

/**
 * Whoever core still has in the call but the media service doesn't, a minute after they last took a seat: they asked to
 * join again and never came back, and the service's word that they were gone, stamped before that, was passed over. Every
 * device's heartbeat brings the service's own list, where a short drop stays through its presence window.
 */
async function clearGone(
  deps: CallsDeps,
  call: Parameters<typeof personLeft>[1],
  people: { userId: string | null; state: string; updatedAt: Date }[],
  members: string[],
  seatedBy: Date,
) {
  for (const p of people)
    if (p.userId && p.state === "in" && p.updatedAt <= seatedBy && !members.includes(`u:${p.userId}`))
      await personLeft(deps, call, p.userId, "dropped", seatedBy);
}

/** The hidden recording view's media steps: receive-only, opened by the recording's secret while it is live. */
export async function recorderMediaStep(deps: CallsDeps, token: string, request: MediaRequest): Promise<MediaResponse> {
  const { recording, call } = await recorderAuth(deps, token);
  return await mediaStep(deps, call, {
    identity: `r:${recording.id}`,
    name: "",
    publish: { audio: false, video: false, screen: false },
    request,
  });
}

async function mediaStep(
  deps: CallsDeps,
  call: { orgId: string; id: string },
  input: MediaInput,
): Promise<MediaResponse> {
  try {
    return await deps.voice.media(call.orgId, call.id, input);
  } catch (error) {
    if (!(error instanceof VoiceServiceError)) throw error;
    if (error.status === 404) throw mediaGone();
    if (error.code === "media_replaced") throw mediaReplaced();
    if (error.code === "call_full") {
      throw new ConflictError("This call has as many people as it can take", "call.media_full");
    }
    if (error.status === 409) throw new ConflictError("Another media step is still running", "call.media_busy");
    if (error.status >= 400 && error.status < 500) {
      throw new ValidationError("The media server refused this step", "call.media_refused");
    }
    // The service or its media server failed (5xx) or is unreachable: `call.service_down`, the device rebuilds.
    throw error;
  }
}
