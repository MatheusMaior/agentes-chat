import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { CALL_AUDIO_KEY } from "@agenteschat/client/lib/call-audio";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { openMenu } from "./catalog";
import { ADA_ID, createFakeApi, ENG_ID, NOW, ORG_ID, seedState } from "./fake-api";
import { type FakeRoom, fakeVoiceCalls, fakeVolumes } from "./fakes/calls";
import { renderApp, screen, settle } from "./render";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

type State = ReturnType<typeof seedState>;

const click = async (el: HTMLElement, rounds = 8) => {
  await act(async () => fireEvent.click(el));
  await settle(rounds);
};

/** #eng, a voice channel with Ada in its call; `room` dresses the call (and the fake writes what the app asked). */
const withCall = (room: FakeRoom = {}, calls = true): State => {
  const state = seedState();
  const eng = state.channels.find((c) => c.id === ENG_ID);
  if (eng) eng.voice = true;
  state.voiceCalls = fakeVoiceCalls({
    available: calls,
    room,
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

const open = async (state: State) => {
  const api = createFakeApi(state);
  const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(6);
  return { ...r, api };
};

const foot = () => {
  const el = document.querySelector<HTMLElement>("nav.sidebar > .sidebar__foot");
  if (!el) throw new Error("no sidebar foot");
  return within(el);
};
const mic = () => foot().getByRole("button", { name: "Silenciar" });
const hearing = () => foot().getByRole("button", { name: "Silenciar o que você ouve" });

test("out of a call: the microphone and the sound beside the name, and Settings; the next call starts as they were left", async () => {
  const room: FakeRoom = {};
  await open(withCall(room));
  // The foot spans the whole sidebar, its gear in place of the column's.
  expect(document.querySelector(".sidebar__col .sidebar__settings")).toBeNull();
  expect(foot().getByRole("link", { name: "Configurações" })).toBeTruthy();
  expect(mic().getAttribute("aria-pressed")).toBe("false");
  await click(mic());
  expect(mic().getAttribute("aria-pressed")).toBe("true");
  expect(JSON.parse(localStorage.getItem(CALL_AUDIO_KEY) ?? "{}").mic).toBe(false);
  await click(screen().getByRole("button", { name: "Entrar" }));
  // Joined muted: the room was never asked for an open microphone.
  expect(room.mics).toEqual([false]);
  expect(mic().getAttribute("aria-pressed")).toBe("true");
});

test("in a call: the connection over the person, Connected with its round trip; the name opens the call and Leave leaves", async () => {
  const r = await open(withCall({ rtt: 42 }));
  await click(screen().getByRole("button", { name: "Entrar" }));
  const conn = foot().getByRole("region", { name: "Na chamada" });
  expect(within(conn).getByRole("status").textContent).toBe("Conectado");
  expect(within(conn).getByRole("img").getAttribute("aria-label")).toBe("Conexão boa, 42 ms de ida e volta");
  expect(conn.getAttribute("data-state")).toBe("connected");
  // Your status says where you are while it lasts.
  expect(document.querySelector(".sidebar__user-line")?.textContent).toBe("Em chamada");
  await click(within(conn).getByRole("button", { name: "eng" }));
  expect(r.router.state.location.pathname).toBe(`/org/${ORG_ID}/call/${ENG_ID}`);
  await click(within(conn).getByRole("button", { name: "Sair" }));
  expect(foot().queryByRole("region", { name: "Na chamada" })).toBeNull();
});

test("joining: Connecting… and the camera waits", async () => {
  await open(withCall({ hang: true }));
  await click(screen().getByRole("button", { name: "Entrar" }));
  const conn = foot().getByRole("region", { name: "Na chamada" });
  expect(within(conn).getByRole("status").textContent).toBe("Conectando…");
  expect((within(conn).getByRole("button", { name: "Câmera" }) as HTMLButtonElement).disabled).toBe(true);
});

test("deafened: every voice silent here and the microphone off; back, the voices and the microphone as they were", async () => {
  const room: FakeRoom = {};
  const { api } = await open(withCall(room));
  await click(screen().getByRole("button", { name: "Entrar" }));
  await click(hearing());
  expect(hearing().getAttribute("aria-pressed")).toBe("true");
  expect(fakeVolumes.get(api)?.[`a:${ADA_ID}`]).toBe(0);
  expect(mic().getAttribute("aria-pressed")).toBe("true");
  expect(room.mics?.at(-1)).toBe(false);
  await click(hearing());
  expect(fakeVolumes.get(api)?.[`a:${ADA_ID}`]).toBe(1);
  expect(mic().getAttribute("aria-pressed")).toBe("false");
  expect(room.mics?.at(-1)).toBe(true);
  // The microphone pressed while deafened brings the sound back with it.
  await click(hearing());
  await click(mic());
  expect(hearing().getAttribute("aria-pressed")).toBe("false");
  expect(fakeVolumes.get(api)?.[`a:${ADA_ID}`]).toBe(1);
});

test("a workspace without calls: no microphone or sound at the foot, its Settings still there", async () => {
  await open(withCall({}, false));
  expect(foot().queryByRole("button", { name: "Silenciar" })).toBeNull();
  expect(foot().getByRole("link", { name: "Configurações" })).toBeTruthy();
});

test("the microphone's chevron lists the devices, the system's first; one picked moves the call to it and is kept", async () => {
  const devices = [
    { kind: "audioinput", deviceId: "default", label: "Default" },
    { kind: "audioinput", deviceId: "mic-usb", label: "USB Microphone" },
    { kind: "audioinput", deviceId: "mic-new", label: "" },
    { kind: "audiooutput", deviceId: "spk-1", label: "Speakers" },
  ];
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { enumerateDevices: async () => devices, addEventListener() {}, removeEventListener() {} },
  });
  try {
    const room: FakeRoom = {};
    await open(withCall(room));
    await click(screen().getByRole("button", { name: "Entrar" }));
    const menu = await openMenu("Opções do microfone");
    const options = within(menu).getAllByRole("menuitemradio");
    // The browser's own "default" is the system's, said once; a device it doesn't name yet gets a number.
    expect(options.map((o) => o.textContent)).toEqual(["Padrão do sistema", "USB Microphone", "Microfone 2"]);
    expect(options[0]?.getAttribute("aria-checked")).toBe("true");
    await click(options[1] as HTMLElement);
    expect(room.devices).toEqual(["audioinput:mic-usb"]);
    expect(JSON.parse(localStorage.getItem(CALL_AUDIO_KEY) ?? "{}").input).toBe("mic-usb");
  } finally {
    Reflect.deleteProperty(navigator, "mediaDevices");
  }
});
