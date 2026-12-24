import {
  allSurfaces,
  confirmLink,
  linkSurface,
  listLinks,
  mintLinkCode,
  removeLink,
  requireSurface,
  type SurfaceConfig,
  setNudge,
  surfaceAllowed,
  surfaceOn,
  surfaceWorkspaces,
  switchLinkWorkspace,
  undoSurfaceLink,
} from "@agenteschat/engine";
import { createRoute, z } from "@hono/zod-openapi";
import { requestLimitIp } from "../../http/client-ip";
import { apiError, errorResponse } from "../../http/errors";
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

const tags = ["Account"];

const CODES_PER_HOUR = { limit: 10, windowMs: 3_600_000 };
/** As "This wasn't me": room for a few retries, never for guessing a token. */
const UNDO_PER_IP = { limit: 10, windowMs: 10 * 60_000 };
const Digits = z
  .string()
  .regex(/^\d{2}$/)
  .openapi({ description: "Two digits." });

const hour = z.number().int().min(0).max(23);
const Nudge = z
  .object({
    on: z.boolean(),
    afterHours: z.number().int().min(1).max(24).openapi({ description: "Hours something stays unread first." }),
    quietFrom: hour.openapi({ description: "No nudge from this hour (the person's time zone)…" }),
    quietTo: hour.openapi({ description: "…until this one. Equal: no quiet hours." }),
  })
  .openapi("SurfaceNudge");

const SurfaceLink = z
  .object({
    id: z.uuid(),
    status: z.enum(["pending", "active"]),
    display: z
      .string()
      .nullable()
      .openapi({ description: "What the surface shows of the sender: shown, never trusted." }),
    profileName: z.string().nullable().openapi({ description: "The sender's own name on the surface. Untrusted." }),
    avatarUrl: z.string().nullable().openapi({
      description:
        "The sender's picture on the surface (`https://`), loaded directly with no referrer. Null: none was sent, show initials.",
    }),
    orgId: z.uuid().nullable(),
    orgName: z.string().nullable(),
    createdAt: z.string(),
    confirmedAt: z.string().nullable(),
    expiresAt: z.string().nullable().openapi({ description: "Pending only: when it stops counting (10 minutes)." }),
    asked: z.boolean().openapi({
      description:
        "Pending only: asked for from the surface by my email address. Confirming takes the two digits its chat shows.",
    }),
    shared: z.boolean().openapi({
      description:
        "The same sender is linked to another account too, never said which. Pending: confirming adds mine beside it. Active: unlinking ends only mine.",
    }),
    nudge: Nudge,
  })
  .openapi("SurfaceLink");

const Workspaces = z.array(z.object({ orgId: z.uuid(), name: z.string() }));
const Surface = z
  .object({
    id: z.string().openapi({ description: "The surface's id: what a message's `meta.via.surface` names." }),
    name: z.string(),
    reply: z.enum(["chat", "app"]).openapi({
      description:
        "Where the assistant's answers to what I send from there are read: `chat` on the surface (with the unread nudge), `app` here alone (a public place, ADR 0322).",
    }),
    allowed: z.boolean().openapi({ description: "Whether I may link it: decides whether the apps offer its row." }),
    links: z.array(SurfaceLink),
    workspaces: Workspaces,
  })
  .openapi("Surface");

const LinkParams = z.object({ id: z.uuid().openapi({ param: { name: "id", in: "path" } }) });
const off = errorResponse("Outside chat surfaces are off on this server (`surface.off`)");

/**
 * Linking an outside chat surface to the account (ADR 0187): the person mints a code here, types it on the surface,
 * then confirms the sender it came from. Per person, not per workspace; the link answers in one workspace at a time.
 */
export function surfaceRoutes(deps: AppDeps) {
  const { db, adapters } = deps;
  const app = createAppRouter(deps);
  app.use("/me/surface-links", requireSession(deps.auth));
  app.use("/me/surface-links/*", requireSession(deps.auth));
  app.use("/organizations/*", requireSession(deps.auth));
  const linkDeps = {
    db,
    pubsub: adapters.pubsub,
    publicUrl: adapters.email.delivers === true ? deps.config.PUBLIC_URL : null,
  };
  /**
   * The link's surface (the chat surface for a link that isn't theirs) is one the person may not link now
   * (`SURFACE_ONLY`, a surface's `only`).
   */
  const notAllowed = async (user: { id: string; email: string }, linkId: string) => {
    const surface: SurfaceConfig | null = (await linkSurface(db, user.id, linkId)) ?? surfaceOn();
    return surface !== null && !surfaceAllowed(user.email, surface);
  };

  app.openapi(
    createRoute({
      method: "get",
      path: "/me/surface-links",
      tags,
      security,
      summary: "The outside chat surfaces this server bridges to, whether I may link each, and my links",
      description:
        "`surfaces`: one entry per surface (ADR 0322), each with whether I may link it (`allowed`, which decides whether the apps offer its row), my links on it (active first, then pending ones younger than 10 minutes) and, with an active link, the workspaces it can answer in (mine, whose assistant may talk to me), which are the ones `PUT /me/surface-links/{id}/workspace` takes. `surface`, `allowed`, `links` and `workspaces` repeat the entry of the surface whose replies are read there, for apps from before: `surface` is null and `allowed` false when there is none.",
      responses: {
        200: json(
          z.object({
            surfaces: z.array(Surface),
            surface: z.object({ name: z.string() }).nullable(),
            allowed: z.boolean(),
            links: z.array(SurfaceLink),
            workspaces: Workspaces,
          }),
        ),
        401: errors[401],
      },
    }),
    async (c) => {
      const user = c.get("user");
      const entries = [];
      // Only a linked account chooses where it is answered, so only it pays for the list, once.
      let workspaces: { orgId: string; name: string }[] | null = null;
      for (const surface of allSurfaces()) {
        const links = await listLinks(db, user.id, surface);
        const linked = links.some((l) => l.status === "active");
        if (linked) workspaces ??= await surfaceWorkspaces(db, user.id);
        entries.push({
          id: surface.id,
          name: surface.name,
          reply: surface.reply ?? ("chat" as const),
          allowed: surfaceAllowed(user.email, surface),
          links,
          workspaces: linked ? (workspaces ?? []) : [],
        });
      }
      const chat = entries.find((e) => e.id === surfaceOn()?.id);
      return c.json(
        {
          surfaces: entries,
          surface: chat ? { name: chat.name } : null,
          allowed: chat?.allowed ?? false,
          links: chat?.links ?? [],
          workspaces: chat?.workspaces ?? [],
        },
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/surface-link/code",
      tags,
      security,
      summary: "A code to type on the outside chat surface, linking it to me in this workspace",
      description:
        "Works for 10 minutes, once, on that surface alone; earlier codes keep working until they expire. `openUrl` opens the surface with the code typed. `surface`: one of `GET /me/surface-links`'s `surfaces[].id`; left out, the surface whose replies are read there.",
      request: {
        params: OrgParams,
        body: { ...body(z.object({ surface: z.string().max(32).optional() })), required: false },
      },
      responses: {
        201: json(z.object({ code: z.string(), openUrl: z.string(), expiresAt: z.string() })),
        401: errors[401],
        403: errorResponse("Not a member (`forbidden`), or not among who may link now (`surface.not_allowed`)"),
        404: off,
        409: errorResponse("The workspace's assistant can't talk to me (`surface.no_assistant`)"),
        429: errorResponse("More than 10 codes in an hour (`rate_limited`)"),
      },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const user = c.get("user");
      const surface = requireSurface(c.req.valid("json")?.surface);
      if (!surfaceAllowed(user.email, surface)) {
        return apiError(c, 403, "surface.not_allowed", "Linking isn't open to this account yet");
      }
      if (!(await adapters.rateLimiter.consume(`surface-code:${user.id}`, CODES_PER_HOUR)).allowed) {
        return apiError(c, 429, "rate_limited", "Too many codes. Try again later.");
      }
      const minted = await mintLinkCode(db, user.id, orgId, surface);
      return c.json({ ...minted, expiresAt: minted.expiresAt.toISOString() }, 201);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/me/surface-links/{id}/confirm",
      tags,
      security,
      summary: "Confirm a pending link: the sender it shows is me",
      description:
        "Replaces my other link (or moves this sender's link to the pending one's workspace). The surface then says the link is active. A sender linked to other accounts (`shared`) keeps those links, up to 5 accounts in all, and each of those accounts is told that another one was linked to the same sender. A link that was `asked` for from the surface takes `digits`, the two its chat shows, in one try. They are checked against every request of mine still waiting, each of which they spend: the one whose digits they are is confirmed, even when it is not `{id}`, and the answer is that link. None: every request ends. Several: every request ends too, and the sender asks again.",
      request: { params: LinkParams, body: body(z.object({ digits: Digits.optional() })) },
      responses: {
        200: json(SurfaceLink),
        ...errors,
        404: errorResponse(
          "Not mine, not pending, older than 10 minutes, or sent digits it was not asked for (`surface.link_gone`), or off (`surface.off`)",
        ),
        403: errorResponse(
          "Not among who may link now (`surface.not_allowed`), or wrong digits, which end the request (`surface.digits_wrong`)",
        ),
        409: errorResponse(
          "The sender is linked to 5 other accounts already (`surface.accounts_full`), `surface.no_workspace`, `surface.no_assistant`, an asked link sent without digits (`surface.digits_needed`), or digits that two waiting requests share, which end them all (`surface.digits_shared`)",
        ),
      },
    }),
    async (c) => {
      const { id } = c.req.valid("param");
      const user = c.get("user");
      if (allSurfaces().length === 0) requireSurface();
      if (await notAllowed(user, id)) {
        return apiError(c, 403, "surface.not_allowed", "Linking isn't open to this account yet");
      }
      return c.json(await confirmLink(linkDeps, user.id, id, c.req.valid("json").digits), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/me/surface-links/{id}/workspace",
      tags,
      security,
      summary: "Choose the workspace my link on the outside chat surface answers in",
      description:
        "One of my workspaces whose assistant may talk to me. The link stays as it is: its nudge and its sender. What I write on the surface from now on goes there.",
      request: { params: LinkParams, body: body(z.object({ orgId: z.uuid() })) },
      responses: {
        200: json(SurfaceLink),
        ...errors,
        403: errorResponse("Not among who may link now (`surface.not_allowed`)"),
        404: errorResponse("Not my active link (`surface.link_gone`), or off (`surface.off`)"),
        409: errorResponse("`surface.no_workspace` or `surface.no_assistant`"),
      },
    }),
    async (c) => {
      const { id } = c.req.valid("param");
      const user = c.get("user");
      if (allSurfaces().length === 0) requireSurface();
      if (await notAllowed(user, id)) {
        return apiError(c, 403, "surface.not_allowed", "Linking isn't open to this account yet");
      }
      const { view } = await switchLinkWorkspace(linkDeps, { userId: user.id }, id, c.req.valid("json").orgId);
      return c.json(view, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "patch",
      path: "/me/surface-links/{id}/nudge",
      tags,
      security,
      summary: "My unread nudge on the surface: on or off, its delay, its quiet hours",
      description:
        "ADR 0234. On an active link of mine. The nudge comes at most once a day, only when no phone of mine takes pushes and I wrote through the surface in the last 30 days.",
      request: { params: LinkParams, body: body(Nudge.partial()) },
      responses: {
        200: json(Nudge),
        401: errors[401],
        404: errorResponse("Not mine or not active (`surface.link_gone`), or off (`surface.off`)"),
      },
    }),
    async (c) => {
      const { id } = c.req.valid("param");
      requireSurface();
      return c.json(await setNudge(db, c.get("user").id, id, c.req.valid("json")), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/me/surface-links/{id}",
      tags,
      security,
      summary: "Cancel a pending link or unlink an active one",
      description: "Only my own link ends: another account linked to the same sender stays linked.",
      request: { params: LinkParams },
      responses: {
        ...noContent,
        401: errors[401],
        404: errorResponse("Not mine (`surface.link_gone`), or off (`surface.off`)"),
      },
    }),
    async (c) => {
      const { id } = c.req.valid("param");
      if (allSurfaces().length === 0) requireSurface();
      await removeLink(linkDeps, c.get("user").id, id);
      return c.body(null, 204);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/surface-undo",
      tags,
      summary: "“Not you? Unlink it”: end the outside chat surface link the email told about",
      description:
        'Public, from the undo page the "linked" email links to (`/email-undo?kind=surface&token=`), never from the link itself: mail scanners open links. Once, within 7 days: ends that link if it is still active (`unlinked` false when it already ended); `surface` and `display` name what the email told about. 404 `surface.undo_gone` once used or run out. 10 tries per 10 minutes per IP address (429 `rate_limited`).',
      request: { body: body(z.object({ token: z.string().min(16).max(200) })) },
      responses: {
        ...errors,
        200: json(z.object({ unlinked: z.boolean(), surface: z.string(), display: z.string().nullable() })),
        404: errorResponse("Used or run out (`surface.undo_gone`)"),
        429: errorResponse("Too many tries (`rate_limited`)"),
      },
    }),
    async (c) => {
      const ip = requestLimitIp(c.req.raw.headers, deps.config.TRUSTED_PROXIES);
      const limit = await adapters.rateLimiter.consume(`surface-undo:${ip}`, UNDO_PER_IP);
      if (!limit.allowed) return apiError(c, 429, "rate_limited", "Too many requests. Try again later.");
      return c.json(await undoSurfaceLink(linkDeps, c.req.valid("json").token), 200);
    },
  );

  return app;
}
