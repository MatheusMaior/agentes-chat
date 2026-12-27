import type { PlanUsage } from "@agenteschat/adapters";
import { and, type Database, eq, inArray, isNull, schema, sql } from "@agenteschat/db";
import { NEXT_ACCOUNT_KINDS, nextAccountKinds, OWN_SIGN_IN } from "@agenteschat/providers/plans";
import type { Agent } from "./agents";
import { movableKindSql } from "./ai-accounts/chain";
import { accountsServing } from "./ai-accounts/serves";
import { brainOf } from "./brain-settings";
import { planLimitOf } from "./brains/select";
import { type BrainKind, isComputerBrain } from "./brains/types";
import { isRightHand, RIGHT_HAND, rightHandPerson, rightHandStandIn, thinkingAgent } from "./right-hand";
import { runState } from "./run-state";
import { monthStartUtc, orgDefaultAgentBudget } from "./usage";
import { nextMonthStart, paysExtraUsage, usageWaitKey, wakeLimitWaitsElsewhere } from "./usage-pause";

/**
 * An agent out of office (ADR 0084 §12): nothing left to think with until a reset, so a message to it waits. Its
 * plan (Claude Code, Codex…) hit its limit (nothing stands in for it), or its monthly budget for the model is
 * spent. `until`: when it comes back (the plan's window reset, the next month), null when the plan didn't say.
 */
export interface OutOfOffice {
  reason: "plan" | "budget";
  until: Date | null;
}

export type OutOfOfficeAgent = Pick<
  Agent,
  "id" | "orgId" | "model" | "credentialId" | "brain" | "brainAccountId" | "machineId" | "monthlyBudgetNanoUsd"
> &
  Pick<Agent, "ownerUserId" | "brainAccountPinned" | "builtin" | "brainAccountLentBy">;

export interface OutOfOfficeOptions {
  now?: Date;
}

/**
 * Which of `list` are out of office now, by agent id. Read from what is stored (the runner's plan readings, this
 * month's spend) plus this process's plan limits, in a few queries for the whole list: it runs on every presence read.
 * An agent whose run would go on with the next account of the order (ADR 0041 §6) is not out while one has room.
 */
export async function outOfOffice(
  db: Database,
  orgId: string,
  list: OutOfOfficeAgent[],
  options: OutOfOfficeOptions = {},
): Promise<Map<string, OutOfOffice>> {
  return (await officeOf(db, orgId, list, options)).out;
}

/**
 * `outOfOffice`, and for each computer-brain agent but the right hand (its plans are each person's) the sign-in it
 * thinks with now (`roomOn`, as a plan's `usageWaitKey`): its own while that one isn't at its limit, else the next
 * account of the order with room. A run parked on another sign-in's limit goes on there (`wakeLimitWaitsElsewhere`),
 * so it never makes the agent read as out.
 */
export async function officeOf(
  db: Database,
  orgId: string,
  list: OutOfOfficeAgent[],
  options: OutOfOfficeOptions = {},
): Promise<{ out: Map<string, OutOfOffice>; roomOn: Map<string, string> }> {
  const out = new Map<string, OutOfOffice>();
  const roomOn = new Map<string, string>();
  if (list.length === 0) return { out, roomOn };
  const now = options.now ?? new Date();
  const ms = now.getTime();
  const computer = list.filter((a) => isComputerBrain(brainOf(a.brain)) && a.machineId);
  const [accounts, machines, spent, orgBudget] = await Promise.all([
    accountUsages(db, orgId, computer),
    machineUsages(db, orgId, computer),
    spentThisMonth(db, orgId, now),
    orgDefaultAgentBudget(db, orgId),
  ]);
  const budgetSpent = (a: OutOfOfficeAgent) => {
    const budget = a.monthlyBudgetNanoUsd ?? orgBudget;
    return (spent.get(a.id) ?? 0) >= budget;
  };
  const budgetOut: OutOfOffice = { reason: "budget", until: new Date(nextMonthStart(ms)) };
  const chained: { agent: OutOfOfficeAgent; own: AccountUsage; until: number | null }[] = [];
  for (const a of list) {
    const kind = brainOf(a.brain);
    if (!isComputerBrain(kind)) {
      if (budgetSpent(a)) out.set(a.id, budgetOut);
      continue;
    }
    if (!a.machineId) continue;
    // The agent's own account thinks when it has one on its computer (`brainAccountFor`), else the computer's sign-in.
    const account = a.brainAccountId ? accounts.get(a.brainAccountId) : undefined;
    const usable = account && account.machineId === a.machineId && account.kind === kind ? account : undefined;
    const usage = usable ? usable.usage : (machines.get(a.machineId)?.[kind] ?? null);
    const limited = planLimitOf(a.machineId, kind, usable?.id, usage, ms, paysExtraUsage(a));
    if (limited) out.set(a.id, { reason: "plan", until: limited.until !== null ? new Date(limited.until) : null });
    const own = usable ?? { id: OWN_SIGN_IN, machineId: a.machineId, kind, provider: null, usage };
    if (!limited && !isRightHand(a)) roomOn.set(a.id, planKey(own.machineId, kind, own.id));
    if (limited && movesOn(a, own)) chained.push({ agent: a, own, until: limited.until });
  }
  if (chained.length === 0) return { out, roomOn };
  const next = await nextAccounts(db, orgId, chained);
  const owners = [...new Set(chained.map((c) => c.agent.ownerUserId ?? null))];
  const serving = new Map(
    await Promise.all(
      owners.map(
        async (o) =>
          [
            o,
            await accountsServing(
              db,
              orgId,
              o,
              next.map((r) => r.id),
            ),
          ] as const,
      ),
    ),
  );
  for (const { agent: a, own, until } of chained) {
    let earliest = until;
    let room = false;
    for (const r of next) {
      if (r.machineId !== own.machineId || r.id === own.id) continue;
      if (!nextAccountKinds(own.kind).includes(r.kind)) continue;
      if (!serving.get(a.ownerUserId ?? null)?.has(r.id)) continue;
      const limit = planLimitOf(
        own.machineId,
        r.kind === own.kind ? brainOf(a.brain) : (r.kind as BrainKind),
        r.id,
        r.usage as PlanUsage | null,
        ms,
        r.createdBy === a.ownerUserId,
      );
      if (!limit) {
        room = true;
        roomOn.set(a.id, planKey(own.machineId, brainOf(a.brain), r.id));
        break;
      }
      if (limit.until !== null && (earliest === null || limit.until < earliest)) earliest = limit.until;
    }
    if (room) out.delete(a.id);
    else out.set(a.id, { reason: "plan", until: earliest !== null ? new Date(earliest) : null });
  }
  return { out, roomOn };
}

const planKey = (machineId: string, kind: BrainKind, accountId: string) =>
  usageWaitKey({ code: "plan_limit", machineId, kind, accountId: accountId === OWN_SIGN_IN ? undefined : accountId });

/** The server's `nextAccountPlan` rules that a stored reading can answer: a CLI sign-in of a kind that moves, unpinned. */
const movesOn = (a: OutOfOfficeAgent, own: AccountUsage) =>
  NEXT_ACCOUNT_KINDS.includes(own.kind) &&
  own.provider === null &&
  !a.brainAccountPinned &&
  Boolean(a.ownerUserId) &&
  !isRightHand(a);

/** The shared signed-in CLI accounts on the computers of `chained` (whom each serves is `accountsServing`'s). */
function nextAccounts(db: Database, orgId: string, chained: { own: AccountUsage }[]) {
  const { machineAccounts } = schema;
  return db
    .select({
      id: machineAccounts.id,
      machineId: machineAccounts.machineId,
      kind: machineAccounts.kind,
      createdBy: machineAccounts.createdBy,
      usage: machineAccounts.usage,
    })
    .from(machineAccounts)
    .where(
      and(
        eq(machineAccounts.orgId, orgId),
        inArray(machineAccounts.machineId, [...new Set(chained.map((c) => c.own.machineId))]),
        eq(machineAccounts.status, "active"),
        eq(machineAccounts.shared, true),
        movableKindSql,
      ),
    );
}

interface AccountUsage {
  id: string;
  machineId: string;
  kind: string;
  provider: string | null;
  usage: PlanUsage | null;
}

async function accountUsages(db: Database, orgId: string, list: OutOfOfficeAgent[]) {
  const ids = [...new Set(list.map((a) => a.brainAccountId).filter((id): id is string => Boolean(id)))];
  if (ids.length === 0) return new Map<string, AccountUsage>();
  const { machineAccounts } = schema;
  const rows = await db
    .select({
      id: machineAccounts.id,
      machineId: machineAccounts.machineId,
      kind: machineAccounts.kind,
      provider: machineAccounts.provider,
      usage: machineAccounts.usage,
    })
    .from(machineAccounts)
    .where(and(eq(machineAccounts.orgId, orgId), inArray(machineAccounts.id, ids)));
  return new Map<string, AccountUsage>(
    rows.map((r) => [r.id, { ...r, usage: (r.usage as PlanUsage | null | undefined) ?? null }]),
  );
}

async function machineUsages(db: Database, orgId: string, list: OutOfOfficeAgent[]) {
  const ids = [
    ...new Set(
      list
        .filter((a) => !a.brainAccountId)
        .map((a) => a.machineId)
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  const out = new Map<string, Partial<Record<string, PlanUsage>>>();
  if (ids.length === 0) return out;
  const { machines } = schema;
  const rows = await db
    .select({ id: machines.id, executors: machines.executors })
    .from(machines)
    .where(and(eq(machines.orgId, orgId), inArray(machines.id, ids)));
  for (const r of rows) out.set(r.id, (r.executors?.ownUsage ?? {}) as Partial<Record<string, PlanUsage>>);
  return out;
}

/** This UTC month's spend of every agent in the organization (nano-USD), as the gateway counts it. */
async function spentThisMonth(db: Database, orgId: string, now: Date) {
  const { agentBudgetPeriods } = schema;
  const period = monthStartUtc(now).toISOString().slice(0, 10);
  const rows = await db
    .select({ agentId: agentBudgetPeriods.agentId, spent: agentBudgetPeriods.spentNanoUsd })
    .from(agentBudgetPeriods)
    .where(and(eq(agentBudgetPeriods.orgId, orgId), eq(agentBudgetPeriods.periodStart, period)));
  return new Map(rows.map((r) => [r.agentId, Number(r.spent)]));
}

/**
 * Which of `agentIds` are out of office now: the router leaves them out of a message nobody mentioned them in (§12),
 * so they don't jump in to answer only after the reset. A mention or a DM still reaches them and waits.
 */
export async function outOfOfficeIds(
  db: Database,
  orgId: string,
  agentIds: string[],
  options: OutOfOfficeOptions = {},
): Promise<Set<string>> {
  if (agentIds.length === 0) return new Set();
  const { agents } = schema;
  const list = await db
    .select({
      id: agents.id,
      orgId: agents.orgId,
      model: agents.model,
      credentialId: agents.credentialId,
      brain: agents.brain,
      brainAccountId: agents.brainAccountId,
      machineId: agents.machineId,
      monthlyBudgetNanoUsd: agents.monthlyBudgetNanoUsd,
      ownerUserId: agents.ownerUserId,
      brainAccountPinned: agents.brainAccountPinned,
      builtin: agents.builtin,
      brainAccountLentBy: agents.brainAccountLentBy,
    })
    .from(agents)
    .where(and(eq(agents.orgId, orgId), inArray(agents.id, agentIds)));
  return new Set((await outOfOffice(db, orgId, list, options)).keys());
}

/**
 * The minute's look (`planRechecks`): an agent with runs (people's conversations, routines) parked on one sign-in's
 * limit while the readings give it room on another (`officeOf`) has them go on there now (`wakeLimitWaitsElsewhere`),
 * instead of at the old sign-in's reset, days away maybe. A turn of the agent going through elsewhere wakes them too (the executor).
 * Each parked run of the right hand looks for the person it answers: a plan that would stand in for it now.
 */
export async function wakeParkedWithRoom(db: Database, now = Date.now()): Promise<string[]> {
  const { agents, agentRuns } = schema;
  const parkedOnLimit = and(
    eq(agentRuns.status, "waiting_input"),
    isNull(agentRuns.workId),
    sql`${runState}->'waitingForBrain'->>'code' = 'plan_limit'`,
    sql`not (${runState}->'waitingForBrain' ? 'scope')`,
    isNull(agents.archivedAt),
  );
  const parked = await db
    .selectDistinct({
      id: agents.id,
      orgId: agents.orgId,
      model: agents.model,
      credentialId: agents.credentialId,
      brain: agents.brain,
      brainAccountId: agents.brainAccountId,
      machineId: agents.machineId,
      monthlyBudgetNanoUsd: agents.monthlyBudgetNanoUsd,
      ownerUserId: agents.ownerUserId,
      brainAccountPinned: agents.brainAccountPinned,
      builtin: agents.builtin,
      brainAccountLentBy: agents.brainAccountLentBy,
    })
    .from(agentRuns)
    .innerJoin(agents, eq(agents.id, agentRuns.agentId))
    .where(
      and(parkedOnLimit, eq(agents.brainAccountPinned, false), sql`${agents.builtin} is distinct from ${RIGHT_HAND}`),
    )
    .limit(200);
  const woken: string[] = [];
  for (const orgId of new Set(parked.map((a) => a.orgId))) {
    const { roomOn } = await officeOf(
      db,
      orgId,
      parked.filter((a) => a.orgId === orgId),
      { now: new Date(now) },
    );
    for (const [agentId, key] of roomOn) {
      woken.push(...(await wakeLimitWaitsElsewhere(db, orgId, agentId, key, { now, skipWork: true })));
    }
  }
  const rightHands = await db
    .select({
      agent: agents,
      run: { id: agentRuns.id, orgId: agentRuns.orgId, triggerMessageId: agentRuns.triggerMessageId },
    })
    .from(agentRuns)
    .innerJoin(agents, eq(agents.id, agentRuns.agentId))
    .where(and(parkedOnLimit, eq(agents.builtin, RIGHT_HAND)))
    .limit(200);
  for (const { agent, run } of rightHands) {
    const person = await rightHandPerson(db, agent, run);
    const to = await rightHandStandIn({ db }, await thinkingAgent(db, agent, person), person, "plan_limit");
    if (!to?.machineId || !to.brainAccountId) continue;
    const room = planKey(to.machineId, brainOf(to.brain), to.brainAccountId);
    woken.push(
      ...(await wakeLimitWaitsElsewhere(db, run.orgId, agent.id, room, { now, skipWork: true, runId: run.id })),
    );
  }
  return woken;
}
