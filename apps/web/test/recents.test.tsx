import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { RecentPlace } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { showWorkspace } from "@/lib/start";
import { ADA_ID, createFakeApi, ENG_ID, GENERAL_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

const ROOT_ID = "00000000-0000-4000-8000-00000000f001";
const base: RecentPlace = {
  kind: "channel",
  channelId: GENERAL_ID,
  threadId: null,
  title: "general",
  channelName: null,
  with: null,
  issueNumber: null,
  artifactId: null,
  codeSessionId: null,
  at: new Date(Date.now() - 12 * 60_000).toISOString(),
  did: "read",
  lastMessage: null,
  unread: false,
};
// The worst case: a title with no place to break, a long last line, unread; a DM; a task; a channel.
const places: RecentPlace[] = [
  {
    ...base,
    kind: "thread",
    channelId: ENG_ID,
    threadId: ROOT_ID,
    title: "Comparar-os-três-cenários-de-preço-do-plano-anual-com-desconto-progressivo-por-assento",
    channelName: "engineering",
    did: "wrote",
    unread: true,
    lastMessage: {
      author: { type: "agent", id: ADA_ID },
      excerpt: "Montei a tabela com os três cenários e deixei as contas de cada faixa na segunda aba. ".repeat(3),
      meta: null,
      mediaKind: null,
      createdAt: new Date().toISOString(),
      mine: false,
    },
  },
  {
    ...base,
    kind: "dm",
    channelId: "00000000-0000-4000-8000-00000000f002",
    title: null,
    with: { type: "agent", id: ADA_ID, name: "Ada" },
  },
  {
    ...base,
    kind: "task",
    channelId: "00000000-0000-4000-8000-00000000f003",
    title: "Revisar a página",
    issueNumber: 3,
  },
  base,
];

test("folding recent places leaves See all available, remembers the fold and restores the rows", async () => {
  const state = seedState();
  state.recents = places;
  const mount = async () => {
    await renderApp(`/org/${ORG_ID}/home`, { api: createFakeApi(state) });
    await settle(6);
    return within(screen().getByRole("region", { name: "Continuar de onde parou" }));
  };
  const name = "Continuar de onde parou";
  const card = await mount();
  const toggle = card.getByRole("button", { name, expanded: true });
  await act(async () => fireEvent.click(toggle));
  expect(card.queryByRole("list")).toBeNull();
  expect(card.getByRole("button", { name: "Ver tudo" })).toBeTruthy();
  cleanup();
  const again = await mount();
  const expand = again.getByRole("button", { name, expanded: false });
  expect(again.queryByRole("list")).toBeNull();
  await act(async () => fireEvent.click(expand));
  expect(again.getAllByRole("listitem")).toHaveLength(3);
});

test("Início's card and ⌘K list where I was; a place opens where it lives", async () => {
  const state = seedState();
  state.recents = places;
  const r = await renderApp(`/org/${ORG_ID}/home`, { api: createFakeApi(state) });
  await settle(6);

  const card = screen().getByRole("region", { name: "Continuar de onde parou" });
  const rows = within(card)
    .getAllByRole("button")
    .filter((b) => b.classList.contains("home-row"));
  // Three places on Início, in the mural's tile: each whole row opens its place (no button of its own), and someone
  // wrote there after me.
  expect(rows).toHaveLength(3);
  expect(rows[0]?.textContent).not.toContain("Continuar");
  expect(rows[0]?.textContent).toContain("Thread em #engineering");
  expect(rows[0]?.textContent).toContain("Você escreveu há 12 min");
  expect(rows[0]?.hasAttribute("data-unread")).toBe(true);
  expect(rows[1]?.textContent).toContain("Ada");
  expect(rows[1]?.textContent).not.toContain("Continuar");

  // "Ver tudo" opens ⌘K on the places, first.
  await act(async () => fireEvent.click(within(card).getByRole("button", { name: "Ver tudo" })));
  await settle(4);
  const list = screen().getByRole("listbox");
  const options = within(list).getAllByRole("option");
  expect(list.textContent).toContain("Onde você esteve");
  expect(options[0]?.textContent).toContain("Comparar-os-três");
  expect(options[3]?.textContent).toContain("#general");

  await act(async () => fireEvent.click(options[0] as Element));
  await settle(4);
  expect(r.router.state.location.pathname).toBe(`/org/${ORG_ID}/threads/${ROOT_ID}`);
});

test("no place yet: Início shows no card", async () => {
  await renderApp(`/org/${ORG_ID}/home`, { api: createFakeApi(seedState()) });
  await settle(6);
  expect(screen().queryByRole("region", { name: "Continuar de onde parou" })).toBeNull();
});

describe("opening the app on another device", () => {
  beforeEach(() => {
    localStorage.clear();
    showWorkspace(null);
  });
  const opening = (start: { page: "last" | "channel" | "home"; channelId: string | null }) => {
    const state = seedState();
    state.recents = places;
    if (state.me?.organizations[0]) state.me.organizations[0].start = start;
    return renderApp("/", { api: createFakeApi(state) });
  };
  const toast = () => document.querySelector(".ac-toasts")?.textContent ?? "";

  test("Onde você parou opens where I was last on any device, not this browser's last page, and says nothing", async () => {
    localStorage.setItem("agentes.lastPlace", JSON.stringify({ [ORG_ID]: `/org/${ORG_ID}/wiki` }));
    const r = await opening({ page: "last", channelId: null });
    await settle(6);
    expect(r.router.state.location.pathname).toBe(`/org/${ORG_ID}/threads/${ROOT_ID}`);
    expect(toast()).not.toContain("Você estava em");
  });

  test("opened elsewhere, Você estava em… names the place once, and Abrir goes there", async () => {
    const r = await opening({ page: "channel", channelId: GENERAL_ID });
    await settle(6);
    expect(r.router.state.location.pathname).toBe(`/org/${ORG_ID}/c/${GENERAL_ID}`);
    expect(toast()).toContain("Você estava em “Comparar-os-três");
    expect(toast()).toContain("Thread em #engineering · Você escreveu há 12 min");
    await act(async () => fireEvent.click(screen().getByRole("button", { name: "Abrir" })));
    await settle(4);
    expect(r.router.state.location.pathname).toBe(`/org/${ORG_ID}/threads/${ROOT_ID}`);
    cleanup();

    // The same place is never told twice on this browser.
    showWorkspace(null);
    await opening({ page: "channel", channelId: GENERAL_ID });
    await settle(6);
    expect(toast()).not.toContain("Você estava em");
  });

  test("a page reached straight (a link, a connected app's return, a reload) never says where I was", async () => {
    for (const path of [`/org/${ORG_ID}/c/${GENERAL_ID}`, `/org/${ORG_ID}/settings/connectors?connected=stripe`]) {
      showWorkspace(null);
      const state = seedState();
      state.recents = places;
      if (state.me?.organizations[0]) state.me.organizations[0].start = { page: "channel", channelId: GENERAL_ID };
      await renderApp(path, { api: createFakeApi(state) });
      await settle(6);
      expect(toast()).not.toContain("Você estava em");
      cleanup();
    }
  });

  test("opened on Início, no toast: the card there says it", async () => {
    await opening({ page: "home", channelId: null });
    await settle(6);
    expect(screen().getByRole("region", { name: "Continuar de onde parou" })).toBeTruthy();
    expect(toast()).not.toContain("Você estava em");
  });
});
