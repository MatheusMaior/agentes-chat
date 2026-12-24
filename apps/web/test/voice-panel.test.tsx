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

/** The list's column, whose foot holds the call while in one. */
const foot = () => {
  const el = document.querySelector<HTMLElement>("nav.sidebar .sidebar__main");
  if (!el) throw new Error("no sidebar list");
  return within(el);
};
const nav = () => within(document.querySelector<HTMLElement>("nav.sidebar") as HTMLElement);
/** Joins #eng's call (which opens its page), then reads another conversation: the sidebar's card shows the call. */
const joinAway = async () => {
  await click(screen().getByRole("button", { name: "Entrar" }));
  await click(nav().getByRole("link", { name: /general/ }));
};
const mic = () => foot().getByRole("button", { name: "Silenciar" });
const hearing = () => foot().getByRole("button", { name: "Silenciar o que você ouve" });

test("out of a call: no call, microphone, sound or gear in the sidebar; in one, the microphone and the sound are on its card, kept for the next", async () => {
  await open(withCall());
  expect(nav().queryByRole("region", { name: "Na chamada" })).toBeNull();
  expect(nav().queryByRole("button", { name: "Silenciar" })).toBeNull();
  expect(nav().queryByRole("button", { name: "Silenciar o que você ouve" })).toBeNull();
  expect(nav().queryByRole("link", { name: "Configurações" })).toBeNull();
  await joinAway();
  const conn = foot().getByRole("region", { name: "Na chamada" });
  expect(within(conn).getByRole("button", { name: "Silenciar" }) === mic()).toBe(true);
  expect(within(conn).getByRole("button", { name: "Silenciar o que você ouve" }) === hearing()).toBe(true);
  await click(mic());
  expect(mic().getAttribute("aria-pressed")).toBe("true");
  expect(JSON.parse(localStorage.getItem(CALL_AUDIO_KEY) ?? "{}").mic).toBe(false);
  await click(within(conn).getByRole("button", { name: "Sair" }));
  expect(nav().queryByRole("button", { name: "Silenciar" })).toBeNull();
  // Kept for the next call.
  expect(JSON.parse(localStorage.getItem(CALL_AUDIO_KEY) ?? "{}").mic).toBe(false);
});

test("the foot's camera has the call bar's chevron: its panel opens on a preview, the camera stays off", async () => {
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {
      getUserMedia: () => {},
      enumerateDevices: async () => [{ kind: "videoinput", deviceId: "cam-1", label: "Built-in camera" }],
      addEventListener() {},
      removeEventListener() {},
    },
  });
  try {
    const room: FakeRoom = {};
    await open(withCall(room));
    await joinAway();
    const conn = foot().getByRole("region", { name: "Na chamada" });
    const camera = within(conn).getByRole("button", { name: "Câmera" });
    expect(camera.getAttribute("aria-pressed")).toBe("false");
    expect(camera.parentElement?.classList.contains("ac-split")).toBe(true);
    await click(within(conn).getByRole("button", { name: "Configurações da câmera" }));
    expect(screen().getByRole("dialog", { name: "Configurações da câmera" })).toBeTruthy();
    expect(room.previews).toHaveLength(1);
    expect(camera.getAttribute("aria-pressed")).toBe("false");
  } finally {
    Reflect.deleteProperty(navigator, "mediaDevices");
  }
});

test("in a call: the connection over the person, Connected with its round trip, and Leave leaves", async () => {
  await open(withCall({ rtt: 42 }));
  await joinAway();
  const conn = foot().getByRole("region", { name: "Na chamada" });
  expect(within(conn).getByRole("status").textContent).toBe("Conectado");
  expect(within(conn).getByRole("img").getAttribute("aria-label")).toBe("Conexão boa, 42 ms de ida e volta");
  expect(conn.getAttribute("data-state")).toBe("connected");
  // Your face's tip says where you are while it lasts.
  expect(document.querySelector(".sidebar__me-tile")?.getAttribute("title")).toBe("Walter · Em chamada");
  await click(within(conn).getByRole("button", { name: "Sair" }));
  expect(foot().queryByRole("region", { name: "Na chamada" })).toBeNull();
});

test("the call's own page: the sidebar's card steps aside (its bar has every control); away from it, the card is back", async () => {
  const r = await open(withCall({ rtt: 42 }));
  await joinAway();
  const conn = foot().getByRole("region", { name: "Na chamada" });
  // The camera off reads as off here too, the call bar's danger tint.
  expect(within(conn).getByRole("button", { name: "Câmera" }).parentElement?.hasAttribute("data-off")).toBe(true);
  await click(within(conn).getByRole("button", { name: "eng" }));
  expect(r.router.state.location.pathname).toBe(`/org/${ORG_ID}/call/${ENG_ID}`);
  expect(foot().queryByRole("region", { name: "Na chamada" })).toBeNull();
  const bar = document.querySelector<HTMLElement>(".call-stage .ac-call-controls");
  if (!bar) throw new Error("no call bar");
  const hear = within(bar).getByRole("button", { name: "Silenciar o que você ouve" });
  await click(hear);
  expect(hear.getAttribute("aria-pressed")).toBe("true");
  expect(hear.hasAttribute("data-off")).toBe(true);
  expect(JSON.parse(localStorage.getItem(CALL_AUDIO_KEY) ?? "{}").deafened).toBe(true);
  await click(nav().getByRole("link", { name: /general/ }));
  expect(foot().getByRole("region", { name: "Na chamada" })).toBeTruthy();
});

test("joining: Connecting… and the camera waits", async () => {
  await open(withCall({ hang: true }));
  await joinAway();
  const conn = foot().getByRole("region", { name: "Na chamada" });
  expect(within(conn).getByRole("status").textContent).toBe("Conectando…");
  expect((within(conn).getByRole("button", { name: "Câmera" }) as HTMLButtonElement).disabled).toBe(true);
});

test("deafened: every voice silent here and the microphone off; back, the voices and the microphone as they were", async () => {
  const room: FakeRoom = {};
  const { api } = await open(withCall(room));
  await joinAway();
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

test("a workspace without calls: no microphone or sound anywhere in the sidebar", async () => {
  await open(withCall({}, false));
  expect(nav().queryByRole("button", { name: "Silenciar" })).toBeNull();
  expect(nav().queryByRole("region", { name: "Na chamada" })).toBeNull();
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
    await joinAway();
    const menu = await openMenu("Opções do microfone");
    const options = within(menu).getAllByRole("menuitemradio");
    // The browser's own "default" is the system's, said once; a device it doesn't name yet gets a number. Noise
    // suppression follows (strong only where the browser runs an audio worklet).
    expect(options.map((o) => o.textContent)).toEqual([
      "Padrão do sistema",
      "USB Microphone",
      "Microfone 2",
      "Padrão",
      "Desligada",
    ]);
    expect(options[0]?.getAttribute("aria-checked")).toBe("true");
    await click(options[1] as HTMLElement);
    expect(room.devices).toEqual(["audioinput:mic-usb"]);
    expect(JSON.parse(localStorage.getItem(CALL_AUDIO_KEY) ?? "{}").input).toBe("mic-usb");
  } finally {
    Reflect.deleteProperty(navigator, "mediaDevices");
  }
});
