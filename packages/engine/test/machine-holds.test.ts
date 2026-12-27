import { afterEach, expect, test } from "bun:test";
import { CODEX_WINDOWS_PROTOCOL, orgTopic } from "@agenteschat/adapters";
import { and, eq, isNotNull, isNull, schema, sql } from "@agenteschat/db";
import {
  addChannelMember,
  agentHoldsFor,
  createAgentRuns,
  endHold,
  HOLDS_RESTARTED_JOB,
  insertMessage,
  KEEP_RUNNING_GUIDANCE,
  listDms,
  listMessages,
  MAX_HOLDS_PER_AGENT,
  type MachineHub,
  type OutboxJob,
  openPersonAgentDm,
  reconcileHolds,
  replyPolicyFor,
  stopAgentHold,
  type ToolContext,
  takeHold,
  updateSandboxSettings,
  wakeForRestartedHolds,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";
import { connectedComputer, type FakeRunnerOptions, fakeRunner } from "./machine-fixtures";

/**
 * `keep_running` (ADR 0176): an agent keeps a program, its browser or a time running on its computer; people see
 * each hold on it and may stop it; the computer says when one ends, and what it holds when it says hello again.
 */

let f: Fixture;
afterEach(async () => {
  await f?.machineHub?.stop();
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

async function holdsSetup(options: FakeRunnerOptions = {}) {
  f = await setup({ machines: true });
  const { paired, runner } = await connectedComputer(f, { hello: SYSTEM, ...options });
  const run = async (channelId = f.general.id): Promise<ToolContext> => {
    const message = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId,
      author: { type: "person", userId: f.owner.id },
      body: "deixa o bot rodando",
    });
    const [row] = await f.db.transaction((tx) => createAgentRuns(tx, message, [f.agent.id], "mention"));
    if (!row) throw new Error("no run");
    return {
      db: f.db,
      orgId: f.org.id,
      agentId: f.agent.id,
      runId: row.id,
      channelId,
      threadRootId: row.threadRootId,
      triggerMessageId: row.triggerMessageId,
    };
  };
  const ctx = await run();
  const keep = async (input: Record<string, unknown>, by = ctx) => {
    const r = await f.tools?.invoke(by, { toolUseId: `tu_${crypto.randomUUID()}`, name: "keep_running", input });
    if (r?.type !== "result") throw new Error(`not a result: ${JSON.stringify(r)}`);
    return r.output;
  };
  const asked = (op: string) =>
    runner.sent.filter((s) => s.type === "request" && s.op === op) as unknown as Record<string, unknown>[];
  const holds = () =>
    f.db.select().from(schema.machineHolds).where(eq(schema.machineHolds.machineId, paired.machineId));
  return { paired, runner, ctx, run, keep, asked, holds };
}

/** A system-mode computer's hello (believed from its first one, stored with what it found). */
const SYSTEM = { mode: "system", executors: {} };
const BOT = { what: "Telegram bot for the support group", why: "answers customers within a minute" };
const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

test("a program's hold: the computer takes it for the agent, and people see it with Stop", async () => {
  const t = await holdsSetup();
  const out = await t.keep({ ...BOT, pid: 4242 });
  expect(out.isError).toBeFalsy();
  const [row] = await t.holds();
  expect(out.content).toBe(
    `Holding "${BOT.what}" (hold ${row?.id}) until it stops. People see it on your computer and can stop it.`,
  );
  const [start] = t.asked("keep.start");
  expect(start).toMatchObject({ op: "keep.start", holdId: row?.id, pid: 4242, agent: { id: f.agent.id } });
  // The words people read stay here: the computer gets only what binds the hold.
  expect(JSON.stringify(start)).not.toContain("Telegram");
  const seen = await agentHoldsFor({ db: f.db }, f.owner.id, f.org.id, f.agent.id);
  expect(seen).toEqual({
    holds: [
      {
        id: row?.id as string,
        agentId: f.agent.id,
        machineId: t.paired.machineId,
        what: BOT.what,
        why: BOT.why,
        kind: "program",
        since: row?.createdAt.toISOString() as string,
        until: null,
      },
    ],
    canStop: true,
  });
});

test("the same program again changes its hold; the agent's holds are capped; time alone needs an end within 7 days", async () => {
  const t = await holdsSetup();
  await t.keep({ ...BOT, pid: 4242 });
  const changed = await t.keep({ what: "Telegram bot", why: BOT.why, pid: 4242, until: inDays(2) });
  expect(changed.content).toStartWith('Changed "Telegram bot"');
  expect(await t.holds()).toHaveLength(1);
  expect(new Set(t.asked("keep.start").map((r) => r.holdId)).size).toBe(1);

  expect((await t.keep({ ...BOT })).isError).toBe(true);
  expect((await t.keep({ ...BOT, until: inDays(8) })).content).toContain("At most 7 days");
  expect((await t.keep({ ...BOT, until: "yesterday" })).isError).toBe(true);
  expect((await t.keep({ ...BOT, pid: 7, browser: true })).isError).toBe(true);
  for (let i = 1; i < MAX_HOLDS_PER_AGENT; i++) await t.keep({ ...BOT, pid: 5000 + i });
  const full = await t.keep({ ...BOT, until: inDays(1) });
  expect(full.isError).toBe(true);
  expect(full.content).toContain(`${MAX_HOLDS_PER_AGENT} things`);
});

test("a time's hold is kept longer by its id, its words kept; a browser's hold needs an end", async () => {
  const t = await holdsSetup();
  await t.keep({ what: "Weekend campaign", why: "posts on schedule", until: inDays(1) });
  const [row] = await t.holds();
  const later = inDays(6);
  const longer = await t.keep({ hold: row?.id, until: later });
  expect(longer.content).toStartWith('Changed "Weekend campaign"');
  const rows = await t.holds();
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ id: row?.id, what: "Weekend campaign", why: "posts on schedule", endedAt: null });
  expect(rows[0]?.until?.toISOString()).toBe(later);
  expect(t.asked("keep.start").at(-1)).toMatchObject({ holdId: row?.id, until: later });
  expect(t.asked("keep.start").at(-1)).not.toHaveProperty("pid");

  expect((await t.keep({ hold: "0193f6b4-9999-7000-8000-000000000009", until: later })).isError).toBe(true);
  const starts = t.asked("keep.start").length;
  // A Chrome held with no end would never restart on a newer version.
  const open = await t.keep({ ...BOT, browser: true });
  expect(open).toMatchObject({ isError: true });
  expect(open.content).toContain("`until`");
  expect(t.asked("keep.start")).toHaveLength(starts);
});

test("a change the computer holds undoes an end heard meanwhile (its old lock's)", async () => {
  const t = await holdsSetup();
  await t.keep({ ...BOT, pid: 4242 });
  const [row] = await t.holds();
  if (!row) throw new Error("no hold");
  const out = await takeHold(
    {
      db: f.db,
      // The computer's `keep.ended` for the old lock lands before its answer to the change.
      call: async () => {
        await endHold({ db: f.db }, row, "exited");
        return { held: true } as never;
      },
    },
    {
      orgId: f.org.id,
      agent: { id: f.agent.id, handle: "agent" },
      machineId: t.paired.machineId,
      ...BOT,
      pid: 4242,
      until: new Date(inDays(1)),
    },
  );
  expect("row" in out && out.row).toMatchObject({ id: row.id, endedAt: null, endReason: null });
});

test("a person's Stop while the computer is away stops the program once it is back", async () => {
  const t = await holdsSetup();
  await t.keep({ ...BOT, pid: 4242 });
  await t.keep({ what: "Weekend campaign", why: "posts on schedule", until: inDays(1) });
  const all = await t.holds();
  const program = all.find((h) => h.pid !== null);
  const time = all.find((h) => h.pid === null);
  if (!program || !time) throw new Error("no holds");
  await t.runner.disconnect();
  const deps = { db: f.db, pubsub: f.pubsub, hub: f.machineHub as MachineHub };
  await stopAgentHold(deps, f.owner.id, f.org.id, f.agent.id, program.id);
  // Ended otherwise meanwhile (the agent's own end leaves its program running): only let go of.
  await endHold({ db: f.db }, time, "ended_by_agent");
  const again = fakeRunner(f.machineHub as MachineHub);
  await again.hello(t.paired.token, { ...SYSTEM, holds: { live: [program.id, time.id], ended: [] } });
  const ends = async () => {
    for (let i = 0; i < 100; i++) {
      const sent = again.sent.filter((s) => s.type === "request" && s.op === "keep.end");
      if (sent.length === 2) return sent;
      await Bun.sleep(10);
    }
    throw new Error("never told");
  };
  const sent = await ends();
  expect(sent.find((s) => (s as { holdId?: string }).holdId === program.id)).toMatchObject({ stop: true });
  expect(sent.find((s) => (s as { holdId?: string }).holdId === time.id)).not.toHaveProperty("stop");
});

test("the computer's refusal is the agent's answer, and nothing is shown to people", async () => {
  const t = await holdsSetup({
    keep: () => ({ fail: { code: "not_allowed", message: "Process 1 isn't one of your programs" } }),
  });
  const out = await t.keep({ ...BOT, pid: 1234 });
  expect(out).toMatchObject({ isError: true, content: "Not held: Process 1 isn't one of your programs." });
  expect(await t.holds()).toHaveLength(0);
});

test("the agent ends its hold; its next turns see it gone, with no arguments it lists what it keeps", async () => {
  const t = await holdsSetup();
  await t.keep({ ...BOT, browser: true, until: inDays(2) });
  await t.keep({ what: "Weekend campaign", why: "posts on schedule", until: inDays(3) });
  const listed = await t.keep({});
  expect(listed.content).toContain("Your holds now:");
  expect(listed.content).toContain(`"${BOT.what}": your browser`);
  const [browser] = (await t.holds()).filter((h) => h.browser);
  const ended = await t.keep({ end: browser?.id });
  expect(ended.content).toBe(`Ended hold ${browser?.id} ("${BOT.what}").`);
  expect(t.asked("keep.end").at(-1)).toMatchObject({ holdId: browser?.id });
  expect(t.asked("keep.end").at(-1)).not.toHaveProperty("stop");
  const [row] = (await t.holds()).filter((h) => h.id === browser?.id);
  expect(row?.endReason).toBe("ended_by_agent");
  expect((await t.keep({})).content).toContain("Ended lately:");
});

test("where every command asks a person first, taking a hold asks; listing and ending one need no why", async () => {
  const t = await holdsSetup();
  await t.keep({ ...BOT, pid: 4242 });
  const [row] = await t.holds();
  await updateSandboxSettings(f.db, f.owner.id, f.org.id, { requireApproval: true });
  const why = "answers the support group's customers within a minute, day and night";
  const asked = await f.tools?.invoke(t.ctx, {
    toolUseId: "tu_take",
    name: "keep_running",
    input: { what: "Weekend campaign", why, until: inDays(1) },
  });
  expect(asked?.type).toBe("approval");
  expect((await t.keep({})).content).toContain("Your holds now:");
  expect((await t.keep({ end: row?.id })).content).toBe(
    `Ended hold ${row?.id} ("${BOT.what}"). Its program runs on until you stop it.`,
  );
});

test("a person's Stop ends the program too; only who may use the computer, and admins, may", async () => {
  const t = await holdsSetup();
  await t.keep({ ...BOT, pid: 4242 });
  const [row] = await t.holds();
  const member = await addMember(f.db, f.org.id, "member", "bruno");
  expect((await agentHoldsFor({ db: f.db }, f.owner.id, f.org.id, f.agent.id)).canStop).toBe(true);
  const deps = { db: f.db, pubsub: f.pubsub, hub: f.machineHub as MachineHub };
  await expect(stopAgentHold(deps, member.id, f.org.id, f.agent.id, row?.id as string)).rejects.toThrow();
  await stopAgentHold(deps, f.owner.id, f.org.id, f.agent.id, row?.id as string);
  expect(t.asked("keep.end").at(-1)).toMatchObject({ holdId: row?.id, stop: true });
  const [after] = await t.holds();
  expect(after).toMatchObject({ endReason: "stopped_by_person", endedByUserId: f.owner.id });
  expect((await agentHoldsFor({ db: f.db }, f.owner.id, f.org.id, f.agent.id)).holds).toEqual([]);
});

test("a time's hold that ran out with no word from the computer ends at its time, audited, the apps told", async () => {
  const t = await holdsSetup();
  await t.keep({ what: "Weekend campaign", why: "posts on schedule", until: inDays(1) });
  const [row] = await t.holds();
  if (!row) throw new Error("no hold");
  const past = new Date(Date.now() - 60_000);
  await f.db.update(schema.machineHolds).set({ until: past }).where(eq(schema.machineHolds.id, row.id));
  const heard: unknown[] = [];
  f.pubsub.subscribe(orgTopic(f.org.id), (e) => {
    const event = (e as { event?: { type?: string } }).event;
    if (e.type === "org.broadcast" && event?.type === "machine.holds") heard.push(event);
  });
  const seen = await agentHoldsFor({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.agent.id);
  expect(seen.holds).toEqual([]);
  expect((await t.holds())[0]).toMatchObject({ endReason: "expired", endedAt: past });
  const audit = await f.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "machine.hold_ended"));
  expect(audit).toEqual([
    expect.objectContaining({
      actorType: "system",
      details: expect.objectContaining({ holdId: row.id, reason: "expired" }),
    }),
  ]);
  expect(heard).toEqual([{ type: "machine.holds", machineId: t.paired.machineId, agentId: f.agent.id }]);
});

test("the computer says one ended by itself, and on hello what it holds: a time's hold is taken again", async () => {
  const t = await holdsSetup();
  await t.keep({ ...BOT, pid: 4242 });
  await t.keep({ what: "Bot with no program", why: "kept a while", until: inDays(1) });
  await t.keep({ what: "The dashboard", why: "people watch it", browser: true, until: inDays(2) });
  const all = await t.holds();
  const program = all.find((h) => h.pid !== null);
  const time = all.find((h) => h.pid === null && !h.browser);
  const browser = all.find((h) => h.browser);
  await t.runner.frame({ type: "keep.ended", holdId: program?.id, reason: "exited" });
  expect((await t.holds()).find((h) => h.id === program?.id)?.endReason).toBe("exited");

  // The computer restarted: it holds nothing now, and holds one the server ended while it was away.
  const stale = "0193f6b4-9999-7000-8000-000000000009";
  const again = fakeRunner(f.machineHub as MachineHub);
  const startsBefore = t.asked("keep.start").length;
  await again.hello(t.paired.token, { ...SYSTEM, holds: { live: [stale], ended: [] } });
  // Ending what it shouldn't hold is the last thing it is asked.
  for (let i = 0; !again.sent.some((s) => s.type === "request" && s.op === "keep.end"); i++) {
    if (i === 500) throw new Error("never reconciled");
    await Bun.sleep(10);
  }
  const rows = await t.holds();
  expect(rows.find((h) => h.id === browser?.id)?.endReason).toBe("restarted");
  expect(rows.find((h) => h.id === time?.id)?.endedAt).toBeNull();
  const retaken = again.sent.filter((s) => s.type === "request" && s.op === "keep.start");
  expect(retaken).toEqual([expect.objectContaining({ holdId: time?.id, until: time?.until?.toISOString() })]);
  expect(again.sent.filter((s) => s.type === "request" && s.op === "keep.end")).toEqual([
    expect.objectContaining({ holdId: stale }),
  ]);
  expect(t.asked("keep.start").length).toBe(startsBefore);
});

/** The computer comes back from a restart holding nothing; the wakes it queued, once every live hold was settled. */
async function restart(t: Awaited<ReturnType<typeof holdsSetup>>) {
  await t.runner.disconnect();
  const again = fakeRunner(f.machineHub as MachineHub);
  await again.hello(t.paired.token, { ...SYSTEM, holds: { live: [], ended: [] } });
  for (let i = 0; i < 100; i++) {
    const open = (await t.holds()).filter((h) => !h.endedAt && (h.pid !== null || h.browser));
    if (open.length === 0) break;
    await Bun.sleep(10);
  }
  await Bun.sleep(20);
  t.runner = again;
  return wakeJobs();
}
const wakeJobs = () =>
  f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, HOLDS_RESTARTED_JOB)).orderBy(schema.outbox.id);
const runJob = (job: OutboxJob | undefined) =>
  f.handlers[HOLDS_RESTARTED_JOB]?.(job as OutboxJob, { finalAttempt: false });
const notices = async () =>
  (await f.db.select().from(schema.messages).where(eq(schema.messages.authorAgentId, f.agent.id))).filter(
    (m) => (m.meta.notice as { kind?: string } | undefined)?.kind === "wait_result",
  );
const wokenBy = (messageId: string) =>
  f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, messageId));
const endRuns = () => f.db.update(schema.agentRuns).set({ status: "done" });

test("a restart wakes the agent once to start its programs again, where it kept them, unseen by people", async () => {
  const t = await holdsSetup();
  const command = "cd ~/bot && nohup ./run.sh &";
  await t.keep({ ...BOT, pid: 4242, restart: command });
  await t.keep({ what: "The dashboard", why: "people watch it", browser: true, until: inDays(2) });
  await t.keep({ what: "Weekend campaign", why: "posts on schedule", until: inDays(1) });
  await endRuns();
  const before = Date.now();
  const jobs = await restart(t);
  expect(jobs).toHaveLength(1);
  const due = jobs[0]?.nextAttemptAt.getTime() ?? 0;
  expect(due).toBeGreaterThanOrEqual(before - 1000);
  expect(due).toBeLessThanOrEqual(Date.now() + 120_000);

  await runJob(jobs[0]);
  // A job may run twice.
  await runJob(jobs[0]);
  const [notice, ...more] = await notices();
  expect(more).toEqual([]);
  expect(notice?.channelId).toBe(f.general.id);
  if (!notice) throw new Error("not told");
  const { text, refs } = notice.meta.notice as { text: string; refs: Record<string, string> };
  expect(refs.runId).toBe(t.ctx.runId);
  expect(text).toContain(`"${BOT.what}" (${BOT.why})`);
  // The message is served to whoever reads the conversation: the command is the agent's alone.
  const served = JSON.stringify(await listMessages(f.db, f.owner.id, f.org.id, f.general.id, { includeReplies: true }));
  expect(served).toContain(notice.id);
  expect(served).not.toContain("run.sh");
  expect((await t.keep({})).content).toContain(`start it again with: ${command}`);
  expect(text).toContain('"The dashboard"');
  // A time's hold was taken again: nothing to start.
  expect(text).not.toContain("Weekend campaign");
  const [run, ...others] = await wokenBy(notice.id);
  expect(others).toEqual([]);
  // No deeper than the run that kept them, and nobody waits on it (hop 1 would say a person does).
  expect(run).toMatchObject({ agentId: f.agent.id, channelId: f.general.id, status: "queued", hop: 2 });
  if (!run) throw new Error("not woken");
  expect(replyPolicyFor(run, notice).mayPass).toBe(true);
});

test("the notice names only what was kept in its own conversation, and counts the rest", async () => {
  const t = await holdsSetup();
  const bia = await addMember(f.db, f.org.id, "member", "Bia");
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: bia.id });
  const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, f.agent.id);
  await t.keep({ what: "Payroll sync", why: "pays the team on Friday", pid: 41 }, await t.run(dm.id));
  // The same channel, in another thread.
  await t.keep({ what: "Nightly crawl", why: "reads the shops", pid: 42 }, await t.run());
  await t.keep({ ...BOT, pid: 43 });
  await endRuns();
  await runJob((await restart(t))[0]);
  const [notice] = await notices();
  expect(notice?.channelId).toBe(f.general.id);
  const served = JSON.stringify(await listMessages(f.db, bia.id, f.org.id, f.general.id, { includeReplies: true }));
  expect(served).toContain(BOT.what);
  expect(served).toContain("and 2 more you kept in other conversations");
  for (const word of ["Payroll sync", "pays the team", "Nightly crawl"]) expect(served).not.toContain(word);
  // The agent reads of them all.
  for (const word of [BOT.what, "Payroll sync", "Nightly crawl"]) expect((await t.keep({})).content).toContain(word);
});

test("a computer gone again before the wake: it waits for it, and wakes the agent once it is back", async () => {
  const t = await holdsSetup();
  await t.keep({ ...BOT, pid: 4242 });
  await endRuns();
  const [job] = await restart(t);
  await t.runner.disconnect();
  await runJob(job);
  expect(await notices()).toEqual([]);
  const [, later] = await wakeJobs();
  expect(later?.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 50_000);
  // Its hello finds nothing live to end: the job that waits is what wakes the agent.
  const again = fakeRunner(f.machineHub as MachineHub);
  await again.hello(t.paired.token, { ...SYSTEM, holds: { live: [], ended: [] } });
  expect(await wakeJobs()).toHaveLength(2);
  await runJob(later);
  expect(await notices()).toHaveLength(1);

  // Never back: after a week it is looked for no more.
  await again.disconnect();
  await f.db
    .update(schema.machineHolds)
    .set({ endedAt: new Date(Date.now() - 8 * 24 * 3600_000) })
    .where(isNotNull(schema.machineHolds.endedAt));
  await runJob(later);
  expect(await wakeJobs()).toHaveLength(2);
});

test("a hold taken after the hello came isn't in it, and lives", async () => {
  const t = await holdsSetup();
  await t.keep({ ...BOT, pid: 4242 });
  const heardAt = new Date();
  await Bun.sleep(5);
  await t.keep({ what: "Tunnel", why: "calls come in", pid: 4243 });
  await reconcileHolds({ db: f.db, call: null }, t.paired.machineId, { live: [], ended: [] }, heardAt);
  expect((await t.holds()).filter((h) => !h.endedAt).map((h) => h.what)).toEqual(["Tunnel"]);
});

test("a program that stops by itself, a time's hold or a runner that only reconnects wakes nobody", async () => {
  const t = await holdsSetup();
  await t.keep({ ...BOT, pid: 4242 });
  await t.keep({ what: "Weekend campaign", why: "posts on schedule", until: inDays(1) });
  const program = (await t.holds()).find((h) => h.pid !== null);
  await t.runner.frame({ type: "keep.ended", holdId: program?.id, reason: "exited" });
  expect(await restart(t)).toEqual([]);

  await t.keep({ ...BOT, pid: 4243 });
  const live = (await t.holds()).filter((h) => !h.endedAt).map((h) => h.id);
  const again = fakeRunner(f.machineHub as MachineHub);
  await again.hello(t.paired.token, { ...SYSTEM, holds: { live, ended: [] } });
  await Bun.sleep(50);
  expect(await wakeJobs()).toEqual([]);
  expect((await t.holds()).filter((h) => !h.endedAt)).toHaveLength(2);
});

test("a computer that keeps restarting wakes the agent three times a day, then leaves it to its next turn", async () => {
  const t = await holdsSetup();
  await endRuns();
  for (let i = 0; i < 4; i++) {
    await t.keep({ ...BOT, pid: 5000 + i, restart: "./run.sh" });
    // Two programs of one restart are one restart.
    await t.keep({ ...BOT, pid: 6000 + i });
    const jobs = await restart(t);
    expect(jobs).toHaveLength(i + 1);
    await runJob(jobs.at(-1));
    expect(await notices()).toHaveLength(Math.min(i + 1, 3));
  }
  expect((await t.keep({})).content).toContain("the computer restarted");
  expect((await t.keep({})).content).toContain("start it again with: ./run.sh");
  // A day later they no longer count.
  await f.db
    .update(schema.machineHolds)
    .set({ endedAt: new Date(Date.now() - 25 * 3600_000) })
    .where(isNotNull(schema.machineHolds.endedAt));
  await t.keep({ ...BOT, pid: 7000 });
  await runJob((await restart(t)).at(-1));
  expect(await notices()).toHaveLength(4);
});

test("out of the conversation by then, the agent is woken in the DM it has with its owner; archived, or past its end, never", async () => {
  const t = await holdsSetup();
  await t.keep({ ...BOT, pid: 4242 });
  await endRuns();
  await f.db
    .delete(schema.channelMembers)
    .where(and(eq(schema.channelMembers.channelId, f.general.id), eq(schema.channelMembers.agentId, f.agent.id)));
  await f.db.update(schema.agents).set({ ownerUserId: f.owner.id }).where(eq(schema.agents.id, f.agent.id));
  const [job] = await restart(t);
  const input = job?.payload as { agentId: string; holdIds: string[] };
  // They never talked: no empty conversation shows up in the owner's list.
  expect(await wakeForRestartedHolds({ db: f.db }, f.org.id, input)).toBeNull();
  expect(await listDms(f.db, f.owner.id, f.org.id)).toEqual([]);
  const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, f.agent.id);

  await f.db.update(schema.machineHolds).set({ until: new Date(Date.now() - 1000) });
  expect(await wakeForRestartedHolds({ db: f.db }, f.org.id, input)).toBeNull();
  await f.db.update(schema.machineHolds).set({ until: null });
  await f.db.update(schema.agents).set({ archivedAt: new Date() }).where(eq(schema.agents.id, f.agent.id));
  expect(await wakeForRestartedHolds({ db: f.db }, f.org.id, input)).toBeNull();
  await f.db.update(schema.agents).set({ archivedAt: null }).where(eq(schema.agents.id, f.agent.id));

  const woke = await wakeForRestartedHolds({ db: f.db }, f.org.id, input);
  expect(woke?.message.channelId).toBe(dm.id);
  // Nobody is behind it there: the owner didn't ask for what that other run did.
  expect(woke?.message.meta.notice).not.toHaveProperty("refs.runId");
  expect(woke?.runs).toHaveLength(1);
});

test("what the agent kept again before its wake is left out; with nothing left, nobody is woken", async () => {
  const t = await holdsSetup();
  await endRuns();
  const lines = async () => (await t.keep({})).content.split("\n").filter((l) => l.includes("start it again with"));
  // Two programs under one name, and one kept again with another command.
  await t.keep({ ...BOT, pid: 10, restart: "./a.sh" });
  await t.keep({ ...BOT, pid: 11, restart: "./b.sh" });
  await t.keep({ what: "Tunnel", why: "calls come in", pid: 12, restart: "./tunnel.sh" });
  const [first] = await restart(t);
  await t.keep({ ...BOT, pid: 21, restart: "./b.sh" });
  await t.keep({ what: "Tunnel", why: "calls come in", pid: 22, restart: "./tunnel.sh --port 81" });
  expect(await lines()).toEqual([expect.stringContaining("./a.sh")]);
  await runJob(first);
  const [notice] = await notices();
  if (!notice) throw new Error("not told");
  const { text } = notice.meta.notice as { text: string };
  expect(text.split(`"${BOT.what}"`)).toHaveLength(2);
  expect(text).not.toContain("Tunnel");

  await endRuns();
  const second = (await restart(t)).at(-1);
  await t.keep({ ...BOT, pid: 31, restart: "./b.sh" });
  await t.keep({ what: "Tunnel", why: "calls come in", pid: 32, restart: "./tunnel.sh --port 81" });
  await runJob(second);
  expect(await notices()).toHaveLength(1);
});

test("a restart's wakes are queued with the ends themselves, before any wait on the computer", async () => {
  const t = await holdsSetup();
  await t.keep({ what: "Weekend campaign", why: "posts on schedule", until: inDays(1) });
  await t.keep({ ...BOT, pid: 4242 });
  const live = () => f.db.select().from(schema.machineHolds).where(isNull(schema.machineHolds.endedAt));
  const hello = () =>
    reconcileHolds({ db: f.db, call: () => new Promise<never>(() => {}) }, t.paired.machineId, { live: [], ended: [] });
  // Not queued, not ended: the next hello finds it again.
  await f.db.execute(sql`alter table outbox rename to outbox_away`);
  await expect(hello()).rejects.toThrow();
  expect(await live()).toHaveLength(2);
  await f.db.execute(sql`alter table outbox_away rename to outbox`);
  // The computer never answers for the time's hold.
  void hello();
  for (let i = 0; i < 100 && (await live()).length > 1; i++) await Bun.sleep(10);
  expect(await live()).toHaveLength(1);
  expect(await wakeJobs()).toHaveLength(1);
});

test("a hold keeps its restart command when it changes, with no secret in it", async () => {
  const t = await holdsSetup();
  const key = `ghp_${"FAKE".repeat(9)}`;
  await t.keep({ ...BOT, pid: 4242, restart: `GITHUB_TOKEN=${key} ./run.sh` });
  const [row] = await t.holds();
  expect(row?.restart).toContain("./run.sh");
  expect(row?.restart).not.toContain(key);
  for (const secret of [
    "BOT_TOKEN=FAKE-fake-0001 ./run.sh",
    "./run.sh --password FAKE-fake-0001",
    "DATABASE_URL=postgres://ada:FAKE-fake-0001@db.example.com/app ./run.sh",
  ]) {
    await t.keep({ ...BOT, pid: 5000, restart: secret });
    const kept = (await t.holds()).find((h) => h.pid === 5000);
    expect(kept?.restart).toContain("./run.sh");
    expect(kept?.restart).not.toContain("FAKE-fake-0001");
  }
  await t.keep({ hold: row?.id, until: inDays(1) });
  expect((await t.holds()).find((h) => h.id === row?.id)?.restart).toBe(row?.restart as string);
  await t.keep({ hold: row?.id, restart: "./other.sh" });
  expect((await t.holds()).find((h) => h.id === row?.id)?.restart).toBe("./other.sh");
  await restart(t);
  // The agent is told that a part is missing, only where one is.
  const { content } = await t.keep({});
  expect(content).toMatch(/run\.sh \(the masked part was a secret/);
  expect(content).toMatch(/other\.sh$/m);
});

test("only on a Linux computer whose runner knows it, each agent its own user; its line says nothing of sleep", async () => {
  f = await setup({ machines: true });
  await connectedComputer(f, { protocol: CODEX_WINDOWS_PROTOCOL, hello: SYSTEM });
  const names = async () => {
    const message = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "person", userId: f.owner.id },
      body: "oi",
    });
    const [row] = await f.db.transaction((tx) => createAgentRuns(tx, message, [f.agent.id], "mention"));
    const ctx = { db: f.db, orgId: f.org.id, agentId: f.agent.id, runId: row?.id, channelId: f.general.id };
    return ((await f.tools?.list(ctx as ToolContext)) ?? []).map((t) => t.name);
  };
  expect(await names()).not.toContain("keep_running");
  // Its agents share the runner's user there: every call would be refused.
  await connectedComputer(f, {}, "Laptop");
  expect(await names()).not.toContain("keep_running");
  await connectedComputer(f, { hello: SYSTEM }, "Server");
  expect(await names()).toContain("keep_running");
  expect(KEEP_RUNNING_GUIDANCE).not.toMatch(/sleep|paus|turn(s|ed)? off|awake/i);
});
