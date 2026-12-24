import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { COMPACT_QUERY, PHONE_QUERY } from "@/components/NavDrawer";
import { createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { createFakeAuth } from "./fake-auth";
import { renderApp, screen, settle } from "./render";

/* The account tile at the foot of a team's tool column: my face, its menu on its right with me on top (my profile opens
   from there), my status in a menu beside it. */

/** A phone: the drawer and inline submenus (the rest goes to the real `matchMedia`). */
let restore: (() => void) | null = null;
function onPhone() {
  const real = window.matchMedia.bind(window);
  window.matchMedia = ((query: string) =>
    query === COMPACT_QUERY || query === PHONE_QUERY
      ? ({
          matches: true,
          media: query,
          onchange: null,
          addEventListener: () => {},
          removeEventListener: () => {},
          addListener: () => {},
          removeListener: () => {},
          dispatchEvent: () => false,
        } as unknown as MediaQueryList)
      : real(query)) as typeof window.matchMedia;
  restore = () => {
    window.matchMedia = real;
  };
}

afterEach(() => {
  cleanup();
  restore?.();
  restore = null;
});

const go = async (state = seedState()) => {
  const fake = createFakeAuth();
  // As the server: after signing out, no session, no one.
  const signOut = fake.auth.signOut;
  fake.auth.signOut = async () => {
    await signOut();
    state.me = null;
  };
  // As the server: the account's name is its member's name in every workspace.
  const updateName = fake.auth.updateName;
  fake.auth.updateName = async (name) => {
    const result = await updateName(name);
    if (state.me) state.me.user.name = name;
    for (const m of state.members) if (m.userId === state.me?.user.id) m.name = name;
    return result;
  };
  const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state), auth: fake.auth });
  await settle(6);
  return { ...r, state, authCalls: fake.calls };
};
const account = () => screen().getByRole("button", { name: /^Conta: / });
const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(4);
};
/** Radix menus open from the keyboard here (a pointer press, not a click, opens them with a mouse). */
const press = async (k: string, el = document.activeElement ?? document.body) => {
  await act(async () => {
    fireEvent.keyDown(el, { key: k });
    fireEvent.keyUp(el, { key: k });
  });
  await settle(2);
};
const openMenu = async () => {
  await act(async () => account().focus());
  await press("Enter", account());
  return screen().getAllByRole("menu")[0] as HTMLElement;
};
/** "Definir status" → its menu beside (→ from the item). */
const openStatus = async () => {
  const menu = await openMenu();
  within(menu).getByRole("menuitem", { name: "Definir status" }).focus();
  await press("ArrowRight");
  return screen().getAllByRole("menu")[1] as HTMLElement;
};
const names = (els: HTMLElement[]) => els.map((el) => el.getAttribute("aria-label") ?? el.textContent);
/** My row, the menu's first: my face, my name and my line (or how I appear). */
const meRow = (menu: HTMLElement) => within(menu).getAllByRole("menuitem")[0] as HTMLElement;
const nameOf = (row: HTMLElement) => row.querySelector(".ac-menu__label > span:first-child")?.textContent;
const lineOf = (row: HTMLElement) => row.querySelector(".ac-menu__desc")?.textContent ?? null;
/** Every item after my row. */
const items = (menu: HTMLElement) => names(within(menu).getAllByRole("menuitem")).slice(1);
const statusCalls = (state: ReturnType<typeof seedState>) =>
  state.calls.filter((c) => c.method === "orgs.setStatus").map((c) => c.args);

describe("the account menu", () => {
  test("a status arriving while the menu is open updates my face's name and my row without moving keyboard focus", async () => {
    const api = createFakeApi(seedState());
    const pending = Promise.withResolvers<void>();
    const people = api.orgs.people;
    api.orgs.people = async (orgId) => {
      await pending.promise;
      return people(orgId);
    };
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(6);
    const tile = account();
    const menu = await openMenu();
    const focused = meRow(menu);
    expect(document.activeElement === focused).toBe(true);
    expect(tile.getAttribute("aria-label")).toBe("Conta: Walter");
    expect(nameOf(focused) ?? focused.querySelector(".ac-menu__label")?.textContent).toBe("Walter");
    expect(lineOf(focused)).toBeNull();

    await act(async () => pending.resolve());
    await settle(6);
    expect(tile.getAttribute("aria-label")).toBe("Conta: Walter · Disponível");
    expect(nameOf(meRow(menu))).toBe("Walter");
    expect(lineOf(meRow(menu))).toBe("Disponível");
    expect(document.activeElement === meRow(menu)).toBe(true);
  });

  test("Enter opens it: me first (face, name, how I appear), then four items; Esc closes it and focus is back on my face", async () => {
    await go();
    const tile = account();
    expect(tile.getAttribute("aria-haspopup")).toBe("menu");
    // My face alone, a tile of the tool column, my name and how I appear in its tip.
    expect(tile.closest(".sidebar__col")).toBeTruthy();
    expect(tile.getAttribute("title")).toBe("Walter · Disponível");
    expect(tile.querySelector(".ac-presence")?.getAttribute("data-presence")).toBe("online");
    const menu = await openMenu();
    expect(tile.getAttribute("aria-expanded")).toBe("true");
    // No copy of the tile laid over it: the menu opens beside it.
    expect(menu.querySelector("[data-menu-head]")).toBeNull();
    const me = meRow(menu);
    expect(nameOf(me)).toBe("Walter");
    expect(lineOf(me)).toBe("Disponível");
    expect(me.querySelector(".ac-presence")?.getAttribute("data-presence")).toBe("online");
    expect(items(menu)).toEqual(["Definir status", "Configurações", "Abrir em outro dispositivo", "Sair"]);
    expect(document.activeElement === me).toBe(true);
    await press("ArrowDown");
    expect(document.activeElement?.textContent).toBe("Definir status");
    await press("Escape");
    expect(screen().queryByRole("menu")).toBeNull();
    expect(document.activeElement === tile).toBe(true);
  });

  test("Fale conosco and Enviar feedback are not in it (the Help menu has them)", async () => {
    await go(
      seedState({
        authConfig: { feedback: true, supportChat: { url: "https://chat.example.com", websiteToken: "t" } },
      }),
    );
    const menu = await openMenu();
    expect(items(menu)).toEqual(["Definir status", "Configurações", "Abrir em outro dispositivo", "Sair"]);
  });

  test("Definir status: → opens how I appear (mine checked) and what I'm up to, ← goes back to the item", async () => {
    await go();
    const status = await openStatus();
    const radios = within(status).getAllByRole("menuitemradio");
    expect(names(radios)).toEqual(["Online", "Ausente", "Ocupado", "Fora do escritório", "Oculto"]);
    expect(radios.map((r) => r.getAttribute("aria-checked"))).toEqual(["true", "false", "false", "false", "false"]);
    // Each choice with its badge, drawn as on my face.
    expect(radios.map((r) => r.querySelector(".ac-presence")?.getAttribute("data-presence"))).toEqual([
      "online",
      "away",
      "busy",
      "out",
      "hidden",
    ]);
    expect(within(status).getByRole("menuitem", { name: "O que você está fazendo?" })).toBeTruthy();
    expect(document.activeElement?.textContent).toBe("Online");
    await press("ArrowLeft");
    expect(screen().getAllByRole("menu")).toHaveLength(1);
    expect(document.activeElement?.textContent).toBe("Definir status");
  });

  test("picking Ocupado saves it: my row and its badge say so, and how I appear is told; mine again sends nothing", async () => {
    const { state } = await go();
    await click(within(await openStatus()).getByRole("menuitemradio", { name: "Ocupado" }));
    expect(statusCalls(state)).toEqual([[ORG_ID, { availability: "busy" }]]);
    expect(screen().queryByRole("menu")).toBeNull();
    expect(account().getAttribute("aria-label")).toBe("Conta: Walter · Ocupado");
    expect(account().querySelector(".ac-presence")?.getAttribute("data-presence")).toBe("busy");
    expect(screen().getByText("Você aparece como ocupado")).toBeTruthy();
    await click(within(await openStatus()).getByRole("menuitemradio", { name: "Ocupado" }));
    expect(statusCalls(state)).toHaveLength(1);
  });

  test("with a line: it is under my name on my row, and what I'm up to opens it to change", async () => {
    const state = seedState();
    state.statuses = new Map([
      ["u-walter", { availability: "busy", status: { text: "Em reunião", emoji: "📅", until: null } }],
    ]);
    await go(state);
    const menu = await openMenu();
    expect(lineOf(meRow(menu))).toBe("📅Em reunião");
    expect(meRow(menu).querySelector(".ac-presence")?.getAttribute("data-presence")).toBe("busy");
    await press("ArrowDown");
    await press("ArrowRight");
    const status = screen().getAllByRole("menu")[1] as HTMLElement;
    expect(within(status).getByRole("menuitemradio", { name: "Ocupado" }).getAttribute("aria-checked")).toBe("true");
    await click(within(status).getByRole("menuitem", { name: "O que você está fazendo?" }));
    const dialog = screen().getByRole("dialog", { name: "Definir status" });
    expect(within(dialog).getByRole<HTMLInputElement>("textbox", { name: "O que você está fazendo?" }).value).toBe(
      "Em reunião",
    );
  });

  test("Abrir em outro dispositivo, one click from the name: its dialog over the page, with a code made for it", async () => {
    const { router, state } = await go();
    await click(within(await openMenu()).getByRole("menuitem", { name: "Abrir em outro dispositivo" }));
    // Its dialog loads when first asked for.
    await settle(6);
    expect(screen().getByRole("dialog", { name: "Abrir em outro dispositivo" })).toBeTruthy();
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/c/${ENG_ID}`);
    expect(state.calls.filter((c) => c.method === "account.phoneSignIn")).toHaveLength(1);
  });

  test("my row opens my profile over the page, on my @; closing it, focus is back on my face", async () => {
    const { router } = await go();
    const row = account();
    await click(meRow(await openMenu()));
    const dialog = screen().getByRole("dialog", { name: "Seu perfil neste workspace" });
    expect(document.activeElement === within(dialog).getByLabelText("Seu nome")).toBe(true);
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/c/${ENG_ID}`);
    await click(within(dialog).getByRole("button", { name: "Cancelar" }));
    expect(screen().queryByRole("dialog")).toBeNull();
    expect(document.activeElement === row).toBe(true);
  });

  test("a long name: my face's tip says it whole, and my row in the menu shows it too", async () => {
    const long = "Maria Eduarda Albuquerque de Vasconcelos Figueiredo";
    const state = seedState();
    const walter = state.members.find((m) => m.userId === "u-walter");
    if (walter) Object.assign(walter, { name: long, handle: "maria.eduarda.vasconcelos.figueiredo" });
    if (state.me) state.me.user.name = long;
    await go(state);
    expect(account().getAttribute("title")).toBe(`${long} · Disponível`);
    expect(nameOf(meRow(await openMenu()))).toBe(long);
  });

  test("my name is in my profile: one Salvar saves it, and the directory shows it at once", async () => {
    const state = seedState();
    const { authCalls } = await go(state);
    const me = state.me;
    await click(meRow(await openMenu()));
    const dialog = screen().getByRole("dialog", { name: "Seu perfil neste workspace" });
    const name = within(dialog).getByLabelText<HTMLInputElement>("Seu nome");
    expect(name.value).toBe(me?.user.name ?? "");
    await act(async () => fireEvent.change(name, { target: { value: "  Walter Lima " } }));
    await click(within(dialog).getByRole("button", { name: "Salvar" }));
    expect(authCalls.filter((c) => c.method === "updateName")).toEqual([
      { method: "updateName", args: ["Walter Lima"] },
    ]);
    expect(state.calls.filter((c) => c.method === "orgs.updateMe")).toHaveLength(1);
    expect(screen().queryByRole("dialog")).toBeNull();
    expect(account().getAttribute("aria-label")).toContain("Walter Lima");
  });

  test("an empty name can't be saved", async () => {
    const { authCalls, state } = await go();
    await click(meRow(await openMenu()));
    const dialog = screen().getByRole("dialog", { name: "Seu perfil neste workspace" });
    await act(async () => fireEvent.change(within(dialog).getByLabelText("Seu nome"), { target: { value: "   " } }));
    expect(within(dialog).getByText("Escreva seu nome.")).toBeTruthy();
    const save = within(dialog).getByRole<HTMLButtonElement>("button", { name: "Salvar" });
    expect(save.disabled).toBe(true);
    await act(async () => fireEvent.submit(save.closest("form") as HTMLFormElement));
    await settle(2);
    expect(authCalls.some((c) => c.method === "updateName")).toBe(false);
    expect(state.calls.some((c) => c.method === "orgs.updateMe")).toBe(false);
  });

  test("Configurações opens Sua conta in the settings", async () => {
    const { router } = await go();
    await click(within(await openMenu()).getByRole("menuitem", { name: "Configurações" }));
    await settle(4);
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/settings/account`);
    expect(screen().getByRole("heading", { level: 2, name: "Sua conta" })).toBeTruthy();
  });

  test("Sair signs out and goes to sign in", async () => {
    const { router, authCalls } = await go();
    await click(within(await openMenu()).getByRole("menuitem", { name: "Sair" }));
    await settle(4);
    expect(authCalls.map((c) => c.method)).toEqual(["signOut"]);
    expect(router.state.location.pathname).toBe("/login");
    expect(localStorage.getItem("agentes.signedOut")).toBe("1");
    localStorage.removeItem("agentes.signedOut");
  });

  test("on a phone status takes one row and opens its choices in place, with my current one checked", async () => {
    onPhone();
    const { state } = await go();
    await click(screen().getAllByRole("button", { name: "Abrir menu" })[0] as HTMLElement);
    const menu = await openMenu();
    expect(within(menu).queryByRole("menuitemradio")).toBeNull();
    expect(items(menu)).toEqual(["Definir status", "Configurações", "Abrir em outro dispositivo", "Sair"]);
    await click(within(menu).getByRole("menuitem", { name: "Definir status" }));
    expect(screen().getAllByRole("menu")).toHaveLength(1);
    const choices = within(within(menu).getByRole("group", { name: "Definir status" }));
    expect(names(choices.getAllByRole("menuitemradio"))).toEqual([
      "Online",
      "Ausente",
      "Ocupado",
      "Fora do escritório",
      "Oculto",
    ]);
    expect(choices.getByRole("menuitemradio", { name: "Online" }).getAttribute("aria-checked")).toBe("true");
    expect(choices.getByRole("menuitem", { name: "O que você está fazendo?" })).toBeTruthy();
    await click(choices.getByRole("menuitemradio", { name: "Ausente" }));
    expect(statusCalls(state)).toEqual([[ORG_ID, { availability: "away" }]]);
    expect(screen().queryByRole("menu")).toBeNull();
    expect(document.activeElement === account()).toBe(true);
  });
});
