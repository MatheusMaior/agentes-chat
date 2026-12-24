import { and, type Database, desc, eq, gte, lte, schema, sql } from "@agenteschat/db";
import { ValidationError } from "../errors";
import { percentile } from "../format";
import { budgetPeriodOf } from "../usage";
import { CAPTCHA_MONTHLY_ALLOWANCE_NANO_USD } from "./captcha-policy";

const { captchaAttempts, captchaBudgetMonths, captchaOutcomeDays } = schema;
export const CAPTCHA_ANALYTICS_GROUPS_MAX = 100;
export const CAPTCHA_ANALYTICS_MAX_DAYS = 366;

export interface CaptchaUsageQuery {
  from: string;
  to: string;
  orgId?: string;
  agentId?: string;
  site?: string;
  provider?: string;
}

export interface CaptchaUsageTotals {
  attempts: number;
  accepted: number;
  rejected: number;
  failed: number;
  pending: number;
  spendNanoUsd: number;
  latency: { p50Ms: number | null; p90Ms: number | null };
}

function validDay(value: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new ValidationError("Invalid analytics range", "analytics.range");
  const date = new Date(`${value}T00:00:00.000Z`);
  if (date.toISOString().slice(0, 10) !== value)
    throw new ValidationError("Invalid analytics range", "analytics.range");
  return date;
}

function totals(
  rows: { state: string; actualNanoUsd: number; createdAt: Date; completedAt: Date | null }[],
): CaptchaUsageTotals {
  const latencies = rows
    .filter((row) => row.completedAt)
    .map((row) => Math.max(0, (row.completedAt as Date).getTime() - row.createdAt.getTime()));
  return {
    attempts: rows.length,
    accepted: rows.filter((row) => row.state === "accepted").length,
    rejected: rows.filter((row) => row.state === "rejected" || row.state === "score_too_low").length,
    failed: rows.filter((row) =>
      ["failed", "expired", "stale", "budget_exceeded", "unsupported", "submit_unknown"].includes(row.state),
    ).length,
    pending: rows.filter((row) => !row.completedAt).length,
    spendNanoUsd: rows.reduce((sum, row) => sum + row.actualNanoUsd, 0),
    latency: {
      p50Ms: latencies.length ? percentile(latencies, 0.5) : null,
      p90Ms: latencies.length ? percentile(latencies, 0.9) : null,
    },
  };
}

export async function captchaUsageAnalytics(db: Database, query: CaptchaUsageQuery) {
  const from = validDay(query.from);
  const to = validDay(query.to);
  if (from > to || to.getTime() - from.getTime() >= CAPTCHA_ANALYTICS_MAX_DAYS * 86_400_000) {
    throw new ValidationError("Invalid analytics range", "analytics.range");
  }
  const filters = and(
    gte(captchaAttempts.createdAt, from),
    lte(captchaAttempts.createdAt, new Date(to.getTime() + 86_400_000 - 1)),
    ...(query.orgId ? [eq(captchaAttempts.orgId, query.orgId)] : []),
    ...(query.agentId ? [eq(captchaAttempts.agentId, query.agentId)] : []),
    ...(query.provider ? [eq(captchaAttempts.provider, query.provider)] : []),
    ...(query.site ? [eq(captchaAttempts.origin, query.site)] : []),
  );
  const rows = await db
    .select({
      orgId: captchaAttempts.orgId,
      agentId: captchaAttempts.agentId,
      origin: captchaAttempts.origin,
      provider: captchaAttempts.provider,
      state: captchaAttempts.state,
      errorClass: captchaAttempts.errorClass,
      actualNanoUsd: captchaAttempts.actualNanoUsd,
      createdAt: captchaAttempts.createdAt,
      completedAt: captchaAttempts.completedAt,
    })
    .from(captchaAttempts)
    .where(filters)
    .orderBy(desc(captchaAttempts.createdAt))
    .limit(50_000);
  const grouped = new Map<
    string,
    { orgId: string | null; agentId: string | null; site: string; provider: string; rows: typeof rows }
  >();
  const days = new Map<string, typeof rows>();
  for (const row of rows) {
    const key = `${row.orgId}:${row.agentId}:${row.origin}:${row.provider ?? "unconfigured"}`;
    const group = grouped.get(key) ?? {
      orgId: row.orgId,
      agentId: row.agentId,
      site: row.origin,
      provider: row.provider ?? "unconfigured",
      rows: [],
    };
    group.rows.push(row);
    grouped.set(key, group);
    const day = row.createdAt.toISOString().slice(0, 10);
    days.set(day, [...(days.get(day) ?? []), row]);
  }
  const groups = [...grouped.values()]
    .map((group) => {
      const { rows: groupRows, ...identity } = group;
      return { ...identity, ...totals(groupRows) };
    })
    .sort((a, b) => b.attempts - a.attempts || b.spendNanoUsd - a.spendNanoUsd);
  // Why attempts ended (`state` and its `errorClass`), and why `browser_solve` ended before one existed. The latter has
  // no site or provider: those filters leave it out.
  const ends = new Map<string, { state: string; reason: string | null; count: number }>();
  for (const row of rows) {
    const key = `${row.state}:${row.errorClass ?? ""}`;
    const end = ends.get(key) ?? { state: row.state, reason: row.errorClass, count: 0 };
    end.count++;
    ends.set(key, end);
  }
  const beforeAttempt =
    query.site || query.provider
      ? []
      : await db
          .select({
            reason: captchaOutcomeDays.reason,
            kind: captchaOutcomeDays.kind,
            count: sql<number>`sum(${captchaOutcomeDays.count})::int`,
          })
          .from(captchaOutcomeDays)
          .where(
            and(
              gte(captchaOutcomeDays.day, query.from),
              lte(captchaOutcomeDays.day, query.to),
              ...(query.orgId ? [eq(captchaOutcomeDays.orgId, query.orgId)] : []),
              ...(query.agentId ? [eq(captchaOutcomeDays.agentId, query.agentId)] : []),
            ),
          )
          .groupBy(captchaOutcomeDays.reason, captchaOutcomeDays.kind)
          .orderBy(desc(sql`sum(${captchaOutcomeDays.count})`))
          .limit(CAPTCHA_ANALYTICS_GROUPS_MAX);
  const [month] = await db
    .select({ spentNanoUsd: captchaBudgetMonths.spentNanoUsd })
    .from(captchaBudgetMonths)
    .where(eq(captchaBudgetMonths.periodStart, budgetPeriodOf(new Date())));
  return {
    from: query.from,
    to: query.to,
    totals: totals(rows),
    month: {
      month: budgetPeriodOf(new Date()).slice(0, 7),
      allowanceNanoUsd: CAPTCHA_MONTHLY_ALLOWANCE_NANO_USD,
      spendNanoUsd: month?.spentNanoUsd ?? 0,
    },
    days: [...days.entries()].map(([day, dayRows]) => ({ day, ...totals(dayRows) })),
    groups: groups.slice(0, CAPTCHA_ANALYTICS_GROUPS_MAX),
    groupsMore: groups.length > CAPTCHA_ANALYTICS_GROUPS_MAX,
    outcomes: {
      attempts: [...ends.values()].sort((a, b) => b.count - a.count).slice(0, CAPTCHA_ANALYTICS_GROUPS_MAX),
      beforeAttempt: beforeAttempt.map((row) => ({ reason: row.reason, kind: row.kind || null, count: row.count })),
    },
  };
}
