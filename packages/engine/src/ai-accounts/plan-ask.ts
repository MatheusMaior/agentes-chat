import type { PubSub } from "@agenteschat/adapters";
import { and, type Database, desc, type Executor, eq, isNull, ne, schema, sql } from "@agenteschat/db";
import type { Agent } from "../agents";
import { runAuthorityById } from "../authority";
import { routineOfRun } from "../background";
import { consultationOrigin } from "../consultations";
import { ConflictError } from "../errors";
import type { AgentRun } from "../runs";
import { APPROVAL_TTL_MS, type Approval } from "../tools/gateway";
import { approvalOrigin } from "../tools/run-policy";
import { accountDisplayName, accountNameColumns } from "./name";
import { setAccountPermissions } from "./permissions";
import { PLAN_ANSWER_TOOL } from "./reply";
import { type AccountAudience, accountPermissionsOf } from "./serves";

const { approvals, machineAccounts, organizationMembers, routines, users } = schema;

/** What a plan ask carries (`approvals.params`): the plan, the person it would answer and the names its card says. */
export interface PlanAskParams {
  accountId: string;
  personId: string;
  personName: string;
  ownerName: string;
  plan: string;
}

/** "Always for <person>" widens the plan's `reply` to them: only from no one else, or a list of people. */
const alwaysFits = (reply: AccountAudience) => reply.mode === "owner" || reply.mode === "people";

/**
 * The ask a run makes of its plan's owner when the plan doesn't answer the person behind it (`replyRefusal`) and no
 * plan of theirs could think instead: an approval (`PLAN_ANSWER_TOOL`) whose card goes where that person asked (for a
 * consulted run, where the chain started; for a routine's, where it reports), asked of the plan's owner; an
 * administrator may decide it too (`decides`). A routine's ask names the routine (`origin`, and its title). Null when
 * nothing is asked: this run asked already (decided: it fails as before), the asker is no person, or the plan's owner
 * isn't in the workspace.
 */
export async function insertPlanAsk(
  tx: Executor,
  run: Pick<AgentRun, "id" | "orgId" | "channelId" | "threadRootId">,
  agent: Pick<Agent, "id" | "name" | "ownerUserId" | "ownerRoleId">,
  accountId: string,
  asker: string,
): Promise<Approval | null> {
  if (asker.startsWith("app:")) return null;
  const [asked] = await tx
    .select({ id: approvals.id })
    .from(approvals)
    .where(and(eq(approvals.runId, run.id), eq(approvals.tool, PLAN_ANSWER_TOOL)))
    .limit(1);
  if (asked) return null;
  const [account] = await tx
    .select({ ...accountNameColumns, replyMode: machineAccounts.replyMode, ownerName: users.name })
    .from(machineAccounts)
    .innerJoin(users, eq(users.id, machineAccounts.createdBy))
    .innerJoin(
      organizationMembers,
      and(eq(organizationMembers.orgId, machineAccounts.orgId), eq(organizationMembers.userId, users.id)),
    )
    .where(and(eq(machineAccounts.orgId, run.orgId), eq(machineAccounts.id, accountId)));
  const [person] = await tx.select({ name: users.name }).from(users).where(eq(users.id, asker));
  if (!account?.ownerId || !person) return null;
  const origin = await consultationOrigin(tx, run.orgId, run.id);
  const authority = await runAuthorityById(tx, run.orgId, run.id).catch(() => null);
  // A run a routine's work or report woke is that routine's too: its card names it, not as if the creator had asked.
  const woke = authority?.kind === "unattended" ? authority.brief : null;
  const from = woke
    ? ({ kind: "routine", routineId: woke.routineId, routineName: woke.name } as const)
    : authority
      ? approvalOrigin(authority)
      : null;
  const routine = from?.kind === "routine" ? from.routineName : null;
  const params: PlanAskParams = {
    accountId,
    personId: asker,
    personName: person.name,
    ownerName: account.ownerName,
    plan: accountDisplayName(account),
  };
  const [row] = await tx
    .insert(approvals)
    .values({
      orgId: run.orgId,
      runId: run.id,
      agentId: agent.id,
      channelId: origin?.channelId ?? run.channelId,
      threadRootId: origin?.threadRootId ?? run.threadRootId,
      toolUseId: crypto.randomUUID(),
      tool: PLAN_ANSWER_TOOL,
      scope: "",
      params: { ...params },
      actionHash: `${PLAN_ANSWER_TOOL}:${accountId}:${asker}`,
      title: routine
        ? `Run the routine “${routine}” for ${person.name} with ${account.ownerName}'s plan`
        : `Answer ${person.name} with ${account.ownerName}'s plan`,
      detail: `${agent.name} thinks with ${account.ownerName}'s plan (${params.plan}), which doesn't answer ${person.name} yet.`,
      ownerUserId: agent.ownerUserId,
      ownerRoleId: agent.ownerRoleId ?? null,
      approvers: { userIds: [account.ownerId], label: account.ownerName, requestedBy: asker, requesterDecides: false },
      requestedByUserId: asker,
      highRisk: false,
      origin: from,
      // "Always for <person>" is offered where the plan's audience can take one more person.
      approveAlways: alwaysFits({ mode: account.replyMode as AccountAudience["mode"], userIds: [], roleIds: [] })
        ? { tool: PLAN_ANSWER_TOOL, actions: [] }
        : null,
      expiresAt: new Date(Date.now() + APPROVAL_TTL_MS),
    })
    .returning();
  return row ?? null;
}

/** Whether a run waits on its plan's owner: a plan ask of its own still pending. */
export async function asksPlanOwner(db: Executor, runId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: approvals.id })
    .from(approvals)
    .where(and(eq(approvals.runId, runId), eq(approvals.tool, PLAN_ANSWER_TOOL), eq(approvals.status, "pending")))
    .limit(1);
  return Boolean(row);
}

/**
 * A routine firing whose plan ask was refused ("No"): who refused it, its card, and when the routine runs next (null
 * when it is paused, deleted or has no next slot). Null for any other run, and for an ask that expired or was withdrawn.
 */
export async function refusedFiring(
  db: Executor,
  run: Pick<AgentRun, "id" | "orgId" | "triggerMessageId" | "background">,
): Promise<{ byUserId: string; messageId: string | null; nextRunAt: Date | null } | null> {
  if (!run.background) return null;
  const routine = await routineOfRun(db, run);
  if (!routine) return null;
  const [row] = await db
    .select({ byUserId: approvals.decidedByUserId, messageId: approvals.messageId, nextRunAt: routines.nextRunAt })
    .from(approvals)
    .leftJoin(
      routines,
      and(
        eq(routines.orgId, approvals.orgId),
        eq(routines.id, routine.routineId),
        eq(routines.active, true),
        isNull(routines.deletedAt),
      ),
    )
    .where(and(eq(approvals.runId, run.id), eq(approvals.tool, PLAN_ANSWER_TOOL), eq(approvals.status, "refused")))
    .limit(1);
  return row?.byUserId ? { byUserId: row.byUserId, messageId: row.messageId, nextRunAt: row.nextRunAt } : null;
}

/**
 * "Always for <person>" (`everyone` false) or "Everyone" on a plan ask: the plan's "Atender todos" takes them from now
 * on, through `setAccountPermissions` (its owner or an administrator, audited, its owner emailed when someone else
 * opens it). Then every other ask still waiting on this plan that it now answers is approved too, so their runs go on.
 */
export async function widenPlanReply(
  deps: {
    db: Database;
    pubsub?: PubSub;
    approveOthers: (ids: string[]) => Promise<unknown>;
  },
  actorId: string,
  ask: Approval,
  everyone: boolean,
): Promise<void> {
  const p = ask.params as Partial<PlanAskParams>;
  if (!p.accountId || !p.personId) throw new ConflictError("This request can't be approved for good");
  const [row] = await deps.db
    .select()
    .from(machineAccounts)
    .where(and(eq(machineAccounts.orgId, ask.orgId), eq(machineAccounts.id, p.accountId)));
  if (!row) throw new ConflictError("This plan is gone", "approval.always_unavailable");
  const reply = accountPermissionsOf(row).reply;
  if (!everyone && !alwaysFits(reply) && reply.mode !== "everyone")
    throw new ConflictError("This request can't be approved for good", "approval.always_unavailable");
  const next: AccountAudience | null =
    reply.mode === "everyone"
      ? null
      : everyone
        ? { mode: "everyone", userIds: [], roleIds: [] }
        : { mode: "people", userIds: [...new Set([...reply.userIds, p.personId])], roleIds: [] };
  if (next) await setAccountPermissions(deps, actorId, ask.orgId, p.accountId, { reply: next });
  const others = await deps.db
    .select({ id: approvals.id })
    .from(approvals)
    .where(
      and(
        eq(approvals.orgId, ask.orgId),
        eq(approvals.tool, PLAN_ANSWER_TOOL),
        eq(approvals.status, "pending"),
        ne(approvals.id, ask.id),
        sql`${approvals.params} ->> 'accountId' = ${p.accountId}`,
        everyone ? undefined : sql`${approvals.params} ->> 'personId' = ${p.personId}`,
      ),
    )
    .orderBy(desc(approvals.createdAt));
  if (others.length > 0) await deps.approveOthers(others.map((o) => o.id));
}
