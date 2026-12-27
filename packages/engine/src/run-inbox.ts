import type { PubSub } from "@agenteschat/adapters";
import {
  and,
  asc,
  type Database,
  type Executor,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  or,
  rowsOf,
  schema,
  sql,
} from "@agenteschat/db";
import { earlierEmails } from "./agent-mail/inside";
import { lockWorkspaceMail } from "./agent-mail/limits";
import { readsOfRun } from "./agents-dm-reads";
import { scalarParams } from "./approvals";
import { mailFed, runAuthorityById, strangerMail } from "./authority";
import { callAskBehind } from "./calls/asked";
import { type MessageChange, untoldChanges } from "./changed-messages";
import { getChannelCached } from "./context";
import { mayJoin, type RunTrigger, startOrJoinRun, writerFor } from "./dispatch";
import { isAgentOnlyDm } from "./dms";
import { publishChannelEvent } from "./events";
import { cutText } from "./format";
import { wordsGone } from "./forwarded";
import type { Message } from "./messages";
import { callAskOf } from "./notices";
import { readThreadOf } from "./outsider";
import { replyPolicyFor, stripSentinel } from "./reply-policy";
import { isMailRoomKey } from "./routine-brief";
import { holdsMessages } from "./run-hold";
import type { StoredTranscript } from "./run-resume";
import { inChannelRun } from "./run-scope";
import { type AgentRun, addRunStep, BOUNDARY_IN_FLIGHT, longWaitOf, replyThreadOf } from "./runs";

const {
  agentConsultations,
  agentMailItems,
  agentRunSteps,
  agentRuns,
  agentWorks,
  agents,
  approvals,
  channels,
  messages,
  users,
} = schema;

/**
 * A run's inbox (`agent_runs.pending_message_ids`): messages sent to the agent's conversation while
 * the run is active (one active run per agent and conversation), read at its next step. The rule
 * that makes delivery safe: a message is only ever queued on a run that is still active, and when
 * a run ends (done, failed, canceled, interrupted) whatever it hasn't read goes to a run of its own.
 * Nothing sent to an agent is dropped (unless it was archived, or the code session it was sent in closed), nor left
 * on a dead run; the sweeper is the safety net.
 */
export const ACTIVE_RUN_STATUSES = ["queued", "running", "waiting_approval", "waiting_input"] as const;

/** One copy even when a request withdrawal and steer_work both pass on the same message. */
export const appendToWorkInbox = (id: string) =>
  sql`case when ${id}::uuid = any(${agentRuns.pendingMessageIds})
    or exists (select 1 from ${messages} m where m.org_id = ${agentRuns.orgId} and m.id = ${id}::uuid
      and m.meta->'steeredRunIds' ? ${agentRuns.id}::text)
    then ${agentRuns.pendingMessageIds} else array_append(${agentRuns.pendingMessageIds}, ${id}::uuid) end`;

/** Record the destination in the same transaction as the delivery. The worker reads the change as part
 * of its job. An unfinished part still gets its own follow-up at the end. */
export async function markPassedOn(tx: Executor, orgId: string, id: string, workId: string, runId?: string) {
  const work = sql`jsonb_set(${messages.meta}, '{steeredWorkIds}',
    (coalesce(${messages.meta}->'steeredWorkIds', '[]'::jsonb) - ${workId}::text) || jsonb_build_array(${workId}::text))`;
  await tx
    .update(messages)
    .set({
      meta: runId
        ? sql`jsonb_set(${work}, '{steeredRunIds}',
          (coalesce(${messages.meta}->'steeredRunIds', '[]'::jsonb) - ${runId}::text) || jsonb_build_array(${runId}::text))`
        : work,
    })
    .where(and(eq(messages.orgId, orgId), eq(messages.id, id)));
}

/**
 * Why a run's unread messages were handed on (kept on the run's trail). `held`: the run waits on
 * something a message can't move (an approval, a secret, a mission's decision: `holdsMessages`).
 */
export const RELEASE_REASONS = ["done", "failed", "canceled", "interrupted", "swept", "held"] as const;
export type ReleaseReason = (typeof RELEASE_REASONS)[number];

/** Whether one of these messages (a run's unread ones) is a person's, not deleted: someone wrote, not an event. */
export async function personAmong(db: Executor, orgId: string, ids: string[]): Promise<boolean> {
  if (ids.length === 0) return false;
  const [row] = await db
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.orgId, orgId),
        inArray(messages.id, ids),
        eq(messages.authorType, "person"),
        isNull(messages.deletedAt),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/**
 * The message a person stopped this run to send ("Parar e mandar" to a computer brain, whose turn can't be cut
 * halfway), or null when the run was stopped for itself (the stop button, a plain "stop"). Such a stop is no stop
 * to the person: they sent a message and the agent goes on with it, so nothing in the conversation says "stopped".
 * One message may stop several runs (every agent at work it was sent into): it lists them all.
 */
export async function stoppedToSend(
  db: Executor,
  run: Pick<AgentRun, "id" | "orgId" | "channelId" | "createdAt">,
): Promise<{ id: string; createdAt: Date } | null> {
  const [sent] = await db
    .select({ id: messages.id, createdAt: messages.createdAt })
    .from(messages)
    .where(
      and(
        eq(messages.orgId, run.orgId),
        eq(messages.channelId, run.channelId),
        gte(messages.createdAt, run.createdAt),
        sql`${messages.meta}->'stoppedRunIds' @> to_jsonb(${run.id}::text)`,
      ),
    )
    .limit(1);
  return sent ?? null;
}

/**
 * Queues a message on a run, only while the run is still active (status-guarded: a run that ended
 * meanwhile is never appended to). Idempotent. False: the run ended; the caller starts a run instead.
 */
export async function queueOnRun(tx: Executor, runId: string, messageId: string): Promise<boolean> {
  const queued = await tx
    .update(agentRuns)
    .set({
      pendingMessageIds: sql`case when ${messageId}::uuid = any(${agentRuns.pendingMessageIds})
        then ${agentRuns.pendingMessageIds} else array_append(${agentRuns.pendingMessageIds}, ${messageId}::uuid) end`,
      updatedAt: new Date(),
    })
    .where(and(eq(agentRuns.id, runId), inArray(agentRuns.status, [...ACTIVE_RUN_STATUSES])))
    .returning({ id: agentRuns.id });
  return queued.length > 0;
}

/**
 * Keeps a message for after the run's task (`afterMessageIds`), never read by its steps, only while the run is still
 * active: its end hands it on to a run of its own (`takeToHandOn`). Idempotent. False: the run ended.
 */
export async function waitOnRun(
  tx: Executor,
  runId: string,
  messageId: string,
  statuses: readonly AgentRun["status"][] = ACTIVE_RUN_STATUSES,
): Promise<boolean> {
  const kept = await tx
    .update(agentRuns)
    .set({
      afterMessageIds: sql`case when ${messageId}::uuid = any(${agentRuns.afterMessageIds})
        then ${agentRuns.afterMessageIds} else array_append(${agentRuns.afterMessageIds}, ${messageId}::uuid) end`,
      updatedAt: new Date(),
    })
    .where(and(eq(agentRuns.id, runId), inArray(agentRuns.status, [...statuses])))
    .returning({ id: agentRuns.id });
  return kept.length > 0;
}

/**
 * A separate request sent while the run works (ADR 0112 addendum, `steerHandling` `queue`): out of what its steps read
 * and kept for after its task (`afterMessageIds`), only while it is still unread and the run running. Every ending
 * hands it on with the unread messages (`takeToHandOn`): a run of its own, its own answer. False: read already, or
 * the run no longer works.
 */
export async function queueAfterRun(db: Executor, runId: string, messageId: string): Promise<boolean> {
  const moved = await db
    .update(agentRuns)
    .set({
      pendingMessageIds: sql`array_remove(${agentRuns.pendingMessageIds}, ${messageId}::uuid)`,
      afterMessageIds: sql`array_append(${agentRuns.afterMessageIds}, ${messageId}::uuid)`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(agentRuns.id, runId),
        eq(agentRuns.status, "running"),
        sql`${messageId}::uuid = any(${agentRuns.pendingMessageIds})`,
      ),
    )
    .returning({ id: agentRuns.id });
  return moved.length > 0;
}

/**
 * A message that went into the run's task but isn't for its agent (`steerHandling` `elsewhere`, ADR 0112 addendum of
 * 2026-11-19): out of its inbox while still unread, and out of the message's `steeredRunIds`, so nothing reads it as
 * sent to that run (a reload's receipts, who wrote into the run, the router's history). False: read already, or the
 * run no longer takes messages.
 */
export async function releaseFromRun(
  db: Database,
  run: Pick<AgentRun, "id" | "orgId">,
  message: { id: string; createdAt: Date },
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const released = await tx
      .update(agentRuns)
      .set({
        pendingMessageIds: sql`array_remove(${agentRuns.pendingMessageIds}, ${message.id}::uuid)`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(agentRuns.id, run.id),
          inArray(agentRuns.status, [...ACTIVE_RUN_STATUSES]),
          sql`${message.id}::uuid = any(${agentRuns.pendingMessageIds})`,
        ),
      )
      .returning({ id: agentRuns.id });
    if (released.length === 0) return false;
    const runs = sql`coalesce(${messages.meta}->'steeredRunIds', '[]'::jsonb) - ${run.id}::text`;
    await tx
      .update(messages)
      .set({
        meta: sql`case when jsonb_array_length(${runs}) = 0 then ${messages.meta} - 'steeredRunIds'
          else jsonb_set(${messages.meta}, '{steeredRunIds}', ${runs}) end`,
      })
      .where(and(eq(messages.orgId, run.orgId), eq(messages.id, message.id), sentSince(message)));
    return true;
  });
}

/** Bounds a statement on one message to its month's partition (its date in the app is the database's, cut to ms). */
const sentSince = (message: { createdAt: Date }) =>
  gte(messages.createdAt, new Date(message.createdAt.getTime() - 1000));

/**
 * Marks a message whose triage is under way (`meta.triage`, ADR 0112 addendum of 2026-11-19): a run's step waits for
 * it a moment (`takeInbox`, `unreadNow` with `awaitTriage`) instead of reading first what may be for someone else. Cleared
 * when the judge answers.
 */
export async function markTriage(db: Executor, message: Pick<Message, "id" | "orgId" | "createdAt">, on: boolean) {
  await db
    .update(messages)
    .set({ meta: on ? sql`${messages.meta} || '{"triage":true}'::jsonb` : sql`${messages.meta} - 'triage'` })
    .where(and(eq(messages.orgId, message.orgId), eq(messages.id, message.id), sentSince(message)));
}

/**
 * How long a run waits at most for the triage of a message in its inbox (`markTriage`, ADR 0112 addendum of
 * 2026-11-19), counted from the message's send: it may be for someone else (`releaseFromRun`), and a step that took it
 * first would answer it. The judge answers in about a second; past this, the run reads it as before.
 */
export const TRIAGE_GRACE_MS = 2_000;
const TRIAGE_POLL_MS = 150;

/**
 * SQL, read beside a run's inbox: one of its messages is under triage (`meta.triage`), sent less than
 * `TRIAGE_GRACE_MS` ago on the database's clock (a triage that never ended holds nothing longer).
 */
const underTriage = sql<boolean>`exists (select 1 from ${messages} tm where tm.org_id = ${agentRuns.orgId}
  and tm.id = any(${agentRuns.pendingMessageIds}) and tm.meta ? 'triage'
  and tm.created_at > clock_timestamp() - ${`${TRIAGE_GRACE_MS} milliseconds`}::interval)`;

/**
 * Takes the run's unread messages (the inbox is emptied): the executor reads them, or hands them on. What waits for
 * after the task (`afterMessageIds`) stays: only an ending hands it on. `awaitTriage`: while one of them is under
 * triage, it waits for it (at most `TRIAGE_GRACE_MS`), in the same read, so nothing under triage costs no statement.
 */
export const takeInbox = async (db: Executor, runId: string, options: { awaitTriage?: boolean } = {}) =>
  (await takeUnread(db, runId, options)).ids;

/** `takeInbox`, and with `changes`, in the same read, what changed of the messages the run read (`untoldChanges`, `inContext`). */
export async function takeUnread(
  db: Executor,
  runId: string,
  options: { awaitTriage?: boolean; changes?: boolean; inContext?: string[] } = {},
): Promise<{ ids: string[]; changes: MessageChange[] }> {
  const deadline = Date.now() + TRIAGE_GRACE_MS;
  for (;;) {
    const taken = await db.transaction(async (tx) => {
      const [row] = await tx
        .select({
          pending: agentRuns.pendingMessageIds,
          triaging: options.awaitTriage ? underTriage : sql`false`,
          changes: options.changes ? untoldChanges(options.inContext) : sql<MessageChange[]>`'[]'::json`,
        })
        .from(agentRuns)
        .where(eq(agentRuns.id, runId))
        .for("update");
      const [ids, changes] = [row?.pending ?? [], row?.changes ?? []];
      if (ids.length === 0) return { ids, changes };
      if (row?.triaging && Date.now() < deadline) return null;
      await tx.update(agentRuns).set({ pendingMessageIds: [] }).where(eq(agentRuns.id, runId));
      return { ids, changes };
    });
    if (taken) return taken;
    await Bun.sleep(TRIAGE_POLL_MS);
  }
}

export { BOUNDARY_IN_FLIGHT };

/**
 * Puts what a tool boundary handed a turn and nobody confirmed back at the front of the run's inbox. Returns those ids.
 * `db` should be a transaction: the row is locked between the read and the move.
 */
export async function returnInFlight(db: Executor, runId: string): Promise<string[]> {
  // One statement: every turn's end calls this, and almost always nothing is in flight.
  const held = sql`${agentRuns.transcript} -> ${BOUNDARY_IN_FLIGHT}::text`;
  const rows = rowsOf<{ held: unknown }>(
    await db.execute(sql`with old as (
      select ${agentRuns.id} as id, ${held} as held from ${agentRuns}
      where ${agentRuns.id} = ${runId} and jsonb_typeof(${held}) = 'array' for update)
    update ${agentRuns}
    set pending_message_ids = array(select jsonb_array_elements_text(old.held)::uuid) || ${agentRuns.pendingMessageIds},
      transcript = ${agentRuns.transcript} - ${BOUNDARY_IN_FLIGHT}::text
    from old where ${agentRuns.id} = old.id
    returning old.held`),
  );
  const ids = rows[0]?.held;
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
}

/**
 * The run's unread messages as they are now, without taking them. `awaitTriage`: once none is under triage (at most
 * `TRIAGE_GRACE_MS`), in the same read.
 */
export async function unreadNow(db: Executor, runId: string, options: { awaitTriage?: boolean } = {}) {
  const deadline = Date.now() + TRIAGE_GRACE_MS;
  for (;;) {
    const [row] = await db
      .select({ pending: agentRuns.pendingMessageIds, triaging: options.awaitTriage ? underTriage : sql`false` })
      .from(agentRuns)
      .where(eq(agentRuns.id, runId));
    if (!row?.triaging || Date.now() >= deadline) return row?.pending ?? [];
    await Bun.sleep(TRIAGE_POLL_MS);
  }
}

/**
 * A run ended without reading some messages: they get a run of their own (the last person's
 * message is its trigger; it reads the conversation, so the earlier ones too), or join the agent's run already
 * active there. `exclude`: messages that need no answer (the one that asked it to stop). The app
 * hears `agent.run.redispatched`.
 * Returns the run that took them, or null when there was nothing to hand on.
 */
export async function releaseInbox(
  db: Database,
  pubsub: PubSub | undefined,
  run: Pick<
    AgentRun,
    "id" | "orgId" | "agentId" | "channelId" | "threadRootId" | "triggerMessageId" | "replyInThread" | "trigger"
  >,
  options: { reason: ReleaseReason; exclude?: string[] },
): Promise<{ runId: string; messageIds: string[] } | null> {
  const taken = await takeToHandOn(db, run).catch(() => [] as string[]);
  return handOn(db, pubsub, run, taken, options);
}

/**
 * Some messages queued on a run that holds them (`holdsMessages`: it waits on an approval, a secret, a
 * mission's decision) leave its inbox and get a run of their own, like an ending's (`releaseInbox`): the
 * agent answers now, the held run still waits for its decision. Those no longer queued there (read, or
 * already handed on) are left alone.
 */
export async function handOnMessages(
  db: Database,
  pubsub: PubSub | undefined,
  run: Pick<
    AgentRun,
    "id" | "orgId" | "agentId" | "channelId" | "threadRootId" | "triggerMessageId" | "replyInThread" | "trigger"
  >,
  messageIds: string[],
): Promise<{ runId: string; messageIds: string[] } | null> {
  if (messageIds.length === 0) return null;
  const taken = await takeToHandOn(db, run, messageIds);
  return handOn(db, pubsub, run, taken, { reason: "held" });
}

/**
 * Takes unread messages out of a run's inbox (all of them, or those of `only` still there) to hand them on, what waits
 * for after its task included (`afterMessageIds`). A question or note from
 * another agent among them is no longer this run's to answer: its row waits on no run until the run that takes it
 * adopts it (`handOn`), and past its deadline it expires (ADR 0095).
 */
async function takeToHandOn(db: Database, run: Pick<AgentRun, "id" | "orgId">, only?: string[]) {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ pending: agentRuns.pendingMessageIds, after: agentRuns.afterMessageIds })
      .from(agentRuns)
      .where(eq(agentRuns.id, run.id))
      .for("update");
    const pending = row?.pending ?? [];
    const after = (row?.after ?? []).filter((id) => !pending.includes(id));
    const ids = [...pending, ...after].filter((id) => !only || only.includes(id));
    if (ids.length === 0) return [];
    await tx
      .update(agentRuns)
      .set({
        pendingMessageIds: pending.filter((id) => !ids.includes(id)),
        afterMessageIds: after.filter((id) => !ids.includes(id)),
      })
      .where(eq(agentRuns.id, run.id));
    await tx
      .update(agentConsultations)
      .set({ targetRunId: null })
      .where(
        and(
          eq(agentConsultations.orgId, run.orgId),
          inArray(agentConsultations.messageId, ids),
          eq(agentConsultations.targetRunId, run.id),
          eq(agentConsultations.status, "open"),
        ),
      );
    return ids;
  });
}

/**
 * The run just paused on something a message can't move (`holdsMessages`): what it hadn't read yet gets
 * a run of its own instead of waiting behind the decision. On a question for one person, only what others wrote does.
 * A no-op for any other pause. What was passed on to its background work stays: the work reads it once the decision
 * comes, or its end takes it (`endWork`).
 */
export async function releaseHeldInbox(db: Database, pubsub: PubSub | undefined, runId: string) {
  const [row] = await db.select().from(agentRuns).where(eq(agentRuns.id, runId));
  // What waits for after its task waits no longer behind the decision either (`releaseInbox` takes it).
  if (!row || row.pendingMessageIds.length + row.afterMessageIds.length === 0) return null;
  const kept = row.workId ? await passedOnTo(db, row.orgId, row.workId, row.pendingMessageIds) : [];
  if (!(await holdsMessages(db, row))) {
    const others = (await notForItsQuestion(db, row)).filter((id) => !kept.includes(id));
    const handed = await handOnMessages(db, pubsub, row, others);
    return (await releaseWaitingAsks(db, pubsub, row)) ?? handed;
  }
  if (kept.length === 0) return releaseInbox(db, pubsub, row, { reason: "held" });
  return handOnMessages(
    db,
    pubsub,
    row,
    row.pendingMessageIds.filter((id) => !kept.includes(id)),
  );
}

/**
 * What a run waiting on a question for one person hasn't read from anyone else, as a message sent now would be judged
 * (`startOrJoinRun`). A notice stays: it is this run's to read.
 */
async function notForItsQuestion(db: Database, run: AgentRun) {
  if (run.status !== "waiting_input") return [];
  const unread = await db
    .select()
    .from(messages)
    .where(
      and(
        eq(messages.orgId, run.orgId),
        inArray(messages.id, [...run.pendingMessageIds, ...run.afterMessageIds]),
        sql`${messages.meta}->'notice' is null`,
      ),
    );
  const others: string[] = [];
  for (const m of unread) if (await holdsMessages(db, run, await writerFor(db, m, run.agentId))) others.push(m.id);
  return others;
}

/**
 * What others asked out loud in the same call waits for the end of work under way (`startOrJoinRun`), not for a person's
 * answer or a plan's reset: a run parked on either lets it go. A wait of moments (a line for its computer) doesn't.
 */
async function releaseWaitingAsks(db: Database, pubsub: PubSub | undefined, run: AgentRun) {
  const moments = (run.transcript as StoredTranscript | null)?.waitingForBrain && !longWaitOf(run);
  if (run.status !== "waiting_input" || moments || run.afterMessageIds.length === 0) return null;
  if (!(await callAskBehind(db, run))) return null;
  const asks = await db
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.orgId, run.orgId),
        inArray(messages.id, run.afterMessageIds),
        sql`${messages.meta}->'notice'->>'kind' in ('call_ask', 'consult_reply')`,
      ),
    );
  return handOnMessages(
    db,
    pubsub,
    run,
    asks.map((m) => m.id),
  );
}

/** Of these messages, the ones passed on to that background work with `steer_work` (`meta.steeredWorkIds`). */
export async function passedOnTo(db: Executor, orgId: string, workId: string, ids: string[]) {
  if (ids.length === 0) return [];
  const rows = await db
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.orgId, orgId),
        inArray(messages.id, ids),
        sql`${messages.meta}->'steeredWorkIds' ? ${workId}::text`,
      ),
    );
  return rows.map((m) => m.id);
}

/** Another run's requests of the agent, asked in this one's conversation and not settled yet. */
const heldHereWhere = async (
  db: Executor,
  run: Pick<AgentRun, "id" | "orgId" | "agentId" | "channelId" | "threadRootId" | "triggerMessageId" | "replyInThread">,
) => {
  const threadId = await readThreadOf(db, run);
  return and(
    eq(approvals.orgId, run.orgId),
    eq(approvals.agentId, run.agentId),
    // Waiting for a person, or approved and waiting its turn behind a request asked before it (ADR 0182).
    or(
      eq(approvals.status, "pending"),
      and(eq(approvals.status, "approved"), isNull(approvals.result), isNull(approvals.runAt)),
    ),
    ne(agentRuns.id, run.id),
    inArray(agentRuns.status, ["waiting_approval", "waiting_input"]),
    or(eq(agentRuns.threadRootId, run.threadRootId), threadId ? undefined : inChannelRun(sql`${agentRuns}`)),
  );
};

/** Of those requests, the ones made for whom this run works for, in a room the agent shares with nobody (`readsOfRun`). */
async function forSameReader<T extends { runId: string | null }>(
  db: Executor,
  run: Pick<AgentRun, "id" | "orgId" | "channelId">,
  rows: T[],
): Promise<T[]> {
  const reads = rows.length > 0 ? await readsOfRun(db, run) : null;
  if (!reads) return rows;
  const mine = await Promise.all(rows.map((r) => r.runId !== null && reads.ofRun(r.runId)));
  return rows.filter((_, i) => mine[i]);
}

/**
 * What a run's new requests wait for once approved (`approvals.after_ids`, ADR 0182 addendum of 2026-11-24): the
 * requests `heldHere` tells it about that were asked before it started. A background run is told none.
 */
export async function heldHereIds(
  db: Executor,
  run: Pick<
    AgentRun,
    | "id"
    | "orgId"
    | "agentId"
    | "channelId"
    | "threadRootId"
    | "triggerMessageId"
    | "replyInThread"
    | "background"
    | "createdAt"
  >,
): Promise<string[]> {
  if (run.background) return [];
  const rows = await db
    .select({ id: approvals.id, runId: approvals.runId })
    .from(approvals)
    .innerJoin(agentRuns, eq(agentRuns.id, approvals.runId))
    .where(
      and(await heldHereWhere(db, run), eq(approvals.channelId, run.channelId), lt(approvals.createdAt, run.createdAt)),
    )
    .limit(50);
  return (await forSameReader(db, run, rows)).map((r) => r.id);
}

/**
 * What this agent's other runs in the same conversation still wait on (a person's approval). A run waiting
 * on a decision takes no new message (`holdsMessages`: the decision may take hours), so a message sent
 * meanwhile gets a run of its own: it must know what is already asked, so it neither asks for it again nor
 * restates it; and the held run, once it resumes, must know what its sibling asked meanwhile. The
 * conversation is the one `startOrJoinRun` finds a run by: its thread (a run asked in the main timeline
 * also answers the replies under its trigger), plus the main timeline for a run asked there. In an email's room, a
 * stranger's run hears only which of their emails have no answer (`earlierEmails`).
 */
export async function heldHere(
  db: Executor,
  run: Pick<AgentRun, "id" | "orgId" | "agentId" | "channelId" | "threadRootId" | "triggerMessageId" | "replyInThread">,
): Promise<string | null> {
  if (isMailRoomKey((await getChannelCached(db as Database, run.orgId, run.channelId))?.dmKey)) {
    const authority = await runAuthorityById(db, run.orgId, run.id);
    if (mailFed(authority) && strangerMail(authority)) return earlierEmails(db, run, authority.mail);
  }
  const held = await db
    .select({ title: approvals.title, params: approvals.params, status: approvals.status, runId: approvals.runId })
    .from(approvals)
    .innerJoin(agentRuns, eq(agentRuns.id, approvals.runId))
    // The card of a run in a room no person opens is in the DM of who decides.
    .where(
      and(
        await heldHereWhere(db, run),
        or(eq(approvals.channelId, run.channelId), eq(agentRuns.channelId, run.channelId)),
      ),
    )
    .orderBy(asc(approvals.createdAt))
    .limit(50);
  const rows = (await forSameReader(db, run, held)).slice(0, 10);
  if (rows.length === 0) return null;
  // What a stranger's run reads can be asked out of it, and nobody said yet that a held call's words may leave.
  const stranger = strangerMail(await runAuthorityById(db, run.orgId, run.id));
  const lines = rows.map((r) => {
    const params = Object.entries(stranger ? {} : scalarParams(r.params))
      .map(([k, v]) => `${k}=${v}`)
      .join(", ");
    const turn = r.status === "approved" ? " [approved, runs once what was asked before it is done]" : "";
    return `- ${r.title}${params ? ` (${params})` : ""}${turn}`;
  });
  return [
    "# Already waiting for approval here",
    "Another run of yours in this conversation asked for these and waits for a person's decision; it carries on by itself once decided and says how it went:",
    ...lines,
    "Don't ask for them again, don't do them yourself and don't repeat their status: answer only what is new.",
  ].join("\n");
}

/**
 * What the agent's other runs did in this conversation while this one waited on a decision (`holdsMessages`):
 * the messages that started them (handed on from here, or sent meanwhile), what they posted and what they
 * still wait on (`heldHere`). The run resumes from its own transcript, so without this it would answer as if
 * the conversation had stopped when it paused: restating what another run of its own already said, or
 * redoing it. Read once, when it resumes; null when nothing happened.
 */
export async function whileHeld(
  db: Executor,
  run: Pick<
    AgentRun,
    "id" | "orgId" | "agentId" | "channelId" | "threadRootId" | "triggerMessageId" | "replyInThread" | "workId"
  >,
): Promise<string | null> {
  // The pause: its last step of its own. Handing its inbox on (`handOn`) writes a step after the run it
  // started, which would hide that run and its trigger.
  const [paused] = await db
    .select({ at: sql<string | null>`max(${agentRunSteps.createdAt})` })
    .from(agentRunSteps)
    .where(and(eq(agentRunSteps.runId, run.id), sql`not (${agentRunSteps.data} ? 'redispatchedMessageIds')`));
  if (!paused?.at) return null;
  const since = new Date(paused.at);
  const threadId = await readThreadOf(db, run);
  const rows = await db
    .select({
      id: messages.id,
      body: messages.body,
      person: users.name,
      userId: messages.authorUserId,
      agent: agents.name,
      runId: messages.agentRunId,
    })
    .from(messages)
    .leftJoin(users, eq(users.id, messages.authorUserId))
    .leftJoin(agents, eq(agents.id, messages.authorAgentId))
    .where(
      and(
        eq(messages.orgId, run.orgId),
        eq(messages.channelId, run.channelId),
        // Its conversation, as `startOrJoinRun` finds the run: its thread (a run asked in the main timeline
        // answers there and in the replies under its trigger).
        or(eq(messages.threadId, run.threadRootId), threadId ? undefined : isNull(messages.threadId)),
        isNull(messages.deletedAt),
        or(
          and(eq(messages.authorAgentId, run.agentId), ne(messages.agentRunId, run.id), gt(messages.createdAt, since)),
          // A run started since: its trigger may be older (queued here while it ran, then handed on).
          sql`${messages.id} in (select r.trigger_message_id from agent_runs r where r.org_id = ${run.orgId}::uuid
            and r.agent_id = ${run.agentId}::uuid and r.channel_id = ${run.channelId}::uuid and r.id <> ${run.id}::uuid
            and r.created_at > ${since.toISOString()}::timestamptz)`,
        ),
      ),
    )
    .orderBy(asc(messages.createdAt))
    .limit(10);
  // Background work reads only what was said for its asker: anyone else's ask runs after it, as them (`steerWork`), so
  // neither their words nor the agent's answers to them reach it.
  const [work] = run.workId
    ? await db.select({ asker: agentWorks.requestedByUserId }).from(agentWorks).where(eq(agentWorks.id, run.workId))
    : [];
  const forAsker = new Map<string, boolean>();
  for (const m of rows)
    if (work && m.agent && m.runId && !forAsker.has(m.runId))
      forAsker.set(m.runId, (await runAuthorityById(db, run.orgId, m.runId)).personId === work.asker);
  // In a room the agent shares with nobody, only what is for whom this run works for.
  const reads = await readsOfRun(db, run);
  const mine = await Promise.all(rows.map((m) => (reads ? reads.ofMessages([m.id]) : true)));
  const lines = rows.flatMap((m, i) => {
    if (!mine[i]) return [];
    if (work && (m.agent ? !m.runId || !forAsker.get(m.runId) : m.userId !== work.asker)) return [];
    const text = cutText(stripSentinel(m.body), 1500);
    if (!text) return [];
    return [m.agent ? `[You, in another run]: ${text}` : `[${m.person ?? "Someone"}]: ${text}`];
  });
  const pending = await heldHere(db, run);
  if (lines.length === 0 && !pending) return null;
  return [
    ...(lines.length > 0
      ? [
          "While you waited, the conversation went on (another run of yours answered these; don't answer them again):",
          ...lines,
        ]
      : []),
    ...(pending ? [pending] : []),
    "Don't redo or restate what another run of yours did or still waits on. Carry on with what is left of your own task, and say what your waiting call changed.",
  ].join("\n\n");
}

/**
 * Puts the emails a run read and didn't answer back in its inbox, but the one that started it: it ends because of who
 * wrote that one, and the others go on like the unread ones (`releaseInbox`).
 */
export async function unreadUnanswered(
  db: Executor,
  run: Pick<AgentRun, "id" | "orgId" | "agentId" | "channelId" | "triggerMessageId">,
) {
  await db
    .update(agentRuns)
    .set({
      pendingMessageIds: sql`${agentRuns.pendingMessageIds} || array(select m.id from ${messages} m
        join ${agentMailItems} i on i.id::text = m.meta->'mail'->>'itemId'
        where m.org_id = ${run.orgId}::uuid and m.channel_id = ${run.channelId}::uuid and m.author_type = 'app'
          and m.id <> ${run.triggerMessageId}::uuid and m.id <> all(${agentRuns.pendingMessageIds})
          and i.agent_id = ${run.agentId}::uuid and i.run_id = ${run.id}::uuid and i.direction = 'in'
          and not exists (select 1 from ${agentMailItems} o
            where o.answers_id = i.id and o.direction = 'out' and o.state <> 'failed')
        order by m.created_at)`,
    })
    .where(eq(agentRuns.id, run.id));
}

type AskedRun = Pick<AgentRun, "id" | "orgId" | "agentId" | "channelId" | "createdAt" | "triggerMessageId">;

/** SQL: the messages a run was asked with beside its trigger: handed to it by a run before (`handOn`), or read by it. */
const besideTrigger = (run: AskedRun) => sql`(select h.id::uuid as id from ${agentRunSteps} s
    cross join lateral jsonb_array_elements_text(s.data->'redispatchedMessageIds') h(id)
    where s.kind = 'context' and s.data->>'toRunId' = ${run.id}
      and s.run_id in (select p.id from ${agentRuns} p where p.org_id = ${run.orgId}::uuid
        and p.agent_id = ${run.agentId}::uuid and p.channel_id = ${run.channelId}::uuid
        and p.created_at <= ${run.createdAt.toISOString()}::timestamptz order by p.created_at desc limit 20)
  union select h.id::uuid from ${agentRunSteps} s
    cross join lateral jsonb_array_elements_text(s.data->'steeredMessageIds') h(id)
    where s.run_id = ${run.id}::uuid and s.kind = 'context')`;

/**
 * Puts back in a run's inbox what it was asked with beside its trigger: it ends without a turn, so its end hands them on
 * like the unread ones (`releaseInbox`).
 */
export async function unreadBeside(db: Executor, run: AskedRun) {
  await db
    .update(agentRuns)
    .set({
      pendingMessageIds: sql`array(select b.id from ${besideTrigger(run)} b where b.id <> ${run.triggerMessageId}::uuid
        and b.id <> all(${agentRuns.pendingMessageIds})) || ${agentRuns.pendingMessageIds}`,
    })
    .where(eq(agentRuns.id, run.id));
}

/** SQL: a person's message names or quotes the agent, or names no agent and quotes none (said to whoever works there). */
export const saidToAgent = (agentId: string) => {
  const quoted = sql`${messages.meta} #>> '{replyTo,author,type}'`;
  return sql`(${agentId}::uuid = any(${messages.mentionedAgentIds})
    or (${quoted} = 'agent' and ${messages.meta} #>> '{replyTo,author,id}' = ${agentId})
    or (cardinality(${messages.mentionedAgentIds}) = 0 and coalesce(${quoted}, '') <> 'agent'))`;
};

/**
 * Whether what people asked of the run was deleted (`wordsGone`) and nobody else waits for its answer: it may end
 * without a word, whatever it owed them. Read from the messages as they are now, so it holds after a restart and an
 * Undo.
 */
export async function askTakenBack(
  db: Executor,
  run: AskedRun & Pick<AgentRun, "trigger" | "background" | "hop" | "workId">,
): Promise<boolean> {
  const asked = await db
    .select({
      id: messages.id,
      authorType: messages.authorType,
      authorAgentId: messages.authorAgentId,
      body: messages.body,
      meta: messages.meta,
      deletedAt: messages.deletedAt,
    })
    .from(messages)
    .where(
      and(
        eq(messages.orgId, run.orgId),
        sql`${messages.id} = any(array(select ${run.triggerMessageId}::uuid union select b.id from ${besideTrigger(run)} b))`,
        or(eq(messages.id, run.triggerMessageId), and(eq(messages.authorType, "person"), saidToAgent(run.agentId))),
      ),
    );
  const people = asked.filter((m) => m.authorType === "person");
  if (people.length === 0 || !people.every(wordsGone)) return false;
  const trigger = asked.find((m) => m.id === run.triggerMessageId);
  if (trigger?.authorType === "person") return true;
  const own = replyPolicyFor(run, trigger);
  return !run.workId && own.mayPass && !own.asks?.length;
}

/**
 * Of messages a run hands on, those that still are in its room. An email moved to Spam since it left the inbox lost its
 * work there, as one still in it does (`cutWork`): that is written on it, and it is answered once it is back.
 */
async function withoutSpam(tx: Executor, run: Pick<AgentRun, "id" | "orgId">, found: Message[]): Promise<Message[]> {
  await lockWorkspaceMail(tx, run.orgId);
  const hidden = await tx
    .select({ id: messages.id, itemId: sql<string | null>`${messages.meta}->'mail'->>'itemId'` })
    .from(messages)
    .where(
      and(
        inArray(
          messages.id,
          found.map((m) => m.id),
        ),
        isNotNull(messages.deletedAt),
      ),
    );
  const items = hidden.flatMap((m) => m.itemId ?? []);
  if (items.length > 0)
    await tx
      .update(agentMailItems)
      .set({
        setAside: sql`${agentMailItems.setAside} || jsonb_build_object('owedBy',
          coalesce(${agentMailItems.setAside}->'owedBy', '[]') || ${JSON.stringify([run.id])}::jsonb)`,
      })
      .where(
        and(
          eq(agentMailItems.orgId, run.orgId),
          inArray(agentMailItems.id, items),
          eq(agentMailItems.runId, run.id),
          eq(agentMailItems.state, "held"),
          sql`${agentMailItems.setAside} ? 'was'`,
          sql`not exists (select 1 from agent_mail_items o where o.answers_id = agent_mail_items.id
            and o.state <> 'failed')`,
        ),
      );
  return found.filter((m) => !hidden.some((h) => h.id === m.id));
}

/** Messages taken from a run's inbox go on: to a run of their own, or the agent's run already active there. */
async function handOn(
  db: Database,
  pubsub: PubSub | undefined,
  run: Pick<
    AgentRun,
    "id" | "orgId" | "agentId" | "channelId" | "threadRootId" | "triggerMessageId" | "replyInThread" | "trigger"
  >,
  taken: string[],
  options: { reason: ReleaseReason; exclude?: string[] },
): Promise<{ runId: string; messageIds: string[] } | null> {
  const ids = taken.filter((id) => !options.exclude?.includes(id));
  if (ids.length === 0) return null;
  // An archived (or deleted) agent answers nobody: a run of its own would only fail, so what it was sent is dropped.
  const [agent] = await db.select({ archivedAt: agents.archivedAt }).from(agents).where(eq(agents.id, run.agentId));
  if (!agent || agent.archivedAt) return null;
  const [channel] = await db
    .select({ kind: channels.kind, dmKey: channels.dmKey, archivedAt: channels.archivedAt })
    .from(channels)
    .where(eq(channels.id, run.channelId));
  // Nothing runs in a closed code session (ADR 0215 §17): what its runs gave back, a turn's live messages included, ends
  // with it.
  if (channel?.kind === "code" && channel.archivedAt) return null;
  const betweenAgents = Boolean(channel && isAgentOnlyDm(channel));
  // Between agents, a colleague's result the run didn't read is already in the answer it owes (`handBack`): no run
  // starts to read it.
  const found = (
    await db
      .select()
      .from(messages)
      .where(
        and(
          eq(messages.orgId, run.orgId),
          inArray(messages.id, ids),
          // An email hidden by now is settled under the lock (`withoutSpam`).
          or(isNull(messages.deletedAt), sql`${messages.meta} ? 'mail'`),
        ),
      )
      .orderBy(asc(messages.createdAt))
  ).filter((m) => {
    const kind = (m.meta.notice as { kind?: unknown } | undefined)?.kind;
    // A work's check-in or move note speaks to the turn it was delivered to: never a run of its own once that turn ends.
    return kind !== "work_check_in" && !(betweenAgents && kind === "consult_reply");
  });
  const handed = await db.transaction(async (tx) => {
    // Before any run: a move to Spam holds an email's row first and then its run's, and this takes them the other way.
    const rows = found.some((m) => m.meta.mail) ? await withoutSpam(tx, run, found) : found;
    // The trigger: the last person's message, else the last notice (a routine's report, another agent's
    // answer: events the agent must act on), else another agent's call. The agent's own fast reply
    // (talker) is context only: it never starts a run by itself.
    const callers = rows.filter((m) => !m.meta.talker);
    const last =
      callers.filter((m) => m.authorType === "person").at(-1) ??
      callers.filter((m) => m.meta.notice).at(-1) ??
      callers.at(-1);
    if (!last) return null;
    const trigger = await triggerFor(tx, run, last);
    // A question or note from another agent (ADR 0095), or an email, is answered by the run that has it now.
    const adopt = async (runId: string, adopted: Message[]) => {
      await tx
        .update(agentConsultations)
        .set({ targetRunId: runId })
        .where(
          and(
            eq(agentConsultations.orgId, run.orgId),
            inArray(
              agentConsultations.messageId,
              adopted.map((m) => m.id),
            ),
            isNull(agentConsultations.targetRunId),
            eq(agentConsultations.status, "open"),
          ),
        );
      const emails = adopted.flatMap((m) =>
        m.authorType === "app" ? ((m.meta.mail as { itemId?: string } | undefined)?.itemId ?? []) : [],
      );
      if (emails.length > 0)
        await tx
          .update(agentMailItems)
          .set({ runId })
          .where(and(eq(agentMailItems.orgId, run.orgId), inArray(agentMailItems.id, emails)));
    };
    // Where the run answered (ADR 0214): what it took goes on there.
    const out = await startOrJoinRun(tx, last, run.agentId, trigger, { after: run });
    if (!out) return null;
    const taker = "created" in out ? out.created.id : out.joined;
    // A new run that answers under the message that asked (ADR 0214) reads that thread, not the main timeline.
    const thread = "created" in out && out.created.replyInThread ? out.created.threadRootId : null;
    const taken = [last];
    for (const m of rows) {
      if (m.id === last.id) continue;
      // One that may not reach the run that took them (a routine's report next to a person's message,
      // ADR 0053 §4) goes its own way.
      if (!(await mayJoin(tx, m, taker))) {
        const own = await startOrJoinRun(tx, m, run.agentId, await triggerFor(tx, run, m), { after: run });
        if (own) await adopt("created" in own ? own.created.id : own.joined, [m]);
        continue;
      }
      // Joined a run that already read its context: the rest go to it too, or wait with the first for the end of the
      // background work it waits for (`waits`). A new run reads them in its conversation, but for what it took from
      // outside the thread it answers in: that comes to its inbox.
      if ("joined" in out && out.waits) await waitOnRun(tx, taker, m.id);
      else if ("joined" in out || (thread && m.id !== thread && m.threadId !== thread))
        await queueOnRun(tx, taker, m.id);
      taken.push(m);
    }
    await adopt(taker, taken);
    return { started: out, last, rows };
  });
  if (!handed) return null;
  const { started, last, rows } = handed;
  const newRunId = "created" in started ? started.created.id : started.joined;
  const messageIds = rows.map((m) => m.id);
  await addRunStep(db, run, "context", {
    redispatchedMessageIds: messageIds,
    reason: options.reason,
    toRunId: newRunId,
  }).catch(() => undefined);
  const threadId = replyThreadOf(run);
  await publishChannelEvent(pubsub, {
    type: "agent.run.redispatched",
    channelId: run.channelId,
    threadId,
    agentId: run.agentId,
    runId: run.id,
    newRunId,
    messageIds,
  });
  if ("created" in started) {
    await publishChannelEvent(pubsub, {
      type: "agent.thinking",
      channelId: run.channelId,
      threadId: replyThreadOf(started.created),
      agentId: run.agentId,
      runId: newRunId,
      // The call's stage shows work asked there (`publishDelivery`).
      ...(callAskOf(last.meta) ? { background: true as const } : {}),
    });
  }
  return { runId: newRunId, messageIds };
}

/**
 * The trigger of the run a handed-on message starts (ADR 0053 §10): it matches the message, never the run
 * that ended. A person's message in a DM is `dm`; a person's message or a notice elsewhere is `mention`
 * (it was sent to this agent: it must answer, never pass as a router pick would). Another agent's message
 * keeps how the ended run was called.
 */
async function triggerFor(
  db: Executor,
  run: Pick<AgentRun, "channelId" | "trigger">,
  message: Pick<Message, "authorType" | "meta" | "channelId">,
): Promise<RunTrigger> {
  if (message.authorType === "person") {
    const [channel] = await db.select({ kind: channels.kind }).from(channels).where(eq(channels.id, message.channelId));
    return channel?.kind === "dm" ? "dm" : "mention";
  }
  if (message.meta.notice) return "mention";
  return run.trigger;
}

/** How long an ended run's unread messages are left to the path that ended it before the sweeper takes them. */
export const INBOX_SWEEP_GRACE_MS = 30_000;
/**
 * A run that ended longer ago than this is stale: its unread messages are only emptied, never answered
 * now (inboxes left from before delivery existed woke agents on requests days old).
 */
export const INBOX_SWEEP_MAX_AGE_MS = 60 * 60_000;

/** The sweep's read (`sweepEndedInboxes`), every tick on every replica: it must stay on `agent_runs_inbox_idx`. */
export function endedInboxesQuery(db: Database, cutoff: Date, limit: number) {
  return db
    .select()
    .from(agentRuns)
    .where(
      and(
        inArray(agentRuns.status, ["done", "failed", "canceled"]),
        // Unread, or left for after its task: the exact predicate of the partial index.
        sql`cardinality(${agentRuns.pendingMessageIds}) + cardinality(${agentRuns.afterMessageIds}) > 0`,
        sql`coalesce(${agentRuns.finishedAt}, ${agentRuns.updatedAt}) < ${cutoff.toISOString()}::timestamptz`,
      ),
    )
    .orderBy(asc(agentRuns.updatedAt))
    .limit(limit);
}

/**
 * Safety net: ended runs (done, failed, canceled) still holding unread messages, finished more
 * than `graceMs` ago (whatever ended them didn't hand them on: a crash between the end and the
 * release, or a path that ends runs without it), are released; ones that ended more than
 * `maxAgeMs` ago are only emptied. Idempotent: a released inbox is empty. Returns how many runs were swept.
 */
export async function sweepEndedInboxes(
  deps: { db: Database; pubsub?: PubSub },
  options: { now?: Date; graceMs?: number; maxAgeMs?: number; limit?: number } = {},
): Promise<number> {
  const now = options.now ?? new Date();
  const cutoff = new Date(now.getTime() - (options.graceMs ?? INBOX_SWEEP_GRACE_MS));
  const stale = now.getTime() - (options.maxAgeMs ?? INBOX_SWEEP_MAX_AGE_MS);
  const ended = await endedInboxesQuery(deps.db, cutoff, options.limit ?? 100);
  let swept = 0;
  for (const run of ended) {
    // Nobody waits for an answer this late: the inbox is just emptied (an archived agent's always is, `handOn`).
    const endedAt = (run.finishedAt ?? run.updatedAt).getTime();
    if (endedAt < stale)
      await deps.db
        .update(agentRuns)
        .set({ pendingMessageIds: [], afterMessageIds: [] })
        .where(eq(agentRuns.id, run.id));
    else await releaseInbox(deps.db, deps.pubsub, run, { reason: "swept" });
    swept++;
  }
  return swept;
}
