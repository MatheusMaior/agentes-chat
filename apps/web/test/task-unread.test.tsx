import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { type Message, THREAD_READ_REFRESH_MS } from "@agenteschat/client";
import { ISSUES_VIEW_DEFAULT } from "@agenteschat/client/lib/issues-view";
import { applyStyles, styleOf } from "@agenteschat/ui/testing";
import { act, cleanup, fireEvent } from "@testing-library/react";
import { appCss } from "./app-css";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

/** Task #131 with a conversation where João mentioned me; the server counts it unread until I read the thread. */
async function mentioned(state = seedState()) {
  const api = createFakeApi(state);
  const issue = await api.issues.get(ORG_ID, 131);
  const at = await api.issues.conversation(ORG_ID, issue.id);
  state.messages.push({
    id: "k1",
    channelId: at.channelId,
    threadId: at.rootId,
    author: { type: "person", id: "u-joao" },
    body: "@walter consegue aprovar o texto hoje?",
    mentionedAgentIds: [],
    agentRunId: null,
    createdAt: new Date().toISOString(),
  } as Message);
  state.unreadTasks = [{ issueId: issue.id, number: 131, title: issue.title, unread: 1, mentions: 1 }];
  const marked: string[] = [];
  const reads = api.reads;
  if (reads)
    reads.markThreadRead = async (_orgId, threadId) => {
      marked.push(threadId);
      state.unreadTasks = [];
    };
  return { api, state, issue, at, marked };
}

/** Tarefas' tile in the tool column (ADR 0260): a count, red for mentions of me, ink for tasks with something unread. */
const tasksRow = () => document.querySelector<HTMLElement>(".sidebar__tile[href$='/issues']") as HTMLElement;
/** The task's card says a mention; the sidebar's red count says what is for me. */
const mentionsIn = (el: Element | null) =>
  el?.querySelector('[aria-label="1 menção a você"], [aria-label="1 para você"]')?.textContent ?? null;

describe("mentions of me in a task's conversation (ADR 0145)", () => {
  test("Tarefas' tile carries the red count, the task's card and its row in the list too", async () => {
    const state = seedState();
    const { api } = await mentioned(state);
    await renderApp(`/org/${ORG_ID}/issues`, { api });
    await settle(8);
    expect(tasksRow().dataset.mark).toBe("you");
    expect(tasksRow().querySelector(".sidebar__tile-count.ac-count")?.textContent).toBe("1");
    expect(tasksRow().getAttribute("aria-label")).toBe("Tarefas, 1 para você");
    // Beside the conversation's count, among the card's facts.
    expect(mentionsIn(document.querySelector('[data-card="131"] .issue-card__facts'))).toBe("1");
    expect(mentionsIn(document.querySelector('[data-card="132"]'))).toBeNull();
    cleanup();

    state.issuesView = { ...structuredClone(ISSUES_VIEW_DEFAULT), layout: "list" };
    await renderApp(`/org/${ORG_ID}/issues`, { api });
    await settle(8);
    expect(mentionsIn(document.querySelector('.issue-list__row[data-card="131"] .issue-card__facts'))).toBe("1");
  });

  test("a plain reply I haven't read in a task's conversation puts an ink count on Tarefas, not the red one", async () => {
    const state = seedState();
    const { api } = await mentioned(state);
    const [first] = state.unreadTasks ?? [];
    state.unreadTasks = first ? [{ ...first, mentions: 0 }] : [];
    await renderApp(`/org/${ORG_ID}/issues`, { api });
    await settle(8);
    expect(tasksRow().dataset.mark).toBe("unread");
    expect(tasksRow().querySelector(".sidebar__tile-count--quiet")?.textContent).toBe("1");
    expect(tasksRow().getAttribute("aria-label")).toBe("Tarefas, 1 não lido");
    cleanup();

    state.unreadTasks = [];
    await renderApp(`/org/${ORG_ID}/issues`, { api });
    await settle(8);
    expect(tasksRow().dataset.mark).toBeUndefined();
    expect(tasksRow().querySelector(".sidebar__tile-count")).toBeNull();
    expect(screen().queryByRole("button", { name: "Marcar tudo como lido" })).toBeNull();
  });

  test("Marcar tudo como lido on Tarefas clears the sidebar badge and hides itself", async () => {
    const state = seedState();
    const { api } = await mentioned(state);
    const [first] = state.unreadTasks ?? [];
    state.unreadTasks = first ? [{ ...first, mentions: 0 }] : [];
    await renderApp(`/org/${ORG_ID}/issues`, { api });
    await settle(8);
    expect(tasksRow().querySelector(".sidebar__tile-count--quiet")?.textContent).toBe("1");

    const button = screen().getByRole("button", { name: "Marcar tudo como lido" });
    await act(async () => fireEvent.click(button));
    await settle(8);
    expect(state.calls.some((c) => c.method === "reads.markAllTasksRead")).toBe(true);
    expect(tasksRow().querySelector(".sidebar__tile-count")).toBeNull();
    expect(screen().queryByRole("button", { name: "Marcar tudo como lido" })).toBeNull();
  });

  test("Conversa on the task's page lights up with it; read there, every mark goes", async () => {
    const { api, at, marked } = await mentioned();
    await renderApp(`/org/${ORG_ID}/issues/131`, { api });
    await settle(8);
    const toggle = document.querySelector<HTMLElement>(".task-talk__toggle") as HTMLElement;
    expect(toggle.dataset.unread).toBe("true");
    expect(mentionsIn(toggle)).toBe("1");

    await act(async () => fireEvent.click(toggle));
    await settle(10);
    // The conversation is the side panel threads use, over a scrim, not a card inside the page.
    const pane = document.querySelector(".issue-page__talk");
    expect(pane?.classList.contains("thread-panel")).toBe(true);
    expect(pane?.previousElementSibling?.classList.contains("thread-panel__scrim")).toBe(true);
    expect(marked).toContain(at.rootId);
    await act(() => Bun.sleep(THREAD_READ_REFRESH_MS));
    await settle(6);
    expect(mentionsIn(tasksRow())).toBeNull();
    expect(document.querySelector(".task-talk__toggle")?.hasAttribute("data-unread")).toBe(false);
  });
});

test("an unread reply visibly changes Conversa from what it is once read", async () => {
  const { api } = await mentioned();
  await renderApp(`/org/${ORG_ID}/issues/131`, { api });
  await settle(8);
  const toggle = document.querySelector(".task-talk__toggle") as HTMLElement;
  const undo = applyStyles(await appCss("pages/issues.css"));
  try {
    const look = () => ({ color: styleOf(toggle, "color"), weight: Number(styleOf(toggle, "font-weight")) });
    const unread = look();
    toggle.removeAttribute("data-unread");
    const read = look();
    expect(unread.color).not.toBe(read.color);
    expect(unread.weight).toBeGreaterThan(read.weight);
  } finally {
    undo();
  }
});

describe("an unread task the board doesn't show (ADR 0145)", () => {
  const notice = () => document.querySelector<HTMLElement>(".issues-unread");
  const named = () => [...(notice()?.querySelectorAll("button") ?? [])].map((b) => b.textContent);
  /** #131 canceled, so the board leaves it out, with João's reply still unread there. */
  async function hidden() {
    const it = await mentioned();
    await it.api.issues.update(ORG_ID, it.issue.id, { status: "canceled" });
    return it;
  }

  test("is named over the board, opens on its conversation, and reading it there clears the count", async () => {
    const { api, state, at, issue, marked } = await hidden();
    const view = structuredClone(state.issuesView);
    await renderApp(`/org/${ORG_ID}/issues`, { api });
    await settle(8);
    expect(document.querySelector('[data-card="131"]')).toBeNull();
    expect(tasksRow().dataset.mark).toBe("you");
    expect(notice()?.textContent).toContain("1 tarefa com mensagens não lidas não aparece aqui.");
    expect(named()).toEqual([`#131 ${issue.title}`]);

    await act(async () => fireEvent.click(notice()?.querySelector("button") as HTMLElement));
    await settle(10);
    expect(document.querySelector("[role=dialog]")?.textContent).toContain("consegue aprovar o texto hoje?");
    expect(marked).toContain(at.rootId);
    await act(() => Bun.sleep(THREAD_READ_REFRESH_MS));
    await settle(6);
    expect(notice()).toBeNull();
    expect(tasksRow().dataset.mark).toBeUndefined();
    expect(state.issuesView).toEqual(view);
  });

  test("three are named at once and the sentence counts them all", async () => {
    const { api, state } = await hidden();
    state.unreadTasks = [1, 2, 3, 4].map((n) => ({
      issueId: `gone-${n}`,
      number: 900 + n,
      title: `Tarefa ${n}`,
      unread: 1,
      mentions: 0,
    }));
    await renderApp(`/org/${ORG_ID}/issues`, { api });
    await settle(8);
    expect(notice()?.textContent).toContain("4 tarefas com mensagens não lidas não aparecem aqui.");
    expect(named()).toEqual(["#901 Tarefa 1", "#902 Tarefa 2", "#903 Tarefa 3"]);
  });

  test("nothing is said while the board shows it, nor while a search hides it on purpose", async () => {
    const shown = await mentioned();
    await renderApp(`/org/${ORG_ID}/issues`, { api: shown.api });
    await settle(8);
    expect(document.querySelector('[data-card="131"]')).not.toBeNull();
    expect(notice()).toBeNull();
    cleanup();

    const { api } = await hidden();
    await renderApp(`/org/${ORG_ID}/issues`, { api });
    await settle(8);
    expect(notice()).not.toBeNull();
    const search = screen().getByRole("searchbox", { name: "Buscar tarefas" });
    await act(async () => fireEvent.change(search, { target: { value: "#132" } }));
    await settle(4);
    expect(notice()).toBeNull();
  });

  test("a link to a task past the ones the board loads still opens it", async () => {
    const { api, issue } = await mentioned();
    const { list } = api.issues;
    api.issues.list = async (...args) => (await list(...args)).filter((i) => i.number !== 131);
    await renderApp(`/org/${ORG_ID}/issues?open=131`, { api });
    await settle(10);
    expect(document.querySelector("[role=dialog]")?.textContent).toContain(issue.title);
  });

  test("the line of the conversation in a task's details says what is unread there", async () => {
    const { api, state } = await mentioned();
    const { list } = api.issues;
    const talked = {
      count: 1,
      lastAt: new Date().toISOString(),
      participants: [{ type: "person" as const, id: "u-joao" }],
    };
    api.issues.list = async (...args) =>
      (await list(...args)).map((i) => (i.conversation ? { ...i, conversation: { ...i.conversation, ...talked } } : i));
    await renderApp(`/org/${ORG_ID}/issues?open=131`, { api });
    await settle(10);
    const line = () => document.querySelector<HTMLElement>(".task-talk__summary");
    expect(line()?.dataset.unread).toBe("true");
    expect(line()?.querySelector("b")?.textContent).toBe("1 mensagem não lida");
    expect(mentionsIn(line())).toBe("1");
    cleanup();

    state.unreadTasks = [];
    await renderApp(`/org/${ORG_ID}/issues?open=131`, { api });
    await settle(10);
    expect(line()?.hasAttribute("data-unread")).toBe(false);
    expect(line()?.querySelector("b")?.textContent).toBe("1 mensagem");
  });
});
