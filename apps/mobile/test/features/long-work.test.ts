import { describe, expect, test } from "bun:test";
import type { AgentStatusLine, LiveRun, Message, WorkView } from "@agenteschat/client";
import {
  autoUpdateText,
  blockedText,
  cutAnswer,
  inWorkThread,
  replyToWorkHere,
  visibleRequestIds,
  withoutMovedRequests,
  workAnchorBody,
  workContinuable,
  workDestination,
  workLine,
  workRequester,
  workStatusText,
  worksBelow,
  workThreadAction,
  workWaitsOnPerson,
} from "@agenteschat/client/lib/long-work";
import { serverBody } from "@agenteschat/client/lib/message-body";
import { barStep } from "@agenteschat/client/lib/work";
import { workingNow } from "@agenteschat/client/lib/working";
import { replyTalkFile, workBubbleText } from "../../src/features/chat/logic";
import { message, translator } from "./fixtures";

const NOW = new Date("2026-11-02T15:00:00.000Z");
const ago = (m: number) => new Date(NOW.getTime() - m * 60_000).toISOString();

const work = (over: Partial<WorkView> = {}): WorkView => ({
  id: "w1",
  agentId: "ada",
  channelId: "c1",
  title: "Migrar a cobrança",
  status: "live",
  state: "working",
  how: "agent",
  anchorMessageId: "a1",
  threadId: "a1",
  homeThreadId: null,
  runId: "r1",
  requestedByUserId: "me",
  startedAt: ago(12),
  finishedAt: null,
  nextUpdateAt: new Date(NOW.getTime() + 8 * 60_000).toISOString(),
  lastUpdate: { text: "Esquema lido; migrando as tabelas.", at: ago(2), seq: 1 },
  plan: [],
  issue: { id: "i42", number: 42 },
  resultMessageId: null,
  queuePosition: null,
  pausedUntil: null,
  canceledByUserId: null,
  errorCode: null,
  ...over,
});

const ctx = { locale: "pt-BR", now: NOW, meId: "me", agentName: "Ada", canStop: true, nameOf: () => "Bia" };

test("a restored or older page cannot put a moved request back in the main chat", () => {
  const moved = work({ homeThreadId: "a1", state: "waiting_input", question: { text: "Who?", messageId: "q1" } });
  const row = (id: string, over: Partial<Message> = {}) =>
    ({ id, agentRunId: "r1", threadId: null, ...over }) as Message;
  const old = row("old", { meta: { question: { status: "answered" } } });
  const other = row("other", { agentRunId: "r2", meta: { question: { status: "open" } } });
  const anchor = row("a1", { longWork: moved });
  const secret = row("secret", { meta: { secretRequest: { status: "pending" } } });
  const question = row("q1");
  const thread = row("q1", { threadId: "a1" });
  const draft = row("draft", { local: "pending" });
  const restored = [old, other, question, secret, anchor, thread, draft];
  expect(withoutMovedRequests(restored)).toEqual([old, other, anchor, thread, draft]);
  const approving = row("a1", {
    longWork: work({
      homeThreadId: "a1",
      state: "waiting_approval",
      approval: { askedOf: ["me"], messageId: "decision" },
    }),
  });
  expect(withoutMovedRequests([approving, row("decision"), old])).toEqual([approving, old]);
  const back = [row("a1", { longWork: { ...moved, homeThreadId: null, threadId: null } }), question, secret];
  expect(withoutMovedRequests(back)).toBe(back);
  const legacy = [row("a1", { longWork: work() }), question, secret];
  expect(withoutMovedRequests(legacy)).toBe(legacy);
});

test("where a tap or swipe goes in the main timeline, a thread and an older work", () => {
  const flat = work({ threadId: null });
  expect(workDestination(flat)).toMatchObject({ threadId: null, messageId: "a1", label: "issues.openConversation" });
  const question = { messageId: "q1", text: "Publico hoje?" };
  expect(workDestination({ ...flat, state: "waiting_input", question })).toMatchObject({
    threadId: null,
    messageId: "q1",
    label: "work.viewQuestion",
  });
  expect(
    workDestination({ ...flat, state: "waiting_approval", approval: { askedOf: ["me"], messageId: "request" } }),
  ).toMatchObject({
    threadId: null,
    messageId: "request",
    label: "work.viewApproval",
  });
  expect(workDestination({ ...flat, question })).toMatchObject({ messageId: "a1", pending: null });
  expect(
    workDestination({ ...flat, threadId: "root", homeThreadId: "root", state: "waiting_input", question }),
  ).toMatchObject({ threadId: "root", messageId: "q1", label: "work.openThread" });
  expect(workDestination(work())).toMatchObject({ threadId: "a1", messageId: null, label: "work.openThread" });
  expect(replyToWorkHere({ threadId: null, longWork: flat })).toBe(true);
  expect(replyToWorkHere({ threadId: null, meta: { workEnd: { id: flat.id } } })).toBe(true);
  expect(replyToWorkHere({ threadId: "root", longWork: flat })).toBe(false);
  expect(replyToWorkHere({ threadId: null, longWork: work() })).toBe(false);
  expect(replyToWorkHere({ threadId: null })).toBe(false);
});

test("only the requester can take live or queued work into its own thread and back from there", () => {
  const flat = work({ threadId: null });
  const move = { runId: "r1", inThread: true, label: "work.continueInThread" } as const;
  expect(workThreadAction(flat, "me", false)).toEqual(move);
  expect(workThreadAction(flat, "me", false, true)).toEqual({ ...move, label: "work.continueInThisThread" });
  expect(workThreadAction({ ...flat, status: "queued" }, "me", false)).toEqual(move);
  expect(workThreadAction(flat, "me", true)).toBeNull();
  const moved = work({ homeThreadId: "a1" });
  expect(inWorkThread(moved)).toBe(true);
  const waiting = {
    id: "a1",
    longWork: work({ ...moved, state: "waiting_input", question: { text: "Who?", messageId: "q1" } }),
  };
  expect(visibleRequestIds(waiting, false)).toEqual(["a1", "q1"]);
  expect(visibleRequestIds(waiting, true)).toEqual(["a1"]);
  expect(visibleRequestIds({ id: "a1", longWork: flat }, false)).toEqual(["a1"]);
  expect(workThreadAction(moved, "me", true)).toEqual({
    runId: "r1",
    inThread: false,
    label: "work.backToMain",
  });
  expect(workThreadAction(moved, "me", false)).toBeNull();
  for (const other of [null, undefined, "bia"]) {
    expect(workThreadAction(flat, other, false)).toBeNull();
    expect(workThreadAction(moved, other, true)).toBeNull();
  }
  for (const job of [
    work(), // Older job with a separate progress thread.
    work({ threadId: "other", homeThreadId: "other" }),
    work({ threadId: null, how: "handed" }),
    work({ threadId: null, runId: null }),
    work({ threadId: null, status: "failed" }),
    work({ threadId: null, status: "canceled" }),
    work({ homeThreadId: "a1", status: "done" }),
  ]) {
    expect(workThreadAction(job, "me", false)).toBeNull();
    expect(workThreadAction(job, "me", true)).toBeNull();
  }
});

test("Reply opens an ordinary file's comments but keeps a job, its report and thread replies in place", () => {
  const flat = work({ threadId: null });
  const file = () => "file1";
  const main = { threadId: null };
  expect(replyTalkFile(false, main, file)).toBe("file1");
  expect(replyTalkFile(false, main, () => null)).toBeNull();
  expect(replyTalkFile(false, { ...main, longWork: work() }, file)).toBe("file1");
  expect(replyTalkFile(false, { ...main, longWork: flat }, file)).toBeNull();
  expect(replyTalkFile(false, { ...main, meta: { workEnd: { id: flat.id } } }, file)).toBeNull();
  expect(replyTalkFile(false, { ...main, meta: { workReply: true } }, file)).toBeNull();
  expect(replyTalkFile(false, { ...main, meta: { work: { steps: 1 } } }, file)).toBe("file1");
  expect(replyTalkFile(true, main, file)).toBeNull();
  expect(replyTalkFile(true, { threadId: "root" }, file)).toBeNull();
});

describe("a work bubble in the conversation", () => {
  test("names work in its own conversation and leaves hand-offs and older jobs recognizable", async () => {
    const t = await translator("pt-BR");
    const flat = work({ threadId: null });
    const own = { handedTo: null, pendingHere: false };
    const bubble = (job: WorkView) => workBubbleText(t, job, workLine(t, job, ctx), own);
    expect(bubble(flat)).toEqual({
      title: flat.title,
      detail: { text: "Esquema lido; migrando as tabelas.", asks: false },
    });
    expect(bubble(work({ threadId: "root", homeThreadId: "root" })).title).toBe(flat.title);
    expect(bubble(work()).title).toBe("Em segundo plano");
    expect(bubble({ ...flat, title: "" }).title).toBe("Em segundo plano");
    expect(workBubbleText(t, flat, workLine(t, flat, ctx), { ...own, handedTo: "Bia" })).toEqual({
      title: "Passado para a Bia",
      detail: null,
    });
  });

  test("does not repeat a local question or approval, but still shows a question without a local card", async () => {
    const t = await translator("pt-BR");
    const job = work({ threadId: null, state: "waiting_input", question: { messageId: "q1", text: "Publico hoje?" } });
    const view = workLine(t, job, ctx);
    expect(workBubbleText(t, job, view, { handedTo: null, pendingHere: true }).detail).toBeNull();
    expect(workBubbleText(t, job, view, { handedTo: null, pendingHere: false }).detail).toEqual({
      text: "Publico hoje?",
      asks: true,
    });
    const approval = work({
      threadId: null,
      state: "waiting_approval",
      approval: { messageId: "a2", askedOf: ["me"] },
    });
    expect(
      workBubbleText(t, approval, workLine(t, approval, ctx), { handedTo: null, pendingHere: true }).detail,
    ).toBeNull();
  });
});

describe("the line under 'Vou cuidar disso' (phone and web share it)", () => {
  test("every state, in pt-BR", async () => {
    const t = await translator("pt-BR");
    const live = workLine(t, work(), ctx);
    // How long it has been at it, never when it says more next.
    expect(live.text).toBe("Em segundo plano · 12 min");
    expect(live.update).toBe("Esquema lido; migrando as tabelas.");
    // Inside the thread its updates go to, they are the messages under it: the line doesn't repeat the last one.
    const inThread = workLine(t, work(), { ...ctx, inUpdatesThread: true });
    expect(inThread.update).toBeNull();
    expect(inThread.text).toBe(live.text);
    expect(live.task?.label).toBe("Tarefa #42");
    expect(live.stop).toEqual({ runId: "r1" });
    expect(workLine(t, work(), { ...ctx, canStop: false }).stop).toBeNull();
    expect(workLine(t, work({ state: "queued", status: "queued", queuePosition: 1 }), ctx).text).toBe(
      "Na fila · começa quando um dos trabalhos de Ada terminar (1º na fila)",
    );
    expect(workLine(t, work({ state: "waiting_approval" }), ctx).text).toBe("Aguardando sua aprovação");
    expect(workLine(t, work({ state: "waiting_approval", requestedByUserId: "bia" }), ctx).text).toBe(
      "Aguardando aprovação",
    );
    // Asked of the agent's owner: the person who asked for the work only waits, as everyone else does.
    const theirs = { state: "waiting_approval" as const, approval: { askedOf: ["bia"] } };
    expect(workLine(t, work(theirs), ctx).text).toBe("Aguardando aprovação");
    expect(workLine(t, work({ ...theirs, requestedByUserId: "bia" }), { ...ctx, meId: "bia" }).text).toBe(
      "Aguardando sua aprovação",
    );
    expect(workLine(t, work({ state: "paused", pausedUntil: null }), ctx).text).toBe("Pausado no limite do plano");
    const done = workLine(t, work({ status: "done", state: null, finishedAt: ago(-26), resultMessageId: "r" }), ctx);
    expect(done.text).toBe("Terminou em 38 min");
    expect(done.result?.label).toBe("Ver resultado");
    expect(done.stop).toBeNull();
    expect(workLine(t, work({ status: "failed", state: null, resultMessageId: "e" }), ctx).result?.label).toBe(
      "Ver o que aconteceu",
    );
    expect(
      workLine(t, work({ status: "canceled", state: null, finishedAt: NOW.toISOString(), canceledByUserId: "u" }), ctx)
        .text,
    ).toBe("Parado por Bia aos 12 min");
    // The right hand stopped it at Bia's word: the line names it, as the end message in the thread does.
    const byRightHand = work({
      status: "canceled",
      state: null,
      finishedAt: NOW.toISOString(),
      canceledByUserId: "u",
      canceledByAgentId: "lodi",
    });
    expect(workLine(t, byRightHand, { ...ctx, agentNameOf: () => "Lodi" }).text).toBe("Parado por Lodi aos 12 min");
    expect(workLine(t, byRightHand, ctx).text).toBe("Parado aos 12 min");
  });

  test("waiting on an answer: what it asks takes the update's place, and only then", async () => {
    const t = await translator("pt-BR");
    const question = { text: "Envio agora ou espero?", messageId: "q1" };
    const asks = workLine(t, work({ state: "waiting_input", question }), ctx);
    expect(asks.text).toBe("Aguardando sua resposta");
    expect(asks.question).toEqual(question);
    expect(asks.update).toBeNull();
    expect(asks.threadId).toBe("a1");
    // Back at work, an old question never lingers on the line.
    const back = workLine(t, work({ state: "working", question }), ctx);
    expect(back.question).toBeNull();
    expect(back.update).toBe("Esquema lido; migrando as tabelas.");
    // Its card draws the Markdown; the line says the same words without the marks.
    const marked = { text: "Envio **agora** ou [espero](https://a.co)?", messageId: "q1" };
    expect(workLine(t, work({ state: "waiting_input", question: marked }), ctx).question?.text).toBe(
      "Envio agora ou espero?",
    );
    // For one person: it waits on them, whoever asked for the work.
    const forThem = (requestedForUserId: string) => ({ ...question, requestedForUserId });
    expect(workLine(t, work({ state: "waiting_input", question: forThem("bia") }), ctx).text).toBe(
      "Aguardando resposta",
    );
    expect(workLine(t, work({ state: "waiting_input", question: forThem("me") }), ctx).text).toBe(
      "Aguardando sua resposta",
    );
    // Nothing to quote (a secret, a hand-off): the line alone, with its last update.
    expect(workLine(t, work({ state: "waiting_input" }), ctx).question).toBeNull();
  });

  test("its line opens the thread beside the thread's own link only while a person's move is in there", () => {
    expect(workWaitsOnPerson({ state: "waiting_input" })).toBe(true);
    expect(workWaitsOnPerson({ state: "waiting_approval" })).toBe(true);
    for (const state of ["working", "paused", "waiting_computer", "queued", null] as const)
      expect(workWaitsOnPerson({ state })).toBe(false);
  });

  test("in English, and a long work's hours", async () => {
    const t = await translator("en");
    expect(workLine(t, work({ startedAt: ago(80) }), { ...ctx, locale: "en" }).text).toBe(
      "In the background · 1 h 20 min",
    );
  });

  test("the agent's status line and the card's blocked badge", async () => {
    const t = await translator("pt-BR");
    const line = (over: Partial<AgentStatusLine>): AgentStatusLine => ({
      by: "auto",
      text: null,
      kind: "work",
      subject: "Migrar a cobrança",
      emoji: null,
      until: null,
      since: ago(20),
      count: 1,
      ...over,
    });
    // The time leads: a line cut to fit loses the end of the title, never the time.
    expect(workStatusText(t, line({}), NOW)).toBe("Trabalhando há 20 min: Migrar a cobrança");
    expect(workStatusText(t, line({ since: ago(1315) }), NOW)).toBe("Trabalhando há 21 h 55 min: Migrar a cobrança");
    expect(workStatusText(t, line({ count: 2, second: "Relatório de churn" }), NOW)).toBe(
      "Em 2 trabalhos: Migrar a cobrança e Relatório de churn",
    );
    expect(workStatusText(t, line({ count: 3 }), NOW)).toBe("Em 3 trabalhos: Migrar a cobrança e mais 2");
    expect(workStatusText(t, line({ wait: "approval" }), NOW)).toBe("Aguardando aprovação: Migrar a cobrança");
    expect(workStatusText(t, line({ subject: null }), NOW)).toBe("Trabalhando há 20 min em segundo plano");
    expect(workStatusText(t, line({ since: undefined }), NOW)).toBe("Trabalhando em: Migrar a cobrança");
    expect(blockedText(t, { reason: "waiting_approval" })).toBe("Bloqueado · aguardando aprovação");
    expect(blockedText(t, { reason: "paused" })).toBe("Pausado · limite do plano");
    expect(blockedText(t, { reason: "failed", text: "run.budget_exceeded" })).toBe(
      "Bloqueado · não terminou: o orçamento do mês acabou",
    );
  });

  test("the server's own update and auto anchor, in the reader's words", async () => {
    const t = await translator("pt-BR");
    expect(autoUpdateText(t, { minutes: "22", kind: "coding" })).toBe(
      "Ainda trabalhando nisso (22 min). Agora: programando.",
    );
    expect(serverBody(t, "fallback", { bodyCode: "work_auto_moved", bodyParams: { minutes: "10" } })).toBe(
      "Isso vai levar um tempo, então sigo em segundo plano. Te aviso aqui.",
    );
    const en = await translator("en");
    expect(serverBody(en, "x", { bodyCode: "work_auto_update", bodyParams: { minutes: "22" } })).toBe(
      "Still on it (22 min).",
    );
  });

  test("a work that didn't finish or was stopped says why or by whom, and its last update", async () => {
    const t = await translator("pt-BR");
    const failed = {
      bodyCode: "work_end_failed",
      bodyParams: { minutes: "12", title: "Migrar a cobrança" },
      workEnd: {
        id: "w1",
        status: "failed",
        errorCode: "run.provider_unavailable",
        errorParams: { detail: "timeout" },
        lastUpdate: "Tabelas migradas.",
      },
    };
    expect(serverBody(t, "fallback", failed)).toBe(
      "Esse trabalho em segundo plano não terminou (12 min): o provedor do modelo não respondeu: timeout.\n\nÚltimo update: Tabelas migradas.",
    );
    const resumed = { ...failed, workEnd: { ...failed.workEnd, continuedRunId: "r2" } };
    expect(serverBody(t, "fallback", resumed)).toBe("O trabalho foi retomado.");
    const incomplete = { ...failed, workEnd: { status: "failed", errorCode: "run.provider_down" } };
    expect(serverBody(t, "fallback", incomplete)).toBe("Esse trabalho em segundo plano não terminou (12 min).");
    const stuck = { ...failed, workEnd: { id: "w1", status: "failed", errorCode: "run.stuck" } };
    expect(serverBody(t, "fallback", stuck)).toBe(
      "Esse trabalho em segundo plano não terminou (12 min): parou porque travou.",
    );
    const stopped = {
      bodyCode: "work_end_canceled",
      bodyParams: { minutes: "12", title: "Migrar a cobrança", byName: "Bia" },
      workEnd: { id: "w1", status: "canceled", byUserId: "u" },
    };
    expect(serverBody(t, "fallback", stopped)).toBe("Parado por Bia aos 12 min.");
    const en = await translator("en");
    expect(serverBody(en, "fallback", resumed)).toBe("Work resumed.");
    expect(serverBody(en, "fallback", stopped)).toBe("Stopped by Bia after 12 min.");
    expect(serverBody(en, "fallback", stuck)).toBe(
      "This background work didn't finish (12 min): stopped because it got stuck.",
    );
  });

  test("English names several at once as jobs", async () => {
    const t = await translator("en");
    const line: AgentStatusLine = {
      by: "auto",
      text: null,
      kind: "work",
      subject: "Migrate billing",
      emoji: null,
      until: null,
      since: ago(20),
      count: 2,
      second: "Churn report",
    };
    expect(workStatusText(t, line, NOW)).toBe("On 2 jobs: Migrate billing and Churn report");
    expect(
      workLine(t, work({ state: "queued", status: "queued", queuePosition: 1 }), { ...ctx, locale: "en" }).text,
    ).toBe("In line · starts when one of Ada's other jobs ends (#1 in line)");
  });

  test("Conversas and Agentes list a work by its title and plan", () => {
    const items = workingNow(
      [
        {
          runId: "r1",
          agentId: "ada",
          channelId: "c1",
          channelKind: "channel",
          channelName: "geral",
          threadId: "a1",
          status: "running",
          startedAt: ago(5),
          createdAt: ago(20),
          label: "@ada migra a cobrança",
          work: { id: "w1", title: "Migrar a cobrança", plan: { done: 1, total: 3 }, since: ago(20) },
        },
      ],
      [],
    );
    expect(items[0]).toMatchObject({ kind: "work", what: "Migrar a cobrança", plan: { done: 1, total: 3 } });
  });
});

describe("a finished work's anchor (ADR 0121, owner decisions)", () => {
  test("keeps no promise once it's over: the server's words and the agent's last sentence with a time", async () => {
    const t = await translator("pt-BR");
    const said = "Vou cuidar disso em segundo plano. Te aviso aqui. O próximo update deve sair em ~10 min.";
    const auto = { bodyCode: "work_auto_moved", bodyParams: { minutes: "10" } };
    expect(workAnchorBody(said, work())).toBe(said);
    for (const status of ["done", "failed", "canceled"] as const) {
      expect(workAnchorBody(said, work({ status, state: null }))).toBe(
        "Vou cuidar disso em segundo plano. Te aviso aqui.",
      );
      expect(workAnchorBody(serverBody(t, "x", auto), work({ status, state: null }))).toBe(
        "Isso vai levar um tempo, então sigo em segundo plano. Te aviso aqui.",
      );
    }
    // Nothing else of the agent's words goes.
    expect(workAnchorBody("Vou cuidar disso.", work({ status: "done", state: null }))).toBe("Vou cuidar disso.");
    expect(workLine(t, work({ status: "done", state: null, finishedAt: ago(-26) }), ctx).text).toBe(
      "Terminou em 38 min",
    );
  });

  test("only the request or that report's own work identifies who can resume it", () => {
    const report = message({
      id: "end",
      threadId: "a1",
      author: { type: "agent", id: "ada" },
      agentRunId: "r1",
      meta: { workEnd: { id: "w1", status: "failed" } },
    });
    const anchor = { id: "a1", channelId: "c1", longWork: work({ resultMessageId: "end" }) } as Message;
    expect(workRequester(report, [anchor])).toBe("me");
    expect(workRequester(report, [{ ...anchor, channelId: "other" }])).toBeNull();
    expect(workRequester(report, [{ ...anchor, longWork: work({ resultMessageId: "later" }) }])).toBeNull();
    const replyTo = { messageId: "u1", threadId: "a1", author: { type: "person", id: "asker" }, excerpt: "Faz?" };
    const quoted = { ...report, meta: { ...report.meta, replyTo } };
    expect(workRequester(quoted, [])).toBe("asker");
    expect(workRequester({ ...quoted, threadId: null }, [])).toBeNull();
    expect(
      workRequester({ ...report, meta: { ...report.meta, replyTo: { ...replyTo, deleted: true } } }, []),
    ).toBeNull();
  });

  test("a cut answer goes on once, only where the server says it can; who asked is whoever wrote last before it", () => {
    const cut = { text: "", continuable: true };
    expect(cutAnswer({ brainInterrupted: cut })).toEqual({ code: undefined, continuedRunId: null });
    expect(cutAnswer({ interrupted: { ...cut, continuedRunId: "r2" } })?.continuedRunId).toBe("r2");
    expect(cutAnswer({ brainInterrupted: { text: "" } })).toBeNull();
    expect(cutAnswer({ brainInterrupted: cut, workEnd: { status: "failed" } })).toBeNull();
    const at = (min: number, id: string, threadId: string | null = null) =>
      ({
        id,
        channelId: "c",
        threadId,
        author: { type: "person", id },
        createdAt: `2026-01-01T10:0${min}:00Z`,
      }) as Message;
    const report = (threadId: string | null) =>
      ({ ...at(5, "x", threadId), author: { type: "agent", id: "ada" }, meta: { brainInterrupted: cut } }) as Message;
    const loaded = [at(1, "ana"), at(3, "bia"), at(4, "caio", "ana"), at(6, "late")];
    expect(workRequester(report(null), loaded)).toBe("bia");
    expect(workRequester(report("ana"), loaded)).toBe("caio");
    expect(workRequester(report("ana"), loaded.slice(0, 2))).toBe("ana");
  });

  test("Continuar only under the end of a work its AI provider failed, until it was continued", () => {
    const end = (over: Record<string, unknown>) => ({ workEnd: { id: "w1", status: "failed", ...over } });
    expect(workContinuable(end({ errorCode: "run.provider_error" }))).toEqual({
      code: "run.provider_error",
      continuedRunId: null,
    });
    expect(workContinuable(end({ errorCode: "run.provider_no_credit" }))).toEqual({
      code: "run.provider_no_credit",
      continuedRunId: null,
    });
    // On the server's own key it reads as ours, and it goes on all the same; an error of ours with no provider doesn't.
    expect(workContinuable(end({ errorCode: "run.our_error", errorParams: { provider: "Claude" } }))).toEqual({
      code: "run.our_error",
      params: { provider: "Claude" },
      continuedRunId: null,
    });
    expect(workContinuable(end({ errorCode: "run.our_error" }))).toBeNull();
    expect(workContinuable(end({ errorCode: "run.provider_unavailable", continuedRunId: "r2" }))).toEqual({
      code: "run.provider_unavailable",
      continuedRunId: "r2",
    });
    expect(workContinuable(end({ errorCode: "run.budget_exceeded" }))).toBeNull();
    expect(workContinuable({ workEnd: { id: "w1", status: "done" } })).toBeNull();
    expect(workContinuable({})).toBeNull();
  });
});

describe("the last row speaks for a work whose card is further up", async () => {
  const t = await translator("pt-BR");
  const card = (over: Partial<WorkView> = {}, id = "a1") => ({ id, longWork: work({ anchorMessageId: id, ...over }) });
  const said = { id: "m2" };
  const none = () => undefined;
  const run = (over: Partial<LiveRun> = {}): LiveRun => ({
    runId: "r1",
    agentId: "ada",
    channelId: "c1",
    threadId: null,
    status: "running",
    ...over,
  });
  const below = (
    rows: Parameters<typeof worksBelow>[1],
    runs: LiveRun[] = [],
    runOf: (id: string) => LiveRun | undefined = none,
    threadId: string | null = null,
  ) => worksBelow(t, rows, threadId, runs, runOf);

  test("only once something came after the card", () => {
    expect(below([card()])).toEqual([]);
    const [w] = below([card(), said]);
    expect(w).toMatchObject({ runId: "r1", agentId: "ada", anchorId: "a1", workingSince: Date.parse(ago(12)) });
    expect(barStep(t, w as LiveRun, "pt-BR", NOW.getTime())).toBe("trabalhando…");
  });

  test("it says the run's own call, never that it writes", () => {
    const calling = run({ work: [{ kind: "call", tool: "web_search", running: true, output: [] } as never] });
    const [w] = below([card(), said], [], (id) => (id === "r1" ? calling : undefined));
    expect(w?.status).toBe("thinking");
    expect(barStep(t, w as LiveRun, "pt-BR", NOW.getTime())).not.toContain("trabalhando");
    const [between] = below([card(), said], [], () => run());
    expect(barStep(t, between as LiveRun, "pt-BR", NOW.getTime())).toBe("trabalhando…");
  });

  test("not while it waits, once it is over, nor where it no longer talks", () => {
    expect(below([card({ state: "waiting_input" }), said])).toEqual([]);
    expect(below([card({ state: "paused" }), said])).toEqual([]);
    expect(below([card({ status: "done", state: null }), said])).toEqual([]);
    const moved = card({ homeThreadId: "a1" });
    expect(below([moved, said])).toEqual([]);
    expect(below([moved, said], [], none, "a1")).toHaveLength(1);
  });

  test("one per agent, its newest, and none beside a run of its that has the row", () => {
    const rows = [card(), card({ runId: "r2" }, "a2"), card({ runId: "r3", agentId: "bia" }, "a3"), said];
    expect(below(rows).map((w) => w.runId)).toEqual(["r3", "r2"]);
    expect(below(rows, [run({ runId: "r9" })]).map((w) => w.runId)).toEqual(["r3"]);
    expect(below(rows, [run({ runId: "r9", status: "failed" })]).map((w) => w.runId)).toEqual(["r3", "r2"]);
  });
});
