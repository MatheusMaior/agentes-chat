import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { COMPACT_QUERY, PHONE_QUERY } from "@/components/NavDrawer";
import { createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { createFakeAuth } from "./fake-auth";
import { renderApp, screen, settle } from "./render";

/* The account button at the foot of the sidebar: a menu laid over it (the button's look its last row), my status in a
   menu beside it. */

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
/** The menu's head: the button's own look, laid on the button (Menu `head`). */
const headOf = (menu: HTMLElement) => menu.querySelector<HTMLElement>(":scope > [data-menu-head]");
const statusCalls = (state: ReturnType<typeof seedState>) =>
  state.calls.filter((c) => c.method === "orgs.setStatus").map((c) => c.args);

describe("the account menu", () => {
  test("a status arriving while the menu is open updates both rows without moving keyboard focus", async () => {
    const api = createFakeApi(seedState());
    const pending = Promise.withResolvers<void>();
    const people = api.orgs.people;
    api.orgs.people = async (orgId) => {
      await pending.promise;
      return people(orgId);
    };
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(6);
    const row = account();
    const menu = await openMenu();
    const focused = within(menu).getByRole("menuitem", { name: "Definir status" });
    expect(document.activeElement === focused).toBe(true);
    for (const el of [row, headOf(menu)]) {
      expect(el?.querySelector(".sidebar__user-name")?.textContent).toBe("Walter");
      expect(el?.querySelector(".sidebar__user-name.ac-captop")).toBeNull();
      expect(el?.querySelector(".sidebar__user-line")).toBeNull();
    }

    await act(async () => pending.resolve());
    await settle(6);
    for (const el of [row, headOf(menu)]) {
      expect(el?.querySelector(".sidebar__user-name.ac-captop")?.textContent).toBe("Walter");
      expect(el?.querySelector(".sidebar__user-line")?.textContent).toBe("Disponível");
    }
    expect(document.activeElement === focused).toBe(true);
  });

  test("Enter opens it over the row: five items, then the row's own look; Esc closes it and focus is back on the row", async () => {
    await go();
    const row = account();
    expect(row.getAttribute("aria-haspopup")).toBe("menu");
    const menu = await openMenu();
    expect(row.getAttribute("aria-expanded")).toBe("true");
    expect(names(within(menu).getAllByRole("menuitem"))).toEqual([
      "Definir status",
      "Editar perfil",
      "Configurações",
      "Abrir em outro dispositivo",
      "Sair",
    ]);
    // The row's look, last: it opens up and lies on the row, my face, my name and how I appear as the row has them.
    const head = headOf(menu);
    expect(menu.lastElementChild).toBe(head);
    expect(head?.querySelector(".sidebar__user-name.ac-captop")?.textContent).toBe("Walter");
    expect(head?.querySelector(".sidebar__user-line")?.textContent).toBe("Disponível");
    expect(head?.querySelector(".ac-presence")?.getAttribute("data-presence")).toBe("online");
    // For the eyes only: no copy of me for a screen reader, the row says who I am.
    expect(head?.getAttribute("aria-hidden")).toBe("true");
    expect(document.activeElement?.textContent).toBe("Definir status");
    await press("ArrowDown");
    expect(document.activeElement?.textContent).toBe("Editar perfil");
    await press("Escape");
    expect(screen().queryByRole("menu")).toBeNull();
    expect(document.activeElement === row).toBe(true);
  });

  test("pressing the row again closes the menu and brings focus back to the account", async () => {
    await go();
    const row = account();
    const head = headOf(await openMenu()) as HTMLElement;
    await act(async () => fireEvent.pointerDown(head, { button: 0 }));
    await settle(4);
    expect(screen().queryByRole("menu")).toBeNull();
    expect(document.activeElement === row).toBe(true);
  });

  test("Chat with us and Send feedback are in it, before Sair, and nowhere else in the sidebar", async () => {
    await go(
      seedState({
        authConfig: { feedback: true, supportChat: { url: "https://chat.example.com", websiteToken: "t" } },
      }),
    );
    const nav = document.getElementById("app-nav") as HTMLElement;
    expect(within(nav).queryByText("Fale com a gente")).toBeNull();
    expect(within(nav).queryByText("Enviar feedback")).toBeNull();
    expect(within(nav).queryByText("Beta")).toBeNull();
    const menu = await openMenu();
    expect(names(within(menu).getAllByRole("menuitem")).slice(-3)).toEqual([
      "Fale com a gente",
      "Enviar feedback",
      "Sair",
    ]);
    await click(within(menu).getByRole("menuitem", { name: "Enviar feedback" }));
    expect(screen().getByRole("dialog", { name: "O que faltou, quebrou ou incomodou?" })).toBeTruthy();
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
    expect(account().querySelector(".sidebar__user-line")?.textContent).toBe("Ocupado");
    expect(account().querySelector(".ac-presence")?.getAttribute("data-presence")).toBe("busy");
    expect(screen().getByText("Você aparece como ocupado")).toBeTruthy();
    await click(within(await openStatus()).getByRole("menuitemradio", { name: "Ocupado" }));
    expect(statusCalls(state)).toHaveLength(1);
  });

  test("with a line: it is under my name on the row's look, and what I'm up to opens it to change", async () => {
    const state = seedState();
    state.statuses = new Map([
      ["u-walter", { availability: "busy", status: { text: "Em reunião", emoji: "📅", until: null } }],
    ]);
    await go(state);
    const menu = await openMenu();
    expect(headOf(menu)?.querySelector(".sidebar__user-line")?.textContent).toBe("📅Em reunião");
    expect(headOf(menu)?.querySelector(".ac-presence")?.getAttribute("data-presence")).toBe("busy");
    // The first row.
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

  test("Editar perfil opens my profile over the page, on my @; closing it, focus is back on the row", async () => {
    const { router } = await go();
    const row = account();
    await click(within(await openMenu()).getByRole("menuitem", { name: "Editar perfil" }));
    const dialog = screen().getByRole("dialog", { name: "Seu perfil neste workspace" });
    expect(document.activeElement === within(dialog).getByLabelText("Seu nome")).toBe(true);
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/c/${ENG_ID}`);
    await click(within(dialog).getByRole("button", { name: "Cancelar" }));
    expect(screen().queryByRole("dialog")).toBeNull();
    expect(document.activeElement === row).toBe(true);
  });

  test("a long name: the row says it whole in its tip when cut, and its look on the menu shows it too", async () => {
    const long = "Maria Eduarda Albuquerque de Vasconcelos Figueiredo";
    const state = seedState();
    const walter = state.members.find((m) => m.userId === "u-walter");
    if (walter) Object.assign(walter, { name: long, handle: "maria.eduarda.vasconcelos.figueiredo" });
    if (state.me) state.me.user.name = long;
    await go(state);
    const name = account().querySelector(".sidebar__user-name");
    expect(name?.textContent).toBe(long);
    expect(name?.hasAttribute("data-tip-whole")).toBe(true);
    expect(headOf(await openMenu())?.querySelector(".sidebar__user-name")?.textContent).toBe(long);
  });

  test("my name is in my profile: one Salvar saves it, and the directory shows it at once", async () => {
    const state = seedState();
    const { authCalls } = await go(state);
    const me = state.me;
    await click(within(await openMenu()).getByRole("menuitem", { name: "Editar perfil" }));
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
    await click(within(await openMenu()).getByRole("menuitem", { name: "Editar perfil" }));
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
    expect(names(within(menu).getAllByRole("menuitem"))).toEqual([
      "Definir status",
      "Editar perfil",
      "Configurações",
      "Abrir em outro dispositivo",
      "Sair",
    ]);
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
