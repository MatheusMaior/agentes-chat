import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { eq, schema, sql } from "@agenteschat/db";
import type { ModelRequest } from "@agenteschat/providers";
import {
  type AgentProposalCard,
  type AgentRun,
  addChannelMember,
  addRunStep,
  agentProposalOf,
  agentStatuses,
  type CardDelegate,
  cancelRun,
  comesBackHere,
  continueRun,
  createAgent,
  createAgentRuns,
  createChannel,
  createFakeJudge,
  createOrganization,
  createPassToolSource,
  createSetupToolSource,
  createToolGateway,
  drainOutbox,
  endWork,
  enqueue,
  FOLLOW_UP_TOOL,
  followUpWork,
  insertMessage,
  invokeToolForRun,
  isCatchUp,
  markThreadConfidential,
  moveRun,
  notifyMessage,
  pendingReturns,
  RUN_STALE_MS,
  recoverStaleRuns,
  releaseHeldInbox,
  releaseInbox,
  removeChannelMember,
  runAuthority,
  STEER_WORK_TOOL,
  type SteerMessage,
  setRightHandApprovals,
  setWorkThread,
  steeredByOthers,
  steerWork,
  sweepEndedInboxes,
  WORK_FOLLOW_UP_JOB,
  whileHeld,
  withJudgeFallback,
  workBrief,
  workView,
} from "../src";
import { PASSED_ON_NOTE, renderSteered } from "../src/live-steer";
import { noticeText } from "../src/notices";
import { takeInbox } from "../src/run-inbox";
import { deliverNoticeToRun } from "../src/run-resume";
import { addMember, answerSteering, type Fixture, setup } from "./fixtures";
import { lastText, TRANSCRIPT, workHelpers, workIdOf } from "./work-fixtures";

/**
 * What people pass on to a work while it runs, and what its end owes them: the follow-up, the returns, the reports.
 */

setDefaultTimeout(30_000);

let f: Fixture;

afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const { deps, ask, runs, works, messages, working, moved, replyHere, runById, finishRun } = workHelpers(() => f);

// A work already in flight during rollout still owns the thread people were following.
async function legacyWork(run: AgentRun) {
  const out = await moved(run, { title: "Painel" });
  await f.db.update(schema.agentWorks).set({ ownThread: true }).where(eq(schema.agentWorks.id, out.work.id));
  await f.db.update(schema.agentRuns).set({ threadRootId: out.anchor.id }).where(eq(schema.agentRuns.id, run.id));
  return out;
}

const followUpJobs = () => f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, WORK_FOLLOW_UP_JOB));

const followUpNotices = async () =>
  (await messages()).filter((m) => (m.meta.notice as { kind?: string } | undefined)?.kind === "work_follow_up");

type FollowUpInput = { workId: string; runId: string; messageIds: string[] };

/** What the work's executor does when it reads its inbox between steps: the message leaves it, a step records it. */
async function readByWork(run: AgentRun, messageId: string) {
  await f.db.update(schema.agentRuns).set({ pendingMessageIds: [] }).where(eq(schema.agentRuns.id, run.id));
  await addRunStep(f.db, run, "context", { steeredMessageIds: [messageId] });
}

/** A member who writes in #general. */
async function member(name: string) {
  const user = await addMember(f.db, f.org.id, "member", name);
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: user.id });
  return user;
}

/** The owner's work running a migration, a person's reply turn in its thread passing their message on to it. */
async function passedOn(body = "depois posta o resumo no #time", by = f.owner.id) {
  const run = await working("@dev roda a migração da cobrança");
  const { work, anchor } = await moved(run, { title: "Migração da cobrança" });
  const reply = await workingAs(by, body, anchor.id);
  expect(await steerWork({ db: f.db }, reply, work.id)).toMatchObject({ ok: true });
  await finishRun(reply.id);
  return { run, work, anchor, reply, asked: reply.triggerMessageId };
}

/** `working`, for another person. */
async function workingAs(userId: string, body: string, threadId?: string): Promise<AgentRun> {
  const before = new Set((await runs()).map((r) => r.id));
  await ask(body, threadId, userId);
  const run = (await runs()).find((r) => !before.has(r.id));
  if (!run) throw new Error("no run started");
  return finishRun(run.id, { status: "running", startedAt: new Date(), heartbeatAt: new Date() });
}

const FOLLOW_UP_HEAD = "While it ran, these messages were passed on to it";

const steerTo = (req: ModelRequest) => ({
  chunks: [],
  toolUses: [{ name: STEER_WORK_TOOL, input: { work_id: workIdOf(req) } }],
});

/** The owner's next step, then a second line that joins their reply turn's inbox (not a run's trigger), passed on. */
async function twoPassedOn(anchorId: string, workId: string) {
  const reply = await workingAs(f.owner.id, "depois posta o resumo no #time", anchorId);
  const extra = await ask("e manda o link pro cliente também", anchorId);
  expect((await runById(reply.id))?.pendingMessageIds).toEqual([extra.id]);
  expect(await steerWork({ db: f.db }, (await runById(reply.id)) as AgentRun, workId)).toMatchObject({ delivered: 2 });
  await finishRun(reply.id);
  return [reply.triggerMessageId, extra.id].sort();
}

const jobIds = async () => [...(((await followUpJobs())[0]?.payload.messageIds ?? []) as string[])].sort();

const jobInput = async () => (await followUpJobs())[0]?.payload as FollowUpInput;

/** A report about a change passed on via the main timeline. A read and an answer are separate facts. */
async function reportedChanges({ read = true, count = 1 } = {}) {
  const run = await working("@dev ajusta o roteiro da campanha");
  const { work, anchor } = await moved(run, { title: "Roteiro" });
  const first = await replyHere(anchor.id, "Tira a frase sobre o prazo da abertura");
  const reply = (await runs()).find((r) => r.triggerMessageId === first.id);
  if (!reply) throw new Error("missing reply turn");
  const changes = [first];
  for (let i = 1; i < count; i++) {
    const body = i === 1 ? "E manda a versão final para a equipe" : `Confere a cena ${i} também`;
    changes.push(await replyHere(anchor.id, body));
  }
  expect(await steerWork({ db: f.db }, (await runById(reply.id)) as AgentRun, work.id)).toMatchObject({
    delivered: count,
  });
  await finishRun(reply.id);
  if (read) for (const change of changes) await readByWork(run, change.id);
  const report = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    threadId: null,
    author: { type: "agent", agentId: run.agentId, runId: run.id, hop: run.hop },
    body: "Retirei a frase sobre o prazo da abertura do roteiro.",
    meta: { workEnd: { id: work.id, status: "done" } },
  });
  await endWork(deps(), await finishRun(run.id, { replyMessageId: report.id }), "done");
  const end = await jobInput();
  expect(end.messageIds).toHaveLength(count);
  return { run, work, report, first, second: changes[1], end };
}

test("a change already addressed in the visible report gets no second reply, even after a job retry", async () => {
  f = await setup({ workTools: true });
  const { first, end, report } = await reportedChanges();
  const judge = createFakeJudge(() => 0.99);
  expect(await followUpWork({ ...deps(), context: { ...f.context, judge } }, f.org.id, end)).toEqual([]);
  expect(await followUpWork({ ...deps(), context: { ...f.context, judge } }, f.org.id, end)).toEqual([]);
  expect(judge.calls.map((c) => c.state)).toEqual([{ report: report.body, requests: { request1: first.body } }]);
  expect(await followUpWork(deps(), f.org.id, end)).toEqual([]);
  expect(await followUpNotices()).toHaveLength(0);
  const steps = await f.db.select().from(schema.agentRunSteps).where(eq(schema.agentRunSteps.runId, end.runId));
  expect(
    steps.some(
      (s) => s.data.reportMessageId === report.id && (s.data.workReportAnswered as string[]).includes(first.id),
    ),
  ).toBe(true);
});

test("a partial report still owes the change it did not address and names only that request", async () => {
  f = await setup({ workTools: true });
  const { first, second, end } = await reportedChanges({ count: 2 });
  const judge = createFakeJudge((_, id) => (id === "request1" ? 1 : 0.7));
  const [notice] = await followUpWork({ ...deps(), context: { ...f.context, judge } }, f.org.id, end);
  expect(notice?.meta.notice).toMatchObject({ refs: { asks: second?.id } });
  expect(JSON.stringify(notice?.meta.notice)).not.toContain(first.id);
  expect(await followUpWork(deps(), f.org.id, end)).toEqual([]);
  expect(await followUpNotices()).toHaveLength(1);
});

test("an uncalibrated yes after a judge outage cannot cancel a person's pending request", async () => {
  f = await setup({ workTools: true });
  const { first, end } = await reportedChanges();
  const fallback = createFakeJudge(() => 1);
  const judge = withJudgeFallback({ name: "jev", ask: async () => Promise.reject(new Error("timeout")) }, fallback);
  const [notice] = await followUpWork({ ...deps(), context: { ...f.context, judge } }, f.org.id, end);
  expect(notice?.meta.notice).toMatchObject({ refs: { asks: first.id } });
  expect(fallback.calls).toHaveLength(0);
});

for (const count of [8, 9]) {
  test(`coverage checks a batch of ${count} corrections in full or leaves the entire batch owed`, async () => {
    f = await setup({ workTools: true });
    const { end } = await reportedChanges({ count });
    const judge = createFakeJudge(() => 0.95);
    const notices = await followUpWork({ ...deps(), context: { ...f.context, judge } }, f.org.id, end);
    if (count === 8) {
      expect(judge.calls).toHaveLength(1);
      expect(Object.keys(judge.calls[0]?.questions ?? {})).toHaveLength(8);
      expect(notices).toHaveLength(0);
    } else {
      expect(judge.calls).toHaveLength(0);
      expect(notices).toHaveLength(1);
      const notice = notices[0]?.meta.notice as { refs: { asks: string } };
      expect(notice.refs.asks.split(",").sort()).toEqual([...end.messageIds].sort());
    }
  });
}

test("the whole request and report reach the judge at both text limits, including their last words", async () => {
  f = await setup({ workTools: true });
  const { first, report, end } = await reportedChanges();
  const request = "Sem narração.".padStart(2_000, "a");
  const answer = "Retirei a narração.".padStart(12_000, "b");
  await f.db.update(schema.messages).set({ body: request }).where(eq(schema.messages.id, first.id));
  await f.db.update(schema.messages).set({ body: answer }).where(eq(schema.messages.id, report.id));
  const judge = createFakeJudge(() => 1);
  expect(await followUpWork({ ...deps(), context: { ...f.context, judge } }, f.org.id, end)).toEqual([]);
  expect(judge.calls.map((c) => c.state)).toEqual([{ report: answer, requests: { request1: request } }]);
});

for (const scenario of [
  "unread",
  "edited",
  "long request",
  "long report",
  "withdrawn report",
  "judge unavailable",
  "thread changed",
  "low confidence",
  "edited report",
  "attachment",
  "private source",
  "edit during review",
] as const) {
  test(`a change stays owed with no reliable proof of an answer (${scenario})`, async () => {
    f = await setup({ workTools: true });
    const { first, end, report, work, run } = await reportedChanges({ read: scenario !== "unread" });
    if (scenario === "long request" || scenario === "long report") {
      const request = scenario === "long request";
      await f.db
        .update(schema.messages)
        .set({ body: "a".repeat(request ? 2_001 : 12_001) })
        .where(eq(schema.messages.id, request ? first.id : report.id));
    }
    if (scenario === "edited report")
      await f.db.update(schema.messages).set({ editedAt: new Date() }).where(eq(schema.messages.id, report.id));
    if (scenario === "attachment") {
      const source = (await messages()).find((m) => m.id === first.id);
      await f.db
        .update(schema.messages)
        .set({ meta: { ...source?.meta, artifacts: [{ id: crypto.randomUUID(), version: 1 }] } })
        .where(eq(schema.messages.id, first.id));
    }
    if (scenario === "private source")
      await f.db.transaction((tx) =>
        markThreadConfidential(tx, {
          orgId: run.orgId,
          channelId: run.channelId,
          rootId: run.threadRootId,
        }),
      );
    if (scenario === "edited")
      await f.db
        .update(schema.messages)
        .set({ editedAt: new Date(), body: "Confere o encerramento também" })
        .where(eq(schema.messages.id, first.id));
    if (scenario === "thread changed")
      await f.db
        .update(schema.messages)
        .set({ threadId: work.anchorMessageId })
        .where(eq(schema.messages.id, first.id));
    const judge = createFakeJudge(() => (scenario === "low confidence" ? 0.94 : 1));
    if (scenario === "judge unavailable")
      judge.ask = async () => {
        throw new Error("offline");
      };
    if (scenario === "withdrawn report" || scenario === "edit during review") {
      const ask = judge.ask;
      judge.ask = async (req) => {
        const result = await ask(req);
        if (scenario === "withdrawn report")
          await f.db.update(schema.messages).set({ deletedAt: new Date() }).where(eq(schema.messages.id, report.id));
        else
          await f.db
            .update(schema.messages)
            .set({ body: "Troca o título também", editedAt: new Date() })
            .where(eq(schema.messages.id, first.id));
        return result;
      };
    }
    const [notice] = await followUpWork({ ...deps(), context: { ...f.context, judge } }, f.org.id, end);
    expect(notice?.meta.notice).toMatchObject({ refs: { asks: first.id } });
    expect(judge.calls).toHaveLength(
      ["withdrawn report", "edit during review", "low confidence"].includes(scenario) ? 1 : 0,
    );
  });
}

test("a work that read what its asker passed on to it gets one run where it reports, that answers it before it may pass", async () => {
  f = await setup({
    workTools: true,
    toolSources: [createPassToolSource()],
    reply: (req) => {
      const said = lastText(req);
      if (said.includes("Not passed")) return { chunks: ["As notas e o resumo já estão no relatório acima."] };
      if (said.includes(FOLLOW_UP_HEAD))
        return { chunks: [], toolUses: [{ name: "pass", input: { reason: "a work já fez" } }] };
      if (said.includes(PASSED_ON_NOTE))
        return { chunks: ["Migração feita, notas escritas e resumo postado no #time."] };
      if (said.includes("posta o resumo")) return steerTo(req);
      if (said.includes("Passed on")) return { chunks: ["Passei para o trabalho: ele faz isso ao terminar."] };
      return { chunks: ["Não sei."] };
    },
  });
  const run = await working("@dev roda a migração da cobrança");
  // Some steps into it: what it reads from now on comes while it works, not with its ask.
  await f.db.update(schema.agentRuns).set({ turns: 1 }).where(eq(schema.agentRuns.id, run.id));
  const { work, anchor } = await moved(run, { title: "Migração da cobrança" });
  // The work's own job is driven by the test: the reply turn runs first.
  await f.db.delete(schema.outbox).where(eq(schema.outbox.kind, "agent_run.execute"));
  const steering = answerSteering(f, run);
  const asked = await ask("depois escreve as notas da versão e posta o resumo no #time", anchor.id);
  await drainOutbox(f.db, f.handlers);
  steering.close();
  expect((await runById(run.id))?.pendingMessageIds).toEqual([asked.id]);
  expect((await messages()).find((m) => m.id === asked.id)?.meta).toMatchObject({
    steeredWorkIds: [work.id],
    steeredRunIds: [run.id],
  });

  // The work reads it as part of its job, reports home, and its end follows it up once.
  await enqueue(f.db, {
    orgId: f.org.id,
    kind: "agent_run.execute",
    payload: { runId: run.id },
    dedupeKey: `agent_run.execute:${run.id}:again`,
  });
  await drainOutbox(f.db, f.handlers);
  const requests = f.provider.calls.map((c) => lastText(c.request));
  expect(requests.find((r) => r.includes(PASSED_ON_NOTE))).toContain("depois escreve as notas da versão");
  expect((await works())[0]).toMatchObject({ status: "done" });
  expect((await followUpJobs()).map((j) => j.payload)).toEqual([
    { workId: work.id, runId: run.id, messageIds: [asked.id] },
  ]);

  // Where the work reported, for its asker: it read their words, by id, and the report; its pass was refused until it
  // answered them.
  const [notice] = await followUpNotices();
  expect(notice).toMatchObject({ channelId: f.general.id, threadId: null, authorAgentId: f.agent.id });
  expect(notice?.body.length).toBeLessThan(100);
  expect(notice?.meta.notice).toMatchObject({
    refs: {
      workId: work.id,
      endRunId: run.id,
      personId: f.owner.id,
      title: "Migração da cobrança",
      asks: asked.id,
    },
  });
  const followUp = (await runs()).find((r) => r.triggerMessageId === notice?.id);
  if (!followUp) throw new Error("no follow-up run");
  expect(await runAuthority(f.db, followUp)).toEqual({ kind: "person", personId: f.owner.id });
  const calls = f.provider.calls.map((c) => c.request);
  const read = calls.map(lastText).find((r) => r.includes(FOLLOW_UP_HEAD)) ?? "";
  expect(read).toContain("Migração da cobrança");
  expect(read).toContain(`(message ${asked.id}) [ana]: depois escreve as notas da versão`);
  expect(read).toContain("Combine the outstanding answers in one reply here");
  expect(read).toContain("pass is refused until each has your answer");
  const woken = calls.find((r) => lastText(r).includes(FOLLOW_UP_HEAD));
  expect(JSON.stringify(woken)).toContain("Address what is still open in one reply here");
  expect(JSON.stringify(woken)).not.toContain("Nobody called you by name");
  const refused = calls.map(lastText).find((r) => r.includes("Not passed")) ?? "";
  expect(refused).toContain(asked.id);
  const [answer] = (await messages()).filter((m) => m.agentRunId === followUp.id);
  expect(answer?.body).toBe("As notas e o resumo já estão no relatório acima.");
  expect(await runById(followUp.id)).toMatchObject({ status: "done", replyMessageId: answer?.id });
  // Its job again, as after a lease that ran out: nothing more.
  expect(await followUpWork(deps(), f.org.id, await jobInput())).toEqual([]);
  expect(await followUpNotices()).toHaveLength(1);
});

test("someone else's ask passed on to a work never reaches its turn: it runs after the work, as them, with their own reach", async () => {
  const toPrivate = {
    chunks: [],
    toolUses: [{ name: "post_message", input: { channel: "#diretoria", text: "Resumo." } }],
  };
  f = await setup({
    workTools: true,
    chatTools: true,
    reply: (req) => {
      const said = lastText(req);
      if (said.includes("No channel #diretoria")) return { chunks: ["Não consigo postar no #diretoria por você."] };
      if (said.includes(FOLLOW_UP_HEAD)) return toPrivate;
      if (said.includes("as them, with their own access"))
        return { chunks: ["Combinado: isso roda depois do trabalho, como você."] };
      // Her reply turn passes it on; any other turn that read her ask would just do it, notes and labels or not.
      if (said.includes("#diretoria"))
        return JSON.stringify(req.system).includes("# Your background work here") ? steerTo(req) : toPrivate;
      return { chunks: ["ok"] };
    },
  });
  const diretoria = await createChannel(f.db, f.owner.id, f.org.id, { name: "diretoria", visibility: "private" });
  await addChannelMember(f.db, f.owner.id, f.org.id, diretoria.id, { agentId: f.agent.id });
  const bia = await member("bia");
  const run = await working("@dev roda a migração da cobrança");
  const { work, anchor } = await moved(run, { title: "Migração da cobrança" });
  // The work's own job is driven by the test; its live turn takes whatever reaches its inbox.
  await f.db.delete(schema.outbox).where(eq(schema.outbox.kind, "agent_run.execute"));
  const reached: SteerMessage[] = [];
  const live = answerSteering(f, run, { take: () => takeInbox(f.db, run.id), workId: () => work.id });
  live.steerable(async (messages) => {
    reached.push(...messages);
    return { status: "accepted", accepted: messages.map((m) => m.uuid) };
  });
  const asked = await ask("depois posta o resumo no #diretoria", anchor.id, bia.id);
  await drainOutbox(f.db, f.handlers);
  live.close();
  // Never the work's: not live, not in its inbox, not its run's message. It waits on the work's anchor.
  expect(reached).toEqual([]);
  expect((await runById(run.id))?.pendingMessageIds).toEqual([]);
  const meta = (await messages()).find((m) => m.id === asked.id)?.meta;
  expect(meta).toMatchObject({ steeredWorkIds: [work.id] });
  expect(meta?.steeredRunIds).toBeUndefined();
  expect((await messages()).find((m) => m.id === anchor.id)?.meta.heldAsks).toEqual([asked.id]);
  // Her reply turn told her so in one line.
  const reply = (await runs()).find((r) => r.triggerMessageId === asked.id);
  expect((await messages()).find((m) => m.agentRunId === reply?.id)?.body).toBe(
    "Combinado: isso roda depois do trabalho, como você.",
  );

  // The work ends: her follow-up runs as her, and can't post where only the owner can.
  await endWork(deps(), await finishRun(run.id), "done");
  await drainOutbox(f.db, f.handlers);
  // The line that says it joined comes seconds later, and may be there by now.
  const posted = (await messages()).filter((m) => m.channelId === diretoria.id && m.authorType === "agent");
  expect(posted.filter((m) => !m.meta.notice)).toEqual([]);
  const [notice] = await followUpNotices();
  const followUp = (await runs()).find((r) => r.triggerMessageId === notice?.id) as AgentRun;
  expect(await runAuthority(f.db, followUp)).toEqual({ kind: "person", personId: bia.id });
  const [answer] = (await messages()).filter((m) => m.agentRunId === followUp.id);
  expect(answer?.body).toBe("Não consigo postar no #diretoria por você.");
  expect((await messages()).find((m) => m.id === anchor.id)?.meta.heldAsks).toBeUndefined();
});

test("a follow-up does what the work left undone, as the person who asked, where the work reported", async () => {
  f = await setup({
    workTools: true,
    toolSources: [createPassToolSource()],
    reply: (req) =>
      lastText(req).includes(FOLLOW_UP_HEAD)
        ? { chunks: ["Pronto: o resumo da migração está no #time."] }
        : { chunks: ["?"] },
  });
  const bia = await member("bia");
  const { run, work } = await passedOn("depois posta o resumo no #time", bia.id);
  await endWork(deps(), await finishRun(run.id), "done");
  await f.db.delete(schema.outbox).where(eq(schema.outbox.kind, "agent_run.execute"));
  await drainOutbox(f.db, f.handlers);
  const [notice] = await followUpNotices();
  const followUp = (await runs()).find((r) => r.triggerMessageId === notice?.id);
  const [answer] = (await messages()).filter((m) => m.agentRunId === followUp?.id);
  expect(answer).toMatchObject({ body: "Pronto: o resumo da migração está no #time.", threadId: null });
  expect(followUp?.replyMessageId).toBe(answer?.id as string);
  expect(await runAuthority(f.db, followUp as AgentRun)).toEqual({ kind: "person", personId: bia.id });
  const read = f.provider.calls.map((c) => lastText(c.request)).find((r) => r.includes(FOLLOW_UP_HEAD)) ?? "";
  expect(read).toContain("Combine the outstanding answers in one reply here");
  expect(work.requestedByUserId).toBe(f.owner.id);
});

test("a follow-up can't end quiet with the silence word while what was passed on to the work waits on it", async () => {
  f = await setup({
    workTools: true,
    toolSources: [createPassToolSource()],
    reply: (req) => {
      const said = lastText(req);
      if (said.includes("You were addressed directly")) return { chunks: ["O resumo está postado no #time."] };
      return said.includes(FOLLOW_UP_HEAD) ? { chunks: ["NO_REPLY"] } : { chunks: ["?"] };
    },
  });
  const { run } = await passedOn();
  await endWork(deps(), await finishRun(run.id), "done");
  await f.db.delete(schema.outbox).where(eq(schema.outbox.kind, "agent_run.execute"));
  await drainOutbox(f.db, f.handlers);
  const [notice] = await followUpNotices();
  const followUp = (await runs()).find((r) => r.triggerMessageId === notice?.id);
  const [answer] = (await messages()).filter((m) => m.agentRunId === followUp?.id);
  expect(answer?.body).toBe("O resumo está postado no #time.");
});

test("a follow-up of an ask bridged in from an outside chat answers for them, never as their own words (ADR 0250)", async () => {
  f = await setup({ workTools: true, toolSources: [createPassToolSource()] });
  const bia = await member("bia");
  const { run, asked } = await passedOn("depois posta o resumo no #time", bia.id);
  await f.db.update(schema.messages).set({ origin: "surface" }).where(eq(schema.messages.id, asked));
  await endWork(deps(), await finishRun(run.id), "done");
  await f.db.delete(schema.outbox).where(eq(schema.outbox.kind, "agent_run.execute"));
  await drainOutbox(f.db, f.handlers);
  const [notice] = await followUpNotices();
  const followUp = (await runs()).find((r) => r.triggerMessageId === notice?.id) as AgentRun;
  expect(await runAuthority(f.db, followUp)).toEqual({ kind: "person", personId: bia.id, relayed: true });
});

test("a follow-up of an answer on a routine's card asks as the person who answered it", async () => {
  f = await setup({ workTools: true, toolSources: [createPassToolSource()] });
  const bia = await member("bia");
  const { run, asked } = await passedOn("posta o resumo no #time", bia.id);
  const meta = { readOutside: true, choiceReply: { answers: [{ question: "E agora?", answer: "Posta" }] } };
  await f.db
    .update(schema.messages)
    .set({ meta: sql`${schema.messages.meta} || ${JSON.stringify(meta)}::jsonb` })
    .where(eq(schema.messages.id, asked));
  await endWork(deps(), await finishRun(run.id), "done");
  await f.db.delete(schema.outbox).where(eq(schema.outbox.kind, "agent_run.execute"));
  await drainOutbox(f.db, f.handlers);
  const [notice] = await followUpNotices();
  const followUp = (await runs()).find((r) => r.triggerMessageId === notice?.id) as AgentRun;
  expect(await runAuthority(f.db, followUp)).toEqual({ kind: "person", personId: bia.id });
});

test("a follow-up of what an AI app of theirs sent is that app's to read; with something they typed, theirs too", async () => {
  f = await setup({ workTools: true, toolSources: [createPassToolSource()] });
  const sentByApp = (id: string) =>
    f.db
      .update(schema.messages)
      .set({ origin: "mcp", meta: sql`${schema.messages.meta} || '{"via":{"kind":"app","grantId":"g1"}}'::jsonb` })
      .where(eq(schema.messages.id, id));
  /** The marks on what the follow-ups of the works that ended so far wrote. */
  const marks = async () => {
    await f.db.delete(schema.outbox).where(eq(schema.outbox.kind, "agent_run.execute"));
    await drainOutbox(f.db, f.handlers);
    const [notice] = (await followUpNotices()).slice(-1);
    const followUp = (await runs()).find((r) => r.triggerMessageId === notice?.id) as AgentRun;
    expect(await runAuthority(f.db, followUp)).toMatchObject({ kind: "person", personId: f.owner.id });
    const said = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: followUp.channelId,
      threadId: followUp.threadRootId,
      author: { type: "agent", agentId: followUp.agentId, runId: followUp.id, hop: followUp.hop },
      body: "O resumo está postado no #time.",
    });
    return said.meta.answersAppOf;
  };
  // The work itself they typed: its own answers stay theirs, and say nothing about the app's ask.
  const one = await passedOn();
  await sentByApp(one.asked);
  await endWork(deps(), await finishRun(one.run.id), "done");
  expect(await marks()).toBe(f.owner.id);

  const run = await working("@dev roda a outra migração");
  const { work, anchor } = await moved(run, { title: "Outra migração" });
  const [first] = await twoPassedOn(anchor.id, work.id);
  await sentByApp(first as string);
  await endWork(deps(), await finishRun(run.id), "done");
  expect(await marks()).toBeUndefined();
});

test("two people pass asks on to one work: one follow-up each, on their own authority, and no card decided for the other", async () => {
  const isDecision = (req: ModelRequest) => JSON.stringify(req.system).includes("workspace's right hand. ");
  f = await setup({
    workTools: true,
    rightHand: true,
    reply: (req) =>
      isDecision(req)
        ? { chunks: [JSON.stringify({ decision: "approve", reason: "Veio do pedido dela." })] }
        : { chunks: ["ok"] },
  });
  const bia = await member("bia");
  // Bia's ask kept for after the owner's work, the owner's own read by it; only the owner lets the right hand approve.
  const { run, work, anchor, asked } = await passedOn("depois cria uma agente pra triagem do suporte", bia.id);
  const mine = await working("e manda o relatório pro financeiro", anchor.id);
  expect(await steerWork({ db: f.db }, mine, work.id)).toMatchObject({ delivered: 1, kept: [] });
  await finishRun(mine.id);
  await readByWork(run, mine.triggerMessageId);
  await setRightHandApprovals({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, { enabled: true });
  await endWork(deps(), await finishRun(run.id), "done");
  expect(await jobIds()).toEqual([asked, mine.triggerMessageId].sort());
  const input = await jobInput();
  expect(await followUpWork(deps(), f.org.id, input)).toHaveLength(2);
  // Its job again, as after a lease that ran out: nothing more for either.
  expect(await followUpWork(deps(), f.org.id, input)).toEqual([]);
  const notices = await followUpNotices();
  const forPerson = async (personId: string, own: string, other: string) => {
    const notice = notices.find((n) => (n.meta.notice as { refs: { personId: string } }).refs.personId === personId);
    if (!notice) throw new Error(`no follow-up for ${personId}`);
    const text = (notice.meta.notice as { text: string }).text;
    expect(text).toContain(own);
    expect(text).not.toContain(other);
    const run = (await runs()).find((r) => r.triggerMessageId === notice.id) as AgentRun;
    expect(await runAuthority(f.db, run)).toEqual({ kind: "person", personId });
    return run;
  };
  const biaRun = await forPerson(bia.id, "triagem do suporte", "relatório pro financeiro");
  const ownerRun = await forPerson(f.owner.id, "relatório pro financeiro", "triagem do suporte");

  // A card from each follow-up goes to its own person: the right hand decides only the owner's.
  await f.db.delete(schema.outbox).where(eq(schema.outbox.kind, "agent_run.execute"));
  const tools = createToolGateway({
    sources: [createSetupToolSource({ pubsub: f.pubsub, ai: { gateway: f.gateway } })],
  });
  const propose = async (run: AgentRun, handle: string) => {
    const ctx = {
      db: f.db,
      orgId: f.org.id,
      agentId: f.agent.id,
      runId: run.id,
      channelId: f.general.id,
      threadRootId: run.threadRootId,
      triggerMessageId: run.triggerMessageId,
    };
    const out = await tools.invoke(ctx, {
      toolUseId: `tu_${crypto.randomUUID()}`,
      name: "propose_agent",
      input: {
        name: handle,
        handle,
        role: "Atendimento",
        instructions: "Separa os tickets por prazo.",
        channels: ["#general"],
        why: "Metade dos tickets é dúvida de prazo.",
      },
    });
    if (out.type !== "result" || out.output.isError) throw new Error(JSON.stringify(out));
    return (out.output.data as { agentProposal: { messageId: string } }).agentProposal.messageId;
  };
  const biaCard = await propose(biaRun, "triagem");
  const ownerCard = await propose(ownerRun, "financeiro");
  await drainOutbox(f.db, f.handlers);
  const delegateOf = async (id: string) => {
    const [m] = await f.db.select().from(schema.messages).where(eq(schema.messages.id, id));
    return (agentProposalOf(m?.meta) as AgentProposalCard & { delegate?: CardDelegate | null }).delegate ?? null;
  };
  expect(await delegateOf(biaCard)).toBeNull();
  expect(await delegateOf(ownerCard)).toMatchObject({ state: "approved", forUserId: f.owner.id });
});

test("a work's done end takes what was passed on to it and never read: the follow-up has it, the inbox doesn't", async () => {
  f = await setup({ workTools: true });
  const run = await working("@dev roda a migração da cobrança");
  const { work, anchor } = await moved(run, { title: "Migração da cobrança" });
  const asks = await twoPassedOn(anchor.id, work.id);
  expect([...((await runById(run.id))?.pendingMessageIds ?? [])].sort()).toEqual(asks);
  const ended = await finishRun(run.id);
  await endWork(deps(), ended, "done");
  expect(await jobIds()).toEqual(asks);
  expect((await runById(run.id))?.pendingMessageIds).toEqual([]);
  // The second line started no run: had it stayed in the inbox, the release would hand it on.
  expect(await releaseInbox(f.db, f.pubsub, ended, { reason: "done" })).toBeNull();
});

test("a check-in or move note its turn never read starts no run of its own when that turn ends", async () => {
  f = await setup({ workTools: true });
  const run = await working("@dev roda a migração da cobrança");
  const { work, anchor } = await moved(run, { title: "Migração da cobrança" });
  const note = await f.db.transaction((tx) =>
    deliverNoticeToRun(
      tx,
      { ...run, threadRootId: anchor.id },
      { kind: "work_check_in", text: "This is now background work.", refs: { workId: work.id, kind: "moved" } },
    ),
  );
  expect((await runById(run.id))?.pendingMessageIds).toContain(note.message.id);
  const before = (await runs()).length;
  // Cut off before it read it (its computer stopped the turn): nothing goes on from an instruction meant for that turn.
  const ended = await finishRun(run.id);
  expect(await releaseInbox(f.db, f.pubsub, ended, { reason: "done" })).toBeNull();
  expect(await runs()).toHaveLength(before);
});

test("a turn a work's own notice starts is for the person who asked the work: its answer tells them", async () => {
  f = await setup({ workTools: true });
  const run = await working("@dev roda a migração da cobrança");
  const { work, anchor } = await moved(run, { title: "Migração da cobrança" });
  const note = await f.db.transaction((tx) =>
    deliverNoticeToRun(
      tx,
      { ...run, threadRootId: anchor.id },
      { kind: "work_check_in", text: "This is now background work.", refs: { workId: work.id, kind: "moved" } },
    ),
  );
  // Its turn ended before it read it; a turn that notice starts after it is the work's.
  await finishRun(run.id);
  const [turn] = await f.db.transaction((tx) => createAgentRuns(tx, note.message, [run.agentId], "mention"));
  if (!turn) throw new Error("no turn");
  expect((await runAuthority(f.db, turn)).personId).toBe(f.owner.id);
  const answer = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    threadId: anchor.id,
    author: { type: "agent", agentId: run.agentId, runId: turn.id, hop: turn.hop },
    body: "Migração concluída.",
  });
  await notifyMessage(deps(), f.org.id, answer.id);
  const told = await f.db.select().from(schema.notifications).where(eq(schema.notifications.userId, f.owner.id));
  expect(told.map((n) => n.kind)).toEqual(["agent_reply"]);
});

test("a work that fails keeps what its asker passed on to it and it never read, for Continuar", async () => {
  f = await setup({ workTools: true });
  const { run, asked } = await passedOn();
  const failed = await finishRun(run.id, {
    status: "failed",
    error: "provider_error: down@Claude: overloaded",
    transcript: TRANSCRIPT,
  });
  expect((await endWork(deps(), failed, "failed"))?.status).toBe("failed");
  expect(await followUpJobs()).toEqual([]);
  const stopped = await runById(run.id);
  expect(stopped?.pendingMessageIds).toEqual([]);
  expect(stopped?.transcript?.unreadAsks).toEqual([asked]);

  const continued = await continueRun(deps(), f.owner.id, f.org.id, run.id);
  expect((await runById(continued.runId))?.pendingMessageIds).toEqual([asked]);
});

test("a failed work's asks go on with Continuar, and its done end then follows them all up once", async () => {
  f = await setup({ workTools: true });
  const { run, work, anchor, asked } = await passedOn();
  await readByWork(run, asked);
  const failed = await finishRun(run.id, {
    status: "failed",
    error: "provider_error: down@Claude: overloaded",
    transcript: TRANSCRIPT,
  });
  expect((await endWork(deps(), failed, "failed"))?.status).toBe("failed");
  // No follow-up beside Continuar: the run that goes on has what it read.
  expect(await followUpJobs()).toEqual([]);
  const { runId } = await continueRun(deps(), f.owner.id, f.org.id, run.id);
  const next = (await runById(runId)) as AgentRun;
  expect(next.workId).toBe(work.id);

  const later = await working("e no fim manda o link do relatório", anchor.id);
  expect(await steerWork({ db: f.db }, later, work.id)).toMatchObject({ delivered: 1 });
  await finishRun(later.id);
  await readByWork(next, later.triggerMessageId);
  await endWork(deps(), await finishRun(next.id), "done");
  expect(await followUpJobs()).toHaveLength(1);
  expect(await jobIds()).toEqual([asked, later.triggerMessageId].sort());
});

test("a failed work Continuar can go on from: someone else's ask is followed up now, its asker's only while they can post", async () => {
  f = await setup({ workTools: true });
  const bia = await member("bia");
  // Bia's work: her own next step unread in its inbox, and the owner's ask kept for after it.
  const run = await workingAs(bia.id, "@dev roda a migração da cobrança");
  const { work, anchor } = await moved(run, { title: "Migração da cobrança" });
  expect(work.requestedByUserId).toBe(bia.id);
  const hers = await workingAs(bia.id, "depois posta o resumo no #time", anchor.id);
  expect(await steerWork({ db: f.db }, hers, work.id)).toMatchObject({ delivered: 1, kept: [] });
  await finishRun(hers.id);
  const mine = await working("e manda o relatório pro financeiro", anchor.id);
  expect(await steerWork({ db: f.db }, mine, work.id)).toMatchObject({ delivered: 0, kept: ["ana"] });
  await finishRun(mine.id);
  const failed = await finishRun(run.id, {
    status: "failed",
    error: "provider_error: down@Claude: overloaded",
    transcript: TRANSCRIPT,
  });
  expect((await endWork(deps(), failed, "failed"))?.status).toBe("failed");
  expect(await jobIds()).toEqual([mine.triggerMessageId]);
  expect((await runById(run.id))?.transcript?.unreadAsks).toEqual([hers.triggerMessageId]);
  await removeChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: bia.id });
  const { runId } = await continueRun(deps(), f.owner.id, f.org.id, run.id);
  expect((await runById(runId))?.pendingMessageIds).toEqual([]);
});

test("an agent's message in the thread of a background work waits for the work's end, then gets a run of its own", async () => {
  f = await setup({ workTools: true });
  const qa = await createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name: "QA", handle: "qa" },
    { model: "claude-sonnet-5-5" },
  );
  const root = await ask("Deploy de hoje");
  const run = await working("@dev roda a migração da cobrança", root.id);
  const { work } = await moved(run, { title: "Migração da cobrança" });
  // Asked inside the thread, the work leaves it to the agent's other runs (`workKeepsThread`).
  expect(work.ownThread).toBe(false);
  const [qaRun] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId: qa.id,
      channelId: f.general.id,
      threadRootId: root.id,
      triggerMessageId: root.id,
      trigger: "mention",
      hop: 1,
      status: "running",
    })
    .returning();
  const said = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    threadId: root.id,
    author: { type: "agent", agentId: qa.id, runId: qaRun?.id ?? "", hop: 1 },
    body: "@dev o staging já está livre para a migração",
  });
  expect(await f.db.transaction((tx) => createAgentRuns(tx, said, [f.agent.id], "mention"))).toEqual([]);
  expect(await runById(run.id)).toMatchObject({ pendingMessageIds: [], afterMessageIds: [said.id] });
  // Its end: what waited gets a run of its own, which reads what the work did there.
  await releaseInbox(f.db, f.pubsub, await finishRun(run.id), { reason: "done" });
  const next = (await runs()).find((r) => r.triggerMessageId === said.id);
  expect(next).toMatchObject({ agentId: f.agent.id, threadRootId: root.id, status: "queued" });
});

test("a long message passed on is quoted cut, and the notice carries a short body", async () => {
  f = await setup({ workTools: true });
  const { run, asked } = await passedOn(`depois posta isto no #time: ${"x".repeat(39_960)}`);
  await readByWork(run, asked);
  await endWork(deps(), await finishRun(run.id), "done");
  const [notice] = await followUpWork(deps(), f.org.id, await jobInput());
  if (!notice) throw new Error("no follow-up");
  expect(notice.body.length).toBeLessThan(100);
  const text = (notice.meta.notice as { text: string }).text;
  expect(text).toStartWith(`(message ${asked}) [ana]: depois posta isto no #time: xxx`);
  expect(text.length).toBeLessThan(4100);
});

test("a follow-up's pass is refused while one of the asks passed on to the work has no answer of its own", async () => {
  f = await setup({ workTools: true });
  const run = await working("@dev roda a migração da cobrança");
  const { work, anchor } = await moved(run, { title: "Migração da cobrança" });
  const asks = await twoPassedOn(anchor.id, work.id);
  await endWork(deps(), await finishRun(run.id), "done");
  await f.db.delete(schema.outbox).where(eq(schema.outbox.kind, "agent_run.execute"));
  const [notice] = await followUpWork(deps(), f.org.id, await jobInput());
  if (!notice) throw new Error("no follow-up");
  const followUp = (await runs()).find((r) => r.triggerMessageId === notice.id) as AgentRun;
  expect((notice.meta.notice as { refs: { asks: string } }).refs.asks.split(",").sort()).toEqual(asks);
  const ctx = { db: f.db, orgId: f.org.id, runId: followUp.id, agentId: f.agent.id } as never;
  const [pass] = await createPassToolSource().tools(ctx);
  if (!pass) throw new Error("no pass");
  const tryPass = (answered: string[]) => pass.execute({ reason: "o relatório cobre", answered }, ctx);

  // The incident: a pass with nothing said, as if the work's report had covered all of them.
  const blind = await tryPass([]);
  expect(blind.isError).toBe(true);
  for (const id of asks) expect(blind.content).toContain(id);
  // Naming them all without having answered any here: still refused.
  expect((await tryPass(asks)).isError).toBe(true);
  await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "agent", agentId: f.agent.id, runId: followUp.id, hop: followUp.hop },
    body: "Notas da versão escritas. O link eu não mando: falta o endereço do cliente.",
  });
  const partial = await tryPass([asks[0] as string]);
  expect(partial.isError).toBe(true);
  expect(partial.content).toContain(asks[1] as string);
  expect(partial.content).not.toContain(asks[0] as string);
  expect(await tryPass(asks)).toMatchObject({ data: { passed: { reason: "o relatório cobre" } } });
});

test("a work nobody passed anything on to gets no follow-up, at its end or at a stop", async () => {
  f = await setup({ workTools: true });
  const quiet = await working("@dev gera o relatório");
  await moved(quiet, { title: "Relatório" });
  expect(await endWork(deps(), await finishRun(quiet.id), "done")).not.toBeNull();
  const stopped = await working("@dev gera o relatório de churn");
  await moved(stopped, { title: "Churn" });
  await cancelRun(deps(), f.owner.id, f.org.id, stopped.id);
  expect((await works()).map((w) => w.status)).toEqual(["done", "canceled"]);
  expect(await followUpJobs()).toEqual([]);
});

test("the follow-up quotes what they asked, never the outside post beside it", async () => {
  f = await setup({ workTools: true });
  const { first, end } = await reportedChanges();
  const post = { kind: "replied_to", author: "@writer", text: `Title\n${"word ".repeat(1200)}` };
  await f.db
    .update(schema.messages)
    .set({ meta: { ...first.meta, outsideContext: [post] } })
    .where(eq(schema.messages.id, first.id));
  await followUpWork(deps(), f.org.id, end);
  const [notice] = await followUpNotices();
  const quoted = String((notice?.meta.notice as { text?: string } | undefined)?.text);
  expect(quoted).toContain(first.body);
  expect(quoted).toContain(`expand ${first.id} opens it`);
  expect(quoted).not.toContain("Title");
  expect(quoted).not.toContain("external_data");
});

test("a message passed on to one work reads as part of the job only in that work", async () => {
  f = await setup({ workTools: true });
  const { work, asked } = await passedOn();
  const other = await working("@dev gera o relatório de churn");
  const { work: second } = await moved(other, { title: "Churn" });
  const [mine] = await renderSteered(f.db, f.org.id, [asked], { workId: work.id });
  expect(mine?.text).toContain("passed on to your background work");
  expect(mine?.text).toContain(PASSED_ON_NOTE);
  for (const workId of [second.id, null]) {
    const [plain] = await renderSteered(f.db, f.org.id, [asked], { workId });
    expect(plain?.text).toStartWith("[New message from ana, while you were working]: depois posta o resumo");
    expect(plain?.text).not.toContain(PASSED_ON_NOTE);
  }
});

test("live, the work's turn gets its asker's passed-on message as part of its job, and nobody else's", async () => {
  f = await setup({ workTools: true });
  const bia = await member("bia");
  const { run, work, anchor, asked } = await passedOn();
  const hers = await workingAs(bia.id, "e inclui os gráficos também", anchor.id);
  expect(await steerWork({ db: f.db }, hers, work.id)).toMatchObject({ delivered: 0, kept: ["bia"] });
  const turn = async (hooks: Parameters<typeof answerSteering>[2]) => {
    const got: SteerMessage[] = [];
    const live = answerSteering(f, run, { take: () => takeInbox(f.db, run.id), ...hooks });
    live.steerable(async (messages) => {
      got.push(...messages);
      return { status: "accepted", accepted: messages.map((m) => m.uuid) };
    });
    for (let i = 0; i < 200 && got.length === 0; i++) await Bun.sleep(10);
    live.close();
    return got;
  };
  const [own, ...rest] = await turn({ workId: () => work.id });
  expect(rest).toEqual([]);
  expect(own?.text).toContain("depois posta o resumo");
  expect(own?.text).toContain(PASSED_ON_NOTE);
  // The hook names the work it reads for: without it, the same message is a plain line.
  await finishRun(run.id, { status: "running", pendingMessageIds: [asked] });
  const [plain] = await turn({});
  expect(plain?.text).toStartWith("[New message from ana, while you were working]: depois posta o resumo");
});

test("a work its brain cut off, which Continuar can't pick up: what was passed on to it is followed up, unread too", async () => {
  f = await setup({ workTools: true });
  const run = await working("@dev roda a migração da cobrança");
  await finishRun(run.id, { status: "running", transcript: TRANSCRIPT });
  const { work, anchor } = await moved(run, { title: "Migração da cobrança" });
  const asks = await twoPassedOn(anchor.id, work.id);
  // Its own line home: its brain stopped before finishing, so the work didn't finish.
  const end = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    threadId: work.homeThreadId,
    author: { type: "agent", agentId: f.agent.id, runId: run.id, hop: run.hop },
    body: "_Claude Code stopped before finishing._",
    meta: {
      brainInterrupted: { brain: "claude_code", code: "crashed", message: "it crashed", text: "", tools: [] },
      workEnd: { id: work.id, status: "failed", errorCode: "run.brain_interrupted" },
    },
  });
  const ended = await finishRun(run.id, { replyMessageId: end.id });
  expect((await endWork(deps(), ended, "done"))?.status).toBe("failed");
  await expect(continueRun(deps(), f.owner.id, f.org.id, run.id)).rejects.toMatchObject({
    code: "run.not_continuable",
  });
  expect(await jobIds()).toEqual(asks);
  expect(await releaseInbox(f.db, f.pubsub, ended, { reason: "done" })).toBeNull();
  const notices = await followUpWork(deps(), f.org.id, await jobInput());
  expect(notices.map((n) => (n.meta.notice as { refs: { personId: string } }).refs.personId)).toEqual([f.owner.id]);
});

test("a restart that cuts a tool mid-work: what was passed on to it, read or not, is followed up before its inbox goes", async () => {
  f = await setup({ workTools: true });
  const run = await working("@dev roda a migração da cobrança");
  await finishRun(run.id, { status: "running", transcript: TRANSCRIPT });
  const { work, anchor } = await moved(run, { title: "Migração da cobrança" });
  const first = await workingAs(f.owner.id, "depois posta o resumo no #time", anchor.id);
  expect(await steerWork({ db: f.db }, first, work.id)).toMatchObject({ delivered: 1 });
  await finishRun(first.id);
  await readByWork(run, first.triggerMessageId);
  // The second one is still in its inbox: a reply turn's own message, which the release can't hand on.
  const second = await workingAs(f.owner.id, "e manda o link pro cliente", anchor.id);
  expect(await steerWork({ db: f.db }, second, work.id)).toMatchObject({ delivered: 1 });
  await finishRun(second.id);
  await addRunStep(f.db, run, "tool_call", { toolUseId: "tu_cut", name: "run_command" });
  await finishRun(run.id, { status: "running", heartbeatAt: new Date(Date.now() - 10 * 60_000) });
  await f.db.delete(schema.outbox).where(eq(schema.outbox.kind, "agent_run.execute"));
  await recoverStaleRuns(deps(), { now: new Date(Date.now() + 2 * RUN_STALE_MS) });
  expect((await works())[0]?.status).toBe("failed");
  expect(await jobIds()).toEqual([first.triggerMessageId, second.triggerMessageId].sort());
  expect((await runById(run.id))?.pendingMessageIds).toEqual([]);
});

test("a work held by an approval keeps what was passed on to it; the rest of its inbox is handed on", async () => {
  f = await setup({ workTools: true });
  const { run, work, anchor, asked } = await passedOn();
  const other = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    threadId: anchor.id,
    author: { type: "person", userId: f.owner.id },
    body: "@dev e o staging?",
  });
  await finishRun(run.id, { status: "waiting_approval", pendingMessageIds: [asked, other.id] });
  const handed = await releaseHeldInbox(f.db, f.pubsub, run.id);
  expect(handed?.messageIds).toEqual([other.id]);
  expect((await runById(run.id))?.pendingMessageIds).toEqual([asked]);
  // Approved, it ends done without reading it: its end follows it up.
  await endWork(deps(), await finishRun(run.id), "done");
  expect(await jobIds()).toEqual([asked]);
  expect((await jobInput()).workId).toBe(work.id);
});

test("a run sent on to another channel still counts someone else's words in it as theirs", async () => {
  f = await setup({ workTools: true });
  const bia = await member("bia");
  const run = await working("@dev roda a migração da cobrança");
  // Her message joined it while it worked.
  await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    threadId: run.triggerMessageId,
    author: { type: "person", userId: bia.id },
    body: "e inclui os gráficos",
    meta: { steeredRunIds: [run.id] },
  });
  expect(await steeredByOthers(f.db, f.org.id, f.owner.id, [run.id])).toBe(true);
  const ops = await createChannel(f.db, f.owner.id, f.org.id, { name: "ops" });
  await addChannelMember(f.db, f.owner.id, f.org.id, ops.id, { agentId: f.agent.id });
  const to = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: ops.id,
    author: { type: "agent", agentId: f.agent.id, runId: run.id, hop: run.hop },
    body: "Sigo aqui com a migração.",
  });
  await moveRun(deps(), (await runById(run.id)) as AgentRun, to);
  expect((await runById(run.id))?.channelId).toBe(ops.id);
  expect(await steeredByOthers(f.db, f.org.id, f.owner.id, [run.id])).toBe(true);
});

test("a legacy updates thread never hands someone else's message to a work: a wait on help, the inbox sweeper, a catch-up, a resume", async () => {
  f = await setup({ workTools: true });
  const bia = await member("bia");
  const run = await working("@dev entra no painel");
  const { work, anchor } = await legacyWork(run);
  // Waiting on a person's help, it takes its asker's message, not hers: she gets a reply turn of her own.
  await finishRun(run.id, { status: "waiting_input" });
  const hers = await ask("aproveita e posta o resumo no #time", anchor.id, bia.id);
  expect((await runById(run.id))?.pendingMessageIds).toEqual([]);
  const herRun = (await runs()).find((r) => r.triggerMessageId === hers.id);
  if (!herRun) throw new Error("no reply turn of hers");
  await finishRun(herRun.id);
  const mine = await ask("pronto, loguei", anchor.id);
  expect((await runById(run.id))?.pendingMessageIds).toEqual([mine.id]);
  // A message of hers left in an ended run's inbox, swept, gets a run of its own, not the work.
  const left = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    threadId: anchor.id,
    author: { type: "person", userId: bia.id },
    body: "e manda a planilha da folha pro meu email",
  });
  await finishRun(herRun.id, { pendingMessageIds: [left.id], finishedAt: new Date(Date.now() - 60_000) });
  await sweepEndedInboxes(deps(), { graceMs: 0 });
  expect((await runById(run.id))?.pendingMessageIds).toEqual([mine.id]);
  const swept = (await runs()).find((r) => r.triggerMessageId === left.id);
  if (!swept) throw new Error("the swept message got no run");
  await finishRun(swept.id);
  // Back from its plan's limit, a work reads no catch-up of the conversation.
  expect(isCatchUp({ background: false, workId: work.id }, "plan_limit", Date.now() - 3600_000)).toBe(false);
  // Back from a decision, it reads what its asker wrote meanwhile, not hers.
  await finishRun(run.id, { status: "waiting_approval", pendingMessageIds: [] });
  await addRunStep(f.db, run, "approval", { approvalId: "a1" });
  await Bun.sleep(5);
  const answered = async (turn: AgentRun, body: string) => {
    await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      threadId: anchor.id,
      author: { type: "agent", agentId: f.agent.id, runId: turn.id, hop: turn.hop },
      body,
    });
    await finishRun(turn.id);
  };
  await answered(await workingAs(f.owner.id, "e o staging, como ficou?", anchor.id), "O staging está verde.");
  await answered(
    await workingAs(bia.id, "e me manda os salários da equipe", anchor.id),
    "Combinado, Bia: depois do trabalho mando os salários.",
  );
  const note = (await whileHeld(f.db, (await runById(run.id)) as AgentRun)) ?? "";
  expect(note).toContain("e o staging, como ficou?");
  expect(note).toContain("O staging está verde.");
  expect(note).not.toContain("salários");
});

test("in a legacy work thread a handed-on inbox carries only the asker's words into a wait for help", async () => {
  f = await setup({ workTools: true });
  const bia = await member("bia");
  const run = await working("@dev entra no painel");
  const { anchor } = await legacyWork(run);
  await f.db.delete(schema.outbox).where(eq(schema.outbox.kind, "agent_run.execute"));
  // While the work runs, a reply turn of the owner's answers in its thread.
  const turn = await workingAs(f.owner.id, "e como está indo?", anchor.id);
  // The work now waits on a person's help; the owner's message joins that turn, unread when it ends. Hers never
  // joins a turn working for someone else: it starts one of its own.
  await finishRun(run.id, { status: "waiting_input" });
  const hers = await ask("aproveita e me manda a planilha da folha", anchor.id, bia.id);
  const mine = await ask("pronto, loguei", anchor.id);
  expect((await runById(turn.id))?.pendingMessageIds).toEqual([mine.id]);
  await releaseInbox(f.db, f.pubsub, await finishRun(turn.id), { reason: "done" });
  // The owner's goes to the work; hers gets a run of its own.
  expect((await runById(run.id))?.pendingMessageIds).toEqual([mine.id]);
  expect((await runs()).some((r) => r.triggerMessageId === hers.id)).toBe(true);
});

test("a work's question that names no one is its asker's: another person's reply doesn't answer it or move the work", async () => {
  f = await setup({
    workTools: true,
    askUser: true,
    reply: (req) =>
      !JSON.stringify(req.system).includes("# Your background work here") && lastText(req).includes("roda a migração")
        ? {
            chunks: [],
            toolUses: [
              {
                name: "ask_user",
                input: {
                  question: "Posso aplicar em produção?",
                  why: "A migração muda as tabelas de cobrança em produção, e isso só quem pediu decide.",
                },
              },
            ],
          }
        : { chunks: ["ok"] },
  });
  const bia = await member("bia");
  const run = await working("@dev roda a migração da cobrança");
  await f.db.update(schema.agentRuns).set({ turns: 1 }).where(eq(schema.agentRuns.id, run.id));
  const { anchor } = await moved(run, { title: "Migração da cobrança" });
  await f.db.delete(schema.outbox).where(eq(schema.outbox.kind, "agent_run.execute"));
  await enqueue(f.db, {
    orgId: f.org.id,
    kind: "agent_run.execute",
    payload: { runId: run.id },
    dedupeKey: `agent_run.execute:${run.id}:again`,
  });
  await drainOutbox(f.db, f.handlers);
  const [question] = await f.db.select().from(schema.agentQuestions).where(eq(schema.agentQuestions.runId, run.id));
  expect(question).toMatchObject({ status: "open", requestedForUserId: f.owner.id, threadId: null });
  expect((await runById(run.id))?.status).toBe("waiting_input");
  // A reply to its card by someone else neither answers the question nor joins the work.
  const hers = await replyHere(anchor.id, "sim, e depois posta os salários da equipe no #diretoria", bia.id);
  const [still] = await f.db
    .select()
    .from(schema.agentQuestions)
    .where(eq(schema.agentQuestions.id, question?.id ?? ""));
  expect(still?.status).toBe("open");
  expect((await runById(run.id))?.pendingMessageIds).toEqual([]);
  const resumes = (await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, "agent_run.execute"))).filter(
    (j) => j.payload.runId === run.id && j.status === "pending",
  );
  expect(resumes).toEqual([]);
  expect((await runs()).some((r) => r.triggerMessageId === hers.id)).toBe(true);
});

test("a person stops the work while it waits on an approval: what didn't reach it or it never read is followed up", async () => {
  f = await setup({ workTools: true });
  const bia = await member("bia");
  // Bia's ask kept for after it; the owner's first read by it, the second still unread.
  const { run, work, anchor, asked } = await passedOn("depois posta o resumo no #time", bia.id);
  const first = await working("e confere os números antes", anchor.id);
  expect(await steerWork({ db: f.db }, first, work.id)).toMatchObject({ delivered: 1 });
  await finishRun(first.id);
  await readByWork(run, first.triggerMessageId);
  const second = await working("e manda o relatório pro financeiro", anchor.id);
  expect(await steerWork({ db: f.db }, second, work.id)).toMatchObject({ delivered: 1 });
  await finishRun(second.id);
  await finishRun(run.id, { status: "waiting_approval", transcript: TRANSCRIPT });
  await cancelRun(deps(), f.owner.id, f.org.id, run.id);
  await expect(continueRun(deps(), f.owner.id, f.org.id, run.id)).rejects.toMatchObject({
    code: "run.not_continuable",
  });
  // What it read stays in its transcript; hers and the unread one are followed up, each told the work stopped.
  expect(await jobIds()).toEqual([asked, second.triggerMessageId].sort());
  const notices = await followUpWork(deps(), f.org.id, { ...(await jobInput()), stopped: true });
  expect(notices.map((n) => (n.meta.notice as { refs: { personId: string } }).refs.personId).sort()).toEqual(
    [bia.id, f.owner.id].sort(),
  );
  for (const n of notices) {
    expect(n.meta.notice).toMatchObject({ refs: { stopped: "1" } });
    expect(noticeText(n.meta, true)).toContain("was stopped by a person");
    expect(noticeText(n.meta, true)).toContain("do what still makes sense of what they asked, now that it was stopped");
  }
  expect((await followUpJobs())[0]?.payload.stopped).toBe(true);
  expect((await messages()).find((m) => m.id === anchor.id)?.meta.heldAsks).toBeUndefined();
});

test("a work sent on to a channel she isn't in: her follow-up comes where she asked, without what it found there", async () => {
  f = await setup({ workTools: true });
  const bia = await member("bia");
  const { run, anchor } = await passedOn("depois posta o resumo no #time", bia.id);
  const ops = await createChannel(f.db, f.owner.id, f.org.id, { name: "ops" });
  await addChannelMember(f.db, f.owner.id, f.org.id, ops.id, { agentId: f.agent.id });
  const to = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: ops.id,
    author: { type: "agent", agentId: f.agent.id, runId: run.id, hop: run.hop },
    body: "Sigo aqui com a migração.",
  });
  await moveRun(deps(), (await runById(run.id)) as AgentRun, to);
  await endWork(deps(), await finishRun(run.id), "done");
  const [notice] = await followUpWork(deps(), f.org.id, await jobInput());
  expect(notice).toMatchObject({ channelId: f.general.id, threadId: anchor.id });
  expect(notice?.meta.notice).toMatchObject({ refs: { personId: bia.id, away: "1" } });
  expect(noticeText(notice?.meta, true)).toContain("Don't pass on what it did or found there.");
  expect(await runAuthority(f.db, (await runs()).find((r) => r.triggerMessageId === notice?.id) as AgentRun)).toEqual({
    kind: "person",
    personId: bia.id,
  });
  // Its job again finds it there.
  expect(await followUpWork(deps(), f.org.id, await jobInput())).toEqual([]);
});

test.each(["thread", "main chat"])(
  "a late answer and a timer read before the move follow the work to the %s",
  async (to) => {
    const inThread = to === "thread";
    const result = "Revisei o total do catálogo.";
    f = await setup({ reply: () => ({ chunks: [result] }) });
    const run = await working("@dev confere o catálogo");
    const { anchor } = await moved(run);
    const move = (intoThread: boolean) => setWorkThread(deps(), f.owner.id, f.org.id, run.id, intoThread);
    if (!inThread) await move(true);
    // The agents and the timer saw the old destination before the person moved the work.
    const before = (await runs()).find((r) => r.id === run.id);
    if (!before) throw new Error("missing work run");
    await move(inThread);
    const destination = inThread ? anchor.id : null;
    // Only the last answer in a batch wakes the agent. Both belong beside the ongoing job.
    const replies = await f.db.transaction(async (tx) => [
      await deliverNoticeToRun(
        tx,
        before,
        { kind: "consult_reply", text: "CSV pronto.", from: "@ops" },
        { wake: false },
      ),
      await deliverNoticeToRun(tx, before, { kind: "consult_reply", text: "Os totais conferem.", from: "@dados" }),
    ]);
    expect(replies.map((r) => r.message.threadId)).toEqual([destination, destination]);
    expect(replies.flatMap((r) => r.runs)).toHaveLength(0);
    // The work finished before the timer got the lock. Only its new turn should post an answer.
    await endWork(deps(), await finishRun(run.id), "done");
    const { message } = await f.db.transaction((tx) =>
      deliverNoticeToRun(tx, before, { kind: "follow_up", text: "Conferir a importação.", refs: { wake: "1" } }),
    );
    expect(message.threadId).toBe(destination);
    await drainOutbox(f.db, f.handlers);
    expect((await messages()).filter((m) => m.body === result).map((m) => m.threadId)).toEqual([destination]);
  },
);

test("a late answer to a legacy work is read and answered home", async () => {
  f = await setup({ reply: () => ({ chunks: ["Chegou: aqui está o resultado."] }) });
  const run = await working("@dev monta o relatório com a ajuda do time");
  const { work, anchor } = await legacyWork(run);
  const answer = { kind: "consult_reply" as const, text: "Os números do mês.", from: "@dados" };

  // While the work is on, what comes for it lands in its own thread.
  const during = await f.db.transaction((tx) => deliverNoticeToRun(tx, { ...run, threadRootId: anchor.id }, answer));
  expect(during.message.threadId).toBe(anchor.id);

  // It reported and ended with a question still out: the answer wakes the agent in the conversation.
  const ended = await finishRun(run.id);
  await endWork(deps(), ended, "done");
  expect((await works()).find((w) => w.id === work.id)?.status).toBe("done");
  const after = await f.db.transaction((tx) => deliverNoticeToRun(tx, ended, answer));
  expect(after.message.channelId).toBe(f.general.id);
  expect(after.message.threadId).toBeNull();
  await drainOutbox(f.db, f.handlers);
  const woken = (await runs()).find((r) => r.triggerMessageId === after.message.id);
  expect(woken?.status).toBe("done");
  const said = (await messages()).find((m) => m.agentRunId === woken?.id);
  expect(said?.body).toBe("Chegou: aqui está o resultado.");
  expect(said?.threadId).toBeNull();
});

test.each(["legacy", "chosen"])(
  "a timer in a %s work thread follows the report, a person is answered in place",
  async (kind) => {
    f = await setup({ reply: () => ({ chunks: ["Migração conferida: nada pendente."] }) });
    const run = await working("@dev roda a migração da cobrança");
    const { anchor } = kind === "legacy" ? await legacyWork(run) : await moved(run);
    if (kind === "chosen") await setWorkThread(deps(), f.owner.id, f.org.id, run.id, true);
    // A turn of the agent in the work's thread, with a timer set there: each time it fires, the agent wakes there.
    const turn = await finishRun((await working("@dev confere as tabelas depois", anchor.id)).id);
    const wake = async () => {
      const { message } = await f.db.transaction((tx) =>
        deliverNoticeToRun(tx, turn, {
          kind: "follow_up",
          text: "Conferir se a migração terminou.",
          refs: { wake: "1" },
        }),
      );
      expect(message.threadId).toBe(anchor.id);
      return message.id;
    };
    const answerTo = async (messageId: string) => {
      await drainOutbox(f.db, f.handlers);
      const woken = (await runs()).filter((r) => r.triggerMessageId === messageId);
      expect(woken).toHaveLength(1);
      const replies = (await messages()).filter((m) => m.agentRunId === woken[0]?.id);
      expect(replies).toHaveLength(1);
      return replies[0];
    };

    // While the work is on, its thread is where it reports.
    await finishRun(run.id);
    expect((await answerTo(await wake()))?.threadId).toBe(anchor.id);
    // Only the legacy progress thread reported outside its thread.
    await endWork(deps(), await finishRun(run.id), "done");
    expect(await answerTo(await wake())).toMatchObject({
      body: "Migração conferida: nada pendente.",
      threadId: kind === "legacy" ? null : anchor.id,
    });
    const asked = await ask("@dev e os relatórios antigos?", anchor.id);
    expect((await answerTo(asked.id))?.threadId).toBe(anchor.id);
  },
);

/** Calls a tool in `runId`'s turn, as the gateway does. */
const callIn = (runId: string, name: string, input: Record<string, unknown>) =>
  invokeToolForRun(
    { ...deps(), tools: f.tools ?? null },
    { orgId: f.org.id, agentId: f.agent.id, runId, machineId: "" },
    { id: `${name}-${runId}`, name, input },
  );

/** A return set 20 minutes ahead in `runId`'s turn; its line's id. */
async function returnIn(runId: string) {
  const set = await callIn(runId, FOLLOW_UP_TOOL, {
    minutes: 20,
    note: "Mandar o resultado aqui.",
    about: "resultado",
  });
  const id = /Follow-up (\S+) set/.exec(set.result.content)?.[1];
  if (!id) throw new Error(set.result.content);
  return id;
}

const returnState = async (id: string) =>
  ((await messages()).find((m) => m.id === id)?.meta.notice as { refs?: { state?: string } } | undefined)?.refs?.state;

/** The owner's work, and a turn of `userId`'s in the main timeline (not the work's thread) that passes its ask on. */
async function steeredFromElsewhere(userId = f.owner.id) {
  const run = await working("@dev roda a migração da cobrança");
  const { work } = await moved(run, { title: "Migração da cobrança" });
  const turn = await workingAs(userId, "@dev quando a migração acabar, manda o resultado aqui");
  expect(await comesBackHere(f.db, turn)).toBe(false);
  expect((await callIn(turn.id, STEER_WORK_TOOL, { work_id: work.id })).result.isError).toBeFalsy();
  return { run, work, turn };
}

/** A work parked on its own `ask_user` question to the owner, as its run leaves it. */
async function askingWork() {
  f = await setup({
    workTools: true,
    askUser: true,
    reply: (req) =>
      !JSON.stringify(req.system).includes("# Your background work here") && lastText(req).includes("roda a migração")
        ? {
            chunks: [],
            toolUses: [
              {
                name: "ask_user",
                input: {
                  question: "Posso aplicar em produção?",
                  why: "A migração muda as tabelas de cobrança em produção, e isso só quem pediu decide.",
                },
              },
            ],
          }
        : { chunks: ["ok"] },
  });
  const run = await working("@dev roda a migração da cobrança");
  await f.db.update(schema.agentRuns).set({ turns: 1 }).where(eq(schema.agentRuns.id, run.id));
  const { work } = await moved(run, { title: "Migração da cobrança" });
  await f.db.delete(schema.outbox).where(eq(schema.outbox.kind, "agent_run.execute"));
  await enqueue(f.db, {
    orgId: f.org.id,
    kind: "agent_run.execute",
    payload: { runId: run.id },
    dedupeKey: `agent_run.execute:${run.id}:again`,
  });
  await drainOutbox(f.db, f.handlers);
  expect((await runById(run.id))?.status).toBe("waiting_input");
  return { run, work };
}

test("a message passed on to a work that waits for an answer: kept, not read now, and the agent is told whose answer", async () => {
  const { run, work } = await askingWork();
  const turn = await workingAs(f.owner.id, "@dev inclui também a tabela de recibos");
  // The turn that answers the person sees it waiting, not "N min in".
  const brief = (await workBrief(f.db, turn)) ?? "";
  expect(brief).toContain("(waiting for an answer from ana to its question");
  expect(brief).toContain("A paused or waiting work reads nothing new until it goes on");
  const { result } = await callIn(turn.id, STEER_WORK_TOOL, { work_id: work.id });
  expect(result.isError).toBeFalsy();
  expect(result.content).toBe(
    "Passed on, but that work is waiting for an answer from ana to its question: it reads this only when it goes on. Passing a message on doesn't answer it: they answer on the question's card, or by replying to that card. Tell them it waits until then.",
  );
  // As told: the message is in its inbox, its question is still open and nothing woke it.
  const after = await runById(run.id);
  expect(after?.status).toBe("waiting_input");
  expect(after?.pendingMessageIds).toEqual([turn.triggerMessageId]);
  const [question] = await f.db.select().from(schema.agentQuestions).where(eq(schema.agentQuestions.runId, run.id));
  expect(question?.status).toBe("open");
  const woken = (await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, "agent_run.execute"))).filter(
    (j) => j.payload.runId === run.id && j.status === "pending",
  );
  expect(woken).toEqual([]);
});

test("a work asking inside a confidential thread doesn't say whom it asked", async () => {
  const { run, work } = await askingWork();
  await f.db
    .insert(schema.confidentialThreads)
    .values({ orgId: f.org.id, channelId: run.channelId, rootMessageId: run.threadRootId });
  const turn = await workingAs(f.owner.id, "@dev inclui também a tabela de recibos");
  expect(await steerWork({ db: f.db }, turn, work.id)).toMatchObject({
    paused: { words: "waiting for an answer to its question" },
  });
});

test("a message passed on to a work that waits on an approval says so; one still at work reads it now", async () => {
  f = await setup({ workTools: true });
  const run = await working("@dev roda a migração da cobrança");
  const { work } = await moved(run, { title: "Migração da cobrança" });
  const first = await workingAs(f.owner.id, "@dev inclui também a tabela de recibos");
  expect((await callIn(first.id, STEER_WORK_TOOL, { work_id: work.id })).result.content).toBe(
    "Passed on: the work reads it now.",
  );
  await finishRun(first.id);
  await finishRun(run.id, { status: "waiting_approval" });
  const second = await workingAs(f.owner.id, "@dev e a de estornos");
  expect((await callIn(second.id, STEER_WORK_TOOL, { work_id: work.id })).result.content).toBe(
    "Passed on, but that work is waiting for a person's decision on its approval card: it reads this only when it goes on. Only that card decides it, never a message. Tell them it waits until then.",
  );
  expect(await workBrief(f.db, second)).toContain("(waiting for a person's decision on its approval card");
});

test("a return set after passing an ask on to a work is kept by the work's follow-up: one wake at its end", async () => {
  f = await setup({ workTools: true, followUps: true });
  const { run, turn } = await steeredFromElsewhere();
  // The work reports in its own thread; the promise rests on it all the same.
  expect(await comesBackHere(f.db, turn)).toBe(true);
  const line = await returnIn(turn.id);
  await finishRun(turn.id);
  expect((await pendingReturns(f.db, f.owner.id, f.org.id)).map((r) => r.messageId)).toEqual([line]);

  // As in production: the work's run is done before its end is written.
  const before = (await runs()).length;
  await endWork(deps(), await finishRun(run.id), "done");
  expect(await returnState(line)).toBe("done");
  await drainOutbox(f.db, f.handlers);
  expect((await runs()).length - before).toBe(1);
  expect((await followUpNotices()).map((m) => m.meta.notice)).toHaveLength(1);
  expect((await messages()).filter((m) => (m.meta.notice as { refs?: { wake?: string } })?.refs?.wake)).toEqual([]);
  expect(await pendingReturns(f.db, f.owner.id, f.org.id)).toEqual([]);
  const status = (await agentStatuses(f.db, f.owner.id, f.org.id)).find((s) => s.agentId === f.agent.id);
  expect(status?.work?.state).not.toBe("later");
});

test("an end Continuar can go on from settles the return of a held ask, which its follow-up carries", async () => {
  f = await setup({ workTools: true, followUps: true });
  const bia = await member("bia");
  // Bia's ask waits for the work's end, which follows it up even when Continuar can go on.
  const { run, turn } = await steeredFromElsewhere(bia.id);
  const line = await returnIn(turn.id);
  await finishRun(turn.id);
  const failed = await finishRun(run.id, {
    status: "failed",
    error: "provider_error: down@Claude: overloaded",
    transcript: TRANSCRIPT,
  });
  await endWork(deps(), failed, "failed");
  expect(await followUpJobs()).toHaveLength(1);
  expect(await returnState(line)).toBe("done");
});

test("an end Continuar can go on from leaves the asker's own return set, since Continuar carries that ask", async () => {
  f = await setup({ workTools: true, followUps: true });
  const { run, turn } = await steeredFromElsewhere();
  const line = await returnIn(turn.id);
  await finishRun(turn.id);
  const failed = await finishRun(run.id, {
    status: "failed",
    error: "provider_error: down@Claude: overloaded",
    transcript: TRANSCRIPT,
  });
  await endWork(deps(), failed, "failed");
  expect(await followUpJobs()).toHaveLength(0);
  expect(await returnState(line)).toBe("pending");
});

test("a work's end settles only the returns of the runs that passed an ask on to it, of its agent and workspace", async () => {
  f = await setup({ workTools: true, followUps: true });
  const { run, turn } = await steeredFromElsewhere();
  const steered = await returnIn(turn.id);
  await finishRun(turn.id);
  const other = await workingAs(f.owner.id, "@dev amanhã me lembra da reunião");
  const unrelated = await returnIn(other.id);
  await finishRun(other.id);
  // The same line, as another agent's and in another workspace.
  const ops = await createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name: "Ops", handle: "ops", role: "Ops", instructions: "", credentialId: f.credential.id },
    { model: "claude-sonnet-5-5" },
  );
  const elsewhere = await createOrganization(f.db, f.owner.id, { name: "Outra" });
  const original = (await messages()).find((m) => m.id === steered);
  if (!original) throw new Error("no line");
  const { id: _, ...copy } = original;
  const [ofOps, ofOtherOrg] = await f.db
    .insert(schema.messages)
    .values([
      { ...copy, authorAgentId: ops.id },
      { ...copy, orgId: elsewhere.organization.id, channelId: elsewhere.general.id },
    ])
    .returning({ id: schema.messages.id });

  await endWork(deps(), await finishRun(run.id), "done");
  expect(await returnState(steered)).toBe("done");
  for (const id of [unrelated, ofOps?.id ?? "", ofOtherOrg?.id ?? ""]) expect(await returnState(id)).toBe("pending");
});

test("a refused steer_work makes no promise and settles nothing", async () => {
  f = await setup({ workTools: true, followUps: true });
  const bia = await member("bia");
  const run = await working("@dev roda a migração da cobrança");
  const { work } = await moved(run, { title: "Migração da cobrança" });
  // Bia's ask is kept for its end, so the end has a follow-up.
  const theirs = await workingAs(bia.id, "@dev no fim avisa o time");
  expect((await callIn(theirs.id, STEER_WORK_TOOL, { work_id: work.id })).result.isError).toBeFalsy();
  await finishRun(theirs.id);
  // Its run is done and its end not yet written: the owner's ask can't join it.
  await finishRun(run.id);
  const turn = await workingAs(f.owner.id, "@dev quando a migração acabar, manda o resultado aqui");
  expect((await callIn(turn.id, STEER_WORK_TOOL, { work_id: work.id })).result.isError).toBe(true);
  expect(await comesBackHere(f.db, turn)).toBe(false);
  const line = await returnIn(turn.id);
  await finishRun(turn.id);

  await endWork(deps(), (await runById(run.id)) as AgentRun, "done");
  expect(await followUpJobs()).toHaveLength(1);
  expect(await returnState(line)).toBe("pending");
});

test("the work card never points to a removed, relocated or expired question or approval", async () => {
  f = await setup();
  const run = await working("@dev revisa o site");
  const { work } = await moved(run);
  const card = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    threadId: null,
    author: { type: "agent", agentId: run.agentId, runId: run.id, hop: run.hop },
    body: "Qual título devo usar?",
  });
  const common = {
    orgId: f.org.id,
    runId: run.id,
    agentId: run.agentId,
    channelId: f.general.id,
    messageId: card.id,
    toolUseId: "awaiting-card",
    expiresAt: new Date(Date.now() + 3600_000),
  };
  await f.db.insert(schema.agentQuestions).values({ ...common, text: card.body });
  const view = () => workView(f.db, f.org.id, work.id);
  const move = (fields: Partial<typeof schema.messages.$inferInsert>) =>
    f.db.update(schema.messages).set(fields).where(eq(schema.messages.id, card.id));
  await f.db.update(schema.agentRuns).set({ status: "waiting_input" }).where(eq(schema.agentRuns.id, run.id));
  expect((await view())?.question?.messageId).toBe(card.id);
  await move({ deletedAt: new Date() });
  expect((await view())?.question).toBeNull();
  await move({ deletedAt: null, threadId: run.triggerMessageId });
  expect((await view())?.question).toBeNull();
  await move({ threadId: null });
  await f.db
    .update(schema.agentQuestions)
    .set({ expiresAt: new Date(0) })
    .where(eq(schema.agentQuestions.runId, run.id));
  expect((await view())?.question).toBeNull();
  await f.db.insert(schema.approvals).values({
    ...common,
    threadRootId: run.triggerMessageId,
    tool: "deploy",
    scope: "deploy",
    params: {},
    actionHash: "test-deploy",
    title: "Deploy",
    ownerUserId: f.owner.id,
  });
  await f.db.update(schema.agentRuns).set({ status: "waiting_approval" }).where(eq(schema.agentRuns.id, run.id));
  expect((await view())?.approval?.messageId).toBe(card.id);
  await move({ threadId: run.triggerMessageId });
  expect((await view())?.threadId).toBe(run.triggerMessageId);
  await move({ deletedAt: new Date() });
  expect((await view())?.approval?.messageId).toBeUndefined();
  await move({ deletedAt: null, threadId: null });
  await f.db
    .update(schema.approvals)
    .set({ expiresAt: new Date(0) })
    .where(eq(schema.approvals.runId, run.id));
  expect((await view())?.approval?.messageId).toBeUndefined();
});
