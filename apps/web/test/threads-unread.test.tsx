import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { Message } from "@agenteschat/client";
import { act, cleanup, fireEvent } from "@testing-library/react";
import { ADA_ID, createFakeApi, ENG_ID, NOW, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/** Threads: each row says its unread replies, and "Marcar tudo como lido" reads them all. */

afterEach(() => {
  cleanup();
  localStorage.clear();
});

test("with only a task's conversation unread, Marcar tudo como lido is there and clears the Tasks mark", async () => {
  const state = seedState();
  state.unreadTasks = [{ issueId: "i-1", unread: 2, mentions: 1 }];
  await renderApp(`/org/${ORG_ID}/threads`, { api: createFakeApi(state) });
  await settle(8);
  const tasks = () => document.querySelector(`a[href="/org/${ORG_ID}/issues"][data-mark]`);
  expect(tasks()).not.toBeNull();
  await act(async () => {
    fireEvent.click(screen().getByRole("button", { name: "Marcar tudo como lido" }));
  });
  await settle(8);
  expect(tasks()).toBeNull();
  expect(screen().queryByRole("button", { name: "Marcar tudo como lido" })).toBeNull();
});

test("a row with unread replies carries the pill and its count; Marcar tudo como lido clears them", async () => {
  const state = seedState();
  state.messages.push({
    id: "t-1",
    channelId: ENG_ID,
    threadId: "m-1",
    author: { type: "agent", id: ADA_ID },
    body: "pronto",
    mentionedAgentIds: [],
    agentRunId: null,
    createdAt: new Date(NOW.getTime() - 30 * 60_000).toISOString(),
    meta: {},
  } as Message);
  const api = createFakeApi(state);
  await state.openThread?.(ORG_ID, "m-1", new Date(NOW.getTime() - 31 * 60_000).toISOString());
  state.unreadThreads = 1;
  let unread = 120;
  const list = api.threads.list.bind(api.threads);
  api.threads.list = async (...args: Parameters<typeof list>) => {
    const r = await list(...args);
    return { ...r, threads: r.threads.map((t) => (t.id === "m-1" ? { ...t, unread } : t)) };
  };
  await renderApp(`/org/${ORG_ID}/threads`, { api });
  await settle(8);
  const row = () => screen().getByRole("main").querySelector<HTMLElement>(".thread-row[data-unread]");
  expect(row()?.querySelector(".sidebar__unread--quiet")?.textContent).toBe("99+");

  unread = 0;
  const button = screen().getByRole("button", { name: "Marcar tudo como lido" });
  await act(async () => {
    fireEvent.click(button);
  });
  await settle(8);
  expect(state.calls.some((c) => c.method === "reads.markAllThreadsRead")).toBe(true);
  expect(row()).toBeNull();
  expect(screen().queryByRole("button", { name: "Marcar tudo como lido" })).toBeNull();
});
