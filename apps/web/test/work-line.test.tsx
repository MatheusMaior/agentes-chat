import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { Message, WorkView } from "@agenteschat/client";
import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { ADA_ID, createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

const QUESTION = "Envio o lembrete agora ou espero a confirmação de amanhã?";
const work = (over: Partial<WorkView> = {}): WorkView => ({
  id: "w1",
  agentId: ADA_ID,
  channelId: ENG_ID,
  title: "Migrar os lembretes",
  status: "live",
  state: "waiting_input",
  how: "agent",
  anchorMessageId: "anchor",
  threadId: "anchor",
  homeThreadId: null,
  runId: "r1",
  requestedByUserId: "u-walter",
  startedAt: new Date().toISOString(),
  finishedAt: null,
  nextUpdateAt: null,
  lastUpdate: { text: "Revisei a lista.", at: new Date().toISOString(), seq: 1 },
  question: { text: QUESTION, messageId: "ask" },
  plan: [],
  issue: { id: "i5", number: 5 },
  resultMessageId: null,
  queuePosition: null,
  pausedUntil: null,
  canceledByUserId: null,
  errorCode: null,
  ...over,
});

const message = (id: string, threadId: string | null, body: string, over: Partial<Message> = {}): Message =>
  ({
    id,
    channelId: ENG_ID,
    threadId,
    author: { type: "agent", id: ADA_ID },
    body,
    mentionedAgentIds: [],
    agentRunId: null,
    createdAt: new Date().toISOString(),
    ...over,
  }) as Message;

let rendered: Awaited<ReturnType<typeof renderApp>>;

/** A channel with the work's anchor and a reply in its thread, so the thread's own line shows too. */
async function open(view: WorkView) {
  const state = seedState();
  state.messages = state.messages.filter((m) => m.channelId !== ENG_ID);
  state.messages.push(message("anchor", null, "Vou cuidar disso.", { longWork: view }));
  state.messages.push(message("ask", "anchor", QUESTION));
  const api = createFakeApi(state);
  await (api.threads as never as { openByReply: (org: string, root: string, at: string) => Promise<void> }).openByReply(
    ORG_ID,
    "anchor",
    new Date().toISOString(),
  );
  rendered = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(8);
  return document.querySelector(".work-card") as HTMLElement;
}

test("a finished job keeps its status, duration and result link together, without repeating the speaker", async () => {
  const line = await open(
    work({
      status: "done",
      state: null,
      startedAt: new Date(60_000).toISOString(),
      finishedAt: new Date(120_000).toISOString(),
      resultMessageId: "report",
      issue: null,
    }),
  );
  expect(line.querySelector(".ac-avatar, img, .work-card__badge")).toBeNull();
  expect(line.querySelector(".work-card__state")?.textContent).toContain("Pronto · 1\u00a0min");
  expect(within(line).getByRole("button", { name: "Ver resultado" })).toBeTruthy();
  expect(within(line).queryByRole("button", { name: /^Parar/ })).toBeNull();
});

describe("Esperando sua resposta, in the chat", () => {
  test("the card says what it asks, in place of the last update, and Abrir thread opens the panel beside the chat", async () => {
    const line = await open(work());
    expect(line.querySelector(".work-card__title")?.textContent).toBe("Em segundo plano");
    expect(line.querySelector(".work-card__label")?.textContent).toBe("Esperando sua resposta");
    const asked = line.querySelector(".work-card__question") as HTMLElement;
    expect(asked.textContent).toBe(QUESTION);
    expect(asked.getAttribute("title")).toBe(QUESTION);
    expect(line.querySelector(".work-card__update")).toBeNull();
    await act(async () => fireEvent.click(within(line).getByRole("button", { name: "Abrir thread" })));
    await settle(6);
    const panel = document.querySelector(".thread-panel") as HTMLElement;
    expect(panel.textContent).toContain(QUESTION);
    // Still the conversation's page: the panel opens beside it, never the task's.
    expect(rendered.router.state.location.pathname).toBe(`/org/${ORG_ID}/c/${ENG_ID}`);
  });

  test("on the task's page, Abrir thread lands on the question", async () => {
    const api = createFakeApi(seedState());
    const get = api.issues.get;
    api.issues.get = async (...args) => ({ ...(await get(...args)), backgroundWork: work() });
    rendered = await renderApp(`/org/${ORG_ID}/issues/131`, { api });
    await settle(8);
    const line = document.querySelector(".ac-workline") as HTMLElement;
    expect(line.querySelector(".ac-workline__question")?.textContent).toBe(QUESTION);
    await act(async () => fireEvent.click(within(line).getByRole("button", { name: "Abrir thread" })));
    await settle(2);
    expect(rendered.router.state.location.pathname).toBe(`/org/${ORG_ID}/threads/anchor`);
    expect(rendered.router.state.location.search).toMatchObject({ m: "ask" });
  });

  test("waiting on an approval it opens the thread too; once working, the thread's own line is the one way in", async () => {
    const approval = await open(work({ state: "waiting_approval", question: null }));
    expect(within(approval).getByRole("button", { name: "Abrir thread" })).toBeTruthy();
    cleanup();
    const busy = await open(work({ state: "working", question: null }));
    expect(within(busy).queryByRole("button", { name: "Abrir thread" })).toBeNull();
    expect(busy.querySelector(".work-card__label")?.textContent).toBe("Trabalhando");
    expect(busy.querySelector(".work-card__question")).toBeNull();
    expect(busy.querySelector(".work-card__update")?.textContent).toBe("Revisei a lista.");
    // The stop square says what it stops.
    expect(within(busy).getByRole("button", { name: "Parar: Migrar os lembretes" })).toBeTruthy();
  });
});

describe("when it says more", () => {
  test("a promised update is no line of its own: its cadence is nothing a person needs at a glance", async () => {
    const at = new Date(Date.now() + 9 * 60_000 + 20_000).toISOString();
    const busy = await open(work({ state: "working", question: null, nextUpdateAt: at }));
    expect(busy.textContent).not.toContain("Próximo update");
    expect(busy.querySelector(".work-card__state")?.textContent).not.toContain("update");
  });
});

describe("the last update, once", () => {
  const UPDATE = "Montei um script para varrer todas as páginas.";
  test("in the work's thread its update is the message under the anchor: the line doesn't repeat it", async () => {
    const state = seedState();
    state.messages = state.messages.filter((m) => m.channelId !== ENG_ID);
    const view = work({
      state: "working",
      question: null,
      lastUpdate: { text: UPDATE, at: new Date().toISOString(), seq: 1 },
    });
    state.messages.push(message("anchor", null, "Vou cuidar disso.", { longWork: view }));
    state.messages.push(message("u1", "anchor", UPDATE, { meta: { workUpdate: { id: "w1", seq: 1 } } }));
    rendered = await renderApp(`/org/${ORG_ID}/threads/anchor`, { api: createFakeApi(state) });
    // Its link opens it beside its channel: the thread is the panel.
    const panel = await waitFor(() => screen().getByRole("complementary", { name: "Thread" }));
    await settle(4);
    const line = panel.querySelector(".work-card") as HTMLElement;
    expect(line.querySelector(".work-card__title")?.textContent).toBe("Em segundo plano");
    expect(line.querySelector(".work-card__update")).toBeNull();
    const shown = Array.from(panel.querySelectorAll(".ac-msg")).filter((m) => m.textContent?.includes(UPDATE));
    expect(shown).toHaveLength(1);
  });
});

test("an anchor in a thread its updates no longer go to keeps the last update on its line", async () => {
  const UPDATE = "Montei um script para varrer todas as páginas.";
  const state = seedState();
  state.messages = state.messages.filter((m) => m.channelId !== ENG_ID);
  // Moved out of that thread (`move_here`): its updates land at the top of the channel now.
  const view = work({
    state: "working",
    question: null,
    threadId: null,
    lastUpdate: { text: UPDATE, at: new Date().toISOString(), seq: 1 },
  });
  state.messages.push(message("root", null, "QA do site"));
  state.messages.push(message("anchor", "root", "Vou cuidar disso.", { longWork: view }));
  rendered = await renderApp(`/org/${ORG_ID}/threads/root`, { api: createFakeApi(state) });
  // Its link opens it beside its channel: the thread is the panel.
  const panel = await waitFor(() => screen().getByRole("complementary", { name: "Thread" }));
  await settle(4);
  const line = panel.querySelector(".work-card") as HTMLElement;
  expect(line.querySelector(".work-card__update")?.textContent).toBe(UPDATE);
});
