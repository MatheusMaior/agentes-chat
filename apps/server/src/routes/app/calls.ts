import {
  type CallsEngine,
  ConflictError,
  callActivity,
  callFor,
  callPresence,
  callsAvailable,
  callToken,
  callTranscript,
  declineCall,
  ForbiddenError,
  getCall,
  getMembership,
  inviteAgent,
  leaveCall,
  liveCalls,
  makeRecapTasks,
  NotFoundError,
  removeAgent,
  startOrJoinCall,
} from "@agenteschat/engine";
import { createRoute, z } from "@hono/zod-openapi";
import { apiError, errorResponse } from "../../http/errors";
import {
  CallAgentInvite,
  CallJoin,
  CallJoined,
  CallPresence,
  CallRecapCard,
  CallStart,
  CallsAvailable,
  CallTranscript,
  CallView,
  VoiceWord,
} from "./call-schemas";
import {
  type AppDeps,
  body,
  createAppRouter,
  errors,
  json,
  noContent,
  OrgParams,
  requireSession,
  security,
} from "./context";

const tags = ["Calls"];
const ChannelParams = OrgParams.extend({ channelId: z.uuid() });
const CallParams = OrgParams.extend({ callId: z.uuid() });
const CallAgentParams = CallParams.extend({ agentId: z.uuid() });
const VoiceParams = OrgParams.extend({ voiceId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) });

const STARTS = { limit: 30, windowMs: 60_000 };
const ACTIVITY = { limit: 4, windowMs: 60_000 };
const ACTIONS = { limit: 60, windowMs: 60_000 };
const READS = { limit: 120, windowMs: 60_000 };
const tooMany = { 429: errorResponse("Too many (`rate_limited`)") };

/**
 * Calls with agents (ADR 0298): the app asks to start or join a conversation's call and gets what its media client
 * needs; the call's changes come over the socket (`call.*`). With no voice service, or a workspace it doesn't serve,
 * every route answers 409 `call.unavailable` and `GET /calls/available` says false.
 */
export function callRoutes(deps: AppDeps) {
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));
  const engine = (): CallsEngine => {
    const calls = deps.extras?.calls;
    if (!calls) throw new ConflictError("Calls can't be started in this workspace now", "call.unavailable");
    return calls;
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
      if (!calls) return c.json({ available: false }, 200);
      if (!(await getMembership(deps.db, user.id, orgId))) return c.json({ available: false }, 200);
      return c.json({ available: await callsAvailable(calls, orgId) }, 200);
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
        "`join` is what the media client connects with; ask `POST /calls/{callId}/token` for a fresh one.",
      request: { params: ChannelParams, body: body(CallStart) },
      responses: { 200: json(CallJoined), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, channelId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed("start", user.id, STARTS))) return slow(c);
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
      summary: "A call, for someone who reads its conversation",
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
      return c.json(await callToken(engine(), user.id, orgId, callId), 200);
    },
  );

  for (const [action, run, limit, summary] of [
    ["leave", leaveCall, ACTIONS, "Leave the call (it ends with its last person)"],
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
      request: { params: VoiceParams, query: z.object({ lang: z.enum(["en", "pt", "es"]).default("en") }) },
      responses: {
        200: { description: "The sample", content: { "audio/mpeg": { schema: z.any() } } },
        ...errors,
        ...tooMany,
      },
    }),
    async (c) => {
      const { orgId, voiceId } = c.req.valid("param");
      const { lang } = c.req.valid("query");
      const user = c.get("user");
      if (!(await allowed("read", user.id, READS))) return slow(c);
      await requireMember(user.id, orgId);
      const sample = await engine().voice.preview(orgId, voiceId, lang);
      if (!sample) throw new NotFoundError("No such voice", "call.voice_not_found");
      return new Response(sample.body, {
        headers: { "content-type": sample.contentType, "cache-control": "private, max-age=86400" },
      }) as never;
    },
  );

  return app;
}
