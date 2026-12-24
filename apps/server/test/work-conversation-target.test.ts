import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import { joinByInvitation, ORIGIN } from "./harness";
import { ask, begin, calculator, progress, say, tool, workConversation } from "./work-conversation";
import { cardHelpers } from "./work-conversation-cards";

/**
 * Which of a conversation's jobs a person's words, quote or option answer.
 */

setDefaultTimeout(30_000);

let f: Awaited<ReturnType<typeof workConversation>>;

beforeEach(async () => {
  f = await workConversation(ORIGIN);
});

afterEach(async () => {
  await f?.t.close();
});

const { quote, setThreads, cards } = cardHelpers(() => f);

test("another member quoting the right card cannot withdraw the asker's decision in a channel", async () => {
  const member = await joinByInvitation(f.t, f.owner, f.orgId, "teammate@example.com");
  f.script(begin("A vitrine"), ask("Qual cor para o fundo?", ["Azul", "Verde"]));
  await f.send(f.channelId, "@dev prepara a vitrine");
  await f.drain();
  const [job] = await f.jobs();
  const [question] = await cards();
  if (!job || !question) throw new Error("missing request");
  f.script(tool("withdraw_request", { id: question.id }), say("A decisão de cor continua aberta."));
  const path = `/api/app/organizations/${f.orgId}/channels/${f.channelId}/messages`;
  const sent = await member(path, {
    json: { body: "@dev não precisa escolher, usa o padrão", replyTo: job.anchorMessageId },
  });
  expect(sent.status).toBe(201);
  const message = (await sent.json()) as { id: string };
  await f.drain();
  const rows = await f.rows(f.channelId);
  expect(rows.find((m) => m.id === message.id)?.meta.replyToWorkId).toBe(job.id);
  expect(rows.filter((m) => m.meta.workEnd)).toHaveLength(0);
  expect(rows.find((m) => m.body === "A decisão de cor continua aberta.")?.threadId).toBeNull();
  expect(await cards()).toMatchObject([{ id: question.id, status: "open" }]);
  expect(await f.jobs()).toMatchObject([{ id: job.id, status: "live" }]);
});

for (const complete of [true, false]) {
  test(`a correction in a deliberate thread gets ${complete ? "no extra" : "one missing"} answer in that thread`, async () => {
    f.script(say("Vamos preparar o material."));
    const root = await f.send(f.dm, "Vamos lançar a coleção");
    await f.drain();
    const main = (await f.rows(f.dm)).filter((m) => !m.threadId).map((m) => m.id);
    const release = Promise.withResolvers<void>();
    const draft = "A versão antiga está pronta.";
    const correction = "Troca a capa e manda o endereço de leitura";
    const address = "Para ler, acesse https://example.com/catalogo";
    const full = `Capa trocada. ${address}`;
    const report = complete ? full : "Troquei a capa.";
    f.coverage.set(correction, full);
    f.script(begin("O catálogo"), { ...say(draft), hold: release.promise });
    await f.send(f.dm, "Revisa o catálogo", root.id);
    const running = f.t.drain();
    let sentId: string;
    try {
      for (let i = 0; i < 300 && f.remaining() > 0; i++) await Bun.sleep(20);
      expect(f.remaining()).toBe(0);
      const [work] = await f.jobs();
      if (!work) throw new Error("missing job");
      f.script(tool("steer_work", { work_id: work.id }), say("Vou ajustar o catálogo."));
      const sent = await f.read<{ id: string }>(`/channels/${f.dm}/messages`, {
        json: { threadId: root.id, replyTo: work.anchorMessageId, body: correction },
      });
      sentId = sent.id;
      await f.drain();
      expect((await f.rows(f.dm)).find((m) => m.id === sentId)?.meta.steeredWorkIds).toEqual([work.id]);
      f.script(say(report));
      if (!complete) f.script(say(address));
    } finally {
      release.resolve();
      await running;
    }
    await f.drain();
    const rows = await f.rows(f.dm);
    expect(rows.filter((m) => !m.threadId).map((m) => m.id)).toEqual(main);
    expect(await f.threadRoots(f.dm)).toEqual([root.id]);
    expect(rows.some((m) => m.body === draft)).toBe(false);
    expect(rows.filter((m) => m.meta.workEnd)).toMatchObject([{ body: report, threadId: root.id }]);
    const followUps = rows.filter((m) => (m.meta.notice as { kind?: string })?.kind === "work_follow_up");
    expect(followUps).toHaveLength(complete ? 0 : 1);
    if (!complete) expect(followUps[0]?.meta.notice).toMatchObject({ refs: { asks: sentId } });
    expect(rows.filter((m) => m.body === address || m.body === full)).toHaveLength(1);
  });
}

test("a work draft survives a silent continuation with one copy of its file", async () => {
  const draft = "Aqui está o simulador. Vou verificar mais uma vez.";
  f.drafts.add(draft);
  f.script(begin("O lançamento"), calculator(), say(draft), say(""));
  await f.send(f.dm, "Faz um simulador de preço");
  await f.drain();
  const rows = await f.rows(f.dm);
  expect(rows.filter((m) => m.body === draft)).toHaveLength(1);
  expect(rows.find((m) => m.body === draft)?.meta.workEnd).toBeDefined();
  expect(rows.filter((m) => m.meta.artifacts)).toHaveLength(1);
  expect(await f.threadRoots(f.dm)).toHaveLength(0);
});

test("replying to a completed channel report without a mention reaches its agent in place", async () => {
  f.script(begin("O roteiro"), say("Revisei as duas primeiras cenas."));
  await f.send(f.channelId, "@dev revisa o roteiro");
  await f.drain();
  const result = (await f.rows(f.channelId)).find((m) => m.meta.workEnd);
  if (!result) throw new Error("missing result");
  await setThreads(true);
  f.script(say("A terceira cena também foi revisada."));
  const more = await quote(f.channelId, result.id, "Revisa a terceira cena também");
  await f.drain();
  const rows = await f.rows(f.channelId);
  expect(rows.find((m) => m.id === more.id)?.meta.forWork).toBe(true);
  expect(rows.filter((m) => m.body === "A terceira cena também foi revisada.").map((m) => m.threadId)).toEqual([null]);
  expect(await f.threadRoots(f.channelId)).toHaveLength(0);
});

test("a reply to the preview before a question addresses that job without deciding either open question", async () => {
  const options = ["Natural", "Animado"];
  const intro = "Segue o roteiro de abertura.";
  f.script(
    begin("A narração"),
    progress("Revisei o roteiro."),
    tool("create_artifact", { kind: "document", title: "Roteiro", markdown: "# Abertura" }),
    { ...ask("Qual tom prefere para a narração?", options), chunks: [intro] },
  );
  await f.send(f.channelId, "@dev prepara a narração");
  await f.drain();
  const [job] = await f.jobs();
  const preview = (await f.rows(f.channelId)).find((m) => m.body === intro);
  if (!job || !preview?.agentRunId) throw new Error("missing preview");
  expect(preview.meta.artifacts).toHaveLength(1);
  expect(preview.threadId).toBeNull();
  expect(preview.meta.workEnd).toBeUndefined();

  f.script(begin("A chamada"), ask("Qual tom prefere para a chamada?", options));
  await f.send(f.channelId, "@dev prepara a chamada também");
  await f.drain();
  await setThreads(true);
  const note = await quote(f.channelId, preview.id, "Mantém o nome da campanha");
  const posted = (await f.rows(f.channelId)).find((m) => m.id === note.id);
  expect(posted?.meta.replyToWorkId).toBe(job.id);
  expect(posted?.meta.answersQuestionId).toBeUndefined();
  f.script(say("Vou manter o nome."));
  await f.drain();
  expect((await cards()).map((q) => q.status)).toEqual(["open", "open"]);
  expect(await f.threadRoots(f.channelId)).toEqual([]);

  // A historical preview is still readable here. It cannot target the job in its new conversation.
  expect((await f.api(`/runs/${preview.agentRunId}/work-thread`, { json: { inThread: true } })).ok).toBe(true);
  const later = await quote(f.channelId, preview.id, "Me passa o título");
  const rows = await f.rows(f.channelId);
  expect(rows.find((m) => m.id === later.id)?.meta.replyToWorkId).toBeUndefined();
  expect(rows.find((m) => m.id === preview.id)?.threadId).toBeNull();
  expect(rows.filter((m) => m.meta.artifacts)).toHaveLength(1);
});

test("a new DM request never answers the only waiting job, but a typed option can", async () => {
  f.script(begin("A capa"), ask("Qual é o formato?", ["Vertical", "Horizontal"]));
  await f.send(f.dm, "Prepara a capa do vídeo");
  await f.drain();
  const [question] = await cards();
  if (!question) throw new Error("missing question");

  f.script(begin("As legendas"), say("Legendas prontas."));
  const other = await f.send(f.dm, "Em paralelo, prepara as legendas.");
  await f.drain();
  expect(await cards()).toMatchObject([{ id: question.id, status: "open" }]);
  const reports = (await f.rows(f.dm)).filter((m) => m.meta.workEnd);
  expect(reports).toHaveLength(1);
  expect(reports[0]?.meta.replyTo).toMatchObject({ messageId: other.id });
  expect((await f.jobs()).filter((w) => w.status === "live").map((w) => w.title)).toEqual(["A capa"]);

  f.script(say("Capa pronta em formato vertical."));
  const answer = await f.send(f.dm, "vertical");
  await f.drain();
  expect(await cards()).toMatchObject([{ id: question.id, status: "answered", answer: "vertical" }]);
  expect((await f.rows(f.dm)).find((m) => m.id === answer.id)?.meta.answersQuestionId).toBe(question.id);
  expect((await f.jobs()).filter((w) => w.status === "done")).toHaveLength(2);
  expect(await f.threadRoots(f.dm)).toHaveLength(0);
});

test("the same option on two jobs waits for a target, including a reply to a specific progress card", async () => {
  const same = ["Incluir", "Remover"];
  f.script(begin("O anúncio"), ask("Incluo o título no anúncio?", same));
  await f.send(f.dm, "Prepara o anúncio");
  await f.drain();
  const [ad] = await f.jobs();
  const [title] = await cards();
  if (!ad || !title) throw new Error("missing job");
  f.script(begin("O roteiro"), ask("Incluo música no roteiro?", same));
  await f.send(f.dm, "Escreve o roteiro");
  await f.drain();
  f.script(say("Você se refere ao título ou à música?"));
  await f.send(f.dm, "Incluir");
  await f.drain();
  expect((await cards()).filter((q) => q.status === "open")).toHaveLength(2);
  f.script(say("Incluí o título no anúncio."));
  const selected = await quote(f.dm, ad.anchorMessageId, "incluir");
  await f.drain();
  const history = await f.rows(f.dm);
  expect(history.find((m) => m.id === selected.id)?.meta).toMatchObject({
    replyToWorkId: ad.id,
    answersQuestionId: title.id,
  });
  expect((await cards()).find((q) => q.id === title.id)).toMatchObject({ status: "answered", answer: "incluir" });
  expect((await cards()).find((q) => q.id !== title.id)?.status).toBe("open");
  expect(history.filter((m) => m.meta.workEnd)).toMatchObject([{ threadId: null, meta: { workEnd: { id: ad.id } } }]);
  expect(await f.threadRoots(f.dm)).toHaveLength(0);
});

for (const state of ["removed", "relocated", "expired"] as const) {
  test(`a ${state} background question cannot consume a typed option from the main conversation`, async () => {
    f.script(begin("O anúncio"), ask("Incluo música?", ["Incluir", "Remover"]));
    const root = await f.send(f.dm, "Prepara o anúncio");
    await f.drain();
    const [question] = await cards();
    if (!question?.messageId) throw new Error("missing card");
    if (state === "expired") {
      await f.t.db
        .update(schema.agentQuestions)
        .set({ expiresAt: new Date(0) })
        .where(eq(schema.agentQuestions.id, question.id));
    } else {
      await f.t.db
        .update(schema.messages)
        .set(state === "relocated" ? { threadId: root.id } : { deletedAt: new Date() })
        .where(eq(schema.messages.id, question.messageId));
    }
    f.script(say("O que você quer incluir?"));
    const text = await f.send(f.dm, "Incluir");
    await f.drain();
    expect((await f.rows(f.dm)).find((m) => m.id === text.id)?.meta.answersQuestionId).toBeUndefined();
    expect((await cards()).find((q) => q.id === question.id)?.answer).toBeNull();
  });
}

test("even on the same job, an option on two different questions needs a specific question", async () => {
  const options = ["Manter", "Trocar"];
  const first = ask("Como fica o título?", options);
  const second = ask("E a capa?", options);
  f.script(begin("O catálogo"), { chunks: [], toolUses: [...(first.toolUses ?? []), ...(second.toolUses ?? [])] });
  await f.send(f.dm, "Prepara o catálogo");
  await f.drain();
  const [job] = await f.jobs();
  const all = await cards();
  expect(all).toHaveLength(2);
  const title = all.find((q) => q.text === "Como fica o título?");
  if (!job || !title?.messageId) throw new Error("missing card");
  f.script(say("Você quer manter o título ou a capa?"));
  const both = await quote(f.dm, job.anchorMessageId, "Manter");
  await f.drain();
  expect((await f.rows(f.dm)).find((m) => m.id === both.id)?.meta.answersQuestionId).toBeUndefined();
  expect((await cards()).filter((q) => q.status === "open")).toHaveLength(2);
  await quote(f.dm, title.messageId, "Manter");
  await f.drain();
  expect((await cards()).find((q) => q.id === title.id)?.status).toBe("answered");
  expect((await cards()).find((q) => q.id !== title.id)?.status).toBe("open");
});

test("a free-form background question waits for its own card or a direct reply", async () => {
  f.script(begin("O roteiro"), ask("Qual é o objetivo da campanha?", []));
  await f.send(f.dm, "Escreve o roteiro.");
  await f.drain();
  const [question] = await cards();
  if (!question?.messageId) throw new Error("missing question");

  f.script(say("Tenho tempo, sim."));
  await f.send(f.dm, "Tem tempo para outra tarefa?");
  await f.drain();
  expect(await cards()).toMatchObject([{ id: question.id, status: "open" }]);

  f.script(say("O roteiro da oficina está pronto."));
  await quote(f.dm, question.messageId, "Divulgar a oficina.");
  await f.drain();
  expect(await cards()).toMatchObject([{ id: question.id, status: "answered", answer: "Divulgar a oficina." }]);
  expect((await f.rows(f.dm)).filter((m) => m.meta.workEnd)).toHaveLength(1);
  expect(await f.threadRoots(f.dm)).toHaveLength(0);
});

test("stop and continue while the old worker is still closing, without a second stop or a stale draft", async () => {
  const release = Promise.withResolvers<void>();
  const draft = "O material estava pronto antes da correção.";
  f.drafts.add(draft);
  f.script(begin("O site"), say(draft), { chunks: ["Ainda editando."], hold: release.promise });
  const request = await f.send(f.dm, "Atualiza o site.");
  const running = f.t.drain();
  let workId: string;
  let continuation: string;
  try {
    for (let i = 0; i < 300 && f.remaining() > 0; i++) await Bun.sleep(20);
    expect(f.remaining()).toBe(0);
    const [work] = await f.jobs();
    if (!work) throw new Error("missing work");
    workId = work.id;
    const [run] = await f.t.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.workId, work.id));
    if (!run) throw new Error("missing run");
    expect((await f.api(`/runs/${run.id}/cancel`, { json: {} })).status).toBe(200);
    const [stopped] = (await f.rows(f.dm)).filter((m) => m.meta.workEnd);
    if (!stopped) throw new Error("missing stop");
    expect(stopped.meta.canceled).toBeDefined();
    expect(stopped.meta.replyTo).toMatchObject({ messageId: request.id });
    f.script(say("O site corrigido está publicado."));
    const proceed = await f.read<{ runId: string }>(`/runs/${run.id}/continue`, { json: {} });
    continuation = proceed.runId;
    expect((await f.api(`/runs/${run.id}/continue`, { json: {} })).status).toBe(409);
  } finally {
    release.resolve();
    await running;
  }
  await f.drain();
  expect(await f.jobs()).toMatchObject([{ id: workId, status: "done", ownThread: false }]);
  const timeline = await f.rows(f.dm);
  expect(timeline.some((m) => m.body.includes(draft) || m.body.includes("Ainda editando."))).toBe(false);
  const ends = timeline.filter((m) => m.meta.workEnd || m.meta.canceled);
  expect(ends).toHaveLength(2);
  expect(ends[0]?.meta.canceled).toMatchObject({ continuedRunId: continuation });
  expect(ends[1]?.meta).toMatchObject({ workEnd: { id: workId, status: "done" }, replyTo: { messageId: request.id } });
  expect(await f.threadRoots(f.dm)).toHaveLength(0);
});

test("only an authorized person can resume a member's failed job and simultaneous retries produce one reply", async () => {
  const requester = await joinByInvitation(f.t, f.owner, f.orgId, "requester@example.com");
  const teammate = await joinByInvitation(f.t, f.owner, f.orgId, "teammate@example.com");
  const org = `/api/app/organizations/${f.orgId}`;
  const draft = "A primeira revisão ainda não está pronta.";
  f.drafts.add(draft);
  f.script(begin("O material da campanha"), say(draft), {
    chunks: [],
    failMidStream: { error: "model_error", retryable: false, inputTokens: null },
  });
  const sent = await requester(`${org}/channels/${f.channelId}/messages`, { json: { body: "@dev revisa a campanha" } });
  expect(sent.status).toBe(201);
  await f.drain();
  const [failed] = (await f.rows(f.channelId)).filter((m) => m.meta.workEnd);
  if (!failed?.agentRunId) throw new Error("expected a failed job");
  expect(failed.meta.workEnd).toMatchObject({ status: "failed" });
  const path = `${org}/runs/${failed.agentRunId}/continue`;
  expect((await teammate(path, { json: {} })).status).toBe(403);
  const final = "O material está revisado.";
  f.script(say(final));
  const attempts = await Promise.all([requester(path, { json: {} }), requester(path, { json: {} })]);
  expect(attempts.filter((r) => r.ok)).toHaveLength(1);
  expect(attempts.filter((r) => r.status === 409)).toHaveLength(1);
  await f.drain();
  const rows = await f.rows(f.channelId);
  const answers = rows.filter((m) => m.body === final);
  expect(answers).toHaveLength(1);
  expect(answers[0]?.threadId).toBeNull();
  expect(rows.find((m) => m.id === failed.id)?.meta.workEnd).toMatchObject({ continuedRunId: answers[0]?.agentRunId });
  expect(await f.jobs()).toMatchObject([{ status: "done", resultMessageId: answers[0]?.id }]);
  expect(await f.threadRoots(f.channelId)).toHaveLength(0);
});

test("a failed rewrite never sends the draft as a successful report, and can resume beside the request", async () => {
  const draft = "É preciso ajustar o prazo do evento.";
  f.drafts.add(draft);
  f.script(begin("O anúncio"), say(draft), {
    chunks: [],
    failMidStream: { error: "model_error", retryable: false, inputTokens: null },
  });
  const request = await f.send(f.dm, "Confere o prazo do anúncio");
  await f.drain();
  const seen = await f.rows(f.dm);
  const [failure] = seen.filter((m) => m.meta.workEnd);
  if (!failure?.agentRunId) throw new Error("missing failure");
  expect(failure.meta).toMatchObject({ workEnd: { status: "failed" }, replyTo: { messageId: request.id } });
  expect(seen.some((m) => m.body === draft)).toBe(false);

  f.script(say("O anúncio mostra o prazo corrigido."));
  await f.read(`/runs/${failure.agentRunId}/continue`, { json: {} });
  await f.drain();
  const ends = (await f.rows(f.dm)).filter((m) => m.meta.workEnd);
  expect(ends).toHaveLength(2);
  expect(ends[1]?.meta).toMatchObject({ workEnd: { status: "done" }, replyTo: { messageId: request.id } });
  expect(await f.jobs()).toMatchObject([{ status: "done", resultMessageId: ends[1]?.id }]);
  expect((await f.api(`/runs/${failure.agentRunId}/continue`, { json: {} })).status).toBe(409);
  await f.drain();
  expect((await f.rows(f.dm)).filter((m) => m.meta.workEnd)).toHaveLength(2);
  expect(await f.threadRoots(f.dm)).toHaveLength(0);
});
