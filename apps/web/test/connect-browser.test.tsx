import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { domWindow, setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { PersonalBrowser } from "@agenteschat/client";
import {
  EXTENSION_BROWSER,
  EXTENSION_OPENS,
  EXTENSION_PAIRING,
  EXTENSION_PAIRING_EVENT,
  EXTENSION_STATE,
} from "@agenteschat/client/lib/browser-extension";
import { act, cleanup, fireEvent } from "@testing-library/react";
import { type BrowserInvite, connectBrowserLink } from "@/lib/browser-extension";
import { createFakeApi, fakeDevicesOf, seedState } from "./fake-api";
import { acmeState, ORG_ID } from "./fixtures/devices";
import { renderApp, screen, settle, showIn } from "./render";

/**
 * Connecting a browser without a code to copy (ADR 0303, addendum of 2026-12-22): the dialog and the page that connects
 * the browser it opens in, with the extension saying on the page that it is there, as its `bridge.ts` does.
 */

const SERVER = "https://chat.example.com";
const GUIDE = "3f0e8a52-6d1b-4c1e-9b6a-1f2e3d4c5b6a";
const app = () => window as { __agentesDesktop?: unknown };
const root = () => document.documentElement;
let home: string;

beforeEach(() => {
  home = domWindow().location.href;
});
afterEach(() => {
  cleanup();
  delete app().__agentesDesktop;
  root().removeAttribute(EXTENSION_STATE);
  root().removeAttribute(EXTENSION_BROWSER);
  sessionStorage.clear();
  domWindow().happyDOM.setURL(home);
});

/** What the extension writes on the page. */
const extension = async (state: "ready" | "connected", browser?: string) => {
  await act(async () => {
    if (browser) root().setAttribute(EXTENSION_BROWSER, browser);
    root().setAttribute(EXTENSION_STATE, state);
  });
  await settle(4);
};
/** What it reads there. */
const offered = () => document.querySelector(`[${EXTENSION_PAIRING}]`)?.getAttribute(EXTENSION_PAIRING);
const button = (name: string) => screen().getByRole("button", { name });
const press = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(4);
};

async function open(path: string, me = true) {
  domWindow().happyDOM.setURL(`${SERVER}${path}`);
  const state = me ? acmeState() : seedState({ me: null });
  const api = createFakeApi(state);
  const devices = fakeDevicesOf.get(api);
  if (!devices) throw new Error("no devices fake");
  devices.set({ devices: [], requests: [], browsers: [], browserAgents: [{ id: GUIDE, name: "Guide" }] });
  const issue = api.devices.pairBrowser;
  api.devices.pairBrowser = async (...input) => ({ ...(await issue(...input)), server: SERVER });
  const { services, router } = await renderApp(path, { api });
  await settle(6);
  await showIn(services, "en");
  const joined = (browser: Partial<PersonalBrowser>) =>
    devices.set({
      ...devices.list(),
      browsers: [
        {
          id: "browser-pair",
          name: "Chrome",
          agentIds: [GUIDE],
          online: true,
          paused: false,
          lastSeenAt: null,
          ...browser,
        },
      ],
    });
  return { state, api, router, joined, heading: () => screen().getByRole("heading", { level: 1 }).textContent };
}

describe("Connect a browser, in the browser itself", () => {
  test("with the extension there: the agents, one click that opens it, and the dialog ends by itself", async () => {
    await extension("ready");
    // Where the extension sends its person: no search for Devices, and nothing to install.
    const { state, api, joined } = await open("/?open=browser");
    expect(screen().getByRole("dialog", { name: "Choose your agents" })).toBeTruthy();
    expect(screen().queryByRole("button", { name: "Back" })).toBeNull();
    expect(offered()).toBeUndefined();

    const said: (string | null | undefined)[] = [];
    const listen = () => said.push(offered());
    document.addEventListener(EXTENSION_PAIRING_EVENT, listen);
    const issue = api.devices.pairBrowser;
    const pending = Promise.withResolvers<void>();
    api.devices.pairBrowser = async (...input) => {
      await pending.promise;
      return issue(...input);
    };
    expect(button("Connect").hasAttribute(EXTENSION_OPENS)).toBe(true);
    await press(button("Connect"));
    // The panel is open by now, and the code still on its way.
    expect(said.at(-1)).toBe("");
    await act(async () => pending.resolve());
    await settle(4);
    document.removeEventListener(EXTENSION_PAIRING_EVENT, listen);
    expect(said.at(-1)).toStartWith(`${SERVER} acbp_`);
    expect(screen().getByRole("dialog").textContent).toContain("Confirm in the extension");
    expect(screen().getByRole("dialog").textContent).not.toContain("acbp_");
    expect(button("Open the extension").hasAttribute(EXTENSION_OPENS)).toBe(true);

    joined({});
    await extension("connected", "browser-pair");
    expect(screen().getByRole("status").textContent).toBe("Browser connected");
    expect(offered()).toBeUndefined();
    expect(state.calls.filter((c) => c.method === "devices.pairBrowser")).toHaveLength(1);
  });

  test("installed with the dialog open: it goes on to the agents without being told", async () => {
    await open(`/org/${ORG_ID}/settings/devices/browser-setup`);
    expect(screen().getByRole("link", { name: "Add to Chrome" })).toBeTruthy();
    await extension("ready");
    expect(screen().getByRole("switch", { name: "Guide" })).toBeTruthy();
  });

  test("already connected to another workspace: it says so, and still makes a code for another browser", async () => {
    await extension("connected");
    await open(`/org/${ORG_ID}/settings/devices/browser-setup`);
    const dialog = screen().getByRole("dialog");
    expect(dialog.textContent).toContain("This browser is already connected");
    expect(dialog.textContent).toContain("another workspace");
    await press(button("Connect another browser"));
    await press(button("Continue"));
    expect(dialog.textContent).toContain(`${SERVER} acbp_`);
  });

  test("the desktop app: the agents, then a page of this server in the browser, with the code as the way out", async () => {
    app().__agentesDesktop = { version: "9.9.9", platform: "mac", signedInLink: true };
    const urls: string[] = [];
    const { state } = await open(`/org/${ORG_ID}/settings/devices/browser-setup`);
    const assign = spyOn(window.location, "assign").mockImplementation((url) => void urls.push(String(url)));
    try {
      expect(screen().getByRole("switch", { name: "Guide" }).getAttribute("aria-checked")).toBe("true");
      await press(button("Continue in the browser"));
      expect(state.calls.find((c) => c.method === "devices.pairBrowser")?.args[1]).toEqual({
        agentIds: [GUIDE],
        desktopApp: true,
      });
      // The path every published app opens in the browser. The code stays out of what a server or a proxy logs.
      const [address, carried] = urls[0]?.split("#") ?? [];
      expect(address).toBe(`${SERVER}/desktop/sign-in`);
      const invite = JSON.parse(new URLSearchParams(carried).get("browser") ?? "null") as BrowserInvite;
      expect([invite.org, invite.agent, invite.app]).toEqual([ORG_ID, GUIDE, true]);
      expect(screen().getByRole("dialog").textContent).toContain("Confirm on the page that opened.");
      await press(button("Open again"));
      expect(urls).toEqual([urls[0] as string, urls[0] as string]);
      await press(button("Use a code"));
      expect(screen().getByRole("dialog").textContent).toContain(`${SERVER} ${invite.code}`);
      expect(urls).toHaveLength(2);
    } finally {
      assign.mockRestore();
    }
  });
});

describe("the page that connects the browser it opens in", () => {
  const invite = (change: Partial<BrowserInvite> = {}): BrowserInvite => ({
    id: "8a6f1f0e-2f6b-4b7e-8b53-0d5a7f3c9e21",
    code: `acbp_${"a".repeat(32)}`,
    org: ORG_ID,
    workspace: "Acme",
    agent: GUIDE,
    until: Date.now() + 300_000,
    app: true,
    ...change,
  });
  const path = (i: BrowserInvite) => connectBrowserLink(SERVER, i).slice(SERVER.length);
  const link = (name: string) => screen().getByRole("link", { name }).getAttribute("href");
  const chrome = (userAgent = "Mozilla/5.0 (Macintosh) Chrome/140.0.0.0 Safari/537.36") =>
    Object.defineProperty(navigator, "userAgent", { configurable: true, value: userAgent });
  beforeEach(() => void chrome());
  afterEach(() => void Reflect.deleteProperty(navigator, "userAgent"));

  test("signed out, from the desktop app: installs, connects in one click and goes back to the conversation", async () => {
    const mine = invite();
    const { router, heading } = await open(path(mine), false);
    expect(router.state.location.pathname).toBe("/connect/browser");
    // Not in the address, the history nor on screen.
    expect(window.location.href).not.toContain("acbp_");
    expect(document.body.textContent).not.toContain("acbp_");
    expect(heading()).toBe("Add the extension to this browser");
    expect(link("Add to Chrome")).toStartWith("https://chromewebstore.google.com/");

    await extension("ready");
    expect(heading()).toBe("Connect this browser");
    expect(offered()).toBe(`${SERVER} ${mine.code}`);
    expect(button("Connect").hasAttribute(EXTENSION_OPENS)).toBe(true);
    await press(button("Connect"));
    expect(heading()).toBe("Confirm in the extension");

    await extension("connected", mine.id);
    expect(heading()).toBe("Browser connected");
    expect(offered()).toBeUndefined();
    expect(link("Open the app")).toBe(
      `agenteschat://desktop/signed-in?server=${encodeURIComponent(SERVER)}&org=${ORG_ID}&agent=${GUIDE}`,
    );
  });

  test("a reload keeps the code, which people do after installing, and an older extension takes it by hand", async () => {
    const mine = invite();
    await open(path(mine), false);
    cleanup();
    await open("/connect/browser", false);
    await press(button("I’ve installed it"));
    expect(document.body.textContent).toContain(`${SERVER} ${mine.code}`);
  });

  test("a browser the extension can't be in, one connected elsewhere and an expired code each say what to do", async () => {
    chrome("Mozilla/5.0 (Macintosh) Version/18.0 Safari/605.1.15");
    const safari = await open(path(invite()), false);
    expect(safari.heading()).toBe("Open this page in Chrome");
    expect(button("Copy link")).toBeTruthy();
    cleanup();
    chrome();
    await extension("connected");
    const busy = await open(path(invite()), false);
    expect(busy.heading()).toBe("This browser is already connected");
    cleanup();
    const late = await open(path(invite({ until: Date.now() - 1000 })), false);
    expect(late.heading()).toBe("This request expired.");
    expect(offered()).toBeUndefined();
    expect(link("Open the app")).toBe("agenteschat://desktop/signed-in");
  });

  test("from the extension, signed out: the desktop app goes on with it, and signing in here comes back to it", async () => {
    const { heading } = await open("/?open=browser", false);
    expect(heading()).toBe("Go on in the app");
    expect(link("Open the app")).toBe(
      `agenteschat://desktop/signed-in?server=${encodeURIComponent(SERVER)}&open=browser`,
    );
    expect(link("Sign in here")).toBe(`/login?${new URLSearchParams({ redirect: "/?open=browser" })}`);
  });
});
