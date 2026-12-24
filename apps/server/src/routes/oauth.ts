import { limitHit } from "@agenteschat/adapters";
import { referralsLinkSecret } from "@agenteschat/config";
import {
  APP_SCOPES,
  type AppsServices,
  appPrincipal,
  appsUrls,
  authenticateAppBearer,
  authenticateIntegrationApp,
  CONNECTOR_CLIENT_PATH,
  connectorClientDocument,
  consumeIntegrationCall,
  createAppsMcpHandler,
  exchangeCode,
  type FetchAppDocument,
  INTEGRATION_RATE,
  isAgentesCloud,
  isIntegrationBearer,
  mcpRequestHeaders,
  type OauthDeps,
  refreshTokens,
  registerApp,
  revokeToken,
  startAuthorization,
  TooManyError,
  touchGrant,
} from "@agenteschat/engine";
import type { OpenAPIHono } from "@hono/zod-openapi";
import type { Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { requestLimitIp } from "../http/client-ip";
import { actionCardDeps } from "./app/actions";
import { endpointNet } from "./app/agents";
import { disconnectConnection } from "./app/connectors";
import { customDepsOf } from "./app/connectors-custom";
import { type AppDeps, hookConfig, keyTester, routineConnectorDeps, routineHookDeps } from "./app/context";
import { integrationDepsOf } from "./app/integration-apps";
import { mailDepsOf } from "./app/mail";
import { pluginDepsOf } from "./app/plugins";
import { skillDepsOf } from "./app/skills";
import { vaultDepsOf } from "./app/vault";

/**
 * agentes.chat as a remote MCP server for AI apps (ADR 0119): the discovery documents, this server's own OAuth 2.1
 * authorization server (`/api/oauth/*`) and the MCP endpoint (`/mcp`). One origin for all of them: Claude drops
 * `Authorization` on a cross-host redirect.
 */

/** The largest MCP request body. */
export const MCP_MAX_BODY = 128 * 1024;
const REGISTER_MAX_BODY = 16 * 1024;
/** A token or revocation form: a few short fields, read before anything says who is asking. */
const FORM_MAX_BODY = 64 * 1024;
const formLimit = bodyLimit({
  maxSize: FORM_MAX_BODY,
  onError: (c) => oauthError(c, 413, "invalid_request", "Body too large"),
});

const LIMITS = {
  authorize: { limit: 30, windowMs: 60_000 },
  registerIp: { limit: 60, windowMs: 3600_000 },
  registerTotal: { limit: 2000, windowMs: 3600_000 },
  tokenFailures: { limit: 30, windowMs: 60_000 },
  refreshes: { limit: 60, windowMs: 3600_000 },
  mcpMinute: { limit: 120, windowMs: 60_000 },
};
/**
 * The connection's second window. Ten minutes, never a day: a burst that runs past it waits minutes at most, where a
 * day's window, counted from its first call, could make it wait hours.
 */
const MCP_WINDOW_MS = 600_000;

/** Open to any origin, without credentials: MCP Inspector and vscode.dev call from a browser. `x-agentes-client` is never allowed. */
const publicCors = cors({
  origin: "*",
  allowMethods: ["GET", "POST", "OPTIONS"],
  allowHeaders: [
    "Authorization",
    "Content-Type",
    "Mcp-Protocol-Version",
    "Mcp-Session-Id",
    "Mcp-Method",
    "Mcp-Name",
    "Last-Event-ID",
  ],
  exposeHeaders: ["WWW-Authenticate", "Retry-After"],
  maxAge: 600,
});

export interface AppsRouteOptions {
  version: string;
  /** Fetches an app's metadata document (CIMD); swapped in tests. */
  fetchDocument?: FetchAppDocument;
}

const oauthDeps = (deps: AppDeps, options: AppsRouteOptions): OauthDeps => ({
  db: deps.db,
  publicUrl: deps.config.PUBLIC_URL,
  fetchDocument: options.fetchDocument,
  admitRefresh: async (grantId) =>
    (await deps.adapters.rateLimiter.consume(`oauth:refresh:${grantId}`, LIMITS.refreshes)).allowed,
});

const noStore = { "cache-control": "no-store", pragma: "no-cache" };

const oauthError = (c: Context, status: 400 | 401 | 413 | 415 | 429 | 500, error: string, description?: string) =>
  c.json({ error, ...(description ? { error_description: description } : {}) }, status, noStore);

/** The discovery documents and the MCP endpoint, on the root app (before the web app's fallback). */
export function registerAppsRoot(app: OpenAPIHono, deps: AppDeps, options: AppsRouteOptions) {
  const urls = appsUrls(deps.config.PUBLIC_URL);
  const protectedResource = {
    resource: urls.resource,
    authorization_servers: [urls.issuer],
    scopes_supported: [...APP_SCOPES],
    bearer_methods_supported: ["header"],
    resource_name: "agentes.chat",
    resource_documentation: urls.docs,
  };
  const authorizationServer = {
    issuer: urls.issuer,
    authorization_endpoint: urls.authorize,
    token_endpoint: urls.token,
    registration_endpoint: urls.register,
    revocation_endpoint: urls.revoke,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    revocation_endpoint_auth_methods_supported: ["none"],
    scopes_supported: [...APP_SCOPES],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  };
  const cached = { "cache-control": "public, max-age=3600" };
  for (const path of [
    "/.well-known/oauth-protected-resource",
    "/.well-known/oauth-protected-resource/mcp",
    "/.well-known/oauth-authorization-server",
    "/.well-known/openid-configuration",
  ]) {
    app.use(path, publicCors);
    const body = path.includes("protected-resource") ? protectedResource : authorizationServer;
    app.get(path, (c) => c.json(body, 200, cached));
  }

  // Our client ID metadata document as a client of other MCP servers (CIMD, ADR 0297): not our authorization server's.
  // Its URL is its `client_id`, so it answers here, never through a redirect.
  const connectorClient = connectorClientDocument(deps.config.PUBLIC_URL);
  app.use(CONNECTOR_CLIENT_PATH, publicCors);
  app.get(CONNECTOR_CLIENT_PATH, (c) => c.json(connectorClient, 200, cached));

  const challenge = `Bearer resource_metadata="${urls.resourceMetadata}", scope="${APP_SCOPES.join(" ")}"`;
  const serve = mcpHandler(deps, options.version);

  // With and without the trailing slash people paste: the resource matching accepts both.
  for (const path of ["/mcp", "/mcp/"]) {
    app.use(path, publicCors);
    app.on(["GET", "DELETE", "PUT", "PATCH"], path, (c) =>
      c.json({ jsonrpc: "2.0", id: null, error: { code: -32000, message: "Method not allowed." } }, 405, {
        allow: "POST",
      }),
    );
    app.post(
      path,
      bodyLimit({
        maxSize: MCP_MAX_BODY,
        onError: (c) =>
          c.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Request body too large" } }, 413),
      }),
      async (c) => {
        const text = await c.req.text();
        let parsed: unknown = null;
        try {
          parsed = JSON.parse(text);
        } catch {}
        // MCP dropped JSON-RPC batches in 2025-06-18, and one request has to be one call for the rate limits.
        if (Array.isArray(parsed))
          return c.json(
            { jsonrpc: "2.0", id: null, error: { code: -32600, message: "JSON-RPC batches are not supported" } },
            400,
          );
        const id = parsed && typeof parsed === "object" ? ((parsed as { id?: unknown }).id ?? null) : null;
        /** Which limit was hit and when it resets, in the message and in `data`, so a client waits the right time. */
        const tooMany = (hit: { retryAfter: number; words?: string; data?: Record<string, unknown> }) =>
          c.json(
            {
              jsonrpc: "2.0",
              id,
              error: {
                code: -32013,
                message: `Too many requests${hit.words ? `: at most ${hit.words}` : ""}. Try again in ${hit.retryAfter} s.`,
                data: hit.data ?? { retry_after: hit.retryAfter },
              },
            },
            429,
            { "retry-after": String(hit.retryAfter) },
          );
        // An integration app's token (ADR 0251): its own three tools as itself, never a person's grant.
        if (isIntegrationBearer(c.req.header("authorization"))) {
          const app = await authenticateIntegrationApp(deps.db, c.req.header("authorization"));
          if (!app) {
            const bad = await deps.adapters.rateLimiter.consume(
              `integration:bad-token:${requestLimitIp(c.req.raw.headers, deps.config.TRUSTED_PROXIES)}`,
              INTEGRATION_RATE.badTokenMinute,
            );
            if (!bad.allowed) return tooMany(limitHit(INTEGRATION_RATE.badTokenMinute, bad.resetAt));
            return c.json({ jsonrpc: "2.0", id, error: { code: -32010, message: "Invalid app token" } }, 401, {
              "www-authenticate": 'Bearer error="invalid_token"',
            });
          }
          try {
            await consumeIntegrationCall(deps.adapters.rateLimiter, app.appId);
          } catch (error) {
            if (error instanceof TooManyError)
              return tooMany({
                retryAfter: Number(error.params?.retryAfter ?? 60),
                words: error.params?.words === undefined ? undefined : String(error.params.words),
              });
            throw error;
          }
          const request = new Request(c.req.url, {
            method: "POST",
            headers: mcpRequestHeaders(c.req.raw.headers, parsed),
            body: text,
            signal: c.req.raw.signal,
          });
          const res = await serve(request, app);
          const out = await res.arrayBuffer();
          const headers = new Headers(res.headers);
          headers.delete("transfer-encoding");
          headers.set("content-length", String(out.byteLength));
          return new Response(out, { status: res.status, headers });
        }
        const row = await authenticateAppBearer(deps.db, c.req.header("authorization"));
        const unauthorized = () =>
          c.json(
            {
              jsonrpc: "2.0",
              id,
              error: {
                code: -32010,
                message: "Authorization required",
                data: { www_authenticate: challenge },
                _meta: { "mcp/www_authenticate": challenge },
              },
            },
            401,
            { "www-authenticate": challenge },
          );
        if (!row) return unauthorized();
        const tenMinutes = {
          limit: row.mcpCallsPer10Min ?? deps.config.APPS_MCP_CALLS_PER_10_MIN,
          windowMs: MCP_WINDOW_MS,
        };
        for (const [suffix, rule] of [
          ["m", LIMITS.mcpMinute],
          ["t", tenMinutes],
        ] as const) {
          const r = await deps.adapters.rateLimiter.consume(`mcp:${suffix}:${row.grant.id}`, rule);
          if (!r.allowed) return tooMany(limitHit(rule, r.resetAt));
        }
        const principal = await appPrincipal(deps.db, row);
        if (!principal) return unauthorized();
        const request = new Request(c.req.url, {
          method: "POST",
          headers: mcpRequestHeaders(c.req.raw.headers, parsed),
          body: text,
          signal: c.req.raw.signal,
        });
        const res = await serve(request, principal);
        await touchGrant(deps.db, principal.grantId);
        // Buffered: ChatGPT refuses a chunked JSON answer, so it goes with a Content-Length.
        const body = await res.arrayBuffer();
        const headers = new Headers(res.headers);
        headers.delete("transfer-encoding");
        headers.set("content-length", String(body.byteLength));
        return new Response(body, { status: res.status, headers });
      },
    );
  }
}

/** The MCP handler's dependencies, from the app's. */
function mcpHandler(deps: AppDeps, version: string) {
  return createAppsMcpHandler(
    {
      db: deps.db,
      pubsub: deps.adapters.pubsub,
      rateLimiter: deps.adapters.rateLimiter,
      publicUrl: deps.config.PUBLIC_URL,
      judge: deps.extras?.context?.judge,
      talker: deps.extras?.talker,
      gifs: deps.adapters.gifs,
      context: deps.extras?.context,
      blobs: deps.extras?.artifacts?.blobs,
      routines: {
        db: deps.db,
        pubsub: deps.adapters.pubsub,
        context: deps.extras?.context,
        mail: deps.adapters.mail,
        hooks: hookConfig(deps.config),
        connectors: routineConnectorDeps(deps),
      },
      routineHooks: routineHookDeps(deps),
      artifacts: deps.extras?.artifacts,
      hub: deps.extras?.sandbox?.machines?.hub ?? null,
      wakeWorkers: deps.wakeWorkers,
      report: (error, context) => deps.log?.error("mcp tool failed", { ...context, error }),
      onRefused: (error) => deps.log?.warn("mcp request refused", { error }),
      services: appsServices(deps),
    },
    { version, maxBodyBytes: MCP_MAX_BODY },
  );
}

/** What the area tools reach beyond the database: what each app route passes the engine, built the same way. */
function appsServices(deps: AppDeps): AppsServices {
  const { db, config, adapters, extras } = deps;
  const pubsub = adapters.pubsub;
  const keyWrappers = [adapters.keyWrapper];
  const hub = extras?.sandbox?.machines?.hub ?? null;
  const needs = <T>(value: T | undefined | null, what: string): T => {
    if (!value) throw new Error(`${what} is not configured on this server`);
    return value;
  };
  const referrals = referralsLinkSecret(config);
  const custom = customDepsOf(deps);
  return {
    secret: config.AGENTES_SECRET,
    emailDelivers: adapters.email.delivers === true,
    hostComputer: Boolean(config.HOST_COMPUTER_TOKEN),
    routines: {
      db,
      pubsub,
      context: extras?.context,
      mail: adapters.mail,
      hooks: hookConfig(config),
      connectors: routineConnectorDeps(deps),
    },
    issueDeletion: { db, pubsub, hub, mail: adapters.mail },
    search: { db, search: adapters.search, gateway: { embed: extras?.embed ?? (async () => null) } },
    wiki: {
      db,
      pubsub,
      search: { db, search: adapters.search, gateway: { embed: extras?.embed ?? (async () => null) } },
    },
    skills: () => skillDepsOf(deps),
    artifacts: () => needs(extras?.artifacts, "artifacts"),
    liveDeps: () => needs(extras?.liveDeps, "live files"),
    live: () => needs(extras?.live, "live files"),
    storage: () => needs(extras?.storage, "storage"),
    hub,
    vault: vaultDepsOf(deps),
    databases: { db, keyWrappers, databases: adapters.databases, resolveHost: extras?.resolveHost },
    proxies: { db, keyWrappers, pubsub, hub: hub ?? undefined, resolveHost: extras?.resolveHost },
    platformBlobs: adapters.platformBlobs,
    keyWrapper: adapters.keyWrapper,
    keyWrappers,
    keyCheck: async (userId) => {
      const gateway = await keyTester(deps, userId);
      return { fetch: extras?.http, net: endpointNet(deps), verify: gateway?.verifyKey, gateway };
    },
    billing:
      config.BILLING_URL && config.BILLING_LINK_SECRET
        ? { secret: config.BILLING_LINK_SECRET, baseUrl: config.BILLING_URL }
        : null,
    referrals: config.REFERRALS_URL && referrals ? { secret: referrals, baseUrl: config.REFERRALS_URL } : null,
    custom,
    catalog: {
      oauthApps: custom.oauthApps ?? {},
      mail: adapters.mail,
      composio: custom.composio,
      cloud: isAgentesCloud(config.PUBLIC_URL),
      inReview: custom.inReview,
    },
    composioCallsPerMonth: config.COMPOSIO_CALLS_PER_MONTH,
    disconnect: (userId, orgId, connectionId) => disconnectConnection(deps, custom, userId, orgId, connectionId),
    mail: mailDepsOf(deps),
    plugins: pluginDepsOf(deps),
    integrations: integrationDepsOf(deps),
    cards: actionCardDeps(deps),
    sandbox: extras?.sandbox ?? null,
  };
}

/** `/api/oauth/*`: authorize, token, register, revoke. Errors are always OAuth JSON, never an HTML 500. */
export function registerOauthRoutes(api: OpenAPIHono, deps: AppDeps, options: AppsRouteOptions) {
  const { rateLimiter } = deps.adapters;
  const ipOf = (c: Context) => requestLimitIp(c.req.raw.headers, deps.config.TRUSTED_PROXIES);
  const consentPage = appsUrls(deps.config.PUBLIC_URL).consentPage;
  for (const path of ["/oauth/token", "/oauth/register", "/oauth/revoke"]) api.use(path, publicCors);
  api.use("/oauth/*", async (c, next) => {
    try {
      await next();
    } catch (error) {
      deps.log?.error("oauth request failed", { path: c.req.path, error });
      c.res = oauthError(c, 500, "server_error");
    }
    if (c.error) {
      deps.log?.error("oauth request failed", { path: c.req.path, error: c.error });
      c.error = undefined;
      c.res = oauthError(c, 500, "server_error");
    }
  });

  api.get("/oauth/authorize", async (c) => {
    const limit = await rateLimiter.consume(`oauth:authorize:${ipOf(c)}`, LIMITS.authorize);
    if (!limit.allowed) return c.redirect(`${consentPage}?erro=muitas_tentativas`, 302);
    return c.redirect(await startAuthorization(oauthDeps(deps, options), c.req.query()), 302);
  });

  api.post("/oauth/token", formLimit, async (c) => {
    if (!(c.req.header("content-type") ?? "").startsWith("application/x-www-form-urlencoded"))
      return oauthError(c, 400, "invalid_request", "Send application/x-www-form-urlencoded");
    const form = Object.fromEntries(new URLSearchParams(await c.req.text()));
    const grantType = form.grant_type;
    const result =
      grantType === "authorization_code"
        ? await exchangeCode(oauthDeps(deps, options), form)
        : grantType === "refresh_token"
          ? await refreshTokens(oauthDeps(deps, options), form)
          : ({ ok: false, status: 400, error: "unsupported_grant_type", description: undefined } as const);
    if (result.ok) return c.json(result.body, 200, noStore);
    if (result.status !== 429) {
      const failures = await rateLimiter.consume(`oauth:token-fail:${ipOf(c)}`, LIMITS.tokenFailures);
      if (!failures.allowed) return oauthError(c, 429, "temporarily_unavailable", "Too many failed requests");
    }
    return oauthError(c, result.status, result.error, result.description);
  });

  api.post(
    "/oauth/register",
    bodyLimit({
      maxSize: REGISTER_MAX_BODY,
      onError: (c) => oauthError(c, 413, "invalid_client_metadata", "Body too large"),
    }),
    async (c) => {
      if (!(c.req.header("content-type") ?? "").startsWith("application/json"))
        return oauthError(c, 400, "invalid_client_metadata", "Send JSON");
      const limit = await rateLimiter.consume(`oauth:register:${ipOf(c)}`, LIMITS.registerIp);
      if (!limit.allowed) return oauthError(c, 429, "temporarily_unavailable", "Too many registrations");
      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        return oauthError(c, 400, "invalid_client_metadata", "Send a JSON object");
      }
      const result = await registerApp(
        deps.db,
        body,
        async () => (await rateLimiter.consume("oauth:register:total", LIMITS.registerTotal)).allowed,
      );
      if (result.ok) return c.json(result.client, 201, noStore);
      if (result.error === "rate_limited") return oauthError(c, 429, "temporarily_unavailable", result.description);
      return oauthError(c, 400, result.error, result.description);
    },
  );

  api.post("/oauth/revoke", formLimit, async (c) => {
    const type = c.req.header("content-type") ?? "";
    const form = type.startsWith("application/json")
      ? ((await c.req.json().catch(() => ({}))) as Record<string, string>)
      : Object.fromEntries(new URLSearchParams(await c.req.text()));
    await revokeToken(deps.db, typeof form.token === "string" ? form.token : "");
    return c.body(null, 200, noStore);
  });
}
