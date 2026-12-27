import { afterAll, beforeAll, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import {
  addRunStep,
  createOrganization,
  insertMessage,
  liveProcesses,
  recordProcessVitals,
  runClaimWaits,
} from "../src";
import { type Fixture, setup } from "./fixtures";

let f: Fixture;
beforeAll(async () => {
  f = await setup();
});
afterAll(async () => {
  await f.close();
});

const now = new Date("2026-03-01T12:00:00Z");
const ago = (ms: number) => new Date(now.getTime() - ms);

async function run(createdAt: Date, startedAt: Date | null, background = false) {
  const trigger = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "person", userId: f.owner.id },
    body: "hi",
  });
  const [row] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: f.general.id,
      threadRootId: trigger.id,
      triggerMessageId: trigger.id,
      trigger: "mention",
      hop: 1,
      status: startedAt ? "done" : "queued",
      background,
      createdAt,
      startedAt,
    })
    .returning();
  return row as typeof schema.agentRuns.$inferSelect;
}

test("run claims count each claimed run's wait and each waiting run's wait so far; older ones are left out", async () => {
  expect(await runClaimWaits(f.db, now)).toMatchObject({ runs: 0, queued: 0, p95Ms: null, oldestQueuedMs: null });
  // Claimed in the window: waited 1 s and 3 s.
  await run(ago(61_000), ago(60_000));
  await run(ago(63_000), ago(60_000));
  // Still waiting, for 10 minutes now: a stall shows before anything is claimed.
  await run(ago(600_000), null);
  await run(ago(20_000), null);
  // Claimed before the window, and a run left waiting since yesterday: neither is today's load.
  await run(ago(3_600_000), ago(3_000_000));
  await run(ago(86_400_000), null);
  // A routine's background run waits behind people's by design: not a stall.
  await run(ago(1_800_000), null, true);
  const claims = await runClaimWaits(f.db, now);
  expect(claims).toMatchObject({
    windowSeconds: 300,
    runs: 4,
    queued: 2,
    queuedLate: 1,
    p50Ms: 11_500,
    oldestQueuedMs: 600_000,
  });
  expect(claims.p95Ms).toBeGreaterThan(500_000);
});

test("a run that waited in its computer's line for room is no wait for a worker; one left unclaimed is", async () => {
  await f.db.delete(schema.agentRuns);
  // Claimed at once, then 2 minutes in a busy computer's line: its start moved to when it left the line.
  const lined = await run(ago(150_000), ago(30_000));
  await addRunStep(f.db, lined, "context", {
    reason: "brain_unavailable",
    code: "busy",
    message: "busy",
    room: "memory",
  });
  // The same wait as older runs kept it.
  const older = await run(ago(150_000), ago(30_000));
  await addRunStep(f.db, older, "error", { reason: "brain_unavailable", code: "busy", message: "busy" });
  // Unclaimed for 2 minutes.
  await run(ago(150_000), ago(30_000));
  expect(await runClaimWaits(f.db, now)).toMatchObject({ runs: 1, p95Ms: 120_000 });
});

test("a run its own workspace's burst holds back is told apart; a stall of the workers still counts it", async () => {
  await f.db.delete(schema.agentRuns);
  const { organization, general } = await createOrganization(f.db, f.owner.id, { name: "Other" });
  const [helper] = await f.db
    .insert(schema.agents)
    .values({ ...f.agent, id: crypto.randomUUID(), orgId: organization.id, credentialId: null })
    .returning();
  const elsewhere = async (createdAt: Date, startedAt: Date | null) => {
    const trigger = await insertMessage(f.db, {
      orgId: organization.id,
      channelId: general.id,
      author: { type: "person", userId: f.owner.id },
      body: "hi",
    });
    await f.db.insert(schema.agentRuns).values({
      orgId: organization.id,
      agentId: helper?.id as string,
      channelId: general.id,
      threadRootId: trigger.id,
      triggerMessageId: trigger.id,
      trigger: "mention",
      hop: 1,
      status: startedAt ? "done" : "queued",
      createdAt,
      startedAt,
      finishedAt: startedAt ? now : null,
    });
  };
  // One workspace's burst: a run at work, one claimed after 3 minutes and one waiting for 4.
  const working = await run(ago(600_000), ago(599_000));
  await f.db.update(schema.agentRuns).set({ status: "running" }).where(eq(schema.agentRuns.id, working.id));
  await run(ago(210_000), ago(30_000));
  await run(ago(240_000), null);
  // Nothing says the workers have room: both waits count.
  expect(await runClaimWaits(f.db, now)).toMatchObject({ runs: 2, queued: 1, held: { runs: 0, queued: 0 } });

  // Another workspace's later run waited as long: slow workers, both still count.
  await elsewhere(ago(200_000), ago(60_000));
  expect(await runClaimWaits(f.db, now)).toMatchObject({ runs: 3, queued: 1, held: { runs: 0 } });

  // One claimed at once: the workers had room, and the burst waits on itself.
  await elsewhere(ago(61_000), ago(60_000));
  expect(await runClaimWaits(f.db, now)).toMatchObject({
    runs: 2,
    queued: 0,
    p95Ms: expect.any(Number),
    oldestQueuedMs: null,
    held: { runs: 2, queued: 1, oldestQueuedMs: 240_000 },
  });

  // Nothing claimed since, for longer than the window: the held run counts again, as a stall.
  const later = new Date(now.getTime() + 5 * 60_000);
  expect(await runClaimWaits(f.db, later)).toMatchObject({ queued: 1, oldestQueuedMs: 540_000, held: { runs: 0 } });

  // A workspace with nothing at work isn't holding its own run back: something else is.
  await f.db
    .update(schema.agentRuns)
    .set({ status: "done", finishedAt: ago(500_000) })
    .where(eq(schema.agentRuns.id, working.id));
  await f.db.delete(schema.agentRuns).where(eq(schema.agentRuns.startedAt, ago(30_000)));
  expect(await runClaimWaits(f.db, now)).toMatchObject({ queued: 1, oldestQueuedMs: 240_000, held: { runs: 0 } });
});

test("each process keeps one row, updated in place; a process silent a day is pruned, one silent minutes isn't listed", async () => {
  const vitals = (id: string, seenAt: Date, rssBytes: number) => ({
    id,
    role: "all",
    version: "test",
    startedAt: ago(3_600_000),
    seenAt,
    rssBytes,
    heapUsedBytes: 1,
    heapTotalBytes: 2,
  });
  const [a, b, c] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
  await recordProcessVitals(f.db, vitals(a, ago(2 * 86_400_000), 1), ago(2 * 86_400_000));
  await recordProcessVitals(f.db, vitals(b, ago(10 * 60_000), 1), now);
  await recordProcessVitals(f.db, vitals(c, ago(60_000), 1), now);
  await recordProcessVitals(f.db, vitals(c, now, 5_000_000_000), now);
  const rows = await f.db.select({ id: schema.serverProcesses.id }).from(schema.serverProcesses);
  expect(rows.map((r) => r.id).sort()).toEqual([b, c].sort());
  const live = await liveProcesses(f.db, now);
  expect(live.map((p) => [p.id, p.rssBytes])).toEqual([[c, 5_000_000_000]]);
});
