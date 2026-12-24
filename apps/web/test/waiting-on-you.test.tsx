import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { AppNotification } from "@agenteschat/client";
import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import {
  ADA_ID,
  ATLAS_ID,
  createFakeApi,
  ENG_ID,
  GENERAL_ID,
  ORG_ID,
  seedDm,
  seedState,
  withChatPrefs,
} from "./fake-api";
import { notification } from "./fakes/notifications";
import { renderApp, screen, settle } from "./render";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

/** A question at its worst: no place to break, and long enough to wrap several lines wherever it shows. */
const LONG =
  "Publico em https://loja.example.com/checkout/cupons/2026/novembro/campanha-de-fim-de-ano-com-um-endereco-que-nao-quebra ou espero a revisão de quem cuida do checkout, sabendo que o serviço de cupons novo caiu duas vezes hoje?";

/** Two things waiting on me in #eng whose cards aren't on the loaded timeline, and a mention that waits on nobody. */
function inbox(): AppNotification[] {
  return [
    notification({
      id: "n-old",
      kind: "agent_question",
      waiting: true,
      actors: [{ type: "agent", id: ADA_ID }],
      source: { channelId: ENG_ID, messageId: "m-older-than-loaded", questionId: "q-old" },
      latest: { text: LONG },
      createdAt: ago(300),
      updatedAt: ago(300),
    }),
    notification({
      id: "n-new",
      kind: "secret_request",
      waiting: true,
      actors: [{ type: "agent", id: ATLAS_ID }],
      source: { channelId: ENG_ID, threadId: "m-1", messageId: "m-in-a-thread" },
      latest: { title: "Senha do painel", text: "Para entrar no painel de vendas." },
      createdAt: ago(20),
      updatedAt: ago(20),
    }),
    notification({
      id: "n-mention",
      kind: "mention",
      actors: [{ type: "user", id: "u-joao" }],
      source: { channelId: ENG_ID, messageId: "m-1" },
      latest: { text: "@walter viu isso?" },
      updatedAt: ago(5),
    }),
  ];
}

const nav = () => document.getElementById("app-nav") as HTMLElement;
/** The sidebar's entry for what waits: the inbox, the list's first row (ADR 0218). */
const entry = () => within(nav()).getByRole("link", { name: /^Caixa de entrada/ });
const rowIds = () => [...document.querySelectorAll<HTMLElement>(".ib-list [data-n]")].map((r) => r.dataset.n);

async function inThread(asked = false) {
  const state = seedState();
  state.notifications = [];
  const card = state.messages.find((m) => m.id === "msg-card");
  const approval = state.approvals.find((a) => a.id === "ap-merge");
  if (!card || !approval) throw new Error("Missing approval fixture");
  card.threadId = "m-1";
  approval.threadId = card.threadId;
  if (asked)
    state.notifications.push(
      notification({
        id: "n-approval",
        kind: "approval",
        waiting: true,
        actors: [{ type: "agent", id: approval.agentId }],
        source: { channelId: ENG_ID, threadId: card.threadId, messageId: card.id, approvalId: approval.id },
        latest: { title: approval.title },
      }),
    );
  seedDm(state, { type: "agent", id: ADA_ID });
  const api = createFakeApi(state);
  await state.openThread?.(ORG_ID, card.threadId, card.createdAt);
  await api.threads.update(ORG_ID, card.threadId, { title: "Correção do login" });
  return { state, api, approval };
}

const conversationBar = () => within(document.querySelector(".channel__composer") as HTMLElement);

describe("Esperando você", () => {
  test("the sidebar's entry is the inbox, with the count of what waits: the notifications", async () => {
    // Two notifications wait; the seed's two proposals add nothing, as nobody decides them (ADR 0219).
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(seedState({ notifications: inbox() })) });
    await settle(8);
    const row = entry();
    expect(row.getAttribute("href")).toBe(`/org/${ORG_ID}/notifications`);
    expect(row.closest(".sidebar__tools")).toBeTruthy();
    const count = row.querySelector(".ac-count") as HTMLElement;
    expect(count.textContent).toBe("2");
    expect(count.getAttribute("aria-label")).toBe("2 coisas esperando você");
    // A count of things, not the red of a mention.
    expect(count.classList.contains("sidebar__unread")).toBe(false);
    // Marked while something in it is unread.
    expect(row.getAttribute("data-unread")).toBe("true");
    // One entry: no page of its own for what waits.
    expect(nav().querySelector(`a[href="/org/${ORG_ID}/waiting"]`)).toBeNull();
  });

  test("nothing waiting: the entry stays in sight with no count, and the filter says so in one sentence", async () => {
    const state = seedState({ notifications: [], proposals: [] });
    const { router } = await renderApp(`/org/${ORG_ID}/waiting`, { api: createFakeApi(state) });
    await settle(8);
    expect(entry().closest(".sidebar__tools")).toBeTruthy();
    expect(entry().querySelector(".ac-count")).toBeNull();
    expect(entry().getAttribute("data-unread")).toBe("false");
    // The page it once had opens the inbox on what waits.
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/notifications`);
    expect(router.state.location.search).toEqual({ filter: "waiting" });
    expect(screen().getByRole("heading", { level: 1, name: "Caixa de entrada" })).toBeTruthy();
    expect(document.querySelector(".ib-filter")?.textContent).toBe("Esperando você");
    expect(document.querySelector(".ib-list .ac-empty")?.textContent).toBe("Ninguém está esperando você.");
  });

  test("the inbox on Esperando você: only what waits, the first open beside the list with the question whole", async () => {
    const state = seedState({ notifications: inbox(), proposals: [] });
    await renderApp(`/org/${ORG_ID}/waiting`, { api: createFakeApi(state) });
    await settle(8);
    const title = screen().getByRole("heading", { level: 1, name: "Caixa de entrada" });
    // What waits is the line under the title.
    const meta = title.closest(".ib-head")?.querySelector(".ac-pagehead__metaline > .ac-pagehead__meta");
    expect(meta?.textContent).toContain("2 coisas esperando você");
    expect(document.querySelector(".ib-filter")?.textContent).toBe("Esperando você");
    const list = screen().getByRole("region", { name: "Esperando você" });
    // The filter's name and the line under the title say it: no group heading saying it a third time.
    expect(list.querySelector(".ac-grouphead")).toBeNull();
    // The mention waits on nobody: it is not here.
    expect(rowIds().sort()).toEqual(["n-new", "n-old"]);
    expect(document.querySelector(".ib")?.textContent).not.toContain("viu isso?");
    expect(list.textContent).toContain("Senha do painel");
    // What waits first is open beside the list. A row keeps one line; open, the question reads whole.
    expect(document.querySelectorAll(".ib-list .is-on")).toHaveLength(1);
    await act(async () => fireEvent.click(document.querySelector('.ib-list [data-n="n-old"]') as HTMLElement));
    await settle(4);
    expect(document.querySelector(".ib-list .is-on")?.getAttribute("data-n")).toBe("n-old");
    expect(document.querySelector("section.ib-read .rq__lead")?.textContent).toBe(LONG);
  });

  test("in the conversation: a quiet line above the composer says who asks what, out of the loaded messages, and Ver goes to the oldest", async () => {
    const state = seedState({ notifications: inbox() });
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(8);
    const bar = document.querySelector(".channel__composer .ac-typing") as HTMLElement;
    expect(bar.getAttribute("data-ask")).toBe("true");
    const text = bar.querySelector(".ac-typing__text") as HTMLElement;
    // Who asks the oldest and for what, as for a card out of view (ADR 0172 addendum of 2026-12-15); the rest counted.
    expect(text.querySelector("b")?.textContent).toBe("Ada");
    expect(text.textContent).toBe(`Ada espera uma resposta · ${LONG}`);
    expect(bar.querySelector(".ac-typing__more")?.textContent).toBe("+1");
    expect(within(bar).getByRole("button", { name: "Ver" })).toBeTruthy();
    expect(state.calls.some((c) => c.method === "notifications.waiting")).toBe(true);
    const next = within(bar).getByRole("button", { name: "Próximo pedido" });
    await act(async () => fireEvent.click(next));
    await settle(3);
    const link = within(bar).getByRole("link", { name: /Abrir thread/ });
    expect(link.textContent).toContain("Atlas espera um segredo");
    expect(link.getAttribute("href")).toBe(`/org/${ORG_ID}/threads/m-1?m=m-in-a-thread`);
    await act(async () => fireEvent.click(next));
    expect(within(bar).getByRole("button", { name: "Ver" })).toBeTruthy();
  });

  test("nothing waits on me here: the line stays out", async () => {
    const elsewhere = inbox().map((n) => ({ ...n, source: { ...n.source, channelId: "another-conversation" } }));
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(seedState({ notifications: elsewhere })) });
    await settle(8);
    expect(document.querySelector(".channel__composer .ac-typing")?.getAttribute("data-ask")).toBeNull();
  });

  test("an approval in a thread names the thread, counts the one card once and opens it beside the channel", async () => {
    const { api } = await inThread(true);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(8);
    const link = conversationBar().getByRole("link", { name: /Abrir thread/ });
    expect(conversationBar().getByText(/Pede sua aprovação/).textContent).toBe("Ada · Pede sua aprovação");
    expect(conversationBar().getByRole("link", { name: "Ver detalhes" })).toBeTruthy();
    expect(link.textContent).toContain("Correção do login");
    expect(link.textContent).not.toContain("+1");
    expect(link.getAttribute("href")).toBe(`/org/${ORG_ID}/threads/m-1?m=msg-card`);
    await act(async () => fireEvent.click(link));
    const panel = await screen().findByRole("complementary", { name: "Thread" });
    await waitFor(() => expect(panel.querySelector('[data-message-id="msg-card"][data-message-focus]')).toBeTruthy());
    expect(within(panel).getByRole("group", { name: "Pedido de aprovação" })).toBeTruthy();
    expect(within(panel).queryByRole("link", { name: /Abrir thread/ })).toBeNull();
  });

  test("the agent's DM links to a thread I can approve in, without claiming I was asked", async () => {
    const { api } = await inThread();
    const { router } = await renderApp(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, { api });
    await settle(8);
    const link = conversationBar().getByRole("link", { name: /Abrir thread/ });
    expect(conversationBar().getByText(/Pede aprovação/).textContent).toBe("Ada · Pede aprovação");
    const review = conversationBar().getByRole("link", { name: "Ver detalhes" });
    expect(link.textContent).toContain("#eng");
    expect(link.textContent).toContain("Correção do login");
    expect(review.getAttribute("href")).toBe(`/org/${ORG_ID}/approvals?open=ap-merge`);
    expect(entry().querySelector(".ac-count")).toBeNull();
    await act(async () => fireEvent.click(link));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/c/${ENG_ID}`));
    const panel = await screen().findByRole("complementary", { name: "Thread" });
    await waitFor(() => expect(panel.querySelector('[data-message-id="msg-card"][data-message-focus]')).toBeTruthy());
  });

  test("the card shows the action and opens the approval over the DM without deciding it", async () => {
    const { api, approval } = await inThread(true);
    approval.tool = "request_approval";
    approval.params = { summary: "Enviar a versão para testes" };
    approval.why = "Os testes de integração passaram.";
    const dm = `/org/${ORG_ID}/dm/agent/${ADA_ID}`;
    const { router } = await renderApp(dm, { api });
    await settle(8);
    const review = conversationBar().getByRole("link", { name: "Enviar a versão para testes" });
    const card = review.closest(".rq--docked") as HTMLElement;
    expect(card.textContent).toContain(approval.why);
    expect(within(card).getByRole("button", { name: "Recusar" })).toBeTruthy();
    expect(card.querySelector('[data-approve="ap-merge"]')).toBeTruthy();
    await act(async () => fireEvent.click(review));
    await waitFor(() => expect(document.querySelector(".ap-dialog [data-approve='ap-merge']")).toBeTruthy());
    expect(document.querySelector(".ap-dialog")?.textContent).toContain(approval.why);
    expect(router.state.location.pathname).toBe(dm);
    await act(async () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" }));
    await settle(3);
    expect(document.querySelector(".ap-dialog")).toBeNull();
    expect(approval.status).toBe("pending");
    expect(conversationBar().getByRole("link", { name: /Abrir thread/ })).toBeTruthy();
  });

  test("granting access shows what the agent plans to do and how long access lasts, in the dock and the review", async () => {
    const { api, approval } = await inThread(true);
    const why = "Vou abrir a página da loja para conferir o preço do produto que você pediu.";
    const lasts = "O acesso fica ativo até ser revogado.";
    Object.assign(approval, {
      tool: "request_permission",
      scope: "",
      title: "Turn on: Use a browser",
      detail: "",
      params: { permission: "browser:use" },
      why,
    });
    await renderApp(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, { api });
    await settle(8);
    const review = conversationBar().getByRole("link", { name: /Usar um navegador/ });
    const card = review.closest(".rq--docked");
    expect(card?.textContent).toContain(lasts);
    expect(card?.querySelector(".rq__why--whole")?.textContent).toBe(why);
    await act(async () => fireEvent.click(review));
    await waitFor(() => expect(document.querySelector(".ap-dialog")?.textContent).toContain(lasts));
    expect(document.querySelector(".ap-dialog .ap-review__why:not(.is-folded)")?.textContent).toBe(why);
    expect(approval.status).toBe("pending");
  });

  test("their own browser, off for this agent: Permitir turns it on, Agora não leaves it off at once", async () => {
    const { api, approval } = await inThread(true);
    Object.assign(approval, {
      tool: "request_permission",
      scope: "",
      title: 'Turn on: Your own browser "Work"',
      detail: "",
      params: { permission: "personal-browser:b-1" },
      why: "O site do seu banco pede o seu próprio login, então vou abri-lo no seu Chrome.",
    });
    await renderApp(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, { api });
    await settle(8);
    const card = conversationBar()
      .getByRole("link", { name: /seu navegador “Work”/ })
      .closest(".rq--docked") as HTMLElement;
    expect(card.textContent).toContain("Seu próprio Chrome, com as suas contas");
    expect(within(card).getByRole("button", { name: "Permitir" })).toBeTruthy();
    expect(within(card).queryByRole("button", { name: "Recusar" })).toBeNull();
    await act(async () => fireEvent.click(within(card).getByRole("button", { name: "Agora não" })));
    await settle(4);
    // No reason box: it is left off at once.
    expect(document.querySelector(".ap-refuse")).toBeNull();
    expect(approval.status).toBe("refused");
  });

  test("a review in another channel names the source without repeating the notification", async () => {
    const { api, state } = await inThread(true);
    state.channelMembers[GENERAL_ID]?.push({ type: "agent", id: ADA_ID });
    await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api });
    await settle(8);
    const link = conversationBar().getByRole("link", { name: /Abrir thread/ });
    expect(conversationBar().getByText(/Pede sua aprovação/).textContent).toBe("Ada · Pede sua aprovação");
    expect(conversationBar().getByRole("link", { name: "Ver detalhes" })).toBeTruthy();
    expect(link.textContent).toContain("#eng · Correção do login");
    expect(link.textContent).not.toContain("Merge PR");
  });

  test("another thread with the agent opens the right sibling thread at its card", async () => {
    const { api } = await inThread();
    const { router } = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}?thread=m-2`, { api });
    await settle(8);
    const panel = () => screen().getByRole("complementary", { name: "Thread" });
    const link = within(panel()).getByRole("link", { name: /Correção do login/ });
    await act(async () => fireEvent.click(link));
    await settle(10);
    expect(router.state.location.search).toMatchObject({ thread: "m-1", tm: "msg-card" });
    expect(panel().querySelector('[data-message-id="msg-card"][data-message-focus]')).toBeTruthy();
  });

  test("a thread request appears and clears live in the agent's DM, even with the source channel closed", async () => {
    const { api, state, approval } = await inThread();
    state.approvals = [];
    const { sockets } = await renderApp(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, { api });
    await settle(8);
    const socket = sockets.last();
    await act(async () => socket.open());
    expect(conversationBar().queryByRole("link", { name: /Abrir thread/ })).toBeNull();
    state.approvals.push(approval);
    await act(async () => socket.push({ type: "event", scope: "user", event: { type: "approval.created", approval } }));
    await settle(6);
    expect(conversationBar().getByRole("link", { name: /Abrir thread/ }).textContent).toContain("Correção do login");
    expect(conversationBar().getByRole("link", { name: "Ver detalhes" })).toBeTruthy();
    approval.status = "refused";
    await act(async () => socket.push({ type: "event", scope: "user", event: { type: "approval.decided", approval } }));
    await settle(6);
    expect(conversationBar().queryByRole("link", { name: /Abrir thread/ })).toBeNull();
  });

  test("a request in a channel also docks in the DM, links to its message and accepts the decision there", async () => {
    const { state, api, approval } = await inThread(true);
    approval.threadId = null;
    const card = state.messages.find((m) => m.id === approval.messageId);
    if (card) card.threadId = null;
    const dm = `/org/${ORG_ID}/dm/agent/${ADA_ID}`;
    const { router } = await renderApp(dm, { api });
    await settle(8);
    const link = conversationBar().getByRole("link", { name: /#eng/ });
    expect(link.getAttribute("href")).toBe(`/org/${ORG_ID}/c/${ENG_ID}?m=msg-card`);
    expect(document.querySelector(".rq-stub")).toBeNull();
    await act(async () => fireEvent.click(conversationBar().getByRole("button", { name: "Recolher o pedido" })));
    expect(conversationBar().getByRole("button", { name: "Abrir o pedido" }).getAttribute("aria-expanded")).toBe(
      "false",
    );
    await act(async () => fireEvent.click(conversationBar().getByRole("button", { name: "Abrir o pedido" })));
    await act(async () => fireEvent.click(conversationBar().getByRole("button", { name: "Aprovar merge" })));
    await settle(6);
    expect(state.calls.filter((c) => c.method === "approvals.approve").map((c) => c.args)).toEqual([
      [ORG_ID, "ap-merge", undefined],
    ]);
    expect(router.state.location.pathname).toBe(dm);
    expect(document.querySelector(".wait-review")).toBeNull();
  });

  test("one dock steps between local and remote requests, with a stub only for the local message", async () => {
    const { state, api, approval } = await inThread(true);
    withChatPrefs(state, { dockRequests: true });
    const card = state.messages.find((m) => m.id === approval.messageId);
    if (!card) throw new Error("missing card");
    state.messages.push({ ...card, id: "local-card", threadId: null, meta: { approvalId: "local" } });
    state.approvals.push({ ...approval, id: "local", threadId: null, messageId: "local-card" });
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(10);
    expect(document.querySelectorAll(".channel__composer .rq-dock--on")).toHaveLength(1);
    expect(document.querySelectorAll(".rq-stub")).toHaveLength(1);
    expect(document.querySelector(".rq-dock__slot:not([hidden]) [data-approve]")?.getAttribute("data-approve")).toBe(
      "local",
    );
    await act(async () => fireEvent.click(conversationBar().getByRole("button", { name: "Próximo pedido" })));
    await settle(3);
    expect(conversationBar().getByRole("link", { name: /Correção do login/ })).toBeTruthy();
    expect(document.querySelector(".rq-dock__slot:not([hidden]) [data-approve]")?.getAttribute("data-approve")).toBe(
      "ap-merge",
    );
  });

  test("permission to approve doesn't reveal someone else's private thread, even to the same agent", async () => {
    const { api, state } = await inThread();
    state.channels = state.channels.filter((c) => c.id !== ENG_ID);
    const get = api.threads.get;
    const reads: string[] = [];
    api.threads.get = (orgId, id) => {
      reads.push(id);
      return get(orgId, id);
    };
    await renderApp(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, { api });
    await settle(8);
    expect(conversationBar().queryByRole("link", { name: /Abrir thread/ })).toBeNull();
    expect(reads).not.toContain("m-1");
  });
});
