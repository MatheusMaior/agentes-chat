import {
  ANTIGRAVITY_PROTOCOL,
  BRAIN_PROTOCOL,
  type BrainEffort,
  CODEX_WINDOWS_PROTOCOL,
  CURSOR_PROTOCOL,
  DEVIN_PROTOCOL,
  GROK_PROTOCOL,
  GROK_WINDOWS_PROTOCOL,
  isBrainEffort,
  OPENCODE_ACP_PROTOCOL,
  OPENCODE_PROTOCOL,
  type PlanUsage,
} from "@agenteschat/adapters";
import { and, desc, type Executor, eq, gte, inArray, isNotNull, ne, schema, sql } from "@agenteschat/db";
import { AUTO_MODEL, isAutoModel } from "@agenteschat/providers";
import {
  autoPlanModel,
  claudeCodeModel,
  modelLimitOf,
  OWN_SIGN_IN,
  ownLimitsModel,
  PLAN_FORBIDDEN_TEXT,
  PLAN_INACTIVE_TEXT,
  planOf,
  speedFits,
} from "@agenteschat/providers/plans";
import { extraUsageLeft, planFull, planState, planWindows, windowStale } from "@agenteschat/ui/plan-state";
import type { Agent } from "../agents";
import { agentsReach, type CutOff } from "../agents-reach";
import { accountDisplayName, accountNameColumns } from "../ai-accounts/name";
import { replyRefusal } from "../ai-accounts/reply";
import { accountServes } from "../ai-accounts/serves";
import { fetchesCli } from "../cli-fetch";
import type { CodeSessionContext } from "../code-sessions";
import type { ModelGateway } from "../gateway";
import type { MachineStatus } from "../machine-hub";
import { lentOfflineText, maintenanceWords, pausedMessage } from "../machines";
import { missionTurnFor } from "../missions-engine";
import {
  isRightHand,
  type RightHandStandIn,
  rightHandPerson,
  rightHandPlanRefusal,
  rightHandStandIn,
  thinkingAgent,
} from "../right-hand";
import { type RoutineModel, withRoutineModel } from "../routine-brief";
import { inConversationRun } from "../run-scope";
import { runState } from "../run-state";
import { runnerUpdateWay } from "../runner-update";
import type { AgentRun } from "../runs";
import {
  accountUnavailable,
  brainSessionId,
  claudeCodeAvailability,
  cliMissingMessage,
  cliOutdated,
  toolOff,
} from "./claude-code";
import { BRAIN_NAMES, BRAIN_PLAN_NAMES, type BrainAccount, type BrainKind, type BrainSession } from "./types";

const KINDS: readonly BrainKind[] = [
  "model",
  "claude_code",
  "codex",
  "cursor",
  "opencode",
  "grok",
  "antigravity",
  "devin",
];
const kindOf = (v: unknown): BrainKind => (KINDS.includes(v as BrainKind) ? (v as BrainKind) : "model");

/** A mission's choice for a run in its thread (`missionTurnFor`). */
export interface MissionTurn {
  missionId: string;
  brain: BrainKind;
  model?: string;
  session?: BrainSession;
}

/**
 * Which brain thinks for this run (ADR 0032 §5), by priority: the mission's
 * brain when the run is its main session (`missionTurnFor`), else the
 * agent's stored brain (`agents.brain`, block 3a). Availability is checked
 * separately (`computerBrainUnavailable`); the engine waits or fails from there.
 */
export function brainFor(
  agent: Pick<Agent, "brain">,
  _run: Pick<AgentRun, "id">,
  mission?: Pick<MissionTurn, "brain"> | null,
): BrainKind {
  return mission?.brain ?? kindOf(agent.brain);
}

/**
 * The brain a run thinks with (ADR 0053 §10): its own (`agent_runs.brain`, stored when the engine resolves
 * it), else the agent's until its first turn. Shared code (steering,
 * the talker, "Continuar") reads this, never the agent's stored brain alone.
 */
export const runBrainOf = (run: { brain?: string | null }, agent?: { brain?: string | null } | null): BrainKind =>
  kindOf(run.brain ?? agent?.brain);

/**
 * A version as a CLI's `--version` gives it, out of its line (`2.1.308 (Claude Code)`, `codex-cli 0.164.0`,
 * `2026.10.22-27dcf5f`): the line itself is the computer's text, never stored whole.
 */
const CLI_VERSION_SQL = "[0-9]+(?:\\.[0-9]+)+(?:[-+][0-9A-Za-z.]+)?";

/**
 * Stores the brain a run thinks with now (`agent_runs.brain`), and for a computer brain on `machineId` its CLI and the
 * version that computer last reported (`agent_runs.cli`, `<cli> <version>`, null when it said none): the failures by
 * CLI version (`operatorCliRuns`).
 */
export async function recordRunBrain(db: Executor, runId: string, kind: BrainKind, machineId?: string) {
  const name = kind === "model" ? null : kind === "claude_code" ? "claude" : kind;
  const cli =
    name && machineId
      ? sql`(select ${name}::text || ' ' || substring(${schema.machines.executors} -> ${name}::text ->> 'version' from ${CLI_VERSION_SQL}::text)
          from ${schema.machines} where ${schema.machines.id} = ${machineId})`
      : null;
  await db.update(schema.agentRuns).set({ brain: kind, cli }).where(eq(schema.agentRuns.id, runId));
}

/**
 * Plan limits seen on this process (`limit` events), by machine, brain and account: a cache in front of the
 * stored usage (`storedPlanLimit`), which a deploy or another replica reads too. `until` null: the reset isn't known.
 */
const planLimits = new Map<string, { until: number | null; seen: number }>();
/** No account: the computer's own sign-in. Each account (ADR 0041) has its own plan, so its own limit. */
const limitKey = (machineId: string, kind: BrainKind, accountId?: string) =>
  `${machineId}:${kind}:${accountId ?? OWN_SIGN_IN}`;

/** How long a limit with no known reset holds after it was seen: then a turn asks the plan again. */
export const UNKNOWN_LIMIT_MS = 30 * 60_000;

/** A computer brain hit its plan limit (until `resetsAt`, or `UNKNOWN_LIMIT_MS` when unknown). */
export function notePlanLimit(
  machineId: string,
  kind: BrainKind,
  resetsAt?: string,
  now = Date.now(),
  accountId?: string,
) {
  const until = resetsAt ? Date.parse(resetsAt) : Number.NaN;
  planLimits.set(limitKey(machineId, kind, accountId), {
    until: Number.isFinite(until) && until > now ? until : null,
    seen: now,
  });
}

/** A turn on this plan went through: the limit seen here no longer holds. */
export function forgetPlanLimit(machineId: string, kind: BrainKind, accountId?: string) {
  planLimits.delete(limitKey(machineId, kind, accountId));
}

/** Tests: forget the plan limits seen. */
export function clearPlanLimits() {
  planLimits.clear();
}

/**
 * What of a stored reading may hold a run back before a turn asks the plan. A window read too long ago (`windowStale`)
 * may have reset early: it never does. Nor does a month while the plan's 5 hours and week were read with room and
 * nothing was refused: the plan may well take the turn, and a refusal holds then (`notePlanLimit`, `limited`).
 */
export function gatingUsage(usage: PlanUsage, now = Date.now()): PlanUsage {
  const short = planWindows(usage, now).filter((w) => w.kind === "five_hour" || w.kind === "seven_day");
  const room = usage.limited !== true && short.length > 0 && short.every((w) => !w.stale && w.used < 100);
  const windows = usage.windows.filter((w) => !windowStale(usage, w, now) && !(room && w.kind === "monthly"));
  return windows.length === usage.windows.length ? usage : { ...usage, windows };
}

/**
 * When the binding window of a stored reading resets (ms): the latest reset of its full windows, else (a refusal
 * known only from its words, no window full) the first window reset after the reading, while it is still ahead.
 * Later windows didn't refuse anything: once that first reset passed, a turn asks the plan again. Null: none known.
 * A window whose stored reset had already passed when the plan refused started again since, at a time nobody read:
 * its next reset, maybe the first of all, is unknown, so the plan's is too. Skipping it would pick a later window's
 * (a week away for a 5-hour window read before its last reset), and every run on the plan would wait for that one.
 */
export function bindingReset(usage: PlanUsage | null | undefined, now = Date.now()): number | null {
  if (!usage) return null;
  const read = gatingUsage(usage, now);
  const { until } = planState(read, now, false);
  if (until) return Date.parse(until);
  const at = Date.parse(read.at);
  const resets = read.windows.flatMap((w) => (w.resetsAt ? [Date.parse(w.resetsAt)] : []));
  if (resets.some((r) => r <= at)) return null;
  const first = Math.min(...resets.filter((r) => r > at));
  return first > now && Number.isFinite(first) ? first : null;
}

/**
 * Whether a turn at the plan's limit may go on into what the plan's owner pays at its maker (`extraUsageLeft`), for an
 * agent that may spend it (`paysExtraUsage`). Codex on a runner that doesn't read credits yet: with a window full only
 * a turn tells whether there are some, so one is tried, and its refusal holds (`notePlanLimit`).
 */
export const paidUsageOpen = (kind: BrainKind, usage: PlanUsage | null | undefined, now = Date.now()) =>
  Boolean(usage) &&
  usage?.limited !== true &&
  (extraUsageLeft(usage) || (creditsUnknown(kind, usage) && planState(usage as PlanUsage, now).state === "limited"));

/** A ChatGPT plan's reading from a runner that doesn't say its credits, on a sign-in whose owner turned them on. */
export const creditsUnknown = (kind: BrainKind, usage: PlanUsage | null | undefined) =>
  kind === "codex" && usage?.creditsOn === true && usage.credits === undefined;

/**
 * Whether a turn a person asks for now may be sent past a reading that says the plan is full: its maker may charge the
 * plan's owner for it, so only for an agent that may spend that (`mayPay`), or where the reading says there is nothing
 * to spend. Only a ChatGPT plan's says it: Claude's leaves extra usage out both when it is off and when it wasn't read,
 * and a window near its cap is still charged. OpenAI spends credits by itself, so with their switch off here (`creditsOn`)
 * no agent may spend them, its owner's included.
 */
export const mayAskPlanAgain = (kind: BrainKind, usage: PlanUsage | null | undefined, mayPay: boolean) =>
  kind === "codex" ? usage?.credits?.left === false || (mayPay && usage?.creditsOn === true) : mayPay;

/** A turn on this sign-in was refused for its limit, seen by this process, and that still holds. */
export function planRefusedHere(machineId: string, kind: BrainKind, accountId?: string, now = Date.now()) {
  return limitSeen(limitKey(machineId, kind, accountId), now) !== null;
}

/**
 * Whether a stored reading says the plan's own windows are at their limit now (`planState` of `gatingUsage`), and until
 * when (null: unknown).
 * A limit with no known reset holds for `UNKNOWN_LIMIT_MS` after its reading, and never past a window's reset.
 */
export function storedPlanLimit(
  usage: PlanUsage | null | undefined,
  now = Date.now(),
): { until: number | null } | null {
  if (!usage || planState(gatingUsage(usage, now), now, false).state !== "limited") return null;
  const until = bindingReset(usage, now);
  if (until !== null) return { until };
  const at = Date.parse(usage.at);
  const resetSince = usage.windows.some(
    (w) => w.resetsAt && Date.parse(w.resetsAt) > at && Date.parse(w.resetsAt) <= now,
  );
  return Number.isFinite(at) && now - at < UNKNOWN_LIMIT_MS && !resetSince ? { until: null } : null;
}

function limitSeen(key: string, now: number) {
  const seen = planLimits.get(key);
  return seen && (seen.until !== null ? seen.until > now : now - seen.seen < UNKNOWN_LIMIT_MS) ? seen : null;
}

/**
 * The plan limit of this sign-in now, from this process's cache or the stored reading. `goesOn`: past its full windows
 * into paid usage (`paidUsageOpen`), so only a refusal is a limit.
 */
function planLimitNow(key: string, usage: PlanUsage | null | undefined, now: number, goesOn: boolean) {
  const cached = limitSeen(key, now);
  const stored = storedPlanLimit(usage, now);
  if (!cached && (!stored || goesOn)) return null;
  return { until: cached?.until ?? stored?.until ?? null };
}

/**
 * Whether this sign-in's plan is at its limit now (an agent out of office, ADR 0084 §12), and until when (null:
 * unknown): this process's cache, else the stored reading.
 */
export function planLimitOf(
  machineId: string,
  kind: BrainKind,
  accountId: string | undefined,
  usage: PlanUsage | null | undefined,
  now = Date.now(),
  /** The agent may spend what the plan's owner pays (`paysExtraUsage`). */
  mayPay = false,
): { until: number | null } | null {
  const goesOn = mayPay && usage?.limited !== true && extraUsageLeft(usage);
  return planLimitNow(limitKey(machineId, kind, accountId), usage, now, goesOn);
}

/** The account's windows a refusal's words may name that come back on a fixed day for each model too (OpenCode Go's week and month). */
const MODEL_WINDOW_WORDS: readonly [RegExp, "seven_day" | "monthly"][] = [
  [/week/i, "seven_day"],
  [/month/i, "monthly"],
];

export type RefusalScope = { scope: "account" } | { scope: ModelScope; resetsAt?: string };

/**
 * Whose a plan's refusal is when it's one model's: its own limit, the region it needs, switched off for the key, or
 * no active subscription on the key's workspace (`inactive`, kept on the model it refused like the others).
 */
export type ModelScope = "model" | "region" | "off" | "inactive";

/**
 * A plan refused a model that needs its Global region for that, whatever the status it came with. Only those: the
 * models OpenCode sells in "limited regions" are closed by country, which that setting can't open.
 */
export const regionRefusal = (provider: string | null | undefined, model: string | null | undefined, message: string) =>
  ownLimitsModel(provider, model)?.needs === "globalRegion" && /region/i.test(message);

/**
 * A plan whose models are each switched on or off refused this one for the key (a 403 that names no region, which a
 * setting may not open): the model is off in its workspace, or the account. Never the key itself.
 */
export const offRefusal = (provider: string | null | undefined, model: string | null | undefined, message: string) =>
  ownLimitsModel(provider, model) !== null &&
  (PLAN_FORBIDDEN_TEXT.test(message) || PLAN_INACTIVE_TEXT.test(message)) &&
  !/region/i.test(message);

/**
 * Whose limit a plan's refusal (`message`, the CLI's words) is. On a plan whose models have limits of their own, the
 * model's, unless a window of the account is full (`usage`, the last reading): the region the model needs when its words
 * say region, else its own limit, back when the account's window its words name resets (a 5-hour one is the model's own
 * and its reset isn't known). Any other plan: the account's.
 */
export function refusalScope(
  provider: string | null | undefined,
  model: string | null | undefined,
  message: string,
  usage: PlanUsage | null | undefined,
  now = Date.now(),
): RefusalScope {
  const m = ownLimitsModel(provider, model);
  if (!m) return { scope: "account" };
  if (regionRefusal(provider, model, message)) return { scope: "region" };
  if (offRefusal(provider, model, message)) return { scope: PLAN_INACTIVE_TEXT.test(message) ? "inactive" : "off" };
  if (usage && planFull(usage, now)) return { scope: "account" };
  const kind = MODEL_WINDOW_WORDS.find(([words]) => words.test(message))?.[1];
  const at = kind ? usage?.windows.find((w) => w.kind === kind)?.resetsAt : undefined;
  return { scope: "model", ...(at && Date.parse(at) > now ? { resetsAt: at } : {}) };
}

/** An account's models still at their own limit (`modelLimitOf`), for a reading that replaces the last one. */
export function liveModelLimits(usage: PlanUsage | null | undefined, now = Date.now()) {
  const kept = Object.entries(usage?.models ?? {}).filter(([model]) => modelLimitOf(usage?.models, model, now));
  return kept.length ? Object.fromEntries(kept) : undefined;
}

/** Keeps a model's own limit on its account (`PlanUsage.models`); a reading with none yet starts empty. */
export async function noteModelLimit(
  db: Executor,
  orgId: string,
  accountId: string,
  model: string,
  limit: { until?: string; region?: true; off?: true; inactive?: true },
  now = Date.now(),
) {
  const { machineAccounts } = schema;
  const at = new Date(now).toISOString();
  const entry = JSON.stringify({ [model]: { at, ...limit } });
  const empty = JSON.stringify({ windows: [], source: "turn", at });
  await db
    .update(machineAccounts)
    .set({
      usage: sql`jsonb_set(coalesce(${machineAccounts.usage}, ${empty}::jsonb), '{models}',
        coalesce(${machineAccounts.usage}->'models', '{}'::jsonb) || ${entry}::jsonb)`,
    })
    .where(and(eq(machineAccounts.orgId, orgId), eq(machineAccounts.id, accountId)));
}

/** A turn on the model went through with the account's key: "Automático" stands in with it (`autoPlanModel`). */
export async function noteAnswered(db: Executor, orgId: string, accountId: string, model: string) {
  const { machineAccounts } = schema;
  const empty = JSON.stringify({ windows: [], source: "turn", at: new Date().toISOString() });
  await db
    .update(machineAccounts)
    .set({
      usage: sql`jsonb_set(coalesce(${machineAccounts.usage}, ${empty}::jsonb), '{answered}', to_jsonb(${model}::text))`,
    })
    .where(
      and(
        eq(machineAccounts.orgId, orgId),
        eq(machineAccounts.id, accountId),
        sql`${machineAccounts.usage}->>'answered' is distinct from ${model}`,
      ),
    );
}

/** A turn on the model went through: its own limit no longer holds. True when there was one. */
export async function forgetModelLimit(db: Executor, orgId: string, accountId: string, model: string) {
  const { machineAccounts } = schema;
  const gone = await db
    .update(machineAccounts)
    .set({ usage: sql`${machineAccounts.usage} #- ${`{models,${model}}`}::text[]` })
    .where(
      and(
        eq(machineAccounts.orgId, orgId),
        eq(machineAccounts.id, accountId),
        sql`${machineAccounts.usage}->'models' ? ${model}`,
      ),
    )
    .returning({ id: machineAccounts.id });
  return gone.length > 0;
}

/**
 * A plan's refusal (`plan_limit`): whose limit it is (`refusalScope`), kept where the next turns look: the account's in
 * this process's cache, a model's own on its account.
 */
export async function notePlanRefusal(
  db: Executor,
  orgId: string,
  machineId: string,
  plan: Pick<BrainPlan, "kind" | "model" | "account">,
  error: { message: string; resetsAt?: string },
): Promise<Pick<BrainUnavailability, "scope" | "resetsAt">> {
  const account = plan.account;
  const ownModel = ownLimitsModel(account?.provider, plan.model);
  if (!account || !ownModel) return error.resetsAt ? { resetsAt: error.resetsAt } : {};
  const stored = await storedPlanUsage(db, orgId, machineId, plan.kind, account.id).catch(() => null);
  const found = refusalScope(account.provider, plan.model, error.message, stored);
  const resetsAt = error.resetsAt ?? (found.scope === "account" ? undefined : found.resetsAt);
  if (found.scope === "account") {
    notePlanLimit(machineId, plan.kind, resetsAt, Date.now(), account.id);
    return resetsAt ? { resetsAt } : {};
  }
  // The region a model needs, the model switched off for the key, or no subscription: nothing resets them.
  const fixed = found.scope === "region" || found.scope === "off" || found.scope === "inactive";
  await noteModelLimit(
    db,
    orgId,
    account.id,
    ownModel.id,
    found.scope === "region"
      ? { region: true }
      : found.scope === "off"
        ? { off: true }
        : found.scope === "inactive"
          ? { inactive: true }
          : resetsAt
            ? { until: resetsAt }
            : {},
  ).catch(() => {});
  return { scope: found.scope, ...(!fixed && resetsAt ? { resetsAt } : {}) };
}

/**
 * What the runner last said about the plan this run would think with: the account's usage, or the computer's own
 * sign-in's (`executors.ownUsage`). Read from the database, so every replica sees the same limit.
 */
export async function storedPlanUsage(
  db: Executor,
  orgId: string,
  machineId: string,
  kind: BrainKind,
  accountId?: string,
): Promise<PlanUsage | null> {
  if (kind === "model") return null;
  const { machineAccounts, machines } = schema;
  if (accountId) {
    const [row] = await db
      .select({ usage: machineAccounts.usage })
      .from(machineAccounts)
      .where(and(eq(machineAccounts.orgId, orgId), eq(machineAccounts.id, accountId)));
    return (row?.usage as PlanUsage | null | undefined) ?? null;
  }
  const [row] = await db
    .select({ executors: machines.executors })
    .from(machines)
    .where(and(eq(machines.orgId, orgId), eq(machines.id, machineId)));
  return (row?.executors.ownUsage?.[kind] as PlanUsage | undefined) ?? null;
}

export interface BrainUnavailability {
  code: string;
  message: string;
  resetsAt?: string;
  /** A `plan_limit` that is one model's (`refusalScope`), not the account's. */
  scope?: ModelScope;
  /**
   * `lent_offline`, `lent_stalled` (ADR 0237, amendment 2026-11-27 c): the computer whose internet its agents use
   * only, offline or passing nothing on. The run waits for that one, not for its own computer.
   */
  lent?: { machineId: string; name: string };
  /** `lent_*`, `no_internet`: the cut-off as `agentsReach` says it, which the wait, its line and the apps read. */
  reach?: CutOff;
}

/**
 * Why a computer brain can't take the turn now (null: it can): no computer, the computer's own sign-in on a
 * computer nobody connected, someone else's plan, offline, paused by its owner, commands off, a runner older
 * than protocol 8, the CLI missing or not logged in (`hello.executors`), or over the plan limit.
 */
export function computerBrainUnavailable(
  kind: BrainKind,
  machineId: string | null,
  status: MachineStatus | null,
  now = Date.now(),
  /** The agent's account (ADR 0041): it decides the sign-in instead of the computer's own. */
  account?: BrainAccount,
  /** The plan it would think with is the agent's owner's (`planIsOwners`). */
  ownersPlan = true,
  /** What the runner last said about that plan (`storedPlanUsage`). */
  usage?: PlanUsage | null,
  /** The model the turn would run (`BrainPlan.model`): on a plan whose models have their own limits, its own counts. */
  model?: string,
  /** The turn may spend what the plan's owner pays past its windows (`paysExtraUsage`). */
  mayPay = false,
  /** A person asked it to try again now (`resumePlanWaits`): the plan itself says whether it still has no room. */
  askedNow = false,
): BrainUnavailability | null {
  if (kind === "model") return null;
  const name = BRAIN_NAMES[kind];
  if (!machineId) return { code: "no_computer", message: `The agent has no computer for ${name}.` };
  // OpenCode's free tier on a computer nobody connected (ADR 0132): no sign-in, nobody's plan, any agent's.
  const freeTier = kind === "opencode" && !account && status?.pairedByUserId === null;
  // The computer's own sign-in thinks only for agents of whoever connected the computer (ADR 0059 §3): on one
  // nobody connected, no person signs in at its terminal, so for its agents it isn't signed in.
  if (!account && status?.pairedByUserId === null && !freeTier) {
    const plan = BRAIN_PLAN_NAMES[kind];
    return {
      code: "not_logged_in",
      message: `${name} isn't signed in on ${status.name}. Connect a ${plan} account on the agent's page.`,
    };
  }
  if (!ownersPlan && !freeTier) {
    return {
      code: "plan_not_owner",
      message: `${name}${status ? ` on ${status.name}` : ""} would think with a plan that isn't the agent's owner's.`,
    };
  }
  const goesOn = mayPay && paidUsageOpen(kind, usage, now);
  const limited =
    askedNow && mayAskPlanAgain(kind, usage, mayPay)
      ? null
      : planLimitNow(limitKey(machineId, kind, account?.id), usage, now, goesOn);
  if (limited) {
    return {
      code: "plan_limit",
      message: account
        ? `The ${name} account "${account.label}"${status ? ` on ${status.name}` : ""} reached its plan limit.`
        : `${name}${status ? ` on ${status.name}` : ""} reached its plan limit.`,
      ...(limited.until !== null ? { resetsAt: new Date(limited.until).toISOString() } : {}),
    };
  }
  const own = ownLimitsModel(account?.provider, model);
  const modelLimit = own ? modelLimitOf(usage?.models, own.id, now) : null;
  if (own && modelLimit) {
    return {
      code: "plan_limit",
      scope: modelLimit.region ? "region" : modelLimit.inactive ? "inactive" : modelLimit.off ? "off" : "model",
      message: modelLimit.region
        ? `${own.label} needs the Global region on in OpenCode (Settings › Privacy).`
        : modelLimit.inactive
          ? `OpenCode Go isn't active on the OpenCode account of the key "${account?.label ?? ""}".`
          : modelLimit.off
            ? `OpenCode refused ${own.label} with this key: the model or the account is turned off there.`
            : `${own.label} reached its own limit on the ${name} account "${account?.label ?? ""}".`,
      ...(modelLimit.until !== null ? { resetsAt: new Date(modelLimit.until).toISOString() } : {}),
    };
  }
  // Paused by its owner (ADR 0036 §6): like offline, until the pause ends (a known end: try again then).
  const pausedUntil = status?.online && status.paused?.until ? { resetsAt: status.paused.until } : {};
  if (kind === "claude_code") {
    const e = claudeCodeAvailability(status, account);
    if (e?.type !== "error") return null;
    return { code: e.code, message: e.message, ...(e.code === "machine_paused" ? pausedUntil : {}) };
  }
  if (!status?.online) {
    const away = status?.maintenance?.away ? status.maintenance : null;
    return {
      code: "machine_offline",
      message:
        away && status
          ? maintenanceWords(status.name, away)
          : `${name}${status ? ` on ${status.name}` : ""} is offline.`,
    };
  }
  if (status.paused) {
    return {
      code: "machine_paused",
      message: pausedMessage(status.name, status.paused.until, status.paused.timezone),
      ...pausedUntil,
    };
  }
  if (kind === "cursor" || kind === "opencode" || kind === "grok" || kind === "antigravity" || kind === "devin") {
    const off = toolOff(status, kind);
    if (off) return off;
    if (
      status.protocol <
      {
        cursor: CURSOR_PROTOCOL,
        opencode: OPENCODE_PROTOCOL,
        grok: GROK_PROTOCOL,
        antigravity: ANTIGRAVITY_PROTOCOL,
        devin: DEVIN_PROTOCOL,
      }[kind]
    ) {
      return {
        code: "runner_outdated",
        message: `The agentes.chat program on ${status.name} is too old for ${name} agents. ${runnerUpdateWay(status)}`,
      };
    }
    // On Windows a runner before `OPENCODE_ACP_PROTOCOL` refuses every OpenCode turn, one before
    // `GROK_WINDOWS_PROTOCOL` every Grok turn.
    const windowsProtocol = kind === "opencode" ? OPENCODE_ACP_PROTOCOL : kind === "grok" ? GROK_WINDOWS_PROTOCOL : 0;
    if (status.os === "windows" && status.protocol < windowsProtocol) {
      return {
        code: "runner_outdated",
        message: `The agentes.chat program on ${status.name} is too old for ${name} agents on Windows. ${runnerUpdateWay(status)}`,
      };
    }
    if (status.executors?.detectedAt && !status.executors[kind] && !fetchesCli(status, kind)) {
      return { code: `${kind}_missing`, message: cliMissingMessage(`${name}'s CLI`, status, kind) };
    }
    const old = cliOutdated(status, kind, name);
    if (old) return old;
    return accountUnavailable(status, account, kind);
  }
  const off = toolOff(status, "codex");
  if (off) return off;
  // On Windows a runner before `CODEX_WINDOWS_PROTOCOL` refuses every Codex turn.
  const windows = status.os === "windows";
  if (status.protocol < BRAIN_PROTOCOL || (windows && status.protocol < CODEX_WINDOWS_PROTOCOL)) {
    return {
      code: "runner_outdated",
      message: `The agentes.chat program on ${status.name} is too old for Codex agents${windows ? " on Windows" : ""}. ${runnerUpdateWay(status)}`,
    };
  }
  const codex = status.executors?.codex;
  if (status.executors?.detectedAt && !codex && !fetchesCli(status, "codex")) {
    return { code: "codex_missing", message: cliMissingMessage("Codex", status, "codex") };
  }
  const old = cliOutdated(status, "codex", "Codex");
  if (old) return old;
  return accountUnavailable(status, account, "codex");
}

/**
 * Brain errors that mean "not now on this computer": the message waits. `busy`: the
 * computer had no room for the turn, and the run looks again on a timer (`COMPUTER_BUSY_RETRY_MS`).
 */
export const UNAVAILABLE_CODES: ReadonlySet<string> = new Set([
  "busy",
  "no_session",
  "no_computer",
  "machine_offline",
  "machine_paused",
  "exec_disabled",
  "tool_off",
  "runner_outdated",
  "cli_missing",
  "not_logged_in",
  "codex_missing",
  // Only runners from before Codex counted at any version still refuse with it.
  "codex_too_old",
  "cursor_missing",
  "opencode_missing",
  "grok_missing",
  "antigravity_missing",
  "devin_missing",
  // Its CLI at a version agentes.chat holds back (`cliOutdated`): the run waits for it to be updated there.
  "cli_outdated",
  "plan_limit",
  "plan_not_owner",
  "plan_not_shared",
  "plan_unattended",
  "tools_not_locked",
  "lent_offline",
  "lent_stalled",
  // Its computer can't reach the internet (`agentsReach` `ours` / `own`): it waits for it, never a provider outage.
  "no_internet",
]);

/** Waits for the internet (`agentsReach`): said as no internet, never as the AI or the computer failing. */
export const NO_INTERNET_CODES: ReadonlySet<string> = new Set(["lent_offline", "lent_stalled", "no_internet"]);

/**
 * Unavailable codes that mean the computer brain has nothing to think with (no computer, its command-line
 * tool missing or signed out), not "later": it may never be fixed, so a wait for it might never end.
 */
export const NO_AI_CODES: ReadonlySet<string> = new Set([
  "no_computer",
  "cli_missing",
  "not_logged_in",
  "account_on_hold",
  "codex_missing",
  "cursor_missing",
  "opencode_missing",
  "grok_missing",
  "antigravity_missing",
  "devin_missing",
]);

/**
 * What a run waits on while its computer is there and only its AI can't run: no reconnect ends it, so a turn through on
 * the same sign-in there, or that sign-in made again, does (`resumeRunsWaitingForMachine`'s `ai`).
 */
export const AI_WAIT_CODES: ReadonlySet<string> = new Set([
  ...NO_AI_CODES,
  "codex_too_old",
  "cli_outdated",
  "plan_not_owner",
  "tools_not_locked",
]);

/** What an agent reads (the run's step, the line's English body) when its computer has no internet. */
export function reachText(cut: CutOff): string {
  if (cut.cause === "lent_offline" || cut.cause === "lent_stalled")
    return lentOfflineText(cut.computer, cut.cause === "lent_stalled");
  return cut.cause === "ours"
    ? "No internet: this computer's connection dropped and is reconnecting by itself."
    : `No internet: ${cut.computer} has no internet, so its AI can't be reached.`;
}

/**
 * Why `machineId`'s agents can't reach the internet (`agentsReach`) as a computer brain's refusal: `lent_offline` /
 * `lent_stalled` while the computer its agents use only the internet of carries nothing, `no_internet` while our side
 * is reconnecting the workspace's computer (`ours`) or a turn's CLI failed on a local network error (`failure`).
 * Null: it reaches the internet.
 */
export async function reachUnavailable(
  deps: Parameters<typeof agentsReach>[0],
  orgId: string,
  machineId: string,
  failure?: Parameters<typeof agentsReach>[3],
  kind?: string,
): Promise<BrainUnavailability | null> {
  const reach = await agentsReach(deps, orgId, machineId, failure, { preflight: !failure, kind }).catch(() => null);
  if (!reach || reach.ok) return null;
  const lent = reach.cause === "lent_offline" || reach.cause === "lent_stalled";
  return {
    code: lent ? reach.cause : "no_internet",
    message: reachText(reach),
    ...(lent ? { lent: { machineId: reach.machineId, name: reach.computer } } : {}),
    reach,
  };
}

/**
 * Before a turn, only a cut nothing on the computer itself would change holds it: a lent one, or ours. A stall
 * (`lent_stalled`) and ours hold it only while the borrowing computer is awake: asleep, the turn wakes it and tries (only
 * its own connections try the lender again), and a waking computer's quiet grace never reads as reconnecting. Its CLI
 * failing then waits all the same (`reachCutOff` in the executor).
 */
const reachNow = (cut: BrainUnavailability | null, status: Pick<MachineStatus, "online" | "standby">) =>
  cut && cut.code !== "lent_offline" && (!status.online || status.standby) ? null : cut;

/** What the engine runs a turn with. */
export interface BrainPlan {
  kind: BrainKind;
  /** The brain's model (`opus`, `sonnet`, a Codex model); undefined = the brain's default (model brain: the agent's). */
  model?: string;
  session?: BrainSession;
  missionId?: string;
  /** Set when the computer brain can't take the turn now. */
  unavailable?: BrainUnavailability;
  /** The agent's account for this brain on this computer (ADR 0041); absent: the computer's own sign-in. */
  account?: BrainAccount;
  /** How hard the computer brain thinks; absent: the CLI's default. */
  effort?: BrainEffort;
  /** What the runner last said about the plan it thinks with (`storedPlanUsage`). */
  usage?: PlanUsage;
  /** A mission's main session goes on although the agent's `promptKey` changed since its last run there. */
  settingsChanged?: boolean;
  /** The right hand's own plan can't think now: this thinks for it (`rightHandStandIn`), and its reply says so. */
  standIn?: RightHandStandIn;
}

/** What a Claude Code brain's model is when nobody chose one (Codex: its own default). */
const DEFAULT_MODELS: Partial<Record<BrainKind, string>> = { claude_code: "sonnet" };

/**
 * The model a computer brain thinks with: the mission's choice, else the
 * agent's own model when the agent thinks with this same brain (an Opus
 * chosen for Claude Code means nothing to Codex), else the brain's default.
 */
export function brainModelFor(
  kind: BrainKind,
  agent: Pick<Agent, "brain" | "brainModel">,
  mission?: Pick<MissionTurn, "model"> | null,
): string | undefined {
  if (kind === "model") return undefined;
  const agentModel = kindOf(agent.brain) === kind ? (agent.brainModel ?? undefined) : undefined;
  return mission?.model ?? agentModel ?? DEFAULT_MODELS[kind];
}

/**
 * The agent's account and effort apply to its own brain on its own computer:
 * not to a mission that thinks with another brain, nor on the mission's
 * computer when it is another one. A removed account is no account.
 */
export async function brainAccountFor(
  db: Executor,
  agent: Pick<Agent, "orgId" | "brain" | "brainAccountId" | "machineId">,
  kind: BrainKind,
  machineId: string | null,
): Promise<BrainAccount | undefined> {
  if (!agent.brainAccountId || !machineId || machineId !== agent.machineId || kindOf(agent.brain) !== kind) {
    return undefined;
  }
  const { machineAccounts } = schema;
  const [row] = await db
    .select({
      id: machineAccounts.id,
      status: machineAccounts.status,
      hold: machineAccounts.providerHold,
      ...accountNameColumns,
    })
    .from(machineAccounts)
    .where(
      and(
        eq(machineAccounts.orgId, agent.orgId),
        eq(machineAccounts.id, agent.brainAccountId),
        eq(machineAccounts.machineId, machineId),
      ),
    );
  if (!row || row.kind !== kind) return undefined;
  // A sign-in still in progress or an account being removed can't think: as good as signed out.
  return {
    id: row.id,
    label: accountDisplayName(row),
    status: row.status === "active" ? "active" : "signed_out",
    ...(row.provider ? { provider: row.provider } : {}),
    ...(row.hold ? { hold: row.hold.appealUrl ? { appealUrl: row.hold.appealUrl } : {} } : {}),
  };
}

/**
 * Whether the plan may think for this agent (ADR 0059 §3): an account that serves its owner (`accountServesSql`). With
 * no one person as its owner, an account that serves someone holding its owner role, or one everyone uses. The
 * computer's own sign-in thinks only for agents of the person who connected it (or who holds the agent's owner role).
 */
export async function planIsOwners(
  db: Executor,
  agent: Pick<Agent, "orgId" | "ownerUserId"> &
    Partial<Pick<Agent, "ownerRoleId" | "brainAccountId" | "brainAccountLentBy">>,
  machineId: string,
  account: Pick<BrainAccount, "id"> | undefined,
): Promise<boolean> {
  const people = agent.ownerUserId
    ? [agent.ownerUserId]
    : await (await import("../audience")).agentOwnerIds(db, agent.orgId, {
        ownerUserId: null,
        ownerRoleId: agent.ownerRoleId ?? null,
      });
  if (account) {
    for (const person of agent.ownerUserId ? people : [...people, null])
      if (await accountServes(db, agent.orgId, account.id, person)) return true;
    return false;
  }
  if (people.length === 0) return false;
  const { machines, organizationMembers: members } = schema;
  const rows = await db
    .select({ id: machines.id })
    .from(machines)
    .innerJoin(members, and(eq(members.orgId, machines.orgId), eq(members.userId, machines.pairedByUserId)))
    .where(and(eq(machines.orgId, agent.orgId), eq(machines.id, machineId), inArray(machines.pairedByUserId, people)));
  return rows.length > 0;
}

/**
 * The agent's effort when it thinks with its own brain (a mission's other brain: the CLI's default). On an API key it
 * holds for a fixed model; "Automático" picks its own (`autoApplied`), and a brain other than the agent's own sends none.
 */
export function brainEffortFor(agent: Pick<Agent, "brain" | "brainEffort">, kind: BrainKind): BrainEffort | undefined {
  if (kindOf(agent.brain) !== kind) return undefined;
  return isBrainEffort(agent.brainEffort) ? agent.brainEffort : undefined;
}

/**
 * Fast mode for this turn (ADR 0149): an agent set to it, thinking with its own brain on a sign-in and model that
 * support it, answering in a conversation. A routine, long work, an issue or a mission spends the plan with nobody
 * waiting (`unattended`), so they stay at standard speed, and the right hand has no such setting.
 */
export function brainSpeedFor(
  agent: Pick<Agent, "brain" | "brainSpeed"> & { builtin?: string | null },
  plan: Pick<BrainPlan, "kind" | "model" | "account" | "missionId">,
  run: Pick<AgentRun, "background" | "workId">,
  unattended: boolean,
): "fast" | undefined {
  if (agent.brainSpeed !== "fast" || isRightHand(agent) || kindOf(agent.brain) !== plan.kind) return undefined;
  if (unattended || run.background || run.workId || plan.missionId) return undefined;
  return speedFits({ kind: plan.kind, provider: plan.account?.provider, model: plan.model }) ? "fast" : undefined;
}

/** A conversation's session is picked up again only this soon after its last turn (its prompt cache is gone after). */
export const SESSION_IDLE_MS = 60 * 60_000;
/**
 * …and only while it holds less than this as its last turn ended (what that turn's last model call read, cache
 * included): past it every turn re-reads a huge history, so a fresh session starts with the recent messages instead.
 */
export const SESSION_MAX_INPUT_TOKENS = 150_000;

/** Whether a session already ran on the machine (plan usage recorded for one of its runs): resume it. A hint: the runner checks its own disk. */
async function sessionUsed(db: Executor, run: AgentRun, kind: BrainKind, sessionId: string) {
  const { agentRuns, usageRecords } = schema;
  const [row] = await db
    .select({ id: usageRecords.id })
    .from(usageRecords)
    .innerJoin(agentRuns, eq(agentRuns.id, usageRecords.runId))
    .where(
      and(
        eq(usageRecords.orgId, run.orgId),
        eq(usageRecords.agentId, run.agentId),
        eq(usageRecords.provider, kind),
        // Its workspace too: the index of sessions starts with it, and without it every usage row of the agent is read.
        eq(agentRuns.orgId, run.orgId),
        eq(agentRuns.brainSessionId, sessionId),
      ),
    )
    .limit(1);
  return Boolean(row);
}

/**
 * The computer brain's session for a run (stored on the run, so a pause
 * resumes the same one): the conversation's previous session while it is
 * recent and small, else a fresh one. A routine or background run always starts fresh
 * (each firing is its own task; resuming made one routine re-read 700k tokens), and its
 * session is never carried to a conversation run.
 */
async function sessionFor(
  db: Executor,
  agent: Agent,
  run: AgentRun,
  kind: BrainKind,
  conversation: string,
  machineId: string,
  accountId: string | null,
  options: { fresh?: boolean; promptKey?: string; promptParts?: Record<string, string>; peek?: boolean },
  now: Date,
): Promise<{
  id: string;
  resume: boolean;
  partsRead?: string | null;
  refreshRead?: string[];
  notPickedUp?: string[];
}> {
  if (run.brainSessionId) {
    return { id: run.brainSessionId, resume: await sessionUsed(db, run, kind, run.brainSessionId) };
  }
  let id: string | null = null;
  let partsRead: string | null = null;
  let refreshRead: string[] = [];
  let notPickedUp: string[] | undefined;
  if (!options.fresh && !run.background) {
    const { agentRuns, agentRunSteps, usageRecords, messages } = schema;
    const threadId = conversation === run.channelId ? null : conversation;
    const [last] = await db
      .select({
        id: agentRuns.id,
        sessionId: agentRuns.brainSessionId,
        at: sql<Date>`coalesce(${agentRuns.finishedAt}, ${agentRuns.updatedAt})`.mapWith(
          (v: string | Date) => new Date(v),
        ),
        // The session's size as the run's last turn ended. A usage row sums a whole turn over all of its calls, so
        // it reads several times the context: the turn's step says what its last call read (`lastContext`), else
        // (an older runner) its biggest call, else its input over its calls. Only a run with no such step reads
        // its usage rows, cache included (`input_tokens` is only the uncached part, `recordPlanUsage`). Qualified
        // by hand: inside a subquery a bare "id" would be the subquery's own.
        input: sql<number>`coalesce(
          (select coalesce((s.data->>'lastContext')::numeric, (s.data->>'maxContext')::numeric,
              (s.data->>'inputTokens')::numeric / nullif((s.data->>'calls')::numeric, 0))
            from ${agentRunSteps} s where s.run_id = "agent_runs"."id" and s.kind = 'model_call'
            order by s.seq desc limit 1),
          (select max(u.input_tokens + u.cache_read_tokens + u.cache_write_tokens)
            from ${usageRecords} u where u.run_id = "agent_runs"."id" and u.provider = ${kind}), 0)`.mapWith(Number),
        promptKey: sql<string | null>`${runState}->>'promptKey'`,
        // Not in `state`: read on this one row only.
        partsRead: sql<string | null>`${agentRuns.transcript}->>'sessionParts'`,
        promptParts: sql<Record<string, string> | null>`${agentRuns.transcript}->'promptParts'`,
        refreshRead: sql<
          string[]
        >`jsonb_path_query_array(${agentRuns.transcript}->'system', '$[*] ? (@.refresh == true).text')::text`.mapWith(
          (v: string | null) => (v ? (JSON.parse(v) as string[]) : []),
        ),
      })
      .from(agentRuns)
      .where(
        and(
          eq(agentRuns.orgId, run.orgId),
          eq(agentRuns.agentId, run.agentId),
          eq(agentRuns.channelId, run.channelId),
          inConversationRun(sql`${agentRuns}`, threadId),
          isNotNull(agentRuns.brainSessionId),
          ne(agentRuns.id, run.id),
          // Only a session used within the hour is picked up (`recent` below), so nothing older than the oldest run of
          // this conversation that ended within it can matter: a long conversation's thousands of runs aren't checked.
          sql`"agent_runs"."created_at" >= (select min(r0.created_at) from ${agentRuns} r0
            where r0.org_id = ${run.orgId}::uuid and r0.agent_id = ${run.agentId}::uuid
              and r0.channel_id = ${run.channelId}::uuid
              and r0.finished_at > ${new Date(now.getTime() - SESSION_IDLE_MS).toISOString()}::timestamptz)`,
          // Never a session a run still going on uses (a paused long job picks up there, ADR 0118), nor background
          // work's (ADR 0121: its process may be mid-turn): whichever row carries it, an earlier finished one included.
          sql`not exists (select 1 from ${agentRuns} r3
            where r3.org_id = "agent_runs"."org_id" and r3.brain_session_id = "agent_runs"."brain_session_id"
              and r3.id <> ${run.id}
              and (r3.work_id is not null or r3.status in ('queued', 'running', 'waiting_input', 'waiting_approval')))`,
          // Never one that thought on another computer (spill-over): its files are on that computer's disk.
          sql`not exists (select 1 from ${usageRecords} u4 where u4.org_id = "agent_runs"."org_id"
            and u4.run_id = "agent_runs"."id" and u4.provider = ${kind} and u4.machine_id is not null
            and u4.machine_id <> ${machineId}::uuid)`,
          // Nor one another account thought in (a run that went on with the next account, ADR 0041 §6): that account's
          // folder holds it, so this one would start over while being told only what's new. By every run that shared
          // it: one that ended before its turn there has no usage of its own to say whose it is.
          sql`not exists (select 1 from ${agentRuns} r5 join ${usageRecords} u5 on u5.run_id = r5.id
            where r5.org_id = "agent_runs"."org_id" and r5.brain_session_id = "agent_runs"."brain_session_id"
            and u5.org_id = r5.org_id and u5.provider = ${kind} and u5.brain_account_id is not null
            and u5.brain_account_id is distinct from ${accountId}::uuid)`,
          // A session may already contain another conversation (e.g. a turn moved to a hand-off thread) or a
          // routine told to answer NO_REPLY. Check every run that shared it, even when the latest one fits.
          sql`not exists (select 1 from ${agentRuns} r2
            where r2.org_id = "agent_runs"."org_id" and r2.agent_id = "agent_runs"."agent_id"
              and r2.brain_session_id = "agent_runs"."brain_session_id"
              and (r2.channel_id <> "agent_runs"."channel_id" or not ${inConversationRun(sql`r2`, threadId)}
                or r2.background or exists (select 1 from ${messages} m
                where m.org_id = r2.org_id and m.id = r2.trigger_message_id and m.meta->'routine' is not null)))`,
        ),
      )
      .orderBy(desc(agentRuns.createdAt))
      .limit(1);
    const recent = last?.sessionId && now.getTime() - last.at.getTime() < SESSION_IDLE_MS;
    // A live session keeps the system prompt it started with: after an edit to the instructions (or anything
    // else `promptKey` covers) a new one starts, with the conversation so far in its first prompt.
    const samePrompt = options.promptKey === undefined || last?.promptKey === options.promptKey;
    if (recent && last.input < SESSION_MAX_INPUT_TOKENS && samePrompt) {
      id = last.sessionId;
      partsRead = last.partsRead;
      refreshRead = last.refreshRead;
    } else if (recent) {
      const was = last.promptParts ?? {};
      const parts = Object.entries(options.promptParts ?? {}).flatMap(([k, v]) => (was[k] === v ? [] : [k]));
      notPickedUp = [
        ...(last.input >= SESSION_MAX_INPUT_TOKENS ? ["size"] : []),
        ...(samePrompt ? [] : parts.length > 0 && last.promptParts ? parts : ["prompt"]),
      ];
    }
  }
  const sessionId = id ?? brainSessionId(agent.id, `${conversation}:${run.id}`, kind);
  if (!options.peek)
    await db.update(schema.agentRuns).set({ brainSessionId: sessionId }).where(eq(schema.agentRuns.id, run.id));
  return id
    ? { id: sessionId, resume: await sessionUsed(db, run, kind, sessionId), partsRead, refreshRead }
    : { id: sessionId, resume: false, ...(notPickedUp ? { notPickedUp } : {}) };
}

/**
 * The session a run moved to another sign-in (`nextAccountPlan`; `accountId` null: the computer's own) goes on in
 * there: the one a run of that sign-in would pick up here (`sessionFor`), whatever session this run had before. Null
 * unless its usage says that sign-in thought in it on that computer, as another one's folder doesn't hold it, and
 * nothing in the conversation was thought elsewhere since: a resumed session is told only what people said after the
 * agent's last reply, so it would never read that exchange.
 */
export async function movedSession(
  db: Executor,
  agent: Agent,
  run: AgentRun,
  kind: BrainKind,
  conversation: string,
  machineId: string,
  accountId: string | null,
  options: { fresh?: boolean; promptKey?: string } = {},
): Promise<Pick<BrainSession, "id" | "resume" | "partsRead" | "refreshRead"> | null> {
  const now = new Date();
  const own = { ...run, brainSessionId: null };
  const found = await sessionFor(
    db,
    agent,
    own,
    kind,
    conversation,
    machineId,
    accountId,
    { ...options, peek: true },
    now,
  );
  if (!found.resume) return null;
  const { agentRuns, usageRecords } = schema;
  const here = sql`(${usageRecords.machineId} is not distinct from ${machineId}::uuid
    and ${usageRecords.brainAccountId} is not distinct from ${accountId}::uuid)`;
  const [last] = await db
    .select({
      held: sql<boolean>`coalesce(max(${usageRecords.createdAt}) filter (where ${here}
          and ${agentRuns.brainSessionId} = ${found.id})
        >= coalesce(max(${usageRecords.createdAt}) filter (where not ${here}), '-infinity'), false)`,
    })
    .from(usageRecords)
    .innerJoin(agentRuns, eq(agentRuns.id, usageRecords.runId))
    .where(
      and(
        eq(usageRecords.orgId, run.orgId),
        eq(usageRecords.agentId, run.agentId),
        eq(usageRecords.kind, "agent"),
        gte(usageRecords.createdAt, new Date(now.getTime() - SESSION_IDLE_MS)),
        eq(agentRuns.orgId, run.orgId),
        eq(agentRuns.channelId, run.channelId),
        eq(agentRuns.background, false),
        inConversationRun(sql`${agentRuns}`, conversation === run.channelId ? null : conversation),
      ),
    );
  return last?.held ? found : null;
}

/**
 * The brain, model and session of a run: the mission's when the run is its
 * main session, else the agent's; for a
 * computer brain, its availability on the agent's computer (checked when
 * `machines` is given; the brains check again). `conversation`: the thread
 * the run answers in, or the channel for a flat DM.
 */
export async function resolveBrain(
  deps: {
    db: Executor;
    machines?: { status(machineId: string): Promise<MachineStatus | null> };
    /** The API key's check, for the right hand's stand-in on it (`rightHandStandIn`); absent: no key stands in. */
    gateway?: Pick<ModelGateway, "hasModelCredential">;
  },
  given: Agent,
  run: AgentRun,
  conversation: string,
  /**
   * `fresh`: a new computer session whatever the conversation had (routine runs). `promptKey`: the run's
   * (`Transcript.promptKey`); the conversation's session is picked up only when it started with the same. `peek`:
   * nothing is kept on the run (the session it would most likely get, before its prompt key is known). `codeSession`:
   * the run's code session, as its executor read it (`codeSessionContext`): none, a turn in the agent's own folder.
   */
  options: {
    fresh?: boolean;
    now?: Date;
    promptKey?: string;
    /** `promptKey` by its parts (`Transcript.promptParts`): a session it can't pick up says which changed. */
    promptParts?: Record<string, string>;
    thinker?: Agent;
    peek?: boolean;
    codeSession?: CodeSessionContext | null;
    /**
     * Who the turn answers, for a run with no row (a warm start while they type, words spoken in a call): the right
     * hand's person, and whom any other agent's plan must take (`replyRefusal`). Absent: read from the run.
     */
    person?: string | null;
    /** The key was refused in this run already (`standInRefused`): it never stands in for the right hand's plan. */
    noKey?: boolean;
    /** A routine's own model (ADR 0331): `given` has it, and the right hand's is read again from its person's AI. */
    routineModel?: RoutineModel | null;
    /** `computerBrainUnavailable`'s. */
    askedNow?: boolean;
  } = {},
): Promise<BrainPlan> {
  const mission: MissionTurn | null = await missionTurnFor(deps.db, run).catch(() => null);
  // The right hand: the AI of the person whose DM this is, else the workspace's; on a plan, its computer and owner.
  const person =
    options.person !== undefined && isRightHand(given) ? options.person : await rightHandPerson(deps.db, given, run);
  const agent =
    options.thinker ?? withRoutineModel(await thinkingAgent(deps.db, given, person), options.routineModel ?? null);
  const kind = brainFor(agent, run, mission);
  const base = mission ? { missionId: mission.missionId } : {};
  if (kind === "model") {
    const effort = brainEffortFor(agent, kind);
    return { kind, ...base, ...(effort ? { effort } : {}) };
  }
  const model = brainModelFor(kind, agent, mission);
  // A code session's conversation (ADR 0215) is pinned to the session's computer and worktree, like a mission's main
  // session: its own agent's turn runs there (an agent called in, or a mission's thread, keeps its own).
  const place = mission?.session ? null : (options.codeSession?.place ?? null);
  const machineId = mission?.session?.machineId ?? place?.machineId ?? agent.machineId ?? null;
  // Read alongside, so no turn waits for it: kept only where that computer borrows a person's internet.
  const statusNow = machineId && deps.machines ? deps.machines.status(machineId).catch(() => null) : null;
  const machines = deps.machines;
  const reach =
    machineId && machines
      ? Promise.resolve(statusNow).then((s) =>
          reachUnavailable({ db: deps.db, machines }, agent.orgId, machineId, undefined, s?.kind),
        )
      : null;
  const [status, account] = await Promise.all([statusNow, brainAccountFor(deps.db, agent, kind, machineId)]);
  const usage =
    machineId && deps.machines
      ? await storedPlanUsage(deps.db, agent.orgId, machineId, kind, account?.id).catch(() => null)
      : null;
  // A plan's model kept while another account thinks (or none): what that one runs instead, so no turn asks a
  // provider for a model it doesn't have.
  const runs =
    kind === "claude_code" && model && !isAutoModel(model) ? claudeCodeModel(planOf(account?.provider), model) : model;
  const effort = brainEffortFor(agent, kind);
  const unavailable =
    (isRightHand(agent) && (agent.brainAccountId || agent.machineId)
      ? await rightHandPlanRefusal(agent, person, status)
      : null) ??
    (account && !isRightHand(agent) ? await replyRefusal(deps.db, agent, account.id, run, options.person) : null) ??
    (machineId && !deps.machines
      ? null
      : computerBrainUnavailable(
          kind,
          machineId,
          status,
          Date.now(),
          account,
          machineId ? await planIsOwners(deps.db, agent, machineId, account) : true,
          usage,
          // "Automático" runs another model where the one it maps to is held (`autoPlanModel`).
          isAutoModel(runs) ? autoPlanModel(account?.provider, runs, usage) : runs,
          (await import("../usage-pause")).paysExtraUsage(agent, person),
          options.askedNow,
        )) ??
    // Its computer's agents have no internet now (a lent one carries nothing, or ours reconnects): its CLI can't reach
    // its AI. A cut only its own CLI failing tells (`own`) isn't known before a turn.
    (status?.kind === "managed" || status?.kind === "host" ? reachNow(await reach, status) : null);
  // The right hand's plan can't think now: another plan or the workspace's key thinks for it (ADR 0137 §7, amended
  // 2026-11-15). Not while its computer is coming back (`computerBackSoon` waits for it, as `agentAiState` says):
  // one in standby, which the run wakes, or one gone less than the outage grace (a server restart, its runner redialing).
  const backSoon =
    status?.standby ||
    (unavailable?.code === "machine_offline" &&
      !!status &&
      Date.now() < (await import("../machines")).reconnectEnds(status));
  // At its account's limit, the next account of the person it answers goes first (ADR 0041 §6, the executor's move):
  // nothing stands in while one has room.
  const movesOn =
    unavailable?.code === "plan_limit" &&
    !unavailable.scope &&
    machineId &&
    account &&
    !options.thinker &&
    isRightHand(agent) &&
    Boolean(
      (
        await (
          await import("../spill")
        ).nextAccountPlan(
          deps,
          agent,
          { kind, account, ...(runs ? { model: runs } : {}), session: { id: "", resume: false, machineId, cwd: "" } },
          [account.id],
          { forPerson: person },
        )
      ).plan,
    );
  if (unavailable && isRightHand(agent) && !mission && !options.thinker && !backSoon && !movesOn) {
    const at: { scope?: ModelScope } = { scope: (unavailable as BrainUnavailability).scope };
    let standIn = await rightHandStandIn(deps, agent, person, unavailable.code, at).catch(() => null);
    if (standIn?.brainAccountId) {
      const thinker: Agent = {
        ...agent,
        brain: standIn.brain,
        brainModel: AUTO_MODEL,
        brainEffort: null,
        brainAccountId: standIn.brainAccountId,
        brainAccountLentBy: null,
        machineId: standIn.machineId ?? null,
        ownerUserId: standIn.ownerUserId ?? null,
        planForOthers: true,
      };
      const there = await resolveBrain(deps, given, run, conversation, { ...options, thinker });
      if (!there.unavailable) return { ...there, standIn };
      // That plan can't think either (a runner too old there, say): only the key is left.
      standIn = await rightHandStandIn(deps, agent, person, unavailable.code, { ...at, keyOnly: true }).catch(
        () => null,
      );
    }
    if (standIn?.brain === "model" && !options.noKey) return { kind: "model", standIn };
  }
  // A mission's main session stays (its decisions, inbox and items point at it): `settingsChanged` brings the edit.
  const settingsChanged =
    mission?.session?.resume && options.promptKey !== undefined
      ? await deps.db
          .select({ key: sql<string | null>`${runState}->>'promptKey'` })
          .from(schema.agentRuns)
          .where(
            and(
              eq(schema.agentRuns.orgId, run.orgId),
              eq(schema.agentRuns.agentId, run.agentId),
              eq(schema.agentRuns.threadRootId, run.threadRootId),
              ne(schema.agentRuns.id, run.id),
              sql`${runState}->>'promptKey' is not null`,
            ),
          )
          .orderBy(desc(schema.agentRuns.createdAt))
          .limit(1)
          .then(([last]) => Boolean(last && last.key !== options.promptKey))
      : false;
  const session: BrainSession | undefined =
    mission?.session ??
    (machineId
      ? {
          ...(await sessionFor(
            deps.db,
            agent,
            run,
            kind,
            conversation,
            machineId,
            account?.id ?? null,
            options,
            options.now ?? new Date(),
          )),
          machineId,
          // Any other chat turn starts in the agent's folder.
          cwd: place?.cwd ?? "",
          ...(place ? { codeSession: true } : {}),
        }
      : undefined);
  return {
    kind,
    ...base,
    ...(runs ? { model: runs } : {}),
    ...(session ? { session } : {}),
    ...(unavailable ? { unavailable } : {}),
    ...(account ? { account } : {}),
    ...(effort ? { effort } : {}),
    ...(usage ? { usage } : {}),
    ...(settingsChanged ? { settingsChanged } : {}),
  };
}
