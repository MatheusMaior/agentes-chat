import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { Message, RunConsultation, WorkView } from "@agenteschat/client";
import { clockAt } from "@agenteschat/client/lib/format";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import * as ConsultGroup from "@/components/ConsultGroup";
import { askOf, type PendingAsk } from "@/components/RequestCard";
import { ADA_ID, ATLAS_ID, createFakeApi, ENG_ID, LODI_ID, ORG_ID, seedState, withRightHand } from "./fake-api";
import { renderApp, screen, settle, talkState, talkWords as words } from "./render";

afterEach(() => cleanup());

const RUN = "r-asked";
const QUESTION = "Como está a curva de juros hoje?";
const ANSWER = "A curva de 2 anos subiu 6 pb desde ontem.";
const ago = (s: number) => new Date(Date.now() - s * 1000).toISOString();

const consultation = (over: Partial<RunConsultation>): RunConsultation => ({
  id: "q1",
  runId: RUN,
  agentId: ADA_ID,
  consultedAgentId: ATLAS_ID,
  consultedRunId: "atlas-run",
  status: "open",
  waiting: null,
  question: QUESTION,
  answer: null,
  createdAt: ago(40),
  answeredAt: null,
  expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
  ...over,
});

/** The work Ada handed Atlas with that note, as the line under her reply reads it. */
const handedWork = (consultationId: string): WorkView => ({
  id: "w-handed",
  agentId: ATLAS_ID,
  channelId: "dm-ada-atlas",
  title: "Curva de juros",
  status: "live",
  state: "working",
  how: "handed",
  anchorMessageId: "note-1",
  threadId: null,
  homeThreadId: null,
  runId: "atlas-run",
  requestedByUserId: null,
  startedAt: ago(40),
  finishedAt: null,
  nextUpdateAt: null,
  lastUpdate: null,
  question: null,
  plan: [],
  issue: null,
  resultMessageId: null,
  queuePosition: null,
  pausedUntil: null,
  canceledByUserId: null,
  errorCode: null,
  handedBy: { agentId: ADA_ID, consultationId },
  askerRunId: RUN,
});

/** Ada's reply after asking (its run carries the questions), and the notice an answer came with. */
function withAsk(list: RunConsultation[], notice = false) {
  const state = seedState();
  state.messages.push({
    id: "msg-asked",
    channelId: ENG_ID,
    threadId: null,
    author: { type: "agent", id: ADA_ID },
    body: "Pedi a parte de juros ao Atlas; junto tudo quando chegar.",
    mentionedAgentIds: [],
    agentRunId: RUN,
    meta: {},
    createdAt: ago(45),
  });
  if (notice)
    state.messages.push({
      id: "msg-notice",
      channelId: ENG_ID,
      threadId: null,
      author: { type: "agent", id: ADA_ID },
      body: ANSWER,
      mentionedAgentIds: [],
      agentRunId: null,
      meta: {
        notice: {
          kind: "consult_reply",
          text: ANSWER,
          from: "@atlas",
          refs: {
            consultationId: "q1",
            runId: RUN,
            askerAgentId: ADA_ID,
            agentId: ATLAS_ID,
            status: "answered",
            question: QUESTION,
            answer: ANSWER,
          },
        },
      },
      createdAt: ago(5),
    });
  state.consultations = { [ENG_ID]: list };
  return state;
}

/** What Ada and Atlas said for a question, as the dialog loads it (`GET …/consultations/{id}`): in their DM. */
function withTalk(state: ReturnType<typeof seedState>, c: RunConsultation, extra: Message[] = []) {
  const said = (id: string, from: string, body: string, runId: string, at: string): Message => ({
    id,
    channelId: "dm-ada-atlas",
    threadId: null,
    author: { type: "agent", id: from },
    body,
    mentionedAgentIds: [],
    agentRunId: runId,
    meta: {},
    createdAt: at,
  });
  state.consultationConversations = {
    [c.id]: {
      consultation: c,
      messages: [
        said("dm-q", ADA_ID, QUESTION, RUN, ago(40)),
        ...(c.answer ? [said("dm-a", ATLAS_ID, c.answer, "atlas-run", ago(5))] : []),
        ...extra,
      ],
    },
  };
  return state;
}
/** The two agents' conversation, opened over the conversation in the kit's dialog. */
const panel = () => document.querySelector(".ac-dialog.consult-dialog") as HTMLElement | null;
/** Its list's name: "Conversa entre Ada e Atlas". */
const panelLabel = () => panel()?.querySelector(".consult-dialog__list")?.getAttribute("aria-label");

/** The conversation went on after the reply that asked: `count` people's messages, so it sits farther up. */
function talkAfter(state: ReturnType<typeof seedState>, count: number) {
  for (let i = 0; i < count; i++)
    state.messages.push({
      id: `msg-talk-${i}`,
      channelId: ENG_ID,
      threadId: null,
      author: { type: "person", id: "u-joao" },
      body: `Enquanto isso, item ${i + 1}.`,
      mentionedAgentIds: [],
      agentRunId: null,
      createdAt: ago(30 - i * 5),
    });
  state.messages.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return state;
}

const open = async (state: ReturnType<typeof seedState>) => {
  const api = createFakeApi(state);
  const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(5);
  const socket = r.sockets.last();
  await act(async () => socket.open());
  await settle(3);
  return { ...r, socket, state };
};
const asked = () =>
  screen()
    .getAllByRole("article")
    .find((a) => a.textContent?.includes("Pedi a parte de juros")) as HTMLElement;
/** The talk line ("Ada ⇄ Atlas"), right before the reply that asked. */
const row = () => document.querySelector(".talk-line") as HTMLElement | null;
const rowButton = () => row()?.querySelector("button") as HTMLElement;
const typingBar = () => document.querySelector(".ac-typing") as HTMLElement;
const bar = () => typingBar().querySelector(".ac-typing__text")?.textContent ?? "";
const push = (socket: { push: (f: unknown) => void }, event: Record<string, unknown>) =>
  act(async () =>
    socket.push({ type: "event", channelId: ENG_ID, event: { channelId: ENG_ID, threadId: null, ...event } }),
  );
/** Ada's question going out, live: "Ada está perguntando para Atlas…" on the working line. */
const asking = { type: "agent.consulting", runId: RUN, agentId: ADA_ID, consultedAgentId: ATLAS_ID };

describe("the talk line before the reply that asked (ConsultPairRow)", () => {
  test("still out: the two faces, 'Ada ⇄ Atlas' and 'perguntando', right before the reply; no subject, clock or answer", async () => {
    await open(withAsk([consultation({})]));
    const r = row() as HTMLElement;
    expect(r).not.toBeNull();
    expect(asked().previousElementSibling).toBe(r);
    expect(words(r)).toBe("Ada ⇄ Atlas");
    // The arrows are the kit's icon, never a character, and say the whole line to a screen reader.
    expect(r.textContent).not.toContain("⇄");
    const arrows = r.querySelector("svg.talk-line__arrows");
    expect(arrows?.getAttribute("role")).toBe("img");
    expect(arrows?.getAttribute("aria-label")).toBe("Ada conversando com Atlas, perguntando");
    expect(r.querySelectorAll(".ac-avatar")).toHaveLength(2);
    expect(talkState(r)?.words).toBe("perguntando");
    expect(talkState(r)?.tone).toBe("working");
    expect(r.textContent).not.toContain(QUESTION);
    expect(r.textContent).not.toContain(ANSWER);
    expect(r.textContent).not.toMatch(/\d+ s/);
    // The reply under it shows its face and name again (not grouped under the message above).
    expect(asked().classList.contains("ac-msg--grouped")).toBe(false);
  });

  test("no subject on the line and no '·'; the dialog's header leaves the question to the first message", async () => {
    const c = consultation({ question: "Investigue as notificações duplicadas. Depois diga quem as recebe." });
    await open(withTalk(withAsk([c]), c));
    const r = row() as HTMLElement;
    const subject = "Investigue as notificações duplicadas.";
    expect(r.textContent).not.toContain(subject);
    expect(r.textContent).not.toContain("·");
    await act(async () => fireEvent.click(rowButton()));
    await settle(3);
    const side = panel() as HTMLElement;
    expect(side.querySelector(".thread-head__subject")).toBeNull();
    expect(side.querySelector(".ac-dialog__sub, .thread-head__meta")?.textContent).not.toContain(subject);
    const where = side.querySelector(".thread-head__meta > .thread-head__where");
    expect(where?.querySelector(".thread-head__dot")?.textContent).toBe("·");
    expect([...(where?.childNodes ?? [])].map((n) => n.textContent)).toEqual(["#eng", "·", "conversa entre agentes"]);
    expect(side.querySelector(".consult-title")?.textContent).toContain("Ada");
    expect(panelLabel()).toBe("Conversa entre Ada e Atlas");
  });

  test("several agents asked fold into one line: their faces, 'Ada ⇄ Atlas e Iris', the count while out", async () => {
    const state = withAsk([consultation({}), consultation({ id: "q2", consultedAgentId: "agent-iris" })]);
    const atlas = state.agents.find((a) => a.id === ATLAS_ID);
    if (atlas) state.agents.push({ ...atlas, id: "agent-iris", name: "Iris", handle: "iris" });
    await open(state);
    expect(document.querySelectorAll(".talk-line")).toHaveLength(1);
    const r = row() as HTMLElement;
    expect(r.querySelectorAll(".ac-who .ac-avatar")).toHaveLength(3);
    expect(words(r)).toBe("Ada ⇄ Atlas e Iris");
    expect(talkState(r)?.words).toBe("0 de 2 responderam");
    // No preview anywhere: not in a title, not read out.
    expect(rowButton().getAttribute("title")).toBeNull();
    expect(rowButton().getAttribute("aria-description")).toBeNull();
    expect(rowButton().getAttribute("aria-label")).toBe("Ada conversando com Atlas e Iris, 0 de 2 responderam");
  });

  test("a second ask to one agent after the first was answered folds into its line; the dialog offers each exchange", async () => {
    const said = (id: string, from: string, body: string, at: string): Message => ({
      id,
      channelId: "dm-ada-atlas",
      threadId: null,
      author: { type: "agent", id: from },
      body,
      mentionedAgentIds: [],
      agentRunId: from === ADA_ID ? RUN : "atlas-run",
      meta: {},
      createdAt: at,
    });
    const q1 = consultation({ status: "answered", answer: "Subiu 6 pb.", answeredAt: ago(60), createdAt: ago(90) });
    const q2 = consultation({ id: "q2", question: "E o câmbio?", consultedRunId: "atlas-run-2" });
    const one = [said("m1", ADA_ID, "Como fechou a curva?", ago(90)), said("m2", ATLAS_ID, "Subiu 6 pb.", ago(60))];
    const two = [said("m3", ADA_ID, "E o câmbio?", ago(40))];
    const state = withAsk([q2, q1]);
    state.consultationConversations = {
      q1: { consultation: q1, messages: one, others: 1 },
      q2: { consultation: q2, messages: two, others: 1 },
    };
    state.wholeConversations = { q2: { consultation: q2, messages: [...one, ...two], others: 1 } };
    await open(state);
    const lines = [...document.querySelectorAll(".talk-line")] as HTMLElement[];
    // One line, saying the newest exchange's state.
    expect(lines.map((l) => [words(l), talkState(l)?.words])).toEqual([["Ada ⇄ Atlas", "perguntando"]]);
    const meta = () => panel()?.querySelector(".thread-head__meta")?.textContent;
    await act(async () => fireEvent.click(lines[0]?.querySelector("button") as HTMLElement));
    await settle(3);
    // It opens on the newest, named as one exchange is, with each exchange one tap away.
    expect(panel()?.querySelector(".consult-title")?.textContent).toBe("AdaAtlas");
    expect(panel()?.textContent).toContain("E o câmbio?");
    expect(panel()?.textContent).not.toContain("Subiu 6 pb.");
    // The header says where, never a count or a time.
    expect(meta()).not.toContain("mensage");
    const choices = within(panel() as HTMLElement).getAllByRole("radio");
    expect(choices.map((c) => c.textContent)).toEqual([
      `Pergunta ${clockAt("pt-BR", q1.createdAt)}respondeu`,
      `Pergunta ${clockAt("pt-BR", q2.createdAt)}trabalhando`,
    ]);
    expect(choices[1]?.getAttribute("aria-checked")).toBe("true");
    await act(async () => fireEvent.click(choices[0] as HTMLElement));
    await settle(3);
    expect(panel()?.textContent).toContain("Subiu 6 pb.");
    expect(panel()?.textContent).not.toContain("E o câmbio?");
    await act(async () => fireEvent.click(choices[1] as HTMLElement));
    await settle(3);
    expect(panel()?.textContent).toContain("E o câmbio?");
    const landed: Element[] = [];
    const scrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function () {
      landed.push(this);
    };
    await act(async () =>
      fireEvent.click(within(panel() as HTMLElement).getByRole("button", { name: "Ver a conversa inteira" })),
    );
    await settle(3);
    Element.prototype.scrollIntoView = scrollIntoView;
    expect(panel()?.textContent).toContain("Subiu 6 pb.");
    expect(landed.at(-1)?.nextElementSibling?.textContent).toContain("E o câmbio?");
    expect(within(panel() as HTMLElement).queryByRole("button", { name: "Ver a conversa inteira" })).toBeNull();
  });

  test("asked, answered, then handed work in its reply: one line under the reply, the dialog offering both", async () => {
    const q1 = consultation({ status: "answered", answer: ANSWER, answeredAt: ago(42), createdAt: ago(44) });
    const q2 = consultation({ id: "q2", kind: "note", question: "Monte o relatório", createdAt: ago(41) });
    const state = withTalk(withAsk([q2, q1], true), q2);
    (state.messages.find((m) => m.id === "msg-asked") as Message).handedWorks = [handedWork("q2")];
    await open(state);
    const lines = [...document.querySelectorAll(".talk-line")] as HTMLElement[];
    // The question's own line above the reply is gone: the hand-off's line under it says the newest.
    expect(lines.map((l) => [words(l), talkState(l)?.words, l.hasAttribute("data-handoff")])).toEqual([
      ["Ada ⇄ Atlas", "trabalhando", true],
    ]);
    await act(async () => fireEvent.click(lines[0]?.querySelector(".talk-line__open") as HTMLElement));
    await settle(3);
    const choices = within(panel() as HTMLElement).getAllByRole("radio");
    expect(choices.map((c) => c.textContent)).toEqual([
      `Pergunta ${clockAt("pt-BR", q1.createdAt)}respondeu`,
      `Tarefa ${clockAt("pt-BR", q2.createdAt)}trabalhando`,
    ]);
    expect(choices[1]?.getAttribute("aria-checked")).toBe("true");
  });

  test("a person's message between the answered question and the hand-off keeps the two lines", async () => {
    const q1 = consultation({
      runId: "r-before",
      status: "answered",
      answer: ANSWER,
      answeredAt: ago(80),
      createdAt: ago(90),
    });
    const q2 = consultation({ id: "q2", kind: "note", question: "Monte o relatório", createdAt: ago(41) });
    const state = withAsk([q2, q1]);
    (state.messages.find((m) => m.id === "msg-asked") as Message).handedWorks = [handedWork("q2")];
    state.messages.push(
      {
        id: "msg-before",
        channelId: ENG_ID,
        threadId: null,
        author: { type: "agent", id: ADA_ID },
        body: "Atlas confirmou a curva.",
        mentionedAgentIds: [],
        agentRunId: "r-before",
        meta: {},
        createdAt: ago(70),
      },
      {
        id: "msg-person",
        channelId: ENG_ID,
        threadId: null,
        author: { type: "person", id: "u-joao" },
        body: "Agora monte o relatório.",
        mentionedAgentIds: [],
        agentRunId: null,
        createdAt: ago(60),
      },
    );
    state.messages.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    await open(state);
    const lines = [...document.querySelectorAll(".talk-line")] as HTMLElement[];
    expect(lines.map((l) => [words(l), l.hasAttribute("data-handoff")])).toEqual([
      ["Ada ⇄ Atlas", false],
      ["Ada ⇄ Atlas", true],
    ]);
  });

  test("a question its helper moved to the background is one line, with the work's state", async () => {
    const c = consultation({});
    const state = withTalk(withAsk([c]), c);
    const ask = state.messages.find((m) => m.id === "msg-asked");
    if (ask) ask.handedWorks = [handedWork("q1")];
    state.messages.push({
      id: "msg-atlas-update",
      channelId: ENG_ID,
      threadId: null,
      author: { type: "agent", id: ATLAS_ID },
      body: "Comecei pela curva de 2 anos.",
      mentionedAgentIds: [],
      agentRunId: "atlas-run",
      meta: {},
      createdAt: ago(5),
    });
    await open(state);
    const lines = [...document.querySelectorAll(".talk-line")] as HTMLElement[];
    expect(lines.map((l) => [words(l), talkState(l)?.words])).toEqual([["Ada ⇄ Atlas", "trabalhando"]]);
  });

  test("the row of several opens them all: named as the row, one choice per agent saying where it stands", async () => {
    const q1 = consultation({ status: "answered", answer: ANSWER, answeredAt: ago(5) });
    const q2 = consultation({ id: "q2", consultedAgentId: "agent-iris", consultedRunId: "iris-run" });
    const state = withTalk(withAsk([q1, q2]), q1);
    const first = state.consultationConversations;
    withTalk(state, q2);
    state.consultationConversations = { ...first, ...state.consultationConversations };
    const atlas = state.agents.find((a) => a.id === ATLAS_ID);
    if (atlas) state.agents.push({ ...atlas, id: "agent-iris", name: "Iris", handle: "iris" });
    await open(state);
    await act(async () => fireEvent.click(rowButton()));
    await settle(3);
    const side = panel() as HTMLElement;
    // The dialog names the asker and the agents asked, and both agents are in it.
    expect(side.querySelector(".consult-title")?.textContent).toBe("AdaAtlas e mais 1");
    const choices = within(side).getAllByRole("radio");
    expect(choices.map((c) => c.textContent)).toEqual(["Atlasrespondeu", "Iristrabalhando"]);
    // It opens on the one still out, as the row's click says.
    expect(choices[1]?.getAttribute("aria-checked")).toBe("true");
    expect(panelLabel()).toBe("Conversa entre Ada e Iris");
    expect(side.textContent).not.toContain("subiu 6 pb");
    await act(async () => fireEvent.click(choices[0] as HTMLElement));
    await settle(3);
    expect(panelLabel()).toBe("Conversa entre Ada e Atlas");
    expect(side.textContent).toContain("subiu 6 pb");
    // Read only as before; its way out still goes to the agent that asked.
    expect(within(side).queryByRole("combobox")).toBeNull();
    expect(within(side).getByRole("button", { name: "Falar com a Ada" })).toBeTruthy();
  });

  test("a long question never reaches the line, nor its tip: the two agents' conversation holds it", async () => {
    const long = `${"Revise o relatório de cobranças recorrentes do último trimestre e diga quais clientes ".repeat(2)}foram cobrados duas vezes`;
    const c = consultation({ question: long });
    await open(withTalk(withAsk([c]), c));
    const r = row() as HTMLElement;
    expect(r.textContent).not.toContain("Revise");
    expect(rowButton().getAttribute("aria-description")).toBeNull();
  });

  test("long names stay whole: the line wraps, never cuts them", async () => {
    const state = withAsk([consultation({}), consultation({ id: "q2", consultedAgentId: "agent-iris" })]);
    const ada = state.agents.find((a) => a.id === ADA_ID);
    const atlas = state.agents.find((a) => a.id === ATLAS_ID);
    if (!ada || !atlas) throw new Error("no agents");
    ada.name = "Assistente de Atendimento ao Cliente";
    atlas.name = "Especialista em Faturamento Recorrente";
    state.agents.push({ ...atlas, id: "agent-iris", name: "Iris", handle: "iris" });
    await open(state);
    expect(words(row())).toBe("Assistente de Atendimento ao Cliente ⇄ Especialista em Faturamento Recorrente e Iris");
  });

  test("waiting on a person, for its computer, on what it handed on: a short word in the same slot, never amber", async () => {
    await open(withAsk([consultation({ waiting: "approval" })]));
    expect(talkState(row())?.words).toBe("esperando aprovação");
    cleanup();
    await open(withAsk([consultation({ waiting: "computer" })]));
    expect(talkState(row())?.words).toBe("esperando o computador");
    // It waits on no one here: never the amber of what waits on the reader (ADR 0095 addendum).
    expect(talkState(row())?.tone).not.toBe("waiting");
    cleanup();
    await open(withAsk([consultation({ waiting: "queued" })]));
    expect(talkState(row())?.words).toBe("na fila");
  });

  test("work handed off, its part done: 'esperando outros agentes', and the dialog opens it as a request", async () => {
    const c = consultation({ kind: "note", waiting: "agents" });
    await open(withTalk(withAsk([c]), c));
    expect(talkState(row())?.words).toBe("esperando outros agentes");
    await act(async () => fireEvent.click(rowButton()));
    await settle(3);
    const side = panel() as HTMLElement;
    // The request is the first message: no line over the conversation says it again.
    expect(side.textContent).not.toContain("fez um pedido");
    expect(side.textContent).toContain("O Atlas passou uma parte adiante e espera o retorno");
  });

  test("some never answered: '1 de 2 responderam' in red", async () => {
    const state = withAsk([
      consultation({ status: "answered", answer: ANSWER, answeredAt: ago(5) }),
      consultation({
        id: "q2",
        kind: "note",
        consultedAgentId: "agent-iris",
        status: "failed",
        answer: "stopped by a person",
        answeredAt: ago(2),
      }),
    ]);
    const atlas = state.agents.find((a) => a.id === ATLAS_ID);
    if (atlas) state.agents.push({ ...atlas, id: "agent-iris", name: "Iris", handle: "iris" });
    await open(state);
    const r = row() as HTMLElement;
    expect(talkState(r)).toEqual({ tone: "failed", words: "1 de 2 responderam" });
  });

  test("a note of news delivered with nothing to answer: done, so no word; never 'não terminou'", async () => {
    await open(
      withAsk([
        consultation({ kind: "note", status: "answered", answer: null, closeReason: "delivered", answeredAt: ago(30) }),
      ]),
    );
    const r = row() as HTMLElement;
    expect(talkState(r)).toBeNull();
    expect(r.textContent).not.toContain("não terminou");
  });

  test("a hand-off whose run failed: 'não terminou' on the row, and the dialog says why and the way out", async () => {
    const c = consultation({
      kind: "note",
      status: "failed",
      answer: "no_ai",
      closeReason: "run_failed",
      failure: { errorCode: "run.no_ai" },
      answeredAt: ago(30),
    });
    await open(withTalk(withAsk([c]), c));
    expect(talkState(row())).toEqual({ tone: "failed", words: "não terminou" });
    await act(async () => fireEvent.click(rowButton()));
    await settle(3);
    const side = panel() as HTMLElement;
    expect(side.textContent).toContain("não conseguiu terminar");
    expect(side.textContent).toContain("Para tentar de novo, fale com Ada.");
  });

  test("a hand-off its colleague ended without replying to: its own word, never 'entregue' or 'não terminou'", async () => {
    const c = consultation({
      kind: "note",
      status: "failed",
      answer: "no reply",
      closeReason: "no_reply",
      answeredAt: ago(30),
    });
    await open(withTalk(withAsk([c]), c));
    const r = row() as HTMLElement;
    expect(talkState(r)).toEqual({ tone: "failed", words: "terminou sem responder" });
    await act(async () => fireEvent.click(rowButton()));
    await settle(3);
    const side = panel() as HTMLElement;
    expect(side.textContent).toContain("O Atlas terminou sem responder");
    expect(side.textContent).not.toContain("não conseguiu terminar");
    expect(side.textContent).not.toContain("recebeu");
  });

  test("an answer kept with the agents: no word on the row, and the dialog says it came", async () => {
    const c = consultation({ status: "answered", answer: null, answeredAt: ago(30) });
    await open(withTalk(withAsk([c]), c));
    expect(talkState(row())).toBeNull();
    await act(async () => fireEvent.click(rowButton()));
    await settle(3);
    expect(panel()?.querySelector(".cn-line")?.textContent).toContain("Atlas respondeu");
  });

  test("answered: no word, no time, no answer in the channel; a click opens the conversation in the dialog", async () => {
    const c = consultation({ status: "answered", answer: ANSWER, answeredAt: ago(5) });
    await open(withTalk(withAsk([c], true), c));
    const r = row() as HTMLElement;
    expect(talkState(r)).toBeNull();
    expect(r.textContent).not.toContain("levou");
    // The answer shows nowhere in the channel: the `consult_reply` notice folds away (no second row, no line).
    expect(document.querySelectorAll(".talk-line")).toHaveLength(1);
    expect(document.querySelector("main")?.textContent).not.toContain("subiu 6 pb");
    expect(document.body.textContent).not.toContain("respondeu à pergunta");
    await act(async () => fireEvent.click(rowButton()));
    await settle(3);
    expect(r.querySelector(".consult-pair__detail")).toBeNull();
    const side = panel() as HTMLElement;
    expect(panelLabel()).toBe("Conversa entre Ada e Atlas");
    expect(side.textContent).toContain(QUESTION);
    expect(side.textContent).toContain("subiu 6 pb");
    expect(rowButton().getAttribute("aria-pressed")).toBe("true");
    // A row of one: no choice between agents, the dialog as it always was.
    expect(within(side).queryByRole("radio")).toBeNull();
    // Read only: no composer there, only the button that talks to who asked.
    expect(within(side).queryByRole("combobox")).toBeNull();
    expect(within(side).getByRole("button", { name: "Falar com a Ada" })).toBeTruthy();
  });

  test("still out: the dialog says Atlas works on it; 'Falar com a Ada' closes it and mentions her", async () => {
    const c = consultation({});
    await open(withTalk(withAsk([c]), c));
    await act(async () => fireEvent.click(rowButton()));
    await settle(3);
    const side = panel() as HTMLElement;
    expect(side.textContent).toContain(QUESTION);
    expect(side.textContent).toContain("Atlas está trabalhando");
    await act(async () => fireEvent.click(within(side).getByRole("button", { name: "Falar com a Ada" })));
    await settle(1);
    expect(panel()).toBeNull();
    const box = screen().getByRole("combobox", { name: "Mensagem para #eng" }) as HTMLTextAreaElement;
    expect(box.value).toContain("@ada");
  });

  test("a long asker's name: 'Falar com …' is the foot's whole name, its words in the label a narrow dialog cuts", async () => {
    const c = consultation({});
    const state = withTalk(withAsk([c]), c);
    const ada = state.agents.find((a) => a.id === ADA_ID);
    if (!ada) throw new Error("no Ada");
    ada.name = "Assistente de Atendimento ao Cliente Sênior";
    await open(state);
    await act(async () => fireEvent.click(rowButton()));
    await settle(3);
    const talk = within(panel() as HTMLElement).getByRole("button", {
      name: "Falar com o Assistente de Atendimento ao Cliente Sênior",
    });
    expect(talk.closest(".ac-dialog__foot")).not.toBeNull();
    expect(talk.querySelector(":scope > .ac-btn__label")?.textContent).toBe(
      "Falar com o Assistente de Atendimento ao Cliente Sênior",
    );
  });

  test("a question card in the dialog answers in place: 'Responder' opens its field there", async () => {
    const c = consultation({ waiting: "input" });
    const asks: Message = {
      id: "msg-atlas-question",
      channelId: ENG_ID,
      threadId: null,
      author: { type: "agent", id: ATLAS_ID },
      body: "Uso a fonte paga?",
      mentionedAgentIds: [],
      agentRunId: "atlas-run",
      meta: {
        question: {
          id: "aq1",
          agentId: ATLAS_ID,
          channelId: ENG_ID,
          threadId: null,
          messageId: "msg-atlas-question",
          runId: "atlas-run",
          text: "Uso a fonte paga para a curva?",
          choices: null,
          status: "open",
          answer: null,
          answeredByUserId: null,
        },
      },
      createdAt: ago(20),
    };
    const { state } = await open(withTalk(withAsk([c]), c, [asks]));
    expect(talkState(row())?.words).toBe("esperando uma resposta");
    await act(async () => fireEvent.click(rowButton()));
    await settle(3);
    const side = panel() as HTMLElement;
    expect(side.textContent).toContain("Uso a fonte paga para a curva?");
    await act(async () => fireEvent.click(within(side).getByRole("button", { name: "Responder" })));
    await settle(1);
    const field = within(side).getByRole("textbox", { name: "Sua resposta" });
    expect(document.activeElement === field).toBe(true);
    await act(async () => fireEvent.change(field, { target: { value: "Pode usar" } }));
    await act(async () => fireEvent.keyDown(field, { key: "Enter" }));
    await settle(4);
    // The answer goes to the question itself, from the dialog (the fake keeps the agents' DM elsewhere).
    expect(state.calls.find((call) => call.method === "questions.answer")?.args).toEqual([
      ORG_ID,
      "aq1",
      { text: "Pode usar" },
    ]);
  });

  test("a card the consulted agent posts here says whom it helps, and opens the conversation", async () => {
    const c = consultation({ waiting: "input" });
    const state = withTalk(withAsk([c]), c);
    state.messages.push({
      id: "msg-atlas-asks",
      channelId: ENG_ID,
      threadId: null,
      author: { type: "agent", id: ATLAS_ID },
      body: "Posso usar a fonte paga para a curva?",
      mentionedAgentIds: [],
      agentRunId: "atlas-run",
      // A card for the person (words alone would fold into the pair row).
      meta: {
        question: {
          id: "aq2",
          agentId: ATLAS_ID,
          channelId: ENG_ID,
          threadId: null,
          messageId: "msg-atlas-asks",
          runId: "atlas-run",
          text: "Posso usar a fonte paga para a curva?",
          choices: null,
          status: "open",
          answer: null,
          answeredByUserId: null,
        },
      },
      createdAt: ago(20),
    });
    await open(state);
    const card = screen()
      .getAllByRole("article")
      .find((a) => a.textContent?.includes("fonte paga")) as HTMLElement;
    expect(card.textContent).toContain("ajudando a Ada");
    await act(async () => fireEvent.click(within(card).getByRole("button", { name: "Ver conversa" })));
    await settle(3);
    expect(panelLabel()).toBe("Conversa entre Ada e Atlas");
    // Over the conversation, in the kit's modal dialog, as a long message opens whole.
    expect(panel()?.getAttribute("role")).toBe("dialog");
    expect(document.querySelector("aside.thread-panel")).toBeNull();
  });

  test("the consulted agent's words passed on by the agent that asked: no quote, the talk line before the reply opens them", async () => {
    const c = consultation({ status: "answered", answer: ANSWER, answeredAt: ago(15) });
    const state = withTalk(withAsk([c]), c);
    const said = (id: string, from: string, body: string, runId: string, at: string): Message => ({
      id,
      channelId: ENG_ID,
      threadId: null,
      author: { type: "agent", id: from },
      body,
      mentionedAgentIds: [],
      agentRunId: runId,
      meta: {},
      createdAt: at,
    });
    state.messages.push(
      said("msg-atlas-said", ATLAS_ID, "Ada, a curva de 2 anos subiu 6 pb desde ontem.", "atlas-run", ago(20)),
      said(
        "msg-ada-relays",
        ADA_ID,
        "A curva de 2 anos subiu 6 pb desde ontem, segundo o Atlas.",
        "ada-run-2",
        ago(10),
      ),
    );
    await open(state);
    const articles = screen().getAllByRole("article");
    // Atlas's words take no row of their own, and Ada's message quotes none of them.
    expect(articles.filter((a) => a.textContent?.includes("Ada, a curva"))).toEqual([]);
    const ada = articles.find((a) => a.textContent?.includes("segundo o Atlas")) as HTMLElement;
    expect(ada.querySelector(".msg-quote")).toBeNull();
  });

  test("the consulted agent's words no message of the asker passes on: no row, the question's own line opens them", async () => {
    const c = consultation({ status: "answered", answer: ANSWER, answeredAt: ago(15) });
    const state = withTalk(withAsk([c]), c);
    state.messages.push({
      id: "msg-atlas-said",
      channelId: ENG_ID,
      threadId: null,
      author: { type: "agent", id: ATLAS_ID },
      body: "Ada, a curva de 2 anos subiu 6 pb desde ontem.",
      mentionedAgentIds: [],
      agentRunId: "atlas-run",
      meta: {},
      createdAt: ago(5),
    });
    await open(state);
    // Agents' talk takes no message row of its own here: the slim row opens their conversation.
    expect(
      screen()
        .getAllByRole("article")
        .filter((a) => a.textContent?.includes("Ada, a curva")),
    ).toEqual([]);
    expect(document.querySelectorAll(".talk-line")).toHaveLength(1);
    const stand = asked().previousElementSibling as HTMLElement;
    expect(words(stand)).toBe("Ada ⇄ Atlas");
    expect(stand.textContent).not.toContain("subiu 6 pb");
    await act(async () => fireEvent.click(stand.querySelector("button") as HTMLElement));
    await settle(3);
    expect(panelLabel()).toBe("Conversa entre Ada e Atlas");
  });

  test("the answer far below its question: its one row moves where it arrived, opening the conversation", async () => {
    const c = consultation({ status: "answered", answer: ANSWER, answeredAt: ago(5) });
    await open(talkAfter(withTalk(withAsk([c], true), c), 3));
    const rows = [...document.querySelectorAll(".talk-line")] as HTMLElement[];
    expect(rows).toHaveLength(1);
    const far = rows.find((r) => r.getAttribute("data-message-id") === "msg-notice") as HTMLElement;
    expect(words(far)).toBe("Ada ⇄ Atlas");
    expect(far.textContent).not.toContain("subiu 6 pb");
    expect(document.body.textContent).not.toContain("respondeu à pergunta");
    await act(async () => fireEvent.click(far.querySelector("button") as HTMLElement));
    await settle(3);
    // The two agents' conversation over the channel: the question and the whole answer.
    expect(panel()?.textContent).toContain(QUESTION);
    expect(panel()?.textContent).toContain("subiu 6 pb");
  });

  test("an agent @named outside the conversation got it by direct message: the talk line on the reach line, no 'Entregue ao', not twice", async () => {
    const relayed = `[@ada mentioned you in #engenharia, where you aren't a member, so it reaches you here]\n\n${QUESTION}`;
    const c = consultation({ kind: "note", question: relayed });
    const state = withTalk(withAsk([c]), c);
    const ask = state.messages.find((m) => m.id === "msg-asked");
    if (ask)
      ask.meta = { reach: [{ agentId: ATLAS_ID, handle: "atlas", reason: "not_in_channel", consultationId: "q1" }] };
    await open(state);
    expect(document.body.textContent).not.toContain("Entregue ao");
    // The reply's own row leaves it to the reach line: one row for the hand-off.
    expect(document.querySelectorAll(".talk-line")).toHaveLength(1);
    const reach = screen().getByRole("group", { name: "Quem a mensagem não chamou direto" });
    const r = reach.querySelector(".talk-line") as HTMLElement;
    expect(words(r)).toBe("Ada ⇄ Atlas");
    expect(talkState(r)?.words).toBe("trabalhando");
    await act(async () => fireEvent.click(r.querySelector("button") as HTMLElement));
    await settle(3);
    expect(panelLabel()).toBe("Conversa entre Ada e Atlas");
    expect(panel()?.textContent).not.toContain("mentioned you");
  });

  test("the row offers Adicionar ao canal for a teammate, as a text action; never for the right hand, which joins no channel", async () => {
    const reachOf = (agentId: string, handle: string) => {
      const c = consultation({ kind: "note", consultedAgentId: agentId });
      const state = withRightHand(withTalk(withAsk([c]), c));
      const ask = state.messages.find((m) => m.id === "msg-asked");
      if (ask) ask.meta = { reach: [{ agentId, handle, reason: "not_in_channel", consultationId: "q1" }] };
      return state;
    };
    await open(reachOf(ATLAS_ID, "atlas"));
    const reach = () => screen().getByRole("group", { name: "Quem a mensagem não chamou direto" });
    expect(within(reach()).getByRole("button", { name: "Adicionar ao canal" }).className).toContain(
      "ac-eventpill__action",
    );
    cleanup();
    await open(reachOf(LODI_ID, "lodi"));
    expect(reach().querySelector(".talk-line")).toBeTruthy();
    expect(within(reach()).queryByRole("button", { name: "Adicionar ao canal" })).toBeNull();
  });

  test("a hand-off older than the conversation's list goes back is still the talk line, never 'Entregue ao'", async () => {
    const c = consultation({ kind: "note", status: "answered", answer: ANSWER, answeredAt: ago(5) });
    // The list holds only the latest questions: this one is loaded on its own.
    const state = withTalk(withAsk([]), c);
    const ask = state.messages.find((m) => m.id === "msg-asked");
    if (ask)
      ask.meta = { reach: [{ agentId: ATLAS_ID, handle: "atlas", reason: "not_in_channel", consultationId: "q1" }] };
    await open(state);
    await settle(3);
    expect(document.body.textContent).not.toContain("Entregue ao");
    const reach = screen().getByRole("group", { name: "Quem a mensagem não chamou direto" });
    const r = reach.querySelector(".talk-line") as HTMLElement;
    expect(words(r)).toBe("Ada ⇄ Atlas");
    expect(document.querySelectorAll(".talk-line")).toHaveLength(1);
  });

  test("without questions the reply has no row before it; the notice draws its own, with no answer in it", async () => {
    await open(withAsk([], true));
    expect(asked().previousElementSibling?.classList.contains("talk-line")).toBe(false);
    const r = row() as HTMLElement;
    expect(r.getAttribute("data-message-id")).toBe("msg-notice");
    expect(r.textContent).not.toContain("subiu 6 pb");
  });

  test("the reply that asked isn't loaded here: the notice is a talk line that opens the dialog, never in place", async () => {
    const c = consultation({ status: "answered", answer: ANSWER, answeredAt: ago(5) });
    const state = withTalk(withAsk([c], true), c);
    // The asking reply is further up, not paged in: only the notice is here.
    state.messages = state.messages.filter((m) => m.id !== "msg-asked");
    await open(state);
    expect(document.querySelectorAll(".talk-line")).toHaveLength(1);
    expect(document.querySelector("main")?.textContent).not.toContain("subiu 6 pb");
    await act(async () => fireEvent.click(rowButton()));
    await settle(3);
    expect(row()?.querySelector(".consult-pair__detail")).toBeNull();
    expect(panelLabel()).toBe("Conversa entre Ada e Atlas");
    expect(panel()?.textContent).toContain("subiu 6 pb");
    expect(rowButton().getAttribute("aria-pressed")).toBe("true");
  });

  test("an event reloads the list: the answer coming in takes the word off the same line", async () => {
    const { socket, state } = await open(withAsk([consultation({})]));
    expect(talkState(row())?.words).toBe("perguntando");
    state.consultations = {
      [ENG_ID]: [consultation({ status: "answered", answer: ANSWER, answeredAt: ago(1) })],
    };
    await act(async () =>
      socket.push({
        type: "event",
        channelId: ENG_ID,
        event: {
          type: "agent.consulted",
          channelId: ENG_ID,
          threadId: null,
          runId: RUN,
          agentId: ADA_ID,
          consultedAgentId: ATLAS_ID,
          status: "answered",
        },
      }),
    );
    await settle(5);
    const r = row() as HTMLElement;
    expect(talkState(r)).toBeNull();
    expect(words(r)).toBe("Ada ⇄ Atlas");
    expect(r.textContent).not.toContain("subiu 6 pb");
  });
});

describe("the working line while the row shows the questions", () => {
  for (const listed of [false, true]) {
    test(`a new run leaves old rows alone ${listed ? "with" : "without"} a previous question`, async () => {
      // Each message reads its handed works when it draws. Only the working line has news here.
      const draws = spyOn(ConsultGroup, "useHandedWorks");
      try {
        const { socket } = await open(withAsk(listed ? [consultation({})] : []));
        expect(draws).toHaveBeenCalledWith("msg-asked");
        draws.mockClear();
        const run = { runId: "r-next", agentId: ADA_ID };
        await push(socket, { type: "agent.thinking", ...run });
        await settle();
        expect(bar()).toBe("Ada pensando…");
        await push(socket, { type: "agent.idle", ...run });
        await settle();
        expect(bar()).toBe("");
        expect(draws).not.toHaveBeenCalledWith("msg-asked");
      } finally {
        draws.mockRestore();
      }
    });
  }

  test("the reply that asked is close: its row says it, the line doesn't; the asker's own work stays", async () => {
    const { socket } = await open(withAsk([consultation({})]));
    await push(socket, asking);
    await settle(2);
    expect(talkState(row())?.words).toBe("perguntando");
    expect(bar()).toBe("");
    expect(typingBar().getAttribute("data-active")).toBe("false");
    // Ada at work again (another turn): her own line, not the question.
    await push(socket, { type: "agent.thinking", runId: "r-next", agentId: ADA_ID });
    await settle(2);
    expect(bar()).toBe("Ada pensando…");
  });

  test("the asker back at work: no row shows its questions until its reply comes, so the line says them", async () => {
    const { socket } = await open(withAsk([consultation({})]));
    await push(socket, { type: "agent.thinking", runId: RUN, agentId: ADA_ID });
    await push(socket, asking);
    await settle(2);
    expect(row()).toBeNull();
    expect(bar()).toBe("Ada está perguntando para Atlas…");
  });

  test("the reply that asked is farther up: the line still says it (the only sign at the bottom)", async () => {
    const { socket } = await open(talkAfter(withAsk([consultation({})]), 3));
    await push(socket, asking);
    await settle(2);
    expect(bar()).toBe("Ada está perguntando para Atlas…");
    expect(typingBar().querySelector(".ac-typing__clock")).not.toBeNull();
  });
});

describe("the bar above the composer speaks for a hand-off (ADR 0095 addendum)", () => {
  test("work handed off from here: the other agent at work with the hand-off's time, Ver opens their talk", async () => {
    const c = consultation({ kind: "note" });
    const { socket } = await open(withTalk(withAsk([c]), c));
    await push(socket, { ...asking, kind: "note" });
    await settle(2);
    expect(bar()).toBe("Atlas ajudando a Ada…");
    expect(typingBar().getAttribute("data-consult")).toBe("work");
    // Its time is the lists' clock, never a question's "0:41".
    expect(typingBar().querySelector(".ac-typing__clock")).toBeNull();
    expect(typingBar().querySelector(".ac-typing__elapsed")?.textContent).toMatch(/ s$/);
    // No stop: stopping another agent's work is in their talk, Agora and the task manager.
    expect(typingBar().querySelector("[aria-label^='Parar']")).toBeNull();
    await act(async () => fireEvent.click(within(typingBar()).getByRole("button", { name: "Ver" })));
    await settle(3);
    expect(panel()).not.toBeNull();
  });

  test("its talk line under the reply that handed it on screen: the line opens the talk (Stop inside), and the bar leaves it out", async () => {
    const c = consultation({ kind: "note" });
    const state = withTalk(withAsk([c]), c);
    const reply = state.messages.find((m) => m.id === "msg-asked") as Message;
    reply.handedWorks = [handedWork(c.id)];
    const rect = HTMLElement.prototype.getBoundingClientRect;
    // Everything laid out inside the conversation's view.
    HTMLElement.prototype.getBoundingClientRect = () =>
      ({ top: 0, bottom: 400, left: 0, right: 800, width: 800, height: 400, x: 0, y: 0 }) as DOMRect;
    try {
      const { socket } = await open(state);
      await push(socket, { ...asking, kind: "note" });
      await settle(2);
      const line = document.querySelector(".talk-line[data-handoff]") as HTMLElement;
      expect(words(line)).toBe("Ada ⇄ Atlas");
      expect(talkState(line)?.words).toBe("trabalhando");
      expect(within(line).getAllByRole("button")).toHaveLength(1);
      expect(bar()).toBe("");
      await act(async () => fireEvent.click(line.querySelector(".talk-line__open") as HTMLElement));
      await settle(3);
      expect(panel()).not.toBeNull();
    } finally {
      HTMLElement.prototype.getBoundingClientRect = rect;
    }
  });

  test("its line under the reply scrolled away: the bar still says the hand-off", async () => {
    const c = consultation({ kind: "note" });
    const state = withAsk([c]);
    (state.messages.find((m) => m.id === "msg-asked") as Message).handedWorks = [handedWork(c.id)];
    const { socket } = await open(state);
    await push(socket, { ...asking, kind: "note" });
    await settle(2);
    expect(document.querySelector(".talk-line[data-handoff]")).not.toBeNull();
    expect(bar()).toBe("Atlas ajudando a Ada…");
  });

  test("waiting on someone else's approval: quiet, with the wait's own clock", async () => {
    const c = consultation({ kind: "note", waiting: "approval", waitingSince: ago(180) });
    const { socket } = await open(withAsk([c]));
    await push(socket, { ...asking, kind: "note" });
    await settle(2);
    expect(bar()).toBe("O Atlas espera uma aprovação…");
    expect(typingBar().getAttribute("data-consult")).toBe("wait");
    expect(typingBar().querySelector(".ac-typing__elapsed")?.textContent).toBe("3 min");
  });

  test("done: the other agent finished and the one who handed it writes", async () => {
    const c = consultation({ kind: "note" });
    const { socket } = await open(withAsk([c]));
    await push(socket, { ...asking, kind: "note" });
    await push(socket, {
      type: "agent.consulted",
      runId: RUN,
      agentId: ADA_ID,
      consultedAgentId: ATLAS_ID,
      status: "answered",
      kind: "note",
    });
    await settle(2);
    expect(bar()).toBe("Atlas terminou. Ada está escrevendo…");
  });
});

describe("whose card waits on you (ADR 0095 addendum)", () => {
  test("a hand-off's own run's card, never another run's of the same agent", () => {
    const other: PendingAsk = { id: "a-other", kind: "approval", agentId: ATLAS_ID, runId: "atlas-2", what: "Deploy" };
    const mine: PendingAsk = { id: "a-mine", kind: "question", agentId: ATLAS_ID, runId: "atlas-run", what: "Qual?" };
    expect(askOf([other, mine], ATLAS_ID, "atlas-run")).toMatchObject({ ask: { id: "a-mine" }, on: "answer" });
    // Atlas asks you from another run while the hand-off works: the hand-off is at work, never amber.
    expect(askOf([other], ATLAS_ID, "atlas-run")).toBeNull();
    // Before the list names the hand-off's run, the agent's card stands for it.
    expect(askOf([other], ATLAS_ID)?.ask.id).toBe("a-other");
  });
});
