import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { type ApiClient, ApiError, keys, type Message } from "@agenteschat/client";
import { LONG_MESSAGE, MAX_MESSAGE_LENGTH } from "@agenteschat/client/lib/message-length";
import { applyStyles, pastListEdge, styleOf } from "@agenteschat/ui/testing";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { LiveBlock } from "@/components/blocks/LiveBlock";
import { SpecBlock } from "@/components/blocks/SpecBlock";
import { appCss } from "./app-css";
import {
  ADA_ID,
  comfortable,
  createFakeApi,
  ENG_ID,
  GENERAL_ID,
  NOW,
  ORG_ID,
  seedState,
  withChatPrefs,
} from "./fake-api";
import { onScreen, renderApp, renderPage, screen, settle } from "./render";

const TALL = "Relatório longo do trimestre";

// No layout here: the tall message's words measure past the rule's height, any other under it.
const heights = {
  scrollHeight: Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollHeight"),
  clientHeight: Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight"),
};
/** A block's parts, past its card's 420. */
const TALL_BLOCK = 640;
const tall = (el: HTMLElement) => el.classList.contains("msg-clip") && Boolean(el.textContent?.includes(TALL));
Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
  configurable: true,
  get(this: HTMLElement) {
    if (this.classList.contains("spec-block")) return TALL_BLOCK;
    return tall(this) ? 2400 : 0;
  },
});
Object.defineProperty(HTMLElement.prototype, "clientHeight", {
  configurable: true,
  get(this: HTMLElement) {
    return 0;
  },
});

// Deliver the first layout of a visible message, as the browser does before painting it.
let originalObserver: typeof ResizeObserver;
beforeAll(() => {
  originalObserver = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class extends originalObserver {
    constructor(private readonly report: ResizeObserverCallback) {
      super(report);
    }
    override observe(target: Element) {
      if (target.classList.contains("msg-clip")) {
        queueMicrotask(() => this.report([{ target } as ResizeObserverEntry], this));
      }
    }
  };
});
afterAll(() => {
  globalThis.ResizeObserver = originalObserver;
});

afterEach(() => cleanup());

const said = (id: string, who: string, body: string, minutes: number, extra: Partial<Message> = {}) =>
  ({
    id,
    channelId: ENG_ID,
    threadId: null,
    author: who.startsWith("u-") ? { type: "person", id: who } : { type: "agent", id: who },
    body,
    mentionedAgentIds: [],
    agentRunId: who.startsWith("u-") ? null : `r-${id}`,
    createdAt: new Date(NOW.getTime() - minutes * 60_000).toISOString(),
    ...extra,
  }) as Message;

const open = async (state = seedState(), prepare?: (api: ApiClient) => Promise<void>) => {
  const prefs = state.me?.organizations[0]?.chatPrefs;
  comfortable(state);
  withChatPrefs(state, { ...state.me?.organizations[0]?.chatPrefs, ...prefs });
  const api = createFakeApi(state);
  await prepare?.(api);
  const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(10);
  return { ...r, state };
};
const row = (id: string) => {
  const el = document.querySelector<HTMLElement>(`article[data-message-id="${id}"]`);
  if (!el) throw new Error(`no row ${id}`);
  return el;
};
const composer = () => screen().getByRole("combobox", { name: /Mensagem para/ }) as HTMLTextAreaElement;

/** The page's resize observers, held to be told by hand: `list().grow` makes the conversation that tall. */
const watchSizes = () => {
  const native = globalThis.ResizeObserver;
  const observers: ResizeObserverCallback[] = [];
  globalThis.ResizeObserver = class {
    constructor(cb: ResizeObserverCallback) {
      observers.push(cb);
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  return {
    list: () => {
      const log = screen().getByRole("region", { name: "Mensagens" });
      let height = 2000;
      Object.defineProperty(log, "scrollHeight", { configurable: true, get: () => height });
      Object.defineProperty(log, "clientHeight", { configurable: true, value: 500 });
      const grow = (to: number) =>
        act(async () => {
          height = to;
          for (const cb of observers) cb([], {} as ResizeObserver);
        });
      return { log, grow };
    },
    undo: () => {
      globalThis.ResizeObserver = native;
    },
  };
};

describe("a tall message in the conversation", () => {
  const body = `${TALL}\n\n${Array.from({ length: 80 }, (_, i) => `Linha ${i + 1} com **números**.`).join("\n\n")}`;
  // Someone else's newer message: the tall one is no longer the newest, which shows whole however long.
  const later = said("z1", "u-joao", "ok", 1);

  test("shows clipped with Ver mais, a person's and an agent's alike; a short one shows whole", async () => {
    await open(
      seedState({
        messages: [said("p1", "u-joao", body, 3), said("a1", ADA_ID, body, 2), said("p2", "u-joao", "ok", 1)],
      }),
    );
    for (const id of ["p1", "a1"]) {
      expect(row(id).querySelector(".msg-clip")?.classList.contains("msg-clip--cut")).toBe(true);
      expect(within(row(id)).getByRole("button", { name: "Ver mais" })).toBeTruthy();
      // The words keep their place as the text's direct child: the bubble's rules read them there.
      expect(row(id).querySelector(".ac-msg__text > .md.msg-clip")).not.toBeNull();
    }
    expect(row("p2").querySelector(".msg-clip--cut")).toBeNull();
    expect(within(row("p2")).queryByRole("button", { name: "Ver mais" })).toBeNull();
    // Not there at all, rather than hidden: a short message's text reads as its words alone.
    expect(row("p2").querySelector(".ac-msg__text")?.textContent).toBe("ok");
    // Never cut by an ellipsis: every word is in the row.
    expect(row("p1").textContent).toContain("Linha 80 com números.");
  });

  test("full messages shows both people and agents without a cut or See more", async () => {
    await open(
      withChatPrefs(
        seedState({
          messages: [said("p1", "u-joao", body, 3), said("a1", ADA_ID, body, 2)],
        }),
        { fullMessages: true },
      ),
    );
    for (const id of ["p1", "a1"]) {
      expect(row(id).querySelector(".msg-clip--cut")).toBeNull();
      expect(within(row(id)).queryByRole("button", { name: "Ver mais" })).toBeNull();
      expect(row(id).textContent).toContain("Linha 80 com números.");
    }
  });

  test("a synced preference unfolds and refolds a mounted message", async () => {
    const { state, services } = await open(
      withChatPrefs(seedState({ messages: [said("a1", ADA_ID, body, 2), later] })),
    );
    const words = row("a1").querySelector(".msg-clip");
    for (const fullMessages of [true, false]) {
      withChatPrefs(state, { fullMessages });
      await act(async () => services.queryClient.invalidateQueries({ queryKey: keys.me }));
      await settle(4);
      expect(row("a1").querySelector(".msg-clip")).toBe(words);
      expect(row("a1").querySelector(".msg-clip--cut") !== null).toBe(!fullMessages);
      expect(within(row("a1")).queryByRole("button", { name: "Ver mais" }) !== null).toBe(!fullMessages);
    }
  });

  test("my own tall message, with a word that never breaks, clips the same way inside its bubble", async () => {
    const mine = `${TALL} ${"semespaco".repeat(300)}\n\n${body}`;
    await open(seedState({ messages: [said("m1", "u-walter", mine, 2), later] }));
    expect(row("m1").querySelector(".ac-msg__text > .md.msg-clip--cut")).not.toBeNull();
    expect(within(row("m1")).getByRole("button", { name: "Ver mais" })).toBeTruthy();
  });

  test("Ver mais opens the whole message in place, for good: no dialog, no Ver menos, the focus on its words", async () => {
    await open(seedState({ messages: [said("a1", ADA_ID, body, 2), later] }));
    const words = row("a1").querySelector<HTMLElement>(".ac-msg__text > .md.msg-clip--cut");
    await act(async () => fireEvent.click(within(row("a1")).getByRole("button", { name: "Ver mais" })));
    expect(screen().queryByRole("dialog")).toBeNull();
    // The same words where they were, uncut, with nothing that folds them back.
    expect(row("a1").querySelector(".ac-msg__text > .md.msg-clip")).toBe(words);
    expect(words?.classList.contains("msg-clip--cut")).toBe(false);
    expect(within(row("a1")).queryByRole("button", { name: /^Ver (mais|menos)$/ })).toBeNull();
    expect(row("a1").querySelector<HTMLElement>(".msg-clip__foot")?.hidden).toBe(true);
    expect(words?.querySelector("strong")?.textContent).toBe("números");
    // The button that opened it is gone: the focus moves to the words, for keyboards and screen readers.
    expect(document.activeElement === words).toBe(true);
  });

  test("Copiar texto stays in the message's ⋯ menu, with the whole message", async () => {
    const copied: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text: string) => void copied.push(text) },
    });
    await open(seedState({ messages: [said("a1", ADA_ID, body, 2), later] }));
    const more = within(row("a1")).getByRole("button", { name: "Mais ações da mensagem" });
    more.focus();
    await act(async () => {
      fireEvent.keyDown(more, { key: "Enter" });
      fireEvent.keyUp(more, { key: "Enter" });
    });
    await settle(2);
    await act(async () =>
      fireEvent.click(within(screen().getByRole("menu")).getByRole("menuitem", { name: "Copiar texto" })),
    );
    await settle(2);
    expect(copied).toEqual([body]);
  });

  test("opening it lets go of the end: what grows below no longer pulls the list from the words", async () => {
    const sizes = watchSizes();
    try {
      await open(seedState({ messages: [said("a1", ADA_ID, body, 2), later] }));
      const { log, grow } = sizes.list();
      await grow(2100);
      expect(log.scrollTop).toBe(2100);
      await act(async () => fireEvent.click(within(row("a1")).getByRole("button", { name: "Ver mais" })));
      await grow(4100);
      expect(log.scrollTop).toBe(2100);
    } finally {
      sizes.undo();
    }
  });

  test("the newest message, the answer to my latest and one that mentions me show whole; older long ones clip", async () => {
    await open(
      seedState({
        messages: [
          said("a0", ADA_ID, body, 6),
          said("j0", "u-joao", `@walter ${body}`, 5),
          said("w1", "u-walter", "Me manda o relatório?", 4),
          said("a1", ADA_ID, body, 3),
          said("a2", ADA_ID, body, 2),
        ],
      }),
    );
    expect(row("a0").querySelector(".msg-clip--cut")).not.toBeNull();
    for (const id of ["j0", "a1", "a2"]) {
      expect({ id, cut: row(id).querySelector(".msg-clip--cut") !== null }).toEqual({ id, cut: false });
      expect(within(row(id)).queryByRole("button", { name: "Ver mais" })).toBeNull();
    }
  });

  test("shown whole once, it stays whole as newer messages arrive under it", async () => {
    await open(seedState({ messages: [said("a1", ADA_ID, body, 2)] }));
    expect(row("a1").querySelector(".msg-clip--cut")).toBeNull();
    await act(async () => fireEvent.change(composer(), { target: { value: "obrigado" } }));
    await act(async () => fireEvent.keyDown(composer(), { key: "Enter" }));
    await settle(4);
    expect(screen().getAllByRole("article").at(-1)?.textContent).toContain("obrigado");
    expect(row("a1").querySelector(".msg-clip--cut")).toBeNull();
    expect(within(row("a1")).queryByRole("button", { name: "Ver mais" })).toBeNull();
  });

  test("opened with Ver mais, it stays open after leaving the conversation and coming back", async () => {
    const { router } = await open(seedState({ messages: [said("a1", ADA_ID, body, 2), later] }));
    await act(async () => fireEvent.click(within(row("a1")).getByRole("button", { name: "Ver mais" })));
    for (const channelId of [GENERAL_ID, ENG_ID]) {
      await act(() => router.navigate({ to: "/org/$orgId/c/$channelId", params: { orgId: ORG_ID, channelId } }));
      await settle(6);
    }
    expect(row("a1").querySelector(".msg-clip--cut")).toBeNull();
    expect(within(row("a1")).queryByRole("button", { name: "Ver mais" })).toBeNull();
  });

  test("near the rule, a scrollbar that comes and goes with the cut never flips it between clipped and whole", async () => {
    const native = globalThis.ResizeObserver;
    const observers: ResizeObserverCallback[] = [];
    globalThis.ResizeObserver = class {
      constructor(cb: ResizeObserverCallback) {
        observers.push(cb);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    try {
      await open(seedState({ messages: [said("a1", ADA_ID, body, 2), later] }));
      const words = row("a1").querySelector<HTMLElement>(".msg-clip") as HTMLElement;
      // Whole, the list scrolls and its scrollbar narrows the column: the words run past the rule. Cut, the list fits,
      // the scrollbar goes and the wider column holds them under it.
      Object.defineProperty(words, "scrollHeight", {
        configurable: true,
        get: () => (words.classList.contains("msg-clip--cut") ? LONG_MESSAGE.over - 10 : LONG_MESSAGE.over + 10),
      });
      const states: boolean[] = [];
      for (let i = 0; i < 6; i++) {
        await act(async () => {
          for (const cb of observers) cb([], {} as ResizeObserver);
        });
        states.push(words.classList.contains("msg-clip--cut"));
      }
      expect(states).toEqual([true, true, true, true, true, true]);
    } finally {
      globalThis.ResizeObserver = native;
    }
  });

  test("a cut message is as tall as the rule it is measured by says", async () => {
    const unstyle = applyStyles(await appCss());
    await open(seedState({ messages: [said("a1", ADA_ID, body, 2), later] }));
    const words = row("a1").querySelector(".msg-clip--cut") as HTMLElement;
    expect(styleOf(words, "max-height")).toBe(`${LONG_MESSAGE.shows}px`);
    unstyle();
  });
});

describe("a block taller than its card", () => {
  const INLINE = 420;
  const view = () => document.querySelector<HTMLElement>(".live-block__view") as HTMLElement;
  const api = () => {
    const out = createFakeApi();
    out.artifacts.blockState = async (_orgId, id) => ({ id, version: 1, rev: 0, state: {}, changes: {} });
    return out;
  };
  /** Cut with Ver mais; one press shows it whole for good, here and when it is drawn again. */
  const opensForGood = async (draw: () => Promise<unknown>, whole: number) => {
    await draw();
    expect([view().style.height, view().dataset.cut]).toEqual([`${INLINE}px`, "true"]);
    await act(async () => fireEvent.click(screen().getByRole("button", { name: "Ver mais" })));
    const isWhole = () => {
      expect([view().style.height, view().dataset.cut]).toEqual([`${whole}px`, undefined]);
      expect(screen().queryByRole("button", { name: /^Ver / })).toBeNull();
    };
    isWhole();
    cleanup();
    await draw();
    isWhole();
  };

  test("the app's own block opens whole with Ver mais, and nothing folds it back", async () => {
    const spec = { parts: [{ type: "text", text: "Uma parte alta" }] };
    await opensForGood(async () => {
      await renderPage(<SpecBlock id="b-spec" version={1} spec={spec} agentId={ADA_ID} />, { api: api(), org: true });
      await settle(4);
    }, TALL_BLOCK);
  });

  test("an agent's page opens whole with Ver mais, and nothing folds it back", async () => {
    const unwatch = onScreen("div:has(> .live-block__view)");
    await opensForGood(async () => {
      await renderPage(<LiveBlock id="b-page" version={1} title="Jogo" html="<p>oi</p>" agentId={ADA_ID} />, {
        api: api(),
        org: true,
      });
      await settle(4);
      const run = screen().queryByRole("button", { name: "Abrir bloco" });
      if (run) await act(async () => fireEvent.click(run));
      await settle(6);
      const source = document.querySelector("iframe")?.contentWindow;
      const data = { agentes: 1, type: "height", height: 900 };
      await act(async () => void window.dispatchEvent(new MessageEvent("message", { data, source })));
    }, 900);
    unwatch();
  });

  /** The conversation with one message, an agent's page in it. */
  const withPage = async () => {
    const state = seedState({ messages: [] });
    return open(state, async (api) => {
      const { id } = await api.artifacts.create(ORG_ID, {
        title: "Jogo",
        channelId: ENG_ID,
        content: { kind: "block", subtitle: "", html: "<p>oi</p>" },
      });
      state.messages.push(said("b1", ADA_ID, "Pronto.", 2, { meta: { artifacts: [{ id, version: 1 }] } }));
    });
  };

  test("an agent's page that never starts says so, with a button that asks for it again", async () => {
    const unwatch = onScreen("div:has(> .live-block__view)");
    const later = globalThis.setTimeout;
    // The page is given seconds to start, twice.
    globalThis.setTimeout = ((fn: () => void, ms = 0) => later(fn, ms >= 4000 ? 0 : ms)) as typeof setTimeout;
    try {
      await withPage();
      await act(async () => fireEvent.click(within(row("b1")).getByRole("button", { name: "Abrir bloco" })));
      await settle(6);
      expect(within(row("b1")).getByText("Esta parte não abriu")).toBeTruthy();
      expect(within(row("b1")).getByRole("button", { name: "Pedir de novo" })).toBeTruthy();
    } finally {
      globalThis.setTimeout = later;
      unwatch();
    }
  });

  test.each([
    ["a conversation longer than the window", 2100],
    ["one that still fits it", 500],
  ])("an agent's page in %s grows down from where it is opened, and stays near the list's edge", async (_, tallest) => {
    const edge = pastListEdge(400);
    const sizes = watchSizes();
    const unstyle = applyStyles(await appCss());
    try {
      await withPage();
      const { log, grow } = sizes.list();
      await grow(tallest);
      expect(log.scrollTop).toBe(tallest);
      await act(async () => fireEvent.click(within(row("b1")).getByRole("button", { name: "Abrir bloco" })));
      await grow(2460);
      expect(log.scrollTop).toBe(tallest);
      // Near the list, though it had nothing to scroll yet: the window's own margin never reaches past what it cuts.
      await settle(4);
      expect(row("b1").querySelector("iframe") !== null).toBe(true);
      await act(async () => edge.scroll(800));
      expect(row("b1").querySelector("iframe") !== null).toBe(false);
    } finally {
      sizes.undo();
      unstyle();
      edge.undo();
    }
  });
});

describe("a message past the length limit", () => {
  const over = "x".repeat(MAX_MESSAGE_LENGTH + 5_000);

  test("the composer says the sizes before sending, holds the send, and offers the text as a file", async () => {
    const { state } = await open();
    await act(async () => fireEvent.change(composer(), { target: { value: over } }));
    const notice = document.querySelector<HTMLElement>(".ac-composer__notice");
    expect(notice?.textContent).toContain("A mensagem tem 105.000 caracteres e o limite é 100.000.");
    await act(async () => fireEvent.keyDown(composer(), { key: "Enter" }));
    await settle(2);
    expect(state.calls.filter((c) => c.method === "chat.post")).toHaveLength(0);
    expect(composer().value).toBe(over);

    await act(async () =>
      fireEvent.click(within(notice as HTMLElement).getByRole("button", { name: "Enviar como arquivo" })),
    );
    await settle(4);
    expect(state.calls.find((c) => c.method === "artifacts.upload")?.args[1]).toBe("mensagem.txt");
    expect(composer().value).toBe("");
    expect(document.querySelector(".ac-composer__notice")).toBeNull();
  });

  test("refused by the server all the same: the row says the sizes, and Editar returns the text to the field", async () => {
    const state = seedState({
      failPosts: new ApiError(400, "message.too_long", "Message is longer than 100000 characters", {
        length: 120_000,
        max: 100_000,
      }),
    });
    await open(state);
    await act(async () => fireEvent.change(composer(), { target: { value: "texto recusado" } }));
    await act(async () => fireEvent.keyDown(composer(), { key: "Enter" }));
    await settle(4);
    const failed = screen()
      .getAllByRole("article")
      .find((a) => a.textContent?.includes("texto recusado")) as HTMLElement;
    expect(within(failed).getByRole("alert").textContent).toBe(
      "Não enviada. A mensagem tem 120.000 caracteres e o limite é 100.000. Envie o texto como arquivo.Editar",
    );
    // Something typed meanwhile stays: the refused text goes in before it.
    await act(async () => fireEvent.change(composer(), { target: { value: "outro rascunho" } }));
    await act(async () => fireEvent.click(within(failed).getByRole("button", { name: "Editar" })));
    await settle(2);
    expect(composer().value).toBe("texto recusado\n\noutro rascunho");
    expect(
      screen()
        .queryAllByRole("article")
        .some((a) => a.textContent?.includes("Não enviada")),
    ).toBe(false);
  });
});

// The whole suite shares one DOM: the next files measure with its own getters again.
afterAll(() => {
  for (const key of ["scrollHeight", "clientHeight"] as const) {
    const own = heights[key];
    if (own) Object.defineProperty(HTMLElement.prototype, key, own);
    else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[key];
  }
});
