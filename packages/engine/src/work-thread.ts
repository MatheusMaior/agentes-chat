import type { PubSub } from "@agenteschat/adapters";
import { and, type Database, type Executor, eq, inArray, isNull, ne, or, schema, sql } from "@agenteschat/db";
import { recordAudit } from "./audit";
import { postRefusal, requireChannelAccess } from "./channels";
import { isConfidential, threadIsConfidential } from "./confidential";
import { requireDmWriter } from "./dms";
import { ConflictError, NotFoundError } from "./errors";
import { publishChannelEvent, publishPlaceVisited, publishUserEvent } from "./events";
import { followThread } from "./follows";
import { missionOfThread } from "./missions";
import { notificationView } from "./notifications";
import { can } from "./organizations";
import { syncQuestionMessage } from "./questions";
import { type AgentRun, isTerminal, replyThreadOf } from "./runs";
import { syncSecretMessage } from "./secrets";
import { closedRefusal } from "./standing";
import { threadAfterReturn } from "./threads";
import { announceWork, workTopic, workView } from "./works";

const {
  agentRuns,
  agentWorks,
  agentQuestions,
  approvals,
  messages,
  notifications,
  secretRequests,
  threadReads,
  threads,
} = schema;
const cannotMove = () => new ConflictError("This work cannot change conversations now", "work.cannot_move");

/**
 * A worker may still have the old destination in memory, even on the same machine. Serialize
 * its writes with the person's choice. A legacy progress thread has a different home, and a
 * hand-off reports to another conversation altogether. Both keep their existing routing.
 */
export async function lockWorkPlace(tx: Executor, run: Pick<AgentRun, "id" | "orgId" | "channelId" | "workId">) {
  if (!run.workId) return null;
  const [at] = await tx
    .select({
      threadRootId: agentRuns.threadRootId,
      triggerMessageId: agentRuns.triggerMessageId,
      replyInThread: agentRuns.replyInThread,
    })
    .from(agentRuns)
    .innerJoin(agentWorks, and(eq(agentWorks.orgId, agentRuns.orgId), eq(agentWorks.id, agentRuns.workId)))
    .where(
      and(
        eq(agentRuns.orgId, run.orgId),
        eq(agentRuns.id, run.id),
        eq(agentWorks.id, run.workId),
        eq(agentWorks.channelId, run.channelId),
        eq(agentWorks.ownThread, false),
        ne(agentWorks.how, "handed"),
        or(isNull(agentWorks.homeThreadId), eq(agentWorks.homeThreadId, agentWorks.anchorMessageId)),
      ),
    )
    .for("update", { of: agentRuns });
  // Read the destination from the locked row. A concurrent move may have committed while we waited.
  return at ? { threadId: replyThreadOf(at), threadRootId: at.threadRootId } : null;
}

/** Move only this run's open cards. A decision that won the race stays in its history. */
async function moveRequests(
  tx: Executor,
  run: Pick<AgentRun, "orgId" | "id" | "channelId" | "triggerMessageId">,
  from: string | null,
  to: string | null,
) {
  const { orgId, channelId, id: runId } = run;
  const cards = new Set<string>();
  const questions = await tx
    .update(agentQuestions)
    .set({ threadId: to })
    .where(
      and(
        eq(agentQuestions.orgId, orgId),
        eq(agentQuestions.channelId, channelId),
        eq(agentQuestions.runId, runId),
        eq(agentQuestions.status, "open"),
        from ? eq(agentQuestions.threadId, from) : isNull(agentQuestions.threadId),
      ),
    )
    .returning();
  for (const question of questions) {
    if (question.messageId) cards.add(question.messageId);
    await syncQuestionMessage(tx, question);
  }
  const secrets = await tx
    .update(secretRequests)
    .set({ threadId: to })
    .where(
      and(
        eq(secretRequests.orgId, orgId),
        eq(secretRequests.channelId, channelId),
        eq(secretRequests.runId, runId),
        eq(secretRequests.status, "pending"),
        from ? eq(secretRequests.threadId, from) : isNull(secretRequests.threadId),
      ),
    )
    .returning();
  for (const secret of secrets) {
    if (secret.messageId) cards.add(secret.messageId);
    await syncSecretMessage(tx, secret);
  }
  const pending = await tx
    .update(approvals)
    .set({ threadRootId: to ?? run.triggerMessageId })
    .where(
      and(
        eq(approvals.orgId, orgId),
        eq(approvals.channelId, channelId),
        eq(approvals.runId, runId),
        eq(approvals.status, "pending"),
      ),
    )
    .returning({ messageId: approvals.messageId });
  for (const approval of pending) if (approval.messageId) cards.add(approval.messageId);
  const ids = [...cards];
  if (!ids.length) return ids;

  // Do not take a shared approval, a confidential card or a root with replies out from under someone else.
  const [shared] = await tx
    .select({ id: approvals.id })
    .from(approvals)
    .where(
      and(
        eq(approvals.orgId, orgId),
        inArray(approvals.messageId, ids),
        or(ne(approvals.runId, runId), isNull(approvals.runId)),
      ),
    )
    .limit(1);
  if (shared) throw cannotMove();
  const moved = await tx
    .update(messages)
    .set({ threadId: to })
    .where(
      and(
        eq(messages.orgId, orgId),
        eq(messages.channelId, channelId),
        eq(messages.agentRunId, runId),
        inArray(messages.id, ids),
        isNull(messages.deletedAt),
        from ? eq(messages.threadId, from) : isNull(messages.threadId),
        sql`not exists (select 1 from ${messages} child where child.org_id = ${orgId}::uuid
        and child.channel_id = ${channelId}::uuid and child.thread_id = ${messages.id} and child.deleted_at is null)`,
        sql`not exists (select 1 from ${threads} t where t.org_id = ${orgId}::uuid and t.root_message_id = ${messages.id})`,
      ),
    )
    .returning({ meta: messages.meta });
  if (moved.length !== ids.length || moved.some((m) => isConfidential(m.meta))) throw cannotMove();
  return ids;
}

/**
 * ADR 0121. The asker can take a live job into the thread of its own progress card and back.
 * Set a destination, never toggle it. No synthetic reply, worker restart or copy of the history.
 */
export async function setWorkThread(
  deps: { db: Database; pubsub?: PubSub },
  userId: string,
  orgId: string,
  runId: string,
  inThread: boolean,
) {
  const { db, pubsub } = deps;
  const [found] = await db
    .select({ channelId: agentWorks.channelId, workId: agentWorks.id })
    .from(agentRuns)
    .innerJoin(agentWorks, and(eq(agentWorks.orgId, agentRuns.orgId), eq(agentWorks.id, agentRuns.workId)))
    .where(and(eq(agentRuns.orgId, orgId), eq(agentRuns.id, runId), eq(agentWorks.requestedByUserId, userId)));
  if (!found) throw new NotFoundError("Work not found");
  const { channelId, workId } = found;
  const { channel, membership, workspace } = await requireChannelAccess(db, userId, orgId, channelId);
  const closed = closedRefusal(membership.standing);
  if (closed) throw closed;
  if (!can(membership, "post")) throw postRefusal(workspace);
  if (channel.archivedAt || (channel.kind !== "dm" && channel.kind !== "channel")) throw cannotMove();
  await requireDmWriter(db, orgId, membership, channel);

  const moved = await db.transaction(async (tx) => {
    // Lock the run before the work, as when posting an answer. A finished run cannot be moved by a late tap.
    const [run] = await tx
      .select({
        id: agentRuns.id,
        orgId: agentRuns.orgId,
        channelId: agentRuns.channelId,
        status: agentRuns.status,
        agentId: agentRuns.agentId,
        triggerMessageId: agentRuns.triggerMessageId,
        threadRootId: agentRuns.threadRootId,
        replyInThread: agentRuns.replyInThread,
      })
      .from(agentRuns)
      .where(
        and(
          eq(agentRuns.orgId, orgId),
          eq(agentRuns.id, runId),
          eq(agentRuns.workId, workId),
          eq(agentRuns.channelId, channelId),
        ),
      )
      .for("update");
    if (!run || isTerminal(run.status)) throw cannotMove();
    const [work] = await tx
      .select()
      .from(agentWorks)
      .where(
        and(
          eq(agentWorks.orgId, orgId),
          eq(agentWorks.channelId, channelId),
          eq(agentWorks.id, workId),
          eq(agentWorks.agentId, run.agentId),
          eq(agentWorks.requestedByUserId, userId),
          inArray(agentWorks.status, ["live", "queued"]),
        ),
      )
      .for("update");
    if (!work || work.how === "handed" || work.ownThread) throw cannotMove();
    const root = work.anchorMessageId;
    const from = work.homeThreadId;
    const to = inThread ? root : null;
    if ((from && from !== root) || replyThreadOf(run) !== from) throw cannotMove();
    const [anchor] = await tx
      .select({ meta: messages.meta, visitedAt: threadReads.lastReadAt })
      .from(messages)
      .leftJoin(
        threadReads,
        and(
          eq(threadReads.orgId, orgId),
          eq(threadReads.channelId, channelId),
          eq(threadReads.rootMessageId, messages.id),
          eq(threadReads.userId, userId),
        ),
      )
      .where(
        and(
          eq(messages.orgId, orgId),
          eq(messages.channelId, channelId),
          eq(messages.id, root),
          eq(messages.authorAgentId, run.agentId),
          isNull(messages.threadId),
          isNull(messages.deletedAt),
        ),
      )
      .for("update", { of: messages });
    if (!anchor || isConfidential(anchor.meta) || (await threadIsConfidential(tx, orgId, run.threadRootId)))
      throw cannotMove();
    if (from === to) return null;
    // As for a normal reply, a root needs no state row. The live work itself makes the thread
    // discoverable before its first reply. Returning to the chat leaves no empty thread behind.
    const [thread] = await tx
      .select({ state: threads.state })
      .from(threads)
      .where(and(eq(threads.orgId, orgId), eq(threads.channelId, channelId), eq(threads.rootMessageId, root)))
      .for("update");
    if (
      inThread &&
      ((thread && thread.state !== "open") ||
        (await missionOfThread(tx, orgId, root)) ||
        (await threadIsConfidential(tx, orgId, root)))
    )
      throw cannotMove();

    const ids = await moveRequests(tx, run, from, to);
    // The inbox and the line over the composer open the saved source. Keep the notification's
    // identity, read state and age, even when the person has snoozed it.
    const notices = ids.length
      ? await tx
          .update(notifications)
          .set({
            source: to
              ? sql`jsonb_set(${notifications.source}, '{threadId}', to_jsonb(${to}::text))`
              : sql`${notifications.source} - 'threadId'`,
          })
          .where(
            and(
              eq(notifications.orgId, orgId),
              eq(notifications.waiting, true),
              sql`${notifications.source}->>'channelId' = ${channelId}`,
              inArray(sql`${notifications.source}->>'messageId'`, ids),
            ),
          )
          .returning()
      : [];
    if (to) await followThread(tx, orgId, channelId, to, [userId, ...notices.map((n) => n.userId)]);
    const now = new Date();
    await tx
      .update(agentRuns)
      .set({ threadRootId: to ?? run.triggerMessageId, replyInThread: false, updatedAt: now })
      .where(and(eq(agentRuns.orgId, orgId), eq(agentRuns.id, runId)));
    await tx
      .update(agentWorks)
      .set({ homeThreadId: to, updatedAt: now })
      .where(and(eq(agentWorks.orgId, orgId), eq(agentWorks.id, workId)));
    const after = to ? undefined : await threadAfterReturn(tx, orgId, channelId, root, Boolean(thread));
    await recordAudit(tx, {
      orgId,
      actor: { type: "person", id: userId },
      action: "work.moved",
      target: { type: "agent_work", id: workId },
      details: { runId, channelId, from, to },
    });
    return { root, ids, notices, state: thread?.state ?? "open", visitedAt: anchor.visitedAt, after };
  });
  if (moved) {
    await pubsub?.publish(workTopic(runId), { type: "run.moved", runId }).catch(() => {});
    await publishChannelEvent(pubsub, {
      type: "thread.updated",
      channelId,
      threadId: moved.root,
      change: inThread ? "moved" : "returned",
      state: moved.state,
      ...(moved.after !== undefined ? { threadAfterReturn: moved.after } : {}),
      ...(moved.ids.length <= 50 ? { messageIds: moved.ids } : {}),
    });
    // The asker's other devices can be on Home, with no channel subscription. Refresh the
    // existing visit on their private topic without recording a new read or changing its time.
    if (moved.visitedAt)
      await publishPlaceVisited(pubsub, orgId, userId, { channelId, threadId: moved.root, at: moved.visitedAt });
    await announceWork(pubsub, db, orgId, workId);
    for (const notice of moved.notices) {
      await publishUserEvent(pubsub, orgId, notice.userId, {
        type: "notification.upserted",
        notification: notificationView(notice),
        alert: false,
      });
    }
  }
  const work = await workView(db, orgId, workId);
  if (!work) throw new NotFoundError("Work not found");
  return {
    work,
    messageIds: moved?.ids ?? [],
    ...(moved?.after !== undefined ? { threadAfterReturn: moved.after } : {}),
  };
}
