import { type AgentScope, DESKTOP_PROTOCOL, machineRpcTopic, type PubSub } from "@agenteschat/adapters";
import { and, type Database, type Executor, eq, gte, inArray, schema, sql } from "@agenteschat/db";
import { announceAgentStatus } from "./agent-status";
import { publishApproval } from "./approvals";
import { managesAgent, ownsAgent, REACH_COLUMNS } from "./audience";
import { recordAudit } from "./audit";
import { personOfMessage } from "./authority";
import { requireChannelAccess } from "./channels";
import { codeSessionQueueToKick } from "./code-session-write";
import { lineMachineOf, publishQueueChanged } from "./computer-queue";
import { INBOX_JOB } from "./dispatch";
import { inAgentOnlyDm } from "./dms";
import { ConflictError, ForbiddenError, NotFoundError } from "./errors";
import { publishChannelEvent, publishMessageCreated } from "./events";
import { queueLiveActivityRun } from "./live-activity-queue";
import type { MachineHub } from "./machine-hub";
import { cancelOrgTasks, type TaskCall } from "./machine-tasks";
import { insertMessage, type Message, messageView } from "./messages";
import { resolveQuestionNotifications } from "./notification-producers";
import { can, type Membership, requireActiveMembership } from "./organizations";
import { enqueue, jobsOfRun, type OutboxPump, releaseJobs } from "./outbox";
import { type AgentQuestionRow, publishQuestion, syncQuestionMessage } from "./questions";
import { lineLocale } from "./requester";
import { isRightHandId } from "./right-hand";
import { seatScopes } from "./right-hand-seats";
import { closeRoutineRun } from "./routine-ledger";
import { ACTIVE_RUN_STATUSES, releaseInbox } from "./run-inbox";
import { tellAgentStopped } from "./run-stopped";
import { revokeRunToolTokens } from "./run-tool-tokens";
import {
  addRunStep,
  isTerminal,
  type RunStatus,
  replyThreadOf,
  type StopActor,
  stopError,
  stopNote,
  transitionRun,
} from "./runs";
import { cancelSecretRequests, publishSecret, type SecretRequestRow, syncSecretMessage } from "./secrets";
import { standingErrorDetail } from "./standing";
import { endWork } from "./works";

const { agentRuns, agents, approvals, agentQuestions, outbox, messages, channels, machineRpc, machines, users } =
  schema;

/** Cross-instance: the worker running the run aborts it (LISTEN/NOTIFY with the Postgres pub/sub). */
export const RUN_CANCEL_TOPIC = "system:run-cancel";

/**
 * Cross-instance: the worker running the run pauses it (`pauseLocalRun`). A topic of its own: a process of a version
 * without the pause would read it as a stop.
 */
export const RUN_PAUSE_TOPIC = "system:run-pause";

/**
 * Runs executing in this process, by id: canceling aborts the model stream, tools and code. One controller a job: a
 * second job of the same run (two decisions on one card) looks and leaves, and the first must still hear a stop.
 */
const active = new Map<string, Set<AbortController>>();

export function registerRunAbort(runId: string) {
  const controller = new AbortController();
  active.set(runId, (active.get(runId) ?? new Set()).add(controller));
  return controller;
}

export function unregisterRunAbort(runId: string, controller: AbortController) {
  const mine = active.get(runId);
  if (!mine?.delete(controller) || mine.size > 0) return;
  active.delete(runId);
  turns.delete(runId);
  missedInterrupts.delete(runId);
}

/** Tool calls served here for a run's computer brain (Claude Code, Codex), by run: canceling the run stops them too. */
const calls = new Map<string, Set<AbortController>>();

/**
 * One such call, with the signal it stops by when a person cancels its run, wherever that run executes. A shutdown never
 * aborts it: the command it waits for goes on, and the next process reads its end (`leftCommand` in machine-hub.ts).
 */
export async function withCallSignal<T>(runId: string, call: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const mine = calls.get(runId) ?? new Set();
  calls.set(runId, mine.add(controller));
  try {
    return await call(controller.signal);
  } finally {
    mine.delete(controller);
    if (mine.size === 0 && calls.get(runId) === mine) calls.delete(runId);
  }
}

/** Aborts the run if it executes here, and its computer brain's tool calls served here. */
export function abortLocalRun(runId: string) {
  for (const call of calls.get(runId) ?? []) call.abort(new Error("run canceled"));
  for (const controller of active.get(runId) ?? []) controller.abort(new Error("run canceled"));
  return active.has(runId);
}

/**
 * Ends the run's turn on its computer through the process holding the socket, which still waits for it: with its worker
 * gone (a restart) and no other on it yet, nobody would hear `RUN_CANCEL_TOPIC`, and the turn would work on.
 */
export async function cancelTurnThere(deps: { db: Database; pubsub: PubSub }, orgId: string, runId: string) {
  const asked = await deps.db
    .select({ rpcId: machineRpc.id, replica: machines.connectedReplica })
    .from(machineRpc)
    .innerJoin(machines, eq(machines.id, machineRpc.machineId))
    .where(
      and(
        eq(machineRpc.orgId, orgId),
        eq(machineRpc.status, "running"),
        sql`${machineRpc.request}->>'op' = 'brain.turn'`,
        sql`${machineRpc.request}->>'runId' = ${runId}`,
      ),
    );
  for (const { rpcId, replica } of asked)
    if (replica) await deps.pubsub.publish(machineRpcTopic(replica), { type: "machine.rpc.cancel", rpcId });
}

/** Abort reason when the server shuts down: the run is checkpointed and resumed elsewhere, not canceled. */
export const SHUTDOWN_REASON = "server_shutdown";
export const isShutdown = (reason: unknown) => reason === SHUTDOWN_REASON;

/**
 * Abort reason when an admin pauses every agent (`agents-pause.ts`): the run is checkpointed as at a shutdown, and its
 * job, handed back, parks it at the start of its next claim. Unlike at a shutdown, its turn on a computer ends.
 */
export const PAUSE_REASON = "agents_paused";
export const isPause = (reason: unknown) => reason === PAUSE_REASON;

/**
 * Pauses the run if it executes here. Its computer brain's tool calls served here go on to their end, so each one is on
 * record as done, and what the run did is never repeated when it goes on.
 */
export function pauseLocalRun(runId: string) {
  const working = [...(active.get(runId) ?? [])].filter((controller) => !controller.signal.aborted);
  for (const controller of working) controller.abort(PAUSE_REASON);
  return working.length > 0;
}

/**
 * Thrown inside a run interrupted by a shutdown or an admin's pause: the outbox hands its job back (`handback`), due at
 * once and without spending an attempt, and the next claim continues from the saved transcript.
 */
export class RunInterruptedError extends Error {
  readonly handback = true;
  constructor() {
    super("run interrupted by a server shutdown or a pause; it resumes from its last checkpoint");
    this.name = "RunInterruptedError";
  }
}

/** How many runs this process is executing. */
export const activeRunCount = () => active.size;

/** Whether this process is executing the run. */
export const executesHere = (runId: string) => active.has(runId);

/** Graceful shutdown: waits up to `ms` for runs to finish, then interrupts the rest (they resume elsewhere). */
export async function drainLocalRuns(ms: number, options: { graceMs?: number } = {}) {
  const deadline = Date.now() + ms;
  while (active.size > 0 && Date.now() < deadline) await Bun.sleep(100);
  const interrupted = [...active.keys()];
  for (const jobs of active.values()) for (const controller of jobs) controller.abort(SHUTDOWN_REASON);
  // Give them a moment to checkpoint and hand the job back.
  const grace = Date.now() + (options.graceMs ?? 5_000);
  while (active.size > 0 && Date.now() < grace) await Bun.sleep(50);
  return interrupted;
}

/** How long a stopping worker waits, after its runs let go, for their jobs to be written back to the queue. */
export const HAND_BACK_MS = 2_000;

/**
 * A stopping worker's jobs: waits for them to finish, until `until` settles, then hands the rest back to the queue, due
 * at once for the next instance (`releaseJobs`). Returns how many went back.
 *
 * A run stops executing here (`drainLocalRuns`) a few statements before its job is back in the queue. The database
 * closes after this, so those jobs get up to `HAND_BACK_MS` more: one cut there stays claimed, and its run waits for
 * the stale-run sweep. A run still executing isn't waited for: the sweep decides on it.
 */
export async function drainJobs(db: Database, pump: OutboxPump, workerId: string, until: Promise<unknown>) {
  await Promise.race([pump.idle(), until]);
  const deadline = Date.now() + HAND_BACK_MS;
  while (pump.runs().some((runId) => !executesHere(runId)) && Date.now() < deadline) await Bun.sleep(10);
  return releaseJobs(db, workerId);
}

/** Cross-instance: "stop and send" (`steer: "now"`) cuts the run's current model call short; the run goes on. */
export const RUN_INTERRUPT_TOPIC = "system:run-interrupt";

/**
 * The model call in flight of each run executing here: aborting it ends only
 * that turn (its text so far is kept), never the run nor a tool that runs.
 * `hasRead`: whether the run already read that message (then there is nothing to interrupt for).
 */
const turns = new Map<string, { controller: AbortController; hasRead(messageId: string): boolean }>();

/**
 * "Stop and send" for a run executing here while no model call is registered (a tool runs, or the loop is
 * between taking the steering and starting the next call): the next call checks them when it registers,
 * so a message that landed just after the steering was taken still cuts that call short.
 */
const missedInterrupts = new Map<string, Set<string>>();

/**
 * The next model call of the run. Already aborted if an interrupt came in between for a message the run
 * hasn't read (the caller then reads it before calling the model).
 */
export function registerTurnAbort(runId: string, hasRead: (messageId: string) => boolean) {
  const controller = new AbortController();
  turns.set(runId, { controller, hasRead });
  const missed = missedInterrupts.get(runId);
  if (missed) {
    missedInterrupts.delete(runId);
    if ([...missed].some((id) => !hasRead(id))) controller.abort(new Error("turn interrupted"));
  }
  return controller;
}

export function unregisterTurnAbort(runId: string, controller: AbortController) {
  if (turns.get(runId)?.controller === controller) turns.delete(runId);
}

/** Aborts the run's current model call if it runs here and hasn't read `messageId` yet. */
export function interruptLocalTurn(runId: string, messageId: string) {
  const turn = turns.get(runId);
  if (!turn) {
    // Executing here between two model calls: the next one checks it (read by then, nothing is cut).
    if (!active.has(runId)) return false;
    const missed = missedInterrupts.get(runId) ?? new Set<string>();
    missed.add(messageId);
    missedInterrupts.set(runId, missed);
    return true;
  }
  if (turn.controller.signal.aborted || turn.hasRead(messageId)) return false;
  turn.controller.abort(new Error("turn interrupted"));
  return true;
}

/**
 * A person asked the run to stop and read their message now: the instance
 * executing it aborts the current model call, and the loop reads the message
 * right away. Between calls (a tool runs, it waits for a person) nothing is
 * cut: the message is read at the next step, as any other.
 */
export async function interruptRun(pubsub: PubSub | undefined, runId: string, messageId: string) {
  if (interruptLocalTurn(runId, messageId)) return;
  if (pubsub) await pubsub.publish(RUN_INTERRUPT_TOPIC, { type: "run.interrupt", runId, messageId }).catch(() => {});
}

/** Each worker process listens, so a cancel, a pause or an interrupt reaches the instance that runs it. */
export function listenForRunCancels(pubsub: PubSub) {
  const offCancel = pubsub.subscribe(RUN_CANCEL_TOPIC, (event) => {
    if (typeof event.runId === "string") abortLocalRun(event.runId);
  });
  const offPause = pubsub.subscribe(RUN_PAUSE_TOPIC, (event) => {
    if (typeof event.runId === "string") pauseLocalRun(event.runId);
  });
  const offInterrupt = pubsub.subscribe(RUN_INTERRUPT_TOPIC, (event) => {
    if (typeof event.runId === "string" && typeof event.messageId === "string")
      interruptLocalTurn(event.runId, event.messageId);
  });
  return () => {
    offCancel();
    offPause();
    offInterrupt();
  };
}

/**
 * Who asked for the run: the trigger's author, or, for a run that continues a stopped one or one at its step
 * limit (its trigger is that reply), who pressed "Continuar".
 */
const continuedBy = sql`coalesce(${messages.meta}->'canceled'->>'continuedByUserId',
  ${messages.meta}->'stepLimit'->>'continuedByUserId')`;
export const runRequester = sql<string | null>`coalesce(${messages.authorUserId}, ${continuedBy})`;

/** A run's agent as `managesAgent` reads it (`REACH_COLUMNS`). */
type RunAgent = Parameters<typeof managesAgent>[0];

/**
 * A run as the rules over stopping it read it. `agent`: its agent's `REACH_COLUMNS`, when the caller's select has them
 * (nothing is read for it then).
 */
interface StoppableRun {
  run: { orgId: string; agentId: string; triggerMessageId: string };
  requester: string | null;
  ownerUserId: string | null;
  /** Its agent's owner role (ADR 0085, addendum of 2026-11-21): whoever holds it may as its owner. */
  ownerRoleId?: string | null;
  agent?: RunAgent;
}

/** Whether the person answers for the run's agent (`ownsAgent`): its owner, or holding its owner role. */
const ownsRunAgent = (row: Pick<StoppableRun, "ownerUserId" | "ownerRoleId">, userId: string, membership: Membership) =>
  ownsAgent({ ownerUserId: row.ownerUserId, ownerRoleId: row.ownerRoleId ?? null }, userId, membership.roleIds);

/**
 * Who may stop a run or start it again ("Responder agora"), and continue it (`mayContinueRun`): who asked for it (`runRequester`), the
 * person behind its work (a run another agent woke works for them too, ADR 0089), the agent's owner, or who manages
 * the agent (`managesRunAgent`). A caller checking many runs passes each one's `agent`: nothing is read for it then.
 */
export async function mayStopRun(db: Executor, userId: string, membership: Membership, row: StoppableRun) {
  if (row.requester === userId || ownsRunAgent(row, userId, membership)) return true;
  if (await managesRunAgent(db, userId, membership, row)) return true;
  return isBehindRun(db, userId, row);
}

/** Whether the person is the one behind the run's work, whichever agent woke it. */
const isBehindRun = async (db: Executor, userId: string, { run }: Pick<StoppableRun, "run">) =>
  (await personOfMessage(db, run.orgId, run.triggerMessageId)) === userId;

/**
 * Who may have a run go on: who may stop it, but whoever only asked for it must still read its conversation, as it
 * goes on there in their name. A DM between agents has no reader: there, having asked is enough.
 */
export async function mayContinueRun(
  db: Database,
  userId: string,
  membership: Membership,
  row: StoppableRun & { run: { channelId: string } },
) {
  if (ownsRunAgent(row, userId, membership) || (await managesRunAgent(db, userId, membership, row))) return true;
  return (row.requester === userId || (await isBehindRun(db, userId, row))) && stillReads(db, userId, row.run);
}

/** Whether the person reads the conversation a run works in; true in a DM between agents, which nobody reads. */
export const stillReads = async (db: Database, userId: string, run: { orgId: string; channelId: string }) =>
  (await inAgentOnlyDm({ db, ...run })) ||
  (await requireChannelAccess(db, userId, run.orgId, run.channelId).then(
    () => true,
    () => false,
  ));

/**
 * Whether the person decides for an agent's runs as an admin: who manages that agent (`managesAgent`, ADR 0085 addendum
 * of 2026-11-17), never who merely holds "Edit agents" over a private agent. The agent is `row.agent`, or read here
 * (its `REACH_COLUMNS` only); one no longer there leaves the key alone.
 */
async function managesRunAgent(
  db: Executor,
  userId: string,
  membership: Membership,
  row: Pick<StoppableRun, "run" | "agent">,
) {
  if (!can(membership, "manage_agents")) return false;
  const [agent] = row.agent
    ? [row.agent]
    : await db
        .select(REACH_COLUMNS)
        .from(agents)
        .where(and(eq(agents.orgId, row.run.orgId), eq(agents.id, row.run.agentId)));
  return !agent || managesAgent(agent, userId, membership);
}

export { canceledBy, RUN_HEARTBEAT_MS, RUN_STALE_MS } from "./runs";

/**
 * Stops an agent's run (`POST …/runs/{runId}/cancel`), for who may (`mayStopRun`).
 * - Queued: it never starts (its job is dropped).
 * - Waiting for an approval or an answer: it ends; the approval or question is canceled.
 * - Running: the worker aborts the model stream (usage so far is recorded),
 *   stops before the next tool, kills running code, and posts what the agent
 *   wrote so far with "Stopped by …" (stopped to read a message, `sendMessageId`, it says no stop).
 * The UI hears `run.canceled` at once. Audited. Messages sent to it that it hasn't read get a run
 * of their own (`releaseInbox`), except `stopMessageId`: the message that asked it to stop.
 */
export async function cancelRun(
  deps: { db: Database; pubsub?: PubSub },
  userId: string,
  orgId: string,
  runId: string,
  /**
   * `chain`: what the run asked of other agents stops with it, all the way down (`stopHelpers`).
   * `sendMessageId`: "Parar e mandar" to a computer brain: the message it is stopped to read (`stoppedToSend`).
   * `byAgentId`: the agent that stops it at the person's word (the right hand).
   */
  options: {
    stopMessageId?: string;
    sendMessageId?: string;
    reason?: string;
    tell?: boolean;
    chain?: boolean;
    byAgentId?: string;
  } = {},
): Promise<{ id: string; status: RunStatus; previousStatus: RunStatus }> {
  const { db } = deps;
  const membership = await requireActiveMembership(db, userId, orgId);
  const [row] = await db
    .select({
      run: agentRuns,
      agent: REACH_COLUMNS,
      ownerUserId: agents.ownerUserId,
      ownerRoleId: agents.ownerRoleId,
      requester: runRequester,
      channelKind: channels.kind,
    })
    .from(agentRuns)
    .innerJoin(agents, eq(agents.id, agentRuns.agentId))
    .leftJoin(messages, and(eq(messages.id, agentRuns.triggerMessageId), eq(messages.orgId, agentRuns.orgId)))
    .leftJoin(channels, eq(channels.id, agentRuns.channelId))
    .where(and(eq(agentRuns.id, runId), eq(agentRuns.orgId, orgId)));
  if (!row) throw new NotFoundError("Run not found");
  if (!(await mayStopRun(db, userId, membership, row)))
    throw new ForbiddenError("Only who asked, the agent's owner or an admin can stop it", "run.cancel_forbidden");

  // Loaded here: consultations stop their runs through this module.
  const helpers = options.chain
    ? await (await import("./consultations")).stopHelpers(deps, userId, orgId, runId, options.reason)
    : [];
  // It ended as the person pressed stop, but what it asked was still on: that stopped, and its agent reads so.
  const by = options.byAgentId;
  if (helpers.length > 0 && isTerminal(row.run.status)) {
    await tellAgentStopped(deps, row.run, row.run.status, userId, options.reason, helpers, by).catch(() => null);
    return { id: row.run.id, status: row.run.status, previousStatus: row.run.status };
  }
  // The agent's owner or who manages it decides for the whole conversation; who asked, only for what they sent.
  const forAll = ownsRunAgent(row, userId, membership) || (await managesRunAgent(db, userId, membership, row));
  const stopped = await stopRun(
    deps,
    orgId,
    row.run,
    row.channelKind,
    { type: "person", id: userId, ...(by ? { agentId: by } : {}) },
    {
      ...options,
      forAll,
    },
  );
  // The agent is told (ADR 0128), unless the stop came with a message to it ("Parar e mandar": that message says it)
  // or the agent stopped it itself on a person's word (`tell: false`).
  if (!options.stopMessageId && !options.sendMessageId && options.tell !== false) {
    await tellAgentStopped(deps, row.run, stopped.previousStatus, userId, options.reason, helpers, by).catch(
      () => null,
    );
  }
  // Its usage note's "Don't run it" speaks for every turn that note took in, each for who may stop it.
  for (const id of stopped.joined ?? [])
    await cancelRun(deps, userId, orgId, id, { tell: false, ...(by ? { byAgentId: by } : {}) }).catch(() => null);
  return stopped;
}

/**
 * Ends a run that hasn't finished: its pending approvals, questions and
 * secret requests close, its queued jobs are dropped, the worker running it
 * aborts, and the app hears it stopped. `actor`: the person who stopped it (or the agent at their word),
 * or the system (a consultation nobody waits for anymore, ADR 0034), kept on the run (`stopError`).
 * Its unread messages are handed on, and an agent whose question it answered
 * hears it couldn't: by the worker executing it once it has posted the stop
 * (it may restart from a "Parar e mandar"), else here.
 */
export async function stopRun(
  deps: { db: Database; pubsub?: PubSub },
  orgId: string,
  start: typeof agentRuns.$inferSelect,
  channelKind: string | null,
  actor: StopActor,
  /** `forAll`: the person stops a conversation's catch-up for everyone in it (the agent's owner, an admin). */
  options: { stopMessageId?: string; sendMessageId?: string; forAll?: boolean } = {},
): Promise<{ id: string; status: RunStatus; previousStatus: RunStatus; joined?: string[] }> {
  const { db } = deps;
  const error = stopError(actor);
  let run = start;
  let previous: RunStatus = run.status;
  let line: string | null = null;
  for (let attempt = 0; ; attempt++) {
    if (isTerminal(run.status)) throw new ConflictError("This task already ended", "run_finished");
    previous = run.status;
    line = lineMachineOf(run);
    const status = run.status;
    let closedSecrets: SecretRequestRow[] = [];
    let closedQuestions: AgentQuestionRow[] = [];
    let closedApprovals: (typeof approvals.$inferSelect)[] = [];
    let heldPost: Message | null = null;
    const done = await db.transaction(async (tx) => {
      const moved = await transitionRun(tx, run.id, status, "canceled", { error });
      if (!moved) return null;
      // Parked with a reply held for its wording, nobody runs its worker's stop (`stopCanceled`): that finished answer
      // is posted here, already as the run would publish it, or the person never sees it. Stopped to read a message
      // ("Parar e mandar"), it goes just before that message, as written, with no stop said.
      const held = (moved.transcript as { heldWording?: string } | null)?.heldWording;
      if (held && status !== "running" && !moved.background && !moved.workId && actor.type === "person") {
        const [sent] = options.sendMessageId
          ? await tx
              .select({ createdAt: messages.createdAt })
              .from(messages)
              .where(and(eq(messages.orgId, orgId), eq(messages.id, options.sendMessageId)))
          : [];
        const [person] = sent ? [] : await tx.select({ name: users.name }).from(users).where(eq(users.id, actor.id));
        const [stopper] =
          sent || !actor.agentId
            ? []
            : await tx.select({ name: agents.name }).from(agents).where(eq(agents.id, actor.agentId));
        heldPost = await insertMessage(tx, {
          orgId,
          channelId: moved.channelId,
          threadId: replyThreadOf(moved),
          author: { type: "agent", agentId: moved.agentId, runId: moved.id, hop: moved.hop },
          ...(sent
            ? { body: held, createdAt: new Date(sent.createdAt.getTime() - 1) }
            : {
                body: `${held}\n\n${stopNote(await lineLocale(tx, orgId, null, moved.id), person?.name, stopper?.name)}`,
                meta: {
                  canceled: {
                    byUserId: actor.id,
                    ...(actor.agentId ? { byAgentId: actor.agentId } : {}),
                    text: held,
                  },
                },
              }),
        });
        await addRunStep(tx, moved, "message", { messageId: heldPost.id, held: true });
        await tx
          .update(agentRuns)
          .set({ replyMessageId: heldPost.id, transcript: sql`${agentRuns.transcript} - 'heldWording'` })
          .where(eq(agentRuns.id, moved.id));
      }
      // The "stop" itself needs no answer: it never gets a run of its own.
      if (options.stopMessageId) {
        await tx
          .update(agentRuns)
          .set({ pendingMessageIds: sql`array_remove(${agentRuns.pendingMessageIds}, ${options.stopMessageId}::uuid)` })
          .where(eq(agentRuns.id, run.id));
        // A turn that took it live gives it back when it ends: marked, so it is not handed on then (`returnToInbox`).
        await tx
          .update(messages)
          .set({
            meta: sql`jsonb_set(${messages.meta}, '{stopOfRunIds}', coalesce(${messages.meta}->'stopOfRunIds', '[]'::jsonb) || to_jsonb(${run.id}::text))`,
          })
          .where(and(eq(messages.orgId, orgId), eq(messages.id, options.stopMessageId)));
      }
      // Stopped to read this message: the message says so, and the run's end posts no stop (`stoppedToSend`).
      if (options.sendMessageId) {
        await tx
          .update(messages)
          .set({
            meta: sql`jsonb_set(${messages.meta}, '{stoppedRunIds}', coalesce(${messages.meta}->'stoppedRunIds', '[]'::jsonb) || to_jsonb(${run.id}::text))`,
          })
          .where(and(eq(messages.orgId, orgId), eq(messages.id, options.sendMessageId)));
      }
      const now = new Date();
      closedApprovals = await tx
        .update(approvals)
        .set({ status: "canceled", decidedAt: now })
        .where(and(eq(approvals.runId, run.id), eq(approvals.status, "pending")))
        .returning();
      // Their cards close too, or "Responder" would stay offered on a question nobody can answer anymore.
      closedQuestions = await tx
        .update(agentQuestions)
        .set({ status: "canceled" })
        .where(and(eq(agentQuestions.runId, run.id), eq(agentQuestions.status, "open")))
        .returning();
      for (const q of closedQuestions) await syncQuestionMessage(tx, q);
      // Its secret requests close too; each terminal row queues runner key cleanup.
      closedSecrets = await cancelSecretRequests(tx, run.id);
      for (const r of closedSecrets) await syncSecretMessage(tx, r);
      // Jobs of this run that haven't started never will.
      await tx.delete(outbox).where(and(jobsOfRun(run.id), eq(outbox.status, "pending")));
      // Its code session closed (ADR 0215 §17): nothing runs there any more, so what it was sent and didn't read goes
      // with it. Left in its inbox, its worker's stop or the ended-inbox sweep would hand it on to a run there.
      if (error === "code_session_closed")
        await tx.update(agentRuns).set({ pendingMessageIds: [], afterMessageIds: [] }).where(eq(agentRuns.id, run.id));
      await recordAudit(tx, {
        orgId,
        // The right hand's stop is its own, on behalf of the person whose word it acted on.
        actor:
          actor.type === "system"
            ? { type: "system", id: null }
            : actor.agentId
              ? { type: "agent", id: actor.agentId }
              : { type: "person", id: actor.id },
        ...(actor.type === "person" && actor.agentId ? { onBehalfOfUserId: actor.id } : {}),
        action: "run.canceled",
        target: { type: "agent_run", id: run.id },
        details: { agentId: run.agentId, from: status, ...(actor.type === "system" ? { reason: actor.reason } : {}) },
      });
      return moved;
    });
    if (done) {
      run = done;
      if (heldPost && deps.pubsub) await publishMessageCreated(deps.pubsub, messageView(heldPost));
      for (const r of closedSecrets) await publishSecret(deps, r, "secret.updated");
      // Their cards say canceled and they leave the inbox: nothing waits on a person for a run that stopped.
      for (const a of closedApprovals) await publishApproval(deps, a, "approval.decided").catch(() => {});
      for (const q of closedQuestions) {
        await publishQuestion(deps.pubsub, q, "question.answered");
        // Out of everyone's inbox too: a question nobody can answer any more never waits on a person.
        await resolveQuestionNotifications(deps, orgId, q.id).catch(() => {});
      }
      break;
    }
    if (attempt >= 3) throw new ConflictError("This task changed state. Try again.", "run.state_changed");
    const [fresh] = await db.select().from(agentRuns).where(eq(agentRuns.id, run.id));
    if (!fresh) throw new NotFoundError("Run not found");
    run = fresh;
  }

  // A call of its turn still on its way here never starts (`addRunStep`); one that started is aborted below.
  if (previous === "running") await revokeRunToolTokens(db, { runId: run.id }).catch(() => {});
  // The worker running it (here or on another instance) aborts and posts what was written (`stopCanceled`).
  abortLocalRun(run.id);
  if (deps.pubsub) await deps.pubsub.publish(RUN_CANCEL_TOPIC, { type: "run.cancel", runId: run.id }).catch(() => {});
  if (deps.pubsub && previous === "running")
    await cancelTurnThere({ db, pubsub: deps.pubsub }, orgId, run.id).catch(() => {});
  // Waiting on its plan or budget: its note or card says it won't run when the limit is back.
  const wait = (run.transcript as { waitingForBrain?: { code?: string; waitKey?: string } } | null)?.waitingForBrain;
  let joined: string[] = [];
  /**
   * A conversation's catch-up a person said not to run: what they sent it goes with it (`all`: everything it took in,
   * when the agent's owner or an admin said so). Someone else's ask that joined it still gets its answer.
   */
  let dropped: "all" | string[] = [];
  if (previous === "waiting_input" && wait?.code) {
    // Loaded here: the usage pause checks who may stop a run through this module.
    const { USAGE_WAIT_CODES, lineHeadLooks, usageNoteHandOn, usageWaitCanceled } = await import("./usage-pause");
    if (USAGE_WAIT_CODES.has(wait.code)) {
      if (actor.type === "person") {
        joined = (await usageWaitCanceled(deps, run).catch(() => null)) ?? [];
        if (wait.code !== "usage_pause") {
          dropped = options.forAll
            ? "all"
            : run.pendingMessageIds.length === 0
              ? []
              : (
                  await db
                    .select({ id: messages.id })
                    .from(messages)
                    .where(
                      and(
                        eq(messages.orgId, orgId),
                        inArray(messages.id, run.pendingMessageIds),
                        eq(messages.authorUserId, actor.id),
                      ),
                    )
                ).map((m) => m.id);
        }
      } else {
        // Stopped by the system: the turns its note took in still wait, so the note speaks on for them.
        const reason = actor.reason === "agent_archived" ? "archived" : undefined;
        await usageNoteHandOn(deps, run, reason ? { reason } : {}).catch(() => null);
      }
      if (wait.waitKey) await lineHeadLooks(db, orgId, wait.waitKey).catch(() => null);
    }
  }
  // Long work (ADR 0121): its end goes home now ("Parado por …"), whoever runs it; the card goes back to A fazer.
  if (run.workId)
    await endWork(
      { ...deps, stoppedWhileRunning: previous === "running" && !options.sendMessageId },
      run,
      "canceled",
    ).catch(() => null);
  // A routine's background run is stopped quietly (ADR 0053 §6.7): nothing in a conversation, its ledger
  // ends `canceled` with who stopped it. Any other stop of it (a pause, a delete, the next slot) is closed
  // by whoever stopped it, with its own reason.
  if (run.background && actor.type === "person") {
    await closeRoutineRun(deps, run, { status: "canceled", code: "stopped", byUserId: actor.id }).catch(() => null);
  }
  // The app drops "pensando…" right away.
  const where = {
    channelId: run.channelId,
    threadId: replyThreadOf(run),
    agentId: run.agentId,
    runId: run.id,
  };
  const bg = run.background || run.workId ? { background: true as const } : {};
  // A background work already has its public end. A foreground stop notice would add a second bubble.
  if (actor.type === "person" && !run.background && !run.workId)
    await publishChannelEvent(deps.pubsub, {
      type: "run.canceled",
      ...where,
      byUserId: actor.id,
      ...(actor.agentId ? { byAgentId: actor.agentId } : {}),
    });
  await publishChannelEvent(deps.pubsub, { type: "agent.run", ...where, ...bg, status: "canceled" });
  // Its line ends with the run (ADR 0084 §11), and so does its place in its person's Live Activity (ADR 0210).
  await announceAgentStatus(deps.pubsub, run.orgId, run.agentId).catch(() => {});
  await queueLiveActivityRun(db, run).catch(() => {});
  if (line) await publishQueueChanged(deps.pubsub, run.orgId, line);
  if (previous !== "running" && run.background) {
    await publishChannelEvent(deps.pubsub, { type: "agent.idle", ...where, ...bg });
    await publishChannelEvent(deps.pubsub, { type: "run.finished", ...where, ...bg, status: "canceled" });
  } else if (previous !== "running") {
    // Nobody is executing it: finish it for the app here.
    await publishChannelEvent(deps.pubsub, { type: "agent.idle", ...where, ...bg });
    const passed = run.startedAt ? {} : { passed: true as const };
    await publishChannelEvent(deps.pubsub, { type: "run.finished", ...where, ...bg, status: "canceled", ...passed });
    await publishChannelEvent(deps.pubsub, {
      type: "message.handled",
      channelId: run.channelId,
      messageId: run.triggerMessageId,
      agentId: run.agentId,
      runId: run.id,
      status: "canceled",
      ...passed,
    });
    // Asked out loud in a call: it hears there that the work is over, and waits on nobody.
    const { spokenRunEnded } = await import("./calls/bridge");
    await spokenRunEnded(db, run, "canceled").catch(() => false);
    // It may have been answering another agent's question (ADR 0034): the asker hears it couldn't now, not when
    // the question expires. A running one is heard from its worker, once (`executor.ts`); a run its workspace
    // stopped hands nothing on.
    if ((channelKind === "dm" || channelKind === "task") && !standingErrorDetail(error)) {
      // Loaded here: consultations stop their runs through this module.
      const { onConsultedRunStopped } = await import("./consultations");
      await onConsultedRunStopped(deps, run, error).catch(() => null);
    }
    // The code session's write it held is free now (ADR 0215 §15): a write task queued behind it starts. A running
    // run's worker frees it when the run ends (`afterMissionRunEnded`).
    const kick = await codeSessionQueueToKick(db, run).catch(() => null);
    if (kick) {
      await enqueue(db, {
        orgId: run.orgId,
        kind: "machine.queue_retry",
        payload: { machineId: kick },
        dedupeKey: `machine.queue_retry:${kick}:run:${run.id}`,
      }).catch(() => null);
    }
    // Nobody executes it: what was sent to it and not read gets a run of its own now, unless its workspace
    // or its agent's end stopped it (that run would only fail too), a person said not to run its catch-up, or its
    // code session closed (ADR 0215 §17: nothing runs in a closed session).
    if (
      !standingErrorDetail(error) &&
      dropped !== "all" &&
      error !== "agent_archived" &&
      error !== "code_session_closed"
    ) {
      const exclude = [...(options.stopMessageId ? [options.stopMessageId] : []), ...dropped];
      await releaseInbox(db, deps.pubsub, run, { reason: "canceled", ...(exclude.length ? { exclude } : {}) }).catch(
        () => null,
      );
    }
  }
  return { id: run.id, status: run.status, previousStatus: previous, ...(joined.length ? { joined } : {}) };
}

/** The run a follow-up to another agent took over (`rerouteBurst`): it stops with nothing said. */
export const REROUTED = "rerouted";

/**
 * A person's follow-up went to another agent (it @mentions it, or the router gave it to it) within `quietMs` of their
 * message the router gave to this one: that run, while it has shown nothing (no message of its own) and the follow-up
 * isn't in its inbox too, stops quietly (`REROUTED`), and the agent the follow-up went to answers, reading both
 * (ADR 0112). A run a person started by name (a mention, a DM) is theirs to keep.
 */
export async function rerouteBurst(
  deps: { db: Database; pubsub?: PubSub },
  run: { id: string; agentId: string },
  followUp: Pick<Message, "id" | "orgId" | "channelId" | "threadId" | "authorUserId" | "createdAt">,
  quietMs: number,
) {
  if (!followUp.authorUserId) return [];
  const { db } = deps;
  const since = new Date(followUp.createdAt.getTime() - quietMs);
  const taken = await db
    .select({ run: agentRuns, channelKind: channels.kind })
    .from(agentRuns)
    .innerJoin(messages, and(eq(messages.orgId, agentRuns.orgId), eq(messages.id, agentRuns.triggerMessageId)))
    .leftJoin(channels, eq(channels.id, agentRuns.channelId))
    .where(
      and(
        eq(agentRuns.orgId, followUp.orgId),
        eq(agentRuns.channelId, followUp.channelId),
        eq(agentRuns.trigger, "router"),
        inArray(agentRuns.status, ["queued", "running"]),
        eq(agentRuns.background, false),
        sql`${agentRuns.agentId} <> ${run.agentId}::uuid`,
        sql`not (${followUp.id}::uuid = any(${agentRuns.pendingMessageIds}))`,
        sql`${agentRuns.replyMessageId} is null`,
        eq(messages.authorUserId, followUp.authorUserId),
        sql`${messages.threadId} is not distinct from ${followUp.threadId ?? null}::uuid`,
        gte(messages.createdAt, since),
        sql`${messages.createdAt} <= ${followUp.createdAt.toISOString()}::timestamptz`,
        sql`${messages.id} <> ${followUp.id}::uuid`,
        sql`not exists (select 1 from ${messages} said where said.org_id = ${agentRuns.orgId}
          and said.agent_run_id = ${agentRuns.id} and said.created_at >= ${since.toISOString()}::timestamptz)`,
      ),
    );
  const stopped: string[] = [];
  for (const { run: before, channelKind } of taken) {
    const done = await stopRun(deps, followUp.orgId, before, channelKind, { type: "system", reason: REROUTED }).catch(
      () => null,
    );
    if (done) stopped.push(done.id);
  }
  return stopped;
}

/**
 * Ends what a closed workspace's agents (or, with `agentId`, an agent being deleted) still have going: every run
 * not finished stops with `reason` (the refusal's text, or `agent_archived`) and hands nothing on, a routine's run
 * closes under `code`, its computers stop its tasks, and its agents' desktops end with whatever runs on them
 * (nothing else stops a desktop: they stay on).
 */
export async function stopOrgWork(
  deps: { db: Database; pubsub?: PubSub; hub?: Pick<MachineHub, "call"> },
  orgId: string,
  reason: string,
  code: "org_suspended" | "org_deleting" | "deleted" = "org_suspended",
  agentId?: string,
) {
  const live = await deps.db
    .select({ run: agentRuns, channelKind: channels.kind })
    .from(agentRuns)
    .leftJoin(channels, eq(channels.id, agentRuns.channelId))
    .where(
      and(
        eq(agentRuns.orgId, orgId),
        inArray(agentRuns.status, [...ACTIVE_RUN_STATUSES]),
        agentId ? eq(agentRuns.agentId, agentId) : undefined,
      ),
    );
  // Wakes still waiting outside any run (ADR 0032 "Calm wakes") never start.
  await deps.db
    .delete(outbox)
    .where(
      and(
        eq(outbox.orgId, orgId),
        eq(outbox.kind, INBOX_JOB),
        eq(outbox.status, "pending"),
        agentId ? sql`${outbox.payload}->>'agentId' = ${agentId}` : undefined,
      ),
    );
  for (const { run, channelKind } of live) {
    await stopRun(deps, orgId, run, channelKind, { type: "system", reason }).catch(() => null);
    // A routine's run: its ledger says why (`stopRun` closes it only for a person).
    if (run.background) {
      await closeRoutineRun(deps, run, { status: "canceled", code }).catch(() => null);
    }
  }
  const { hub } = deps;
  // A computer that doesn't answer soon can't hold up the caller: its tasks end here instead.
  const call: TaskCall | undefined = hub
    ? (machineId, request) => hub.call(machineId, request, { timeoutMs: 15_000 })
    : undefined;
  await cancelOrgTasks({ db: deps.db, pubsub: deps.pubsub, call }, orgId, "system", agentId);
  if (!hub) return;
  const desktops = await deps.db
    .select({ id: agents.id, handle: agents.handle, name: agents.name, machineId: machines.id })
    .from(agents)
    .innerJoin(machines, eq(machines.id, agents.machineId))
    .where(
      and(
        eq(agents.orgId, orgId),
        gte(machines.protocol, DESKTOP_PROTOCOL),
        agentId ? eq(agents.id, agentId) : undefined,
      ),
    );
  // The right hand's desktops are its people's seats, each on the computer it sits on (ADR 0175).
  const seats = !agentId || (await isRightHandId(deps.db, orgId, agentId)) ? await seatScopes(deps.db, orgId) : [];
  const stops: { machineId: string; agent: AgentScope }[] = desktops.map(({ machineId, ...agent }) => ({
    machineId,
    agent,
  }));
  stops.push(...seats);
  await Promise.all(
    stops.map(({ machineId, agent }) =>
      hub.call(machineId, { op: "desktop.session.stop", agent }, { timeoutMs: 15_000 }).catch(() => null),
    ),
  );
}
