import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { type Channel, keys, type Message } from "@agenteschat/client";
import { act, cleanup, fireEvent } from "@testing-library/react";
import { createFakeApi, ENG_ID, GENERAL_ID, ORG_ID, seedState } from "./fake-api";
import { layOutRows } from "./fake-layout";
import { renderApp, settle } from "./render";

// Where a conversation the app kept open in the background shows again: where the person left it only when they
// scrolled up to read there and nothing came since; else its end, or its "Novas" line when something is unread.

let ownLayout = () => {};
beforeEach(() => {
  ownLayout = layOutRows();
});
afterEach(() => {
  ownLayout();
  cleanup();
});

const START = Date.now() - 86_400_000;
const line = (channelId: string, i: number, at = START + i * 1000): Message => ({
  id: `${channelId === ENG_ID ? "eng" : "gen"}-${i}`,
  channelId,
  threadId: null,
  author: { type: "person" as const, id: "u-joao" },
  body: `Mensagem ${i}`,
  mentionedAgentIds: [],
  agentRunId: null,
  createdAt: new Date(at).toISOString(),
});

/** The list on screen: the ones kept in the background are hidden (`display: none`). */
const list = () =>
  [...document.querySelectorAll<HTMLElement>(".channel__messages")].find(
    (el) => !el.closest("[style*='display: none']"),
  ) as HTMLElement;
/** The list on screen, 500 px tall, as tall inside as its messages. */
function layout(el = list()) {
  Object.defineProperty(el, "clientHeight", { configurable: true, get: () => 500 });
  Object.defineProperty(el, "scrollHeight", {
    configurable: true,
    get: () => el.querySelectorAll(".ac-msg").length * 40,
  });
  return el;
}
const atEnd = (el: HTMLElement) => el.scrollTop >= el.scrollHeight - el.clientHeight;

async function open(state = seedState()) {
  for (let i = 0; i < 60; i++) state.messages.push(line(GENERAL_ID, i));
  const api = createFakeApi(state);
  const app = await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api });
  await settle(10);
  const go = async (channelId: string) => {
    await act(() => app.router.navigate({ to: "/org/$orgId/c/$channelId", params: { orgId: ORG_ID, channelId } }));
    await settle(12);
  };
  return { ...app, state, go };
}

/** A wheel up to `top`: the person reading further up. */
async function scrollUpTo(el: HTMLElement, top: number) {
  await act(async () => {
    fireEvent.wheel(el, { deltaY: -120 });
    el.scrollTop = top;
    fireEvent.scroll(el);
  });
  await settle(10);
}

/** Leaves for #engenharia; the hidden list loses its place, as `display: none` does in a browser. */
async function leave(app: Awaited<ReturnType<typeof open>>, el: HTMLElement) {
  await app.go(ENG_ID);
  el.scrollTop = 0;
}

/** #engenharia with 40 messages, the last 30 unread. */
function unreadEng() {
  const state = seedState();
  for (let i = 0; i < 40; i++) state.messages.push(line(ENG_ID, i, Date.now() - (40 - i) * 60_000));
  const eng = state.channels.find((c) => c.id === ENG_ID);
  if (eng) Object.assign(eng, { unreadCount: 30, lastReadAt: new Date(Date.now() - 31 * 60_000).toISOString() });
  return state;
}

describe("back in a conversation kept open", () => {
  test("opened with nothing unread: at its end", async () => {
    const app = await open();
    const el = layout();
    // happy-dom lays nothing out: a page read again makes the list follow its end with the sizes above.
    await act(() => app.services.queryClient.invalidateQueries({ queryKey: keys.messages(ORG_ID, GENERAL_ID) }));
    await settle(10);
    expect(atEnd(el)).toBe(true);
    expect(document.querySelector(".channel__unread")).toBeNull();
  });

  test("scrolled up to read, nothing came since: the same place", async () => {
    const app = await open();
    const el = layout();
    await scrollUpTo(el, 1200);
    await leave(app, el);
    await app.go(GENERAL_ID);
    expect(list()).toBe(el);
    expect(el.scrollTop).toBe(1200);
  });

  test("took the round button from far up, then scrolled up to read: the same place, no glide again", async () => {
    // The test DOM asks for reduced motion: from far up, the round button lands a screen above the end and glides.
    const real = window.matchMedia.bind(window);
    const media = spyOn(window, "matchMedia").mockImplementation((query: string) =>
      query.includes("reduce")
        ? ({
            matches: false,
            media: query,
            addEventListener() {},
            removeEventListener() {},
          } as unknown as MediaQueryList)
        : real(query),
    );
    try {
      const app = await open();
      const el = layout();
      await scrollUpTo(el, 0);
      const glides: number[] = [];
      el.scrollTo = ((o: ScrollToOptions) => {
        if (o.behavior === "smooth") glides.push(el.scrollTop);
      }) as typeof el.scrollTo;
      const button = document.querySelector<HTMLElement>(
        ".channel__latest-btn[aria-label='Ir para as mensagens mais recentes']",
      );
      await act(async () => button && fireEvent.click(button));
      await settle(6);
      expect(glides).toEqual([el.scrollHeight - 1000]);
      await scrollUpTo(el, 1200);
      await leave(app, el);
      await app.go(GENERAL_ID);
      expect(el.scrollTop).toBe(1200);
      expect(glides.length).toBe(1);
    } finally {
      media.mockRestore();
    }
  });

  test("scrolled up to read, and a message came meanwhile: at the end", async () => {
    const app = await open();
    const el = layout();
    await scrollUpTo(el, 1200);
    await leave(app, el);
    // Mine from another device: nothing unread, only something new.
    const mine: Message = { ...line(GENERAL_ID, 60, Date.now()), author: { type: "person", id: "u-walter" } };
    app.state.messages.push(mine);
    app.services.queryClient.setQueryData<Channel[]>(keys.channels(ORG_ID), (rows) =>
      rows?.map((c) =>
        c.id === GENERAL_ID && c.lastMessage ? { ...c, lastMessage: { ...c.lastMessage, id: mine.id } } : c,
      ),
    );
    await app.go(GENERAL_ID);
    expect(atEnd(el)).toBe(true);
  });

  test("read to the end and left there: at the end, never where it was before", async () => {
    const app = await open();
    const el = layout();
    await scrollUpTo(el, 1200);
    await act(async () => {
      fireEvent.wheel(el, { deltaY: 120 });
      el.scrollTop = el.scrollHeight - el.clientHeight;
      fireEvent.scroll(el);
    });
    await settle(10);
    await leave(app, el);
    await app.go(GENERAL_ID);
    expect(atEnd(el)).toBe(true);
  });

  test("opened at the Novas line, read part of the way down: the same place", async () => {
    const app = await open(unreadEng());
    await app.go(ENG_ID);
    const el = layout();
    const top = el.scrollTop + 200;
    await act(async () => {
      fireEvent.wheel(el, { deltaY: 120 });
      el.scrollTop = top;
      fireEvent.scroll(el);
    });
    await settle(10);
    expect(atEnd(el)).toBe(false);
    await app.go(GENERAL_ID);
    el.scrollTop = 0;
    await app.go(ENG_ID);
    expect(list()).toBe(el);
    expect(el.scrollTop).toBe(top);
  });

  test("opened at the Novas line and left without scrolling up: at the end, the line read", async () => {
    const app = await open(unreadEng());
    await app.go(ENG_ID);
    const el = layout();
    expect(document.querySelector(".channel__unread")?.nextElementSibling?.getAttribute("data-message-id")).toBe(
      "eng-10",
    );
    expect(atEnd(el)).toBe(false);
    await app.go(GENERAL_ID);
    el.scrollTop = 0;
    await app.go(ENG_ID);
    expect(list()).toBe(el);
    expect(atEnd(el)).toBe(true);
  });
});
