import type { PubSub } from "@agenteschat/adapters";
import { and, asc, type Executor, eq, isNull, rowsOf, schema, sql } from "@agenteschat/db";
import { confidentialThreadSql, isConfidential } from "./confidential";
import { publishChannelEvent } from "./events";
import { FOLLOW_UP_JOB } from "./follow-through";
import { handOffRequest, insertMessage, type PostedMessage } from "./messages";
import { type ArtifactLink, withArtifacts } from "./run-tools";
import type { AgentRun } from "./runs";
import { runStretchOf } from "./stretch";

/**
 * A run that answered in a thread of its own (`reply_in_thread`: under the message that asked it in a channel that
 * replies in threads, ADR 0214) ended done, and nothing there waits: no run at work or waiting, no open question, no
 * pending approval, no open request to another agent, no return (`follow_up`) still to come. The thread closes itself,
 * as "Fechar" does but by nobody (`closed_by` null), and anyone's reply reopens it. A thread a person started with
 * "Responder" is never the run's own (its runs answer there without `reply_in_thread`), nor is a mission's, a work's or
 * a background run's. The apps hear it at once. Returns the thread that closed.
 */
export async function closeDoneTurnThread(
  db: Executor,
  pubsub: PubSub | undefined,
  runId: string,
): Promise<{ channelId: string; threadId: string } | null> {
  const [row] = rowsOf<{ channel_id: string; root_message_id: string }>(
    await db.execute(sql`with r as (
        select r.org_id, r.channel_id, r.thread_root_id from agent_runs r
        join channels c on c.id = r.channel_id and c.kind = 'channel'
        where r.id = ${runId}::uuid and r.status = 'done' and r.reply_in_thread and r.work_id is null
          and not r.background
      ), quiet as (
        select r.* from r
        where exists (select 1 from messages t where t.org_id = r.org_id and t.channel_id = r.channel_id
            and t.thread_id = r.thread_root_id and t.deleted_at is null)
          and not exists (select 1 from agent_runs o where o.org_id = r.org_id and o.thread_root_id = r.thread_root_id
            and o.id <> ${runId}::uuid and o.status in ('queued', 'running', 'waiting_approval', 'waiting_input'))
          and not exists (select 1 from agent_questions q where q.org_id = r.org_id and q.thread_id = r.thread_root_id
            and q.status = 'open' and q.expires_at > now())
          and not exists (select 1 from approvals a where a.org_id = r.org_id and a.thread_root_id = r.thread_root_id
            and a.status = 'pending')
          and not exists (select 1 from agent_consultations hc join agent_runs ar on ar.id = hc.asker_run_id
            where hc.org_id = r.org_id and hc.status = 'open' and ar.org_id = r.org_id
              and ar.thread_root_id = r.thread_root_id)
          and not exists (select 1 from messages fm where fm.org_id = r.org_id and fm.channel_id = r.channel_id
            and fm.thread_id = r.thread_root_id and fm.meta->'notice'->>'kind' = 'follow_up'
            and exists (select 1 from outbox o where o.kind = ${FOLLOW_UP_JOB} and o.status in ('pending', 'processing')
              and o.payload->>'messageId' = fm.id::text))
      )
      insert into threads (id, org_id, channel_id, root_message_id, state, closed_at)
      select gen_random_uuid(), org_id, channel_id, thread_root_id, 'closed', now() from quiet
      on conflict (org_id, root_message_id) do update set state = 'closed', closed_by = null, closed_at = now(),
        resolved_suggested_at = null, updated_at = now()
        where threads.state = 'open'
      returning channel_id, root_message_id`),
  );
  if (!row) return null;
  const closed = { channelId: row.channel_id, threadId: row.root_message_id };
  if (pubsub)
    await publishChannelEvent(pubsub, { type: "thread.updated", ...closed, change: "closed", state: "closed" });
  return closed;
}

/**
 * The reports already shown in this thread for a hand-off and its delegates. Never copy from the agents' private
 * messages or consultation answers. A nested hand-off can end after its lead has already posted the lead's part.
 */
async function reportsOf(tx: Executor, run: AgentRun, askerRunId: string) {
  const { agentWorks, agents, messages } = schema;
  return tx
    .select({ message: messages, handle: agents.handle })
    .from(agentWorks)
    .innerJoin(messages, and(eq(messages.orgId, agentWorks.orgId), eq(messages.id, agentWorks.resultMessageId)))
    .innerJoin(agents, eq(agents.id, agentWorks.agentId))
    .where(
      and(
        eq(agentWorks.orgId, run.orgId),
        eq(agentWorks.channelId, run.channelId),
        eq(agentWorks.handedThreadId, run.threadRootId),
        eq(agentWorks.how, "handed"),
        eq(agentWorks.status, "done"),
        eq(messages.channelId, run.channelId),
        eq(messages.threadId, run.threadRootId),
        isNull(messages.deletedAt),
        sql`${messages.meta} ? 'handedReport'`,
        sql`${agentWorks.consultationId} in (with recursive hand_off as (
        select c.id, c.target_run_id from agent_consultations c
          where c.org_id = ${run.orgId}::uuid and c.asker_run_id = ${askerRunId}::uuid and c.asker_agent_id = ${run.agentId}::uuid
        union
        select c.id, c.target_run_id from agent_consultations c join hand_off h on h.target_run_id = c.asker_run_id
          where c.org_id = ${run.orgId}::uuid
      ) select id from hand_off)`,
      ),
    )
    .orderBy(asc(agentWorks.createdAt), asc(agentWorks.id));
}

/**
 * A hand-off moved the turn out of the main timeline (ADR 0095; only threads made before its 2026-12-15 addendum,
 * since a hand-off no longer moves a turn). Keep its progress and cards in that thread.
 * Once the agent answers the returned result, show just the answer back under the person's request as well.
 * When no relay is needed the delegates' own reports are the result. Do this in the transaction that closes the
 * run or claims the reports, so a retry can never send it twice.
 */
export async function postHandOffResult(
  tx: Executor,
  run: AgentRun,
  source: { reply: PostedMessage | null } | { reportsFor: string },
) {
  // A coordinator can move to long work after handing off. Its report still belongs to the original
  // request. A routine or a work's own thread never has that marked request as its destination.
  if (!run.replyInThread || run.background) return null;
  const reply = "reply" in source ? source.reply : null;
  const answer = reply?.meta.bodyCode === "no_reply" || reply?.meta.bodyCode === "no_reply_limit" ? null : reply;
  if (
    reply &&
    (reply.threadId !== run.threadRootId ||
      reply.channelId !== run.channelId ||
      isConfidential(reply.meta) ||
      reply.meta.stepLimit)
  )
    return null;
  const replyTo = await handOffRequest(tx, run.orgId, run.channelId, run.threadRootId);
  if (!replyTo) return null;

  // The first "I asked" is also a run's closing message. Only a turn that actually read the return counts, whether
  // that return started the turn or joined it while it worked (including before an approval or a restart).
  // On a pass, only a notice with a report already posted in the person's thread (refs.home) can stand in.
  const returned =
    "reportsFor" in source
      ? sql`select ${source.reportsFor}::uuid as asker_run_id`
      : sql`select (n.meta->'notice'->'refs'->>'runId')::uuid as asker_run_id from messages n
        where n.org_id = ${run.orgId}::uuid and n.channel_id = ${run.channelId}::uuid
          and n.thread_id = ${run.threadRootId}::uuid and n.author_agent_id = ${run.agentId}::uuid
          and n.deleted_at is null and n.meta->'notice'->>'kind' = 'consult_reply'
          ${answer ? sql`` : sql`and n.meta->'notice'->'refs'->>'home' = '1'`}
          and (n.id = ${run.triggerMessageId}::uuid or n.id in (
            select jsonb_array_elements_text(s.data->'steeredMessageIds')::uuid from agent_run_steps s
            where s.org_id = ${run.orgId}::uuid and s.run_id = ${run.id}::uuid and s.kind = 'context'
              and s.data ? 'steeredMessageIds'))
        order by n.created_at desc, n.id desc limit 1`;
  const [ready] = rowsOf<{ asker_run_id: string }>(
    await tx.execute(sql`
      select h.asker_run_id from (${returned}) h
      where not ${confidentialThreadSql(sql`${run.orgId}::uuid`, sql`${run.threadRootId}::uuid`)}
        and not exists (select 1 from agent_runs r join agent_consultations c on c.org_id = r.org_id and c.asker_run_id = r.id
          where r.org_id = ${run.orgId}::uuid and r.channel_id = ${run.channelId}::uuid
            and r.thread_root_id = ${run.threadRootId}::uuid and r.agent_id = ${run.agentId}::uuid
            and (c.status = 'open' or c.reported_at is null))`),
  );
  if (!ready) return null;

  // The original holds the actions and other interactive cards. One final report keeps its author. Several come
  // back together, each credited, in one reply from the coordinator without asking any agent to rewrite them.
  const parts: { message: PostedMessage; handle: string }[] = answer
    ? [{ message: answer, handle: "" }]
    : await reportsOf(tx, run, ready.asker_run_id);
  const first = parts[0]?.message;
  if (!first || parts.some(({ message }) => isConfidential(message.meta))) return null;
  const single = parts.length === 1;
  const body = parts
    .map(({ message, handle }) => {
      const text = [...(message.before ?? []), message].map((part) => part.body).join("\n\n");
      return single ? text : `**${handle}**\n${text}`;
    })
    .join("\n\n");
  const files = parts.flatMap(({ message }) =>
    Array.isArray(message.meta.artifacts) ? (message.meta.artifacts as ArtifactLink[]) : [],
  );
  const artifacts = withArtifacts(undefined, files);
  return insertMessage(tx, {
    orgId: run.orgId,
    channelId: run.channelId,
    author: {
      type: "agent",
      agentId: single && first.authorAgentId ? first.authorAgentId : run.agentId,
      // A separate message for the person. Both apps fold messages with the delegate's run id into the
      // exchange. Keep that link on the original and apply the coordinator's confidentiality guard here.
      runId: null,
      forRunId: run.id,
      stretchId: runStretchOf(run),
      hop: single ? first.hop : run.hop,
    },
    body,
    meta: {
      replyTo,
      handOffResult: { fromMessageId: first.id },
      ...(artifacts.length ? { artifacts } : {}),
      ...(single && first.meta.media ? { media: first.meta.media } : {}),
      ...(parts.some(({ message }) => message.meta.readOutside === true) ? { readOutside: true } : {}),
    },
  });
}
