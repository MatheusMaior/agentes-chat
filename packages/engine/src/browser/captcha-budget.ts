import { and, type Database, eq, gte, lt, schema, sql } from "@agenteschat/db";
import { ConflictError } from "../errors";
import { budgetPeriodOf } from "../usage";

const { captchaAttempts, captchaBudgetMonths, captchaPolicies } = schema;

export class CaptchaBudgetExceededError extends Error {
  readonly code = "captcha_budget_exceeded";
  constructor() {
    super("The workspace verification allowance is exhausted");
    this.name = "CaptchaBudgetExceededError";
  }
}

function validAmount(value: number, allowZero = false): void {
  if (!Number.isSafeInteger(value) || value < 0 || (!allowZero && value === 0)) {
    throw new ConflictError("Invalid verification charge", "invalid_captcha_charge");
  }
}

/** Locks the workspace's month row. Concurrent attempts share this reservation, so their sum cannot pass the cap. */
export async function reserveCaptchaBudget(
  db: Database,
  input: { orgId: string; amountNanoUsd: number; at?: Date },
): Promise<void> {
  validAmount(input.amountNanoUsd);
  const at = input.at ?? new Date();
  const periodStart = budgetPeriodOf(at);
  await db.transaction(async (tx) => {
    await tx.insert(captchaBudgetMonths).values({ orgId: input.orgId, periodStart }).onConflictDoNothing();
    const [month] = await tx
      .select()
      .from(captchaBudgetMonths)
      .where(and(eq(captchaBudgetMonths.orgId, input.orgId), eq(captchaBudgetMonths.periodStart, periodStart)))
      .for("update");
    if (!month) throw new ConflictError("Verification budget could not be reserved");
    const [policy] = await tx.select().from(captchaPolicies).where(eq(captchaPolicies.orgId, input.orgId));
    const monthlyCap = policy?.monthlyCapNanoUsd ?? 2_000_000_000;
    const dailyCap = policy?.dailyCapNanoUsd ?? 2_000_000_000;
    const dayStart = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
    const [day] = await tx
      .select({ spent: sql<number>`coalesce(sum(${captchaAttempts.actualNanoUsd}), 0)::float8` })
      .from(captchaAttempts)
      .where(and(eq(captchaAttempts.orgId, input.orgId), gte(captchaAttempts.createdAt, dayStart)));
    const [held] = await tx
      .select({ reserved: sql<number>`coalesce(sum(${captchaAttempts.reservedNanoUsd}), 0)::float8` })
      .from(captchaAttempts)
      .where(
        and(
          eq(captchaAttempts.orgId, input.orgId),
          gte(captchaAttempts.createdAt, dayStart),
          lt(captchaAttempts.createdAt, new Date(dayStart.getTime() + 86_400_000)),
        ),
      );
    if (
      month.spentNanoUsd + month.reservedNanoUsd + input.amountNanoUsd > monthlyCap ||
      (day?.spent ?? 0) + (held?.reserved ?? 0) + input.amountNanoUsd > dailyCap
    ) {
      throw new CaptchaBudgetExceededError();
    }
    await tx
      .update(captchaBudgetMonths)
      .set({ reservedNanoUsd: month.reservedNanoUsd + input.amountNanoUsd, updatedAt: new Date() })
      .where(and(eq(captchaBudgetMonths.orgId, input.orgId), eq(captchaBudgetMonths.periodStart, periodStart)));
  });
}

/** Every hold follows its attempt, including unknown submissions. Only a confirmed zero-charge outcome releases it. */
export async function settleCaptchaBudget(
  db: Database,
  input: { orgId: string; reservedNanoUsd: number; actualNanoUsd?: number; periodStart: string },
): Promise<void> {
  validAmount(input.reservedNanoUsd, true);
  validAmount(input.actualNanoUsd ?? 0, true);
  const actual = input.actualNanoUsd ?? 0;
  const periodStart = input.periodStart;
  await db.transaction(async (tx) => {
    const [month] = await tx
      .select()
      .from(captchaBudgetMonths)
      .where(and(eq(captchaBudgetMonths.orgId, input.orgId), eq(captchaBudgetMonths.periodStart, periodStart)))
      .for("update");
    if (
      !month ||
      month.reservedNanoUsd < input.reservedNanoUsd ||
      month.spentNanoUsd + actual > month.spentNanoUsd + month.reservedNanoUsd + actual
    ) {
      throw new ConflictError("Verification reservation does not match its settlement", "captcha_budget_mismatch");
    }
    await tx
      .update(captchaBudgetMonths)
      .set({
        reservedNanoUsd: month.reservedNanoUsd - input.reservedNanoUsd,
        spentNanoUsd: month.spentNanoUsd + actual,
        updatedAt: new Date(),
      })
      .where(and(eq(captchaBudgetMonths.orgId, input.orgId), eq(captchaBudgetMonths.periodStart, periodStart)));
  });
}
