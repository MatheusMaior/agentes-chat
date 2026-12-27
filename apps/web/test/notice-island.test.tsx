import { afterEach, expect, spyOn, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { ISLAND_LIFE_MS } from "@agenteschat/client/lib/island";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { feedIsland, island } from "@/lib/island";
import { ADA_ID, createFakeApi, ENG_ID, GENERAL_ID, ORG_ID, seedState } from "./fake-api";
import { fakeVoiceCalls } from "./fakes/calls";
import { notification } from "./fakes/notifications";
import { renderApp, settle } from "./render";

afterEach(() => {
  cleanup();
  island.clear();
});

const reply = notification({
  id: "n-reply",
  kind: "agent_reply",
  actors: [{ type: "agent", id: ADA_ID }],
  source: { channelId: GENERAL_ID, messageId: "m-1" },
  latest: { text: "Não tô contra, mas acho que vale testar antes." },
});

test("the clock sleeps when empty or open, and a new arrival replaces a leaving notice", async () => {
  const ticks = spyOn(island, "tick");
  const tick = () => act(async () => new Promise<void>((resolve) => setTimeout(resolve, 320)));
  try {
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(seedState()) });
    await tick();
    expect(ticks).not.toHaveBeenCalled();
    await act(async () => island.arrive(reply));
    await tick();
    expect(ticks).toHaveBeenCalled();
    await act(async () => fireEvent.click(document.querySelector(".ni__pill") as HTMLElement));
    ticks.mockClear();
    await tick();
    expect(ticks).not.toHaveBeenCalled();
    await act(async () => island.clear());
    expect(document.querySelector(".ni-wrap--leaving")).toBeTruthy();
    await act(async () => island.arrive({ ...reply, id: "next", latest: { text: "Segunda mensagem" } }));
    expect(document.querySelector(".ni-wrap--leaving")).toBeNull();
    expect(document.querySelector(".ni__pill")?.textContent).toContain("Segunda mensagem");
  } finally {
    ticks.mockRestore();
  }
});

test("the closed island ends in 'Ver', which opens the message where it happened", async () => {
  const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(seedState()) });
  await act(async () => island.arrive(reply));
  await settle(3);
  const bar = document.querySelector(".ni__bar") as HTMLElement;
  // A button of its own after the pill, never one inside the other.
  const see = within(bar).getByRole("button", { name: "Ver" });
  expect(see.previousElementSibling?.classList.contains("ni__pill")).toBe(true);
  expect(bar.querySelector(".ni__pill button")).toBeNull();
  await act(async () => fireEvent.click(see));
  await settle(4);
  expect(r.router.state.location.pathname).toBe(`/org/${ORG_ID}/c/${GENERAL_ID}`);
  expect(r.router.state.location.search).toMatchObject({ m: "m-1" });
  // It goes off the island once opened.
  expect(island.get().items.map((i) => i.n.id)).toEqual([]);
});

test("on IA e uso an account's trouble stays off the island: the account says it there, with its way out", async () => {
  const told = {
    type: "notification.upserted" as const,
    alert: true,
    notification: notification({
      id: "n-out",
      kind: "team_watch",
      waiting: true,
      source: { accountId: "acc-1" },
      latest: { reason: "sign_in", names: ["ana@example.com"], text: "O login de ana@example.com acabou." },
    }),
  };
  const shown = () => island.get().items.map((i) => i.n.id);
  const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(seedState()) });
  const open = async (path: string) => {
    await act(async () => void r.router.history.push(path));
    await settle(6);
  };
  await act(async () => feedIsland(told));
  expect(shown()).toEqual(["n-out"]);
  // It leaves as the page opens, and doesn't come back while the page is there.
  await open(`/org/${ORG_ID}/settings/usage`);
  expect(shown()).toEqual([]);
  await act(async () => feedIsland(told));
  expect(shown()).toEqual([]);
  // Anywhere else it is told.
  await open(`/org/${ORG_ID}/c/${ENG_ID}`);
  await act(async () => feedIsland(told));
  expect(shown()).toEqual(["n-out"]);
});

test("in a workspace being deleted the open island takes no answer: its quick reply's place says why", async () => {
  const opened = async (state: ReturnType<typeof seedState>) => {
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await act(async () => island.arrive(reply));
    await settle(3);
    await act(async () => fireEvent.click(document.querySelector(".ni__pill") as HTMLElement));
    await settle(3);
    return document.querySelector(".ni__item") as HTMLElement;
  };
  expect(within(await opened(seedState())).getByRole("button", { name: "Responder" })).toBeTruthy();
  cleanup();
  island.clear();

  const state = seedState();
  for (const org of state.me?.organizations ?? [])
    org.deletion = { dueAt: new Date(Date.now() + 6 * 86_400_000).toISOString(), requestedAt: null, requestedBy: null };
  const row = await opened(state);
  expect(within(row).queryByRole("button", { name: "Responder" })).toBeNull();
  expect(within(row).getByRole("status").textContent).toBe(
    "Você não pode enviar mensagens enquanto este workspace está sendo apagado",
  );
  await act(async () => island.clear());
});

test("over a thread open in the panel the island stays in reach: its 'Ver' is the island's, never the panel's", async () => {
  const state = seedState();
  state.messages.push({
    id: "m-reply",
    channelId: ENG_ID,
    threadId: "m-1",
    author: { type: "agent", id: ADA_ID },
    body: "Olhei o refresh.",
    mentionedAgentIds: [],
    agentRunId: null,
    createdAt: new Date().toISOString(),
  });
  const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}?thread=m-1`, { api: createFakeApi(state) });
  await settle(6);
  expect(document.querySelector(".thread-panel")).toBeTruthy();
  await act(async () => island.arrive(reply));
  await settle(3);
  // In <body> beside the panel, never in the page the panel makes inert behind it.
  const wrap = document.querySelector(".ni-wrap") as HTMLElement;
  expect(wrap.parentElement).toBe(document.body);
  expect(wrap.closest("[inert]")).toBeNull();
  await act(async () => fireEvent.click(within(wrap).getByRole("button", { name: "Ver" })));
  await settle(4);
  expect(r.router.state.location.pathname).toBe(`/org/${ORG_ID}/c/${GENERAL_ID}`);
  expect(r.router.state.location.search).toMatchObject({ m: "m-1" });
});

test("an overlay, fresh or a lasting reminder, starts under the conversation's header", async () => {
  const rect = HTMLElement.prototype.getBoundingClientRect;
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    return this.classList.contains("channel__header")
      ? DOMRect.fromRect({ x: 0, y: 8, width: 1000, height: 57 })
      : rect.call(this);
  };
  try {
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(seedState()) });
    await act(async () => island.arrive(reply));
    await settle(3);
    const wrap = document.querySelector(".ni-wrap") as HTMLElement;
    expect(wrap.style.getPropertyValue("--ni-head")).toBe("65px");
    await act(async () => {
      island.arrive(question);
      island.putAway();
    });
    await settle();
    expect(wrap.style.getPropertyValue("--ni-head")).toBe("65px");
  } finally {
    HTMLElement.prototype.getBoundingClientRect = rect;
  }
});

async function showNotice(api = createFakeApi(seedState()), notice = reply) {
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await act(async () => island.arrive(notice));
  await settle();
  return within(document.querySelector(".ni") as HTMLElement);
}

test("keyboard users can cancel a reply, return to their draft and close the overlay with Escape", async () => {
  const overlay = await showNotice();
  const summary = overlay.getByRole("button", { name: "Ver notificações" });
  act(() => summary.focus());
  fireEvent.click(summary, { detail: 0 });
  expect(document.activeElement).toBe(overlay.getByRole("region"));
  fireEvent.click(overlay.getByRole("button", { name: "Responder" }));
  const input = overlay.getByRole("textbox");
  expect(document.activeElement).toBe(input);
  fireEvent.change(input, { target: { value: "Vou conferir." } });
  fireEvent.keyDown(input, { key: "Escape" });
  expect(overlay.queryByRole("textbox")).toBeNull();
  expect(document.activeElement).toBe(overlay.getByRole("button", { name: "Responder" }));
  fireEvent.click(overlay.getByRole("button", { name: "Responder" }));
  expect((overlay.getByRole("textbox") as HTMLInputElement).value).toBe("Vou conferir.");
  fireEvent.click(overlay.getByRole("button", { name: "Cancelar" }));
  const respond = overlay.getByRole("button", { name: "Responder" });
  expect(document.activeElement).toBe(respond);
  fireEvent.keyDown(respond, { key: "Escape" });
  expect(document.activeElement).toBe(overlay.getByRole("button", { name: "Ver notificações" }));
  expect(overlay.queryByRole("region")).toBeNull();
});

test("a reply in flight keeps its words, prevents a second send and restores editing on failure", async () => {
  const api = createFakeApi(seedState());
  let fail = () => {};
  let posts = 0;
  api.chat.post = () => {
    posts++;
    return new Promise((_, reject) => {
      fail = () => reject(new Error("Offline"));
    });
  };
  const overlay = await showNotice(api);
  fireEvent.click(overlay.getByRole("button", { name: "Ver notificações" }));
  fireEvent.click(overlay.getByRole("button", { name: "Responder" }));
  const field = overlay.getByRole("textbox") as HTMLInputElement;
  const send = overlay.getByRole("button", { name: "Enviar" }) as HTMLButtonElement;
  expect(send.disabled).toBe(true);
  fireEvent.change(field, { target: { value: "Vou conferir." } });
  fireEvent.click(send);
  await settle();
  expect(field.closest("fieldset[disabled]")).toBeTruthy();
  expect(send.disabled).toBe(true);
  expect(send.getAttribute("aria-busy")).toBe("true");
  fireEvent.submit(field.form as HTMLFormElement);
  await settle();
  expect(posts).toBe(1);
  await act(async () => fail());
  await settle();
  expect(overlay.getByRole("alert").textContent).toBe("Não foi. Tente de novo.");
  expect(field.value).toBe("Vou conferir.");
  expect(field.closest("fieldset[disabled]")).toBeNull();
  expect(send.disabled).toBe(false);
});

const question = notification({
  ...reply,
  kind: "agent_question",
  waiting: true,
  source: { ...reply.source, questionId: "q1" },
  latest: { text: "Posso publicar?", suggestions: ["Sim", "Depois"] },
});

test("a question shows one answer per row, including a free answer, and accepts its number key", async () => {
  const api = createFakeApi(seedState());
  const picks: unknown[] = [];
  api.questions.answer = async (_orgId, _id, answer) => {
    picks.push(answer);
    throw new Error("Offline");
  };
  const overlay = await showNotice(api, question);
  fireEvent.click(overlay.getByRole("button", { name: "Ver notificações" }));
  const other = overlay.getByRole("button", { name: "Outra resposta" });
  const list = within(other.closest("ul") as HTMLElement);
  expect(list.getAllByRole("listitem")).toHaveLength(3);
  expect(list.getByRole("button", { name: "Sim" })).toBeTruthy();
  expect(list.getByRole("button", { name: "Depois" })).toBeTruthy();
  expect(overlay.queryByRole("link", { name: "Ver todas" })).toBeNull();
  fireEvent.click(other);
  const field = overlay.getByRole("textbox");
  fireEvent.keyDown(field, { key: "2" });
  expect(picks).toEqual([]);
  fireEvent.keyDown(field, { key: "Escape" });
  const back = overlay.getByRole("button", { name: "Outra resposta" });
  expect(document.activeElement).toBe(back);
  fireEvent.keyDown(back, { key: "2" });
  await settle();
  expect(picks).toEqual([{ choice: "Depois" }]);
  expect(overlay.getByRole("alert")).toBeTruthy();
});

test("the first dismissal of a question leaves a reminder and the second puts it away", async () => {
  const overlay = await showNotice(undefined, question);
  const expand = () => fireEvent.click(overlay.getByRole("button", { name: "Ver notificações" }));
  const dismiss = () => fireEvent.click(overlay.getByRole("button", { name: "Dispensar" }));
  expand();
  expect(overlay.getByRole("button", { name: "Depois" })).toBeTruthy();
  dismiss();
  expect(overlay.queryByRole("region")).toBeNull();
  expect(island.get().items[0]?.small).toBe(true);
  expand();
  dismiss();
  expect(island.get().items).toHaveLength(0);
});

test("tabbing past the expanded overlay returns to the conversation", async () => {
  const overlay = await showNotice();
  const outside = document.querySelector<HTMLButtonElement>(".channel__header button");
  if (!outside) throw new Error("Missing conversation header");
  const summary = overlay.getByRole("button", { name: "Ver notificações", description: /Ada respondeu/ });
  fireEvent.click(summary, { detail: 0 });
  const action = overlay.getByRole("button", { name: "Responder" });
  act(() => action.focus());
  act(() => outside.focus());
  expect(document.activeElement).toBe(outside);
  expect(overlay.queryByRole("region")).toBeNull();
  expect(overlay.getByRole("button", { name: "Ver notificações" })).toBeTruthy();
});

test("on a call's page what waits on me shows for its seconds, then rests off the stage until I leave the page", async () => {
  const state = seedState();
  const eng = state.channels.find((c) => c.id === ENG_ID);
  if (eng) eng.voice = true;
  state.voiceCalls = fakeVoiceCalls();
  const { router } = await renderApp(`/org/${ORG_ID}/call/${ENG_ID}`, { api: createFakeApi(state) });
  await act(async () => island.arrive(question));
  await settle();
  expect(document.querySelector(".ni__pill")?.textContent).toContain("Posso publicar?");
  await act(async () => island.tick(ISLAND_LIFE_MS));
  await settle();
  expect(document.querySelector(".ni-wrap")).toBeNull();
  // It still waits: back on a conversation it is there again.
  await act(
    async () => void router.navigate({ to: "/org/$orgId/c/$channelId", params: { orgId: ORG_ID, channelId: ENG_ID } }),
  );
  await settle(6);
  expect(document.querySelector(".ni--small")).not.toBeNull();
});

test("left open or under the pointer as I go to a call's page, what waits never holds the next notice over the stage", async () => {
  const state = seedState();
  const eng = state.channels.find((c) => c.id === ENG_ID);
  if (eng) eng.voice = true;
  state.voiceCalls = fakeVoiceCalls();
  const { router } = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
  await act(async () => island.arrive(question));
  await act(async () => island.tick(ISLAND_LIFE_MS));
  await settle();
  await act(async () => fireEvent.pointerEnter(document.querySelector(".ni") as HTMLElement));
  await act(async () => fireEvent.click(document.querySelector(".ni__pill") as HTMLElement));
  await act(
    async () =>
      void router.navigate({ to: "/org/$orgId/call/$channelId", params: { orgId: ORG_ID, channelId: ENG_ID } }),
  );
  await settle(6);
  expect(document.querySelector(".ni-wrap") === null).toBe(true);
  await act(async () => island.arrive(reply));
  await settle();
  expect(document.querySelector(".ni--open") === null).toBe(true);
  await act(async () => island.tick(ISLAND_LIFE_MS));
  await settle();
  expect(document.querySelector(".ni-wrap:not(.ni-wrap--leaving)") === null).toBe(true);
});

test("a call ringing me has its dialog, so the island stays down; one I missed raises it", async () => {
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(seedState()) });
  const comes = (kind: "call_incoming" | "call_missed") =>
    act(async () =>
      feedIsland({ type: "notification.upserted", notification: { ...reply, id: kind, kind }, alert: true } as never),
    );
  await comes("call_incoming");
  await settle(3);
  expect(document.querySelector(".ni__pill")).toBeNull();
  await comes("call_missed");
  await settle(3);
  expect(document.querySelector(".ni__pill")).toBeTruthy();
});
