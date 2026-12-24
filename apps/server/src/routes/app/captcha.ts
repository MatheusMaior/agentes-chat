import { and, eq, isNull, schema } from "@agenteschat/db";
import {
  CAPTCHA_DISCLOSURES,
  CAPTCHA_MONTHLY_ALLOWANCE_NANO_USD,
  cancelCaptchaAttempt,
  captchaAgentScope,
  captchaAllowance,
  captchaRunnerOperations,
  getCaptchaPolicy,
  publishCaptchaAttempt,
  reportCancelledCaptcha,
  requirePermission,
  setCaptchaPolicy,
} from "@agenteschat/engine";
import { createRoute, z } from "@hono/zod-openapi";
import { type AppDeps, body, createAppRouter, errors, json, OrgParams, requireSession, security } from "./context";

const tags = ["Organization"];
const Policy = z.object({
  enabled: z.boolean(),
  fallback: z.boolean(),
  domains: z
    .array(z.string())
    .openapi({ description: "Empty = every HTTPS site; otherwise an optional workspace restriction." }),
  disclosures: z.array(z.string()),
  providerConfigured: z.boolean(),
  monthlyCapNanoUsd: z.number().int(),
  dailyCapNanoUsd: z.number().int(),
  maxAttemptsPerChallenge: z.number().int(),
  maxAttemptsPerRun: z.number().int(),
  concurrency: z.number().int(),
  minimumScore: z.number(),
  version: z.number().int(),
});
const Usage = z.object({
  capNanoUsd: z.number().int(),
  spentNanoUsd: z.number().int(),
  reservedNanoUsd: z.number().int(),
  remainingNanoUsd: z.number().int(),
  attempts: z.number().int(),
  accepted: z.number().int(),
  rejected: z.number().int(),
  pending: z.number().int(),
});
const PolicyInput = z.object({
  enabled: z.boolean().optional(),
  fallback: z.boolean().optional(),
  domains: z.array(z.string().max(253)).max(50).optional(),
  disclosures: z.array(z.enum(CAPTCHA_DISCLOSURES)).optional(),
  providerConfigId: z.string().max(64).nullable().optional(),
  monthlyCapNanoUsd: z.number().int().min(0).max(CAPTCHA_MONTHLY_ALLOWANCE_NANO_USD).optional(),
  dailyCapNanoUsd: z.number().int().min(0).max(CAPTCHA_MONTHLY_ALLOWANCE_NANO_USD).optional(),
  maxAttemptsPerChallenge: z.number().int().min(1).max(3).optional(),
  maxAttemptsPerRun: z.number().int().min(1).max(5).optional(),
  concurrency: z.number().int().min(1).max(5).optional(),
  minimumScore: z.number().min(0).max(1).optional(),
});

export function captchaRoutes(deps: AppDeps) {
  const { db } = deps;
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));
  const AttemptParams = OrgParams.extend({ attemptId: z.uuid() });
  const policyOut = (policy: Awaited<ReturnType<typeof getCaptchaPolicy>>) => ({
    enabled: policy.enabled,
    fallback: policy.fallback,
    domains: policy.domains,
    disclosures: policy.disclosures,
    providerConfigured: Boolean(policy.providerConfigId && deps.adapters.captchaRegistry),
    monthlyCapNanoUsd: policy.monthlyCapNanoUsd,
    dailyCapNanoUsd: policy.dailyCapNanoUsd,
    maxAttemptsPerChallenge: policy.maxAttemptsPerChallenge,
    maxAttemptsPerRun: policy.maxAttemptsPerRun,
    concurrency: policy.concurrency,
    minimumScore: policy.minimumScore,
    version: policy.version,
  });
  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/captcha",
      tags,
      security,
      summary: "Automatic browser verification settings and this month's allowance",
      request: { params: OrgParams },
      responses: { 200: json(z.object({ policy: Policy, usage: Usage })), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const actor = c.get("user").id;
      const [policy, allowance] = await Promise.all([getCaptchaPolicy(db, actor, orgId), captchaAllowance(db, orgId)]);
      const rows = await db
        .select({ state: schema.captchaAttempts.state })
        .from(schema.captchaAttempts)
        .where(eq(schema.captchaAttempts.orgId, orgId));
      return c.json(
        {
          policy: policyOut(policy),
          usage: {
            ...allowance,
            attempts: rows.length,
            accepted: rows.filter((row) => row.state === "accepted").length,
            rejected: rows.filter((row) => row.state === "rejected" || row.state === "score_too_low").length,
            pending: rows.filter((row) =>
              ["reserved", "submitting", "submitted", "applying", "verifying"].includes(row.state),
            ).length,
          },
        },
        200,
      );
    },
  );
  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/captcha",
      tags,
      security,
      summary: "Change automatic browser verification or turn off new attempts",
      request: { params: OrgParams, body: body(PolicyInput) },
      responses: { 200: json(Policy), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const actor = c.get("user").id;
      const policy = await setCaptchaPolicy(db, actor, orgId, c.req.valid("json"));
      if (c.req.valid("json").enabled === false) {
        const active = await db
          .select()
          .from(schema.captchaAttempts)
          .where(and(eq(schema.captchaAttempts.orgId, orgId), isNull(schema.captchaAttempts.completedAt)));
        const hub = deps.extras?.sandbox?.machines?.hub;
        const solvers =
          deps.adapters.captchaRegistry?.solvers ??
          (deps.adapters.captcha ? { [deps.adapters.captcha.id]: deps.adapters.captcha } : {});
        for (const attempt of active) {
          const scope = await captchaAgentScope(db, orgId, attempt.agentId);
          const runner = hub
            ? captchaRunnerOperations({
                hub,
                freshRead: async () => ({ url: null }),
              })
            : null;
          const ended = await cancelCaptchaAttempt(
            {
              db,
              solvers,
              providerOrder: deps.adapters.captchaRegistry?.providerOrder ?? (() => []),
              // A cancellation never decides to send: an attempt it finds not yet decided stops before any provider.
              decide: async () => ({ outcome: "manual_required", reason: "cancelled" }),
              apply: (row, artifact, submit) =>
                runner && row.machineId
                  ? runner.apply(row, scope, artifact, submit)
                  : Promise.resolve({ status: "refused" as const, error: "browser_unavailable" }),
              verify: (row, applied) =>
                runner && row.machineId
                  ? runner.verify(row, scope, applied)
                  : Promise.resolve({ status: "manual_required" as const, error: "browser_unavailable" }),
            },
            orgId,
            attempt.id,
          ).catch(async (error) => {
            await db
              .update(schema.captchaAttempts)
              .set({ errorClass: "workspace_disabled_cancellation", updatedAt: new Date() })
              .where(eq(schema.captchaAttempts.id, attempt.id));
            throw error;
          });
          await reportCancelledCaptcha(solvers, ended);
        }
      }
      return c.json(policyOut(policy), 200);
    },
  );
  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/captcha/{attemptId}/cancel",
      tags,
      security,
      summary: "Cancel one automatic verification, where its provider supports cancellation",
      request: { params: AttemptParams },
      responses: { 200: json(z.object({ state: z.string(), cancellationRequested: z.boolean() })), ...errors },
    }),
    async (c) => {
      const { orgId, attemptId } = c.req.valid("param");
      await requirePermission(db, c.get("user").id, orgId, "configure");
      const solvers =
        deps.adapters.captchaRegistry?.solvers ??
        (deps.adapters.captcha ? { [deps.adapters.captcha.id]: deps.adapters.captcha } : {});
      const row = await cancelCaptchaAttempt(
        {
          db,
          solvers,
          providerOrder: deps.adapters.captchaRegistry?.providerOrder ?? (() => []),
          decide: async () => ({ outcome: "manual_required", reason: "cancelled" }),
          apply: async () => ({ status: "refused" }),
          verify: async () => ({ status: "rejected" }),
        },
        orgId,
        attemptId,
      );
      await reportCancelledCaptcha(solvers, row);
      await publishCaptchaAttempt({ db, pubsub: deps.adapters.pubsub }, row).catch(() => {});
      return c.json({ state: row.state, cancellationRequested: row.state === "cancelled" }, 200);
    },
  );
  return app;
}
