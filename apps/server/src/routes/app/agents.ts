import {
  type AgentBrainSummary,
  type AgentEmailLine,
  type Agent as AgentRow,
  type AudienceInput,
  adjustTeamAgent,
  agentBrainLines,
  agentBudgetsThisMonth,
  agentEmails,
  agentRights,
  agentStatuses,
  agentView,
  aiBeforeOwnerChange,
  allowsPrivateEndpoints,
  applyAgentSetup,
  archiveAgent,
  archiveImpact,
  askAgentProposal,
  audienceMailLoss,
  audienceOf,
  budgetPercent,
  COPY_LEFT,
  cameraScenes,
  cancelUsageQueue,
  canTalkTo,
  canViewCost,
  checkCredential,
  checkEndpoint,
  closeSetup,
  confirmSetupStep,
  createAgent,
  createAgentFromProposal,
  createAgentGroup,
  createCredential,
  createProposedAgent,
  createProposedRoutine,
  createTeam,
  decideAgentPackage,
  decideCostlyProposal,
  deleteAgent,
  deleteAgentGroup,
  deleteCredential,
  denyAgentProposal,
  denyTeam,
  duplicateAgent,
  type EndpointNet,
  editAgent,
  editorsOf,
  getAgent,
  getAgentBrain,
  getAgentProposal,
  getMembership,
  getNewAgentSetup,
  getTeam,
  HANDLE_PATTERN,
  listAgentGroups,
  listAgents,
  listCredentials,
  listEndpoint,
  listFormerAgents,
  listsAgentTo,
  listTeamTemplates,
  type Membership,
  mergeAgentGroups,
  modelListOrgsOf,
  moveAgentToGroup,
  NEW_AGENT_DEFAULTS,
  NotFoundError,
  newAgentBrainMachines,
  oldHandlesByAgent,
  orgAiStatus,
  orgRouting,
  pickerEndpoint,
  pickerModels,
  proposeChannelMove,
  publishAgentsChanged,
  publishMachineAgentsChanged,
  removeCredentialCopies,
  requireAgentManager,
  requirePermission,
  resumePlanWaits,
  reviewAgentPackage,
  revokeCredential,
  rightHandWidgetsReady,
  SETUP_AGENTS_MAX,
  seesAgentDetails,
  seesAgentFactsOnly,
  setAgentBrain,
  setReportsTo,
  speakerOf,
  summaryModelReady,
  TEAM_TEMPLATES,
  tellPace,
  unarchiveAgent,
  undoTeam,
  updateAgentGroup,
  updateEndpointModels,
  usageQueue,
  usageSummary,
  useTeamTemplate,
} from "@agenteschat/engine";
import { contextWindowOf, nanoUsdToUsd, pricesAt, usdToNanoUsd } from "@agenteschat/providers";
import { learnedPlanModels } from "@agenteschat/providers/plans";
import { isCameraScene } from "@agenteschat/ui/camera/catalog";
import { createRoute, z } from "@hono/zod-openapi";
import { apiError, errorResponse } from "../../http/errors";
import { CallPace } from "./call-schemas";
import {
  type AppDeps,
  aiCheckOf,
  aiStatusDeps,
  body,
  createAppRouter,
  errors,
  fromApp,
  json,
  keyTester,
  noContent,
  OrgParams,
  requireSession,
  security,
} from "./context";
import { credentialOut, modelIn, modelOut } from "./credential-view";
import {
  Agent,
  AgentAppearance,
  AgentAudience,
  AgentBrain,
  AgentBrakes,
  AgentEditors,
  AgentSetup,
  AgentSetupBefore,
  AgentSetupResult,
  ApprovalsLevel,
  BrainEffortSetting,
  BrainKind,
  BrainMachine,
  BrainSpeed,
  CommandApproval,
  ContextLimit,
  Credential,
  EndpointCheck,
  EndpointModel,
  EndpointStyle,
  FormerAgent,
  Model,
  NewAgentSetup,
  PlanModelOut,
  ProviderId,
  SetupStep,
  Usage,
  WorkState,
} from "./schemas";

const tags = ["Agents"];

/** How this server reaches endpoints people type (ADR 0146). */
export const endpointNet = (deps: AppDeps): EndpointNet => ({
  allowPrivate: allowsPrivateEndpoints(deps.config),
  fetch: deps.extras?.http,
  resolveHost: deps.extras?.resolveHost,
});

/** One test call per model of an endpoint, when this server has a model gateway. */
export const endpointChecks = (deps: AppDeps, userId: string, orgId: string, credentialId: string) => {
  const gateway = deps.extras?.context?.gateway;
  return gateway ? checkEndpoint(deps.db, gateway, userId, orgId, credentialId) : Promise.resolve([]);
};

/** `GET …/agents` as this person reads it: the recording view draws the same tiles from it. */
export async function agentList(db: AppDeps["db"], actor: string, orgId: string) {
  const list = await listAgents(db, actor, orgId);
  const [seesCost, budgets, brains, viewer, old, rooms, emails] = await Promise.all([
    canViewCost(db, actor, orgId),
    agentBudgetsThisMonth(db, orgId),
    agentBrainLines(db, actor, orgId, list),
    getMembership(db, actor, orgId),
    oldHandlesByAgent(db, orgId),
    cameraScenes(db, orgId),
    agentEmails(db, orgId),
  ]);
  const percent = (id: string) => {
    const b = budgets.get(id);
    return b ? budgetPercent(b.spentNanoUsd, b.budgetNanoUsd) : 0;
  };
  return list.map((a) => ({
    ...toAgent(a, actor, seesCost, percent(a.id), brains.get(a.id), viewer, emails),
    cameraScene: rooms.get(a.id) ?? null,
    previousHandles: old.get(a.id) ?? [],
  }));
}

/** An agent as this person may see it: its budget is money, so admins only (`seesCost`). */
const toAgent = (
  a: AgentRow,
  viewerId: string,
  seesCost: boolean,
  budgetUsedPercent: number | undefined,
  brain: AgentBrainSummary | undefined,
  /** The viewer's membership: the audience rule (ADR 0085) and whether they see how it works. */
  viewer: Membership | null,
  /** The agents' own addresses (`agentEmails`): who sees the agent sees its own. */
  emails: ReadonlyMap<string, AgentEmailLine>,
) => {
  const v = agentView(a);
  const { monthlyBudgetNanoUsd, ...rest } = v;
  const seesDetails = seesAgentDetails(a, viewerId, viewer);
  const listed = listsAgentTo(a, viewerId, viewer);
  const email = listed ? emails.get(a.id) : undefined;
  return {
    ...rest,
    instructions: seesDetails ? rest.instructions : "",
    seesDetails,
    ...(brain ? { brain } : {}),
    ...(budgetUsedPercent !== undefined && seesDetails ? { budgetUsedPercent } : {}),
    ...(seesCost
      ? { monthlyBudgetUsd: monthlyBudgetNanoUsd === null ? null : nanoUsdToUsd(monthlyBudgetNanoUsd) }
      : {}),
    createdAt: v.createdAt.toISOString(),
    audience: audienceOf(a),
    audienceMode: a.audienceMode,
    canTalk: canTalkTo(a, viewerId, speakerOf(viewer)),
    ...agentRights(a, viewerId, viewer),
    editors: seesDetails ? editorsOf(a) : { userIds: [], roleIds: [] },
    factsOnly: seesAgentFactsOnly(a, viewerId, viewer),
    listed,
    ...(email ? { email } : {}),
  };
};

const AgentFields = z.object({
  name: z.string().trim().min(1).max(80),
  role: z.string().max(200).optional(),
  instructions: z.string().max(500_000).optional(),
  model: z.string().optional().openapi({
    description:
      "A catalog model id, an OpenRouter model id (`maker/model`, ADR 0087), or `auto` (each run picks the model tier and effort). Defaults to `auto`.",
  }),
  credentialId: z
    .uuid()
    .nullable()
    .optional()
    .openapi({ description: "Provider credential of this organization. Null = platform key (Cloud only)." }),
  ownerUserId: z.string().nullable().optional(),
  ownerRoleId: z.uuid().nullable().optional().openapi({
    description:
      "A role that answers for it instead of a person (ADR 0085, addendum of 2026-11-21): one of the workspace's own. Naming it clears `ownerUserId`, and naming a person clears it.",
  }),
  monthlyBudgetUsd: z.number().min(0).nullable().optional().openapi({
    description:
      "Spend cap per calendar month (UTC), admins only. Null = the workspace default (every agent has a budget).",
  }),
  audience: AgentAudience.optional().openapi({
    description:
      "Who can talk to it. The agent's owner or admins can change it. A new agent without it answers only its owner (whoever holds its owner role), or everyone when nobody answers for it.",
  }),
  editors: AgentEditors.optional().openapi({
    description:
      '"Quem pode editar": who edits its instructions, role, skills and routines besides its owner and who manages it. The agent\'s owner or who manages it can change it. Audited as `agent.editors_changed`.',
  }),
  appearance: AgentAppearance.nullable().optional().openapi({
    description: "Its look (fixed allow-list). The agent's owner or admins can change it; null = the default.",
  }),
  mediaReplies: z.boolean().optional().openapi({
    description:
      "It may send a sticker or a GIF (ADR 0091): when someone asks for one, and after a light reply as often as the workspace's `agentMedia` allows; off: never. Like the other fields, editing it needs `manage_agents`. Default on.",
  }),
  voiceId: z.string().min(1).max(64).nullable().optional().openapi({
    description: "Its voice in calls (ADR 0298): an id of `GET /voices`. Who edits its instructions may change it.",
  }),
  callLook: z.enum(["calm", "natural", "expressive"]).optional().openapi({
    description: "How lively its face is in calls (ADR 0298). Who edits its instructions may change it.",
  }),
  callPace: CallPace.optional().openapi({
    description:
      "How fast it speaks in calls (ADR 0298). A call it is in now hears it from its next sentence. Who edits its instructions may change it.",
  }),
  cameraScene: z.string().max(64).refine(isCameraScene, "Not a camera room").nullable().optional().openapi({
    description:
      "The room its camera shows in calls: an id of the camera rooms. Null: its default room again. Who edits its instructions may change it.",
  }),
  shareOffice: z.boolean().optional().openapi({
    description:
      "In a call, it shares an office with teammates whose rooms are offices too. Who edits its instructions may change it.",
  }),
  brakes: AgentBrakes.partial().optional().openapi({
    description: "Its autonomy brakes (ADR 0131); the fields given change, the rest stay. Needs `manage_agents`.",
  }),
  approvalsLevel: ApprovalsLevel.nullable().optional().openapi({
    description:
      "How much it asks before acting (ADR 0173), as its own choice. Null: it follows the workspace's level again. Needs `manage_agents`. A new agent follows the workspace. It never widens what the agent may use.",
  }),
});

const budget = (usd: number | null | undefined) =>
  usd === undefined ? undefined : usd === null ? null : usdToNanoUsd(usd);

/** Who talks to an agent made from a card or a template, as the person chose before confirming. */
const NewAudience = AgentAudience.optional().openapi({
  description: "Who can talk to it. Left out: who the card says, else only whoever creates it.",
});

const ProposalParams = OrgParams.extend({ messageId: z.uuid() });
const AgentProposal = z
  .object({
    kind: z.literal("agent_proposal"),
    messageId: z.uuid(),
    channelId: z.uuid(),
    threadId: z.uuid().nullable(),
    proposedByAgentId: z.uuid(),
    forUserId: z.string().nullable(),
    params: z.object({
      draft: z.object({
        name: z.string(),
        handle: z.string(),
        role: z.string(),
        instructions: z.string(),
        appearance: AgentAppearance.nullable(),
        channelIds: z.array(z.uuid()),
        access: z.array(z.object({ connectionId: z.uuid(), level: z.enum(["read", "write"]) })),
        mail: z
          .array(
            z.object({
              accountId: z.uuid(),
              address: z.string(),
              level: z.enum(["read", "write"]),
              ownerUserId: z.string(),
            }),
          )
          .optional()
          .openapi({ description: "Mailboxes of the person who asked: only a mailbox's owner gives an agent access." }),
        routine: z
          .object({
            name: z.string(),
            prompt: z.string(),
            schedule: z.string(),
            rule: z.record(z.string(), z.unknown()).nullable(),
            cron: z.string(),
            timezone: z.string(),
            description: z.string(),
            report: z.enum(["always", "when_new"]),
            access: z.enum(["read", "act"]),
            reportsIn: z.uuid().nullable().optional().openapi({
              description: "The channel it reports in, which the agent must be in first (null: the creator's DM).",
            }),
          })
          .nullable()
          .optional()
          .openapi({
            description:
              "A routine of its own, created with it (its schedule read when proposed: `rule`, else `cron`). It reports where the card is (a DM: the creator's DM with it).",
          }),
        hello: z.string().optional().openapi({
          description: "How it introduces itself, in its own voice (ADR 0164): the speech bubble on its card.",
        }),
        later: z.array(z.string()).optional().openapi({
          description:
            "Catalog apps its job needs that aren't connected yet (preset ids): its chat asks to connect them.",
        }),
        ai: z.discriminatedUnion("kind", [
          z.object({
            kind: z.literal("account"),
            brain: z.enum(["claude_code", "codex", "cursor", "opencode", "grok", "antigravity", "devin"]),
            machineId: z.uuid(),
            accountId: z.uuid(),
            label: z.string(),
          }),
          z.object({ kind: z.literal("model") }),
          z.object({ kind: z.literal("none") }),
        ]),
      }),
      why: z.string(),
      firstTask: z.string().optional().openapi({
        description: 'What "Criar e testar" sends the new agent, from the clicker, in their DM with it.',
      }),
    }),
    state: z.enum(["pending", "creating", "created", "denied", "superseded"]).openapi({
      description: "`superseded`: a newer card of the same agent for the same handle, here, took its place.",
    }),
    askedAt: z.string().optional().openapi({
      description:
        'When the person it is for, who can\'t create agents, sent it to whoever may ("Pedir a um admin"): they may open it from their inbox.',
    }),
    agentId: z.uuid().nullable(),
    decidedByUserId: z.string().nullable(),
    decidedAt: z.string().nullable(),
    expiresAt: z.string(),
    applied: z
      .object({
        channelIds: z.array(z.uuid()),
        connectionIds: z.array(z.uuid()),
        mailAccountIds: z.array(z.uuid()),
        audience: AgentAudience.optional().openapi({
          description: "Who talks to it, as whoever created it chose on the card, over what the draft said.",
        }),
      })
      .optional()
      .openapi({
        description: "Created in one click: the lines of its draft it got (the rest waits for who may give it).",
      }),
    routineId: z.string().nullable().optional().openapi({ description: "The routine made with it." }),
    expired: z.boolean(),
    canDecide: z.boolean(),
  })
  .openapi("AgentProposal", {
    description:
      "An agent's proposal of a new agent (`meta.actionCard` of its card, ADR 0081): the draft, the AI it suggests and what was decided.",
  });

const TeamRoutine = z.object({
  name: z.string(),
  prompt: z.string(),
  schedule: z.string(),
  rule: z.record(z.string(), z.unknown()).nullable(),
  cron: z.string(),
  timezone: z.string(),
  description: z.string(),
  report: z.enum(["always", "when_new"]),
  access: z.enum(["read", "act"]),
});
const TeamProposalCard = z
  .object({
    kind: z.literal("team_proposal"),
    forUserId: z.string().nullable(),
    params: z.object({
      lead: z.string(),
      agents: z.array(
        z.object({
          name: z.string(),
          handle: z.string(),
          role: z.string(),
          line: z.string(),
          instructions: z.string(),
          appearance: AgentAppearance.nullable(),
          channel: z.string().openapi({
            description:
              "The channel it lives in, by name; empty when it lives in its DM with the person instead (a personal workspace's template, ADR 0159).",
          }),
          routines: z.array(TeamRoutine),
          firstTask: z.string().nullable(),
        }),
      ),
      newChannels: z.array(z.string()),
      skills: z.array(
        z.object({
          name: z.string(),
          title: z.string(),
          description: z.string(),
          body: z.string(),
          agents: z.array(z.string()),
        }),
      ),
      weekly: TeamRoutine.nullable(),
      approvals: z.string(),
      invite: z.array(z.string()),
      audience: AgentAudience.optional().openapi({
        description: "Who talks to its agents. Absent: only whoever creates them.",
      }),
      template: z.string().optional(),
      example: z.string().optional(),
    }),
    state: z.enum(["pending", "creating", "created", "denied", "superseded", "undone"]),
    decidedByUserId: z.string().nullable(),
    decidedAt: z.string().nullable(),
    expiresAt: z.string(),
    created: z
      .object({
        agentIds: z.array(z.uuid()),
        channelIds: z.array(z.uuid()),
        routineIds: z.array(z.uuid()),
        skillIds: z.array(z.uuid()),
        skipped: z.array(z.enum(["skills", "weekly"])),
        noAi: z.array(z.uuid()),
      })
      .optional(),
    error: z
      .object({
        step: z.string(),
        reason: z.string(),
        status: z.number().int().optional(),
        code: z.string().optional(),
        params: z.record(z.string(), z.unknown()).optional(),
      })
      .nullable()
      .optional(),
    undoneAt: z.string().optional(),
  })
  .openapi("TeamProposalCard", {
    description:
      "The right hand's team card (`meta.actionCard`, ADR 0137 §10): several agents with their channels, routines and skills, created in one click.",
  });

/** Provider credentials, agents, usage and the model catalog. */
export function agentRoutes(deps: AppDeps) {
  const { db, adapters } = deps;
  const keyWrappers = [adapters.keyWrapper];
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));
  app.use("/models", requireSession(deps.auth));

  const packageDeps = () => {
    if (!deps.extras?.artifacts) throw new NotFoundError();
    return { ...deps.extras.artifacts, pubsub: adapters.pubsub };
  };
  const packagePath = "/organizations/{orgId}/agent-packages/{messageId}";
  const packageText = (max: number) =>
    z
      .string()
      .trim()
      .min(1)
      .max(max)
      .regex(/^[^\p{Cc}\p{Cf}]+$/u);
  const packageHandle = z.string().regex(HANDLE_PATTERN);
  const packagePlaces = (max: number) =>
    z
      .array(
        z
          .number()
          .int()
          .min(0)
          .max(max - 1),
      )
      .max(max)
      .optional();
  // Within the manifest's own limits (`agent-package-format.ts`): an edit is what the package could have said.
  const PackageChoices = z
    .strictObject({
      skip: z.array(packageHandle).max(20).optional().openapi({
        description: "The agents left out, by their handle in the package. At least one comes.",
      }),
      edits: z
        .record(
          packageHandle,
          z.strictObject({
            name: packageText(80).optional(),
            handle: packageHandle.optional().openapi({
              description: "The @ the review showed. Taken here since: the next free one (`luma-2`).",
            }),
            role: packageText(200).optional(),
            instructions: z
              .string()
              .trim()
              .min(1)
              .max(50_000)
              .refine((value) => !value.includes("\0"))
              .optional(),
          }),
        )
        .refine((edits) => Object.keys(edits).length <= 20)
        .optional()
        .openapi({ description: "What the sender changed on the agents that come, by their handle in the package." }),
      skills: packagePlaces(40),
      pages: packagePlaces(100),
      tasks: packagePlaces(100),
      routines: packagePlaces(20),
      noBoard: z.boolean().optional().openapi({ description: "The board left out, and its tasks with it." }),
      audience: AgentAudience.optional().openapi({
        description: "Who talks to its agents. Left out: only the sender, who installs it.",
      }),
    })
    .openapi("PackageChoices", {
      description:
        "What the sender chose in the review (ADR 0301, addendum of 2026-12-17). Skills, pages, tasks and routines left out go by their place in the package. An agent left out takes its routines and leaves its tasks with no one on them, and a renamed agent's @ moves in the package's texts.",
    });
  app.openapi(
    createRoute({
      method: "get",
      path: packagePath,
      tags,
      security,
      summary: "Read the exact contents behind Lodi's .agentes card, as its sender",
      request: { params: ProposalParams },
      responses: {
        200: json(
          z.object({
            agents: z.array(z.record(z.string(), z.unknown())),
            mcps: z.array(z.record(z.string(), z.unknown())).optional(),
            plugins: z
              .array(z.object({ plugin: z.string(), agent: z.string(), why: z.string() }))
              .optional()
              .openapi({ description: "Plugins asked for, each on one agent by handle (ADR 0301, 2026-12-15)." }),
            skills: z.array(z.record(z.string(), z.unknown())),
            wiki: z.array(z.record(z.string(), z.unknown())),
            board: z.record(z.string(), z.unknown()).optional(),
            routines: z.array(z.record(z.string(), z.unknown())),
          }),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, messageId } = c.req.valid("param");
      return c.json(await reviewAgentPackage(packageDeps(), c.get("user").id, orgId, messageId), 200);
    },
  );
  app.openapi(
    createRoute({
      method: "post",
      path: packagePath,
      tags,
      security,
      summary: "Install the reviewed package once or dismiss its card",
      request: {
        params: ProposalParams,
        body: body(
          z.strictObject({
            decision: z.enum(["install", "decline"]),
            digest: z.string().regex(/^[a-f0-9]{64}$/),
            choices: PackageChoices.optional(),
          }),
        ),
      },
      responses: {
        200: json(
          z.object({ channelId: z.uuid(), threadId: z.uuid().nullable(), card: z.record(z.string(), z.unknown()) }),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, messageId } = c.req.valid("param");
      const { decision, digest, choices } = c.req.valid("json");
      const user = c.get("user").id;
      return c.json(await decideAgentPackage(packageDeps(), user, orgId, messageId, decision, digest, choices), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/models",
      tags,
      security,
      summary: "Models agents can use, with prices",
      description:
        "The catalog's models, then OpenRouter's (ADR 0087) while a workspace on this server has an OpenRouter key: its good picks first (`pick: true`), then the rest of its list (`pick: false`). Then the models of the signed-in person's workspaces' own endpoints (ADR 0146, `endpoint`).",
      responses: {
        200: json(
          z.object({
            models: z.array(Model),
            defaultModel: z.string().openapi({ description: "What a new agent gets when no model is chosen: `auto`." }),
            planModels: z.record(z.string(), z.array(PlanModelOut)).openapi({
              description:
                "The coding plans whose makers' public lists this server has read, by plan id: their models now. A plan not here goes by the table in `@agenteschat/providers/plans`.",
            }),
          }),
        ),
        401: errors[401],
      },
    }),
    async (c) =>
      c.json(
        {
          defaultModel: NEW_AGENT_DEFAULTS.model,
          planModels: learnedPlanModels(),
          models: (await pickerModels(db, await modelListOrgsOf(db, c.get("user").id))).map(([id, m]) => ({
            id,
            label: m.label,
            provider: m.provider,
            contextWindow: contextWindowOf(id),
            inputUsdPerMTok: pricesAt(m).input / 1000,
            outputUsdPerMTok: pricesAt(m).output / 1000,
            ...(m.pick !== undefined ? { pick: m.pick } : {}),
            ...(m.tier ? { tier: m.tier } : {}),
            ...pickerEndpoint(id, m),
            ...(m.estimated ? { estimated: true, listedBy: m.listedBy ?? [] } : {}),
          })),
        },
        200,
      ),
  );

  // ── Credentials ───────────────────────────────────────────────────────────
  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/credentials",
      tags,
      security,
      summary: "Provider credentials (metadata only)",
      request: { params: OrgParams },
      responses: { 200: json(z.object({ credentials: z.array(Credential) })), ...errors },
    }),
    async (c) => {
      const rows = await listCredentials(db, c.get("user").id, c.req.valid("param").orgId, keyWrappers);
      return c.json({ credentials: rows.map(credentialOut) }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/credentials",
      tags,
      security,
      summary: "Add a provider API key",
      description:
        "The key is encrypted at rest and never returned by any endpoint. It makes one cheap real call first: a key the provider refuses (`provider_key_invalid`), with no credit (`provider_key_no_credit`) or with no permission to call (`provider_key_denied`) is never stored, and `params` carry the provider's name and words (`said`). A provider that gives no answer about the key doesn't stop the save: `check` is `unchecked`. An OpenRouter key is checked with OpenRouter too (ADR 0087): a management key (`provider_key_management`) is never stored. `custom` (ADR 0146) takes `endpoint`, may have no key, and answers with one test call per model (`checks`).",
      request: {
        params: OrgParams,
        body: body(
          z.object({
            provider: ProviderId,
            label: z.string().trim().min(1).max(80),
            apiKey: z.string().max(500),
            workspaceId: z.string().max(128).nullable().optional().openapi({
              description:
                "Claude Console workspace ID, for a key that works in more than one workspace (sent as `anthropic-workspace-id`).",
            }),
            organization: z.string().max(128).nullable().optional().openapi({ description: "OpenAI organization id." }),
            project: z.string().max(128).nullable().optional().openapi({ description: "OpenAI project id." }),
            makeDefault: z
              .boolean()
              .optional()
              .openapi({ description: "Make it the workspace's default key in the same call (onboarding)." }),
            endpoint: z
              .object({ style: EndpointStyle, baseURL: z.string().min(1).max(500), models: z.array(EndpointModel) })
              .optional()
              .openapi({ description: "`custom` only: the endpoint's address, API and the models it offers." }),
          }),
        ),
      },
      responses: {
        201: json(Credential.extend({ checks: z.array(EndpointCheck).optional() }), "Created"),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const { endpoint, ...input } = c.req.valid("json");
      const userId = c.get("user").id;
      const row = await createCredential(
        db,
        adapters.keyWrapper,
        userId,
        orgId,
        { ...input, ...(endpoint ? { endpoint: { ...endpoint, models: endpoint.models.map(modelIn) } } : {}) },
        {
          fetch: deps.extras?.http,
          net: endpointNet(deps),
          verify: (await keyTester(deps, userId))?.verifyKey,
          keyWrappers,
        },
      );
      const checks = row.endpoint ? await endpointChecks(deps, userId, orgId, row.id) : undefined;
      return c.json({ ...credentialOut(row), ...(checks ? { checks } : {}) }, 201);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/credentials/endpoint-models",
      tags,
      security,
      summary: "What a workspace's own endpoint lists (ADR 0146), before it is saved (admins)",
      description:
        "Reads `GET {baseURL}/models` (Chat Completions) or `GET {baseURL}/v1/models` (Anthropic) with the key, which is not stored. On agentes.chat Cloud only public https addresses are reached (`url.https_required`, `url.internal`). A list the endpoint doesn't give comes back empty with `error`: the admin types ids instead.",
      request: {
        params: OrgParams,
        body: body(
          z.object({
            style: EndpointStyle,
            baseURL: z.string().min(1).max(500),
            apiKey: z.string().max(500).optional(),
          }),
        ),
      },
      responses: {
        200: json(
          z.object({
            baseURL: z.string().openapi({ description: "The address as it will be stored." }),
            models: z.array(z.object({ id: z.string(), label: z.string().optional(), images: z.boolean().optional() })),
            error: z.string().optional(),
          }),
        ),
        ...errors,
      },
    }),
    async (c) =>
      c.json(
        await listEndpoint(db, c.get("user").id, c.req.valid("param").orgId, c.req.valid("json"), endpointNet(deps)),
        200,
      ),
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/credentials/{credentialId}/models",
      tags,
      security,
      summary: "Change an endpoint's models and prices, then test each again (admins, ADR 0146)",
      request: {
        params: OrgParams.extend({ credentialId: z.uuid() }),
        body: body(z.object({ models: z.array(EndpointModel) })),
      },
      responses: { 200: json(z.object({ models: z.array(EndpointModel), checks: z.array(EndpointCheck) })), ...errors },
    }),
    async (c) => {
      const { orgId, credentialId } = c.req.valid("param");
      const userId = c.get("user").id;
      await updateEndpointModels(db, userId, orgId, credentialId, c.req.valid("json").models.map(modelIn));
      const checks = await endpointChecks(deps, userId, orgId, credentialId);
      const saved = (await listCredentials(db, userId, orgId)).find((r) => r.id === credentialId);
      return c.json({ models: (saved?.endpoint?.models ?? []).map(modelOut), checks }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/organizations/{orgId}/credentials/{credentialId}",
      tags,
      security,
      summary: "Revoke a provider API key (or delete it for good with ?purge=true)",
      description:
        "Purging is refused while the key is a default (`credential.default`) or agents use it (`credential.in_use`), so they never move to another key silently. `release=true`, sent once the person read what happens: the agents using it lose it and it stops being a default.",
      request: {
        params: OrgParams.extend({ credentialId: z.uuid() }),
        query: z.object({ purge: z.stringbool().optional(), release: z.stringbool().optional() }),
      },
      responses: { 204: noContent[204], ...errors },
    }),
    async (c) => {
      const { orgId, credentialId } = c.req.valid("param");
      const { purge, release } = c.req.valid("query");
      if (purge) await deleteCredential(db, c.get("user").id, orgId, credentialId, { release });
      else await revokeCredential(db, c.get("user").id, orgId, credentialId);
      return c.body(null, 204);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/credentials/{credentialId}/remove-copies",
      tags,
      security,
      summary: "Fold the other saved copies of this key into it (admins)",
      description:
        "The same key saved more than once (`copies` in the list) keeps this row: the agents, defaults, endpoint models and past spend of each copy move to it, then the copies are deleted.",
      request: { params: OrgParams.extend({ credentialId: z.uuid() }) },
      responses: { 200: json(z.object({ removed: z.number().int() })), ...errors },
    }),
    async (c) => {
      const { orgId, credentialId } = c.req.valid("param");
      return c.json(await removeCredentialCopies(db, keyWrappers, c.get("user").id, orgId, credentialId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/credentials/{credentialId}/check",
      tags,
      security,
      summary: "Try a stored key with one cheap real call (admins)",
      description:
        "Answers as saving a key does: `check` is `ok` or `unchecked`, and a refusal comes as `provider_key_invalid`, `provider_key_no_credit` or `provider_key_denied`.",
      request: { params: OrgParams.extend({ credentialId: z.uuid() }) },
      responses: { 200: json(z.object({ check: z.enum(["ok", "unchecked"]) })), ...errors },
    }),
    async (c) => {
      const { orgId, credentialId } = c.req.valid("param");
      const userId = c.get("user").id;
      const gateway = await keyTester(deps, userId);
      if (!gateway) return c.json({ check: "unchecked" as const }, 200);
      return c.json({ check: await checkCredential(db, gateway, userId, orgId, credentialId) }, 200);
    },
  );

  // ── Agents ────────────────────────────────────────────────────────────────
  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/agents",
      tags,
      security,
      summary: "Agents of the organization",
      request: { params: OrgParams },
      responses: { 200: json(z.object({ agents: z.array(Agent) })), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      return c.json({ agents: await agentList(db, c.get("user").id, orgId) }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/former-agents",
      tags,
      security,
      summary: "Agents no longer in the team (archived or deleted): the name, role and look their messages still show",
      request: { params: OrgParams },
      responses: { 200: json(z.object({ agents: z.array(FormerAgent) })), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      return c.json({ agents: await listFormerAgents(db, c.get("user").id, orgId) }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/ai-status",
      tags,
      security,
      summary: "Whether each agent has an AI to think with, whether the organization has any, and who picks the agents",
      description:
        "Per agent: `ready`; `no_ai` with why (`no_key`, `not_signed_in`, `no_computer`, `cli_missing`: nothing to think with; `own`: with `not_signed_in`, the CLI whose own sign-in isn't there on the computer, where the agent has no account); `waiting` (its computer is away for now). `any`: an agent that isn't archived is ready or waiting. `routing` (ADR 0074): who picks the agents for a message nobody mentioned, for the workspace (`by`) and for the caller's own messages (`mine`): Jev, the organization's small model (`model`), people's own plans (only for their own messages), rules, or `off` (only mentions). `checks`: what checks an agent's reply at its turn's end: Jev, the small model, a plan where neither is set up (`plan`: the caller's own, `claude` or `chatgpt`, null for each agent's own), or `off`; null with the router off. `noSmallModel`: with `rules`, the default key's provider, which has no small model. `apiKey`: a key of its own, or the server's own Claude key. Computed on each request; no key is read.",
      request: { params: OrgParams },
      responses: {
        200: json(
          z.object({
            any: z.boolean(),
            agents: z.array(
              z.object({
                agentId: z.uuid(),
                state: z.enum(["ready", "no_ai", "waiting"]),
                reason: z
                  .enum([
                    "no_key",
                    "not_signed_in",
                    "no_computer",
                    "cli_missing",
                    "computer_away",
                    "computer_failed",
                    "cli_failed",
                    "plan_limit",
                    "model_limit",
                    "model_region",
                    "model_off",
                    "plan_inactive",
                    "commands_off",
                    "plan_not_shared",
                    "plans_not_yours",
                    "runner_outdated",
                    "plan_tools",
                    "account_on_hold",
                  ])
                  .optional(),
                own: z.enum(["claude_code", "codex", "cursor", "opencode", "grok", "antigravity", "devin"]).optional(),
                owner: z.string().optional().openapi({
                  description:
                    "With `plans_not_yours`: whose the workspace's plans are (each serves only the person who connected it).",
                }),
                plan: z
                  .string()
                  .optional()
                  .openapi({ description: 'With `plans_not_yours`: what that plan is ("Claude").' }),
                provider: z.string().optional().openapi({
                  description: "Ready on an API key with Automático: the maker of the key it thinks with.",
                }),
                background: z.enum(["ready", "no_ai", "waiting"]).optional().openapi({
                  description:
                    "Its state for background work (a routine, a widget's build) where that differs from `state`: the right hand's thinks with the workspace's own AI, nobody's.",
                }),
                signedOut: z
                  .object({
                    accountId: z.string(),
                    label: z.string(),
                    machineId: z.uuid(),
                    ownerUserId: z.string().nullable(),
                    via: z.string().optional(),
                    hold: z.object({ appealUrl: z.string().optional() }).optional().openapi({
                      description:
                        "Not signed out: its provider put it on hold (`account_on_hold`), with the provider's appeal link when its CLI printed one.",
                    }),
                  })
                  .optional()
                  .openapi({
                    description:
                      "Its own account is signed out (`not_signed_in` on an account, not the computer's own sign-in): which, on which computer and whose, who signs it in again. `via`: the account its runs go on with meanwhile (then `ready`); absent when it is pinned to its account or no other account can.",
                  }),
              }),
            ),
            routing: z.object({
              by: z.enum(["jev", "model", "plans", "rules", "off"]),
              mine: z.enum(["jev", "model", "plan", "rules", "off"]),
              model: z.string().nullable(),
              noSmallModel: z.string().nullable(),
            }),
            checks: z
              .object({
                by: z.enum(["jev", "model", "plan", "off"]),
                model: z.string().nullable(),
                plan: z.enum(["claude", "chatgpt"]).nullable(),
              })
              .nullable(),
            apiKey: z.boolean(),
            /** Memory reflects on finished conversations: a summary model it can call (ADR 0167). */
            reflection: z.boolean(),
            widgetsReady: z.array(z.string()).openapi({
              description:
                "The right hand's widgets waiting for an AI, or stopped after failing in a row, whose build has one now, among those the viewer sees: whose AI its build thinks with is each widget's own people's (who made it, its routine's creator, else the workspace's).",
            }),
          }),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const userId = c.get("user").id;
      await requirePermission(db, userId, orgId, "read");
      const status = aiStatusDeps(deps);
      const context = deps.extras?.context;
      const [ai, routing, reflection, widgetsReady] = await Promise.all([
        orgAiStatus(status, orgId, userId),
        orgRouting(status, deps.extras?.router?.routing ?? null, orgId, userId),
        context ? summaryModelReady(context, orgId) : false,
        rightHandWidgetsReady({ db, ai: status }, orgId, userId),
      ]);
      return c.json({ ...ai, ...routing, reflection, widgetsReady }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/agent-status",
      tags,
      security,
      summary: "Each agent's presence (online, busy, away, out of office, offline) and what it says it is doing",
      description:
        'From its work (ADR 0084): `busy` on a routine, a task, a run going for over 2 minutes or one rated heavy, or when it said so; `online` while answering, or active in the last 10 minutes (a run waiting on an answer or an approval counts from its last change; one never active, from when it was made); `away` after that, the right hand too (the apps say "Inativo"); `out` (out of office, §12) while its plan is at its limit or its monthly budget is spent, with an `out_of_plan`/`out_of_budget` line whose `until` says when it is back, and the router leaves it out of messages nobody mentioned it in; `offline` when held. An agent with no AI is drawn offline by the apps (`ai-status`). `status`: its own words (`set_status`), a line picked for its run (`kind` + `subject`), or what its run waits on; gone when the run ends unless it set `until`. Refreshed on `agent.status` events and every 30 seconds while open.',
      request: { params: OrgParams },
      responses: {
        200: json(
          z.object({
            agents: z.array(
              z.object({
                agentId: z.uuid(),
                presence: z.enum(["online", "busy", "away", "out", "offline"]),
                status: z
                  .object({
                    by: z.enum(["self", "auto", "wait"]).openapi({
                      description: "Its own words (`text`), a line picked for its run, or what its run waits on.",
                    }),
                    text: z.string().nullable(),
                    kind: z
                      .enum([
                        "task",
                        "routine",
                        "mission",
                        "channel",
                        "browsing",
                        "coding",
                        "files",
                        "wiki",
                        "planning",
                        "data",
                        "mail",
                        "connector",
                        "computer",
                        "waiting_approval",
                        "waiting_answer",
                        "waiting_computer",
                        "queued_computer",
                        "waiting_plan",
                        "waiting_budget",
                        "out_of_plan",
                        "out_of_budget",
                        "provider_down",
                        "work",
                      ])
                      .nullable()
                      .openapi({ description: "With `auto`/`wait`: what it does, worded by the app." }),
                    subject: z.string().nullable(),
                    emoji: z.string().nullable(),
                    until: z.string().nullable(),
                    since: z.string().optional().openapi({ description: "Background work: since when." }),
                    count: z.number().optional().openapi({ description: "Background work: how many at once." }),
                    second: z.string().nullable().optional().openapi({ description: "A second work's title." }),
                    wait: z
                      .enum(["approval", "answer", "plan", "computer", "line"])
                      .optional()
                      .openapi({ description: "One background work that waits: on what." }),
                  })
                  .nullable(),
                activeAt: z.string().nullable(),
                working: z.boolean().openapi({
                  description:
                    "Something of its own thinks now (a run, or long work at work): drawn at work whatever its AI reads as for the viewer.",
                }),
                budgetPaused: z.literal(true).optional().openapi({
                  description: "Work of its waits on its monthly budget: #general's team-stalled line names it.",
                }),
                work: z
                  .object({
                    state: WorkState.openapi({
                      description:
                        "`you`: it waits on your decision (you may decide its approval) or your answer; `working`; waiting on someone else's approval or answer, on its computer or its AI provider; `queued`: in line; `later`: nothing on, and a return it set comes at `at` where you read.",
                    }),
                    ask: z.enum(["approval", "answer"]).nullable().openapi({ description: "With `you`: on what." }),
                    since: z.string().openapi({
                      description:
                        "Working: since the hand-off (work another agent handed it), else since the run started. Waiting or in line: since the wait began.",
                    }),
                    runId: z.uuid(),
                    channelId: z.uuid().nullable().openapi({
                      description:
                        "Where it shows when you read it: its conversation, or for work another agent handed it, where that agent handed it off. Null otherwise.",
                    }),
                    channelKind: z.enum(["channel", "dm", "task", "file", "code"]).nullable(),
                    channelName: z.string().nullable(),
                    threadId: z.uuid().nullable(),
                    messageId: z
                      .uuid()
                      .nullable()
                      .openapi({ description: "The reply that handed it off, once posted." }),
                    forAgentId: z.uuid().nullable().openapi({ description: "The agent that handed it off." }),
                    routine: z.boolean().openapi({ description: "A routine's work: no conversation holds it." }),
                    count: z.number().int().openapi({ description: "How many runs it has on." }),
                    at: z.string().optional().openapi({ description: "With `later`: when it comes back (ISO)." }),
                    private: z.literal(true).optional().openapi({
                      description:
                        "Its conversation is one you don't read (someone else's DM, a private channel you're not in): no place to open.",
                    }),
                  })
                  .nullable()
                  .openapi({
                    description:
                      "Its most important work for you (waiting on you, working, waiting on someone else, in line, a return to come; then the oldest), with where it shows if you read that conversation (ADR 0084). Null: none.",
                  }),
              }),
            ),
          }),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      return c.json({ agents: await agentStatuses(db, c.get("user").id, orgId) }, 200);
    },
  );

  const TeamAgent = z.object({
    id: z.uuid(),
    name: z.string(),
    handle: z.string(),
    role: z.string(),
    appearance: AgentAppearance.nullable(),
    ownerUserId: z.string().nullable(),
    ownerRoleId: z.uuid().nullable().openapi({ description: "A role that answers for it instead of a person." }),
    reportsToAgentId: z.uuid().nullable().openapi({ description: "Responde a: the agent it reports to, if any." }),
    capabilities: z.array(z.string()).openapi({
      description:
        "What it can do, as stable group keys (`drive`, `github`, `calendar`, `custom`…); empty without `seesDetails`.",
    }),
    busy: z.boolean().openapi({ description: "Working on something right now." }),
    channelIds: z
      .array(z.uuid())
      .openapi({ description: "The channels it is in that the current person may see, in the sidebar's order." }),
    canTalk: z.boolean(),
    seesDetails: z.boolean().openapi({ description: "Whether the current person sees how it works." }),
    factsOnly: z.boolean().optional().openapi({
      description:
        "A teammate's private agent seen through \"Editar agentes\" (ADR 0085, addendum of 2026-11-24): listed on Equipe with a lock, its page shows its facts and this month's usage, never how it works, and nothing to change. Absent (older servers): false.",
    }),
    canManage: z.boolean().openapi({
      description: "Whether the current person manages it (`manage_agents` where it reaches, ADR 0085 addendum).",
    }),
  });
  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/team",
      tags,
      security,
      summary: "The agents as a team: grouped by responsible person, with who consulted whom in the last day",
      request: { params: OrgParams },
      responses: {
        200: json(
          z.object({
            agents: z.array(TeamAgent),
            people: z.array(z.object({ id: z.string(), name: z.string(), image: z.string().nullable() })),
            consultations: z.array(
              z.object({
                id: z.uuid(),
                askerAgentId: z.uuid(),
                targetAgentId: z.uuid(),
                status: z.string(),
                createdAt: z.string(),
              }),
            ),
          }),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const team = await getTeam(db, c.get("user").id, orgId);
      return c.json(
        {
          ...team,
          consultations: team.consultations.map((x) => ({ ...x, createdAt: x.createdAt.toISOString() })),
        },
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/team/channel-move",
      tags,
      security,
      summary:
        "Propose moving an agent to another channel, as the team's right hand's settings card in the person's DM with it (ADR 0148); nothing changes until applied",
      request: {
        params: OrgParams,
        body: body(
          z.object({
            agentId: z.uuid(),
            fromChannelId: z.uuid().nullable(),
            toChannelId: z.uuid(),
            reason: z.string().trim().min(1).max(500),
          }),
        ),
      },
      responses: {
        201: json(z.object({ channelId: z.uuid(), messageId: z.uuid(), rightHandId: z.uuid() }), "Created"),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      return c.json(
        await proposeChannelMove({ db, pubsub: adapters.pubsub }, c.get("user").id, orgId, c.req.valid("json")),
        201,
      );
    },
  );

  /** A new agent as the person who made it reads it, once the computer it was born on lists its agents again. */
  const madeAgent = async (agent: AgentRow, userId: string) => {
    if (agent.machineId) await publishMachineAgentsChanged(adapters.pubsub, agent.orgId);
    const [seesCost, viewer, emails] = await Promise.all([
      canViewCost(db, userId, agent.orgId),
      getMembership(db, userId, agent.orgId),
      agentEmails(db, agent.orgId, agent.id),
    ]);
    return toAgent(agent, userId, seesCost, undefined, undefined, viewer, emails);
  };

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/agents",
      tags,
      security,
      summary: "Create an agent",
      request: {
        params: OrgParams,
        body: body(
          AgentFields.extend({
            handle: z.string().min(2).max(32),
            proposal: z.uuid().optional().openapi({
              description: "The card of an agent's proposal it comes from (ADR 0081): it is marked created.",
            }),
            audienceChosen: z.boolean().optional().openapi({
              description:
                "The person chose `audience` on the screen. With `proposal`, without it, who the card says talks to the agent holds (else only its owner), whatever `audience` says. From the phone app, without it, an `everyone` counts as left out. Both fill it in by themselves in versions that never ask.",
            }),
            autonomy: CommandApproval.optional().openapi({
              description:
                "The Autonomia it starts with (ADR 0094, the last setup's). Default: low_risk_auto. Whoever may create it may set it: an admin, or its owner (without Manage agents, only your own agent).",
            }),
            email: z.boolean().optional().openapi({
              description:
                "Whether its own email address starts on. Off keeps the address for it. Default: the workspace's `newAgents` (`GET …/email`). Ignored where agents have no email.",
            }),
            setup: z
              .object({
                role: z
                  .string()
                  .regex(/^[a-z][a-z_-]{0,31}$/)
                  .nullable(),
                hello: z.string().max(500).optional().openapi({
                  description: "How it introduced itself on its card, in its own voice (ADR 0164): its first message.",
                }),
                starter: z
                  .string()
                  .regex(/^[a-z][a-z_-]{0,31}$/)
                  .optional()
                  .openapi({ description: "The personal starter it began as (`clara`, ADR 0159 §3)." }),
                apps: z
                  .record(z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/), z.enum(["read", "write"]))
                  .refine((apps) => Object.keys(apps).length <= 12, { message: "At most 12 apps" })
                  .optional()
                  .openapi({
                    description:
                      "The apps it was made to use (catalog connector ids) at their levels (ADR 0164): its checklist suggests them; the levels of the ones already connected are set by the app.",
                  }),
              })
              .optional()
              .openapi({
                description:
                  "The ready-made role it starts from (`support`), for its setup checklist's suggestions (ADR 0155 §2), and what its card said (ADR 0164). Every new agent gets the checklist; without it, no role.",
              }),
          }),
        ),
      },
      responses: { 201: json(Agent, "Created"), ...errors },
    }),
    async (c) => {
      const { monthlyBudgetUsd, audience, audienceChosen, editors, appearance, proposal, brakes, ...input } =
        c.req.valid("json");
      const orgId = c.req.valid("param").orgId;
      // A phone app that never asks who talks to a new agent sends everyone by itself: nobody shared it.
      const filledIn = fromApp(c) && audience?.mode === "everyone" && !audienceChosen;
      const make = (talks?: AudienceInput) =>
        createAgent(
          db,
          c.get("user").id,
          orgId,
          {
            ...input,
            monthlyBudgetNanoUsd: budget(monthlyBudgetUsd),
            ...(brakes ? { autonomyBrakes: brakes } : {}),
            // Who talks to it, who edits it besides its owner (ADR 0085 addendum of 2026-11-17) and its look, made
            // with it: an audience that leaves its creator out never refuses the rest, and a value refused makes none.
            ...(talks ? { audience: talks } : {}),
            ...(editors ? { editors } : {}),
            ...(appearance ? { appearance } : {}),
          },
          // New agents start on "Automático".
          NEW_AGENT_DEFAULTS,
          // The person's Criar agente: where it thinks is where the next one starts (ADR 0094; its model starts on Automático).
          { remember: true, pubsub: adapters.pubsub },
        );
      const agent = proposal
        ? await createAgentFromProposal(
            { db, pubsub: adapters.pubsub },
            c.get("user").id,
            orgId,
            proposal,
            make,
            audienceChosen ? audience : undefined,
          )
        : await make(filledIn ? undefined : audience);
      return c.json(await madeAgent(agent, c.get("user").id), 201);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/autonomy-proposals/{signalId}",
      tags,
      security,
      summary: "Decide an agent's proposal of costly work nobody asked for",
      description:
        "The proposal card (ADR 0131 §3): `go` for this run, `not_now`, or `always` / `never` remembered on the agent for this kind. The person it is for, the agent's owner or someone who manages agents. The run that asked hears it and wakes.",
      request: {
        params: OrgParams.extend({ signalId: z.uuid() }),
        body: body(z.object({ decision: z.enum(["go", "not_now", "never", "always"]) })),
      },
      responses: { 200: json(z.object({ state: z.enum(["go", "not_now", "never", "always"]) })), ...errors },
    }),
    async (c) => {
      const { orgId, signalId } = c.req.valid("param");
      const out = await decideCostlyProposal(
        { db, pubsub: adapters.pubsub },
        c.get("user").id,
        orgId,
        signalId,
        c.req.valid("json").decision,
      );
      return c.json(out, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/agent-proposals/{messageId}",
      tags,
      security,
      summary: "An agent's proposal of a new agent (its card's message), for whoever reads its conversation",
      request: { params: ProposalParams },
      responses: { 200: json(AgentProposal), ...errors },
    }),
    async (c) => {
      const { orgId, messageId } = c.req.valid("param");
      const gateway = deps.extras?.context?.gateway;
      return c.json(await getAgentProposal({ db, gateway }, c.get("user").id, orgId, messageId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/agent-proposals/{messageId}/create",
      tags,
      security,
      summary: "Create a proposed agent as it is, in one click (who may create agents)",
      description:
        "The agent from the draft, owned by whoever creates it, with each line they may give it: its AI (an account of theirs), its channels, its access to the connected apps (an admin's), the mailboxes (only their owner's) and its routine. The card (`applied`, `routineId`) says what it got; the agent that proposed it is told what waits for whom. With `test` (\"Criar e testar\") and a card that has a `firstTask`, the task is then sent from you in your DM with it (`testChannelId`).",
      request: {
        params: ProposalParams,
        body: { ...body(z.object({ test: z.boolean().optional(), audience: NewAudience })), required: false },
      },
      responses: {
        201: json(
          z.object({
            agent: Agent,
            proposal: AgentProposal,
            ai: z.enum(["account", "model", "none"]).openapi({
              description: "What it thinks with now (the clicker's account, the workspace's model or nothing yet).",
            }),
            testChannelId: z
              .uuid()
              .nullable()
              .openapi({ description: '"Criar e testar": the DM its first task went to.' }),
          }),
          "Created",
        ),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, messageId } = c.req.valid("param");
      const userId = c.get("user").id;
      const gateway = deps.extras?.context?.gateway;
      const { test, audience } = c.req.valid("json") ?? {};
      const made = await createProposedAgent({ db, pubsub: adapters.pubsub, gateway }, userId, orgId, messageId, {
        test: test === true,
        ...(audience ? { audience } : {}),
      });
      if (made.agent.machineId) await publishMachineAgentsChanged(adapters.pubsub, orgId);
      return c.json(
        {
          agent: toAgent(
            made.agent,
            userId,
            await canViewCost(db, userId, orgId),
            undefined,
            undefined,
            await getMembership(db, userId, orgId),
            await agentEmails(db, orgId, made.agent.id),
          ),
          proposal: made.proposal,
          ai: made.ai,
          testChannelId: made.testChannelId,
        },
        201,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/agent-proposals/{messageId}/routine",
      tags,
      security,
      summary: "Create the routine a proposal came with, for the agent created from it in the review",
      description:
        "After the review put the agent where the routine reports. Once (409 `agent_proposal.routine_made`); the routine's own rules apply (the agent's owner or an admin).",
      request: { params: ProposalParams },
      responses: { 200: json(AgentProposal), ...errors },
    }),
    async (c) => {
      const { orgId, messageId } = c.req.valid("param");
      return c.json(
        await createProposedRoutine({ db, pubsub: adapters.pubsub }, c.get("user").id, orgId, messageId),
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/agent-proposals/{messageId}/deny",
      tags,
      security,
      summary: "Say no to an agent's proposal of a new agent (who may create agents): the card stays, marked denied",
      request: { params: ProposalParams },
      responses: { 200: json(AgentProposal), ...errors },
    }),
    async (c) => {
      const { orgId, messageId } = c.req.valid("param");
      return c.json(await denyAgentProposal({ db, pubsub: adapters.pubsub }, c.get("user").id, orgId, messageId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/agent-proposals/{messageId}/ask",
      tags,
      security,
      summary: "Send a proposed agent you can't create to whoever may (\"Pedir a um admin\", the right hand's cards)",
      description:
        "Only the person it was proposed for, once (409 `agent_proposal.asked`), while it is open. Each person who may create agents gets a waiting inbox entry (`change_request`) and may open the card from it.",
      request: { params: ProposalParams },
      responses: { 200: json(AgentProposal), ...errors },
    }),
    async (c) => {
      const { orgId, messageId } = c.req.valid("param");
      return c.json(await askAgentProposal({ db, pubsub: adapters.pubsub }, c.get("user").id, orgId, messageId), 200);
    },
  );

  const TeamParams = OrgParams.extend({ messageId: z.uuid() });
  const TeamCardResult = z
    .object({
      card: TeamProposalCard,
      noAi: z.array(z.uuid()).optional().openapi({
        description: "Agents created with nothing to think with yet: the app opens Connect AI for them.",
      }),
    })
    .openapi("TeamCardResult");
  const teamDeps = () => ({ db, pubsub: adapters.pubsub, gateway: deps.extras?.context?.gateway });

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/team-proposals/{messageId}/create",
      tags,
      security,
      summary: 'Create the whole team on the right hand\'s team card ("Criar o time", who may create agents)',
      description:
        "Its channels, agents, their channels and routines, its skills (admins) and the right hand's weekly check (who manages its routines), as you, in one transaction. A step that fails creates nothing: the card stays open with `error` (which step, and why). Created, the card carries `created` (for Desfazer and what was left out).",
      request: {
        params: TeamParams,
        body: { ...body(z.object({ audience: NewAudience })), required: false },
      },
      responses: { 200: json(TeamCardResult), ...errors },
    }),
    async (c) => {
      const { orgId, messageId } = c.req.valid("param");
      const { audience } = c.req.valid("json") ?? {};
      return c.json(await createTeam(teamDeps(), c.get("user").id, orgId, messageId, audience), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/team-proposals/{messageId}/deny",
      tags,
      security,
      summary: "Dismiss the right hand's team card (whoever it was for, or who may create agents)",
      request: { params: TeamParams },
      responses: { 200: json(TeamCardResult), ...errors },
    }),
    async (c) => {
      const { orgId, messageId } = c.req.valid("param");
      return c.json(await denyTeam(teamDeps(), c.get("user").id, orgId, messageId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/team-proposals/{messageId}/undo",
      tags,
      security,
      summary: "Undo a team created from its card, within a day (whoever created it, or an admin)",
      description:
        "Its routines and skills go; its agents and the channels it created are archived. 409 `team_proposal.undo_expired` after a day.",
      request: { params: TeamParams },
      responses: { 200: json(TeamCardResult), ...errors },
    }),
    async (c) => {
      const { orgId, messageId } = c.req.valid("param");
      return c.json(await undoTeam(teamDeps(), c.get("user").id, orgId, messageId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "patch",
      path: "/organizations/{orgId}/team-proposals/{messageId}/agents/{handle}",
      tags,
      security,
      summary: 'Adjust one agent on an open team card before the team is created ("Ajustar")',
      request: {
        params: TeamParams.extend({ handle: z.string().min(1).max(32) }),
        body: body(
          z.object({
            name: z.string().max(80).optional(),
            role: z.string().max(200).optional(),
            line: z.string().max(300).optional(),
            instructions: z.string().max(500_000).optional(),
            channel: z.string().max(81).optional(),
            firstTask: z.string().max(500).optional(),
          }),
        ),
      },
      responses: { 200: json(TeamCardResult), ...errors },
    }),
    async (c) => {
      const { orgId, messageId, handle } = c.req.valid("param");
      return c.json(
        await adjustTeamAgent(teamDeps(), c.get("user").id, orgId, messageId, handle, c.req.valid("json")),
        200,
      );
    },
  );

  const TemplateView = z
    .object({
      id: z.enum(TEAM_TEMPLATES),
      name: z.string(),
      sub: z.string(),
      description: z.string(),
      team: TeamProposalCard.shape.params,
    })
    .openapi("TeamTemplate");

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/team-templates",
      tags,
      security,
      summary: 'The team templates ("See team templates"), in your language',
      description:
        "By business type; in a personal workspace, by area of the person's life instead, whose agents live in their DM with the person and make no channel (ADR 0159). Any template's id can be used in either mode.",
      request: { params: OrgParams, query: z.object({ locale: z.string().max(20).optional() }) },
      responses: { 200: json(z.object({ templates: z.array(TemplateView) })), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const context = deps.extras?.context;
      const templates = await listTeamTemplates({ db, context }, c.get("user").id, orgId, c.req.valid("query").locale);
      return c.json({ templates }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/team-templates/{templateId}/use",
      tags,
      security,
      summary: 'Create a template\'s team at once ("Criar o time")',
      description:
        "No model call, so it works on a billing hold too: the team is made, and its card in your DM with the right hand reads created, with Undo for a day (ADR 0155 §6). `state` is `pending` with the card's error when a step failed.",
      request: {
        params: OrgParams.extend({ templateId: z.enum(TEAM_TEMPLATES) }),
        body: {
          ...body(z.object({ locale: z.string().max(20).optional(), audience: NewAudience })),
          required: false,
        },
      },
      responses: {
        200: json(
          z.object({
            channelId: z.uuid(),
            messageId: z.uuid(),
            state: z.enum(["pending", "creating", "created", "denied", "superseded", "undone"]),
            error: z
              .object({
                step: z.string(),
                reason: z.string(),
                status: z.number().int().optional(),
                code: z.string().optional(),
                params: z.record(z.string(), z.unknown()).optional(),
              })
              .nullable()
              .openapi({ description: "The step that failed and why, as the card keeps it; null once created." }),
          }),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, templateId } = c.req.valid("param");
      const context = deps.extras?.context;
      const { locale, audience } = c.req.valid("json") ?? {};
      const userId = c.get("user").id;
      const out = await useTeamTemplate({ ...teamDeps(), context }, userId, orgId, templateId, locale, audience);
      return c.json(out, 200);
    },
  );

  /** The team's right hand's AIs (ADR 0137 §11): the caller's own (the default) or the workspace's. */
  const BrainScope = z.enum(["mine", "workspace"]).openapi({
    description:
      "The team's right hand only: `mine`, the caller's own AI for their DM with it (any member); `workspace`, what every DM thinks with while its person has none (admins). Ignored for other agents.",
  });

  const AgentParams = OrgParams.extend({ agentId: z.uuid() });

  const UsageQueueRow = z.object({
    runId: z.uuid(),
    kind: z.enum(["conversation", "routine", "work"]),
    channelId: z.uuid(),
    threadId: z.uuid().nullable(),
    channelKind: z.string(),
    channelName: z.string().nullable().openapi({ description: "Null for a DM." }),
    messageId: z.uuid().openapi({ description: 'What it answers ("Ver conversa" opens it).' }),
    askers: z
      .array(z.string())
      .openapi({ description: "Who asked (people's ids): the trigger's author, then who joined." }),
    since: z.string().openapi({ description: "When it first paused." }),
    after: z.object({ count: z.number().int(), names: z.array(z.string()) }).openapi({
      description: "What was posted in its conversation after it: how many messages, and by whom.",
    }),
    state: z.enum(["queued", "answering"]),
    title: z.string().nullable().openapi({ description: "A routine's or a long work's title." }),
    mayStop: z.boolean().openapi({ description: "The viewer may say not to run it (who asked, the owner, an admin)." }),
  });
  const UsageQueueClosedRow = z.object({
    runId: z.uuid(),
    channelId: z.uuid(),
    threadId: z.uuid().nullable(),
    channelKind: z.string(),
    channelName: z.string().nullable(),
    messageId: z.uuid().openapi({ description: "The skipped note." }),
    closed: z.object({
      reason: z.enum(["solved", "withdrawn", "task_canceled", "mixed"]),
      who: z
        .object({ name: z.string(), userId: z.string().optional(), agentId: z.string().optional() })
        .optional()
        .openapi({ description: "Who was credited: the asker (withdrawn), who answered, or who canceled the task." }),
      askers: z.array(z.string()).openapi({ description: "Who asked: they may answer it anyway." }),
      at: z.string(),
    }),
    continuedRunId: z.uuid().nullable().openapi({ description: "Someone asked it to answer anyway: that run." }),
    mayAnswer: z.boolean().openapi({
      description:
        'The viewer may press "Responder mesmo assim" (`POST …/runs/{runId}/continue`): who asked, the owner, an admin, for 7 days.',
    }),
  });
  const UsageQueue = z
    .object({
      agentId: z.uuid(),
      reason: z.enum(["plan", "budget"]).nullable(),
      plan: z.string().nullable(),
      resetsAt: z.string().nullable(),
      account: z.object({ id: z.uuid(), label: z.string() }).nullable().openapi({
        description:
          "A plan's line: the account it waits on, another than the agent's own when its run went on with the next account of the order (ADR 0041 §6); null: the computer's own sign-in, or a budget.",
      }),
      chain: z.number().int().nullable().openapi({
        description:
          "Every account of the order is at its limit: how many (`resetsAt` is when the first one resets); null otherwise.",
      }),
      sharedWith: z.array(z.uuid()).openapi({ description: "Other agents waiting in the same plan's line." }),
      rows: z.array(UsageQueueRow),
      hidden: z.number().int().openapi({ description: "Waiting in conversations the viewer can't read." }),
      mayStopAll: z.boolean().openapi({ description: "\"Don't run any\": the agent's owner and admins." }),
      closed: z.array(UsageQueueClosedRow).openapi({
        description: "Catch-ups skipped in the last day as already handled (ADR 0136), newest first.",
      }),
    })
    .openapi("UsageQueue");
  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/agents/{agentId}/usage-queue",
      tags,
      security,
      summary: "What an agent picks up when its plan or budget is back, in order",
      description:
        "One row per conversation waiting on the agent's plan or budget (ADR 0118), people's first, then long work, then routines, each by when it first paused; the one answering now first. Rows only for conversations the viewer reads (`hidden` counts the rest). Refetch on `agent.status` events.",
      request: { params: AgentParams },
      responses: { 200: json(UsageQueue), ...errors },
    }),
    async (c) => {
      const { orgId, agentId } = c.req.valid("param");
      return c.json(await usageQueue(db, c.get("user").id, orgId, agentId), 200);
    },
  );
  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/agents/{agentId}/usage-queue/cancel",
      tags,
      security,
      summary: "Don't run anything waiting on the agent's plan or budget",
      description:
        "Every conversation, routine and long work waiting on the agent's plan or budget is stopped, each audited as a stop and its note saying it won't run. The agent's owner and admins.",
      request: { params: AgentParams },
      responses: {
        200: json(z.object({ canceled: z.number().int(), skipped: z.number().int() })),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, agentId } = c.req.valid("param");
      return c.json(await cancelUsageQueue({ db, pubsub: adapters.pubsub }, c.get("user").id, orgId, agentId), 200);
    },
  );
  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/agents/{agentId}/usage-queue/retry",
      tags,
      security,
      summary: "Ask the agent's plan again now for what waits on its limit (Try now)",
      description:
        "What waits at the limit of the agent's plan goes on now, in line, in the conversations the caller reads and where they may (who asked, the agent's owner, an admin). A routine's run in a conversation the caller doesn't read isn't counted: it goes on once a turn gets through. The plan itself is asked, whatever its last reading says, until it refuses a turn. Still at the limit, they wait as before, with no new note, or, with the workspace's switch to go on with its API key at a plan's limit on, they go on with that key, as any turn does. Work paused near a limit stays paused. `resumed`: how many go on; 403 `run.answer_forbidden` when none is the caller's to continue; 409 `run.retry_may_charge` when the turn could be charged to the plan's owner and the agent may not spend that: nothing is tried.",
      request: { params: AgentParams },
      responses: {
        200: json(z.object({ resumed: z.number().int() })),
        429: errorResponse("Too many requests"),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, agentId } = c.req.valid("param");
      const user = c.get("user");
      // It sends the waiting messages again, in effect: the same limit as posting.
      const limit = await adapters.rateLimiter.consume(`post:${user.id}`, { limit: 30, windowMs: 10_000 });
      if (!limit.allowed) return apiError(c, 429, "rate_limited", "Slow down");
      const resumed = await resumePlanWaits({ db, pubsub: adapters.pubsub }, user.id, orgId, agentId, Date.now(), {
        limitsOnly: true,
      });
      deps.wakeWorkers?.();
      return c.json({ resumed }, 200);
    },
  );
  app.openapi(
    createRoute({
      method: "patch",
      path: "/organizations/{orgId}/agents/{agentId}",
      tags,
      security,
      summary: "Edit an agent",
      request: {
        params: AgentParams,
        body: body(
          AgentFields.partial().extend({
            handle: z.string().min(2).max(32).optional().openapi({
              description:
                "Its new @handle (admins): the one it leaves keeps reaching it. Taken by another agent (now or before) or a person: 409 `agent.handle_taken` with a free `suggestion`.",
            }),
            coordinator: z.boolean().optional().openapi({
              deprecated: true,
              description: "Ignored. Older apps send it: the team's coordinator is retired (ADR 0137).",
            }),
            acceptPlanTerms: z.boolean().optional().openapi({
              deprecated: true,
              description: "Ignored. Older apps send it when an agent on a plan replies to everyone.",
            }),
            mailLossSeen: z.array(z.uuid()).max(500).optional().openapi({
              description:
                "With `audience`: the mailboxes the person agreed it loses (`audience/mail-loss`). If it would lose another (given since), 409 `agent.mail_loss_changed` and nothing is saved: ask again.",
            }),
          }),
        ),
      },
      responses: {
        200: json(
          Agent.extend({
            aiBefore: AgentSetupBefore.optional().openapi({
              description:
                "A new owner moved its AI (a plan thinks only for its owner's agents, ADR 0059 §3): what it thought with before, as a setup (`POST …/agent-setup`, `remember: false`) that puts it back once its owner is back.",
            }),
          }),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, agentId } = c.req.valid("param");
      const {
        monthlyBudgetUsd,
        audience,
        editors,
        appearance,
        coordinator: _coordinator,
        acceptPlanTerms: _,
        mailLossSeen,
        brakes,
        ...rest
      } = c.req.valid("json");
      const fields = {
        ...rest,
        ...(brakes ? { autonomyBrakes: brakes } : {}),
        monthlyBudgetNanoUsd: budget(monthlyBudgetUsd),
      };
      const actor = c.get("user").id;
      const newOwner = rest.ownerUserId !== undefined || rest.ownerRoleId !== undefined;
      const was = newOwner ? await getAgent(db, orgId, agentId) : null;
      // Every part is decided against the agent as it is, then all are saved together (`editAgent`): narrowing who
      // talks to it never refuses the rest of the same change.
      const agent = await editAgent({ db, pubsub: adapters.pubsub }, actor, orgId, agentId, {
        ...(Object.values(fields).some((v) => v !== undefined) ? { fields } : {}),
        audience,
        mailLossSeen,
        editors,
        appearance,
      });
      const calls = deps.extras?.calls;
      if (calls && rest.callPace) await tellPace(calls, { orgId, agentId, pace: rest.callPace });
      // Its computer shows its name and look (the desktop app, ADR 0036) and names its folder by its handle, and a new
      // owner may take its plan away.
      if (
        agent.machineId &&
        (rest.name !== undefined || rest.handle !== undefined || appearance !== undefined || newOwner)
      ) {
        await publishMachineAgentsChanged(adapters.pubsub, orgId);
      }
      const aiBefore = was ? aiBeforeOwnerChange(was, agent) : null;
      const [seesCost, brains, viewer, old, rooms, emails] = await Promise.all([
        canViewCost(db, actor, orgId),
        agentBrainLines(db, actor, orgId, [agent]),
        getMembership(db, actor, orgId),
        oldHandlesByAgent(db, orgId),
        cameraScenes(db, orgId),
        agentEmails(db, orgId, agent.id),
      ]);
      return c.json(
        {
          ...toAgent(agent, actor, seesCost, undefined, brains.get(agent.id), viewer, emails),
          cameraScene: rooms.get(agent.id) ?? null,
          previousHandles: old.get(agent.id) ?? [],
          ...(aiBefore ? { aiBefore } : {}),
        },
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/agents/{agentId}/setup/{step}",
      tags,
      security,
      summary: "Confirm a step of a new agent's setup checklist",
      description:
        "Its owner or whoever manages agents chose (or skipped) one step of the checklist at the top of its chat (ADR 0155 §2). Confirming twice changes nothing; an agent with no checklist keeps none.",
      request: { params: AgentParams.extend({ step: SetupStep }) },
      responses: { 200: json(Agent), ...errors },
    }),
    async (c) => {
      const { orgId, agentId, step } = c.req.valid("param");
      const actor = c.get("user").id;
      await confirmSetupStep(db, actor, orgId, agentId, step);
      return c.json(await afterSetupChange(actor, orgId, agentId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "patch",
      path: "/organizations/{orgId}/agents/{agentId}/setup",
      tags,
      security,
      summary: "Close a new agent's setup checklist on its page",
      description:
        "Its owner or whoever manages agents closed the checklist on its page (ADR 0155 §2): the page shows it no more, whatever is left, while its chat keeps its own. Closing twice changes nothing; an agent with no checklist keeps none.",
      request: {
        params: AgentParams,
        body: body(z.object({ closed: z.literal(true) })),
      },
      responses: { 200: json(Agent), ...errors },
    }),
    async (c) => {
      const { orgId, agentId } = c.req.valid("param");
      const actor = c.get("user").id;
      await closeSetup(db, actor, orgId, agentId);
      return c.json(await afterSetupChange(actor, orgId, agentId), 200);
    },
  );

  /** After its checklist changed: tells the other devices and admins at once, and answers with the agent as it is now. */
  async function afterSetupChange(actor: string, orgId: string, agentId: string) {
    await publishAgentsChanged(adapters.pubsub, orgId);
    const agent = await getAgent(db, orgId, agentId);
    if (!agent) throw new NotFoundError("Agent not found");
    const [seesCost, brains, viewer, old, emails] = await Promise.all([
      canViewCost(db, actor, orgId),
      agentBrainLines(db, actor, orgId, [agent]),
      getMembership(db, actor, orgId),
      oldHandlesByAgent(db, orgId),
      agentEmails(db, orgId, agent.id),
    ]);
    return {
      ...toAgent(agent, actor, seesCost, undefined, brains.get(agent.id), viewer, emails),
      previousHandles: old.get(agent.id) ?? [],
    };
  }

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/agents/{agentId}/audience/mail-loss",
      tags,
      security,
      summary: "The mailboxes a new audience would take from the agent, taking nothing",
      description:
        "Letting someone new talk to an agent takes the mailboxes other people gave it (only a mailbox's owner gives an agent access to it, ADR 0038): the apps ask here first and name whose mail goes. Empty when the audience lets nobody new in or every mailbox is the caller's own. Its owner or admins, as for saving the audience.",
      request: { params: AgentParams, body: body(z.object({ audience: AgentAudience })) },
      responses: {
        200: json(
          z.object({
            mailboxes: z.array(
              z.object({
                accountId: z.uuid(),
                address: z.string(),
                ownerUserId: z.string().nullable(),
                ownerName: z.string().nullable(),
              }),
            ),
          }),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, agentId } = c.req.valid("param");
      const { audience } = c.req.valid("json");
      return c.json({ mailboxes: await audienceMailLoss(db, c.get("user").id, orgId, agentId, audience) }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/organizations/{orgId}/agents/{agentId}",
      tags,
      security,
      summary: "Archive an agent (or delete it for good with ?purge=true)",
      description:
        "Deleting (ADR 0082) is permanent and works on archived agents too: its instructions, memory, routines, grants, budget, channels and login on its computer go, its work stops and its DMs close; its messages, usage and audit rows stay, named by a tombstone that frees its handle. Owners and admins.",
      request: { params: AgentParams, query: z.object({ purge: z.stringbool().optional() }) },
      responses: { 204: noContent[204], ...errors },
    }),
    async (c) => {
      const { orgId, agentId } = c.req.valid("param");
      const actor = c.get("user").id;
      if (c.req.valid("query").purge) {
        const hub = deps.extras?.sandbox?.machines?.hub ?? null;
        await deleteAgent({ db, pubsub: adapters.pubsub, hub, mail: adapters.mail }, actor, orgId, agentId);
        return c.body(null, 204);
      }
      await archiveAgent(db, actor, orgId, agentId, adapters.pubsub);
      await publishMachineAgentsChanged(adapters.pubsub, orgId);
      return c.body(null, 204);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/agents/{agentId}/duplicate",
      tags,
      security,
      summary:
        "Duplicate an agent (its owner or who manages it, and may create agents): a new agent with its settings, never its memories, chats, channels, routines or files. What you may not give stays out of the copy, named in `left` (`ai`: the copy thinks through the API)",
      request: { params: AgentParams, body: body(AgentFields.pick({ name: true })) },
      responses: { 201: json(z.object({ agent: Agent, left: z.array(z.enum(COPY_LEFT)) }), "Created"), ...errors },
    }),
    async (c) => {
      const { orgId, agentId } = c.req.valid("param");
      const userId = c.get("user").id;
      const { name } = c.req.valid("json");
      const { agent, left } = await duplicateAgent({ db, pubsub: adapters.pubsub }, userId, orgId, agentId, { name });
      return c.json({ agent: await madeAgent(agent, userId), left }, 201);
    },
  );

  const Successor = z.uuid().nullable().optional();
  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/agents/{agentId}/archive-impact",
      tags,
      security,
      summary: "What depends on an agent, for its archive dialog (who manages it)",
      description:
        "Each group its archive leaves (routines on, widgets, open tasks, channels it leads or answers in without a mention, requests waiting for a person, Telegram and WhatsApp), counted with a few names anyone in the workspace may read, and the agents the caller may hand them to, the suggested one first.",
      request: { params: AgentParams },
      responses: {
        200: {
          description: "The groups and who may take over",
          content: {
            "application/json": {
              schema: z.object({
                routines: z.object({ count: z.number().int(), names: z.array(z.string()) }),
                widgets: z.object({ count: z.number().int(), boards: z.array(z.string()) }),
                tasks: z.object({
                  count: z.number().int(),
                  items: z.array(z.object({ number: z.number().int(), title: z.string() })),
                }),
                channels: z.object({
                  count: z.number().int(),
                  leads: z.array(z.string()),
                  answers: z.array(z.string()),
                }),
                approvals: z.object({ count: z.number().int() }),
                surfaces: z.array(z.object({ plugin: z.string(), account: z.string().nullable() })),
                successors: z.array(z.uuid()),
                suggested: z.uuid().nullable(),
              }),
            },
          },
        },
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, agentId } = c.req.valid("param");
      const actor = c.get("user").id;
      const { membership } = await requireAgentManager(db, actor, orgId, agentId);
      return c.json(await archiveImpact(db, actor, orgId, agentId, membership), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/agents/{agentId}/archive",
      tags,
      security,
      summary: "Archive an agent, handing what depends on it to other agents (who manages it)",
      description:
        "`routines`, `tasks`, `channels`: the agent that takes each over, or null to leave it as an archive always did (routines paused, tasks unassigned, channels with no one new). Its requests waiting for a person are canceled. A routine the new agent can't run stays paused (`routinesKept`). Undo with `…/unarchive`, which gives back the tasks it left unassigned.",
      request: {
        params: AgentParams,
        body: {
          content: {
            "application/json": {
              schema: z.object({ routines: Successor, tasks: Successor, channels: Successor }),
            },
          },
        },
      },
      responses: {
        200: {
          description: "What was handed over",
          content: {
            "application/json": {
              schema: z.object({
                routines: z.number().int(),
                routinesKept: z.number().int(),
                tasks: z.number().int(),
                channels: z.number().int(),
              }),
            },
          },
        },
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, agentId } = c.req.valid("param");
      const choices = c.req.valid("json");
      const done = await archiveAgent(db, c.get("user").id, orgId, agentId, adapters.pubsub, false, choices);
      await publishMachineAgentsChanged(adapters.pubsub, orgId);
      return c.json(done ?? { routines: 0, routinesKept: 0, tasks: 0, channels: 0 }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/agents/{agentId}/unarchive",
      tags,
      security,
      summary: "Bring an archived agent back to the team (who manages agents); a deleted one never comes back",
      request: { params: AgentParams },
      responses: { 204: noContent[204], ...errors },
    }),
    async (c) => {
      const { orgId, agentId } = c.req.valid("param");
      await unarchiveAgent(db, c.get("user").id, orgId, agentId, { pubsub: adapters.pubsub });
      await publishMachineAgentsChanged(adapters.pubsub, orgId);
      return c.body(null, 204);
    },
  );

  // ── Agent groups (ADR 0083) ───────────────────────────────────────────────
  // Every write answers with every group and tells the workspace's open apps (`agent.groups`).
  const groups = { db, pubsub: adapters.pubsub };
  const Groups = z.object({
    groups: z.array(
      z.object({
        id: z.uuid(),
        name: z.string(),
        agentIds: z.array(z.uuid()).openapi({ description: "Its agents in order (archived ones left out)." }),
        color: z.string().openapi({ description: "One of the roles' colors." }),
        icon: z.string().openapi({ description: "One of the roles' icons." }),
        leadUserId: z.string().nullable().openapi({ description: "Who leads the setor (ADR 0148)." }),
        backupUserId: z.string().nullable().openapi({ description: "Who covers for the lead." }),
      }),
    ),
  });
  const GroupLook = {
    color: z.string().max(20).optional(),
    icon: z.string().max(40).optional(),
  };
  const GroupParams = OrgParams.extend({ groupId: z.uuid() });
  const GroupName = z.string().trim().min(1).max(80);

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/agent-groups",
      tags,
      security,
      summary: "The workspace's groups of agents, in order; an agent is in one at most",
      request: { params: OrgParams },
      responses: { 200: json(Groups), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      return c.json({ groups: await listAgentGroups(db, c.get("user").id, orgId) }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/agent-groups",
      tags,
      security,
      summary: "Add a group after the others, with these agents and channels in it in order (owners and admins)",
      request: {
        params: OrgParams,
        body: body(
          z.object({
            name: GroupName,
            agentIds: z.array(z.uuid()).max(200).optional(),
            channelIds: z.array(z.uuid()).max(200).optional().openapi({
              description:
                "Channels it takes (ADR 0240): each one the caller may move (who manages channels, its creator).",
            }),
            ...GroupLook,
          }),
        ),
      },
      responses: { 201: json(Groups, "Created"), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      return c.json({ groups: await createAgentGroup(groups, c.get("user").id, orgId, c.req.valid("json")) }, 201);
    },
  );

  app.openapi(
    createRoute({
      method: "patch",
      path: "/organizations/{orgId}/agent-groups/{groupId}",
      tags,
      security,
      summary:
        "Rename a group, move it among the groups (`index`), or set its color, icon, lead or substitute (owners and admins)",
      request: {
        params: GroupParams,
        body: body(
          z.object({
            name: GroupName.optional(),
            index: z.number().int().min(0).optional(),
            ...GroupLook,
            leadUserId: z.string().min(1).max(200).nullable().optional(),
            backupUserId: z.string().min(1).max(200).nullable().optional(),
          }),
        ),
      },
      responses: { 200: json(Groups), ...errors },
    }),
    async (c) => {
      const { orgId, groupId } = c.req.valid("param");
      return c.json(
        { groups: await updateAgentGroup(groups, c.get("user").id, orgId, groupId, c.req.valid("json")) },
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/organizations/{orgId}/agent-groups/{groupId}",
      tags,
      security,
      summary: "Delete a group; its agents go back to no group (who manages every agent in it)",
      request: { params: GroupParams },
      responses: { 200: json(Groups), ...errors },
    }),
    async (c) => {
      const { orgId, groupId } = c.req.valid("param");
      return c.json({ groups: await deleteAgentGroup(groups, c.get("user").id, orgId, groupId) }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/agent-groups/{groupId}/merge",
      tags,
      security,
      summary:
        "Merge a group into another: its agents and channels move to the end of `into`'s, and it is deleted (who manages every agent in it)",
      request: { params: GroupParams, body: body(z.object({ into: z.uuid() })) },
      responses: { 200: json(Groups), ...errors },
    }),
    async (c) => {
      const { orgId, groupId } = c.req.valid("param");
      const { into } = c.req.valid("json");
      return c.json({ groups: await mergeAgentGroups(groups, c.get("user").id, orgId, groupId, into) }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/agent-lines",
      tags,
      security,
      summary:
        "Set who agents report to (Responde a), in order, all or none: one agent, a setor's agents, or Desfazer with what came back (who manages agents)",
      request: {
        params: OrgParams,
        body: body(
          z.object({
            changes: z
              .array(z.object({ agentId: z.uuid(), reportsToAgentId: z.uuid().nullable() }))
              .min(1)
              .max(200),
          }),
        ),
      },
      responses: {
        200: json(
          z.object({
            previous: z
              .array(z.object({ agentId: z.uuid(), reportsToAgentId: z.uuid().nullable() }))
              .openapi({ description: "What the changed agents reported to before: send it back to undo." }),
          }),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      return c.json(await setReportsTo(groups, c.get("user").id, orgId, c.req.valid("json").changes), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/agents/{agentId}/group",
      tags,
      security,
      summary:
        "Move an agent into a group (at `index` among its agents, else at the end) or out of any (owners and admins)",
      request: {
        params: AgentParams,
        body: body(z.object({ groupId: z.uuid().nullable(), index: z.number().int().min(0).optional() })),
      },
      responses: { 200: json(Groups), ...errors },
    }),
    async (c) => {
      const { orgId, agentId } = c.req.valid("param");
      return c.json(
        { groups: await moveAgentToGroup(groups, c.get("user").id, orgId, agentId, c.req.valid("json")) },
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/usage",
      tags,
      security,
      summary: "Tokens and cost per agent this month",
      request: { params: OrgParams },
      responses: { 200: json(z.object({ usage: z.array(Usage) })), ...errors },
    }),
    async (c) => {
      const rows = await usageSummary(db, c.get("user").id, c.req.valid("param").orgId);
      return c.json(
        { usage: rows.map(({ costNanoUsd, ...r }) => ({ ...r, costUsd: nanoUsdToUsd(costNanoUsd) })) },
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/brain-machines",
      tags,
      security,
      summary:
        '"Quem pensa" for an agent still being created: every computer of the workspace with what it offers (Claude Code, Codex). Admins (who create agents).',
      request: { params: OrgParams },
      responses: { 200: json(z.object({ machines: z.array(BrainMachine) })), ...errors },
    }),
    async (c) => {
      const machines = await newAgentBrainMachines({ db }, c.get("user").id, c.req.valid("param").orgId);
      return c.json({ machines }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/agents/{agentId}/brain",
      tags,
      security,
      summary:
        "\"Quem pensa\" (ADR 0032): the model (API), Claude Code or Codex on its computer and the model, with what its computer offers. An admin or the agent's owner; the team's right hand's `mine`, any member.",
      request: { params: AgentParams, query: z.object({ scope: BrainScope.optional() }) },
      responses: { 200: json(AgentBrain), ...errors },
    }),
    async (c) => {
      const { orgId, agentId } = c.req.valid("param");
      const scope = c.req.valid("query").scope ?? "mine";
      return c.json(await getAgentBrain({ db }, c.get("user").id, orgId, agentId, scope), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/agents/{agentId}/brain",
      tags,
      security,
      summary:
        "Choose who thinks for the agent (an admin or the agent's owner; audited); only what its computer has can be chosen. A plan (Claude Code or Codex) answers only the agent's owner at first; letting others talk to it is the owner's choice (`onlyOwner: false`).",
      request: {
        params: AgentParams,
        body: body(
          z.object({
            scope: BrainScope.optional(),
            brain: BrainKind.optional(),
            model: z.string().max(100).nullable().optional().openapi({
              description:
                "Claude Code: `fable`, `opus`, `sonnet`, `haiku`, a Claude model id or one of a coding plan's models by id (`@agenteschat/providers/plans`; another account runs `sonnet` for it); Codex: a model name; `auto` (each run picks the tier). Null = the brain's default; omitted = keep (reset when the brain changes).",
            }),
            fallback: z.boolean().optional().openapi({
              deprecated: true,
              description: "Ignored: the API never stands in for a computer that stops answering. Older apps send it.",
            }),
            extraUsage: z.boolean().optional().openapi({
              deprecated: true,
              description:
                "Ignored: long work follows the plan's paid extra usage on the agent's owner's own plan (ADR 0118). Older apps send it.",
            }),
            onlyOwner: z.boolean().optional().openapi({
              description:
                "\"Atende outras pessoas\" turned off (ADR 0059): true, only its owner talks to it; false, whoever its audience's people list lets in, everyone with no list (its owner or an admin, on a plan too). Omitted = keep; switching onto a plan makes it the owner's only. Audited as `agent.audience_changed`.",
            }),
            acceptPlanTerms: z.boolean().optional().openapi({
              deprecated: true,
              description: "Ignored. Older apps send it with `onlyOwner: false`.",
            }),
            account: z.uuid().nullable().optional().openapi({
              description:
                "An account on the agent's computer of the brain's kind (ADR 0041); null = the computer's own sign-in; omitted = keep (cleared when the brain kind changes). One of the agent's owner's accounts, chosen by its owner or an admin (`account.not_owner`), or anyone's there that serves the whole workspace (`account.lent` in the audit).",
            }),
            moveAccount: z.boolean().optional().openapi({
              description: "The account thinks for another agent (`account.in_use`): take it from that one (audited).",
            }),
            accountPinned: z.boolean().optional().openapi({
              description:
                "\"Só esta conta\" (ADR 0041 §6): true, at its plan's limit it waits for its own account; false, it goes on with the next account of the order. Omitted = keep. Ignored for the team's right hand's `mine`.",
            }),
            effort: BrainEffortSetting.nullable()
              .optional()
              .openapi({ description: "`auto` = picked per run; null = the CLI's default; omitted = keep." }),
            speed: BrainSpeed.optional().openapi({ description: "Omitted = keep." }),
            contextTokens: ContextLimit.nullable().optional().openapi({
              description:
                "The most context it reads, any brain (Claude Code and Codex compact there, the API brain drops old tool results); null = its model's window; omitted = keep.",
            }),
          }),
        ),
      },
      responses: { 200: json(AgentBrain), ...errors },
    }),
    async (c) => {
      const { orgId, agentId } = c.req.valid("param");
      const input = c.req.valid("json");
      const ai = aiCheckOf(deps);
      const view = await setAgentBrain(
        { db, pubsub: adapters.pubsub, ...(ai ? { ai } : {}) },
        c.get("user").id,
        orgId,
        agentId,
        {
          ...input,
          scope: input.scope ?? "mine",
        },
      );
      // Its computers hear which account each agent thinks with (system mode lends the folders by it), on every save:
      // the one an old plan was on may be none the view shows (the team's right hand, which is on no computer).
      await publishMachineAgentsChanged(adapters.pubsub, orgId);
      await publishAgentsChanged(adapters.pubsub, orgId);
      return c.json(view, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/agent-setup",
      tags,
      security,
      summary:
        'What a new agent starts thinking with (ADR 0094): the last "Quem pensa" someone saved or used on other agents, with its Autonomia, as it stands now. Whoever creates agents.',
      request: { params: OrgParams },
      responses: { 200: json(z.object({ setup: NewAgentSetup.nullable() })), ...errors },
    }),
    async (c) => {
      const setup = await getNewAgentSetup({ db }, c.get("user").id, c.req.valid("param").orgId);
      return c.json({ setup }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/agent-setup",
      tags,
      security,
      summary:
        'Use one agent\'s "Quem pensa" and its Autonomia on these agents (ADR 0094), each by its own rules: who may change it, whose plan thinks for it. Each change is audited as its own (`agent.brain`, `agent.mission_command_approval`, `via: setup`); `preview` says what each would do and keeps nothing. Applied, it is what new agents start with.',
      request: {
        params: OrgParams,
        body: body(
          z.object({
            setup: AgentSetup,
            agentIds: z.array(z.uuid()).min(1).max(SETUP_AGENTS_MAX),
            preview: z.boolean().optional(),
            remember: z.boolean().optional().openapi({
              description: "False: what new agents start with stays as it is (an undo putting agents back).",
            }),
          }),
        ),
      },
      responses: { 200: json(z.object({ results: z.array(AgentSetupResult) })), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const input = c.req.valid("json");
      const results = await applyAgentSetup({ db, pubsub: adapters.pubsub }, c.get("user").id, orgId, input);
      // Their computers hear which account each agent thinks with now (system mode lends the folders by it).
      if (!input.preview && results.some((r) => r.status === "applied")) {
        await publishMachineAgentsChanged(adapters.pubsub, orgId);
        await publishAgentsChanged(adapters.pubsub, orgId);
      }
      return c.json({ results }, 200);
    },
  );

  return app;
}
