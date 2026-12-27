import type { PlanUsage } from "@agenteschat/adapters";
import { and, type Executor, eq, inArray, isNull, ne, notInArray, schema, sql } from "@agenteschat/db";
import { isAutoModel } from "@agenteschat/providers";
import {
  autoPlanModel,
  claudeCodeModel,
  NEXT_ACCOUNT_KINDS,
  nextAccountKinds,
  OWN_SIGN_IN,
  planOf,
} from "@agenteschat/providers/plans";
import type { Agent } from "./agents";
import { accountOrderSql, chainWhereSql } from "./ai-accounts/chain";
import { accountDisplayName, accountNameColumns } from "./ai-accounts/name";
import {
  type BrainPlan,
  brainModelFor,
  computerBrainUnavailable,
  NO_AI_CODES,
  planIsOwners,
  storedPlanUsage,
} from "./brains/select";
import type { BrainAccount, BrainKind, BrainSession } from "./brains/types";
import { machineRule, mayUseDevice } from "./devices";
import type { MachineStatus } from "./machine-hub";
import { isRightHand } from "./right-hand";

const { agentRuns, machineAccounts, machines } = schema;

/**
 * Where a spilled run thinks (`Transcript.spill`): `from` is the agent's own computer, full (`cause` "full") or away
 * (offline or paused: "away"), and the names the reply's line says them by (`meta.spilled`).
 */
export interface SpillRecord {
  from: string;
  to: string;
  cause?: SpillCause;
  fromName?: string;
  toName?: string;
}

/** "chosen": its owner chose a computer of theirs for their agents' work (`spill_first`), and it was free. */
export type SpillCause = "full" | "away" | "chosen";

/**
 * How long an agent's ask, a routine or long work waits in its computer's line before it looks for another computer
 * (a person's reply looks at once): most waits end sooner, and a run on its own computer keeps its warm session.
 */
export const SPILL_AFTER_MS = 60_000;

type SpillDeps = { db: Executor; machines?: { status(machineId: string): Promise<MachineStatus | null> } };

/**
 * The run's computer plan moved to `machineId`, on a sign-in there the agent's owner has (an account of theirs, else
 * the computer's own sign-in when they connected it): null when that plan can't think there now.
 */
export async function spillPlan(
  deps: SpillDeps,
  agent: Agent,
  plan: BrainPlan,
  machineId: string,
  session: { id: string; resume: boolean },
): Promise<BrainPlan | null> {
  if (plan.kind === "model" || !deps.machines) return null;
  const [status, row] = await Promise.all([
    deps.machines.status(machineId).catch(() => null),
    deps.db
      .select({ id: machineAccounts.id, status: machineAccounts.status, ...accountNameColumns })
      .from(machineAccounts)
      .where(
        and(
          eq(machineAccounts.orgId, agent.orgId),
          eq(machineAccounts.machineId, machineId),
          eq(machineAccounts.kind, plan.kind),
          eq(machineAccounts.status, "active"),
          isNull(machineAccounts.providerHold),
          eq(machineAccounts.createdBy, agent.ownerUserId ?? ""),
        ),
      )
      .limit(1)
      .then(([r]) => r),
  ]);
  const account: BrainAccount | undefined = row
    ? {
        id: row.id,
        label: accountDisplayName(row),
        status: "active",
        ...(row.provider ? { provider: row.provider } : {}),
      }
    : undefined;
  const usage = await storedPlanUsage(deps.db, agent.orgId, machineId, plan.kind, account?.id).catch(() => null);
  const model =
    plan.kind === "claude_code" && plan.model && !isAutoModel(plan.model)
      ? claudeCodeModel(planOf(account?.provider), plan.model)
      : plan.model;
  const ownersPlan = await planIsOwners(
    deps.db,
    { orgId: agent.orgId, ownerUserId: agent.ownerUserId },
    machineId,
    account,
  );
  // The plan there is the agent's owner's own, never a lent one; the right hand's owner isn't the person it answers.
  const mayPay = !isRightHand(agent);
  if (computerBrainUnavailable(plan.kind, machineId, status, Date.now(), account, ownersPlan, usage, model, mayPay))
    return null;
  // What kept its own computer from thinking (offline, paused) isn't this one's.
  const { account: _home, usage: _homeUsage, unavailable: _away, ...rest } = plan;
  return {
    ...rest,
    ...(model ? { model } : {}),
    session: { ...session, machineId, cwd: "" },
    ...(account ? { account } : {}),
    ...(usage ? { usage } : {}),
  };
}

/**
 * A run that went on with another account at its plan's limit (`Transcript.accountMove`, ADR 0041 §6). The agent's own
 * account never changes: the next run starts on it again.
 */
export interface AccountMove {
  /** The account the run started on: its agent's own, `OWN_SIGN_IN` for its computer's own sign-in. */
  from: string;
  to: string;
  /** Whose plan `to` is when that isn't the agent's owner: lent to the run, so it never spends paid extra usage. */
  lentBy?: string;
  /** Every account the run thought with or was refused on, `from` and `to` included: each at most once per run. */
  tried: string[];
}

/**
 * `Transcript.accountSwitch`: each account by id and the name the run's details show it by. The computer's own sign-in
 * is `OWN_SIGN_IN`, named by its computer.
 */
export interface AccountSwitch {
  from: { id: string; name: string };
  to: { id: string; name: string };
  /**
   * What moved it: its plan's limit, the pause line (99%) of long work, the paid extra usage it would go into, its
   * sign-in thinking for all the runs it takes at once (`busy`), its sign-in ended (`signed_out`), or its account
   * doesn't answer the person behind the run (`not_shared`).
   */
  cause: "limit" | "line" | "extra" | "busy" | "signed_out" | "not_shared";
}

/** Where `nextAccountPlan` landed: the plan on the next account, else how many accounts are all limited and the first reset. */
export type NextAccount =
  | { plan: BrainPlan; lentBy: string | null; lenderName?: string }
  | { plan: null; chain: number; resetsAt?: string };

type SeatRow = { id: string; email: string | null; providerOrgId: string | null };
/** Two logins of one seat share its limits (`sameAccountWhere`): one email, in the same Claude organization when both know it. */
const sameSeat = (a: SeatRow, b: SeatRow) =>
  a.id === b.id ||
  (!!a.email &&
    a.email.toLowerCase() === b.email?.toLowerCase() &&
    (!a.providerOrgId || !b.providerOrgId || a.providerOrgId === b.providerOrgId));

type ChainAgent = Pick<Agent, "orgId" | "ownerUserId" | "brainAccountPinned" | "builtin"> &
  Partial<Pick<Agent, "brain" | "brainModel">>;

/** What a run thinks with on its agent's own sign-in: a run that moved onto another maker's account comes back to it. */
export type HomeBrain = Pick<BrainPlan, "kind" | "model">;

/**
 * The model a run on `plan` thinks with on an account of `kind`: the plan's own on its kind, the one it started with
 * back on `home`'s, else what the agent chose for that brain or the brain's default (`brainModelFor`): an Opus means
 * nothing to Codex.
 */
const modelOnKind = (agent: ChainAgent, plan: BrainPlan, kind: BrainKind, home?: HomeBrain) =>
  kind === plan.kind
    ? plan.model
    : kind === home?.kind
      ? home.model
      : brainModelFor(kind, { brain: agent.brain ?? "model", brainModel: agent.brainModel ?? null });

/** Whose account a run of `agent` may take past its windows, into what they pay (`paysExtraUsage`). */
const payerOf = (agent: ChainAgent, forPerson: string | null | undefined) =>
  (isRightHand(agent) ? forPerson : agent.ownerUserId) ?? null;

/**
 * The accounts on `machineId` of `kinds` a run of `agent` may go on with at its plan's limit (ADR 0041 §6,
 * `chainWhereSql`): those that serve its owner. The right hand goes on only with the accounts of the person it answers
 * (`forPerson`), so never on a plan someone else gave it. `keep`: the run's own accounts, whatever their sharing.
 * `asker`: someone besides its owner the run answers, whom the account's "Atender todos" must take.
 */
function chainWhere(
  agent: ChainAgent,
  kinds: readonly string[],
  machineId: string,
  forPerson: string | null,
  keep: string[],
  asker: string | null = null,
) {
  const owner = agent.ownerUserId ?? null;
  if (isRightHand(agent))
    return chainWhereSql(agent.orgId, machineId, kinds, forPerson === owner ? owner : null, keep, true);
  return chainWhereSql(agent.orgId, machineId, kinds, owner, keep, false, asker);
}

/** Its owner still in the workspace (`planIsOwners`). */
const ownerIsMember = and(
  eq(schema.organizationMembers.orgId, machineAccounts.orgId),
  eq(schema.organizationMembers.userId, machineAccounts.createdBy),
);

/**
 * The next account a run at its plan's limit goes on with (ADR 0041 §6), on the same computer, whatever its maker
 * (`nextAccountKinds`, `chainWhere`): its owner's own first and then the others that serve everyone, each by `use_order`. Never an account
 * `tried` or one of their seats, nor one limited by what is stored: unknown usage is worth a try (a setup token can't
 * read its usage without a turn). `own`: the agent's own account, which takes the run back when it has room. `room`:
 * what long work also needs of an account's stored usage. An account with room in its windows comes first; with none,
 * one of the agent's owner's at its limit that goes on into what they pay (`paid`), never someone else's, and none
 * with `free`. Null plan: no such account, with how many accounts are limited (the
 * tried ones counted) and the earliest reset. A plan with no account is the computer's own sign-in, its agent's own
 * too (`OWN_SIGN_IN` in `tried`): the run goes on with the order's accounts from there, Lodi's never. As `own` it takes
 * the run back as an own account does, before any other, while it still thinks for the agent's owner (`planIsOwners`):
 * a plan with no account.
 */
export async function nextAccountPlan(
  deps: SpillDeps,
  agent: ChainAgent,
  plan: BrainPlan,
  tried: readonly string[],
  options: {
    room?: (usage: PlanUsage | null, accountId: string, paid: boolean) => boolean;
    free?: boolean;
    forPerson?: string | null;
    /** Someone besides the agent's owner the run answers (`runAsker`). */
    asker?: string | null;
    own?: string;
    /** The session the run goes on in on that account (null: the computer's own sign-in); absent or null, a fresh one. */
    session?: (
      kind: BrainKind,
      machineId: string,
      accountId: string | null,
    ) => Promise<Pick<BrainSession, "id" | "resume" | "partsRead" | "refreshRead"> | null>;
    /** What `own` thinks with, where the run may have moved onto another maker's account since; absent: as `plan`. */
    home?: HomeBrain;
    /** Only the same maker's accounts (a confidential thread's run). */
    sameKind?: boolean;
  } = {},
): Promise<NextAccount> {
  const machineId = plan.session?.machineId;
  const owner = agent.ownerUserId;
  const none = { plan: null, chain: 0 } as const;
  if (!machineId || !owner || plan.missionId || plan.kind === "model") return none;
  if (agent.brainAccountPinned || plan.account?.provider || (!plan.account && isRightHand(agent))) return none;
  const ownKind = options.home?.kind ?? plan.kind;
  // What the run used so far (where it started and every account it tried): one Gemini account per run at most.
  const usedIds = [plan.account?.id, options.own, ...tried].filter((id): id is string => !!id && id !== OWN_SIGN_IN);
  const usedKinds = [
    plan.kind,
    ownKind,
    ...(!options.sameKind && usedIds.length > 0
      ? (
          await deps.db
            .select({ kind: machineAccounts.kind })
            .from(machineAccounts)
            .where(and(eq(machineAccounts.orgId, agent.orgId), inArray(machineAccounts.id, usedIds)))
        ).map((r) => r.kind)
      : []),
  ];
  const kinds = nextAccountKinds(plan.kind, usedKinds, options.sameKind);
  if (kinds.length === 0) return none;
  const keep = [plan.account?.id, options.own].filter((id): id is string => !!id && id !== OWN_SIGN_IN);
  const signInTried = tried.includes(OWN_SIGN_IN);
  const signInOwn = options.own === OWN_SIGN_IN && !signInTried && !isRightHand(agent);
  const [status, rows, signInUsage, back] = await Promise.all([
    deps.machines ? deps.machines.status(machineId).catch(() => null) : null,
    deps.db
      .select({
        id: machineAccounts.id,
        ...accountNameColumns,
        providerOrgId: machineAccounts.providerOrgId,
        createdBy: machineAccounts.createdBy,
        ownerName: schema.users.name,
        usage: machineAccounts.usage,
      })
      .from(machineAccounts)
      .innerJoin(schema.organizationMembers, ownerIsMember)
      .leftJoin(schema.users, eq(schema.users.id, machineAccounts.createdBy))
      .where(
        and(
          chainWhere(
            agent,
            options.sameKind ? kinds : NEXT_ACCOUNT_KINDS,
            machineId,
            options.forPerson ?? null,
            keep,
            options.asker ?? null,
          ),
          eq(machineAccounts.status, "active"),
        ),
      )
      .orderBy(...accountOrderSql(owner)),
    signInTried || signInOwn ? storedPlanUsage(deps.db, agent.orgId, machineId, ownKind).catch(() => null) : null,
    signInOwn ? planIsOwners(deps.db, agent, machineId, undefined).catch(() => false) : false,
  ]);
  // The run's own account takes it back whatever its kind, a Gemini one too.
  const candidates = rows.filter((r) => kinds.includes(r.kind) || r.id === options.own);
  const triedRows = candidates.filter((r) => tried.includes(r.id));
  const now = Date.now();
  const chain: SeatRow[] = [];
  let earliest: number | null = null;
  const payer = payerOf(agent, options.forPerson);
  const modelFor = (kind: BrainKind, usage: PlanUsage | null) => {
    const model = modelOnKind(agent, plan, kind, options.home);
    return isAutoModel(model) ? autoPlanModel(undefined, model, usage) : model;
  };
  const sessionOn = async (kind: BrainKind, accountId: string | null): Promise<BrainSession> => ({
    ...(plan.session as BrainSession),
    id: Bun.randomUUIDv7(),
    resume: false,
    ...(await options.session?.(kind, machineId, accountId)),
  });
  const signInWhy = (paid = false) =>
    computerBrainUnavailable(
      ownKind,
      machineId,
      status,
      now,
      undefined,
      true,
      signInUsage,
      modelFor(ownKind, signInUsage),
      paid,
    );
  /** `plan` on an account of `kind`: that maker's model, the rest of the plan as it was. */
  const onKind = (kind: BrainKind) => {
    const { unavailable: _, usage: _usage, model: _model, ...rest } = plan;
    const model = modelOnKind(agent, plan, kind, options.home);
    return { ...rest, kind, ...(model ? { model } : {}) };
  };
  // `r` null: the computer's own sign-in the run started on, its owner's plan, first in either look.
  const looks = [
    ...(back ? [{ r: null, paid: false }] : []),
    ...candidates.map((r) => ({ r, paid: false })),
    ...(back && !options.free ? [{ r: null, paid: true }] : []),
    ...(options.free ? [] : candidates.filter((r) => payer !== null && r.createdBy === payer)).map((r) => ({
      r,
      paid: true,
    })),
  ];
  for (const { r, paid } of looks) {
    if (!r) {
      if (signInWhy(paid) || (options.room && !options.room(signInUsage, OWN_SIGN_IN, paid))) continue;
      const { account: _account, ...rest } = onKind(ownKind);
      return {
        plan: { ...rest, ...(signInUsage ? { usage: signInUsage } : {}), session: await sessionOn(ownKind, null) },
        lentBy: null,
      };
    }
    const kind = r.kind as BrainKind;
    const account: BrainAccount = { id: r.id, label: accountDisplayName(r), status: "active" };
    const usage = (r.usage as PlanUsage | null) ?? null;
    const why = computerBrainUnavailable(
      kind,
      machineId,
      status,
      now,
      account,
      true,
      usage,
      modelFor(kind, usage),
      paid,
    );
    const limited = why?.code === "plan_limit";
    if (limited || tried.includes(r.id)) {
      if (!chain.some((c) => sameSeat(c, r))) chain.push(r);
      const at = Date.parse(why?.resetsAt ?? "");
      if (limited && at > now && (earliest === null || at < earliest)) earliest = at;
    }
    if (why || tried.includes(r.id) || triedRows.some((t) => sameSeat(t, r))) continue;
    if (options.room && !options.room(usage, r.id, paid)) continue;
    return {
      plan: { ...onKind(kind), account, ...(usage ? { usage } : {}), session: await sessionOn(kind, r.id) },
      lentBy: r.createdBy === owner ? null : r.createdBy,
      ...(r.createdBy !== owner && r.ownerName ? { lenderName: r.ownerName } : {}),
    };
  }
  // The computer's own sign-in the run started on, tried or at its limit, is one more account of the order.
  let signInCounted = signInTried;
  if (signInTried || back) {
    const why = signInWhy();
    const limited = why?.code === "plan_limit";
    signInCounted ||= limited;
    const at = Date.parse(limited ? (why.resetsAt ?? "") : "");
    if (at > now && (earliest === null || at < earliest)) earliest = at;
  }
  return {
    plan: null,
    chain: chain.length + (signInCounted ? 1 : 0),
    ...(earliest !== null ? { resetsAt: new Date(earliest).toISOString() } : {}),
  };
}

/**
 * A resumed run's plan on the account it moved to (`AccountMove.to`), in the session it has there, with what keeps
 * that account from thinking now: null when it may no longer take the run (`chainWhere`: gone from the agent's
 * computer, no longer serving it or its person, or no longer shared).
 */
export async function movedAccountPlan(
  deps: SpillDeps,
  agent: ChainAgent,
  plan: BrainPlan,
  accountId: string,
  forPerson: string | null = null,
  asker: string | null = null,
  askedNow = false,
): Promise<BrainPlan | null> {
  const machineId = plan.session?.machineId;
  if (!machineId || plan.kind === "model") return null;
  // The move was made by the order's rules then: another maker's account takes the run back as it took it.
  const [row] = await deps.db
    .select({
      id: machineAccounts.id,
      status: machineAccounts.status,
      createdBy: machineAccounts.createdBy,
      ...accountNameColumns,
    })
    .from(machineAccounts)
    .innerJoin(schema.organizationMembers, ownerIsMember)
    .where(
      and(eq(machineAccounts.id, accountId), chainWhere(agent, NEXT_ACCOUNT_KINDS, machineId, forPerson, [], asker)),
    );
  if (!row) return null;
  const kind = row.kind as BrainKind;
  const account: BrainAccount = {
    id: row.id,
    label: accountDisplayName(row),
    status: row.status === "active" ? "active" : "signed_out",
  };
  const [status, usage] = await Promise.all([
    deps.machines ? deps.machines.status(machineId).catch(() => null) : null,
    storedPlanUsage(deps.db, agent.orgId, machineId, kind, row.id).catch(() => null),
  ]);
  const kindModel = modelOnKind(agent, plan, kind);
  const model = isAutoModel(kindModel) ? autoPlanModel(undefined, kindModel, usage) : kindModel;
  // Of its own account's refusal only what holds for the run on any account (the right hand's, say): its limit,
  // its sign-in, its owner's sharing or whom it answers belong to that account.
  const own = plan.unavailable;
  const carried =
    own &&
    own.code !== "plan_limit" &&
    own.code !== "plan_not_owner" &&
    own.code !== "plan_not_shared" &&
    !NO_AI_CODES.has(own.code)
      ? own
      : null;
  const payer = payerOf(agent, forPerson);
  const mayPay = payer !== null && row.createdBy === payer;
  const why =
    computerBrainUnavailable(kind, machineId, status, Date.now(), account, true, usage, model, mayPay, askedNow) ??
    carried;
  const { unavailable: _, usage: _usage, model: _model, ...rest } = plan;
  return {
    ...rest,
    kind,
    ...(kindModel ? { model: kindModel } : {}),
    account,
    ...(usage ? { usage } : {}),
    ...(why ? { unavailable: why } : {}),
  };
}

/** The workspace lets devices help (`organization_settings.devices_help`): on unless an admin turned it off. */
const workspaceLetsDevicesHelp = sql`coalesce((select s.devices_help from ${schema.organizationSettings} s
  where s.org_id = ${machines.orgId}), true)`;

/**
 * Online computers of the workspace other than `home` whose owner lets them help ("Help when the team's computer is
 * full or away", `spill_own`), in a workspace that lets devices help, with nothing in their line. Never a server
 * install (an OS user per agent): the agent has no user of its own there.
 */
const spillable = (orgId: string, home: string) =>
  and(
    eq(machines.orgId, orgId),
    ne(machines.id, home),
    isNull(machines.deletedAt),
    eq(machines.online, true),
    eq(machines.paused, false),
    eq(machines.execAllowed, true),
    eq(machines.spillOwn, true),
    workspaceLetsDevicesHelp,
    sql`${machines.executors}->>'mode' is distinct from 'system'`,
    sql`not exists (select 1 from ${agentRuns} w where w.org_id = ${machines.orgId}
      and w.waiting_machine_id = ${machines.id} and w.status = 'waiting_input'
      and coalesce(w.state, w.transcript)->'waitingForBrain'->>'code' = 'busy')`,
  );

/** The computers `owner` chose for their agents' work (`spill_first`), free to take a turn now. */
const chosenBy = (owner: string) => and(eq(machines.spillFirst, true), eq(machines.pairedByUserId, owner));

/** Whether `owner` has a computer for their agents' work free now (`spillTarget` with `chosen`): worth a look. */
export async function chosenComputerFree(db: Executor, orgId: string, owner: string, home: string): Promise<boolean> {
  const [row] = await db
    .select({ id: machines.id })
    .from(machines)
    .where(and(spillable(orgId, home), chosenBy(owner)))
    .limit(1);
  return row !== undefined;
}

/** Whether a turn waiting behind others on `home` may find another computer (`spillTarget`): worth a look now. */
export async function spillMayHelp(db: Executor, orgId: string, home: string): Promise<boolean> {
  const [row] = await db.select({ id: machines.id }).from(machines).where(spillable(orgId, home)).limit(1);
  return row !== undefined;
}

/**
 * Spill-over ("Devices as extra capacity", ADR 0233): another online computer of the workspace that may take the run's
 * fresh turn now, while the agent's own (`plan.session.machineId`) is full or away. Its owner lets it help, nothing
 * waits in its line, and the agent's owner has a sign-in there (`spillPlan`). A person's own computer takes only its
 * owner's agents (until agents' commands are isolated from its owner's files there); a computer marked the
 * workspace's takes anyone's. `personId`: whom the run works for, who may use the computer unless it's theirs.
 */
export async function spillTarget(
  deps: SpillDeps,
  agent: Agent,
  plan: BrainPlan,
  personId: string | null,
  session: { id: string },
  /** Only a computer its owner chose for their agents' work (`chosenBy`). */
  chosen = false,
  /** Computers this run couldn't think on already (`Transcript.spillRefused`). */
  refused: readonly string[] = [],
): Promise<{ machineId: string; name: string; homeName: string | null; plan: BrainPlan } | null> {
  const home = plan.session?.machineId;
  const owner = agent.ownerUserId;
  if (!home || (chosen && !owner)) return null;
  const candidates = await deps.db
    .select()
    .from(machines)
    .where(
      and(
        spillable(agent.orgId, home),
        chosen && owner ? chosenBy(owner) : undefined,
        refused.length > 0 ? notInArray(machines.id, [...refused]) : undefined,
        owner
          ? sql`(${machines.belongsToWorkspace} or ${machines.pairedByUserId} = ${owner})`
          : eq(machines.belongsToWorkspace, true),
      ),
    )
    .orderBy(
      sql`${machines.pairedByUserId} = ${owner ?? ""} desc nulls last`,
      sql`${machines.size}->>'memoryGb' desc nulls last`,
    );
  const person = personId ?? owner;
  for (const m of candidates) {
    if (m.pairedByUserId !== person && !(person && (await mayUseDevice(deps.db, agent.orgId, person, machineRule(m)))))
      continue;
    const moved = await spillPlan(deps, agent, plan, m.id, { id: session.id, resume: false });
    if (!moved) continue;
    const [from] = await deps.db.select({ name: machines.name }).from(machines).where(eq(machines.id, home));
    return { machineId: m.id, name: m.name, homeName: from?.name ?? null, plan: moved };
  }
  return null;
}
