import {
  applySeatEvent,
  applyVoiceEvents,
  type CallRoomEvent,
  type CallsEngine,
  outsideContext,
  recordingUpload,
  relayRoomEvents,
  safeEqual,
  seatPeople,
  toldToHide,
  toldToLeave,
  type VoiceEvent,
  voiceChat,
  voiceContext,
  voiceControl,
  voiceHandoff,
  voicePace,
  voiceReply,
  voiceWarm,
  voiceWho,
} from "@agenteschat/engine";
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { apiError, domainErrorResponse, errorResponse, routeOf, validationHook } from "../http/errors";
import type { Logger } from "../logger";
import { json } from "../routes/app/context";
import {
  VoiceChat,
  VoiceContext,
  VoiceControl,
  VoiceEvents,
  VoiceHandoff,
  VoiceKept,
  VoiceOk,
  VoicePosted,
  VoiceRecordingUpload,
  VoiceRecordingUploadUrl,
  VoiceReply,
  VoiceRoom,
  VoiceWarm,
  VoiceWho,
  VoiceWhoAnswer,
} from "./schemas";

export const VOICE_PREFIX = "/api/voice/v1";

const tags = ["Voice"];
const errors = {
  400: errorResponse("Invalid request"),
  401: errorResponse("Missing or wrong bridge token"),
  403: errorResponse("Not allowed (`call.agent_not_in`, `call.speaker`)"),
  404: errorResponse("No such call (`call.not_found`)"),
  409: errorResponse(
    "The call ended (`call.ended`); no answer on who answers (`call.who_failed`, `call.who_off`); the agent's own AI can't answer " +
      "(`call.ai`, on `/reply` alone, before any word: `params.ai` is why, `params.say` the line to say for it, empty for " +
      "none, `params.forYou` whether it is only for the speaker)",
  ),
};
const body = <T extends z.ZodType>(schema: T) => ({ required: true, content: { "application/json": { schema } } });

/**
 * The voice service's way back in (ADR 0298): what it heard and saw in calls, and an agent's spoken answers, behind
 * `VOICE_BRIDGE_TOKEN`. Served only by the operator listener, never by `createApp`; no other token opens it and this
 * one opens nothing else. Each call is logged (method, route, status), never its content.
 */
export function createVoiceBridgeApp(calls: CallsEngine, token: string, version: string, log?: Logger) {
  const api = new OpenAPIHono({ defaultHook: validationHook() });
  api.openAPIRegistry.registerComponent("securitySchemes", "voice", {
    type: "http",
    scheme: "bearer",
    description: "This server's `VOICE_BRIDGE_TOKEN`. It opens only these routes.",
  });
  api.use("*", async (c, next) => {
    try {
      await next();
    } finally {
      log?.info("voice bridge call", { method: c.req.method, route: routeOf(c), status: c.res?.status ?? 500 });
    }
  });
  api.use("*", async (c, next) => {
    const header = c.req.header("authorization") ?? "";
    const given = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    if (!safeEqual(given, token)) return apiError(c, 401, "unauthorized", "Missing or wrong bridge token");
    await next();
  });

  api.openapi(
    createRoute({
      method: "post",
      path: "/events",
      tags,
      summary: "What happened in calls: who came and went, agents' states, activity, what was said, rooms closed",
      description: "Each event is safe to send twice. Up to 200 a request, applied in order.",
      request: { body: body(VoiceEvents) },
      responses: { 200: json(VoiceOk), ...errors },
    }),
    async (c) => {
      const { events } = c.req.valid("json");
      await applyVoiceEvents(calls, events.filter((e) => !e.type.startsWith("seat")) as VoiceEvent[]);
      // After what was said: a meeting's end closes its call, which its last words come before.
      for (const event of events) {
        if (event.type === "seat") await applySeatEvent(calls, event);
        else if (event.type === "seat_people") {
          // Counts alone, never who: they say whether people there can prove who they are, and what it costs them.
          const seen = await seatPeople(calls, event);
          if (seen) log?.info("meeting proof", seen);
        } else if (event.type === "agent_state" && event.state === "left" && event.reason === "asked_to_leave")
          await toldToLeave(calls, event);
        else if (event.type === "media" && "identity" in event && event.screenAsked && event.screenOn === false)
          await toldToHide(calls, event);
      }
      // A line's numbers (an agent's voice, model, first audio and playout gaps; the media path's packets, loss,
      // jitter and round trip), for reading a glitch back by call and speaker: never its words.
      for (const event of events) {
        if (event.type !== "utterances") continue;
        for (const item of event.items) {
          if (!item.stats) continue;
          log?.info("voice line", {
            ...item.stats,
            callId: event.callId,
            speaker: item.speaker,
            startMs: item.startMs,
            ms: item.endMs - item.startMs,
            lang: item.lang,
            mark: item.mark ?? null,
          });
        }
      }
      return c.json({ ok: true as const }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: "post",
      path: "/room",
      tags,
      summary: "What the agents in a call show live: faces, captions, what they are doing",
      description:
        "Passed on to each person in the call (`call.room` on their own topic), never stored. Events from anyone but " +
        "an agent in the call are dropped; an ended call drops them all.",
      request: { body: body(VoiceRoom) },
      responses: { 200: json(VoiceOk), ...errors },
    }),
    async (c) => {
      const { callId, events } = c.req.valid("json");
      await relayRoomEvents(calls, callId, events as CallRoomEvent[]);
      return c.json({ ok: true as const }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: "get",
      path: "/calls/{callId}/context",
      tags,
      summary: "What an agent needs to speak in the call",
      request: {
        params: z.object({ callId: z.uuid() }),
        query: z.object({ agentId: z.uuid() }),
      },
      responses: { 200: json(VoiceContext), ...errors },
    }),
    async (c) => {
      const { callId } = c.req.valid("param");
      const { agentId } = c.req.valid("query");
      const outside = await outsideContext(calls, callId, agentId);
      return c.json(outside ?? (await voiceContext(calls, callId, agentId)), 200);
    },
  );

  api.openapi(
    createRoute({
      method: "post",
      path: "/reply",
      tags,
      summary: "An agent's spoken answer, streamed as it is written",
      description:
        'NDJSON: one `{"delta":"…"}` line per piece of text, then `{"done":true,"costNanoUsd":n}` ' +
        "(0 when the agent's own AI answered); " +
        "the first also has `screen`: whether the agent's screen can show in the call now (as in its context, which " +
        "a person's permission or switch may have changed since it joined); " +
        'a failure after the first line ends with `{"error":"<code>"}`. Refused before any line when the call ' +
        "isn't live, the agent isn't in it, or the workspace can't work now.",
      request: { body: body(VoiceReply) },
      responses: {
        200: { description: "NDJSON lines", content: { "application/x-ndjson": { schema: z.string() } } },
        ...errors,
      },
    }),
    async (c) => {
      const input = c.req.valid("json");
      const encoder = new TextEncoder();
      // The service hangs up when someone talks over the agent: the model call stops with it.
      const hangUp = new AbortController();
      let controller!: ReadableStreamDefaultController<Uint8Array>;
      const stream = new ReadableStream<Uint8Array>({
        start: (ctl) => {
          controller = ctl;
        },
        cancel: () => hangUp.abort(),
      });
      const line = (o: object) => {
        if (hangUp.signal.aborted) return;
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(o)}\n`));
        } catch {}
      };
      let spoke!: () => void;
      const firstWord = new Promise<void>((resolve) => {
        spoke = resolve;
      });
      let first = true;
      // Before the first word there is no stream to cancel yet: the request itself tells the service hung up.
      const signal = AbortSignal.any([hangUp.signal, c.req.raw.signal]);
      const reply = voiceReply(calls, { ...input, signal }, (delta, screen) => {
        spoke();
        line({ delta, ...(first ? { screen } : {}) });
        first = false;
      });
      // A refusal before the first word (an ended call, an agent not in it, a held workspace) answers as an error.
      await Promise.race([firstWord, reply]);
      void reply
        .then(
          ({ costNanoUsd }) => line({ done: true, costNanoUsd }),
          (error) => line({ error: (error as { code?: string }).code ?? "reply_failed" }),
        )
        .finally(() => {
          try {
            controller.close();
          } catch {}
        });
      return new Response(stream, {
        headers: { "content-type": "application/x-ndjson", "cache-control": "no-store" },
      }) as never;
    },
  );

  api.openapi(
    createRoute({
      method: "post",
      path: "/warm",
      tags,
      summary: "An agent will speak in the call, or no longer: its own AI is made ready, or let go",
      description:
        "Answered at once. An agent whose AI can't get ready is found out by its first answer (`call.ai`), never here.",
      request: { body: body(VoiceWarm) },
      responses: { 200: json(VoiceOk), ...errors },
    }),
    async (c) => {
      await voiceWarm(calls, c.req.valid("json"));
      return c.json({ ok: true as const }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: "post",
      path: "/who",
      tags,
      summary: "Which agents answer a person's turn, in order",
      description:
        "An agent's own AI reads the turn, what was said before it and who is in the call, or a rule picks where none " +
        "can. Where the switch leaves the workspace out, the model `VOICE_WHO_MODEL` names does, recorded as router " +
        "usage. Answers 409 (`call.who_failed`) when it can't answer in time: nobody answers that turn.",
      request: { body: body(VoiceWho) },
      responses: { 200: json(VoiceWhoAnswer), ...errors },
    }),
    async (c) => {
      const input = c.req.valid("json");
      const asked = performance.now();
      const result = await voiceWho(calls, { ...input, signal: c.req.raw.signal });
      // The pick behind a turn no agent answered: the judge's "nobody" from here, or a drop on the service's side.
      log?.info("voice who", {
        callId: input.callId,
        answer: result.answer,
        aside: "aside" in result ? result.aside : undefined,
        reason: result.reason,
        ms: Math.round(performance.now() - asked),
      });
      return c.json(result, 200);
    },
  );

  api.openapi(
    createRoute({
      method: "post",
      path: "/handoff",
      tags,
      summary:
        "Real work asked for out loud: the agent's own run in the call's conversation, for the person who said it, its answer spoken when it ends",
      request: { body: body(VoiceHandoff) },
      responses: { 200: json(VoicePosted), ...errors },
    }),
    async (c) => c.json(await voiceHandoff(calls, c.req.valid("json")), 200),
  );

  api.openapi(
    createRoute({
      method: "post",
      path: "/chat",
      tags,
      summary: "An agent's short written answer in the call's conversation",
      request: { body: body(VoiceChat) },
      responses: { 200: json(VoicePosted), ...errors },
    }),
    async (c) => c.json(await voiceChat(calls, c.req.valid("json")), 200),
  );

  api.openapi(
    createRoute({
      method: "post",
      path: "/control",
      tags,
      summary:
        "A call control an agent moves when someone asks it out loud: start or stop the recording, invite someone, stop its work, keep its pace",
      description:
        "Moves as the person who asked, with their permissions: a refusal (`recording.forbidden`, `call.invitee_not_found`, " +
        "…) comes back with a message the agent can say. Starting a recording already on, or stopping one that is off or work already over, is done. `pace` answers `kept`: false when who asked can't change the agent, so it holds for this call alone.",
      request: { body: body(VoiceControl) },
      responses: { 200: json(z.union([VoiceOk, VoiceKept])), ...errors },
    }),
    async (c) => {
      const { action, pace, ...by } = c.req.valid("json");
      if (action === "pace" && pace) return c.json({ kept: await voicePace(calls, { ...by, pace }) }, 200);
      if (action !== "pace") await voiceControl(calls, { ...by, action });
      return c.json({ ok: true as const }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: "post",
      path: "/recordings/{recordingId}/upload",
      tags,
      summary: "Where to put a recording's video: one presigned PUT straight to the workspace's bucket",
      description:
        "Valid for an hour; asking again signs the same key. 409 `recording.not_uploading` once the recording is ready " +
        "or failed, `storage.full` when the workspace has no room for it.",
      request: { params: z.object({ recordingId: z.uuid() }), body: body(VoiceRecordingUpload) },
      responses: { 200: json(VoiceRecordingUploadUrl), ...errors },
    }),
    async (c) => {
      const { recordingId } = c.req.valid("param");
      return c.json(await recordingUpload(calls, recordingId, c.req.valid("json")), 200);
    },
  );

  api.doc31("/openapi.json", {
    openapi: "3.1.0",
    info: {
      title: "agentes.chat voice bridge",
      version,
      description:
        "For the voice service that hosts calls with agents (ADR 0298): what it heard and saw in calls, and the agents' spoken answers through the Model Gateway.",
    },
    servers: [{ url: VOICE_PREFIX }],
    security: [{ voice: [] }],
  });

  const app = new OpenAPIHono();
  app.onError((error, c) => {
    const mapped = domainErrorResponse(error, c);
    if (mapped) return mapped;
    log?.error("unhandled error", { method: c.req.method, route: routeOf(c), status: 500, error, stack: error.stack });
    return apiError(c, 500, "internal_error", "Something went wrong on our side");
  });
  app.route(VOICE_PREFIX, api);
  app.notFound((c) => apiError(c, 404, "not_found", "Route not found"));
  return app;
}
