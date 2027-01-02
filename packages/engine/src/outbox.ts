import { startInFlight } from "@agenteschat/adapters/in-flight";
import {
  and,
  type Database,
  type Executor,
  eq,
  inArray,
  notInArray,
  rowsOf,
  type SQL,
  schema,
  sql,
} from "@agenteschat/db";
import { errorNumber } from "./errors";
import { percentile } from "./format";
import { RUN_TOOL_TOKEN_TTL_MS } from "./run-tool-tokens";

const { outbox } = schema;

export type OutboxJob = typeof outbox.$inferSelect;

/**
 * Postgres outbox + job queue (docs/adr/0005-postgres-outbox.md).
 *
 * - `enqueue` runs inside the caller's transaction, so the job exists iff the
 *   change that caused it committed.
 * - Workers claim due rows with `FOR UPDATE SKIP LOCKED` and a lease, renewed
 *   while the handler runs; a worker that dies mid-job stops renewing, loses
 *   the lease and another worker retries it. Not the job of an agent run
 *   still running: the stale-run sweep takes that one (`orphanedRunJobSql`).
 * - Renewing, finishing and failing a job are fenced by its claim (`held`):
 *   a late worker never overwrites a later claim, its own included.
 * - Failures retry with backoff until `max_attempts`, then the row is `failed`.
 *
 * Handlers must be idempotent: a job can run more than once (lease expiry).
 */
export interface EnqueueInput {
  /** Null only for jobs outside any organization (e.g. a password-reset email). */
  orgId: string | null;
  kind: string;
  payload: Record<string, unknown>;
  /** Enqueueing the same key twice is a no-op. */
  dedupeKey?: string;
  runAt?: Date;
  maxAttempts?: number;
}

const rowOf = (input: EnqueueInput) => ({
  orgId: input.orgId,
  kind: input.kind,
  payload: input.payload,
  dedupeKey: input.dedupeKey,
  nextAttemptAt: input.runAt ?? new Date(),
  maxAttempts: input.maxAttempts ?? 8,
});

export async function enqueue(db: Executor, input: EnqueueInput): Promise<void> {
  await db.insert(outbox).values(rowOf(input)).onConflictDoNothing();
}

const ENQUEUE_BATCH = 500;

/** `enqueue` for many jobs, `ENQUEUE_BATCH` a statement. Returns how many it queued: a key already taken isn't. */
export async function enqueueBatch(db: Executor, inputs: EnqueueInput[]): Promise<number> {
  let queued = 0;
  for (let i = 0; i < inputs.length; i += ENQUEUE_BATCH) {
    const rows = await db
      .insert(outbox)
      .values(inputs.slice(i, i + ENQUEUE_BATCH).map(rowOf))
      .onConflictDoNothing()
      .returning({ id: outbox.id });
    queued += rows.length;
  }
  return queued;
}

/**
 * A claimed job is invisible to other workers for this long; `runJob` renews it every third of it while the handler
 * runs. Also how late the jobs of a worker that died come back.
 */
export const DEFAULT_LEASE_MS = 2 * 60_000;

/** A handler still running after this (hung on a socket) stops renewing: its lease expires and another worker retries. */
export const MAX_RENEWED_MS = 6 * 3600_000;
/**
 * The same for an agent's run, whose one turn on a computer may take as long as its tool token lives
 * (`requestTimeoutMs`): with its lease lapsed, a second job of the run would no longer see the first at work and would
 * run it beside it.
 */
export const MAX_RUN_RENEWED_MS = RUN_TOOL_TOKEN_TTL_MS + 3600_000;

/** Delay before attempt n+1 after n failed attempts (last value repeats). */
export const RETRY_BACKOFF_MS = [5_000, 30_000, 2 * 60_000, 10 * 60_000, 30 * 60_000, 60 * 60_000, 3 * 3600_000];

export const retryDelayMs = (attempts: number) =>
  RETRY_BACKOFF_MS[Math.min(Math.max(attempts, 1), RETRY_BACKOFF_MS.length) - 1] ?? 60_000;

export interface ClaimOptions {
  workerId: string;
  batchSize?: number;
  leaseMs?: number;
  now?: Date;
  /** At most this many quick jobs in this claim: the pump's room for them (`LaneLimits`). Undefined: no cap. */
  maxQuick?: number;
  /** Kinds this process leaves to the others: a worker process leaves `APP_JOB_KINDS` to the app. */
  skipKinds?: string[];
  /**
   * The only kinds this process may claim: the ones it has a handler for (`processOutbox` and the pump pass their
   * handler map's). During a rolling deploy an older process leaves a kind only newer ones know to them, instead of
   * failing it. Undefined: every kind.
   */
  kinds?: string[];
  /**
   * At most this many long jobs in this claim (`LONG_JOB_KINDS`), background ones included: the pump's
   * free long slots. Undefined: no cap (batches, tests).
   */
  maxLong?: number;
  /**
   * At most this many background jobs in this claim (`backgroundJobSql`): the pump's free background
   * slots. Undefined: no cap (batches, tests).
   */
  maxBackground?: number;
  /** Of the long room, the slots background jobs leave free (`personSlotsOf`). Undefined: none. */
  keepLong?: number;
  /**
   * Each lane's jobs one workspace (jobs of none: one kind) may hold running at once, on every worker, while another
   * one has jobs due or running in that lane (`workspaceCapOf`). Undefined: no cap (batches, tests).
   */
  workspaceCaps?: Record<Lane, number>;
  /**
   * Of the long room, the slots a workspace past its cap leaves free, so the others' runs that come in start at once; it
   * may take the rest. Undefined: it takes none.
   */
  keepForShare?: number;
  /** Measurements: `queue_wait_ms` for each claimed job (from when it was due to when a worker took it). */
  onTiming?(name: string, ms: number, attrs: Record<string, unknown>): void;
}

/** A claimed job, and its lane: long work and background work count against the pump's slots for them. */
export type ClaimedJob = OutboxJob & { long: boolean; background: boolean };

/**
 * Kinds that can hold a slot for minutes, or that sweeps queue by the hundred with nobody waiting on them
 * (ADR 0053 §10). They share the long slots, so a quick job (a message's routing, its notifications, search
 * indexing, push, email) never waits behind them. Every other kind is quick. Background work is long too. A call's
 * recap is quick, though on a plan it takes turns of minutes: its people wait on it as the call ends, never behind a
 * busy workspace's agent runs, and a workspace holds only its share of the quick slots (`workspaceCapOf`).
 */
export const LONG_JOB_KINDS = [
  "agent_run.execute",
  "routine.run",
  "autonomy.later",
  "agent_work.check_in",
  "agent.follow_up",
  "context.consolidate",
  "context.reflect",
  "coding.poll",
  "search.reindex",
  "storage.migrate",
  "skills.update",
  "vault.sync",
  "org.delete",
  "account.delete",
  "channel.delete",
  "org.files.purge",
  "user.files.purge",
  // The right hand's sweeps: a card per member at the same hour, a look at each workspace every few minutes.
  "team_week.post",
  "team_day.post",
  "team_watch.check",
  "agent_quality.week",
  // A model call each, the weekly one queued for every workspace at once (`right-hand-rules.ts`).
  "right_hand.rule_spread",
  "right_hand.instruction_conflicts",
  // Pictures for a canvas (ADR 0197): up to four provider calls of a minute or so each.
  "live.image",
  "captcha.advance",
  "captcha.poll",
  // A coding CLI's new release without a vendor hash is downloaded whole to hash it.
  "clis.releases",
  // A file uploaded in parts is read whole, as a stream, for its hash.
  "file.hash",
  // An agent's inbox at the email provider: a workspace renamed or purged queues one per agent (`agent-mail/`). And
  // its own domain: looked at there and in DNS, and all its agents moved onto it.
  "agent_mail.provision",
  "agent_mail.release",
  "agent_mail.rename",
  "agent_mail.domain",
  "agent_mail.domain_release",
  "agent_mail.move",
  // An email read back from the provider: after an outage the catch-up queues them by the hundred.
  "agent_mail.received",
];

const longJobSql = inArray(outbox.kind, LONG_JOB_KINDS);

/**
 * Maximum number of concurrently running jobs per kind across all workers.
 * Keeps heavy weekly sweeps from saturating DB connections or CPU on bursts and simultaneous retries
 * without blocking or delaying other job kinds.
 */
export const KIND_MAX_CONCURRENCY: Record<string, number> = {
  "agent_quality.week": 2,
};

/**
 * Kinds only a process serving the app runs (`SERVER_ROLE=all`), never a worker: a push waits while its person has the
 * app open, and in core only the process holding their socket knows that (`Presence`, in memory); a look at the agents'
 * AI in a call reads what their answers found, and opens what those use (`calls/voice-ai.ts`, in memory too).
 */
export const APP_JOB_KINDS = ["push.send", "call.ai"];

/** The id under `key` in a job's payload (null for a malformed payload). */
const payloadId = (key: "runId" | "routineRunId") => {
  const field = sql.raw(`'${key}'`);
  return sql`case when ${outbox.payload}->>${field} ~ '^[0-9a-fA-F-]{36}$' then (${outbox.payload}->>${field})::uuid end`;
};

/** The run an `agent_run.execute` job executes (null for a malformed payload). */
const runOfJob = payloadId("runId");

const RUN_JOB = "agent_run.execute";

/**
 * A run's jobs, by name: every one is named `agent_run.execute:<run id>`, then why it woke the run. Written as
 * `outbox_run_jobs_idx` is (the kind is the index's condition, and the planner reads `starts_with` as a range of it):
 * a few rows, where the payload's run id is a scan of every job of every run. A finished job's payload is cleared after
 * 30 days, and its name stays.
 */
export const jobsOfRun = (runId: string) =>
  and(eq(outbox.kind, RUN_JOB), sql`starts_with(${outbox.dedupeKey}, ${`${RUN_JOB}:${runId}`})`);

/**
 * Background work (ADR 0053 §10): a routine firing (`routine.run`), or the execution of a routine's
 * background run (`agent_run.execute` of a run with `agent_runs.background`). A person's message never
 * waits behind it: it holds at most half of a worker's long slots. Both kinds are in `LONG_JOB_KINDS`.
 * A widget's test before it is made (a draft, ADR 0135 §16) isn't: its creator watches the preview build, so its
 * routine's firing and its run take a person's slots.
 */
const backgroundJobSql = sql`((${outbox.kind} = 'routine.run' and not exists (
    select 1 from ${schema.routineRuns} rr join ${schema.dashboardWidgets} w on w.routine_id = rr.routine_id and w.draft
    where rr.id = ${payloadId("routineRunId")}))
  or (${outbox.kind} = 'agent_run.execute' and exists (
    select 1 from ${schema.agentRuns} r where r.id = ${runOfJob} and r.background and not exists (
      select 1 from ${schema.dashboardWidgets} w join ${schema.routineRuns} rr on rr.routine_id = w.routine_id
      where w.org_id = r.org_id and w.draft and rr.agent_run_id = r.id))))`;

/**
 * The job of a run still `running`. When its worker stops holding it without handing it back (it died, or a step
 * outlived the shutdown's drain), the stale-run sweep takes it (`recoverStaleRuns`: a tool cut in half fails the
 * run instead of running twice), never a plain retry.
 */
const orphanedRunJobSql = sql`(${outbox.kind} = 'agent_run.execute' and exists (
  select 1 from ${schema.agentRuns} r where r.id = ${runOfJob} and r.status = 'running'))`;

/**
 * The kinds a process may claim (`ClaimOptions.kinds`). Only what it claims and what it waits on are limited to them:
 * the jobs other processes run still count against a workspace's cap.
 */
const handledSql = (kinds: string[] | undefined) =>
  kinds === undefined ? sql`true` : kinds.length > 0 ? inArray(outbox.kind, kinds) : sql`false`;

const LEASE_LOST = "lease expired on the final attempt";

/** Each lane's jobs, less the kinds this process leaves to the others (`ClaimOptions.skipKinds`). */
function laneJobs(skipKinds: string[] = []): Record<Lane, SQL> {
  const mine = skipKinds.length > 0 ? sql` and not ${inArray(outbox.kind, skipKinds)}` : sql``;
  return {
    quick: sql`not ${longJobSql}${mine}`,
    long: sql`${longJobSql} and not ${backgroundJobSql}${mine}`,
    background: sql`${backgroundJobSql}${mine}`,
  };
}

/**
 * Claims due jobs: pending ones whose time has come, and processing ones whose lease expired (except a dead
 * worker's agent run, `orphanedRunJobSql`). Quick jobs first, then long ones up to `maxLong` in the slots left,
 * then background ones up to `maxBackground` in the long room left.
 */
export async function claimJobs(db: Database, options: ProcessOptions): Promise<ClaimedJob[]> {
  const now = options.now ?? new Date();
  const batch = options.batchSize ?? 20;
  const lanes = laneJobs(options.skipKinds);
  const quickRoom = Math.min(batch, options.maxQuick ?? batch);
  const caps = options.workspaceCaps;
  const quick = quickRoom > 0 ? await claimWhere(db, options, now, lanes.quick, quickRoom, caps?.quick) : [];
  const longRoom = Math.min(batch - quick.length, options.maxLong ?? batch);
  const spare = options.keepForShare === undefined ? 0 : Math.max(0, longRoom - options.keepForShare);
  const long = longRoom > 0 ? await claimWhere(db, options, now, lanes.long, longRoom, caps?.long, spare) : [];
  const room = Math.min(longRoom - long.length - (options.keepLong ?? 0), options.maxBackground ?? batch);
  const background = room > 0 ? await claimWhere(db, options, now, lanes.background, room, caps?.background) : [];
  const claimed: ClaimedJob[] = [
    ...quick.map((job) => ({ ...job, long: false, background: false })),
    ...long.map((job) => ({ ...job, long: true, background: false })),
    ...background.map((job) => ({ ...job, long: true, background: true })),
  ];

  // A job whose lease expired after its final attempt is not retried again. Its worker died or hung on it, which
  // nothing else sees: it is told as a failed job.
  const runnable: ClaimedJob[] = [];
  for (const job of claimed) {
    if (job.attempts > job.maxAttempts) {
      await db
        .update(outbox)
        .set({ status: "failed", lockedUntil: null, lastError: job.lastError ?? LEASE_LOST })
        .where(eq(outbox.id, job.id));
      options.onError?.(job, new Error(LEASE_LOST), "failed");
    } else {
      runnable.push(job);
      options.onTiming?.("queue_wait_ms", Math.max(0, now.getTime() - job.nextAttemptAt.getTime()), {
        jobId: job.id,
        kind: job.kind,
        attempt: job.attempts,
        long: job.long,
        background: job.background,
      });
    }
  }
  return runnable;
}

/**
 * Whose turn a job takes: its workspace's. Jobs of no workspace (an email to an address, an account's contact) take
 * theirs by kind, so a backfill of one kind waits on itself alone. Bytewise ("C"), not the database's collation: every
 * claim sorts the lane's due jobs by it.
 */
const turnKey = sql`coalesce(${outbox.orgId}::text, ${outbox.kind}) collate "C"`;

/**
 * One statement (no transaction round trips): lock due rows matching `filter`, skipping locked ones; lease them.
 * Workspaces take turns (ADR 0163): each one's due jobs are ranked oldest first, after the jobs of the lane it
 * already runs on any worker, so a workspace that holds more than another one waiting claims after it, and one
 * workspace's burst, however long, queues only that workspace. Ranked without locks (a window can't take
 * `FOR UPDATE`), then locked and checked again: only the first turns, twice the claim and some, so the lock looks each
 * one up by its id, with room for the ones another worker is taking. With `cap`, a workspace holds at most that many
 * of the lane's jobs while another one has jobs due or running in it: one workspace's burst of slow jobs can't take
 * every slot and every database connection before the others' jobs come in. Alone in the lane, it takes them all. Past
 * its cap it may still take what the claim leaves of `spare`, after every job under a cap: a slot nobody wants makes
 * nobody wait.
 * The rows are locked in a CTE of their own, which runs once: a planner that expects a job or two in the table joins by
 * running a plain subquery again for each row of it, and each time `skip locked` passes the ones just claimed and
 * `limit` lets the next ones through.
 */
function claimWhere(
  db: Database,
  options: ClaimOptions,
  now: Date,
  filter: SQL,
  limit: number,
  cap?: number,
  spare = 0,
) {
  const leaseUntil = new Date(now.getTime() + (options.leaseMs ?? DEFAULT_LEASE_MS));
  const at = sql`${now.toISOString()}::timestamptz`;
  const mine = sql`not (${outbox.status} = 'processing' and ${orphanedRunJobSql})
    and ${filter} and ${handledSql(options.kinds)}`;
  const due = sql`((${outbox.status} = 'pending' and ${outbox.nextAttemptAt} <= ${at})
      or (${outbox.status} = 'processing' and ${outbox.lockedUntil} < ${at})) and ${mine}`;
  // Each state read alone, in the order of its own partial index, and only then filtered (`offset 0` keeps the two
  // apart): a plain index scan. It clears the entries of finished jobs it walks past, which stay in these indexes until
  // the next vacuum of a table that keeps every done job for days. As one condition Postgres reads bitmaps, which
  // never clear any: each claim walked every job finished since that vacuum.
  const dueJobs = sql`(
      (select * from ${outbox} where ${outbox.status} = 'pending' and ${outbox.nextAttemptAt} <= ${at}
        order by ${outbox.nextAttemptAt} offset 0)
      union all
      (select * from ${outbox} where ${outbox.status} = 'processing' and ${outbox.lockedUntil} < ${at}
        order by ${outbox.lockedUntil} offset 0)
    ) as ${outbox}`;
  // ponytail: every due job of the lane is read and sorted by workspace; about 60 ms for 100,000 on PGlite. Past
  // backlogs like that, an index on (workspace, due) and a lateral per workspace.
  const room = limit * 2 + 64;
  // ponytail: the cap is checked as the claim ranks, not under its locks: workers claiming at the same instant may each
  // fill it once. A lock per workspace if that overshoot ever matters.
  const capped =
    cap === undefined
      ? sql`true`
      : sql`(coalesce(b.n, 0) + c.nth <= ${cap}
          or (select count(*) from (select key from busy union select key from cands) k) = 1)`;
  const kindCaps = Object.entries(KIND_MAX_CONCURRENCY);
  const limitedKinds = kindCaps.map(([k]) => k);
  const kindCapSql =
    kindCaps.length > 0
      ? sql`case ${outbox.kind} ${sql.join(
          kindCaps.map(([k, max]) => sql`when ${k} then ${max}::int`),
          sql` `,
        )} end`
      : sql`null::int`;
  return db
    .update(outbox)
    .set({
      status: "processing",
      attempts: sql`${outbox.attempts} + 1`,
      lockedUntil: leaseUntil,
      lockedBy: options.workerId,
    })
    .where(
      sql`${outbox.id} in (
        with busy as materialized (
          select ${turnKey} as key, count(*)::int as n from ${outbox}
          where ${outbox.status} = 'processing' and ${outbox.lockedUntil} >= ${at} and ${filter}
          group by 1
        ), busy_kind as materialized (
          select ${outbox.kind} as kind, count(*)::int as n from ${outbox}
          where ${outbox.status} = 'processing' and ${outbox.lockedUntil} >= ${at}
            and ${limitedKinds.length > 0 ? inArray(outbox.kind, limitedKinds) : sql`false`}
          group by 1
        ), eligible as materialized (
          select * from (
            select ${outbox.id} as id, ${turnKey} as key, ${outbox.nextAttemptAt} as due_at,
              ${kindCapSql} as kind_cap,
              coalesce(bk.n, 0) as kind_busy,
              row_number() over (partition by ${outbox.kind} order by ${outbox.nextAttemptAt}, ${outbox.id}) as kind_nth
            from ${dueJobs} left join busy_kind bk on bk.kind = ${outbox.kind}
            where ${mine}
          ) e where e.kind_cap is null or e.kind_busy + e.kind_nth <= e.kind_cap
        ), cands as materialized (
          select * from (
            select e.id, e.key, e.due_at,
              row_number() over (partition by e.key order by e.due_at, e.id) as nth
            from eligible e
          ) c where c.nth <= ${room}
        ), turns as materialized (
          select id, due_at, turn from (
            select c.id, c.due_at, coalesce(b.n, 0) + c.nth as turn, ${capped} as fair,
              row_number() over (order by coalesce(b.n, 0) + c.nth, c.due_at) as place
            from cands c left join busy b on b.key = c.key
          ) t
          where fair or place <= ${spare}
          order by turn, due_at
          limit ${room}
        ), taken as materialized (
          select ${outbox.id} as id from ${outbox} join turns t on t.id = ${outbox.id}
          where ${due}
          order by t.turn, t.due_at
          limit ${limit}
          for update of ${outbox} skip locked
        )
        select id from taken)`,
    )
    .returning();
}

/**
 * This claim of the job, still held. A worker's id is one per process, so the attempt it was claimed for tells this
 * claim from a later one by the same worker.
 */
const held = (job: OutboxJob) =>
  and(
    eq(outbox.id, job.id),
    eq(outbox.status, "processing"),
    eq(outbox.lockedBy, job.lockedBy ?? ""),
    eq(outbox.attempts, job.attempts),
  );

/** Extends a running job's lease, unless it was taken over. Returns whether it still holds the job. */
export async function renewLease(
  db: Database,
  job: OutboxJob,
  leaseMs = DEFAULT_LEASE_MS,
  now = new Date(),
): Promise<boolean> {
  const rows = await db
    .update(outbox)
    .set({ lockedUntil: new Date(now.getTime() + leaseMs) })
    .where(held(job))
    .returning({ id: outbox.id });
  return rows.length > 0;
}

/** Marks a job done, unless it was taken over after its lease expired. Can share a transaction with its effects. */
export async function completeJob(db: Executor, job: OutboxJob, now = new Date()): Promise<boolean> {
  const rows = await db
    .update(outbox)
    .set({ status: "done", completedAt: now, lockedUntil: null, lastError: null, lastErrorStatus: null })
    .where(held(job))
    .returning({ id: outbox.id });
  return rows.length > 0;
}

/** Back in the queue, due at `at`, with the attempt it was claimed for given back: its worker stopped, not the job. */
const handedBack = (at: Date) => ({
  status: "pending" as const,
  attempts: sql`greatest(${outbox.attempts} - 1, 0)`,
  lockedUntil: null,
  lockedBy: null,
  nextAttemptAt: at,
});

/** A handler that stopped because its worker is shutting down throws an error with `handback: true`. */
export const isHandback = (error: unknown) => (error as { handback?: unknown } | null)?.handback === true;

/**
 * Throw from a handler when what it needs is held by another job (a lock): a handback (`isHandback`), due again after
 * `retryInMs`, so a crowd of jobs waiting on one lock never spends their attempts, nor holds a connection while it waits.
 */
export class BusyJobError extends Error {
  readonly handback = true;
  constructor(
    message: string,
    readonly retryInMs: number,
  ) {
    super(message);
    this.name = "BusyJobError";
  }
}

/**
 * Records a failure: schedules a retry with backoff, or marks the job `failed`. A handback (`isHandback`) is no
 * failure: the job is due again at once (after a `BusyJobError`'s wait), the attempt not spent.
 */
export async function failJob(
  db: Database,
  job: OutboxJob,
  error: unknown,
  options: { retryable: boolean; now?: Date },
): Promise<"retry" | "failed"> {
  const now = options.now ?? new Date();
  const message = (error instanceof Error ? error.message : String(error)).slice(0, 2000);
  // An adapter's error says the status its provider answered (`EmailError`, `PushError`): kept beside the words.
  const said = { lastError: message, lastErrorStatus: errorNumber(error, "status", 100, 599) };
  if (isHandback(error)) {
    await db
      .update(outbox)
      .set({ ...handedBack(new Date(now.getTime() + (error instanceof BusyJobError ? error.retryInMs : 0))), ...said })
      .where(held(job));
    return "retry";
  }
  const final = !options.retryable || job.attempts >= job.maxAttempts;
  await db
    .update(outbox)
    .set(
      final
        ? { status: "failed", ...said, lockedUntil: null }
        : {
            status: "pending",
            ...said,
            lockedUntil: null,
            nextAttemptAt: new Date(now.getTime() + retryDelayMs(job.attempts)),
          },
    )
    .where(held(job));
  return final ? "failed" : "retry";
}

/**
 * A stopping worker's jobs still running: back in the queue at once for the next instance instead of waiting out
 * their lease. Not a run still `running` (`orphanedRunJobSql`): its step may still be under way, a tool that
 * ignores the shutdown included, so the sweep decides once its beat stops. Returns how many.
 */
export async function releaseJobs(db: Database, workerId: string, now = new Date()): Promise<number> {
  const rows = await db
    .update(outbox)
    .set(handedBack(now))
    .where(and(eq(outbox.status, "processing"), eq(outbox.lockedBy, workerId), sql`not ${orphanedRunJobSql}`))
    .returning({ id: outbox.id });
  return rows.length;
}

/** Throw from a handler to fail the job without retrying. `status`: the HTTP status behind it, when a provider refused. */
export class PermanentJobError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "PermanentJobError";
  }
}

export interface JobContext {
  /** True on the job's last allowed attempt: handlers should give up cleanly instead of rethrowing. */
  finalAttempt: boolean;
  /** Whether this claim still holds the job: a stale-run recovery may have taken it since. */
  owned?(): Promise<boolean>;
  /** The handler gave up on `error` without throwing (it ended its work as failed): told like a failed job. */
  failed?(error: unknown): void;
}

export type JobHandler = (job: OutboxJob, ctx: JobContext) => Promise<void>;
export type JobHandlers = Record<string, JobHandler>;

export const isRetryable = (error: unknown) => {
  if (error instanceof PermanentJobError) return false;
  const flag = (error as { retryable?: unknown } | null)?.retryable;
  return typeof flag === "boolean" ? flag : true;
};

export interface ProcessOptions extends ClaimOptions {
  onError?: (job: OutboxJob, error: unknown, outcome: "retry" | "failed") => void;
}

async function runJob(db: Database, handlers: JobHandlers, job: OutboxJob, options: ProcessOptions) {
  const handler = handlers[job.kind];
  // A long handler (an agent run can outlast the lease) keeps its lease so no other worker re-claims it mid-run.
  const leaseMs = options.leaseMs ?? DEFAULT_LEASE_MS;
  const until = Date.now() + (job.kind === RUN_JOB ? MAX_RUN_RENEWED_MS : MAX_RENEWED_MS);
  const renew = setInterval(() => {
    if (Date.now() > until) return clearInterval(renew);
    // Taken over (our lease lapsed, or a stale-run recovery ended it): renewing again can't help.
    void renewLease(db, job, leaseMs).then(
      (owned) => owned || clearInterval(renew),
      () => undefined,
    );
  }, leaseMs / 3);
  const owned = async () => {
    const [row] = await db.select({ id: outbox.id }).from(outbox).where(held(job));
    return Boolean(row);
  };
  const done = startInFlight(`job ${job.kind}`, typeof job.payload.runId === "string" ? job.payload.runId : null);
  try {
    if (!handler) throw new PermanentJobError(`no handler for job kind ${job.kind}`);
    const failed = (error: unknown) => options.onError?.(job, error, "failed");
    await handler(job, { finalAttempt: job.attempts >= job.maxAttempts, owned, failed });
    await completeJob(db, job, options.now);
  } catch (error) {
    // The database may be what failed: the failure can't be recorded then, and the lease brings the job back.
    const outcome = await failJob(db, job, error, { retryable: isRetryable(error), now: options.now }).catch(
      () => "retry" as const,
    );
    options.onError?.(job, error, outcome);
  } finally {
    clearInterval(renew);
    done();
  }
}

/** Claims one batch and runs it (jobs in parallel). Returns how many jobs were attempted. */
export async function processOutbox(db: Database, handlers: JobHandlers, options: ProcessOptions): Promise<number> {
  const jobs = await claimJobs(db, { ...options, kinds: Object.keys(handlers) });
  await Promise.all(jobs.map((job) => runJob(db, handlers, job, options)));
  return jobs.length;
}

export interface OutboxPump {
  /** Claims as many due jobs as there are free slots and starts them; returns how many it started. */
  pump(): Promise<number>;
  /** Jobs running now. */
  inFlight(): number;
  /** The agent runs whose job runs now. */
  runs(): string[];
  /** Resolves when every running job has finished. */
  idle(): Promise<void>;
  /**
   * One step of the self-tuning, run every `WORKER_INTERVALS_MS.outboxTune`: what each lane waited since the last
   * step resizes its slots (`resizeLanes`), and a lane that keeps waiting is told (`laneAlarm`, once across the
   * processes on the database). `lateBeats`: the process's timer beats that fired late meanwhile (`LOOP_LATE_MS`);
   * `rssBytes`: the memory it holds now (default: read here).
   */
  tune(input?: { now?: Date; lateBeats?: number; rssBytes?: number }): Promise<PumpTune>;
}

/** The pump's lanes: quick jobs, long ones (`LONG_JOB_KINDS`), and background work among the long ones (routines). */
export const LANES = ["quick", "long", "background"] as const;
export type Lane = (typeof LANES)[number];

/** A pump's slots: the ones only quick jobs take, and the ones long jobs may hold at most. */
export interface LaneSlots {
  quick: number;
  long: number;
}

/** How far each lane may grow, and all of them together. Quick jobs run up to `lanes.quick` at once. */
export interface LaneLimits {
  lanes: LaneSlots;
  total: number;
}

/** What a lane saw since the pump's last step. */
export interface LaneWindow {
  /** How long its jobs waited for a slot: the p90 of its claims, or its oldest job still due when that is longer. */
  waitMs: number;
  /** The most of its jobs running at once. */
  peak: number;
}

/** What keeps the slots from growing: a busy processor, a slow database, memory running out. */
export type Brake = "processor" | "database" | "memory";

export interface PumpTune extends LaneSlots {
  waits: Record<Lane, number>;
  /** The long jobs running now: more than the lane's slots for as long as those it shed them from last. */
  longRunning: number;
  resized: boolean;
  braked: Brake[];
  /** The lanes to tell about now (`laneAlarm`), this process being the one to tell. */
  slow: Lane[];
}

/** A job claimed this long after it was due found its lane full: the pump looks every second, and when woken. */
export const LANE_FULL_MS = 2_000;
/** A lane is slow past this wait for a slot; told once it stayed slow `LANE_SLOW_FOR_MS`, at most every hour. */
export const LANE_SLOW_MS: Record<Lane, number> = { quick: 5_000, long: 30_000, background: 5 * 60_000 };
export const LANE_SLOW_FOR_MS = 5 * 60_000;
export const LANE_SLOW_EVERY_MS = 3600_000;
/** A timer beat this late counts as late, and so does each beat a longer block swallowed. */
export const LOOP_LATE_MS = 100;
/** Late beats between two steps (of about 300) that mean a busy processor: more jobs would only wait on it. */
export const LOOP_LATE_BEATS_MAX = 30;
/** A `select 1` this slow: the database, or the connections to it, are what jobs wait on. */
export const POOL_SLOW_MS = 100;
/**
 * Of the process's memory, held now: the lanes grow only by the slots the room left under the first holds
 * (`RUN_MEMORY_BYTES` each), and past the second the long lane halves. Between the two nothing grows or halves: memory
 * a process keeps (a leak, an allocator holding its pages) would otherwise shed at the line it just grew to.
 */
export const MEMORY_GROW_UNDER = 0.8;
export const MEMORY_SHED_AT = 0.85;
/** Quick jobs per database connection the quick lane grows to at most: they read and write more than they wait. */
export const QUICK_JOBS_PER_DB_CONNECTION = 4;
/** Jobs per database connection the lanes together grow to at most, unless `OUTBOX_MAX_IN_FLIGHT_CEILING` says. */
export const JOBS_PER_DB_CONNECTION = 8;
/** The connections a process's job slots need at the least (`DATABASE_POOL_MAX`): one per quick job's share. */
export const poolNeededFor = (maxInFlight: number) => Math.ceil(maxInFlight / QUICK_JOBS_PER_DB_CONNECTION);
/**
 * After a restart, the runs left waiting start as a ramp over this long (`createOutboxPump`'s `startupRamp`), not
 * all in the first second, when every client is also reconnecting and reading everything again.
 */
export const STARTUP_RAMP_MS = 60_000;
/**
 * What a run waiting on its model or its computer holds in memory, with room to spare (`run-cost.test.ts` measures
 * it). Runs hold no database connection while they wait (ADR 0163), so memory is what bounds the long lane; the live
 * memory brake (`MEMORY_SHED_AT`) covers the runs that hold far more (images).
 */
export const RUN_MEMORY_BYTES = 4 * 1024 * 1024;
/** The share of the process's memory its long jobs may take, beside what it held at boot. */
export const RUNS_MEMORY_SHARE = 0.5;

/** A lane's jobs one workspace may hold running at once while others have some (`ClaimOptions.workspaceCaps`). */
export const workspaceCapOf = (laneSlots: number) => Math.max(2, Math.ceil(laneSlots / 4));

/** The share of a worker's long slots background jobs may hold at most (ADR 0053 §10), never less than one. */
export const backgroundSlotsOf = (longSlots: number) => Math.max(1, Math.floor(longSlots / 2));

/**
 * Of a worker's long slots, the last free ones background work never takes: a person's run that comes in while routines
 * fill the lane (their burst at the top of each hour) starts at once, not after a slot frees or the lane grows at its
 * next `tune`. None of a single slot, which would leave routines nothing.
 */
export const personSlotsOf = (longSlots: number) => (longSlots <= 1 ? 0 : Math.ceil(longSlots / 10));

/**
 * The memory a process may count on (`laneLimits`' `memoryBytes`, the memory brake): its container's limit, and on a
 * computer it shares with others (the database, the speech server) no more than it holds plus what is free there as it
 * starts.
 */
export const memoryBudget = (host: { limitBytes: number; rssBytes: number; freeBytes: number }) =>
  Math.min(host.limitBytes, host.rssBytes + host.freeBytes);

/**
 * How far a pump's lanes may grow from `base`: the quick lane to `QUICK_JOBS_PER_DB_CONNECTION` per connection, the
 * long one to the runs the memory left holds (`RUN_MEMORY_BYTES` each, in `RUNS_MEMORY_SHARE` of `memoryBytes` less
 * what the process holds at boot), and both together to `cap`, by default `JOBS_PER_DB_CONNECTION` per connection.
 * Never below the base. Worked out once at boot: fed a later, larger RSS it falls to the base and pins the long lane
 * there (the live memory brake is `tune`'s room instead).
 */
export function laneLimits(
  base: LaneSlots,
  host: { memoryBytes: number; rssBytes: number; dbConnections: number },
  cap?: number,
): LaneLimits {
  const runs = Math.floor((host.memoryBytes * RUNS_MEMORY_SHARE - host.rssBytes) / RUN_MEMORY_BYTES);
  const lanes = {
    quick: Math.max(base.quick, QUICK_JOBS_PER_DB_CONNECTION * host.dbConnections),
    long: Math.max(base.long, runs),
  };
  const total = cap ?? Math.min(lanes.quick + lanes.long, JOBS_PER_DB_CONNECTION * host.dbConnections);
  return { lanes, total: Math.max(base.quick + base.long, total) };
}

/**
 * One step of the pump's self-tuning (ADR 0163): a lane whose jobs waited for a slot doubles, the quick lane first,
 * within its limit and the total's and by at most the slots the memory left holds (`room`), unless something brakes
 * (`busy`); a lane that waited for nothing and used at most half its slots halves, unless something brakes, and the
 * long lane halves when memory runs out (`shed`), never below where it started. Pure.
 */
export function resizeLanes(
  slots: LaneSlots,
  base: LaneSlots,
  limits: LaneLimits,
  window: Record<keyof LaneSlots, LaneWindow>,
  brake: { busy?: boolean; shed?: boolean; room?: number } = {},
): LaneSlots {
  const next = { ...slots };
  let memoryRoom = Math.max(0, brake.room ?? Number.POSITIVE_INFINITY);
  const half = (lane: keyof LaneSlots) => Math.max(base[lane], Math.ceil(next[lane] / 2));
  for (const lane of ["quick", "long"] as const) {
    const room = Math.min(memoryRoom, Math.max(0, limits.total - next.quick - next.long));
    if (lane === "long" && brake.shed) next.long = half("long");
    else if (window[lane].waitMs > LANE_FULL_MS) {
      if (brake.busy) continue;
      const grown = Math.min(limits.lanes[lane], next[lane] + Math.min(room, Math.max(1, next[lane])));
      memoryRoom -= grown - next[lane];
      next[lane] = grown;
      // A brake held the lane from growing back: halving it on a quiet step would ratchet it down for as long as it holds.
    } else if (!brake.busy && window[lane].peak <= next[lane] / 2) next[lane] = half(lane);
  }
  return next;
}

/**
 * Whether to tell, now, about a lane slow at each step (`laneAlarm()(slow, now)`): once it stayed slow for
 * `LANE_SLOW_FOR_MS`, then at most every `LANE_SLOW_EVERY_MS`, whether or not it recovered in between.
 */
export function laneAlarm() {
  let since: number | null = null;
  let toldAt = Number.NEGATIVE_INFINITY;
  return (slow: boolean, now: number) => {
    if (!slow) {
      since = null;
      return false;
    }
    since ??= now;
    if (now - since < LANE_SLOW_FOR_MS || now - toldAt < LANE_SLOW_EVERY_MS) return false;
    toldAt = now;
    return true;
  };
}

/** Steps in a row, of 30 s, that memory holds a lane with work waiting before the process starts over (`heldByMemory`). */
export const MEMORY_HELD_STEPS = 4;

/**
 * Whether a process of `memoryBytes` should start over, told at each step (`heldByMemory(bytes)(tune)`): memory held its
 * long lane while runs waited past `LANE_SLOW_MS`, `MEMORY_HELD_STEPS` steps in a row, and the runs under way explain
 * less than half of `RUNS_MEMORY_SHARE`. Shedding gives back what runs hold, never what the process itself keeps (a leak, an
 * allocator's pages): the lane then stays where it was cut however few runs are left, and only a fresh process takes
 * them again. One full of runs has its work to finish: starting over would only put it off.
 */
export function heldByMemory(memoryBytes = 0) {
  let steps = 0;
  return ({ braked, waits, longRunning }: Pick<PumpTune, "braked" | "waits" | "longRunning">) => {
    const full = longRunning * RUN_MEMORY_BYTES >= (memoryBytes * RUNS_MEMORY_SHARE) / 2;
    steps = braked.includes("memory") && waits.long > LANE_SLOW_MS.long && !full ? steps + 1 : 0;
    return steps >= MEMORY_HELD_STEPS;
  };
}

/**
 * Whether this process is the one to tell about a slow lane this hour, among every process on the database: the
 * first to record it (a finished outbox row, never claimed, whose dedupe key names the lane and the hour).
 */
export async function claimLaneAlarm(db: Database, lane: Lane, now: Date): Promise<boolean> {
  const hour = Math.floor(now.getTime() / LANE_SLOW_EVERY_MS);
  const rows = await db
    .insert(outbox)
    .values({
      orgId: null,
      kind: "outbox.lane_alarm",
      payload: { lane },
      status: "done",
      nextAttemptAt: now,
      completedAt: now,
      dedupeKey: `outbox.lane_alarm:${lane}:${hour}`,
    })
    .onConflictDoNothing()
    .returning({ id: outbox.id });
  return rows.length > 0;
}

/** How long the oldest job still due in each lane (`laneJobs`), of the kinds it may claim, has waited (0: none waits). */
async function oldestDueMs(
  db: Database,
  now: Date,
  lanes: Record<Lane, SQL>,
  kinds?: string[],
): Promise<Record<Lane, number>> {
  const at = sql`${now.toISOString()}::timestamptz`;
  const age = (lane: SQL) =>
    sql<number | null>`1000 * extract(epoch from ${at} - min(${outbox.nextAttemptAt}) filter (where ${lane}))::float8`;
  const [row] = await db
    .select({ quick: age(lanes.quick), long: age(lanes.long), background: age(lanes.background) })
    .from(outbox)
    .where(sql`${outbox.status} = 'pending' and ${outbox.nextAttemptAt} <= ${at} and ${handledSql(kinds)}`);
  return { quick: Number(row?.quick ?? 0), long: Number(row?.long ?? 0), background: Number(row?.background ?? 0) };
}

/** How long a `select 1` takes now: waiting for a connection included. */
async function poolMs(db: Database) {
  const t = performance.now();
  await db.execute(sql`select 1`);
  return performance.now() - t;
}

/**
 * The worker's job pool: up to `maxInFlight` jobs at once, and a slot that
 * frees is refilled right away (`onSlotFree`). Unlike `processOutbox`, a
 * long job (a 5-minute agent run) never holds back the jobs claimed after it.
 * `quickSlots` of them are for quick jobs only: long jobs (`LONG_JOB_KINDS`)
 * hold the rest at most, so a message's routing never waits behind agent
 * runs. Background jobs (routines) hold at most half of the long slots
 * (`backgroundSlotsOf`), and never the last few free (`personSlotsOf`), so a
 * person's run always finds one at once. `tune` grows a
 * lane that waits, within `limits` (`laneLimits`), and shrinks it back once it
 * doesn't. Several pumps, in one process or many, share one database:
 * claims never overlap and workspaces take turns across all of them.
 */
export function createOutboxPump(
  db: Database,
  handlers: JobHandlers,
  options: Omit<ProcessOptions, "batchSize" | "maxQuick" | "maxLong" | "maxBackground" | "workspaceCaps"> & {
    maxInFlight?: number;
    quickSlots?: number;
    /** How far `tune` may grow the lanes (`laneLimits`); default: where they start, quick jobs in any free slot. */
    limits?: LaneLimits;
    /** The process's memory (`laneLimits`' `memoryBytes`): `tune` brakes and sheds by it. Absent: no memory brake. */
    memoryBytes?: number;
    /** For `forMs` from its creation, long jobs start at most `perSecond` (`STARTUP_RAMP_MS`). Absent: no ramp. */
    startupRamp?: { perSecond: number; forMs: number };
    /** Each lane's cap per workspace (`OUTBOX_MAX_PER_WORKSPACE`). Absent: a quarter of the lane (`workspaceCapOf`). */
    maxPerWorkspace?: number;
    onSlotFree?: () => void;
  },
): OutboxPump {
  const createdAt = performance.now();
  let rampStarted = 0;
  /** Long jobs the ramp lets start now; Infinity once it is over. */
  const rampRoom = () => {
    const ramp = options.startupRamp;
    const elapsed = performance.now() - createdAt;
    if (!ramp || elapsed >= ramp.forMs) return Number.POSITIVE_INFINITY;
    return Math.max(0, 1 + Math.floor((elapsed / 1000) * ramp.perSecond) - rampStarted);
  };
  const max = options.maxInFlight ?? 20;
  const base: LaneSlots = { quick: options.quickSlots ?? 0, long: max - (options.quickSlots ?? 0) };
  let longRunning = 0;
  const limits = options.limits ?? { lanes: { quick: max, long: base.long }, total: max };
  let slots = { ...base };
  const capOf = (laneSlots: number) => options.maxPerWorkspace ?? workspaceCapOf(laneSlots);
  // Quick jobs may take any free slot, up to their lane's limit.
  const capsOf = (s: LaneSlots): Record<Lane, number> => ({
    quick: capOf(Math.min(limits.lanes.quick, s.quick + s.long)),
    long: capOf(s.long),
    background: capOf(backgroundSlotsOf(s.long)),
  });
  const running = new Map<Promise<void>, OutboxJob>();
  let backgroundRunning = 0;
  const noWaits = (): Record<Lane, number[]> => ({ quick: [], long: [], background: [] });
  let waits = noWaits();
  const peak: LaneSlots = { quick: 0, long: 0 };
  const alarms = { quick: laneAlarm(), long: laneAlarm(), background: laneAlarm() };
  const onTiming: NonNullable<ClaimOptions["onTiming"]> = (name, ms, attrs) => {
    if (name === "queue_wait_ms") waits[attrs.background ? "background" : attrs.long ? "long" : "quick"].push(ms);
    options.onTiming?.(name, ms, attrs);
  };
  return {
    async pump() {
      const quickRunning = running.size - longRunning;
      // Runs the long lane shed while they ran (`MEMORY_SHED_AT`) hold none of the quick lane's slots.
      const free = slots.quick + slots.long - quickRunning - Math.min(longRunning, slots.long);
      if (free <= 0) return 0;
      const jobs = await claimJobs(db, {
        ...options,
        kinds: Object.keys(handlers),
        onTiming,
        batchSize: free,
        maxQuick: Math.max(0, limits.lanes.quick - quickRunning),
        maxLong: Math.max(0, Math.min(slots.long - longRunning, rampRoom())),
        maxBackground: Math.max(0, backgroundSlotsOf(slots.long) - backgroundRunning),
        keepLong: personSlotsOf(slots.long),
        workspaceCaps: capsOf(slots),
        // A cap the operator set is a hard one.
        keepForShare: options.maxPerWorkspace === undefined ? workspaceCapOf(slots.long) : undefined,
      });
      for (const job of jobs) {
        if (job.long) {
          longRunning++;
          rampStarted++;
        }
        if (job.background) backgroundRunning++;
        const p: Promise<void> = runJob(db, handlers, job, options).finally(() => {
          running.delete(p);
          if (job.long) longRunning--;
          if (job.background) backgroundRunning--;
          options.onSlotFree?.();
        });
        running.set(p, job);
      }
      peak.quick = Math.max(peak.quick, running.size - longRunning);
      peak.long = Math.max(peak.long, longRunning);
      return jobs.length;
    },
    inFlight: () => running.size,
    runs: () =>
      [...running.values()].flatMap(({ kind, payload }) =>
        kind === RUN_JOB && typeof payload.runId === "string" ? [payload.runId] : [],
      ),
    async idle() {
      while (running.size > 0) await Promise.all(running.keys());
    },
    async tune({ now = new Date(), lateBeats = 0, rssBytes = process.memoryUsage().rss } = {}) {
      const [due, dbMs] = [
        await oldestDueMs(db, now, laneJobs(options.skipKinds), Object.keys(handlers)),
        await poolMs(db),
      ];
      const waited = (lane: Lane) => Math.max(percentile(waits[lane], 0.9), due[lane]);
      const w = { quick: waited("quick"), long: waited("long"), background: waited("background") };
      // Background work waiting for its share waits for the long lane to grow too.
      const window = {
        quick: { waitMs: w.quick, peak: peak.quick },
        long: { waitMs: Math.max(w.long, w.background), peak: peak.long },
      };
      const memory = options.memoryBytes ? rssBytes / options.memoryBytes : 0;
      // The slots the memory left under the growth line holds, each run at `RUN_MEMORY_BYTES`.
      const room = options.memoryBytes
        ? Math.floor((options.memoryBytes * MEMORY_GROW_UNDER - rssBytes) / RUN_MEMORY_BYTES)
        : Number.POSITIVE_INFINITY;
      const braked: Brake[] = [];
      if (lateBeats > LOOP_LATE_BEATS_MAX) braked.push("processor");
      if (dbMs > POOL_SLOW_MS) braked.push("database");
      if (room < 1) braked.push("memory");
      const next = resizeLanes(slots, base, limits, window, {
        busy: braked.length > 0,
        shed: memory > MEMORY_SHED_AT,
        room,
      });
      const resized = next.quick !== slots.quick || next.long !== slots.long;
      slots = next;
      waits = noWaits();
      peak.quick = running.size - longRunning;
      peak.long = longRunning;
      const slow: Lane[] = [];
      for (const lane of LANES)
        if (alarms[lane](w[lane] > LANE_SLOW_MS[lane], now.getTime()) && (await claimLaneAlarm(db, lane, now)))
          slow.push(lane);
      return { ...slots, waits: w, longRunning, resized, braked, slow };
    },
  };
}

/**
 * Finished jobs (`done`, `failed`) still in the outbox keep their content `days` days (ADR 0005), then lose their
 * payload and error: failed jobs, and done ones `pruneDoneJobs` leaves. The row stays, so its `dedupe_key` still
 * refuses a second enqueue. Only pending and running jobs' payloads are ever read. Returns how many rows it cleared.
 */
export async function clearOldOutboxPayloads(db: Executor, days = 30): Promise<number> {
  const before = sql`${new Date(Date.now() - days * DAY_MS).toISOString()}::timestamptz`;
  const cleared = await db
    .update(outbox)
    .set({ payload: {}, lastError: null })
    .where(
      and(
        inArray(outbox.status, ["done", "failed"]),
        // A job ends after it was queued: the bound on `created_at` reads only the old end of `outbox_created_idx`.
        sql`${outbox.createdAt} < ${before}`,
        sql`coalesce(${outbox.completedAt}, ${outbox.createdAt}) < ${before}`,
        sql`(${outbox.payload} <> '{}'::jsonb or ${outbox.lastError} is not null)`,
      ),
    )
    .returning({ id: outbox.id });
  return cleared.length;
}

const DAY_MS = 86_400_000;
/** Done jobs leave the outbox this long after they were queued (`pruneDoneJobs`). */
export const DONE_JOBS_KEPT_DAYS = 14;
/** How long the key of a pruned job still refuses a second enqueue, from when the job was queued (`outboxDedupe`). */
export const DEDUPE_KEPT_DAYS = 90;

/**
 * Kinds whose done rows are never pruned: their key is a memory for good. `saidOnce`'s ledger, the greetings and the
 * plan reminders a workspace or a person gets once, and the jobs a boot sweep queues again for every account, entry or
 * workspace, which only their keys make a no-op (contacts, the embedding backfill).
 */
export const KEPT_JOB_KINDS = [
  "right_hand.said",
  "team.hello",
  "right_hand.welcome",
  "plan.waiting",
  "account.contact",
  "waitlist.contact",
  "search.reindex",
];

/**
 * Kinds whose keys are not kept once their rows go, most of the outbox: each names what was made in the transaction
 * that queued it (a message, a run, a routine run) or a time window already past, so nothing queues it again.
 */
export const UNREPEATABLE_JOB_KINDS = [
  "agent_run.execute",
  "message.posted",
  "notifications.message",
  "search.index",
  "threads.assess",
  "routine.run",
  "machine.tasks_offline",
  "machine.down_notice",
  "agents.no_internet_notice",
  "live-activity.refresh",
  "context.consolidate",
  "team_watch.check",
  // A first delivery's look (ADR 0264 addendum): the sweep's keys name a window of time.
  "first_delivery.check",
  // Calls (ADR 0298): a recap is posted once per call, the sweep's keys name a minute.
  "call.recap",
  "call.sweep",
  // The calendar the right hand is invited on: its keys name a minute, or the moment of a yes.
  "meeting.invites",
  // Who the calendar sends to calls and meetings: its keys name a minute, or the moment someone came in.
  "calendar.joins",
  // The CLIs' releases (ADR 0327): its keys name an hour.
  "clis.releases",
  // A recording's start watch and length limit, once per recording.
  "call.recording_watch",
  "call.recording_limit",
];

/** The run an `agent_run.execute` job's key names (`agent_run.execute:<run>…`); null for a key of another shape. */
const runOfJobKey = sql`case when split_part(o.dedupe_key, ':', 2) ~ '^[0-9a-fA-F-]{36}$'
  then split_part(o.dedupe_key, ':', 2)::uuid end`;

/**
 * Done jobs queued over `DONE_JOBS_KEPT_DAYS` ago leave the outbox, `batch` at a time, oldest first, so the queue's
 * indexes stay the size of two weeks of jobs. Their keys go to `outboxDedupe`, still refusing a second enqueue, until
 * `DEDUPE_KEPT_DAYS` have passed (the keys that expire then go too), except the keys nothing can queue again
 * (`UNREPEATABLE_JOB_KINDS`). Left in place: `KEPT_JOB_KINDS`, and the jobs of an agent run that hasn't ended, as a
 * run waiting again reads whether a delivered secret was taken off its resume job (`pauseOpen`). Several processes
 * may run it at once: each takes the rows the others don't hold.
 */
export async function pruneDoneJobs(
  db: Database,
  options: { now?: Date; batch?: number } = {},
): Promise<{ jobs: number; keys: number }> {
  const now = (options.now ?? new Date()).getTime();
  const before = sql`${new Date(now - DONE_JOBS_KEPT_DAYS * DAY_MS).toISOString()}::timestamptz`;
  const kept = `{${KEPT_JOB_KINDS.join(",")}}`;
  const unrepeatable = `{${UNREPEATABLE_JOB_KINDS.join(",")}}`;
  // Read once, not per batch (the planner hashes them from a scan of every run). A run never opens again once ended.
  const open = await db
    .select({ id: schema.agentRuns.id })
    .from(schema.agentRuns)
    .where(notInArray(schema.agentRuns.status, ["done", "failed", "canceled"]));
  const openRuns = `{${open.map((r) => r.id).join(",")}}`;
  // Each batch goes on from where the last one ended: the rows left behind are never read twice.
  let after = sql``;
  let jobs = 0;
  for (;;) {
    const [gone] = rowsOf<{ n: number; at: string | null; id: string | null }>(
      // Locked in a CTE of their own, as a claim's are (`claimWhere`): in a plain subquery the limit may not hold.
      await db.execute(sql`with taken as materialized (
          select o.id from ${outbox} o
          where o.created_at < ${before} ${after} and o.status = 'done' and o.kind <> all(${kept}::text[])
            and not (o.kind = 'agent_run.execute' and coalesce(${runOfJobKey} = any(${openRuns}::uuid[]), false))
          order by o.created_at, o.id
          limit ${options.batch ?? 5000}
          for update of o skip locked
        ), gone as (
          delete from ${outbox} where ${outbox.id} in (select id from taken)
          returning id, org_id, kind, dedupe_key, created_at
        ), archived as (
          insert into ${schema.outboxDedupe} (dedupe_key, org_id, created_at)
          select dedupe_key, org_id, created_at from gone
          where dedupe_key is not null and kind <> all(${unrepeatable}::text[])
          on conflict do nothing
        )
        select count(*)::int as n, max(created_at)::text as at,
          (array_agg(id order by created_at desc, id desc))[1]::text as id
        from gone`),
    );
    if (!gone?.n || !gone.at || !gone.id) break;
    jobs += gone.n;
    after = sql`and (o.created_at, o.id) > (${gone.at}::timestamptz, ${gone.id}::uuid)`;
  }
  const [expired] = rowsOf<{ n: number }>(
    await db.execute(sql`with gone as (
        delete from ${schema.outboxDedupe}
        where ${schema.outboxDedupe.createdAt} < ${new Date(now - DEDUPE_KEPT_DAYS * DAY_MS).toISOString()}::timestamptz
        returning 1)
      select count(*)::int as n from gone`),
  );
  return { jobs, keys: expired?.n ?? 0 };
}

/** Runs batches until nothing is due. For tests and CLI tools; workers call `processOutbox` on an interval. */
export async function drainOutbox(
  db: Database,
  handlers: JobHandlers,
  options: Omit<ProcessOptions, "workerId"> & { workerId?: string; maxBatches?: number } = {},
): Promise<number> {
  let total = 0;
  for (let i = 0; i < (options.maxBatches ?? 100); i++) {
    const n = await processOutbox(db, handlers, { workerId: "drain", ...options });
    if (n === 0) break;
    total += n;
  }
  return total;
}
