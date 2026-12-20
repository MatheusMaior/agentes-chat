import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { ApiError } from "@agenteschat/client";
import { SUPPORT_CHAT_LOAD_MS } from "@agenteschat/client/lib/support-chat";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => {
  cleanup();
  localStorage.clear();
  delete (window as { __agentesDesktop?: unknown }).__agentesDesktop;
});

const CHAT = { url: "https://chat.example.com", websiteToken: "site-token" };
const ROW = "Fale com a gente";
const click = (el: Element) => act(async () => fireEvent.click(el));
const open = async (state = seedState({ authConfig: { supportChat: CHAT } }), search = "") => {
  const r = await renderApp(`/org/${ORG_ID}${search}`, { api: createFakeApi(state) });
  await settle(6);
  return { ...r, state };
};
/** Chat with us in the person's menu, or null where there is none (Radix menus open from the keyboard here). */
const chatItem = async () => {
  const account = screen().getByRole("button", { name: /^Conta: / });
  account.focus();
  await act(async () => {
    fireEvent.keyDown(account, { key: "Enter" });
    fireEvent.keyUp(account, { key: "Enter" });
  });
  await settle(2);
  const item = screen().queryByRole("menuitem", { name: ROW });
  if (!item) await act(async () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" }));
  return item;
};
const openChat = async () => {
  const item = (await chatItem()) as HTMLElement;
  item.focus();
  await act(async () => {
    fireEvent.keyDown(item, { key: "Enter" });
    fireEvent.keyUp(item, { key: "Enter" });
  });
  await settle(6);
};
const frame = () => document.querySelector<HTMLIFrameElement>(".support-chat iframe");
/** A message from the chat's page, as it posts them. */
const fromPage = (data: object, origin = CHAT.url) =>
  act(async () => {
    window.dispatchEvent(
      new MessageEvent("message", {
        data: `chatwoot-widget:${JSON.stringify(data)}`,
        origin,
        source: frame()?.contentWindow ?? null,
      }),
    );
  });

describe("Chat with us", () => {
  test("not in the person's menu where the server has no support chat, nor in the desktop app", async () => {
    await open(seedState());
    expect(await chatItem()).toBeNull();
    cleanup();
    (window as { __agentesDesktop?: unknown }).__agentesDesktop = {};
    await open();
    expect(await chatItem()).toBeNull();
  });

  test("the menu's Chat with us opens the chat's page in a panel, told who I am once it loads; its token is kept for next time", async () => {
    const { router, state } = await open();
    await openChat();
    expect(router.state.location.search).toMatchObject({ support: "chat" });
    expect(screen().getByRole("complementary", { name: ROW })).toBeTruthy();
    const iframe = frame();
    expect(iframe?.getAttribute("src")).toBe("https://chat.example.com/widget?website_token=site-token&locale=pt_BR");
    expect(iframe?.getAttribute("sandbox")).not.toContain("allow-top-navigation");
    const sent: string[] = [];
    // The test DOM loads no frame: its window is a stand-in that records what it is told.
    if (iframe) Object.defineProperty(iframe, "contentWindow", { value: { postMessage: (m: string) => sent.push(m) } });

    // Not from the chat's own origin: ignored.
    await fromPage({ event: "loaded", config: { authToken: "evil" } }, "https://evil.example.com");
    expect(sent).toEqual([]);

    await fromPage({ event: "loaded", config: { authToken: "tok-1" } });
    await settle(2);
    expect(state.calls.some((c) => c.method === "account.supportChatIdentity")).toBe(true);
    const events = sent.map((m) => JSON.parse(m.slice("chatwoot-widget:".length)));
    expect(events.map((e) => e.event)).toEqual([
      "config-set",
      "set-user",
      "set-locale",
      "set-color-scheme",
      "toggle-open",
    ]);
    expect(events[1]).toMatchObject({ identifier: "u-walter", user: { identifier_hash: "fake-hash" } });
    expect(events[1].user.custom_attributes).toMatchObject({
      workspace_id: ORG_ID,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
    expect(JSON.parse(localStorage.getItem("agentes.supportChat") ?? "{}")).toEqual({
      userId: "u-walter",
      token: "tok-1",
    });

    // Its own close button closes the panel.
    await fromPage({ event: "closeWindow" });
    await settle(4);
    expect(screen().queryByRole("complementary", { name: ROW })).toBeNull();

    // Opened again, the page opens the same conversation.
    await openChat();
    expect(frame()?.getAttribute("src")).toContain("&cw_conversation=tok-1");
  });

  test("the page never saying it loaded: The chat didn't open, and Try again opens it anew", async () => {
    // Only the panel's wait for the page is held back, so the test runs it when it likes.
    const realSetTimeout = globalThis.setTimeout;
    let giveUp: (() => void) | undefined;
    globalThis.setTimeout = ((fn: () => void, ms?: number, ...rest: unknown[]) => {
      if (ms === SUPPORT_CHAT_LOAD_MS) {
        giveUp = fn;
        return 0 as unknown as ReturnType<typeof setTimeout>;
      }
      return realSetTimeout(fn, ms, ...rest);
    }) as typeof setTimeout;
    try {
      await open(undefined, "?support=chat");
      expect(frame()).not.toBeNull();
      await act(async () => giveUp?.());
      await settle(2);
      expect(frame()).toBeNull();
      expect(screen().getByText("O chat não abriu")).toBeTruthy();
      await click(screen().getByRole("button", { name: "Tentar de novo" }));
      await settle(4);
      expect(frame()).not.toBeNull();
    } finally {
      globalThis.setTimeout = realSetTimeout;
    }
  });

  test("who I am failing to load: The chat didn't open, and Try again asks again; no email before it is confirmed", async () => {
    const state = seedState({ authConfig: { supportChat: CHAT } });
    state.supportChatIdentityError = new ApiError(503, "unavailable", "Down");
    await open(state, "?support=chat");
    expect(frame()).toBeNull();
    expect(screen().getByText("O chat não abriu")).toBeTruthy();

    state.supportChatIdentityError = undefined;
    if (state.me) state.me.user.emailVerified = false;
    await click(screen().getByRole("button", { name: "Tentar de novo" }));
    await settle(4);
    const iframe = frame();
    const sent: string[] = [];
    if (iframe) Object.defineProperty(iframe, "contentWindow", { value: { postMessage: (m: string) => sent.push(m) } });
    await fromPage({ event: "loaded", config: {} });
    await settle(2);
    const setUser = sent.map((m) => JSON.parse(m.slice("chatwoot-widget:".length))).find((e) => e.event === "set-user");
    expect(setUser.user.identifier_hash).toBe("fake-hash");
    expect(setUser.user).not.toHaveProperty("email");
  });

  test("on the rail, the person's menu has Chat with us, and it opens the panel", async () => {
    const { router } = await open();
    const nav = document.getElementById("app-nav") as HTMLElement;
    const toggle = () => within(nav).getByRole("button", { name: /barra lateral$/ });
    await click(toggle());
    await settle(2);
    try {
      expect(nav.getAttribute("data-rail")).toBe("true");
      expect(screen().queryByRole("link", { name: ROW })).toBeNull();
      const account = screen().getByRole("button", { name: /^Conta: / });
      account.focus();
      await act(async () => {
        fireEvent.keyDown(account, { key: "Enter" });
        fireEvent.keyUp(account, { key: "Enter" });
      });
      await settle(2);
      const menu = screen().getAllByRole("menu")[0] as HTMLElement;
      const item = within(menu).getByRole("menuitem", { name: ROW });
      item.focus();
      await act(async () => {
        fireEvent.keyDown(item, { key: "Enter" });
        fireEvent.keyUp(item, { key: "Enter" });
      });
      await settle(6);
      expect(router.state.location.search).toMatchObject({ support: "chat" });
      expect(screen().getByRole("complementary", { name: ROW })).toBeTruthy();
    } finally {
      // The rail is kept for the whole page: back to the full sidebar for the other tests.
      await click(toggle());
    }
  });
});
