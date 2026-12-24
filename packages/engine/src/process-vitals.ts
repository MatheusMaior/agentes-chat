import { and, type Database, desc, eq, gt, lt, rowsOf, schema, sql } from "@agenteschat/db";

const { serverProcesses, agentRuns, agentRunSteps } = schema;

export type ProcessVitals = typeof serverProcesses.$inferInsert;

/** A process that wrote nothing for this long is gone: its row is pruned. */
const PROCESS_ROW_KEEP_MS = 86_400_000;
/** The processes `GET /vitals` lists: those that wrote within this long. */
export const PROCESS_LIVE_MS = 5 * 60_000;
/** The runs whose claim `runClaimWaits` measures: claimed within this long, or still waiting for one. */
export const RUN_CLAIM_WINDOW_MS = 5 * 60_000;
/** A run waiting longer than this is no longer counted: one left behind, not today's load. */
const RUN_CLAIM_HORIZON_MS = 60 * 60_000;
/** A run claimed within this long of its creation found a worker with room. */
const RUN_CLAIM_PROMPT_MS = 10_000;
/** A run still waiting past this waits too long (`queuedLate`). */
export const RUN_CLAIM_LATE_MS = 60_000;

/** This process's vitals, its row made or updated; rows of processes gone a day go with it. */
export async function recordProcessVitals(db: Database, vitals: ProcessVitals, now = new Date()) {
  const { id: _id, startedAt: _startedAt, ...changed } = vitals;
  await db.insert(serverProcesses).values(vitals).onConflictDoUpdate({ target: serverProcesses.id, set: changed });
  await db.delete(serverProcesses).where(lt(serverProcesses.seenAt, new Date(now.getTime() - PROCESS_ROW_KEEP_MS)));
}

/**
 * How long people's runs waited for a worker to claim them: each run claimed in the last `RUN_CLAIM_WINDOW_MS` from its creation
 * to its start, and each run still queued from its creation to now, so a stall that claims nothing shows at once
 * instead of only once its runs are finally claimed.
 *
 * A run its own workspace held back is counted apart (`held`): past its share of the workers a workspace waits on
 * itself while the others' runs go on (ADR 0163), so its burst says nothing about the workers. The cap is each worker's
 * own and moves with its slots, so what it did is read instead: in the wait's last `RUN_CLAIM_WINDOW_MS` a run of
 * another workspace, created later, was claimed at once, while this workspace had a run at work. When the workers
 * stall nothing is claimed at once: the runs created since count right away, and the held ones once that long has passed.
 */
export async function runClaimWaits(db: Database, now = new Date()) {
  const at = (msAgo: number) => sql`${new Date(now.getTime() - msAgo).toISOString()}::timestamptz`;
  const ms = (n: number) => sql`${n} * interval '1 millisecond'`;
  // Background runs (routines) wait behind people's by design (ADR 0053 §10), minutes at a busy hour: left out.
  // A run that waited in a computer's line for room (a `busy` step) has its start moved to when it left the line
  // (`leaveLine`): a worker claimed it long before, so its wait is the computer's, not the workers'. Left out.
  // `prompt` reads no further back than a wait can look: its end is at most one window ago, and it looks one more.
  // Latest first, so a waiting run finds its match in the first rows: a burst has hundreds to ask for.
  const [row] = rowsOf<
    Record<"runs" | "queued" | "late" | "p50" | "p95" | "oldest" | "heldRuns" | "heldQueued" | "heldOldest", unknown>
  >(
    await db.execute(sql`
      with waits as materialized (
        select r.id as id, r.org_id as org_id, r.created_at as created_at, r.status = 'queued' as queued,
          coalesce(r.started_at, ${at(0)}) as until
        from ${agentRuns} r
        where r.created_at > ${at(RUN_CLAIM_HORIZON_MS)} and not r.background
          and (r.started_at > ${at(RUN_CLAIM_WINDOW_MS)} or (r.status = 'queued' and r.started_at is null))
          and not exists (select 1 from ${agentRunSteps} s where s.run_id = r.id
            and s.kind = 'error' and s.data->>'reason' = 'brain_unavailable' and s.data->>'code' = 'busy')
      ), prompt as materialized (
        select other.org_id as org_id, other.created_at as created_at, other.started_at as started_at
        from ${agentRuns} other
        where other.created_at > ${at(2 * RUN_CLAIM_WINDOW_MS + RUN_CLAIM_PROMPT_MS)} and not other.background
          and other.started_at <= other.created_at + ${ms(RUN_CLAIM_PROMPT_MS)}
        order by other.started_at desc
      ), at_work as materialized (
        select own.id as id, own.org_id as org_id, own.started_at as started_at,
          case when own.status = 'running' then 'infinity'::timestamptz else own.finished_at end as until
        from ${agentRuns} own
        where own.org_id in (select w.org_id from waits w where w.until - w.created_at > ${ms(RUN_CLAIM_PROMPT_MS)})
          and not own.background and (own.status = 'running' or own.finished_at > ${at(RUN_CLAIM_HORIZON_MS)})
      ), told as (
        select w.queued, extract(epoch from (w.until - w.created_at)) * 1000 as ms,
          case when w.until - w.created_at <= ${ms(RUN_CLAIM_PROMPT_MS)} then false else
            exists (select 1 from prompt p where p.org_id <> w.org_id and p.created_at > w.created_at
              and p.started_at < w.until and p.started_at > w.until - ${ms(RUN_CLAIM_WINDOW_MS)})
            and exists (select 1 from at_work own where own.org_id = w.org_id and own.id <> w.id
              and own.started_at < w.until and own.until > w.created_at)
          end as held
        from waits w
      )
      select count(*) filter (where not held)::int as runs,
        count(*) filter (where not held and queued)::int as queued,
        count(*) filter (where not held and queued and ms > ${RUN_CLAIM_LATE_MS})::int as late,
        percentile_cont(0.5) within group (order by ms) filter (where not held) as p50,
        percentile_cont(0.95) within group (order by ms) filter (where not held) as p95,
        max(ms) filter (where not held and queued) as oldest,
        count(*) filter (where held)::int as "heldRuns",
        count(*) filter (where held and queued)::int as "heldQueued",
        max(ms) filter (where held and queued) as "heldOldest"
      from told`),
  );
  const round = (v: unknown) => (v === null || v === undefined ? null : Math.round(Number(v)));
  return {
    windowSeconds: RUN_CLAIM_WINDOW_MS / 1000,
    runs: Number(row?.runs ?? 0),
    queued: Number(row?.queued ?? 0),
    queuedLate: Number(row?.late ?? 0),
    p50Ms: round(row?.p50),
    p95Ms: round(row?.p95),
    oldestQueuedMs: round(row?.oldest),
    held: {
      runs: Number(row?.heldRuns ?? 0),
      queued: Number(row?.heldQueued ?? 0),
      oldestQueuedMs: round(row?.heldOldest),
    },
  };
}

/** The processes that wrote their vitals in the last `PROCESS_LIVE_MS`, the latest first. */
export function liveProcesses(db: Database, now = new Date()) {
  return db
    .select()
    .from(serverProcesses)
    .where(gt(serverProcesses.seenAt, new Date(now.getTime() - PROCESS_LIVE_MS)))
    .orderBy(desc(serverProcesses.startedAt));
}

/**
 * Whether a worker (`SERVER_ROLE=worker`) wrote its vitals in the last `PROCESS_LIVE_MS`: while one runs, it does the
 * database's sweeps and boot work, and the app processes leave them to it.
 */
export async function workerLive(db: Database, now = new Date()) {
  const [row] = await db
    .select({ id: serverProcesses.id })
    .from(serverProcesses)
    .where(
      and(eq(serverProcesses.role, "worker"), gt(serverProcesses.seenAt, new Date(now.getTime() - PROCESS_LIVE_MS))),
    )
    .limit(1);
  return Boolean(row);
}
