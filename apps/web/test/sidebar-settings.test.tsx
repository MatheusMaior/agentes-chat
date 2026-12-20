import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

type DesktopWindow = { __agentesDesktop?: unknown; __TAURI_INTERNALS__?: unknown };
const win = () => window as unknown as DesktopWindow;
const nav = () => document.getElementById("app-nav") as HTMLElement;
const gear = () => nav().querySelector<HTMLElement>(".sidebar__foot .sidebar__voice-row > .sidebar__gear");

afterEach(() => {
  cleanup();
  delete win().__agentesDesktop;
  delete win().__TAURI_INTERNALS__;
});

describe("Settings at the sidebar's foot, beside the person (ADR 0260, ADR 0265 §6)", () => {
  test("in a browser: a gear after the person's name that opens the workspace's settings, none in the column", async () => {
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(seedState()) });
    await settle(8);
    const tile = gear();
    expect(tile?.tagName).toBe("A");
    expect(tile?.getAttribute("aria-label")).toBe("Configurações");
    expect(tile?.getAttribute("href")).toBe(`/org/${ORG_ID}/settings`);
    // The voice panel's gear, as the person's card ends; the column keeps one only on the rail.
    expect(tile?.closest(".sidebar__me")).not.toBeNull();
    expect(nav().querySelector(".sidebar__col .sidebar__settings")).toBeNull();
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
  const openMenu = async () => {
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(seedState()) });
    await settle(8);
    const tile = gear();
    expect(tile?.tagName).toBe("BUTTON");
    await act(async () => fireEvent.click(tile as HTMLElement));
    await settle(4);
    return screen().getByRole("dialog", { name: "Configurações" });
  };

  test("in the desktop app: a menu with the workspace's settings and this Mac's, which the app opens", async () => {
    const asked = inTheApp(false);
    const menu = await openMenu();
    const workspace = within(menu).getByRole("link", { name: /^Configurações de Acme/ });
    expect(workspace.getAttribute("href")).toBe(`/org/${ORG_ID}/settings`);
    expect(workspace.textContent).toContain("Pessoas, agentes, aplicativos e o plano.");
    const mac = within(menu).getByRole("button", { name: /^Este Mac/ });
    expect(mac.textContent).toContain("Pastas, ferramentas e o app.");
    await act(async () => fireEvent.click(mac));
    await settle(4);
    expect(asked).toContainEqual({ kind: "settings" });
    expect(screen().queryByRole("dialog", { name: "Configurações" })).toBeNull();
  });

  test("on the server the app runs on this Mac, the same row says This server", async () => {
    inTheApp(true);
    const menu = await openMenu();
    expect(within(menu).getByRole("button", { name: /^Este servidor/ })).toBeTruthy();
    expect(within(menu).queryByRole("button", { name: /^Este Mac/ })).toBeNull();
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

  test("Settings is a gear on a line of its own at the bottom, named in its tip; in a browser it opens the settings", async () => {
    await open();
    const line = nav().querySelector<HTMLElement>(".sidebar__gearline");
    // With no calls here, the gear alone on its line (calls put the microphone and the sound before it).
    expect(line?.querySelectorAll("a, button")).toHaveLength(1);
    const gear = line?.querySelector<HTMLElement>(".sidebar__gear") ?? null;
    expect(gear?.tagName).toBe("A");
    expect(gear?.getAttribute("aria-label")).toBe("Configurações");
    expect(gear?.getAttribute("title")).toBe("Configurações");
    expect(gear?.textContent).toBe("");
    expect(gear?.getAttribute("href")).toBe(`/org/${ORG_ID}/settings`);
    // Under More; Send feedback is in the person's menu, not on this line.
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
