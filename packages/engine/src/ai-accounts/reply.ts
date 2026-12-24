import { and, type Executor, eq, type SQL, schema, sql } from "@agenteschat/db";
import type { Agent } from "../agents";
import { accountablePerson, fromApp, mailFed, runAuthorityById, UUID } from "../authority";
import type { AgentRun } from "../runs";
import { planAnswersSql } from "./serves";

const { machineAccounts } = schema;

/**
 * The approval a run asks its plan's owner when the plan doesn't answer the person behind it (ADR 0059, amended
 * 2026-12-16): approved, the run thinks on that plan for them once; "Always" or "Everyone" widens the plan's `reply`.
 */
export const PLAN_ANSWER_TOOL = "answer_with_plan";

/**
 * Who a run answers besides its agent's owner: the person behind it, or for a routine's run its creator
 * (`accountablePerson`, any trigger), so a routine never thinks on a plan that wouldn't answer them in a chat. So does
 * a run a routine's work or report woke (an agent it asked, its work coming back): its routine's creator (`brief`).
 * Null when that is the owner or nobody. A run an integration app's message started (ADR 0251) answers someone
 * outside: `app:<id>`, nobody's id, so only an account whose audience is everyone takes it. One a member's email
 * started answers that member.
 */
export async function runAsker(
  db: Executor,
  agent: Pick<Agent, "ownerUserId">,
  run: Pick<AgentRun, "orgId" | "id">,
): Promise<string | null> {
  return (await askerOf(db, agent, run)).person;
}

/** `runAsker`, with the routine run (`brief.routineRunId`) the run is or was woken by, when a routine is behind it. */
async function askerOf(
  db: Executor,
  agent: Pick<Agent, "ownerUserId">,
  run: Pick<AgentRun, "orgId" | "id">,
): Promise<{ person: string | null; routineRunId: string | null }> {
  const authority = await runAuthorityById(db, run.orgId, run.id).catch(() => null);
  const brief = authority?.kind === "routine" || authority?.kind === "unattended" ? (authority.brief ?? null) : null;
  const woken = authority?.kind === "unattended" ? (brief?.creatorUserId ?? null) : null;
  const writer = mailFed(authority) ? authority.memberId : undefined;
  if (fromApp(authority)) return { person: `app:${authority.appId ?? ""}`, routineRunId: null };
  const person = writer ?? woken ?? (authority ? accountablePerson(authority) : null);
  return {
    person: person && person !== agent.ownerUserId ? person : null,
    routineRunId: brief?.routineRunId ?? null,
  };
}

/**
 * "Atender todos" at a run's start: an agent thinking with a plan account answers someone besides its own owner only
 * when the account's `reply` audience takes them (`planAnswersSql`), or its owner approved this run on it
 * (`PLAN_ANSWER_TOOL`), or the routine firing that woke it: "Answer once" covers a firing and what it wakes (its
 * report, its work coming back). A routine's run answers its creator; one nobody is behind answers its owner's work;
 * one an integration app's message started answers an outsider (`runAsker`). The right hand follows "Usar em agentes"
 * instead (`thinkingAgent`). Null: it may think.
 */
export async function replyRefusal(
  db: Executor,
  agent: Pick<Agent, "orgId" | "name" | "ownerUserId">,
  accountId: string,
  run: Pick<AgentRun, "orgId" | "id">,
  /** Who it answers, when no run's row says it (words spoken in a call, someone typing); absent: read from the run. */
  asker?: string | null,
): Promise<{ code: "plan_not_shared"; message: string } | null> {
  const { person, routineRunId } =
    asker === undefined
      ? await askerOf(db, agent, run)
      : { person: asker === agent.ownerUserId ? null : asker, routineRunId: null };
  if (!person) return null;
  const firing =
    routineRunId && UUID.test(routineRunId)
      ? sql`or granted.run_id = (select fired.agent_run_id from routine_runs fired
        where fired.org_id = ${agent.orgId}::uuid and fired.id = ${routineRunId}::uuid)`
      : sql``;
  const [row] = await db
    .select({
      answers: sql<boolean>`(${planAnswersSql(person)} or exists (select 1 from approvals granted
        where granted.org_id = ${agent.orgId}::uuid and (granted.run_id = ${run.id}::uuid ${firing})
          and granted.tool = ${PLAN_ANSWER_TOOL} and granted.status = 'approved'
          and granted.params ->> 'accountId' = ${accountId}))`,
    })
    .from(machineAccounts)
    .where(and(eq(machineAccounts.orgId, agent.orgId), eq(machineAccounts.id, accountId)));
  if (!row || row.answers) return null;
  return {
    code: "plan_not_shared",
    message: `${agent.name} thinks with a plan that answers only the agent's owner.`,
  };
}

/**
 * The same rule in SQL, for an `agents` row aliased `alias` and a person id expression who isn't its owner: it thinks
 * with no plan account, it is the right hand, or the account's `reply` audience takes them (`audienceSql` adds it).
 */
export function replyAllowsSql(alias: string, userId: SQL): SQL<boolean> {
  const a = sql.raw(alias);
  return sql<boolean>`(${a}.brain_account_id is null or ${a}.brain = 'model'
    or ${a}.builtin is not distinct from 'right_hand'
    or not exists (select 1 from machine_accounts reply_acct where reply_acct.org_id = ${a}.org_id and reply_acct.id = ${a}.brain_account_id
      and not ${planAnswersSql(userId, "reply_acct")}))`;
}

/**
 * The name of the one person the plan of an `agents` row aliased `alias` answers, for words that name them: its owner,
 * when the plan is theirs and answers them alone, or the right hand's owner. Null where that would be wrong (a plan of
 * someone else's, or one open to some people): the words then name no one.
 */
export function planOnlyOwnerNameSql(alias: string): SQL<string | null> {
  const a = sql.raw(alias);
  return sql<string | null>`(select only_u.name from users only_u where only_u.id = ${a}.owner_user_id
    and (${a}.builtin is not distinct from 'right_hand' or exists (select 1 from machine_accounts only_acct
      where only_acct.org_id = ${a}.org_id and only_acct.id = ${a}.brain_account_id
        and only_acct.reply_mode = 'owner' and only_acct.created_by = ${a}.owner_user_id)))`;
}
