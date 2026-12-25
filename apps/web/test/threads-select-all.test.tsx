import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, ENG_ID, GENERAL_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

test("Threads: one picked, Selecionar todas picks every listed thread, and Fechar closes them all", async () => {
  const api = createFakeApi(seedState());
  const base = { channelId: ENG_ID, firstMessageId: "m1", lastMessageId: "m1" };
  const titles = ["Deploy da sexta", "Relatório de vendas", "Bug no login"];
  for (const title of titles) await api.threads.create(ORG_ID, { ...base, title });
  await renderApp(`/org/${ORG_ID}/threads`, { api });
  await settle(6);

  await act(async () => fireEvent.click(screen().getByRole("checkbox", { name: "Selecionar Deploy da sexta" })));
  const bar = screen().getByRole("toolbar", { name: "Threads selecionadas" });
  expect(within(bar).getByText("1 selecionada")).toBeTruthy();
  const all = within(bar).getByRole("checkbox", { name: /Selecionar todas as 3/ });
  expect(all.getAttribute("aria-checked")).toBe("mixed");
  await act(async () => fireEvent.click(all));
  expect(within(bar).getByText("3 selecionadas")).toBeTruthy();
  // All picked: the box is checked.
  expect(all.getAttribute("aria-checked")).toBe("true");

  await act(async () => fireEvent.click(within(bar).getByRole("button", { name: /^Fechar/ })));
  await settle(4);
  const listed = (await api.threads.list(ORG_ID, { tab: "all" })).threads.filter((x) => titles.includes(x.title ?? ""));
  expect(listed.map((x) => x.state)).toEqual(["closed", "closed", "closed"]);
});

test("Threads: while picking, a place's box picks its threads at once, and a row's box shows when the row has the keyboard", async () => {
  const api = createFakeApi(seedState());
  const at = (channelId: string) => ({ channelId, firstMessageId: "m1", lastMessageId: "m1" });
  await api.threads.create(ORG_ID, { ...at(ENG_ID), title: "Deploy da sexta" });
  await api.threads.create(ORG_ID, { ...at(ENG_ID), title: "Bug no login" });
  await api.threads.create(ORG_ID, { ...at(GENERAL_ID), title: "Almoço de sexta" });
  await renderApp(`/org/${ORG_ID}/threads`, { api });
  await settle(6);

  // Nothing picked: no place's box yet.
  expect(document.querySelector(".threads-group__all")).toBeNull();
  // The row holds the keyboard: its box is what shows in the face's place (`:has(:focus-visible)` in threads.css).
  const css = await Bun.file(new URL("../src/pages/threads.css", import.meta.url)).text();
  expect(css).toContain(".thread-row:has(:focus-visible) .thread-row__check");

  await act(async () => fireEvent.click(screen().getByRole("checkbox", { name: "Selecionar Almoço de sexta" })));
  const eng = screen().getByRole("region", { name: "#eng" });
  const box = within(eng).getByRole("checkbox", { name: "Selecionar as 2 threads de #eng" });
  expect(box.getAttribute("aria-checked")).toBe("false");
  await act(async () => fireEvent.click(box));
  const bar = screen().getByRole("toolbar", { name: "Threads selecionadas" });
  expect(within(bar).getByText("3 selecionadas")).toBeTruthy();
  expect(box.getAttribute("aria-checked")).toBe("true");
  // Pressed again, it leaves that place's threads and keeps the rest.
  await act(async () => fireEvent.click(box));
  expect(within(bar).getByText("1 selecionada")).toBeTruthy();
});

async function threadWithWork() {
  const state = seedState();
  state.activeRuns = {};
  const api = createFakeApi(state);
  const base = { channelId: ENG_ID, firstMessageId: "m1", lastMessageId: "m1" };
  const thread = await api.threads.create(ORG_ID, { ...base, title: "Deploy da sexta", wait: "input" } as Parameters<
    typeof api.threads.create
  >[1]);
  const stops: string[] = [];
  api.code.conversationTasks = async () => [{ id: "task", agentId: "ada", threadId: thread.id, state: "waiting" }];
  api.code.act = async (_, id, { action }) => {
    stops.push(action);
    return {
      id,
      provider: "t3",
      title: "Deploy",
      threadId: thread.id,
      state: stops.length === 1 ? "working" : "stopped",
      project: "Shop",
      text: null,
      url: null,
      prUrl: null,
      prState: null,
      ci: null,
      canControl: true,
      updatedAt: new Date().toISOString(),
    };
  };
  await renderApp(`/org/${ORG_ID}/threads`, { api });
  await settle(6);
  const ask = async (action: RegExp) => {
    await act(async () => fireEvent.click(screen().getByRole("checkbox", { name: "Selecionar Deploy da sexta" })));
    const bar = screen().getByRole("toolbar", { name: "Threads selecionadas" });
    await act(async () => fireEvent.click(within(bar).getByRole("button", { name: action })));
    return screen().getByRole("dialog", { name: "Ainda tem trabalho rodando aqui" });
  };
  return { ask, stops, current: () => api.threads.get(ORG_ID, thread.id) };
}

test("Threads: closing one whose agent waits on an answer asks about its work first: Cancel leaves it open, and it can close with the work running", async () => {
  const { ask, stops, current } = await threadWithWork();
  const asked = await ask(/^Fechar/);
  await act(async () => fireEvent.click(within(asked).getByRole("button", { name: "Cancelar" })));
  expect(screen().queryByRole("dialog")).toBeNull();
  expect((await current()).state).toBe("open");
  const dialog = await ask(/^Fechar/);
  await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Deixar terminar e fechar" })));
  await settle(4);
  expect(stops).toEqual([]);
  expect((await current()).state).toBe("closed");
});

test("Threads: a pending remote stop leaves the thread open and a confirmed stop allows archiving", async () => {
  const { ask, stops, current } = await threadWithWork();
  const close = await ask(/^Fechar/);
  await act(async () => fireEvent.click(within(close).getByRole("button", { name: "Parar e fechar" })));
  await settle(4);
  expect(stops).toEqual(["stop"]);
  expect((await current()).state).toBe("open");
  expect(screen().getByText(/Não deu para parar/)).toBeTruthy();
  const archive = await ask(/^Arquivar/);
  await act(async () => fireEvent.click(within(archive).getByRole("button", { name: "Parar e arquivar" })));
  await settle(4);
  expect(stops).toEqual(["stop", "stop"]);
  expect((await current()).state).toBe("archived");
});
