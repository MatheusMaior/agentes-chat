import { channelTopic, recorderTopic } from "@agenteschat/adapters";
import {
  type CallMediaList,
  type CallsEngine,
  desktopStatus,
  guestMediaStep,
  MEETING_CHANGED,
  meetingAgent,
  meetingAgentViewer,
  meetingAuth,
  meetingCard,
  meetingFile,
  meetingMediaList,
  meetingSession,
  NotFoundError,
  UnauthorizedError,
} from "@agenteschat/engine";
import type { OpenAPIHono } from "@hono/zod-openapi";
import { streamSSE } from "hono/streaming";
import { apiError, issueParams } from "../http/errors";
import { CallMediaRequest } from "./app/call-schemas";
import type { AppDeps } from "./app/context";
import { bearer, registerViewFiles, secretKey } from "./view-files";

const PING_MS = 15_000;
const SESSIONS = { limit: 30, windowMs: 60_000 };
/** The page asks about the screen it shows every few seconds, from two places. */
const SCREEN_READS = { limit: 60, windowMs: 60_000 };
const MEDIA_STEPS = { limit: 20, windowMs: 1000 };

/**
 * The page a guest in an outside meeting plays into it (`/meeting/<id>` in the web app, opened by the voice service):
 * its own routes under `/api/meeting/v1`, opened only by the meeting's secret (`Authorization: Bearer`). Cookies open
 * nothing here, and the secret opens nothing else. It names nobody of the workspace but the agent, and stops working
 * once the meeting or its call ends.
 */
export function registerMeetingRoutes(api: OpenAPIHono, deps: AppDeps) {
  const engine = (): CallsEngine => {
    const calls = deps.extras?.calls;
    if (!calls) throw new NotFoundError("Calls aren't on for this server", "call.unavailable");
    return calls;
  };
  const allowed = async (key: string, token: string, limit: { limit: number; windowMs: number }) =>
    (await deps.adapters.rateLimiter.consume(`meeting-${key}:${secretKey(token)}`, limit)).allowed;

  api.use("/meeting/v1/*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    await next();
  });

  api.get("/meeting/v1/session", async (c) => {
    const token = bearer(c);
    if (!(await allowed("session", token, SESSIONS))) return apiError(c, 429, "rate_limited", "Slow down");
    return c.json(await meetingSession(engine(), token), 200);
  });

  api.post("/meeting/v1/media", async (c) => {
    const token = bearer(c);
    if (!(await allowed("media", token, MEDIA_STEPS))) return apiError(c, 429, "rate_limited", "Slow down");
    const parsed = CallMediaRequest.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return apiError(c, 400, "invalid_request", issue?.message ?? "Invalid request", issueParams(issue));
    }
    return c.json(await guestMediaStep(engine(), token, parsed.data), 200);
  });

  // The file people in the meeting see now, for its page alone (`meetingFile`), and the agents at work in it.
  registerViewFiles(api, deps, "meeting", async (token, fileId) => {
    const { call, file } = await meetingFile(engine(), token, fileId);
    return { orgId: call.orgId, file };
  });
  api.get("/meeting/v1/agents/:agentId", async (c) => {
    const token = bearer(c);
    if (!(await allowed("agent", token, SESSIONS))) return apiError(c, 429, "rate_limited", "Slow down");
    return c.json(await meetingAgent(engine(), token, c.req.param("agentId")), 200);
  });

  // The agent's screen people in the meeting see now, watch only (`/api/desktop` takes the same secret). It says only
  // whether it can be seen: never who else watches or drives it, or what its computer lacks.
  api.get("/meeting/v1/desktop/:agentId", async (c) => {
    const token = bearer(c);
    if (!(await allowed("desktop", token, SCREEN_READS))) return apiError(c, 429, "rate_limited", "Slow down");
    const agentId = c.req.param("agentId");
    const { userId, orgId, recording, shared, busy } = await meetingAgentViewer(engine(), token, agentId);
    const desktop = { db: deps.db, hub: deps.extras?.sandbox?.machines?.hub, streams: deps.extras?.streams };
    const status = await desktopStatus(desktop, userId, orgId, agentId, shared, false, recording);
    return c.json(
      {
        available: status.available && !busy,
        reason: busy ? "busy_elsewhere" : status.reason,
        detail: null,
        running: status.running,
        startedAt: null,
        controllerUserId: null,
        controlShared: false,
        handoff: null,
        viewers: 0,
        canControl: false,
        controlRefusal: null,
        held: status.held,
        browserOnDesktop: status.browserOnDesktop,
      },
      200,
    );
  });

  // `ready`, then `meeting` each time it changes (a file shown, its end), what its agent's voice and face do (`call`),
  // and `ended` last. Each one's data says its `type`, as the recording view's do.
  api.get("/meeting/v1/events", async (c) => {
    const token = bearer(c);
    if (!(await allowed("session", token, SESSIONS))) return apiError(c, 429, "rate_limited", "Slow down");
    const { call, meeting } = await meetingAuth(engine(), token);
    return streamSSE(c, async (stream) => {
      const ended = Promise.withResolvers<void>();
      let written = Promise.resolve();
      const send = (event: string, data: unknown) => {
        written = written.then(() => stream.writeSSE({ event, data: JSON.stringify(data) })).catch(ended.resolve);
      };
      const end = () => {
        send("ended", { type: "ended" });
        void written.finally(ended.resolve);
      };
      const offMeeting = deps.adapters.pubsub.subscribe(recorderTopic(call.id), (e) => {
        if (e.type === "call.media") {
          return send("call", { ...e, list: meetingMediaList(e.list as CallMediaList, meeting.id) });
        }
        if (e.type === "call.room") return send("call", e);
        if (e.type !== MEETING_CHANGED) return;
        send("meeting", e);
        if ((e.meeting as { state?: string }).state === "ended") end();
      });
      const offCall = deps.adapters.pubsub.subscribe(channelTopic(call.channelId), (e) => {
        if (e.type === "call.ended" && (e.call as { id?: string } | undefined)?.id === call.id) end();
      });
      const ping = setInterval(() => {
        written = written.then(() => stream.write(": ping\n\n")).then(() => {}, ended.resolve);
      }, PING_MS);
      stream.onAbort(ended.resolve);
      // Read again now that it listens: a change just before that is in it, and an end just before it isn't missed.
      // Only a refusal is the end: after a read that failed, the page asks again.
      const now = await meetingAuth(engine(), token).catch((error) => {
        if (error instanceof UnauthorizedError) end();
        else ended.resolve();
      });
      if (now) send("ready", { type: MEETING_CHANGED, meeting: meetingCard(now.meeting) });
      await ended.promise;
      clearInterval(ping);
      offMeeting();
      offCall();
    });
  });
}
