import {
  pushLocale,
  WATCH_CHAT_MESSAGES,
  WATCH_CHATS_MAX,
  WATCH_NOW_MAX,
  WATCH_PEOPLE_MAX,
  WATCH_TEAM_MAX,
  watchChatOf,
  watchSnapshotOf,
} from "@agenteschat/engine";
import { createRoute, z } from "@hono/zod-openapi";
import { type AppDeps, createAppRouter, errors, json, requireSession, security } from "./context";

const Look = z.object({
  color: z.string().openapi({ description: 'A preset ("sky", "violet"…) or a custom "#rrggbb".' }),
  eyes: z.string().openapi({ description: 'Its eye style ("round", "dots", "wide", "happy", "sleepy").' }),
  accessory: z
    .string()
    .openapi({ description: 'What it wears ("none", "hat", "crown"…); a build that doesn\'t draw one shows none.' }),
});

const WatchItem = z
  .object({
    kind: z.enum(["working", "paused", "approval", "question", "secret"]).openapi({
      description: "Work the person is behind (`paused`: waiting for a limit to reset), or a request waiting on them.",
    }),
    agentId: z.uuid(),
    agentName: z.string(),
    orgId: z.uuid(),
    where: z.string().openapi({ description: '"#channel", or the workspace\'s name.' }),
    channelId: z.uuid().nullable(),
    threadId: z.uuid().nullable(),
    messageId: z.uuid().nullable(),
    since: z.number().openapi({ description: "Since when, ms since the epoch." }),
    resumesAt: z.number().nullable(),
    line: z.string().openapi({ description: "The agent's line, in the person's language." }),
    look: Look,
    approval: z.object({ id: z.uuid(), title: z.string(), why: z.string(), expiresAt: z.number() }).nullable().openapi({
      description:
        "An approval to decide (`POST …/approvals/{id}/approve` or `refuse`). Null on one decided on the phone: one that has to be read first, or an email with files.",
    }),
  })
  .openapi("WatchItem");

const WatchAgent = z
  .object({
    id: z.uuid(),
    orgId: z.uuid(),
    name: z.string(),
    role: z.string(),
    look: Look,
    presence: z.enum(["online", "busy", "away", "out", "offline"]),
    working: z.boolean(),
    line: z.string().nullable(),
    activeAt: z.number().nullable(),
  })
  .openapi("WatchAgent");

const Photo = z.string().nullable().openapi({
  description: "A photo: an app path (`/api/app/avatars/…`, read with the session) or an outside address.",
});

const WatchOrg = z
  .object({
    id: z.uuid(),
    name: z.string(),
    logo: z.string().nullable().openapi({ description: "Its logo (`/api/app/org-logos/…`); null: its initial." }),
    accent: z.string().nullable().openapi({ description: 'Its accent ("#rrggbb"); null: neutral.' }),
  })
  .openapi("WatchOrg");

const WatchPerson = z
  .object({
    id: z.string(),
    orgId: z.uuid(),
    name: z.string(),
    photo: Photo,
    presence: z.enum(["online", "away", "busy", "out", "offline"]),
    status: z.string().nullable().openapi({ description: "What they wrote about what they do, the emoji first." }),
    dmId: z.uuid().nullable().openapi({ description: "Your DM with them, once there is one." }),
    unread: z.number(),
    line: z.string().nullable().openapi({ description: "Their last message in the DM, while unread." }),
    lastAt: z.number().nullable(),
  })
  .openapi("WatchPerson");

const Media = z.enum(["gif", "sticker", "voice"]).nullable();

const WatchChat = z
  .object({
    id: z.uuid(),
    orgId: z.uuid(),
    kind: z.enum(["channel", "dm"]),
    name: z.string().openapi({ description: '"#channel", or who the DM is with.' }),
    with: z
      .object({ type: z.enum(["person", "agent"]), id: z.string(), look: Look.nullable(), photo: Photo })
      .nullable(),
    unread: z.number(),
    mentions: z.number(),
    muted: z.boolean(),
    last: z
      .object({
        author: z.string().openapi({ description: "Who wrote it; empty when you did." }),
        mine: z.boolean(),
        text: z.string(),
        media: Media,
        at: z.number(),
      })
      .nullable(),
  })
  .openapi("WatchChat");

const WatchMessage = z
  .object({
    id: z.uuid(),
    author: z.object({
      type: z.enum(["person", "agent", "app"]),
      id: z.string().nullable(),
      name: z.string(),
      look: Look.nullable(),
      photo: Photo,
    }),
    mine: z.boolean(),
    clientId: z
      .string()
      .nullable()
      .openapi({ description: "Yours: the id it was sent with (a voice message sent from the watch is found by it)." }),
    text: z.string().openapi({ description: "Its words in markdown, cut at a length a wrist reads." }),
    media: Media,
    files: z.number(),
    at: z.number(),
  })
  .openapi("WatchMessage");

/**
 * The Apple Watch app's one read (ADR 0279): what waits on the person and the work they are behind in every workspace
 * (the Live Activity's list), the agents they can talk to, the other people and their conversations; and one
 * conversation, as a wrist reads it. Everything else it does goes through the routes the phone uses: deciding an
 * approval, opening a DM, posting to a conversation and marking it read.
 */
export function watchRoutes(deps: AppDeps) {
  const app = createAppRouter(deps);
  app.use("/watch", requireSession(deps.auth));
  app.use("/watch/*", requireSession(deps.auth));

  app.openapi(
    createRoute({
      method: "get",
      path: "/watch",
      tags: ["Watch"],
      security,
      summary: "What your Apple Watch shows: requests waiting on you, your agents at work, people and conversations",
      description: `In every workspace you read, worded in the request's \`Accept-Language\`: up to ${WATCH_NOW_MAX} requests and works (requests first, one per agent, as the Live Activity); up to ${WATCH_TEAM_MAX} agents per workspace you can talk to, at work first; up to ${WATCH_PEOPLE_MAX} other people per workspace, who wrote to you first; and up to ${WATCH_CHATS_MAX} conversations, unread first.`,
      responses: {
        200: json(
          z.object({
            v: z.literal(1),
            at: z.number(),
            now: z.array(WatchItem),
            team: z.array(WatchAgent),
            orgs: z.array(WatchOrg),
            people: z.array(WatchPerson),
            chats: z.array(WatchChat),
          }),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const locale = pushLocale(...(c.req.header("accept-language") ?? "").split(",").map((t) => t.split(";")[0]));
      const online = (orgId: string) => deps.adapters.presence.online(orgId);
      return c.json(await watchSnapshotOf(deps.db, c.get("user").id, locale, { online }), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/watch/chats/{orgId}/{channelId}",
      tags: ["Watch"],
      security,
      summary: "One conversation as your Apple Watch reads it",
      description: `Its latest ${WATCH_CHAT_MESSAGES} messages, oldest first, with who wrote each: only what the chat shows people. Replying and marking it read go through the chat's routes.`,
      request: { params: z.object({ orgId: z.uuid(), channelId: z.uuid() }) },
      responses: {
        200: json(
          z.object({
            id: z.uuid(),
            orgId: z.uuid(),
            kind: z.enum(["channel", "dm"]),
            name: z.string(),
            messages: z.array(WatchMessage),
          }),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, channelId } = c.req.valid("param");
      return c.json(await watchChatOf(deps.db, c.get("user").id, orgId, channelId), 200);
    },
  );

  return app;
}
