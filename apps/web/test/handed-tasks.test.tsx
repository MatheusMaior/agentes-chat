import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { AgentAction, Message, WorkView } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, createFakeApi, LODI_ID, ORG_ID, seedDm, seedState, withRightHand } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const DM = `dm-${LODI_ID}`;
const ROOT = "00000000-0000-4000-8000-0000000000f1";
const TASK = "00000000-0000-4000-8000-0000000000f2";

test("Lodi's reply carries the task it handed on as a line, closed until pressed, that leads to the task's conversation (ADR 0137 §14)", async () => {
  const state = withRightHand(seedState());
  seedDm(state, { type: "agent", id: LODI_ID });
  const api = createFakeApi(state);
  const { id, number } = await api.issues.create(ORG_ID, { title: "Campanha de Natal" });
  const created: AgentAction = {
    id: "act-1",
    kind: "issue.created",
    agentId: LODI_ID,
    messageId: "m-handed",
    requestedByUserId: "u-walter",
    target: { type: "issue", id, number, title: "Campanha de Natal" },
    params: { number, title: "Campanha de Natal", audience: "people" },
    createdAt: new Date().toISOString(),
    undoableUntil: new Date(Date.now() + 300_000).toISOString(),
    undoneAt: null,
    undoneByUserId: null,
    redoneAt: null,
  };
  const reply: Message = {
    id: "m-handed",
    channelId: DM,
    threadId: null,
    author: { type: "agent", id: LODI_ID },
    body: "Passei para a @ada, te aviso quando terminar.",
    mentionedAgentIds: [],
    agentRunId: "r-handed",
    meta: {
      tasks: [{ issueId: id, number, title: "Campanha de Natal", agentId: ADA_ID, channelId: "c-task", rootId: ROOT }],
    },
    actions: [created],
    createdAt: new Date(Date.now() - 60_000).toISOString(),
  };
  state.messages.push(reply);
  const r = await renderApp(`/org/${ORG_ID}/dm/agent/${LODI_ID}`, { api });
  await settle(8);
  await act(async () => r.sockets.last().open());
  await settle(3);

  const line = document.querySelector(".task-lines .task-line") as HTMLElement;
  const head = within(line).getByRole("button", { expanded: false });
  expect(head.textContent).toBe(`#${number} Campanha de NatalAdaA fazer`);
  // The task is its line: no "created the task" receipt under it.
  expect(document.querySelector(".ag-rc")).toBeNull();
  await act(async () => fireEvent.click(head));
  await act(async () => fireEvent.click(within(line).getByRole("button", { name: "Abrir conversa" })));
  await settle(6);
  // The task opens over the chat, which stays where it was.
  expect(screen().getByRole("dialog").textContent).toContain("Campanha de Natal");
  expect(r.router.state.location.pathname).toBe(`/org/${ORG_ID}/dm/agent/${LODI_ID}`);
});

describe("a task handed on whose hand-off line is here is that line, never one of its own too (ADR 0121, addendum of 2026-11-15)", () => {
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  const task = {
    issueId: TASK,
    number: 131,
    title: "Campanha de Natal",
    agentId: ADA_ID,
    channelId: "c-task",
    rootId: ROOT,
  };
  /** Ada at work on task #131, handed over by Lodi's run. */
  const handed = (over: Partial<WorkView> = {}): WorkView => ({
    id: "w-131",
    agentId: ADA_ID,
    channelId: DM,
    title: "Campanha de Natal",
    status: "live",
    state: "working",
    how: "handed",
    anchorMessageId: "note-131",
    threadId: null,
    homeThreadId: null,
    runId: "run-ada",
    requestedByUserId: "u-walter",
    startedAt: ago(2),
    finishedAt: null,
    nextUpdateAt: ago(-8),
    lastUpdate: null,
    question: null,
    plan: [],
    issue: { id: TASK, number: 131 },
    resultMessageId: null,
    queuePosition: null,
    pausedUntil: null,
    canceledByUserId: null,
    errorCode: null,
    handedBy: { agentId: LODI_ID, consultationId: "c-131" },
    askerRunId: "r-handed",
    planStep: null,
    result: null,
    ...over,
  });
  const reply = (id: string, body: string, minutes: number, over: Partial<Message> = {}): Message => ({
    id,
    channelId: DM,
    threadId: null,
    author: { type: "agent", id: LODI_ID },
    body,
    mentionedAgentIds: [],
    agentRunId: "r-handed",
    createdAt: ago(minutes),
    ...over,
  });
  const lines = () => [...document.querySelectorAll(".task-line__head")].map((line) => line.textContent);

  async function dm(messages: Message[]) {
    const state = withRightHand(seedState());
    seedDm(state, { type: "agent", id: LODI_ID });
    state.messages.push(...messages);
    await renderApp(`/org/${ORG_ID}/dm/agent/${LODI_ID}`, { api: createFakeApi(state) });
    await settle(8);
  }

  test("the reply that handed it draws the line alone", async () => {
    await dm([reply("m-handed", "Passei para a @ada.", 1, { meta: { tasks: [task] }, handedWorks: [handed()] })]);
    expect(document.querySelectorAll(".talk-line")).toHaveLength(1);
    expect(lines()).toEqual([]);
  });

  test("its task on an earlier message of the same run, the line under the last: still the line alone", async () => {
    await dm([
      reply("m-handed", "Passei para a @ada.", 2, { meta: { tasks: [task] } }),
      reply("m-last", "Te aviso quando ela terminar.", 1, { handedWorks: [handed()] }),
    ]);
    expect(document.querySelectorAll(".talk-line")).toHaveLength(1);
    expect(lines()).toEqual([]);
  });

  test("a line that follows another task leaves this one its own", async () => {
    const other = handed({ id: "w-132", issue: { id: "00000000-0000-4000-8000-0000000000f3", number: 132 } });
    await dm([reply("m-handed", "Passei para a @ada.", 1, { meta: { tasks: [task] }, handedWorks: [other] })]);
    expect(document.querySelectorAll(".talk-line")).toHaveLength(1);
    expect(lines()).toEqual([expect.stringContaining("#131 Campanha de Natal")]);
  });
});
