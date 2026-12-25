import {
  AGENT_EMAIL_FILTERS,
  AGENT_EMAIL_STATES,
  AGENT_EMAIL_WRITERS,
  EMAIL_SEARCH_TEXTS,
  EMAIL_WRITER_RULES_MAX,
  getAgentEmail,
  getWorkspaceEmail,
  listAgentEmail,
  readAgentEmailThread,
  updateAgentEmail,
  updateWorkspaceEmail,
  ValidationError,
} from "@agenteschat/engine";
import { createRoute, z } from "@hono/zod-openapi";
import { apiError, errorResponse } from "../../http/errors";
import { type AppDeps, body, createAppRouter, errors, json, OrgParams, requireSession, security } from "./context";

const tags = ["Agent email"];
const AgentParams = OrgParams.extend({ agentId: z.uuid() });
const OFF = "404 `agent_mail.off` where agents have no email.";
const WHO = `Only who edits the agent (its owner, its editors, who manages it): 403 for anyone else. ${OFF}`;

const State = z.enum(AGENT_EMAIL_STATES).openapi("AgentEmailState", {
  description: "`creating`: its inbox is being made. `failed`: it couldn't be made; turning it on tries again.",
});

const Thread = z
  .object({
    id: z.uuid(),
    name: z.string().nullable(),
    address: z.string().openapi({ description: "Who it is with." }),
    subject: z.string(),
    snippet: z.string().openapi({ description: "The start of the last email; empty while that one is held." }),
    at: z.string(),
    lastIsOurs: z.boolean(),
    files: z.number().int(),
    state: z.enum(["waiting", "held", "not_answered", "failed"]).nullable().openapi({
      description:
        "`waiting`: something in it waits for a person's approval. `held`: an email in it was set aside unread, as spam or unsafe. `failed`: the agent's last email didn't arrive. `not_answered`: the last one that came in got no answer.",
    }),
    reason: z.string().nullable().openapi({ description: "Why, as a code; null while waiting." }),
    mine: z.boolean().optional().openapi({
      description: "Only while `waiting`: whether the person asking may decide what waits in it.",
    }),
  })
  .openapi("AgentEmailThread");

const Item = z
  .object({
    id: z.uuid(),
    direction: z.enum(["in", "out"]),
    fromName: z.string().nullable(),
    fromAddress: z.string(),
    to: z.array(z.string()),
    cc: z.array(z.string()),
    at: z.string(),
    text: z.string().nullable().openapi({ description: "Plain text; null while held." }),
    state: z.string().openapi({
      description:
        "`received`, `held`; an email of the agent's: `sending`, `sent`, `delivered`, `bounced`, `complained`, `failed`.",
    }),
    reason: z.string().nullable(),
    attachments: z.array(z.object({ name: z.string(), size: z.number().int() })),
    sentBy: z
      .union([z.literal("itself"), z.object({ userId: z.string() })])
      .nullable()
      .openapi({ description: "The person who approved it, or `itself`; null for one that came in." }),
  })
  .openapi("AgentEmailItem");

const Health = z
  .object({
    status: z.enum(["ok", "warning", "paused"]),
    metric: z.enum(["bounce", "complaint"]).nullable().openapi({ description: "What it is about; null while `ok`." }),
    rate: z.number().openapi({ description: "A share, like `limit`: 0.05 is 5%." }),
    limit: z.number(),
    sent: z.number().int().openapi({ description: "The emails the rate is of." }),
    resumesAt: z.string().nullable(),
  })
  .openapi("AgentEmailHealth", {
    description:
      "How the whole workspace's emails fare. `warning`: too many come back or are reported as spam. `paused`: so many that none of its agents sends until `resumesAt`; receiving goes on.",
  });

const Settings = z
  .object({
    address: z.string().nullable().openapi({ description: "Null while its address is still on the way." }),
    enabled: z.boolean(),
    state: State,
    writers: z.enum(AGENT_EMAIL_WRITERS).openapi({
      description:
        "Whose emails it reads and answers: `anyone`, `team` (the workspace's members), or `list` (`writerRules`).",
    }),
    writerRules: z.array(z.string()).openapi({ description: "Addresses and `@domains`, lowercased." }),
    health: Health,
  })
  .openapi("AgentEmailSettings");

const Workspace = z
  .object({
    domain: z.string(),
    suffix: z.string().nullable(),
    newAgents: z.boolean().openapi({ description: "Whether a new agent's email starts on." }),
    agents: z.array(
      z.object({ agentId: z.uuid(), address: z.string().nullable(), enabled: z.boolean(), state: State }),
    ),
    health: Health,
  })
  .openapi("WorkspaceEmail");

/** The agents' own email addresses (ADR 0333): what came and went, who may write, and the switches. */
export function agentMailRoutes(deps: AppDeps) {
  const { db, adapters } = deps;
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/agents/{agentId}/email",
      tags,
      security,
      summary: "An agent's email conversations, the newest first",
      description: WHO,
      request: {
        params: AgentParams,
        query: z.object({
          filter: z.enum(AGENT_EMAIL_FILTERS).optional(),
          q: z
            .string()
            .max(200)
            .optional()
            .openapi({
              description: `In names, addresses and subjects, and in the texts of the newest ${EMAIL_SEARCH_TEXTS} emails received and as many sent.`,
            }),
          cursor: z.string().max(200).optional(),
        }),
      },
      responses: {
        200: json(
          z.object({
            threads: z.array(Thread),
            counts: z.object({ waiting: z.number().int(), held: z.number().int() }).openapi({
              description: "Of all its conversations, whatever the filter.",
            }),
            nextCursor: z.string().nullable(),
            notice: z.enum(["plan", "workspace_paused"]).nullable().openapi({
              description:
                "Why it answers nobody outside now: its AI plan answers only some people, or work here is paused.",
            }),
            health: Health,
          }),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, agentId } = c.req.valid("param");
      return c.json(await listAgentEmail(db, c.get("user").id, orgId, agentId, c.req.valid("query")), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/agents/{agentId}/email/threads/{threadId}",
      tags,
      security,
      summary: "One email conversation of an agent, the oldest email first",
      description: `Its newest 200 emails. ${WHO}`,
      request: { params: AgentParams.extend({ threadId: z.uuid() }) },
      responses: {
        200: json(
          Thread.pick({ id: true, subject: true, state: true, reason: true, mine: true }).extend({
            items: z.array(Item),
            more: z.boolean().openapi({ description: "It has earlier emails than these." }),
          }),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, agentId, threadId } = c.req.valid("param");
      return c.json(await readAgentEmailThread(db, c.get("user").id, orgId, agentId, threadId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/agents/{agentId}/email/settings",
      tags,
      security,
      summary: "An agent's email address, whether it is on and who may write to it",
      description: WHO,
      request: { params: AgentParams },
      responses: { 200: json(Settings), ...errors },
    }),
    async (c) => {
      const { orgId, agentId } = c.req.valid("param");
      return c.json(await getAgentEmail(db, c.get("user").id, orgId, agentId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "patch",
      path: "/organizations/{orgId}/agents/{agentId}/email/settings",
      tags,
      security,
      summary: "Turn an agent's email on or off, and say who may write to it",
      description: `What is left out stays. It holds for every address the agent has. Off keeps the address; on again, email from before stays out. \`enabled: true\` on a \`failed\` address tries again. Audited as \`agent.email_changed\`. ${WHO}`,
      request: {
        params: AgentParams,
        body: body(
          z.object({
            enabled: z.boolean().optional(),
            writers: z.enum(AGENT_EMAIL_WRITERS).optional(),
            writerRules: z.array(z.string().max(320)).max(EMAIL_WRITER_RULES_MAX).optional(),
          }),
        ),
      },
      responses: {
        200: json(Settings),
        ...errors,
        422: errorResponse("An entry that is neither an address nor a domain (`agent_mail.rule`)"),
      },
    }),
    async (c) => {
      const { orgId, agentId } = c.req.valid("param");
      try {
        return c.json(
          await updateAgentEmail(db, c.get("user").id, orgId, agentId, c.req.valid("json"), adapters.pubsub),
          200,
        );
      } catch (error) {
        if (error instanceof ValidationError && error.code === "agent_mail.rule")
          return apiError(c, 422, error.code, error.message, error.params);
        throw error;
      }
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/email",
      tags,
      security,
      summary: "The workspace's agents' email: its domain, every agent's address and whether new agents get one",
      description: `Needs \`configure\`. ${OFF}`,
      request: { params: OrgParams },
      responses: { 200: json(Workspace), ...errors },
    }),
    async (c) => c.json(await getWorkspaceEmail(db, c.get("user").id, c.req.valid("param").orgId), 200),
  );

  app.openapi(
    createRoute({
      method: "patch",
      path: "/organizations/{orgId}/email",
      tags,
      security,
      summary: "Whether new agents get an email address, and several agents' switch at once",
      description: `\`agentIds\` (or \`all\`) and \`enabled\` go together. \`all\` is every agent of the workspace, archived ones and private ones the answer leaves out too. Audited as \`workspace.email_changed\`. Needs \`configure\`. ${OFF}`,
      request: {
        params: OrgParams,
        body: body(
          z.object({
            newAgents: z.boolean().optional(),
            agentIds: z.union([z.literal("all"), z.array(z.uuid()).min(1).max(1000)]).optional(),
            enabled: z.boolean().optional(),
          }),
        ),
      },
      responses: { 200: json(Workspace), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const { changed: _, ...email } = await updateWorkspaceEmail(
        db,
        c.get("user").id,
        orgId,
        c.req.valid("json"),
        adapters.pubsub,
      );
      return c.json(email, 200);
    },
  );
  return app;
}
