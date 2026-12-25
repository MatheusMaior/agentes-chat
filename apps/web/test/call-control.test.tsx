import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { BrowserHandoff, DesktopStatus, SocketFactory } from "@agenteschat/client";
import { ApiError } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import {
  ADA_ID,
  createFakeApi,
  ENG_ID,
  fakeBrowserOf,
  GENERAL_ID,
  LODI_ID,
  NOW,
  ORG_ID,
  seedState,
  withRightHand,
} from "./fake-api";
import { fakeSockets } from "./fake-socket";
import { fakeVoiceCalls } from "./fakes/calls";
import { renderApp, screen, settle } from "./render";

/** An event source of the page's own making: happy-dom's events are not the ones Bun's `EventTarget` takes. */
class Emitter {
  private listeners: [string, (e: object) => void][] = [];
  addEventListener(type: string, fn: (e: object) => void) {
    this.listeners.push([type, fn]);
  }
  emit(type: string, e: object = {}) {
    for (const [on, fn] of this.listeners) if (on === type) fn(e);
  }
}

/** noVNC as a tile drives it: a canvas of its own, dropped with its socket. */
class FakeRfb extends Emitter {
  static all: FakeRfb[] = [];
  viewOnly = false;
  keys: string[] = [];
  readonly canvas = document.createElement("canvas");
  constructor(
    el: HTMLElement,
    readonly ws: { onclose: (() => void) | null; close(): void },
  ) {
    super();
    ws.onclose = () => this.canvas.remove();
    this.canvas.width = 1280;
    this.canvas.height = 900;
    this.canvas.getBoundingClientRect = () => ({ left: 100, top: 50, width: 640, height: 450 }) as DOMRect;
    // As noVNC does, a key it takes goes no further.
    this.canvas.addEventListener("keydown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.keys.push((e as KeyboardEvent).key);
    });
    el.appendChild(this.canvas);
    FakeRfb.all.push(this);
  }
  disconnect() {
    this.canvas.remove();
    this.ws.close();
  }
  sendKey() {}
}
mock.module("@novnc/novnc", () => ({ default: FakeRfb }));

/** A person's socket to the screen: what the page sent on it, and the server's close. */
class ScreenSocket extends Emitter {
  readyState = 1;
  sent: unknown[] = [];
  constructor(readonly url: string) {
    super();
  }
  send(data: unknown) {
    this.sent.push(data);
  }
  close() {
    this.readyState = 3;
  }
  drop(code: number, reason = "") {
    this.readyState = 3;
    this.emit("close", { code, reason });
  }
}

const ME = "u-walter";
const JOAO = "u-joao";
const LIVE: Partial<DesktopStatus> = { available: true, reason: null, running: true, canControl: true };
const SHARED = "Você está no controle. Todos na chamada veem esta tela.";

const held = (by: string, callId?: string): BrowserHandoff => ({
  id: "h-1",
  agentId: ADA_ID,
  runId: null,
  machineId: "machine-1",
  screen: "desktop",
  kind: "takeover",
  instructions: "",
  status: "active",
  requestedForUserId: null,
  controllerUserId: by,
  note: null,
  expiresAt: null,
  createdAt: NOW.toISOString(),
  resolvedAt: null,
  ...(callId ? { callId } : {}),
});

/** In #eng's call, Ada's computer on her tile. `by`: who already controls it from the call; `older`: a server that says nobody can. */
async function inCall({
  desktop = LIVE,
  by = null,
  older = false,
  handoff,
  agent = ADA_ID,
  sharing = true,
  refused = false,
}: {
  desktop?: Partial<DesktopStatus>;
  by?: string | null;
  older?: boolean;
  handoff?: BrowserHandoff;
  agent?: string;
  sharing?: boolean;
  /** The server refuses this person the agent's screen. */
  refused?: boolean;
} = {}) {
  const state = withRightHand(seedState());
  const eng = state.channels.find((c) => c.id === ENG_ID);
  if (eng) eng.voice = true;
  const ada = { kind: "agent" as const, id: agent, state: "in" as const, voice: "on" as const };
  state.voiceCalls = fakeVoiceCalls({
    room: { screens: sharing ? [`a:${agent}`] : [] },
    live: [
      {
        id: "call-eng",
        channelId: ENG_ID,
        kind: "channel",
        state: "live",
        startedAt: NOW.toISOString(),
        endedAt: null,
        endReason: null,
        participants: [
          { ...ada, ...(older ? {} : { controlledBy: by }) },
          { kind: "person", id: JOAO, state: "in", voice: null },
        ],
      },
    ],
  });
  const api = createFakeApi(state);
  const fake = fakeBrowserOf.get(api);
  if (!fake) throw new Error("no fake browser");
  fake.desktops.set(agent, desktop);
  if (refused) fake.forbidden.add(agent);
  if (handoff) fake.handoffs.set(handoff.id, handoff);
  const screens: ScreenSocket[] = [];
  const realtime = fakeSockets();
  const createSocket: SocketFactory = (url) => {
    if (!url.includes("/api/desktop")) return realtime.factory(url);
    const s = new ScreenSocket(url);
    screens.push(s);
    return s as unknown as ReturnType<SocketFactory>;
  };
  const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api, createSocket });
  await settle(6);
  await click(screen().getByRole("button", { name: "Entrar" }));
  await connected();
  const socket = realtime.sockets.find((s) => s.url.includes("/api/ws")) ?? realtime.last();
  await act(async () => socket.open());
  /** The call's row as the server sends it once it changed for the agent. */
  const changed = async (patch: { controlledBy?: string | null; screenOn?: boolean }) => {
    const call = state.voiceCalls?.live[0];
    if (!call) throw new Error("no call");
    const next = {
      ...call,
      participants: call.participants.map((p) => (p.kind === "agent" ? { ...p, ...patch } : p)),
    };
    state.voiceCalls?.live.splice(0, 1, next);
    await act(async () =>
      socket.push({
        type: "event",
        channelId: ENG_ID,
        event: { type: "call.updated", channelId: ENG_ID, call: next },
      }),
    );
    await settle(6);
  };
  const controlledBy = (id: string | null) => changed({ controlledBy: id });
  const shares = (screenOn: boolean) => changed({ screenOn });
  const points = async (at: object) => {
    await act(async () =>
      socket.push({
        type: "event",
        scope: "user",
        event: { type: "call.desktop.pointer", callId: "call-eng", agentId: agent, userId: JOAO, ...at },
      }),
    );
  };
  /** Where the agent's own pointer went on its screen. */
  const agentPoints = async (pointer: object) => {
    await act(async () =>
      socket.push({ type: "event", scope: "user", event: { type: "agent.desktop.pointer", agentId: agent, pointer } }),
    );
  };
  return { ...r, api, state, fake, screens, controlledBy, shares, points, agentPoints };
}

const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(8);
};
const rfb = () => FakeRfb.all.at(-1) as FakeRfb;
const connected = async () => {
  await settle(6);
  await act(async () => void FakeRfb.all.at(-1)?.emit("connect"));
  await settle(4);
};
const tile = (within = "main.call-page", agent = ADA_ID) => {
  const el = document.querySelector<HTMLElement>(`${within} [data-call-identity="a:${agent}"]`);
  if (!el) throw new Error("no tile");
  return el;
};
const calls = (t: { state: ReturnType<typeof seedState> }, method: string) =>
  t.state.calls.filter((c) => c.method === method).map((c) => c.args);
const button = (name: string) => within(tile()).queryByRole("button", { name });
const offers = (name: string) => button(name) !== null;

/** Ada's computer in my control, taken on her tile. */
async function taken() {
  const t = await inCall();
  await click(button("Assumir o controle") as HTMLElement);
  await t.controlledBy(ME);
  await connected();
  return t;
}

beforeEach(() => {
  FakeRfb.all = [];
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

describe("control of an agent's computer in a call", () => {
  test("one click takes it from this call; the keys, Esc too, are the computer's; Hand back in its place", async () => {
    const t = await inCall();
    expect(t.screens.at(-1)?.url).toContain("preview=1&mode=watch");
    await click(button("Assumir o controle") as HTMLElement);
    expect(calls(t, "browser.takeover")).toEqual([[ORG_ID, ADA_ID, "desktop", "call-eng"]]);
    await t.controlledBy(ME);
    // While the screen opens again to be driven, then to be watched, the tile never goes back to the face.
    expect(tile().hasAttribute("data-sharing")).toBe(true);
    await connected();
    expect(t.screens.at(-1)?.url).toContain("mode=control");
    expect(rfb().viewOnly).toBe(false);
    expect(tile().textContent).toContain(SHARED);
    expect(tile().hasAttribute("data-main")).toBe(true);
    // Nothing of the tile's own is over the picture: no pin under a click, no ⋯ in the computer's corner.
    expect(tile().querySelector(".ac-call-tile__pick")).toBeNull();
    expect(offers("Ações de Ada")).toBe(false);
    const field = within(tile()).getByRole("textbox", { name: "Digitar no computador da Ada" });
    expect(document.activeElement).toBe(field);
    await act(async () => void fireEvent.keyDown(field, { key: "Escape", code: "Escape" }));
    expect(rfb().keys).toEqual(["Escape"]);
    expect(offers("Devolver")).toBe(true);
    await click(button("Devolver") as HTMLElement);
    await t.controlledBy(null);
    expect(tile().hasAttribute("data-sharing")).toBe(true);
    await connected();
    expect(calls(t, "browser.done")).toHaveLength(1);
    expect(t.screens.at(-1)?.url).toContain("preview=1&mode=watch");
    expect(tile().textContent).not.toContain(SHARED);
    expect(offers("Assumir o controle")).toBe(true);
  });

  test("zoomed in, taking control shows it whole and gives every press and wheel to the computer; watched, it zooms", async () => {
    const t = await inCall();
    await connected();
    const zoomed = () => tile().querySelector<HTMLElement>(".call-zoom__view")?.style.transform;
    const zoom = async () => {
      const picture = within(tile()).getByRole("group", { name: "Ada, Compartilhando a tela" });
      await act(async () => void fireEvent.doubleClick(picture));
      await settle(2);
    };
    await zoom();
    expect(zoomed()).toContain("scale(2)");
    const streams = t.screens.length;
    await zoom();
    await zoom();
    // The picture moves in its box, never opened again for it.
    expect(t.screens).toHaveLength(streams);
    await click(button("Assumir o controle") as HTMLElement);
    await t.controlledBy(ME);
    await connected();
    expect(zoomed()).toBe("");
    expect(tile().querySelector(".call-zoom__stage, .call-zoom__bar")).toBeNull();
    // In someone else's hands it is watched, so it zooms.
    await click(button("Devolver") as HTMLElement);
    await t.controlledBy(null);
    await t.controlledBy(JOAO);
    await connected();
    await zoom();
    expect(zoomed()).toContain("scale(2)");
  });

  test("handed back with the agent's pointer over it, the screen keeps its shape: the face on its tag is no screen", async () => {
    const t = await inCall();
    await t.agentPoints({ x: 640, y: 450, width: 1280, height: 900, act: "click" });
    await click(button("Assumir o controle") as HTMLElement);
    await t.controlledBy(ME);
    await connected();
    // The call's row comes before the answer to Hand back: the pointer is up before the new canvas.
    await t.controlledBy(null);
    await click(button("Devolver") as HTMLElement);
    await connected();
    const canvases = [...tile().querySelectorAll(".dsk-screen canvas")];
    expect(canvases[0]?.closest(".brw-cur-layer")).toBeTruthy();
    expect(canvases[1]).toBe(rfb().canvas);
    expect(tile().style.getPropertyValue("--screen-shape")).toBe(String(1280 / 900));
  });

  test("Esc goes to the computer and leaves the agent's page open beside the call", async () => {
    const t = await inCall();
    await act(async () => void fireEvent.contextMenu(tile(), { clientX: 40, clientY: 60 }));
    await settle(4);
    await click(screen().getByRole("menuitem", { name: "Ver perfil" }));
    await settle(8);
    const beside = () => document.querySelector(".call-page__profile");
    expect(beside()).not.toBeNull();
    await click(button("Assumir o controle") as HTMLElement);
    await t.controlledBy(ME);
    await connected();
    const field = within(tile()).getByRole("textbox", { name: "Digitar no computador da Ada" });
    await act(async () => void field.focus());
    await act(async () => void fireEvent.keyDown(field, { key: "Escape", code: "Escape" }));
    await settle(4);
    expect(rfb().keys).toEqual(["Escape"]);
    expect(beside()).not.toBeNull();
  });

  test("in full screen the keyboard is held for the computer while in control, and only then", async () => {
    const locks: string[] = [];
    const keyboard = { lock: async () => void locks.push("lock"), unlock: () => void locks.push("unlock") };
    Object.defineProperty(navigator, "keyboard", { configurable: true, value: keyboard });
    Object.defineProperty(document, "fullscreenElement", {
      configurable: true,
      get: () => document.querySelector("main.call-page"),
    });
    try {
      const t = await inCall();
      await act(async () => void document.dispatchEvent(new Event("fullscreenchange")));
      expect(locks).toEqual([]);
      await click(button("Assumir o controle") as HTMLElement);
      await t.controlledBy(ME);
      expect(locks).toEqual(["lock"]);
      await click(button("Devolver") as HTMLElement);
      await t.controlledBy(null);
      expect(locks).toEqual(["lock", "unlock"]);
    } finally {
      cleanup();
      Reflect.deleteProperty(navigator, "keyboard");
      Reflect.deleteProperty(document, "fullscreenElement");
    }
  });

  test("the tile's menu takes it too", async () => {
    const t = await inCall();
    await act(async () => void fireEvent.contextMenu(tile(), { clientX: 40, clientY: 60 }));
    await settle(4);
    await click(screen().getByRole("menuitem", { name: "Assumir o controle" }));
    expect(calls(t, "browser.takeover")).toHaveLength(1);
  });

  test("where I point goes to the others as shares of the screen: a click at once, moves spaced, the last one kept", async () => {
    const t = await taken();
    const at = (type: "pointerMove" | "pointerDown", x: number, y: number) =>
      act(async () => void fireEvent[type](rfb().canvas, { clientX: x, clientY: y, pointerType: "mouse" }));
    await at("pointerDown", 420, 275);
    await at("pointerMove", 100, 50);
    await at("pointerMove", 740, 500);
    await act(async () => new Promise((r) => setTimeout(r, 120)));
    expect(t.screens.at(-1)?.sent.map((f) => JSON.parse(f as string))).toEqual([
      { type: "pointer", x: 0.5, y: 0.5, act: "click" },
      { type: "pointer", x: 1, y: 1, act: "move" },
    ]);
  });

  test("control not shared from a call sends no pointer, which an older server closes the screen on, and says so", async () => {
    const t = await inCall({ handoff: held(ME) });
    await connected();
    expect(tile().textContent).toContain("Só você vê esta tela.");
    expect(offers("Devolver")).toBe(true);
    await act(async () => void fireEvent.pointerDown(rfb().canvas, { clientX: 420, clientY: 275 }));
    expect(t.screens.at(-1)?.url).toContain("mode=control");
    expect(t.screens.at(-1)?.sent).toEqual([]);
  });

  test("a drop keeps the control and the picture, says Reconnecting and comes back", async () => {
    const t = await taken();
    const opened = t.screens.length;
    await act(async () => t.screens.at(-1)?.drop(1006));
    await settle(2);
    expect(within(tile()).getByText("Reconectando")).toBeTruthy();
    expect(tile().querySelector(".dsk-still")).not.toBeNull();
    // The tile keeps the screen's shape: never the one of the cover's own small picture.
    expect(Number(tile().style.getPropertyValue("--screen-shape"))).toBeCloseTo(1280 / 900);
    expect(offers("Devolver")).toBe(true);
    await act(async () => new Promise((r) => setTimeout(r, 1500)));
    expect(t.screens.length).toBeGreaterThan(opened);
    await connected();
    expect(within(tile()).queryByText("Reconectando")).toBeNull();
    expect(rfb().viewOnly).toBe(false);
  });

  test("someone else in control: their name on the mark, their arrow where they point, a ring at each click", async () => {
    const t = await inCall({
      by: JOAO,
      desktop: { ...LIVE, controlShared: true },
      handoff: held(JOAO, "call-eng"),
    });
    expect(tile().querySelector(".ac-call-tile__control")?.textContent).toBe("João no controle");
    // Their face beside it, all that is left of the mark on a small tile.
    expect(tile().querySelector("[data-control] > .ac-avatar")).not.toBeNull();
    expect(offers("Devolver")).toBe(false);
    expect(rfb().viewOnly).toBe(true);
    expect(tile().querySelector(".lf-cur")).toBeNull();
    await t.points({ x: 0.25, y: 0.5, act: "move" });
    expect(tile().querySelector(".lf-cur__tag")?.textContent).toMatch(/^João/);
    expect(tile().querySelector(".brw-cur-ring")).toBeNull();
    await t.points({ x: 0.75, y: 0.5, act: "click" });
    expect((tile().querySelector(".brw-cur-ring") as HTMLElement).style.left).toBe("75%");
    t.fake.handoffs.clear();
    await t.controlledBy(null);
    expect(tile().querySelector(".lf-cur")).toBeNull();
    expect(offers("Assumir o controle")).toBe(true);
  });

  test("in someone else's hands from this call, whoever may control it takes it over; whoever may not only sees who has it", async () => {
    const held_ = { by: JOAO, handoff: held(JOAO, "call-eng") };
    const t = await inCall({ ...held_, desktop: { ...LIVE, controlShared: true } });
    await click(button("Assumir o controle") as HTMLElement);
    expect(calls(t, "browser.takeover")).toEqual([[ORG_ID, ADA_ID, "desktop", "call-eng", `from ${JOAO}`]]);
    await t.controlledBy(ME);
    await connected();
    expect(rfb().viewOnly).toBe(false);
    expect(offers("Devolver")).toBe(true);
    for (const desktop of [{ ...LIVE, controlShared: true, canControl: false }, LIVE]) {
      cleanup();
      FakeRfb.all = [];
      await inCall({ ...held_, desktop });
      expect(tile().querySelector(".ac-call-tile__control")?.textContent).toBe("João no controle");
      expect(offers("Assumir o controle")).toBe(false);
    }
  });

  test("taken over from me, I read who has it now; handed back by me, I read nothing", async () => {
    const said = () => document.body.textContent?.includes("João agora controla o computador de Ada");
    const t = await taken();
    await t.controlledBy(null);
    await t.controlledBy(JOAO);
    expect(said()).toBe(false);
    await t.controlledBy(ME);
    await t.controlledBy(JOAO);
    expect(said()).toBe(true);
  });

  test("anyone in the call takes an agent's screen off it from the tile's menu, whatever its computer does; no such entry with none shown", async () => {
    const menu = async () => {
      await act(async () => void fireEvent.contextMenu(tile(), { clientX: 40, clientY: 60 }));
      await settle(4);
      return screen().queryByRole("menuitem", { name: "Parar de compartilhar a tela de Ada" });
    };
    // No picture has come from it, and this person may not control it.
    const t = await inCall({ desktop: { ...LIVE, canControl: false, available: false, reason: "offline" } });
    await click((await menu()) as HTMLElement);
    expect(calls(t, "calls.stopAgentScreen")).toEqual([["call-eng", ADA_ID]]);
    cleanup();
    FakeRfb.all = [];
    await inCall({ sharing: false });
    expect(await menu()).toBeNull();
    expect(screen().queryByRole("menuitem", { name: "Desligar a câmera de Ada" })).not.toBeNull();
  });

  test("no button for who may not control it, nor on a server whose calls share no control", async () => {
    await inCall({ desktop: { ...LIVE, canControl: false } });
    expect(offers("Assumir o controle")).toBe(false);
    cleanup();
    FakeRfb.all = [];
    await inCall({ older: true });
    expect(tile().hasAttribute("data-sharing")).toBe(true);
    expect(offers("Assumir o controle")).toBe(false);
  });

  test("a screen I see only through the call: asked again as the call says it is shared, watched with nothing to take, and the agent's face back at its end", async () => {
    const THROUGH: Partial<DesktopStatus> = {
      ...LIVE,
      canControl: false,
      controlRefusal: "not_allowed",
      viaCall: true,
    };
    const t = await inCall({ refused: true });
    // The app asked a moment before the share was written: the face, and no error.
    expect(t.screens).toHaveLength(0);
    expect(tile().hasAttribute("data-sharing")).toBe(false);
    t.fake.forbidden.delete(ADA_ID);
    t.fake.desktops.set(ADA_ID, THROUGH);
    await t.shares(true);
    await connected();
    expect(t.screens.at(-1)?.url).toContain("preview=1&mode=watch");
    expect(tile().hasAttribute("data-sharing")).toBe(true);
    expect(tile().hasAttribute("data-main")).toBe(true);
    expect(offers("Assumir o controle")).toBe(false);
    await act(async () => void fireEvent.contextMenu(tile(), { clientX: 40, clientY: 60 }));
    await settle(4);
    expect(screen().queryByRole("menuitem", { name: "Assumir o controle" })).toBeNull();
    await act(async () => void fireEvent.keyDown(document.body, { key: "Escape" }));
    // The server closes it as the grant ends (here for the agent's confidential work): the face, with no error.
    t.fake.desktops.set(ADA_ID, { ...THROUGH, available: false, reason: "busy_elsewhere", running: false });
    await act(async () => t.screens.at(-1)?.drop(4403, "not_shown"));
    await settle(8);
    expect(tile().hasAttribute("data-sharing")).toBe(false);
    expect(document.querySelector("[role=alert]")).toBeNull();
  });

  test("a screen as many watch as it takes: the agent's face, no error, and the tile tries again until there is a place", async () => {
    const t = await inCall({ desktop: { ...LIVE, canControl: false, controlRefusal: "not_allowed", viaCall: true } });
    expect(tile().hasAttribute("data-sharing")).toBe(true);
    for (const reason of ["preview_yield", "too_many_streams"]) {
      const opened = t.screens.length;
      await act(async () => t.screens.at(-1)?.drop(4429, reason));
      await settle(4);
      expect(tile().hasAttribute("data-sharing")).toBe(false);
      expect(tile().textContent).not.toContain("Abrindo a tela");
      expect(document.querySelector("[role=alert]")).toBeNull();
      await act(async () => new Promise((r) => setTimeout(r, 2300)));
      expect(t.screens.length).toBe(opened + 1);
    }
    await connected();
    expect(tile().hasAttribute("data-sharing")).toBe(true);
  }, 15_000);

  test("a refusal says why, and the tile goes on watching", async () => {
    const t = await inCall();
    t.api.browser.takeover = async () => {
      throw new ApiError(409, "conflict", "Someone else is in control");
    };
    await click(button("Assumir o controle") as HTMLElement);
    expect(document.body.textContent).toContain("Outra pessoa está no controle agora");
    expect(rfb().viewOnly).toBe(true);
    expect(offers("Assumir o controle")).toBe(true);
  });

  test("the small window only watches: whoever is in control is named there, me too, and nothing takes or drives", async () => {
    const t = await taken();
    const away = document.querySelector<HTMLElement>(`nav a[href$="/c/${GENERAL_ID}"]`);
    await click(away as HTMLElement);
    await connected();
    const mini = () => tile(".call-mini");
    expect(mini().querySelector(".ac-call-tile__control")?.textContent).toBe("Você está no controle");
    expect(t.screens.at(-1)?.url).toContain("mode=watch");
    expect(rfb().viewOnly).toBe(true);
    expect(within(mini()).queryAllByRole("button")).toHaveLength(0);
    // What the server says of my own pointer draws no second arrow for me.
    await t.points({ userId: ME, x: 0.5, y: 0.5, act: "move" });
    expect(mini().querySelector(".lf-cur")).toBeNull();
  });

  test("the right hand's screen in a channel's call is its shared place's: shown, taken and pointed at there", async () => {
    const t = await inCall({ agent: LODI_ID, desktop: LIVE });
    expect(t.screens.at(-1)?.url).toContain("seat=shared");
    await click(
      within(tile("main.call-page", LODI_ID)).getByRole("button", { name: "Assumir o controle" }) as HTMLElement,
    );
    expect(calls(t, "browser.takeover")).toEqual([[ORG_ID, LODI_ID, "desktop", "shared", "call-eng"]]);
  });
});
