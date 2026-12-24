import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { CallRecordingCard, Message } from "@agenteschat/client";
import { RECORD_CONFIRMED_KEY } from "@agenteschat/client/lib/call-store";
import { type SoundName, setSoundPlayer } from "@agenteschat/client/lib/sounds";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, createFakeApi, ENG_ID, NOW, ORG_ID, seedState } from "./fake-api";
import { fakeVoiceCalls } from "./fakes/calls";
import { renderApp, screen, settle } from "./render";

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  localStorage.clear();
  setSoundPlayer(null);
});

type State = ReturnType<typeof seedState>;

const click = async (el: HTMLElement, rounds = 8) => {
  await act(async () => fireEvent.click(el));
  await settle(rounds);
};

/** #eng as a voice channel with a call going on: Ada in it. */
const withCall = (state: State, patch: Parameters<typeof fakeVoiceCalls>[0] = {}) => {
  const eng = state.channels.find((c) => c.id === ENG_ID);
  if (eng) eng.voice = true;
  state.voiceCalls = fakeVoiceCalls({
    ...patch,
    live: [
      {
        id: "call-eng",
        channelId: ENG_ID,
        kind: "channel",
        state: "live",
        startedAt: NOW.toISOString(),
        endedAt: null,
        endReason: null,
        participants: [{ kind: "agent", id: ADA_ID, state: "in", voice: "on" }],
      },
    ],
  });
  return state;
};

const stage = () => screen().getByRole("region", { name: "A chamada" });
/** The call page's header facts: how long, how many, the recording's mark. */
const facts = () => document.querySelector("main.call-page .call-page__facts");
const userSocket = (r: Awaited<ReturnType<typeof renderApp>>) =>
  r.sockets.sockets.find((s) => s.url.includes("/api/ws")) ?? r.sockets.last();

const recordingEvent = (
  change: "started" | "stopped",
  by: string | null,
  reason: string | null = "person",
  kind: "person" | "agent" = "person",
) => ({
  type: "call.recording",
  callId: "call-eng",
  channelId: ENG_ID,
  change,
  by: by ? { kind, id: by } : null,
  reason,
  recording: {
    id: "rec-1",
    callId: "call-eng",
    state: change === "started" ? "recording" : "processing",
    startedBy: "u-joao",
    startedAt: NOW.toISOString(),
    stoppedAt: null,
  },
});

/** The toast whose words read `words` (a name in it is drawn with its face, so the words span several elements). */
const toastSaying = (words: string) =>
  [...document.querySelectorAll<HTMLElement>(".ac-toast")].find((t) => t.textContent?.includes(words)) ?? null;

describe("recording a call", () => {
  test("the first Record asks once; the server is asked with the captions and theme; the button turns into Stop", async () => {
    const state = withCall(seedState());
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(6);
    await click(screen().getByRole("button", { name: "Entrar" }));
    await click(within(stage()).getByRole("button", { name: "Gravar" }));
    const ask = screen().getByRole("dialog", { name: "Gravar esta chamada?" });
    expect(ask.textContent).toContain("Todos na chamada serão avisados");
    expect(state.calls.some((c) => c.method === "calls.startRecording")).toBe(false);
    await click(within(ask).getByRole("button", { name: "Gravar" }));
    const asked = state.calls.find((c) => c.method === "calls.startRecording");
    expect(asked?.args[0]).toBe("call-eng");
    expect(asked?.args[1]).toEqual({ captions: false, theme: "light" });
    expect(localStorage.getItem(RECORD_CONFIRMED_KEY)).toBe("1");
    const stop = within(stage()).getByRole("button", { name: "Parar de gravar" });
    expect(stop.getAttribute("aria-pressed")).toBe("true");
    // The mark in the call's header with how long and how many, never over the tiles, with its clock.
    expect(facts()?.querySelector(".ac-rec-mark")?.textContent).toContain("Gravando");
    expect(stage().querySelector(".ac-rec-mark")).toBeNull();
    await click(stop);
    expect(state.calls.some((c) => c.method === "calls.stopRecording" && c.args[1] === "rec-call-eng")).toBe(true);
    expect(facts()?.querySelector(".ac-rec-mark")).toBeNull();
    // Asked once on this device: the next Record starts at once.
    await click(within(stage()).getByRole("button", { name: "Gravar" }));
    expect(screen().queryByRole("dialog", { name: "Gravar esta chamada?" })).toBeNull();
    expect(state.calls.filter((c) => c.method === "calls.startRecording")).toHaveLength(2);
  });

  test("the small window's bar marks the recording with its dot alone, on the time's line", async () => {
    localStorage.setItem(RECORD_CONFIRMED_KEY, "1");
    const state = withCall(seedState());
    const eng = state.channels.find((c) => c.id === ENG_ID);
    if (eng) eng.voice = false;
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(6);
    await click(screen().getByRole("button", { name: "Entrar" }));
    await click(within(stage()).getByRole("button", { name: "Gravar" }));
    const nav = screen().getByRole("navigation", { name: "Navegação do workspace" });
    await click(within(nav).getByRole("link", { name: /general/ }));
    const mark = document.querySelector<HTMLElement>(".call-mini .call-mini__time .ac-rec-mark");
    expect(mark?.getAttribute("title")).toBe("Gravando");
    expect(mark?.querySelector(".ac-rec-mark__label")).toBeNull();
  });

  test("while the recorder starts the button waits, off and spinning", async () => {
    localStorage.setItem(RECORD_CONFIRMED_KEY, "1");
    const state = withCall(seedState(), { recordAnswer: "starting" });
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(6);
    await click(screen().getByRole("button", { name: "Entrar" }));
    await click(within(stage()).getByRole("button", { name: "Gravar" }));
    const button = within(stage()).getByRole("button", { name: "Gravar" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    // Nobody hears anything until the recorder begins: no mark yet.
    expect(document.querySelector("main.call-page .ac-rec-mark")).toBeNull();
  });

  test("a server that doesn't record calls offers no Record", async () => {
    const state = withCall(seedState(), { recordable: false });
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(6);
    await click(screen().getByRole("button", { name: "Entrar" }));
    expect(within(stage()).queryByRole("button", { name: "Gravar" })).toBeNull();
  });

  test("a refusal says its cause", async () => {
    localStorage.setItem(RECORD_CONFIRMED_KEY, "1");
    const state = withCall(seedState(), { recordAnswer: "recording.forbidden" });
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(6);
    await click(screen().getByRole("button", { name: "Entrar" }));
    await click(within(stage()).getByRole("button", { name: "Gravar" }));
    expect(screen().getByText("Seu cargo não pode gravar chamadas. Um admin pode permitir em Cargos.")).toBeTruthy();
    expect((within(stage()).getByRole("button", { name: "Gravar" }) as HTMLButtonElement).disabled).toBe(false);
  });

  test("someone else starts and stops it: everyone in the call gets the toast, the sound and the mark", async () => {
    const played: SoundName[] = [];
    setSoundPlayer((name) => played.push(name));
    const state = withCall(seedState());
    const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(6);
    await click(screen().getByRole("button", { name: "Entrar" }));
    const socket = userSocket(r);
    await act(async () => socket.open());
    // The server's row as João pressed Record, and its event to everyone in the call.
    const call = state.voiceCalls?.live[0];
    if (call) call.recording = { id: "rec-1", startedAt: NOW.toISOString(), state: "recording" };
    await act(async () => socket.push({ type: "event", scope: "user", event: recordingEvent("started", "u-joao") }));
    await settle(6);
    expect(played.at(-1)).toBe("recordingStart");
    // Who pressed it leads the toast with their face.
    expect(toastSaying("João começou a gravar")?.querySelector(".ac-who > .ac-avatar")).not.toBeNull();
    expect(facts()?.querySelector(".ac-rec-mark")).not.toBeNull();
    // The sidebar's voice list marks it too.
    expect(document.querySelector(".voice-roster .ac-rec-mark")).not.toBeNull();
    if (call) call.recording = null;
    await act(async () =>
      socket.push({ type: "event", scope: "user", event: recordingEvent("stopped", null, "call_ended") }),
    );
    await settle(6);
    expect(played.at(-1)).toBe("recordingStop");
    expect(screen().getByText("A gravação parou: a chamada terminou")).toBeTruthy();
    expect(facts()?.querySelector(".ac-rec-mark")).toBeNull();
  });

  test("a recording an agent started or stopped for someone names the agent, even to the person who asked", async () => {
    const state = withCall(seedState());
    const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(6);
    await click(screen().getByRole("button", { name: "Entrar" }));
    const socket = userSocket(r);
    await act(async () => socket.open());
    const call = state.voiceCalls?.live[0];
    if (call) call.recording = { id: "rec-1", startedAt: NOW.toISOString(), state: "recording" };
    await act(async () =>
      socket.push({ type: "event", scope: "user", event: recordingEvent("started", ADA_ID, null, "agent") }),
    );
    await settle(6);
    expect(toastSaying("Ada começou a gravar")?.querySelector(".ac-who > .ac-avatar")).not.toBeNull();
    expect(screen().queryByText("Você começou a gravar")).toBeNull();
    if (call) call.recording = null;
    await act(async () =>
      socket.push({ type: "event", scope: "user", event: recordingEvent("stopped", ADA_ID, "person", "agent") }),
    );
    await settle(6);
    expect(toastSaying("Ada parou de gravar")).toBeTruthy();
  });

  test("joining a call already recorded says so once, with no sound", async () => {
    const played: SoundName[] = [];
    setSoundPlayer((name) => played.push(name));
    const state = withCall(seedState());
    const call = state.voiceCalls?.live[0];
    if (call) call.recording = { id: "rec-1", startedAt: NOW.toISOString(), state: "recording" };
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(6);
    await click(screen().getByRole("button", { name: "Entrar" }));
    await settle(6);
    expect(screen().getAllByText("Esta chamada está sendo gravada")).toHaveLength(1);
    expect(played).not.toContain("recordingStart");
  });
});

const card = (patch: Partial<CallRecordingCard> = {}): CallRecordingCard => ({
  v: 1,
  recordingId: "rec-1",
  callId: "call-eng",
  title: "Standup",
  by: { kind: "person", id: "u-joao", name: "João" },
  startedAt: NOW.toISOString(),
  endedAt: new Date(NOW.getTime() + 32 * 60_000).toISOString(),
  durationMs: 32 * 60_000 + 10_000,
  state: "ready",
  artifactId: "f-rec",
  size: 300_000_000,
  width: 1920,
  height: 1080,
  reason: null,
  ...patch,
});

const cardMessage = (c: CallRecordingCard): Message => ({
  id: "m-rec",
  channelId: ENG_ID,
  threadId: null,
  author: { type: "agent", id: ADA_ID },
  body: "Call recording: Standup",
  mentionedAgentIds: [],
  agentRunId: null,
  meta: { bodyCode: "call_recording", bodyParams: { name: "Standup" }, callRecording: c },
  createdAt: new Date(NOW.getTime() + 33 * 60_000).toISOString(),
});

describe("the recording's card", () => {
  test("saving, then the video with Download; a failed one says why", async () => {
    const state = seedState();
    state.messages.push(
      cardMessage(card({ state: "processing", artifactId: null, endedAt: new Date().toISOString() })),
    );
    const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(6);
    const region = screen().getByRole("region", { name: "Gravação de Standup" });
    expect(region.textContent).toContain("Salvando a gravação");
    expect(region.textContent).toContain("João");
    expect(region.textContent).toContain("32:10");
    const socket = r.sockets.last();
    await act(async () => socket.open());
    const event = { type: "call_recording.updated", channelId: ENG_ID, messageId: "m-rec", recording: card() };
    await act(async () => socket.push({ type: "event", channelId: ENG_ID, event }));
    await settle(4);
    expect(region.querySelector("video")).not.toBeNull();
    expect(within(region).getByRole("button", { name: "Baixar" })).toBeTruthy();
    const failed = { ...event, recording: card({ state: "failed", artifactId: null, reason: "upload" }) };
    await act(async () => socket.push({ type: "event", channelId: ENG_ID, event: failed }));
    await settle(4);
    expect(region.textContent).toContain("Não foi possível enviar o vídeo");
    expect(within(region).queryByRole("button", { name: "Baixar" })).toBeNull();
  });
});
