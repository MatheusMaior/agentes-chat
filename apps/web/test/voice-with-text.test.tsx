import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { type ApiClient, ApiError, type Message } from "@agenteschat/client";
import { ptBR } from "@agenteschat/i18n";
import { fakeMicrophone } from "@agenteschat/ui/testing";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, ENG_ID, ORG_ID, seedState, withChatPrefs } from "./fake-api";
import { renderApp, screen, settle } from "./render";

let restore = () => {};
afterEach(() => {
  cleanup();
  restore();
  restore = () => {};
});

const copied: string[] = [];
beforeAll(() => {
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (s: string) => void copied.push(s) },
  });
});

type VoiceInput = Parameters<ApiClient["voice"]["send"]>[2];

const open = async (state = seedState({ media: { voiceAvailable: true } }), api = createFakeApi(state)) => {
  const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(6);
  const socket = r.sockets.last();
  await act(async () => socket.open());
  await settle(2);
  return { ...r, socket, state, api };
};
const composer = () => screen().getByRole("combobox", { name: /Mensagem para/ }) as HTMLTextAreaElement;
const row = (id: string) => document.querySelector(`article[data-message-id="${id}"]`) as HTMLElement;

describe("a voice note with typed text and files", () => {
  test("one send carries the take, the typed text and the finished files, and clears all three", async () => {
    restore = fakeMicrophone();
    const state = seedState({ media: { voiceAvailable: true } });
    const api = createFakeApi(state);
    const sent: VoiceInput[] = [];
    api.voice.send = async (_org, _channel, input) => {
      sent.push(input);
      return { clipId: "clip-1" };
    };
    await open(state, api);
    // A file attached before the take.
    const input = document.querySelector(".ac-composer input[type=file]") as HTMLInputElement;
    const file = new File([new Uint8Array([137, 80, 78, 71])], "tela.png", { type: "image/png" });
    await act(async () => fireEvent.change(input, { target: { files: [file] } }));
    await settle(4);
    expect(document.querySelector(".ac-composer__file")?.textContent).toContain("tela.png");
    await act(async () => {
      fireEvent.pointerDown(screen().getByRole("button", { name: "Gravar áudio" }), { button: 0 });
      fireEvent.pointerUp(window);
    });
    await act(() => Bun.sleep(800));
    // Typed during the take, in the same box.
    await act(async () => fireEvent.change(composer(), { target: { value: "olha a tela" } }));
    await act(async () => fireEvent.click(screen().getByRole("button", { name: "Enviar áudio" })));
    await settle(6);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.text).toBe("olha a tela");
    expect(sent[0]?.attachments).toHaveLength(1);
    expect(composer().value).toBe("");
    expect(document.querySelector(".ac-composer__file")).toBeNull();
    expect(document.querySelector(".ac-composer__voice")).toBeNull();
  });

  test("a take the server refuses stays, with its text and files, says why, and goes again or is let go", async () => {
    restore = fakeMicrophone();
    const state = seedState({ media: { voiceAvailable: true } });
    const api = createFakeApi(state);
    const sent: VoiceInput[] = [];
    let refuse = true;
    api.voice.send = async (_org, _channel, input) => {
      sent.push(input);
      if (refuse) throw new ApiError(429, "voice_limit", "Too many voice messages");
      return { clipId: "clip-1" };
    };
    await open(state, api);
    const input = document.querySelector(".ac-composer input[type=file]") as HTMLInputElement;
    const file = new File([new Uint8Array([1, 2, 3])], "notas.txt", { type: "text/plain" });
    await act(async () => fireEvent.change(input, { target: { files: [file] } }));
    await settle(4);
    await act(async () => {
      fireEvent.pointerDown(screen().getByRole("button", { name: "Gravar áudio" }), { button: 0 });
      fireEvent.pointerUp(window);
    });
    await act(() => Bun.sleep(800));
    await act(async () => fireEvent.change(composer(), { target: { value: "olha as notas" } }));
    await act(async () => fireEvent.click(screen().getByRole("button", { name: "Enviar áudio" })));
    await settle(6);
    // Never lost: the take, its text and its file stay on their row, which says why in the limit's own words.
    const failed = screen().getByRole("alert");
    expect(failed.textContent).toContain(`Não enviada. ${ptBR.voice.limit}`);
    const take = failed.closest("article") as HTMLElement;
    expect(take.textContent).toContain("olha as notas");
    expect(take.querySelector(".ac-voice")).toBeTruthy();
    expect(composer().value).toBe("");
    // Sent again: the same take, the same clientId, with its text and file.
    refuse = false;
    await act(async () => fireEvent.click(within(failed).getByRole("button", { name: "Tentar de novo" })));
    await settle(4);
    expect(sent).toHaveLength(2);
    expect(sent[1]?.clientId).toBe(sent[0]?.clientId ?? "");
    expect(sent[1]?.text).toBe("olha as notas");
    expect(sent[1]?.attachments).toHaveLength(1);
    expect(screen().queryByRole("alert")).toBeNull();
  });

  test("a refused take let go leaves the list and its text and files go back to the box", async () => {
    restore = fakeMicrophone();
    const state = seedState({ media: { voiceAvailable: true } });
    const api = createFakeApi(state);
    api.voice.send = async () => {
      throw new ApiError(409, "voice.unavailable", "Voice messages are off here");
    };
    await open(state, api);
    const input = document.querySelector(".ac-composer input[type=file]") as HTMLInputElement;
    const file = new File([new Uint8Array([1, 2, 3])], "notas.txt", { type: "text/plain" });
    await act(async () => fireEvent.change(input, { target: { files: [file] } }));
    await settle(4);
    await act(async () => {
      fireEvent.pointerDown(screen().getByRole("button", { name: "Gravar áudio" }), { button: 0 });
      fireEvent.pointerUp(window);
    });
    await act(() => Bun.sleep(800));
    await act(async () => fireEvent.change(composer(), { target: { value: "olha isto" } }));
    await act(async () => fireEvent.click(screen().getByRole("button", { name: "Enviar áudio" })));
    await settle(6);
    const failed = screen().getByRole("alert");
    await act(async () => fireEvent.click(within(failed).getByRole("button", { name: "Apagar gravação" })));
    await settle(2);
    expect(screen().queryByRole("alert")).toBeNull();
    expect(document.querySelector("article .ac-voice")).toBeNull();
    expect(composer().value).toBe("olha isto");
    expect(document.querySelector(".ac-composer__file")?.textContent).toContain("notas.txt");
  });

  test("my take playing as it is sent goes on when the server's message takes its place", async () => {
    restore = fakeMicrophone();
    const made: { src: string; paused: boolean }[] = [];
    const realAudio = globalThis.Audio;
    class FakeAudio extends EventTarget {
      currentTime = 0;
      duration = 4;
      paused = true;
      playbackRate = 1;
      onerror: (() => void) | null = null;
      constructor(readonly src: string) {
        super();
        made.push(this);
      }
      play() {
        this.paused = false;
        this.dispatchEvent(new Event("play"));
        return Promise.resolve();
      }
      pause() {
        if (this.paused) return;
        this.paused = true;
        this.dispatchEvent(new Event("pause"));
      }
    }
    globalThis.Audio = FakeAudio as unknown as typeof Audio;
    const back = restore;
    restore = () => {
      back();
      globalThis.Audio = realAudio;
    };
    const state = seedState({ media: { voiceAvailable: true } });
    const api = createFakeApi(state);
    const sent: VoiceInput[] = [];
    api.voice.send = async (_org, _channel, input) => {
      sent.push(input);
      return { clipId: "clip-1" };
    };
    const { socket } = await open(state, api);
    await act(async () => {
      fireEvent.pointerDown(screen().getByRole("button", { name: "Gravar áudio" }), { button: 0 });
      fireEvent.pointerUp(window);
    });
    await act(() => Bun.sleep(800));
    await act(async () => fireEvent.click(screen().getByRole("button", { name: "Enviar áudio" })));
    await settle(4);
    const bubble = document.querySelector("article .ac-voice") as HTMLElement;
    await act(async () => fireEvent.click(within(bubble).getByRole("button", { name: "Ouvir" })));
    expect(made).toHaveLength(1);
    expect(made[0]?.paused).toBe(false);
    const me = state.me?.user.id ?? "";
    await act(async () =>
      socket.push({
        type: "event",
        channelId: ENG_ID,
        event: {
          channelId: ENG_ID,
          type: "message.created",
          messageId: "m-take",
          message: {
            id: "m-take",
            channelId: ENG_ID,
            threadId: null,
            author: { type: "person", id: me },
            body: "",
            mentionedAgentIds: [],
            agentRunId: null,
            clientId: sent[0]?.clientId,
            meta: { voice: { clipId: "clip-1", durationMs: 4000, peaks: [0.2, 0.6] } },
            createdAt: new Date().toISOString(),
          },
        },
      }),
    );
    await settle(4);
    expect(row("m-take")?.querySelector(".ac-voice")).toBeTruthy();
    expect(made).toHaveLength(1);
    expect(made[0]?.paused).toBe(false);
  });

  test("a take with nothing typed or attached goes as before: no text, no files", async () => {
    restore = fakeMicrophone();
    const state = seedState({ media: { voiceAvailable: true } });
    const api = createFakeApi(state);
    const sent: VoiceInput[] = [];
    api.voice.send = async (_org, _channel, input) => {
      sent.push(input);
      return { clipId: "clip-1" };
    };
    await open(state, api);
    await act(async () => {
      fireEvent.pointerDown(screen().getByRole("button", { name: "Gravar áudio" }), { button: 0 });
      fireEvent.pointerUp(window);
    });
    await act(() => Bun.sleep(800));
    await act(async () => fireEvent.click(screen().getByRole("button", { name: "Enviar áudio" })));
    await settle(4);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.text).toBeUndefined();
    expect(sent[0]?.attachments).toBeUndefined();
  });

  test("the sent message: the typed text above the player, the words alone in it, then the file", async () => {
    const state = seedState({ media: { voiceAvailable: true } });
    const api = createFakeApi(state);
    const saved = await api.artifacts.upload(
      ORG_ID,
      new File([new Uint8Array([137, 80, 78, 71])], "tela.png", { type: "image/png" }),
    );
    state.messages.push({
      id: "m-voice",
      channelId: ENG_ID,
      threadId: null,
      author: { type: "person", id: "u-joao" },
      body: "olha a tela\n\no deploy das nove quebrou o login",
      mentionedAgentIds: [],
      agentRunId: null,
      meta: {
        voice: { clipId: "clip-1", durationMs: 4000, peaks: [0.2, 0.6, 0.4], text: "olha a tela" },
        artifacts: [{ id: saved.id, version: 1 }],
      },
      createdAt: new Date().toISOString(),
    });
    await open(state, api);
    const message = row("m-voice");
    const player = message.querySelector(".ac-voice") as HTMLElement;
    const tile = message.querySelector(".artifact-tile") as HTMLElement;
    expect(player).toBeTruthy();
    expect(tile).toBeTruthy();
    // The typed text, once, before the player; the file after it.
    expect(message.textContent?.split("olha a tela")).toHaveLength(2);
    const typed = within(message).getByText("olha a tela");
    expect(typed.compareDocumentPosition(player) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(player.compareDocumentPosition(tile) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The player's words, whole under its wave: the spoken words, never the typed text again.
    expect(player.querySelector(".ac-voice__words")?.textContent).toBe("o deploy das nove quebrou o login");

    // Copy text copies what was typed, never the words.
    await act(async () => fireEvent.contextMenu(message, { clientX: 40, clientY: 60 }));
    await settle(2);
    const menu = screen().getByRole("menu", { name: "Ações" });
    await act(async () => fireEvent.click(within(menu).getByRole("menuitem", { name: "Copiar texto" })));
    await settle(2);
    expect(copied.at(-1)).toBe("olha a tela");
  });

  test("a voice message with nothing typed still shows no text, and has no text to copy", async () => {
    const state = seedState({ media: { voiceAvailable: true } });
    state.messages.push({
      id: "m-voice",
      channelId: ENG_ID,
      threadId: null,
      author: { type: "person", id: "u-joao" },
      body: "o deploy das nove quebrou o login",
      mentionedAgentIds: [],
      agentRunId: null,
      meta: { voice: { clipId: "clip-1", durationMs: 4000, peaks: [0.2, 0.6, 0.4] } },
      createdAt: new Date().toISOString(),
    });
    await open(state);
    const message = row("m-voice");
    expect(message.textContent?.split("o deploy das nove quebrou o login")).toHaveLength(2);
    expect(message.querySelector(".ac-voice .ac-voice__words")?.textContent).toBe("o deploy das nove quebrou o login");
    await act(async () => fireEvent.contextMenu(message, { clientX: 40, clientY: 60 }));
    await settle(2);
    const menu = screen().getByRole("menu", { name: "Ações" });
    expect(within(menu).queryByRole("menuitem", { name: "Copiar texto" })).toBeNull();
  });
});

describe("a voice message in each look", () => {
  const voiced = (id: string, who: string, minutes: number) =>
    ({
      id,
      channelId: ENG_ID,
      threadId: null,
      author: { type: "person", id: who },
      body: "o deploy das nove quebrou o login",
      mentionedAgentIds: [],
      agentRunId: null,
      meta: { voice: { clipId: `clip-${id}`, durationMs: 4000, peaks: [0.2, 0.6, 0.4] } },
      createdAt: new Date(Date.now() - minutes * 60_000).toISOString(),
    }) as Message;

  test("in Bolhas every voice is its bubble, in Confortável mine is, elsewhere it is a card: its words whole in each", async () => {
    const looks = [
      ["bubbles", ["m-joao", "m-walter"]],
      ["comfortable", ["m-walter"]],
      ["left", []],
      ["compact", []],
    ] as const;
    for (const [style, bubbled] of looks) {
      const messages = [voiced("m-joao", "u-joao", 20), voiced("m-walter", "u-walter", 10)];
      await open(withChatPrefs(seedState({ media: { voiceAvailable: true }, messages }), { channelStyle: style }));
      for (const id of ["m-joao", "m-walter"]) {
        const inBubble = (bubbled as readonly string[]).includes(id);
        const voice = row(id).querySelector(".ac-voice") as HTMLElement;
        expect({ style, id, bubble: voice.classList.contains("ac-voice--bubble") }).toEqual({
          style,
          id,
          bubble: inBubble,
        });
        // In a bubble the bubble is its card (the message's words' place): never a card inside it.
        expect(voice.closest(".ac-msg__text") !== null).toBe(inBubble);
        expect(voice.querySelector(".ac-msgcard") === null).toBe(inBubble);
        expect(voice.querySelector(".ac-voice__words")?.textContent).toBe("o deploy das nove quebrou o login");
      }
      cleanup();
    }
  });
});
