import type { CaptchaSolver, PubSub } from "@agenteschat/adapters";
import { and, type Database, eq, schema } from "@agenteschat/db";
import { NotFoundError } from "../errors";
import type { MachineCaller } from "../machine-hub";
import { BusyJobError, enqueue, type JobHandlers, PermanentJobError } from "../outbox";
import { resumeRunWithResult } from "../run-resume";
import {
  advanceCaptchaAttempt,
  type CaptchaAttemptRow,
  type CaptchaRecoveryDeps,
  cancelCaptchaAttempt,
  createCaptchaFallback,
  getCaptchaAttempt,
  pollCaptchaAttempt,
} from "./captcha";
import { captchaDisabledByManagedPolicy } from "./captcha-policy";
import { type CaptchaFreshRead, captchaAgentScope, captchaRunnerOperations } from "./captcha-runner";

export const CAPTCHA_POLL_JOB = "captcha.poll";
export const CAPTCHA_ADVANCE_JOB = "captcha.advance";
const { captchaAttempts } = schema;

export interface CaptchaJobDeps {
  db: Database;
  pubsub?: PubSub;
  hub: Pick<MachineCaller, "call">;
  solvers: Record<string, CaptchaSolver>;
  providerOrder(kind: CaptchaAttemptRow["kind"]): string[];
  freshRead(row: CaptchaAttemptRow, scope: Awaited<ReturnType<typeof captchaAgentScope>>): Promise<CaptchaFreshRead>;
  report?(
    provider: string,
    providerAttemptId: string,
    outcome: "accepted" | "rejected" | "unknown" | "unused" | "error",
  ): Promise<void>;
  now?: () => Date;
}

export function captchaResultText(row: CaptchaAttemptRow): { content: string; isError: boolean } {
  if (row.state === "accepted") {
    return {
      content: `Automatic verification on ${row.origin} succeeded and the page was read again. Check the intended action before continuing; ordinary approvals still apply.`,
      isError: false,
    };
  }
  const messages: Record<string, string> = {
    score_too_low: "The verification score or action did not meet this site's policy.",
    rejected: "The target did not accept the automatic verification.",
    stale: "The challenge changed or its application expired. Detect it again before deciding whether to ask a person.",
    submit_unknown: "The provider outcome is uncertain and needs reconciliation; no second submission was made.",
    cancelled: "Automatic verification was cancelled.",
    budget_exceeded: "The workspace verification allowance is exhausted.",
  };
  return {
    content: `${messages[row.state] ?? `Automatic verification could not complete (${row.state}).`} Use browser_read to check the page, then browser_ask_person if you still need help.`,
    isError: true,
  };
}

export async function resumeCaptchaRun(
  deps: Pick<CaptchaJobDeps, "db" | "pubsub">,
  row: CaptchaAttemptRow,
): Promise<void> {
  if (!row.runId) return;
  await resumeRunWithResult(deps.db, {
    runId: row.runId,
    waitId: row.id,
    result: captchaResultText(row),
    pubsub: deps.pubsub,
  });
}

export async function enqueueCaptchaAttempt(db: Database, row: CaptchaAttemptRow, delayMs = 0): Promise<void> {
  await enqueue(db, {
    orgId: row.orgId,
    kind: CAPTCHA_ADVANCE_JOB,
    payload: { orgId: row.orgId, attemptId: row.id },
    dedupeKey: `captcha.advance:${row.id}`,
    runAt: new Date(Date.now() + delayMs),
    maxAttempts: 8,
  });
}

async function recoveryDeps(deps: CaptchaJobDeps, row: CaptchaAttemptRow): Promise<CaptchaRecoveryDeps> {
  const scope = await captchaAgentScope(deps.db, row.orgId, row.agentId);
  const runner = captchaRunnerOperations({ hub: deps.hub, freshRead: deps.freshRead });
  return {
    db: deps.db,
    solvers: deps.solvers,
    providerOrder: deps.providerOrder,
    apply: (attempt, artifact) => runner.apply(attempt, scope, artifact),
    verify: (attempt) => runner.verify(attempt, scope),
    ...(deps.now ? { now: deps.now } : {}),
  };
}

export async function runCaptchaJob(deps: CaptchaJobDeps, attemptId: string, orgId: string): Promise<void> {
  let row = await getCaptchaAttempt(deps.db, orgId, attemptId);
  if (
    (await captchaDisabledByManagedPolicy(deps.db, orgId, row.origin, row.pageUrl)) &&
    ![
      "accepted",
      "manual_required",
      "failed",
      "expired",
      "cancelled",
      "rejected",
      "budget_exceeded",
      "stale",
      "score_too_low",
      "unsupported",
      "submit_unknown",
    ].includes(row.state)
  ) {
    row = await cancelCaptchaAttempt(await recoveryDeps(deps, row), orgId, attemptId).catch(async () => {
      const [manual] = await deps.db
        .update(captchaAttempts)
        .set({
          state: "manual_required",
          errorClass: "operator_blocked",
          completedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(and(eq(captchaAttempts.id, row.id), eq(captchaAttempts.orgId, orgId)))
        .returning();
      if (!manual) throw new NotFoundError("Verification attempt not found");
      return manual;
    });
    await resumeCaptchaRun(deps, row);
    return;
  }
  if (
    [
      "accepted",
      "manual_required",
      "failed",
      "expired",
      "cancelled",
      "rejected",
      "budget_exceeded",
      "stale",
      "score_too_low",
      "unsupported",
    ].includes(row.state)
  ) {
    await resumeCaptchaRun(deps, row);
    return;
  }
  if (row.state === "submit_unknown" && !(row.provider && row.providerAttemptId)) {
    await resumeCaptchaRun(deps, row);
    return;
  }
  let retryInMs = 2_000;
  if (row.state === "submitted") {
    row = await pollCaptchaAttempt(await recoveryDeps(deps, row), orgId, attemptId, (delayMs) => {
      retryInMs = delayMs;
    });
  } else row = await advanceCaptchaAttempt(await recoveryDeps(deps, row), orgId, attemptId);
  if (row.state === "submitted") throw new BusyJobError("Verification provider is still working", retryInMs);
  if ((row.state === "failed" || row.state === "expired") && deps.providerOrder(row.kind)[row.attemptOrdinal + 1]) {
    const next = await createCaptchaFallback(await recoveryDeps(deps, row), orgId, row.id);
    await enqueueCaptchaAttempt(deps.db, next);
    return;
  }
  if (
    row.provider &&
    row.providerAttemptId &&
    (row.state === "accepted" || row.state === "rejected" || row.state === "stale" || row.state === "score_too_low")
  ) {
    await deps
      .report?.(row.provider, row.providerAttemptId, row.state === "accepted" ? "accepted" : "rejected")
      .catch(() => undefined);
  }
  await resumeCaptchaRun(deps, row);
}

export function captchaJobHandlers(deps: CaptchaJobDeps): JobHandlers {
  return {
    [CAPTCHA_ADVANCE_JOB]: async (job: { orgId: string | null; payload: Record<string, unknown> }) => {
      if (!job.orgId || typeof job.payload.attemptId !== "string")
        throw new PermanentJobError("Invalid CAPTCHA attempt job");
      await runCaptchaJob(deps, job.payload.attemptId, job.orgId);
    },
    [CAPTCHA_POLL_JOB]: async (job: { orgId: string | null; payload: Record<string, unknown> }) => {
      if (!job.orgId || typeof job.payload.attemptId !== "string")
        throw new PermanentJobError("Invalid CAPTCHA poll job");
      await runCaptchaJob(deps, job.payload.attemptId, job.orgId);
    },
  };
}
