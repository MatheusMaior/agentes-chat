import { DEVICE_LIMITS } from "@agenteschat/adapters/browser-device";
import {
  answerBrowserAction,
  authenticateBrowser,
  type BrowserDeviceRow,
  beginBrowserAction,
  browserPlatformOs,
  createBrowserPairing,
  pairBrowser,
  pairedBrowser,
  pausePersonalBrowser,
  pollPersonalBrowser,
  removePersonalBrowser,
  updatePersonalBrowser,
} from "@agenteschat/engine";
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { requestLimitIp } from "../http/client-ip";
import { apiError, errorResponse, validationHook } from "../http/errors";
import {
  type AppDeps,
  body,
  createAppRouter,
  errors,
  json,
  noContent,
  OrgParams,
  requestBaseUrl,
  requireSession,
  security,
} from "./app/context";

const tags = ["Browsers"];
const Name = z.string().trim().min(1).max(DEVICE_LIMITS.name);
const Agent = z.object({
  id: z.uuid(),
  name: z.string(),
  appearance: z.object({ color: z.string(), eyes: z.string(), accessory: z.string() }).optional(),
});
export const BrowserFields = {
  browsers: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      agentIds: z.array(z.uuid()),
      paused: z.boolean(),
      online: z.boolean(),
      lastSeenAt: z.string().nullable(),
      machineId: z.uuid().nullable().openapi({
        description:
          "The owner's computer it runs on, listed in `devices`; null: not known. An empty `name` reads as that computer's browser.",
      }),
    }),
  ),
  browserAgents: z.array(Agent),
};

const DeviceParams = OrgParams.extend({ browserId: z.uuid() });
const limit = { 429: errorResponse("Too many requests") };

/** Only the owner in an app session can pair a browser, name it and choose its agents. */
export function browserDeviceSettings(deps: AppDeps) {
  const app = createAppRouter(deps);
  const { db, adapters } = deps;
  const link = { db, pubsub: adapters.pubsub };
  app.use("/organizations/*", requireSession(deps.auth));
  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/devices/browsers",
      tags,
      security,
      summary: "Create a one-use browser pairing code, good for five minutes",
      description:
        "`agentIds`: the agents the browser is connected for, each one the person can talk to and that has browser access. Left out, every such agent. `desktopApp`: made in the desktop app, so the extension opens that app instead of the web app.",
      request: {
        params: OrgParams,
        body: body(z.object({ agentIds: z.array(z.uuid()).max(100).optional(), desktopApp: z.boolean().optional() })),
      },
      responses: {
        201: json(z.object({ id: z.uuid(), code: z.string(), server: z.string(), expiresAt: z.string() })),
        ...errors,
        ...limit,
      },
    }),
    async (c) => {
      const userId = c.get("user").id;
      if (!(await adapters.rateLimiter.consume(`browser-pair:${userId}`, { limit: 20, windowMs: 600_000 })).allowed) {
        return apiError(c, 429, "rate_limited", "Too many codes");
      }
      const server = await requestBaseUrl(deps, c.req.raw.headers);
      c.header("Cache-Control", "no-store");
      const { orgId } = c.req.valid("param");
      return c.json({ server, ...(await createBrowserPairing(db, orgId, userId, c.req.valid("json"))) }, 201);
    },
  );
  app.openapi(
    createRoute({
      method: "patch",
      path: "/organizations/{orgId}/devices/browsers/{browserId}",
      tags,
      security,
      summary: "Rename one of my browsers, change its agents or the computer it runs on",
      request: {
        params: DeviceParams,
        body: body(
          z
            .object({
              name: Name.optional(),
              agentIds: z.array(z.uuid()).max(100).optional(),
              machineId: z.uuid().nullable().optional().openapi({
                description: "One of the caller's own computers, or null for none.",
              }),
            })
            .strict(),
        ),
      },
      responses: { ...noContent, ...errors },
    }),
    async (c) => {
      const { orgId, browserId } = c.req.valid("param");
      await updatePersonalBrowser(link, orgId, c.get("user").id, browserId, c.req.valid("json"));
      return c.body(null, 204);
    },
  );
  app.openapi(
    createRoute({
      method: "delete",
      path: "/organizations/{orgId}/devices/browsers/{browserId}",
      tags,
      security,
      summary: "Disconnect my browser and revoke its credential",
      request: { params: DeviceParams },
      responses: { ...noContent, ...errors },
    }),
    async (c) => {
      const { orgId, browserId } = c.req.valid("param");
      await removePersonalBrowser(link, orgId, c.get("user").id, browserId);
      return c.body(null, 204);
    },
  );
  return app;
}

const Browser = z.object({
  id: z.uuid(),
  name: z.string(),
  workspace: z.string(),
  orgId: z.uuid(),
  agents: z.array(Agent),
  desktopApp: z.boolean().optional(),
});
const Domains = z.array(z.string()).nullable();
const Offer = z.object({
  id: z.uuid(),
  agentId: z.uuid(),
  agentName: z.string(),
  expiresAt: z.number(),
  domains: Domains,
  command: z.object({}).passthrough(),
});
const Answer = z
  .object({
    ok: z.boolean(),
    text: z.string().max(DEVICE_LIMITS.text),
    image: z
      .string()
      .max(DEVICE_LIMITS.image)
      .startsWith("/9j/")
      .regex(/^[a-zA-Z0-9+/]+=*$/)
      .optional(),
  })
  .strict();
type ExtensionEnv = { Variables: { device: BrowserDeviceRow } };

/** Browser credentials are only for presence and control. Messages stay in the signed-in app. */
export function browserDeviceRoutes(deps: AppDeps) {
  const { db, config, adapters } = deps;
  const { pubsub, rateLimiter } = adapters;
  const link = { db, pubsub, secret: config.AGENTES_SECRET };
  const app = new OpenAPIHono<ExtensionEnv>({ defaultHook: validationHook<ExtensionEnv>() });
  app.openAPIRegistry.registerComponent("securitySchemes", "browserDevice", { type: "http", scheme: "bearer" });
  const security = [{ browserDevice: [] as string[] }];
  const refused = { ...errors, ...limit, 409: errorResponse("The request ended") };
  app.use("*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    await next();
  });
  app.openapi(
    createRoute({
      method: "post",
      path: "/pair",
      tags,
      summary: "Exchange one code for a browser device credential",
      description:
        "The browser is listed under its owner's computer when the request's platform (`Sec-CH-UA-Platform`, else its User-Agent) matches exactly one of theirs, and then named after it.",
      request: { body: body(z.object({ code: z.string().regex(/^acbp_[A-Za-z0-9_-]{32}$/), name: Name }).strict()) },
      responses: { 200: json(z.object({ token: z.string(), browser: Browser })), ...errors, ...limit },
    }),
    async (c) => {
      const ip = requestLimitIp(c.req.raw.headers, config.TRUSTED_PROXIES);
      if (!(await rateLimiter.consume(`browser-exchange:${ip}`, { limit: 30, windowMs: 60_000 })).allowed)
        return apiError(c, 429, "rate_limited", "Too many tries");
      const { code, name } = c.req.valid("json");
      return c.json(await pairBrowser(link, code, name, browserPlatformOs(c.req.raw.headers)), 200);
    },
  );
  app.use("*", async (c, next) => {
    const token = /^Bearer ([^ ]+)$/i.exec(c.req.header("Authorization") ?? "")?.[1];
    const device = await authenticateBrowser(db, token ?? "");
    if (!(await rateLimiter.consume(`browser:${device.id}`, { limit: 240, windowMs: 60_000 })).allowed)
      return apiError(c, 429, "rate_limited", "Slow down");
    c.set("device", device);
    await next();
  });
  app.openapi(
    createRoute({
      method: "get",
      path: "/status",
      tags,
      security,
      summary: "This profile and its authorized agents",
      responses: { 200: json(Browser.extend({ paused: z.boolean() })), ...refused },
    }),
    async (c) => {
      const device = c.get("device");
      return c.json({ ...(await pairedBrowser(db, device)), paused: device.paused }, 200);
    },
  );
  app.openapi(
    createRoute({
      method: "post",
      path: "/poll",
      tags,
      security,
      summary: "Report presence and receive one outstanding action",
      request: { body: body(z.object({ wait: z.boolean().optional() })) },
      responses: { 200: json(z.object({ offer: Offer.nullable() })), ...refused },
    }),
    async (c) => {
      const offer = await pollPersonalBrowser(link, c.get("device"), c.req.raw.signal, c.req.valid("json").wait);
      return c.json({ offer }, 200);
    },
  );
  app.openapi(
    createRoute({
      method: "post",
      path: "/begin",
      tags,
      security,
      summary: "Check access and start this action exactly once",
      request: { body: body(z.object({ id: z.uuid() })) },
      responses: { 200: json(z.object({ domains: Domains })), ...refused },
    }),
    async (c) => c.json(await beginBrowserAction(link, c.get("device"), c.req.valid("json").id), 200),
  );
  app.openapi(
    createRoute({
      method: "post",
      path: "/answer",
      tags,
      security,
      summary: "Finish this action or decline it",
      request: { body: body(z.object({ id: z.uuid(), answer: Answer })) },
      responses: { ...noContent, ...refused },
    }),
    async (c) => {
      const { id, answer } = c.req.valid("json");
      await answerBrowserAction(link, c.get("device"), id, answer);
      return c.body(null, 204);
    },
  );
  app.openapi(
    createRoute({
      method: "post",
      path: "/pause",
      tags,
      security,
      summary: "Pause control from the browser, or give it back",
      request: { body: body(z.object({ paused: z.boolean() })) },
      responses: { ...noContent, ...refused },
    }),
    async (c) => {
      await pausePersonalBrowser(link, c.get("device"), c.req.valid("json").paused);
      return c.body(null, 204);
    },
  );
  app.openapi(
    createRoute({
      method: "delete",
      path: "/disconnect",
      tags,
      security,
      summary: "Revoke this browser's own token",
      responses: { ...noContent, ...refused },
    }),
    async (c) => {
      const { orgId, ownerUserId, id } = c.get("device");
      await removePersonalBrowser(link, orgId, ownerUserId, id);
      return c.body(null, 204);
    },
  );
  return app;
}
