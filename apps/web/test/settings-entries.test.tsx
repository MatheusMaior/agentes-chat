import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, LODI_ID, ORG_ID, seedState, withRightHand } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/* A team's settings: a short list of entries, each a page whose tabs are the sections it holds, the rest under
   Advanced. Every section keeps its address, which opens its entry on that tab. */

afterEach(() => cleanup());

type State = ReturnType<typeof seedState>;
const go = async (path: string, state: State = seedState()) => {
  const r = await renderApp(`/org/${ORG_ID}/${path}`, { api: createFakeApi(state) });
  await settle(6);
  return { ...r, state };
};
const nav = () => screen().getByRole("navigation", { name: "Seções das configurações" });
const rows = () => [...nav().querySelectorAll(".settings__link")].map((l) => l.lastChild?.textContent);
const marked = () => nav().querySelector('[aria-current="page"]')?.lastChild?.textContent;
/** The entry's own tab strip (IA e uso has tabs of its own inside, which are not sections). */
const STRIP = '.settings__body [role="tablist"]:not([aria-label="IA e uso"])';
const tabs = () => [...document.querySelectorAll(`${STRIP} [role="tab"]`)].map((t) => t.textContent);
const chosen = () => document.querySelector(`${STRIP} [role="tab"][aria-selected="true"]`)?.textContent;

describe("the list", () => {
  test("a self-hosted team's: eight entries with no group names, then Advanced, closed, with Devices under it", async () => {
    await go("settings", seedState({ authConfig: { cloud: false } }));
    expect(rows()).toEqual([
      "Sua conta",
      "Aparência",
      "Workspace",
      "Pessoas",
      "Cargos",
      "IA e uso",
      "Aplicativos",
      "Cofre",
      "Avançado",
    ]);
    expect(marked()).toBe("Workspace");
    const advanced = within(nav()).getByRole("button", { name: "Avançado" });
    expect(advanced.getAttribute("aria-expanded")).toBe("false");
    await act(async () => fireEvent.click(advanced));
    expect(rows().slice(9)).toEqual([
      "Quem aprova por mim",
      "Dispositivos",
      "Armazenamento",
      "Importar e exportar",
      "Auditoria",
      "Sobre o agentes.chat",
    ]);
  });

  test("on agentes.chat Cloud Devices is the last entry, and Advanced holds the rest", async () => {
    await go("settings", seedState({ authConfig: { cloud: true } }));
    expect(rows()).toEqual([
      "Sua conta",
      "Aparência",
      "Workspace",
      "Pessoas",
      "Cargos",
      "IA e uso",
      "Aplicativos",
      "Cofre",
      "Dispositivos",
      "Avançado",
    ]);
    await act(async () => fireEvent.click(within(nav()).getByRole("button", { name: "Avançado" })));
    expect(rows().slice(10)).toEqual(["Quem aprova por mim", "Armazenamento", "Importar e exportar", "Auditoria"]);
  });

  test("a member keeps the entries they open, each with only their tabs", async () => {
    const state = seedState({ authConfig: { cloud: true } });
    if (state.me?.organizations[0]) state.me.organizations[0].role = "member";
    await go("settings/connectors", state);
    expect(rows()).toEqual([
      "Sua conta",
      "Aparência",
      "Pessoas",
      "IA e uso",
      "Aplicativos",
      "Cofre",
      "Dispositivos",
      "Avançado",
    ]);
    expect(tabs()).toEqual([]);
  });

  test("⌘K finds the Vault by what it keeps, in any of the words people use for it", async () => {
    await go("home");
    await act(async () => fireEvent.keyDown(window, { key: "k", metaKey: true }));
    const palette = screen().getByRole("combobox", { name: "Ir para, ou pedir a um agente" });
    for (const word of ["senha", "login", "chave", "cofre", "vault", "password"]) {
      await act(async () => fireEvent.change(palette, { target: { value: word } }));
      const found = within(screen().getByRole("listbox", { name: "Resultados" })).getAllByRole("option");
      expect({ word, found: found.some((o) => o.textContent?.includes("Cofre")) }).toEqual({ word, found: true });
    }
  });
});

test("⌘K finds the Wiki, Threads and Unreads pages", async () => {
  await go("home");
  await act(async () => fireEvent.keyDown(window, { key: "k", metaKey: true }));
  const palette = screen().getByRole("combobox", { name: "Ir para, ou pedir a um agente" });
  for (const page of ["Wiki", "Threads", "Não lidas"]) {
    await act(async () => fireEvent.change(palette, { target: { value: page } }));
    const found = within(screen().getByRole("listbox", { name: "Resultados" })).getAllByRole("option");
    expect({ page, found: found.some((o) => o.textContent?.startsWith(`${page}página`)) }).toEqual({
      page,
      found: true,
    });
  }
});

describe("every old address opens its new home", () => {
  const homes: [section: string, entry: string, tab: string | undefined][] = [
    ["account", "Sua conta", "Perfil"],
    ["notifications", "Sua conta", "Notificações"],
    ["approvals", "Quem aprova por mim", undefined],
    ["apps", "Sua conta", "Apps de IA"],
    ["appearance", "Aparência", undefined],
    ["general", "Workspace", "Geral"],
    ["media", "Workspace", "GIFs e figurinhas"],
    ["voice", "Workspace", "Voz"],
    ["members", "Pessoas", "Membros"],
    ["invites", "Pessoas", "Convites"],
    ["roles", "Cargos", undefined],
    ["usage", "IA e uso", undefined],
    ["connectors", "Aplicativos", "Aplicativos"],
    ["vault", "Cofre", undefined],
    ["access", "Aplicativos", "Agentes e acesso"],
    ["devices", "Dispositivos", undefined],
    ["storage", "Armazenamento", undefined],
    ["import", "Importar e exportar", undefined],
    ["audit", "Auditoria", undefined],
    ["about", "Sobre o agentes.chat", undefined],
  ];
  for (const [section, entry, tab] of homes)
    test(`/settings/${section} → ${entry}${tab ? ` › ${tab}` : ""}`, async () => {
      const { router } = await go(`settings/${section}`, seedState({ authConfig: { cloud: false } }));
      expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/settings/${section}`);
      expect(marked()).toBe(entry);
      expect(chosen()).toBe(tab);
    });

  test("the tabs of an entry are its sections, and a tab opens that section's address", async () => {
    const { router } = await go("settings/account");
    expect(tabs()).toEqual(["Perfil", "Notificações", "Apps do agentes.chat", "Apps de IA"]);
    await act(async () => fireEvent.mouseDown(screen().getByRole("tab", { name: "Notificações" }), { button: 0 }));
    await settle(6);
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/settings/notifications`);
    expect(marked()).toBe("Sua conta");
    // The entry keeps its title over the tabs: only the tab changes.
    expect(document.querySelector(".settings__body .ac-pagehead h2")?.textContent).toBe("Sua conta");
    expect(screen().getByRole("tab", { name: "Notificações" }).getAttribute("aria-selected")).toBe("true");
  });

  test("billing stands under IA e uso: its own address opens that page, at it, and marks that entry", async () => {
    const state = seedState({ authConfig: { cloud: true, billingUrl: "https://billing.example.com" } });
    await go("settings/usage", state);
    expect(screen().getByRole("heading", { level: 2, name: "Plano e cobrança" })).toBeTruthy();
    cleanup();
    const scrolled: Element[] = [];
    const native = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    try {
      await go("settings/billing", state);
      // The entry marked is the page shown: IA e uso's, its Plano e cobrança brought into view.
      expect(marked()).toBe("IA e uso");
      expect(screen().getByRole("heading", { level: 2, name: "IA e uso" })).toBeTruthy();
      // The part: its card, named by the card's title.
      const part = screen().getAllByRole("region", { name: "Plano e cobrança" })[0] as HTMLElement;
      await settle(4);
      expect(scrolled).toContain(part);
    } finally {
      Element.prototype.scrollIntoView = native;
    }
  });

  test("AI accounts and Computers still open where they moved", async () => {
    for (const [old, now] of [
      ["keys", "usage"],
      ["computers", "devices"],
    ]) {
      const { router } = await go(`settings/${old}`);
      expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/settings/${now}`);
      cleanup();
    }
  });

  test("the right hand left the settings: its old address opens its own page, and no entry or tab names it", async () => {
    const { router } = await go("settings/right_hand", withRightHand(seedState()));
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/agents/${LODI_ID}`);
    cleanup();
    await go("settings/general", withRightHand(seedState()));
    await act(async () => fireEvent.click(within(nav()).getByRole("button", { name: "Avançado" })));
    expect(rows().join(" ")).not.toMatch(/Lodi|Braço direito/);
    expect(tabs().join(" ")).not.toMatch(/Lodi|Braço direito/);
  });
});
