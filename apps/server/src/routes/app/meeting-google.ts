import {
  type CallsEngine,
  dropMeetingGoogle,
  type MeetingGoogleDeps,
  meetingGoogle,
  meetingGoogleOffer,
  NotFoundError,
  skipMeetingGoogle,
  startMeetingGoogle,
} from "@agenteschat/engine";
import { createRoute, z } from "@hono/zod-openapi";
import { errorResponse } from "../../http/errors";
import { type AppDeps, body, createAppRouter, errors, json, noContent, requireSession, security } from "./context";

const tags = ["Account"];
const PATH = "/me/meeting-google";

/** What connecting a Google account for meetings needs; null: this server signs nobody in with Google or asks it nothing. */
export function meetingGoogleDeps({ db, config, adapters, extras }: AppDeps): MeetingGoogleDeps | null {
  const calls: CallsEngine | undefined = extras?.calls;
  const { GOOGLE_CLIENT_ID: id, GOOGLE_CLIENT_SECRET: secret } = config;
  if (!calls?.meetings?.google || !id || !secret) return null;
  return {
    db,
    calls,
    client: { id, secret },
    publicUrl: config.PUBLIC_URL,
    emails: adapters.email.delivers === true,
    ...(extras?.http ? { http: extras.http } : {}),
  };
}

const MeetingGoogle = z
  .object({
    available: z.boolean().openapi({ description: "Whether this server can connect one. False: show nothing of it." }),
    signsIn: z.boolean().openapi({ description: "I sign in with Google: that account is known already." }),
    email: z.string().nullable().openapi({ description: "The account I connected, shown to me alone. Null: none." }),
    offer: z.boolean().openapi({
      description:
        "Whether to offer it beside a Google Meet: nothing tells who I am there, and I put it off once at most.",
    }),
  })
  .openapi("MeetingGoogle");

const MeetingCall = z.object({ orgId: z.uuid(), callId: z.uuid() });

/** The Google account people are known by in an outside Google Meet (ADR 0298): theirs, for all their workspaces. */
export function meetingGoogleRoutes(deps: AppDeps) {
  const { db } = deps;
  const app = createAppRouter(deps);
  app.use(PATH, requireSession(deps.auth));
  app.use(`${PATH}/*`, requireSession(deps.auth));

  app.openapi(
    createRoute({
      method: "get",
      path: PATH,
      tags,
      security,
      summary: "How Lodi knows me in a Google Meet",
      responses: { 200: json(MeetingGoogle), ...errors },
    }),
    async (c) => {
      const available = meetingGoogleDeps(deps) !== null;
      const mine = await meetingGoogle(db, c.get("user").id);
      return c.json({ ...mine, available, offer: available && mine.offer }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: PATH,
      tags,
      security,
      summary: "Connect a Google account Lodi knows me by in meetings",
      description:
        "Google's page to open, where I choose the account. It is never a way to sign in. It comes back as a connector's sign-in does (`GET /connectors/oauth/callback`, or `POST /organizations/{orgId}/connectors/oauth/complete` for the phone app and the desktop app's window), with `connected=meeting-google`, or `connector_error=meeting_google.taken` when the account is somebody's I share a workspace with.",
      request: {
        body: body(z.object({ orgId: z.uuid(), returnTo: z.string().max(500).optional() })),
      },
      responses: {
        200: json(z.object({ authorizeUrl: z.string() })),
        ...errors,
        404: errorResponse("This server can't connect one (`meeting_google.off`)"),
      },
    }),
    async (c) => {
      const ready = meetingGoogleDeps(deps);
      if (!ready) throw new NotFoundError("This server can't connect a Google account", "meeting_google.off");
      return c.json(await startMeetingGoogle(ready, c.get("user").id, c.req.valid("json")), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: PATH,
      tags,
      security,
      summary: "Unlink the Google account I connected for meetings",
      responses: { 204: noContent[204], ...errors },
    }),
    async (c) => {
      await dropMeetingGoogle(db, c.get("user").id);
      deps.wakeWorkers?.();
      return c.body(null, 204);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: `${PATH}/offer`,
      tags,
      security,
      summary: "Which card of a Google Meet offers me one",
      description:
        "While Lodi is on it, the meeting's, for who sent the link. For a week after, the one it left, for who may have " +
        "been somebody Lodi didn't recognise there. Null says nothing of why.",
      request: { query: MeetingCall },
      responses: { 200: json(z.object({ on: z.enum(["meeting", "recap"]).nullable() })), ...errors },
    }),
    async (c) => {
      const calls = meetingGoogleDeps(deps)?.calls;
      const on = calls ? await meetingGoogleOffer(calls, c.get("user").id, c.req.valid("query")) : null;
      return c.json({ on }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: `${PATH}/skip`,
      tags,
      security,
      summary: "Not now: the second time, it is offered no more beside a meeting",
      description: "With the call of the meeting it was offered beside, that one's offer is closed on all my devices.",
      request: { query: MeetingCall.partial() },
      responses: { 204: noContent[204], ...errors },
    }),
    async (c) => {
      const { orgId, callId } = c.req.valid("query");
      await skipMeetingGoogle(db, c.get("user").id, orgId && callId ? { orgId, callId } : undefined);
      return c.body(null, 204);
    },
  );
  return app;
}
