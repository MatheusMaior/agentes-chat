import {
  type CodingDeps,
  channelCodingTasks,
  codingActivity,
  codingFileDiff,
  codingFiles,
  codingProjects,
  codingSettings,
  controlCodingSession,
  getCodingSession,
  type MachinePairing,
  maestriPairing,
  mergeCodingTask,
  ownCodingSessions,
  setCodingDestination,
} from "@agenteschat/engine";
import { codingAppIds } from "@agenteschat/providers/coding";
import { createRoute, z } from "@hono/zod-openapi";
import { githubAccess } from "../github-app";
import {
  type AppDeps,
  createAppRouter,
  errors,
  json,
  noContent,
  OrgParams,
  requireSession,
  routineConnectorDeps,
  security,
} from "./context";

const tags = ["Code"];
const agent = OrgParams.extend({ agentId: z.uuid() });
const task = OrgParams.extend({ id: z.uuid() });
const channel = OrgParams.extend({ channelId: z.uuid() });
const appName = z.enum(codingAppIds);
const choose = z.object({ provider: appName, connectionId: z.uuid().nullish() });
const settings = choose.extend({
  provider: appName.nullable(),
  projectId: z.string().trim().min(1).max(512).nullish(),
});
const result = settings.extend({
  hasComputer: z.boolean(),
  defaultComputerId: z.uuid().nullable(),
  computers: z.array(z.object({ id: z.uuid(), label: z.string() })),
  pairings: z.array(z.object({ provider: appName, id: z.uuid(), label: z.string() })).optional(),
  connections: z.array(z.object({ id: z.uuid(), label: z.string(), providers: z.array(appName).optional() })),
});
const sessionApp = z
  .object({
    id: appName.nullable().openapi({ description: "Null: a server that declares its sessions" }),
    name: z.string(),
    icon: z.string().nullable(),
  })
  .openapi("CodingSessionApp");
const card = z
  .object({
    id: z.uuid(),
    threadId: z.uuid().nullable(),
    provider: z.enum([...codingAppIds, "mcp"]),
    app: sessionApp,
    title: z.string(),
    project: z.string(),
    branch: z.string().nullable(),
    changes: z
      .object({
        additions: z.number().int().nonnegative(),
        deletions: z.number().int().nonnegative(),
        files: z.number().int().nonnegative().optional(),
      })
      .nullable(),
    targetLabel: z.string().nullable(),
    state: z.enum(["starting", "working", "waiting", "completed", "failed", "stopped", "disconnected"]),
    waitingFor: z.enum(["answer", "approval", "app"]).nullable(),
    text: z.string().nullable(),
    url: z.string().nullable(),
    prUrl: z.string().nullable(),
    prState: z.enum(["open", "merged", "closed"]).nullable(),
    ci: z.enum(["pending", "passed", "failed"]).nullable(),
    canControl: z.boolean(),
    canStop: z.boolean(),
    kind: z.enum(["task", "link"]).openapi({ description: "Started here, or a session a person mentioned" }),
    startedAt: z.iso.datetime(),
    tracksSteps: z.boolean(),
    canMerge: z.boolean(),
    updatedAt: z.iso.datetime(),
  })
  .openapi("CodingTask");
const change = z.enum(["create", "edit", "delete", "move"]);
const lines = z.object({ additions: z.number().int().nonnegative(), deletions: z.number().int().nonnegative() });
const activity = z
  .object({
    steps: z.array(
      lines.extend({
        position: z.number().int(),
        kind: z.enum(["read", "search", "run", "edit", "web", "tool", "agent", "ship", "say", "me"]),
        status: z.enum(["running", "done", "failed"]),
        label: z.string(),
        change: change.nullable(),
        body: z.string().nullable(),
        at: z.iso.datetime(),
      }),
    ),
    words: z.array(z.object({ id: z.uuid(), userId: z.string().nullable(), text: z.string(), at: z.iso.datetime() })),
    after: z.number().int(),
    behind: z.boolean(),
    state: card.shape.state,
  })
  .openapi("CodingActivity");
const files = z.object({
  files: z.array(lines.extend({ path: z.string(), change })),
  total: z.number().int().nonnegative(),
  from: z.enum(["pull", "edits"]),
});
const diff = z.object({ path: z.string(), patch: z.string(), partial: z.boolean() });
const reference = card
  .pick({
    id: true,
    threadId: true,
    title: true,
    state: true,
    waitingFor: true,
    project: true,
    provider: true,
    prState: true,
    ci: true,
    updatedAt: true,
  })
  .extend({ provider: appName, agentId: z.uuid(), threadState: z.enum(["open", "closed", "archived"]).nullable() });
const own = z.object({
  connected: z.boolean().openapi({ description: "Whether I connected an app whose sessions can be mentioned" }),
  sessions: z.array(
    z.object({
      connectionId: z.uuid(),
      id: z.string(),
      handle: z.string(),
      title: z.string(),
      project: z.string(),
      state: card.shape.state,
      updatedAt: z.string(),
      app: sessionApp,
    }),
  ),
});
const action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("send"), prompt: z.string().trim().min(1).max(16_000) }).strict(),
  z.object({ action: z.literal("stop") }).strict(),
  z.object({ action: z.literal("refresh") }).strict(),
]);
const path = "/organizations/{orgId}/agents/{agentId}/coding";
const taskPath = "/organizations/{orgId}/coding-tasks/{id}";
const device = z.object({ id: z.uuid(), label: z.string() });
const wirePairing = z
  .object({
    machineId: z.uuid(),
    code: z.string().regex(/^\d{6}$/),
    port: z.number().int().min(1).max(65535).default(7434),
    host: z.ipv4().optional(),
    securityKey: z.string().min(1).max(95).optional(),
  })
  .strict();

export function codingServices(deps: AppDeps): CodingDeps {
  const github = githubAccess(deps);
  return {
    db: deps.db,
    pubsub: deps.adapters.pubsub,
    connectors: routineConnectorDeps(deps),
    hub: deps.extras?.sandbox?.machines?.hub,
    github: { app: () => github.app, http: github.http },
  };
}

export function codingRoutes(deps: AppDeps) {
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));
  const services = codingServices(deps);
  registerPairing(app, services, maestriPairing, wirePairing);
  app.openapi(
    createRoute({
      method: "get",
      path,
      tags,
      security,
      summary: "The agent's coding app and available team connections",
      request: { params: agent },
      responses: { 200: json(result), ...errors },
    }),
    async (c) => {
      const { orgId, agentId } = c.req.valid("param");
      return c.json(await codingSettings(deps.db, c.get("user").id, orgId, agentId), 200);
    },
  );
  app.openapi(
    createRoute({
      method: "put",
      path,
      tags,
      security,
      summary: "Set or clear the agent's preferred app and project for new coding tasks",
      request: { params: agent, body: { required: true, ...json(settings.strict()) } },
      responses: { 200: json(result), ...errors },
    }),
    async (c) => {
      const { orgId, agentId } = c.req.valid("param");
      return c.json(await setCodingDestination(services, c.get("user").id, orgId, agentId, c.req.valid("json")), 200);
    },
  );
  app.openapi(
    createRoute({
      method: "post",
      path: `${path}/projects`,
      tags,
      security,
      summary: "Projects this agent can reach in a coding app",
      request: { params: agent, body: { required: true, ...json(choose.strict()) } },
      responses: {
        200: json(z.object({ projects: z.array(z.object({ id: z.string(), name: z.string() })) })),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, agentId } = c.req.valid("param");
      return c.json(await codingProjects(services, c.get("user").id, orgId, agentId, c.req.valid("json")), 200);
    },
  );
  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/channels/{channelId}/coding-tasks",
      tags,
      security,
      summary: "Active and recent coding tasks in a channel",
      request: { params: channel },
      responses: { 200: json(z.object({ tasks: z.array(reference) })), ...errors },
    }),
    async (c) => {
      const { orgId, channelId } = c.req.valid("param");
      return c.json(await channelCodingTasks(deps.db, c.get("user").id, orgId, channelId), 200);
    },
  );
  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/coding-sessions",
      tags,
      security,
      summary: "My sessions in the apps I connected, to mention one",
      request: { params: OrgParams, query: z.object({ q: z.string().trim().max(100).default("") }) },
      responses: { 200: json(own), ...errors },
    }),
    async (c) =>
      c.json(
        await ownCodingSessions(services, c.get("user").id, c.req.valid("param").orgId, c.req.valid("query").q),
        200,
      ),
  );
  app.openapi(
    createRoute({
      method: "get",
      path: taskPath,
      tags,
      security,
      summary: "Read a coding task in a conversation I can see",
      request: { params: task },
      responses: { 200: json(card), ...errors },
    }),
    async (c) => {
      const { orgId, id } = c.req.valid("param");
      return c.json(await getCodingSession(services, c.get("user").id, orgId, id), 200);
    },
  );
  app.openapi(
    createRoute({
      method: "post",
      path: taskPath,
      tags,
      security,
      summary: "Answer, refresh or stop a connected coding task",
      request: { params: task, body: { required: true, ...json(action) } },
      responses: { 200: json(card), ...errors },
    }),
    async (c) => {
      const { orgId, id } = c.req.valid("param");
      return c.json(await controlCodingSession(services, c.get("user").id, orgId, id, c.req.valid("json")), 200);
    },
  );
  app.openapi(
    createRoute({
      method: "get",
      path: `${taskPath}/activity`,
      tags,
      security,
      summary: "What a coding session did, step by step",
      request: { params: task, query: z.object({ after: z.coerce.number().int().min(-1).default(-1) }) },
      responses: { 200: json(activity), ...errors },
    }),
    async (c) => {
      const { orgId, id } = c.req.valid("param");
      return c.json(await codingActivity(services, c.get("user").id, orgId, id, c.req.valid("query").after), 200);
    },
  );
  app.openapi(
    createRoute({
      method: "get",
      path: `${taskPath}/files`,
      tags,
      security,
      summary: "The files a coding session changed",
      request: { params: task },
      responses: { 200: json(files), ...errors },
    }),
    async (c) => {
      const { orgId, id } = c.req.valid("param");
      return c.json(await codingFiles(services, c.get("user").id, orgId, id), 200);
    },
  );
  app.openapi(
    createRoute({
      method: "get",
      path: `${taskPath}/diff`,
      tags,
      security,
      summary: "One file's change, read now from its app or its pull request",
      request: { params: task, query: z.object({ path: z.string().min(1).max(4096) }) },
      responses: { 200: json(diff), ...errors },
    }),
    async (c) => {
      const { orgId, id } = c.req.valid("param");
      return c.json(await codingFileDiff(services, c.get("user").id, orgId, id, c.req.valid("query").path), 200);
    },
  );
  app.openapi(
    createRoute({
      method: "post",
      path: `${taskPath}/merge`,
      tags,
      security,
      summary: "Merge the session's pull request",
      request: { params: task },
      responses: { 200: json(card.extend({ queued: z.boolean() })), ...errors },
    }),
    async (c) => {
      const { orgId, id } = c.req.valid("param");
      return c.json(await mergeCodingTask(services, c.get("user").id, orgId, id), 200);
    },
  );
  return app;
}

/** Explicit owner-only routes keep credentials out of agent tools and retain each app's strict request schema. */
function registerPairing<Input extends { machineId: string }>(
  app: ReturnType<typeof createAppRouter>,
  services: CodingDeps,
  pairing: MachinePairing<Input>,
  input: z.ZodType<Input>,
) {
  const pairingPath = `/organizations/{orgId}/${pairing.provider}` as const;
  const { label } = pairing;
  app.openapi(
    createRoute({
      method: "get",
      path: pairingPath,
      tags,
      security,
      summary: `Your computers and ${label} pairings`,
      request: { params: OrgParams },
      responses: {
        200: json(z.object({ computers: z.array(device), links: z.array(device.extend({ machineId: z.uuid() })) })),
        ...errors,
      },
    }),
    async (c) => c.json(await pairing.devices(services.db, c.get("user").id, c.req.valid("param").orgId), 200),
  );
  app.openapi(
    createRoute({
      method: "post",
      path: pairingPath,
      tags,
      security,
      summary: `Pair ${label} on your connected computer`,
      request: { params: OrgParams, body: { required: true, ...json(input) } },
      responses: { ...noContent, ...errors },
    }),
    async (c) => {
      await pairing.pair(services, c.get("user").id, c.req.valid("param").orgId, c.req.valid("json"));
      return c.body(null, 204);
    },
  );
  app.openapi(
    createRoute({
      method: "delete",
      path: `${pairingPath}/{id}`,
      tags,
      security,
      summary: `Disconnect your ${label} pairing without stopping remote work`,
      request: { params: OrgParams.extend({ id: z.uuid() }) },
      responses: { ...noContent, ...errors },
    }),
    async (c) => {
      const { orgId, id } = c.req.valid("param");
      await pairing.forget(services, c.get("user").id, orgId, id);
      return c.body(null, 204);
    },
  );
}
