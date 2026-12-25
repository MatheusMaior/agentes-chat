import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import {
  ApiError,
  type AppNotification,
  type CallRing,
  type CallRingOverReason,
  type CallView,
} from "@agenteschat/client";
import { RING_EVERY_MS } from "@agenteschat/client/lib/call-sounds";
import { type SoundName, setSoundPlayer } from "@agenteschat/client/lib/sounds";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { dispatchPushOpen, pushOpenPath } from "../src/lib/push-open";
import { STORAGE_KEYS, storage } from "../src/lib/storage";
import { createFakeApi, ENG_ID, GENERAL_ID, ORG_ID, seedDm, seedState } from "./fake-api";
import { fakeVoiceCalls } from "./fakes/calls";
import { renderApp, screen, settle } from "./render";

/** A call that rings me on this device (ADR 0298): once, in any workspace of mine, until it ends or I put it away. */

const ME = "u-walter";
const NORTH = "00000000-0000-4000-8000-0000000000bb";
const RING_ID = "00000000-0000-4000-8000-0000000000c1";
const DM = "dm-u-joao";
const NORTH_DM = "dm-north";
let played: SoundName[] = [];

beforeEach(() => {
  played = [];
  setSoundPlayer((name) => played.push(name));
});
afterEach(() => {
  setSoundPlayer(null);
  cleanup();
  sessionStorage.clear();
  localStorage.clear();
  document.title = "agentes.chat";
});

const rang = () => played.filter((name) => name === "ring").length;
const wait = (ms: number) => act(async () => new Promise((done) => setTimeout(done, ms)));
const click = async (el: HTMLElement) => {
  await act(async () => fireEvent.click(el));
  await settle(10);
};
const dialog = () => screen().queryByRole("dialog", { name: /está ligando$/ });
const press = (name: string) => click(within(dialog() as HTMLElement).getByRole("button", { name }));

const call = (id: string, channelId: string): CallView => ({
  id,
  channelId,
  kind: "dm",
  state: "live",
  startedAt: new Date().toISOString(),
  startedBy: { kind: "person", id: "u-joao" },
  endedAt: null,
  endReason: null,
  participants: [
    { kind: "person", id: "u-joao", state: "in", voice: null },
    { kind: "person", id: ME, state: "ringing", voice: null },
  ],
});
const ring = (more: Partial<CallRing> = {}): CallRing => ({
  ringId: RING_ID,
  callId: "call-1",
  orgId: ORG_ID,
  orgName: "Acme",
  channelId: DM,
  kind: "dm",
  from: { kind: "person", id: "u-joao", name: "João", image: null },
  endsAt: new Date(Date.now() + 40_000).toISOString(),
  ...more,
});
/** Noor calls from a workspace of mine that isn't on screen, whose people this app hasn't read. */
const north = (more: Partial<CallRing> = {}) =>
  ring({
    orgId: NORTH,
    orgName: "Northwind",
    callId: "call-north",
    channelId: NORTH_DM,
    from: { kind: "person", id: "u-noor", name: "Noor", image: null },
    ...more,
  });

/** #eng on screen, João's call and Noor's going on. `asked` says which workspace each call's request named. */
async function open(
  options: { rings?: CallRing[]; over?: Record<string, CallRingOverReason>; reload?: boolean; path?: string } = {},
) {
  const state = seedState();
  seedDm(state, { type: "person", id: "u-joao" });
  state.me?.organizations.push({ id: NORTH, name: "Northwind", role: "member", showActivity: true });
  state.voiceCalls = fakeVoiceCalls({
    live: [call("call-1", DM), call("call-north", NORTH_DM)],
    rings: options.rings,
    ringsOver: options.over,
  });
  state.notifications = [
    {
      id: RING_ID,
      kind: "call_incoming",
      reason: "direct",
      actors: [{ type: "user", id: "u-joao" }],
      source: { callId: "call-1", channelId: DM, dmId: DM },
      latest: {},
      count: 1,
      waiting: true,
      readAt: null,
      doneAt: null,
      snoozedUntil: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    } as unknown as AppNotification,
  ];
  const api = createFakeApi(state);
  const asked: string[] = [];
  for (const name of ["token", "decline", "get"] as const) {
    const real = api.calls[name] as (orgId: string, callId: string) => Promise<never>;
    api.calls[name] = (orgId: string, callId: string) => {
      asked.push(`${name} ${orgId} ${callId}`);
      return real(orgId, callId);
    };
  }
  const r = await renderApp(options.path ?? `/org/${ORG_ID}/c/${ENG_ID}`, { api, reload: options.reload });
  const socket = () => r.sockets.sockets.filter((s) => s.url.includes("/api/ws")).at(-1) ?? r.sockets.last();
  const says = async (...events: { type: string; [key: string]: unknown }[]) => {
    await act(async () => {
      for (const event of events) socket().push({ type: "event", scope: "user", event });
    });
    await settle(6);
  };
  await act(async () => socket().open());
  await settle(6);
  return { r, state, api, asked, socket, says, voice: state.voiceCalls };
}
const said = (one: CallRing) => ({ type: "call.ring", ...one });
const older = {
  type: "call.ringing",
  callId: "call-1",
  channelId: DM,
  kind: "dm",
  from: { kind: "person", id: "u-joao" },
};
const over = (one: CallRing, reason: CallRingOverReason = "answered") => ({
  type: "call.ring_over",
  ringId: one.ringId,
  callId: one.callId,
  orgId: one.orgId,
  reason,
});

describe("one ring on this device", () => {
  test("both words of one ring make one ring, started once, and its end stops it", async () => {
    const { says } = await open();
    await says(said(ring()));
    await says(older, said(ring()));
    expect(screen().getAllByRole("dialog")).toHaveLength(1);
    expect(rang()).toBe(1);
    await says(over(ring()), { type: "call.ring_ended", callId: "call-1", channelId: DM, reason: "answered" });
    expect(dialog()).toBeNull();
    await says(said(ring()), older);
    expect(dialog()).toBeNull();
    expect(rang()).toBe(1);
  });

  test("it stops at its end though nothing says so", async () => {
    const { says } = await open();
    await says(said(ring({ endsAt: new Date(Date.now() + 300).toISOString() })));
    expect(dialog()).not.toBeNull();
    await wait(350);
    expect(dialog()).toBeNull();
  });

  test("one that comes past its end asks the server: over, it never rings; still on (this clock is off), it does", async () => {
    const past = ring({ endsAt: new Date(Date.now() - 1000).toISOString() });
    const { says, voice } = await open();
    await says(said(past), older);
    expect(dialog()).toBeNull();
    expect(rang()).toBe(0);
    voice.rings = [past];
    await says(said(past));
    expect(dialog()).not.toBeNull();
  });
});

test("a server from before names no ring: Esc declines nothing there either, and its end stops it", async () => {
  const { asked, says } = await open();
  await says(older);
  await act(async () => fireEvent.keyDown(dialog() as HTMLElement, { key: "Escape" }));
  await settle(6);
  expect(dialog()).toBeNull();
  expect(asked).toEqual([]);
  await says(older);
  expect(dialog()).not.toBeNull();
  await says({ type: "call.ring_ended", callId: "call-1", channelId: DM, reason: "ended" });
  expect(dialog()).toBeNull();
});

describe("found again", () => {
  test("a page loaded while a call rings shows it", async () => {
    await open({ rings: [ring()] });
    expect(dialog()?.textContent).toContain("João");
    expect(rang()).toBe(1);
  });

  test("Esc silences it here alone: nothing is declined, and neither a reconnect nor a reload rings again", async () => {
    const { asked, says, socket } = await open({ rings: [ring()] });
    await act(async () => fireEvent.keyDown(dialog() as HTMLElement, { key: "Escape" }));
    await settle(6);
    expect(dialog()).toBeNull();
    const random = spyOn(Math, "random").mockReturnValue(0);
    await act(async () => socket().push({ type: "resync" }));
    await wait(20);
    random.mockRestore();
    await says(said(ring()), older);
    expect(dialog()).toBeNull();
    cleanup();
    await open({ rings: [ring()], reload: true });
    expect(dialog()).toBeNull();
    expect(rang()).toBe(1);
    expect(asked).toEqual([]);
  });

  test("a press outside silences it too; the call's next ring rings", async () => {
    const { asked, says } = await open({ rings: [ring()] });
    await act(async () => {
      fireEvent.pointerDown(document.querySelector(".ac-dialog__overlay") ?? document.body);
      fireEvent.click(document.querySelector(".ac-dialog__overlay") ?? document.body);
    });
    await settle(6);
    expect(dialog()).toBeNull();
    expect(asked).toEqual([]);
    await says(said(ring({ ringId: NORTH })));
    expect(dialog()).not.toBeNull();
  });

  test("a reconnect finds a call that rang meanwhile, and ends the ring that was answered meanwhile", async () => {
    const { socket, voice } = await open({ rings: [ring()], over: { [RING_ID]: "answered" } });
    expect(dialog()?.textContent).toContain("João");
    voice.rings = [north({ ringId: NORTH })];
    const random = spyOn(Math, "random").mockReturnValue(0);
    await act(async () => socket().push({ type: "resync" }));
    await wait(20);
    await settle(6);
    random.mockRestore();
    expect(dialog()?.textContent).toContain("Noor");
    await press("Recusar");
    expect(dialog()).toBeNull();
  });
});

describe("a call in another workspace of mine", () => {
  test("it says who calls and from which workspace, and Decline tells that workspace", async () => {
    const { asked, says } = await open();
    await says(said(north()));
    expect(screen().getByRole("dialog", { name: "Noor está ligando" }).textContent).toContain("Northwind");
    await press("Recusar");
    expect(asked).toEqual([`decline ${NORTH} call-north`]);
  });

  test("Answer goes there and joins that call by its id", async () => {
    const { r, state, asked, says } = await open();
    await says(said(north()));
    await press("Atender");
    expect(r.router.state.location.pathname).toBe(`/org/${NORTH}/call/${NORTH_DM}`);
    expect(asked.slice(0, 2)).toEqual([`token ${NORTH} call-north`, `get ${NORTH} call-north`]);
    expect(state.calls.some((c) => c.method === "calls.start")).toBe(false);
    expect(screen().queryAllByRole("button", { name: "Sair" }).length).toBeGreaterThan(0);
    expect(dialog()).toBeNull();
  });

  test("a guest's ring names no conversation: Answer learns it from the call", async () => {
    const { r, asked, says } = await open();
    await says(said(north({ channelId: undefined })));
    await press("Atender");
    expect(asked[0]).toBe(`get ${NORTH} call-north`);
    expect(r.router.state.location.pathname).toBe(`/org/${NORTH}/call/${NORTH_DM}`);
  });

  test("answered as the caller hung up: it says the call ended, and starts none", async () => {
    for (const channelId of [NORTH_DM, undefined]) {
      const { state, voice, says } = await open();
      await says(said(north({ channelId })));
      voice.live = [];
      await press("Atender");
      expect(document.body.textContent).toContain("A chamada terminou.");
      expect(state.calls.some((c) => c.method === "calls.start")).toBe(false);
      cleanup();
      localStorage.clear();
    }
  });
});

describe("the browser's tabs", () => {
  test("the tab's title says who calls while it rings, over the page's own and what it becomes", async () => {
    const { r, says } = await open();
    const before = document.title;
    await says(said(north()));
    expect(document.title).toEndWith("Noor está ligando");
    await act(() => r.router.navigate({ href: `/org/${ORG_ID}/c/${GENERAL_ID}` }));
    await settle(8);
    expect(document.title).toEndWith("Noor está ligando");
    await says(over(north()));
    expect(document.title).not.toContain("Noor");
    expect(document.title).not.toBe(before);
    expect(document.title).toContain("Acme");
  });

  test("a ring put away in one tab stops in the others", async () => {
    const { says } = await open();
    await says(said(ring()));
    expect(dialog()).not.toBeNull();
    const entry = [{ ringId: RING_ID, callId: "call-1", until: Date.now() + 30_000 }];
    storage.set(STORAGE_KEYS.ringsOver, JSON.stringify(entry));
    await act(async () => window.dispatchEvent(new StorageEvent("storage", { key: STORAGE_KEYS.ringsOver })));
    await settle(4);
    expect(dialog()).toBeNull();
  });

  test("one tab sounds: another holding the ring keeps this one quiet, until it closes", async () => {
    // As the browser grants a lock: to one at a time, the next as the one before lets go.
    let closes = () => {};
    let holder: Promise<unknown> = new Promise<void>((done) => {
      closes = done;
    });
    const request = async (_name: string, _options: unknown, held: () => unknown) => {
      await holder;
      holder = Promise.resolve(held());
      return holder;
    };
    Object.defineProperty(navigator, "locks", { value: { request }, configurable: true });
    try {
      const { says } = await open();
      await says(said(ring()));
      await wait(20);
      expect(dialog()).not.toBeNull();
      expect(rang()).toBe(0);
      closes();
      await wait(20);
      expect(rang()).toBe(1);
      await says(over(ring()));
      await wait(RING_EVERY_MS + 50);
      expect(rang()).toBe(1);
    } finally {
      Reflect.deleteProperty(navigator, "locks");
    }
  });
});

test("a tab nobody clicked in, which may be refused sound, asks to sound after a hidden tab's slow timer could", async () => {
  let asks = 0;
  const request = async (_name: string, _options: unknown, held: () => unknown) => {
    asks++;
    return held();
  };
  Object.defineProperty(navigator, "locks", { value: { request }, configurable: true });
  Object.defineProperty(navigator, "userActivation", { value: { hasBeenActive: false }, configurable: true });
  try {
    const { says } = await open();
    await says(said(ring()));
    await wait(1200);
    expect(asks).toBe(0);
    await wait(500);
    expect(asks).toBe(1);
    expect(rang()).toBe(1);
  } finally {
    Reflect.deleteProperty(navigator, "locks");
    Reflect.deleteProperty(navigator, "userActivation");
  }
});

describe("it ends while the server is asked about it", () => {
  /** Holds the read's answer, which still lists the ring, until the returned call. */
  const slowRead = (api: Awaited<ReturnType<typeof open>>["api"], one: CallRing) => {
    let answer = () => {};
    api.calls.ringing = () =>
      new Promise((done) => {
        answer = () => done({ rings: [one], over: null });
      });
    return async () => {
      await act(async () => answer());
      await settle(8);
    };
  };
  const clickOn = (one: CallRing) =>
    act(async () => {
      const data = { orgId: one.orgId, notificationId: one.ringId, kind: "call_incoming", callId: one.callId };
      dispatchPushOpen({ path: pushOpenPath(one.orgId, one.ringId), data }, () => {});
    });

  test("a click on a ring silenced here: the late answer doesn't bring it back, and it says why it is over", async () => {
    const { api, says } = await open({ rings: [ring()] });
    await act(async () => fireEvent.keyDown(dialog() as HTMLElement, { key: "Escape" }));
    await settle(6);
    const answers = slowRead(api, ring());
    await clickOn(ring());
    await says(over(ring(), "ended"));
    await answers();
    expect(dialog()).toBeNull();
    expect(document.body.textContent).toContain("A chamada terminou.");
  });

  test("silenced in another tab meanwhile: the late answer brings it back in neither", async () => {
    const { api } = await open({ rings: [ring()] });
    const answers = slowRead(api, ring());
    await clickOn(ring());
    const entry = [{ ringId: RING_ID, callId: "call-1", until: Date.now() + 30_000 }];
    storage.set(STORAGE_KEYS.ringsOver, JSON.stringify(entry));
    await act(async () => window.dispatchEvent(new StorageEvent("storage", { key: STORAGE_KEYS.ringsOver })));
    await answers();
    expect(dialog()).toBeNull();
    expect(storage.get(STORAGE_KEYS.ringsOver)).toContain(RING_ID);
    // The browser may tell this tab after the answer.
    cleanup();
    localStorage.clear();
    const late = await open({ rings: [ring()] });
    const answersLate = slowRead(late.api, ring());
    await clickOn(ring());
    storage.set(STORAGE_KEYS.ringsOver, JSON.stringify(entry));
    await answersLate();
    expect(dialog()).toBeNull();
    expect(storage.get(STORAGE_KEYS.ringsOver)).toContain(RING_ID);
  });

  test("over by the server's word, though its end never came: the dialog goes too", async () => {
    const { api } = await open({ rings: [ring()] });
    expect(dialog()).not.toBeNull();
    api.calls.ringing = async () => ({ rings: [], over: "ended" });
    await clickOn(ring());
    await settle(8);
    expect(dialog()).toBeNull();
  });

  test("a ring heard past its end by this clock", async () => {
    const past = ring({ endsAt: new Date(Date.now() - 1000).toISOString() });
    const { api, says } = await open();
    const answers = slowRead(api, past);
    await says(said(past));
    await says(over(past));
    await answers();
    expect(dialog()).toBeNull();
    expect(rang()).toBe(0);
  });

  test("declined here meanwhile, it stays so", async () => {
    const { api, asked } = await open({ rings: [ring()] });
    const answers = slowRead(api, ring());
    await clickOn(ring());
    await press("Recusar");
    await answers();
    expect(dialog()).toBeNull();
    expect(asked).toEqual([`decline ${ORG_ID} call-1`]);
  });
});

describe("a click on the ring's notification, in the browser", () => {
  const clicked = async (one: CallRing) => {
    const data = { orgId: one.orgId, notificationId: one.ringId, kind: "call_incoming", callId: one.callId };
    const went: string[] = [];
    await act(async () => dispatchPushOpen({ path: pushOpenPath(one.orgId, one.ringId), data }, (p) => went.push(p)));
    await settle(8);
    expect(went).toEqual([]);
  };

  test("the ring shows over the page, silenced here before or not, from any workspace", async () => {
    const { r } = await open({ rings: [north()] });
    await act(async () => fireEvent.keyDown(dialog() as HTMLElement, { key: "Escape" }));
    await settle(6);
    expect(dialog()).toBeNull();
    await clicked(north());
    expect(dialog()?.textContent).toContain("Noor");
    expect(r.router.state.location.pathname).toBe(`/org/${ORG_ID}/c/${ENG_ID}`);
  });

  test("over by then: it says how it stands and moves nothing", async () => {
    const words: [CallRingOverReason, string][] = [
      ["missed", "Esta chamada parou de tocar."],
      ["declined", "Esta chamada parou de tocar."],
      ["ended", "A chamada terminou."],
      ["answered", "Você entrou nesta chamada em outro dispositivo."],
    ];
    for (const [reason, text] of words) {
      const { r } = await open({ over: { [RING_ID]: reason } });
      await clicked(ring());
      expect(dialog()).toBeNull();
      expect(document.body.textContent).toContain(text);
      expect(r.router.state.location.pathname).toBe(`/org/${ORG_ID}/c/${ENG_ID}`);
      cleanup();
    }
  });

  test("with no tab open, the page it opens shows the ring, or says it is over", async () => {
    const path = pushOpenPath(ORG_ID, RING_ID);
    const on = await open({ rings: [ring()], path });
    expect(screen().getAllByRole("dialog", { name: "João está ligando" })).toHaveLength(1);
    expect(on.r.router.state.location.pathname).toBe(`/org/${ORG_ID}/dm/person/u-joao`);
    cleanup();
    await open({ over: { [RING_ID]: "missed" }, path });
    expect(dialog()).toBeNull();
    expect(document.body.textContent).toContain("Esta chamada parou de tocar.");
  });

  test("a server from before rings: the click goes where the notification opens, as it did", async () => {
    const { api, r } = await open();
    api.calls.ringing = async () => {
      throw new ApiError(404, "not_found", "No such route");
    };
    await clicked(north());
    expect(r.router.state.location.pathname).toStartWith(`/org/${NORTH}/`);
  });
});
