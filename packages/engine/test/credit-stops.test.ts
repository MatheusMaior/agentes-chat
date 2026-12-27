import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import { ProviderError } from "@agenteschat/providers";
import {
  addChannelMember,
  answerNow,
  archiveAgent,
  CREDIT_STOP_MS,
  continueRun,
  continueTasks,
  createAgent,
  createIssue,
  drainOutbox,
  enableCaches,
  endWork,
  ForbiddenError,
  moveToBackground,
  openPersonAgentDm,
  postPersonMessage,
  removeChannelMember,
  runAuthorityById,
  sendNote,
  setOrgStanding,
  type ToolSource,
  taskManager,
} from "../src";
import { caches } from "../src/cache";
import { creditStops } from "../src/credit-stops";
import { addMember, type Fixture, setup } from "./fixtures";
import { channelRoutine, fire } from "./routine-fixtures";

/**
 * What a lack of credit stopped, in the task manager (ADR 0128, addendum of 2026-12-25): listed with the way to go on,
 * for a week, until something went on from it; nothing starts again by itself.
 */

let f: Fixture;
afterEach(() => {
  enableCaches(false);
  return f?.close();
});

const NO_CREDIT = "provider_error: no_credit@Claude: Your credit balance is too low";
const deps = () => ({ db: f.db, pubsub: f.pubsub, gateway: f.gateway });
const runs = () => f.db.select().from(schema.agentRuns).orderBy(schema.agentRuns.createdAt);
const ask = (body: string, channelId = f.general.id) =>
  postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, channelId, { body });
const go = (ids: string[], userId = f.owner.id) => continueTasks(deps(), userId, f.org.id, ids);
const view = (userId = f.owner.id, since?: Date) => taskManager(f.db, userId, f.org.id, since ? { since } : {});
const stop = (id: string, error = NO_CREDIT, finishedAt = new Date()) =>
  f.db.update(schema.agentRuns).set({ status: "failed", error, finishedAt }).where(eq(schema.agentRuns.id, id));

const noCredit = () => new ProviderError("Your credit balance is too low", false, 402, undefined, "no credit");
let made = 0;
const orders: ToolSource = {
  name: "orders",
  tools: async () => [
    {
      name: "create_order",
      description: "Creates an order.",
      scope: "",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      describe: () => ({ title: "Create an order", detail: "" }),
      execute: async () => {
        made++;
        return { content: "Order 7 created." };
      },
    },
  ],
};
const order = { chunks: [], toolUses: [{ id: "t1", name: "create_order", input: {} }] };
const infraAgent = () =>
  createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name: "Infra", handle: "infra", role: "Servers", instructions: "You run them.", credentialId: f.credential.id },
    { model: "claude-sonnet-5-5" },
  );
const offered = async () => (await view()).ended.filter((e) => e.canContinue).map((e) => e.runId);

test("a provider's account with no credit: the row says so, a press starts it again on the same message", async () => {
  let broke = true;
  f = await setup({
    reply: () => (broke ? noCredit() : { chunks: ["ok"] }),
  });
  const asked = await ask("@dev write the release notes");
  await drainOutbox(f.db, f.handlers);
  const [failed] = await runs();
  if (!failed) throw new Error("no run");
  expect(failed.status).toBe("failed");
  expect((await view()).ended).toMatchObject([{ runId: failed.id, stopped: "credit", canContinue: true }]);

  // Someone else in the channel sees why, and no way to spend on it.
  const bia = await addMember(f.db, f.org.id, "member", "bia");
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: bia.id });
  expect((await view(bia.id)).ended).toMatchObject([{ stopped: "credit", canContinue: false }]);
  await expect(go([failed.id], bia.id)).rejects.toBeInstanceOf(ForbiddenError);

  // Credit alone starts nothing.
  broke = false;
  await drainOutbox(f.db, f.handlers);
  expect(await runs()).toHaveLength(1);

  expect(await go([failed.id])).toEqual({ continued: 1 });
  expect(await go([failed.id])).toEqual({ continued: 0 });
  await drainOutbox(f.db, f.handlers);
  expect(await runs()).toMatchObject([{ triggerMessageId: asked.id, status: "done" }]);
  expect((await view()).ended).toMatchObject([{ status: "done", stopped: null, canContinue: false }]);
});

test("one that had worked goes on from there, once: its steps stay and the message's answer is the new run's", async () => {
  let turn = 0;
  made = 0;
  f = await setup({
    toolSources: [orders],
    reply: () => {
      turn++;
      if (turn === 1) return order;
      if (turn === 2) return noCredit();
      return { chunks: ["Order 7 is ready."] };
    },
  });
  const asked = await ask("@dev order the chairs");
  await drainOutbox(f.db, f.handlers);
  const [stopped] = await runs();
  if (!stopped) throw new Error("no run");
  expect(stopped.status).toBe("failed");

  expect(await Promise.all([go([stopped.id]), go([stopped.id])])).toContainEqual({ continued: 1 });
  await drainOutbox(f.db, f.handlers);
  const all = await runs();
  expect(all).toHaveLength(2);
  const next = all.find((r) => r.id !== stopped.id);
  expect(next).toMatchObject({
    triggerMessageId: asked.id,
    status: "done",
    threadRootId: stopped.threadRootId,
    hop: 1,
  });
  expect(made).toBe(1);
  const read = JSON.stringify(f.provider.calls.at(-1)?.request.messages);
  expect(read).toContain("Order 7 created.");
  expect(read).toContain("asked you to continue from where you stopped.");

  const steps = await f.db.select().from(schema.agentRunSteps).where(eq(schema.agentRunSteps.runId, stopped.id));
  expect(steps.some((s) => s.kind === "tool_call")).toBe(true);
  // Both are still the asker's work.
  for (const r of all)
    expect(await runAuthorityById(f.db, f.org.id, r.id)).toMatchObject({ kind: "person", personId: f.owner.id });
  // The half that stopped is no task that ended, and nothing offers it again.
  expect((await view()).ended.map((e) => e.runId)).toEqual([next?.id ?? ""]);
  expect(await go([stopped.id])).toEqual({ continued: 0 });
});

test("one that thought in a CLI's session goes on there: what the CLI did by itself leaves no step to tell", async () => {
  f = await setup();
  const asked = await ask("@dev fix the build");
  const [run] = await runs();
  if (!run) throw new Error("no run");
  const transcript = { system: [], messages: [], postedUpTo: 0, postedCount: 0, deltaSeq: 0 };
  await f.db.update(schema.agentRuns).set({ brainSessionId: "session-1", transcript });
  await stop(run.id);
  expect(await go([run.id])).toEqual({ continued: 1 });
  const all = await runs();
  expect(all).toHaveLength(2);
  expect(all.find((r) => r.id !== run.id)).toMatchObject({ triggerMessageId: asked.id, brainSessionId: "session-1" });
});

test("listed for a week, the days before apart; not once its thread went on, nor for another failure", async () => {
  f = await setup();
  for (const n of [1, 2, 3, 4]) {
    await ask(`@dev task ${n}`);
    // Ended before the next is asked, or it would join this one.
    await f.db.update(schema.agentRuns).set({ status: "failed", finishedAt: new Date() });
  }
  const [today, before, old, other] = await runs();
  if (!today || !before || !old || !other) throw new Error("no runs");
  const day = 24 * 3600_000;
  await stop(today.id);
  await stop(before.id, "gave_up: no_credit@Claude: out", new Date(Date.now() - 2 * day));
  await stop(old.id, NO_CREDIT, new Date(Date.now() - CREDIT_STOP_MS - day));
  await stop(other.id, "provider_error: down@Claude: 503");
  const since = new Date(Date.now() - day);
  const seen = await view(f.owner.id, since);
  expect(seen.ended.map((e) => [e.runId, e.stopped]).sort()).toEqual(
    [
      [today.id, "credit"],
      [other.id, null],
    ].sort(),
  );
  expect(seen.stoppedEarlier).toMatchObject([{ runId: before.id, stopped: "credit", canContinue: true }]);
  expect(await go([old.id, other.id])).toEqual({ continued: 0 });

  // Its agent answered in that thread since: nothing is left to continue.
  await f.db.insert(schema.agentRuns).values({
    ...before,
    id: crypto.randomUUID(),
    triggerMessageId: crypto.randomUUID(),
    status: "done",
    createdAt: new Date(),
  });
  expect((await view(f.owner.id, since)).stoppedEarlier).toEqual([]);
});

test("a billing hold: the press says the hold until it lifts, then the kept message is answered", async () => {
  f = await setup();
  const hold = (state: "hold" | "active") =>
    setOrgStanding(deps(), f.org.id, {
      state,
      reason: state === "hold" ? "unpaid" : null,
      note: null,
      notice: "shown",
    });
  await hold("hold");
  await ask("@dev close the month");
  await drainOutbox(f.db, f.handlers);
  const [kept] = await runs();
  expect(kept).toMatchObject({ status: "failed", error: "no_ai" });
  expect((await view()).ended).toMatchObject([{ runId: kept?.id, stopped: "credit", canContinue: true }]);
  expect(await go([kept?.id ?? ""]).catch((e) => e)).toMatchObject({ code: "org.paused" });
  await hold("active");
  expect(await go([kept?.id ?? ""])).toEqual({ continued: 1 });
  await drainOutbox(f.db, f.handlers);
  expect(await runs()).toMatchObject([{ status: "done" }]);
});

test("a routine's run goes on as Run now, the latest only; one an event started doesn't", async () => {
  f = await setup();
  const routine = await channelRoutine(f);
  const first = await fire(f, routine.id, new Date(Date.now() - 7200_000), "schedule");
  await stop(first.agentRunId ?? "");
  await f.db.update(schema.routineRuns).set({ status: "failed", finishedAt: new Date() });
  const second = await fire(f, routine.id, new Date(Date.now() - 3600_000), "schedule");
  if (!first.agentRunId || !second.agentRunId) throw new Error("no runs");
  await stop(second.agentRunId, "This workspace is on hold: ended");
  expect((await view()).ended.filter((e) => e.canContinue).map((e) => e.runId)).toEqual([second.agentRunId]);
  expect(await go([first.agentRunId, second.agentRunId])).toEqual({ continued: 1 });
  const fired = await f.db.select().from(schema.routineRuns).where(eq(schema.routineRuns.routineId, routine.id));
  expect(fired.map((r) => r.trigger).sort()).toEqual(["manual", "schedule", "schedule"]);
  expect(await go([second.agentRunId])).toEqual({ continued: 0 });

  // Turned off by a person since: it stays off. Off by itself, after failures: a press may still run it.
  await f.db.delete(schema.routineRuns).where(eq(schema.routineRuns.trigger, "manual"));
  await f.db.update(schema.routines).set({ active: false });
  expect(await offered()).toEqual([]);
  await f.db.update(schema.routines).set({ pausedReason: "failures" });
  expect(await offered()).toEqual([second.agentRunId]);

  await f.db.delete(schema.routineRuns).where(eq(schema.routineRuns.trigger, "manual"));
  await f.db.update(schema.routineRuns).set({ trigger: "event" }).where(eq(schema.routineRuns.id, second.id));
  expect((await view()).ended.some((e) => e.canContinue)).toBe(false);
});

test("long work a hold cut goes on from its end, and leaves the list", async () => {
  f = await setup();
  await ask("@dev move the invoices");
  const [run] = await runs();
  if (!run) throw new Error("no run");
  await f.db.update(schema.agentRuns).set({ status: "running" }).where(eq(schema.agentRuns.id, run.id));
  const moved = await moveToBackground(deps(), run.id, { how: "agent", title: "Move the invoices", say: "On it." });
  if (!moved) throw new Error("not moved");
  const { work } = moved;
  const error = "This workspace is on hold: unpaid";
  const transcript = { system: [], messages: [], postedUpTo: 0, postedCount: 0, deltaSeq: 0 };
  await f.db
    .update(schema.agentRuns)
    .set({ status: "failed", error, transcript, finishedAt: new Date() })
    .where(eq(schema.agentRuns.id, run.id));
  await endWork(deps(), { ...run, workId: work.id, error }, "failed");
  expect(await go([run.id])).toEqual({ continued: 1 });
  const next = (await runs()).find((r) => r.id !== run.id);
  expect(next).toMatchObject({ workId: work.id, status: "queued" });
  await expect(continueRun(deps(), f.owner.id, f.org.id, run.id)).rejects.toThrow("can't be continued");
  expect((await view()).ended).toEqual([]);
});

test("what an agent asked another privately says why it stopped, with no way on: its asker heard and went on", async () => {
  f = await setup();
  const infra = await infraAgent();
  await ask("@dev check the servers");
  const [asker] = await runs();
  if (!asker) throw new Error("no run");
  await sendNote(f.db, {
    orgId: f.org.id,
    agentId: f.agent.id,
    runId: asker.id,
    hop: 1,
    targetAgentId: infra.id,
    body: "Read yesterday's log",
    chain: [f.agent.id],
  });
  const helper = (await runs()).find((r) => r.agentId === infra.id);
  await stop(helper?.id ?? "");
  expect((await view()).ended).toMatchObject([{ runId: helper?.id, stopped: "credit", canContinue: false }]);
  expect(await go([helper?.id ?? ""])).toEqual({ continued: 0 });
});

test("several of one conversation: the oldest starts, a later ask joins it", async () => {
  f = await setup();
  const { id: dm } = await openPersonAgentDm(f.db, f.org.id, f.owner.id, f.agent.id);
  await ask("write the report", dm);
  const [first] = await runs();
  if (!first) throw new Error("no run");
  await stop(first.id);
  await ask("are you there?", dm);
  const second = (await runs()).find((r) => r.id !== first.id);
  await stop(second?.id ?? "");
  expect(await go([second?.id ?? "", first.id])).toEqual({ continued: 2 });
  const left = await runs();
  expect(left).toMatchObject([{ triggerMessageId: first.triggerMessageId, status: "queued" }]);
  expect(left[0]?.pendingMessageIds).toEqual([second?.triggerMessageId ?? ""]);
});

test("Answer now starts over a run that read two messages in a row and did nothing", async () => {
  let broke = true;
  f = await setup({ reply: () => (broke ? noCredit() : { chunks: ["ok"] }) });
  const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, f.agent.id);
  const first = await ask("write the release notes", dm.id);
  await ask("and the summary", dm.id);
  await drainOutbox(f.db, f.handlers);
  const [failed] = await runs();
  // The rest of the burst widened what it was asked.
  expect((failed?.transcript as { request?: string } | null)?.request).toContain("and the summary");
  broke = false;
  expect((await answerNow(deps(), f.owner.id, f.org.id, first.id)).runs).toHaveLength(1);
  await drainOutbox(f.db, f.handlers);
  expect((await runs()).map((r) => r.status)).toEqual(["done"]);
});

test("a press on a list read moments ago starts nothing that went on since", async () => {
  made = 0;
  let broke = true;
  f = await setup({
    toolSources: [orders],
    reply: ({ messages }) => {
      if (!JSON.stringify(messages).includes("Order 7 created.")) return order;
      return broke ? noCredit() : { chunks: ["Order 7 is ready."] };
    },
  });
  await ask("@dev order the chairs");
  await drainOutbox(f.db, f.handlers);
  const [stopped] = await runs();
  if (!stopped) throw new Error("no run");
  broke = false;
  // The list is kept a few seconds; what the press did isn't told to it here.
  enableCaches();
  const old = await creditStops(f.db, f.org.id);
  expect(old).toEqual([stopped.id]);
  expect(await go([stopped.id])).toEqual({ continued: 1 });
  await drainOutbox(f.db, f.handlers);
  caches.orgReads.set(`${f.org.id}:credit-stops`, old);
  expect(await go([stopped.id])).toEqual({ continued: 0 });
  expect(await runs()).toHaveLength(2);
  expect(made).toBe(1);
});

test("who can no longer read the conversation continues nothing there", async () => {
  f = await setup({ reply: () => noCredit() });
  const bia = await addMember(f.db, f.org.id, "member", "bia");
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: bia.id });
  await f.db.update(schema.channels).set({ visibility: "private" }).where(eq(schema.channels.id, f.general.id));
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, bia.id, f.org.id, f.general.id, { body: "@dev hi" });
  await drainOutbox(f.db, f.handlers);
  const [stopped] = await runs();
  await removeChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: bia.id });
  await expect(go([stopped?.id ?? ""], bia.id)).rejects.toBeInstanceOf(ForbiddenError);
  expect(await runs()).toHaveLength(1);
});

test("continued while the account is still empty, it still goes on from what it had done, here and in Answer now", async () => {
  made = 0;
  let broke = true;
  f = await setup({
    toolSources: [orders],
    reply: ({ messages }) => {
      if (!JSON.stringify(messages).includes("Order 7 created.")) return order;
      return broke ? noCredit() : { chunks: ["Order 7 is ready."] };
    },
  });
  const asked = await ask("@dev order the chairs");
  await drainOutbox(f.db, f.handlers);
  // Twice: the second one goes on from a run that did nothing of its own.
  for (let i = 0; i < 2; i++) {
    expect(await go(await offered())).toEqual({ continued: 1 });
    await drainOutbox(f.db, f.handlers);
  }
  await expect(answerNow(deps(), f.owner.id, f.org.id, asked.id)).rejects.toMatchObject({
    code: "run.not_restartable",
  });
  broke = false;
  expect(await go(await offered())).toEqual({ continued: 1 });
  await drainOutbox(f.db, f.handlers);
  expect((await view()).ended).toMatchObject([{ status: "done" }]);
  expect(made).toBe(1);
});

test("a routine's run that had acted, reported or thought in a CLI's session isn't offered: Run now would do it again", async () => {
  let turn = 0;
  const open = { chunks: [], toolUses: [{ id: "t1", name: "create_issue", input: { title: "Weekly invoices" } }] };
  f = await setup({ issueTools: true, reply: () => (++turn === 1 ? open : noCredit()) });
  await f.db.insert(schema.agentScopes).values({ orgId: f.org.id, agentId: f.agent.id, scope: "issues:write" });
  const routine = await channelRoutine(f, { access: "act" });
  const fired = await fire(f, routine.id, new Date(Date.now() - 60_000), "schedule");
  await drainOutbox(f.db, f.handlers, { maxBatches: 30 });
  expect(await f.db.select().from(schema.issues)).toHaveLength(1);
  expect((await view()).ended).toMatchObject([{ runId: fired.agentRunId, stopped: "credit", canContinue: false }]);
  expect(await go([fired.agentRunId ?? ""])).toEqual({ continued: 0 });

  const { agentRunSteps, agentRuns, routineRuns } = schema;
  const status = (to: string) => f.db.update(routineRuns).set({ status: to }).where(eq(routineRuns.id, fired.id));
  // A call that only looked repeats nothing.
  await f.db
    .update(agentRunSteps)
    .set({ data: { name: "read_channel", builtIn: true } })
    .where(eq(agentRunSteps.kind, "tool_call"));
  expect(await offered()).toEqual([fired.agentRunId ?? ""]);
  await status("reported");
  expect(await offered()).toEqual([]);
  await status("failed");
  await f.db.update(agentRuns).set({ brainSessionId: "session-1" });
  expect(await offered()).toEqual([]);
});

for (const where of ["a DM", "a channel"])
  test(`the same words sent again in ${where}: the later one stands; about another file, both do`, async () => {
    f = await setup();
    const place =
      where === "a DM" ? (await openPersonAgentDm(f.db, f.org.id, f.owner.id, f.agent.id)).id : f.general.id;
    const first = await ask("@dev send the invoice", place);
    const [failed] = await runs();
    if (!failed) throw new Error("no run");
    await stop(failed.id);
    await ask("@dev send the receipt", place);
    const other = (await runs()).find((r) => r.id !== failed.id);
    await f.db
      .update(schema.agentRuns)
      .set({ status: "done", finishedAt: new Date() })
      .where(eq(schema.agentRuns.id, other?.id ?? ""));
    // Something else answered since makes up for nothing.
    expect(await offered()).toEqual([failed.id]);

    const again = await ask("@dev send the invoice", place);
    const files = (messageId: string, id: string) =>
      f.db
        .update(schema.messages)
        .set({ meta: { artifacts: [{ id }] } })
        .where(eq(schema.messages.id, messageId));
    expect(await offered()).toEqual([]);
    expect((await view()).ended.find((e) => e.runId === failed.id)?.stopped).toBe("credit");
    await files(first.id, "a");
    await files(again.id, "b");
    expect(await offered()).toEqual([failed.id]);
  });

test("not offered once its message is deleted, its task finished or its agent archived; the row still says why", async () => {
  f = await setup();
  const asked = await ask("@dev fix the link");
  const [run] = await runs();
  if (!run) throw new Error("no run");
  const issue = await createIssue(deps(), { type: "person", userId: f.owner.id }, f.org.id, { title: "Fix the link" });
  await f.db.update(schema.agentRuns).set({ issueId: issue.id });
  await stop(run.id);
  const gone = async () => {
    expect((await view()).ended).toMatchObject([{ runId: run.id, stopped: "credit", canContinue: false }]);
    expect(await go([run.id])).toEqual({ continued: 0 });
  };
  expect(await offered()).toEqual([run.id]);

  await f.db.update(schema.messages).set({ deletedAt: new Date() }).where(eq(schema.messages.id, asked.id));
  await gone();
  await f.db.update(schema.messages).set({ deletedAt: null }).where(eq(schema.messages.id, asked.id));
  await f.db.update(schema.issues).set({ status: "done" });
  await gone();
  await f.db.update(schema.issues).set({ status: "in_progress" });
  expect(await offered()).toEqual([run.id]);
  await archiveAgent(f.db, f.owner.id, f.org.id, f.agent.id);
  await gone();
});

test("what agents asked each other never pushes a person's own out of the list", async () => {
  f = await setup();
  await ask("@dev write the summary");
  const [mine] = await runs();
  if (!mine) throw new Error("no run");
  const infra = await infraAgent();
  await sendNote(f.db, {
    orgId: f.org.id,
    agentId: f.agent.id,
    runId: mine.id,
    hop: 1,
    targetAgentId: infra.id,
    body: "Read yesterday's log",
    chain: [f.agent.id],
  });
  const helper = (await runs()).find((r) => r.agentId === infra.id);
  if (!helper) throw new Error("no run");
  await stop(mine.id, NO_CREDIT, new Date(Date.now() - 60_000));
  await f.db.insert(schema.agentRuns).values(
    Array.from({ length: 510 }, () => ({
      ...helper,
      id: crypto.randomUUID(),
      triggerMessageId: crypto.randomUUID(),
      status: "failed" as const,
      error: NO_CREDIT,
      finishedAt: new Date(),
    })),
  );
  // Today's list has its own maximum, full of theirs.
  const seen = await view();
  expect(seen.ended.some((e) => e.runId === mine.id)).toBe(false);
  expect(seen.stoppedEarlier).toMatchObject([{ runId: mine.id, canContinue: true }]);
});
