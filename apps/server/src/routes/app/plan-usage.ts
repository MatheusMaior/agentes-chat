import { agentPlanUsage, orgPlanUsage, orgUsageOverview, USAGE_OVERVIEW_PERIODS } from "@agenteschat/engine";
import { createRoute, z } from "@hono/zod-openapi";
import { type AppDeps, createAppRouter, errors, json, OrgParams, requireSession, security } from "./context";
import { AccountKind, PlanUsage, PlanWindow } from "./schemas";

const tags = ["Usage"];

const PlanAccountInfo = z.object({
  key: z
    .string()
    .openapi({ description: "`machineId:kind:accountId`, or `…:computer` for the computer's own sign-in." }),
  machineId: z.uuid(),
  machineName: z.string(),
  kind: AccountKind,
  accountId: z.uuid().nullable().openapi({ description: "Null: the computer's own sign-in." }),
  label: z.string().nullable().openapi({ description: "Null for the computer's own sign-in." }),
  named: z
    .boolean()
    .openapi({ description: "Its owner gave it its name; false: the automatic one, shown by its email." }),
  plan: z.string().nullable(),
  provider: z.string().nullable().openapi({ description: "A key account's coding plan (`zai`, `kimi`…)." }),
  ownerName: z.string().nullable().openapi({
    description: "Whose it is: its owner, or the person who connected the computer for its own sign-in.",
  }),
  mine: z.boolean().openapi({ description: "The caller owns it." }),
  email: z.string().nullable().openapi({ description: "Only for its owner." }),
  signedOut: z.boolean(),
});

/** A plan's windows as last reported, each with the agents' estimated parts. */
const PartedUsage = PlanUsage.extend({
  windows: z.array(
    PlanWindow.extend({
      agents: z
        .array(z.object({ agentId: z.uuid(), name: z.string(), percent: z.number() }))
        .nullable()
        .openapi({
          description:
            "Each agent's estimated part of `usedPercent`: the percent × its API-priced share of the account's use since the window started. Null: a window of unknown length (no estimate).",
        }),
    }),
  ),
});

const PlanAccountUsage = PlanAccountInfo.extend({
  usage: PartedUsage.nullable().openapi({ description: "The plan's windows as last reported; null: not known yet." }),
  agents: z.array(z.object({ agentId: z.uuid(), name: z.string(), tokens: z.number(), now: z.boolean() })),
  monthTokens: z.number(),
  kinds: z
    .array(
      z.object({
        kind: z.enum(["handoffs", "people", "routines"]),
        tokens: z.number(),
        percent: z.number().nullable(),
      }),
    )
    .openapi({
      description:
        "This month's tokens by what they were for: work one agent handed another, people's conversations, routines. `percent`: the kind's estimated part of the window the agents' list splits (the week, else the first with parts); null: none has parts.",
    }),
  hint: z
    .object({ kind: z.literal("handoffs"), agentId: z.uuid() })
    .nullable()
    .openapi({
      description:
        "Handoffs between agents led the week with at least 30 points: the agent that took most of the handed work, which the caller may message.",
    }),
  equivalentUsd: z
    .number()
    .nullable()
    .optional()
    .openapi({ description: "`view_usage` only: what the month's tokens would cost through the API." }),
}).openapi("PlanAccountUsage");

const OrgPlanUsage = z
  .object({
    month: z.string().openapi({ description: "`YYYY-MM` (UTC)." }),
    money: z.boolean().openapi({ description: "The caller sees money (`view_usage`)." }),
    accounts: z.array(PlanAccountUsage),
    api: z.array(
      z.object({
        agentId: z.uuid(),
        name: z.string(),
        tokens: z.number(),
        budgetPercent: z.number(),
        costUsd: z.number().optional(),
        budgetUsd: z.number().optional(),
        budgetIsDefault: z.boolean().optional(),
      }),
    ),
  })
  .openapi("OrgPlanUsage");

const AgentPlanUsage = z
  .object({
    month: z.string(),
    money: z.boolean(),
    tokens: z.number(),
    equivalentUsd: z.number().nullable().optional(),
    sources: z.array(
      z.object({
        key: z
          .string()
          .openapi({ description: "An account's key, `plan:<kind>` (before accounts were recorded) or `api`." }),
        type: z.enum(["plan", "api"]),
        kind: AccountKind.nullable(),
        account: PlanAccountInfo.nullable(),
        removed: z.boolean().openapi({ description: "A plan account that is no longer there." }),
        tokens: z.number(),
        share: z.number().openapi({ description: "Share of the agent's month, 0–100." }),
        lastDay: z.string().nullable(),
        now: z.boolean(),
        equivalentUsd: z.number().nullable().optional(),
        costUsd: z.number().optional(),
        budgetPercent: z.number().optional(),
      }),
    ),
    days: z.array(z.object({ date: z.string(), tokens: z.record(z.string(), z.number()) })),
    current: PlanAccountUsage.nullable(),
  })
  .openapi("AgentPlanUsage");

const Named = z.object({ agentId: z.uuid(), name: z.string() });
const Priced = {
  usd: z.number().nullable().optional().openapi({
    description:
      "`view_usage` only: what it cost through an API key, plus what its use on plans would cost there; null: no price.",
  }),
  estimate: z.boolean().optional().openapi({ description: "Part of `usd` is that estimate." }),
};

/** What the period, a model, an agent or an account was made of, so the app can show any of them alone. */
const UsagePart = {
  responses: z.number().openapi({ description: "The runs that called a model." }),
  kinds: z.object({ input: z.number(), output: z.number(), cacheRead: z.number(), cacheWrite: z.number() }),
  hours: z.array(z.number()).openapi({
    description:
      "Those runs by when they started, on the `zone` clock: 7 days of 24 hours, Sunday's midnight first. In one account's view the other `sources` have none.",
  }),
  savedUsd: z
    .number()
    .nullable()
    .optional()
    .openapi({ description: "`view_usage` only: what the cache spared at the API's price; null: no price." }),
};

const UsageOverview = z
  .object({
    period: z.enum(USAGE_OVERVIEW_PERIODS),
    from: z.string().openapi({ description: "The chart's first day (`YYYY-MM-DD`, UTC)." }),
    to: z.string().openapi({ description: "Its last day: this month's last, the days after `today` still to come." }),
    today: z.string().openapi({ description: "The last day used so far: today, or `to` for a period that ended." }),
    money: z.boolean().openapi({ description: "The caller sees money (`view_usage`)." }),
    account: z.string().nullable().openapi({
      description: "The account the view is narrowed to (a `sources` key); null: every account.",
    }),
    days: z
      .array(
        z.object({
          date: z.string(),
          tokens: z.record(z.string(), z.number()),
          sources: z.record(z.string(), z.number()).openapi({ description: "Tokens by `sources` key." }),
          agents: z.record(z.string(), z.number()).openapi({
            description: "Tokens by agent, only the ones the caller sees: the rest is what they leave of the day.",
          }),
        }),
      )
      .openapi({ description: "Every day from `from` to `today`: tokens by model key, by source and by agent." }),
    tokens: z.number(),
    ...UsagePart,
    before: z
      .number()
      .nullable()
      .openapi({ description: "Tokens over the span just before (this month: the same days of the last one)." }),
    usd: z.number().nullable().optional().openapi({ description: "`view_usage` only: everything at the API's price." }),
    billedUsd: z.number().optional().openapi({ description: "`view_usage` only: what the API keys charged." }),
    models: z.array(
      z.object({
        key: z.string(),
        label: z.string().nullable().openapi({ description: "The catalog's name; null for a model it doesn't know." }),
        provider: z.string().openapi({ description: "Its maker, or the program that ran it, for the logo." }),
        agents: z
          .array(z.uuid())
          .openapi({ description: "The agents that used it, biggest first: only the seen ones." }),
        tokens: z.number(),
        ...UsagePart,
        ...Priced,
      }),
    ),
    agents: z.array(Named.extend({ tokens: z.number(), ...UsagePart, ...Priced })),
    outlook: z
      .object({
        kind: z.enum(["plan", "api"]),
        short: z.boolean().openapi({ description: "At this pace it reaches its limit before it renews." }),
        account: PlanAccountInfo.nullable(),
        window: z.string().nullable(),
        start: z.string(),
        end: z.string().openapi({ description: "When it renews." }),
        used: z.number(),
        points: z.array(z.object({ at: z.string(), percent: z.number() })),
        full: z.string().nullable().openapi({ description: "When it reaches 100% at this pace, before it renews." }),
        ends: z.number().openapi({ description: "Where it ends at this pace when it renews (percent)." }),
        agents: z.array(Named),
        parts: z.array(Named.extend({ percent: z.number() })).openapi({
          description:
            "Who used it so far: each agent's estimated part of `used` (on the API, its spend against the budgets, only the agents whose spend the caller sees), biggest first.",
        }),
        steps: z
          .array(
            z.object({
              at: z.string().openapi({ description: "When the step starts." }),
              agents: z.record(z.string(), z.number()).openapi({ description: "Each agent's part of `used` in it." }),
              others: z.number().optional().openapi({ description: "What agents `parts` doesn't name used in it." }),
            }),
          )
          .openapi({
            description:
              "Who used it when: by hour over a week, else by UTC day, each agent's part of `used` in that step. An agent's steps add up to its part.",
          }),
        spentUsd: z.number().optional(),
        budgetUsd: z.number().optional(),
      })
      .nullable()
      .openapi({
        description:
          "Will the agents' AI last until it renews: the plan window (or the API's month against the agents' budgets) that reaches its limit first at its pace so far, else the plan that ends fullest.",
      }),
    accounts: z.array(
      z.object({
        account: PlanAccountInfo,
        usage: PartedUsage.nullable().openapi({
          description: "Its windows as last reported, each with who used it so far; null: not known yet.",
        }),
        agents: z.array(Named),
      }),
    ),
    api: z
      .object({
        percent: z.number(),
        ends: z.number().openapi({ description: "Where the month ends at this pace (percent of the budgets)." }),
        full: z
          .string()
          .nullable()
          .openapi({ description: "When it passes the budgets at this pace, before the month ends." }),
        spentUsd: z.number().optional(),
        budgetUsd: z.number().optional(),
        agents: z.array(Named),
        parts: z.array(Named.extend({ percent: z.number() })).openapi({
          description:
            "Who spent it so far: each agent's spend against the budgets, only the agents whose spend the caller sees.",
        }),
      })
      .nullable()
      .openapi({ description: "Every account's view only." }),
    sources: z
      .array(
        z.object({
          key: z.string().openapi({
            description:
              "What `account` takes: the account's key (one seat's logins as its first login's), `api`, or `plan:<kind>` (before accounts were recorded).",
          }),
          type: z.enum(["plan", "api"]),
          kind: AccountKind.nullable(),
          account: PlanAccountInfo.nullable(),
          removed: z.boolean().openapi({ description: "A plan account that is no longer there." }),
          logins: z.number().openapi({ description: "How many logins of one seat it stands for." }),
          agents: z.array(Named).openapi({ description: "The agents that think with it now." }),
          usage: PartedUsage.nullable().openapi({
            description: "A plan's windows as last reported (a seat's newest), each with who used it so far.",
          }),
          budget: z
            .object({
              percent: z.number(),
              ends: z.number(),
              full: z.string().nullable(),
              spentUsd: z.number().optional(),
              budgetUsd: z.number().optional(),
            })
            .nullable()
            .openapi({ description: "The API's month against the budgets of the agents on it." }),
          tokens: z.number(),
          ...UsagePart,
          ...Priced,
        }),
      )
      .openapi({
        description:
          "Every account the workspace has and the API, in every view: the period's biggest first, then the ones it didn't use.",
      }),
  })
  .openapi("UsageOverview");

/**
 * The usage views (ADR 0063, 0296): the overview of a period, every plan account
 * by computer with the API per agent, and an agent's month by account. Any
 * member; money only with `view_usage`, an account's email only for its owner.
 */
export function planUsageRoutes(deps: AppDeps) {
  const { db } = deps;
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/usage/plans",
      tags,
      security,
      summary: "Plan accounts by computer, each window split by agent, and the API per agent this month",
      request: { params: OrgParams },
      responses: { 200: json(OrgPlanUsage), ...errors },
    }),
    async (c) => c.json(await orgPlanUsage(db, c.get("user").id, c.req.valid("param").orgId), 200),
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/usage/overview",
      tags,
      security,
      summary: "Will the agents' AI last until it renews, and how much was used over a period by day, model and agent",
      request: {
        params: OrgParams,
        query: z.object({
          period: z.enum(USAGE_OVERVIEW_PERIODS).optional(),
          account: z.string().min(1).max(200).optional().openapi({
            description: "A `sources` key: the view narrowed to that account (or the API). None: every account.",
          }),
          zone: z.string().min(1).max(64).optional().openapi({
            description: "The reader's time zone (IANA), for `hours`. None, or one the server doesn't know: UTC.",
          }),
        }),
      },
      responses: { 200: json(UsageOverview), ...errors },
    }),
    async (c) => {
      const { period, account, zone } = c.req.valid("query");
      const { orgId } = c.req.valid("param");
      const gateway = deps.extras?.context?.gateway;
      return c.json(
        await orgUsageOverview(db, c.get("user").id, orgId, period, undefined, account ?? null, gateway, zone),
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/agents/{agentId}/usage",
      tags,
      security,
      summary: "An agent's month by account and day, and the account it thinks with now",
      request: { params: OrgParams.extend({ agentId: z.uuid() }) },
      responses: { 200: json(AgentPlanUsage), ...errors },
    }),
    async (c) => {
      const { orgId, agentId } = c.req.valid("param");
      return c.json(await agentPlanUsage(db, c.get("user").id, orgId, agentId), 200);
    },
  );

  return app;
}
