import { and, type Database, type Executor, eq, inArray, or, rowsOf, type SQL, schema, sql } from "@agenteschat/db";
import { type MailRoot, runChain } from "../authority";
import { ACTIVE_RUN_STATUSES } from "../run-inbox";
import { lockWorkspaceMail } from "./limits";

const { agentConsultations, agentMailItems, agentRuns, approvals, messages } = schema;

/**
 * The runs a move to Spam ends (ADR 0333). The move marks those at work in its own transaction, under
 * `lockWorkspaceMail`. From then on the mark decides, not where the email is: it may be back before the run takes its
 * next turn, and answered by a run of its own. Which emails lost their work is written on them then
 * (`AgentMailSetAside.owedBy`): only those are answered anew.
 */

/** What a call of such a run is told. */
export const CUT_REFUSAL = "This email was moved to Spam, so nothing more is done for it. End your turn.";

/** Whether a move to Spam ended this run. Under `lockWorkspaceMail`, or it may be a moment old. */
export async function isCut(db: Executor, runId: string): Promise<boolean> {
  const [run] = await db.select({ cut: agentRuns.mailSetAside }).from(agentRuns).where(eq(agentRuns.id, runId));
  return run?.cut === true;
}

/**
 * Ends the work on the emails of a room, once they are held and before what was asked for them is taken back: its own
 * runs, and those of colleagues they asked. One that ended counts too while it has unread messages: whatever hands them
 * on leaves out an email that is hidden. Returns every run that ever worked there, whose requests go too.
 */
export async function cutWork(tx: Executor, orgId: string, roomId: string): Promise<string[]> {
  const work = rowsOf<{ id: string }>(
    await tx.execute(sql`with recursive work(id) as (
        select r.id from ${agentRuns} r where r.org_id = ${orgId}::uuid and r.channel_id = ${roomId}::uuid
        union select c.target_run_id from work join ${agentConsultations} c on c.asker_run_id = work.id
          where c.target_run_id is not null)
      select id from work`),
  ).map((r) => r.id);
  const unread = and(
    eq(agentRuns.channelId, roomId),
    sql`cardinality(${agentRuns.pendingMessageIds}) + cardinality(${agentRuns.afterMessageIds}) > 0`,
  );
  if (work.length > 0)
    await cut(
      tx,
      orgId,
      and(inArray(agentRuns.id, work), or(inArray(agentRuns.status, [...ACTIVE_RUN_STATUSES]), unread)),
    );
  return work;
}

/** An answer to an email that came in, by what became of it. Its columns in full: alone in a select, they lose their table. */
const answers = (more: SQL) =>
  sql`exists (select 1 from agent_mail_items o where o.answers_id = agent_mail_items.id and ${more})`;

async function cut(tx: Executor, orgId: string, which: SQL | undefined) {
  const runs = await tx
    .update(agentRuns)
    .set({ mailSetAside: true })
    .where(and(eq(agentRuns.orgId, orgId), which, eq(agentRuns.mailSetAside, false)))
    .returning({ id: agentRuns.id });
  for (const { id } of runs) {
    // One that a follow-up or a colleague's answer woke works on the emails of the runs it goes back to.
    const chain = (await runChain(tx, orgId, id))?.runIds ?? [id];
    // Not answered, or with one more answer to it that waits for a person.
    const left = sql<boolean>`(not ${answers(sql`o.state <> 'failed'`)} or exists (select 1 from ${approvals} a
      where a.run_id in ${chain} and a.tool = 'mail_own_reply' and a.connection_id is null and a.executed_at is null
        and a.status in ('pending', 'approved') and lower(a.params->>'email_id') = agent_mail_items.id::text))`;
    const emails = await tx
      .select({ id: agentMailItems.id, left, leaving: sql<boolean>`${answers(sql`o.state = 'sending'`)}` })
      .from(agentMailItems)
      .where(
        and(
          eq(agentMailItems.orgId, orgId),
          inArray(agentMailItems.runId, chain),
          eq(agentMailItems.direction, "in"),
          eq(agentMailItems.state, "held"),
        ),
      )
      .orderBy(agentMailItems.at, agentMailItems.id);
    const open = emails.filter((e) => e.left);
    // All answered, and still at work: on what it had yet to write to the last one, unless that is on its way out.
    const owed = open.length > 0 ? open : emails.slice(-1).filter((e) => !e.leaving);
    if (owed.length === 0) continue;
    const by = sql`${agentMailItems.setAside}->'owedBy'`;
    await tx
      .update(agentMailItems)
      .set({
        setAside: sql`${agentMailItems.setAside}
          || jsonb_build_object('owedBy', coalesce(${by}, '[]') || ${JSON.stringify(chain)}::jsonb)`,
      })
      .where(
        inArray(
          agentMailItems.id,
          owed.map((e) => e.id),
        ),
      );
  }
}

/**
 * Whether a run an email started goes no further: a move to Spam ended it, or what it goes back to is hidden, or was
 * given to a run of its own since (`answerAgain`). One woken since the move is ended here, so its email is answered anew
 * once it is back.
 */
export async function mailSetAside(
  db: Database,
  run: { id: string; orgId: string; triggerMessageId: string },
  { messageId }: NonNullable<MailRoot["mail"]>,
): Promise<boolean> {
  if (await isCut(db, run.id)) return true;
  const over = async (tx: Executor) => {
    const [begin] = await tx
      .select({ channelId: messages.channelId, deletedAt: messages.deletedAt })
      .from(messages)
      .where(and(eq(messages.orgId, run.orgId), eq(messages.id, messageId)));
    if (!begin || begin.deletedAt) return begin !== undefined;
    if (run.triggerMessageId === messageId) return false;
    const before = (await runChain(tx, run.orgId, run.id))?.runIds.slice(1) ?? [];
    const [anew] = await tx
      .select({ id: messages.id })
      .from(messages)
      .where(
        and(
          eq(messages.orgId, run.orgId),
          eq(messages.channelId, begin.channelId),
          eq(messages.authorType, "app"),
          sql`${messages.meta}->'mail'->'insteadOf' ?| ${`{${before.join(",")}}`}::text[]`,
        ),
      )
      .limit(1);
    return anew !== undefined;
  };
  if (!(await over(db))) return false;
  return db.transaction(async (tx) => {
    await lockWorkspaceMail(tx, run.orgId);
    if (!(await over(tx))) return false;
    await cut(tx, run.orgId, eq(agentRuns.id, run.id));
    return true;
  });
}
