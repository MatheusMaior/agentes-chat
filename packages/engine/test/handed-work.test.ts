import { afterEach, describe, expect, test } from "bun:test";
import { asc, eq, schema } from "@agenteschat/db";
import { systemText } from "@agenteschat/providers";
import {
  type AgentRun,
  addChannelMember,
  buildRunContext,
  CHANNEL_LEAD_JOB,
  consultationConversation,
  createAgent,
  workRunId as currentRunOf,
  endWork,
  executeRun,
  FOLLOW_UP_TOOL,
  getIssue,
  handOffsFrom,
  insertMessage,
  invokeToolForRun,
  JevOffError,
  listMessages,
  listThreads,
  movableRun,
  moveToBackground,
  onConsultedRunFinished,
  openDm,
  pendingReturns,
  planStepOf,
  postWorkUpdate,
  recoverStaleRuns,
  replyPolicyFor,
  runReturns,
  STEER_WORK_TOOL,
  STOP_WORK_TOOL,
  steerWork,
  type ToolContext,
  tellChannelLead,
  updateIssue,
  WHY_GOING_ON,
  WHY_YOU_WERE_CALLED,
  wakeFollowUp,
  workBrief,
  workEligible,
  workView,
} from "../src";
import { CHANNEL_WORK_GUIDANCE, HANDED_HOME_AT_WORK, HANDED_HOME_GUIDANCE, noticeText } from "../src/notices";
import { openRoutineRoom } from "../src/routine-room";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  await f?.machineHub?.stop();
  await f?.close();
  f = undefined as unknown as Fixture;
});

const addAgent = (name: string) =>
  createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name, handle: name.toLowerCase(), role: "Operations", credentialId: f.credential.id, audienceMode: "everyone" },
    { model: "claude-sonnet-5-5" },
  );

/** A run of @dev in #general on the person's message: the conversation the hand-off reports to. */
async function devRun(
  body: string,
  channelId = f.general.id,
  place: string | { threadId?: string; agentId?: string; userId?: string } = {},
) {
  const at = typeof place === "string" ? { threadId: place } : place;
  const trigger = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId,
    ...(at.threadId ? { threadId: at.threadId } : {}),
    author: { type: "person", userId: at.userId ?? f.owner.id },
    body,
  });
  const [run] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId: at.agentId ?? f.agent.id,
      channelId,
      threadRootId: at.threadId ?? trigger.id,
      triggerMessageId: trigger.id,
      trigger: "mention",
      hop: 1,
      stretchId: trigger.id,
    })
    .returning();
  if (!run) throw new Error("no run");
  return run;
}

const ctxOf = (run: AgentRun): ToolContext => ({
  db: f.db,
  orgId: run.orgId,
  agentId: run.agentId,
  runId: run.id,
  channelId: run.channelId,
  threadRootId: run.threadRootId,
  triggerMessageId: run.triggerMessageId,
});

const tell = (run: AgentRun, agent: string, message: string, more: Record<string, unknown> = {}) => {
  if (!f.tools) throw new Error("no tools");
  return f.tools.invoke(ctxOf(run), {
    toolUseId: `tu_${crypto.randomUUID()}`,
    name: "tell_agent",
    input: { agent, message, ...more },
  });
};

const consultations = () =>
  f.db
    .select()
    .from(schema.agentConsultations)
    .orderBy(asc(schema.agentConsultations.createdAt), asc(schema.agentConsultations.id));
const works = () => f.db.select().from(schema.agentWorks).orderBy(asc(schema.agentWorks.createdAt));
const runOf = async (id: string | null | undefined) => {
  const [run] = await f.db
    .select()
    .from(schema.agentRuns)
    .where(eq(schema.agentRuns.id, id ?? ""));
  if (!run) throw new Error("no run");
  return run;
};

/** Atlas's run ends with `body` as its report (`meta.workEnd`, as the executor posts it), then its hooks run. */
async function reports(run: AgentRun, body: string) {
  const said = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: run.channelId,
    author: { type: "agent", agentId: run.agentId, runId: run.id, hop: run.hop },
    body,
    meta: { workEnd: { id: run.workId, status: "done" }, toAgent: f.agent.id },
  });
  await f.db
    .update(schema.agentRuns)
    .set({ status: "done", replyMessageId: said.id })
    .where(eq(schema.agentRuns.id, run.id));
  const ended = await runOf(run.id);
  await endWork({ db: f.db, pubsub: f.pubsub }, ended, "done");
  await onConsultedRunFinished({ db: f.db, pubsub: f.pubsub, judge: f.context.judge }, ended, "done");
  return said;
}

describe("work handed to another agent reports where the person asked (F1)", () => {
  test("tell_agent makes the run it starts a handed work, reporting in the person's conversation", async () => {
    f = await setup({ askAgent: true });
    const atlas = await addAgent("Atlas");
    const dev = await devRun("@dev get the October sales report ready");
    await tell(dev, "@atlas", "Build the October sales report.\nOrders and refunds.");
    const [c] = await consultations();
    const [w] = await works();
    const run = await runOf(c?.targetRunId);
    expect(w).toMatchObject({
      how: "handed",
      agentId: atlas.id,
      channelId: f.general.id,
      // The turn stays where the person asked: the work reports in the main conversation.
      handedThreadId: null,
      consultationId: c?.id,
      anchorMessageId: c?.messageId,
      requestedByUserId: f.owner.id,
      title: "Build the October sales report.",
      status: "live",
    });
    expect(run.workId).toBe(w?.id ?? "");
    const view = await workView(f.db, f.org.id, w?.id ?? "");
    expect(view).toMatchObject({
      how: "handed",
      channelId: f.general.id,
      homeThreadId: null,
      askerRunId: dev.id,
      handedBy: { agentId: f.agent.id, consultationId: c?.id },
    });
    // Its card on the board, made by the agent that handed it, from where the person asked.
    const issue = await getIssue(f.db, { type: "person", userId: f.owner.id }, f.org.id, { id: w?.issueId ?? "" });
    expect(issue).toMatchObject({
      assignees: [{ type: "agent", id: atlas.id }],
      createdBy: { type: "agent", id: f.agent.id },
      source: { type: "agent", agentId: f.agent.id, channelId: f.general.id, messageId: dev.triggerMessageId },
    });
    expect(issue.backgroundWork?.handedBy?.agentId).toBe(f.agent.id);
  });

  test("the agent that handed it is told the person follows the work there, and that it isn't woken to relay it", async () => {
    f = await setup({ askAgent: true });
    await addAgent("Atlas");
    const dev = await devRun("@dev get the report ready");
    const out = await tell(dev, "@atlas", "Build the October sales report.");
    expect(out).toMatchObject({
      output: { content: expect.stringContaining("you are not woken to relay what comes of it") },
    });
  });

  test("the helper is told its report goes to the person as-is: written to them, in their language", async () => {
    f = await setup({ askAgent: true });
    const atlas = await addAgent("Atlas");
    const dev = await devRun("@dev get the report ready");
    await tell(dev, "@atlas", "Build the October sales report.");
    const [c] = await consultations();
    const context = await buildRunContext(f.db, await runOf(c?.targetRunId), atlas, { maxMessages: 10 });
    const system = systemText(context.system);
    expect(system).toContain("your last message is your report, posted as-is as your own message where");
    expect(system).toContain("in their language, never as a note to that agent");
    expect(system).not.toContain("which relays it to");
  });

  test("a run a note only joined never becomes a handed work, even through work_in_background", async () => {
    f = await setup({ askAgent: true });
    await addAgent("Atlas");
    const dev = await devRun("@dev get the report ready");
    await tell(dev, "@atlas", "Build the October sales report.");
    const [c] = await consultations();
    const run = await runOf(c?.targetRunId);
    // As if the run had started on something else and this note joined it.
    expect(await workEligible(f.db, { ...run, workId: null, triggerMessageId: dev.triggerMessageId })).toBe(false);
  });

  test("a note that joins a run already at work makes no second work", async () => {
    f = await setup({ askAgent: true });
    await addAgent("Atlas");
    const dev = await devRun("@dev tell atlas");
    await tell(dev, "@atlas", "First part.");
    await tell(dev, "@atlas", "Second part.");
    const [first, second] = await consultations();
    expect(second?.targetRunId).toBe(first?.targetRunId ?? "");
    expect(await works()).toHaveLength(1);
  });

  test("a second note that joins the work rides on it: the sender is told so, and neither note wakes it", async () => {
    f = await setup({ askAgent: true });
    await addAgent("Atlas");
    const dev = await devRun("@dev tell atlas");
    await tell(dev, "@atlas", "Build the October sales report.");
    const out = await tell(dev, "@atlas", "Add the refunds too.");
    expect(out).toMatchObject({
      output: { content: expect.stringContaining("you are not woken to relay what comes of it") },
    });
    const [c] = await consultations();
    // Its run read the second note at its next step.
    await f.db
      .update(schema.agentRuns)
      .set({ pendingMessageIds: [] })
      .where(eq(schema.agentRuns.id, c?.targetRunId ?? ""));
    await reports(await runOf(c?.targetRunId), "Report saved in Drive, refunds included.");
    expect((await consultations()).map((r) => r.status)).toEqual(["answered", "answered"]);
    const runs = await f.db.select().from(schema.agentRuns);
    expect(runs.filter((r) => r.agentId === f.agent.id)).toHaveLength(1);
  });

  test("a delegate lost in a restart posts its end home before the sender hears it, so the sender isn't woken", async () => {
    f = await setup({ askAgent: true });
    const atlas = await addAgent("Atlas");
    const dev = await devRun("@dev get the report ready");
    await tell(dev, "@atlas", "Build the October sales report.");
    await f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.id, dev.id));
    const [c] = await consultations();
    const long = new Date(Date.now() - 10 * 60_000);
    await f.db
      .update(schema.agentRuns)
      .set({ status: "running", startedAt: long, heartbeatAt: long })
      .where(eq(schema.agentRuns.id, c?.targetRunId ?? ""));
    // Its worker died in the middle of a tool, and its job went with it.
    await f.db.insert(schema.agentRunSteps).values({
      orgId: f.org.id,
      runId: c?.targetRunId ?? "",
      seq: 1,
      kind: "tool_call",
      data: { toolUseId: "toolu_cut", name: "long_task", input: {} },
    });
    await f.db.update(schema.outbox).set({ status: "done" }).where(eq(schema.outbox.kind, "agent_run.execute"));
    expect((await recoverStaleRuns({ db: f.db, pubsub: f.pubsub })).failed).toEqual([c?.targetRunId ?? ""]);
    const [w] = await works();
    const [end] = await f.db
      .select()
      .from(schema.messages)
      .where(eq(schema.messages.id, w?.resultMessageId ?? ""));
    expect(end).toMatchObject({ channelId: f.general.id, authorAgentId: atlas.id });
    expect((await consultations())[0]?.status).toBe("failed");
    const notice = (await f.db.select().from(schema.messages)).find(
      (m) => (m.meta.notice as { kind?: string } | undefined)?.kind === "consult_reply",
    );
    expect((notice?.meta.notice as { refs?: { wake?: string } } | undefined)?.refs).toMatchObject({ status: "failed" });
    expect((notice?.meta.notice as { refs?: { wake?: string } } | undefined)?.refs?.wake).toBeUndefined();
    const runs = await f.db.select().from(schema.agentRuns);
    expect(runs.filter((r) => r.agentId === f.agent.id)).toHaveLength(1);
  });

  test("the delegate may post updates: they land in the person's conversation as its own", async () => {
    f = await setup({ askAgent: true });
    const atlas = await addAgent("Atlas");
    const dev = await devRun("@dev get the report ready");
    await tell(dev, "@atlas", "Build the October sales report.");
    const [c] = await consultations();
    const run = await runOf(c?.targetRunId);
    // Already its work: no second move, and the run counts as one people follow.
    expect(await workEligible(f.db, { ...run, workId: null })).toBe(true);
    expect(await movableRun(f.db, run)).toBe(false);
    const out = await postWorkUpdate({ db: f.db, pubsub: f.pubsub }, run.id, {
      text: "Pulled 1,284 October orders from the store.",
      plan: [
        { id: "s1", text: "Pull orders", state: "done" },
        { id: "s2", text: "Match refunds", state: "doing" },
      ],
    });
    if (!out.ok) throw new Error(out.reason);
    expect(out.message).toMatchObject({
      channelId: f.general.id,
      // The person asked in the main conversation: the update lands there, not in a thread under their message.
      threadId: null,
      authorAgentId: atlas.id,
      agentRunId: run.id,
    });
    expect((await workView(f.db, f.org.id, out.work.id))?.planStep).toEqual({ current: 2, total: 2 });
  });

  test("its report is copied home, which becomes the result; the card goes to Done with its first line", async () => {
    f = await setup({ askAgent: true });
    await addAgent("Atlas");
    const dev = await devRun("@dev get the report ready");
    await tell(dev, "@atlas", "Build the October sales report.");
    const [c] = await consultations();
    const run = await runOf(c?.targetRunId);
    await f.db.update(schema.agentRuns).set({ status: "running" }).where(eq(schema.agentRuns.id, run.id));
    const issueId = (await works())[0]?.issueId ?? "";
    expect((await getIssue(f.db, { type: "person", userId: f.owner.id }, f.org.id, { id: issueId })).status).toBe(
      "in_progress",
    );
    const said = await reports(await runOf(run.id), "Report saved in Drive.\n\nTwo totals need checking.");
    const [w] = await works();
    const [copy] = await f.db
      .select()
      .from(schema.messages)
      .where(eq(schema.messages.id, w?.resultMessageId ?? ""));
    expect(copy).toMatchObject({ channelId: f.general.id, body: said.body, agentRunId: run.id });
    expect(copy?.meta.handedReport).toEqual({ fromMessageId: said.id });
    // Written to the person: not folded as words to another agent.
    expect(copy?.meta).not.toHaveProperty("toAgent");
    const issue = await getIssue(f.db, { type: "person", userId: f.owner.id }, f.org.id, { id: issueId });
    expect(issue.status).toBe("done");
    expect(issue.backgroundWork?.result).toEqual({ text: "Report saved in Drive.", messageId: copy?.id ?? "" });
    // Nothing woke the agent that handed it to relay it.
    expect((await f.db.select().from(schema.agentRuns)).filter((r) => r.agentId === f.agent.id)).toHaveLength(1);
  });

  test("the two agents' talk shows the report once, not its copy home beside it", async () => {
    f = await setup({ askAgent: true });
    await addAgent("Atlas");
    const dev = await devRun("@dev get the report ready");
    await tell(dev, "@atlas", "Build the October sales report.");
    const [c] = await consultations();
    const run = await runOf(c?.targetRunId);
    await f.db.update(schema.agentRuns).set({ status: "running" }).where(eq(schema.agentRuns.id, run.id));
    const said = await reports(await runOf(run.id), "Report saved in Drive.");
    for (const whole of [false, true]) {
      const talk = await consultationConversation(f.db, f.org.id, f.general.id, c?.id ?? "", { whole });
      expect(talk?.messages.filter((m) => m.body === said.body).map((m) => m.id)).toEqual([said.id]);
    }
  });

  test("a turn that ends with a criterion still open leaves the card in review, not Done", async () => {
    f = await setup({ askAgent: true });
    await addAgent("Atlas");
    const dev = await devRun("@dev get the report ready");
    await tell(dev, "@atlas", "Build the October sales report.");
    const [c] = await consultations();
    const run = await runOf(c?.targetRunId);
    await f.db.update(schema.agentRuns).set({ status: "running" }).where(eq(schema.agentRuns.id, run.id));
    const issueId = (await works())[0]?.issueId ?? "";
    const owner = { type: "person" as const, userId: f.owner.id };
    await updateIssue({ db: f.db, pubsub: f.pubsub }, owner, f.org.id, issueId, {
      criteria: [{ text: "Totals match the store" }],
    });
    await reports(await runOf(run.id), "Pulled the orders; refunds come next.");
    expect((await getIssue(f.db, owner, f.org.id, { id: issueId })).status).toBe("in_review");
  });

  test("a stop posts its end where the person asked", async () => {
    f = await setup({ askAgent: true });
    await addAgent("Atlas");
    const dev = await devRun("@dev get the report ready");
    await tell(dev, "@atlas", "Build the October sales report.");
    const [c] = await consultations();
    await f.db
      .update(schema.agentRuns)
      .set({ status: "canceled" })
      .where(eq(schema.agentRuns.id, c?.targetRunId ?? ""));
    await endWork({ db: f.db, pubsub: f.pubsub }, await runOf(c?.targetRunId), "canceled");
    const [w] = await works();
    const [end] = await f.db
      .select()
      .from(schema.messages)
      .where(eq(schema.messages.id, w?.resultMessageId ?? ""));
    expect(end).toMatchObject({ channelId: f.general.id, threadId: null });
    expect(end?.meta.workEnd).toMatchObject({ status: "canceled" });
  });
});

describe("a helper waiting on something slow comes back where the person asked, instead of waiting in its turn", () => {
  test("its follow-up waits in the person's conversation, keeps the promise, and wakes it there once its run ended", async () => {
    f = await setup({ askAgent: true, followUps: true });
    const atlas = await addAgent("Atlas");
    await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { agentId: atlas.id });
    const dev = await devRun("@dev publish the screenshots and tell me when they are live");
    await tell(dev, "@atlas", "Publish the screenshots, get the pull request merged and tell me when they are live.");
    const [c] = await consultations();
    const run = await runOf(c?.targetRunId);
    await f.db.update(schema.agentRuns).set({ status: "running" }).where(eq(schema.agentRuns.id, run.id));
    const out = await f.tools?.invoke(ctxOf(await runOf(run.id)), {
      toolUseId: `tu_${crypto.randomUUID()}`,
      name: FOLLOW_UP_TOOL,
      input: { minutes: 20, note: "Check the deploy, then tell them.", about: "check the deploy" },
    });
    const said = out?.type === "result" ? out.output : null;
    expect(said?.isError).toBeFalsy();
    expect(said?.content).toContain("where the person behind this asked");
    const [line] = (await f.db.select().from(schema.messages)).filter(
      (m) => (m.meta.notice as { kind?: string } | undefined)?.kind === "follow_up",
    );
    expect(line).toMatchObject({ channelId: f.general.id, threadId: null, authorAgentId: atlas.id });
    // It answers the agent that handed the work: past the stretch's run limit it is held like any wake between agents.
    expect((line?.meta.notice as { refs?: { own?: string } } | undefined)?.refs?.own).toBeUndefined();
    // People see it where they read, and the helper's promise is kept: no nudge to wait in its turn.
    expect((await pendingReturns(f.db, f.owner.id, f.org.id)).map((r) => r.messageId)).toEqual([line?.id ?? ""]);
    expect((await runReturns(f.db, await runOf(run.id))).map((r) => r.id)).toEqual([line?.id ?? ""]);

    // Its turn answered and ended. The answer is in the agents' DM, where the person can't go: their row leads nowhere
    // rather than there.
    const answered = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: run.channelId,
      author: { type: "agent", agentId: atlas.id, runId: run.id, hop: run.hop },
      body: "The pull request is open. I'll check the deploy.",
    });
    await f.db
      .update(schema.agentRuns)
      .set({ status: "done", replyMessageId: answered.id })
      .where(eq(schema.agentRuns.id, run.id));
    expect((await pendingReturns(f.db, f.owner.id, f.org.id))[0]?.replyMessageId).toBeNull();
    // At its time it wakes in the person's conversation, not in the agents' DM.
    const woke = await wakeFollowUp({ db: f.db, pubsub: f.pubsub }, f.org.id, line?.id ?? "");
    expect(woke).toMatchObject({ channelId: f.general.id, authorAgentId: atlas.id });
    expect((woke?.meta.notice as { refs?: { own?: string } } | undefined)?.refs?.own).toBeUndefined();
    const fresh = (await f.db.select().from(schema.agentRuns)).filter((r) => r.agentId === atlas.id && r.id !== run.id);
    expect(fresh.map((r) => r.channelId)).toEqual([f.general.id]);
  });

  test("when the person's place has no room for it, it comes back in the agents' DM, to the agent that asked", async () => {
    f = await setup({ askAgent: true, followUps: true });
    const atlas = await addAgent("Atlas");
    const dev = await devRun("@dev publish the screenshots");
    await tell(dev, "@atlas", "Publish the screenshots.");
    const [c] = await consultations();
    // Atlas isn't in the conversation the person asked in: it comes back where it was handed the work, so the agent
    // that asked hears it instead of polling.
    const run = await runOf(c?.targetRunId);
    const out = await f.tools?.invoke(ctxOf(run), {
      toolUseId: `tu_${crypto.randomUUID()}`,
      name: FOLLOW_UP_TOOL,
      input: { minutes: 20, note: "Check the deploy.", about: "check the deploy" },
    });
    const said = out?.type === "result" ? out.output : null;
    expect(said?.isError).toBeFalsy();
    expect(said?.content).toContain("you'll be woken here");
    const lines = (await f.db.select().from(schema.messages)).filter(
      (m) => (m.meta.notice as { kind?: string } | undefined)?.kind === "follow_up",
    );
    expect(lines.map((m) => [m.channelId, m.authorAgentId])).toEqual([[run.channelId, atlas.id]]);
  });
});

describe("the person who asked for a work reaches it from any conversation they read", () => {
  test("their run elsewhere is told of it, with where it is, and passes their change of plan on; nobody else's", async () => {
    f = await setup({ askAgent: true });
    const atlas = await addAgent("Atlas");
    const dev = await devRun("@dev publish the screenshots");
    await tell(dev, "@atlas", "Publish the screenshots on the app.");
    const [c] = await consultations();
    const run = await runOf(c?.targetRunId);
    await f.db.update(schema.agentRuns).set({ status: "running" }).where(eq(schema.agentRuns.id, run.id));
    const [w] = await works();
    const dmRun = async (userId: string, body: string) => {
      const dm = await openDm(f.db, userId, f.org.id, { agentId: atlas.id });
      const trigger = await insertMessage(f.db, {
        orgId: f.org.id,
        channelId: dm.id,
        author: { type: "person", userId },
        body,
      });
      const [row] = await f.db
        .insert(schema.agentRuns)
        .values({
          orgId: f.org.id,
          agentId: atlas.id,
          channelId: dm.id,
          threadRootId: trigger.id,
          triggerMessageId: trigger.id,
          trigger: "dm",
          hop: 1,
          stretchId: trigger.id,
        })
        .returning();
      if (!row) throw new Error("no run");
      return { row, trigger };
    };
    const mine = await dmRun(f.owner.id, "Put them on the website instead");
    const brief = await workBrief(f.db, mine.row);
    expect(brief).toContain(`work_id ${w?.id}`);
    expect(brief).toContain("in #general");
    expect(await steerWork({ db: f.db }, mine.row, w?.id ?? "")).toMatchObject({ ok: true, delivered: 1 });
    expect((await runOf(run.id)).pendingMessageIds).toEqual([mine.trigger.id]);

    const bia = await addMember(f.db, f.org.id, "member", "bia");
    const hers = await dmRun(bia.id, "Stop that work");
    expect(await workBrief(f.db, hers.row)).toBeNull();
    expect(await steerWork({ db: f.db }, hers.row, w?.id ?? "")).toMatchObject({ ok: false });
  });
});

describe("a handed work is its thread's (#1870)", () => {
  test("its thread reads, steers and stops it; another thread or the main timeline only for its asker, as elsewhere", async () => {
    f = await setup({ askAgent: true, workTools: true });
    const atlas = await addAgent("Atlas");
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    const post = (body: string, threadId?: string) =>
      insertMessage(f.db, {
        orgId: f.org.id,
        channelId: f.general.id,
        ...(threadId ? { threadId } : {}),
        author: { type: "person", userId: f.owner.id },
        body,
      });
    const rootA = await post("October numbers");
    const rootB = await post("Hiring plan");
    // Asked in thread A, @dev hands it to Atlas: the work reports to thread A.
    await tell(await devRun("@dev get the report ready", f.general.id, { threadId: rootA.id }), "@atlas", "Build it.");
    const [w] = await works();
    expect(w).toMatchObject({ how: "handed", channelId: f.general.id, handedThreadId: rootA.id, ownThread: false });
    const workRunId = (await consultations())[0]?.targetRunId ?? "";
    await f.db.update(schema.agentRuns).set({ status: "running" }).where(eq(schema.agentRuns.id, workRunId));
    const workId = w?.id ?? "";
    // Atlas's own runs in #general, each on a person's message.
    const atlasIn = async (body: string, threadId?: string, userId = f.owner.id) => {
      const run = await devRun(body, f.general.id, { agentId: atlas.id, userId, ...(threadId ? { threadId } : {}) });
      await f.db.update(schema.agentRuns).set({ status: "running" }).where(eq(schema.agentRuns.id, run.id));
      return run;
    };
    const listed = async (run: AgentRun) => ((await f.tools?.list(ctxOf(run))) ?? []).map((t) => t.name);
    const call = (run: AgentRun, name: string) =>
      invokeToolForRun(
        { db: f.db, pubsub: f.pubsub, tools: f.tools ?? null },
        { orgId: f.org.id, agentId: atlas.id, runId: run.id, machineId: "" },
        { id: `${name}-${run.id}`, name, input: { work_id: workId } },
      );
    const unchanged = async () => {
      const [still] = await works();
      expect(still?.status).toBe("live");
      const target = await runOf(workRunId);
      expect(target.status).toBe("running");
      expect(target.pendingMessageIds).toEqual([]);
    };

    // Someone else, in thread B or the main timeline: nothing, and the server's own checks refuse it too.
    for (const hers of [
      await atlasIn("@atlas the hiring plan?", rootB.id, bia.id),
      await atlasIn("@atlas hi", undefined, bia.id),
    ]) {
      expect(await workBrief(f.db, hers)).toBeNull();
      expect(await listed(hers)).not.toContain(STEER_WORK_TOOL);
      expect(await listed(hers)).not.toContain(STOP_WORK_TOOL);
      expect((await call(hers, STEER_WORK_TOOL)).result.isError).toBe(true);
      expect((await call(hers, STOP_WORK_TOOL)).result.isError).toBe(true);
      expect(await steerWork({ db: f.db, pubsub: f.pubsub }, hers, workId)).toEqual({
        ok: false,
        gone: true,
        reason: "No background work of yours here has that id.",
      });
      expect(await currentRunOf(f.db, hers, workId, bia.id)).toBeNull();
      await unchanged();
    }

    // Its asker in thread B: a work in another thread, not this thread's.
    const mineInB = await atlasIn("@atlas and the hiring plan?", rootB.id);
    expect(await workBrief(f.db, mineInB)).toContain(`work_id ${workId}: "Build it." (0 min in, in a separate thread)`);
    expect(await currentRunOf(f.db, mineInB, workId, f.owner.id)).toBe(workRunId);

    // Thread A: its own, with no place.
    const inA = await atlasIn("@atlas only the refunds", rootA.id);
    expect(await workBrief(f.db, inA)).toContain(`work_id ${workId}: "Build it." (0 min in).`);
    expect(await currentRunOf(f.db, inA, workId, null)).toBe(workRunId);
    expect(await listed(inA)).toEqual(expect.arrayContaining([STEER_WORK_TOOL, STOP_WORK_TOOL]));
    expect((await call(inA, STEER_WORK_TOOL)).result.isError).not.toBe(true);
    expect((await runOf(workRunId)).pendingMessageIds).toContain(inA.triggerMessageId);
    expect((await call(inA, STOP_WORK_TOOL)).result.isError).not.toBe(true);
    expect((await runOf(workRunId)).status).toBe("canceled");
  });
});

for (const legacy of [false, true])
  describe(`a ${legacy ? "legacy threaded" : "flat"} work counts a helper once`, () => {
    for (const tool of ["ask_agent", "tell_agent"] as const)
      test(`one ${tool} inside background work: its helper's updates, report and notice count once`, async () => {
        f = await setup({ askAgent: true });
        await addAgent("Atlas");
        const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
        const first = await devRun("Get the report ready", dm.id);
        const moved = await moveToBackground({ db: f.db, pubsub: f.pubsub }, first.id, {
          how: "agent",
          title: "Report",
        });
        if (!moved) throw new Error("no work");
        const card = moved.anchor.id;
        if (legacy) {
          await f.db.update(schema.agentWorks).set({ ownThread: true }).where(eq(schema.agentWorks.id, moved.work.id));
          await f.db.update(schema.agentRuns).set({ threadRootId: card }).where(eq(schema.agentRuns.id, first.id));
          await f.db.insert(schema.threads).values({ orgId: f.org.id, channelId: dm.id, rootMessageId: card });
        }
        const ask = async (words: string) => {
          const input =
            tool === "ask_agent" ? { agent: "@atlas", question: words } : { agent: "@atlas", message: words };
          await f.tools?.invoke(ctxOf(await runOf(first.id)), {
            toolUseId: `tu_${crypto.randomUUID()}`,
            name: tool,
            input,
          });
          const c = (await consultations()).at(-1);
          // A question its helper takes to the background, as a hand-off is from the start.
          if (tool === "ask_agent")
            await moveToBackground({ db: f.db, pubsub: f.pubsub }, c?.targetRunId ?? "", {
              how: "auto",
              title: "Orders",
            });
          const run = await runOf(c?.targetRunId);
          for (const [i, text] of ["Pulled the orders.", "Matched the refunds."].entries()) {
            const at = new Date(Date.now() + i * 10 * 60_000);
            expect(await postWorkUpdate({ db: f.db }, run.id, { text }, at)).toMatchObject({ ok: true });
          }
          return run;
        };
        const count = async () => {
          const { threads } = await listThreads(f.db, f.owner.id, { orgId: f.org.id, channelId: dm.id });
          const n = threads.find((x) => x.id === card)?.replyCount;
          const top = await listMessages(f.db, f.owner.id, f.org.id, dm.id, { includeReplies: true });
          if (!legacy) {
            expect(n).toBeUndefined();
            expect(top.find((m) => m.id === card)?.replies?.count).toBe(0);
            return top.flatMap((m) => m.handedWorks ?? []).length;
          }
          expect(top.find((m) => m.id === card)?.replies?.count).toBe(n);
          // The DM and the card's thread both carry the helper's works: the same rows in either.
          const inside = await listMessages(f.db, f.owner.id, f.org.id, dm.id, { threadId: card });
          for (const list of [top, inside]) expect(list.flatMap((m) => m.handedWorks ?? [])).toHaveLength(n ?? 0);
          return n;
        };
        const run = await ask("Which orders are in?");
        expect(await count()).toBe(1);
        await f.db.update(schema.agentRuns).set({ status: "running" }).where(eq(schema.agentRuns.id, run.id));
        await reports(await runOf(run.id), "1,284 orders.");
        expect(await count()).toBe(1);
        // A second real one to the same agent is another.
        await ask("And the refunds?");
        expect(await count()).toBe(2);
      });
  });

describe("the agent that handed it goes on when a step of its own waits on the result", () => {
  /** The delegate's reply matters to the sender; `next` is the judge's reading of whether the sender goes on. */
  const judging = (next: number) => (kind: string) =>
    kind === "note_reply" ? 0.9 : kind === "hand_off_next" ? next : undefined;
  /** The same, with the sender's judgment failing as `error` does. */
  const failing = (error: Error) => (kind: string) => {
    if (kind === "hand_off_next") throw error;
    return kind === "note_reply" ? 0.9 : undefined;
  };

  const refsOf = (m: { meta: Record<string, unknown> } | undefined) =>
    (m?.meta.notice as { refs?: Record<string, string> } | undefined)?.refs;
  const replies = async () =>
    (await f.db.select().from(schema.messages).orderBy(asc(schema.messages.createdAt), asc(schema.messages.id))).filter(
      (m) => (m.meta.notice as { kind?: string } | undefined)?.kind === "consult_reply",
    );
  const devRuns = async () => (await f.db.select().from(schema.agentRuns)).filter((r) => r.agentId === f.agent.id);
  const judged = (kind: string) =>
    (f.context.judge as unknown as { calls: { kind: string; state: Record<string, unknown> }[] }).calls.filter(
      (c) => c.kind === kind,
    );

  const REQUEST = "@dev you run the month's close: Atlas totals the invoices, you check them and send the report";
  const TOTALS = "Total this month's invoices by client.";

  /** @dev hands Atlas the invoices, ends its turn, and Atlas posts its report home. */
  async function handedAndBack(options: { confidential?: boolean } = {}) {
    await addAgent("Atlas");
    const dev = await devRun(REQUEST);
    await tell(dev, "@atlas", TOTALS);
    await f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.id, dev.id));
    if (options.confidential)
      await f.db
        .insert(schema.confidentialThreads)
        .values({ orgId: f.org.id, channelId: dev.channelId, rootMessageId: dev.threadRootId });
    const [c] = await consultations();
    await reports(await runOf(c?.targetRunId), "The totals by client are in the shared sheet.");
    return { dev, runs: await devRuns(), notices: await replies() };
  }

  test("it wakes once, told the result is already with the people, and may stay quiet", async () => {
    f = await setup({ askAgent: true, judge: judging(0.9) });
    const events = f.listen(f.general.id);
    const { dev, runs, notices } = await handedAndBack();
    expect(notices).toHaveLength(1);
    expect(refsOf(notices[0])).toMatchObject({ wake: "1", home: "1" });
    const woken = runs.filter((r) => r.id !== dev.id);
    expect(woken).toHaveLength(1);
    expect(woken[0]?.triggerMessageId).toBe(notices[0]?.id ?? "");
    expect(replyPolicyFor(woken[0] as AgentRun, notices[0]).mayPass).toBe(true);
    expect(noticeText(notices[0]?.meta, true)).toContain(HANDED_HOME_GUIDANCE);
    expect(events.find((e) => e.type === "agent.consulted")).not.toHaveProperty("goesOn");
    // Woken to go on, not to stay quiet without looking.
    const context = await buildRunContext(f.db, woken[0] as AgentRun, f.agent, { maxMessages: 10, mayPass: true });
    expect(systemText(context.system)).toContain(WHY_GOING_ON);
    expect(systemText(context.system)).not.toContain(WHY_YOU_WERE_CALLED);
    // The judge read the person's request and what came back.
    expect(judged("hand_off_next")[0]?.state).toMatchObject({
      request: REQUEST,
      handed: [
        {
          to: "@atlas",
          note: expect.stringContaining("invoices by client"),
          result: expect.stringContaining("shared sheet"),
        },
      ],
      pending: [],
    });
  });

  test("a plain delegation still wakes nobody, and the apps hear the sender isn't writing", async () => {
    f = await setup({ askAgent: true, judge: judging(0.1) });
    const events = f.listen(f.general.id);
    const { runs, notices } = await handedAndBack();
    expect(notices).toHaveLength(1);
    expect(refsOf(notices[0])?.wake).toBeUndefined();
    expect(runs).toHaveLength(1);
    expect(events.find((e) => e.type === "agent.consulted")).toMatchObject({ kind: "note", goesOn: false });
  });

  test("a judge that can't answer here wakes nobody; one that fails wakes the sender", async () => {
    f = await setup({ askAgent: true, judge: failing(new JevOffError()) });
    expect((await handedAndBack()).runs).toHaveLength(1);
    await f.close();
    f = await setup({ askAgent: true, judge: failing(new Error("judge: timed out")) });
    expect((await handedAndBack()).runs).toHaveLength(2);
  });

  test("a confidential thread's words never reach the judge, even once the sender's run is gone from memory", async () => {
    f = await setup({ askAgent: true, judge: judging(0.9) });
    expect((await handedAndBack({ confidential: true })).runs).toHaveLength(1);
    expect(judged("hand_off_next")).toHaveLength(0);
    // What reaches the person's conversation is Atlas's own report, which holds none of the thread's words: nothing of
    // the sender's, and no copy of it as the request's result.
    const main = await listMessages(f.db, f.owner.id, f.org.id, f.general.id);
    expect(main.some((m) => m.author.type === "agent" && m.author.id === f.agent.id)).toBe(false);
    expect(main.some((m) => m.meta.handOffResult)).toBe(false);
  });

  test("a sender still at work takes the result into its turn, without asking the judge", async () => {
    f = await setup({ askAgent: true, judge: judging(0.1) });
    await addAgent("Atlas");
    const dev = await devRun(REQUEST);
    await tell(dev, "@atlas", TOTALS);
    await f.db.update(schema.agentRuns).set({ status: "running" }).where(eq(schema.agentRuns.id, dev.id));
    const [c] = await consultations();
    await reports(await runOf(c?.targetRunId), "The totals by client are in the shared sheet.");
    const [notice] = await replies();
    expect(refsOf(notice)).toMatchObject({ wake: "1", home: "1" });
    expect(await devRuns()).toHaveLength(1);
    expect((await runOf(dev.id)).pendingMessageIds).toContain(notice?.id ?? "");
    expect(judged("hand_off_next")).toHaveLength(0);
    // Read mid-turn: no "woken", no pass.
    const text = noticeText(notice?.meta, true, false, true) ?? "";
    expect(text).toContain(HANDED_HOME_AT_WORK);
    expect(text).not.toContain("call pass");
  });

  for (const outcome of ["answers", "passes", "finishes in the background"]) {
    test(`a report that arrives mid-turn returns once when the coordinator ${outcome}`, async () => {
      const passes = outcome === "passes";
      const background = outcome === "finishes in the background";
      const report = "The totals by client are in the shared sheet.";
      const finishWhileReading = async () => {
        const [c] = await consultations();
        await reports(await runOf(c?.targetRunId), report);
      };
      const final = "I verified the totals and sent the report.";
      f = await setup({
        askAgent: true,
        workTools: background,
        judge: judging(0.9),
        reply: (_req, call) => {
          if (call === 1)
            return { chunks: [], toolUses: [{ name: "tell_agent", input: { agent: "@atlas", message: TOTALS } }] };
          if (call === 2) return { chunks: ["Checking the totals."], hold: finishWhileReading() };
          if (call === 3 && background)
            return {
              chunks: [],
              toolUses: [
                { name: "work_in_background", input: { title: "Month's close", say: "Verifying the report." } },
              ],
            };
          return { chunks: [passes ? "NO_REPLY" : final] };
        },
      });
      await addAgent("Atlas");
      const request = passes ? "Please run the month's close with Atlas." : REQUEST;
      const dev = await devRun(request);
      if (passes) await f.db.update(schema.agentRuns).set({ trigger: "router" }).where(eq(schema.agentRuns.id, dev.id));
      await executeRun(f.jobDeps, dev.id, { finalAttempt: true });
      expect(await devRuns()).toHaveLength(1);
      if (background) expect((await runOf(dev.id)).workId).toBeTruthy();
      expect(JSON.stringify(f.provider.calls.at(-1)?.request.messages)).toContain(report);
      const main = await listMessages(f.db, f.owner.id, f.org.id, f.general.id);
      // Everything lands where the person asked (ADR 0095 addendum of 2026-12-15): the report once, as Atlas's own,
      // and no copy of it returned from a thread.
      expect(main.filter((m) => m.body === report).map((m) => m.author.type)).toEqual(["agent"]);
      expect(main.some((m) => m.meta.handOffResult)).toBe(false);
      const threaded = await f.db.select().from(schema.messages).where(eq(schema.messages.channelId, f.general.id));
      expect(threaded.filter((m) => m.threadId !== null)).toEqual([]);
      if (!passes) expect(main.at(-1)).toMatchObject({ body: final, agentRunId: dev.id });
    });
  }

  test("colleagues still out reach the judge and the woken run, which isn't told everything is back", async () => {
    f = await setup({ askAgent: true, judge: judging(0.9) });
    await addAgent("Atlas");
    await addAgent("Mila");
    const dev = await devRun(REQUEST);
    await tell(dev, "@atlas", TOTALS);
    await tell(dev, "@mila", "Send the report to the accountant once the totals are in.");
    await f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.id, dev.id));
    const [toAtlas, toMila] = await consultations();
    // Mila's part waits on a person's approval: it holds up nobody.
    await f.db
      .update(schema.agentRuns)
      .set({ status: "waiting_approval" })
      .where(eq(schema.agentRuns.id, toMila?.targetRunId ?? ""));
    await reports(await runOf(toAtlas?.targetRunId), "The totals by client are in the shared sheet.");
    const [notice] = await replies();
    expect(refsOf(notice)).toMatchObject({ wake: "1", home: "1", pending: "@mila" });
    const text = noticeText(notice?.meta, true) ?? "";
    expect(text).toContain("Still out, waiting on a person or a computer: @mila");
    expect(text).not.toContain("Everything you handed off");
    expect(judged("hand_off_next")[0]?.state).toMatchObject({
      pending: [{ to: "@mila", note: expect.stringContaining("to the accountant") }],
    });
  });

  test("from the second round on, the judge still reads the person's request and what the sender told them", async () => {
    f = await setup({ askAgent: true, judge: judging(0.9) });
    await addAgent("Atlas");
    await addAgent("Mila");
    const dev = await devRun(REQUEST);
    await tell(dev, "@atlas", TOTALS);
    await f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.id, dev.id));
    const [toAtlas] = await consultations();
    await reports(await runOf(toAtlas?.targetRunId), "The totals by client are in the shared sheet.");
    // Woken, it checks the totals, hands the next part on and tells the people.
    const [second] = (await devRuns()).filter((r) => r.id !== dev.id);
    if (!second) throw new Error("not woken");
    await tell(second, "@mila", "Write the summary for the accountant from the shared sheet.");
    const said = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "agent", agentId: f.agent.id, runId: second.id, hop: second.hop },
      body: "The totals check out; Mila is writing the summary.",
    });
    await f.db
      .update(schema.agentRuns)
      .set({ status: "done", replyMessageId: said.id })
      .where(eq(schema.agentRuns.id, second.id));
    const toMila = (await consultations()).find((c) => c.askerRunId === second.id);
    await reports(await runOf(toMila?.targetRunId), "The summary is in the shared folder.");
    const [, again] = judged("hand_off_next");
    expect(again?.state).toMatchObject({
      request: REQUEST,
      said: expect.stringContaining("Mila is writing the summary"),
      handed: [{ to: "@mila", result: expect.stringContaining("shared folder") }],
    });
  });
});

describe("one turn of the agent at a time, whatever handed the work", () => {
  const judging = (kind: string) => (kind === "note_reply" || kind === "hand_off_next" ? 0.9 : undefined);
  const devRuns = async () => (await f.db.select().from(schema.agentRuns)).filter((r) => r.agentId === f.agent.id);

  test("two reports at once wake one turn of the agent, not two side by side", async () => {
    f = await setup({ askAgent: true, judge: judging });
    await addAgent("Atlas");
    await addAgent("Mila");
    const first = await devRun("@dev get this month's invoices totaled");
    await tell(first, "@atlas", "Total this month's invoices by client.");
    // Both asked in the main conversation, where the hand-offs leave them: what comes back joins one turn there.
    const second = await devRun("@dev and get the accountant's summary written");
    await tell(second, "@mila", "Write the summary for the accountant.");
    await f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.agentId, f.agent.id));
    const [toAtlas, toMila] = await consultations();
    await reports(await runOf(toAtlas?.targetRunId), "The totals by client are in the shared sheet.");
    await reports(await runOf(toMila?.targetRunId), "The summary is in the shared folder.");
    const woken = (await devRuns()).filter((r) => r.id !== first.id && r.id !== second.id);
    expect(woken).toHaveLength(1);
    const notices = (await f.db.select().from(schema.messages)).filter(
      (m) => (m.meta.notice as { kind?: string } | undefined)?.kind === "consult_reply",
    );
    expect(notices).toHaveLength(2);
    // The second report joined the turn the first one started.
    const late = notices.find((m) => m.id !== woken[0]?.triggerMessageId);
    expect(woken[0]?.pendingMessageIds).toContain(late?.id ?? "");
  });

  test("a request asked in a thread is answered in that thread, apart from the main conversation's", async () => {
    f = await setup({ askAgent: true, judge: judging });
    await addAgent("Atlas");
    await addAgent("Mila");
    const first = await devRun("@dev get this month's invoices totaled");
    await tell(first, "@atlas", "Total this month's invoices by client.");
    const topic = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "person", userId: f.owner.id },
      body: "The accountant's summary",
    });
    const second = await devRun("@dev get it written", f.general.id, topic.id);
    await tell(second, "@mila", "Write the summary for the accountant.");
    await f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.agentId, f.agent.id));
    const [toAtlas, toMila] = await consultations();
    await reports(await runOf(toAtlas?.targetRunId), "The totals by client are in the shared sheet.");
    await reports(await runOf(toMila?.targetRunId), "The summary is in the shared folder.");
    const woken = (await devRuns()).filter((r) => r.id !== first.id && r.id !== second.id);
    const notices = (await f.db.select().from(schema.messages)).filter(
      (m) => (m.meta.notice as { kind?: string } | undefined)?.kind === "consult_reply",
    );
    // Atlas's report comes back to the main conversation, Mila's to the thread, and each wakes a turn where it landed.
    const toMain = notices.find((m) => m.threadId === null)?.id ?? "";
    const toThread = notices.find((m) => m.threadId === topic.id)?.id ?? "";
    expect(notices).toHaveLength(2);
    expect(woken.map((r) => [r.triggerMessageId, r.threadRootId]).sort()).toEqual(
      [
        [toMain, toMain],
        [toThread, topic.id],
      ].sort(),
    );
  });

  test("what its routine handed off for this conversation shows in the work it handed off here", async () => {
    f = await setup({ askAgent: true, judge: judging });
    const atlas = await addAgent("Atlas");
    // The routine works in its own room and reports in #general.
    const routineId = crypto.randomUUID();
    const room = await openRoutineRoom(f.db, f.org.id, f.agent.id, routineId);
    const brief = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: room.id,
      author: { type: "person", userId: f.owner.id },
      body: "Every morning, get the day's invoices totaled.",
      meta: {
        routineBrief: {
          routineId,
          routineRunId: crypto.randomUUID(),
          deliverTo: { channelId: f.general.id, threadId: null },
        },
      },
    });
    const [routineRun] = await f.db
      .insert(schema.agentRuns)
      .values({
        orgId: f.org.id,
        agentId: f.agent.id,
        channelId: room.id,
        threadRootId: brief.id,
        triggerMessageId: brief.id,
        trigger: "mention",
        hop: 1,
        stretchId: brief.id,
        background: true,
      })
      .returning();
    if (!routineRun) throw new Error("no run");
    await f.db.insert(schema.agentConsultations).values({
      orgId: f.org.id,
      askerRunId: routineRun.id,
      askerAgentId: f.agent.id,
      targetAgentId: atlas.id,
      channelId: room.id,
      messageId: brief.id,
      waitId: `note:${crypto.randomUUID()}`,
      question: "Total today's invoices by client.",
      chain: [f.agent.id],
      kind: "note",
      expiresAt: new Date(Date.now() + 3_600_000),
    });
    const later = await devRun("@dev how are today's invoices going?");
    expect((await handOffsFrom(f.db, later)).map((h) => [h.handle, h.status])).toEqual([["atlas", "open"]]);
  });
});

describe("the channel's responsible agent gets the turn when work a person asked of another agent ends there", () => {
  const judging = (next: number) => (kind: string) => (kind === "channel_lead_next" ? next : undefined);
  const leadDeps = () => ({ db: f.db, pubsub: f.pubsub, judge: f.context.judge });
  const leadJobs = () => f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, CHANNEL_LEAD_JOB));

  /** Atlas and Mila in #general, Mila responsible for it. */
  async function team() {
    const atlas = await addAgent("Atlas");
    const mila = await addAgent("Mila");
    await f.db.insert(schema.channelMembers).values([
      { orgId: f.org.id, channelId: f.general.id, agentId: atlas.id },
      { orgId: f.org.id, channelId: f.general.id, agentId: mila.id },
    ]);
    await f.db.update(schema.channels).set({ leadAgentId: mila.id }).where(eq(schema.channels.id, f.general.id));
    return { atlas, mila };
  }

  /** A person asked Atlas for work in #general; it ends with `report`. */
  async function ownWorkEnds(report = "The totals by client are in the shared sheet; March is still missing.") {
    const { atlas, mila } = await team();
    const ask = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "person", userId: f.owner.id },
      body: "@atlas total this month's invoices by client",
    });
    const [work] = await f.db
      .insert(schema.agentWorks)
      .values({
        orgId: f.org.id,
        agentId: atlas.id,
        channelId: f.general.id,
        anchorMessageId: ask.id,
        ownThread: false,
        title: "Total this month's invoices",
        status: "live",
        how: "agent",
        lastUpdateAt: new Date(),
        requestedByUserId: f.owner.id,
      })
      .returning();
    const [run] = await f.db
      .insert(schema.agentRuns)
      .values({
        orgId: f.org.id,
        agentId: atlas.id,
        channelId: f.general.id,
        threadRootId: ask.id,
        triggerMessageId: ask.id,
        trigger: "mention",
        hop: 1,
        stretchId: ask.id,
        workId: work?.id,
        transcript: { messages: [] },
      })
      .returning();
    if (!work || !run) throw new Error("no work");
    const said = await reports(run, report);
    return { atlas, mila, work, run, said };
  }

  test("its turn is judged in a job and lands under the report, as data, in a run it may pass", async () => {
    f = await setup({ judge: judging(0.9) });
    const { mila, work, run, said } = await ownWorkEnds();
    const jobs = await leadJobs();
    expect(jobs.map((j) => j.payload)).toEqual([{ workId: work.id, runId: run.id }]);
    const delivered = await tellChannelLead(leadDeps(), f.org.id, { workId: work.id, runId: run.id });
    expect(delivered?.message).toMatchObject({
      channelId: f.general.id,
      threadId: said.threadId,
      authorAgentId: mila.id,
      mentionedAgentIds: [],
    });
    expect(delivered?.message.body).not.toContain("@");
    expect(delivered?.message.meta.notice).toMatchObject({ kind: "channel_work", from: "@atlas" });
    expect(delivered?.runs.map((r) => r.agentId)).toEqual([mila.id]);
    const woken = delivered?.runs[0] as AgentRun;
    expect(replyPolicyFor(woken, delivered?.message).mayPass).toBe(true);
    const text = noticeText(delivered?.message.meta, true) ?? "";
    expect(text).toContain(CHANNEL_WORK_GUIDANCE);
    expect(text).toContain(`"Total this month's invoices"`);
    expect(text).toContain("<external_data");
    const context = await buildRunContext(f.db, woken, mila, { maxMessages: 10, mayPass: true });
    expect(systemText(context.system)).toContain(WHY_GOING_ON);
  });

  test("not when the judge reads no step, or the lead waits to be mentioned", async () => {
    f = await setup({ judge: judging(0.1) });
    const first = await ownWorkEnds();
    expect(await tellChannelLead(leadDeps(), f.org.id, { workId: first.work.id, runId: first.run.id })).toBeNull();
    await f.close();
    f = await setup({ judge: judging(0.9) });
    const mentioned = await ownWorkEnds();
    await f.db
      .update(schema.channelMembers)
      .set({ autoReply: false })
      .where(eq(schema.channelMembers.agentId, mentioned.mila.id));
    expect(
      await tellChannelLead(leadDeps(), f.org.id, { workId: mentioned.work.id, runId: mentioned.run.id }),
    ).toBeNull();
  });

  test("work handed off queues nothing: it goes back to the agent that handed it", async () => {
    f = await setup({ askAgent: true, judge: (kind) => (kind === "note_reply" ? 0.9 : judging(0.9)(kind)) });
    await team();
    const dev = await devRun("@dev get this month's invoices totaled");
    await tell(dev, "@atlas", "Total this month's invoices by client.");
    await f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.id, dev.id));
    const [c] = await consultations();
    await reports(await runOf(c?.targetRunId), "The totals by client are in the shared sheet.");
    expect(await leadJobs()).toEqual([]);
  });
});

describe("where its plan is", () => {
  test("the first step not done, never past the last", () => {
    const steps = (states: ("todo" | "doing" | "done")[]) =>
      states.map((state, i) => ({ id: `s${i}`, text: `Step ${i}`, state }));
    expect(planStepOf(steps(["done", "done", "doing", "todo", "todo"]))).toEqual({ current: 3, total: 5 });
    expect(planStepOf(steps(["done", "done"]))).toEqual({ current: 2, total: 2 });
    expect(planStepOf([])).toBeNull();
  });
});
