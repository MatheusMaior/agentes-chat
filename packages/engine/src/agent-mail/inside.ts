import { and, type Executor, eq, ne, or, rowsOf, type SQL, schema, sql } from "@agenteschat/db";
import type { MailRoot } from "../authority";
import { NOTHING_INSIDE } from "../tools/run-policy";
import { quotedUntrusted } from "../untrusted";
import { teammatesAt } from "./ingest";

const { agentMailItems, agentMailThreads, agentQuestions, agentRunSteps, agentRuns, approvals, messages } = schema;

type RunMail = NonNullable<MailRoot["mail"]>;

/** The emails a run answers: those it was given, and the one behind a run a follow-up woke. All are of one thread. */
const emailsOf = (runId: string, itemId: string) => sql`(select i.id, i.thread_id, i.from_address
  from ${agentMailItems} i where i.direction = 'in' and (i.id = ${itemId}::uuid or i.run_id = ${runId}::uuid)
    and i.thread_id = (select o.thread_id from ${agentMailItems} o where o.id = ${itemId}::uuid))`;

/** What was given to a run holds nothing from inside: an email, or its own follow-up, which a run that does can't set. */
const CLEAN_MESSAGE = sql`((m.author_type = 'app' and m.meta ? 'mail')
  or (m.author_type = 'agent' and m.meta->'notice'->>'kind' = 'follow_up'))`;

/**
 * An email of the agent's that may say something from inside: every one but what an outsider's run answered an email it
 * was given with, asking nobody, as such a run then held nothing (`holdsInside`). A chat's run or a member's reads
 * freely and often asks nobody before it writes, whoever is outside by now. Of a run that something else woke, a
 * follow-up of either, or that is gone, nobody can tell. Nor of one with a step not marked `nothingInside`: before
 * steps were marked, an answer left by itself also after a read that a person approved.
 */
export const MAY_SAY_INSIDE = sql`(${agentMailItems.approvalId} is not null or not exists (select 1
  from ${agentMailItems} q join ${agentRuns} r on r.id = q.run_id
    join ${messages} m on m.org_id = r.org_id and m.id = r.trigger_message_id
  where q.id = ${agentMailItems.answersId} and q.run_id = ${agentMailItems.runId}
    and m.meta ? 'mail' and not (m.meta->'mail' ? 'memberId')
    and not exists (select 1 from ${agentRunSteps} s where s.run_id = r.id and s.kind = 'tool_result'
      and s.data->>'nothingInside' is distinct from 'true')))`;

/**
 * Whether a run a stranger's email started (`strangerMail`) may hold something from inside the workspace, read from what
 * is stored at the moment something would leave. All that isn't proven to hold nothing counts. In the order asked below:
 *
 * - what started it is neither an email nor its follow-up (it goes on with another run's work, or a colleague asks it);
 * - the email behind it was a member's, whose run reads freely, until somebody outside came in;
 * - it was given a message that is neither, or a result landed in its room;
 * - a tool answered it and its step isn't marked `nothingInside`;
 * - a person answered what it asked (`ask_user`): from then on, as a computer brain may still be in the turn it asked in;
 * - a person wrote a note with a decision, or an approved action began of which no step may tell;
 * - an email it would send was refused or expired, or an answer to one of its emails was refused in any run: the same
 *   answer in other words would pass by who said no;
 * - it may read an email that somebody outside in the conversation did not get (`keptFromSome`).
 */
export async function holdsInside(
  db: Executor,
  { orgId, runId }: { orgId: string; runId: string },
  { itemId, messageId }: RunMail,
): Promise<boolean> {
  const clean = sql.join(
    [...NOTHING_INSIDE].map((name) => sql`${name}`),
    sql`, `,
  );
  const mine = emailsOf(runId, itemId);
  const own = (names: SQL) => sql`(a.connection_id is null and a.tool in (${names}))`;
  const [row] = rowsOf<{ inside: boolean }>(
    await db.execute(sql`with r as (select org_id, agent_id, channel_id, created_at, trigger_message_id, pending_message_ids
        from ${agentRuns} where org_id = ${orgId}::uuid and id = ${runId}::uuid),
      mine as ${mine},
      given(id) as (select r.trigger_message_id from r union all select unnest(r.pending_message_ids) from r
        union all select jsonb_array_elements_text(s.data->'steeredMessageIds')::uuid from ${agentRunSteps} s
          where s.run_id = ${runId}::uuid and jsonb_typeof(s.data->'steeredMessageIds') = 'array')
      select (not exists (select 1 from r)
        or exists (select 1 from given where not exists (select 1 from ${messages} m
          where m.org_id = ${orgId}::uuid and m.id = given.id and ${CLEAN_MESSAGE}))
        or exists (select 1 from ${messages} m where m.org_id = ${orgId}::uuid and m.id = ${messageId}::uuid
          and m.meta->'mail' ? 'memberId')
        or exists (select 1 from r join ${messages} m on m.org_id = r.org_id and m.channel_id = r.channel_id
          and m.created_at >= r.created_at
          where (m.meta ? 'notice' or m.meta ? 'machineTask' or m.meta ? 'machineAccess') and not ${CLEAN_MESSAGE})
        or exists (select 1 from ${agentRunSteps} s where s.run_id = ${runId}::uuid and s.kind = 'tool_result'
          and s.data->>'nothingInside' is distinct from 'true')
        or exists (select 1 from ${agentQuestions} q where q.run_id = ${runId}::uuid and q.status = 'answered')
        or exists (select 1 from ${approvals} a where a.run_id = ${runId}::uuid and a.status in ('approved', 'refused')
          and (coalesce(a.reason, '') <> ''
            or (a.status = 'approved' and a.executed_at is not null and not ${own(clean)})))
        or exists (select 1 from ${approvals} a where a.run_id = ${runId}::uuid and a.status in ('refused', 'expired')
          and ${own(sql`'mail_own_reply', 'mail_own_send'`)})
        or exists (select 1 from ${approvals} a where a.org_id = ${orgId}::uuid and a.agent_id = (select r.agent_id from r)
          and a.status = 'refused' and ${own(sql`'mail_own_reply'`)}
          and lower(a.params->>'email_id') in (select mine.id::text from mine))) as inside`),
  );
  return row?.inside !== false || (await keptFromSome(db, { orgId, runId }, itemId));
}

/**
 * Whether an email of the workspace's that a run may have read is kept from somebody outside who takes part in its
 * conversation. What they all got can't be led out by one of them, nor by an answer to any of them. The workspace's are
 * what a member or a colleague agent wrote, the email it answers too, in a run for one of them also what somebody else
 * with an account wrote, which no other outsider ever sees (`forWriterOf`), and what the agent wrote that may say something
 * from inside (`MAY_SAY_INSIDE`), in every conversation of the provider's thread, whatever became of it: a run is given
 * emails by its room's history and above the one it answers, not by `mail_own_read` alone. The one thing taken for
 * unread is what no outsider's run is ever given: the workspace's own words, unless to that person (`forWriterOf`).
 */
async function keptFromSome(
  db: Executor,
  { orgId, runId }: { orgId: string; runId: string },
  itemId: string,
): Promise<boolean> {
  const ofThread = eq(agentMailThreads.id, agentMailItems.threadId);
  const given = await db
    .select({ item: agentMailItems, thread: agentMailThreads })
    .from(agentMailItems)
    .innerJoin(agentMailThreads, ofThread)
    .where(and(eq(agentMailItems.direction, "in"), or(eq(agentMailItems.id, itemId), eq(agentMailItems.runId, runId))));
  const answered = given.find(({ item }) => item.id === itemId);
  if (!answered) return true;
  const { thread } = answered;
  const mine = given.filter((g) => g.thread.id === thread.id).map(({ item }) => item);
  const readsAll = mine.some((item) => item.verified && item.internal);
  const accounts = new Set(mine.flatMap(({ memberId }) => memberId ?? []));
  const emails = await db
    .select({
      threadId: agentMailItems.threadId,
      direction: agentMailItems.direction,
      state: agentMailItems.state,
      from: agentMailItems.fromAddress,
      to: agentMailItems.toAddresses,
      cc: agentMailItems.ccAddresses,
      bcc: agentMailItems.bccAddresses,
      internal: agentMailItems.internal,
      memberId: agentMailItems.memberId,
      maySay: sql<boolean>`${MAY_SAY_INSIDE}`,
    })
    .from(agentMailItems)
    .innerJoin(agentMailThreads, ofThread)
    .where(
      and(
        eq(agentMailThreads.agentId, thread.agentId),
        eq(agentMailThreads.providerThreadId, thread.providerThreadId),
        // One a person moved to Spam may have been read before.
        or(ne(agentMailItems.state, "held"), sql`${agentMailItems.setAside} ? 'was'`),
      ),
    );
  type Email = (typeof emails)[number];
  const got = ({ state, from, to, cc, bcc }: Email) =>
    state === "failed" ? [] : [from ?? "", ...to, ...cc, ...bcc].filter(Boolean);
  const here = [...new Set(emails.filter((e) => e.threadId === thread.id).flatMap(got))];
  const { inside } = await teammatesAt(db, orgId, here);
  const outsiders = here.filter((address) => !inside.has(address));
  return emails.some(
    (e) =>
      (e.direction === "in" ? e.internal || (readsAll && e.memberId !== null) : e.maySay) &&
      (readsAll || !e.internal || accounts.has(e.memberId ?? "")) &&
      // Somebody outside took part whom no header names.
      (outsiders.length === 0 ? thread.outsider : !outsiders.every((address) => got(e).includes(address))),
  );
}

const EARLIER_EMAILS = 10;
const LEFT_BECAUSE = {
  waiting: "another run of yours has it and waits for a person. Don't answer it.",
  refused: "a person did not let your answer go. Don't answer it again unless this email asks something new.",
  expired: "nobody decided about your answer in time. If they still want it, answer it with this one.",
} as const;

/**
 * What a run a stranger's email started is told of the agent's other runs in its conversation: which earlier emails of
 * whoever it answers have no answer, and why. Never what those runs asked for: which card and how many could spell out
 * what the workspace holds, one question at a time. An email is listed for having been given to a run, whatever that
 * run's model did with it. Null: none.
 */
export async function earlierEmails(
  db: Executor,
  { orgId, id: runId }: { orgId: string; id: string },
  { itemId }: Pick<RunMail, "itemId">,
): Promise<string | null> {
  const rows = rowsOf<{ at: string | Date; subject: string | null; why: keyof typeof LEFT_BECAUSE }>(
    await db.execute(sql`with mine as ${emailsOf(runId, itemId)}
      select * from (select e.at, e.subject, case
          when exists (select 1 from ${approvals} a join ${agentRuns} r on r.id = a.run_id
            where a.run_id = e.run_id and r.status in ('waiting_approval', 'waiting_input')
              and (a.status = 'pending' or (a.status = 'approved' and a.result is null and a.run_at is null)))
            or exists (select 1 from ${agentQuestions} q where q.run_id = e.run_id and q.status = 'open') then 'waiting'
          else (select a.status::text from ${approvals} a
            where a.org_id = ${orgId}::uuid and a.agent_id = e.agent_id and a.tool = 'mail_own_reply'
              and a.connection_id is null and lower(a.params->>'email_id') = e.id::text
            order by a.created_at desc limit 1) end as why
        from ${agentMailItems} e
        where e.direction = 'in' and e.state <> 'held' and e.run_id is not null
          and e.thread_id in (select mine.thread_id from mine) and e.id not in (select mine.id from mine)
          and e.from_address in (select mine.from_address from mine)
          and not exists (select 1 from ${agentMailItems} o
            where o.thread_id = e.thread_id and o.answers_id = e.id and o.direction = 'out' and o.state <> 'failed')) x
      where x.why in ('waiting', 'refused', 'expired') order by x.at limit ${EARLIER_EMAILS}`),
  );
  if (rows.length === 0) return null;
  return [
    "# Earlier emails of theirs with no answer",
    ...rows.map(
      (r) => `- ${new Date(r.at).toISOString()}, ${quotedUntrusted(r.subject ?? "", 200)}: ${LEFT_BECAUSE[r.why]}`,
    ),
    "Answer only what is new, and say nothing of who decides or what waits.",
  ].join("\n");
}
