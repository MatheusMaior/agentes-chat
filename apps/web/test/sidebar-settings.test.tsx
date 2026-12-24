import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

type DesktopWindow = { __agentesDesktop?: unknown; __TAURI_INTERNALS__?: unknown };
const win = () => window as unknown as DesktopWindow;
const nav = () => document.getElementById("app-nav") as HTMLElement;

afterEach(() => {
  cleanup();
  delete win().__agentesDesktop;
  delete win().__TAURI_INTERNALS__;
});

describe("Settings in a team's workspace: in my face's menu, no gear in the sidebar (ADR 0160 addendum of 2026-12-19)", () => {
  /** My face's menu, opened from the keyboard (Radix menus open so here). */
  const openMine = async () => {
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(seedState()) });
    await settle(8);
    const tile = screen().getByRole("button", { name: /^Conta: / });
    tile.focus();
    await act(async () => {
      fireEvent.keyDown(tile, { key: "Enter" });
      fireEvent.keyUp(tile, { key: "Enter" });
    });
    await settle(4);
    return screen().getAllByRole("menu")[0] as HTMLElement;
  };

  test("in a browser: no gear in the column or the list; my menu's Configurações, and no computer's", async () => {
    const menu = await openMine();
    expect(nav().querySelector(".sidebar__gear, .sidebar__settings")).toBeNull();
    expect(within(menu).getByRole("menuitem", { name: "Configurações" })).toBeTruthy();
    expect(within(menu).queryByRole("menuitem", { name: /^Este / })).toBeNull();
  });

  const inTheApp = (local: boolean) => {
    const asked: Record<string, unknown>[] = [];
    win().__agentesDesktop = { version: "0.20.0", settings: 1 };
    win().__TAURI_INTERNALS__ = {
      invoke: async (cmd: string, args: { request?: Record<string, unknown> }) => {
        if (cmd === "this_mac" && args?.request) asked.push(args.request);
        if (args?.request?.kind === "status") return { orgs: [], local };
        if (args?.request?.kind === "thisMacHealth") return { needs: 0, server: local };
        return {};
      },
    };
    return asked;
  };

  test("in the desktop app: this Mac's settings under Configurações, which the app opens", async () => {
    const asked = inTheApp(false);
    const menu = await openMine();
    const items = within(menu)
      .getAllByRole("menuitem")
      .map((el) => el.textContent);
    expect(items.slice(items.indexOf("Configurações"), items.indexOf("Configurações") + 2)).toEqual([
      "Configurações",
      "Este Mac",
    ]);
    await act(async () => fireEvent.click(within(menu).getByRole("menuitem", { name: "Este Mac" })));
    await settle(4);
    expect(asked).toContainEqual({ kind: "settings" });
  });

  test("on the server the app runs on this Mac, the same item says This server", async () => {
    inTheApp(true);
    const menu = await openMine();
    expect(within(menu).getByRole("menuitem", { name: "Este servidor" })).toBeTruthy();
    expect(within(menu).queryByRole("menuitem", { name: "Este Mac" })).toBeNull();
  });
});

describe("A personal workspace's search and settings (ADR 0159)", () => {
  const personal = () => {
    const state = seedState();
    const org = state.me?.organizations[0];
    if (org) org.mode = "personal";
    state.authConfig = { ...state.authConfig, feedback: true };
    return state;
  };
  const open = async () => {
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(personal()) });
    await settle(8);
  };

  test("a search field over the list, its first row the inbox, opens Go to", async () => {
    await open();
    const find = within(nav()).getByRole("button", { name: "Buscar" });
    expect(find.getAttribute("aria-keyshortcuts")).toBe("Control+K Meta+K");
    // Right over the list, whose first row is the inbox.
    expect(find.nextElementSibling?.classList.contains("sidebar__scroll")).toBe(true);
    const first = nav().querySelector(".sidebar__scroll a.sidebar__item");
    expect(first?.getAttribute("href")).toBe(`/org/${ORG_ID}/notifications`);
    let opened = 0;
    const count = () => opened++;
    window.addEventListener("agentes:palette", count);
    await act(async () => fireEvent.click(find));
    window.removeEventListener("agentes:palette", count);
    expect(opened).toBe(1);
  });

  test("Help and the Settings gear on a line of their own at the bottom, named in their tips; in a browser the gear opens the settings", async () => {
    await open();
    const line = nav().querySelector<HTMLElement>(".sidebar__gearline");
    // Out of a call, Help and the gear alone on their line (no microphone or sound).
    expect([...(line?.querySelectorAll("a, button") ?? [])].map((el) => el.getAttribute("aria-label"))).toEqual([
      "Ajuda",
      "Configurações",
    ]);
    const gear = line?.querySelector<HTMLElement>(".sidebar__gear") ?? null;
    expect(gear?.tagName).toBe("A");
    expect(gear?.getAttribute("aria-label")).toBe("Configurações");
    expect(gear?.getAttribute("title")).toBe("Configurações");
    expect(gear?.textContent).toBe("");
    expect(gear?.getAttribute("href")).toBe(`/org/${ORG_ID}/settings`);
    // Under More; Send feedback is in Help's menu.
    expect(line?.previousElementSibling?.classList.contains("sidebar__end")).toBe(true);
    expect(within(nav()).queryByText("Configurações")).toBeNull();
    expect(within(nav()).queryByText("Enviar feedback")).toBeNull();
  });

  test("in the desktop app the gear's menu has the settings, with the person's words, and this Mac's", async () => {
    const asked: Record<string, unknown>[] = [];
    win().__agentesDesktop = { version: "0.20.0", settings: 1 };
    win().__TAURI_INTERNALS__ = {
      invoke: async (cmd: string, args: { request?: Record<string, unknown> }) => {
        if (cmd === "this_mac" && args?.request) asked.push(args.request);
        if (args?.request?.kind === "status") return { orgs: [], local: false };
        if (args?.request?.kind === "thisMacHealth") return { needs: 0, server: false };
        return {};
      },
    };
    await open();
    const gear = nav().querySelector<HTMLElement>(".sidebar__gearline .sidebar__gear");
    expect(gear?.tagName).toBe("BUTTON");
    await act(async () => fireEvent.click(gear as HTMLElement));
    await settle(4);
    const menu = screen().getByRole("dialog", { name: "Configurações" });
    const settings = within(menu).getByRole("link", { name: /^Configurações/ });
    expect(settings.textContent).toContain("Sua conta, agentes, aplicativos e o plano.");
    await act(async () => fireEvent.click(within(menu).getByRole("button", { name: /^Este Mac/ })));
    await settle(4);
    expect(asked).toContainEqual({ kind: "settings" });
  });
});
