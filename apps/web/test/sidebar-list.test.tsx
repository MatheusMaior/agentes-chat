import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { STORAGE_KEYS } from "@/lib/storage";
import {
  ADA_ID,
  ATLAS_ID,
  createFakeApi,
  type FakeState,
  GENERAL_ID,
  ORG_ID,
  seedDm,
  seedState,
  withChatPrefs,
} from "./fake-api";
import { renderApp, screen, settle } from "./render";

/**
 * How the sidebar lists people and agents (the chat settings' "Lista de conversas"): detailed by default, like the
 * phone's home (a big face, the role as a tag, the time, the last message under the name and the marks beside the
 * count), or one compact line. Its width is the person's (the handle on its edge), and shrunk to its column a team's
 * sidebar keeps the conversations as faces.
 */

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const nav = () => document.getElementById("app-nav") as HTMLElement;
const agentRow = (id: string) => nav().querySelector(`[data-agent-row="${id}"] a.sidebar__item`) as HTMLElement;
const openMenu = async (label: string) => {
  const button = within(nav()).getByRole("button", { name: label });
  await act(async () => {
    fireEvent.keyDown(button, { key: "Enter" });
    fireEvent.keyUp(button, { key: "Enter" });
  });
  await settle(2);
  return screen().getByRole("menu", { name: label });
};
const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(4);
};
/** Ada wrote last and two of hers wait; I wrote last to João; Atlas talks only to me and has said nothing yet. */
const team = (prefs: Parameters<typeof withChatPrefs>[1] = {}) => {
  const state = withChatPrefs(seedState(), prefs);
  const atlas = state.agents.find((a) => a.id === ATLAS_ID);
  if (atlas) atlas.audience = { mode: "people", userIds: ["u-walter"] };
  seedDm(state, { type: "agent", id: ADA_ID }, { ago: 30, unread: 2, body: "Separei três ideias para a campanha" });
  const joao = seedDm(state, { type: "person", id: "u-joao" }, { ago: 90, body: "Viu o orçamento?" });
  const mine = state.messages.find((m) => m.channelId === joao);
  if (mine) mine.author = { type: "person", id: "u-walter" };
  return state;
};
const go = async (state: FakeState) => {
  await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(state) });
  await settle(10);
};

describe("the detailed list (the default)", () => {
  test("an agent: its role after its name, the time, its last message alone, and the count on its face", async () => {
    await go(team());
    expect(nav().dataset.list).toBe("detailed");
    const ada = agentRow(ADA_ID);
    expect(ada.classList.contains("sidebar__item--lines")).toBe(true);
    expect(ada.querySelector(".sidebar__lines-top > .sidebar__who > .sidebar__kind")?.textContent).toBe("Dev");
    expect(ada.querySelector(".sidebar__time")?.textContent).not.toBe("");
    expect(ada.querySelector(".sidebar__preview")?.textContent).toBe("Separei três ideias para a campanha");
    // Nothing after the last message: no globe, lock, pin or count there.
    expect(ada.querySelector(".sidebar__lines-sub")?.children).toHaveLength(1);
    expect(ada.querySelector(".ac-icon")).toBeNull();
    // The count on the face's corner, in its presence badge's place; the row says it in words.
    const face = ada.querySelector(".ac-avatar") as HTMLElement;
    expect(face.querySelector(".ac-avatar__badge--count .sidebar__face-count")?.textContent).toBe("2");
    expect(face.querySelector(".ac-presence")).toBeNull();
    expect(within(ada).getByText("2 mensagens não lidas").className).toBe("ac-visually-hidden");
  });

  test("my own last message says so; a conversation with nothing yet is its name alone; no lock for who talks to few", async () => {
    await go(team());
    const joao = within(nav()).getByRole("link", { name: /João/ });
    expect(joao.querySelector(".sidebar__preview")?.textContent).toBe("Você: Viu o orçamento?");
    expect(joao.querySelector(".sidebar__kind")).toBeNull();
    const atlas = agentRow(ATLAS_ID);
    expect(atlas.querySelector(".sidebar__preview")).toBeNull();
    expect(atlas.querySelector(".sidebar__time")).toBeNull();
    expect(atlas.querySelector(".ac-icon")).toBeNull();
  });
});

describe("the compact list", () => {
  test("one line: the name, its role right after it, the count at the row's end; no last message, no mark", async () => {
    await go(team({ listStyle: "compact" }));
    expect(nav().dataset.list).toBe("compact");
    const ada = agentRow(ADA_ID);
    expect(ada.classList.contains("sidebar__item--line")).toBe(true);
    expect(ada.querySelector(".sidebar__preview")).toBeNull();
    expect(ada.querySelector(":scope > .sidebar__who > .sidebar__kind")?.textContent).toBe("Dev");
    expect(ada.lastElementChild?.classList.contains("sidebar__unread")).toBe(true);
    expect(ada.lastElementChild?.textContent).toBe("2");
    expect(ada.querySelector(".ac-icon")).toBeNull();
  });

  test("Aparência › Barra lateral switches it, saved with the other chat choices", async () => {
    const state = team();
    await renderApp(`/org/${ORG_ID}/settings/appearance`, { api: createFakeApi(state) });
    await settle(8);
    const list = screen().getByRole("radiogroup", { name: "Lista de conversas" });
    expect(within(list).getByRole("radio", { name: "Detalhada" }).getAttribute("aria-checked")).toBe("true");
    // One control, no picture per choice: the sidebar beside it is the preview.
    expect(document.querySelector(".chat-look__list-rows")).toBeNull();
    await click(within(list).getByRole("radio", { name: "Compacta" }));
    expect(state.calls).toContainEqual({ method: "orgs.setChatPrefs", args: [ORG_ID, { listStyle: "compact" }] });
    expect(nav().dataset.list).toBe("compact");
  });
});

describe("where the agents are listed", () => {
  test("with the people by default; apart, Agentes holds the ones in no sector and each sector has its part", async () => {
    const state = team({ agentList: "sections" });
    state.agentGroups = [{ id: "g-1", name: "Produto", agentIds: [ADA_ID] }];
    await go(state);
    const part = (id: string) => nav().querySelector(`[data-section="${id}"]`) as HTMLElement | null;
    expect(part("agents")?.querySelector(`[data-agent-row="${ATLAS_ID}"]`)).not.toBeNull();
    expect(within(part("agents") as HTMLElement).getByRole("button", { name: "Criar agente" })).toBeTruthy();
    const sector = part("sector") as HTMLElement;
    expect(within(sector).getByRole("button", { name: "Produto" })).toBeTruthy();
    expect(sector.querySelector(`[data-agent-row="${ADA_ID}"]`)).not.toBeNull();
    const people = part("people") as HTMLElement;
    expect(people.querySelector("[data-agent-row]")).toBeNull();
    expect(within(people).getByRole("link", { name: /João/ })).toBeTruthy();
    expect(within(people).queryByRole("button", { name: "Criar agente" })).toBeNull();
  });

  test("apart, Só conversas recentes filters the agents too, and its choice is on Agentes' ⋯", async () => {
    const state = team({ agentList: "sections" });
    state.sidebarView = { agentSort: "workspace", pins: null, dms: "recent" };
    await go(state);
    const part = (id: string) => nav().querySelector(`[data-section="${id}"]`) as HTMLElement;
    // Ada wrote; Atlas never did.
    expect(part("agents").querySelector(`[data-agent-row="${ADA_ID}"]`)).not.toBeNull();
    expect(part("agents").querySelector(`[data-agent-row="${ATLAS_ID}"]`)).toBeNull();
    const agents = await openMenu("Opções de Agentes");
    expect(within(agents).queryByRole("menuitemcheckbox")).toBeNull();
    expect(within(agents).getByRole("menuitemradio", { name: "Só conversas recentes" })).toBeTruthy();
    await act(async () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" }));
    await settle(2);
    const people = await openMenu("Opções de Mensagens diretas");
    expect(within(people).queryByRole("menuitemcheckbox")).toBeNull();
  });

  test("Aparência › Barra lateral switches it, saved with the other chat choices", async () => {
    const state = team();
    await renderApp(`/org/${ORG_ID}/settings/appearance`, { api: createFakeApi(state) });
    await settle(8);
    expect(nav().querySelector('[data-section="agents"]')).toBeNull();
    const agents = screen().getByRole("radiogroup", { name: "Agentes na lista" });
    expect(within(agents).getByRole("radio", { name: "Com as pessoas" }).getAttribute("aria-checked")).toBe("true");
    await click(within(agents).getByRole("radio", { name: "Separados" }));
    expect(state.calls).toContainEqual({ method: "orgs.setChatPrefs", args: [ORG_ID, { agentList: "sections" }] });
    expect(nav().querySelector('[data-section="agents"]')).not.toBeNull();
  });

  test("Mensagens diretas' ⋯ has the same choice: Separados lists them apart, and Agentes' ⋯ puts them back", async () => {
    const state = team();
    state.agentGroups = [{ id: "g-1", name: "Produto", agentIds: [ADA_ID] }];
    await go(state);
    const part = (id: string) => nav().querySelector(`[data-section="${id}"]`) as HTMLElement | null;
    expect(part("agents")).toBeNull();
    const people = await openMenu("Opções de Mensagens diretas");
    expect(within(people).getByRole("menuitemradio", { name: "Com as pessoas" }).getAttribute("aria-checked")).toBe(
      "true",
    );
    await click(within(people).getByRole("menuitemradio", { name: "Separados" }));
    expect(state.calls).toContainEqual({ method: "orgs.setChatPrefs", args: [ORG_ID, { agentList: "sections" }] });
    expect(part("agents")?.querySelector(`[data-agent-row="${ATLAS_ID}"]`)).not.toBeNull();
    expect(part("sector")?.querySelector(`[data-agent-row="${ADA_ID}"]`)).not.toBeNull();
    expect(part("people")?.querySelector("[data-agent-row]")).toBeNull();
    const agents = await openMenu("Opções de Agentes");
    expect(within(agents).getByRole("menuitemradio", { name: "Separados" }).getAttribute("aria-checked")).toBe("true");
    await click(within(agents).getByRole("menuitemradio", { name: "Com as pessoas" }));
    expect(state.calls).toContainEqual({ method: "orgs.setChatPrefs", args: [ORG_ID, { agentList: "dms" }] });
    expect(part("agents")).toBeNull();
    expect(part("sector")).toBeNull();
    expect(part("people")?.querySelector(`[data-agent-row="${ADA_ID}"]`)).not.toBeNull();
  });

  test("Mensagens diretas' ⋯ opens the page of everything unread", async () => {
    const { router } = await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(team()) });
    await settle(8);
    const menu = await openMenu("Opções de Mensagens diretas");
    await click(within(menu).getByRole("menuitem", { name: "Não lidas" }));
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/unreads`);
  });

  test("a personal workspace opens it from Mensagens diretas' menu and, with nobody else in it, the sidebar's", async () => {
    for (const alone of [false, true]) {
      const state = team();
      const org = state.me?.organizations[0];
      if (org) org.mode = "personal";
      if (alone) state.members = state.members.filter((m) => m.userId === state.me?.user.id);
      const { router } = await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(state) });
      await settle(8);
      const head = within(nav()).queryByRole("button", { name: "Mensagens diretas" });
      expect(head === null).toBe(alone);
      await act(async () => fireEvent.contextMenu(head ?? (nav().querySelector(".sidebar__agents-plain") as Element)));
      await settle(2);
      await click(screen().getByRole("menuitem", { name: "Não lidas" }));
      expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/unreads`);
      cleanup();
    }
  });

  test("a personal workspace has the same choice: apart, its list keeps the agents in no sector and each sector has its part", async () => {
    const state = team();
    const org = state.me?.organizations[0];
    if (org) org.mode = "personal";
    state.agentGroups = [{ id: "g-1", name: "Produto", agentIds: [ADA_ID] }];
    await renderApp(`/org/${ORG_ID}/settings/appearance`, { api: createFakeApi(state) });
    await settle(8);
    expect(nav().querySelector('[data-section="sector"]')).toBeNull();
    const agents = screen().getByRole("radiogroup", { name: "Agentes na lista" });
    await click(within(agents).getByRole("radio", { name: "Separados" }));
    expect(state.calls).toContainEqual({ method: "orgs.setChatPrefs", args: [ORG_ID, { agentList: "sections" }] });
    const sector = nav().querySelector('[data-section="sector"]') as HTMLElement;
    expect(within(sector).getByRole("button", { name: "Produto" })).toBeTruthy();
    expect(sector.querySelector(`[data-agent-row="${ADA_ID}"]`)).not.toBeNull();
    const plain = nav().querySelector(".sidebar__agents-plain") as HTMLElement;
    expect(plain.querySelector(`[data-agent-row="${ATLAS_ID}"]`)).not.toBeNull();
    expect(plain.querySelector(`[data-agent-row="${ADA_ID}"]`)).toBeNull();
  });
});

describe("the sidebar's width", () => {
  test("the handle on its edge: arrows change it a step and keep it, a double click gives back the default", async () => {
    await go(team());
    const grip = within(nav()).getByRole("separator", { name: "Largura da barra lateral" });
    expect(grip.getAttribute("aria-valuemin")).toBe("272");
    expect(grip.getAttribute("aria-valuemax")).toBe("480");
    await act(async () => fireEvent.keyDown(grip, { key: "End" }));
    await settle(2);
    expect(nav().style.getPropertyValue("--sidebar-w")).toBe("480px");
    expect(localStorage.getItem(`${STORAGE_KEYS.sidebarWidth}.u-walter.${ORG_ID}`)).toBe("480");
    await act(async () => fireEvent.doubleClick(grip));
    await settle(2);
    expect(nav().style.getPropertyValue("--sidebar-w")).toBe("");
    expect(localStorage.getItem(`${STORAGE_KEYS.sidebarWidth}.u-walter.${ORG_ID}`)).toBeNull();
  });

  test("shrunk to its column, a team's sidebar keeps the conversations under the tools, and no handle", async () => {
    await go(team());
    await click(within(nav()).getByRole("button", { name: "Minimizar barra lateral" }));
    expect(nav().getAttribute("data-rail")).toBe("true");
    const column = within(nav()).getByRole("toolbar", { name: "Ferramentas" });
    const list = column.querySelector(".sidebar__col-list") as HTMLElement;
    expect(
      list.querySelector(`[data-agent-row="${ADA_ID}"] a[href="/org/${ORG_ID}/dm/agent/${ADA_ID}"]`),
    ).not.toBeNull();
    expect(within(list).getByRole("link", { name: /general/ })).toBeTruthy();
    expect(within(list).getByText("2 mensagens não lidas")).toBeTruthy();
    expect(list.querySelector(`[data-agent-row="${ADA_ID}"] .sidebar__face-count`)?.textContent).toBe("2");
    expect(within(nav()).queryByRole("separator", { name: "Largura da barra lateral" })).toBeNull();
    // Back as it was: the collapse is remembered for the next screens.
    await click(within(nav()).getByRole("button", { name: "Expandir barra lateral" }));
    expect(nav().getAttribute("data-rail")).toBe("false");
  });
});
