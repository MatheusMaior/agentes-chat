import { afterAll, afterEach, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { ApiError, type CallView } from "@agenteschat/client";
import { FakePeer, fakeSfuServer } from "@agenteschat/client/calls/testing";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { connectRoomMedia } from "../src/calls/media";
import { ADA_ID, createFakeApi, ENG_ID, NOW, ORG_ID, seedState } from "./fake-api";
import { fakeVoiceCalls } from "./fakes/calls";
import { renderApp, screen, settle } from "./render";

/**
 * What a person taken out of a call reads, through the app's own media (`media-sfu.ts` and the client's `sfu.ts`) with
 * core refusing its next step: only the browser's WebRTC and the server are stand-ins.
 */

const ME = "u-walter";
const CALL = "call-1";
const track = (id: string): object => ({
  id,
  clone: () => track(id),
  kind: "audio",
  enabled: true,
  readyState: "live",
  getSettings: () => ({}),
  addEventListener: () => {},
  stop: () => {},
});
const before = { peer: globalThis.RTCPeerConnection, media: navigator.mediaDevices };

beforeAll(() => {
  const Peer = class extends FakePeer {
    constructor() {
      super();
      this.connectionState = "connected";
    }
  };
  for (const g of [globalThis, window]) Object.assign(g, { RTCPeerConnection: Peer });
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {
      getUserMedia: async () => ({ getAudioTracks: () => [track("my-mic")], getVideoTracks: () => [] }),
      enumerateDevices: async () => [],
      addEventListener: () => {},
      removeEventListener: () => {},
    },
  });
});
afterAll(() => {
  Object.assign(globalThis, { RTCPeerConnection: before.peer });
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: before.media });
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  localStorage.clear();
});

const click = async (el: HTMLElement) => {
  await act(async () => fireEvent.click(el));
  await settle(12);
};

/** In a call with Ada: #eng's as a member, or as a guest one of a direct conversation that isn't mine. */
async function inCall(guest: boolean) {
  const state = seedState();
  const eng = state.channels.find((c) => c.id === ENG_ID);
  if (eng) eng.voice = true;
  const channelId = guest ? "dm-joao-ada" : ENG_ID;
  const call: CallView = {
    id: CALL,
    channelId,
    kind: guest ? "dm" : "channel",
    state: "live",
    startedAt: NOW.toISOString(),
    endedAt: null,
    endReason: null,
    ...(guest ? { guest: true } : {}),
    participants: [
      { kind: "agent", id: ADA_ID, state: "in", voice: "on" },
      { kind: "person", id: "u-joao", state: "in", voice: null },
    ],
  };
  const voiceCalls = fakeVoiceCalls({ live: [call], guests: true });
  state.voiceCalls = voiceCalls;
  const api = createFakeApi(state);
  const sfu = fakeSfuServer();
  sfu.me = `u:${ME}`;
  let refusal: string | null = null;
  api.calls.media = async (_org, _call, request) => {
    if (refusal) throw new ApiError(refusal === "call.not_found" ? 404 : 403, refusal, "Refused");
    return sfu.media(request);
  };
  const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api, connectCall: connectRoomMedia });
  await settle(6);
  const socket = r.sockets.sockets.find((s) => s.url.includes("/api/ws")) ?? r.sockets.last();
  await act(async () => socket.open());
  await click(
    guest
      ? screen().getByRole("link", { name: "Entrar: Chamada direta" })
      : screen().getByRole("button", { name: "Entrar" }),
  );
  // The media's code loads with the first call.
  for (let i = 0; i < 100 && !sfu.ops().includes("state"); i++)
    await act(async () => new Promise((done) => setTimeout(done, 20)));
  expect(sfu.ops()).toContain("state");
  const mine = (p: CallView["participants"][number]) => p.id === ME;
  return {
    /** Core as it is with my seat left, its media session about to go: what I ask is refused, and the call says why. */
    seatLeft: (code = "call.not_in") => {
      refusal = code;
      voiceCalls.live = voiceCalls.live.map((c) => ({
        ...c,
        participants: guest
          ? c.participants.filter((p) => !mine(p))
          : c.participants.map((p) => (mine(p) ? { ...p, state: "left" as const } : p)),
      }));
    },
    /** Core as it is when my other device came back in after this one was let go. */
    seatElsewhere: () => {
      refusal = "call.not_in";
    },
    /** Core as it answers a guest with no seat, and anyone once the call is over. */
    noCall: () => {
      refusal = "call.not_found";
      voiceCalls.live = [];
    },
    /** Core gives a seat again. */
    seatBack: () => {
      const { token } = api.calls;
      api.calls.token = async (...args) => {
        refusal = null;
        return token(...args);
      };
    },
    /** My other device took the seat. */
    seatHeld: () => {
      voiceCalls.live = voiceCalls.live.map((c) => ({
        ...c,
        participants: c.participants.map((p) => (mine(p) ? { ...p, state: "in" as const } : p)),
      }));
    },
    left: () => state.calls.some((c) => c.method === "calls.leave"),
    told: (reason: string) =>
      act(async () =>
        socket.push({
          type: "event",
          scope: "user",
          event: { type: "call.ring_ended", callId: CALL, channelId, reason },
        }),
      ),
    /** The next step this device takes: its microphone's state. */
    step: async () => {
      const page = document.querySelector<HTMLElement>("main.call-page") as HTMLElement;
      await click(within(page).getAllByRole("button", { name: "Silenciar" })[0] as HTMLElement);
      await act(async () => new Promise((done) => setTimeout(done, 20)));
      await settle(8);
    },
  };
}

const says = () => {
  expect(document.querySelector("main.call-page")).toBeNull();
  const text = document.body.textContent ?? "";
  return { removed: text.includes("Tiraram você da chamada"), ended: text.includes("A chamada terminou") };
};
const REMOVED = { removed: true, ended: false };
const ENDED = { removed: false, ended: true };

describe.each([
  ["a member", false],
  ["a guest", true],
] as const)("%s taken out of a call", (_, guest) => {
  test("reads so when core refuses the next step before saying it", async () => {
    const at = await inCall(guest);
    at.seatLeft();
    await at.step();
    expect(says()).toEqual(REMOVED);
    // Said right after: nothing more to say.
    await at.told("removed");
    await settle(4);
    expect(says()).toEqual(REMOVED);
  });

  test("reads so at once when core says it, whatever it answers from then on", async () => {
    const at = await inCall(guest);
    at.noCall();
    await at.told("removed");
    await settle(8);
    expect(says()).toEqual(REMOVED);
  });

  test("a call that simply ended is never a removal", async () => {
    const at = await inCall(guest);
    at.noCall();
    // What everyone it still rang is told, on every device of theirs.
    await at.told("ended");
    await at.step();
    expect(says()).toEqual(ENDED);
  });
});

test("out of the call here with my seat held by my other device is no removal", async () => {
  const at = await inCall(false);
  at.seatElsewhere();
  await at.step();
  expect(says()).toEqual({ removed: false, ended: false });
  expect(screen().getByText("Você entrou nesta chamada em outro dispositivo.")).toBeTruthy();
});

test("let go while the computer slept, it comes back by itself, muted as it was; long after, only if asked", async () => {
  const at = await inCall(false);
  at.seatBack();
  const button = (name: string) => screen().queryAllByRole("button", { name }).length > 0;
  try {
    at.seatLeft("call.media_gone");
    setSystemTime(Date.now() + 45_000);
    await at.step();
    await settle(12);
    expect(document.querySelector("main.call-page")).not.toBeNull();
    expect(document.body.textContent).not.toContain("Reconectando");
    expect(button("Tentar de novo")).toBe(false);
    at.seatLeft("call.media_gone");
    setSystemTime(Date.now() + 130_000);
    await at.step();
    await settle(12);
    expect(document.querySelector("main.call-page")).not.toBeNull();
    expect(button("Tentar de novo")).toBe(true);
    // Joined on my phone meanwhile: closing it here leaves that seat alone.
    at.seatHeld();
    await click(screen().getAllByRole("button", { name: "Sair" })[0] as HTMLElement);
    expect(document.querySelector("main.call-page")).toBeNull();
    expect(at.left()).toBe(false);
  } finally {
    setSystemTime();
  }
});
