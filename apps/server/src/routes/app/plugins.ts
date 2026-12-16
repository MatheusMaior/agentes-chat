import {
  finishXSignIn,
  getPlugin,
  installPackagePlugin,
  installPlugin,
  listPlugins,
  PLUGIN_IDS,
  PLUGIN_RECIPES,
  type PluginDeps,
  removePlugin,
  restartPluginSignIn,
  TooManyError,
  xAppReturnUrl,
  xCallbackUrl,
  xSignInFromApp,
} from "@agenteschat/engine";
import { createRoute, z } from "@hono/zod-openapi";
import { bodyLimit } from "hono/body-limit";
import { apiError, errorResponse } from "../../http/errors";
import {
  APP_CLIENT_HEADER,
  type AppDeps,
  body,
  createAppRouter,
  errors,
  hookConfig,
  json,
  MOBILE_CLIENT,
  noContent,
  OrgParams,
  requireSession,
  routineConnectorDeps,
  security,
  signInFirst,
} from "./context";
import { vaultDepsOf } from "./vault";

const tags = ["Plugins"];

/** The phone app asked (`X-Agentes-Client: mobile`, which no web page can send): a sign-in page comes back to it. */
const fromApp = (c: { req: { header: (name: string) => string | undefined } }) =>
  c.req.header(APP_CLIENT_HEADER) === MOBILE_CLIENT;

/** Per person: installs reach a computer and a service's sign-in, a handful at a time is plenty. */
const INSTALLS = { limit: 20, windowMs: 10 * 60_000 };

const PluginId = z.enum(PLUGIN_IDS);
const Step = z.enum(["keys", "file", "token", "program", "configure", "scan", "signIn", "device", "ask", "check"]);

const Field = z
  .object({
    id: z.string(),
    kind: z.enum(["text", "secret", "file"]),
    accept: z.string().optional(),
    maxBytes: z.number().int().optional(),
  })
  .openapi("PluginField");

const Recipe = z
  .object({
    id: PluginId,
    category: z.enum(["messaging", "social", "appStores", "marketing"]),
    brand: z.string(),
    brandColor: z.string().nullable(),
    program: z.object({ name: z.string(), version: z.string(), source: z.string(), license: z.string() }).nullable(),
    steps: z.array(Step),
    fields: z.array(Field),
    notice: z.enum(["unofficial", "paid"]).nullable(),
    keyOnServer: z.boolean().openapi({
      description:
        "The person's key never reaches the computer: the server signs short-lived tokens with it (App Store Connect).",
    }),
  })
  .openapi("PluginRecipe");

const Install = z
  .object({
    id: z.uuid(),
    plugin: PluginId,
    agentId: z.uuid(),
    status: z.enum(["installing", "waiting", "ready", "broken", "failed"]),
    step: Step.nullable(),
    account: z.string().nullable(),
    error: z
      .string()
      .nullable()
      .openapi({ description: "Why it stopped or broke: `plugin.error.<code>` in the apps." }),
    version: z.string().nullable(),
    machine: z.object({ id: z.uuid(), name: z.string() }).nullable(),
    detail: z.record(z.string(), z.unknown()).openapi({
      description:
        "What its step shows: `qr` (a code to scan), `code` (one to type on the phone, or at `device` on the service's page), `url` (the sign-in page, or at `device` the page to type the code on), `callbackUrl` (the address the person's X app allows), `linked`, `phase`, `email` (the address to invite), `need` (`invite` or `api`), `apiLink`, `said` (the program's last words on a failure), `expired`, `link` (the bot's), `phone`.",
    }),
    installedByUserId: z.string().nullable(),
    readyAt: z.string().nullable(),
    checkedAt: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi("PluginInstall");

const PluginParams = OrgParams.extend({ pluginId: z.uuid() });

/** The engine's dependencies for plugins, from the server's: the computers' hub, the Vault, connectors and routines. */
export function pluginDepsOf(deps: AppDeps): PluginDeps {
  return {
    db: deps.db,
    pubsub: deps.adapters.pubsub,
    machines: deps.extras?.sandbox?.machines?.hub,
    vault: vaultDepsOf(deps),
    connectors: routineConnectorDeps(deps),
    routines: {
      db: deps.db,
      pubsub: deps.adapters.pubsub,
      context: deps.extras?.context,
      mail: deps.adapters.mail,
      hooks: hookConfig(deps.config),
      connectors: routineConnectorDeps(deps),
    },
    publicUrl: deps.config.PUBLIC_URL,
  };
}

/**
 * Plugins (ADR 0280): programs set up on one agent's computer from the connector store. The catalog, each agent's
 * installs, installing (the person's keys go to the Vault, the server drives the rest), a new code or sign-in mid-way,
 * removing, and X's return after a person allowed their app.
 */
export function pluginRoutes(deps: AppDeps) {
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));
  const plugins = pluginDepsOf(deps);
  // X sends the browser back here: a navigation, so a sign-in page first when it has no session, never JSON. A sign-in
  // the phone app opened goes on to the app's link instead, whose own session finishes it (`…/plugins/x-api/return`).
  const sessionFirst = signInFirst(deps.auth);
  app.use("/plugins/x-api/callback", async (c, next) => {
    if (await xSignInFromApp(plugins, c.req.query("state"))) {
      return c.redirect(xAppReturnUrl(new URL(c.req.url).search), 302);
    }
    return sessionFirst(c, next);
  });

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/plugins/catalog",
      tags,
      security,
      summary: "The plugins this server installs, and the address X's sign-in comes back to",
      request: { params: OrgParams },
      responses: { 200: json(z.object({ plugins: z.array(Recipe), xCallbackUrl: z.string() })), ...errors },
    }),
    (c) =>
      c.json(
        {
          plugins: PLUGIN_IDS.map((id) => {
            const r = PLUGIN_RECIPES[id];
            return {
              id,
              category: r.category,
              brand: r.brand,
              brandColor: r.brandColor,
              program: r.program
                ? {
                    name: r.program.name,
                    version: r.program.version,
                    source: r.program.source,
                    license: r.program.license,
                  }
                : null,
              steps: r.steps,
              keyOnServer: Boolean(r.serverToken),
              fields: r.fields.map((f) => ({
                id: f.id,
                kind: f.kind,
                ...(f.accept ? { accept: f.accept } : {}),
                ...(f.maxBytes ? { maxBytes: f.maxBytes } : {}),
              })),
              notice: r.notice,
            };
          }),
          xCallbackUrl: xCallbackUrl(deps.config.PUBLIC_URL),
        },
        200,
      ),
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/plugins",
      tags,
      security,
      summary: "The workspace's plugins, every agent's or one agent's (`agentId`)",
      request: { params: OrgParams, query: z.object({ agentId: z.uuid().optional() }) },
      responses: { 200: json(z.object({ plugins: z.array(Install) })), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const { agentId } = c.req.valid("query");
      return c.json({ plugins: await listPlugins(plugins, c.get("user").id, orgId, agentId) }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/plugins/{pluginId}",
      tags,
      security,
      summary: "One install, as its flow polls it (one left mid-way is picked up again)",
      request: { params: PluginParams },
      responses: { 200: json(z.object({ plugin: Install })), ...errors },
    }),
    async (c) => {
      const { orgId, pluginId } = c.req.valid("param");
      return c.json({ plugin: await getPlugin(plugins, c.get("user").id, orgId, pluginId) }, 200);
    },
  );

  app.use(
    "/organizations/:orgId/plugins",
    bodyLimit({ maxSize: 64 * 1024, onError: (c) => apiError(c, 413, "plugin.file_too_large", "Too large") }),
  );
  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/plugins",
      tags,
      security,
      summary: "Install a plugin on an agent (who manages the agent and the connectors)",
      description:
        "`values`: what the plugin's `fields` ask, by id (a key file's text as it is). They go to the Vault, shared with that agent only; the answer is the install as its flow first shows it, and the server drives the rest on the agent's computer. `fromPackage`: Lodi's card of an installed .agentes package that asked for this plugin on this agent, its sender installing it (ADR 0301, addendum of 2026-12-15): a plugin with a program also turns Run code on for the agent, which the package's agents start without (`agent_package.plugin` when the card didn't ask for it, `agent_package.not_installed` before the package is). Refusals: `plugin.installed`, `plugin.no_computer`, `plugin.computer_offline`, `plugin.commands_off`, `plugin.computer_update`, `plugin.computer_taken` (another agent has it where agents share one user), `plugin.unsupported_os`, `plugin.right_hand`, `plugin.field_missing`, `plugin.field_wrong`, `plugin.file_wrong`, `plugin.file_too_large`, `plugin.phone_wrong`, `plugin.telegram_taken`, `plugin.token_refused`.",
      request: {
        params: OrgParams,
        body: body(
          z.object({
            plugin: PluginId,
            agentId: z.uuid(),
            values: z.record(z.string(), z.string().max(16_384)).optional(),
            phone: z.string().max(32).optional(),
            fromPackage: z.uuid().optional(),
          }),
        ),
      },
      responses: { 201: json(z.object({ plugin: Install })), ...errors, 429: errorResponse("Too many installs") },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const { fromPackage, ...input } = c.req.valid("json");
      const actor = c.get("user").id;
      if (!(await deps.adapters.rateLimiter.consume(`plugin-install:${actor}`, INSTALLS)).allowed) {
        throw new TooManyError("Too many installs. Try again in a few minutes.");
      }
      const opts = { app: fromApp(c) };
      const plugin = fromPackage
        ? await installPackagePlugin(plugins, actor, orgId, fromPackage, input, opts)
        : await installPlugin(plugins, actor, orgId, input, opts);
      return c.json({ plugin }, 201);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/plugins/{pluginId}/restart",
      tags,
      security,
      summary: "A new code to scan (or with `phone` one to type on the phone), a new sign-in page, or look again",
      request: { params: PluginParams, body: body(z.object({ phone: z.string().max(32).optional() })) },
      responses: { 200: json(z.object({ plugin: Install })), ...errors },
    }),
    async (c) => {
      const { orgId, pluginId } = c.req.valid("param");
      const input = c.req.valid("json");
      const actor = c.get("user").id;
      const plugin = await restartPluginSignIn(plugins, actor, orgId, pluginId, input, { app: fromApp(c) });
      return c.json({ plugin }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/plugins/x-api/return",
      tags,
      security,
      summary: "The phone app finishes an X sign-in it opened, with what X sent back",
      description:
        "The phone app opened the X sign-in page; X's return went on to the app's link (`agenteschat://connectors/plugin-return`), and the app sends that query here as it came (`search`: `?state=…&code=…`, or `?error=…`) with its own session. Only for who started the install, while it waits on the sign-in. `plugin.not_waiting` (409): none waits on that state here.",
      request: { params: OrgParams, body: body(z.object({ search: z.string().max(4000) })) },
      responses: { 200: json(z.object({ plugin: Install })), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const { search } = c.req.valid("json");
      const actor = c.get("user").id;
      const query = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
      const state = query.get("state") ?? undefined;
      const code = query.get("code") ?? undefined;
      const error = query.get("error") ?? undefined;
      const done = await finishXSignIn(plugins, actor, {
        ...(state ? { state } : {}),
        ...(code ? { code } : {}),
        ...(error ? { error } : {}),
        search: `?${query.toString()}`,
      });
      if (!done || done.orgId !== orgId) {
        return apiError(c, 409, "plugin.not_waiting", "No sign-in waits on that state here");
      }
      return c.json({ plugin: await getPlugin(plugins, actor, orgId, done.id) }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/organizations/{orgId}/plugins/{pluginId}",
      tags,
      security,
      summary: "Remove a plugin: it signs out, leaves the computer and its keys leave the Vault",
      request: { params: PluginParams },
      responses: { ...noContent, ...errors },
    }),
    async (c) => {
      const { orgId, pluginId } = c.req.valid("param");
      await removePlugin(plugins, c.get("user").id, orgId, pluginId);
      return c.body(null, 204);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/plugins/x-api/callback",
      tags,
      security,
      summary: "Where X sends the browser back after the person allowed their app (a navigation, not an API call)",
      request: {
        query: z.object({
          state: z.string().max(500).optional(),
          code: z.string().max(2000).optional(),
          error: z.string().max(200).optional(),
        }),
      },
      responses: { 302: { description: "Back to the plugin's page in the store" }, ...errors },
    }),
    async (c) => {
      const query = c.req.valid("query");
      const base = deps.config.PUBLIC_URL.replace(/\/$/, "");
      const search = new URL(c.req.url).search;
      const done = await finishXSignIn(plugins, c.get("user").id, { ...query, search }).catch(() => null);
      if (!done) return c.redirect(`${base}/`, 302);
      return c.redirect(`${base}/org/${done.orgId}/connectors?service=${encodeURIComponent("plugin:x-api")}`, 302);
    },
  );

  return app;
}
