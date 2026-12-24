import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { Message, RunConsultation, WorkView } from "@agenteschat/client";
import { act, cleanup, fireEvent } from "@testing-library/react";
import { ADA_ID, ATLAS_ID, createFakeApi, ENG_ID, ORG_ID, seedDm, seedState } from "./fake-api";
import { renderApp, settle, talkState, talkWords } from "./render";

afterEach(() => cleanup());

const QUESTION = "Relatório de vendas de outubro: total por região e o que mudou desde setembro.";
const ago = (s: number) => new Date(Date.now() - s * 1000).toISOString();

/** Atlas's request to Ada for me, as its row lands in my DM with Ada (`hand_off`), open or settled. */
function withHandOff(status: "open" | "answered" | "failed", question = QUESTION) {
  const state = seedState();
  const channelId = seedDm(
    state,
    { type: "agent", id: ADA_ID },
    { ago: 30, body: "Bom dia. Hoje cuido das métricas." },
  );
  const refs: Record<string, string> = {
    consultationId: "c-handed",
    askerAgentId: ATLAS_ID,
    agentId: ADA_ID,
    askedIn: ENG_ID,
    kind: "note",
    status,
    question,
    createdAt: ago(240),
    ...(status === "open" ? {} : { answeredAt: ago(60) }),
  };
  const row: Message = {
    id: "m-handed",
    channelId,
    threadId: null,
    author: { type: "agent", id: ADA_ID },
    body: "atlas: x",
    mentionedAgentIds: [],
    agentRunId: null,
    meta: { notice: { kind: "hand_off", text: `"${question}"`, from: "@atlas", refs } },
    createdAt: ago(240),
  };
  state.messages.push(row);
  const consultation: RunConsultation = {
    id: "c-handed",
    kind: "note",
    runId: "r-atlas",
    agentId: ATLAS_ID,
    consultedAgentId: ADA_ID,
    consultedRunId: "r-ada",
    status: status === "open" ? "open" : status,
    waiting: null,
    question,
    answer: status === "answered" ? "Pronto. Está no Drive em Vendas/Outubro." : null,
    createdAt: ago(240),
    answeredAt: status === "open" ? null : ago(60),
    expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
  };
  state.consultationConversations = {
    "c-handed": {
      consultation,
      messages: [
        {
          id: "dm-note",
          channelId: "dm-atlas-ada",
          threadId: null,
          author: { type: "agent", id: ATLAS_ID },
          body: question,
          mentionedAgentIds: [],
          agentRunId: "r-atlas",
          meta: {},
          createdAt: ago(240),
        },
      ],
    },
  };
  return state;
}

const open = async (state: ReturnType<typeof seedState>) => {
  const api = createFakeApi(state);
  const r = await renderApp(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, { api });
  await settle(5);
  await act(async () => r.sockets.last().open());
  await settle(3);
  return r;
};
const row = () => document.querySelector(".talk-line") as HTMLElement | null;
const words = () => talkWords(row());

describe("another agent's request in my DM with the agent it went to", () => {
  test("one quiet line: 'Atlas ⇄ Ada', no subject, place, 'por você' or time; a click opens the exchange", async () => {
    await open(withHandOff("answered"));
    expect(words()).toBe("Atlas ⇄ Ada");
    expect(row()?.textContent).not.toContain("por você");
    expect(row()?.textContent).not.toContain("#eng");
    expect(row()?.textContent).not.toContain("Relatório de vendas de outubro");
    expect(row()?.textContent).not.toContain("levou");
    await act(async () => fireEvent.click(row()?.querySelector(".talk-line__open") as HTMLElement));
    await settle(3);
    const dialog = document.querySelector(".ac-dialog.consult-dialog");
    expect(dialog?.textContent).toContain("Atlas");
    expect(dialog?.textContent).toContain("Só leitura.");
    (globalThis as { geometrySnapshot?: () => void }).geometrySnapshot?.();
  });

  test("an exchange that is no longer there says so, and why, in place of the messages", async () => {
    const state = withHandOff("answered");
    state.consultationConversations = {};
    await open(state);
    await act(async () => fireEvent.click(row()?.querySelector(".talk-line__open") as HTMLElement));
    await settle(3);
    const gone = document.querySelector(".consult-dialog .ac-empty");
    expect(gone?.textContent).toContain("Essa conversa não está mais aqui.");
    expect(gone?.textContent).toContain("Foi apagada, ou você não vê mais onde ela foi pedida.");
    (globalThis as { geometrySnapshot?: () => void }).geometrySnapshot?.();
  });

  test("while it is out, the line says nothing about its state (its working line does)", async () => {
    await open(withHandOff("open"));
    expect(words()).toBe("Atlas ⇄ Ada");
    expect(talkState(row())).toBeNull();
  });

  test("one that couldn't finish says so, in red", async () => {
    await open(withHandOff("failed"));
    expect(talkState(row())).toEqual({ tone: "failed", words: "não terminou" });
  });

  test("a long request never reaches the line: the exchange holds it", async () => {
    const long = `${"Consolidar as vendas de todas as regiões ".repeat(4)}fim`;
    await open(withHandOff("answered", long));
    expect(row()?.textContent).not.toContain("Consolidar");
    (globalThis as { geometrySnapshot?: () => void }).geometrySnapshot?.();
  });

  test("several requests in a row, from Atlas and Iris: one line, 'Atlas e Iris ⇄ Ada'", async () => {
    const state = withHandOff("answered");
    const atlas = state.agents.find((a) => a.id === ATLAS_ID);
    if (atlas) state.agents.push({ ...atlas, id: "agent-iris", name: "Iris", handle: "iris" });
    const first = state.messages.find((m) => m.id === "m-handed") as Message;
    const notice = (first.meta as { notice: { refs: Record<string, string> } }).notice;
    state.messages.push({
      ...first,
      id: "m-handed-2",
      createdAt: ago(230),
      meta: {
        notice: {
          ...notice,
          from: "@iris",
          refs: { ...notice.refs, consultationId: "c-handed-2", askerAgentId: "agent-iris" },
        },
      },
    });
    await open(state);
    expect(document.querySelectorAll(".talk-line")).toHaveLength(1);
    expect(words()).toBe("Atlas e Iris ⇄ Ada");
  });

  test("beside a handed line in the same DM: each hand-off drawn once, neither hiding the other", async () => {
    const state = withHandOff("answered");
    const channelId = `dm-${ADA_ID}`;
    // Later I asked Ada here and she handed it on to Atlas: that work reports here, under her reply.
    const handed: WorkView = {
      id: "w-on",
      agentId: ATLAS_ID,
      channelId,
      title: "Gráfico por região",
      status: "live",
      state: "working",
      how: "handed",
      anchorMessageId: "note-on",
      threadId: null,
      homeThreadId: null,
      runId: "r-atlas-on",
      requestedByUserId: "u-walter",
      startedAt: ago(30),
      finishedAt: null,
      nextUpdateAt: ago(-480),
      lastUpdate: null,
      question: null,
      plan: [],
      issue: null,
      resultMessageId: null,
      queuePosition: null,
      pausedUntil: null,
      canceledByUserId: null,
      errorCode: null,
      handedBy: { agentId: ADA_ID, consultationId: "c-on" },
      askerRunId: "r-ada-here",
      planStep: null,
      result: null,
    };
    state.messages.push({
      id: "m-ada-here",
      channelId,
      threadId: null,
      author: { type: "agent", id: ADA_ID },
      body: "Passei o gráfico para o Atlas.",
      mentionedAgentIds: [],
      agentRunId: "r-ada-here",
      meta: {},
      handedWorks: [handed],
      createdAt: ago(40),
    } as Message);
    await open(state);
    // The request to Ada, then the work Ada handed Atlas under her reply: two talk lines, each drawn once.
    const lines = [...document.querySelectorAll(".talk-line")].map(talkWords);
    expect(lines).toEqual(["Atlas ⇄ Ada", "Ada ⇄ Atlas"]);
  });
});

describe("another agent's @mention in a channel that woke the agent of my DM", () => {
  test("the same quiet line, 'Atlas ⇄ Ada'; a click opens the mention in its thread", async () => {
    const state = seedState();
    const channelId = seedDm(state, { type: "agent", id: ADA_ID }, { ago: 30, body: "Bom dia." });
    state.messages.push({
      id: "m-mention-trace",
      channelId,
      threadId: null,
      author: { type: "agent", id: ADA_ID },
      body: "atlas: x",
      mentionedAgentIds: [],
      agentRunId: null,
      meta: {
        notice: {
          kind: "hand_off",
          text: '"@ada monta a planilha da feira?"',
          from: "@atlas",
          refs: {
            mention: "m-mention",
            mentionIn: ENG_ID,
            mentionThread: "m-root",
            askerAgentId: ATLAS_ID,
            agentId: ADA_ID,
            askedIn: ENG_ID,
            status: "answered",
            question: "@ada monta a planilha da feira?",
            createdAt: ago(120),
            answeredAt: ago(120),
          },
        },
      },
      createdAt: ago(120),
    });
    const r = await open(state);
    expect(words()).toBe("Atlas ⇄ Ada");
    expect(talkState(row())).toBeNull();
    expect(row()?.textContent).not.toContain("planilha");
    await act(async () => fireEvent.click(row()?.querySelector(".talk-line__open") as HTMLElement));
    await settle(3);
    expect(r.router.state.location.pathname).toBe(`/org/${ORG_ID}/threads/m-root`);
    expect(r.router.state.location.search).toMatchObject({ m: "m-mention" });
    expect(document.querySelector(".ac-dialog.consult-dialog")).toBeNull();
  });
});
