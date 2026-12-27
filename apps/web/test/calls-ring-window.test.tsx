import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { tellRing } from "../src/calls/ring-window";
import { onInView } from "../src/lib/unseen";
import { reconnectsSlowly } from "../src/realtime/context";
import { ATLAS_ID, createFakeApi, ENG_ID, NOW, ORG_ID, seedState } from "./fake-api";
import { fakeVoiceCalls } from "./fakes/calls";
import { renderApp, screen, settle } from "./render";

const win = () => window as { __agentesDesktop?: unknown; __TAURI_INTERNALS__?: unknown };
/** What the page asked of the app; `answer` is the app's side. */
let asked: { kind: string; state?: string; ring?: boolean }[] = [];
let answer: (request: { kind: string }) => Promise<unknown>;

beforeEach(() => {
  asked = [];
  answer = async () => ({});
  win().__agentesDesktop = { version: "9.9.9", platform: "mac" };
  win().__TAURI_INTERNALS__ = {
    invoke: async (command: string, { request }: { request: { kind: string } }) => {
      if (command !== "this_mac") return;
      asked.push(request);
      return answer(request);
    },
  };
});
afterEach(async () => {
  cleanup();
  tellRing("over");
  await settle();
  delete win().__agentesDesktop;
  delete win().__TAURI_INTERNALS__;
});
const rings = () => asked.filter((r) => r.kind === "ring").map((r) => r.state);

const ring = { type: "call.ringing", callId: "call-eng", channelId: ENG_ID, from: { kind: "agent", id: ATLAS_ID } };
const dialog = () => screen().getByRole("dialog", { name: "Atlas está ligando" });
const press = async (name: string) => {
  await act(async () => fireEvent.click(within(dialog()).getByRole("button", { name })));
  await settle(6);
};
const rung = async () => {
  const state = seedState();
  state.voiceCalls = fakeVoiceCalls({ live: [] });
  const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
  await settle(6);
  const socket = r.sockets.sockets.find((s) => s.url.includes("/api/ws")) ?? r.sockets.last();
  await act(async () => socket.open());
  const says = async (event: object) => {
    await act(async () => socket.push({ type: "event", scope: "user", event }));
    await settle(6);
  };
  await says(ring);
  return { state, says };
};

test("the app hears that a call rings, and that it stopped when the caller gave up", async () => {
  const { says } = await rung();
  expect(rings()).toEqual(["on"]);
  await says({ type: "call.ring_ended", callId: "call-eng" });
  expect(rings()).toEqual(["on", "over"]);
});

test("Decline and Answer are told as such, before the ring's end", async () => {
  const { says } = await rung();
  await press("Recusar");
  expect(rings()).toEqual(["on", "declined", "over"]);
  asked = [];
  await says(ring);
  await press("Atender");
  expect(rings()).toEqual(["on", "answered", "over"]);
});

/** A mouse press where it lands: the browser's click of one has a `detail`, a key's has none. */
const mouse = async (at: Element) => {
  // The dialog listens for presses beside it, and acts on one, a turn later.
  const turn = () => act(() => new Promise((r) => setTimeout(r, 0)));
  await turn();
  await act(async () => {
    fireEvent.pointerDown(at);
    fireEvent.click(at, { detail: 1 });
  });
  await turn();
  await settle(6);
};
const beside = () => document.querySelector(".ac-dialog__scrim") as Element;

test("a click that was meant for the app in use neither declines nor answers the call that came over it", async () => {
  const focus = spyOn(document, "hasFocus").mockReturnValue(false);
  let at = Date.now();
  const now = spyOn(Date, "now").mockImplementation(() => at);
  try {
    const { state } = await rung();
    const called = () => state.calls.map((c) => c.method).filter((m) => /^calls\.(decline|token|start)$/.test(m));
    await mouse(beside());
    await mouse(within(dialog()).getByRole("button", { name: "Recusar" }));
    await mouse(within(dialog()).getByRole("button", { name: "Atender" }));
    expect(called()).toEqual([]);
    expect(rings()).toEqual(["on"]);
    // Its window lands only now: a click in the half second after that is no more for it.
    at += 550;
    document.dispatchEvent(new Event("visibilitychange"));
    at += 100;
    await mouse(within(dialog()).getByRole("button", { name: "Atender" }));
    expect(called()).toEqual([]);
    // Beside the dialog it is never an answer to the call, the window's focus come with that click or not.
    at += 600;
    focus.mockReturnValue(true);
    await mouse(beside());
    expect(rings()).toEqual(["on"]);
    // Seen by now, one click is enough.
    focus.mockReturnValue(false);
    await mouse(within(dialog()).getByRole("button", { name: "Recusar" }));
    expect(called()).toEqual(["calls.decline"]);
    expect(rings()).toEqual(["on", "declined", "over"]);
  } finally {
    now.mockRestore();
    focus.mockRestore();
  }
});

test("someone in the window already is held back in nothing", async () => {
  const focus = spyOn(document, "hasFocus").mockReturnValue(true);
  try {
    await rung();
    await mouse(beside());
    expect(rings()).toContain("over");
  } finally {
    focus.mockRestore();
  }
});

test("two calls ringing keep the window until both are over: no end between them", async () => {
  const { says } = await rung();
  await says({ ...ring, callId: "call-other" });
  expect(rings()).toEqual(["on", "on"]);
  // Said again for a new ring alone: the older one's window is the person's to have put away.
  await press("Recusar");
  expect(rings()).toEqual(["on", "on"]);
  await press("Recusar");
  expect(rings()).toEqual(["on", "on", "declined", "over"]);
});

test("one word at a time: the end waits for the start's answer", async () => {
  let started = () => {};
  answer = ({ kind }) => (kind === "ring" ? new Promise<void>((done) => (started = done)) : Promise.resolve({}));
  tellRing("on");
  tellRing("over");
  await settle();
  expect(rings()).toEqual(["on"]);
  started();
  await settle();
  expect(rings()).toEqual(["on", "over"]);
  started();
});

test("an app from before refuses: the call rings on, with its notification", async () => {
  answer = ({ kind }) => (kind === "ring" ? Promise.reject(new Error("unknown request")) : Promise.resolve({}));
  const { state, says } = await rung();
  await says({
    type: "notification.upserted",
    notification: {
      id: "n-ring",
      kind: "call_incoming",
      importance: "action",
      title: "",
      body: "",
      count: 1,
      actors: [{ type: "agent", id: ATLAS_ID }],
      data: {},
      source: { channelId: ENG_ID, messageId: null },
      createdAt: NOW.toISOString(),
      updatedAt: NOW.toISOString(),
      readAt: null,
      doneAt: null,
      snoozedUntil: null,
    },
  });
  expect(asked.some((r) => r.kind === "notify" && r.ring === true)).toBe(true);
  await press("Recusar");
  expect(state.calls.some((c) => c.method === "calls.decline")).toBe(true);
});

test("a browser tells no app", async () => {
  delete win().__agentesDesktop;
  await rung();
  expect(asked).toEqual([]);
});

test("a window in front only because a call rings reads nothing until the person is in it", async () => {
  const focus = spyOn(document, "hasFocus").mockReturnValue(false);
  const visible = (state: string) => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: state });
    document.dispatchEvent(new Event("visibilitychange"));
  };
  let read = 0;
  visible("hidden");
  const off = onInView(() => read++);
  try {
    // The page hears that its window shows before the app answers.
    answer = () => new Promise(() => {});
    tellRing("on");
    visible("visible");
    expect(read).toBe(0);
    focus.mockReturnValue(true);
    window.dispatchEvent(new Event("focus"));
    expect(read).toBe(1);
  } finally {
    off();
    Reflect.deleteProperty(document, "visibilityState");
    focus.mockRestore();
  }
});

test("with its window closed, the app's lost connection comes back as fast as with it open; a background tab's doesn't", () => {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
  try {
    expect(reconnectsSlowly()).toBe(false);
    delete win().__agentesDesktop;
    expect(reconnectsSlowly()).toBe(true);
  } finally {
    delete (document as { visibilityState?: unknown }).visibilityState;
  }
});
