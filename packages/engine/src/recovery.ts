import { HELD_TURN_PROTOCOL, type PubSub } from "@agenteschat/adapters";
import {
  and,
  asc,
  type Database,
  desc,
  type Executor,
  eq,
  gt,
  inArray,
  isNull,
  or,
  rowsOf,
  schema,
  sql,
} from "@agenteschat/db";
import { textOf } from "@agenteschat/providers";
import { announceAgentStatus } from "./agent-status";
import { publishApproval } from "./approvals";
import { executesHere, RUN_STALE_MS } from "./cancel";
import { answersAnotherAgent, onConsultedRunFinished } from "./consultations";
import { reportRunFailure } from "./continuation";
import { outcomeUnknown, type Step, unansweredCalls } from "./cut-turn";
import { ValidationError } from "./errors";
import { publishChannelEvent, publishMessageCreated } from "./events";
import type { Transcript } from "./executor";
import type { Judge } from "./judge";
import { queueLiveActivityRun } from "./live-activity-queue";
import { machineOnline } from "./machines";
import { getMessage, insertMessage, messageView } from "./messages";
import { enqueue, jobsOfRun } from "./outbox";
import { closeRoutineRun } from "./routine-ledger";
import { releaseInbox, returnInFlight } from "./run-inbox";
import { runState } from "./run-state";
import { revokeRunToolTokens } from "./run-tool-tokens";
import {
  type AgentRun,
  addRunStep,
  INTERRUPTED_BY_RESTART,
  pausedByAdminSql,
  replyThreadOf,
  runErrorDetail,
  shownStatusSql,
  transitionRun,
} from "./runs";
import { linesSaid, withoutSaidNow } from "./say-now";
import { cancelSecretRequests, publishSecret, syncSecretMessage } from "./secrets";
import { agentsOn } from "./standing";
import { USAGE_WAIT_CODES } from "./usage-pause";
import { endWork } from "./works";

const { agentRuns, agentRunSteps, outbox, channels, approvals, messages, machines, organizations, runToolTokens } =
  schema;

/** A run is resumed at most this many times after a dead worker; then it fails. */
const MAX_RECOVERIES = 2;
/**
 * One turn is taken over from dead workers at most this many times: a deploy each, for hours of work, never a turn
 * whose take-over is what kills the worker. Past it the run goes by the rules of a turn cut.
 */
const MAX_TAKEOVERS = 20;
/**
 * How long after its computer was last seen a turn may still be held there: the runner's `HELD_TURN_MS` and the time
 * between two notes of `machines.last_seen_at`.
 */
const HELD_AWAY_MS = 3 * 60_000;
/**
 * A run dead longer than this fails with the notice instead of resuming. A restart's runs are swept within minutes,
 * and a long outage's resume as they were; past this, work went on without the run (another may have done its task
 * since), so taking it up again could repeat what was done.
 */
export const RESUME_MAX_AGE_MS = 6 * 60 * 60_000;

type StoredTranscript = {
  messages?: { role: string; content: Parameters<typeof textOf>[0] }[];
  postedUpTo?: number;
  /** A reply held for its wording (`Transcript.heldWording`): its answer, over what its rewrite wrote since. */
  heldWording?: string;
};

/** When the run's worker last said it was alive. */
const lastBeat = sql`coalesce(${agentRuns.heartbeatAt}, ${agentRuns.startedAt}, ${agentRuns.updatedAt})`;

/** The sweep's clock: a run whose last beat is older than `cutoff` has no live worker. */
type SweepTime = { now: Date; cutoff: Date };

/** What the sweep needs; `judge`: whether an agent whose colleague's run it ends goes on (`reportHandOffs`). */
type RecoveryDeps = { db: Database; pubsub?: PubSub; judge?: Judge | null };

/**
 * Finds runs whose worker died (a deploy or a crash: no heartbeat for
 * `RUN_STALE_MS`) and recovers them. Called on boot and every minute.
 * - Running a computer brain's turn that may live on there (`liveTurn`): a dead
 *   worker doesn't end it, and a command it left running still answers its
 *   call (`leftCommand` in machine-hub.ts). A new job takes the same turn
 *   over, whatever call it has open and however long
 *   (`takeOverTurn`); only the computer saying it no longer has it brings the
 *   run to the rules below. A turn its worker handed back as it stopped (`turnLeft`) and the computer no longer has
 *   is always sent again as cut off, naming the calls whose outcome nobody recorded: a restart never ends it.
 * - Running, between steps (no tool call cut in half): resumed in a new job
 *   from the saved transcript, or from the start when none was saved yet. A computer brain's turn is sent again as cut
 *   off, with what it was asked, the tools it already ran and the calls whose
 *   outcome nobody recorded.
 * - Running with a call begun after its last beat and not answered yet: left
 *   to the next sweep, since its outcome may still come. That includes a call
 *   the agent seems past: with subagents it may still be carried out beside the
 *   others, and a turn sent again meanwhile could do it twice. Past `RUN_STALE_MS` the wait ends.
 * - Running with a tool call cut in half (it may have had effects), or
 *   recovered too often: failed with "Interrupted by a server restart";
 *   what the agent wrote so far is posted (a routine's background run
 *   posts nothing: its ledger fails with `interrupted`); the app hears it.
 * - Queued with no job left: its job is enqueued again.
 * A worker that picks a run up beats first, and the sweep takes a run only while its beat is still old (`claimStale`),
 * never one this process executes: two sweeps never both take a run, nor a sweep one whose worker beats.
 */
export async function recoverStaleRuns(
  deps: RecoveryDeps,
  options: { now?: Date; staleMs?: number; onError?: (runId: string, error: unknown) => void } = {},
): Promise<{ resumed: string[]; failed: string[]; requeued: string[] }> {
  const { db } = deps;
  const now = options.now ?? new Date();
  const cutoff = new Date(now.getTime() - (options.staleMs ?? RUN_STALE_MS));
  const at: SweepTime = { now, cutoff };
  const out = { resumed: [] as string[], failed: [] as string[], requeued: [] as string[] };
  const liveJob = sql`exists (select 1 from ${outbox} o where o.kind = 'agent_run.execute'
      and o.payload->>'runId' = ${agentRuns.id}::text
      and (o.status = 'pending' or (o.status = 'processing' and o.locked_until > ${now.toISOString()}::timestamptz)))`;

  // Running with no heartbeat: its worker is gone even if the job's lease hasn't expired yet. A pending job runs it
  // when due, so it keeps the sweep away, but not one for a single wait for the computer: that one does nothing to a
  // running run.
  const stale = await db
    .select()
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.status, "running"),
        sql`${lastBeat} < ${cutoff.toISOString()}::timestamptz`,
        sql`not exists (select 1 from ${outbox} o where o.kind = 'agent_run.execute'
          and o.payload->>'runId' = ${agentRuns.id}::text and o.status = 'pending' and o.payload->>'wait' is null)`,
      ),
    )
    .orderBy(asc(agentRuns.createdAt))
    .limit(100);
  for (const run of stale) {
    // Its executor is alive in this process: a beat that didn't get through (the database was away) is no death.
    if (executesHere(run.id)) continue;
    // One run that can't be recovered never holds back the others: the next sweep tries it again.
    try {
      const steps = await db
        .select({
          kind: agentRunSteps.kind,
          data: agentRunSteps.data,
          at: agentRunSteps.createdAt,
          seq: agentRunSteps.seq,
        })
        .from(agentRunSteps)
        .where(eq(agentRunSteps.runId, run.id))
        .orderBy(desc(agentRunSteps.seq))
        .limit(500);
      const live = run.transcript && thinksOnComputer(run) ? await liveTurn(db, run, steps, now) : null;
      if (live === "away") continue;
      if (live) {
        if (await takeOverTurn(db, run, at, live.machineId)) out.resumed.push(run.id);
        continue;
      }
      const recovered = steps.filter((s) => s.kind === "error" && s.data.reason === "recovered").length;
      const left = unansweredCalls(steps, thinksOnComputer(run));
      const beat = run.heartbeatAt ?? run.startedAt ?? run.updatedAt;
      const recent = now.getTime() - beat.getTime() < RESUME_MAX_AGE_MS;
      const handedBack = goneAfterHandBack(steps);
      // With no transcript saved it starts over: it had begun nothing yet.
      const begun = run.transcript || !steps.some((s) => s.kind === "tool_call");
      const resumable = recent && (handedBack || recovered < MAX_RECOVERIES) && begun;
      if (resumable && left.some((c) => c.at > cutoff)) continue;
      if (resumable && (handedBack || left.every((c) => c.passed))) {
        const unknown = [...new Set(left.map((c) => c.name))];
        if (await resume(db, run, at, ranSinceLastCall(steps), unknown, steps[0]?.seq ?? 0)) out.resumed.push(run.id);
      } else if (await failInterrupted(deps, run, at)) {
        out.failed.push(run.id);
      }
    } catch (error) {
      options.onError?.(run.id, error);
    }
  }

  // Queued long ago with no job to run it (lost): enqueue it again.
  const lost = await db
    .select({ id: agentRuns.id, orgId: agentRuns.orgId })
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.status, "queued"),
        sql`${agentRuns.createdAt} < ${cutoff.toISOString()}::timestamptz`,
        sql`not ${liveJob}`,
      ),
    )
    .limit(100);
  for (const run of lost) {
    await enqueue(db, {
      orgId: run.orgId,
      kind: "agent_run.execute",
      payload: { runId: run.id },
      dedupeKey: `agent_run.execute:${run.id}:requeue:${now.getTime()}`,
      maxAttempts: 4,
    });
    out.requeued.push(run.id);
  }
  // Waiting on its plan or budget past its time, for room on a busy computer, or to go on after a pause of all agents
  // that is over, with no job left to wake it (that job failed or was lost): it would wait forever, and Rotinas and the
  // agent's status would say so. Woken now; still limited, busy or paused, it parks again with a new job.
  const overdue = await db
    .select({
      id: agentRuns.id,
      orgId: agentRuns.orgId,
      waitId: sql<string>`${runState}->'waitingForBrain'->>'waitId'`,
    })
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.status, "waiting_input"),
        sql`${runState}->'waitingForBrain'->>'waitId' is not null`,
        or(
          and(
            inArray(sql<string>`${runState}->'waitingForBrain'->>'code'`, [...USAGE_WAIT_CODES]),
            sql`(${runState}->'waitingForBrain'->>'until')::timestamptz < ${cutoff.toISOString()}::timestamptz`,
          ),
          and(
            sql`${runState}->'waitingForBrain'->>'code' = 'busy'`,
            sql`${agentRuns.updatedAt} < ${cutoff.toISOString()}::timestamptz`,
          ),
          and(
            pausedByAdminSql,
            sql`exists (select 1 from ${organizations} where ${organizations.id} = ${agentRuns.orgId} and ${agentsOn})`,
            sql`${agentRuns.updatedAt} < ${cutoff.toISOString()}::timestamptz`,
          ),
        ),
        sql`not ${liveJob}`,
      ),
    )
    .limit(100);
  for (const run of overdue) {
    await enqueue(db, {
      orgId: run.orgId,
      kind: "agent_run.execute",
      payload: { runId: run.id, wait: run.waitId },
      dedupeKey: `agent_run.execute:${run.id}:overdue:${run.waitId}:${now.getTime()}`,
      maxAttempts: 4,
    });
    out.requeued.push(run.id);
  }
  return out;
}

/** A computer brain's run (Claude Code, Codex): its turns hold bridge tokens. Older rows tell by their session. */
const thinksOnComputer = (run: Pick<AgentRun, "brain" | "brainSessionId">) =>
  run.brain ? run.brain !== "model" : Boolean(run.brainSessionId);

/**
 * The computer where the run's unfinished turn may still run (its steps, newest first), for a new worker to take it
 * over there: the one its latest token was made for, unless that turn finished, the computer said it no longer has it
 * (`turnGone`), or its runner can't hand a turn over. `away`: the computer just dropped and may still hold it.
 */
async function liveTurn(db: Database, run: AgentRun, steps: Step[], now: Date) {
  let takeovers = 0;
  let since: Date | null = null;
  for (const s of steps) {
    if (s.kind === "model_call" || (s.kind === "error" && s.data.reason === "recovered")) {
      since = s.at;
      break;
    }
    if (s.kind !== "context") continue;
    if (s.data.turnGone) return null;
    if (s.data.turnTakenOver) takeovers++;
  }
  if (takeovers >= MAX_TAKEOVERS) return null;
  const [row] = await db
    .select({ issuedAt: runToolTokens.createdAt, machine: machines })
    .from(runToolTokens)
    .innerJoin(machines, eq(machines.id, runToolTokens.machineId))
    .where(and(eq(runToolTokens.orgId, run.orgId), eq(runToolTokens.runId, run.id), isNull(runToolTokens.revokedAt)))
    .orderBy(desc(runToolTokens.createdAt))
    .limit(1);
  // Its last turn finished: its worker died between two, and nothing runs there.
  if (!row || (since && row.issuedAt < since)) return null;
  const { machine } = row;
  if ((machine.protocol ?? 0) < HELD_TURN_PROTOCOL || machine.deletedAt) return null;
  if (machineOnline(machine, now)) return { machineId: machine.id };
  return machine.lastSeenAt && now.getTime() - machine.lastSeenAt.getTime() < HELD_AWAY_MS ? ("away" as const) : null;
}

/** Whether the run's unfinished turn (its steps, newest first) was handed back by a stopping worker and is gone. */
function goneAfterHandBack(steps: Step[]) {
  for (const s of steps) {
    if (s.kind === "model_call" || (s.kind === "error" && s.data.reason === "recovered")) return false;
    if (s.kind === "context" && s.data.turnGone) return s.data.handedBack === true;
  }
  return false;
}

/**
 * The tools that ran since the run's last finished turn (its steps, newest first): what a cut computer turn did, and
 * before it the turns that paused for a person (`paused`), whose work the pause left half done.
 */
function ranSinceLastCall(steps: { kind: string; data: Record<string, unknown> }[]) {
  const names: string[] = [];
  for (const s of steps) {
    if (s.kind === "model_call" && s.data.paused !== true) break;
    if (s.kind === "tool_result" && s.data.isError !== true && typeof s.data.name === "string")
      names.unshift(s.data.name);
  }
  return [...new Set(names)];
}

/**
 * Takes a stale run for this sweep, in the caller's transaction: still running and its beat still old. One
 * statement, so another sweep, or a worker that picked the run up meanwhile (it beats first), keeps it instead.
 */
async function claimStale(tx: Executor, runId: string, at: SweepTime) {
  const [claimed] = await tx
    .update(agentRuns)
    .set({ heartbeatAt: at.now })
    .where(
      and(
        eq(agentRuns.id, runId),
        eq(agentRuns.status, "running"),
        sql`${lastBeat} < ${at.cutoff.toISOString()}::timestamptz`,
      ),
    )
    .returning({ id: agentRuns.id });
  return Boolean(claimed);
}

/** A call of the dead turn went on record after its run's steps were read: the next sweep judges the run with it. */
class CallCameIn extends Error {}

/**
 * Hands the run to a new job: the executor continues from the transcript. `lastSeq`: the last step `ran` and `unknown`
 * were read from. False when the run was taken first (`claimStale`), or a call came in since.
 */
async function resume(
  db: Database,
  run: AgentRun,
  at: SweepTime,
  ran: string[],
  unknown: string[],
  lastSeq: number,
): Promise<boolean> {
  const handOver = async (tx: Executor) => {
    if (!(await claimStale(tx, run.id, at))) return false;
    if (thinksOnComputer(run)) {
      // The orphaned turn may still run on the computer: its tokens die now, so it can't keep calling our
      // tools while the turn is sent again (with a new token). A call already past its check is on record or refused
      // (`addRunStep`); first of all here, since its step may hold the token and wait for a lock on the run's row.
      await revokeRunToolTokens(tx, { runId: run.id });
      const [late] = await tx
        .select({ id: agentRunSteps.id })
        .from(agentRunSteps)
        .where(
          and(eq(agentRunSteps.runId, run.id), gt(agentRunSteps.seq, lastSeq), eq(agentRunSteps.kind, "tool_call")),
        )
        .limit(1);
      if (late) throw new CallCameIn();
      // Sent again as a turn cut off, with what it was asked and what already ran in it: the request itself again
      // would be done twice.
      const t = run.transcript as unknown as Transcript | null;
      const prev = t?.interruptedTurn;
      const asked =
        prev?.prompt ?? t?.turnPrompt ?? (await getMessage(tx, run.orgId, run.triggerMessageId))?.body ?? "";
      const turn: Transcript["interruptedTurn"] = {
        prompt: unknown.length > 0 ? `${asked}\n\n${outcomeUnknown(unknown)}` : asked,
        executed: [...new Set([...(prev?.executed ?? []), ...ran])],
        drops: prev?.drops ?? 0,
        ...(prev?.early ? { early: prev.early } : {}),
        cause: "restart",
      };
      await tx
        .update(agentRuns)
        .set({
          transcript: sql`jsonb_set(${agentRuns.transcript} - 'reattach', '{interruptedTurn}', ${JSON.stringify(turn)}::jsonb)`,
        })
        .where(eq(agentRuns.id, run.id));
    }
    // Handed to the dead turn at a tool boundary and never confirmed: read again by the run that goes on.
    await returnInFlight(tx, run.id);
    await newJob(tx, run, at);
    await addRunStep(tx, run, "error", { reason: "recovered", message: "worker stopped; resumed from the last step" });
    return true;
  };
  return db.transaction(handOver).catch((error: unknown) => {
    if (error instanceof CallCameIn) return false;
    throw error;
  });
}

/**
 * Its jobs end, so a worker that still holds one finds it gone at pickup, and one new job goes on with it. Never a job
 * for one wait for the computer: it would find the run running and do nothing.
 */
async function newJob(tx: Executor, run: AgentRun, at: SweepTime) {
  await tx
    .update(outbox)
    .set({
      status: "failed",
      lockedUntil: null,
      lastError: "its worker stopped: the run went on in a new job",
      lastErrorStatus: null,
    })
    .where(and(jobsOfRun(run.id), eq(outbox.status, "processing")));
  await enqueue(tx, {
    orgId: run.orgId,
    kind: "agent_run.execute",
    payload: { runId: run.id },
    dedupeKey: `agent_run.execute:${run.id}:recover:${at.now.getTime()}`,
    maxAttempts: 4,
  });
}

/**
 * Hands the run to a new job whose first turn is the one still running on its computer (`Transcript.reattach`). That
 * turn never knew its worker died: its tokens stay good, and nothing is sent to it again. False when the run was taken
 * first (`claimStale`).
 */
async function takeOverTurn(db: Database, run: AgentRun, at: SweepTime, machineId: string) {
  return db.transaction(async (tx) => {
    if (!(await claimStale(tx, run.id, at))) return false;
    // Handed to the turn and not confirmed to anyone listening: read again, rather than maybe never.
    await returnInFlight(tx, run.id);
    const beat = (run.heartbeatAt ?? run.startedAt ?? run.updatedAt).toISOString();
    await tx
      .update(agentRuns)
      .set({
        transcript: sql`jsonb_set(${agentRuns.transcript}, '{reattach}', ${JSON.stringify({ machineId, beat })}::jsonb)`,
      })
      .where(eq(agentRuns.id, run.id));
    await newJob(tx, run, at);
    await addRunStep(tx, run, "context", { turnTakenOver: true });
    return true;
  });
}

/** Ends the run as failed, keeps what it wrote, and tells the channel (so the live row goes away). */
async function failInterrupted(deps: RecoveryDeps, run: AgentRun, at: SweepTime) {
  const { db } = deps;
  const threadId = replyThreadOf(run);
  const t = (run.transcript ?? {}) as StoredTranscript;
  // A reply held for its wording is a finished answer: it wins over the working text its rewrite wrote since. Never
  // the line it said on the way again (`say_now`, ADR 0207).
  const said =
    t.heldWording ||
    withoutSaidNow(
      (t.messages ?? [])
        .slice(t.postedUpTo ?? 0)
        .filter((m) => m.role === "assistant")
        .map((m) => textOf(m.content).trim())
        .filter(Boolean)
        .join("\n\n"),
      await linesSaid(db, run).catch(() => []),
    );
  const note = `_${INTERRUPTED_BY_RESTART}. Ask again to continue._`;
  const result = await db.transaction(async (tx) => {
    if (!(await claimStale(tx, run.id, at))) return null;
    if (thinksOnComputer(run)) await revokeRunToolTokens(tx, { runId: run.id });
    const failed = await transitionRun(tx, run.id, "running", "failed", { error: INTERRUPTED_BY_RESTART });
    if (!failed) return null;
    // Handed to the dead turn at a tool boundary and never confirmed: handed on below with the rest.
    await returnInFlight(tx, run.id);
    // A running run's open requests mostly come from the step that was cut, whose cards were never posted: nobody can
    // answer them. A secret's card may be up, though (a run with two asks, one already answered): it says so at once.
    const closedApprovals = await tx
      .update(approvals)
      .set({ status: "canceled", decidedAt: at.now })
      .where(and(eq(approvals.runId, run.id), eq(approvals.status, "pending")))
      .returning();
    const closedSecrets = await cancelSecretRequests(tx, run.id);
    for (const row of closedSecrets) await syncSecretMessage(tx, row);
    // Work another agent handed it: its asker hears it failed and decides what comes next, so nobody continues it here.
    const [channel] = await tx
      .select({ kind: channels.kind, dmKey: channels.dmKey })
      .from(channels)
      .where(and(eq(channels.orgId, run.orgId), eq(channels.id, run.channelId)));
    const handed = channel ? await answersAnotherAgent(tx, run, channel) : false;
    const continuable = Boolean(t.messages?.length) && !handed;
    // A routine's background run never posts by itself (ADR 0053 §5): its ledger says it was cut off.
    const post = (thread: string | null) =>
      insertMessage(tx, {
        orgId: run.orgId,
        channelId: run.channelId,
        threadId: thread,
        author: { type: "agent", agentId: run.agentId, runId: run.id, hop: run.hop },
        body: said ? `${said}\n\n${note}` : note,
        // `text`: what the agent wrote; the app explains the interruption in the person's language.
        // `continuable`: Continuar goes on from here (`continueRun`), when there is a conversation to go on with.
        meta: { interrupted: { reason: "deploy", text: said, ...(continuable ? { continuable: true } : {}) } },
      });
    let message: Awaited<ReturnType<typeof post>> | null = null;
    // Background work has its own terminal message below. A generic interruption posted first would
    // duplicate it and could expose an unfinished report in the main conversation.
    if (!run.background && !run.workId) {
      try {
        message = await post(threadId);
      } catch (error) {
        // Its thread is gone, or no longer a thread of this channel: the notice goes to the channel itself. The
        // refusal is the insert finding no row, no statement error, so the transaction goes on.
        if (!(error instanceof ValidationError) || !threadId) throw error;
        message = await post(null);
      }
    }
    if (message) await tx.update(agentRuns).set({ replyMessageId: message.id }).where(eq(agentRuns.id, run.id));
    await addRunStep(tx, run, "error", { reason: "interrupted", message: INTERRUPTED_BY_RESTART });
    // Its job is done for good.
    await tx
      .update(outbox)
      .set({ status: "failed", lockedUntil: null, lastError: INTERRUPTED_BY_RESTART, lastErrorStatus: null })
      .where(and(jobsOfRun(run.id), inArray(outbox.status, ["pending", "processing"])));
    return { message, closedSecrets, closedApprovals };
  });
  if (!result) return false;
  for (const row of result.closedSecrets) await publishSecret(deps, row, "secret.updated");
  // One whose card was up leaves the inbox of whoever it waited on.
  for (const row of result.closedApprovals) await publishApproval(deps, row, "approval.decided").catch(() => {});
  if (run.background) {
    await closeRoutineRun(deps, run, { status: "failed", code: "interrupted" }).catch(() => null);
  }
  const where = { channelId: run.channelId, threadId, agentId: run.agentId, runId: run.id };
  const bg = run.background || run.workId ? { background: true as const } : {};
  if (deps.pubsub && result.message) await publishMessageCreated(deps.pubsub, messageView(result.message));
  // Its worker died: its line went with the heartbeat already (ADR 0084 §11); the apps refresh now, and so does the
  // Live Activity of the person behind it (ADR 0210).
  await announceAgentStatus(deps.pubsub, run.orgId, run.agentId).catch(() => {});
  await queueLiveActivityRun(db, run).catch(() => {});
  await publishChannelEvent(deps.pubsub, {
    type: "agent.run",
    ...where,
    ...bg,
    status: "failed",
    error: INTERRUPTED_BY_RESTART,
    ...runErrorDetail(INTERRUPTED_BY_RESTART),
  });
  await publishChannelEvent(deps.pubsub, { type: "agent.idle", ...where, ...bg });
  await publishChannelEvent(deps.pubsub, {
    type: "run.finished",
    ...where,
    ...bg,
    status: "failed",
    error: INTERRUPTED_BY_RESTART,
    ...runErrorDetail(INTERRUPTED_BY_RESTART),
  });
  await publishChannelEvent(deps.pubsub, {
    type: "message.handled",
    channelId: run.channelId,
    messageId: run.triggerMessageId,
    agentId: run.agentId,
    runId: run.id,
    status: "failed",
  });
  // A work ends before the release, which would drop a reply turn's own message passed on to it (`endWork` keeps it),
  // and before the asker hears it: a handed work's end line home is what spares the asker a relay (`reportHandOffs`).
  if (run.workId) {
    const [ended] = await db.select().from(agentRuns).where(eq(agentRuns.id, run.id));
    if (ended) await endWork(deps, ended, "failed").catch(() => null);
  }
  // It was answering another agent: the asker hears it now instead of waiting for the question to expire, and with
  // the judge it may go on with its own step (`reportHandOffs`).
  await onConsultedRunFinished(
    { db, pubsub: deps.pubsub, judge: deps.judge },
    run,
    "failed",
    INTERRUPTED_BY_RESTART,
  ).catch(() => {});
  if (result.message) await reportRunFailure(deps, run, INTERRUPTED_BY_RESTART, { code: "interrupted", posted: true });
  // What was sent to it and not read gets a run of its own.
  await releaseInbox(db, deps.pubsub, run, { reason: "interrupted" }).catch(() => null);
  return true;
}

/** Runs still active in a channel, for the app to reconcile its live rows on load and reconnect. */
export async function activeRunsIn(db: Database, orgId: string, channelId: string) {
  const rows = rowsOf<{
    id: string;
    agent_id: string;
    status: AgentRun["status"];
    thread_root_id: string;
    trigger_message_id: string;
    started_at: string | Date | null;
    heartbeat_at: string | Date | null;
    working_since: string | Date | null;
    created_at: string | Date;
    kind: string;
    pending: string[] | string | null;
    background: boolean | string;
    reply_in_thread: boolean | string;
  }>(
    // Asking its computer from the line (`computerWaitOf`) it still waits: no "thinking" row for the ask.
    await db.execute(sql`select r.id, r.agent_id, ${shownStatusSql} as status, r.thread_root_id, r.trigger_message_id, r.started_at,
        r.heartbeat_at, r.working_since, r.created_at, c.kind, array_to_json(r.pending_message_ids || r.after_message_ids) as pending,
        (r.background or r.work_id is not null or exists (select 1 from ${messages} t where t.org_id = r.org_id
          and t.id = r.trigger_message_id and t.meta->'notice'->>'kind' = 'call_ask')) as background, r.reply_in_thread
      from ${agentRuns} r join ${channels} c on c.id = r.channel_id
      where r.org_id = ${orgId}::uuid and r.channel_id = ${channelId}::uuid
        and r.status in ('queued', 'running', 'waiting_approval', 'waiting_input')
      order by r.created_at`),
  );
  const iso = (v: string | Date | null) => (v === null ? null : new Date(v).toISOString());
  const now = Date.now();
  return rows.map((r) => ({
    runId: r.id,
    agentId: r.agent_id,
    channelId,
    status: r.status,
    threadId: r.kind === "dm" && r.thread_root_id === r.trigger_message_id ? null : r.thread_root_id,
    triggerMessageId: r.trigger_message_id,
    startedAt: iso(r.started_at),
    heartbeatAt: iso(r.heartbeat_at),
    createdAt: iso(r.created_at) as string,
    // How long the work it is doing now has taken (`agent_runs.working_since`, else since it was created), as a
    // length and not a time: the app counts on from it by its own clock, whatever that clock says.
    workingMs: Math.max(0, now - new Date(r.working_since ?? r.created_at).getTime()),
    // Sent while it works and not read yet ("lê na próxima pausa"); the rest it already read. A separate request left
    // for after the task (`after_message_ids`) is unread too: a reload never says the agent read it.
    pendingMessageIds: pendingIds(r.pending),
    // A routine's work, long work (ADR 0121), or work asked out loud in a call (its tile shows it): it holds no
    // conversation's working row.
    background: r.background === true || r.background === "t",
    // It answers in the thread under its trigger (ADR 0214): its own copy, never the channel's setting now.
    replyInThread: r.reply_in_thread === true || r.reply_in_thread === "t",
  }));
}

/** `array_to_json(uuid[])`: parsed by the driver, or still text. */
export const pendingIds = (v: string[] | string | null): string[] =>
  Array.isArray(v) ? v : typeof v === "string" ? (JSON.parse(v) as string[]) : [];
