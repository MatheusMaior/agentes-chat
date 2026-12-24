import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import { ORIGIN } from "./harness";
import { ask, begin, calculator, choose, progress, say, tool, workConversation } from "./work-conversation";
import { cardHelpers } from "./work-conversation-cards";

setDefaultTimeout(30_000);

let f: Awaited<ReturnType<typeof workConversation>>;

beforeEach(async () => {
  f = await workConversation(ORIGIN);
});

afterEach(async () => {
  await f?.t.close();
});

const { quote, setThreads, cards } = cardHelpers(() => f);

const choices = () => choose("Capa", "Qual cor?", ["Azul", "Verde"]);

const pick = (id: string) => f.api(`/choices/${id}/answer`, { json: { picks: [1] } });

const block = (id: string) => f.api(`/artifacts/${id}/reply`, { json: { text: "Usar R$ 100.", clientId: "price-1" } });

async function makeCard(kind: "choices" | "block", channelId = f.dm, threadId?: string) {
  f.script(begin("A campanha"), kind === "choices" ? choices() : calculator(), say("Confira o material da campanha."));
  await f.send(channelId, channelId === f.dm ? "Prepara a campanha" : "@dev prepara a campanha", threadId);
  await f.drain();
  const report = (await f.rows(channelId)).find((m) => m.meta.workEnd);
  const work = (await f.jobs()).find((w) => w.resultMessageId === report?.id);
  const id = (report?.meta.artifacts as { id: string }[] | undefined)?.[0]?.id;
  if (!report || !work || !id) throw new Error("missing report or card");
  return { report, work, id };
}

for (const kind of ["choices", "block"] as const) {
  test(`an old ${kind} card on a main report sends its answer there, even after an upgrade`, async () => {
    const { id, work, report } = await makeCard(kind);
    await f.legacyUpdates(work, id);
    f.script(say("Seleção aplicada."));
    const send = kind === "choices" ? pick : block;
    expect((await send(id)).status).toBe(kind === "choices" ? 200 : 201);
    await f.drain();
    const rows = await f.rows(f.dm);
    expect(rows.filter((m) => m.meta.choiceReply || m.meta.blockReply)).toHaveLength(1);
    expect(rows.find((m) => m.body === "Seleção aplicada.")?.threadId).toBeNull();
    expect(rows.find((m) => m.id === report.id)?.meta).toEqual(report.meta);
    expect(rows.filter((m) => m.threadId)).toHaveLength(0);
    expect(await f.threadRoots(f.dm)).toHaveLength(0);
    expect((await send(id)).status).toBe(kind === "choices" ? 409 : 201);
    await f.drain();
  });

  test(`an explicit DM thread keeps progress, the ${kind} card and the subsequent agent turn together`, async () => {
    f.script(say("Vamos lá."));
    const root = await f.send(f.dm, "Vamos lançar um produto");
    await f.drain();
    const { id, work, report } = await makeCard(kind, f.dm, root.id);
    expect(work).toMatchObject({ homeThreadId: root.id, ownThread: false });
    expect(report.threadId).toBe(root.id);
    f.script(say("Opção salva."));
    expect((await (kind === "choices" ? pick : block)(id)).ok).toBe(true);
    await f.drain();
    const rows = await f.rows(f.dm);
    expect(rows.find((m) => m.body === "Opção salva.")?.threadId).toBe(root.id);
    expect(
      rows
        .filter((m) => m.meta.choiceReply || m.meta.blockReply || m.meta.longWork || m.meta.workEnd)
        .every((m) => m.threadId === root.id),
    ).toBe(true);
    expect(await f.threadRoots(f.dm)).toEqual([root.id]);
  });

  test(`a ${kind} reply in the channel never joins a queued run answering below another message`, async () => {
    const { id } = await makeCard(kind, f.channelId);
    await setThreads(true);
    const other = await f.send(f.channelId, "@dev revisa o roteiro");
    expect((await (kind === "choices" ? pick : block)(id)).ok).toBe(true);
    const click = (await f.rows(f.channelId)).find((m) => m.meta.choiceReply || m.meta.blockReply);
    if (!click) throw new Error("missing click");
    const runs = await f.t.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.orgId, f.orgId));
    const inThread = runs.find((r) => r.triggerMessageId === other.id);
    const inChannel = runs.find((r) => r.triggerMessageId === click.id);
    expect(inThread).toMatchObject({ replyInThread: true, pendingMessageIds: [] });
    expect(inChannel).toMatchObject({ replyInThread: false, threadRootId: click.id });
    f.script(say("Uma resposta."), say("Outra resposta."));
    await f.drain();
    const history = await f.rows(f.channelId);
    expect(history.find((m) => m.agentRunId === inChannel?.id)?.threadId).toBeNull();
    expect(history.find((m) => m.agentRunId === inThread?.id)?.threadId).toBe(other.id);
  });

  test(`a ${kind} click on a main report after a channel setting change never closes another waiting question`, async () => {
    const { id } = await makeCard(kind, f.channelId);
    f.script(begin("As legendas"), ask("Qual idioma?", ["Inglês", "Espanhol"]));
    await f.send(f.channelId, "@dev prepara as legendas");
    await f.drain();
    await setThreads(true);
    f.script(say("Anotei a escolha."));
    expect((await (kind === "choices" ? pick : block)(id)).ok).toBe(true);
    await f.drain();
    expect((await cards()).map((q) => q.status)).toEqual(["open"]);
    expect((await f.rows(f.channelId)).find((m) => m.body === "Anotei a escolha.")?.threadId).toBeNull();
    expect(await f.threadRoots(f.channelId)).toHaveLength(0);
  });
}

test("an unrelated card in a legacy updates thread stays there when its id is absent from the report", async () => {
  const { id, work, report } = await makeCard("choices");
  await f.legacyUpdates(work, id);
  await f.t.db
    .update(schema.messages)
    .set({ meta: { ...report.meta, artifacts: [] } })
    .where(eq(schema.messages.id, report.id));
  f.script(say("Verde no material."));
  expect((await pick(id)).status).toBe(200);
  await f.drain();
  const rows = await f.rows(f.dm);
  expect(rows.find((m) => m.meta.choiceReply)?.threadId).toBe(work.anchorMessageId);
  expect(rows.find((m) => m.body === "Verde no material.")?.threadId).toBe(work.anchorMessageId);
});

test("a deliberate thread stays separate even while the same agent works in the main timeline", async () => {
  const root = await f.send(f.channelId, "@dev organiza a divulgação");
  f.script(begin("A divulgação"), ask("Qual tema?", ["Tecnologia", "Cultura"]));
  await f.drain();
  f.script(begin("O vídeo"), progress("Editei a introdução."), ask("Incluo a capa?", ["Sim", "Não"]));
  await f.send(f.channelId, "@dev ajusta o vídeo", root.id);
  await f.drain();
  const all = await cards();
  const main = all.find((q) => q.threadId === null);
  const inThread = all.find((q) => q.threadId === root.id);
  if (!main || !inThread || !main.messageId) throw new Error("missing question");
  f.script(say("O tema é cultura."));
  await quote(f.channelId, main.messageId, "Cultura");
  await f.drain();
  expect((await cards()).find((q) => q.id === inThread.id)?.status).toBe("open");
  f.script(say("A capa foi incluída."));
  const answers = await Promise.all(
    ["Sim", "Não"].map((choice) => f.api(`/questions/${inThread.id}/answer`, { json: { choice } })),
  );
  expect(answers.map((a) => a.status).sort()).toEqual([200, 409]);
  await f.drain();
  const rows = await f.rows(f.channelId);
  expect(rows.filter((m) => m.meta.workEnd)).toHaveLength(2);
  expect(rows.find((m) => m.body === "O tema é cultura.")?.threadId).toBeNull();
  expect(rows.find((m) => m.body === "A capa foi incluída.")?.threadId).toBe(root.id);
  expect(rows.filter((m) => m.meta.workUpdate).map((m) => m.threadId)).toEqual([root.id]);
});

test("retrying a DM answer cannot answer a thread, but a separate send of the same words can", async () => {
  const options = ["Sim", "Não"];
  f.script(begin("O vídeo"), ask("Incluo a narração no vídeo?", options));
  const root = await f.send(f.dm, "Prepara o vídeo");
  await f.drain();
  f.script(begin("O corte"), ask("Incluo a narração no corte também?", options));
  await f.send(f.dm, "Faz um corte para o celular", root.id);
  await f.drain();
  const open = await cards();
  const main = open.find((q) => !q.threadId);
  const thread = open.find((q) => q.threadId === root.id);
  if (!main || !thread) throw new Error("expected a question in each conversation");

  const send = (clientId: string, threadId?: string) =>
    f.read<{ id: string }>(`/channels/${f.dm}/messages`, { json: { body: "Sim", clientId, threadId } });
  f.script(say("Vídeo com narração."));
  const answer = await send("video-answer");
  await f.drain();
  expect((await send("video-answer")).id).toBe(answer.id);
  await f.drain();
  expect((await cards()).find((q) => q.id === thread.id)?.status).toBe("open");
  expect((await cards()).find((q) => q.id === main.id)?.status).toBe("answered");

  f.script(say("Corte com narração."));
  const other = await send("cut-answer", root.id);
  await f.drain();
  expect(other.id).not.toBe(answer.id);
  const rows = await f.rows(f.dm);
  expect(rows.filter((m) => m.body === "Sim")).toMatchObject([
    { id: answer.id, threadId: null, meta: { answersQuestionId: main.id } },
    { id: other.id, threadId: root.id, meta: { answersQuestionId: thread.id } },
  ]);
  expect(rows.filter((m) => m.meta.workEnd)).toMatchObject([
    { body: "Vídeo com narração.", threadId: null },
    { body: "Corte com narração.", threadId: root.id },
  ]);
  expect(await f.threadRoots(f.dm)).toEqual([root.id]);
});

for (const inThread of [false, true]) {
  test(`a reply about one job can't withdraw another job's question ${inThread ? "in a thread" : "in the same DM"}`, async () => {
    f.script(say("Vamos preparar os materiais."));
    const root = await f.send(f.dm, "Vamos lançar a coleção");
    await f.drain();
    const options = ["Azul", "Verde"];
    f.script(begin("O catálogo"), ask("Qual cor para a capa?", options));
    await f.send(f.dm, "Prepara o catálogo", inThread ? root.id : undefined);
    await f.drain();
    const [other] = await cards();
    if (!other) throw new Error("missing question");
    f.script(begin("O site"), ask("Qual cor para o menu?", options));
    await f.send(f.dm, "Prepara o site");
    await f.drain();
    const site = (await f.jobs()).find((w) => w.title === "O site");
    if (!site) throw new Error("missing job");
    // The model can see a previous card in the history. Even the exact id cannot retire it from here.
    f.script(
      tool("withdraw_request", { id: other.id, reason: "O site vai usar o padrão" }),
      say("Vou conferir o menu."),
    );
    const text = await quote(f.dm, site.anchorMessageId, "Confere o menu do site antes de escolher");
    await f.t.drain();
    const rows = await f.rows(f.dm);
    expect(rows.find((m) => m.id === text.id)?.meta.replyToWorkId).toBe(site.id);
    expect((await cards()).find((q) => q.id === other.id)?.status).toBe("open");
    expect((await cards()).filter((q) => q.status === "open")).toHaveLength(2);
    expect(rows.filter((m) => m.meta.workEnd)).toHaveLength(0);
    expect(rows.find((m) => m.body === "Vou conferir o menu.")?.threadId).toBeNull();
    expect(await f.threadRoots(f.dm)).toEqual(inThread ? [root.id] : []);
    await f.drain();

    // A real change of plan on this card should still retire its own question and answer only once.
    const own = (await cards()).find((q) => q.id !== other.id);
    if (!own) throw new Error("missing menu question");
    const answered = "O menu usará a cor padrão.";
    const change = "Não precisa escolher a cor do menu, usa o padrão";
    f.coverage.set(change, answered);
    f.script(
      tool("withdraw_request", { id: own.id, reason: "O menu vai usar o padrão" }),
      say(answered),
      say(answered),
    );
    const correction = await quote(f.dm, site.anchorMessageId, change);
    await f.drain();
    const after = await f.rows(f.dm);
    expect((await cards()).find((q) => q.id === own.id)?.status).toBe("canceled");
    expect((await f.api(`/questions/${own.id}/answer`, { json: { choice: "Azul" } })).status).toBe(409);
    expect((await cards()).find((q) => q.id === other.id)?.status).toBe("open");
    const replies = after.filter((m) => m.body === answered);
    expect(replies.map((m) => m.threadId)).toEqual([null]);
    expect(replies[0]?.meta.workEnd).toMatchObject({ status: "done" });
    expect(after.find((m) => m.id === correction.id)?.meta.steeredWorkIds).toEqual([site.id]);
    const steps = await f.t.db.select().from(schema.agentRunSteps).where(eq(schema.agentRunSteps.runId, own.runId));
    expect(
      steps.filter((s) => (s.data.steeredMessageIds as string[] | undefined)?.includes(correction.id)),
    ).toHaveLength(1);
    expect(await f.threadRoots(f.dm)).toEqual(inThread ? [root.id] : []);
  });
}

for (const steerFirst of [true, false]) {
  test(`a change of plan is read once when the agent ${steerFirst ? "steers then withdraws" : "withdraws then steers"} in the same thread`, async () => {
    f.script(say("Vamos preparar o catálogo."));
    const root = await f.send(f.dm, "Lançamento");
    await f.drain();
    f.script(begin("O catálogo"), ask("Qual cor para a capa?", ["Azul", "Verde"]));
    await f.send(f.dm, "Revisa a capa", root.id);
    await f.drain();
    const [job] = await f.jobs();
    const [question] = await cards();
    if (!job || !question) throw new Error("missing request");
    const change = "Pode usar a cor padrão, sem aprovação da cor. Manda o link também.";
    const answer = "Usei a cor padrão. Veja https://example.com/catalogo";
    f.coverage.set(change, answer);
    const steer = tool("steer_work", { work_id: job.id });
    const withdraw = tool("withdraw_request", { id: question.id });
    f.script(...(steerFirst ? [steer, withdraw] : [withdraw, steer]), say(answer), say(answer));
    const correction = await f.read<{ id: string }>(`/channels/${f.dm}/messages`, {
      json: { body: change, threadId: root.id, replyTo: job.anchorMessageId },
    });
    await f.drain();
    const rows = await f.rows(f.dm);
    expect(await cards()).toMatchObject([{ id: question.id, status: "canceled" }]);
    expect(rows.find((m) => m.id === correction.id)?.meta.steeredWorkIds).toEqual([job.id]);
    const steps = await f.t.db
      .select()
      .from(schema.agentRunSteps)
      .where(eq(schema.agentRunSteps.runId, question.runId));
    expect(
      steps.filter((s) => (s.data.steeredMessageIds as string[] | undefined)?.includes(correction.id)),
    ).toHaveLength(1);
    expect(rows.filter((m) => m.body === answer)).toMatchObject([
      { threadId: root.id, meta: { workEnd: { status: "done" } } },
    ]);
    expect(rows.filter((m) => !m.threadId)).toHaveLength(2);
    expect(await f.threadRoots(f.dm)).toEqual([root.id]);
  });
}
