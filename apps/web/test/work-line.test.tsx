import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { ApiError, keys, type Message, type WorkView } from "@agenteschat/client";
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
  state.messages.push(message("ask", view.threadId, QUESTION));
  const api = createFakeApi(state);
  if (view.threadId)
    await (
      api.threads as never as { openByReply: (org: string, root: string, at: string) => Promise<void> }
    ).openByReply(ORG_ID, "anchor", new Date().toISOString());
  rendered = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(8);
  return document.querySelector(".task-line") as HTMLElement;
}

/** The card's menu, only there while who asked may choose where the job posts. */
const moveMenu = (card: HTMLElement) => within(card).queryByRole("button", { name: "Mais opções" });

/** Opens the card's menu and picks where its updates go. */
async function postIn(card: HTMLElement, name: string) {
  // Radix menus open from the keyboard in a test.
  const more = moveMenu(card) as HTMLElement;
  more.focus();
  await act(async () => {
    fireEvent.keyDown(more, { key: "Enter" });
    fireEvent.keyUp(more, { key: "Enter" });
  });
  await act(async () => fireEvent.click(screen().getByRole("menuitem", { name })));
}
const IN_THREAD = "Postar o andamento em uma thread";
const IN_CHAT = "Postar o andamento no chat";

test("the failure reason and recovery belong to the published report, never a placeholder in the work card", async () => {
  const line = await open(
    work({
      status: "failed",
      threadId: null,
      state: null,
      resultMessageId: "ask",
      errorCode: "run.provider_down",
      question: null,
    }),
  );
  expect(line.querySelector(".task-line__state")?.textContent).toBe("Não terminou");
  expect(line.textContent).toContain("Ver o que aconteceu");
  expect(line.textContent).not.toContain("{{");
});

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
  expect(line.querySelector(".ac-avatar, img")).toBeNull();
  expect(line.querySelector(".task-line__state")?.textContent).toBe("Pronto");
  expect(line.querySelector(".task-line__time")?.textContent).toBe("Terminou em 1 min");
  expect(within(line).getByRole("button", { name: "Ver resultado" })).toBeTruthy();
  expect(within(line).queryByRole("button", { name: /^Parar/ })).toBeNull();
  expect(moveMenu(line)).toBeNull();
});

describe("moving a live job from its progress card", () => {
  test("the asker moves the question with the job, then returns the same card to the channel", async () => {
    const line = await open(work({ threadId: null }));
    expect(document.querySelector(".thread-panel")).toBeNull();
    await postIn(line, IN_THREAD);
    await settle(8);
    const panel = document.querySelector(".thread-panel") as HTMLElement;
    expect(panel?.textContent).toContain(QUESTION);
    expect(line.querySelector(".task-line__question")).toBeNull();
    expect(within(line).getByRole("button", { name: "Abrir conversa" })).toBeDefined();
    expect(document.querySelectorAll('[data-message-id="ask"]').length).toBe(1);
    await postIn(panel.querySelector(".task-line") as HTMLElement, IN_CHAT);
    await settle(8);
    expect(document.querySelector(".thread-panel")).toBeNull();
    expect(document.querySelectorAll('[data-message-id="ask"]').length).toBe(1);
    expect(document.querySelector(".thread-line")).toBeNull();
    expect(moveMenu(line)).toBeTruthy();
  });

  test("reusing the card's existing discussion brings the pending question to the same history", async () => {
    const line = await open(work({ threadId: null }));
    const { api, queryClient } = rendered.services;
    await act(async () => {
      await api.chat.post(ORG_ID, ENG_ID, { threadId: "anchor", body: "O envio é amanhã.", openThread: true });
      await queryClient.invalidateQueries({ queryKey: keys.channelThreads(ORG_ID, ENG_ID, "all") });
    });
    await settle(4);
    await postIn(line, IN_THREAD);
    await settle(8);
    const panel = document.querySelector(".thread-panel") as HTMLElement;
    expect(panel?.textContent).toContain("O envio é amanhã.");
    expect(panel?.textContent).toContain(QUESTION);
    expect(document.querySelectorAll('[data-message-id="ask"]')).toHaveLength(1);
    await postIn(panel.querySelector(".task-line") as HTMLElement, IN_CHAT);
    await settle(8);
    expect(document.querySelectorAll(".thread-line")).toHaveLength(1);
    expect(moveMenu(line)).toBeTruthy();
  });

  test("when a live update removes the clicked row before the response, the thread still opens once", async () => {
    const line = await open(work({ threadId: null }));
    const { api, queryClient } = rendered.services;
    const request = api.agents.setWorkThread;
    const sent = Promise.withResolvers<void>();
    const response = Promise.withResolvers<void>();
    api.agents.setWorkThread = async (...args) => {
      const result = await request(...args);
      sent.resolve();
      await response.promise;
      return result;
    };
    await postIn(line, IN_THREAD);
    await act(async () => sent.promise);
    await act(async () => {
      queryClient.setQueryData(keys.messages(ORG_ID, ENG_ID), []);
    });
    await settle(4);
    expect(line.isConnected).toBe(false);
    await act(async () => response.resolve());
    await waitFor(() => expect(document.querySelector(".thread-panel")?.textContent).toContain(QUESTION));
    expect(document.querySelectorAll(".thread-panel")).toHaveLength(1);
    expect(document.querySelectorAll('[data-message-id="ask"]')).toHaveLength(1);
  });

  test("a stale button shows the conflict and leaves the decision in its original conversation", async () => {
    const line = await open(work({ threadId: null }));
    rendered.services.api.agents.setWorkThread = async () => {
      throw new ApiError(409, "work.cannot_move", "The destination was archived");
    };
    await postIn(line, IN_THREAD);
    await waitFor(() => expect(document.body.textContent).toContain("Não foi possível mover esta tarefa agora."));
    expect(document.querySelector(".thread-panel")).toBeNull();
    expect(document.querySelectorAll('[data-message-id="ask"]')).toHaveLength(1);
    expect(moveMenu(line)?.hasAttribute("disabled")).toBe(false);
  });

  test("another channel member can find a question but cannot move the job", async () => {
    const line = await open(work({ threadId: null, requestedByUserId: "other" }));
    expect(moveMenu(line)).toBeNull();
    expect(within(line).getByRole("button", { name: "Ver pergunta" })).toBeDefined();
  });
});

describe("Esperando sua resposta, in the chat", () => {
  test("a main timeline jumps to its single question, without repeating it or opening a panel", async () => {
    const line = await open(work({ threadId: null }));
    expect(line.querySelector(".task-line__t")?.textContent).toBe("#5 Migrar os lembretes");
    expect(line.querySelector(".task-line__question")).toBeNull();
    expect(within(line).queryByRole("button", { name: "Abrir conversa" })).toBeNull();
    await act(async () => fireEvent.click(within(line).getByRole("button", { name: "Ver pergunta" })));
    await settle(4);
    expect(document.querySelector(".thread-panel")).toBeNull();
    expect(rendered.router.state.location.pathname).toBe(`/org/${ORG_ID}/c/${ENG_ID}`);
    expect(document.querySelector('[data-message-id="ask"]')?.textContent).toContain(QUESTION);
  });

  test("a pending approval in the timeline opens its request in place", async () => {
    const line = await open(
      work({
        state: "waiting_approval",
        threadId: null,
        question: null,
        approval: { askedOf: ["u-walter"], messageId: "ask" },
      }),
    );
    const lit = () => document.querySelector("[data-message-focus]")?.getAttribute("data-message-id");
    expect(lit()).toBeUndefined();
    await act(async () => fireEvent.click(within(line).getByRole("button", { name: "Ver pedido" })));
    await settle(4);
    expect(lit()).toBe("ask");
    expect(document.querySelector(".thread-panel")).toBeNull();
    expect(within(line).queryByRole("button", { name: "Abrir conversa" })).toBeNull();
  });

  test("the task opens a flat question in the conversation, focused on the card", async () => {
    const api = createFakeApi(seedState());
    const get = api.issues.get;
    api.issues.get = async (...args) => ({ ...(await get(...args)), backgroundWork: work({ threadId: null }) });
    rendered = await renderApp(`/org/${ORG_ID}/issues/131`, { api });
    await settle(8);
    const line = document.querySelector(".ac-workline") as HTMLElement;
    await act(async () => fireEvent.click(within(line).getByRole("button", { name: "Ver pergunta" })));
    await settle(2);
    expect(rendered.router.state.location.pathname).toBe(`/org/${ORG_ID}/c/${ENG_ID}`);
    expect(rendered.router.state.location.search).toMatchObject({ m: "ask" });
  });

  test("the line holds what it asks, in place of the last update, and Abrir conversa opens the panel beside the chat", async () => {
    const line = await open(work());
    expect(line.querySelector(".task-line__t")?.textContent).toBe("#5 Migrar os lembretes");
    expect(line.querySelector(".task-line__state")?.textContent).toContain("Esperando sua resposta");
    const asked = line.querySelector(".task-line__question") as HTMLElement;
    expect(asked.textContent).toBe(QUESTION);
    expect(moveMenu(line)).toBeNull();
    expect(line.querySelector(".task-line__update")).toBeNull();
    await act(async () => fireEvent.click(within(line).getByRole("button", { name: "Abrir conversa" })));
    await settle(6);
    const panel = document.querySelector(".thread-panel") as HTMLElement;
    expect(panel.textContent).toContain(QUESTION);
    // Still the conversation's page: the panel opens beside it, never the task's.
    expect(rendered.router.state.location.pathname).toBe(`/org/${ORG_ID}/c/${ENG_ID}`);
  });

  test("on the task's page, Abrir conversa lands on the question", async () => {
    const api = createFakeApi(seedState());
    const get = api.issues.get;
    api.issues.get = async (...args) => ({ ...(await get(...args)), backgroundWork: work() });
    rendered = await renderApp(`/org/${ORG_ID}/issues/131`, { api });
    await settle(8);
    const line = document.querySelector(".ac-workline") as HTMLElement;
    expect(line.querySelector(".ac-workline__question")?.textContent).toBe(QUESTION);
    await act(async () => fireEvent.click(within(line).getByRole("button", { name: "Abrir conversa" })));
    await settle(2);
    expect(rendered.router.state.location.pathname).toBe(`/org/${ORG_ID}/threads/anchor`);
    expect(rendered.router.state.location.search).toMatchObject({ m: "ask" });
  });

  test("waiting on an approval it opens the thread too; once working, the thread's own line is the one way in", async () => {
    const approval = await open(work({ state: "waiting_approval", question: null }));
    expect(within(approval).getByRole("button", { name: "Abrir conversa" })).toBeTruthy();
    cleanup();
    const busy = await open(work({ state: "working", question: null }));
    expect(within(busy).queryByRole("button", { name: "Abrir conversa" })).toBeNull();
    expect(busy.querySelector(".task-line__state")?.textContent).toContain("Trabalhando");
    expect(busy.querySelector(".task-line__question")).toBeNull();
    expect(busy.querySelector(".task-line__said")?.textContent).toBe("Revisei a lista.");
    // The stop square says what it stops.
    expect(within(busy).getByRole("button", { name: "Parar: Migrar os lembretes" })).toBeTruthy();
  });
});

test("a closed line leaves its task unread, also at news of the work; open, it reads it, and the way in is the task", async () => {
  const state = seedState();
  state.messages = state.messages.filter((m) => m.channelId !== ENG_ID);
  const longWork = work({ issue: { id: "i131", number: 131 } });
  state.messages.push(message("anchor", null, "Vou cuidar disso.", { longWork }), message("ask", "anchor", QUESTION));
  const api = createFakeApi(state);
  const conversation = {
    channelId: ENG_ID,
    rootId: "anchor",
    count: 1,
    lastAt: null,
    participants: [],
    working: false,
  };
  const get = api.issues.get;
  let reads = 0;
  api.issues.get = async (...args) => {
    reads++;
    return { ...(await get(...args)), conversation };
  };
  const { services } = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(8);
  const news = async () => {
    await act(async () => services.queryClient.invalidateQueries({ queryKey: keys.issue(ORG_ID, 131) }));
    await settle(4);
  };
  const line = document.querySelector(".task-line") as HTMLElement;
  await news();
  expect(reads).toBe(0);
  await act(async () => fireEvent.click(line.querySelector(".task-line__head") as HTMLElement));
  await settle(4);
  expect(reads).toBe(1);
  await news();
  expect(reads).toBe(2);
  await act(async () => fireEvent.click(within(line).getByRole("button", { name: "Abrir conversa" })));
  await waitFor(() => expect(screen().getByRole("dialog").textContent).toContain("#131"));
  expect(document.querySelector(".thread-panel")).toBeNull();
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
    const line = panel.querySelector(".task-line") as HTMLElement;
    expect(line.querySelector(".task-line__t")?.textContent).toBe("#5 Migrar os lembretes");
    expect(line.querySelector(".task-line__update")).toBeNull();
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
  const line = panel.querySelector(".task-line") as HTMLElement;
  expect(line.querySelector(".task-line__update")?.textContent).toBe(UPDATE);
});

describe("what it does now, live", () => {
  test("at work its card says the step it is on, in place, and opens its last steps; no row in the chat", async () => {
    const line = await open(work({ state: "working", question: null }));
    const ev = (event: Record<string, unknown>) =>
      act(async () =>
        rendered.sockets
          .last()
          .push({ type: "event", channelId: ENG_ID, event: { channelId: ENG_ID, threadId: "anchor", ...event } }),
      );
    const ids = { runId: "r1", agentId: ADA_ID };
    // Moved to the background: its row goes, what it was doing stays for its card.
    await ev({ type: "agent.tool", ...ids, tool: "web_search", toolUseId: "a" });
    await ev({ type: "agent.idle", ...ids, background: true });
    await ev({ type: "agent.tool", ...ids, tool: null, toolUseId: "a" });
    await ev({
      type: "agent.tool",
      ...ids,
      tool: "browser_open",
      toolUseId: "b",
      said: "Vou abrir a planilha de maio",
    });
    await settle(2);
    expect(document.querySelector('[data-run-id="r1"]')).toBeNull();
    const now = within(line).getByRole("button", { name: /Vou abrir a planilha de maio/ });
    expect(now.getAttribute("aria-expanded")).toBe("false");
    expect(line.textContent).not.toContain("Revisei a lista.");
    fireEvent.click(now);
    expect(now.getAttribute("aria-expanded")).toBe("true");
    expect(line.querySelector(".task-line__steps")?.textContent).toBe("Pesquisou na web");
  });
});

test("a request started in a thread keeps its own title even when another job runs there", async () => {
  const state = seedState();
  state.messages = state.messages.filter((m) => m.channelId !== ENG_ID);
  state.messages.push(message("root", null, "Revisar a campanha"));
  for (const [id, title] of [
    ["job1", "A duração do anúncio"],
    ["job2", "As cores da campanha"],
  ] as const) {
    const longWork = work({
      id,
      anchorMessageId: id,
      threadId: "root",
      homeThreadId: "root",
      title,
      state: "working",
      question: null,
    });
    state.messages.push(message(id, "root", "Vou cuidar disso.", { longWork }));
  }
  rendered = await renderApp(`/org/${ORG_ID}/threads/root`, { api: createFakeApi(state) });
  const panel = await waitFor(() => screen().getByRole("complementary", { name: "Thread" }));
  await settle(4);
  expect([...panel.querySelectorAll(".task-line__t")].map((el) => el.textContent).sort()).toEqual([
    "#5 A duração do anúncio",
    "#5 As cores da campanha",
  ]);
});

describe("a job at work whose card is further up", () => {
  const atWork = (over: Partial<WorkView> = {}) =>
    work({
      state: "working",
      threadId: null,
      question: null,
      startedAt: new Date(Date.now() - 180_000).toISOString(),
      ...over,
    });

  test("the conversation's last row says it works, and its Ver leads to the card", async () => {
    await open(atWork());
    const tail = document.querySelector(".working-tail") as HTMLElement;
    expect(tail?.textContent).toContain("Ada");
    expect(tail.textContent).toContain("trabalhando…");
    await act(async () => fireEvent.click(within(tail).getByRole("button", { name: "Ver" })));
    expect(document.querySelector("[data-message-focus]")?.getAttribute("data-message-id")).toBe("anchor");
  });

  test.each([
    ["it waits on an answer", { state: "waiting_input" }],
    ["it is over", { status: "done", state: null, finishedAt: new Date().toISOString() }],
    ["it went on in its thread", { threadId: "anchor", homeThreadId: "anchor" }],
  ] as [string, Partial<WorkView>][])("no row when %s", async (_why, over) => {
    await open(atWork(over));
    expect(document.querySelector(".task-line")).toBeTruthy();
    expect(document.querySelector(".working-tail")).toBeNull();
  });
});
