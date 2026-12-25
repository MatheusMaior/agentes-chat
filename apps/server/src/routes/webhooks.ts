import { AgentMailSignatureError, ComposioSignatureError, type RateLimiter } from "@agenteschat/adapters";
import { connectorOAuthApps } from "@agenteschat/config";
import {
  addGitHubRepoHook,
  agentMailServer,
  createWebhookEndpoint,
  enqueue,
  ensureWebhookEndpoint,
  ForbiddenSignatureError,
  HOOK_LIMIT_PER_IP,
  handleComposioWebhook,
  handleMetaCallback,
  handleTelegramWebhook,
  handleWebhook,
  mailEventJob,
  NotFoundError,
  openConnectorMedia,
  receiveRoutineHook,
  setWebhookSecret,
  sha256,
  TooManyError,
  ValidationError,
  WEBHOOK_PROVIDERS,
  type WebhookProvider,
  webhookSetup,
} from "@agenteschat/engine";
import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import { storedResponse } from "../http/byte-range";
import { requestLimitIp } from "../http/client-ip";
import { apiError } from "../http/errors";
import {
  type AppDeps,
  body,
  createAppRouter,
  errors,
  json,
  OrgParams,
  requireSession,
  routineHookDeps,
  security,
} from "./app/context";
import { githubAccess } from "./github-app";
import { readWebhookBytes, readWebhookText } from "./webhook-body";

/** What a routine's address answers when it refuses a call (English: the caller is a program). */
const HOOK_REFUSALS = {
  not_found: "No routine is listening at this address",
  invalid_signature: "The signature doesn't match the routine's signing secret",
  too_large: "The body is larger than 256 KB",
  rate_limited: "Too many calls. Try again in a minute.",
} as const;

/**
 * A webhook call before its target is looked up. Senders are shared pools (Telegram, Zapier, Make, GitHub: one address
 * calls for every workspace), so it counts against its client address and the target it names, never the address
 * alone. It also takes from the address's bucket for bad calls (unknown target, bad signature), given back by `good()`
 * once the call proves good, so a client trying targets is still stopped. Null: refused (429). `target` null: one
 * sender calls for the whole server, so only its bad calls count.
 */
async function admitHook(limiter: RateLimiter, kind: string, ip: string, target: string | null) {
  const bad = `${kind}-hook-bad:${ip}`;
  if (
    target !== null &&
    !(await limiter.consume(`${kind}-hook-ip:${ip}:${sha256(target).slice(0, 16)}`, HOOK_LIMIT_PER_IP)).allowed
  ) {
    return null;
  }
  if (!(await limiter.consume(bad, HOOK_LIMIT_PER_IP)).allowed) return null;
  return { good: () => limiter.release(bad) };
}

/**
 * Incoming webhooks: `POST /api/webhooks/{provider}/{endpointId}` (public,
 * signature-checked; no session), and the admin endpoint that creates one.
 */
export function registerWebhookReceiver(api: OpenAPIHono, deps: AppDeps) {
  const webhookDeps = { db: deps.db, keyWrappers: [deps.adapters.keyWrapper] };
  const workspaceLimit = { limit: deps.config.WEBHOOK_LIMIT_PER_WORKSPACE, windowMs: 60_000 };
  const admitWorkspace = async (orgId: string) =>
    workspaceLimit.limit === 0 ||
    (await deps.adapters.rateLimiter.consume(`webhook-org:${orgId}`, workspaceLimit)).allowed;
  // Composio (ADR 0038): new mail for routines, expired accounts. One endpoint for the whole server,
  // signed with the subscription's secret (checked by the Composio client). Before the generic route.
  api.post("/webhooks/composio", async (c) => {
    const raw = await readWebhookText(c.req.raw, 1_000_000);
    if (raw === null) return c.json({ error: "too large" }, 413);
    try {
      const result = await handleComposioWebhook({ db: deps.db, mail: deps.adapters.mail }, c.req.raw.headers, raw);
      if (result.fired > 0) deps.wakeWorkers?.();
      return c.json({ ok: true, type: result.type, fired: result.fired }, 202);
    } catch (error) {
      if (error instanceof ComposioSignatureError) return c.json({ error: "invalid signature" }, 401);
      if (error instanceof NotFoundError) return c.json({ error: "not found" }, 404);
      if (error instanceof SyntaxError) return c.json({ error: "invalid body" }, 400);
      throw error;
    }
  });
  // Agents' own email (ADR 0333): what arrived, and what became of what they sent. A job does the rest: it reads the
  // email back, so nothing here trusts more than an id.
  api.post("/webhooks/agent-mail", async (c) => {
    const mail = agentMailServer()?.mail;
    if (!mail) return c.json({ error: "not found" }, 404);
    const ip = requestLimitIp(c.req.raw.headers, deps.config.TRUSTED_PROXIES);
    const admitted = await admitHook(deps.adapters.rateLimiter, "agent-mail", ip, null);
    if (!admitted) return c.json({ error: "rate limited" }, 429);
    const raw = await readWebhookText(c.req.raw, 1_000_000);
    if (raw === null) return c.json({ error: "too large" }, 413);
    try {
      const job = mailEventJob(mail.readWebhook(c.req.raw.headers, raw));
      if (job) {
        await enqueue(deps.db, job);
        deps.wakeWorkers?.();
      }
    } catch (error) {
      if (error instanceof AgentMailSignatureError) return c.json({ error: "invalid signature" }, 401);
      if (error instanceof SyntaxError) return c.json({ error: "invalid body" }, 400);
      // A failure on our side is no bad call.
      await admitted.good();
      throw error;
    }
    await admitted.good();
    return c.json({ ok: true }, 202);
  });
  // A person removed this server's Threads or Meta Ads app on Meta's side (ADR 0170 §8): a form with `signed_request`.
  for (const kind of ["deauthorize", "data-deletion"] as const) {
    api.post(`/webhooks/meta/${kind}`, async (c) => {
      const ip = requestLimitIp(c.req.raw.headers, deps.config.TRUSTED_PROXIES);
      const admitted = await admitHook(deps.adapters.rateLimiter, "meta", ip, kind);
      if (!admitted) return c.json({ error: "rate limited" }, 429);
      const raw = await readWebhookText(c.req.raw, 64_000);
      if (raw === null) return c.json({ error: "too large" }, 413);
      const signed = new URLSearchParams(raw).get("signed_request") ?? "";
      try {
        const done = await handleMetaCallback({ db: deps.db, oauthApps: connectorOAuthApps(deps.config) }, signed);
        await admitted.good();
        if (kind === "deauthorize") return c.json({ ok: true });
        return c.json({
          url: `${deps.config.PUBLIC_URL.replace(/\/$/, "")}/privacy`,
          confirmation_code: done.confirmationCode,
        });
      } catch (error) {
        if (error instanceof NotFoundError) return c.json({ error: "invalid signed_request" }, 400);
        throw error;
      }
    });
  }
  // A Drive file a vendor fetches for a post (Threads, TikTok): signed by this server for an hour (ADR 0170 §4).
  api.get("/connector-media/:token", async (c) => {
    const files = deps.extras?.artifacts;
    if (!files) return c.json({ error: "not found" }, 404);
    const file = await openConnectorMedia({ ...files, secret: deps.config.AGENTES_SECRET }, c.req.param("token"));
    if (!file) return c.json({ error: "not found" }, 404);
    return storedResponse(file, c.req.header("range"), {
      "content-type": file.contentType,
      "cache-control": "private, max-age=3600",
      "x-content-type-options": "nosniff",
    });
  });
  // A workspace's Telegram bot (ADR 0170 §5): its updates, checked by the secret `setWebhook` gave Telegram.
  api.post("/webhooks/telegram/:connectionId", async (c) => {
    const ip = requestLimitIp(c.req.raw.headers, deps.config.TRUSTED_PROXIES);
    const connectionId = c.req.param("connectionId");
    const admitted = await admitHook(deps.adapters.rateLimiter, "telegram", ip, connectionId);
    if (!admitted) {
      c.header("retry-after", "60");
      return c.json({ error: "rate limited" }, 429);
    }
    const raw = await readWebhookText(c.req.raw, 1_000_000);
    if (raw === null) return c.json({ error: "too large" }, 413);
    try {
      const result = await handleTelegramWebhook(
        { ...webhookDeps, admit: admitWorkspace },
        connectionId,
        c.req.header("x-telegram-bot-api-secret-token") ?? null,
        raw,
      );
      await admitted.good();
      if (result.fired > 0) deps.wakeWorkers?.();
      return c.json({ ok: true }, 200);
    } catch (error) {
      if (error instanceof NotFoundError) return c.json({ error: "not found" }, 404);
      await admitted.good();
      if (error instanceof TooManyError) {
        c.header("retry-after", "60");
        return c.json({ error: "rate limited" }, 429);
      }
      if (error instanceof SyntaxError) return c.json({ error: "invalid body" }, 400);
      throw error;
    }
  });
  api.post("/webhooks/:provider/:endpointId", async (c) => {
    const provider = c.req.param("provider") as WebhookProvider;
    if (!WEBHOOK_PROVIDERS.includes(provider)) return c.json({ error: "unknown provider" }, 404);
    const raw = await readWebhookText(c.req.raw, 1_000_000);
    if (raw === null) return c.json({ error: "too large" }, 413);
    try {
      const result = await handleWebhook(webhookDeps, provider, c.req.param("endpointId"), c.req.raw.headers, raw);
      if (result.fired > 0) deps.wakeWorkers?.();
      return c.json({ ok: true, event: result.event, fired: result.fired }, 202);
    } catch (error) {
      if (error instanceof ForbiddenSignatureError) return c.json({ error: "invalid signature" }, 401);
      if (error instanceof NotFoundError) return c.json({ error: "not found" }, 404);
      if (error instanceof ValidationError) return c.json({ error: error.message }, 400);
      throw error;
    }
  });
}

/**
 * A routine's own address (ADR 0106): `/api/hooks/{token}`, no session, the token is the credential. It answers the
 * methods its managers chose (POST by default; GET's query string is the call's data). Every call counts against its
 * client's address and token first, before anything is looked up (`admitHook`).
 */
export function registerRoutineHooks(api: OpenAPIHono, deps: AppDeps) {
  const hookDeps = routineHookDeps(deps);
  api.on(["GET", "POST", "PUT", "PATCH", "DELETE"], "/hooks/:token", async (c) => {
    const ip = requestLimitIp(c.req.raw.headers, deps.config.TRUSTED_PROXIES);
    const token = c.req.param("token");
    const admitted = await admitHook(deps.adapters.rateLimiter, "routine", ip, token);
    if (!admitted) {
      c.header("retry-after", "60");
      return apiError(c, 429, "rate_limited", HOOK_REFUSALS.rate_limited);
    }
    const answer = await receiveRoutineHook(hookDeps, {
      token,
      headers: c.req.raw.headers,
      read: (max) => readWebhookBytes(c.req.raw, max),
      method: c.req.method,
      query: c.req.query(),
      rawQuery: new URL(c.req.url).search.slice(1),
    }).catch(async (error: unknown) => {
      // A failure on our side is no bad call: counted, a database blip would refuse every workspace behind the address.
      await admitted.good();
      throw error;
    });
    if (answer.status !== 404 && answer.status !== 401) await admitted.good();
    if (answer.status === 405) {
      c.header("allow", answer.allow.join(", "));
      return apiError(c, 405, "method_not_allowed", `Call this address with ${answer.allow.join(" or ")}`);
    }
    if (answer.status !== 202) {
      if (answer.status === 429) c.header("retry-after", "60");
      return apiError(c, answer.status, answer.code, HOOK_REFUSALS[answer.code]);
    }
    if (!answer.duplicate) deps.wakeWorkers?.();
    return c.json({ ok: true as const, runId: answer.runId, ...(answer.duplicate ? { duplicate: true } : {}) }, 202);
  });
}

const Provider = z.enum(["github", "sentry"]);

const Setup = z
  .object({
    provider: Provider,
    id: z.string().nullable().openapi({ description: "Null: the workspace has none yet." }),
    url: z.string().nullable().openapi({ description: "Where the service sends its events (who sets webhooks up)." }),
    secret: z
      .string()
      .nullable()
      .openapi({ description: "GitHub's secret to paste there (who sets webhooks up). Sentry's is its own." }),
    receivedAt: z.string().nullable().openapi({ description: "The last call with a valid signature: it works." }),
    refusedAt: z.string().nullable().openapi({ description: "The last call whose signature didn't match." }),
    secretSet: z.boolean().openapi({ description: "Sentry: its integration's Client Secret was pasted here." }),
    canManage: z.boolean(),
    oneClick: z.boolean().openapi({
      description: "GitHub: the server may add the webhook to a repository itself (`…/github/repository`).",
    }),
  })
  .openapi("WebhookSetup");

export function webhookAdminRoutes(deps: AppDeps) {
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));
  const webhookDeps = {
    db: deps.db,
    keyWrappers: [deps.adapters.keyWrapper],
    github: githubAccess(deps),
  };
  const publicUrl = deps.config.PUBLIC_URL;
  const ProviderParams = OrgParams.extend({ provider: Provider });
  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/webhooks/{provider}",
      tags: ["Routines"],
      security,
      summary: "A service's webhook for this workspace: whether it works; where and with what to set it up",
      request: { params: ProviderParams },
      responses: { 200: json(Setup), ...errors },
    }),
    async (c) => {
      const { orgId, provider } = c.req.valid("param");
      return c.json(await webhookSetup(webhookDeps, c.get("user").id, orgId, provider, publicUrl), 200);
    },
  );
  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/webhooks/{provider}",
      tags: ["Routines"],
      security,
      summary: "Make the service's webhook when the workspace has none (who sets webhooks up)",
      request: { params: ProviderParams },
      responses: { 200: json(Setup), ...errors },
    }),
    async (c) => {
      const { orgId, provider } = c.req.valid("param");
      return c.json(await ensureWebhookEndpoint(webhookDeps, c.get("user").id, orgId, provider, publicUrl), 200);
    },
  );
  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/webhooks/{provider}/secret",
      tags: ["Routines"],
      security,
      summary: "The secret the service signs with, pasted from it (Sentry's Client Secret)",
      request: { params: ProviderParams, body: body(z.object({ secret: z.string().max(500) })) },
      responses: { 200: json(Setup), ...errors },
    }),
    async (c) => {
      const { orgId, provider } = c.req.valid("param");
      const { secret } = c.req.valid("json");
      return c.json(await setWebhookSecret(webhookDeps, c.get("user").id, orgId, provider, secret, publicUrl), 200);
    },
  );
  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/webhooks/github/repository",
      tags: ["Routines"],
      security,
      summary: "Add the workspace's GitHub webhook to a repository with the workspace's GitHub access",
      request: {
        params: OrgParams,
        body: body(z.object({ repo: z.string().max(200).openapi({ description: "`owner/name`." }) })),
      },
      responses: { 200: json(Setup), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const { repo } = c.req.valid("json");
      return c.json(await addGitHubRepoHook(webhookDeps, c.get("user").id, orgId, repo, publicUrl), 200);
    },
  );
  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/webhooks",
      tags: ["Routines"],
      security,
      summary: "Create an incoming webhook (GitHub, Sentry); the secret is shown once",
      request: { params: OrgParams, body: body(z.object({ provider: z.enum(["github", "sentry"]) })) },
      responses: {
        201: json(z.object({ id: z.uuid(), provider: z.string(), url: z.string(), secret: z.string() }), "Created"),
        ...errors,
      },
    }),
    async (c) => {
      const created = await createWebhookEndpoint(
        webhookDeps,
        c.get("user").id,
        c.req.valid("param").orgId,
        c.req.valid("json").provider,
        publicUrl,
      );
      return c.json(created, 201);
    },
  );
  return app;
}
