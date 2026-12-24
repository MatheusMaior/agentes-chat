import type { AgentScope } from "@agenteschat/adapters";
import { and, type Database, eq, schema } from "@agenteschat/db";
import { NotFoundError } from "../errors";
import type { MachineCaller } from "../machine-hub";
import {
  type CaptchaAttemptRow,
  type CaptchaRunnerResult,
  type CaptchaScore,
  type CaptchaSubmitChoice,
  type CaptchaVerification,
  captchaScoreVerdict,
} from "./captcha";
import { CAPTCHA_MIN_SCORE, captchaDisclosuresAllowed } from "./captcha-policy";

const { agents } = schema;

export interface CaptchaFreshRead {
  url: string | null;
  /** A bounded, structured result. Never provider response bodies or solution artifacts. Absent: the page gave none. */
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

/** The v3 assessment a fresh read gave, as kept on the attempt: never a token, never adjusted. */
export function captchaScoreOf(row: Pick<CaptchaAttemptRow, "minScore">, read: CaptchaFreshRead): CaptchaScore {
  return {
    value: read.score ?? null,
    minimum: row.minScore ?? CAPTCHA_MIN_SCORE,
    actionMatched: read.actionMatches ?? null,
  };
}

export function captchaRunnerOperations(deps: CaptchaRunnerDeps) {
  return {
    async apply(
      row: CaptchaAttemptRow,
      scope: AgentScope,
      artifact: { token: string; userAgent?: string },
      submit: CaptchaSubmitChoice,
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
        submit,
      });
      if (result.status === "applied") {
        return { status: "applied", ...(result.submission ? { submission: result.submission } : {}) };
      }
      if (result.status === "stale" || result.reason === "expired") return { status: "stale", error: result.reason };
      return { status: "refused", error: result.reason ?? "application_refused" };
    },

    /**
     * One fresh read after the target answered the single submission; no second submission and no new provider task.
     * A new document showing the same challenge again is the target's rejection; no challenge on the same site is
     * acceptance; anything else, and a target that hasn't answered, stays with a person.
     */
    async verify(
      row: CaptchaAttemptRow,
      scope: AgentScope,
      applied: Extract<CaptchaRunnerResult, { status: "applied" }>,
    ): Promise<CaptchaVerification> {
      if (!row.machineId || !row.widgetId) return { status: "stale", error: "widget_binding_missing" };
      if (applied.submission !== "navigated" && applied.submission !== "changed") {
        return { status: "manual_required", error: "verification_unclear" };
      }
      const detected = await deps.hub.call(row.machineId, { op: "browser.captcha.detect", agent: scope });
      if (detected.status === "detected") {
        // Only a new document that shows this site's own challenge again is its answer. A page changed in place can be
        // the old widget reset after either outcome, and another site's challenge says nothing about this one.
        const again =
          applied.submission === "navigated" &&
          detected.descriptor.origin === row.origin &&
          detected.descriptor.kind === row.kind &&
          detected.descriptor.sitekey === row.sitekey;
        return again
          ? { status: "rejected", error: "challenge_remains" }
          : { status: "manual_required", error: "verification_unclear" };
      }
      // The page couldn't be read: a technical failure (`captchaEndFailure`), not an unclear answer.
      if (detected.error) return { status: "manual_required", error: `detect_${detected.error}` };
      if (detected.status !== "none" && detected.status !== "cleared") {
        return { status: "manual_required", error: "verification_unclear" };
      }
      const read = await deps.freshRead(row, scope);
      if (!read.url || new URL(read.url).origin !== row.origin) return { status: "stale", error: "fresh_read_origin" };
      if (row.kind !== "recaptcha_v3") return { status: "accepted" };
      const score = captchaScoreOf(row, read);
      const verdict = captchaScoreVerdict(row.minScore, score);
      if (verdict === "low") return { status: "score_too_low", error: "score_too_low", score };
      // No score to judge: the form went, but whether the site's score met the policy is unknown, not low.
      if (verdict === "unread") return { status: "manual_required", error: "score_unread", score };
      return { status: "accepted", score };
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
