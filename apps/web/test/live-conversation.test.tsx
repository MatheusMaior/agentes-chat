import { afterEach, describe, expect, mock, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { useEffect } from "react";
import type { LiveEditorProps } from "@/components/live/editor";

/**
 * A live file's own conversation (ADR 0199), the task's beside a file: "Conversa N" in the header (unread lights it,
 * mentions add their red count), closed when the file opens unless it is for the person (a mention, or one of its
 * messages named), the thread panel docked beside the file (the page keeps its width; Esc closes it only from
 * inside), named after the file's kind with where the file was made on top; what is selected in the file
 * shows over the composer ("Sobre C2:D6 em Custos") and rides on the message (`liveRef`); the file's buttons ask in it
 * ("@Ada …"); and a message about part of the file has its line, which selects that part in the file, here or from any
 * other chat. The editors are stand-ins: one that reports a selection, asks, and shows what it was told to reveal.
 */

function EditorStub(props: LiveEditorProps) {
  const { onSelection } = props;
  // A spreadsheet always has a cell chosen when it opens.
  useEffect(() => onSelection({ label: "Planilha 1!A1", sheet: "s1", range: "A1" }), [onSelection]);
  // Its padding is the room its buttons' focus rings keep inside the panel, which clips at its edges.
  return (
    <div
      data-testid="editor"
      data-reveal={props.reveal ? JSON.stringify(props.reveal.selection) : ""}
      style={{ padding: 4 }}
    >
      <button type="button" onClick={() => props.onSelection({ label: "Custos!C2:D6", sheet: "s1", range: "C2:D6" })}>
        select range
      </button>
      <button type="button" onClick={() => props.onAsk?.({ text: "soma por situação" })}>
        ask the agent
      </button>
    </div>
  );
}
mock.module("../src/components/live/spreadsheet", () => ({
  Spreadsheet: EditorStub,
  WorkbookView: () => <div data-testid="workbook" />,
}));
mock.module("../src/components/live/slides", () => ({
  Slides: EditorStub,
  SlideThumb: () => <span data-testid="slide-thumb" />,
  DeckView: () => <div data-testid="deck" />,
}));
mock.module("../src/components/live/canvas", () => ({
  Canvas: EditorStub,
  CanvasMini: () => <span data-testid="canvas-mini" />,
}));

const { closeAllLiveRooms } = await import("@agenteschat/client");
const { fakeMicrophone } = await import("@agenteschat/ui/testing");
const { act, cleanup, fireEvent, waitFor, within } = await import("@testing-library/react");
const { ADA_ID, createFakeApi, fakeLiveOf, GENERAL_ID, ORG_ID, seedState } = await import("./fake-api");
const { renderApp, screen, settle } = await import("./render");

let restore = () => {};
afterEach(() => {
  cleanup();
  restore();
  restore = () => {};
  closeAllLiveRooms();
  // The conversation's width is the person's, kept in the browser: each test starts fresh.
  window.localStorage.clear();
});

const click = (el: Element) => act(async () => fireEvent.click(el));
const type = (el: Element, value: string) => act(async () => fireEvent.change(el, { target: { value } }));
const header = () => within(document.querySelector(".lf-head") as HTMLElement);
const editor = () => screen().getByTestId("editor");
const panel = () => document.querySelector("aside.lf-talk") as HTMLElement | null;
/** "Conversa N" in the header: the conversation opens beside the file. */
const openTalk = async (name = "Conversa, 1 mensagem") => {
  await click(await waitFor(() => header().getByRole("button", { name })));
  await settle(8);
};

/**
 * A spreadsheet with a conversation the fake server already made (its root stands for the file), `count` messages in
 * it, and what this person hasn't read there.
 */
async function setup({
  count = 0,
  unread = { unread: 0, mentions: 0 },
  replies = [] as { body: string; meta?: Record<string, unknown> }[],
  voice = false,
} = {}) {
  const state = seedState(voice ? { media: { voiceAvailable: true } } : {});
  const api = createFakeApi(state);
  const live = fakeLiveOf.get(api);
  if (!live) throw new Error("the fake API has no live fake");
  const file = await live.addFile(ORG_ID, { kind: "spreadsheet", title: "Orçamento" });
  const channelId = `file-conversation-${file.id}`;
  const rootId = `file-root-${file.id}`;
  const at = new Date(Date.now() - 60_000).toISOString();
  state.messages.push({
    id: rootId,
    channelId,
    threadId: null,
    author: { type: "person", id: "u-walter" },
    body: "Orçamento",
    mentionedAgentIds: [],
    agentRunId: null,
    clientId: null,
    meta: { fileConversation: { artifactId: file.id, kind: "spreadsheet", title: "Orçamento" } },
    createdAt: at,
  });
  for (const [i, r] of replies.entries()) {
    state.messages.push({
      id: `reply-${i}`,
      channelId,
      threadId: rootId,
      author: { type: "agent", id: ADA_ID },
      body: r.body,
      mentionedAgentIds: [],
      agentRunId: null,
      clientId: null,
      ...(r.meta ? { meta: r.meta } : {}),
      createdAt: at,
    });
  }
  // The file as the server sends it once its conversation exists (`messages.count` moves as the server's would).
  const messages = { count };
  const get = api.artifacts.get;
  api.artifacts.get = async (...args) => ({
    ...(await get(...args)),
    conversation:
      messages.count > 0
        ? { channelId, rootId, count: messages.count, lastAt: at, participants: [], working: false }
        : null,
  });
  if (api.reads) api.reads.unreadFiles = async () => [{ artifactId: file.id, ...unread }];
  return { api, state, live, file, channelId, rootId, messages };
}

async function open(path: string, api: Parameters<typeof renderApp>[1]["api"]) {
  const app = await renderApp(path, { api });
  await fakeLiveOf.get(api)?.server.settle();
  await settle(6);
  return app;
}

const composer = () =>
  within(panel() as HTMLElement).getByRole("combobox", {
    name: "Escrever na planilha · use @ para chamar um agente",
  }) as HTMLTextAreaElement;

describe("a live file's conversation", () => {
  test("Conversa N in the header: its count, lit by an unread reply, a mention's red count; it opens and closes", async () => {
    const { api, file } = await setup({ count: 4, unread: { unread: 1, mentions: 2 } });
    await open(`/org/${ORG_ID}/drive/${file.id}`, api);
    const toggle = await waitFor(() => header().getByRole("button", { name: "Conversa, 4 mensagens" }));
    expect(toggle.textContent).toContain("4");
    await waitFor(() => expect(toggle.hasAttribute("data-unread")).toBe(true));
    expect(within(toggle).getByRole("img", { name: "2 menções a você" })).toBeTruthy();
    // A mention of the person: the conversation opens by itself, beside the file.
    await waitFor(() => expect(panel()).toBeTruthy());
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    await click(toggle);
    await settle(4);
    expect(panel()).toBeNull();
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
  });

  test("Conversa N follows the conversation with it closed: a message there reads the file again", async () => {
    // A conversation with nothing in it for the person: the file opens with it closed, the file the whole width.
    const { api, file, channelId, messages } = await setup({ count: 1 });
    const app = await open(`/org/${ORG_ID}/drive/${file.id}`, api);
    const socket = app.sockets.last();
    await act(async () => socket.open());
    await act(async () => socket.push({ type: "subscribed", channelId }));
    await settle(3);
    expect(panel()).toBeNull();
    await waitFor(() => expect(header().getByRole("button", { name: "Conversa, 1 mensagem" })).toBeTruthy());
    messages.count = 2;
    await act(async () =>
      socket.push({
        type: "event",
        channelId,
        event: { channelId, type: "message.created", messageId: "new-one", message: null },
      }),
    );
    await waitFor(() => expect(header().getByRole("button", { name: "Conversa, 2 mensagens" })).toBeTruthy(), {
      timeout: 3000,
    });
  });

  test("the panel: docked beside the file, named after its kind, where it was made on top, the root not drawn", async () => {
    const { api, file } = await setup();
    await open(`/org/${ORG_ID}/drive/${file.id}`, api);
    // No conversation yet: closed, "Conversa" with no count.
    expect(panel()).toBeNull();
    await click(header().getByRole("button", { name: "Conversa" }));
    await settle(8);
    const aside = await waitFor(() => panel() as HTMLElement);
    // Beside the page, never over it: hung from the work area, which keeps its width; nothing dims behind it.
    expect(aside.parentElement?.classList.contains("shell__work")).toBe(true);
    expect(document.querySelector(".lf-page[data-talk]")).toBeTruthy();
    expect(document.querySelector(".thread-panel__scrim")).toBeNull();
    const talk = within(aside);
    await waitFor(() => expect(talk.getByRole("heading", { name: "Conversa da planilha" })).toBeTruthy());
    expect(aside.querySelector(".lf-origin")?.textContent).toBe("Walter criou esta planilha");
    expect(composer()).toBeTruthy();
    // The root stands for the file: never drawn.
    expect(talk.queryByText("Orçamento", { selector: ".md *" })).toBeNull();
    // Esc in the file is the file's; from inside the conversation it closes it.
    await act(async () => fireEvent.keyDown(editor(), { key: "Escape" }));
    await settle(2);
    expect(panel()).toBeTruthy();
    await act(async () => fireEvent.keyDown(composer(), { key: "Escape" }));
    await settle(4);
    expect(panel()).toBeNull();
  });

  test("what is selected shows over the composer and rides on the message; × leaves it out", async () => {
    const { api, state, file } = await setup({ count: 1 });
    await open(`/org/${ORG_ID}/drive/${file.id}`, api);
    await openTalk();
    await waitFor(() => expect(composer()).toBeTruthy());
    // The cell a spreadsheet opens on isn't something the person pointed at.
    expect(document.querySelector(".lf-quote")).toBeNull();
    await click(within(editor()).getByRole("button", { name: "select range" }));
    await settle(2);
    const quote = await waitFor(() => document.querySelector(".lf-quote") as HTMLElement);
    expect(quote.textContent).toBe("Sobre C2:D6 em Custos");
    await type(composer(), "Soma isso por situação");
    await act(async () => fireEvent.keyDown(composer(), { key: "Enter" }));
    await settle(6);
    const post = state.calls.filter((c) => c.method === "chat.post").at(-1);
    const sent = post?.args[2] as { liveRef?: unknown } | undefined;
    expect(sent?.liveRef).toEqual({
      artifactId: file.id,
      selection: { label: "Custos!C2:D6", sheet: "s1", range: "C2:D6" },
    });
    // Sent: the quote goes until the selection changes.
    expect(document.querySelector(".lf-quote")).toBeNull();

    await click(within(editor()).getByRole("button", { name: "select range" }));
    await settle(2);
    // The same range again isn't a new selection; another one is.
    expect(document.querySelector(".lf-quote")).toBeNull();
    await act(async () => {
      fireEvent.click(within(editor()).getByRole("button", { name: "ask the agent" }));
    });
    await settle(4);
    expect(document.querySelector(".lf-quote")?.textContent).toBe("Sobre C2:D6 em Custos");
    await click(screen().getByRole("button", { name: "Não mandar a seleção" }));
    await settle(2);
    expect(document.querySelector(".lf-quote")).toBeNull();
  });

  test("a voice take carries what is selected too, and the quote goes once it is sent", async () => {
    restore = fakeMicrophone();
    const { api, file } = await setup({ count: 1, voice: true });
    const sent: { liveRef?: unknown; threadId?: string | null }[] = [];
    api.voice.send = async (_org, _channel, input) => {
      sent.push(input);
      return { clipId: "clip-1" };
    };
    await open(`/org/${ORG_ID}/drive/${file.id}`, api);
    await openTalk();
    await waitFor(() => expect(composer()).toBeTruthy());
    await click(within(editor()).getByRole("button", { name: "select range" }));
    await settle(2);
    expect(document.querySelector(".lf-quote")?.textContent).toBe("Sobre C2:D6 em Custos");
    const talk = within(panel() as HTMLElement);
    await act(async () => {
      fireEvent.pointerDown(talk.getByRole("button", { name: "Gravar áudio" }), { button: 0 });
      fireEvent.pointerUp(window);
    });
    await act(() => Bun.sleep(800));
    await act(async () => fireEvent.click(talk.getByRole("button", { name: "Enviar áudio" })));
    await settle(6);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.liveRef).toEqual({
      artifactId: file.id,
      selection: { label: "Custos!C2:D6", sheet: "s1", range: "C2:D6" },
    });
    expect(document.querySelector(".lf-quote")).toBeNull();
    // The bubble shows what it is about at once, as a typed message's does.
    expect(panel()?.textContent).toContain("C2:D6");
  });

  test("the file's buttons ask in it: the conversation opens with the agent's @ and the words", async () => {
    const { api, file } = await setup();
    await open(`/org/${ORG_ID}/drive/${file.id}`, api);
    expect(panel()).toBeNull();
    await click(within(editor()).getByRole("button", { name: "ask the agent" }));
    await settle(8);
    await waitFor(() => expect(composer().value).toBe("@ada soma por situação "));
  });

  test("a message about part of the file has its line; a click selects that part in the file", async () => {
    const liveRef = {
      artifactId: "",
      kind: "spreadsheet",
      title: "Orçamento",
      selection: { label: "Custos!C2:D6", sheet: "s1", range: "C2:D6" },
    };
    const { api, file } = await setup({ count: 1, replies: [{ body: "Somei por situação.", meta: { liveRef } }] });
    liveRef.artifactId = file.id;
    await open(`/org/${ORG_ID}/drive/${file.id}`, api);
    await openTalk();
    const line = await waitFor(() =>
      within(panel() as HTMLElement).getByRole("button", { name: "Mostrar C2:D6 (Custos) no arquivo" }),
    );
    expect(line.closest(".ac-msg__reply")).toBeTruthy();
    expect(line.querySelector(".msg-quote__who")?.textContent).toBe("C2:D6");
    expect(line.querySelector(".msg-quote__excerpt")?.textContent).toBe("Custos");
    await click(line);
    await settle(2);
    expect(JSON.parse(editor().dataset.reveal ?? "null")).toEqual(liveRef.selection);
  });

  test("in any other chat the line opens the file beside it, at that part", async () => {
    const { api, state, file } = await setup();
    state.messages.push({
      id: "about-the-file",
      channelId: GENERAL_ID,
      threadId: null,
      author: { type: "agent", id: ADA_ID },
      body: "Formatei os preços.",
      mentionedAgentIds: [],
      agentRunId: null,
      clientId: null,
      meta: {
        liveRef: {
          artifactId: file.id,
          kind: "spreadsheet",
          title: "Orçamento",
          selection: { label: "Custos!F1:G5", sheet: "s1", range: "F1:G5" },
        },
      },
      createdAt: new Date().toISOString(),
    });
    const app = await open(`/org/${ORG_ID}/c/${GENERAL_ID}`, api);
    const line = await waitFor(() => screen().getByRole("button", { name: "Mostrar F1:G5 (Custos) no arquivo" }));
    await click(line);
    await fakeLiveOf.get(api)?.server.settle();
    await settle(8);
    expect(app.router.state.location.pathname).toBe(`/org/${ORG_ID}/c/${GENERAL_ID}`);
    expect(app.router.state.location.search).toMatchObject({ file: file.id });
    await waitFor(() => expect(JSON.parse(editor().dataset.reveal ?? "null")).toMatchObject({ range: "F1:G5" }));
  });
});

describe("a live file opened from a conversation", () => {
  /** A message in #geral with the file as its attachment, its preview the tile a person clicks. */
  async function inChannel(count = 0) {
    const made = await setup({ count });
    made.state.messages.push({
      id: "with-the-file",
      channelId: GENERAL_ID,
      threadId: null,
      author: { type: "agent", id: ADA_ID },
      body: "Pronto, a planilha está aqui.",
      mentionedAgentIds: [],
      agentRunId: null,
      clientId: null,
      meta: { artifacts: [{ id: made.file.id, version: 1 }] },
      createdAt: new Date().toISOString(),
    });
    const app = await open(`/org/${ORG_ID}/c/${GENERAL_ID}`, made.api);
    const tile = await waitFor(() => screen().getByRole("button", { name: "Abrir Orçamento" }));
    await click(tile);
    await fakeLiveOf.get(made.api)?.server.settle();
    await settle(8);
    return { ...made, app };
  }
  /** The file's panel (not the copy a closed one leaves while it plays its exit). */
  function side(): HTMLElement | null {
    for (const el of document.querySelectorAll(".lf-side__in")) {
      const aside = el.closest("aside");
      if (aside && !aside.hasAttribute("data-leaving")) return aside;
    }
    return null;
  }
  const shown = () =>
    waitFor(() => {
      const aside = side();
      if (!aside) throw new Error("the file's panel isn't open yet");
      return aside;
    });

  test("its preview opens it centered over the channel, the conversation closed; × closes it, Back too", async () => {
    const { app, file } = await inChannel(3);
    // The channel stays where it was, the file over it (in the address, so Back closes it).
    expect(app.router.state.location.pathname).toBe(`/org/${ORG_ID}/c/${GENERAL_ID}`);
    expect(app.router.state.location.search).toMatchObject({ file: file.id });
    const aside = await shown();
    // Centered in the viewer's frame, as a picture or a video opens: in <body> over its scrim, never at the window's
    // right nor a column docked beside the channel (with the file's own conversation open, that made three columns).
    expect(aside.classList.contains("lf-sheet")).toBe(true);
    expect(aside.classList.contains("thread-panel--wide")).toBe(false);
    expect(aside.parentElement).toBe(document.body);
    expect(aside.previousElementSibling?.classList.contains("thread-panel__scrim")).toBe(true);
    expect(document.querySelector(".shell__work > .thread-panel")).toBeNull();
    expect(document.querySelector(".channel__composer")).toBeTruthy();
    expect(within(aside).getByTestId("editor")).toBeTruthy();
    // Its conversation has messages, none for the person: closed, the file the panel's whole width.
    expect(within(aside).getByRole("button", { name: "Conversa, 3 mensagens" }).getAttribute("aria-pressed")).toBe(
      "false",
    );
    expect(aside.querySelector(".lf-talk-inline")).toBeNull();
    // The channel keeps the window's title.
    expect(document.title).toBe("#general · Acme");
    await click(within(aside).getByRole("button", { name: "Fechar" }));
    await settle(4);
    expect(side()).toBeNull();
    expect(app.router.state.location.search).not.toHaveProperty("file");
    // Back brings it back, and Back again closes it.
    await act(async () => app.router.history.back());
    await settle(8);
    await shown();
    await act(async () => app.router.history.back());
    await settle(8);
    expect(side()).toBeNull();
  });

  test("its conversation opens inside it, the viewer's column with its handle; ↗ opens the file's own page", async () => {
    const { app, file } = await inChannel(1);
    const aside = await shown();
    await click(within(aside).getByRole("button", { name: "Conversa, 1 mensagem" }));
    await settle(8);
    const talk = await waitFor(() => aside.querySelector(".lf-talk-inline") as HTMLElement);
    await waitFor(() => expect(within(talk).getByRole("heading", { name: "Conversa da planilha" })).toBeTruthy());
    // Inside the file, never a column docked on the work area beside it.
    expect(panel()).toBeNull();
    // Beside the file, sized by the handle the viewer's comments have: dragged, the column takes that width.
    const body = talk.parentElement as HTMLElement;
    expect(body.classList.contains("lf-body")).toBe(true);
    const grip = await waitFor(() => body.querySelector(":scope > .lf-talk-grip--inline") as HTMLElement);
    expect(grip.getAttribute("role")).toBe("separator");
    await click(within(aside).getByRole("button", { name: "Abrir em página inteira" }));
    await settle(8);
    expect(app.router.state.location.pathname).toBe(`/org/${ORG_ID}/drive/${file.id}`);
    expect(side()).toBeNull();
  });

  test("a file that is gone says so in the panel, and its way out closes the panel, never leaving the channel", async () => {
    const { api } = await setup();
    const app = await open(`/org/${ORG_ID}/c/${GENERAL_ID}?file=gone-file`, api);
    const aside = await shown();
    await waitFor(() =>
      expect(within(aside).getByText("Este arquivo não existe ou não foi compartilhado com você")).toBeTruthy(),
    );
    expect(within(aside).queryByRole("button", { name: "Voltar ao Drive" })).toBeNull();
    await click(within(aside).getByRole("button", { name: "Fechar" }));
    await settle(4);
    expect(side()).toBeNull();
    expect(app.router.state.location.pathname).toBe(`/org/${ORG_ID}/c/${GENERAL_ID}`);
  });
});
