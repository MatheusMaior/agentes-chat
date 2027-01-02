import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { type Database, eq, inArray, schema, sql, tracingLogger } from "@agenteschat/db";
import { createTestDatabase } from "@agenteschat/db/testing";
import {
  APP_JOB_KINDS,
  type Brake,
  BusyJobError,
  claimJobs,
  claimLaneAlarm,
  clearOldOutboxPayloads,
  completeJob,
  createOutboxPump,
  DEFAULT_LEASE_MS,
  drainOutbox,
  enqueue,
  failJob,
  heldByMemory,
  KIND_MAX_CONCURRENCY,
  LANE_SLOW_FOR_MS,
  laneAlarm,
  laneLimits,
  MEMORY_HELD_STEPS,
  MissingCredentialError,
  memoryBudget,
  type OutboxJob,
  PermanentJobError,
  POOL_SLOW_MS,
  poolNeededFor,
  processOutbox,
  pruneDoneJobs,
  RUN_MEMORY_BYTES,
  releaseJobs,
  renewLease,
  resizeLanes,
  retryDelayMs,
  workspaceCapOf,
} from "../src";

let db: Database;
let close: () => Promise<void>;
let orgId: string;
beforeEach(async () => {
  ({ db, close } = await createTestDatabase());
  const [org] = await db.insert(schema.organizations).values({ name: "Acme" }).returning();
  orgId = org?.id ?? "";
});
afterEach(() => close());

const job = (kind = "test.job", extra: Partial<Parameters<typeof enqueue>[1]> = {}) => ({
  orgId,
  kind,
  payload: { n: 1 },
  ...extra,
});
const rows = () => db.select().from(schema.outbox);
const noop = async () => {};
/** Handlers for the kinds the lane tests queue: a pump only claims, and waits on, kinds it has a handler for. */
const known = { "message.posted": noop, "agent_run.execute": noop, "routine.run": noop };
const at = (ms: number) => new Date(Date.now() + ms);

test("dedupe keys make enqueue idempotent", async () => {
  await enqueue(db, job("k", { dedupeKey: "same" }));
  await enqueue(db, job("k", { dedupeKey: "same" }));
  expect(await rows()).toHaveLength(1);
});

test("claimed jobs are leased: a second worker gets nothing until the lease expires", async () => {
  await enqueue(db, job());
  const a = await claimJobs(db, { workerId: "a" });
  expect(a).toHaveLength(1);
  expect(a[0]?.status).toBe("processing");
  expect(a[0]?.attempts).toBe(1);
  expect(await claimJobs(db, { workerId: "b" })).toHaveLength(0);
  const b = await claimJobs(db, { workerId: "b", now: at(DEFAULT_LEASE_MS + 1000) });
  expect(b.map((j) => [j.lockedBy, j.attempts])).toEqual([["b", 2]]);
  // Worker a finishing late doesn't overwrite b's ownership.
  expect(await completeJob(db, a[0] as NonNullable<(typeof a)[0]>)).toBe(false);
  expect(await completeJob(db, b[0] as NonNullable<(typeof b)[0]>)).toBe(true);
});

test("a running job's lease is renewed: a handler that outlives the lease is not re-claimed", async () => {
  await enqueue(db, job("long"));
  let stolen: unknown[] | undefined;
  await processOutbox(
    db,
    {
      long: async () => {
        await Bun.sleep(450);
        // Past the original 300ms lease: without renewal worker b would take the job over here.
        stolen = await claimJobs(db, { workerId: "b", leaseMs: 300 });
        await Bun.sleep(250);
      },
    },
    { workerId: "a", leaseMs: 300 },
  );
  expect(stolen).toEqual([]);
  const [row] = await rows();
  expect([row?.status, row?.lockedBy, row?.attempts]).toEqual(["done", "a", 1]);
});

test("a claim is fenced by its attempt too: the same worker's later claim of the job isn't its earlier one's", async () => {
  await enqueue(db, job());
  const [early] = await claimJobs(db, { workerId: "w" });
  // Its lease ran out (no renewal got through while the database was away) and the same worker claimed it again.
  const [later] = await claimJobs(db, { workerId: "w", now: at(DEFAULT_LEASE_MS + 1000) });
  expect(later?.id).toBe(early?.id ?? "");
  const stale = early as NonNullable<typeof early>;
  expect(await renewLease(db, stale)).toBe(false);
  expect(await completeJob(db, stale)).toBe(false);
  await failJob(db, stale, new Error("late"), { retryable: true });
  await failJob(db, stale, Object.assign(new Error("stopping"), { handback: true }), { retryable: true });
  expect((await rows())[0]).toMatchObject({ status: "processing", lockedBy: "w", attempts: 2, lastError: null });
  expect(await completeJob(db, later as NonNullable<typeof later>)).toBe(true);
});

test("a handler's `owned` is about its own claim, not its worker's", async () => {
  await enqueue(db, job("k"));
  const owned: { first?: boolean; second?: boolean } = {};
  const goOn = Promise.withResolvers<void>();
  const answered = Promise.withResolvers<void>();
  const first = processOutbox(
    db,
    {
      k: async (_job, ctx) => {
        await goOn.promise;
        owned.first = await ctx.owned?.();
        answered.resolve();
      },
    },
    { workerId: "w" },
  );
  while ((await rows())[0]?.status !== "processing") await Bun.sleep(5);
  // Its lease runs out and the same worker claims the job again while the first handler still runs.
  await db.update(schema.outbox).set({ lockedUntil: at(-1000) });
  await processOutbox(
    db,
    {
      k: async (_job, ctx) => {
        owned.second = await ctx.owned?.();
        goOn.resolve();
        await answered.promise;
      },
    },
    { workerId: "w" },
  );
  await first;
  expect(owned).toEqual({ first: false, second: true });
  expect((await rows())[0]).toMatchObject({ status: "done", attempts: 2 });
});

test("an agent's run that works for hours keeps its job; another job hung as long is taken over", async () => {
  const takenOver = async (kind: string) => {
    await enqueue(db, job(kind));
    let stolen: OutboxJob[] = [];
    try {
      await processOutbox(
        db,
        {
          [kind]: async () => {
            setSystemTime(at(20 * 3600_000));
            // Renewed every 100ms while it still may.
            await Bun.sleep(400);
            stolen = await claimJobs(db, { workerId: "b", leaseMs: 300 });
          },
        },
        { workerId: "a", leaseMs: 300 },
      );
    } finally {
      setSystemTime();
    }
    return stolen.map((j) => j.kind);
  };
  expect(await takenOver("agent_run.execute")).toEqual([]);
  expect(await takenOver("test.job")).toEqual(["test.job"]);
});

test("renewLease does not extend a job another worker took over", async () => {
  await enqueue(db, job());
  const [a] = await claimJobs(db, { workerId: "a" });
  const [b] = await claimJobs(db, { workerId: "b", now: at(DEFAULT_LEASE_MS + 1000) });
  const owned = a as NonNullable<typeof a>;
  expect(await renewLease(db, owned, DEFAULT_LEASE_MS, at(DEFAULT_LEASE_MS * 5))).toBe(false);
  expect((await rows())[0]?.lockedUntil?.getTime()).toBe(b?.lockedUntil?.getTime());
  expect(await renewLease(db, b as NonNullable<typeof b>)).toBe(true);
});

test("future jobs wait for their time", async () => {
  await enqueue(db, job("k", { runAt: at(60_000) }));
  expect(await claimJobs(db, { workerId: "w" })).toHaveLength(0);
  expect(await claimJobs(db, { workerId: "w", now: at(61_000) })).toHaveLength(1);
});

test("failures retry with backoff, then fail after max attempts", async () => {
  await enqueue(db, job("k", { maxAttempts: 2 }));
  const [first] = await claimJobs(db, { workerId: "w" });
  const now = new Date();
  expect(await failJob(db, first as NonNullable<typeof first>, new Error("e1"), { retryable: true, now })).toBe(
    "retry",
  );
  let [row] = await rows();
  expect(row?.status).toBe("pending");
  expect(row?.nextAttemptAt.getTime()).toBe(now.getTime() + retryDelayMs(1));
  const [second] = await claimJobs(db, { workerId: "w", now: at(retryDelayMs(1) + 1000) });
  expect(await failJob(db, second as NonNullable<typeof second>, new Error("e2"), { retryable: true })).toBe("failed");
  [row] = await rows();
  expect([row?.status, row?.lastError]).toEqual(["failed", "e2"]);
});

test("a failure keeps the status its error carried, never one that isn't an HTTP status; success clears it", async () => {
  const failedWith = async (kind: string, error: unknown) => {
    await enqueue(db, job(kind));
    const [claimed] = (await claimJobs(db, { workerId: "w" })).filter((j) => j.kind === kind);
    await failJob(db, claimed as NonNullable<typeof claimed>, error, { retryable: false });
    const [row] = (await rows()).filter((r) => r.kind === kind);
    return [row?.status, row?.lastError, row?.lastErrorStatus];
  };
  const refused = Object.assign(new Error("the provider refused it"), { status: 422 });
  expect(await failedWith("refused", refused)).toEqual(["failed", "the provider refused it", 422]);
  expect(await failedWith("permanent", new PermanentJobError("refused for good", 403))).toEqual([
    "failed",
    "refused for good",
    403,
  ]);
  expect(await failedWith("plain", new Error("no status"))).toEqual(["failed", "no status", null]);
  for (const status of [0, 99, 600, 422.5, "422"]) {
    const error = Object.assign(new Error("not a status"), { status });
    expect(await failedWith(`odd-${status}`, error)).toEqual(["failed", "not a status", null]);
  }

  // A retry that then works leaves neither the error nor its status.
  await enqueue(db, job("again"));
  const pick = async (now?: Date) => (await claimJobs(db, { workerId: "w", now })).find((j) => j.kind === "again");
  const busy = Object.assign(new Error("busy"), { status: 429 });
  expect(await failJob(db, (await pick()) as OutboxJob, busy, { retryable: true })).toBe("retry");
  const stored = async () => (await rows()).find((r) => r.kind === "again");
  expect([(await stored())?.status, (await stored())?.lastErrorStatus]).toEqual(["pending", 429]);
  expect(await completeJob(db, (await pick(at(retryDelayMs(1) + 1000))) as OutboxJob)).toBe(true);
  expect([(await stored())?.status, (await stored())?.lastError, (await stored())?.lastErrorStatus]).toEqual([
    "done",
    null,
    null,
  ]);
});

test("a handback (its worker is shutting down) is due again at once and spends no attempt", async () => {
  await enqueue(db, job("run"));
  const outcomes: string[] = [];
  await processOutbox(
    db,
    {
      run: async () => {
        throw Object.assign(new Error("stopped by a shutdown"), { handback: true });
      },
    },
    { workerId: "w", onError: (_j, _e, outcome) => outcomes.push(outcome) },
  );
  expect(outcomes).toEqual(["retry"]);
  expect((await rows())[0]).toMatchObject({
    status: "pending",
    attempts: 0,
    lockedBy: null,
    lastError: "stopped by a shutdown",
  });
  expect(await claimJobs(db, { workerId: "next" })).toHaveLength(1);
});

test("a job whose lock is busy comes back after its wait, its attempt not spent, however often it is busy", async () => {
  await enqueue(db, job("run", { maxAttempts: 1 }));
  const busy = { run: async () => Promise.reject(new BusyJobError("routine-event:r is busy", 10_000)) };
  for (let i = 0; i < 3; i++) {
    await processOutbox(db, busy, { workerId: "w", now: new Date() });
    const [row] = await rows();
    expect(row).toMatchObject({ status: "pending", attempts: 0, lockedBy: null });
    expect(row?.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 9_000);
    // Not due before its wait.
    expect(await claimJobs(db, { workerId: "early" })).toHaveLength(0);
    await db.update(schema.outbox).set({ nextAttemptAt: new Date() });
  }
});

test("a stopping worker hands its running jobs back: due at once for the next one, the attempt not spent", async () => {
  await enqueue(db, job("a"));
  await enqueue(db, job("b"));
  expect(await claimJobs(db, { workerId: "stopping" })).toHaveLength(2);
  await enqueue(db, job("c"));
  expect(await claimJobs(db, { workerId: "other" })).toHaveLength(1);

  expect(await releaseJobs(db, "stopping")).toBe(2);
  const next = await claimJobs(db, { workerId: "next" });
  expect(next.map((j) => [j.kind, j.attempts]).sort()).toEqual([
    ["a", 1],
    ["b", 1],
  ]);
  // Another worker's job stays with it.
  expect((await rows()).find((r) => r.kind === "c")).toMatchObject({ status: "processing", lockedBy: "other" });
});

test("a job whose failure can't be recorded (the database went away) doesn't reject the pump", async () => {
  await enqueue(db, job("flaky"));
  const update = db.update;
  const outcomes: string[] = [];
  const pump = createOutboxPump(
    db,
    {
      flaky: async () => {
        // The database goes away mid-job: recording the failure fails too.
        db.update = (() => {
          throw new Error("connection refused");
        }) as unknown as typeof db.update;
        throw new Error("connection refused");
      },
    },
    { workerId: "w", onError: (_j, _e, outcome) => outcomes.push(outcome) },
  );
  try {
    expect(await pump.pump()).toBe(1);
    await pump.idle();
  } finally {
    db.update = update;
  }
  expect(outcomes).toEqual(["retry"]);
  // Still leased to the worker: it comes back when the lease ends.
  expect((await rows())[0]).toMatchObject({ status: "processing", lockedBy: "w" });
});

test("a lease that expires after the final attempt marks the job failed, and says so as a failed job", async () => {
  await enqueue(db, job("k", { maxAttempts: 1 }));
  await claimJobs(db, { workerId: "dead" });
  const told: string[] = [];
  const onError = (j: { kind: string }, error: unknown, outcome: string) =>
    told.push(`${j.kind} ${outcome}: ${(error as Error).message}`);
  expect(await claimJobs(db, { workerId: "w", now: at(DEFAULT_LEASE_MS + 1000), onError })).toHaveLength(0);
  expect((await rows())[0]?.status).toBe("failed");
  // Its worker died or hung on it: nothing else would ever tell.
  expect(told).toEqual(["k failed: lease expired on the final attempt"]);
});

test("processOutbox runs handlers and records outcomes", async () => {
  const seen: unknown[] = [];
  await enqueue(db, job("ok"));
  await enqueue(db, job("permanent"));
  await enqueue(db, job("flaky"));
  await enqueue(db, job("unknown.kind"));
  const errors: string[] = [];
  const n = await processOutbox(
    db,
    {
      ok: async (j) => {
        seen.push(j.payload);
      },
      permanent: async () => {
        throw new PermanentJobError("bad input");
      },
      flaky: async () => {
        throw Object.assign(new Error("rate limited"), { retryable: true });
      },
    },
    { workerId: "w", onError: (j, _e, outcome) => errors.push(`${j.kind}:${outcome}`) },
  );
  // A kind it has no handler for is left alone (a newer process's), not claimed and failed.
  expect(n).toBe(3);
  expect(seen).toEqual([{ n: 1 }]);
  expect(errors.sort()).toEqual(["flaky:retry", "permanent:failed"]);
  const byKind = Object.fromEntries((await rows()).map((r) => [r.kind, r.status]));
  expect(byKind).toEqual({ ok: "done", permanent: "failed", flaky: "pending", "unknown.kind": "pending" });
  expect((await rows()).find((r) => r.kind === "unknown.kind")?.attempts).toBe(0);
});

test("rolling versions: an older worker leaves a kind it has no handler for to a newer one, and doesn't wait on it", async () => {
  await enqueue(db, job("new.kind", { runAt: at(-60_000) }));
  await enqueue(db, job("message.posted"));
  const ran: string[] = [];
  const handler = (kind: string) => async () => {
    ran.push(kind);
  };
  const older = { "message.posted": handler("message.posted") };
  const newer = { ...older, "new.kind": handler("new.kind") };

  const old = createOutboxPump(db, older, { workerId: "old" });
  expect(await old.pump()).toBe(1);
  await old.idle();
  expect(await processOutbox(db, older, { workerId: "old" })).toBe(0);
  const [left] = await db.select().from(schema.outbox).where(eq(schema.outbox.kind, "new.kind"));
  expect(left).toMatchObject({ status: "pending", attempts: 0, lockedBy: null, lastError: null });
  // Its quick lane doesn't count the job it leaves, due a minute ago, as waiting.
  expect((await old.tune()).waits.quick).toBeLessThan(30_000);

  const current = createOutboxPump(db, newer, { workerId: "new" });
  expect(await current.pump()).toBe(1);
  await current.idle();
  expect(ran).toEqual(["message.posted", "new.kind"]);
  const [done] = await db.select().from(schema.outbox).where(eq(schema.outbox.kind, "new.kind"));
  expect(done).toMatchObject({ status: "done", attempts: 1 });
});

test("a job that hits a missing provider key fails at once instead of retrying 8 times", async () => {
  await enqueue(db, job("reflect"));
  const outcomes: string[] = [];
  await processOutbox(
    db,
    {
      reflect: async () => {
        throw new MissingCredentialError("Add an API key for Anthropic in the workspace settings");
      },
    },
    { workerId: "w", onError: (_j, _e, outcome) => outcomes.push(outcome) },
  );
  expect(outcomes).toEqual(["failed"]);
  const [row] = await rows();
  expect([row?.status, row?.attempts, row?.maxAttempts]).toEqual(["failed", 1, 8]);
});

test("createOutboxPump: a slow job doesn't hold back jobs claimed after it, and slots stay capped", async () => {
  let release: () => void = () => {};
  const slow = new Promise<void>((r) => {
    release = r;
  });
  const done: string[] = [];
  let freed = 0;
  const pump = createOutboxPump(
    db,
    {
      slow: () => slow.then(() => void done.push("slow")),
      fast: async () => void done.push("fast"),
    },
    { workerId: "w", maxInFlight: 2, onSlotFree: () => freed++ },
  );
  await enqueue(db, job("slow"));
  expect(await pump.pump()).toBe(1);
  await enqueue(db, job("fast"));
  await enqueue(db, job("fast"));
  // One slot left while the slow job runs.
  expect(await pump.pump()).toBe(1);
  while (pump.inFlight() > 1) await Bun.sleep(1);
  expect(await pump.pump()).toBe(1);
  while (pump.inFlight() > 1) await Bun.sleep(1);
  expect(done).toEqual(["fast", "fast"]);
  release();
  await pump.idle();
  expect(done).toEqual(["fast", "fast", "slow"]);
  expect(freed).toBe(3);
  expect((await rows()).every((r) => r.status === "done")).toBe(true);
});

test("createOutboxPump: after a restart, runs start as a ramp; quick jobs don't wait for it", async () => {
  let release: () => void = () => {};
  const held = new Promise<void>((r) => {
    release = r;
  });
  const pump = createOutboxPump(
    db,
    { "agent_run.execute": () => held, "message.posted": async () => {} },
    { workerId: "w", maxInFlight: 20, quickSlots: 2, startupRamp: { perSecond: 2, forMs: 60_000 } },
  );
  for (let i = 0; i < 10; i++) await enqueue(db, job("agent_run.execute"));
  for (let i = 0; i < 2; i++) await enqueue(db, job("message.posted"));
  // The first moment lets one run start, and both quick jobs.
  expect(await pump.pump()).toBe(3);
  expect(await pump.pump()).toBe(0);
  await Bun.sleep(1_100);
  const started = await pump.pump();
  expect(started).toBeGreaterThanOrEqual(1);
  expect(started).toBeLessThanOrEqual(3);
  release();
  await pump.idle();
});

test("poolNeededFor: one database connection per 4 job slots", () => {
  expect(poolNeededFor(48)).toBe(12);
  expect(poolNeededFor(49)).toBe(13);
});

test("createOutboxPump: routines hold at most half of the slots, so other work always finds one", async () => {
  let release: () => void = () => {};
  const held = new Promise<void>((r) => {
    release = r;
  });
  const started: string[] = [];
  const waits: { kind: unknown; background: unknown }[] = [];
  const pump = createOutboxPump(
    db,
    {
      "routine.run": () => {
        started.push("routine");
        return held;
      },
      "message.posted": async () => void started.push("message"),
    },
    {
      workerId: "w",
      maxInFlight: 4,
      onTiming: (name, _ms, attrs) => {
        if (name === "queue_wait_ms") waits.push({ kind: attrs.kind, background: attrs.background });
      },
    },
  );
  for (let i = 0; i < 5; i++) await enqueue(db, job("routine.run"));
  expect(await pump.pump()).toBe(2);
  // Two free slots left, but no more routines while two run.
  expect(await pump.pump()).toBe(0);
  await enqueue(db, job("message.posted"));
  expect(await pump.pump()).toBe(1);
  while (pump.inFlight() > 2) await Bun.sleep(1);
  expect(started.filter((s) => s === "routine")).toHaveLength(2);
  expect(started).toContain("message");
  expect(waits).toEqual([
    { kind: "routine.run", background: true },
    { kind: "routine.run", background: true },
    { kind: "message.posted", background: false },
  ]);
  release();
  await pump.idle();
  // The slots free up: the next routines go.
  expect(await pump.pump()).toBe(2);
  await pump.idle();
  expect(await pump.pump()).toBe(1);
  await pump.idle();
  expect((await rows()).every((r) => r.status === "done")).toBe(true);
});

test("createOutboxPump: long jobs hold at most the slots quick jobs keep for themselves, so a quick job finds one", async () => {
  let release: () => void = () => {};
  const held = new Promise<void>((r) => {
    release = r;
  });
  const done: string[] = [];
  const pump = createOutboxPump(
    db,
    { "agent_run.execute": () => held, "message.posted": async () => void done.push("message") },
    { workerId: "w", maxInFlight: 4, quickSlots: 1 },
  );
  for (let i = 0; i < 5; i++) await enqueue(db, job("agent_run.execute"));
  expect(await pump.pump()).toBe(3);
  // Every long slot is busy; the one left is the quick lane's.
  expect(await pump.pump()).toBe(0);
  await enqueue(db, job("message.posted"));
  expect(await pump.pump()).toBe(1);
  while (pump.inFlight() > 3) await Bun.sleep(1);
  expect(done).toEqual(["message"]);
  release();
  await pump.idle();
  expect(await pump.pump()).toBe(2);
  await pump.idle();
  expect((await rows()).every((r) => r.status === "done")).toBe(true);
});

test("createOutboxPump: routines hold at most half of the long slots; a person's run and quick jobs find theirs", async () => {
  let release: () => void = () => {};
  const held = new Promise<void>((r) => {
    release = r;
  });
  const pump = createOutboxPump(
    db,
    { "routine.run": () => held, "agent_run.execute": () => held, "message.posted": () => held },
    { workerId: "w", maxInFlight: 6, quickSlots: 2 },
  );
  for (let i = 0; i < 5; i++) await enqueue(db, job("routine.run"));
  expect(await pump.pump()).toBe(2);
  expect(await pump.pump()).toBe(0);
  for (let i = 0; i < 3; i++) await enqueue(db, job("agent_run.execute"));
  expect(await pump.pump()).toBe(2);
  for (let i = 0; i < 3; i++) await enqueue(db, job("message.posted"));
  expect(await pump.pump()).toBe(2);
  const running = (await rows()).filter((r) => r.status === "processing").map((r) => r.kind);
  expect(running.sort()).toEqual([
    "agent_run.execute",
    "agent_run.execute",
    "message.posted",
    "message.posted",
    "routine.run",
    "routine.run",
  ]);
  release();
  await pump.idle();
});

test("createOutboxPump: routines leave the last long slots free, so a person's run that comes in during their burst starts at once", async () => {
  let release: () => void = () => {};
  const held = new Promise<void>((r) => {
    release = r;
  });
  const pump = createOutboxPump(
    db,
    { "routine.run": () => held, "agent_run.execute": () => held },
    { workerId: "w", maxInFlight: 10 },
  );
  for (let i = 0; i < 6; i++) await enqueue(db, job("agent_run.execute"));
  expect(await pump.pump()).toBe(6);
  // Ten long slots, six busy: routines may hold five, but take three of the four free.
  for (let i = 0; i < 5; i++) await enqueue(db, job("routine.run"));
  expect(await pump.pump()).toBe(3);
  expect(await pump.pump()).toBe(0);
  await enqueue(db, job("agent_run.execute"));
  expect(await pump.pump()).toBe(1);
  release();
  await pump.idle();
});

test("createOutboxPump under load: 400 routines and 60 agent runs, quick jobs still go at once, every lane within its cap", async () => {
  const live = { all: 0, long: 0, background: 0, runs: 0 };
  type Lane = keyof typeof live;
  const peak = { ...live };
  let finished = 0;
  const work = (counted: Lane[], ms: number) => async () => {
    for (const lane of counted) peak[lane] = Math.max(peak[lane], ++live[lane]);
    await Bun.sleep(ms);
    for (const lane of counted) live[lane]--;
    finished++;
  };
  const quickWaits: number[] = [];
  const pump = createOutboxPump(
    db,
    {
      "routine.run": work(["all", "long", "background"], 50),
      "agent_run.execute": work(["all", "long", "runs"], 1_000),
      "message.posted": async (j) => {
        quickWaits.push(Date.now() - Number(j.payload.at));
        await work(["all"], 1)();
      },
    },
    { workerId: "w", maxInFlight: 48, quickSlots: 12 },
  );
  await db
    .insert(schema.outbox)
    .values([
      ...Array.from({ length: 400 }, () => ({ orgId, kind: "routine.run", payload: {} })),
      ...Array.from({ length: 60 }, () => ({ orgId, kind: "agent_run.execute", payload: {} })),
    ]);
  const quick = 100;
  const feed = (async () => {
    for (let i = 0; i < quick; i++) {
      await enqueue(db, job("message.posted", { payload: { at: Date.now() } }));
      await Bun.sleep(20);
    }
  })();
  const deadline = Date.now() + 25_000;
  while (finished < 460 + quick && Date.now() < deadline) {
    await pump.pump();
    await Bun.sleep(5);
  }
  await feed;
  await pump.idle();
  expect(finished).toBe(460 + quick);
  // The long lane is 48 - 12 slots, background work half of it; the agent runs filled it while routines waited.
  expect(peak).toMatchObject({ long: 36, background: 18, runs: 36 });
  expect(peak.all).toBeLessThanOrEqual(48);
  // A quick job waiting behind one agent run would wait about a second.
  expect(Math.max(...quickWaits)).toBeLessThan(500);
}, 30_000);

test("resizeLanes: a lane that waits doubles within its limit and the total, quick first; an idle one halves back", () => {
  const base = { quick: 12, long: 36 };
  const limits = { lanes: { quick: 80, long: 500 }, total: 580 };
  const calm = { waitMs: 0, peak: 0 };
  const waiting = { waitMs: 3_000, peak: 0 };
  expect(resizeLanes(base, base, limits, { quick: waiting, long: waiting })).toEqual({ quick: 24, long: 72 });
  expect(resizeLanes({ quick: 48, long: 288 }, base, limits, { quick: waiting, long: waiting })).toEqual({
    quick: 80,
    long: 500,
  });
  // The total binds: the quick lane takes its share of the room first.
  const tight = { lanes: limits.lanes, total: 100 };
  expect(resizeLanes({ quick: 12, long: 80 }, base, tight, { quick: waiting, long: waiting })).toEqual({
    quick: 20,
    long: 80,
  });
  // Something brakes: nothing grows. Memory running out: the long lane halves, waiting or not.
  expect(resizeLanes(base, base, limits, { quick: waiting, long: waiting }, { busy: true })).toEqual(base);
  expect(
    resizeLanes({ quick: 24, long: 288 }, base, limits, { quick: waiting, long: waiting }, { busy: true, shed: true }),
  ).toEqual({ quick: 24, long: 144 });
  // Memory holds room for 6 more slots: the quick lane takes 6 of its 12, the long lane none.
  expect(resizeLanes(base, base, limits, { quick: waiting, long: waiting }, { room: 6 })).toEqual({
    quick: 18,
    long: 36,
  });
  // Waiting for nothing and half used at most: half, never below the base; a lane still using more keeps it.
  expect(resizeLanes({ quick: 24, long: 288 }, base, limits, { quick: calm, long: calm })).toEqual({
    quick: 12,
    long: 144,
  });
  expect(resizeLanes(base, base, limits, { quick: calm, long: calm })).toEqual(base);
  // While something brakes, a quiet step keeps the slots: the brake would keep them from growing back.
  expect(resizeLanes({ quick: 24, long: 108 }, base, limits, { quick: calm, long: calm }, { busy: true })).toEqual({
    quick: 24,
    long: 108,
  });
  expect(resizeLanes({ quick: 12, long: 288 }, base, limits, { quick: calm, long: { waitMs: 0, peak: 200 } })).toEqual({
    quick: 12,
    long: 288,
  });
});

test("laneLimits: runs as far as half the memory holds them, quick jobs 4 per connection, 8 jobs per connection in all", () => {
  const base = { quick: 12, long: 36 };
  const gb = 1024 ** 3;
  const host = { memoryBytes: 4 * gb, rssBytes: 0.5 * gb, dbConnections: 20 };
  const runs = Math.floor((2 * gb - 0.5 * gb) / RUN_MEMORY_BYTES);
  expect(laneLimits(base, host)).toEqual({ lanes: { quick: 80, long: runs }, total: 160 });
  // The ceiling set says more than the connections.
  expect(laneLimits(base, host, 200).total).toBe(200);
  expect(laneLimits(base, { ...host, memoryBytes: gb / 4, rssBytes: gb / 8 }).total).toBe(80 + 36);
  // A small box never goes below where the slots start.
  expect(laneLimits(base, { memoryBytes: gb / 2, rssBytes: gb / 2, dbConnections: 2 })).toEqual({
    lanes: base,
    total: 48,
  });
});

test("memoryBudget: a container's limit; on a computer it shares, what the process holds and what is free there", () => {
  const gb = 1024 ** 3;
  // 8 GB, the database and the speech server beside it holding 5: 0.5 held and 2.5 free, not the whole computer.
  const shared = memoryBudget({ limitBytes: 8 * gb, rssBytes: 0.5 * gb, freeBytes: 2.5 * gb });
  expect(shared).toBe(3 * gb);
  expect(
    laneLimits({ quick: 12, long: 36 }, { memoryBytes: shared, rssBytes: 0.5 * gb, dbConnections: 20 }).lanes.long,
  ).toBe(256);
  expect(memoryBudget({ limitBytes: 2 * gb, rssBytes: 0.5 * gb, freeBytes: 30 * gb })).toBe(2 * gb);
});

test("createOutboxPump.tune: jobs left waiting grow their lane up to its limit; once idle, it halves back", async () => {
  const limits = { lanes: { quick: 8, long: 24 }, total: 32 };
  const pump = createOutboxPump(db, known, { workerId: "w", maxInFlight: 8, quickSlots: 2, limits });
  await enqueue(db, job("message.posted", { runAt: at(-60_000) }));
  await enqueue(db, job("agent_run.execute", { runAt: at(-60_000) }));
  const sizes = async () => {
    const t = await pump.tune();
    return [t.quick, t.long];
  };
  expect(await sizes()).toEqual([4, 12]);
  expect(await sizes()).toEqual([8, 24]);
  expect(await sizes()).toEqual([8, 24]);
  await db.delete(schema.outbox);
  expect(await sizes()).toEqual([4, 12]);
  expect(await sizes()).toEqual([2, 6]);
  expect(await sizes()).toEqual([2, 6]);
});

test("laneAlarm: tells once a lane stayed slow 5 minutes, then at most every hour, recovered or not", () => {
  const told = laneAlarm();
  const minute = 60_000;
  const step = (slow: boolean, m: number) => told(slow, m * minute);
  expect([step(true, 0), step(true, 4), step(true, 5), step(true, 6)]).toEqual([false, false, true, false]);
  // It recovers and is slow again soon: not told within the hour.
  expect([step(false, 7), step(true, 8), step(true, 13), step(true, 64)]).toEqual([false, false, false, false]);
  expect(step(true, 65)).toBe(true);
  expect(LANE_SLOW_FOR_MS).toBe(5 * minute);
});

test("heldByMemory: a process memory keeps from taking the runs that wait, for steps in a row, starts over", () => {
  const held = heldByMemory(1024 * 1024 * 1024);
  const step = (braked: Brake[], waitMs: number, longRunning = 10) =>
    held({ braked, longRunning, waits: { quick: 0, long: waitMs, background: 0 } });
  for (let i = 1; i < MEMORY_HELD_STEPS; i++) expect(step(["processor", "memory"], 60_000)).toBe(false);
  expect(step(["memory"], 60_000)).toBe(true);
  // Nothing waits, or what waits doesn't wait on memory: counted from the start again.
  expect(step(["memory"], 1_000)).toBe(false);
  for (let i = 1; i < MEMORY_HELD_STEPS; i++) expect(step(["memory"], 60_000)).toBe(false);
  expect(step(["processor"], 60_000)).toBe(false);
  expect(step(["memory"], 60_000)).toBe(false);
  // Full of runs: 64 of 4 MiB are a quarter of its memory, so what it holds is theirs.
  for (let i = 0; i <= MEMORY_HELD_STEPS; i++) expect(step(["memory"], 60_000, 64)).toBe(false);
});

test("createOutboxPump.tune: names each lane its jobs keep waiting in", async () => {
  const pump = createOutboxPump(db, known, { workerId: "w", maxInFlight: 4, quickSlots: 1 });
  const start = Date.now();
  await enqueue(db, job("message.posted", { runAt: at(-10_000) }));
  await enqueue(db, job("routine.run", { runAt: at(-600_000) }));
  const told: string[] = [];
  for (let ms = 0; ms <= LANE_SLOW_FOR_MS; ms += 30_000)
    told.push(...(await pump.tune({ now: new Date(start + ms) })).slow);
  // Quick jobs waited over 5 s and routines over 5 minutes; no agent run waited.
  expect(told.sort()).toEqual(["background", "quick"]);
});

test("workspaces take turns: one workspace's burst queues only that workspace", async () => {
  const [other] = await db.insert(schema.organizations).values({ name: "Globex" }).returning();
  const busyOrg = orgId;
  const otherOrg = other?.id ?? "";
  for (let i = 0; i < 20; i++) await enqueue(db, { orgId: busyOrg, kind: "routine.run", payload: { i } });
  for (let i = 0; i < 3; i++) await enqueue(db, { orgId: otherOrg, kind: "routine.run", payload: { i } });
  const first = await claimJobs(db, { workerId: "w", batchSize: 4 });
  expect(first.filter((j) => j.orgId === otherOrg)).toHaveLength(2);
  // The busy workspace holds 2 now: the other one's last job goes before its 18 left.
  const second = await claimJobs(db, { workerId: "w", batchSize: 2 });
  expect(second.map((j) => j.orgId).sort()).toEqual([busyOrg, otherOrg].sort());
  // Alone, a workspace takes every slot.
  const rest = await claimJobs(db, { workerId: "w", batchSize: 50 });
  expect(rest).toHaveLength(17);
  expect(rest.every((j) => j.orgId === busyOrg)).toBe(true);
});

test("a workspace holds at most its cap of a lane while another one has jobs due or running there; alone, it takes all", async () => {
  const [other] = await db.insert(schema.organizations).values({ name: "Globex" }).returning();
  const otherOrg = other?.id ?? "";
  const due = new Date(Date.now() - 60_000);
  await db
    .insert(schema.outbox)
    .values(
      Array.from({ length: 500 }, (_, i) => ({ orgId, kind: "agent_run.execute", payload: { i }, nextAttemptAt: due })),
    );
  for (let i = 0; i < 3; i++) await enqueue(db, { orgId: otherOrg, kind: "agent_run.execute", payload: { i } });
  const caps = { quick: 4, long: 4, background: 4 };
  const first = await claimJobs(db, { workerId: "w", batchSize: 50, workspaceCaps: caps });
  expect(first.filter((j) => j.orgId === orgId)).toHaveLength(4);
  expect(first.filter((j) => j.orgId === otherOrg)).toHaveLength(3);
  // The other workspace has nothing due but still runs jobs in the lane: the cap holds.
  expect(await claimJobs(db, { workerId: "w", batchSize: 50, workspaceCaps: caps })).toEqual([]);
  // Quick jobs are another lane, with a cap of their own.
  await enqueue(db, job("message.posted"));
  expect((await claimJobs(db, { workerId: "w", batchSize: 50, workspaceCaps: caps })).map((j) => j.kind)).toEqual([
    "message.posted",
  ]);
  for (const j of first.filter((j) => j.orgId === otherOrg)) await completeJob(db, j);
  const alone = await claimJobs(db, { workerId: "w", batchSize: 50, workspaceCaps: caps });
  expect(alone).toHaveLength(50);
});

test("createOutboxPump: a workspace's burst takes the free slots but a quarter of the lane, kept for the others", async () => {
  expect([1, 8, 9, 16, 48].map(workspaceCapOf)).toEqual([2, 2, 3, 4, 12]);
  const [other] = await db.insert(schema.organizations).values({ name: "Globex" }).returning();
  const otherOrg = other?.id ?? "";
  const due = new Date(Date.now() - 60_000);
  await db
    .insert(schema.outbox)
    .values(
      Array.from({ length: 500 }, (_, i) => ({ orgId, kind: "agent_run.execute", payload: { i }, nextAttemptAt: due })),
    );
  for (let i = 0; i < 2; i++) await enqueue(db, { orgId: otherOrg, kind: "agent_run.execute", payload: { i } });
  let release: () => void = () => {};
  const held = new Promise<void>((r) => {
    release = r;
  });
  const handlers = { "agent_run.execute": () => held };
  const slots = { workerId: "w", maxInFlight: 20, quickSlots: 4 };
  const running = async (org: string) =>
    (await rows()).filter((r) => r.status === "processing" && r.orgId === org).length;
  // A cap the operator set holds, however many of the 16 long slots are free.
  const capped = createOutboxPump(db, handlers, { ...slots, maxPerWorkspace: 4 });
  expect(await capped.pump()).toBe(6);
  expect([await running(orgId), await running(otherOrg)]).toEqual([4, 2]);
  expect(await capped.pump()).toBe(0);
  // By default the burst goes past its share, up to the last 4 free slots.
  const pump = createOutboxPump(db, handlers, slots);
  expect(await pump.pump()).toBe(12);
  expect(await running(orgId)).toBe(16);
  expect(await pump.pump()).toBe(0);
  // The other workspace's next runs start at once in those, up to its own share.
  for (let i = 0; i < 4; i++) await enqueue(db, { orgId: otherOrg, kind: "agent_run.execute", payload: { i } });
  expect(await pump.pump()).toBe(2);
  expect(await running(otherOrg)).toBe(4);
  release();
  await capped.idle();
  await pump.idle();
});

test("createOutboxPump: a burst keeps the others' slots free past the quick jobs that took long ones", async () => {
  const [other] = await db.insert(schema.organizations).values({ name: "Globex" }).returning();
  const otherOrg = other?.id ?? "";
  const run = (org: string) => ({ orgId: org, kind: "agent_run.execute", payload: {} });
  for (let i = 0; i < 8; i++) await enqueue(db, { orgId, kind: "message.posted", payload: { i } });
  await db.insert(schema.outbox).values([run(otherOrg), ...Array.from({ length: 100 }, () => run(orgId))]);
  let release: () => void = () => {};
  const held = new Promise<void>((r) => {
    release = r;
  });
  const pump = createOutboxPump(
    db,
    { "agent_run.execute": () => held, "message.posted": () => held },
    { workerId: "w", maxInFlight: 20, quickSlots: 4 },
  );
  // 8 quick jobs, then runs in the 12 slots left but 4.
  expect(await pump.pump()).toBe(16);
  for (let i = 0; i < 3; i++) await enqueue(db, run(otherOrg));
  expect(await pump.pump()).toBe(3);
  release();
  await pump.idle();
});

test("a workspace running jobs on another worker claims after one that runs none, though its own job is older", async () => {
  const [other] = await db.insert(schema.organizations).values({ name: "Globex" }).returning();
  const busyOrg = orgId;
  const waitingOrg = other?.id ?? "";
  await db.insert(schema.outbox).values(
    Array.from({ length: 3 }, () => ({
      orgId: busyOrg,
      kind: "agent_run.execute",
      payload: {},
      status: "processing" as const,
      attempts: 1,
      lockedUntil: at(60_000),
      lockedBy: "other",
    })),
  );
  await enqueue(db, { orgId: busyOrg, kind: "agent_run.execute", payload: {}, runAt: at(-60_000) });
  for (let i = 0; i < 2; i++) await enqueue(db, { orgId: waitingOrg, kind: "agent_run.execute", payload: { i } });
  const claimed = await claimJobs(db, { workerId: "w", batchSize: 2 });
  expect(claimed.map((j) => j.orgId)).toEqual([waitingOrg, waitingOrg]);
});

test("jobs of no workspace take turns by kind: a backfill of one kind holds back neither workspaces nor a sign-in email", async () => {
  for (let i = 0; i < 50; i++)
    await enqueue(db, { orgId: null, kind: "account.contact", payload: { i }, runAt: at(-60_000) });
  await enqueue(db, { orgId: null, kind: "email.send", payload: { code: 1 } });
  for (let i = 0; i < 2; i++) await enqueue(db, job("message.posted", { payload: { i } }));
  const claimed = await claimJobs(db, { workerId: "w", batchSize: 3 });
  expect(claimed.map((j) => j.kind).sort()).toEqual(["account.contact", "email.send", "message.posted"]);
});

test("workspaces take turns however long one workspace's backlog is", async () => {
  const [other] = await db.insert(schema.organizations).values({ name: "Globex" }).returning();
  const older = Date.now() - 3600_000;
  const burst = Array.from({ length: 10_050 }, (_, i) => ({
    orgId,
    kind: "search.index",
    payload: { i },
    nextAttemptAt: new Date(older + i),
  }));
  for (let i = 0; i < burst.length; i += 2000) await db.insert(schema.outbox).values(burst.slice(i, i + 2000));
  const otherOrg = other?.id ?? "";
  await enqueue(db, { orgId: otherOrg, kind: "message.posted", payload: {} });
  const claimed = await claimJobs(db, { workerId: "w", batchSize: 2 });
  expect(claimed.map((j) => j.orgId).sort()).toEqual([orgId, otherOrg].sort());
}, 30_000);

test("a worker process leaves the app what only it knows: who has it open, and what it holds open for a call", async () => {
  await enqueue(db, job("push.send", { runAt: at(-60_000) }));
  await enqueue(db, job("call.ai", { runAt: at(-60_000) }));
  await enqueue(db, job("message.posted"));
  const worker = createOutboxPump(
    db,
    { "message.posted": async () => {}, "push.send": async () => {}, "call.ai": async () => {} },
    { workerId: "worker", skipKinds: APP_JOB_KINDS },
  );
  expect(await worker.pump()).toBe(1);
  await worker.idle();
  // Its quick lane doesn't count what it leaves, due a minute ago, as waiting.
  expect((await worker.tune()).waits.quick).toBeLessThan(30_000);
  expect((await claimJobs(db, { workerId: "app" })).map((j) => j.kind).sort()).toEqual(["call.ai", "push.send"]);
});

// Locks between connections: a real server only (`TEST_DATABASE_URL`); PGlite is one connection.
test.skipIf(!process.env.TEST_DATABASE_URL)(
  "a claim skips the jobs another worker is taking, without waiting on it",
  async () => {
    for (let i = 0; i < 4; i++) await enqueue(db, job("message.posted", { payload: { i } }));
    const ids = (await rows()).map((r) => r.id).sort();
    await db.transaction(async (tx) => {
      // Another worker's claim, its transaction still open: two rows locked.
      await tx
        .select()
        .from(schema.outbox)
        .where(inArray(schema.outbox.id, ids.slice(0, 2)))
        .for("update");
      const claimed = await claimJobs(db, { workerId: "w", batchSize: 4 });
      expect(claimed.map((j) => j.id).sort()).toEqual(ids.slice(2));
    });
  },
);

test("createOutboxPump: quick jobs run no more at once than their lane's limit, however many slots are free", async () => {
  let release: () => void = () => {};
  const held = new Promise<void>((r) => {
    release = r;
  });
  const limits = { lanes: { quick: 3, long: 8 }, total: 11 };
  const pump = createOutboxPump(
    db,
    { "message.posted": () => held },
    { workerId: "w", maxInFlight: 10, quickSlots: 2, limits },
  );
  for (let i = 0; i < 6; i++) await enqueue(db, job("message.posted"));
  expect(await pump.pump()).toBe(3);
  expect(await pump.pump()).toBe(0);
  release();
  await pump.idle();
});

test("createOutboxPump.tune: nothing grows while the processor, the database or memory is short; then the long lane sheds", async () => {
  const limits = { lanes: { quick: 8, long: 24 }, total: 32 };
  // Memory counted in runs (`RUN_MEMORY_BYTES`): the shed line is at 850 of them.
  const runs = (n: number) => n * RUN_MEMORY_BYTES;
  const pump = createOutboxPump(db, known, {
    workerId: "w",
    maxInFlight: 8,
    quickSlots: 2,
    limits,
    memoryBytes: runs(1000),
  });
  await enqueue(db, job("message.posted", { runAt: at(-60_000) }));
  await enqueue(db, job("agent_run.execute", { runAt: at(-60_000) }));
  const step = async (input: { lateBeats?: number; rssBytes?: number }) => {
    const t = await pump.tune({ rssBytes: runs(100), ...input });
    return [t.quick, t.long, t.braked];
  };
  expect(await step({ lateBeats: 31 })).toEqual([2, 6, ["processor"]]);
  // No room left under the growth line (800) for one more run: nothing grows, nor sheds yet.
  expect(await step({ rssBytes: runs(849.5) })).toEqual([2, 6, ["memory"]]);
  // Room for 4 more: the quick lane takes 2, the long lane the other 2, past where a fixed 70% brake held it.
  expect(await step({ rssBytes: runs(796) })).toEqual([4, 8, []]);
  const execute = db.execute;
  db.execute = (async (query: Parameters<typeof execute>[0]) => {
    await Bun.sleep(POOL_SLOW_MS + 50);
    return execute.call(db, query);
  }) as typeof db.execute;
  try {
    expect(await step({})).toEqual([4, 8, ["database"]]);
  } finally {
    db.execute = execute;
  }
  expect(await step({})).toEqual([8, 16, []]);
  expect(await step({})).toEqual([8, 24, []]);
  // Past 85% of its memory the process gives back half its long slots, though jobs still wait.
  expect(await step({ rssBytes: runs(900) })).toEqual([8, 12, ["memory"]]);
});

test("createOutboxPump.tune: a quiet step while memory brakes keeps the long lane; only past the shed line it halves", async () => {
  const runs = (n: number) => n * RUN_MEMORY_BYTES;
  const limits = { lanes: { quick: 8, long: 24 }, total: 32 };
  const pump = createOutboxPump(db, known, {
    workerId: "w",
    maxInFlight: 8,
    quickSlots: 2,
    limits,
    memoryBytes: runs(1000),
  });
  await enqueue(db, job("agent_run.execute", { runAt: at(-60_000) }));
  expect((await pump.tune({ rssBytes: runs(100) })).long).toBe(12);
  expect((await pump.tune({ rssBytes: runs(100) })).long).toBe(24);
  await db.delete(schema.outbox);
  // Nothing waits and nothing runs, with no room to grow back: the lane stays.
  expect(await pump.tune({ rssBytes: runs(849.5) })).toMatchObject({ long: 24, braked: ["memory"] });
  expect((await pump.tune({ rssBytes: runs(849.5) })).long).toBe(24);
  expect((await pump.tune({ rssBytes: runs(860) })).long).toBe(12);
  // With room again, a quiet step halves it as before.
  expect((await pump.tune({ rssBytes: runs(100) })).long).toBe(6);
});

test("createOutboxPump.tune: a process holding 70% of its memory grows its long lane back after quiet steps", async () => {
  const runs = (n: number) => n * RUN_MEMORY_BYTES;
  const limits = { lanes: { quick: 48, long: 108 }, total: 160 };
  const pump = createOutboxPump(db, known, {
    workerId: "w",
    maxInFlight: 48,
    quickSlots: 12,
    limits,
    memoryBytes: runs(1000),
  });
  await enqueue(db, job("agent_run.execute", { runAt: at(-60_000) }));
  expect((await pump.tune({ rssBytes: runs(100) })).long).toBe(72);
  expect((await pump.tune({ rssBytes: runs(100) })).long).toBe(108);
  await db.delete(schema.outbox);
  expect(await pump.tune({ rssBytes: runs(700) })).toMatchObject({ long: 54, braked: [] });
  expect((await pump.tune({ rssBytes: runs(700) })).long).toBe(36);
  await enqueue(db, job("agent_run.execute", { runAt: at(-60_000) }));
  expect((await pump.tune({ rssBytes: runs(700) })).long).toBe(72);
  expect((await pump.tune({ rssBytes: runs(700) })).long).toBe(108);
});

test("createOutboxPump: runs left running past a memory shed keep no quick job waiting", async () => {
  let release: () => void = () => {};
  const held = new Promise<void>((r) => {
    release = r;
  });
  const limits = { lanes: { quick: 8, long: 24 }, total: 32 };
  const pump = createOutboxPump(
    db,
    { "agent_run.execute": () => held, "message.posted": async () => {} },
    { workerId: "w", maxInFlight: 8, quickSlots: 2, limits, memoryBytes: 1000 * RUN_MEMORY_BYTES },
  );
  for (let i = 0; i < 24; i++) await enqueue(db, job("agent_run.execute", { runAt: at(-60_000), payload: { i } }));
  expect((await pump.tune({ rssBytes: 100 * RUN_MEMORY_BYTES })).long).toBe(12);
  expect((await pump.tune({ rssBytes: 100 * RUN_MEMORY_BYTES })).long).toBe(24);
  expect(await pump.pump()).toBe(24);
  // Memory runs out with 24 runs going: the long lane halves to 12 under them.
  expect((await pump.tune({ rssBytes: 900 * RUN_MEMORY_BYTES })).long).toBe(12);
  await enqueue(db, job("message.posted"));
  expect(await pump.pump()).toBe(1);
  release();
  await pump.idle();
});

test("heldByMemory: runs still going past a memory shed count, not the slots left; once they end, what stays is a leak", async () => {
  let release: () => void = () => {};
  const going = new Promise<void>((r) => {
    release = r;
  });
  // 24 runs are over a quarter of what 80 hold, the 6 slots a shed leaves aren't.
  const memoryBytes = 80 * RUN_MEMORY_BYTES;
  const limits = { lanes: { quick: 8, long: 24 }, total: 32 };
  const pump = createOutboxPump(
    db,
    { "agent_run.execute": () => going },
    { workerId: "w", maxInFlight: 8, quickSlots: 2, limits, memoryBytes },
  );
  const held = heldByMemory(memoryBytes);
  for (let i = 0; i < 25; i++) await enqueue(db, job("agent_run.execute", { runAt: at(-60_000), payload: { i } }));
  for (let i = 0; i < 2; i++) await pump.tune({ rssBytes: 0.1 * memoryBytes });
  expect(await pump.pump()).toBe(24);
  const steps = async () => {
    const over: boolean[] = [];
    for (let i = 0; i < MEMORY_HELD_STEPS; i++) over.push(held(await pump.tune({ rssBytes: 0.9 * memoryBytes })));
    return over;
  };
  expect(await steps()).toEqual([false, false, false, false]);
  expect(await pump.tune({ rssBytes: 0.9 * memoryBytes })).toMatchObject({ long: 6, longRunning: 24 });
  release();
  await pump.idle();
  expect(await steps()).toEqual([false, false, false, true]);
});

test("claimLaneAlarm: one process tells about a lane each hour, the first to record it", async () => {
  const now = new Date("2026-11-10T09:10:00Z");
  const later = (minutes: number) => new Date(now.getTime() + minutes * 60_000);
  expect(await claimLaneAlarm(db, "long", now)).toBe(true);
  expect(await claimLaneAlarm(db, "long", later(20))).toBe(false);
  expect(await claimLaneAlarm(db, "quick", later(20))).toBe(true);
  expect(await claimLaneAlarm(db, "long", later(60))).toBe(true);
  // The record is never a job to run.
  expect(await claimJobs(db, { workerId: "w", now: later(120) })).toEqual([]);
});

test("two workers on one database never claim the same job, and workspaces take turns across both", async () => {
  const [other] = await db.insert(schema.organizations).values({ name: "Globex" }).returning();
  const orgs = [orgId, other?.id ?? ""];
  for (const org of orgs)
    for (let i = 0; i < 30; i++) await enqueue(db, { orgId: org, kind: "agent_run.execute", payload: { i } });
  const ran: string[] = [];
  let release: () => void = () => {};
  const held = new Promise<void>((r) => {
    release = r;
  });
  const handlers = {
    "agent_run.execute": async (j: { id: string }) => {
      ran.push(j.id);
      await held;
    },
  };
  const pumps = ["a", "b"].map((w) =>
    createOutboxPump(db, handlers, { workerId: w, maxInFlight: 10, quickSlots: 2, maxPerWorkspace: 8 }),
  );
  // Both claim at once: 8 long slots each.
  expect(await Promise.all(pumps.map((p) => p.pump()))).toEqual([8, 8]);
  const byOrg = async () => {
    const rows = await db.select().from(schema.outbox).where(eq(schema.outbox.status, "processing"));
    return orgs.map((org) => rows.filter((r) => r.orgId === org).length);
  };
  expect(await byOrg()).toEqual([8, 8]);
  release();
  for (let i = 0; i < 20 && (await rows()).some((r) => r.status !== "done"); i++) {
    await Promise.all(pumps.map((p) => p.idle()));
    await Promise.all(pumps.map((p) => p.pump()));
  }
  await Promise.all(pumps.map((p) => p.idle()));
  expect(ran).toHaveLength(60);
  expect(new Set(ran).size).toBe(60);
  expect((await rows()).every((r) => r.status === "done")).toBe(true);
});

test("finished jobs lose their content after 30 days and keep their row and dedupe key", async () => {
  const day = 86_400_000;
  for (const kind of ["old", "failed", "recent", "waiting"]) await enqueue(db, job(kind, { dedupeKey: kind }));
  const set = (kind: string, values: Partial<typeof schema.outbox.$inferInsert>) =>
    db.update(schema.outbox).set(values).where(eq(schema.outbox.kind, kind));
  await set("old", {
    status: "done",
    createdAt: at(-31 * day),
    completedAt: at(-31 * day),
    lastError: "a@example.com bounced",
  });
  await set("failed", { status: "failed", createdAt: at(-31 * day), lastError: "a@example.com bounced" });
  await set("recent", { status: "done", createdAt: at(-31 * day), completedAt: at(-29 * day) });
  await set("waiting", { createdAt: at(-31 * day) });

  expect(await clearOldOutboxPayloads(db)).toBe(2);
  const kept = Object.fromEntries((await rows()).map((r) => [r.kind, [r.payload, r.lastError, r.dedupeKey]]));
  expect(kept).toEqual({
    old: [{}, null, "old"],
    failed: [{}, null, "failed"],
    recent: [{ n: 1 }, null, "recent"],
    waiting: [{ n: 1 }, null, "waiting"],
  });
  // The cleared row still refuses the same key, and a second pass finds nothing to clear.
  await enqueue(db, job("old", { dedupeKey: "old" }));
  expect(await rows()).toHaveLength(4);
  expect(await clearOldOutboxPayloads(db)).toBe(0);
});

const keysKept = async () => (await db.select().from(schema.outboxDedupe)).map((r) => r.dedupeKey).sort();

test("done jobs leave the outbox after two weeks; their keys still refuse a second enqueue until they expire", async () => {
  const day = 86_400_000;
  const put = async (kind: string, dedupeKey: string, values: Partial<typeof schema.outbox.$inferInsert>) => {
    await enqueue(db, job(kind, { dedupeKey }));
    await db.update(schema.outbox).set(values).where(eq(schema.outbox.dedupeKey, dedupeKey));
  };
  const old = { status: "done" as const, createdAt: at(-15 * day), completedAt: at(-15 * day) };
  await put("email.send", "email:a", old);
  await put("message.posted", "message.posted:m1", old);
  await put("right_hand.said", "right_hand.said:o:hello", old);
  await put("email.send", "email:b", { ...old, status: "failed" });
  await put("email.send", "email:c", { createdAt: at(-15 * day) });
  await put("email.send", "email:d", { ...old, createdAt: at(-13 * day) });

  expect(await pruneDoneJobs(db)).toEqual({ jobs: 2, keys: 0 });
  expect((await rows()).map((r) => r.dedupeKey).sort()).toEqual([
    "email:b",
    "email:c",
    "email:d",
    "right_hand.said:o:hello",
  ]);
  // A message's job names a message that is never posted again: its key isn't kept.
  expect(await keysKept()).toEqual(["email:a"]);

  await enqueue(db, job("email.send", { dedupeKey: "email:a" }));
  await enqueue(db, job("message.posted", { dedupeKey: "message.posted:m1" }));
  expect((await rows()).map((r) => r.dedupeKey)).not.toContain("email:a");
  expect((await rows()).map((r) => r.dedupeKey)).toContain("message.posted:m1");

  // 90 days after its job was queued, the key goes and the job may come again.
  expect(await pruneDoneJobs(db, { now: at(76 * day) })).toEqual({ jobs: 1, keys: 1 });
  expect(await keysKept()).toEqual(["email:d"]);
  await enqueue(db, job("email.send", { dedupeKey: "email:a" }));
  expect((await rows()).map((r) => r.dedupeKey)).toContain("email:a");
});

test("pruning goes on past the rows it leaves, and keeps the jobs of a run that hasn't ended", async () => {
  const day = 86_400_000;
  const [agent] = await db
    .insert(schema.agents)
    .values({ orgId, name: "Dev", handle: "dev", model: "claude-sonnet-5-5" })
    .returning();
  const run = (status: "waiting_input" | "done") => ({
    orgId,
    agentId: agent?.id ?? "",
    channelId: crypto.randomUUID(),
    threadRootId: crypto.randomUUID(),
    triggerMessageId: crypto.randomUUID(),
    trigger: "mention" as const,
    hop: 1,
    status,
  });
  const [open, ended] = await db
    .insert(schema.agentRuns)
    .values([run("waiting_input"), run("done")])
    .returning();
  const jobs = [
    ["agent_run.execute", `agent_run.execute:${open?.id}:secret:s1`],
    ["right_hand.said", "right_hand.said:o:hello"],
    ["agent_run.execute", `agent_run.execute:${ended?.id}`],
    ["team.hello", "team.hello:o"],
    ["email.send", "email:x"],
  ] as const;
  for (const [i, [kind, dedupeKey]] of jobs.entries()) {
    await enqueue(db, job(kind, { dedupeKey }));
    await db
      .update(schema.outbox)
      .set({ status: "done", createdAt: at(-20 * day + i * 1000) })
      .where(eq(schema.outbox.dedupeKey, dedupeKey));
  }

  expect(await pruneDoneJobs(db, { batch: 1 })).toEqual({ jobs: 2, keys: 0 });
  expect((await rows()).map((r) => r.dedupeKey).sort()).toEqual(
    [`agent_run.execute:${open?.id}:secret:s1`, "right_hand.said:o:hello", "team.hello:o"].sort(),
  );
  expect(await keysKept()).toEqual(["email:x"]);
});

test("drainOutbox follows chains of jobs", async () => {
  await enqueue(db, job("first"));
  const done: string[] = [];
  await drainOutbox(db, {
    first: async (j) => {
      done.push("first");
      await enqueue(db, { orgId: j.orgId, kind: "second", payload: {} });
    },
    second: async () => {
      done.push("second");
    },
  });
  expect(done).toEqual(["first", "second"]);
  const [r] = await db.select().from(schema.outbox).where(eq(schema.outbox.kind, "second"));
  expect(r?.status).toBe("done");
});

/** Statistics of a table that held one job, as an analyze leaves them: the planner expects one row in it ever after. */
const expectOneJob = async () => {
  await db.execute(sql`insert into outbox (id, kind, payload, status) values (gen_random_uuid(), 'x', '{}', 'done')`);
  await db.execute(sql`analyze outbox`);
};

/** The statements that lock jobs, as `work` ran them. */
async function lockingStatements(work: () => Promise<unknown>) {
  const run: { query: string; params: unknown[] }[] = [];
  const log = tracingLogger.logQuery;
  tracingLogger.logQuery = (query = "", params: unknown[] = []) => {
    if (query.includes("skip locked")) run.push({ query, params });
  };
  try {
    await work();
  } finally {
    tracingLogger.logQuery = log;
  }
  return run;
}

test("a claim takes no more than its batch, also when the planner expects a nearly empty table", async () => {
  await expectOneJob();
  await db.execute(sql`insert into outbox (id, kind, payload, next_attempt_at)
    select ('00000000-0000-7000-8000-' || lpad(i::text, 12, '0'))::uuid, 'test.job', '{}',
      now() - (100 - i) * interval '1 second' from generate_series(1, 40) i`);
  for (const batchSize of [1, 3]) expect(await claimJobs(db, { workerId: "w", batchSize })).toHaveLength(batchSize);
  expect((await rows()).filter((r) => r.status === "processing")).toHaveLength(4);
});

test("the prune takes no more than its batch, also when the planner expects a nearly empty table", async () => {
  await expectOneJob();
  await db.execute(sql`insert into outbox (id, kind, payload, status, created_at)
    select ('00000000-0000-7000-8000-' || lpad(i::text, 12, '0'))::uuid, 'email.send', '{}', 'done',
      now() - interval '20 days' + i * interval '1 second' from generate_series(1, 7) i`);
  let pruned: unknown;
  const batches = await lockingStatements(async () => {
    pruned = await pruneDoneJobs(db, { batch: 2 });
  });
  expect(pruned).toEqual({ jobs: 7, keys: 0 });
  // Two, two, two, one, and the one that finds none.
  expect(batches).toHaveLength(5);
});

test("a claim reads what is due in the order of its indexes, which clears finished jobs' entries: never a bitmap", async () => {
  // As a queue fills: in time order, the last few still pending, some of them for later.
  await db.execute(sql`insert into outbox (id, kind, payload, status, next_attempt_at)
    select gen_random_uuid(), 'test.job', '{}', (case when i <= 30000 then 'done' else 'pending' end)::outbox_status,
      now() - (32000 - i) * interval '1 second' from generate_series(1, 33000) i`);
  await db.execute(sql`analyze outbox`);
  const [claim] = await lockingStatements(() => claimJobs(db, { workerId: "w", batchSize: 5, kinds: ["test.job"] }));
  const client = (db as unknown as { $client: { query(q: string, p: unknown[]): Promise<{ rows: object[] }> } })
    .$client;
  const plan = JSON.stringify((await client.query(`explain ${claim?.query}`, claim?.params ?? [])).rows);
  expect(plan).toContain("Index Scan using outbox_due_idx");
  expect(plan).toContain("Index Scan using outbox_leased_idx");
  expect(plan).not.toContain("Bitmap");
});

test("KIND_MAX_CONCURRENCY caps agent_quality.week across workers without delaying other quick or long kinds", async () => {
  const cap = KIND_MAX_CONCURRENCY["agent_quality.week"] ?? 2;
  for (let i = 0; i < 23; i++) await enqueue(db, job("agent_quality.week", { payload: { i } }));
  await enqueue(db, job("message.posted", { payload: { i: 1 } }));
  await enqueue(db, job("agent_run.execute", { payload: { i: 1 } }));

  const first = await claimJobs(db, { workerId: "w1", batchSize: 10 });
  expect(first.filter((j) => j.kind === "agent_quality.week")).toHaveLength(cap);
  expect(first.filter((j) => j.kind === "agent_quality.week").every((j) => j.long)).toBe(true);
  expect(first.filter((j) => j.kind === "message.posted")).toHaveLength(1);
  expect(first.filter((j) => j.kind === "agent_run.execute")).toHaveLength(1);

  // While `cap` agent_quality.week jobs are processing, another worker claims zero of them but still claims other kinds.
  await enqueue(db, job("message.posted", { payload: { i: 2 } }));
  await enqueue(db, job("agent_run.execute", { payload: { i: 2 } }));
  const second = await claimJobs(db, { workerId: "w2", batchSize: 10 });
  expect(second.filter((j) => j.kind === "agent_quality.week")).toHaveLength(0);
  expect(second.map((j) => j.kind).sort()).toEqual(["agent_run.execute", "message.posted"]);

  // Completing one opens exactly one slot for the next agent_quality.week job.
  const firstQuality = first.find((j) => j.kind === "agent_quality.week") as OutboxJob;
  expect(await completeJob(db, firstQuality)).toBe(true);
  const third = await claimJobs(db, { workerId: "w2", batchSize: 10 });
  expect(third.map((j) => j.kind)).toEqual(["agent_quality.week"]);
});
