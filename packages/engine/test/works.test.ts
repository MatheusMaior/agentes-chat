import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { channelTopic } from "@agenteschat/adapters";
import { and, eq, schema, sql, tracingLogger } from "@agenteschat/db";
import { type ModelRequest, systemText } from "@agenteschat/providers";
import type { PGlite } from "@electric-sql/pglite";
import {
  type AgentRun,
  addChannelMember,
  addRunStep,
  answerQuestion,
  cancelRun,
  checkInWork,
  cleanProgressNote,
  continueRun,
  createAgent,
  createChannel,
  createIssue,
  drainOutbox,
  endWork,
  insertMessage,
  invokeToolForRun,
  lastExchange,
  listIssues,
  loadAgentStatuses,
  markChannelRead,
  markThreadConfidential,
  moveToBackground,
  openDm,
  POST_UPDATE_TOOL,
  postWorkUpdate,
  progressNoteOf,
  reconcileWorks,
  recordAgentActions,
  SAY_NOW_TOOL,
  STEER_WORK_TOOL,
  STOP_WORK_TOOL,
  steerWork,
  type ToolSource,
  taskManager,
  WORK_CHECK_IN_JOB,
  WORK_IN_BACKGROUND_TOOL,
  WORK_LIMITS,
  workBrief,
  workView,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";
import { lastText, TRANSCRIPT, workHelpers } from "./work-fixtures";

setDefaultTimeout(30_000);

let f: Fixture;

afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const { deps, ask, runs, works, messages, working, moved, replyHere, runById, finishRun } = workHelpers(() => f);

/** The agent's messages in a thread after a given message, oldest first. */
const saidAfter = async (threadId: string, afterId: string) => {
  const all = await messages();
  const from = all.findIndex((m) => m.id === afterId);
  return all.slice(from + 1).filter((m) => m.authorType === "agent" && m.threadId === threadId);
};

test("work_in_background: progress on the anchor, one report quoting its request, no automatic thread", async () => {
  f = await setup({
    workTools: true,
    reply: (_req, call) =>
      call === 1
        ? {
            chunks: [],
            toolUses: [
              {
                name: WORK_IN_BACKGROUND_TOOL,
                input: {
                  title: "Migrar a cobrança",
                  say: "Vou cuidar disso em segundo plano. Te aviso aqui. O próximo update deve sair em ~10 min.",
                  next_update_minutes: 10,
                  card: true,
                  plan: [{ text: "Ler o esquema" }, { text: "Migrar" }, { text: "Conferir" }],
                },
              },
            ],
          }
        : call === 2
          ? {
              chunks: [],
              toolUses: [
                {
                  name: POST_UPDATE_TOOL,
                  input: {
                    text: "Esquema lido; migrando as tabelas.",
                    plan: [
                      { text: "Ler o esquema", state: "done" },
                      { text: "Migrar", state: "doing" },
                      { text: "Conferir" },
                    ],
                  },
                },
              ],
            }
          : { chunks: ["Pronto: 3 tabelas migradas e conferidas, nada pendente."] },
  });
  const askMsg = await ask("@dev migra a cobrança pro novo esquema");
  await drainOutbox(f.db, f.handlers);

  const [run] = await runs();
  const [work] = await works();
  expect(run?.status).toBe("done");
  expect(work).toMatchObject({ status: "done", how: "agent", ownThread: false, homeThreadId: null, updateSeq: 1 });
  const all = await messages();
  const anchor = all.find((m) => m.id === work?.anchorMessageId);
  expect(anchor?.threadId).toBeNull();
  expect(anchor?.body).toStartWith("Vou cuidar disso em segundo plano.");
  expect(anchor?.meta.longWork).toEqual({ id: work?.id });
  expect(run?.threadRootId).toBe(askMsg.id);
  expect(run?.workId).toBe(work?.id as string);
  const [thread] = await f.db
    .select()
    .from(schema.threads)
    .where(eq(schema.threads.rootMessageId, anchor?.id ?? ""));
  expect(thread).toBeUndefined();
  expect(
    await f.db
      .select()
      .from(schema.threadFollows)
      .where(eq(schema.threadFollows.rootMessageId, anchor?.id ?? "")),
  ).toEqual([]);
  expect(all.filter((m) => m.meta.workUpdate)).toEqual([]);
  expect(work?.lastUpdateText).toBe("Esquema lido; migrando as tabelas.");
  // The report goes home, where it was asked, as a real reply.
  const report = all.find((m) => m.meta.workEnd);
  expect(report).toMatchObject({ threadId: null, body: "Pronto: 3 tabelas migradas e conferidas, nada pendente." });
  expect(report?.meta.workEnd).toEqual({ id: work?.id, status: "done" });
  expect(report?.meta.replyTo).toMatchObject({ messageId: askMsg.id, threadId: null });
  expect(work?.resultMessageId).toBe(report?.id as string);
  expect(askMsg.threadId).toBeNull();
  // The card: the agent's, in this channel, done, with the agent's plan and the update in its activity.
  const issues = await listIssues(f.db, { type: "person", userId: f.owner.id }, f.org.id);
  expect(issues).toHaveLength(1);
  expect(issues[0]).toMatchObject({
    title: "Migrar a cobrança",
    status: "done",
    channelId: f.general.id,
    assignees: [{ type: "agent", id: f.agent.id }],
    blocked: null,
  });
  // Its last update left step 2 in progress; the work has ended, so that step is open again (not done, not spinning).
  expect(issues[0]?.backgroundWork?.plan.map((p) => p.state)).toEqual(["done", "todo", "todo"]);
  const activity = await f.db.select().from(schema.issueActivity);
  expect(activity.some((a) => a.event === "work_update" && a.text === "Esquema lido; migrando as tabelas.")).toBe(true);
  // The move note told it what to do next, on its next call.
  expect(lastText(f.provider.calls[1]?.request as ModelRequest)).toContain("This is now background work");

  // The report notifies the person behind it as news of its own; the update never does.
  await drainOutbox(f.db, f.handlers);
  const notes = await f.db.select().from(schema.notifications);
  expect(notes.some((n) => n.groupKey === `work_end:${work?.id}`)).toBe(true);
  expect(notes.filter((n) => n.groupKey === `work_end:${work?.id}`)).toHaveLength(1);

  // Read where it landed, the report leaves the inbox like any answer there.
  await markChannelRead(f.db, f.owner.id, f.org.id, f.general.id, new Date(), f.pubsub);
  const after = await f.db.select().from(schema.notifications);
  expect(after.filter((n) => n.groupKey === `work_end:${work?.id}`).map((n) => [n.userId, n.doneAt !== null])).toEqual([
    [f.owner.id, true],
  ]);
});

for (const confidential of [false, true]) {
  test(`stopped work has one end and only public updates and receipts (confidential: ${confidential})`, async () => {
    f = await setup();
    const run = await working("@dev atualiza a tarefa");
    const { work } = await moved(run);
    const target = "Transferência pendente";
    if (confidential)
      await f.db.transaction((tx) =>
        markThreadConfidential(tx, {
          orgId: run.orgId,
          channelId: run.channelId,
          rootId: run.threadRootId,
        }),
      );
    await recordAgentActions(f.db, { ...run, runId: run.id }, [
      {
        kind: "issue.updated",
        target: { type: "issue", id: crypto.randomUUID(), title: target },
      },
    ]);
    const update = await postWorkUpdate(deps(), run.id, {
      text: target,
      progressNote: target,
      plan: [{ id: "1", text: target, state: "doing" }],
    });
    expect(update.ok).toBe(!confidential);
    await cancelRun(deps(), f.owner.id, f.org.id, run.id);
    const ends = (await messages()).filter((m) => m.meta.workEnd || m.meta.canceled);
    expect(ends).toHaveLength(1);
    const [receipt] = await f.db.select().from(schema.agentActions).where(eq(schema.agentActions.runId, run.id));
    expect(receipt?.messageId).toBe(confidential ? null : (ends[0]?.id ?? ""));
    const current = await workView(f.db, f.org.id, work.id);
    if (confidential) expect(JSON.stringify([current, ends, await works()])).not.toContain(target);
    else expect(current?.lastUpdate?.text).toBe(target);
  });
}

test("a work frees the conversation: a new message, or a reply in the anchor's thread, starts a reply turn of its own", async () => {
  f = await setup();
  const run = await working("@dev roda a migração");
  const { work, anchor } = await moved(run);
  expect(work.ownThread).toBe(false);

  await ask("@dev quanto é 2+2?");
  const after = await runs();
  expect(after).toHaveLength(2);
  const [first] = after;
  expect(first?.pendingMessageIds).toEqual([]);

  // No mention needed in the work's thread: the message is for its agent, never held by the work at work.
  const reply = await ask("usa o banco de staging", anchor.id);
  const all = await runs();
  expect(all).toHaveLength(3);
  expect(all[0]?.pendingMessageIds).toEqual([]);
  expect(all[2]).toMatchObject({ agentId: f.agent.id, triggerMessageId: reply.id, threadRootId: anchor.id });
  expect((await messages()).find((m) => m.id === reply.id)?.meta).toMatchObject({ forWork: true });
});

test("end to end: asked about a running work, the reply turn answers from what it knows; a change of scope steers the work", async () => {
  const workIdOf = (req: ModelRequest) => /work_id ([0-9a-f-]{36})/.exec(JSON.stringify(req.system))?.[1] ?? "";
  f = await setup({
    workTools: true,
    reply: (req) => {
      const said = lastText(req);
      if (said.includes("testa só a LP"))
        return { chunks: [], toolUses: [{ name: STEER_WORK_TOOL, input: { work_id: workIdOf(req) } }] };
      if (said.includes("Passed on"))
        return { chunks: ["Combinado: passei para o trabalho, ele testa só a LP a partir do próximo passo."] };
      const brief = JSON.stringify(req.system);
      return {
        chunks: [
          brief.includes("Varri 12 páginas") ? "Não, varri 12 páginas até agora, a LP é só a primeira." : "Não sei.",
        ],
      };
    },
  });
  const run = await working("@dev faz o QA do site");
  const { work, anchor } = await moved(run, { title: "QA do site" });
  await postWorkUpdate(deps(), run.id, { text: "Varri 12 páginas; achei 2 links quebrados." });
  // The work's own job is driven by the test: only the reply turns run here.
  await f.db.delete(schema.outbox).where(eq(schema.outbox.kind, "agent_run.execute"));

  const question = await ask("aqui só a LP tá sendo testada?", anchor.id);
  await drainOutbox(f.db, f.handlers);
  expect((await saidAfter(anchor.id, question.id)).map((m) => m.body)).toEqual([
    "Não, varri 12 páginas até agora, a LP é só a primeira.",
  ]);
  const brief = JSON.stringify(f.provider.calls[0]?.request.system);
  expect(brief).toContain(`work_id ${work.id}: \\"QA do site\\"`);
  expect(brief).toContain("Updates so far");
  // The work kept running, and its inbox didn't get the question.
  const [stillWorking] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, run.id));
  expect(stillWorking).toMatchObject({ status: "running", pendingMessageIds: [] });
  expect((await works())[0]?.status).toBe("live");

  const change = await ask("testa só a LP", anchor.id);
  await drainOutbox(f.db, f.handlers);
  const [steered] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, run.id));
  expect(steered).toMatchObject({ status: "running", pendingMessageIds: [change.id] });
  expect((await saidAfter(anchor.id, change.id)).map((m) => m.body)).toEqual([
    "Combinado: passei para o trabalho, ele testa só a LP a partir do próximo passo.",
  ]);
});

test("a work waiting on a person's help still takes their message; one waiting for its computer leaves it to a reply turn", async () => {
  f = await setup();
  const run = await working("@dev entra no painel");
  const { anchor } = await moved(run);
  await f.db.update(schema.agentRuns).set({ status: "waiting_input" }).where(eq(schema.agentRuns.id, run.id));
  const done = await replyHere(anchor.id, "pronto, loguei");
  const [waiting] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, run.id));
  expect(waiting?.pendingMessageIds).toEqual([done.id]);
  expect(await runs()).toHaveLength(1);

  await f.db
    .update(schema.agentRuns)
    .set({ pendingMessageIds: [], transcript: { waitingForBrain: { code: "busy", waitId: "w1", machineId: "m1" } } })
    .where(eq(schema.agentRuns.id, run.id));
  const later = await replyHere(anchor.id, "e aí?");
  const all = await runs();
  expect(all).toHaveLength(2);
  expect(all[1]?.triggerMessageId).toBe(later.id);
});

test("in the work's thread, a reply that names a person talks to them: no reply turn, the router decides", async () => {
  f = await setup();
  const run = await working("@dev faz o QA do site");
  const { anchor } = await moved(run);
  const bia = await addMember(f.db, f.org.id, "member", "bia");
  await f.db
    .update(schema.organizationMembers)
    .set({ handle: "bia" })
    .where(eq(schema.organizationMembers.userId, bia.id));
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: bia.id });
  const toBia = await ask("@bia dá uma olhada nos links quebrados", anchor.id);
  expect(toBia.mentionedUserIds).toEqual([bia.id]);
  expect(toBia.meta.forWork).toBeUndefined();
  expect(await runs()).toHaveLength(1);
  expect((await runs())[0]?.pendingMessageIds).toEqual([]);
});

test("a work left by an archived agent claims no reply in its thread: the router decides", async () => {
  f = await setup();
  const run = await working("@dev faz o QA do site");
  const { anchor } = await moved(run);
  await f.db.update(schema.agents).set({ archivedAt: new Date() }).where(eq(schema.agents.id, f.agent.id));
  const reply = await ask("alguém sabe como ficou o QA?", anchor.id);
  expect(reply.meta.forWork).toBeUndefined();
  expect(await runs()).toHaveLength(1);
});

test("steer_work into a work whose run ended meanwhile: refused, and the message stays with the reply turn", async () => {
  f = await setup({ workTools: true });
  const run = await working("@dev faz o QA do site");
  const { work, anchor } = await moved(run);
  const reply = await working("testa só a LP", anchor.id);
  // The work's run ended; its work isn't closed yet (the sweep does that).
  await f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.id, run.id));
  const steer = await invokeToolForRun(
    { ...deps(), tools: f.tools ?? null },
    { orgId: f.org.id, agentId: f.agent.id, runId: reply.id, machineId: "" },
    { id: "s1", name: STEER_WORK_TOOL, input: { work_id: work.id } },
  );
  expect(steer.result.isError).toBe(true);
  expect(steer.result.content).toContain("already ended");
  const [ended] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, run.id));
  expect(ended?.pendingMessageIds).toEqual([]);
});

test("in a DM too; asked inside a thread, the work keeps the thread and the agent answers there in a new run", async () => {
  f = await setup();
  const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
  const run = await working("gera o relatório de churn", undefined, dm.id);
  await moved(run);
  await ask("e o resumo de ontem?", undefined, f.owner.id, dm.id);
  expect(await runs()).toHaveLength(2);

  const root = await ask("Deploy de hoje");
  const inThread = await working("@dev investiga os erros", root.id);
  const out = await moved(inThread);
  expect(out.work.ownThread).toBe(false);
  expect(out.anchor.threadId).toBe(root.id);
  await ask("@dev e o log do worker?", root.id);
  const all = await runs();
  expect(all).toHaveLength(4);
  expect(all.find((r) => r.id === inThread.id)?.pendingMessageIds).toEqual([]);
});

test("a work brief distinguishes this thread from a sibling thread and the main timeline", async () => {
  f = await setup({ workTools: true });
  const root = await ask("A edição de hoje");
  const sibling = await ask("O anúncio de amanhã");
  const main = await moved(await working("@dev revisa a capa"), { title: "A capa" });
  const here = await moved(await working("@dev confere as datas", root.id), { title: "As datas" });
  const other = await moved(await working("@dev ajusta o preço", sibling.id), { title: "O preço" });
  const viewer = await working("@dev como vai?", root.id);
  const brief = (await workBrief(f.db, viewer))?.split("\n");
  const line = (id: string) => brief?.find((l) => l.startsWith(`- work_id ${id}:`));
  expect(line(main.work.id)).toContain("in the main conversation outside this thread");
  expect(line(other.work.id)).toContain("in a separate thread");
  expect(line(here.work.id)).toContain("As datas");
  expect(line(here.work.id)).not.toContain("thread");
});

test("an explicit reply beside one of two works can only steer or stop that one, even with another reply running", async () => {
  f = await setup({ workTools: true });
  const first = await working("@dev edita o anúncio");
  const older = await moved(first, { title: "Anúncio" });
  const second = await working("@dev confere o orçamento");
  const newer = await moved(second, { title: "Orçamento" });
  const unrelated = await working("@dev qual o prazo?");
  const quote = await replyHere(older.anchor.id, "Tira a última frase");
  expect((await runById(unrelated.id))?.pendingMessageIds).toEqual([]);
  const run = (await runs()).find((r) => r.triggerMessageId === quote.id);
  if (!run) throw new Error("missing directed turn");
  const turn = await finishRun(run.id, { status: "running" });
  expect((await messages()).find((m) => m.id === quote.id)?.meta).toMatchObject({ replyToWorkId: older.work.id });
  const brief = await workBrief(f.db, turn);
  expect(brief).toContain(`replied directly to work_id ${older.work.id}`);
  expect(brief?.indexOf(older.work.id) ?? -1).toBeLessThan(brief?.indexOf(newer.work.id) ?? -1);
  const refused = await steerWork(deps(), turn, newer.work.id);
  expect(refused.ok).toBe(false);
  const stop = await invokeToolForRun(
    { ...deps(), tools: f.tools ?? null },
    { orgId: f.org.id, agentId: f.agent.id, runId: turn.id, machineId: "" },
    {
      id: "stop-wrong",
      name: STOP_WORK_TOOL,
      input: { work_id: newer.work.id },
    },
  );
  expect(stop.result.isError).toBe(true);
  expect(await runById(second.id)).toMatchObject({ status: "running", pendingMessageIds: [] });
  expect(await steerWork(deps(), turn, older.work.id)).toMatchObject({ ok: true, delivered: 1 });
  expect((await runById(first.id))?.pendingMessageIds).toEqual([quote.id]);
});

test("the conversation's run knows the work, passes a message on with steer_work, and stop_work asks the right person", async () => {
  f = await setup({ workTools: true });
  const run = await working("@dev roda a migração");
  const { work } = await moved(run);
  const other = await working("@dev aliás, usa o banco de staging");
  const brief = await workBrief(f.db, other);
  expect(brief).toContain(`work_id ${work.id}`);
  const id = { orgId: f.org.id, agentId: f.agent.id, runId: other.id, machineId: "" };
  const steer = await invokeToolForRun({ ...deps(), tools: f.tools ?? null }, id, {
    id: "s1",
    name: STEER_WORK_TOOL,
    input: { work_id: work.id },
  });
  expect(steer.result.isError).not.toBe(true);
  const [target] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, run.id));
  expect(target?.pendingMessageIds).toContain(other.triggerMessageId);

  // Someone else's message can't stop the owner's work.
  const bia = await addMember(f.db, f.org.id, "member", "bia");
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: bia.id });
  await f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.id, other.id));
  const before = new Set((await runs()).map((r) => r.id));
  await ask("@dev para a migração", undefined, bia.id);
  const theirs = (await runs()).find((r) => !before.has(r.id)) as AgentRun;
  await f.db.update(schema.agentRuns).set({ status: "running" }).where(eq(schema.agentRuns.id, theirs.id));
  const refused = await invokeToolForRun(
    { ...deps(), tools: f.tools ?? null },
    { ...id, runId: theirs.id },
    { id: "s2", name: STOP_WORK_TOOL, input: { work_id: work.id } },
  );
  expect(refused.result.isError).toBe(true);
  expect(refused.result.content).toContain("Only who asked");
});

test("a work parked on usage: the brief and steer_work say until when, never that it reads it now", async () => {
  f = await setup({ workTools: true });
  const run = await working("@dev roda a migração");
  const { work } = await moved(run);
  const resetsAt = new Date(Date.now() + 90 * 60_000);
  const until = `until ${resetsAt.toISOString().slice(11, 16)} UTC`;
  const park = (code: string) =>
    f.db
      .update(schema.agentRuns)
      .set({
        status: "waiting_input",
        transcript: { waitingForBrain: { code, waitId: "w1", machineId: "", resetsAt } },
      })
      .where(eq(schema.agentRuns.id, run.id));
  const steer = (other: AgentRun) =>
    invokeToolForRun(
      { ...deps(), tools: f.tools ?? null },
      { orgId: f.org.id, agentId: f.agent.id, runId: other.id, machineId: "" },
      { id: "s1", name: STEER_WORK_TOOL, input: { work_id: work.id } },
    );

  // At its plan's limit: this run thinks with something that has room, so it may do it itself.
  await park("plan_limit");
  const other = await working("@dev aliás, usa o banco de staging");
  const brief = await workBrief(f.db, other);
  expect(brief).toContain(`"Migrar a cobrança" (paused at its plan's limit ${until})`);
  expect(brief).toContain(`stop that work with ${STOP_WORK_TOOL}`);
  const passed = await steer(other);
  // The delivery record still identifies the work even though the agent hears that it must wait.
  const steps = await f.db.select().from(schema.agentRunSteps).where(eq(schema.agentRunSteps.runId, other.id));
  expect(steps.find((s) => s.kind === "tool_result")?.data).toMatchObject({
    name: STEER_WORK_TOOL,
    data: { steeredWork: work.id },
  });
  expect(passed.result.content).not.toContain("reads it now");
  expect(passed.result.content).toContain(`paused at its plan's limit ${until}`);
  expect(passed.result.content).toContain(`do it here in this run and stop that work with ${STOP_WORK_TOOL}`);
  // Still passed on: it reads it when it goes on, unless that work is stopped first.
  const [parked] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, run.id));
  expect(parked?.pendingMessageIds).toContain(other.triggerMessageId);

  // Near its plan's limit: replies go on there, but long work would pause the same, so nothing to take over.
  await park("usage_pause");
  await f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.id, other.id));
  const third = await working("@dev e confere os índices depois");
  const nearBrief = await workBrief(f.db, third);
  expect(nearBrief).toContain(`(paused near its plan's limit ${until})`);
  expect(nearBrief).not.toContain("do it here");
  const near = await steer(third);
  expect(near.result.content).toContain(`paused near its plan's limit ${until}`);
  expect(near.result.content).not.toContain("do it here");
});

test("the safety net: a slow tool past the time moves the run by itself, and the brain hears it", async () => {
  const slow: ToolSource = {
    name: "slow",
    tools: async () => [
      {
        name: "build",
        description: "Build",
        scope: "context:read",
        inputSchema: { type: "object", properties: {} },
        execute: async () => {
          await Bun.sleep(400);
          return { content: "built" };
        },
      },
    ],
  };
  f = await setup({
    workTools: true,
    toolSources: [slow],
    workAuto: { afterMs: 100, tickMs: 20 },
    reply: (_req, call) =>
      call === 1 ? { chunks: [], toolUses: [{ name: "build", input: {} }] } : { chunks: ["Build pronto."] },
  });
  await ask("@dev builda o app");
  await drainOutbox(f.db, f.handlers);
  const [work] = await works();
  expect(work).toMatchObject({ how: "auto", status: "done" });
  const anchor = (await messages()).find((m) => m.id === work?.anchorMessageId);
  expect(anchor?.meta).toMatchObject({ longWork: { id: work?.id, auto: true }, bodyCode: "work_auto_moved" });
  // The brain's next call hears it, and is asked to say what it does in its first update and to name the work (no
  // model named it here).
  const heard = f.provider.calls.slice(1).map((c) => JSON.stringify(c.request.messages));
  const note = heard.find((m) => m.includes("the server moved it to the background"));
  expect(note).toContain(`post one line with ${POST_UPDATE_TOOL}`);
  expect(note).toContain("`title`");
  const report = (await messages()).find((m) => m.meta.workEnd);
  expect(report?.body).toBe("Build pronto.");
  expect(report?.threadId).toBeNull();
});

test("the safety net counts calls too", async () => {
  const quick: ToolSource = {
    name: "quick",
    tools: async () => [
      {
        name: "look",
        description: "Look",
        scope: "context:read",
        inputSchema: { type: "object", properties: {} },
        execute: async () => {
          await Bun.sleep(40);
          return { content: "ok" };
        },
      },
    ],
  };
  f = await setup({
    workTools: true,
    toolSources: [quick],
    workAuto: { afterCalls: 2, minMs: 50, tickMs: 10 },
    reply: (_req, call) =>
      call <= 4 ? { chunks: [], toolUses: [{ name: "look", input: {} }] } : { chunks: ["Feito."] },
  });
  await ask("@dev confere tudo");
  await drainOutbox(f.db, f.handlers);
  const [work] = await works();
  expect(work?.how).toBe("auto");
});

test("the safety net leaves a quick answer of many fast calls in the conversation", async () => {
  const quick: ToolSource = {
    name: "quick",
    tools: async () => [
      {
        name: "look",
        description: "Look",
        scope: "context:read",
        inputSchema: { type: "object", properties: {} },
        execute: async () => {
          await Bun.sleep(5);
          return { content: "ok" };
        },
      },
    ],
  };
  f = await setup({
    workTools: true,
    toolSources: [quick],
    workAuto: { afterCalls: 2, tickMs: 10 },
    reply: (_req, call) =>
      call <= 6 ? { chunks: [], toolUses: [{ name: "look", input: {} }] } : { chunks: ["Está em config/upload.ts."] },
  });
  await ask("@dev onde está o limite de upload?");
  await drainOutbox(f.db, f.handlers);
  expect(await works()).toHaveLength(0);
  expect((await messages()).at(-1)).toMatchObject({ body: "Está em config/upload.ts.", threadId: null });
});

test("the safety net leaves a run that is talking with its person where the conversation is", async () => {
  // The case behind the addendum of 2026-12-20: the video made, the agent says so and delivers it; moved then, the
  // delivery and the next question went to a thread while the person went on writing in the timeline.
  const render: ToolSource = {
    name: "render",
    tools: async () => [
      {
        name: "render",
        description: "Render",
        scope: "context:read",
        inputSchema: { type: "object", properties: {} },
        execute: async () => {
          await Bun.sleep(1200);
          return { content: "rendered" };
        },
      },
    ],
  };
  f = await setup({
    workTools: true,
    sayNow: true,
    toolSources: [render],
    workAuto: { afterMs: 2000, tickMs: 20 },
    reply: (_req, call) =>
      call === 1
        ? { chunks: [], toolUses: [{ name: "render", input: {} }] }
        : call === 2
          ? {
              chunks: [],
              toolUses: [
                { name: SAY_NOW_TOOL, input: { text: "Vídeo pronto, já te mando." } },
                { name: "render", input: {} },
              ],
            }
          : { chunks: ["Aqui está o vídeo."] },
  });
  await ask("@dev gera o vídeo");
  await drainOutbox(f.db, f.handlers);
  // Past the 2 s of work, but its line came 1.2 s in: the net waits for 2 s without a word, and the run ends first.
  expect(await works()).toHaveLength(0);
  const said = (await messages()).filter((m) => m.authorType === "agent");
  expect(said.map((m) => [m.body, m.threadId])).toEqual([
    ["Vídeo pronto, já te mando.", null],
    ["Aqui está o vídeo.", null],
  ]);
});

test("lastExchange: the run's own lines and the people's messages it read, never another's or an agent's", async () => {
  f = await setup();
  const run = await working("@dev gera o vídeo");
  const minuteAgo = () => new Date(Date.now() - 60_000);
  // The message that started it is no exchange: the net counts from the start anyway.
  expect(await lastExchange(f.db, run, minuteAgo())).toBeNull();
  const line = (runId: string) =>
    insertMessage(f.db, {
      orgId: f.org.id,
      channelId: run.channelId,
      author: { type: "agent", agentId: run.agentId, runId: null, hop: 1, stretchId: null, forRunId: runId },
      body: "Gerando agora.",
      meta: { sayNow: { runId } },
    });
  // Another run's line is not this run's word.
  await line(crypto.randomUUID());
  expect(await lastExchange(f.db, run, minuteAgo())).toBeNull();
  // An agent's message it read is not its person's word; a person's is.
  const note = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: run.channelId,
    author: { type: "agent", agentId: run.agentId, runId: null, hop: 1, stretchId: null },
    body: "Um colega respondeu.",
    meta: {},
  });
  await addRunStep(f.db, run, "context", { steeredMessageIds: [note.id] });
  expect(await lastExchange(f.db, run, minuteAgo())).toBeNull();
  const person = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: run.channelId,
    author: { type: "person", userId: f.owner.id },
    body: "usa a voz do HeyGen",
  });
  await addRunStep(f.db, run, "context", { steeredMessageIds: [person.id] });
  const read = await lastExchange(f.db, run, minuteAgo());
  expect(read).toBeInstanceOf(Date);
  // Its own line counts, and nothing counts from before `since`.
  await line(run.id);
  expect((await lastExchange(f.db, run, minuteAgo()))?.getTime()).toBeGreaterThanOrEqual(read?.getTime() ?? 0);
  expect(await lastExchange(f.db, run, new Date(Date.now() + 60_000))).toBeNull();
});

test("lastExchange looks each message it read up by its id, never through every message", async () => {
  f = await setup();
  const run = await working("@dev gera o vídeo");
  const logger = tracingLogger as unknown as { logQuery: (query: string, params: unknown[]) => void };
  const log = logger.logQuery;
  let asked = { query: "", params: [] as unknown[] };
  logger.logQuery = (query, params) => {
    asked = { query, params };
    log.call(logger, query, params);
  };
  try {
    await lastExchange(f.db, run, new Date());
  } finally {
    logger.logQuery = log;
  }
  expect(asked.query).toContain("steeredMessageIds");
  await f.db.execute(sql`set enable_seqscan = off`);
  const { rows } = await (f.db as unknown as { $client: PGlite }).$client.query(`explain ${asked.query}`, asked.params);
  await f.db.execute(sql`reset enable_seqscan`);
  // No index lists messages by workspace or author: a plan that doesn't go by id reads whole partitions.
  expect(JSON.stringify(rows)).not.toContain("Seq Scan on messages");
});

test("the promise: a nudge when no update came, then exactly one update of the server's; a racing update wins", async () => {
  f = await setup();
  await f.db.update(schema.users).set({ locale: "es" }).where(eq(schema.users.id, f.owner.id));
  const run = await working("@dev roda a migração");
  const { work } = await moved(run);
  const due = new Date((work.nextUpdateAt as Date).getTime() + 1000);
  // A check before its time does nothing.
  expect(await checkInWork(deps(), f.org.id, { workId: work.id, seq: 0, phase: "nudge" })).toBe("none");
  expect(await checkInWork(deps(), f.org.id, { workId: work.id, seq: 0, phase: "nudge" }, due)).toBe("nudged");
  const nudge = (await messages()).find(
    (m) => (m.meta.notice as { kind?: string } | undefined)?.kind === "work_check_in",
  );
  expect(nudge?.body).toContain("You promised an update");
  const [r] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, run.id));
  expect(r?.pendingMessageIds).toContain(nudge?.id as string);
  const fallback = await f.db
    .select()
    .from(schema.outbox)
    .where(and(eq(schema.outbox.kind, WORK_CHECK_IN_JOB)));
  expect(fallback.some((j) => j.payload.phase === "fallback")).toBe(true);

  const later = new Date(due.getTime() + WORK_LIMITS.graceMs);
  expect(await checkInWork(deps(), f.org.id, { workId: work.id, seq: 0, phase: "fallback" }, later)).toBe("posted");
  // The same job again (a redelivery) posts nothing more.
  expect(await checkInWork(deps(), f.org.id, { workId: work.id, seq: 0, phase: "fallback" }, later)).toBe("none");
  const auto = (await messages()).filter((m) => (m.meta.workUpdate as { auto?: boolean } | undefined)?.auto);
  expect(auto).toHaveLength(0);
  // In the language of whom the work is for, visible on the live card.
  const view = await workView(f.db, f.org.id, work.id);
  expect(view?.threadId).toBeNull();
  expect(view?.lastUpdate?.text).toStartWith("Sigo en ello (");
  const [after] = await f.db.select().from(schema.agentWorks).where(eq(schema.agentWorks.id, work.id));
  expect(after?.updateSeq).toBe(1);
  expect((after?.nextUpdateAt?.getTime() ?? 0) - later.getTime()).toBe(10 * 60_000);

  // The agent's own update racing the server's advances the card once.
  const seq = after?.updateSeq ?? 1;
  const agentUpdate = await postWorkUpdate(
    deps(),
    run.id,
    { text: "Tabelas migradas.", important: true },
    new Date(later.getTime() + 61_000),
  );
  expect(agentUpdate.ok).toBe(true);
  // The update answers the nudge it hadn't read yet: it no longer waits for the run's next step.
  const [read] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, run.id));
  expect(read?.pendingMessageIds).not.toContain(nudge?.id as string);
  expect(
    await checkInWork(
      deps(),
      f.org.id,
      { workId: work.id, seq, phase: "fallback" },
      new Date(later.getTime() + 999_000),
    ),
  ).toBe("none");
});

test("updates: 5 minutes apart unless important (then a minute), the promise clamped to 5–20", async () => {
  f = await setup();
  const run = await working("@dev roda a migração");
  const { work } = await moved(run);
  const t0 = new Date();
  const first = await postWorkUpdate(deps(), run.id, { text: "Começando.", nextUpdateMin: 60 }, t0);
  expect(first.ok && first.work.nextUpdateAt?.getTime()).toBe(t0.getTime() + 20 * 60_000);
  const soon = await postWorkUpdate(deps(), run.id, { text: "Mais um." }, new Date(t0.getTime() + 2 * 60_000));
  expect(soon.ok).toBe(false);
  expect(!soon.ok && soon.quiet && soon.reason).toStartWith("Not posted: your last update went out 2 min ago");
  expect(!soon.ok && soon.reason).toEndWith("send it with important.");
  // Too soon for a line, but the plan it carried still moves the card.
  const posted = (await messages()).filter((m) => m.meta.workUpdate).length;
  const plan = [{ id: "s1", text: "Migrar", state: "doing" as const }];
  const planned = await postWorkUpdate(
    deps(),
    run.id,
    { text: "Migrando.", plan },
    new Date(t0.getTime() + 2 * 60_000),
  );
  expect(!planned.ok && planned.quiet && planned.reason).toStartWith("Plan saved; the line was not posted");
  expect((await workView(f.db, f.org.id, work.id))?.plan).toEqual(plan);
  expect((await messages()).filter((m) => m.meta.workUpdate)).toHaveLength(posted);
  const important = await postWorkUpdate(
    deps(),
    run.id,
    { text: "Bloqueado: falta a chave.", important: true, nextUpdateMin: 1 },
    new Date(t0.getTime() + 2 * 60_000),
  );
  expect(important.ok && important.work.nextUpdateAt?.getTime()).toBe(t0.getTime() + 7 * 60_000);
  const tooFast = await postWorkUpdate(
    deps(),
    run.id,
    { text: "De novo.", important: true },
    new Date(t0.getTime() + 2.5 * 60_000),
  );
  expect(tooFast.ok).toBe(false);
});

test("the progress note: kept even when the line is too soon, never posted, and what the run reads again", async () => {
  f = await setup();
  const run = await working("@dev roda a migração");
  const { work } = await moved(run);
  const t0 = new Date();
  await postWorkUpdate(deps(), run.id, { text: "Começando.", progressNote: cleanProgressNote("feito: nada") }, t0);
  const note = "feito: tabela users (id 42)\npróximo: orders\ntoken ghp_FAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKE";
  const soon = await postWorkUpdate(
    deps(),
    run.id,
    { text: "Mais um.", progressNote: cleanProgressNote(note) },
    new Date(t0.getTime() + 60_000),
  );
  expect(soon.ok).toBe(false);
  expect(!soon.ok && soon.reason).toStartWith("Note saved. Not posted");
  const kept = await progressNoteOf(f.db, { orgId: f.org.id, agentId: run.agentId, workId: work.id });
  expect(kept).toStartWith("feito: tabela users (id 42)\npróximo: orders");
  expect(kept).not.toContain("ghp_FAKE");
  // A note alone is saved quietly, even once a line would be due: nothing is posted.
  const before = (await messages()).length;
  const alone = await postWorkUpdate(
    deps(),
    run.id,
    { text: "", progressNote: cleanProgressNote("feito: orders") },
    new Date(t0.getTime() + 10 * 60_000),
  );
  expect(alone).toMatchObject({ ok: false, quiet: true, reason: "Note saved; nothing posted. Keep working." });
  expect(await progressNoteOf(f.db, { orgId: f.org.id, agentId: run.agentId, workId: work.id })).toBe("feito: orders");
  expect(await messages()).toHaveLength(before);
  expect((await messages()).some((m) => m.body.includes("tabela users"))).toBe(false);
});

test("waiting: no timer while it waits, the line says on what, and it starts over on resume", async () => {
  f = await setup();
  const run = await working("@dev roda a migração");
  const { work } = await moved(run);
  await f.db.update(schema.agentRuns).set({ status: "waiting_approval" }).where(eq(schema.agentRuns.id, run.id));
  const { pauseWorkTimer, resumeWorkTimer } = await import("../src/works");
  await pauseWorkTimer(deps(), { ...run, workId: work.id });
  let view = await workView(f.db, f.org.id, work.id);
  expect(view).toMatchObject({ state: "waiting_approval", nextUpdateAt: null });
  expect(
    await checkInWork(deps(), f.org.id, { workId: work.id, seq: 0, phase: "nudge" }, new Date(Date.now() + 3600_000)),
  ).toBe("none");
  await f.db
    .update(schema.agentRuns)
    .set({
      status: "waiting_input",
      transcript: { waitingForBrain: { code: "usage_pause", until: "2026-11-02T14:00:00.000Z" } },
    })
    .where(eq(schema.agentRuns.id, run.id));
  view = await workView(f.db, f.org.id, work.id);
  expect(view).toMatchObject({ state: "paused", pausedUntil: "2026-11-02T14:00:00.000Z" });
  await f.db.update(schema.agentRuns).set({ status: "running" }).where(eq(schema.agentRuns.id, run.id));
  const now = new Date();
  await resumeWorkTimer(deps(), { ...run, workId: work.id }, now);
  view = await workView(f.db, f.org.id, work.id);
  expect(view?.state).toBe("working");
  expect(Date.parse(view?.nextUpdateAt ?? "")).toBe(now.getTime() + 10 * 60_000);
});

test("waiting on an approval, the view says whom it was asked of: the agent's owner, not every admin", async () => {
  f = await setup();
  const run = await working("@dev roda a migração");
  const { work } = await moved(run);
  const ana = await addMember(f.db, f.org.id, "admin", "ana");
  await f.db.update(schema.agentRuns).set({ status: "waiting_approval" }).where(eq(schema.agentRuns.id, run.id));
  expect((await workView(f.db, f.org.id, work.id))?.approval).toEqual({ askedOf: [] });
  await f.db.insert(schema.approvals).values({
    orgId: f.org.id,
    runId: run.id,
    agentId: run.agentId,
    channelId: f.general.id,
    threadRootId: work.anchorMessageId,
    toolUseId: "tu-1",
    tool: "deploy",
    scope: "deploy",
    params: {},
    actionHash: "h-1",
    title: "Deploy",
    ownerUserId: f.owner.id,
    expiresAt: new Date(Date.now() + 3600_000),
  });
  const view = await workView(f.db, f.org.id, work.id);
  expect(view?.approval).toEqual({ askedOf: [f.owner.id] });
  expect(view?.approval?.askedOf).not.toContain(ana.id);
  await f.db.update(schema.agentRuns).set({ status: "running" }).where(eq(schema.agentRuns.id, run.id));
  expect((await workView(f.db, f.org.id, work.id))?.approval).toBeNull();
});

test("waiting on an answer, the view says what it asked, in one line and only while the question is open", async () => {
  f = await setup();
  const run = await working("@dev roda a migração");
  const { work } = await moved(run);
  const question = (over: Partial<typeof schema.agentQuestions.$inferInsert> = {}) => ({
    orgId: f.org.id,
    runId: run.id,
    agentId: run.agentId,
    channelId: f.general.id,
    toolUseId: "tu-1",
    text: "Envio agora\n\npara @ana ou espero?",
    expiresAt: new Date(Date.now() + 3600_000),
    ...over,
  });
  const [first] = await f.db.insert(schema.agentQuestions).values(question()).returning();
  await f.db.insert(schema.agentQuestions).values(question({ toolUseId: "tu-2", text: "E a outra?" }));
  await f.db.update(schema.agentRuns).set({ status: "waiting_input" }).where(eq(schema.agentRuns.id, run.id));
  expect(await workView(f.db, f.org.id, work.id)).toMatchObject({
    state: "waiting_input",
    question: { text: "Envio agora para ana ou espero?", messageId: null },
  });
  // A question another conversation holds stays out of a view this one's readers get.
  await f.db.update(schema.agentQuestions).set({ channelId: f.org.id }).where(eq(schema.agentQuestions.runId, run.id));
  expect((await workView(f.db, f.org.id, work.id))?.question).toBeNull();
  await f.db
    .update(schema.agentQuestions)
    .set({ channelId: f.general.id })
    .where(eq(schema.agentQuestions.runId, run.id));
  await f.db
    .update(schema.agentQuestions)
    .set({ status: "answered" })
    .where(eq(schema.agentQuestions.id, first?.id as string));
  expect((await workView(f.db, f.org.id, work.id))?.question?.text).toBe("E a outra?");
  await f.db.update(schema.agentRuns).set({ status: "running" }).where(eq(schema.agentRuns.id, run.id));
  expect((await workView(f.db, f.org.id, work.id))?.question).toBeNull();
});

test("cards: none for a quick run nor a short auto work; card: true makes one; a named issue is reused untouched", async () => {
  f = await setup();
  const quick = await working("@dev oi");
  await f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.id, quick.id));
  const short = await working("@dev confere o build");
  // No model to name it: no title, never the ask's own words.
  const auto = await moveToBackground(deps(), short.id, { how: "auto", title: "" });
  expect(auto?.work.title).toBe("");
  expect(await listIssues(f.db, { type: "person", userId: f.owner.id }, f.org.id)).toHaveLength(0);

  const existing = await createIssue(deps(), { type: "person", userId: f.owner.id }, f.org.id, {
    title: "Cobrança nova",
    criteria: ["Sem perda de dados"],
    assignees: [{ type: "agent", id: f.agent.id }],
    channelId: f.general.id,
  });
  const reuse = await working("@dev pega a #1");
  const named = await moved(reuse, { card: existing.number });
  const [linked] = await f.db.select().from(schema.agentWorks).where(eq(schema.agentWorks.id, named.work.id));
  expect(linked?.issueId).toBe(existing.id);
  const [issue] = await f.db.select().from(schema.issues).where(eq(schema.issues.id, existing.id));
  expect(issue?.criteria.map((c) => c.text)).toEqual(["Sem perda de dados"]);
  expect(issue?.status).toBe("in_progress");

  const fresh = await working("@dev monta o relatório");
  const made = await moved(fresh, { card: true, title: "Relatório de churn" });
  const [w] = await f.db.select().from(schema.agentWorks).where(eq(schema.agentWorks.id, made.work.id));
  const [card] = await f.db
    .select()
    .from(schema.issues)
    .where(eq(schema.issues.id, w?.issueId ?? ""));
  expect(card).toMatchObject({ title: "Relatório de churn", status: "in_progress", channelId: f.general.id });

  // Failed: the blocked badge, in its stage. Stopped: back to A fazer.
  await f.db
    .update(schema.agentRuns)
    .set({ status: "failed", error: "budget_exceeded" })
    .where(eq(schema.agentRuns.id, fresh.id));
  await endWork(deps(), { ...fresh, workId: made.work.id, error: "budget_exceeded" }, "failed");
  const [failed] = await f.db
    .select()
    .from(schema.issues)
    .where(eq(schema.issues.id, card?.id ?? ""));
  expect(failed?.blocked).toMatchObject({ reason: "failed", text: "run.budget_exceeded" });
  expect(failed?.status).toBe("in_progress");
  await cancelRun(deps(), f.owner.id, f.org.id, reuse.id);
  const [stopped] = await f.db.select().from(schema.issues).where(eq(schema.issues.id, existing.id));
  expect(stopped?.status).toBe("todo");
  const end = (await messages()).find((m) => (m.meta.workEnd as { id?: string } | undefined)?.id === named.work.id);
  expect(end?.meta.workEnd).toMatchObject({ status: "canceled", byUserId: f.owner.id });
  // Stopped: by whom, in the person's words.
  expect(end?.meta.bodyParams).toMatchObject({ byName: f.owner.name });
  expect(await workView(f.db, f.org.id, named.work.id)).toMatchObject({
    canceledByUserId: f.owner.id,
    canceledByAgentId: null,
  });
  // The right hand's stop at the person's word: the view names both, so its line names the right hand.
  await f.db
    .update(schema.agentRuns)
    .set({ error: `canceled_by:${f.owner.id}|agent:agent-lodi` })
    .where(eq(schema.agentRuns.id, reuse.id));
  expect(await workView(f.db, f.org.id, named.work.id)).toMatchObject({
    canceledByUserId: f.owner.id,
    canceledByAgentId: "agent-lodi",
  });
});

test("a work 15 minutes old gets its card at its check-in", async () => {
  f = await setup();
  const run = await working("@dev roda a migração");
  const { work } = await moved(run);
  const at = new Date(Date.now() + WORK_LIMITS.cardAfterMs + 60_000);
  await checkInWork(deps(), f.org.id, { workId: work.id, seq: 0, phase: "nudge" }, at);
  const [w] = await f.db.select().from(schema.agentWorks).where(eq(schema.agentWorks.id, work.id));
  expect(w?.issueId).not.toBeNull();
});

test("a work that posts its updates on time still gets its card at 15 minutes", async () => {
  f = await setup();
  const run = await working("@dev roda a migração");
  const { work } = await moved(run, { title: "Migrar a cobrança" });
  const t0 = work.startedAt.getTime();
  expect((await postWorkUpdate(deps(), run.id, { text: "Lendo o esquema." }, new Date(t0 + 8 * 60_000))).ok).toBe(true);
  // The move queued the card's own check, at 15 minutes.
  const jobs = await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, WORK_CHECK_IN_JOB));
  const card = jobs.find((j) => j.payload.phase === "card");
  expect(card?.nextAttemptAt.getTime()).toBe(t0 + WORK_LIMITS.cardAfterMs);
  await checkInWork(deps(), f.org.id, { workId: work.id, seq: 0, phase: "card" }, new Date(t0 + 15 * 60_000));
  const [w] = await f.db.select().from(schema.agentWorks).where(eq(schema.agentWorks.id, work.id));
  expect(w?.issueId).not.toBeNull();
});

test("a fallback queued before a wait doesn't fire on the promise that restarted after it", async () => {
  f = await setup();
  const run = await working("@dev roda a migração");
  const { work } = await moved(run);
  const due = (work.nextUpdateAt as Date).getTime();
  expect(await checkInWork(deps(), f.org.id, { workId: work.id, seq: 0, phase: "nudge" }, new Date(due + 1000))).toBe(
    "nudged",
  );
  const [job] = (await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, WORK_CHECK_IN_JOB))).filter(
    (j) => j.payload.phase === "fallback",
  );
  expect(job?.payload.due).toBe(due);
  const { pauseWorkTimer, resumeWorkTimer } = await import("../src/works");
  await pauseWorkTimer(deps(), { ...run, workId: work.id });
  await resumeWorkTimer(deps(), { ...run, workId: work.id }, new Date(due + 2 * 60_000));
  expect(
    await checkInWork(
      deps(),
      f.org.id,
      { workId: work.id, seq: 0, phase: "fallback", due },
      new Date(due + WORK_LIMITS.graceMs),
    ),
  ).toBe("none");
  expect((await messages()).some((m) => m.meta.workUpdate)).toBe(false);
});

test("updates are plain lines: a @handle in one calls nobody in", async () => {
  f = await setup();
  const run = await working("@dev roda a migração");
  await moved(run);
  const out = await postWorkUpdate(deps(), run.id, { text: "@dev pode revisar o PR? Falta o @ops." });
  expect(out.ok && out.work.lastUpdateText).toBe("dev pode revisar o PR? Falta o ops.");
  expect(await runs()).toHaveLength(1);
});

test("card_issue: only a card the asker reads, here or workspace-wide; elsewhere a new card is made", async () => {
  f = await setup();
  const finance = await createChannel(f.db, f.owner.id, f.org.id, { name: "financeiro", visibility: "private" });
  await addChannelMember(f.db, f.owner.id, f.org.id, finance.id, { agentId: f.agent.id });
  const elsewhere = await createIssue(deps(), { type: "person", userId: f.owner.id }, f.org.id, {
    title: "Fechamento",
    channelId: finance.id,
    assignees: [{ type: "agent", id: f.agent.id }],
  });
  const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
  const run = await working("pega a #1", undefined, dm.id);
  const out = await moved(run, { card: elsewhere.number });
  const [w] = await f.db.select().from(schema.agentWorks).where(eq(schema.agentWorks.id, out.work.id));
  expect(w?.issueId).not.toBe(elsewhere.id);
  const [card] = await f.db
    .select()
    .from(schema.issues)
    .where(eq(schema.issues.id, w?.issueId ?? ""));
  expect(card).toMatchObject({ title: "Migrar a cobrança", channelId: dm.id });
});

test("caps: an agent's 4th work waits in line, with its place, and starts when one ends", async () => {
  f = await setup();
  const out = [];
  for (const n of [1, 2, 3, 4]) out.push(await moved(await working(`@dev tarefa ${n}`), { title: `Tarefa ${n}` }));
  expect(out.map((o) => o.queued)).toEqual([false, false, false, true]);
  const fourth = out[3] as (typeof out)[number];
  expect(await workView(f.db, f.org.id, fourth.work.id)).toMatchObject({
    state: "queued",
    queuePosition: 1,
    nextUpdateAt: null,
  });
  const first = out[0] as (typeof out)[number];
  const [firstRun] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.workId, first.work.id));
  await f.db
    .update(schema.agentRuns)
    .set({ status: "done" })
    .where(eq(schema.agentRuns.id, firstRun?.id ?? ""));
  await endWork(deps(), firstRun as AgentRun, "done");
  expect((await workView(f.db, f.org.id, fourth.work.id))?.status).toBe("live");
  const jobs = await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, "agent_run.execute"));
  expect(jobs.some((j) => String(j.payload.wait ?? "").startsWith("work_queue:"))).toBe(true);
});

test("the workspace's cap is the configured one", async () => {
  f = await setup();
  const { setWorkOrgCap } = await import("../src/works");
  setWorkOrgCap(1);
  try {
    const second = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "Ops", handle: "ops", role: "Ops", instructions: "", credentialId: f.credential.id },
      { model: "claude-sonnet-5-5" },
    );
    await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { agentId: second.id });
    expect((await moved(await working("@dev um"))).queued).toBe(false);
    expect((await moved(await working("@ops dois"))).queued).toBe(true);
  } finally {
    setWorkOrgCap(10);
  }
});

test("restarts: a terminal run with a live work is closed once by the sweep, even run twice", async () => {
  f = await setup();
  const run = await working("@dev roda a migração");
  const { work } = await moved(run);
  await f.db
    .update(schema.agentRuns)
    .set({ status: "failed", error: "Interrupted by a server restart" })
    .where(eq(schema.agentRuns.id, run.id));
  const [a, b] = await Promise.all([reconcileWorks(deps()), reconcileWorks(deps())]);
  expect(a + b).toBe(1);
  expect(await reconcileWorks(deps())).toBe(0);
  const ends = (await messages()).filter((m) => (m.meta.workEnd as { id?: string } | undefined)?.id === work.id);
  expect(ends).toHaveLength(1);
  expect(ends[0]?.meta.workEnd).toMatchObject({ status: "failed", errorCode: "run.interrupted" });
});

test("the sweep closes a work whose run is gone without stopping at it", async () => {
  f = await setup();
  const orphan = await moved(await working("@dev um"), { title: "Um" });
  const ended = await moved(await working("@dev dois"), { title: "Dois" });
  await f.db.update(schema.agentRuns).set({ workId: null }).where(eq(schema.agentRuns.workId, orphan.work.id));
  await f.db
    .update(schema.agentRuns)
    .set({ status: "failed", error: "budget_exceeded" })
    .where(eq(schema.agentRuns.workId, ended.work.id));
  expect(await reconcileWorks(deps())).toBe(2);
  const all = await works();
  expect(all.map((w) => w.status)).toEqual(["failed", "failed"]);
});

test("an automatic move is named by the cheap model in the conversation's words, never the ask's raw text", async () => {
  const named = "Permissões no Play Console";
  const assessing = (req: ModelRequest) => systemText(req.system).startsWith("You read a conversation from");
  f = await setup({
    reply: (req) => ({ chunks: [assessing(req) ? JSON.stringify({ title: named, say: "" }) : "ok"] }),
  });
  const root = await ask("@dev a versão 8 precisa do SHA-256 da Assinatura de apps");
  await f.db.update(schema.agentRuns).set({ status: "done" });
  const run = await working("@dev qual permissao vc precisa? https://media.giphy.com/media/x/giphy.gif", root.id);
  const out = await moveToBackground({ ...deps(), context: f.context }, run.id, { how: "auto", title: "" });
  expect(out?.work.title).toBe("Permissões no Play Console");
  // The model read the whole conversation, the root included.
  const prompt = JSON.stringify(f.provider.calls.find((c) => assessing(c.request))?.request.messages);
  expect(prompt).toContain("SHA-256");
  expect(prompt).toContain("qual permissao");
  const status = (await loadAgentStatuses(f.db, f.org.id)).find((s) => s.agentId === f.agent.id)?.status;
  expect(status).toMatchObject({ kind: "work", subject: "Permissões no Play Console" });
  const view = await taskManager(f.db, f.owner.id, f.org.id);
  expect(view.tasks.find((t) => t.runId === run.id)?.label).toBe("Permissões no Play Console");
  expect(JSON.stringify(view)).not.toContain("qual permissao");
});

test("an automatic move says what the agent works on, in the cheap model's words from the same call", async () => {
  const assessing = (req: ModelRequest) => systemText(req.system).startsWith("You read a conversation from");
  const say = "Sigo em segundo plano com a migração dos pedidos e aviso aqui.";
  f = await setup({
    reply: (req) => ({
      chunks: [assessing(req) ? JSON.stringify({ title: "Migração dos pedidos", say: `**${say}**` }) : "ok"],
    }),
  });
  const run = await working("@dev migra os pedidos antigos para a tabela nova");
  const out = await moveToBackground({ ...deps(), context: f.context }, run.id, { how: "auto", title: "" });
  expect(out?.work.title).toBe("Migração dos pedidos");
  // The model's line is the anchor (plain text), with no server code for the apps to word over it.
  expect(out?.anchor.body).toBe(say);
  expect(out?.anchor.meta).toMatchObject({ longWork: { id: out?.work.id, auto: true } });
  expect(out?.anchor.meta.bodyCode).toBeUndefined();
  // One call for both, and it knows which message the run answers.
  const calls = f.provider.calls.filter((c) => assessing(c.request));
  expect(calls).toHaveLength(1);
  expect(JSON.stringify(calls[0]?.request.messages)).toMatch(/\[the ask\] \[ana\]: [^"]*migra os pedidos/);
});

test("an automatic move the cheap model can't word keeps the server's line, with no time in it", async () => {
  const assessing = (req: ModelRequest) => systemText(req.system).startsWith("You read a conversation from");
  f = await setup({
    reply: (req) => ({ chunks: [assessing(req) ? JSON.stringify({ title: "Build do app", say: " " }) : "ok"] }),
  });
  const run = await working("@dev builda o app");
  const out = await moveToBackground({ ...deps(), context: f.context }, run.id, { how: "auto", title: "" });
  expect(out?.work.title).toBe("Build do app");
  expect(out?.anchor.meta).toMatchObject({ bodyCode: "work_auto_moved" });
  expect(out?.anchor.body).not.toMatch(/\d/);
  // A person's thread title names the work, and the model still words the line.
  const root = await ask("deploy da versão 8");
  await f.db
    .insert(schema.threads)
    .values({ orgId: f.org.id, channelId: f.general.id, rootMessageId: root.id, title: "Versão 8" })
    .onConflictDoUpdate({
      target: [schema.threads.orgId, schema.threads.rootMessageId],
      set: { title: "Versão 8", titleAuto: false },
    });
  await f.db.update(schema.agentRuns).set({ status: "done" });
  const inThread = await working("@dev pode subir?", root.id);
  const titled = await moveToBackground({ ...deps(), context: f.context }, inThread.id, { how: "auto", title: "" });
  expect(titled?.work.title).toBe("Versão 8");
  expect(f.provider.calls.filter((c) => assessing(c.request))).toHaveLength(2);
});

test("post_update names a work without making a thread and preserves an existing title", async () => {
  f = await setup();
  const run = await working("@dev confere o build");
  const auto = await moveToBackground(deps(), run.id, { how: "auto", title: "" });
  expect(auto?.work.title).toBe("");
  const out = await postWorkUpdate(deps(), run.id, { text: "Rodando os testes do app.", title: "Build do app" });
  expect(out.ok).toBe(true);
  const [work] = await f.db
    .select()
    .from(schema.agentWorks)
    .where(eq(schema.agentWorks.id, auto?.work.id as string));
  expect(work).toMatchObject({ title: "Build do app", lastUpdateText: "Rodando os testes do app." });
  const [thread] = await f.db
    .select()
    .from(schema.threads)
    .where(eq(schema.threads.rootMessageId, auto?.anchor.id as string));
  expect(thread).toBeUndefined();

  const other = await working("@dev outra coisa");
  const named = await moved(other, { title: "Relatório de churn" });
  const later = new Date(Date.now() + WORK_LIMITS.minGapMs + 60_000);
  await postWorkUpdate(deps(), other.id, { text: "Metade feita.", title: "Outro nome" }, later);
  const [kept] = await f.db.select().from(schema.agentWorks).where(eq(schema.agentWorks.id, named.work.id));
  expect(kept?.title).toBe("Relatório de churn");
});

test("a top-level ask is named with the messages just before it, and the call is recorded with its agent", async () => {
  const assessing = (req: ModelRequest) => systemText(req.system).startsWith("You read a conversation from");
  f = await setup({
    reply: (req) => ({
      chunks: [assessing(req) ? JSON.stringify({ title: "Release 8 na loja", say: "" }) : "ok"],
    }),
  });
  await ask("a versão 8 precisa sair na loja hoje");
  await f.db.update(schema.agentRuns).set({ status: "done" });
  const run = await working("@dev pode fazer isso?");
  const out = await moveToBackground({ ...deps(), context: f.context }, run.id, { how: "auto", title: "" });
  expect(out?.work.title).toBe("Release 8 na loja");
  const prompt = JSON.stringify(f.provider.calls.find((c) => assessing(c.request))?.request.messages);
  expect(prompt).toMatch(/<earlier>.*versão 8.*<\/earlier>.*<thread>.*pode fazer isso/);
  const usage = await f.db.select().from(schema.usageRecords).where(eq(schema.usageRecords.kind, "summary"));
  expect(usage.map((u) => [u.agentId, u.runId])).toEqual([[f.agent.id, run.id]]);
});

test("a work the cheap model can't name has no title, and gets its card only once named", async () => {
  let named = "";
  const assessing = (req: ModelRequest) => systemText(req.system).startsWith("You read a conversation from");
  f = await setup({
    reply: (req) => ({ chunks: [assessing(req) ? JSON.stringify({ title: named, say: "" }) : "ok"] }),
  });
  const other = await working("@dev Boa noite, pessoal! https://media.giphy.com/media/y/giphy.gif");
  const unnamed = await moveToBackground({ ...deps(), context: f.context }, other.id, { how: "auto", title: "" });
  expect(unnamed?.work.title).toBe("");
  expect(JSON.stringify(await loadAgentStatuses(f.db, f.org.id))).not.toContain("Boa noite");
  const late = new Date(Date.now() + WORK_LIMITS.cardAfterMs + 60_000);
  const card = { workId: unnamed?.work.id ?? "", seq: 0, phase: "card" as const };
  await checkInWork({ ...deps(), context: f.context }, f.org.id, card, late);
  expect(await listIssues(f.db, { type: "person", userId: f.owner.id }, f.org.id)).toHaveLength(0);
  named = "Saudação da noite";
  await checkInWork({ ...deps(), context: f.context }, f.org.id, card, late);
  const issues = await listIssues(f.db, { type: "person", userId: f.owner.id }, f.org.id);
  expect(issues.map((i) => i.title)).toEqual(["Saudação da noite"]);
});

test("the agent's status: one work, two, three, and one that waits", async () => {
  f = await setup();
  const status = async () => (await loadAgentStatuses(f.db, f.org.id)).find((s) => s.agentId === f.agent.id);
  const one = await moved(await working("@dev um"), { title: "Migrar a cobrança" });
  let s = await status();
  expect(s?.presence).toBe("busy");
  expect(s?.status).toMatchObject({ kind: "work", subject: "Migrar a cobrança", count: 1 });
  await moved(await working("@dev dois"), { title: "Relatório de churn" });
  s = await status();
  expect(s?.status).toMatchObject({
    kind: "work",
    count: 2,
    subject: "Relatório de churn",
    second: "Migrar a cobrança",
  });
  await moved(await working("@dev três"), { title: "Backup" });
  expect((await status())?.status?.count).toBe(3);
  // A work in a DM shows no title (the whole workspace reads the line).
  await f.db.delete(schema.agentWorks).where(eq(schema.agentWorks.title, "Backup"));
  await f.db.delete(schema.agentWorks).where(eq(schema.agentWorks.title, "Relatório de churn"));
  const [r] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.workId, one.work.id));
  await f.db
    .update(schema.agentRuns)
    .set({ status: "waiting_approval" })
    .where(eq(schema.agentRuns.id, r?.id ?? ""));
  expect((await status())?.status).toMatchObject({ kind: "work", wait: "approval", subject: "Migrar a cobrança" });
});

test("Continuar on a work its AI provider cut off goes on from its end, once; other failures don't", async () => {
  f = await setup();
  const fail = async (body: string, error: string) => {
    const run = await working(body);
    const { work } = await moved(run);
    const transcript = { system: [], messages: [], postedUpTo: 0, postedCount: 0, deltaSeq: 0 };
    await f.db
      .update(schema.agentRuns)
      .set({ status: "failed", error, transcript })
      .where(eq(schema.agentRuns.id, run.id));
    await endWork(deps(), { ...run, workId: work.id, error }, "failed");
    return { run, work };
  };
  const { run, work } = await fail("@dev migra a cobrança", "provider_error: overloaded");
  const [closed] = await f.db.select().from(schema.agentWorks).where(eq(schema.agentWorks.id, work.id));
  const end = (await messages()).find((m) => m.id === closed?.resultMessageId);
  expect(end?.agentRunId).toBe(run.id);
  expect(end?.meta.workEnd).toMatchObject({ status: "failed", errorCode: "run.provider_error" });

  const { runId } = await continueRun(deps(), f.owner.id, f.org.id, run.id);
  const [next] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, runId));
  expect(next).toMatchObject({
    workId: work.id,
    triggerMessageId: end?.id,
    threadRootId: end?.id,
    replyInThread: false,
  });
  expect((await workView(f.db, f.org.id, work.id))?.status).toBe("live");
  const [marked] = await f.db
    .select()
    .from(schema.messages)
    .where(eq(schema.messages.id, end?.id ?? ""));
  expect(marked?.meta.workEnd).toMatchObject({ status: "failed", continuedRunId: runId });
  await expect(continueRun(deps(), f.owner.id, f.org.id, run.id)).rejects.toThrow("can't be continued");

  const budget = await fail("@dev outra coisa", "budget_exceeded");
  await expect(continueRun(deps(), f.owner.id, f.org.id, budget.run.id)).rejects.toThrow("can't be continued");
});

test("continuing in a DM beside other jobs keeps the request and observes the live-work cap", async () => {
  f = await setup({ workTools: true });
  const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
  const original = await working("Revisa o lançamento", undefined, dm.id);
  const { work } = await moved(original);
  const failed = await finishRun(original.id, {
    status: "failed",
    error: "provider_error: overloaded",
    transcript: TRANSCRIPT,
  });
  const end = await endWork(deps(), failed, "failed");
  if (!end?.resultMessageId) throw new Error("missing end");
  const others: AgentRun[] = [];
  for (let i = 0; i < 3; i++) {
    const next = await working(`Prepara a versão ${i}`, undefined, dm.id);
    await moved(next, { title: `Versão ${i}` });
    others.push(next);
  }
  const { runId } = await continueRun(deps(), f.owner.id, f.org.id, original.id);
  expect(await runById(runId)).toMatchObject({
    workId: work.id,
    threadRootId: end.resultMessageId,
    replyInThread: false,
  });
  expect(await workView(f.db, f.org.id, work.id)).toMatchObject({ status: "queued", queuePosition: 1, threadId: null });
  const { workRequest } = await import("../src/messages");
  expect(await workRequest(f.db, f.org.id, dm.id, work.id)).toMatchObject({
    messageId: original.triggerMessageId,
  });
  expect(await workRequest(f.db, f.org.id, f.general.id, work.id)).toBeNull();
  const first = others[0] as AgentRun;
  await endWork(deps(), await finishRun(first.id), "done");
  expect(await workView(f.db, f.org.id, work.id)).toMatchObject({ status: "live", runId, threadId: null });
  expect((await messages()).filter((m) => m.channelId === dm.id && m.threadId)).toEqual([]);
});

test("deleting the delivered report removes the result link without creating a thread", async () => {
  f = await setup();
  const run = await working("@dev prepara o roteiro");
  const { work } = await moved(run);
  const ended = await endWork(deps(), await finishRun(run.id), "done");
  if (!ended?.resultMessageId) throw new Error("missing end");
  expect((await workView(f.db, f.org.id, work.id))?.resultMessageId).toBe(ended.resultMessageId);
  await f.db
    .update(schema.messages)
    .set({ deletedAt: new Date() })
    .where(eq(schema.messages.id, ended.resultMessageId));
  expect(await workView(f.db, f.org.id, work.id)).toMatchObject({
    resultMessageId: null,
    result: null,
    threadId: null,
  });
});

test("a work's card from a DM stays with who reads the DM until someone shows it to everyone", async () => {
  f = await setup();
  const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
  const made = await moved(await working("monta o relatório", undefined, dm.id), { card: true, title: "Relatório" });
  const [w] = await f.db.select().from(schema.agentWorks).where(eq(schema.agentWorks.id, made.work.id));
  const bia = await addMember(f.db, f.org.id, "member", "bia");
  const seen = async (userId: string) =>
    (await listIssues(f.db, { type: "person", userId }, f.org.id)).some((i) => i.id === w?.issueId);
  expect(await seen(f.owner.id)).toBe(true);
  expect(await seen(bia.id)).toBe(false);
  const { setIssueAudience } = await import("../src");
  const runId = (await runs()).find((r) => r.workId === made.work.id)?.id as string;
  await f.db.insert(schema.agentQuestions).values({
    orgId: f.org.id,
    runId,
    agentId: f.agent.id,
    channelId: dm.id,
    toolUseId: "tu-1",
    text: "Mando o salário de quem no relatório?",
    expiresAt: new Date(Date.now() + 3600_000),
  });
  await f.db.update(schema.agentRuns).set({ status: "waiting_input" }).where(eq(schema.agentRuns.id, runId));
  const card = async (userId: string) =>
    (await listIssues(f.db, { type: "person", userId }, f.org.id)).find((i) => i.id === w?.issueId);
  expect((await card(f.owner.id))?.backgroundWork?.question?.text).toContain("salário");
  const owner = { type: "person" as const, userId: f.owner.id };
  const shared = await setIssueAudience(deps(), owner, f.org.id, w?.issueId ?? "", { mode: "everyone" });
  expect(shared).toMatchObject({ channelId: null, audience: { mode: "everyone" } });
  expect(await seen(bia.id)).toBe(true);
  expect((await f.db.select().from(schema.issueActivity)).some((a) => a.event === "audience_changed")).toBe(true);
  // The card shows to everyone; what its work asks in the DM stays with who reads the DM.
  expect((await card(bia.id))?.backgroundWork).toMatchObject({ state: "waiting_input", question: null });
});

test("one answer of several: the run stays parked and the work's line goes on to what it still asks", async () => {
  f = await setup();
  const run = await working("@dev roda a migração");
  const { work } = await moved(run);
  const question = (toolUseId: string, text: string) => ({
    orgId: f.org.id,
    runId: run.id,
    agentId: run.agentId,
    channelId: f.general.id,
    toolUseId,
    text,
    expiresAt: new Date(Date.now() + 3600_000),
  });
  const [first] = await f.db.insert(schema.agentQuestions).values(question("tu-1", "Qual ambiente?")).returning();
  await f.db.insert(schema.agentQuestions).values(question("tu-2", "E a janela?"));
  await f.db.update(schema.agentRuns).set({ status: "waiting_input" }).where(eq(schema.agentRuns.id, run.id));
  await answerQuestion(deps(), f.owner.id, f.org.id, first?.id as string, { text: "Produção" });
  const seen: { type: string; work?: { question: { text: string } | null } }[] = [];
  const off = f.pubsub.subscribe(channelTopic(f.general.id), (e) => void seen.push(e as (typeof seen)[number]));
  await drainOutbox(f.db, f.handlers);
  off();
  expect((await runs()).find((r) => r.id === run.id)?.status).toBe("waiting_input");
  expect(seen.find((e) => e.type === "agent.work")?.work?.question?.text).toBe("E a janela?");
  expect((await workView(f.db, f.org.id, work.id))?.question?.text).toBe("E a janela?");
});

test("a finished work leaves no plan step in progress: the step it was on is open again, done steps stay done", async () => {
  f = await setup();
  const run = await working("@dev roda a migração");
  const { work } = await moved(run);
  const plan = [
    { id: "s1", text: "Ler o esquema", state: "done" as const },
    { id: "s2", text: "Migrar", state: "doing" as const },
    { id: "s3", text: "Conferir", state: "todo" as const },
  ];
  await postWorkUpdate(deps(), run.id, { text: "Migrando.", plan });
  // Live, the step it is on is shown in progress.
  expect((await workView(f.db, f.org.id, work.id))?.plan.map((p) => p.state)).toEqual(["done", "doing", "todo"]);

  // It ends without a last update: nothing runs any more, so nothing is in progress, and nothing is marked done.
  await endWork(deps(), await finishRun(run.id), "done");
  const [row] = (await works()).filter((w) => w.id === work.id);
  expect(row?.plan).toEqual([
    { id: "s1", text: "Ler o esquema", state: "done" },
    { id: "s2", text: "Migrar", state: "todo" },
    { id: "s3", text: "Conferir", state: "todo" },
  ]);
  const view = await workView(f.db, f.org.id, work.id);
  expect(view?.status).toBe("done");
  expect(view?.plan.map((p) => p.state)).toEqual(["done", "todo", "todo"]);
  expect(view?.planStep).toEqual({ current: 2, total: 3 });

  // A work that ended before this fix still has its step `doing` stored: it is read as open too.
  await f.db.update(schema.agentWorks).set({ plan }).where(eq(schema.agentWorks.id, work.id));
  expect((await workView(f.db, f.org.id, work.id))?.plan.map((p) => p.state)).toEqual(["done", "todo", "todo"]);
});

test("a work whose run is gone closes with no plan step in progress", async () => {
  f = await setup();
  const run = await working("@dev roda a migração");
  const { work } = await moved(run);
  await postWorkUpdate(deps(), run.id, {
    text: "Migrando.",
    plan: [
      { id: "s1", text: "Migrar", state: "doing" },
      { id: "s2", text: "Conferir", state: "todo" },
    ],
  });
  await f.db.delete(schema.agentRuns).where(eq(schema.agentRuns.id, run.id));
  await reconcileWorks(deps());
  const [row] = (await works()).filter((w) => w.id === work.id);
  expect(row?.status).toBe("failed");
  expect(row?.plan.map((p) => p.state)).toEqual(["todo", "todo"]);
});
