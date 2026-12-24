import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { keys, type Message, outbox } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import * as React from "react";
import { JUMP_TO_MESSAGE } from "@/components/NotificationOpen";
import { ADA_ID, createFakeApi, GENERAL_ID, ORG_ID, seedState } from "./fake-api";
import { layOutList } from "./fake-layout";
import { notification } from "./fakes/notifications";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

/** `count` old person messages in #general, one minute apart, oldest first. */
const history = (count: number): Message[] =>
  Array.from({ length: count }, (_, i) => ({
    id: `h-${i}`,
    channelId: GENERAL_ID,
    threadId: null,
    author: { type: "person" as const, id: "u-walter" },
    body: `Mensagem antiga ${i}`,
    mentionedAgentIds: [],
    agentRunId: null,
    createdAt: new Date(Date.UTC(2026, 9, 1, 8, 0) + i * 60_000).toISOString(),
  }));

describe("conversations load fast", () => {
  test("hovering a channel in the sidebar loads its messages before the click", async () => {
    const state = seedState();
    const api = createFakeApi(state);
    const asked: string[] = [];
    const real = api.chat.messages;
    api.chat.messages = (orgId, channelId, options) => {
      if (!options?.threadId) asked.push(channelId);
      return real(orgId, channelId, options);
    };
    await renderApp(`/org/${ORG_ID}/issues`, { api });
    await settle(6);
    const nav = screen().getByRole("navigation", { name: "Navegação do workspace" });
    await act(async () => fireEvent.mouseEnter(within(nav).getByRole("link", { name: /general/ })));
    await settle(3);
    expect(asked).toContain(GENERAL_ID);
  });

  test("scrolling to the top loads the previous page, older first, without losing the newer ones; its rows add no cache listeners", async () => {
    const state = seedState();
    const messages = history(130);
    // Both people and agents in the older page. Plain replies carry no feedback offer, hand-off or machine action.
    for (const [i, message] of messages.slice(0, 30).entries()) {
      if (i % 2 === 1) message.author = { type: "agent", id: ADA_ID };
    }
    state.messages = [...messages, ...state.messages];
    const api = createFakeApi(state);
    const pages: { before?: string; limit?: number }[] = [];
    const real = api.chat.messages;
    api.chat.messages = (orgId, channelId, options) => {
      if (channelId === GENERAL_ID && !options?.threadId)
        pages.push({ before: options?.before, limit: options?.limit });
      return real(orgId, channelId, options);
    };
    const outboxListener = spyOn(outbox, "subscribe");
    const { services } = await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api });
    await settle(8);
    // A delivered row cannot be waiting for a connection. Only the app's sender needs this subscription.
    const subscriptions = outboxListener.mock.calls.length;
    outboxListener.mockRestore();
    expect(subscriptions).toBeLessThan(3);
    expect(document.body.textContent).toContain("Mensagem antiga 129");
    expect(document.body.textContent).not.toContain("Mensagem antiga 29");
    // The cache calls every listener on every event, each observer a row adds included: one per row makes a long
    // conversation draw in time that grows with the square of its rows.
    const listeners = () =>
      (services.queryClient.getQueryCache() as unknown as { listeners: Set<unknown> }).listeners.size;
    const before = listeners();
    // The workspace already watches these lists. Paging shouldn't subscribe to each again per row.
    const sharedObservers = () =>
      [
        keys.me,
        keys.authConfig,
        keys.agents(ORG_ID),
        keys.formerAgents(ORG_ID),
        keys.members(ORG_ID),
        keys.roles(ORG_ID),
        keys.wikiTree(ORG_ID),
        keys.channels(ORG_ID),
        keys.machines(ORG_ID),
        keys.people(ORG_ID),
        keys.agentStatus(ORG_ID),
        keys.aiStatus(ORG_ID),
        keys.artifact(ORG_ID, ""),
      ].map((queryKey) => services.queryClient.getQueryCache().find({ queryKey })?.getObserversCount() ?? 0);
    const observers = sharedObservers();
    const list = screen().getByRole("region", { name: "Mensagens" });
    const translations = spyOn(services.i18n, "t");
    try {
      await act(async () => {
        fireEvent.wheel(list);
        fireEvent.scroll(list, { target: { scrollTop: 0 } });
      });
      await settle(6);
      // Paging in more rows never prepares the actions inside their closed menus.
      const translated = translations.mock.calls.map(([key]) => key);
      expect(translated).not.toContain("contextMenu.copyText");
      expect(translated).not.toContain("emoji.dialog");
    } finally {
      translations.mockRestore();
    }
    expect(pages.at(-1)).toEqual({ before: history(130)[30]?.createdAt, limit: 50 });
    expect(document.body.textContent).toContain("Mensagem antiga 29");
    expect(document.body.textContent).toContain("Mensagem antiga 129");
    expect(listeners()).toBe(before);
    expect(sharedObservers()).toEqual(observers);
    // 180 messages rendered twice: ~2 s on a runner, more when it's busy; past 5 s the timeout broke the next files.
  }, 15_000);

  test("older pages stay with the session that loaded them: the next one opens the channel without them", async () => {
    const state = seedState();
    state.messages = [...history(130), ...state.messages];
    await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(state) });
    await settle(8);
    const list = screen().getByRole("region", { name: "Mensagens" });
    await act(async () => {
      fireEvent.wheel(list);
      fireEvent.scroll(list, { target: { scrollTop: 0 } });
    });
    await settle(6);
    expect(document.body.textContent).toContain("Mensagem antiga 29");
    cleanup();
    await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(seedState()) });
    await settle(8);
    expect(document.body.textContent).not.toContain("Mensagem antiga");
    expect(document.querySelector(".ac-empty__title")?.textContent).toBe("Diga oi em #general");
  }, 15_000);

  test("opening at its end, a conversation draws its last rows, and those above as the person scrolls up to them, still reading the same row", async () => {
    const state = seedState();
    state.messages = [...history(130), ...state.messages];
    const api = createFakeApi(state);
    const pages: { before?: string; around?: string }[] = [];
    const real = api.chat.messages;
    api.chat.messages = (orgId, channelId, options) => {
      if (channelId === GENERAL_ID && !options?.threadId)
        pages.push({ before: options?.before, around: options?.around });
      return real(orgId, channelId, options);
    };
    const ownLayout = layOutList(300);
    try {
      await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api });
      await settle(8);
      const list = screen().getByRole("region", { name: "Mensagens" });
      const ids = () => [...list.querySelectorAll<HTMLElement>(".ac-msg")].map((row) => row.dataset.messageId);
      const first = ids().length;
      expect(first).toBeLessThanOrEqual(30);
      expect(ids()).toContain("h-129");
      // Up at the top of what is drawn: the rows above are drawn in the background, held as a busy machine holds them.
      const held: (() => void)[] = [];
      const transitions = spyOn(React, "startTransition").mockImplementation((run) => void held.push(run));
      try {
        list.scrollTop = 0;
        const top = list.querySelector<HTMLElement>(".ac-msg");
        const stood = top?.getBoundingClientRect().top;
        await act(async () => fireEvent.wheel(list, { deltaY: -60 }));
        await settle(2);
        expect(held).toHaveLength(1);
        expect(ids().length).toBe(first);
        // They land above the row read, which stays where it stood; a second wheel meanwhile asks for nothing more.
        await act(async () => fireEvent.wheel(list, { deltaY: -60 }));
        expect(held).toHaveLength(1);
        await act(async () => {
          for (const run of held.splice(0)) run();
        });
        await settle(2);
        expect(ids().length).toBeGreaterThan(first);
        expect(ids().length).toBeLessThanOrEqual(first + 25);
        expect(new Set(ids()).size).toBe(ids().length);
        expect(top?.getBoundingClientRect().top).toBe(stood as number);
      } finally {
        transitions.mockRestore();
      }
      // On up to the first page's first row, and only then the page before it.
      for (let i = 0; i < 8 && !ids().includes("h-30"); i++) {
        await act(async () => {
          fireEvent.wheel(list);
          fireEvent.scroll(list, { target: { scrollTop: 0 } });
        });
        await settle(2);
      }
      expect(ids()).toContain("h-30");
      expect(pages.filter((p) => p.before || p.around)).toEqual([]);
      await act(async () => {
        fireEvent.wheel(list);
        fireEvent.scroll(list, { target: { scrollTop: 0 } });
      });
      await settle(6);
      expect(pages.at(-1)?.before).toBe(history(130)[30]?.createdAt);
      expect(ids()).toContain("h-29");
    } finally {
      ownLayout();
    }
  }, 15_000);

  test("wheeling up where the list can't scroll further, the rows above come and then the page before, with no scroll", async () => {
    const state = seedState();
    state.messages = [...history(230), ...state.messages];
    const api = createFakeApi(state);
    const pages: { before?: string }[] = [];
    const real = api.chat.messages;
    api.chat.messages = (orgId, channelId, options) => {
      if (channelId === GENERAL_ID && !options?.threadId) pages.push({ before: options?.before });
      return real(orgId, channelId, options);
    };
    const ownLayout = layOutList(300);
    try {
      await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api });
      await settle(8);
      const list = screen().getByRole("region", { name: "Mensagens" });
      list.scrollTop = 20;
      for (let i = 0; i < 10 && !pages.some((p) => p.before); i++) {
        await act(async () => fireEvent.wheel(list, { deltaY: -60 }));
        await settle(2);
      }
      expect(list.querySelector('[data-message-id="h-130"]')).not.toBeNull();
      expect(pages.at(-1)?.before).toBe(history(230)[130]?.createdAt);
      await settle(6);
      // A wheel and the scroll it brings, in one frame: one page asked for, not one each.
      await act(async () => {
        fireEvent.wheel(list, { deltaY: -60 });
        fireEvent.scroll(list, { target: { scrollTop: 0 } });
      });
      await settle(6);
      expect(pages.filter((p) => p.before).map((p) => p.before)).toEqual([
        history(230)[130]?.createdAt,
        history(230)[80]?.createdAt,
      ]);
    } finally {
      ownLayout();
    }
  }, 15_000);

  test("rows drawn above as the list reaches them land above the same row, also where the browser has no row on screen to anchor on", async () => {
    const state = seedState();
    state.messages = [...history(130), ...state.messages];
    // As layout.css: Chromium anchors only on rows it drew since they came on screen (`markDrawn`). The test DOM's
    // CSS.supports says yes to all: scroll anchoring on.
    const undrawn = document.createElement("style");
    undrawn.textContent = ".channel__messages .ac-msg[data-message-id]:not([data-sized]) { overflow-anchor: none; }";
    document.head.append(undrawn);
    const ownLayout = layOutList(300);
    const held: (() => void)[] = [];
    let transitions: ReturnType<typeof spyOn> | undefined;
    try {
      await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(state) });
      await settle(8);
      const list = screen().getByRole("region", { name: "Mensagens" });
      const rows = () => list.querySelectorAll(".ac-msg").length;
      transitions = spyOn(React, "startTransition").mockImplementation((run) => void held.push(run));
      const scrollUp = async () => {
        await act(async () => fireEvent.wheel(list, { deltaY: -60 }));
        await settle(2);
        expect(held).toHaveLength(1);
        await act(async () => {
          for (const run of held.splice(0)) run();
        });
        await settle(2);
      };
      // Resting 20 px under the top of what is drawn, right as it came on screen: no row there drawn yet.
      list.scrollTop = 20;
      const top = list.querySelector<HTMLElement>(".ac-msg");
      const stood = top?.getBoundingClientRect().top;
      const first = rows();
      await scrollUp();
      expect(rows()).toBeGreaterThan(first);
      expect(top?.getBoundingClientRect().top).toBe(stood as number);
      // Where the rows on screen anchor, the browser keeps the place: moved by hand too, the list would move twice.
      undrawn.remove();
      list.scrollTop = 20;
      const drawn = rows();
      await scrollUp();
      expect(rows()).toBeGreaterThan(drawn);
      expect(list.scrollTop).toBe(20);
    } finally {
      transitions?.mockRestore();
      undrawn.remove();
      ownLayout();
    }
  }, 15_000);

  test("rows too short to fill the screen above the newest get more at once: there is something to scroll up to", async () => {
    const state = seedState();
    state.messages = [...history(130), ...state.messages];
    const ownLayout = layOutList(900);
    try {
      await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(state) });
      await settle(8);
      const list = screen().getByRole("region", { name: "Mensagens" });
      const rows = list.querySelectorAll(".ac-msg").length;
      // A screen (900 px) above the newest one at least, and not every row.
      expect(rows * 40 - 900).toBeGreaterThanOrEqual(900);
      expect(rows).toBeLessThan(100);
    } finally {
      ownLayout();
    }
  }, 15_000);

  test("going to a message among the rows not drawn yet draws them and lights it, with no page asked for", async () => {
    const state = seedState();
    state.messages = [...history(130), ...state.messages];
    const api = createFakeApi(state);
    const around: string[] = [];
    const real = api.chat.messages;
    api.chat.messages = (orgId, channelId, options) => {
      if (options?.around) around.push(options.around);
      return real(orgId, channelId, options);
    };
    const ownLayout = layOutList(300);
    // The highlight lasts a couple of seconds: seen at any point, not only at the end (a slow CI).
    let highlighted = false;
    const watch = new MutationObserver(() => {
      if (document.querySelector('[data-message-id="h-60"][data-message-focus]')) highlighted = true;
    });
    watch.observe(document.body, { subtree: true, childList: true, attributes: true });
    try {
      await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api });
      await settle(8);
      expect(document.querySelector('[data-message-id="h-60"]')).toBeNull();
      // A notification of this conversation opened while it is on screen.
      await act(async () => void window.dispatchEvent(new CustomEvent(JUMP_TO_MESSAGE, { detail: "h-60" })));
      await settle(6);
      expect(document.querySelector('[data-message-id="h-60"]')).not.toBeNull();
      expect(highlighted).toBe(true);
      expect(around).toEqual([]);
    } finally {
      watch.disconnect();
      ownLayout();
    }
  }, 15_000);

  test("a request waiting on the viewer stays drawn, with every row below it: the bar over the composer reads its card", async () => {
    const state = seedState({
      notifications: [
        notification({
          id: "n-wait",
          kind: "agent_question",
          waiting: true,
          actors: [{ type: "agent", id: ADA_ID }],
          source: { channelId: GENERAL_ID, messageId: "h-60", questionId: "q-wait" },
          latest: { text: "Publico agora?" },
        }),
      ],
    });
    state.messages = [...history(130), ...state.messages];
    const ownLayout = layOutList(300);
    try {
      await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(state) });
      await settle(8);
      const list = screen().getByRole("region", { name: "Mensagens" });
      const ids = [...list.querySelectorAll<HTMLElement>(".ac-msg")].map((row) => row.dataset.messageId);
      expect(ids).toContain("h-60");
      expect(ids).toContain("h-61");
      expect(ids).not.toContain("h-59");
    } finally {
      ownLayout();
    }
  }, 15_000);

  test("Safari keeps a short page drawn and measures the batch before it can grow into a long history", async () => {
    const supports = spyOn(Object.getPrototypeOf(CSS) as typeof CSS, "supports").mockImplementation(
      (property: string) => property !== "overflow-anchor",
    );
    const native = globalThis.ResizeObserver;
    const observed = new Map<Element, ResizeObserverCallback>();
    globalThis.ResizeObserver = class {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(target: Element) {
        observed.set(target, this.callback);
      }
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    try {
      const state = seedState();
      state.messages = history(4);
      await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(state) });
      await settle();
      const list = screen().getByRole("region", { name: "Mensagens" });
      expect(list.dataset.manualAnchor).toBe("page");
      const rows = Array.from(list.children) as HTMLElement[];
      const resize = observed.get(rows[0] as HTMLElement);
      if (!resize || rows.length < 2) throw new Error("missing row observer");
      let interleaved = false;
      for (const row of rows) {
        delete row.dataset.sized;
        Object.defineProperty(row, "offsetHeight", {
          configurable: true,
          get: () => {
            if (rows.some((r) => r.dataset.sized !== undefined)) interleaved = true;
            return 40;
          },
        });
      }
      const entries = rows.map((target) => ({
        target,
        contentRect: target.getBoundingClientRect(),
        borderBoxSize: [],
        contentBoxSize: [],
        devicePixelContentBoxSize: [],
      }));
      await act(async () => resize(entries, {} as ResizeObserver));
      expect(rows.every((row) => row.dataset.sized === "")).toBe(true);
      expect(interleaved).toBe(false);
    } finally {
      supports.mockRestore();
      globalThis.ResizeObserver = native;
    }
  });

  test("Safari: the rows drawn above land above the same row, past the list's top too, and so does the page before", async () => {
    const state = seedState();
    state.messages = [...history(130), ...state.messages];
    const api = createFakeApi(state);
    // The older page waits, answered by hand.
    const waiting: ((m: Message[]) => void)[] = [];
    const real = api.chat.messages;
    api.chat.messages = (orgId, channelId, options) => {
      if (channelId === GENERAL_ID && !options?.threadId && options?.before)
        return new Promise((r) => void waiting.push(r));
      return real(orgId, channelId, options);
    };
    // No scroll anchoring anywhere, so every landing is held by hand. The test DOM's CSS.supports says yes to all, on a
    // new `CSS` at each read.
    const supports = spyOn(Object.getPrototypeOf(CSS) as typeof CSS, "supports").mockImplementation(
      (property: string) => property !== "overflow-anchor",
    );
    const ownLayout = layOutList(300);
    const held: (() => void)[] = [];
    let transitions: ReturnType<typeof spyOn> | undefined;
    try {
      await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api });
      await settle(8);
      const list = screen().getByRole("region", { name: "Mensagens" });
      const ids = () => [...list.querySelectorAll<HTMLElement>(".ac-msg")].map((row) => row.dataset.messageId);
      expect(ids().length).toBeLessThanOrEqual(30);
      // Transitions held from here, as a busy machine holds them for seconds.
      transitions = spyOn(React, "startTransition").mockImplementation((run) => void held.push(run));
      // Read a little below the top of what is drawn, where Chromium would anchor and Safari doesn't.
      list.scrollTop = 120;
      const top = list.querySelector<HTMLElement>(".ac-msg");
      const stood = top?.getBoundingClientRect().top;
      // The wheel lets go of the end at once (a commit of its own); the rows above come after it, held from there.
      await act(async () => fireEvent.wheel(list, { deltaY: -60 }));
      await settle(2);
      expect(held).toHaveLength(1);
      expect(top?.getBoundingClientRect().top).toBe(stood as number);
      await act(async () => {
        for (const run of held.splice(0)) run();
      });
      await settle(2);
      expect(ids().length).toBeGreaterThan(30);
      expect(top?.getBoundingClientRect().top).toBe(stood as number);
      // The rest of the page, then the page before: its rows land in a transition of their own, above the same row.
      for (let i = 0; i < 8 && !ids().includes("h-30"); i++) {
        await act(async () => {
          fireEvent.wheel(list);
          fireEvent.scroll(list, { target: { scrollTop: 0 } });
        });
        await settle(2);
        await act(async () => {
          for (const run of held.splice(0)) run();
        });
        await settle(2);
      }
      expect(ids()).toContain("h-30");
      await act(async () => {
        fireEvent.wheel(list);
        fireEvent.scroll(list, { target: { scrollTop: 0 } });
      });
      await settle(2);
      await act(async () =>
        waiting.shift()?.(await real(ORG_ID, GENERAL_ID, { before: history(130)[30]?.createdAt, limit: 50 })),
      );
      await settle(2);
      expect(held).toHaveLength(1);
      const row = list.querySelector<HTMLElement>(".ac-msg");
      const at = row?.getBoundingClientRect().top;
      await act(async () => {
        for (const run of held.splice(0)) run();
      });
      await settle(4);
      expect(ids()).toContain("h-0");
      expect(new Set(ids()).size).toBe(ids().length);
      expect(row?.getBoundingClientRect().top).toBe(at as number);
    } finally {
      transitions?.mockRestore();
      supports.mockRestore();
      ownLayout();
    }
  }, 15_000);

  test("opening lands at the latest message (also after the skeleton); layout scrolls never unpin", async () => {
    const state = seedState();
    const api = createFakeApi(state);
    let release: (m: Message[]) => void = () => {};
    const real = api.chat.messages;
    let first = true;
    api.chat.messages = (orgId, channelId, options) => {
      if (first && channelId === GENERAL_ID && !options?.threadId) {
        first = false;
        return new Promise((r) => {
          release = r;
        });
      }
      return real(orgId, channelId, options);
    };
    state.messages = [...history(20), ...state.messages];
    const r = await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api });
    await settle(4);
    // happy-dom has no layout: fake a tall list before anything arrives.
    const list = screen().getByRole("region", { name: "Mensagens" });
    Object.defineProperty(list, "scrollHeight", { configurable: true, value: 3000 });
    Object.defineProperty(list, "clientHeight", { configurable: true, value: 500 });
    expect(screen().getByRole("status", { name: "Carregando mensagens" })).toBeTruthy();
    await act(async () => release(await real(ORG_ID, GENERAL_ID, { limit: 100 })));
    await settle(6);
    expect(screen().queryByRole("status", { name: "Carregando mensagens" })).toBeNull();
    expect(list.scrollTop).toBe(3000);
    // The socket opens after the first page (opening it may refetch; still at the bottom).
    const socket = r.sockets.last();
    await act(async () => socket.open());
    await settle(2);
    expect(list.scrollTop).toBe(3000);
    // Something above grew and the browser moved the scroll: not the person, so it stays pinned.
    list.scrollTop = 1200;
    await act(async () => fireEvent.scroll(list));
    // A new row changes both the page's timestamp and its last key in one commit.
    const pins: number[] = [];
    Object.defineProperty(list, "scrollTop", {
      configurable: true,
      get: () => pins.at(-1) ?? 1200,
      set: (top: number) => pins.push(top),
    });
    await act(async () =>
      socket.push({
        type: "event",
        channelId: GENERAL_ID,
        event: {
          type: "message.created",
          channelId: GENERAL_ID,
          messageId: "m-new",
          message: {
            id: "m-new",
            channelId: GENERAL_ID,
            threadId: null,
            author: { type: "person", id: "u-joao" },
            body: "chegou",
            mentionedAgentIds: [],
            agentRunId: null,
            createdAt: new Date().toISOString(),
          },
        },
      }),
    );
    await settle(4);
    expect(list.scrollTop).toBe(3000);
    expect(pins).toEqual([3000]);
  });

  test("?m= (a copied link): pages back to the message, scrolls to it, centres it again once the rows around it are drawn, and highlights it", async () => {
    const state = seedState();
    state.messages = [...history(130), ...state.messages];
    // A browser frame: its animation callbacks run, then it is drawn (only then do rows near the screen get their
    // real height, `content-visibility`).
    let drawn = 0;
    let ids = 0;
    const frame = new Map<number, FrameRequestCallback>();
    const realFrames = {
      requestAnimationFrame: globalThis.requestAnimationFrame,
      cancelAnimationFrame: globalThis.cancelAnimationFrame,
    };
    Object.assign(globalThis, {
      requestAnimationFrame: (cb: FrameRequestCallback) => {
        if (frame.size === 0)
          setTimeout(() => {
            const run = [...frame.values()];
            frame.clear();
            for (const f of run) f(performance.now());
            drawn += 1;
          }, 0);
        frame.set(++ids, cb);
        return ids;
      },
      cancelAnimationFrame: (id: number) => frame.delete(id),
    });
    const scrolled: string[] = [];
    const drawnAt: number[] = [];
    const proto = HTMLElement.prototype as unknown as { scrollIntoView?: () => void };
    const before = proto.scrollIntoView;
    proto.scrollIntoView = function (this: HTMLElement) {
      const id = this.getAttribute("data-message-id") ?? "";
      scrolled.push(id);
      if (id === "h-10") drawnAt.push(drawn);
    };
    // The highlight lasts a couple of seconds: seen at any point, not only at the end (a slow CI).
    let highlighted = false;
    const watch = new MutationObserver(() => {
      if (document.querySelector('[data-message-id="h-10"][data-message-focus]')) highlighted = true;
    });
    watch.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["class"] });
    try {
      await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}?m=h-10`, { api: createFakeApi(state) });
      await settle(12);
      // h-10 isn't in the latest page (h-30…h-129): one older page brings it.
      expect(document.body.textContent).toContain("Mensagem antiga 10");
      expect(scrolled).toContain("h-10");
      // Not in an animation callback, which runs before its frame draws them.
      expect(drawnAt.at(-1) ?? 0).toBeGreaterThan(drawnAt[0] ?? 0);
      expect(highlighted).toBe(true);
    } finally {
      watch.disconnect();
      proto.scrollIntoView = before;
      Object.assign(globalThis, realFrames);
    }
  });
});
