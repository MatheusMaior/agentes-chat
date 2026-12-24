import { createHash } from "node:crypto";
import { and, eq, isNull, schema } from "@agenteschat/db";
import {
  CAPTCHA_MONTHLY_ALLOWANCE_NANO_USD,
  captchaUsageAnalytics,
  getManagedCaptchaPolicy,
  setManagedCaptchaPolicy,
} from "@agenteschat/engine";
import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import { apiError, errorResponse } from "../http/errors";
import { body, iso, json, OrgParams } from "../routes/app/context";
import type { OperatorDeps } from "./app";

const tags = ["Operator"];
const errors = {
  400: errorResponse("Invalid request"),
  401: errorResponse("Missing or wrong token"),
  404: errorResponse("Not found"),
};
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const Nano = z.number().int().nonnegative();
const Latency = z.object({
  p50Ms: z.number().int().nonnegative().nullable(),
  p90Ms: z.number().int().nonnegative().nullable(),
});
const Usage = z.object({
  orgId: z.uuid().nullable(),
  agentId: z.uuid().nullable(),
  site: z.string(),
  provider: z.string(),
  attempts: z.number().int().nonnegative(),
  accepted: z.number().int().nonnegative(),
  rejected: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  pending: z.number().int().nonnegative(),
  spendNanoUsd: Nano,
  latency: Latency,
});
const Totals = Usage.omit({ orgId: true, agentId: true, site: true, provider: true });
const Policy = z.object({
  defaultEnabled: z.boolean(),
  allowanceNanoUsd: z.literal(CAPTCHA_MONTHLY_ALLOWANCE_NANO_USD),
  optOutOrgIds: z.array(z.uuid()),
  blockedDomains: z.array(z.string()),
  changedAt: z.string().nullable(),
});
const PolicyState = Policy.omit({ optOutOrgIds: true, blockedDomains: true }).extend({
  newAttemptsStopped: z.boolean(),
  cancellationRequested: z.boolean(),
});
const PolicyInput = z.strictObject({
  defaultEnabled: z.boolean().optional(),
  optOut: z.boolean().optional(),
  allowanceNanoUsd: z.literal(CAPTCHA_MONTHLY_ALLOWANCE_NANO_USD),
  blockedDomains: z.array(z.string().max(2048)).max(500).optional(),
});

export function registerOperatorCaptcha(api: OpenAPIHono, deps: OperatorDeps) {
  const { db } = deps;
  const policyOut = (policy: Awaited<ReturnType<typeof getManagedCaptchaPolicy>>) => ({
    defaultEnabled: policy.defaultEnabled,
    allowanceNanoUsd: CAPTCHA_MONTHLY_ALLOWANCE_NANO_USD,
    optOutOrgIds: policy.optOutOrgIds,
    blockedDomains: policy.blockedDomains,
    changedAt: iso(policy.changedAt),
  });
  api.openapi(
    createRoute({
      method: "get",
      path: "/analytics/captcha",
      tags,
      summary: "CAPTCHA outcomes, actual spend and latency, without solution artifacts",
      description:
        "`outcomes.attempts`: attempts by end state and reason. `outcomes.beforeAttempt`: browser_solve calls that ended before an attempt existed (no challenge, unsupported or ambiguous, no form, a policy refusal), by reason and challenge kind; a site or provider filter leaves them out.",
      request: {
        query: z.object({
          from: Day,
          to: Day,
          orgId: z.uuid().optional(),
          agentId: z.uuid().optional(),
          site: z.string().max(255).optional(),
          provider: z.string().max(64).optional(),
        }),
      },
      responses: {
        200: json(
          z.object({
            from: Day,
            to: Day,
            totals: Totals,
            month: z.object({ month: z.string(), allowanceNanoUsd: Nano, spendNanoUsd: Nano }),
            days: z.array(Totals.extend({ day: Day })),
            groups: z.array(Usage),
            groupsMore: z.boolean(),
            outcomes: z.object({
              attempts: z.array(
                z.object({ state: z.string(), reason: z.string().nullable(), count: z.number().int().nonnegative() }),
              ),
              beforeAttempt: z.array(
                z.object({ reason: z.string(), kind: z.string().nullable(), count: z.number().int().nonnegative() }),
              ),
            }),
          }),
        ),
        ...errors,
      },
    }),
    async (c) => c.json(await captchaUsageAnalytics(db, c.req.valid("query")), 200),
  );
  api.openapi(
    createRoute({
      method: "get",
      path: "/captcha-policy",
      tags,
      summary: "Managed CAPTCHA policy, provider configuration status and operator blocklist",
      responses: { 200: json(Policy), ...errors },
    }),
    async (c) => c.json(policyOut(await getManagedCaptchaPolicy(db)), 200),
  );
  async function putPolicy(orgId: string | undefined, input: z.infer<typeof PolicyInput>) {
    const result = await setManagedCaptchaPolicy(db, {
      ...(input.defaultEnabled === undefined ? {} : { defaultEnabled: input.defaultEnabled }),
      ...(input.blockedDomains === undefined ? {} : { blockedDomains: input.blockedDomains }),
      ...(orgId ? { optOutOrgId: orgId, optOut: input.optOut } : {}),
    });
    return {
      defaultEnabled: result.defaultEnabled,
      allowanceNanoUsd: CAPTCHA_MONTHLY_ALLOWANCE_NANO_USD,
      changedAt: iso(result.changedAt),
      newAttemptsStopped: result.newAttemptsStopped,
      cancellationRequested: result.cancellationRequested,
    };
  }
  api.openapi(
    createRoute({
      method: "put",
      path: "/captcha-policy",
      tags,
      summary: "Change the managed default or operator-only CAPTCHA blocklist",
      request: { body: body(PolicyInput) },
      responses: { 200: json(PolicyState), ...errors },
    }),
    async (c) => c.json(await putPolicy(undefined, c.req.valid("json")), 200),
  );
  api.openapi(
    createRoute({
      method: "put",
      path: "/orgs/{orgId}/captcha-policy",
      tags,
      summary: "Opt a workspace out of managed CAPTCHA recovery, or restore its inheritance",
      request: { params: OrgParams, body: body(PolicyInput) },
      responses: { 200: json(PolicyState), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const [org] = await db
        .select({ id: schema.organizations.id })
        .from(schema.organizations)
        .where(eq(schema.organizations.id, orgId));
      if (!org) return apiError(c, 404, "not_found", "No workspace with this id");
      return c.json(await putPolicy(orgId, c.req.valid("json")), 200);
    },
  );
  api.openapi(
    createRoute({
      method: "get",
      path: "/captcha-reconciliation",
      tags,
      summary: "Uncertain CAPTCHA submissions and budget holds awaiting operator reconciliation",
      responses: {
        200: json(
          z.array(
            z.object({
              attemptId: z.uuid(),
              orgId: z.uuid(),
              provider: z.string().nullable(),
              providerAttemptDigest: z.string().nullable(),
              reservedNanoUsd: Nano,
              actualNanoUsd: Nano,
              createdAt: z.string(),
            }),
          ),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const rows = await db
        .select({
          attemptId: schema.captchaAttempts.id,
          orgId: schema.captchaAttempts.orgId,
          provider: schema.captchaAttempts.provider,
          providerAttemptId: schema.captchaAttempts.providerAttemptId,
          reservedNanoUsd: schema.captchaAttempts.reservedNanoUsd,
          actualNanoUsd: schema.captchaAttempts.actualNanoUsd,
          createdAt: schema.captchaAttempts.createdAt,
        })
        .from(schema.captchaAttempts)
        .where(
          and(
            eq(schema.captchaAttempts.reconciliationRequired, true),
            isNull(schema.captchaAttempts.reconciliationReviewedAt),
          ),
        );
      return c.json(
        rows.map((row) => ({
          attemptId: row.attemptId,
          orgId: row.orgId,
          provider: row.provider,
          providerAttemptDigest: row.providerAttemptId
            ? createHash("sha256").update(row.providerAttemptId).digest("hex").slice(0, 16)
            : null,
          reservedNanoUsd: row.reservedNanoUsd,
          actualNanoUsd: row.actualNanoUsd,
          createdAt: row.createdAt.toISOString(),
        })),
        200,
      );
    },
  );
}
