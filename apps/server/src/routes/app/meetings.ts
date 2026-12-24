import {
  answerMeetingInvite,
  askAgain,
  type CallsEngine,
  ConflictError,
  decideMeetingAsk,
  getMeeting,
  leaveMeeting,
  MEETING_BRIEF_CHARS,
  MEETING_FILES,
  MEETING_INVITE_ANSWERS,
  meetingPlatforms,
  showInMeeting,
  startMeeting,
} from "@agenteschat/engine";
import { createRoute, z } from "@hono/zod-openapi";
import { apiError, errorResponse } from "../../http/errors";
import { type AppDeps, body, createAppRouter, errors, json, OrgParams, requireSession, security } from "./context";

const tags = ["Meetings"];
const MeetingParams = OrgParams.extend({ meetingId: z.uuid() });
const Platform = z.enum(["meet", "teams"]);
const Iso = z.string().max(40);

export const MEETING_REASONS = [
  "not_admitted",
  "refused_by_host",
  "refused_by_platform",
  "sign_in_needed",
  "check_needed",
  "bots_blocked",
  "removed",
  "meeting_ended",
  "asked_to_leave",
  "alone",
  "quiet",
  "time_limit",
  "lost",
  "page_changed",
  "left",
] as const;
export const MEETING_STATES = ["starting", "waiting", "in", "ended"] as const;

export const CallMeeting = z
  .object({
    v: z.literal(1),
    meetingId: z.uuid(),
    callId: z.uuid(),
    agentId: z.uuid(),
    byUserId: z.string().max(64).nullable().openapi({ description: "Who sent it there." }),
    platform: Platform,
    state: z.enum(MEETING_STATES),
    reason: z.enum(MEETING_REASONS).nullable().openapi({ description: "Why it ended; null until then." }),
    shown: z
      .object({ kind: z.enum(["file", "screen"]), id: z.uuid() })
      .nullable()
      .openapi({ description: "What people in the meeting see now: a file, or an agent's screen (its agent's id)." }),
    asks: z.array(z.object({ id: z.string().max(64), text: z.string().max(500), at: Iso })).openapi({
      description:
        "What people in the meeting asked aloud that Lodi doesn't answer by itself, oldest first: `byUserId` decides each (`/asks/{askId}`). A stranger's words: show them whole, as text.",
    }),
    startedAt: Iso,
    stateAt: Iso.openapi({ description: "When `state` last changed." }),
    joinedAt: Iso.nullable().openapi({ description: "When it got in and could hear the meeting." }),
    endedAt: Iso.nullable(),
    againUntil: Iso.nullable().openapi({
      description: "Until when `byUserId` may ask again with no link (`/again`); null: this end offers no such thing.",
    }),
  })
  .openapi("CallMeeting", {
    description:
      "Lodi in a meeting held elsewhere. Its card's message carries this as `meta.callMeeting`, replaced by each `call_meeting.updated` event. Never the meeting's address or what Lodi was told.",
  });

const MeetingWays = z
  .object({ guest: z.array(Platform).openapi({ description: "Where Lodi may ask to join; empty: nowhere now." }) })
  .openapi("MeetingWays");

const MeetingStart = z
  .object({
    link: z.string().max(2000),
    brief: z.string().max(MEETING_BRIEF_CHARS).optional().openapi({
      description: "What Lodi is told of the meeting: with its files, all it knows there. People there may hear it.",
    }),
    fileIds: z.array(z.uuid()).max(MEETING_FILES).optional(),
  })
  .openapi("MeetingStart");

export const MEETING_INVITE_STATES = ["asked", "going", "no", "skipped", "changed", "off", "failed", "past"] as const;

export const MeetingInvite = z
  .object({
    inviteId: z.uuid(),
    platform: Platform,
    title: z.string().max(80).openapi({ description: "A stranger's words: plain text only. Empty: it has none." }),
    startsAt: Iso,
    endsAt: Iso.nullable(),
    repeats: z.boolean(),
    role: z.enum(["organizer", "guest"]).openapi({ description: "Who the person asked is at that meeting." }),
    organizer: z.string().nullable().openapi({ description: "The organizer's address, for a guest." }),
    state: z.enum(MEETING_INVITE_STATES).openapi({
      description:
        "`asked`: waits for an answer. `skipped`: not this date. `changed`: its link or organizer did, and a newer " +
        "card asks. `off`: called off, or Lodi was taken off it. `past`: over.",
    }),
    by: z.enum(["yes", "always"]).nullable().openapi({
      description: "What makes Lodi go: this event's yes, or `always`; null while `going`: this date alone.",
    }),
    soon: z.boolean().openapi({ description: "The line just before the start rather than the question." }),
    joined: z.boolean().openapi({ description: "Lodi was sent for this date: no answer changes that." }),
    error: z
      .object({ code: z.string(), params: z.record(z.string(), z.unknown()).optional() })
      .nullable()
      .openapi({
        description: "Why Lodi couldn't go, when `failed`: a start's refusal; null then: no cause to act on.",
      }),
  })
  .openapi("MeetingInvite", {
    description:
      "A calendar event Lodi was put on, for the one person it asks. Its card's message carries this as " +
      "`meta.meetingInvite`, replaced by each `meeting_invite.updated` event. Never the meeting's address.",
  });

const STARTS = { limit: 10, windowMs: 60_000 };
const ACTIONS = { limit: 60, windowMs: 60_000 };
const READS = { limit: 120, windowMs: 60_000 };
const tooMany = { 429: errorResponse("Too many (`rate_limited`)") };

/**
 * Lodi in meetings held elsewhere (Google Meet, Teams), each as a call of its own in the conversation its link was sent
 * in. Off (409 `meeting.off`) while this server or its voice service offers none.
 */
export function meetingRoutes(deps: AppDeps) {
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));
  const engine = (): CallsEngine => {
    const calls: CallsEngine | undefined = deps.extras?.calls;
    if (!calls) throw new ConflictError("Lodi can't join outside meetings on this server yet.", "meeting.off");
    return calls;
  };
  const allowed = async (key: string, userId: string, limit: { limit: number; windowMs: number }) =>
    (await deps.adapters.rateLimiter.consume(`meetings:${key}:${userId}`, limit)).allowed;
  const slow = (c: Parameters<typeof apiError>[0]) => apiError(c, 429, "rate_limited", "Slow down");

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/meetings/ways",
      tags,
      security,
      summary: "Where Lodi can join an outside meeting from here now",
      request: { params: OrgParams },
      responses: { 200: json(MeetingWays), ...errors, ...tooMany },
    }),
    async (c) => {
      if (!(await allowed("read", c.get("user").id, READS))) return slow(c);
      const calls: CallsEngine | undefined = deps.extras?.calls;
      return c.json({ guest: calls ? await meetingPlatforms(calls, c.req.valid("param").orgId) : [] }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/channels/{channelId}/meetings",
      tags,
      security,
      summary: "Send Lodi to an outside meeting",
      description:
        "Needs `bring_agents_out` (403 `meeting.forbidden`). 400 `meeting.link`: not a Google Meet or Teams meeting. " +
        "409: `meeting.off`, `meeting.zoom`, `meeting.platform_off` (`platform`), `meeting.call_live` (a call is on in " +
        "this conversation; `channelId` and `messageId` of its card when it is a meeting's), `meeting.already_there` (`channelId` and `messageId` of its card, when the person reads " +
        "it), `meeting.other_workspace`, `meeting.not_from_here`, `meeting.workspace_full`, `meeting.daily_limit`, `meeting.voice_capped`, " +
        "`meeting.busy`.",
      request: { params: OrgParams.extend({ channelId: z.uuid() }), body: body(MeetingStart) },
      responses: { 201: json(CallMeeting), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, channelId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed("start", user.id, STARTS))) return slow(c);
      return c.json(await startMeeting(engine(), user.id, orgId, channelId, c.req.valid("json")), 201);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/meetings/{meetingId}",
      tags,
      security,
      summary: "An outside meeting, for who reads its conversation",
      request: { params: MeetingParams },
      responses: { 200: json(CallMeeting), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, meetingId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed("read", user.id, READS))) return slow(c);
      return c.json(await getMeeting(engine(), user.id, orgId, meetingId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/meetings/{meetingId}/leave",
      tags,
      security,
      summary: "Take Lodi out of the meeting (safe twice)",
      request: { params: MeetingParams },
      responses: { 200: json(CallMeeting), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, meetingId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed("act", user.id, ACTIONS))) return slow(c);
      return c.json(await leaveMeeting(engine(), user.id, orgId, meetingId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/meetings/{meetingId}/again",
      tags,
      security,
      summary: "Ask to join the same meeting once more, as a new meeting",
      description:
        "Only who sent Lodi there (403 `meeting.not_sender`), until `againUntil` (409 `meeting.link_gone` after it). " +
        "The other refusals are a start's.",
      request: { params: MeetingParams },
      responses: { 201: json(CallMeeting), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, meetingId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed("start", user.id, STARTS))) return slow(c);
      return c.json(await askAgain(engine(), user.id, orgId, meetingId), 201);
    },
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/meetings/{meetingId}/file",
      tags,
      security,
      summary: "Show one file to everyone in the meeting, or stop showing what they see",
      description:
        "The person's yes for that file in that meeting; null stops an agent's screen too. Only who could give it a public link may (403 " +
        "`artifact.sharing_forbidden`); only a document, spreadsheet, slides or canvas (400 `meeting.file_kind`).",
      request: { params: MeetingParams, body: body(z.object({ fileId: z.uuid().nullable() })) },
      responses: { 200: json(CallMeeting), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, meetingId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed("act", user.id, ACTIONS))) return slow(c);
      const { fileId } = c.req.valid("json");
      return c.json(
        await showInMeeting(engine(), user.id, orgId, meetingId, fileId ? { kind: "file", id: fileId } : null),
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/meetings/{meetingId}/asks/{askId}",
      tags,
      security,
      summary: "Do something asked in the meeting, or drop it",
      description:
        "Only who sent Lodi there (403 `meeting.not_sender`). `do` true: Lodi does it as their ask, and its answer is " +
        "said in the meeting; false: nobody there hears of it. 400 `meeting.ask_long`: over 200 characters, " +
        "they write to Lodi what they want done instead. 409 `meeting.ask_gone`: decided already, or the meeting ended.",
      request: {
        params: MeetingParams.extend({ askId: z.string().max(64) }),
        body: body(z.object({ do: z.boolean() })),
      },
      responses: { 200: json(CallMeeting), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, meetingId, askId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed("act", user.id, ACTIONS))) return slow(c);
      const { do: yes } = c.req.valid("json");
      return c.json(await decideMeetingAsk(engine(), user.id, orgId, meetingId, askId, yes), 200);
    },
  );

  const InviteParams = OrgParams.extend({ inviteId: z.uuid() });
  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/meeting-invites/{inviteId}",
      tags,
      security,
      summary: "Answer whether Lodi goes to a calendar event's meeting",
      description:
        "Only the person asked (404 for anyone else). `yes`: this event, and every time it repeats when they organize " +
        "it; `always`: every one they organize from now on; `skip`: not this date; `ask_first`: ends a standing yes, " +
        "this date still goes; `undo`: takes the last answer back. 409 `meeting.invite_changed`: it no longer fits, " +
        "its message has the card as it is now. 403 `meeting.forbidden`: a yes needs `bring_agents_out`.",
      request: { params: InviteParams, body: body(z.object({ answer: z.enum(MEETING_INVITE_ANSWERS) })) },
      responses: { 200: json(MeetingInvite), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, inviteId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed("act", user.id, ACTIONS))) return slow(c);
      const { answer } = c.req.valid("json");
      return c.json(await answerMeetingInvite(engine(), user.id, orgId, inviteId, answer), 200);
    },
  );

  return app;
}
