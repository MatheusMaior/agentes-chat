import {
  agentCallsOn,
  type CallsEngine,
  ConflictError,
  callActivity,
  callFor,
  callMedia,
  callMediaStep,
  callPresence,
  callsAvailable,
  callsOnOwnAi,
  callsRinging,
  callToken,
  callTranscript,
  closeAgentCall,
  declineCall,
  ForbiddenError,
  getCall,
  getMembership,
  guestsAvailable,
  inviteAgent,
  invitePerson,
  leaveCall,
  liveCalls,
  makeRecapTasks,
  mutePerson,
  NotFoundError,
  notePhoneJoinsCalls,
  quietAgent,
  recordingAvailable,
  removeAgent,
  removePerson,
  startOrJoinCall,
  startRecording,
  stopAgentScreen,
  stopRecording,
} from "@agenteschat/engine";
import { createRoute, z } from "@hono/zod-openapi";
import { apiError, errorResponse } from "../../http/errors";
import {
  AgentCallClosed,
  CallAgentInvite,
  CallAgentQuiet,
  CallJoin,
  CallJoined,
  CallMedia,
  CallMediaRequest,
  CallMediaResponse,
  CallPace,
  CallPersonInvite,
  CallPresence,
  CallRecapCard,
  CallRecording,
  CallRecordingStart,
  CallStart,
  CallsAvailable,
  CallsRinging,
  CallTranscript,
  CallView,
  VoiceWord,
} from "./call-schemas";
import {
  APP_CLIENT_HEADER,
  type AppDeps,
  body,
  createAppRouter,
  errors,
  joinsCalls,
  json,
  MOBILE_CLIENT,
  noContent,
  OrgParams,
  requireSession,
  security,
} from "./context";

const tags = ["Calls"];
const ChannelParams = OrgParams.extend({ channelId: z.uuid() });
const CallParams = OrgParams.extend({ callId: z.uuid() });
const CallAgentParams = CallParams.extend({ agentId: z.uuid() });
// The voice service takes only these in a person's identity (`u:<userId>`).
const CallPersonParams = CallParams.extend({ userId: z.string().regex(/^[A-Za-z0-9_-]{1,62}$/) });
const RecordingParams = CallParams.extend({ recordingId: z.uuid() });
const VoiceParams = OrgParams.extend({ voiceId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) });

const STARTS = { limit: 30, windowMs: 60_000 };
const ACTIVITY = { limit: 4, windowMs: 60_000 };
const ACTIONS = { limit: 60, windowMs: 60_000 };
const MEDIA = { limit: 120, windowMs: 60_000 };
const READS = { limit: 120, windowMs: 60_000 };
/** A limit of its own: each device of the person may ask every second while a call rings them. */
const RINGING = { limit: 300, windowMs: 60_000 };
const RECORDS = { limit: 6, windowMs: 60_000 };
const MEDIA_STEPS = { limit: 20, windowMs: 1000 };
const tooMany = { 429: errorResponse("Too many (`rate_limited`)") };

/**
 * Calls with agents (ADR 0298): the app asks to start or join a conversation's call and gets what its media client
 * needs; the call's changes come over the socket (`call.*`). With no voice service, or a workspace it doesn't serve,
 * every route answers 409 `call.unavailable` and `GET /calls/available` says false.
 */
export function callRoutes(deps: AppDeps) {
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));
  app.use("/calls/ringing", requireSession(deps.auth));
  const engine = (): CallsEngine => {
    const calls = deps.extras?.calls;
    if (!calls) throw new ConflictError("Calls can't be started in this workspace now", "call.unavailable");
    return calls;
  };
  // A phone app from before the forwarding unit's call client hears of no calls, and is told to update if it asks.
  const updateFirst = (headers: Headers) => {
    if (!joinsCalls(headers))
      throw new ConflictError("Update the agentes.chat app on this phone to join calls", "app.update_required");
  };
  const allowed = async (key: string, userId: string, limit: { limit: number; windowMs: number }) =>
    (await deps.adapters.rateLimiter.consume(`calls:${key}:${userId}`, limit)).allowed;
  const slow = (c: Parameters<typeof apiError>[0]) => apiError(c, 429, "rate_limited", "Slow down");
  const requireMember = async (userId: string, orgId: string) => {
    if (!(await getMembership(deps.db, userId, orgId)))
      throw new ForbiddenError("You are not a member of this organization");
  };

  app.openapi(
    createRoute({
      method: "get",
      path: "/calls/ringing",
      tags,
      security,
      summary: "The calls ringing the person now, in any workspace of theirs",
      description:
        "For an app that opened or came back mid-ring, or that can't hold a socket: the socket says the same as " +
        "`call.ring` and `call.ring_over`, on every workspace's connection.",
      request: {
        query: z.object({
          ring: z.uuid().optional().openapi({ description: "A ring to ask about: `over` says how it ended." }),
        }),
      },
      responses: { 200: json(CallsRinging), ...errors, ...tooMany },
    }),
    async (c) => {
      const user = c.get("user");
      if (!(await allowed("ringing", user.id, RINGING))) return slow(c);
      const calls = deps.extras?.calls ?? { db: deps.db };
      return c.json(await callsRinging(calls, user.id, c.req.valid("query").ring), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/calls/available",
      tags,
      security,
      summary: "Whether calls can be started in this workspace now",
      request: { params: OrgParams },
      responses: { 200: json(CallsAvailable), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed("read", user.id, READS))) return slow(c);
      const calls = deps.extras?.calls;
      const none = { available: false, recording: false, guests: false, ownAi: false, agentCalls: false };
      if (!calls || !joinsCalls(c.req.raw.headers)) return c.json(none, 200);
      // Each app asks this when it opens: a phone updated since it last registered its push rings from now on.
      if (c.req.header(APP_CLIENT_HEADER) === MOBILE_CLIENT) await notePhoneJoinsCalls(deps.db, user.id);
      if (!(await getMembership(deps.db, user.id, orgId))) return c.json(none, 200);
      const available = await callsAvailable(calls, orgId);
      return c.json(
        {
          available,
          recording: available && (await recordingAvailable(calls)),
          guests: available && (await guestsAvailable(calls)),
          ownAi: available && (await callsOnOwnAi(calls, orgId)),
          agentCalls: await agentCallsOn(calls, orgId),
        },
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/calls/live",
      tags,
      security,
      summary: "The live calls in the conversations the person reads (the sidebar's rosters)",
      request: { params: OrgParams },
      responses: { 200: json(z.array(CallView).max(500)), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed("read", user.id, READS))) return slow(c);
      const calls = deps.extras?.calls;
      if (!calls) return c.json([], 200);
      await requireMember(user.id, orgId);
      return c.json(await liveCalls(calls, user.id, orgId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/calls/presence",
      tags,
      security,
      summary: 'Who is in a live call now (the members\' "In a call" line), naming only calls the person may see',
      request: { params: OrgParams },
      responses: { 200: json(z.array(CallPresence).max(2000)), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed("read", user.id, READS))) return slow(c);
      const calls = deps.extras?.calls;
      if (!calls) return c.json([], 200);
      await requireMember(user.id, orgId);
      return c.json(await callPresence(calls, user.id, orgId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/channels/{channelId}/call",
      tags,
      security,
      summary: "Start the conversation's call, or join the one going on",
      description:
        "A new call in a DM rings the other people in it (`call.ringing` on their topic) and invites the DM's agent. " +
        "`join` is what the media client connects with; ask `POST /calls/{callId}/token` for a fresh one. " +
        "409 `app.update_required` (here and there): a phone app too old to join calls, which `GET /calls/available` " +
        "tells none.",
      request: { params: ChannelParams, body: body(CallStart) },
      responses: { 200: json(CallJoined), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, channelId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed("start", user.id, STARTS))) return slow(c);
      updateFirst(c.req.raw.headers);
      const out = await startOrJoinCall(engine(), user.id, orgId, channelId);
      deps.wakeWorkers?.();
      return c.json(out, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/calls/{callId}",
      tags,
      security,
      summary: "A call, for someone who reads its conversation or, while it is live, its guest",
      request: { params: CallParams },
      responses: { 200: json(CallView), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, callId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed("read", user.id, READS))) return slow(c);
      return c.json(await getCall(engine(), user.id, orgId, callId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/calls/{callId}/token",
      tags,
      security,
      summary: "A fresh join for the call: to rejoin, or before the last one expires",
      request: { params: CallParams },
      responses: { 200: json(CallJoin), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, callId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed("start", user.id, STARTS))) return slow(c);
      updateFirst(c.req.raw.headers);
      return c.json(await callToken(engine(), user.id, orgId, callId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/calls/{callId}/media/steps",
      tags,
      security,
      summary: "One step of this device's media session in an `sfu` call",
      description:
        "Only for someone in the call. Each device runs its steps one at a time: `open` (a session, with the first " +
        "tracks), `publish` / `unpublish`, `subscribe` (answers an offer the device answers with `answer`), " +
        "`unsubscribe`, `layer`, `state` (what is on, every 10 s too: it keeps the device in the call), `close`. " +
        "409 `call.media_gone`: its session was lost, or nothing was heard of it for a while: ask for a new token and " +
        "open a new session (with `sessionId`, the one it replaces). 409 `call.media_busy`: a " +
        "step of this session is still running. 409 `call.media_replaced`: this person's newer device took the call, " +
        "so this one stops. 403 `call.not_in`: they left, or were taken out, or nothing was heard of it for minutes " +
        "(`params.dropped`). 409 `call.media_full`: the call can't take more people.",
      request: { params: CallParams, body: body(CallMediaRequest) },
      responses: { 200: json(CallMediaResponse), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, callId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed("media-steps", user.id, MEDIA_STEPS))) return slow(c);
      return c.json(await callMediaStep(engine(), user.id, orgId, callId, c.req.valid("json")), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/calls/{callId}/leave",
      tags,
      security,
      summary: "Leave the call (it ends with its last person)",
      request: {
        params: CallParams,
        query: z.object({
          ago: z.coerce.number().int().min(0).max(86_400_000).optional().openapi({
            description:
              "Told again after no answer: how long ago the first was sent, in milliseconds. A seat taken since stays.",
          }),
        }),
      },
      responses: { ...noContent, ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, callId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed("leave", user.id, ACTIONS))) return slow(c);
      await leaveCall(engine(), user.id, orgId, callId, c.req.valid("query").ago);
      deps.wakeWorkers?.();
      return c.body(null, 204);
    },
  );

  for (const [action, run, limit, summary] of [
    ["decline", declineCall, ACTIONS, "Decline a call that rings you"],
    ["activity", callActivity, ACTIVITY, "Say you're still there: you spoke, or pressed Stay"],
  ] as const) {
    app.openapi(
      createRoute({
        method: "post",
        path: `/organizations/{orgId}/calls/{callId}/${action}`,
        tags,
        security,
        summary,
        request: { params: CallParams },
        responses: { ...noContent, ...errors, ...tooMany },
      }),
      async (c) => {
        const { orgId, callId } = c.req.valid("param");
        const user = c.get("user");
        if (!(await allowed(action, user.id, limit))) return slow(c);
        await run(engine(), user.id, orgId, callId);
        deps.wakeWorkers?.();
        return c.body(null, 204);
      },
    );
  }

  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/calls/{callId}/agent-call",
      tags,
      security,
      summary: "Don't call me for this: no agent calls you again about what this call was for",
      description:
        "For the person an agent called. A new call you ask for still rings. The messages of the call say so in " +
        "`meta.agentCall`, and `agent_call.updated` tells the other devices.",
      request: { params: CallParams, body: body(AgentCallClosed) },
      responses: { ...noContent, ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, callId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed("agent-call", user.id, ACTIONS))) return slow(c);
      const { closed } = c.req.valid("json");
      await closeAgentCall({ db: deps.db, pubsub: deps.adapters.pubsub }, user.id, orgId, callId, closed);
      return c.body(null, 204);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/calls/{callId}/media",
      tags,
      security,
      summary: "Say what your microphone, camera and screen do now in the call",
      description: "The sidebar shows it to people outside the call. Sent by the device on each change.",
      request: { params: CallParams, body: body(CallMedia) },
      responses: { ...noContent, ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, callId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed("media", user.id, MEDIA))) return slow(c);
      await callMedia(engine(), user.id, orgId, callId, c.req.valid("json"));
      return c.body(null, 204);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/calls/{callId}/agents",
      tags,
      security,
      summary: "Bring an agent into the call",
      description:
        "The same rules as talking to the agent here. An agent that isn't in the channel is added only for someone who " +
        "may place it there (else 403 `call.agent_not_member`). It may answer `joining`: it joins in a moment.",
      request: { params: CallParams, body: body(CallAgentInvite) },
      responses: { 200: json(CallView), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, callId } = c.req.valid("param");
      const { agentId } = c.req.valid("json");
      const user = c.get("user");
      if (!(await allowed("agents", user.id, ACTIONS))) return slow(c);
      return c.json(await inviteAgent(engine(), user.id, orgId, callId, agentId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/calls/{callId}/people",
      tags,
      security,
      summary: "Ring a person into the call",
      description:
        "It rings on every device of theirs, like a DM's call (`call.ringing` on their topic, a push to their phones). " +
        "In a DM, its own people, and where `GET /calls/available` says `guests`, anyone else of the workspace as a guest " +
        "of the live call, who gets nothing of the conversation (403 `call.guest_invite`: a guest brings nobody). In a channel, who may post there; someone who isn't in it is added first, " +
        "only by someone who may add members (else 403 `call.person_not_member`).",
      request: { params: CallParams, body: body(CallPersonInvite) },
      responses: { 200: json(CallView), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, callId } = c.req.valid("param");
      const { userId } = c.req.valid("json");
      const user = c.get("user");
      if (!(await allowed("people", user.id, ACTIONS))) return slow(c);
      const out = await invitePerson(engine(), user.id, orgId, callId, userId);
      deps.wakeWorkers?.();
      return c.json(out, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/organizations/{orgId}/calls/{callId}/agents/{agentId}",
      tags,
      security,
      summary: "Take an agent out of the call",
      request: { params: CallAgentParams },
      responses: { 200: json(CallView), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, callId, agentId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed("agents", user.id, ACTIONS))) return slow(c);
      return c.json(await removeAgent(engine(), user.id, orgId, callId, agentId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/calls/{callId}/agents/{agentId}/quiet",
      tags,
      security,
      summary: "Stop an agent speaking in the call, or let it speak again",
      description: "Quiet, it still listens and answers in the chat. The same people who may take it out may quiet it.",
      request: { params: CallAgentParams, body: body(CallAgentQuiet) },
      responses: { 200: json(CallView), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, callId, agentId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed("agents", user.id, ACTIONS))) return slow(c);
      const { quiet } = c.req.valid("json");
      return c.json(await quietAgent(engine(), user.id, orgId, callId, agentId, quiet), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/organizations/{orgId}/calls/{callId}/agents/{agentId}/screen",
      tags,
      security,
      summary: "Stop showing an agent's screen in the call",
      description:
        "Anyone in the call may, for everyone; it stays off until someone asks to see it again. Never asks its computer. 409 `call.ended`, `call.agent_not_in_call`, 403 `call.not_in`.",
      request: { params: CallAgentParams },
      responses: { 200: json(CallView), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, callId, agentId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed("agents", user.id, ACTIONS))) return slow(c);
      return c.json(await stopAgentScreen(engine(), user.id, orgId, callId, agentId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/organizations/{orgId}/calls/{callId}/people/{userId}",
      tags,
      security,
      summary: "Take a person out of the call (owners and admins; a guest, anyone of the conversation)",
      request: { params: CallPersonParams },
      responses: { 200: json(CallView), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, callId, userId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed("people", user.id, ACTIONS))) return slow(c);
      return c.json(await removePerson(engine(), user.id, orgId, callId, userId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/calls/{callId}/people/{userId}/mute",
      tags,
      security,
      summary: "Turn off a person's microphone for everyone (owners and admins)",
      description: "They turn it back on themselves.",
      request: { params: CallPersonParams },
      responses: { 200: json(CallView), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, callId, userId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed("people", user.id, ACTIONS))) return slow(c);
      return c.json(await mutePerson(engine(), user.id, orgId, callId, userId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/calls/{callId}/recordings",
      tags,
      security,
      summary: "Record the call: everyone in it is told, and the video is saved in its conversation",
      description:
        "Answers `starting`; `call.recording` (`started`) on each person's topic says filming began. Only someone in the " +
        "call whose role holds `record_calls` (else 403 `call.not_in`, `recording.forbidden`). 409 `recording.already` " +
        "(`params.recordingId`: the one running), `recording.busy`, `recording.off`, `recording.storage_unsupported`, " +
        "`recording.storage_full`.",
      request: { params: CallParams, body: body(CallRecordingStart) },
      responses: { 202: json(CallRecording), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, callId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed("record", user.id, RECORDS))) return slow(c);
      const recording = await startRecording(engine(), user.id, orgId, callId, c.req.valid("json"));
      deps.wakeWorkers?.();
      return c.json(recording, 202);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/organizations/{orgId}/calls/{callId}/recordings/{recordingId}",
      tags,
      security,
      summary: "Stop recording the call (safe twice); the video is saved in its conversation",
      request: { params: RecordingParams },
      responses: { 200: json(CallRecording), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, callId, recordingId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed("record", user.id, RECORDS))) return slow(c);
      const recording = await stopRecording(engine(), user.id, orgId, callId, recordingId);
      deps.wakeWorkers?.();
      return c.json(recording, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/calls/{callId}/transcript",
      tags,
      security,
      summary: "What was said in the call, for someone who reads its conversation",
      request: { params: CallParams },
      responses: { 200: json(CallTranscript), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, callId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed("read", user.id, READS))) return slow(c);
      await callFor(deps, user.id, orgId, callId);
      return c.json({ items: await callTranscript(deps.db, orgId, callId) }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/calls/{callId}/recap/tasks",
      tags,
      security,
      summary: "Make a task of each action item on the call's recap (once)",
      description: "A second press, from any device, gets the card the first one made.",
      request: { params: CallParams },
      responses: { 200: json(CallRecapCard), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, callId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed("tasks", user.id, ACTIONS))) return slow(c);
      return c.json(await makeRecapTasks({ db: deps.db, pubsub: deps.adapters.pubsub }, user.id, orgId, callId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/voices",
      tags,
      security,
      summary: "The voices an agent can have in calls",
      request: { params: OrgParams },
      responses: { 200: json(z.array(VoiceWord).max(200)), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed("read", user.id, READS))) return slow(c);
      await requireMember(user.id, orgId);
      return c.json(await engine().voice.voices(orgId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/voices/{voiceId}/preview",
      tags,
      security,
      summary: "A short sample of a voice",
      request: {
        params: VoiceParams,
        query: z.object({ lang: z.enum(["en", "pt", "es"]).default("en"), pace: CallPace.default("normal") }),
      },
      responses: {
        200: { description: "The sample", content: { "audio/mpeg": { schema: z.any() } } },
        ...errors,
        ...tooMany,
      },
    }),
    async (c) => {
      const { orgId, voiceId } = c.req.valid("param");
      const { lang, pace } = c.req.valid("query");
      const user = c.get("user");
      if (!(await allowed("read", user.id, READS))) return slow(c);
      await requireMember(user.id, orgId);
      const sample = await engine().voice.preview(orgId, voiceId, lang, pace);
      if (!sample) throw new NotFoundError("No such voice", "call.voice_not_found");
      return new Response(sample.body, {
        headers: { "content-type": sample.contentType, "cache-control": "private, max-age=86400" },
      }) as never;
    },
  );

  return app;
}
