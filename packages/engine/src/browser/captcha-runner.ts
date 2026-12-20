import type { AgentScope } from "@agenteschat/adapters";
import { and, type Database, eq, schema } from "@agenteschat/db";
import { NotFoundError } from "../errors";
import type { MachineCaller } from "../machine-hub";
import type { CaptchaAttemptRow, CaptchaRunnerResult, CaptchaVerification } from "./captcha";
import { captchaDisclosuresAllowed } from "./captcha-policy";

const { agents } = schema;

export interface CaptchaFreshRead {
  url: string | null;
  /** A bounded, structured result. Never provider response bodies or solution artifacts. */
  score?: number;
  actionMatches?: boolean;
}

export interface CaptchaRunnerDeps {
  hub: Pick<MachineCaller, "call">;
  freshRead(row: CaptchaAttemptRow, scope: AgentScope): Promise<CaptchaFreshRead>;
}

export function captchaDisclosures(row: Pick<CaptchaAttemptRow, "kind">): string[] {
  return ["page_url", "sitekey", "user_agent", ...(row.kind === "recaptcha_v3" ? ["action"] : [])];
}

export function captchaVerificationScore(
  row: Pick<CaptchaAttemptRow, "kind" | "minScore" | "action">,
  read: CaptchaFreshRead,
): boolean {
  return (
    row.kind !== "recaptcha_v3" ||
    (read.actionMatches === true && read.score !== undefined && row.minScore !== null && read.score >= row.minScore)
  );
}

export function captchaRunnerOperations(deps: CaptchaRunnerDeps) {
  return {
    async apply(
      row: CaptchaAttemptRow,
      scope: AgentScope,
      artifact: { token: string; userAgent?: string },
    ): Promise<CaptchaRunnerResult> {
      if (!row.machineId || !row.widgetId || !row.widgetExpiresAt)
        return { status: "stale", error: "widget_binding_missing" };
      const disclosed = Array.isArray(row.descriptor.request?.disclosures)
        ? row.descriptor.request.disclosures.filter((item): item is string => typeof item === "string")
        : [];
      if (!captchaDisclosuresAllowed(captchaDisclosures(row), disclosed)) {
        return { status: "refused", error: "disclosure" };
      }
      const result = await deps.hub.call(row.machineId, {
        op: "browser.captcha.apply",
        agent: scope,
        attemptId: row.id,
        expectedFingerprint: row.challengeFingerprint,
        widgetId: row.widgetId,
        token: artifact.token,
        ...(artifact.userAgent ? { userAgent: artifact.userAgent } : {}),
        expiresAt: Math.min(row.widgetExpiresAt.getTime(), row.deadlineAt.getTime()),
      });
      if (result.status === "applied") return { status: "applied" };
      if (result.status === "stale" || result.reason === "expired") return { status: "stale", error: result.reason };
      return { status: "refused", error: result.reason ?? "application_refused" };
    },

    async verify(row: CaptchaAttemptRow, scope: AgentScope): Promise<CaptchaVerification> {
      if (!row.machineId || !row.widgetId) return { status: "stale", error: "widget_binding_missing" };
      const detected = await deps.hub.call(row.machineId, { op: "browser.captcha.detect", agent: scope });
      if (detected.status === "detected") {
        if (
          detected.descriptor.widget.fingerprint !== row.challengeFingerprint ||
          detected.descriptor.widget.id !== row.widgetId
        ) {
          return { status: "stale", error: "widget_changed" };
        }
        return { status: "rejected", error: "challenge_remains" };
      }
      if (detected.status === "ambiguous") return { status: "stale", error: "ambiguous" };
      if (detected.status === "unsupported") return { status: "rejected", error: "unsupported_verification" };
      if (detected.status === "none") return { status: "rejected", error: "expected_state_not_observed" };
      const read = await deps.freshRead(row, scope);
      if (!read.url || new URL(read.url).origin !== row.origin) return { status: "stale", error: "fresh_read_origin" };
      if (!captchaVerificationScore(row, read)) return { status: "score_too_low", error: "score_or_action" };
      return { status: "accepted", ...(read.score === undefined ? {} : { score: read.score }) };
    },
  };
}

export async function captchaAgentScope(db: Database, orgId: string, agentId: string): Promise<AgentScope> {
  const [agent] = await db
    .select({ id: agents.id, handle: agents.handle, name: agents.name })
    .from(agents)
    .where(and(eq(agents.orgId, orgId), eq(agents.id, agentId)));
  if (!agent) throw new NotFoundError("Agent not found");
  return agent;
}
