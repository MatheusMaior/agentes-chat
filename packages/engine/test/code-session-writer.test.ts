import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { userTopic } from "@agenteschat/adapters";
import { and, eq, schema } from "@agenteschat/db";
import {
  afterMissionRunEnded,
  type CodeSessionRow,
  type CodeSessionWriter,
  cancelOrgTasks,
  claimCodeSessionWrite,
  claimQueuedTask,
  codeSessionContext,
  codeSessionQueueToKick,
  codeSessionTurnBlock,
  codeSessionTurnPermissions,
  codeSessionWriter,
  getCodeSession,
  listCodeSessions,
  recordCodeSessionPlan,
  stopRun,
  whoWrites,
} from "../src";
import {
  agentOn,
  claimTask,
  codeSession,
  conversationRoot,
  fakeHub,
  pairedComputer,
  queuedTask,
  sessionNow,
  sessionRun,
  WORKTREE,
} from "./code-session-helpers";
import { type Fixture, setup } from "./fixtures";

/**
 * One writer per code session (ADR 0215 §15): the worktree's files change one turn or task at a time. A run claims the
 * write as it starts, a turn that doesn't hold it only reads, and the session's Claude Code or Codex tasks wait in the
 * computer's line for it.
 */

setDefaultTimeout(30_000);

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

/** Dev on a computer, and its session there, ready. */
async function placed() {
  f = await setup();
  const mac = await pairedComputer(f);
  await agentOn(f, mac);
  const row = await codeSession(f, { machineId: mac });
  return { mac, row };
}

const setRun = (id: string, status: (typeof schema.agentRuns.$inferSelect)["status"]) =>
  f.db.update(schema.agentRuns).set({ status }).where(eq(schema.agentRuns.id, id));

const endTask = (id: string) =>
  f.db.update(schema.machineTasks).set({ status: "done", endedAt: new Date() }).where(eq(schema.machineTasks.id, id));

describe("claiming the write", () => {
  test("a run takes it when nobody holds it, keeps it, and another live run of the session doesn't get it", async () => {
    const { row } = await placed();
    const a = await sessionRun(f, row, row.rootMessageId);
    const b = await sessionRun(f, row, row.rootMessageId);
    expect(await claimCodeSessionWrite(f.db, row, a.id)).toEqual({ writes: true, took: true });
    expect(await claimCodeSessionWrite(f.db, row, a.id)).toEqual({ writes: true, took: false });
    expect(await claimCodeSessionWrite(f.db, row, b.id)).toEqual({ writes: false, took: false });
    const now = await sessionNow(f, row.id);
    expect(now.writerRunId).toBe(a.id);
    // The list's order is the people's activity: a claim never moves it.
    expect(now.updatedAt.getTime()).toBe(row.updatedAt.getTime());
    // Waiting on a person, or queued again, it still holds the write.
    for (const status of ["waiting_approval", "waiting_input", "queued"] as const) {
      await setRun(a.id, status);
      expect((await claimCodeSessionWrite(f.db, row, b.id)).writes).toBe(false);
    }
    // Ended: the write is free, nobody released it.
    await setRun(a.id, "done");
    expect(await claimCodeSessionWrite(f.db, row, b.id)).toEqual({ writes: true, took: true });
    expect((await sessionNow(f, row.id)).writerRunId).toBe(b.id);
  });

  test("a holder that isn't in the session's conversation holds nothing there", async () => {
    const { mac, row } = await placed();
    const other = await codeSession(f, { machineId: mac, title: "Another" });
    const elsewhere = await sessionRun(f, other, other.rootMessageId);
    await f.db.update(schema.codeSessions).set({ writerRunId: elsewhere.id }).where(eq(schema.codeSessions.id, row.id));
    const a = await sessionRun(f, row, row.rootMessageId);
    expect((await claimCodeSessionWrite(f.db, row, a.id)).writes).toBe(true);
  });

  test("two runs claiming at once: exactly one of them writes", async () => {
    const { row } = await placed();
    const a = await sessionRun(f, row, row.rootMessageId);
    const b = await sessionRun(f, row, row.rootMessageId);
    const claims = await Promise.all([claimCodeSessionWrite(f.db, row, a.id), claimCodeSessionWrite(f.db, row, b.id)]);
    expect(claims.filter((c) => c.writes)).toHaveLength(1);
    const winner = claims[0]?.writes ? a.id : b.id;
    expect((await sessionNow(f, row.id)).writerRunId).toBe(winner);
  });

  test("a live write task of the session, waiting in line or running, keeps every run to reading", async () => {
    const { mac, row } = await placed();
    const a = await sessionRun(f, row, row.rootMessageId);
    const other = await codeSession(f, { machineId: mac, title: "Another" });
    // Another session's task, and a task of this one that doesn't change files, hold nothing here.
    await queuedTask(f, other);
    const reads = await queuedTask(f, row, { mode: null });
    expect((await claimCodeSessionWrite(f.db, row, a.id)).writes).toBe(true);
    await f.db.update(schema.codeSessions).set({ writerRunId: null }).where(eq(schema.codeSessions.id, row.id));
    await endTask(reads.id);

    const task = await queuedTask(f, row);
    expect((await claimCodeSessionWrite(f.db, row, a.id)).writes).toBe(false);
    await claimTask(f, task.id);
    expect((await claimCodeSessionWrite(f.db, row, a.id)).writes).toBe(false);
    await endTask(task.id);
    expect((await claimCodeSessionWrite(f.db, row, a.id)).writes).toBe(true);
  });

  test("nothing to claim in a session that isn't ready, is closed, or has no computer", async () => {
    f = await setup();
    const mac = await pairedComputer(f);
    for (const options of [
      { machineId: mac, worktreeState: "preparing" as const },
      { machineId: mac, patch: { archivedAt: new Date() } },
      { machineId: null },
    ]) {
      const row = await codeSession(f, options);
      const run = await sessionRun(f, row, row.rootMessageId);
      expect(await claimCodeSessionWrite(f.db, row, run.id)).toEqual({ writes: false, took: false });
      expect((await sessionNow(f, row.id)).writerRunId).toBeNull();
    }
  });

  test("its people hear the write changed hands only where the page shows who writes: two conversations or more", async () => {
    const { row } = await placed();
    const heard: unknown[] = [];
    f.pubsub.subscribe(userTopic(f.org.id, f.owner.id), (e) => heard.push(e));
    const a = await sessionRun(f, row, row.rootMessageId);
    await claimCodeSessionWrite(f.db, row, a.id, f.pubsub);
    expect(heard).toEqual([]);
    const second = await conversationRoot(f, row, 2);
    const b = await sessionRun(f, row, second);
    await setRun(a.id, "done");
    const two = await sessionNow(f, row.id);
    await claimCodeSessionWrite(f.db, two, b.id, f.pubsub);
    expect(heard).toEqual([{ type: "code_session.updated", sessionId: row.id }]);
    // Claimed again by the same run: it didn't change hands.
    await claimCodeSessionWrite(f.db, two, b.id, f.pubsub);
    expect(heard).toHaveLength(1);
  });
});

describe("a turn that doesn't hold the write", () => {
  test("a computer brain's turn plans unless its run holds the write; outside a session, nothing", async () => {
    const { row } = await placed();
    const a = await sessionRun(f, row, row.rootMessageId);
    const b = await sessionRun(f, row, row.rootMessageId);
    const turn = (runId: string, channelId = row.channelId) =>
      codeSessionTurnPermissions(f.db, { orgId: f.org.id, channelId, runId });
    await claimCodeSessionWrite(f.db, row, a.id);
    expect(await turn(a.id)).toBeNull();
    expect(await turn(b.id)).toBe("plan");
    expect(await turn(a.id, f.general.id)).toBeNull();
  });

  test("who has the worktree, from where the turn stands", () => {
    const conversation = (n: number, waits: "approval" | "input" | null = null): CodeSessionWriter => ({
      kind: "conversation",
      n,
      threadId: `root-${n}`,
      waits,
      runId: "writer",
    });
    const here = { runId: "reader", threadRootId: "root-1" };
    expect(whoWrites(null, here)).toBe("another turn in this session");
    expect(whoWrites(conversation(1), here)).toBe("your turn in this conversation");
    expect(whoWrites(conversation(1), { threadRootId: "root-2" })).toBe(
      "your turn in this session's main conversation",
    );
    expect(whoWrites(conversation(3), here)).toBe("your turn in this session's conversation 3");
    expect(whoWrites(conversation(1, "approval"), here)).toBe(
      "your turn in this conversation, which waits for a person's approval,",
    );
    expect(whoWrites(conversation(2, "input"), here)).toBe(
      "your turn in this session's conversation 2, which is waiting to go on,",
    );
    const task = { kind: "task", n: 1, threadId: "root-1", taskId: "t", title: "Fix the tests" } as const;
    expect(whoWrites({ ...task, queued: false }, here)).toBe('your task "Fix the tests"');
    expect(whoWrites({ ...task, queued: true }, here)).toBe('your task "Fix the tests", waiting to start,');
  });

  test("its turn reads that it only reads, and in a session of several conversations that they share the worktree", async () => {
    const { mac, row } = await placed();
    const a = await sessionRun(f, row, row.rootMessageId);
    const b = await sessionRun(f, row, row.rootMessageId);
    const block = (run: { id: string; threadRootId: string }, agentId = f.agent.id) =>
      codeSessionTurnBlock(f.db, f.org.id, row.channelId, agentId, run);
    await claimCodeSessionWrite(f.db, row, a.id);
    expect(await block(a)).toBeNull();
    const reading = await block(b);
    expect(reading).toStartWith("# Changing files in this session\n");
    expect(reading).toContain("and your turn in this conversation has that turn now, so this turn only reads");
    expect(reading).not.toContain("conversations sharing this worktree");

    const second = await conversationRoot(f, row, 2);
    const c = await sessionRun(f, row, second);
    const shared =
      "This session has 2 conversations sharing this worktree and branch, and changes there go one at a time";
    const both = await block(c);
    expect(both).toContain("your turn in this session's main conversation has that turn now");
    expect(both).toContain(shared);
    // The writer itself reads only that they share it.
    expect(await block(a)).toBe(
      `${shared}: what the others changed is already in the folder, so look at \`git status\` and \`git log\` before you change anything.`,
    );
    await setRun(a.id, "waiting_approval");
    expect(await block(c)).toContain(
      "your turn in this session's main conversation, which waits for a person's approval,",
    );

    // A task holding it instead.
    await setRun(a.id, "done");
    await queuedTask(f, row, { title: "Upgrade the router" });
    expect(await block(c)).toContain('your task "Upgrade the router", waiting to start, has that turn now');

    // An agent called in works in its own folder; a session whose agent left its computer runs nothing there.
    expect(await block(c, crypto.randomUUID())).toBeNull();
    await agentOn(f, null);
    expect(await block(c)).toBe(
      `${shared}: what the others changed is already in the folder, so look at \`git status\` and \`git log\` before you change anything.`,
    );
    await agentOn(f, mac);
    await f.db.update(schema.codeSessions).set({ archivedAt: new Date() }).where(eq(schema.codeSessions.id, row.id));
    expect(await block(c)).toBeNull();
  });
});

describe("the run's place says whether it writes", () => {
  test("a run starting claims; a call during a run, or a task's, only reads who holds it", async () => {
    const { mac, row } = await placed();
    const a = await sessionRun(f, row, row.rootMessageId);
    const b = await sessionRun(f, row, row.rootMessageId);
    const place = { machineId: mac, cwd: WORKTREE };
    const context = (as: Parameters<typeof codeSessionContext>[4]) =>
      codeSessionContext(f.db, f.org.id, row.channelId, f.agent.id, as);
    expect(await context({ claimFor: a.id })).toEqual({ id: row.id, place, writes: true });
    expect(await context({ claimFor: b.id })).toEqual({ id: row.id, place, writes: false });
    expect(await context({ runId: a.id })).toEqual({ id: row.id, place, writes: true });
    expect(await context({ runId: b.id })).toEqual({ id: row.id, place, writes: false });
    // Reading never claims: with the writer gone, b still doesn't write until it claims.
    await setRun(a.id, "done");
    expect((await context({ runId: b.id }))?.writes).toBe(false);
    expect((await sessionNow(f, row.id)).writerRunId).toBe(a.id);
    // No `as`: where it works, nothing about writing.
    expect(await context({})).toEqual({ id: row.id, place });

    const task = await queuedTask(f, row);
    expect((await context({ taskId: task.id }))?.writes).toBe(true);
    expect((await context({ taskId: crypto.randomUUID() }))?.writes).toBe(false);
    // While the task holds it, a run starting only reads.
    expect((await context({ claimFor: b.id }))?.writes).toBe(false);
  });

  test("with no place there is nothing to write: no claim, and no `writes`", async () => {
    f = await setup();
    const mac = await pairedComputer(f);
    await agentOn(f, mac);
    const row = await codeSession(f, { machineId: mac, worktreeState: "preparing" });
    const a = await sessionRun(f, row, row.rootMessageId);
    const preparing = await codeSessionContext(f.db, f.org.id, row.channelId, f.agent.id, { claimFor: a.id });
    expect(preparing?.place).toBeNull();
    expect(preparing).not.toHaveProperty("writes");
    expect((await sessionNow(f, row.id)).writerRunId).toBeNull();
    // An agent called in: its own folder, nothing else.
    expect(await codeSessionContext(f.db, f.org.id, row.channelId, crypto.randomUUID(), { claimFor: a.id })).toEqual({
      place: null,
    });
  });
});

describe("what only the writer keeps, and who the page shows", () => {
  test("the plan pinned on the session is the writer's", async () => {
    const { row } = await placed();
    const a = await sessionRun(f, row, row.rootMessageId);
    const b = await sessionRun(f, row, row.rootMessageId);
    await claimCodeSessionWrite(f.db, row, a.id);
    const items: schema.CodeSessionPlanItem[] = [{ title: "Fix the login", status: "doing" }];
    await recordCodeSessionPlan({ db: f.db }, f.org.id, row.channelId, items, b.id);
    expect((await sessionNow(f, row.id)).plan).toBeNull();
    await recordCodeSessionPlan({ db: f.db }, f.org.id, row.channelId, items, a.id);
    const kept = (await sessionNow(f, row.id)).plan;
    expect(kept?.items).toEqual(items);
    // The same list again changes nothing.
    await recordCodeSessionPlan({ db: f.db }, f.org.id, row.channelId, items, a.id);
    expect((await sessionNow(f, row.id)).plan?.at).toBe(kept?.at as string);
  });

  test("the page shows who writes: a turn, in which conversation and waiting on whom, or a task", async () => {
    const { row } = await placed();
    const view = async () => (await getCodeSession(f.db, f.owner.id, f.org.id, row.id)).writer;
    expect(await view()).toBeNull();
    const second = await conversationRoot(f, row, 2);
    const a = await sessionRun(f, row, second);
    await claimCodeSessionWrite(f.db, row, a.id);
    expect(await view()).toEqual({ kind: "conversation", n: 2, threadId: second, waits: null, runId: a.id });
    await setRun(a.id, "waiting_input");
    expect(await view()).toMatchObject({ kind: "conversation", waits: "input" });
    await f.db
      .update(schema.agentRuns)
      .set({ transcript: { waitingForBrain: { code: "agents_paused" } } })
      .where(eq(schema.agentRuns.id, a.id));
    expect(await view()).toMatchObject({ kind: "conversation", waits: null });
    await setRun(a.id, "done");
    expect(await view()).toBeNull();
    // Tasks: one taken from the line before those waiting, then the oldest.
    const first = await queuedTask(f, row, { title: "First" });
    const taken = await queuedTask(f, row, { title: "Taken", threadRootId: second });
    expect(await view()).toMatchObject({ kind: "task", taskId: first.id, n: 1, queued: true });
    await claimTask(f, taken.id);
    expect(await view()).toEqual({
      kind: "task",
      n: 2,
      threadId: second,
      taskId: taken.id,
      title: "Taken",
      queued: false,
    });
    expect(await codeSessionWriter(f.db, await sessionNow(f, row.id))).toEqual((await view()) ?? null);
    // Only on the session's own page.
    expect((await listCodeSessions(f.db, f.owner.id, f.org.id))[0]).not.toHaveProperty("writer");
  });
});

describe("the line of the session's computer", () => {
  /** The writer run `a`, and a session write task waiting behind it. */
  async function waitingBehind(status: "running" | "queued" = "running") {
    const { mac, row } = await placed();
    const a = await sessionRun(f, row, row.rootMessageId, status);
    await claimCodeSessionWrite(f.db, row, a.id);
    const task = await queuedTask(f, row);
    return { mac, row, a, task };
  }

  const taskNow = async (id: string) =>
    (await f.db.select().from(schema.machineTasks).where(eq(schema.machineTasks.id, id)))[0];

  test("the computer to walk once the writer stops: only for its writer, and only with a write task waiting", async () => {
    const { mac, row, a, task } = await waitingBehind();
    const b = await sessionRun(f, row, row.rootMessageId);
    const kick = (runId: string) =>
      codeSessionQueueToKick(f.db, { id: runId, orgId: f.org.id, channelId: row.channelId });
    expect(await kick(a.id)).toBe(mac);
    expect(await kick(b.id)).toBeNull();
    await claimTask(f, task.id);
    expect(await kick(a.id)).toBeNull();
  });

  test("a writer stopped before it ran lets the waiting task go: a walk of the line is queued", async () => {
    const { mac, a } = await waitingBehind("queued");
    await stopRun({ db: f.db, pubsub: f.pubsub }, f.org.id, a, "code", { type: "person", id: f.owner.id });
    const jobs = await f.db
      .select()
      .from(schema.outbox)
      .where(and(eq(schema.outbox.orgId, f.org.id), eq(schema.outbox.kind, "machine.queue_retry")));
    expect(jobs.map((j) => [j.dedupeKey, j.payload])).toEqual([
      [`machine.queue_retry:${mac}:run:${a.id}`, { machineId: mac }],
    ]);
  });

  test("a session's write task waits while the writer holds, another write task holds, or the session can't work", async () => {
    const { mac, row, a, task } = await waitingBehind();
    expect(await claimQueuedTask(f.db, mac)).toBeNull();
    // A task that only reads isn't held by the session's write.
    const reads = await queuedTask(f, row, { mode: null });
    expect((await claimQueuedTask(f.db, mac))?.row.id).toBe(reads.id);
    await setRun(a.id, "done");
    const claimed = await claimQueuedTask(f.db, mac);
    expect(claimed?.row.id).toBe(task.id);
    expect(claimed?.start).toMatchObject({ cwd: WORKTREE, mode: "write" });
    // One write task at a time: the next waits while the taken one is live.
    const next = await queuedTask(f, row, { title: "Next" });
    expect(await claimQueuedTask(f.db, mac)).toBeNull();
    await endTask(task.id);
    const set = (patch: Partial<CodeSessionRow>) =>
      f.db.update(schema.codeSessions).set(patch).where(eq(schema.codeSessions.id, row.id));
    await set({ worktreeState: "preparing" });
    expect(await claimQueuedTask(f.db, mac)).toBeNull();
    await set({ worktreeState: "ready", archivedAt: new Date() });
    expect(await claimQueuedTask(f.db, mac)).toBeNull();
    await set({ archivedAt: null });
    expect((await claimQueuedTask(f.db, mac))?.row.id).toBe(next.id);
  });

  test("a writer's run that ended starts the task waiting behind it; one waiting on a person still holds", async () => {
    const { row, a, task } = await waitingBehind();
    const { hub, calls } = fakeHub(f, {
      answer: (req) =>
        req.op === "task.start"
          ? { taskId: req.taskId, pid: 42, startedAt: new Date().toISOString(), cwd: WORKTREE, command: "make fix" }
          : {},
    });
    const deps = { db: f.db, pubsub: f.pubsub, hub };
    await setRun(a.id, "waiting_approval");
    expect(await afterMissionRunEnded(deps, a.id)).toBe(0);
    await setRun(a.id, "running");
    expect(await afterMissionRunEnded(deps, a.id)).toBe(0);
    expect(calls).toEqual([]);
    expect((await taskNow(task.id))?.status).toBe("queued");

    await setRun(a.id, "done");
    expect(await afterMissionRunEnded(deps, a.id)).toBe(1);
    expect(calls.map((c) => c.req)).toEqual([expect.objectContaining({ op: "task.start", taskId: task.id })]);
    expect((await taskNow(task.id))?.status).toBe("running");
    // A run that never held the write walks nothing.
    const b = await sessionRun(f, row, row.rootMessageId, "done");
    expect(await afterMissionRunEnded(deps, b.id)).toBe(0);
  });

  test("closing a session's conversation cancels its tasks alone", async () => {
    const { mac, row } = await placed();
    const other = await codeSession(f, { machineId: mac, title: "Another" });
    const mine = await queuedTask(f, row);
    const theirs = await queuedTask(f, other);
    expect(await cancelOrgTasks({ db: f.db, pubsub: f.pubsub }, f.org.id, f.owner.id, undefined, row.channelId)).toBe(
      1,
    );
    expect((await taskNow(mine.id))?.status).toBe("canceled");
    expect((await taskNow(theirs.id))?.status).toBe("queued");
  });
});
