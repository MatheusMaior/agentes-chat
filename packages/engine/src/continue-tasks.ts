import { and, eq, inArray, schema, sql } from "@agenteschat/db";
import { recordAudit } from "./audit";
import { forgetOrgReads } from "./cache";
import { requireChannelAccess } from "./channels";
import { continueRun, withActionsRun } from "./continue-run";
import { creditStops, routineMayRunAgain } from "./credit-stops";
import { startOrJoinRun } from "./dispatch";
import { ConflictError } from "./errors";
import { continuedTranscript, type Transcript } from "./executor";
import { getMessage, insertMessage } from "./messages";
import { type AnswerNowDeps, announceRestart, answerable, restartRuns } from "./no-ai";
import { requireActiveMembership } from "./organizations";
import { type AgentRun, addRunStep, replyThreadOf, wentOnSql } from "./runs";
import { assertAgentsOn, standingRefusal } from "./standing";
import { runStretchOf } from "./stretch";
import { continuePausedRuns } from "./usage-pause";

const { agentRuns, users } = schema;

/** `creditStops` is read from a cache: what went on since, another press's work included, isn't started a second time. */
const stillStopped = () => sql`not ${wentOnSql(sql`agent_runs.id`)}
  and (not agent_runs.background or ${routineMayRunAgain()})`;

/**
 * "Continue" on several tasks (the task manager): runs paused near a limit go on (`continuePausedRuns`), and those that
 * stopped for lack of credit start again. Nothing restarts by itself: only a press spends. Each on its own, the oldest
 * first, so a later ask of the same conversation joins the work it was about; refused for all of them, the first
 * refusal is thrown. Who may is each one's own rule: the run's (`mayStopRun`), or its routine's "Run now".
 */
export async function continueTasks(
  deps: AnswerNowDeps,
  userId: string,
  orgId: string,
  runIds: string[],
): Promise<{ continued: number }> {
  const { db } = deps;
  const membership = await requireActiveMembership(db, userId, orgId);
  await assertAgentsOn(db, orgId);
  const waiting = new Set(await creditStops(db, orgId));
  const ids = runIds.filter((id) => waiting.has(id));
  const rest = runIds.filter((id) => !waiting.has(id));
  let continued = 0;
  let refused: unknown = null;
  const attempt = async (go: () => Promise<number>) => {
    try {
      continued += await go();
    } catch (error) {
      refused ??= error;
    }
  };
  if (rest.length > 0) await attempt(async () => (await continuePausedRuns(deps, userId, orgId, rest)).continued);
  // Still on hold, each would only be refused again: said once, before anything starts.
  const hold = ids.length > 0 ? await standingRefusal(db, orgId) : null;
  if (hold) refused = hold;
  else if (ids.length > 0) {
    const rows = await answerable(db)
      .where(
        and(eq(agentRuns.orgId, orgId), inArray(agentRuns.id, ids), eq(agentRuns.status, "failed"), stillStopped()),
      )
      .orderBy(agentRuns.createdAt);
    for (const row of rows)
      await attempt(async () => {
        if (row.run.background) return runRoutineOf(deps, userId, row.run);
        if (row.run.workId) return (await continueRun(deps, userId, orgId, row.run.id)) ? 1 : 0;
        await requireChannelAccess(db, userId, orgId, row.run.channelId);
        const { runs, worked } = await restartRuns(deps, userId, orgId, membership, [row], { goesOn: true });
        for (const run of worked) if (await goOnFrom(deps, userId, run)) return 1;
        return runs.length;
      });
    await forgetOrgReads(deps.pubsub, orgId);
  }
  if (continued === 0 && refused) throw refused;
  return { continued };
}

/** A routine's run goes on as "Run now": its report belongs to a run of its own. */
async function runRoutineOf(deps: AnswerNowDeps, userId: string, run: AgentRun) {
  const { routineRuns } = schema;
  const [fired] = await deps.db
    .select({ routineId: routineRuns.routineId })
    .from(routineRuns)
    .where(and(eq(routineRuns.orgId, run.orgId), eq(routineRuns.agentRunId, run.id)));
  if (!fired || !deps.pubsub) return 0;
  const { runRoutineNow } = await import("./routines");
  await runRoutineNow({ db: deps.db, pubsub: deps.pubsub }, userId, run.orgId, fired.routineId);
  return 1;
}

/**
 * A run that had already worked goes on in a new one, from its conversation (`continuedTranscript`): starting over would
 * repeat what it did. The new run takes the message that asked, so the receipt under it, who is behind the work and
 * where the answer goes are the first one's (`(trigger_message_id, agent_id)` is unique); the stopped run stays, with
 * its steps, on a line only its agent reads that leads to the new one. False when another call got there first.
 */
async function goOnFrom(deps: AnswerNowDeps, userId: string, stopped: AgentRun): Promise<boolean> {
  const { db } = deps;
  const carried = stopped.transcript as unknown as Transcript | null;
  const trigger = await getMessage(db, stopped.orgId, stopped.triggerMessageId);
  if (!carried || !trigger || trigger.deletedAt)
    throw new ConflictError("This task can't be continued", "run.not_continuable");
  const [person] = await db.select({ name: users.name }).from(users).where(eq(users.id, userId));
  const asked = `${person?.name ?? "A person"} asked you to continue from where you stopped.`;
  const transcript = continuedTranscript(await withActionsRun(db, carried), `[${asked}]`, true);
  transcript.request = carried.request ?? trigger.body;
  const run = await db.transaction(async (tx) => {
    const own = and(eq(agentRuns.orgId, stopped.orgId), eq(agentRuns.id, stopped.id));
    // Off its message first, on its own id: a second press finds it moved.
    const [moved] = await tx
      .update(agentRuns)
      .set({ triggerMessageId: stopped.id })
      .where(and(own, eq(agentRuns.triggerMessageId, trigger.id), sql`not ${wentOnSql(sql`agent_runs.id`)}`))
      .returning({ id: agentRuns.id });
    if (!moved) return null;
    // Nobody brings it in this time: a person asked for it.
    const next = await startOrJoinRun(
      tx,
      trigger,
      stopped.agentId,
      stopped.trigger === "router" ? "mention" : stopped.trigger,
      { after: stopped, ...(trigger.hop >= 1 ? { granted: Bun.randomUUIDv7() } : {}) },
    );
    // Joined to another task, what it had done would be lost.
    if (!next || !("created" in next)) throw new ConflictError("This agent is already working here", "run.agent_busy");
    const { created } = next;
    await tx
      .update(agentRuns)
      .set({
        transcript: transcript as unknown as Record<string, unknown>,
        issueId: stopped.issueId,
        brainSessionId: stopped.brainSessionId,
      })
      .where(eq(agentRuns.id, created.id));
    const line = await insertMessage(tx, {
      orgId: stopped.orgId,
      channelId: stopped.channelId,
      threadId: replyThreadOf(stopped),
      author: {
        type: "agent",
        agentId: stopped.agentId,
        runId: null,
        hop: stopped.hop,
        stretchId: runStretchOf(stopped),
      },
      body: asked,
      meta: {
        notice: { kind: "wait_result", from: "The wait for AI credit", text: asked, refs: { runId: created.id } },
      },
      createdAt: stopped.createdAt,
    });
    await tx.update(agentRuns).set({ triggerMessageId: line.id }).where(own);
    await addRunStep(tx, stopped, "context", { continuedRunId: created.id });
    await recordAudit(tx, {
      orgId: stopped.orgId,
      actor: { type: "person", id: userId },
      action: "run.continued",
      target: { type: "agent_run", id: created.id },
      details: { agentId: stopped.agentId, continues: stopped.id },
    });
    return created;
  });
  if (!run) return false;
  await announceRestart(deps.pubsub, run);
  return true;
}
