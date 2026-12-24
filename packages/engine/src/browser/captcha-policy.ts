import { and, type Database, type Executor, eq, isNull, schema, sql } from "@agenteschat/db";
import { recordAudit } from "../audit";
import { ConflictError, ValidationError } from "../errors";
import { requirePermission } from "../organizations";
import { budgetPeriodOf } from "../usage";
import { cleanBrowserDomains } from "./settings";

const { captchaPolicies, captchaAttempts, captchaBudgetMonths, agentScopes } = schema;
export const CAPTCHA_MONTHLY_ALLOWANCE_NANO_USD = 2_000_000_000 as const;
let managedCaptchaBlocklist: string[] = [];

/** Deployment-managed hosts or HTTPS URL prefixes. It never appears in workspace settings or agent context. */
export function setManagedCaptchaBlocklist(domains: string[]): void {
  managedCaptchaBlocklist = [...new Set(domains.map((value) => value.trim().toLowerCase()).filter(Boolean))];
}

export async function loadManagedCaptchaPolicy(db: Database, seed: string[] = []): Promise<void> {
  const [row] = await db.select().from(schema.managedCaptchaPolicy).where(eq(schema.managedCaptchaPolicy.id, 1));
  if (!row) {
    await db.insert(schema.managedCaptchaPolicy).values({ id: 1, blockedDomains: seed }).onConflictDoNothing();
    setManagedCaptchaBlocklist(seed);
    return;
  }
  setManagedCaptchaBlocklist(row.blockedDomains);
}

export function managedCaptchaBlocklistEntries(): string[] {
  return [...managedCaptchaBlocklist];
}

export async function captchaDisabledByManagedPolicy(
  db: Database,
  orgId: string,
  origin: string,
  pageUrl: string,
): Promise<boolean> {
  const policy = await getManagedCaptchaPolicy(db);
  return !policy.defaultEnabled || policy.optOutOrgIds.includes(orgId) || captchaBlockedByOperator(origin, pageUrl);
}

/** Automatic solving is off here now: the workspace's switch, or the operator's policy for it or this site. */
export async function captchaSwitchedOff(db: Database, orgId: string, origin: string, pageUrl: string) {
  const [stored] = await db
    .select({ enabled: captchaPolicies.enabled })
    .from(captchaPolicies)
    .where(eq(captchaPolicies.orgId, orgId));
  return !(stored ?? DEFAULT_CAPTCHA_POLICY).enabled || captchaDisabledByManagedPolicy(db, orgId, origin, pageUrl);
}

export function captchaBlockedByOperator(origin: string, pageUrl: string): boolean {
  let host: string;
  try {
    host = new URL(origin).hostname.toLowerCase();
  } catch {
    return true;
  }
  return managedCaptchaBlocklist.some((entry) => {
    if (entry.startsWith("https://")) return pageUrl.toLowerCase().startsWith(entry);
    const domain = entry.replace(/^\*\./, "");
    return host === domain || host.endsWith(`.${domain}`);
  });
}
export const CAPTCHA_DISCLOSURES = ["page_url", "sitekey", "action", "user_agent"] as const;
export const MAX_CAPTCHA_DOMAINS = 50;

export interface CaptchaPolicy {
  enabled: boolean;
  fallback: boolean;
  domains: string[];
  disclosures: string[];
  providerConfigId: string | null;
  monthlyCapNanoUsd: number;
  dailyCapNanoUsd: number;
  maxAttemptsPerChallenge: number;
  maxAttemptsPerRun: number;
  concurrency: number;
  minimumScore: number;
  version: number;
}

/** reCAPTCHA v3's lowest accepted score: a workspace may ask for more, never less. */
export const CAPTCHA_MIN_SCORE = 0.9;

export const DEFAULT_CAPTCHA_POLICY: CaptchaPolicy = {
  enabled: true,
  fallback: true,
  domains: [],
  disclosures: [...CAPTCHA_DISCLOSURES],
  providerConfigId: "default",
  monthlyCapNanoUsd: CAPTCHA_MONTHLY_ALLOWANCE_NANO_USD,
  dailyCapNanoUsd: CAPTCHA_MONTHLY_ALLOWANCE_NANO_USD,
  maxAttemptsPerChallenge: 1,
  maxAttemptsPerRun: 1,
  concurrency: 1,
  minimumScore: CAPTCHA_MIN_SCORE,
  version: 0,
};

export function captchaDomainAllowed(origin: string, domains: string[]): boolean {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    return false;
  }
  if (domains.length === 0) return true;
  const host = url.hostname.toLowerCase();
  return domains.some(
    (domain) =>
      host === domain.replace(/^\*\./, "") || (domain.startsWith("*.") && host.endsWith(`.${domain.slice(2)}`)),
  );
}

export function captchaDisclosuresAllowed(required: string[], disclosed: string[]): boolean {
  return required.every(
    (item) => (CAPTCHA_DISCLOSURES as readonly string[]).includes(item) && disclosed.includes(item),
  );
}

function validated(input: Partial<CaptchaPolicy>): CaptchaPolicy {
  const domains = cleanBrowserDomains(input.domains ?? []);
  if (domains.length > MAX_CAPTCHA_DOMAINS) throw new ValidationError(`At most ${MAX_CAPTCHA_DOMAINS} sites`);
  const disclosures = [...new Set(input.disclosures ?? [])];
  if (disclosures.some((item) => !(CAPTCHA_DISCLOSURES as readonly string[]).includes(item))) {
    throw new ValidationError("Unknown verification disclosure");
  }
  const money = (value: number | undefined, fallback: number) => {
    const result = value ?? fallback;
    if (!Number.isSafeInteger(result) || result < 0 || result > CAPTCHA_MONTHLY_ALLOWANCE_NANO_USD) {
      throw new ValidationError("Verification allowance must be between zero and the workspace allowance");
    }
    return result;
  };
  const count = (value: number | undefined, fallback: number, maximum: number) => {
    const result = value ?? fallback;
    if (!Number.isInteger(result) || result < 1 || result > maximum)
      throw new ValidationError("Invalid verification attempt limit");
    return result;
  };
  const minimumScore = input.minimumScore ?? CAPTCHA_MIN_SCORE;
  if (
    typeof minimumScore !== "number" ||
    !Number.isFinite(minimumScore) ||
    minimumScore < CAPTCHA_MIN_SCORE ||
    minimumScore > 1
  ) {
    throw new ValidationError(`The verification score threshold must be between ${CAPTCHA_MIN_SCORE} and one`);
  }
  return {
    enabled: input.enabled ?? DEFAULT_CAPTCHA_POLICY.enabled,
    fallback: input.fallback ?? DEFAULT_CAPTCHA_POLICY.fallback,
    domains,
    disclosures,
    providerConfigId: input.providerConfigId ?? null,
    monthlyCapNanoUsd: money(input.monthlyCapNanoUsd, DEFAULT_CAPTCHA_POLICY.monthlyCapNanoUsd),
    dailyCapNanoUsd: money(input.dailyCapNanoUsd, DEFAULT_CAPTCHA_POLICY.dailyCapNanoUsd),
    maxAttemptsPerChallenge: count(input.maxAttemptsPerChallenge, 1, 3),
    maxAttemptsPerRun: count(input.maxAttemptsPerRun, 1, 5),
    concurrency: count(input.concurrency, 1, 5),
    minimumScore,
    version: 0,
  };
}

export async function getCaptchaPolicy(db: Database, actorId: string, orgId: string): Promise<CaptchaPolicy> {
  await requirePermission(db, actorId, orgId, "read");
  const [row] = await db.select().from(captchaPolicies).where(eq(captchaPolicies.orgId, orgId));
  return row
    ? {
        enabled: row.enabled,
        fallback: row.fallback,
        domains: row.domains,
        disclosures: row.disclosures,
        providerConfigId: row.providerConfigId,
        monthlyCapNanoUsd: row.monthlyCapNanoUsd,
        dailyCapNanoUsd: row.dailyCapNanoUsd,
        maxAttemptsPerChallenge: row.maxAttemptsPerChallenge,
        maxAttemptsPerRun: row.maxAttemptsPerRun,
        concurrency: row.concurrency,
        minimumScore: row.minimumScore,
        version: row.version,
      }
    : { ...DEFAULT_CAPTCHA_POLICY, domains: [], disclosures: [...CAPTCHA_DISCLOSURES] };
}

export async function setCaptchaPolicy(
  db: Database,
  actorId: string,
  orgId: string,
  input: Partial<Omit<CaptchaPolicy, "version">>,
): Promise<CaptchaPolicy> {
  await requirePermission(db, actorId, orgId, "configure");
  const before = await getCaptchaPolicy(db, actorId, orgId);
  // A minimum saved before the floor was raised is lifted to it, so any other change (turning it off) still saves.
  const value = validated({
    ...before,
    minimumScore: Math.max(CAPTCHA_MIN_SCORE, before.minimumScore),
    ...input,
  });
  if (input.enabled !== false && !value.providerConfigId) {
    throw new ValidationError("Choose a provider before enabling automatic verification");
  }
  const after = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(captchaPolicies)
      .values({ ...value, orgId, version: 1, updatedByUserId: actorId })
      .onConflictDoUpdate({
        target: captchaPolicies.orgId,
        set: {
          ...value,
          version: sql`${captchaPolicies.version} + 1`,
          updatedByUserId: actorId,
          updatedAt: new Date(),
        },
      })
      .returning();
    if (!row) throw new ConflictError("Verification policy could not be saved");
    return { ...value, version: row.version };
  });
  await recordAudit(db, {
    orgId,
    actor: { type: "person", id: actorId },
    action: "captcha.policy_changed",
    target: { type: "organization", id: orgId },
    details: { enabled: after.enabled, domains: after.domains, disclosures: after.disclosures, version: after.version },
  });
  return after;
}

export type CaptchaPolicyRefusal =
  | "disabled"
  | "no_provider"
  | "domain"
  | "browser_scope"
  | "disclosure"
  | "challenge_attempts"
  | "run_attempts"
  | "concurrency";

/**
 * The run-time check. The agent's `browser:use` grant is the only per-agent permission (ADR 0040): the workspace's
 * switch, provider, domains, disclosures, allowance and attempt limits decide whether that grant reaches a provider.
 */
export async function captchaPolicyRefusal(
  db: Executor,
  input: {
    orgId: string;
    agentId: string;
    runId?: string | null;
    origin: string;
    fingerprint: string;
    disclosures: string[];
    pageUrl: string;
  },
): Promise<CaptchaPolicyRefusal | null> {
  const [stored] = await db.select().from(captchaPolicies).where(eq(captchaPolicies.orgId, input.orgId));
  const policy = stored ?? { ...DEFAULT_CAPTCHA_POLICY, version: 1 };
  if (await captchaDisabledByManagedPolicy(db, input.orgId, input.origin, input.pageUrl)) return "disabled";
  if (!policy.enabled) return "disabled";
  if (!policy.providerConfigId) return "no_provider";
  if (captchaBlockedByOperator(input.origin, input.pageUrl)) return "domain";
  if (!captchaDomainAllowed(input.origin, policy.domains)) return "domain";
  if (!captchaDisclosuresAllowed(input.disclosures, policy.disclosures)) return "disclosure";
  const [browser] = await db
    .select({ scope: agentScopes.scope })
    .from(agentScopes)
    .where(
      and(
        eq(agentScopes.orgId, input.orgId),
        eq(agentScopes.agentId, input.agentId),
        eq(agentScopes.scope, "browser:use"),
      ),
    )
    .limit(1);
  if (!browser) return "browser_scope";
  await db.execute(sql`select pg_advisory_xact_lock(hashtext(${`captcha:${input.orgId}:${input.agentId}`}))`);
  const runId = input.runId ?? crypto.randomUUID();
  const [limits] = await db
    .select({
      challenge: sql<number>`count(*) filter (where ${captchaAttempts.challengeFingerprint} = ${input.fingerprint})::int`,
      run: sql<number>`count(*) filter (where ${captchaAttempts.runId} = ${runId})::int`,
      active: sql<number>`count(*) filter (where ${captchaAttempts.completedAt} is null)::int`,
    })
    .from(captchaAttempts)
    .where(and(eq(captchaAttempts.orgId, input.orgId), eq(captchaAttempts.agentId, input.agentId)));
  if ((limits?.challenge ?? 0) >= policy.maxAttemptsPerChallenge) return "challenge_attempts";
  if (input.runId && (limits?.run ?? 0) >= policy.maxAttemptsPerRun) return "run_attempts";
  if ((limits?.active ?? 0) >= policy.concurrency) return "concurrency";
  return null;
}

export function captchaRefusalMessage(reason: CaptchaPolicyRefusal | "provider_unavailable"): string {
  const messages: Record<CaptchaPolicyRefusal | "provider_unavailable", string> = {
    disabled: "Automatic verification is disabled for this workspace. Use the browser handoff instead.",
    no_provider: "No verification provider is configured. Use the browser handoff instead.",
    provider_unavailable: "The configured verification provider is unavailable. Use the browser handoff instead.",
    domain: "This site is not approved for automatic verification. Use the browser handoff instead.",
    browser_scope: "This agent cannot use its browser for automatic verification.",
    disclosure:
      "The provider needs data this workspace has not approved. Review the verification policy or use the handoff.",
    challenge_attempts:
      "This challenge reached its automatic attempt limit. Use the browser handoff instead of retrying blindly.",
    run_attempts: "This run reached its automatic verification limit. Use the browser handoff instead.",
    concurrency: "Another automatic verification is already running for this agent.",
  };
  return messages[reason];
}

export interface ManagedCaptchaPolicy {
  defaultEnabled: boolean;
  allowanceNanoUsd: number;
  optOutOrgIds: string[];
  blockedDomains: string[];
  changedAt: Date | null;
}

export async function getManagedCaptchaPolicy(db: Database): Promise<ManagedCaptchaPolicy> {
  const [row] = await db.select().from(schema.managedCaptchaPolicy).where(eq(schema.managedCaptchaPolicy.id, 1));
  return {
    defaultEnabled: row?.defaultEnabled ?? true,
    allowanceNanoUsd: CAPTCHA_MONTHLY_ALLOWANCE_NANO_USD,
    optOutOrgIds: row?.optOutOrgIds ?? [],
    blockedDomains: row?.blockedDomains ?? [],
    changedAt: row?.changedAt ?? null,
  };
}

export async function setManagedCaptchaPolicy(
  db: Database,
  input: { defaultEnabled?: boolean; optOutOrgId?: string; optOut?: boolean; blockedDomains?: string[] },
): Promise<ManagedCaptchaPolicy & { newAttemptsStopped: boolean; cancellationRequested: boolean }> {
  const before = await getManagedCaptchaPolicy(db);
  const optOutOrgIds = input.optOutOrgId
    ? input.optOut
      ? [...new Set([...before.optOutOrgIds, input.optOutOrgId])]
      : before.optOutOrgIds.filter((id) => id !== input.optOutOrgId)
    : before.optOutOrgIds;
  const blockedDomains = input.blockedDomains ?? before.blockedDomains;
  const defaultEnabled = input.defaultEnabled ?? before.defaultEnabled;
  await db
    .insert(schema.managedCaptchaPolicy)
    .values({ id: 1, defaultEnabled, optOutOrgIds, blockedDomains, changedAt: new Date() })
    .onConflictDoUpdate({
      target: schema.managedCaptchaPolicy.id,
      set: { defaultEnabled, optOutOrgIds, blockedDomains, changedAt: new Date() },
    });
  setManagedCaptchaBlocklist(blockedDomains);
  const disabledOrgId = input.optOut === true ? input.optOutOrgId : undefined;
  const active = await db
    .select({ id: captchaAttempts.id, orgId: captchaAttempts.orgId })
    .from(captchaAttempts)
    .where(and(isNull(captchaAttempts.completedAt), sql`${captchaAttempts.state} not in ('submit_unknown')`));
  let cancellationRequested = false;
  for (const attempt of active) {
    if (disabledOrgId && attempt.orgId !== disabledOrgId) continue;
    if (!disabledOrgId && defaultEnabled && !input.blockedDomains) continue;
    await db
      .update(captchaAttempts)
      .set({ errorClass: "operator_disabled", updatedAt: new Date() })
      .where(eq(captchaAttempts.id, attempt.id));
    cancellationRequested = true;
  }
  return {
    defaultEnabled,
    allowanceNanoUsd: CAPTCHA_MONTHLY_ALLOWANCE_NANO_USD,
    optOutOrgIds,
    blockedDomains,
    changedAt: new Date(),
    newAttemptsStopped: !defaultEnabled || Boolean(disabledOrgId) || Boolean(input.blockedDomains),
    cancellationRequested,
  };
}

export async function captchaAllowance(db: Database, orgId: string, at = new Date()) {
  const [policy] = await db.select().from(captchaPolicies).where(eq(captchaPolicies.orgId, orgId));
  const cap = policy?.monthlyCapNanoUsd ?? CAPTCHA_MONTHLY_ALLOWANCE_NANO_USD;
  const [month] = await db
    .select()
    .from(captchaBudgetMonths)
    .where(and(eq(captchaBudgetMonths.orgId, orgId), eq(captchaBudgetMonths.periodStart, budgetPeriodOf(at))));
  return {
    capNanoUsd: cap,
    spentNanoUsd: month?.spentNanoUsd ?? 0,
    reservedNanoUsd: month?.reservedNanoUsd ?? 0,
    remainingNanoUsd: Math.max(0, cap - (month?.spentNanoUsd ?? 0) - (month?.reservedNanoUsd ?? 0)),
  };
}
