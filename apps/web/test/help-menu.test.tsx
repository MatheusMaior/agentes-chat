import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/* Help (ADR 0160 addendum of 2026-12-19): a "?" tile at the tool column's foot over my face, its menu with the ways
   to reach us and the docs; the same in Go to for "ajuda", "suporte", "contato"… */

let restoreOpen: (() => void) | null = null;
afterEach(() => {
  cleanup();
  restoreOpen?.();
  restoreOpen = null;
});

const SUPPORT = { feedback: true, supportChat: { url: "https://chat.example.com", websiteToken: "t" } };
const nav = () => document.getElementById("app-nav") as HTMLElement;
const go = async (state = seedState({ authConfig: SUPPORT })) => {
  const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
  await settle(6);
  return r;
};
const press = async (el: Element, key: string) => {
  await act(async () => {
    fireEvent.keyDown(el, { key });
    fireEvent.keyUp(el, { key });
  });
  await settle(4);
};
/** Help's menu, opened from the keyboard (Radix menus open so here). */
const openHelp = async () => {
  const help = within(nav()).getByRole("button", { name: "Ajuda" });
  help.focus();
  await press(help, "Enter");
  return screen().getByRole("menu", { name: "Ajuda" });
};
const itemsOf = (menu: HTMLElement) =>
  within(menu)
    .getAllByRole("menuitem")
    .map((el) => el.textContent);

describe("Help in a team's workspace", () => {
  test("at the tool column's foot, under a line after the collapse: Help, then my face last; no card under the list", async () => {
    await go();
    const col = nav().querySelector(".sidebar__col") as HTMLElement;
    const tail = [...col.children].slice(-4);
    expect(tail.map((el) => el.getAttribute("aria-label") ?? el.tagName)).toEqual([
      "Minimizar barra lateral",
      "HR",
      "Ajuda",
      "Conta: Walter · Disponível",
    ]);
    expect(tail[2]?.getAttribute("title")).toBe("Ajuda");
    // Out of a call the list's column ends on the list: no card of mine, no microphone, no gear.
    expect(nav().querySelector(".sidebar__main .ac-voice-conn, .sidebar__main .sidebar__tile")).toBeNull();
  });

  test("its menu: Fale conosco, Central de ajuda, Enviar feedback, then Novidades under a line", async () => {
    await go();
    const menu = await openHelp();
    expect(itemsOf(menu)).toEqual(["Fale conosco", "Central de ajuda", "Enviar feedback", "Novidades"]);
    expect(menu.querySelectorAll('[role="separator"]')).toHaveLength(1);
  });

  test("without a support chat or feedback here: Contact us still (it says who to ask), the docs and what's new", async () => {
    await go(seedState());
    expect(itemsOf(await openHelp())).toEqual(["Fale conosco", "Central de ajuda", "Novidades"]);
    cleanup();
    // The server on this computer: nobody else to ask, so no Contact us.
    await go(seedState({ authConfig: { workspaceComputer: true } }));
    expect(itemsOf(await openHelp())).toEqual(["Central de ajuda", "Novidades"]);
  });

  test("Central de ajuda and Novidades open the site's pages in the person's language, in a new tab", async () => {
    const opened: unknown[][] = [];
    const real = window.open;
    restoreOpen = () => {
      window.open = real;
    };
    window.open = ((...args: unknown[]) => {
      opened.push(args);
      return null;
    }) as typeof window.open;
    await go();
    await act(async () =>
      fireEvent.click(within(await openHelp()).getByRole("menuitem", { name: "Central de ajuda" })),
    );
    await settle(4);
    await act(async () => fireEvent.click(within(await openHelp()).getByRole("menuitem", { name: "Novidades" })));
    await settle(4);
    expect(opened).toEqual([
      ["https://agentes.chat/pt/docs", "_blank", "noopener"],
      ["https://agentes.chat/pt/atualizacoes", "_blank", "noopener"],
    ]);
  });

  test("Enviar feedback opens the form once the menu is gone", async () => {
    await go();
    await act(async () => fireEvent.click(within(await openHelp()).getByRole("menuitem", { name: "Enviar feedback" })));
    await settle(6);
    expect(screen().queryByRole("menu")).toBeNull();
    expect(screen().getByRole("dialog", { name: "O que faltou, quebrou ou incomodou?" })).toBeTruthy();
  });

  test("collapsed to the rail, Help and my face stay at the column's foot", async () => {
    await go();
    const toggle = () => within(nav()).getByRole("button", { name: /barra lateral$/ });
    await act(async () => fireEvent.click(toggle()));
    await settle(2);
    try {
      expect(nav().getAttribute("data-rail")).toBe("true");
      const col = nav().querySelector(".sidebar__col") as HTMLElement;
      expect(within(col).getByRole("button", { name: "Ajuda" })).toBeTruthy();
      expect(within(col).getByRole("button", { name: /^Conta: / })).toBeTruthy();
      expect(itemsOf(await openHelp())).toContain("Fale conosco");
    } finally {
      // The rail is kept for the whole page: back to the full sidebar for the other tests.
      await press(document.activeElement ?? document.body, "Escape");
      await act(async () => fireEvent.click(toggle()));
    }
  });
});

describe("Help in Go to", () => {
  const search = async (palette: HTMLElement, value: string) => {
    await act(async () => fireEvent.change(palette, { target: { value } }));
    await settle(2);
    const list = screen().getByRole("listbox", { name: "Resultados" });
    return [...list.querySelectorAll(".ac-menu__heading")].map((el) => el.textContent);
  };

  test("not on the open palette; typing ajuda, suporte or contato finds the Help group", async () => {
    await go();
    await act(async () => fireEvent.keyDown(window, { key: "k", metaKey: true }));
    await settle(4);
    const palette = screen().getByRole("combobox", { name: "Ir para, ou pedir a um agente" });
    const list = screen().getByRole("listbox", { name: "Resultados" });
    expect([...list.querySelectorAll(".ac-menu__heading")].map((el) => el.textContent)).not.toContain("Ajuda");
    for (const word of ["ajuda", "suporte", "contato"]) {
      expect({ word, help: (await search(palette, word)).includes("Ajuda") }).toEqual({ word, help: true });
    }
    const options = within(screen().getByRole("listbox", { name: "Resultados" })).getAllByRole("option");
    const help = options.filter((o) =>
      ["Fale conosco", "Central de ajuda", "Enviar feedback", "Novidades"].some((l) => o.textContent?.includes(l)),
    );
    expect(help).toHaveLength(4);
  });

  test("Fale conosco there opens the chat's panel", async () => {
    const r = await go();
    await act(async () => fireEvent.keyDown(window, { key: "k", metaKey: true }));
    await settle(4);
    const palette = screen().getByRole("combobox", { name: "Ir para, ou pedir a um agente" });
    await act(async () => fireEvent.change(palette, { target: { value: "fale conosco" } }));
    await settle(2);
    const option = within(screen().getByRole("listbox", { name: "Resultados" }))
      .getAllByRole("option")
      .find((o) => o.textContent?.includes("Fale conosco")) as HTMLElement;
    await act(async () => fireEvent.click(option));
    await settle(6);
    expect(r.router.state.location.search).toMatchObject({ support: "chat" });
  });
});

describe("Help in a personal workspace", () => {
  test("beside the Settings gear at the bottom, the same menu", async () => {
    const state = seedState({ authConfig: SUPPORT });
    const org = state.me?.organizations[0];
    if (org) org.mode = "personal";
    await go(state);
    const line = nav().querySelector(".sidebar__gearline") as HTMLElement;
    expect(within(line).getByRole("button", { name: "Ajuda" })).toBeTruthy();
    expect(itemsOf(await openHelp())).toEqual(["Fale conosco", "Central de ajuda", "Enviar feedback", "Novidades"]);
  });
});
