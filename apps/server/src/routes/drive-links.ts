import { join } from "node:path";
import {
  attachmentDisposition,
  changeDriveLink,
  createDriveLink,
  DRIVE_LINK_MAX_MINUTES,
  ForbiddenError,
  inspectDriveLink,
  NotFoundError,
  openPublicDrive,
  type PublicLinkDeps,
  publicDriveContent,
  publicDrivePreview,
  ValidationError,
} from "@agenteschat/engine";
import { DRIVE_LINK_DEFAULT_MINUTES } from "@agenteschat/tokens/files";
import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import type { Context } from "hono";
import { rangedResponse, storedResponse } from "../http/byte-range";
import { requestLimitIp } from "../http/client-ip";
import {
  type AppDeps,
  body,
  createAppRouter,
  errors,
  json,
  OrgParams,
  requestBaseUrl,
  requireSession,
  security,
} from "./app/context";

const target = z.object({ artifactId: z.uuid() }).strict();
const duration = z
  .union([z.number().int().min(1).max(DRIVE_LINK_MAX_MINUTES), z.literal("never")])
  .default(DRIVE_LINK_DEFAULT_MINUTES);
const Link = z.object({ id: z.uuid(), url: z.string(), viewUrl: z.string(), expiresAt: z.string().nullable() });
const Inspection = z.object({ title: z.string(), count: z.number(), snapshot: z.string(), link: Link.nullable() });
const tags = ["Drive"];
const path = "/organizations/{orgId}/drive/public-link";
const params = OrgParams.extend({ id: z.uuid() });

function linkDeps(deps: AppDeps, publicUrl = deps.config.PUBLIC_URL): PublicLinkDeps {
  if (!deps.extras?.artifacts) throw new NotFoundError();
  return { ...deps.extras.artifacts, secret: deps.config.AGENTES_SECRET, publicUrl };
}

export function driveLinkRoutes(deps: AppDeps) {
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));
  const local = async (c: Context) =>
    linkDeps(deps, deps.config.DRIVE_PUBLIC_URL ?? (await requestBaseUrl(deps, c.req.raw.headers)));
  app.openapi(
    createRoute({
      method: "get",
      path,
      security,
      tags,
      summary: "Review one saved file and its current public link.",
      request: { params: OrgParams, query: target },
      responses: { 200: json(Inspection), ...errors },
    }),
    async (c) =>
      c.json(
        await inspectDriveLink(await local(c), c.get("user").id, c.req.valid("param").orgId, c.req.valid("query")),
        200,
      ),
  );
  app.openapi(
    createRoute({
      method: "post",
      path,
      security,
      tags,
      summary:
        "Publish one file for 24 hours by default, or set minutes to 'never' for access until revoked. Replaces the previous link.",
      request: { params: OrgParams, body: body(target.extend({ minutes: duration, snapshot: z.string().length(64) })) },
      responses: { 201: json(Link, "Created"), ...errors },
    }),
    async (c) =>
      c.json(
        await createDriveLink(await local(c), c.get("user").id, c.req.valid("param").orgId, c.req.valid("json")),
        201,
      ),
  );
  app.openapi(
    createRoute({
      method: "patch",
      path: `${path}/{id}`,
      security,
      tags,
      summary: "Set the lifetime from now without changing the public address or saved file.",
      request: { params, body: body(z.object({ minutes: duration }).strict()) },
      responses: { 200: json(Link), ...errors },
    }),
    async (c) => {
      const { orgId, id } = c.req.valid("param");
      const link = await changeDriveLink(await local(c), c.get("user").id, orgId, id, c.req.valid("json").minutes);
      if (!link) throw new NotFoundError();
      return c.json(link, 200);
    },
  );
  app.openapi(
    createRoute({
      method: "delete",
      path: `${path}/{id}`,
      security,
      tags,
      summary: "Stop public access immediately",
      request: { params },
      responses: { 200: json(z.object({ revoked: z.boolean() })), ...errors },
    }),
    async (c) => {
      const { orgId, id } = c.req.valid("param");
      await changeDriveLink(await local(c), c.get("user").id, orgId, id, null);
      return c.json({ revoked: true }, 200);
    },
  );
  return app;
}

const privateHeaders = {
  "cache-control": "private, no-store, no-transform",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-robots-tag": "noindex, nofollow, noarchive",
};
const unavailable = () => new Response("Not found", { status: 404, headers: privateHeaders });
const viewerPolicy =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; connect-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; frame-src blob: data: 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

/** Anonymous reads have their own projection. The visitor's session never grants access, even to a signed-in member. */
export function registerDriveShortLinks(app: OpenAPIHono, deps: AppDeps, webDir?: string) {
  const viewer = (c: Context, status: number) => {
    if (webDir)
      return new Response(Bun.file(join(webDir, "public-drive.html")), {
        status,
        headers: {
          ...privateHeaders,
          "content-type": "text/html; charset=utf-8",
          "content-security-policy": viewerPolicy,
        },
      });
    // In the local two-process setup Vite owns the HTML. The fragment keeps the code out of
    // the dev asset request. Don't forward links from a deployed or custom public origin.
    const code = c.req.param("code") ?? "";
    if (
      deps.config.NODE_ENV === "development" &&
      !deps.config.DRIVE_PUBLIC_URL &&
      deps.config.PUBLIC_URL === "http://localhost:3000" &&
      /^[A-Za-z0-9_-]{22}$/.test(code)
    )
      return new Response(null, {
        status: 307,
        headers: { ...privateHeaders, location: `http://localhost:5173/public-drive.html#${code}` },
      });
    return unavailable();
  };
  const guard = async (c: Context, read: () => Promise<Response>) => {
    const ip = requestLimitIp(c.req.raw.headers, deps.config.TRUSTED_PROXIES);
    const rate = await deps.adapters.rateLimiter.consume(`drive-link:${ip}`, { limit: 300, windowMs: 60_000 });
    if (!rate.allowed)
      return new Response("Too many requests", { status: 429, headers: { ...privateHeaders, "retry-after": "60" } });
    try {
      return await read();
    } catch (error) {
      if (error instanceof ForbiddenError || error instanceof NotFoundError || error instanceof ValidationError)
        return (c.req.path.startsWith("/s/") || c.req.path.endsWith("/view")) &&
          c.req.header("accept")?.includes("text/html")
          ? viewer(c, 404)
          : unavailable();
      throw error;
    }
  };
  const send = async (c: Context, target?: { key: string } | { filename: string }) => {
    const content = await publicDriveContent(linkDeps(deps), c.req.param("code") ?? "", target);
    if (!content) return viewer(c, 200);
    const file = content.stored ?? content.file;
    const headers = {
      ...privateHeaders,
      "content-type": content.inline ?? file.contentType,
      "content-disposition": content.inline ? "inline" : attachmentDisposition(file.filename),
      // The browser's native player makes its own range requests. An opaque sandbox origin blocks
      // those as cross-origin. Only allowlisted passive media keep their origin. Scripts stay off.
      "content-security-policy": content.inline
        ? "sandbox allow-same-origin; default-src 'none'; media-src 'self'; img-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'"
        : "sandbox; default-src 'none'; frame-ancestors 'none'",
      "cross-origin-resource-policy": "cross-origin",
    };
    if (content.stored && c.req.method === "HEAD")
      return new Response(null, {
        headers: { ...headers, "content-length": String(content.stored.size), "accept-ranges": "bytes" },
      });
    return content.stored
      ? storedResponse(content.stored, c.req.header("range"), headers)
      : rangedResponse(content.file.body, c.req.header("range"), headers);
  };
  app.get("/s/:code", (c) => guard(c, () => send(c)));
  app.get("/s/*", () => unavailable());
  app.get("/api/public-drive/:code", (c) =>
    guard(c, async () =>
      Response.json(await openPublicDrive(linkDeps(deps), c.req.param("code")), { headers: privateHeaders }),
    ),
  );
  app.get("/api/public-drive/:code/view", (c) =>
    guard(c, async () => {
      await openPublicDrive(linkDeps(deps), c.req.param("code"));
      return viewer(c, 200);
    }),
  );
  app.get("/api/public-drive/:code/:filename", (c) => guard(c, () => send(c, { filename: c.req.param("filename") })));
  app.get("/api/public-drive/:code/:key/content", (c) => guard(c, () => send(c, { key: c.req.param("key") })));
  app.get("/api/public-drive/:code/:key/preview", (c) =>
    guard(c, async () =>
      Response.json(await publicDrivePreview(linkDeps(deps), c.req.param("code"), c.req.param("key")), {
        headers: privateHeaders,
      }),
    ),
  );
}
