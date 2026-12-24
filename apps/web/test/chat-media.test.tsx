import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { previewBody } from "@agenteschat/client/lib/message-body";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createI18n } from "@/i18n";
import { ADA_ID, createFakeApi, ENG_ID, type FakeState, NOW, ORG_ID, seedState, withChatPrefs } from "./fake-api";
import { notification } from "./fakes/notifications";
import { onScreen, renderApp, screen, settle } from "./render";

afterEach(() => {
  cleanup();
  try {
    localStorage.clear();
  } catch {}
});

const open = async (state: FakeState = seedState()) => {
  const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
  await settle(6);
  const socket = r.sockets.last();
  await act(async () => socket.open());
  await settle(2);
  return { ...r, state };
};
const click = (el: Element) => act(async () => fireEvent.click(el));
const row = (id: string) => document.querySelector(`article[data-message-id="${id}"]`) as HTMLElement;
const minutesAgo = (m: number) => new Date(NOW.getTime() - m * 60_000).toISOString();

/** The composer's "+" menu, opened with the keys as a person would. */
const openAdd = async () => {
  const plus = screen().getByRole("button", { name: "Adicionar" });
  plus.focus();
  await act(async () => {
    fireEvent.keyDown(plus, { key: "Enter" });
    fireEvent.keyUp(plus, { key: "Enter" });
  });
  await settle(1);
  return screen().getByRole("menu", { name: "Adicionar" });
};
/** The composer's one picker (ADR 0091), opened from its "+" menu. */
const openPicker = async () => {
  await click(within(await openAdd()).getByRole("menuitem", { name: /^Emojis, GIFs e figurinhas/ }));
  await settle(3);
  return screen().getByRole("dialog", { name: "Emojis, GIFs e figurinhas" });
};
const tabsOf = (dialog: HTMLElement) =>
  within(within(dialog).getByRole("tablist", { name: "O que mandar" }))
    .getAllByRole("tab")
    .map((t) => t.textContent);
const pickTab = async (dialog: HTMLElement, name: string) => {
  await act(async () => fireEvent.mouseDown(within(dialog).getByRole("tab", { name }), { button: 0 }));
  await settle(4);
};
const posted = (state: FakeState) => state.calls.filter((c) => c.method === "chat.post").map((c) => c.args[2]);

const GIF_MEDIA = { kind: "gif", provider: "giphy", id: "gif-party", title: "party cat", width: 480, height: 360 };
const mediaPath = (id: string, size: string) => `/api/app/organizations/${ORG_ID}/gifs/${id}/media?size=${size}`;

describe("the composer's picker: Emojis, GIFs and Figurinhas (ADR 0091)", () => {
  test("one picker with three tabs; a GIF goes at once, alone, and shows from our server", async () => {
    const { state } = await open();
    const dialog = await openPicker();
    expect(tabsOf(dialog)).toEqual(["Emojis", "GIFs", "Figurinhas"]);
    await pickTab(dialog, "GIFs");
    expect(within(dialog).getByRole("searchbox", { name: "Buscar GIFs" })).toBeTruthy();
    expect(within(dialog).getByText("GIFs do GIPHY")).toBeTruthy();
    // The picker's files come from our server too.
    const cell = within(dialog).getByRole("button", { name: "GIF: party cat" });
    expect(cell.querySelector("img")?.getAttribute("src")).toBe(mediaPath("gif-party", "preview"));
    await click(cell);
    await settle(4);
    expect(posted(state)).toEqual([expect.objectContaining({ body: "", media: { kind: "gif", id: "gif-party" } })]);
    expect(screen().queryByRole("dialog")).toBeNull();
    // The message is the GIF alone, at its proportions (still here: these tests run with reduced motion).
    const gif = screen().getByRole("img", { name: "GIF: party cat" });
    expect(gif.getAttribute("src")).toBe(mediaPath("gif-party", "still"));
    expect(gif.closest("article")?.querySelector(".ac-msg__text")).toBeNull();
    expect(gif.closest(".ac-gif")?.querySelector(".ac-gif__mark")?.textContent).toBe("GIF");
  });

  test("a sticker: each agent's seven moods; one click sends it, drawn from the agent's look", async () => {
    const { state } = await open();
    const dialog = await openPicker();
    await pickTab(dialog, "Figurinhas");
    const ada = within(dialog).getByRole("region", { name: "Ada" });
    expect(within(ada).getAllByRole("button")).toHaveLength(7);
    expect(within(dialog).getByRole("region", { name: "Atlas" })).toBeTruthy();
    await click(within(ada).getByRole("button", { name: "Figurinha da Ada: comemorando" }));
    await settle(4);
    expect(posted(state)).toEqual([
      expect.objectContaining({ body: "", media: { kind: "sticker", agentId: ADA_ID, mood: "celebrate" } }),
    ]);
    const sticker = screen().getByRole("img", { name: "Figurinha da Ada: comemorando" });
    expect(sticker.tagName).toBe("CANVAS");
    expect(sticker.closest("article")?.querySelector(".ac-msg__text")).toBeNull();
  });

  test("the tabs follow the workspace and the server; with neither, the emoji picker it always was", async () => {
    const cases: [FakeState["media"], string[]][] = [
      [{ gifsAvailable: false }, ["Emojis", "Figurinhas"]],
      [{ gifs: false }, ["Emojis", "Figurinhas"]],
      [{ agentStickers: false }, ["Emojis", "GIFs"]],
    ];
    for (const [media, tabs] of cases) {
      await open(seedState({ media }));
      expect(tabsOf(await openPicker())).toEqual(tabs);
      cleanup();
    }
    // No agents: no stickers to send; GIFs off too: no tabs at all.
    const empty = seedState({ media: { gifs: false } });
    empty.agents = [];
    await open(empty);
    await click(within(await openAdd()).getByRole("menuitem", { name: /^Emoji/ }));
    await settle(3);
    const plain = screen().getByRole("dialog", { name: "Emojis" });
    expect(within(plain).queryByRole("tablist")).toBeNull();
    expect(within(plain).getByRole("searchbox", { name: "Buscar emoji" })).toBeTruthy();
  });

  test("the picker opens once the menu is gone, and takes the focus", async () => {
    // Opened while the menu still faded out, it landed under the pointer on top of the menu; the menu's item got a
    // pointer leave, the menu took the focus back and the picker closed at once, so the item seemed to do nothing.
    await open();
    // In the order things entered and left the page: was the menu still there when the picker came in?
    const has = (n: Node, role: string) =>
      n instanceof Element && (n.matches(`[role="${role}"]`) || n.querySelector(`[role="${role}"]`) !== null);
    let menuOpen = false;
    const seen: { menuUnder?: boolean } = {};
    const watch = new MutationObserver((records) => {
      for (const r of records) {
        for (const n of r.removedNodes) if (has(n, "menu")) menuOpen = false;
        for (const n of r.addedNodes) {
          if (has(n, "menu")) menuOpen = true;
          if (seen.menuUnder === undefined && has(n, "dialog")) seen.menuUnder = menuOpen;
        }
      }
    });
    watch.observe(document.body, { childList: true, subtree: true });
    const dialog = await openPicker();
    watch.disconnect();
    expect(seen.menuUnder).toBe(false);
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  test("the reaction picker stays emoji only", async () => {
    await open();
    const bar = within(row("m-1")).getByRole("toolbar", { name: "Ações da mensagem de João" });
    await click(within(bar).getByRole("button", { name: "Reagir" }));
    await settle(2);
    expect(within(screen().getByRole("dialog", { name: "Emojis" })).queryByRole("tablist")).toBeNull();
  });

  test("GIFs turned off meanwhile: the tab says so in words", async () => {
    const { state } = await open();
    const dialog = await openPicker();
    state.media = { gifs: false };
    await pickTab(dialog, "GIFs");
    expect(within(dialog).getByRole("status").textContent).toContain("Os GIFs estão desligados neste workspace.");
  });
});

describe("GIFs and stickers in the conversation", () => {
  const withMedia = () => {
    const state = seedState();
    state.messages.push(
      {
        id: "m-gif",
        channelId: ENG_ID,
        threadId: null,
        author: { type: "person", id: "u-joao" },
        body: "",
        mentionedAgentIds: [],
        agentRunId: null,
        meta: { media: GIF_MEDIA },
        createdAt: minutesAgo(50),
      },
      {
        id: "m-thanks",
        channelId: ENG_ID,
        threadId: null,
        author: { type: "agent", id: ADA_ID },
        body: "De nada!",
        mentionedAgentIds: [],
        agentRunId: "r-thanks",
        createdAt: minutesAgo(49),
      },
      // Ada's sticker right after her reply: silent, a message of its own (it carries her reply's run).
      {
        id: "m-sticker",
        channelId: ENG_ID,
        threadId: null,
        author: { type: "agent", id: ADA_ID },
        body: "",
        mentionedAgentIds: [],
        agentRunId: "r-thanks",
        meta: { media: { kind: "sticker", agentId: ADA_ID, mood: "love" }, mediaAfter: "m-thanks" },
        createdAt: minutesAgo(48.9),
      },
      {
        id: "m-quote",
        channelId: ENG_ID,
        threadId: null,
        author: { type: "person", id: "u-walter" },
        body: "Hahaha",
        mentionedAgentIds: [],
        agentRunId: null,
        meta: {
          replyTo: {
            messageId: "m-gif",
            threadId: null,
            author: { type: "person", id: "u-joao" },
            authorName: "João",
            excerpt: "",
            mediaKind: "gif",
          },
        },
        createdAt: minutesAgo(48),
      },
    );
    return state;
  };

  test("a GIF: no words, its mark, still until hovered (reduced motion), then it plays", async () => {
    await open(withMedia());
    const gif = within(row("m-gif")).getByRole("img", { name: "GIF: party cat" });
    expect(row("m-gif").querySelector(".ac-msg__text")).toBeNull();
    expect(gif.getAttribute("src")).toBe(mediaPath("gif-party", "still"));
    expect([gif.getAttribute("width"), gif.getAttribute("height")]).toEqual(["480", "360"]);
    const frame = gif.closest(".ac-gif") as HTMLElement;
    await act(async () => fireEvent.mouseEnter(frame));
    expect(within(row("m-gif")).getByRole("img", { name: "GIF: party cat" }).getAttribute("src")).toBe(
      mediaPath("gif-party", "full"),
    );
  });

  test("a GIF the server no longer serves says so with its title, no broken picture", async () => {
    await open(withMedia());
    await act(async () => fireEvent.error(within(row("m-gif")).getByRole("img", { name: "GIF: party cat" })));
    const card = within(row("m-gif")).getByRole("img", { name: "GIF não está mais disponível. GIF: party cat" });
    expect(card.tagName).toBe("SPAN");
    expect(card.querySelector("img")).toBeNull();
    expect(card.textContent).toContain("party cat");
    expect(card.querySelector(".ac-gif__gone")?.textContent).toBe("GIF não está mais disponível");
  });

  test("an agent's sticker after its reply: no words, a reaction, never the reply's feedback", async () => {
    await open(withMedia());
    const sticker = row("m-sticker");
    expect(within(sticker).getByRole("img", { name: "Figurinha da Ada: amei" }).tagName).toBe("CANVAS");
    expect(sticker.querySelector(".ac-msg__text")).toBeNull();
    expect(within(sticker).queryByRole("button", { name: "Útil" })).toBeNull();
    const bar = within(sticker).getByRole("toolbar", { name: "Ações da mensagem de Ada" });
    expect(within(bar).getByRole("button", { name: "Reagir" })).toBeTruthy();
    // The reply keeps its own feedback.
    await act(async () => fireEvent.mouseEnter(row("m-thanks")));
    expect(within(row("m-thanks")).getByRole("button", { name: "Útil" })).toBeTruthy();
  });

  test("a quote of a GIF says GIF", async () => {
    await open(withMedia());
    expect(
      within(row("m-quote")).getByRole("button", { name: "Resposta a João: GIF. Ver a mensagem" }).textContent,
    ).toContain("GIF");
  });
});

describe("in Bolhas, what someone sent with no words", () => {
  test("holds its time under it, always seen, as their words do: a GIF, a sticker, a file; mine keeps the hover", async () => {
    const state = withChatPrefs(seedState(), { channelStyle: "bubbles" });
    const api = createFakeApi(state);
    const { id } = await api.artifacts.upload(ORG_ID, new File(["x"], "plano.pdf", { type: "application/pdf" }));
    const file = { artifacts: [{ id, version: 1, title: "plano.pdf", kind: "file" }] };
    const send = (key: string, userId: string, meta: object, body = "") =>
      state.messages.push({
        id: key,
        channelId: ENG_ID,
        threadId: null,
        author: { type: "person", id: userId },
        body,
        mentionedAgentIds: [],
        agentRunId: null,
        meta: meta as never,
        createdAt: minutesAgo(1),
      });
    send("words", "u-joao", {}, "Segue o plano.");
    send("gif", "u-joao", { media: GIF_MEDIA });
    send("sticker", "u-joao", { media: { kind: "sticker", agentId: ADA_ID, mood: "celebrate" } });
    send("file", "u-joao", file);
    send("both", "u-joao", file, "Com o orçamento.");
    send("mine", "u-walter", file);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(10);
    const time = row("words").querySelector(".ac-msg__text > .ac-msg__in-time time")?.textContent;
    expect(time).toContain(":");
    for (const key of ["gif", "sticker", "file"]) {
      expect(row(key).querySelector(".ac-msg__stamp > .ac-msg__in-time time")?.textContent).toBe(time as string);
      // Said once, and nowhere it has to be looked for.
      expect(row(key).querySelectorAll(".ac-msg__time time")).toHaveLength(1);
    }
    // Sent with words, the bubble has it, and the file under it none of its own.
    expect(row("both").querySelectorAll("time")).toHaveLength(1);
    expect(row("both").querySelector(".ac-msg__text > .ac-msg__in-time time")?.textContent).toBe(time as string);
    expect(row("mine").querySelector(".ac-msg__in-time")).toBeNull();
    expect(row("mine").querySelector(".ac-msg__bubble-time time")?.textContent).toBe(time as string);
  });
});

describe("Responder on a media-only message that just arrived", () => {
  // The live echo starts the message's thread list: it holds the message, so the panel never opens empty.
  const kinds = [
    ["a GIF", { media: GIF_MEDIA }, ".ac-gif"],
    ["a sticker", { media: { kind: "sticker", agentId: ADA_ID, mood: "love" } }, "canvas[role=img]"],
    // One picture or one PDF alone opens its comments instead (file-comments.test.tsx): two pictures, a zip.
    ["two images", "image", ".artifact-tile[data-media] img"],
    ["a file", "file", ".artifact-item"],
    ["a voice message", { voice: { clipId: "clip-1", durationMs: 4000, peaks: [0.2, 0.6, 0.4] } }, ".ac-voice"],
  ] as const;
  for (const [what, meta, selector] of kinds) {
    test(`${what}: the thread panel shows it as the root`, async () => {
      const state = seedState();
      const api = createFakeApi(state);
      const upload = async (name: string, type: string) =>
        (await api.artifacts.upload(ORG_ID, new File([new Uint8Array([137, 80, 78, 71])], name, { type }))).id;
      const realMeta =
        meta === "image"
          ? {
              artifacts: [
                { id: await upload("tela.png", "image/png"), version: 1 },
                { id: await upload("tela-2.png", "image/png"), version: 1 },
              ],
            }
          : meta === "file"
            ? { artifacts: [{ id: await upload("notas.zip", "application/zip"), version: 1 }] }
            : meta;
      const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
      await settle(6);
      const socket = r.sockets.last();
      await act(async () => socket.open());
      await settle(2);
      const message = {
        id: "m-live",
        channelId: ENG_ID,
        threadId: null,
        author: { type: "person" as const, id: "u-joao" },
        body: "",
        mentionedAgentIds: [],
        agentRunId: null,
        meta: realMeta,
        createdAt: new Date().toISOString(),
      };
      state.messages.push(message);
      await act(async () =>
        socket.push({
          type: "event",
          channelId: ENG_ID,
          event: { channelId: ENG_ID, type: "message.created", messageId: message.id, message },
        }),
      );
      await settle(4);
      await act(async () => fireEvent.mouseEnter(row("m-live")));
      await click(within(within(row("m-live")).getByRole("toolbar")).getByRole("button", { name: "Responder" }));
      await settle(8);
      const panel = screen().getByRole("complementary", { name: "Thread" });
      const root = panel.querySelector('article[data-message-id="m-live"]');
      expect(root).toBeTruthy();
      expect(root?.querySelector(selector)).toBeTruthy();
    });
  }
});

describe("where a message's words would show", () => {
  test("the inbox: a sticker with no words says Figurinha", async () => {
    const state = seedState({
      notifications: [
        notification({
          id: "n-sticker",
          kind: "dm",
          actors: [{ type: "user", id: "u-joao" }],
          source: { dmId: "dm-1" },
          latest: { media: "sticker" },
        }),
      ],
    });
    await renderApp(`/org/${ORG_ID}/notifications`, { api: createFakeApi(state) });
    await settle(8);
    // Where it happened leads the line, then the sticker's word.
    expect(document.querySelector('[data-n="n-sticker"] .ib-row__sub')?.textContent).toBe(
      "Mensagem direta · Figurinha",
    );
  });

  test("a message list's preview: the word for a GIF or a sticker with no text, in the person's language", () => {
    const t = createI18n("pt-BR").t;
    expect(previewBody(t, "", null, "gif")).toBe("GIF");
    expect(previewBody(t, "", { media: { kind: "sticker" } })).toBe("Figurinha");
    const en = createI18n("en").t;
    expect(previewBody(en, "", null, "sticker")).toBe("Sticker");
  });
});

describe("a message with many files", () => {
  /** A message of `files` (name, type) from João, and the details its tiles asked for. */
  const withFiles = async (files: [string, string][], caption?: string) => {
    const state = seedState();
    if (caption) withChatPrefs(state, { channelStyle: "bubbles" });
    const api = createFakeApi(state);
    const ids = [];
    for (const [name, type] of files)
      ids.push((await api.artifacts.upload(ORG_ID, new File([new Uint8Array([1])], name, { type }))).id);
    state.messages.push({
      id: "m-files",
      channelId: ENG_ID,
      threadId: null,
      author: { type: "person" as const, id: "u-joao" },
      body: caption ?? "",
      mentionedAgentIds: [],
      agentRunId: null,
      meta: {
        artifacts: ids.map((id, i) => ({
          id,
          version: 1,
          ...(caption ? { name: files[i]?.[0], contentType: files[i]?.[1], size: 1 } : {}),
        })),
      },
      createdAt: minutesAgo(1),
    });
    const asked = new Set<string>();
    const get = api.artifacts.get;
    api.artifacts.get = (orgId, id, version) => {
      asked.add(id);
      return get(orgId, id, version);
    };
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(10);
    return { ids, asked };
  };
  const tiles = () => row("m-files").querySelectorAll(".artifact-cards > *").length;

  test("the overflow lists every attachment and opens the gallery at the chosen photo", async () => {
    const caption = "O lago ao amanhecer";
    const { ids, asked } = await withFiles(
      Array.from({ length: 7 }, (_, i) => [`vista-${i + 1}.png`, "image/png"]),
      caption,
    );
    const message = row("m-files");
    expect(tiles()).toBe(4);
    expect([...asked].sort()).toEqual(ids.slice(0, 4).sort());
    const count = within(message).getByText("+3");
    expect(
      count.compareDocumentPosition(within(message).getByText(caption)) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    const tile = count.closest(".artifact-tile");
    if (!tile) throw new Error("The album is missing its fourth photo");
    await click(within(tile as HTMLElement).getByRole("button", { name: /Abrir.*7 arquivos/ }));
    await settle(4);
    const list = screen().getByRole("dialog", { name: /7 arquivos/ });
    await click(within(list).getByRole("button", { name: /vista-4/ }));
    await settle(6);
    const viewer = screen().getByRole("dialog", { name: /vista-4/ });
    expect(within(viewer).getByText("4 de 7")).toBeTruthy();
    await click(within(viewer).getByRole("button", { name: "Próxima imagem" }));
    await settle(6);
    const next = screen().getByRole("dialog", { name: /vista-5/ });
    expect(within(next).getByText("5 de 7")).toBeTruthy();
    expect(tiles()).toBe(4);
  });

  test("photos and videos share the same viewer and skip a PDF between them", async () => {
    const undo = onScreen(".artifact-tile__video");
    try {
      await withFiles(
        [
          ["sol.png", "image/png"],
          ["brief.pdf", "application/pdf"],
          ["lua.mp4", "video/mp4"],
        ],
        "Fotos e material de apoio",
      );
      const message = row("m-files");
      const video = message.querySelector("video");
      if (!video) throw new Error("Missing the album video");
      expect(video.autoplay).toBe(false);
      expect(video.preload).toBe("metadata");
      expect(video.muted).toBe(true);
      Object.defineProperty(video, "duration", { value: 77 });
      await act(async () => fireEvent.loadedMetadata(video));
      expect(within(message).getByText("1:17")).toBeTruthy();
      const pdf = within(message).getByRole("button", { name: /Abrir brief.pdf/ });
      expect(video.compareDocumentPosition(pdf) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      await click(within(message).getByRole("button", { name: /Abrir lua.mp4/ }));
      await settle(6);
      const viewer = screen().getByRole("dialog", { name: /lua.mp4/ });
      expect(within(viewer).getByText("2 de 2")).toBeTruthy();
      await click(within(viewer).getByRole("button", { name: "Imagem anterior" }));
      await settle(6);
      expect(screen().getByRole("dialog", { name: /sol.png/ })).toBeTruthy();
    } finally {
      undo();
    }
  });

  test("a mixed album lists hidden documents in send order and opens the selected file", async () => {
    await withFiles(
      [
        ["sol.png", "image/png"],
        ["brief.pdf", "application/pdf"],
        ["lua.mp4", "video/mp4"],
        ["mapa.txt", "text/plain"],
        ["agenda.txt", "text/plain"],
      ],
      "Capa",
    );
    const message = row("m-files");
    expect(within(message).queryByText("agenda.txt")).toBeNull();
    await click(within(message).getByRole("button", { name: /\+ 1 arquivo/ }));
    await settle(4);
    const list = screen().getByRole("dialog", { name: /5 arquivos/ });
    const names = within(list)
      .getAllByRole("button")
      .map((button) => button.textContent)
      .filter(Boolean);
    expect(names.map((name) => name?.split(".")[0])).toEqual(["sol", "brief", "lua", "mapa", "agenda"]);
    await click(within(list).getByRole("button", { name: /agenda.txt/ }));
    await settle(6);
    expect(screen().getByRole("dialog", { name: /agenda.txt/ })).toBeTruthy();
  });

  test("a file in a batch keeps its place and its action after the text", async () => {
    const caption = "Fotos e material de apoio";
    await withFiles(
      [
        ["sol.png", "image/png"],
        ["lua.png", "image/png"],
        ["brief.pdf", "application/pdf"],
      ],
      caption,
    );
    const message = row("m-files");
    expect(tiles()).toBe(3);
    const file = within(message).getByText("brief.pdf");
    expect(
      within(message).getByText(caption).compareDocumentPosition(file) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  test("past six: five rows and a '+ N arquivos' one, which lists them all and asks for no more details", async () => {
    const { ids, asked } = await withFiles(
      Array.from({ length: 9 }, (_, i) => [`notas-${i + 1}.txt`, "text/plain"]),
      "As notas",
    );
    expect(tiles()).toBe(6);
    await click(within(row("m-files")).getByRole("button", { name: "+ 4 arquivos" }));
    await settle(4);
    const list = screen().getByRole("dialog", { name: "9 arquivos" });
    expect([...asked].sort()).toEqual(ids.slice(0, 5).sort());
    await click(within(list).getByRole("button", { name: /notas-9\.txt/ }));
    await settle(6);
    expect(screen().getByRole("dialog", { name: /notas-9\.txt/ })).toBeTruthy();
    // The message itself keeps its fold.
    expect(tiles()).toBe(6);
  });

  test("six files show all six; no '+ 1'", async () => {
    await withFiles(Array.from({ length: 6 }, (_, i) => [`notas-${i + 1}.txt`, "text/plain"]));
    expect(tiles()).toBe(6);
    expect(within(row("m-files")).queryByRole("button", { name: /arquivo/ })).toBeNull();
  });

  test("97 videos: five tiles ask for their details, and no video loads until it comes near the screen", async () => {
    const { ids, asked } = await withFiles(Array.from({ length: 97 }, (_, i) => [`clip-${i + 1}.mp4`, "video/mp4"]));
    expect(tiles()).toBe(6);
    expect([...asked].sort()).toEqual(ids.slice(0, 5).sort());
    const videos = () => [...row("m-files").querySelectorAll("video")];
    // happy-dom never says a tile is in sight: none has a source yet.
    expect(videos().length).toBeLessThanOrEqual(5);
    expect(videos().filter((v) => v.getAttribute("src"))).toHaveLength(0);
    expect(within(row("m-files")).getByRole("button", { name: "+ 92 arquivos" })).toBeTruthy();
  });

  test("in sight, each of the five reads only its first frame, never the video", async () => {
    const undo = onScreen(".ac-video");
    try {
      await withFiles(Array.from({ length: 97 }, (_, i) => [`clip-${i + 1}.mp4`, "video/mp4"]));
      const videos = [...row("m-files").querySelectorAll("video")];
      expect(videos).toHaveLength(5);
      for (const v of videos) {
        expect(v.getAttribute("src")).toEndWith("#t=0.001");
        expect(v.getAttribute("preload")).toBe("metadata");
        expect(v.autoplay).toBe(false);
      }
    } finally {
      undo();
    }
  });
});

test("in Bolhas a picture alone keeps a bubble's anatomy: the name over it, the face in its column beside it", async () => {
  const state = withChatPrefs(seedState(), { channelStyle: "bubbles" });
  const api = createFakeApi(state);
  const id = (await api.artifacts.upload(ORG_ID, new File([new Uint8Array([1])], "vista.png", { type: "image/png" })))
    .id;
  state.messages.push({
    id: "m-picture",
    channelId: ENG_ID,
    threadId: null,
    author: { type: "person" as const, id: "u-joao" },
    body: "",
    mentionedAgentIds: [],
    agentRunId: null,
    meta: { artifacts: [{ id, version: 1 }] },
    createdAt: minutesAgo(1),
  });
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(10);
  const picture = row("m-picture");
  expect(picture.dataset.run).toBe("solo");
  expect(picture.hasAttribute("data-bubble-face")).toBe(true);
  expect(picture.querySelector(".ac-msg__bubble-head .ac-msg__name")?.textContent).toBe("João");
  expect(picture.querySelector(".ac-msg__bubble-head .ac-msg__avatar")).toBeNull();
  expect(picture.querySelectorAll(".ac-msg__bubble-face")).toHaveLength(1);
});
