import { afterEach, beforeEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { type AgentQuestion, ApiError, type ChannelEvent, type Message, type Organization } from "@agenteschat/client";
import { fakeMicrophone } from "@agenteschat/ui/testing";
import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { createStreamsStore } from "@/realtime/context";
import {
  ADA_ID,
  createFakeApi,
  ENG_ID,
  type FakeState,
  meWithRole,
  ORG_ID,
  seedState,
  withChatPrefs,
} from "./fake-api";
import { openThreads, withMessageChanges } from "./fakes/message-changes";
import { renderApp, screen, settle } from "./render";

// A GitHub token's shape, joined at run time: secret scanners read the literal one.
const KEY = ["ghp", "Fake0Fake1Fake2Fake3Fake4Fake5Fake6F"].join("_");

beforeEach(() => localStorage.clear());
let restoreMicrophone = () => {};
afterEach(() => {
  cleanup();
  restoreMicrophone();
  restoreMicrophone = () => {};
});

const row = (id: string) => document.querySelector(`article[data-message-id="${id}"]`) as HTMLElement;
const box = () =>
  screen().getByRole("combobox", { name: /^(Mensagem para #eng|Editando mensagem)$/ }) as HTMLTextAreaElement;
const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(4);
};
const type = (value: string) => act(async () => fireEvent.change(box(), { target: { value } }));
const key = async (name: string) => {
  await act(async () => fireEvent.keyDown(box(), { key: name }));
  await settle(4);
};

async function open(change: (s: FakeState) => void = () => {}, threads: string[] = []) {
  const state = withMessageChanges(seedState());
  change(state);
  const api = createFakeApi(state);
  await openThreads(api, ["gone-root", "mine-gone", ...threads]);
  const app = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(8);
  const socket = app.sockets.last();
  await act(async () => socket.open());
  await act(async () => socket.push({ type: "subscribed", channelId: ENG_ID }));
  await settle(4);
  const hear = async (event: ChannelEvent) => {
    await act(async () => socket.push({ type: "event", channelId: ENG_ID, event }));
    await settle(4);
  };
  return { ...app, state, api, hear, socket };
}
const calls = (state: FakeState, method: string) => state.calls.filter((c) => c.method === method);

async function menuOf(id: string) {
  await act(async () => fireEvent.contextMenu(row(id).querySelector(".ac-msg__text") as Element));
  await settle(2);
  return screen().getByRole("menu");
}
const names = (menu: HTMLElement) =>
  within(menu)
    .getAllByRole("menuitem")
    .map((i) => i.textContent ?? "");
const pick = async (id: string, name: string) => click(within(await menuOf(id)).getByRole("menuitem", { name }));

test("Edit and Delete show on a message of mine alone, Delete last", async () => {
  await open((s) => meWithRole(s, []));
  const mine = names(await menuOf("mine"));
  expect(mine.slice(mine.indexOf("Responder"))).toEqual([
    "Responder",
    "Editar mensagem",
    "Encaminhar",
    "Copiar texto",
    "Copiar link da mensagem",
    "Fixar mensagem",
    "Salvar na wiki",
    "Apagar mensagem",
  ]);
  await act(async () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" }));
  for (const id of ["theirs", "agent"]) {
    const other = names(await menuOf(id));
    expect(other).toContain("Encaminhar");
    expect(other).not.toContain("Editar mensagem");
    expect(other).not.toContain("Apagar mensagem");
    await act(async () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" }));
  }
});

const DELETE = "Apagar mensagem";
const close = () => act(async () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" }));

test("an administrator deletes in a channel what anyone wrote, never edits it, and brings it back", async () => {
  const { state } = await open();
  for (const id of ["theirs", "agent"]) {
    const menu = names(await menuOf(id));
    expect(menu).not.toContain("Editar mensagem");
    expect(menu.at(-1)).toBe(DELETE);
    await close();
  }
  await pick("agent", DELETE);
  expect(row("agent")).toBeNull();
  await click(screen().getByRole("button", { name: "Desfazer" }));
  expect(calls(state, "chat.restoreMessage").map((c) => c.args[1])).toEqual(["agent"]);
  expect(row("agent")).toBeTruthy();
});

test("an administrator who isn't in the channel deletes there too, and nobody else's in a DM", async () => {
  await open((s) => {
    for (const c of s.channels) if (c.id === ENG_ID) c.isMember = false;
  });
  expect(names(await menuOf("theirs"))).toContain(DELETE);
  cleanup();
  const state = withMessageChanges(seedState());
  const api = createFakeApi(state);
  const { channelId } = await api.dms.open(ORG_ID, { agentId: ADA_ID });
  state.messages = state.messages.filter((m) => m.id === "agent").map((m) => ({ ...m, channelId }));
  await renderApp(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, { api });
  await settle(8);
  const menu = names(await menuOf("agent"));
  expect(menu).toContain("Copiar texto");
  expect(menu).not.toContain(DELETE);
});

test("a message that still waits comes back at once, with why", async () => {
  const { api } = await open();
  api.chat.deleteMessage = async () => {
    throw new ApiError(409, "message.waiting", "This message still waits for someone: settle it first");
  };
  await pick("agent", DELETE);
  await settle(4);
  expect(row("agent")).toBeTruthy();
  expect(screen().queryByRole("button", { name: "Desfazer" })).toBeNull();
  expect(document.body.textContent).toContain("Algo nesta mensagem ainda está em aberto.");
});

test("an agent's first message, deleted with replies under it, keeps its place alone: no bar, nothing of its run", async () => {
  await open(
    (s) => {
      const agent = s.messages.find((m) => m.id === "agent") as Message;
      s.messages.push({ ...agent, id: "after", threadId: "agent", createdAt: new Date().toISOString() });
      // As a server from before it said nothing of the run.
      Object.assign(agent, { deleted: true, body: "Message deleted", meta: {}, agentRunId: "run-1" });
    },
    ["agent"],
  );
  expect(row("agent").textContent).toContain("Mensagem apagada");
  expect(row("agent").querySelector(".ac-msg__actions, .toolwork")).toBeNull();
  await act(async () => fireEvent.contextMenu(row("agent").querySelector(".ac-msg__text") as Element));
  await settle(2);
  expect(screen().queryByRole("menu")).toBeNull();
});

test("where I may no longer write, only Delete stays", async () => {
  await open((s) => {
    for (const c of s.channels) if (c.id === ENG_ID) c.can = { ...c.can, post: false } as typeof c.can;
  });
  const menu = names(await menuOf("mine"));
  expect(menu).not.toContain("Editar mensagem");
  expect(menu).toContain("Apagar mensagem");
});

test("an archived thread takes neither", async () => {
  const state = withMessageChanges(seedState());
  state.messages.push({ ...(state.messages.find((m) => m.id === "agent") as Message), id: "reply", threadId: "mine" });
  const api = createFakeApi(state);
  await openThreads(api, ["mine"]);
  await api.threads.act(ORG_ID, "mine", "archive");
  await renderApp(`/org/${ORG_ID}/threads/mine`, { api });
  await waitFor(() => expect(row("mine")).toBeTruthy(), { timeout: 5000 });
  const archived = names(await menuOf("mine"));
  expect(archived).toContain("Copiar texto");
  expect(archived).not.toContain("Editar mensagem");
  expect(archived).not.toContain("Apagar mensagem");
});

test("editing happens in the message field, and what I was writing comes back after it", async () => {
  const { state } = await open();
  await type("metade de uma ideia");
  await pick("mine", "Editar mensagem");
  expect(box().value).toBe("I'll write the release notes this afternoon.");
  expect(document.activeElement).toBe(box());
  expect(screen().getByText("Editando mensagem")).toBeTruthy();
  // The field says it too, to who can't see the line over it.
  expect(box().getAttribute("aria-label")).toBe("Editando mensagem");
  expect(row("mine").querySelector(".ac-msg__edited")).toBeNull();
  await type("I'll write the release notes tomorrow.");
  await key("Enter");
  expect(calls(state, "chat.editMessage").map((c) => c.args.slice(1))).toEqual([
    ["mine", "I'll write the release notes tomorrow."],
  ]);
  expect(calls(state, "chat.post")).toHaveLength(0);
  expect(row("mine").textContent).toContain("release notes tomorrow");
  expect(within(row("mine")).getByRole("button", { name: "Editada" })).toBeTruthy();
  expect(screen().queryByText("Editando mensagem")).toBeNull();
  expect(box().value).toBe("metade de uma ideia");
});

test("Esc leaves the edit, unchanged words ask the server nothing, and a refusal keeps what I wrote", async () => {
  const { state, api } = await open();
  await type("rascunho");
  await pick("mine", "Editar mensagem");
  await type("outra coisa");
  await key("Escape");
  expect(box().value).toBe("rascunho");
  await pick("mine", "Editar mensagem");
  await key("Enter");
  expect(calls(state, "chat.editMessage")).toHaveLength(0);
  expect(box().value).toBe("rascunho");

  // A browser takes the focus off a field that is turned off, which the test DOM doesn't.
  const saving: boolean[] = [];
  api.chat.editMessage = async () => {
    await new Promise((done) => setTimeout(done, 1));
    const field = box();
    saving.push(field.disabled);
    field.disabled = false;
    field.blur();
    field.disabled = true;
    throw new Error("down");
  };
  await pick("mine", "Editar mensagem");
  await type("não pode sumir");
  await key("Enter");
  await settle(4);
  expect(saving).toEqual([true]);
  expect(box().value).toBe("não pode sumir");
  expect(box().disabled).toBe(false);
  expect(document.activeElement).toBe(box());
  expect(screen().getByText("Editando mensagem")).toBeTruthy();
});

test("an Esc meant for something nearer keeps the edit: a word being composed, the buttons over the selection", async () => {
  await open();
  await pick("mine", "Editar mensagem");
  await type("muitas palavras novas");
  await act(async () => fireEvent.keyDown(box(), { key: "Escape", isComposing: true, keyCode: 229 }));
  await settle(2);
  expect(box().value).toBe("muitas palavras novas");
  box().setSelectionRange(0, 6);
  await act(async () => fireEvent.select(box()));
  const bold = within(screen().getByRole("toolbar", { name: "Formatação" })).getByRole("button", { name: "Negrito" });
  bold.focus();
  await act(async () => fireEvent.keyDown(bold, { key: "Escape" }));
  await settle(2);
  expect(box().value).toBe("muitas palavras novas");
  expect(document.activeElement).toBe(box());
});

test("editing another message, or answering, loses no words typed over the first; Esc throws them away", async () => {
  await open();
  await pick("mine", "Editar mensagem");
  await type("ainda não salvei");
  await pick("many", "Editar mensagem");
  expect(box().value).toContain("Release moved");
  await pick("mine", "Editar mensagem");
  expect(box().value).toBe("ainda não salvei");
  await key("Escape");
  await pick("mine", "Editar mensagem");
  expect(box().value).toBe("I'll write the release notes this afternoon.");
});

test("an edit takes words alone: no recording is lost to it, and a pasted key asks before it is saved", async () => {
  const { state } = await open();
  const composer = document.querySelector(".ac-composer") as HTMLElement;
  composer.setAttribute("data-voice", "rec");
  expect(names(await menuOf("mine"))).not.toContain("Editar mensagem");
  composer.removeAttribute("data-voice");
  await act(async () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" }));

  await pick("mine", "Editar mensagem");
  await type(`use ${KEY}`);
  await key("Enter");
  expect(calls(state, "chat.editMessage")).toHaveLength(0);
  expect(screen().getByRole("dialog")).toBeTruthy();
});

test("while editing, nothing is offered that an edit doesn't do", async () => {
  restoreMicrophone = fakeMicrophone();
  const { state, socket } = await open((s) => {
    s.media = { ...s.media, voiceAvailable: true };
  });
  const drop = async (name: string) => {
    const file = new File(["x"], name, { type: "application/pdf" });
    const history = document.querySelector(".channel__messages") as Element;
    await act(async () => fireEvent.drop(history, { dataTransfer: { types: ["Files"], files: [file] } }));
    await settle(4);
  };
  const files = () => [...document.querySelectorAll(".ac-composer__file")].map((f) => f.textContent);
  await drop("antes.pdf");
  expect(files()).toEqual([expect.stringContaining("antes.pdf")]);
  expect(screen().getByRole("button", { name: "Gravar áudio" })).toBeTruthy();
  await type("rascunho");
  const sent = () => socket.sent.filter((f) => ["typing", "intent"].includes((f as { type: string }).type)).length;
  await pick("mine", "Editar mensagem");
  const before = sent();
  expect(files()).toEqual([]);
  expect(screen().queryByRole("button", { name: "Gravar áudio" })).toBeNull();
  await type("outra");
  await type("/");
  expect(screen().queryByRole("listbox")).toBeNull();
  // An agent picked from the "@" list is a word, not a call.
  await type("@ad");
  box().setSelectionRange(3, 3);
  await act(async () => fireEvent.select(box()));
  await settle(4);
  expect(screen().getByRole("listbox", { name: "Pessoas e agentes" })).toBeTruthy();
  await key("Enter");
  expect(box().value).toBe("@ada ");
  expect(sent()).toBe(before);

  const plus = screen().getByRole("button", { name: "Adicionar" });
  expect(plus.getAttribute("title")).toBe("Emoji");
  plus.focus();
  await act(async () => {
    fireEvent.keyDown(plus, { key: "Enter" });
    fireEvent.keyUp(plus, { key: "Enter" });
  });
  await settle(2);
  const items = within(screen().getByRole("menu", { name: "Adicionar" })).getAllByRole("menuitem");
  expect(items.map((i) => i.textContent)).toEqual(["Emoji:"]);
  await act(async () => fireEvent.keyDown(items[0] as Element, { key: "Escape" }));
  await settle(2);

  await drop("durante.pdf");
  expect(calls(state, "artifacts.upload").map((c) => c.args[1])).toEqual(["antes.pdf"]);
  await key("Escape");
  expect(files()).toEqual([expect.stringContaining("antes.pdf")]);
  expect(box().value).toBe("rascunho");
});

test("a right click inside a message's history is not the message's: its menu stays away", async () => {
  await open();
  await click(within(row("many")).getByRole("button", { name: "Editada" }));
  await settle(6);
  const version = screen().getByRole("dialog").querySelector("ol > li:last-child .ac-diffwords") as Element;
  await act(async () => fireEvent.contextMenu(version));
  await settle(2);
  expect(screen().queryByRole("menu")).toBeNull();
});

test("two messages deleted in a row: each has its own Undo", async () => {
  const { state } = await open((s) => {
    s.messages.push({ ...(s.messages.find((m) => m.id === "mine") as Message), id: "mine2", body: "And the notes." });
  });
  await pick("mine", "Apagar mensagem");
  await pick("mine2", "Apagar mensagem");
  const undo = screen().getAllByRole("button", { name: "Desfazer" });
  expect(undo).toHaveLength(2);
  for (const b of undo) await click(b);
  expect(calls(state, "chat.restoreMessage").map((c) => c.args[1])).toEqual(["mine", "mine2"]);
  expect(row("mine")).toBeTruthy();
  expect(row("mine2")).toBeTruthy();
});

test("Undo shows only once the server has deleted it", async () => {
  const { api } = await open();
  let answer = () => {};
  api.chat.deleteMessage = () =>
    new Promise<void>((done) => {
      answer = done;
    });
  await pick("mine", "Apagar mensagem");
  expect(row("mine")).toBeNull();
  expect(screen().queryByRole("button", { name: "Desfazer" })).toBeNull();
  await act(async () => answer());
  await settle(4);
  expect(screen().getByRole("button", { name: "Desfazer" })).toBeTruthy();
});

test("the message being edited is deleted, here or in another tab: the edit ends", async () => {
  const { hear } = await open();
  await type("rascunho");
  await pick("mine", "Editar mensagem");
  await pick("mine", "Apagar mensagem");
  expect(box().value).toBe("rascunho");
  await pick("many", "Editar mensagem");
  await hear({ type: "message.deleted", channelId: ENG_ID, threadId: null, messageId: "many" });
  expect(screen().queryByText("Editando mensagem")).toBeNull();
  expect(box().value).toBe("rascunho");
});

test("the edit a key's warning is about ends: the warning goes, and its words are neither sent nor put in the draft", async () => {
  const { hear, state } = await open();
  const guard = () => screen().queryByRole("dialog", { name: /chave/ });
  await type("rascunho");
  await pick("mine", "Editar mensagem");
  await type(`a chave é ${KEY}`);
  await key("Enter");
  const buttons = within(guard() as HTMLElement);
  const remove = buttons.getByRole("button", { name: "Tirar do texto" });
  await act(async () => fireEvent.keyDown(buttons.getByRole("button", { name: "Mais opções" }), { key: "Enter" }));
  await settle(4);
  const anyway = screen().getByRole("menuitem", { name: "Enviar mesmo assim" });
  await hear({ type: "message.deleted", channelId: ENG_ID, threadId: null, messageId: "mine" });
  await waitFor(() => expect(guard()).toBeNull());
  // Pressed as it closes.
  await click(anyway);
  await click(remove);
  expect(calls(state, "chat.post")).toEqual([]);
  expect(calls(state, "chat.editMessage")).toEqual([]);
  expect(box().value).toBe("rascunho");
});

test("a reply that comes after its message left the screen deleted brings the message's place back", async () => {
  const { hear, state, api } = await open();
  await hear({ type: "message.deleted", channelId: ENG_ID, threadId: null, messageId: "theirs" });
  expect(row("theirs")).toBeNull();
  const reply = { ...(state.messages.find((m) => m.id === "agent") as Message), id: "late", threadId: "theirs" };
  state.messages.push(reply);
  await openThreads(api, ["theirs"]);
  await hear({ type: "message.created", channelId: ENG_ID, messageId: "late", threadId: "theirs", message: reply });
  await settle(8);
  expect(row("theirs").textContent).toContain("Mensagem apagada");
  expect(row("theirs").textContent).toContain("1 resposta");
});

test("a message too long for its event shows what it says now: brought back, or edited", async () => {
  const { hear, state } = await open();
  const long = "palavra ".repeat(1200).trim();
  const now = async (id: string, change: Partial<Message>) => {
    state.messages = state.messages.map((m) => (m.id === id ? { ...m, body: long, ...change } : m));
    await hear({ type: "message.created", channelId: ENG_ID, messageId: id, threadId: null, changed: true });
    await settle(8);
  };
  await now("mine-gone", { deleted: undefined });
  expect(row("mine-gone").textContent).toContain("palavra palavra");
  await now("mine", { editedAt: "2026-10-14T13:00:01.000Z" });
  expect(row("mine").textContent).toContain("palavra palavra");
});

test("an edit's late answer brings back no deleted message and covers no newer words", async () => {
  const { api, hear, state } = await open();
  const mine = { ...(state.messages.find((m) => m.id === "mine") as Message) };
  let answer = () => {};
  const slow = (body: string, editedAt: string) => {
    api.chat.editMessage = () =>
      new Promise((done) => {
        answer = () => done({ ...mine, body, editedAt });
      });
  };
  const land = async () => {
    await act(async () => answer());
    await settle(4);
  };
  slow("primeira", "2026-10-14T13:00:01.000Z");
  await pick("mine", "Editar mensagem");
  await type("primeira");
  await key("Enter");
  await hear({
    type: "message.created",
    channelId: ENG_ID,
    messageId: "mine",
    changed: true,
    changedMessage: { ...mine, body: "segunda, da outra aba", editedAt: "2026-10-14T13:00:02.000Z" },
  });
  await land();
  expect(row("mine").textContent).toContain("segunda, da outra aba");

  slow("terceira", "2026-10-14T13:00:03.000Z");
  await pick("mine", "Editar mensagem");
  await type("terceira");
  await key("Enter");
  await hear({ type: "message.deleted", channelId: ENG_ID, threadId: null, messageId: "mine" });
  expect(row("mine")).toBeNull();
  await land();
  expect(row("mine")).toBeNull();
});

test("never offered where the server refuses: no Edit out of the channel or with no right to post, nothing in a workspace being deleted", async () => {
  const offered = async (change: (s: FakeState) => void) => {
    await open(change);
    const menu = names(await menuOf("mine"));
    cleanup();
    return ["Editar mensagem", "Apagar mensagem"].filter((name) => menu.includes(name));
  };
  const org = (s: FakeState) => s.me?.organizations[0] as Organization;
  expect(await offered(() => {})).toEqual(["Editar mensagem", "Apagar mensagem"]);
  expect(
    await offered((s) => {
      for (const c of s.channels) if (c.id === ENG_ID) c.isMember = false;
    }),
  ).toEqual(["Apagar mensagem"]);
  expect(
    await offered((s) => {
      org(s).permissions = ["read"];
    }),
  ).toEqual(["Apagar mensagem"]);
  expect(
    await offered((s) => {
      org(s).deletion = {
        dueAt: "2099-01-01T00:00:00.000Z",
        requestedAt: "2026-10-14T00:00:00.000Z",
        requestedBy: null,
      };
    }),
  ).toEqual([]);
}, 20_000);

test("an agent's post its routine adds to is never Edited, and a deleted message shows no reactions", async () => {
  await open((s) => {
    for (const m of s.messages) if (m.id === "agent") m.editedAt = m.createdAt;
    for (const id of ["agent", "gone-root"]) s.reactions[id] = [{ reaction: "👍", count: 1, userIds: ["u-joao"] }];
    for (const m of s.messages) if (s.reactions[m.id]) m.reactions = s.reactions[m.id];
  });
  expect(row("agent").querySelector(".ac-msg__edited")).toBeNull();
  expect(row("agent").textContent).toContain("👍");
  expect(row("gone-root").textContent).not.toContain("👍");
});

test("deleting takes the message away with Undo in a toast; one with replies keeps its place, with no actions", async () => {
  const { state } = await open(
    (s) => {
      s.messages.push({ ...(s.messages.find((m) => m.id === "agent") as Message), id: "reply", threadId: "many" });
    },
    ["many"],
  );
  await pick("mine", "Apagar mensagem");
  expect(row("mine")).toBeNull();
  await click(screen().getByRole("button", { name: "Desfazer" }));
  expect(calls(state, "chat.restoreMessage")).toHaveLength(1);
  expect(row("mine").textContent).toContain("release notes this afternoon");

  await pick("many", "Apagar mensagem");
  expect(row("many").textContent).toContain("Mensagem apagada");
  expect(row("many").textContent).not.toContain("Thursday");
  expect(within(row("many")).queryByRole("toolbar")).toBeNull();
  expect(row("many").querySelector(".ac-msg__edited")).toBeNull();
  expect(row("many").querySelector(".thread-line")).toBeTruthy();
});

test("Edited opens every version, the newest first, each marked with what it changed", async () => {
  await open();
  await click(within(row("many")).getByRole("button", { name: "Editada" }));
  await settle(6);
  const dialog = screen().getByRole("dialog", { name: "Histórico de edições" });
  const versions = [...dialog.querySelectorAll("li")].filter((li) => li.querySelector("time"));
  expect(versions).toHaveLength(5);
  expect(dialog.querySelector(".ac-avatar")).toBeTruthy();
  expect(versions[0]?.querySelector("ins")?.textContent).toContain("at 10 AM");
  // A mention by the name it stands for, as the message shows it.
  expect(versions[0]?.textContent).toContain("@João");
  expect(versions[2]?.querySelector("del")?.textContent).toContain("Wednesday");
  expect(versions[4]?.querySelector("ins, del")).toBeNull();
  expect(versions[4]?.textContent).toContain("Original");
});

test("a long message's history opens on what changed, the whole text one click away", async () => {
  await open();
  await click(within(row("long")).getByRole("button", { name: "Editada" }));
  await settle(6);
  const first = screen().getByRole("dialog").querySelector("ol > li") as HTMLElement;
  expect(first.querySelector("ins")?.textContent).toContain("Tuesday");
  expect(first.textContent).not.toContain("Region 3");
  await click(within(first).getByRole("button", { name: /Ver mais/ }));
  expect(first.textContent).toContain("Region 3");
});

test("what others change shows at once: new words, a deleted message, and an answer on a question's card", async () => {
  const { hear, state } = await open();
  const theirs = state.messages.find((m) => m.id === "agent") as Message;
  await hear({
    type: "message.created",
    channelId: ENG_ID,
    messageId: "agent",
    changed: true,
    changedMessage: { ...theirs, body: "Noted, from the second region on." },
  });
  expect(row("agent").textContent).toContain("second region");
  await hear({ type: "message.deleted", channelId: ENG_ID, threadId: null, messageId: "theirs" });
  expect(row("theirs")).toBeNull();

  const store = createStreamsStore();
  const question: AgentQuestion = {
    id: "q-1",
    agentId: ADA_ID,
    channelId: ENG_ID,
    threadId: null,
    messageId: "m",
    text: "Which day?",
    choices: null,
  } as AgentQuestion;
  store.apply({
    type: "question.answered",
    channelId: ENG_ID,
    threadId: null,
    question: { ...question, answer: "Monday" },
  } as ChannelEvent);
  store.apply({
    type: "message.created",
    channelId: ENG_ID,
    messageId: "card",
    changed: true,
    changedMessage: { ...theirs, id: "card", meta: { question } },
  });
  expect(store.get().questions["q-1"]?.answer).toBeUndefined();
});

/** `far`, passed on in #eng by me: once with nothing added, once under words of mine. */
function withForwards(s: FakeState) {
  const mine = s.messages.find((m) => m.id === "mine") as Message;
  const far = { ...(s.messages.find((m) => m.id === "theirs") as Message), id: "far", channelId: "c-far" };
  const { author, body, createdAt } = far;
  const forwarded = { messageId: "far", author, authorName: "João", body, createdAt };
  s.messages.push(
    far,
    { ...mine, id: "alone", body: "", meta: { forwarded } },
    { ...mine, id: "beside", body: "Can someone read it today?", meta: { forwarded } },
  );
}

test("a forwarded message whose original is deleted says only that, under the words beside it, until Undo", async () => {
  const { state, api, hear } = await open(withForwards);
  const tell = async () => {
    for (const id of ["alone", "beside"]) {
      const m = structuredClone(state.messages.find((x) => x.id === id) as Message);
      await hear({ type: "message.created", channelId: ENG_ID, messageId: id, changed: true, changedMessage: m });
    }
  };
  expect(row("alone").textContent).toMatch(/Encaminhada de J?João/);
  await act(() => api.chat.deleteMessage(ORG_ID, "far"));
  await tell();
  for (const id of ["alone", "beside"]) {
    const card = row(id).querySelector(".fwd") as HTMLElement;
    expect(card.textContent).toBe("Mensagem original apagada");
    expect(card.querySelector("time, .ac-avatar")).toBeNull();
    expect(row(id).textContent).not.toContain("The status page");
    expect(row(id).querySelector(".ac-msg__edited")).toBeNull();
  }
  expect(row("beside").textContent).toContain("Can someone read it today?");
  // Nothing of its own to pass on, copy or change: it can still be deleted.
  const left = names(await menuOf("alone"));
  expect(left.slice(left.indexOf("Responder"))).toEqual([
    "Responder",
    "Copiar link da mensagem",
    "Fixar mensagem",
    "Apagar mensagem",
  ]);
  await act(async () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" }));
  expect(names(await menuOf("beside"))).toEqual(expect.arrayContaining(["Editar mensagem", "Encaminhar"]));
  await act(async () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" }));
  await act(async () => void (await api.chat.restoreMessage(ORG_ID, "far")));
  await tell();
  for (const id of ["alone", "beside"]) {
    expect(row(id).textContent).toMatch(/Encaminhada de J?João/);
    expect(row(id).textContent).toContain("The status page is ready for review.");
  }
});

test("editing words beside a forwarded message changes those alone, and they may all go", async () => {
  const { state } = await open(withForwards);
  expect(names(await menuOf("alone"))).not.toContain("Editar mensagem");
  await act(async () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" }));
  await pick("beside", "Editar mensagem");
  expect(box().value).toBe("Can someone read it today?");
  await type("");
  await key("Enter");
  expect(calls(state, "chat.editMessage").map((c) => c.args.slice(1))).toEqual([["beside", ""]]);
  expect(row("beside").textContent).toMatch(/Encaminhada de J?João/);
});

test("a forwarded message of mine stands in a bubble's own tone only where my rows are bubbles", async () => {
  for (const [channelStyle, own] of [
    ["bubbles", true],
    ["comfortable", true],
    ["left", false],
    ["compact", false],
  ] as const) {
    await open((s) => {
      withChatPrefs(s, { channelStyle });
      withForwards(s);
    });
    expect([channelStyle, row("alone").querySelector(".fwd--own") !== null]).toEqual([channelStyle, own]);
    cleanup();
  }
});
