import { channelTopic, recorderTopic } from "@agenteschat/adapters";
import {
  avatarFile,
  type CallsEngine,
  desktopStatus,
  listMembers,
  NotFoundError,
  RECORDER_STOP,
  recorderAgentViewer,
  recorderAuth,
  recorderFile,
  recorderMediaStep,
  recorderSession,
} from "@agenteschat/engine";
import type { OpenAPIHono } from "@hono/zod-openapi";
import { streamSSE } from "hono/streaming";
import { apiError, issueParams } from "../http/errors";
import { agentList } from "./app/agents";
import { CallMediaRequest } from "./app/call-schemas";
import type { AppDeps } from "./app/context";
import { bearer, registerViewFiles, secretKey } from "./view-files";

const PING_MS = 15_000;
const SESSIONS = { limit: 30, windowMs: 60_000 };
/** The same as a person's `…/calls/{callId}/media/steps`. */
const MEDIA_STEPS = { limit: 20, windowMs: 1000 };

/**
 * The hidden viewer that films a call (`/record/<callId>` in the web app, opened by the voice service's recorder):
 * its own routes under `/api/recorder/v1`, opened only by the recording's secret (`Authorization: Bearer`). The app's
 * cookies open nothing here, and the secret opens nothing else. It stops working once the recording stops or the call ends.
 */
export function registerRecorderRoutes(api: OpenAPIHono, deps: AppDeps) {
  const engine = (): CallsEngine => {
    const calls = deps.extras?.calls;
    if (!calls) throw new NotFoundError("Calls aren't on for this server", "call.unavailable");
    return calls;
  };

  api.get("/recorder/v1/session", async (c) => {
    c.header("Cache-Control", "no-store");
    const token = bearer(c);
    if (!(await deps.adapters.rateLimiter.consume(`recorder:${secretKey(token)}`, SESSIONS)).allowed) {
      return apiError(c, 429, "rate_limited", "Slow down");
    }
    const { recording, session, userIds, agentIds } = await recorderSession(engine(), token);
    const viewer = recording.startedByUserId;
    const people = new Set(userIds);
    const team = new Set(agentIds);
    const members = (await listMembers(deps.db, session.orgId)).filter((m) => people.has(m.userId));
    const agents = viewer ? (await agentList(deps.db, viewer, session.orgId)).filter((a) => team.has(a.id)) : [];
    // People as the tiles draw them, each photo inlined: the view reaches no other route.
    const shown = await Promise.all(
      members.map(async (m) => ({
        id: m.userId,
        name: m.name,
        image: await inlineAvatar(deps, viewer, m.userId, m.image),
      })),
    );
    return c.json({ ...session, agents, people: shown }, 200);
  });

  // An `sfu` join's signaling: the same body and answer as a person's `…/calls/{callId}/media/steps`, receive-only.
  api.post("/recorder/v1/media", async (c) => {
    c.header("Cache-Control", "no-store");
    const token = bearer(c);
    if (!(await deps.adapters.rateLimiter.consume(`recorder-media:${secretKey(token)}`, MEDIA_STEPS)).allowed) {
      return apiError(c, 429, "rate_limited", "Slow down");
    }
    const parsed = CallMediaRequest.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return apiError(c, 400, "invalid_request", issue?.message ?? "Invalid request", issueParams(issue));
    }
    return c.json(await recorderMediaStep(engine(), token, parsed.data), 200);
  });

  // An agent's computer the call shows, watch only (`/api/desktop` takes the same secret): its state, as the person
  // who started the recording would see it.
  api.get("/recorder/v1/desktop/:agentId", async (c) => {
    c.header("Cache-Control", "no-store");
    const token = bearer(c);
    if (!(await deps.adapters.rateLimiter.consume(`recorder-desktop:${secretKey(token)}`, SESSIONS)).allowed) {
      return apiError(c, 429, "rate_limited", "Slow down");
    }
    const agentId = c.req.param("agentId");
    const { userId, orgId, recording, shared, busy } = await recorderAgentViewer(engine(), token, agentId);
    const desktop = { db: deps.db, hub: deps.extras?.sandbox?.machines?.hub, streams: deps.extras?.streams };
    const status = await desktopStatus(desktop, userId, orgId, agentId, shared, false, recording);
    return c.json(busy ? { ...status, available: false, reason: "busy_elsewhere" } : status, 200);
  });

  // The live file on the call's stage: found only while an agent shows it there (`recorderFile`).
  registerViewFiles(api, deps, "recorder", async (token, fileId) => {
    const { call, file } = await recorderFile(engine(), token, fileId);
    return { orgId: call.orgId, file };
  });

  api.get("/recorder/v1/events", async (c) => {
    const calls = engine();
    const { recording, call } = await recorderAuth(calls, bearer(c));
    const pubsub = deps.adapters.pubsub;
    c.header("Cache-Control", "no-store");
    return streamSSE(c, async (stream) => {
      let done = false;
      let wake: () => void = () => {};
      const ended = new Promise<void>((resolve) => {
        wake = resolve;
      });
      const close = () => {
        done = true;
        wake();
      };
      // Writes in order; the last one (the end) is written before the stream closes.
      let written = Promise.resolve();
      const send = (event: string, data: unknown, last = false) => {
        if (done) return;
        written = written.then(() => stream.writeSSE({ event, data: JSON.stringify(data) })).then(() => {}, close);
        if (last) void written.finally(close);
      };
      // Each event's data is the same JSON a person in the call gets, `type` included.
      const offCall = pubsub.subscribe(channelTopic(call.channelId), (e) => {
        const view = e.call as { id?: string } | undefined;
        if (!e.type.startsWith("call.") || view?.id !== call.id) return;
        send("call", e, e.type === "call.ended");
      });
      const offRecorder = pubsub.subscribe(recorderTopic(call.id), (e) => {
        send(e.type, e, e.type === RECORDER_STOP);
      });
      const ping = setInterval(() => {
        if (!done) written = written.then(() => stream.write(": ping\n\n")).then(() => {}, close);
      }, PING_MS);
      stream.onAbort(close);
      send("ready", { recordingId: recording.id });
      await ended;
      clearInterval(ping);
      offCall();
      offRecorder();
    });
  });
}

/**
 * A person's uploaded photo as a `data:` URL; a sign-in provider's address stays as it is. A drawn portrait's recipe
 * (`#px=…`) stays after it, for the tile to draw the portrait as the app does.
 */
async function inlineAvatar(deps: AppDeps, viewer: string | null, userId: string, image: string | null) {
  if (!image?.startsWith("/api/app/avatars/")) return image?.startsWith("https://") ? image : null;
  if (!viewer) return null;
  const [path = "", recipe] = image.split("#", 2);
  const file = path.split("/").pop() ?? "";
  const photo = await avatarFile({ db: deps.db, blobs: deps.adapters.platformBlobs }, viewer, userId, file).catch(
    () => null,
  );
  if (!photo) return null;
  return `data:${photo.contentType};base64,${Buffer.from(photo.body).toString("base64")}${recipe ? `#${recipe}` : ""}`;
}
