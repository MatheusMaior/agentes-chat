import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { localMeta, quoteExcerpt, replyOf } from "@agenteschat/client/lib/reply";
import { installTitleTips, TITLE_TIP_ID, TITLE_TIP_OPEN_MS } from "@agenteschat/ui";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { objectUrls } from "@/components/artifacts/FileView";
import { ADA_ID, createFakeApi, ENG_ID, ORG_ID, seedState, withChatPrefs } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => {
  cleanup();
  try {
    localStorage.clear();
  } catch {}
});

const open = async (state = seedState()) => {
  const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
  await settle(6);
  const socket = r.sockets.last();
  await act(async () => socket.open());
  await settle(2);
  return { ...r, socket, state };
};
const composer = () => screen().getByRole("combobox", { name: /Mensagem para/ }) as HTMLTextAreaElement;
const article = (text: string) =>
  screen()
    .getAllByRole("article")
    .find((a) => a.textContent?.includes(text)) as HTMLElement;
const pickEmoji = async (trigger: HTMLElement, name: string) => {
  await act(async () => fireEvent.click(trigger));
  await settle(1);
  const picker = screen().getByRole("dialog", { name: "Emojis" });
  await act(async () => fireEvent.click(within(picker).getByRole("button", { name })));
  await settle(3);
};

/** The buttons and the text box of a composer's one row, by name, in the order they are drawn. */
const rowOf = (box: HTMLElement) =>
  Array.from((box.closest(".ac-composer__row") as HTMLElement).querySelectorAll("button, textarea")).map((el) =>
    el.getAttribute("aria-label"),
  );

describe("composer row and formatting", () => {
  test("a channel, a thread and a DM: the +, the text and send, and no formatting bar at rest", async () => {
    await open();
    expect(rowOf(composer())).toEqual(["Adicionar", "Mensagem para #eng", "Enviar"]);
    expect(screen().queryByRole("toolbar", { name: "Formatação" })).toBeNull();
    // A draft that calls an agent grows no chip over the text: the @ picker and the sent message say who.
    await act(async () => fireEvent.change(composer(), { target: { value: "@ada olha isso" } }));
    expect(composer().closest(".ac-composer")?.querySelector(".ac-composer__pills")).toBeNull();
    await act(async () => fireEvent.change(composer(), { target: { value: "" } }));
    const bar = within(article("o login está devolvendo 401")).getByRole("toolbar");
    await act(async () => fireEvent.click(within(bar).getByRole("button", { name: "Responder" })));
    await settle(6);
    const reply = screen().getByRole("combobox", { name: "Responder na thread" });
    expect(rowOf(reply)).toEqual(["Adicionar", "Responder na thread", "Enviar"]);
    cleanup();
    await renderApp(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, { api: createFakeApi(seedState()) });
    await settle(8);
    const dm = screen().getByRole("combobox", { name: "Mensagem para Ada" });
    expect(rowOf(dm)).toEqual(["Adicionar", "Mensagem para Ada", "Enviar"]);
    // No chip for the DM's agent: the header and the placeholder already say who.
    expect(dm.closest(".ac-composer")?.querySelector(".ac-composer__pills")).toBeNull();
    expect(screen().queryByRole("toolbar", { name: "Formatação" })).toBeNull();
  });

  test("the + menu: what goes in the message, each item told in a line; calling an agent opens the list", async () => {
    await renderApp(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, { api: createFakeApi(seedState()) });
    await settle(8);
    const plus = screen().getByRole("button", { name: "Adicionar" });
    expect(plus.getAttribute("title")).toBe("Anexar, emoji, agente ou comando");
    plus.focus();
    await act(async () => {
      fireEvent.keyDown(plus, { key: "Enter" });
      fireEvent.keyUp(plus, { key: "Enter" });
    });
    await settle(1);
    const menu = screen().getByRole("menu", { name: "Adicionar" });
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((i) => i.textContent),
    ).toEqual(["Anexar arquivo", "Emojis, GIFs e figurinhas:", "Mencionar um agente@", "Comandos/"]);
    await act(async () => fireEvent.click(within(menu).getByRole("menuitem", { name: /Mencionar um agente/ })));
    await settle(2);
    const dm = screen().getByRole("combobox", { name: "Mensagem para Ada" }) as HTMLTextAreaElement;
    expect(dm.value).toBe("@");
    expect(screen().getByRole("listbox", { name: "Pessoas e agentes" })).toBeTruthy();
  });

  test("Negrito wraps the selection in the channel composer; ⌘K makes a link, not the palette", async () => {
    await open();
    const box = composer();
    await act(async () => fireEvent.change(box, { target: { value: "olha o deploy" } }));
    box.focus();
    box.setSelectionRange(7, 13);
    await act(async () => fireEvent.select(box));
    const toolbar = screen().getByRole("toolbar", { name: "Formatação" });
    await act(async () => fireEvent.click(within(toolbar).getByRole("button", { name: "Negrito" })));
    expect(composer().value).toBe("olha o **deploy**");
    composer().setSelectionRange(0, 4);
    await act(async () => fireEvent.keyDown(composer(), { key: "k", metaKey: true }));
    await settle(1);
    expect(composer().value).toBe("[olha](https://) o **deploy**");
    expect(screen().queryByRole("dialog")).toBeNull();
    // Nothing selected (the box holds the cursor whenever a conversation is open): ⌘K is the palette.
    const linked = composer();
    linked.setSelectionRange(linked.value.length, linked.value.length);
    await act(async () => fireEvent.keyDown(linked, { key: "k", metaKey: true }));
    await settle(1);
    expect(linked.value).toBe("[olha](https://) o **deploy**");
    expect(screen().queryByRole("dialog")).not.toBeNull();
  });
});

describe("reactions on any message", () => {
  test("returning to a conversation keeps its request above the composer and its reactions on the right message", async () => {
    const { state } = await open(withChatPrefs(seedState(), { dockRequests: true }));
    const visit = async (name: RegExp) => {
      const nav = screen().getByRole("navigation", { name: "Navegação do workspace" });
      await act(async () => fireEvent.click(within(nav).getByRole("link", { name })));
      await settle(4);
    };
    const request = () => screen().queryByRole("group", { name: "Pedido de aprovação" });
    const message = article("o login está devolvendo 401");
    expect(request()?.closest(".rq-dock")).toBeTruthy();
    await visit(/general/);
    expect(request()).toBeNull();
    await visit(/eng/);
    expect(article("o login está devolvendo 401")).toBe(message);
    expect(request()?.closest(".rq-dock")).toBeTruthy();
    await pickEmoji(within(message).getByRole("button", { name: "Reagir" }), "party popper");
    expect(state.calls.filter((call) => call.method === "chat.react").map((call) => call.args)).toEqual([
      [ORG_ID, "m-1", "🎉"],
    ]);
    expect(within(message).getByRole("button", { name: "você reagiu com 🎉" })).toBeTruthy();
  });

  test("a person's message: Reagir picks an emoji, the pill shows who, a click takes it back", async () => {
    const { state } = await open();
    const msg = article("o login está devolvendo 401");
    const bar = within(msg).getByRole("toolbar", { name: "Ações da mensagem de João" });
    await pickEmoji(within(bar).getByRole("button", { name: "Reagir" }), "party popper");
    expect(state.calls.find((c) => c.method === "chat.react")?.args).toEqual([ORG_ID, "m-1", "🎉"]);
    const pills = within(article("o login está devolvendo 401")).getByRole("group", { name: "Reações" });
    const pill = within(pills).getByRole("button", { name: "você reagiu com 🎉" });
    expect(pill.getAttribute("aria-pressed")).toBe("true");
    expect(pill.getAttribute("title")).toBe("você reagiu com 🎉");
    expect(pill.textContent).toContain("1");
    await act(async () => fireEvent.click(pill));
    await settle(3);
    expect(state.calls.find((c) => c.method === "chat.unreact")?.args).toEqual([ORG_ID, "m-1", "🎉"]);
    expect(within(article("o login está devolvendo 401")).queryByRole("group", { name: "Reações" })).toBeNull();
  });

  test("the pill shows before the server answers, and comes off when it refuses", async () => {
    const api = createFakeApi(seedState());
    let refuse: (error: Error) => void = () => {};
    api.chat.react = () => new Promise((_resolve, reject) => (refuse = reject));
    const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(6);
    await act(async () => r.sockets.last().open());
    await settle(2);
    const msg = article("o login está devolvendo 401");
    const bar = within(msg).getByRole("toolbar", { name: "Ações da mensagem de João" });
    await pickEmoji(within(bar).getByRole("button", { name: "Reagir" }), "party popper");
    const pills = () => within(article("o login está devolvendo 401")).queryByRole("group", { name: "Reações" });
    expect(within(pills() as HTMLElement).getByRole("button", { name: "você reagiu com 🎉" })).toBeTruthy();
    await act(async () => refuse(new Error("no")));
    await settle(2);
    expect(pills()).toBeNull();
  });

  test("👍 from the picker on an agent's reply is the +1 feedback; 👎 replaces it", async () => {
    const { state } = await open();
    const reply = article("Achei a causa");
    await act(async () => fireEvent.mouseEnter(reply));
    const bar = within(reply).getByRole("toolbar", { name: "Ações da mensagem de Ada" });
    await pickEmoji(within(bar).getByRole("button", { name: "Reagir" }), "thumbs up");
    expect(state.calls.find((c) => c.method === "chat.react")?.args).toEqual([ORG_ID, "m-2", "+1"]);
    const pills = within(article("Achei a causa")).getByRole("group", { name: "Reações" });
    expect(within(pills).getByRole("button", { name: "você reagiu com 👍" })).toBeTruthy();
    // The "Útil" button and the pill are the same reaction.
    expect(within(bar).getByRole("button", { name: "Útil" }).getAttribute("aria-pressed")).toBe("true");
    await act(async () => fireEvent.click(within(bar).getByRole("button", { name: "Não ajudou" })));
    await settle(4);
    expect(state.calls.find((c) => c.method === "chat.unreact")?.args).toEqual([ORG_ID, "m-2", "+1"]);
    expect(state.calls.filter((c) => c.method === "chat.react").at(-1)?.args[2]).toBe("-1");
  });

  test("live: someone else's reaction arrives over the socket with their name", async () => {
    const { socket } = await open();
    await act(async () =>
      socket.push({
        type: "event",
        channelId: ENG_ID,
        event: {
          type: "message.reactions",
          channelId: ENG_ID,
          messageId: "m-1",
          reactions: [{ reaction: "🚀", count: 1, userIds: ["u-joao"] }],
        },
      }),
    );
    await settle(2);
    const pills = within(article("o login está devolvendo 401")).getByRole("group", { name: "Reações" });
    const pill = within(pills).getByRole("button", { name: "João reagiu com 🚀" });
    expect(pill.getAttribute("aria-pressed")).toBe("false");
    // "+" adds another.
    expect(within(pills).getByRole("button", { name: "Adicionar reação" })).toBeTruthy();
  });

  test("the pill's hover text is the product's tip: every name whole, você first", async () => {
    const state = seedState();
    const joao = state.members.find((m) => m.userId === "u-joao");
    if (joao) joao.name = "João Pedro Lima";
    const { socket } = await open(state);
    const off = installTitleTips();
    try {
      await act(async () =>
        socket.push({
          type: "event",
          channelId: ENG_ID,
          event: {
            type: "message.reactions",
            channelId: ENG_ID,
            messageId: "m-1",
            reactions: [{ reaction: "🚀", count: 3, userIds: ["u-walter", "u-joao"], agentIds: [ADA_ID] }],
          },
        }),
      );
      await settle(2);
      // No line breaks inside a name: its spaces are no-break ones.
      const who = "você, João\u00a0Pedro\u00a0Lima e Ada reagiram com 🚀";
      const pills = within(article("o login está devolvendo 401")).getByRole("group", { name: "Reações" });
      const pill = within(pills).getByRole("button", { name: who });
      expect(pill.getAttribute("title")).toBe(who);
      await act(async () => fireEvent.pointerOver(pill, { pointerType: "mouse" }));
      // Held while the pointer is on it: the browser's own tooltip has nothing to show.
      expect(pill.getAttribute("title")).toBe("");
      await act(() => new Promise((r) => setTimeout(r, TITLE_TIP_OPEN_MS + 20)));
      expect(document.getElementById(TITLE_TIP_ID)?.textContent).toBe(who);
      expect(pill.getAttribute("aria-label")).toBe(who);
      expect(pill.hasAttribute("aria-describedby")).toBe(false);
      // "+" has no title: an icon-only control says its label.
      const add = within(pills).getByRole("button", { name: "Adicionar reação" });
      await act(async () => {
        fireEvent.pointerOut(pill, { pointerType: "mouse", relatedTarget: add });
        fireEvent.pointerOver(add, { pointerType: "mouse" });
      });
      expect(document.getElementById(TITLE_TIP_ID)?.textContent).toBe("Adicionar reação");
      expect(pill.getAttribute("title")).toBe(who);
      await act(async () => fireEvent.pointerOut(add, { pointerType: "mouse" }));
      expect(document.getElementById(TITLE_TIP_ID)).toBeNull();
    } finally {
      off();
    }
  });
});

// "Responder" opens the thread panel now (message-actions.test.tsx); a quote stays only for
// "Pedir correção" (agent-reactions.test.tsx) and the messages that already carry one.
describe("quotes", () => {
  test("quote helpers: one-line excerpt, meta read back safely", () => {
    expect(quoteExcerpt("a\n\nb   c")).toBe("a b c");
    expect(quoteExcerpt("x".repeat(300))).toHaveLength(200);
    expect(replyOf({ replyTo: { messageId: 1 } })).toBeNull();
    const meta = localMeta(
      {
        id: "m-9",
        channelId: ENG_ID,
        threadId: null,
        author: { type: "person", id: "u-joao" },
        body: "oi\ntudo bem?",
        mentionedAgentIds: [],
        agentRunId: null,
        createdAt: "",
      },
      "João",
      [{ id: "f-1", version: 1, title: "a.txt" }],
    );
    expect(replyOf(meta)).toEqual({
      messageId: "m-9",
      threadId: null,
      author: { type: "person", id: "u-joao" },
      authorName: "João",
      excerpt: "oi tudo bem?",
    });
    expect(meta.artifacts).toEqual([{ id: "f-1", version: 1, title: "a.txt" }]);
  });
});

describe("attachments", () => {
  test("a file dropped on the agent DM history joins that conversation and waits to send", async () => {
    const state = seedState();
    await renderApp(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, { api: createFakeApi(state) });
    await settle(8);
    const box = screen().getByRole("combobox", { name: "Mensagem para Ada" });
    const history = box.closest(".channel__col")?.querySelector(".channel__messages");
    if (!history) throw new Error("No conversation history");
    const channelId = state.dms.find((dm) => dm.with.id === ADA_ID)?.channelId;
    if (!channelId) throw new Error("No direct conversation");
    const file = new File(["teste"], "proposta.pdf", { type: "application/pdf" });
    const dataTransfer = { types: ["Files"], files: [file] };
    await act(async () => fireEvent.drop(history, { dataTransfer }));
    await settle(4);
    expect(state.calls.filter((call) => call.method === "artifacts.upload").map((call) => call.args.slice(1))).toEqual([
      ["proposta.pdf", { channelId }],
    ]);
    expect(screen().getByRole("button", { name: "Remover proposta.pdf" })).toBeTruthy();
    expect(state.calls.some((call) => call.method === "chat.post")).toBe(false);
    await act(async () => fireEvent.click(screen().getByRole("button", { name: "Enviar" })));
    await settle(4);
    const post = state.calls.find((call) => call.method === "chat.post");
    expect(post?.args[1]).toBe(channelId);
    expect(post?.args[2]).toMatchObject({ attachments: [expect.any(String)] });
  });

  test("the chat hints only for files, clears on leave and takes a compositor drop once", async () => {
    const { state } = await open();
    const box = composer();
    const history = box.closest(".channel__col")?.querySelector(".channel__messages");
    const child = history?.firstElementChild;
    if (!history || !child) throw new Error("No message area");
    const hint = () => screen().queryByText("Solte para anexar");
    const file = new File(["draft"], "notas.txt", { type: "text/plain" });
    const dataTransfer = { types: ["Files"], files: [file] };
    await act(async () => fireEvent.dragEnter(history, { dataTransfer: { types: ["text/plain"] } }));
    expect(hint()).toBeNull();
    await act(async () => fireEvent.dragEnter(history, { dataTransfer }));
    expect(hint()).toBeTruthy();
    await act(async () => {
      fireEvent.dragEnter(child, { dataTransfer });
      fireEvent.dragLeave(history, { dataTransfer });
    });
    expect(hint()).toBeTruthy();
    await act(async () => fireEvent.dragLeave(child, { dataTransfer }));
    expect(hint()).toBeNull();
    await act(async () => fireEvent.dragEnter(box, { dataTransfer }));
    expect(hint()).toBeTruthy();
    await act(async () => fireEvent.drop(box, { dataTransfer }));
    await settle(4);
    expect(hint()).toBeNull();
    expect(state.calls.filter((call) => call.method === "artifacts.upload")).toHaveLength(1);
    expect(screen().getByRole("button", { name: "Remover notas.txt" })).toBeTruthy();
  });

  test("a picture pasted with the focus on the history, or in the box, joins the draft once", async () => {
    const { state } = await open();
    const uploads = () => state.calls.filter((call) => call.method === "artifacts.upload");
    const shot = new File(["png"], "image.png", { type: "image/png" });
    await act(async () => fireEvent.paste(document.body, { clipboardData: { files: [shot] } }));
    await settle(4);
    expect(uploads()).toHaveLength(1);
    expect(screen().getByRole("button", { name: "Remover image.png" })).toBeTruthy();
    await act(async () => fireEvent.paste(composer(), { clipboardData: { files: [shot] } }));
    await settle(4);
    expect(uploads()).toHaveLength(2);
    // Text pasted on the page is left alone.
    await act(async () => fireEvent.paste(document.body, { clipboardData: { files: [] } }));
    await settle(2);
    expect(uploads()).toHaveLength(2);
    expect(state.calls.some((call) => call.method === "chat.post")).toBe(false);
  });

  test("a picture the engine lists only among the items joins the draft; cells from a sheet stay text", async () => {
    const { state } = await open();
    const uploads = () => state.calls.filter((call) => call.method === "artifacts.upload");
    const shot = new File(["png"], "image.png", { type: "image/png" });
    const items = [{ kind: "file", type: "image/png", getAsFile: () => shot }];
    await act(async () => fireEvent.paste(composer(), { clipboardData: { files: [], items, getData: () => "" } }));
    await settle(4);
    expect(uploads()).toHaveLength(1);
    const cells = {
      files: [shot],
      items: [],
      getData: (kind: string) => (kind === "text/plain" ? "Q1\t120" : kind === "text/html" ? "<table></table>" : ""),
    };
    await act(async () => fireEvent.paste(document.body, { clipboardData: cells }));
    await act(async () => fireEvent.paste(composer(), { clipboardData: cells }));
    await settle(4);
    expect(uploads()).toHaveLength(1);
  });

  test("a picked file uploads to this channel, shows as a chip, and goes with the message", async () => {
    const { state } = await open();
    const input = document.querySelector('.channel__composer input[type="file"]') as HTMLInputElement;
    const file = new File(["oi"], "notas.txt", { type: "text/plain" });
    Object.defineProperty(input, "files", { configurable: true, value: [file] });
    await act(async () => fireEvent.change(input));
    await settle(4);
    expect(state.calls.find((c) => c.method === "artifacts.upload")?.args.slice(1)).toEqual([
      "notas.txt",
      { channelId: ENG_ID },
    ]);
    expect(screen().getByRole("button", { name: "Remover notas.txt" })).toBeTruthy();
    // Files alone can be sent.
    await act(async () => fireEvent.click(screen().getByRole("button", { name: "Enviar" })));
    await settle(4);
    const post = state.calls.find((c) => c.method === "chat.post")?.args[2] as { attachments?: string[] };
    expect(post.attachments).toHaveLength(1);
    expect(screen().queryByRole("button", { name: "Remover notas.txt" })).toBeNull();
  });

  test("files sit side by side: an image shows its thumbnail, others their type and size; the thumbnail is freed on remove", async () => {
    const realCreate = objectUrls.create;
    const realRevoke = objectUrls.revoke;
    const revoked: string[] = [];
    objectUrls.create = () => "blob:local-1";
    objectUrls.revoke = (url) => {
      revoked.push(url);
    };
    try {
      await open();
      const input = document.querySelector('.channel__composer input[type="file"]') as HTMLInputElement;
      const files = [
        new File([new Uint8Array([137, 80, 78, 71])], "foto.png", { type: "image/png" }),
        new File(["oi"], "notas.txt", { type: "text/plain" }),
      ];
      Object.defineProperty(input, "files", { configurable: true, value: files });
      await act(async () => fireEvent.change(input));
      await settle(4);
      const tiles = document.querySelectorAll(".ac-composer__attachments .ac-composer__file");
      expect(tiles).toHaveLength(2);
      expect(tiles[0]?.querySelector("img")?.getAttribute("src")).toBe("blob:local-1");
      expect(tiles[1]?.querySelector("img")).toBeNull();
      expect(tiles[1]?.textContent).toMatch(/notas\.txt\s*TXT\s·\s2\s?(byte|B)/);
      await act(async () => fireEvent.click(screen().getByRole("button", { name: "Remover foto.png" })));
      expect(revoked).toEqual(["blob:local-1"]);
    } finally {
      objectUrls.create = realCreate;
      objectUrls.revoke = realRevoke;
    }
  });

  test("a file that didn't go says so on its card, and goes again from there", async () => {
    const state = seedState();
    const api = createFakeApi(state);
    const upload = api.artifacts.upload;
    let tries = 0;
    api.artifacts.upload = (...args) => (++tries === 1 ? Promise.reject(new Error("offline")) : upload(...args));
    const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(6);
    await act(async () => r.sockets.last().open());
    await settle(2);
    const input = document.querySelector('.channel__composer input[type="file"]') as HTMLInputElement;
    const file = new File(["oi"], "notas.txt", { type: "text/plain" });
    Object.defineProperty(input, "files", { configurable: true, value: [file] });
    await act(async () => fireEvent.change(input));
    await settle(4);
    const card = () => document.querySelector(".ac-composer__file") as HTMLElement;
    expect(card().dataset.status).toBe("failed");
    expect(card().textContent).toContain("Não enviado");
    await act(async () => fireEvent.click(within(card()).getByRole("button", { name: "Tentar de novo" })));
    await settle(4);
    expect(tries).toBe(2);
    expect(state.calls.filter((c) => c.method === "artifacts.upload").map((c) => c.args[1])).toEqual(["notas.txt"]);
    expect(card().dataset.status).toBe("done");
    expect(within(card()).queryByRole("button", { name: "Tentar de novo" })).toBeNull();
    expect(card().textContent).toMatch(/TXT\s·\s2\s?(byte|B)/);
  });
});
