import { afterEach, describe, expect, mock, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { ApiError, type CallAgentAi, type CallRecapCard, type Message, type SocketFactory } from "@agenteschat/client";
import { formatTime } from "@agenteschat/client/lib/format";
import { type SoundName, setSoundPlayer } from "@agenteschat/client/lib/sounds";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { popOutKind } from "../src/calls/pop-out";
import { openMenu } from "./catalog";
import {
  ADA_ID,
  ATLAS_ID,
  createFakeApi,
  ENG_ID,
  fakeBrowserOf,
  GENERAL_ID,
  LODI_ID,
  NOW,
  ORG_ID,
  seedDm,
  seedState,
  withRightHand,
} from "./fake-api";
import { fakeSockets } from "./fake-socket";
import { type FakeRoom, fakeMediaRooms, fakeVoiceCalls, fakeVolumes } from "./fakes/calls";
import { pick } from "./new-agent-flow";
import { renderApp, screen, settle } from "./render";

/** noVNC: each screen's picture comes up at once, or when the test says (`held`). */
class FakeRfb {
  static held: (() => void)[] | null = null;
  readonly canvas = document.createElement("canvas");
  constructor(el: HTMLElement) {
    el.appendChild(this.canvas);
  }
  addEventListener(type: string, listener: (e: object) => void) {
    if (type !== "connect") return;
    if (FakeRfb.held) FakeRfb.held.push(() => listener({}));
    else queueMicrotask(() => listener({}));
  }
  disconnect() {
    this.canvas.remove();
  }
}
mock.module("@novnc/novnc", () => ({ default: FakeRfb }));

/** #eng open where these agents' computers can be watched. */
const openScreens = async (state: State, agents: string[]) => {
  const api = createFakeApi(state);
  for (const id of agents) fakeBrowserOf.get(api)?.desktops.set(id, { available: true, reason: null, running: true });
  const realtime = fakeSockets();
  const createSocket: SocketFactory = (url) =>
    url.includes("/api/desktop")
      ? ({ addEventListener() {}, close() {}, binaryType: "blob" } as unknown as ReturnType<SocketFactory>)
      : realtime.factory(url);
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api, createSocket });
  await settle(6);
  await click(screen().getByRole("button", { name: "Entrar" }));
  await settle(8);
  return realtime.sockets.find((s) => s.url.includes("/api/ws")) ?? realtime.last();
};
const mainTile = () => stage().querySelector("[data-call-identity][data-main]")?.getAttribute("data-call-identity");

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  FakeRfb.held = null;
});

type State = ReturnType<typeof seedState>;

const click = async (el: HTMLElement, rounds = 8) => {
  await act(async () => fireEvent.click(el));
  await settle(rounds);
};
const open = async (state: State) => {
  const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
  await settle(6);
  return r;
};

/** #eng as a voice channel: its page shows the whole call. */
const voiceChannel = (state: State) => {
  const eng = state.channels.find((c) => c.id === ENG_ID);
  if (eng) eng.voice = true;
  return state;
};

/** #eng with a call going on: Ada in it (and `people`), dressed by `room`. */
const withCall = (state: State, room: FakeRoom = {}, agents = [ADA_ID], people: string[] = []) => {
  voiceChannel(state);
  state.voiceCalls = fakeVoiceCalls({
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
        participants: [
          ...agents.map((id) => ({
            kind: "agent" as const,
            id,
            state: "in" as const,
            voice: room.capped ? ("capped" as const) : ("on" as const),
          })),
          ...people.map((id) => ({ kind: "person" as const, id, state: "in" as const, voice: null })),
        ],
      },
    ],
  });
  return state;
};

const stage = () => screen().getByRole("region", { name: "A chamada" });
/** The call's own page, where Join takes me (a conversation kept warm behind it says the same notices). */
const callPage = () => {
  const el = document.querySelector<HTMLElement>("main.call-page");
  if (!el) throw new Error("no call page");
  return within(el);
};
/** Out of the call (left, ended, taken out): back on its conversation, which says why at its top. */
const conversation = () => {
  expect(document.querySelector("main.call-page")).toBeNull();
  return screen();
};
/** Back to #eng's conversation from the sidebar. */
const toEng = async () => {
  const link = document.querySelector<HTMLElement>(`nav a[href$="/c/${ENG_ID}"]`);
  if (!link) throw new Error("no link to #eng");
  await click(link);
};

describe("calls in a conversation", () => {
  test("off for the workspace: no call button, no bar", async () => {
    await open(seedState());
    expect(screen().queryByRole("button", { name: "Iniciar chamada" })).toBeNull();
    expect(screen().queryByRole("button", { name: "Entrar" })).toBeNull();
  });

  test("someone's call: Join; in it, the tiles (Ada listening, with no chip for it), captions, and leaving says so", async () => {
    const state = withCall(seedState(), {
      // Her camera off: her face on her own sky.
      cameraOff: [`a:${ADA_ID}`],
      captions: [
        { id: "k1", speaker: `a:${ADA_ID}`, text: "O deploy das 10h falhou na migração.", final: true, lang: "pt" },
      ],
    });
    const r = await open(state);
    await click(screen().getByRole("button", { name: "Entrar" }));
    const room = stage();
    expect(room.textContent).toContain("Ada");
    expect(room.textContent).not.toContain("Ouvindo");
    expect(room.textContent).toContain("Você");
    // Ada stands on her own sky, its rings slow while she listens; a person's tile has none.
    const ada = room.querySelector(`[data-call-identity="a:${ADA_ID}"]`);
    expect(ada?.querySelector(".ac-call-tile__backdrop > .ac-call-sky")?.getAttribute("data-mode")).toBe("listening");
    expect(room.querySelector('[data-call-identity^="u:"] .ac-call-sky')).toBeNull();
    // Captions are the person's choice, off until the bar's button turns them on.
    expect(within(room).queryByRole("region", { name: "Legendas" })).toBeNull();
    await click(within(room).getByRole("button", { name: "Legendas" }));
    const captions = within(room).getByRole("region", { name: "Legendas" });
    expect(captions.textContent).toContain("falhou na migração");
    // Each line leads with its speaker's face, beside the name that says who it is.
    expect(captions.querySelector(".call-captions__line > .ac-avatar")).not.toBeNull();
    await click(within(room).getByRole("button", { name: "Sair" }));
    // Never a page with the notice alone in its middle: the conversation, in place of the call's page.
    expect(r.router.state.location.pathname).toBe(`/org/${ORG_ID}/c/${ENG_ID}`);
    // The call goes on without me: never "You left" with "Call again", but the call to join and who is in it.
    expect(conversation().queryByText("Você saiu da chamada.")).toBeNull();
    const bar = document.querySelector<HTMLElement>(".call-strip");
    expect(bar?.textContent).toContain("Chamada em andamento");
    expect(bar?.querySelector(`[aria-label="Ada"]`)).not.toBeNull();
    expect(within(bar as HTMLElement).getByRole("button", { name: "Entrar" })).toBeTruthy();
    expect(state.calls.some((c) => c.method === "calls.leave")).toBe(true);
  });

  test("left: from that moment no list has me in the call, whatever the server still says, nor when it never heard; refused, its word stands", async () => {
    const state = withCall(seedState(), {}, [ADA_ID], ["u-joao"]);
    const me = state.me?.user.id ?? "";
    const api = createFakeApi(state);
    /** The server's answer to a leave, when the test says. */
    let answer: (failed?: Error) => void = () => {};
    const leaves: (number | undefined)[] = [];
    const leave = api.calls.leave;
    api.calls.leave = async (org, call, ago) => {
      leaves.push(ago);
      const failed = await new Promise<Error | undefined>((go) => (answer = go));
      if (failed) throw failed;
      return leave(org, call);
    };
    const { sockets } = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(6);
    const socket = sockets.sockets.find((s) => s.url.includes("/api/ws")) ?? sockets.last();
    await act(async () => socket.open());
    /** Who the sidebar's tree and the bar to join say is there. */
    const there = () => ({
      sidebar: [...document.querySelectorAll(".voice-roster__name")].map((el) => el.textContent),
      bar: [...document.querySelectorAll(".call-strip__who [aria-label]")].map((el) => el.getAttribute("aria-label")),
    });
    const join = async () => {
      await click(screen().getByRole("button", { name: "Entrar" }));
      expect(there().sidebar).toEqual(["Ada", "João", "Walter"]);
    };
    const without = { sidebar: ["Ada", "João"], bar: ["Ada", "João"] };
    const again = async () => {
      await act(async () => socket.push({ type: "event", scope: "org", event: { type: "calls.changed" } }));
      await settle(8);
    };
    await join();
    await click(within(stage()).getByRole("button", { name: "Sair" }), 1);
    expect(there()).toEqual(without);
    // Something else changes in the call, told and read with my seat still in it.
    const call = state.voiceCalls?.live[0];
    expect(call?.participants.some((p) => p.id === me && p.state === "in")).toBe(true);
    await act(async () =>
      socket.push({ type: "event", scope: "user", event: { type: "call.updated", channelId: ENG_ID, call } }),
    );
    await again();
    expect(there()).toEqual(without);
    // Never heard there: told again, with my seat still off every list.
    await act(async () => answer(new TypeError("Failed to fetch")));
    await again();
    expect(there()).toEqual(without);
    await act(() => Bun.sleep(1_100));
    expect(leaves).toEqual([undefined, expect.any(Number)]);
    await act(async () => answer());
    await settle(8);
    expect(there()).toEqual(without);

    await join();
    await click(within(stage()).getByRole("button", { name: "Sair" }));
    expect(there()).toEqual(without);
    await act(async () => answer(new ApiError(409, "call.unavailable", "No calls here")));
    await settle(8);
    expect(there().sidebar).toEqual(["Ada", "João", "Walter"]);
  });

  test("joined on another device: this tab says so and offers Join here, and never leaves for the other device", async () => {
    const state = withCall(seedState(), { moved: true });
    await open(state);
    await click(screen().getByRole("button", { name: "Entrar" }));
    expect(conversation().getByText("Você entrou nesta chamada em outro dispositivo.")).toBeTruthy();
    expect(screen().queryByRole("region", { name: "A chamada" })).toBeNull();
    expect(state.calls.some((c) => c.method === "calls.leave")).toBe(false);
    await click(conversation().getByRole("button", { name: "Entrar aqui" }));
    expect(state.calls.filter((c) => c.method === "calls.start")).toHaveLength(2);
  });

  test("the call's page says how long the call has gone on and how many are in it, under its name", async () => {
    await open(withCall(seedState()));
    await click(screen().getByRole("button", { name: "Entrar" }));
    expect(document.querySelector(".call-page__facts")?.textContent).toContain("2 na chamada");
    const clock = document.querySelector(".call-page__facts .call-clock");
    expect(clock?.textContent).toMatch(/^\d+(:\d\d)+$/);
  });

  test("raise my hand: the bar's toggle, and the hand on my tile for everyone", async () => {
    await open(withCall(seedState()));
    await click(screen().getByRole("button", { name: "Entrar" }));
    const hand = within(stage()).getByRole("button", { name: "Levantar a mão" });
    expect(hand.getAttribute("aria-pressed")).toBe("false");
    await click(hand);
    expect(hand.getAttribute("aria-pressed")).toBe("true");
    expect(within(stage()).getByRole("img", { name: "Você levantou a mão, número 1 da fila" })).toBeTruthy();
    await click(hand);
    expect(within(stage()).queryByRole("img", { name: /Você levantou a mão/ })).toBeNull();
  });

  test("the call's page: its people beside the tiles, raised hands first in the order raised, each with the tile's menu", async () => {
    await open(
      withCall(seedState(), { hands: { "u:u-joao": 9, [`a:${ATLAS_ID}`]: 4 } }, [ADA_ID, ATLAS_ID], ["u-joao"]),
    );
    await click(screen().getByRole("button", { name: "Entrar" }));
    await click(callPage().getByRole("button", { name: "Pessoas" }));
    const side = callPage().getByRole("complementary", { name: "Ao lado da chamada" });
    const [hands, everyone] = [...side.querySelectorAll<HTMLElement>(".call-people__list")];
    expect([...(hands?.querySelectorAll(".ac-mediarow__head > b") ?? [])].map((b) => b.textContent)).toEqual([
      "Atlas",
      "João",
    ]);
    expect(everyone?.querySelectorAll(".call-person")).toHaveLength(4);
    const more = within(side).getByRole("button", { name: "Ações para Ada" });
    more.focus();
    await act(async () => {
      fireEvent.keyDown(more, { key: "Enter" });
      fireEvent.keyUp(more, { key: "Enter" });
    });
    await settle(2);
    expect(within(screen().getByRole("menu")).getByRole("menuitem", { name: "Parar de falar" })).toBeTruthy();
  });

  test("the column beside the call: named by what it holds, no tabs (the header switches it), its left edge sizes it", async () => {
    await open(withCall(seedState()));
    await click(screen().getByRole("button", { name: "Entrar" }));
    const chat = callPage().getByRole("button", { name: "Chat" });
    if (chat.getAttribute("aria-pressed") !== "true") await click(chat);
    const side = callPage().getByRole("complementary", { name: "Ao lado da chamada" });
    expect(within(side).queryByRole("radiogroup")).toBeNull();
    expect(within(side).queryByRole("tablist")).toBeNull();
    expect(within(side).getByRole("heading", { level: 2 }).textContent).toBe("Chat");
    await click(callPage().getByRole("button", { name: "Pessoas" }));
    expect(within(side).getByRole("heading", { level: 2 }).textContent).toBe("Pessoas2");
    const grip = callPage().getByRole("separator", { name: "Largura da coluna" });
    await act(async () => fireEvent.keyDown(grip, { key: "End" }));
    await settle(2);
    expect(document.querySelector<HTMLElement>(".call-page__body")?.style.getPropertyValue("--call-side-w")).not.toBe(
      "",
    );
    // The width is the person's, kept: the next tests start from the default.
    for (const key of Object.keys(localStorage))
      if (key.startsWith("agentes.call.sideWidth")) localStorage.removeItem(key);
  });

  test("an agent's browser card is in the call's chat as it opens, though its step began while the chat was closed", async () => {
    const state = withCall(seedState());
    const run = { runId: "r-call-browser", agentId: ADA_ID, threadId: null };
    state.activeRuns = {
      [ENG_ID]: [{ ...run, channelId: ENG_ID, status: "running", triggerMessageId: "m-1", workingMs: 0 }],
    };
    const r = await open(state);
    await click(screen().getByRole("button", { name: "Entrar" }));
    const chat = callPage().getByRole("button", { name: "Chat" });
    if (chat.getAttribute("aria-pressed") === "true") await click(chat);
    expect(document.querySelector(".call-page__chat")).toBeNull();
    const socket = r.sockets.last();
    await act(async () => socket.open());
    const ev = (event: Record<string, unknown>) =>
      act(async () => socket.push({ type: "event", channelId: ENG_ID, event: { channelId: ENG_ID, ...event } }));
    await ev({ type: "agent.thinking", ...run });
    await ev({ type: "agent.tool", ...run, tool: "browser_open", toolUseId: "tu-1" });
    await settle();
    await click(chat);
    expect(document.querySelector(".call-page__chat .brw-ac")).not.toBeNull();
  });

  test("away from the call: the sidebar's foot keeps the call's card (its state and Leave) and the small window shows it", async () => {
    await open(withCall(seedState()));
    await click(screen().getByRole("button", { name: "Entrar" }));
    const nav = screen().getByRole("navigation", { name: "Navegação do workspace" });
    await click(within(nav).getByRole("link", { name: /general/ }));
    const card = within(nav).getByRole("region", { name: "Na chamada" });
    // The last thing in the list's column, under the list.
    expect(card.closest(".sidebar__main")?.lastElementChild).toBe(card);
    expect(within(card).getByRole("status").textContent).toBe("Conectado");
    expect(within(card).getByRole("button", { name: "Sair" })).toBeTruthy();
    expect(document.querySelector(".call-mini")).toBeTruthy();
  });

  test("raised hands show on their tiles with their place in line, and an agent stopped from speaking", async () => {
    await open(
      withCall(
        seedState(),
        { hands: { "u:u-joao": 5, [`a:${ADA_ID}`]: 3 }, quiet: [`a:${ADA_ID}`] },
        [ADA_ID],
        ["u-joao"],
      ),
    );
    await click(screen().getByRole("button", { name: "Entrar" }));
    expect(within(stage()).getByRole("img", { name: "Ada levantou a mão, número 1 da fila" })).toBeTruthy();
    expect(within(stage()).getByRole("img", { name: "João levantou a mão, número 2 da fila" })).toBeTruthy();
    expect(within(stage()).getByRole("img", { name: /Parou de falar\. Ada continua ouvindo/ })).toBeTruthy();
  });

  test("a tile's ⋯: an agent stopped, muted for me, taken out; a person taken out by an owner", async () => {
    const state = withCall(seedState(), {}, [ADA_ID], ["u-joao"]);
    const api = createFakeApi(state);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(6);
    await click(screen().getByRole("button", { name: "Entrar" }));
    let menu = await openMenu("Ações para Ada");
    const items = within(menu)
      .getAllByRole("menuitem")
      .map((i) => i.textContent);
    expect(items).toEqual([
      "Parar de falar",
      "Desligar a câmera de Ada",
      "Fixar para mim",
      "Silenciar para mim",
      "Ver perfil",
      "Tirar da chamada",
    ]);
    await click(within(menu).getByRole("menuitem", { name: "Silenciar para mim" }));
    expect(fakeVolumes.get(api)?.[`a:${ADA_ID}`]).toBe(0);
    expect(within(stage()).getByRole("img", { name: "Silenciado para você" })).toBeTruthy();
    menu = await openMenu("Ações para Ada");
    await click(within(menu).getByRole("menuitem", { name: "Parar de falar" }));
    expect(state.calls.some((c) => c.method === "calls.quietAgent" && c.args[1] === ADA_ID && c.args[2] === true)).toBe(
      true,
    );
    menu = await openMenu("Ações para João");
    expect(within(menu).queryByRole("menuitem", { name: "Parar de falar" })).toBeNull();
    await click(within(menu).getByRole("menuitem", { name: "Tirar da chamada" }));
    expect(state.calls.some((c) => c.method === "calls.removePerson" && c.args[1] === "u-joao")).toBe(true);
  });

  test("an owner turns a person's microphone off for everyone; not an agent's, and not for a member", async () => {
    const state = withCall(seedState(), {}, [ADA_ID], ["u-joao"]);
    await open(state);
    await click(screen().getByRole("button", { name: "Entrar" }));
    let menu = await openMenu("Ações para João");
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((i) => i.textContent),
    ).toEqual(["Silenciar para todos", "Fixar para mim", "Silenciar para mim", "Ver perfil", "Tirar da chamada"]);
    await click(within(menu).getByRole("menuitem", { name: "Silenciar para todos" }));
    expect(state.calls.some((c) => c.method === "calls.mutePerson" && c.args[1] === "u-joao")).toBe(true);
    menu = await openMenu("Ações para Ada");
    expect(within(menu).queryByRole("menuitem", { name: "Silenciar para todos" })).toBeNull();
    cleanup();
    const member = withCall(seedState(), {}, [ADA_ID], ["u-joao"]);
    const org = member.me?.organizations[0];
    if (org) org.role = "member";
    await open(member);
    await click(screen().getByRole("button", { name: "Entrar" }));
    menu = await openMenu("Ações para João");
    expect(within(menu).queryByRole("menuitem", { name: "Silenciar para todos" })).toBeNull();
  });

  test("my microphone turned off by an owner shows off on my own bar", async () => {
    await open(withCall(seedState(), { mutedByHost: true }));
    await click(screen().getByRole("button", { name: "Entrar" }));
    expect(within(stage()).getByRole("button", { name: "Silenciar" }).getAttribute("aria-pressed")).toBe("true");
  });

  test("an agent at work wears its aura round the whole tile, with its words", async () => {
    await open(withCall(seedState(), { activity: { [`a:${ADA_ID}`]: "working" } }));
    await click(screen().getByRole("button", { name: "Entrar" }));
    const tile = stage().querySelector(`[data-call-identity="a:${ADA_ID}"]`);
    expect(tile?.querySelector(".ac-call-tile__aura .ac-aura")).not.toBeNull();
    expect(tile?.textContent).toContain("Trabalhando");
  });

  test("each speaker's line waits with their face and the voice's bars until the hearing writes their words", async () => {
    await open(
      withCall(seedState(), {
        speakingLater: ["u:u-walter"],
        captions: [
          { id: "k1", speaker: "u:u-walter", text: "", final: false, lang: null },
          { id: "k2", speaker: `a:${ADA_ID}`, text: "", final: false, lang: null },
        ],
      }),
    );
    await click(screen().getByRole("button", { name: "Entrar" }));
    await click(within(stage()).getByRole("button", { name: "Legendas" }));
    await settle(4);
    const captions = within(stage()).getByRole("region", { name: "Legendas" });
    const lines = [...captions.querySelectorAll<HTMLElement>(".call-captions__line[data-pending]")];
    // Two people talking at once: a waiting line each, never a loader.
    expect(lines).toHaveLength(2);
    for (const line of lines) {
      expect(line.querySelector(".ac-avatar")).not.toBeNull();
      expect(line.querySelector(".ac-typing__bars")).not.toBeNull();
      expect(line.querySelector(".ac-pixspin")).toBeNull();
    }
    expect(lines[0]?.textContent).toContain("Você");
    expect(lines[0]?.textContent).toContain("Anotando o que você diz");
    expect(lines[1]?.textContent).toContain("Anotando o que Ada diz");
  });

  test("my speaking alone, with no line from the hearing, writes nothing in the captions", async () => {
    await open(withCall(seedState(), { speakingLater: ["u:u-walter"] }));
    await click(screen().getByRole("button", { name: "Entrar" }));
    await click(within(stage()).getByRole("button", { name: "Legendas" }));
    await settle(4);
    expect(within(stage()).queryByRole("region", { name: "Legendas" })).toBeNull();
  });

  test("the call ending for everyone ends it here too, from its conversation's events", async () => {
    const state = withCall(seedState());
    const sockets = fakeSockets();
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state), createSocket: sockets.factory });
    await settle(6);
    await act(async () => sockets.last().open());
    await click(screen().getByRole("button", { name: "Entrar" }));
    expect(stage()).toBeTruthy();
    const call = state.voiceCalls?.live[0];
    if (!call) throw new Error("no call");
    const ended = { ...call, state: "ended" as const, endedAt: NOW.toISOString(), endReason: "empty" as const };
    call.state = "ended";
    await act(async () =>
      sockets
        .last()
        .push({ type: "event", channelId: ENG_ID, event: { type: "call.ended", channelId: ENG_ID, call: ended } }),
    );
    await settle(6);
    expect(screen().getByText("A chamada terminou.")).toBeTruthy();
    expect(state.calls.some((c) => c.method === "calls.leave")).toBe(false);
  });

  test("an agent's camera is on by default in its room; its tile's right click turns it off and back on", async () => {
    const state = withCall(seedState());
    const ada = state.agents.find((a) => a.id === ADA_ID);
    if (ada) ada.cameraScene = "lighthouse";
    await open(state);
    await click(screen().getByRole("button", { name: "Entrar" }));
    const tile = () => stage().querySelector(`[data-call-identity="a:${ADA_ID}"]`) as HTMLElement;
    expect(within(tile()).getByRole("img", { name: "Câmera de Ada: Farol" })).toBeTruthy();
    expect(tile().querySelector(".ac-call-sky")).toBeNull();
    // Its camera, face picture or screen never gives the right click to the browser's own menu.
    expect(tile().hasAttribute("data-own-menu")).toBe(true);
    const menu = async () => {
      const face = tile().querySelector(".ac-call-tile") as HTMLElement;
      await act(async () => void fireEvent.contextMenu(face, { clientX: 40, clientY: 60 }));
      await settle(4);
    };
    await menu();
    await click(screen().getByRole("menuitem", { name: "Desligar a câmera de Ada" }));
    expect(within(tile()).queryByRole("img", { name: /Câmera de Ada/ })).toBeNull();
    await menu();
    await click(screen().getByRole("menuitem", { name: "Ligar a câmera de Ada" }));
    expect(within(tile()).getByRole("img", { name: "Câmera de Ada: Farol" })).toBeTruthy();
  });

  test("a click on a tile pins it to the main place, for me; again, or its menu's Desafixar, lets it go", async () => {
    await open(withCall(seedState(), {}, [ADA_ID], ["u-joao"]));
    await click(screen().getByRole("button", { name: "Entrar" }));
    const main = () => stage().querySelector<HTMLElement>("[data-call-identity][data-main]");
    expect(main()).toBeNull();
    await click(within(stage()).getByRole("button", { name: "Fixar João para mim" }));
    expect(main()?.getAttribute("data-call-identity")).toBe("u:u-joao");
    expect(main()?.hasAttribute("data-pinned")).toBe(true);
    const unpin = within(stage()).getByRole("button", { name: "Desafixar João" });
    expect(unpin.getAttribute("aria-pressed")).toBe("true");
    // Another tile from the strip takes its place.
    await click(within(stage()).getByRole("button", { name: "Fixar Ada para mim" }));
    expect(main()?.getAttribute("data-call-identity")).toBe(`a:${ADA_ID}`);
    const menu = await openMenu("Ações para Ada");
    await click(within(menu).getByRole("menuitem", { name: "Desafixar" }));
    expect(main()).toBeNull();
    expect(stage().querySelector(".call-grid")).not.toBeNull();
    // The tile's ⋯ is no pin: its click opens the menu alone.
    await click(within(stage()).getByRole("button", { name: "Ações para João" }));
    expect(main()).toBeNull();
  });

  test("a screen I stop sharing from the browser's own bar stops on the call bar too", async () => {
    const devices = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getDisplayMedia: () => {} } });
    try {
      await open(withCall(seedState()));
      await click(screen().getByRole("button", { name: "Entrar" }));
      const share = () => within(stage()).getByRole("button", { name: /Compartilhar a tela/ });
      await click(share());
      expect(share().getAttribute("aria-pressed")).toBe("true");
      const room = fakeMediaRooms.at(-1);
      if (!room) throw new Error("no room");
      await act(async () => room.videoEnded("screen"));
      expect(share().getAttribute("aria-pressed")).toBe("false");
    } finally {
      if (devices) Object.defineProperty(navigator, "mediaDevices", devices);
      else Reflect.deleteProperty(navigator, "mediaDevices");
    }
  });

  test("Modo foco: the call alone in the window, the sidebar out of the way; Esc or the button brings it back", async () => {
    const r = await open(withCall(seedState()));
    await click(screen().getByRole("button", { name: "Entrar" }));
    const sidebar = () => document.querySelector("nav.sidebar");
    expect(sidebar()).not.toBeNull();
    const focus = () => callPage().getByRole("button", { name: "Modo foco" });
    await click(focus());
    expect(sidebar()).toBeNull();
    expect(focus().getAttribute("aria-pressed")).toBe("true");
    expect(r.router.state.location.search).toMatchObject({ focus: true });
    await act(async () => void fireEvent.keyDown(window, { key: "Escape" }));
    await settle(6);
    expect(sidebar()).not.toBeNull();
    await click(focus());
    await click(focus());
    expect(sidebar()).not.toBeNull();
  });

  test("a call's focus view opened while not in the call steps aside, so the sidebar is there", async () => {
    const r = await renderApp(`/org/${ORG_ID}/call/${ENG_ID}?focus=true`, {
      api: createFakeApi(withCall(seedState())),
    });
    await settle(6);
    expect(r.router.state.location.search).not.toMatchObject({ focus: true });
    expect(document.querySelector("nav.sidebar")).not.toBeNull();
  });

  test("Abrir em janela on the call's page pops the call out, where this browser can", async () => {
    let asked = 0;
    const pip = {
      window: null,
      requestWindow: () => {
        asked += 1;
        return new Promise<Window>(() => {});
      },
    };
    Object.defineProperty(window, "documentPictureInPicture", { configurable: true, value: pip });
    try {
      await open(withCall(seedState()));
      await click(screen().getByRole("button", { name: "Entrar" }));
      await click(callPage().getByRole("button", { name: "Abrir em janela" }));
      expect(asked).toBe(1);
    } finally {
      Reflect.deleteProperty(window, "documentPictureInPicture");
    }
    cleanup();
    await open(withCall(seedState()));
    await click(screen().getByRole("button", { name: "Entrar" }));
    expect(callPage().queryByRole("button", { name: "Abrir em janela" })).toBeNull();
  });

  test("in the desktop app a call pops out only where the app floats it without stopping, never in a browser window", () => {
    const win = window as { __agentesDesktop?: unknown };
    Object.defineProperty(window, "documentPictureInPicture", { configurable: true, value: { window: null } });
    try {
      expect(popOutKind()).toBe("window");
      win.__agentesDesktop = { version: "0.9.21", callFloat: true };
      expect(popOutKind()).toBeNull();
      win.__agentesDesktop = { version: "0.9.22", callFloat: 2 };
      expect(popOutKind()).toBe("desktop");
    } finally {
      delete win.__agentesDesktop;
      Reflect.deleteProperty(window, "documentPictureInPicture");
    }
  });

  test("a screen someone shares takes the main tile, everyone else a strip under it; mine does too", async () => {
    await open(withCall(seedState(), { screens: ["u:u-joao"] }, [ADA_ID], ["u-joao"]));
    await click(screen().getByRole("button", { name: "Entrar" }));
    const main = stage().querySelector<HTMLElement>("[data-call-identity][data-main]");
    expect(main?.getAttribute("data-call-identity")).toBe("u:u-joao");
    // The tile takes the screen's own shape, and its name and what it is go under the picture, never over it.
    const video = main?.querySelector("video") as HTMLVideoElement;
    Object.defineProperties(video, { videoWidth: { value: 1600 }, videoHeight: { value: 1000 } });
    await act(async () => void fireEvent(video, new Event("resize")));
    expect(main?.style.getPropertyValue("--screen-shape")).toBe("1.6");
    expect(main?.querySelector(".ac-call-tile")?.getAttribute("data-foot")).toBe("under");
    expect(main?.textContent).toContain("Compartilhando a tela");
    const strip = within(stage()).getByRole("region", { name: "Pessoas na chamada" });
    expect(
      [...strip.querySelectorAll("[data-call-identity]:not([data-main])")].map((t) =>
        t.getAttribute("data-call-identity"),
      ),
    ).toEqual([`a:${ADA_ID}`, "u:u-walter"]);
    expect(stage().querySelector(".call-grid")).toBeNull();
    cleanup();
    await open(withCall(seedState(), { screens: ["u:u-walter"] }, [ADA_ID]));
    await click(screen().getByRole("button", { name: "Entrar" }));
    expect(stage().querySelector('[data-call-identity="u:u-walter"][data-main]')).not.toBeNull();
    expect(stage().querySelector(".call-grid")).toBeNull();
  });

  describe("zoom on a shared screen", () => {
    const RECT = { left: 0, top: 0, width: 800, height: 500, right: 800, bottom: 500, x: 0, y: 0 } as DOMRect;
    const main = () => stage().querySelector<HTMLElement>("[data-call-identity][data-main]") as HTMLElement;
    const picture = () => {
      const el = within(main()).getByRole("group", { name: "João, Compartilhando a tela" });
      el.getBoundingClientRect = () => RECT;
      Object.defineProperties(el, {
        clientWidth: { configurable: true, value: RECT.width },
        clientHeight: { configurable: true, value: RECT.height },
      });
      return el;
    };
    const moved = () => main().querySelector<HTMLElement>(".call-zoom__view")?.style.transform ?? "";
    const level = () => main().querySelector(".call-zoom__level")?.textContent?.replace(/\s/g, "");
    const video = () => main().querySelector("video") as HTMLVideoElement;
    const shape = async (w: number, h: number) => {
      Object.defineProperties(video(), {
        videoWidth: { configurable: true, value: w },
        videoHeight: { configurable: true, value: h },
      });
      await act(async () => void fireEvent(video(), new Event("resize")));
    };
    const watch = async () => {
      await open(withCall(seedState(), { screens: ["u:u-joao"] }, [ADA_ID], ["u-joao"]));
      await click(screen().getByRole("button", { name: "Entrar" }));
      await shape(1600, 1000);
    };
    const fire = (run: () => void) => act(async () => run());

    test("a double click zooms in where it lands and back; the video is asked for whole meanwhile", async () => {
      await watch();
      expect(level()).toBe("100%");
      await fire(() => void fireEvent.doubleClick(picture(), { clientX: 800, clientY: 0 }));
      expect(moved()).toBe("translate(-100%, 0%) scale(2)");
      expect(level()).toBe("200%");
      expect(video().hasAttribute("data-zoomed")).toBe(true);
      // Its tile keeps its size and its place, and a click on it never lets it go.
      expect(main().style.getPropertyValue("--screen-shape")).toBe("1.6");
      expect(within(main()).queryByRole("button", { name: /ixar João/ })).toBeNull();
      await fire(() => void fireEvent.doubleClick(picture(), { clientX: 10, clientY: 10 }));
      expect(moved()).toBe("");
      expect(video().hasAttribute("data-zoomed")).toBe(false);
    });

    test("ctrl and the wheel zoom at the pointer, the wheel alone and a drag move it, never past its edges", async () => {
      await watch();
      const wheel = async (init: WheelEventInit) => {
        const e = Object.assign(new Event("wheel", { bubbles: true, cancelable: true }), {
          deltaMode: 0,
          deltaX: 0,
          deltaY: 0,
          clientX: 0,
          clientY: 0,
          ...init,
        });
        await fire(() => void picture().dispatchEvent(e));
        return e.defaultPrevented;
      };
      // Whole, a plain wheel is the page's.
      expect(await wheel({ deltaY: 40 })).toBe(false);
      expect(moved()).toBe("");
      expect(await wheel({ deltaY: -Math.log(2) * 100, ctrlKey: true, clientX: 0, clientY: 0 })).toBe(true);
      expect(level()).toBe("200%");
      expect(moved()).toBe("translate(0%, 0%) scale(2)");
      expect(await wheel({ deltaX: 100, deltaY: 62.5 })).toBe(true);
      expect(moved()).toBe("translate(-12.5%, -12.5%) scale(2)");
      const drag = (type: string, clientX: number, clientY: number) =>
        fire(
          () =>
            void fireEvent(
              picture(),
              Object.assign(new MouseEvent(type, { bubbles: true, clientX, clientY }), { pointerId: 1 }),
            ),
        );
      await drag("pointerdown", 400, 250);
      await drag("pointermove", 300, 250);
      expect(moved()).toBe("translate(-25%, -12.5%) scale(2)");
      await drag("pointermove", 4000, 4000);
      expect(moved()).toBe("translate(0%, 0%) scale(2)");
      await drag("pointerup", 4000, 4000);
      await drag("pointermove", 100, 100);
      expect(moved()).toBe("translate(0%, 0%) scale(2)");
    });

    test("the bar and the keys: minus, the level, plus up to 400%, Fit; Esc fits it before anything else", async () => {
      await watch();
      const bar = within(within(main()).getByRole("toolbar", { name: "Zoom" }));
      const out = bar.getByRole("button", { name: "Reduzir" }) as HTMLButtonElement;
      const more = bar.getByRole("button", { name: "Ampliar" }) as HTMLButtonElement;
      const fit = bar.getByRole("button", { name: "Ajustar" }) as HTMLButtonElement;
      expect([out.disabled, more.disabled, fit.disabled]).toEqual([true, false, true]);
      await click(more);
      expect(level()).toBe("150%");
      const key = async (k: string) => {
        const e = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true });
        await fire(() => void picture().dispatchEvent(e));
        return e.defaultPrevented;
      };
      await key("+");
      await key("+");
      await key("+");
      expect(level()).toBe("400%");
      expect(more.disabled).toBe(true);
      const before = moved();
      await key("ArrowRight");
      expect(moved()).not.toBe(before);
      expect(await key("Escape")).toBe(true);
      expect(level()).toBe("100%");
      expect(await key("Escape")).toBe(false);
      await key("+");
      await click(fit);
      expect(level()).toBe("100%");
    });

    test("another window shared shows whole; the same one at another size keeps the zoom", async () => {
      await watch();
      await fire(() => void fireEvent.doubleClick(picture(), { clientX: 0, clientY: 0 }));
      await shape(799, 501);
      expect(level()).toBe("200%");
      await shape(900, 1600);
      expect(level()).toBe("100%");
    });

    test("no zoom on a small tile, a camera or my picture in the small window", async () => {
      await watch();
      expect(stage().querySelectorAll(".call-zoom__bar")).toHaveLength(1);
      await click(within(stage()).getByRole("button", { name: "Fixar Ada para mim" }));
      expect(stage().querySelector(".call-zoom__bar")).toBeNull();
      await toEng();
      expect(document.querySelector(".call-zoom__bar")).toBeNull();
    });
  });

  test("the small window's channel and the names in the sidebar's call say themselves whole in their tips", async () => {
    const state = withCall(seedState(), {}, [ADA_ID], ["u-joao"]);
    await open(state);
    await click(screen().getByRole("button", { name: "Entrar" }));
    await toEng();
    await click(
      within(document.querySelector<HTMLElement>("nav.sidebar") as HTMLElement).getByRole("link", { name: /general/ }),
    );
    expect(document.querySelector(".call-mini__who > b")?.getAttribute("title")).toBe("eng");
    const names = [...document.querySelectorAll(".voice-roster__name")];
    expect(names.length).toBeGreaterThan(1);
    expect(names.map((n) => n.getAttribute("title"))).toEqual(names.map((n) => n.textContent));
  });

  test("a strip with more tiles than it shows fades at the edge they are past", async () => {
    await open(withCall(seedState(), {}, [ADA_ID, ATLAS_ID]));
    await click(screen().getByRole("button", { name: "Entrar" }));
    await click(within(stage()).getByRole("button", { name: "Fixar Ada para mim" }));
    const strip = stage().querySelector<HTMLElement>(".call-stage__strip") as HTMLElement;
    Object.defineProperties(strip, { clientWidth: { value: 700 }, scrollWidth: { value: 1200 } });
    await act(async () => void fireEvent.scroll(strip));
    expect([strip.dataset.fadeStart, strip.dataset.fadeEnd]).toEqual(["false", "true"]);
    strip.scrollLeft = 500;
    await act(async () => void fireEvent.scroll(strip));
    expect([strip.dataset.fadeStart, strip.dataset.fadeEnd]).toEqual(["true", "false"]);
  });

  test("the strip's tiles share its width, whole, down to 128 px, and only then does it scroll", async () => {
    const own = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
    let width = 1000;
    Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => width });
    try {
      const tileW = async (agents: number) => {
        const ids = [ADA_ID, ATLAS_ID, ...Array.from({ length: agents - 2 }, (_, i) => `agent-${i}`)];
        await open(withCall(seedState(), {}, ids));
        await click(screen().getByRole("button", { name: "Entrar" }));
        await click(within(stage()).getByRole("button", { name: "Fixar Ada para mim" }));
        const strip = stage().querySelector<HTMLElement>(".call-stage__strip");
        const w = strip?.style.getPropertyValue("--strip-tile-w");
        cleanup();
        return w;
      };
      // Two tiles, then seven that share the width, then seven a narrow stage cannot hold: two and a bit show.
      expect(await tileW(2)).toBe("192px");
      expect(await tileW(7)).toBe("142px");
      width = 700;
      expect(await tileW(7)).toBe("140px");
    } finally {
      if (own) Object.defineProperty(HTMLElement.prototype, "clientWidth", own);
      else Reflect.deleteProperty(HTMLElement.prototype, "clientWidth");
    }
  });

  test("the right hand's shared screen is the place it works in for that call: the shared one in a channel, mine in my DM with it", async () => {
    const watched = async (dm: boolean) => {
      const state = withCall(withRightHand(seedState()), { screens: [`a:${LODI_ID}`] }, [LODI_ID]);
      if (dm) {
        seedDm(state, { type: "agent", id: LODI_ID });
        const mine = state.dms.find((d) => d.with.id === LODI_ID);
        if (mine) mine.channelId = ENG_ID;
      }
      const api = createFakeApi(state);
      fakeBrowserOf.get(api)?.desktops.set(LODI_ID, { available: true, reason: null, running: true });
      const realtime = fakeSockets();
      const screens: string[] = [];
      const createSocket: SocketFactory = (url) => {
        if (!url.includes("/api/desktop")) return realtime.factory(url);
        screens.push(url);
        return { addEventListener() {}, close() {}, binaryType: "blob" } as unknown as ReturnType<SocketFactory>;
      };
      const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api, createSocket });
      await settle(6);
      await click(screen().getByRole("button", { name: "Entrar" }));
      await settle(8);
      // The small window's tile, away from the call, is the same screen.
      await act(async () => r.router.history.push(`/org/${ORG_ID}/c/${GENERAL_ID}`));
      await settle(12);
      expect(document.querySelector(".call-mini__tiles .dsk-screen")).not.toBeNull();
      expect(screens.length).toBeGreaterThan(1);
      const seats = new Set(screens.map((u) => new URL(u, "http://app.example.com").searchParams.get("seat")));
      const asked = new Set(
        state.calls.filter((c) => c.method === "desktop.status" && c.args[1] === LODI_ID).map((c) => c.args[2] ?? null),
      );
      cleanup();
      return { seats: [...seats], asked: [...asked] };
    };
    expect(await watched(false)).toEqual({ seats: ["shared"], asked: ["shared"] });
    expect(await watched(true)).toEqual({ seats: [null], asked: [null] });
  });

  test("an agent's shared screen: the right click on its picture opens the tile's menu, though the viewer stops it", async () => {
    await open(withCall(seedState(), { screens: [`a:${ADA_ID}`] }));
    await click(screen().getByRole("button", { name: "Entrar" }));
    await settle(6);
    const view = stage().querySelector<HTMLElement>(`[data-call-identity="a:${ADA_ID}"] .call-agent-screen`);
    if (!view) throw new Error("no agent screen");
    // The remote screen's canvas swallows the right click, as noVNC's does.
    const canvas = document.createElement("canvas");
    canvas.addEventListener("contextmenu", (e) => {
      e.stopPropagation();
      e.preventDefault();
    });
    view.append(canvas);
    await act(async () => void fireEvent.contextMenu(canvas, { clientX: 40, clientY: 60 }));
    await settle(4);
    expect(screen().getByRole("menuitem", { name: "Parar de falar" })).toBeTruthy();
  });

  test("Settings › Câmera: one room at a time from the one in use; chevrons, arrow keys and a kind move it; Usar saves", async () => {
    const state = seedState();
    state.voiceCalls = fakeVoiceCalls();
    const ada = state.agents.find((a) => a.id === ADA_ID);
    if (ada) ada.cameraScene = "lighthouse";
    await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}?tab=settings&sec=calls`, { api: createFakeApi(state) });
    await settle(8);
    const card = screen().getByRole("group", { name: "Câmera" }).closest(".camera-pick") as HTMLElement;
    // Never every room at once: the one shown and its neighbours draw, the rest hold their place empty.
    expect(card.querySelectorAll(".ac-pics__slide")).toHaveLength(91);
    expect(within(card).getAllByRole("img")).toHaveLength(1);
    expect(card.querySelectorAll(".ac-pics__slide canvas, .ac-pics__slide [role=img]").length).toBeLessThanOrEqual(3);
    expect(within(card).getByRole("img", { name: "Câmera de Ada: Farol" })).toBeTruthy();
    expect(card.textContent).toContain("81 de 91");
    const inUse = within(card).getByRole("button", { name: "Em uso" }) as HTMLButtonElement;
    expect(inUse.disabled).toBe(true);
    await click(within(card).getByRole("button", { name: "Próximo cenário" }));
    expect(within(card).getByRole("img", { name: "Câmera de Ada: Observatório" })).toBeTruthy();
    expect(card.textContent).toContain("82 de 91");
    const track = card.querySelector(".ac-pics__track") as HTMLElement;
    await act(async () => fireEvent.keyDown(track, { key: "ArrowRight" }));
    await settle(2);
    expect(within(card).getByRole("img", { name: "Câmera de Ada: Cabine de nave espacial" })).toBeTruthy();
    await act(async () => fireEvent.keyDown(track, { key: "Home" }));
    await settle(2);
    expect(card.textContent).toContain("1 de 91");
    expect((within(card).getByRole("button", { name: "Cenário anterior" }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => fireEvent.keyDown(track, { key: "End" }));
    await click(within(card).getByRole("button", { name: "Usar este cenário" }));
    const last = state.calls.filter((c) => c.method === "agents.update").at(-1);
    expect(JSON.stringify(last?.args)).not.toContain("lighthouse");
    expect(JSON.stringify(last?.args)).toContain("cameraScene");
  });

  test("captions turned off and back on open on the newest line", async () => {
    const lines = Array.from({ length: 12 }, (_, i) => ({
      id: `k${i}`,
      speaker: `a:${ADA_ID}`,
      text: `Linha ${i}`,
      final: true,
      lang: "pt",
    }));
    const tall = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollHeight");
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
      configurable: true,
      get(this: HTMLElement) {
        return this.classList.contains("call-captions") ? 600 : 0;
      },
    });
    try {
      await open(withCall(seedState(), { captions: lines }));
      await click(screen().getByRole("button", { name: "Entrar" }));
      const toggle = within(stage()).getByRole("button", { name: "Legendas" });
      expect(within(stage()).queryByRole("region", { name: "Legendas" })).toBeNull();
      await click(toggle);
      const box = within(stage()).getByRole("region", { name: "Legendas" });
      expect(box.scrollTop).toBe(600);
    } finally {
      if (tall) Object.defineProperty(HTMLElement.prototype, "scrollHeight", tall);
      else delete (HTMLElement.prototype as { scrollHeight?: number }).scrollHeight;
    }
  });

  test("new captions leave someone reading earlier ones where they are, and follow again from the end", async () => {
    const line = (i: number) => ({ id: `k${i}`, speaker: `a:${ADA_ID}`, text: `Linha ${i}`, final: true, lang: "pt" });
    const sizes = { scrollHeight: 600, clientHeight: 120 };
    const own = Object.keys(sizes).map(
      (name) => [name, Object.getOwnPropertyDescriptor(HTMLElement.prototype, name)] as const,
    );
    for (const [name, size] of Object.entries(sizes))
      Object.defineProperty(HTMLElement.prototype, name, {
        configurable: true,
        get(this: HTMLElement) {
          return this.classList.contains("call-captions") ? size : 0;
        },
      });
    const native = globalThis.ResizeObserver;
    const sized = new Map<Element, () => void>();
    globalThis.ResizeObserver = class {
      constructor(private readonly told: ResizeObserverCallback) {}
      observe(target: Element) {
        if (target.matches(".call-captions")) sized.set(target, () => this.told([], this as unknown as ResizeObserver));
      }
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    try {
      await open(withCall(seedState(), { captions: [line(0), line(1)] }));
      await click(screen().getByRole("button", { name: "Entrar" }));
      await click(within(stage()).getByRole("button", { name: "Legendas" }));
      const box = within(stage()).getByRole("region", { name: "Legendas" });
      const scrollTo = async (top: number) => {
        box.scrollTop = top;
        await act(async () => void fireEvent.scroll(box));
      };
      const say = async (i: number) => {
        await act(async () => fakeMediaRooms.at(-1)?.caption(line(i)));
      };
      // A nudge of the wheel: still following.
      box.scrollTop = 480;
      await act(async () => void fireEvent.scroll(box));
      await scrollTo(465);
      await say(5);
      expect(box.scrollTop).toBe(600);
      // Two lines up.
      await scrollTo(440);
      await say(2);
      expect(box.scrollTop).toBe(440);
      sized.get(box)?.();
      expect(box.scrollTop).toBe(440);
      await scrollTo(480);
      await say(3);
      expect(box.scrollTop).toBe(600);
      // The box dragged shorter: no scroll is told of, and the newest line stays in sight.
      box.scrollTop = 300;
      sized.get(box)?.();
      expect(box.scrollTop).toBe(600);
    } finally {
      globalThis.ResizeObserver = native;
      for (const [name, was] of own)
        if (was) Object.defineProperty(HTMLElement.prototype, name, was);
        else Reflect.deleteProperty(HTMLElement.prototype, name);
    }
  });

  test("the captions' top edge sizes them, two lines to half the stage, kept for the next call", async () => {
    const tall = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
    Object.defineProperty(HTMLElement.prototype, "clientHeight", {
      configurable: true,
      get(this: HTMLElement) {
        return this.classList.contains("call-stage") ? 600 : 0;
      },
    });
    const native = globalThis.ResizeObserver;
    // As a browser's: each box it is given is told of once, after the layout.
    globalThis.ResizeObserver = class {
      constructor(private readonly told: ResizeObserverCallback) {}
      observe(target: Element) {
        if (target.matches(".call-stage"))
          this.told([{ target } as ResizeObserverEntry], this as unknown as ResizeObserver);
      }
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    const line = { id: "k0", speaker: `a:${ADA_ID}`, text: "Linha", final: true, lang: "pt" };
    const join = async () => {
      await open(withCall(seedState(), { captions: [line] }));
      await click(screen().getByRole("button", { name: "Entrar" }));
      await click(within(stage()).getByRole("button", { name: "Legendas" }));
      return within(stage()).getByRole("separator", { name: "Altura das legendas" });
    };
    const height = () => stage().style.getPropertyValue("--captions-h");
    try {
      const grip = await join();
      expect(height()).toBe("");
      await act(async () => void fireEvent.keyDown(grip, { key: "End" }));
      expect(height()).toBe("300px");
      await act(async () => void fireEvent.keyDown(grip, { key: "Home" }));
      expect(height()).toBe("48px");
      cleanup();
      const again = await join();
      expect(height()).toBe("48px");
      await act(async () => void fireEvent.doubleClick(again));
      expect(height()).toBe("");
    } finally {
      for (const key of Object.keys(localStorage))
        if (key.startsWith("agentes.call.captionsHeight")) localStorage.removeItem(key);
      globalThis.ResizeObserver = native;
      if (tall) Object.defineProperty(HTMLElement.prototype, "clientHeight", tall);
      else Reflect.deleteProperty(HTMLElement.prototype, "clientHeight");
    }
  });

  test("Ver perfil opens the agent's page beside the call, which stays; Chat goes back to the chat", async () => {
    const r = await open(withCall(seedState()));
    await click(screen().getByRole("button", { name: "Entrar" }));
    const at = r.router.state.location.pathname;
    const chat = callPage().getByRole("button", { name: "Chat" });
    const side = () => callPage().getByRole("complementary", { name: "Ao lado da chamada" });
    const profile = async () => {
      const menu = await openMenu("Ações para Ada");
      await click(within(menu).getByRole("menuitem", { name: "Ver perfil" }), 12);
      expect(within(side()).getByRole("heading", { name: "Perfil" })).toBeTruthy();
    };
    await click(chat);
    await profile();
    expect(r.router.state.location.pathname).toBe(at);
    expect(side().querySelector(".call-page__profile")?.textContent).toContain("Ada");
    for (const name of ["Silenciar", "Sair"])
      expect(within(stage()).getByRole("button", { name }).closest("[inert]")).toBeNull();
    expect(chat.getAttribute("aria-pressed")).toBe("false");
    await click(chat);
    expect(chat.getAttribute("aria-pressed")).toBe("true");
    expect(within(side()).getByRole("heading", { level: 2 }).textContent).toBe("Chat");
    // Asked for again, it opens: the Chat press before it closes only the page it was made on.
    await profile();
    await act(async () => void fireEvent.keyDown(window, { key: "Escape" }));
    await settle(4);
    expect(within(side()).getByRole("heading", { level: 2 }).textContent).toBe("Chat");
  });

  test("another agent's profile over one with unsaved edits asks first, and keeps them", async () => {
    await open(withCall(seedState(), {}, [ADA_ID, ATLAS_ID]));
    await click(screen().getByRole("button", { name: "Entrar" }));
    const side = () => callPage().getByRole("complementary", { name: "Ao lado da chamada" });
    const profile = async (name: string) => {
      const menu = await openMenu(`Ações para ${name}`);
      await click(within(menu).getByRole("menuitem", { name: "Ver perfil" }), 12);
    };
    await profile("Ada");
    const tab = within(side()).getByRole("tab", { name: /Instruções/ });
    await act(async () => fireEvent.mouseDown(tab, { button: 0 }));
    await settle(6);
    const words = () => within(side()).getByRole("textbox", { name: "Instruções" }) as HTMLTextAreaElement;
    await act(async () => fireEvent.change(words(), { target: { value: "Outra coisa." } }));
    await profile("Atlas");
    const ask = () => screen().getByRole("dialog", { name: "Sair sem salvar?" });
    await click(within(ask()).getByRole("button", { name: "Continuar editando" }));
    expect(words().value).toBe("Outra coisa.");
    // Asked again, and let go of: the next one opens.
    await profile("Atlas");
    await click(within(ask()).getByRole("button", { name: "Descartar e sair" }));
    await profile("Atlas");
    expect(side().querySelector(".call-page__profile")?.textContent).toContain("Atlas");
  });

  test("a profile's unsaved edits beside a call: the focus view leaves them alone, Back and the call ending ask first", async () => {
    const state = withCall(seedState());
    const { router, sockets } = await open(state);
    await act(async () => sockets.last().open());
    await click(screen().getByRole("button", { name: "Entrar" }));
    const menu = await openMenu("Ações para Ada");
    await click(within(menu).getByRole("menuitem", { name: "Ver perfil" }), 12);
    await act(async () => fireEvent.mouseDown(screen().getByRole("tab", { name: /Instruções/ }), { button: 0 }));
    await settle(6);
    const words = () => screen().getByRole("textbox", { name: "Instruções" }) as HTMLTextAreaElement;
    await act(async () => fireEvent.change(words(), { target: { value: "Outra coisa." } }));
    const ask = () => screen().queryByRole("dialog", { name: "Sair sem salvar?" });
    const keep = async () => {
      await click(within(ask() as HTMLElement).getByRole("button", { name: "Continuar editando" }), 6);
      expect(ask() === null).toBe(true);
      expect(words().value).toBe("Outra coisa.");
    };
    // Nothing closes: nothing to ask.
    await click(callPage().getByRole("button", { name: "Modo foco" }));
    expect(ask() === null).toBe(true);
    expect(router.state.location.search).toMatchObject({ focus: true });
    await act(
      async () =>
        void router.navigate({ to: "/org/$orgId/c/$channelId", params: { orgId: ORG_ID, channelId: GENERAL_ID } }),
    );
    await settle(6);
    await keep();
    const call = state.voiceCalls?.live[0];
    if (!call) throw new Error("no call");
    const ended = { ...call, state: "ended" as const, endedAt: NOW.toISOString(), endReason: "empty" as const };
    call.state = "ended";
    const event = { type: "call.ended", channelId: ENG_ID, call: ended };
    await act(async () => sockets.last().push({ type: "event", channelId: ENG_ID, event }));
    await settle(8);
    await keep();
    expect(screen().getByText("A chamada terminou.")).toBeTruthy();
    // Let go of, the page goes on to its conversation as it does with nothing unsaved.
    await click(
      within(screen().getByRole("complementary", { name: "Ao lado da chamada" })).getByRole("button", {
        name: "Fechar",
      }),
    );
    await click(within(ask() as HTMLElement).getByRole("button", { name: "Descartar e sair" }), 12);
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/c/${ENG_ID}`);
  });

  test("someone the workspace's lists don't have yet: a bar where the name goes, never a made-up name", async () => {
    const state = withCall(seedState());
    const id = "0190f000-0000-7000-8000-0000000000ff";
    const coming = "0190f000-0000-7000-8000-0000000000fe";
    state.voiceCalls?.live[0]?.participants.push(
      { kind: "agent", id, state: "in", voice: "on" },
      { kind: "agent", id: coming, state: "joining", voice: "on" },
      { kind: "person", id: "u-new", state: "in", voice: null },
    );
    await open(state);
    await click(screen().getByRole("button", { name: "Entrar" }));
    for (const identity of [`a:${id}`, `a:${coming}`, "u:u-new"]) {
      const tile = stage().querySelector(`[data-call-identity="${identity}"] .ac-call-tile`);
      expect(tile?.querySelector(".ac-call-tile__name .ac-skeleton")).not.toBeNull();
      expect(tile?.textContent).toBe(identity === `a:${coming}` ? "Chamando" : "");
    }
  });

  test("the sidebar's roster: before I join, each one's marks as their device told the server; in the call, the room's and who speaks", async () => {
    const state = withCall(seedState(), { speaking: [`a:${ADA_ID}`], micOff: ["u:u-walter"], screens: ["u:u-walter"] });
    state.voiceCalls?.live[0]?.participants.push({
      kind: "person",
      id: "u-joao",
      state: "in",
      voice: null,
      micOn: false,
      cameraOn: true,
      screenOn: true,
    });
    await open(state);
    const roster = () => document.querySelector<HTMLElement>(".voice-roster");
    const row = (name: string) =>
      [...(roster()?.querySelectorAll<HTMLElement>(".voice-roster__row") ?? [])].find((r) =>
        r.textContent?.includes(name),
      );
    // Not in the call: what João's device told the server still shows, as Discord's sidebar does.
    const joao = row("João");
    if (!joao) throw new Error("no row for João");
    expect(within(joao).getByRole("img", { name: "Microfone desligado" })).toBeTruthy();
    expect(within(joao).getByRole("img", { name: "Compartilhando a tela" })).toBeTruthy();
    expect(within(joao).getByRole("img", { name: "Câmera ligada" })).toBeTruthy();
    expect(row("Ada")?.querySelector(".voice-roster__marks")).toBeNull();
    await click(screen().getByRole("button", { name: "Entrar" }));
    // Joined, this tab tells the server its own microphone, camera and screen.
    expect(state.calls.find((c) => c.method === "calls.marks")?.args).toEqual([
      "call-eng",
      { micOn: true, cameraOn: false, screenOn: false },
    ]);
    const me = row("Walter");
    if (!me) throw new Error("no row for me");
    expect(within(me).getByRole("img", { name: "Microfone desligado" })).toBeTruthy();
    expect(within(me).getByRole("img", { name: "Compartilhando a tela" })).toBeTruthy();
    // The microphone sits in the slot at the row's end; the rest come before it.
    expect(me.querySelector(".voice-roster__voice [data-mark='micOff']")).not.toBeNull();
    const ada = row("Ada");
    expect(ada?.hasAttribute("data-speaking")).toBe(true);
    expect(ada?.querySelector(".voice-roster__face [data-speaking]")).not.toBeNull();
    // Nothing to mark: the slot is still there, empty, so a mark coming never moves the name.
    expect(ada?.querySelector(".voice-roster__voice")?.childElementCount).toBe(0);
    expect(me.hasAttribute("data-speaking")).toBe(false);
  });

  test("an agent in the call reads as there in the sidebar, even with no AI of this person's to think with", async () => {
    const state = withCall(seedState());
    state.aiStatus = { any: true, agents: state.agents.map((a) => ({ agentId: a.id, state: "no_ai" as const })) };
    await open(state);
    const presence = (id: string) =>
      document.querySelector<HTMLElement>(`nav a[href$="/dm/agent/${id}"]`)?.getAttribute("data-presence");
    expect(presence(ADA_ID)).toBe("online");
    expect(presence(ATLAS_ID)).toBe("offline");
  });

  test("a tile's name carries a camera mark while that camera is on, never while it is off", async () => {
    const room = { camera: ["u:u-joao"], micOff: ["u:u-joao"], cameraOff: [`a:${ATLAS_ID}`] };
    await open(withCall(seedState(), room, [ADA_ID, ATLAS_ID], ["u-joao"]));
    await click(screen().getByRole("button", { name: "Entrar" }));
    const tile = (identity: string) => {
      const el = stage().querySelector<HTMLElement>(`[data-call-identity="${identity}"] .ac-call-tile__name`);
      if (!el) throw new Error(`no tile for ${identity}`);
      return within(el);
    };
    expect(tile("u:u-joao").getByRole("img", { name: "Câmera ligada" })).toBeTruthy();
    expect(tile("u:u-joao").getByRole("img", { name: "Microfone desligado" })).toBeTruthy();
    // An agent's drawn camera is on by default.
    expect(tile(`a:${ADA_ID}`).getByRole("img", { name: "Câmera ligada" })).toBeTruthy();
    expect(tile(`a:${ATLAS_ID}`).queryByRole("img", { name: "Câmera ligada" })).toBeNull();
    expect(tile("u:u-walter").queryByRole("img", { name: "Câmera ligada" })).toBeNull();
  });

  test("at the month's voice cap: the muted mark tells why and when voice comes back", async () => {
    await open(withCall(seedState(), { capped: true }));
    await click(screen().getByRole("button", { name: "Entrar" }));
    const mark = within(stage()).getByRole("img", { name: /O tempo de voz deste mês acabou/ });
    expect(mark.getAttribute("title")).toContain("Ada continua ouvindo");
    expect(mark.getAttribute("title")).toContain("1 de janeiro");
  });

  /** #eng's call, joined, where Ada's AI can't answer. */
  const withAi = async (ai: CallAgentAi, room: FakeRoom = {}, dress?: (state: State) => void) => {
    const state = withCall(seedState(), room);
    const ada = state.voiceCalls?.live[0]?.participants.find((p) => p.id === ADA_ID);
    if (ada) ada.ai = ai;
    dress?.(state);
    await open(state);
    await click(screen().getByRole("button", { name: "Entrar" }));
    return state;
  };
  const adaTile = () => {
    // Not by role: under an open dialog the page is hidden from the accessibility tree.
    const el = document.querySelector<HTMLElement>(`.call-stage [data-call-identity="a:${ADA_ID}"]`);
    if (!el) throw new Error("no tile for Ada");
    return el;
  };
  const adaOf = (state: State) => {
    const ada = state.agents.find((a) => a.id === ADA_ID);
    if (!ada) throw new Error("no Ada");
    return ada;
  };
  const chips = () => [...adaTile().querySelectorAll(".ac-call-tile__chip")];

  test("an agent whose AI can't answer: one chip in place of Thinking, its microphone off, its way out over the call", async () => {
    const state = await withAi({ code: "no_ai", reason: "no_key" }, { activity: { [`a:${ADA_ID}`]: "thinking" } });
    expect(chips().map((c) => c.textContent)).toEqual(["Sem IA"]);
    expect(adaTile().querySelector(".ac-call-tile__aura")).toBeNull();
    expect(within(adaTile()).getByRole("img", { name: "Microfone desligado" })).toBeTruthy();
    // The people in its call read the same in the sidebar, in the voice slot.
    const mark = document.querySelector(".voice-roster__voice [data-mark='ai']");
    expect(mark && within(mark as HTMLElement).getByRole("img", { name: "Sem IA" })).toBeTruthy();
    await click(within(adaTile()).getByRole("button", { name: /^Sem IA\. Por que Ada/ }));
    const card = screen().getByRole("dialog", { name: /Por que Ada/ });
    expect(card.textContent).toContain("Ada não vai responder");
    await click(within(card).getByRole("button", { name: "Conectar uma IA" }));
    // The existing dialog, and still in the call.
    expect(screen().queryByRole("dialog", { name: /Por que Ada/ })).toBeNull();
    expect(screen().getAllByRole("dialog").length).toBe(1);
    expect(state.calls.some((c) => c.method === "calls.leave")).toBe(false);
    expect(adaTile()).toBeTruthy();
  });

  test("whoever can't fix it reads who can, with no button", async () => {
    await withAi({ code: "no_ai" }, {}, (state) => {
      const mine = state.me?.organizations[0];
      if (mine) Object.assign(mine, { role: "member", permissions: ["read", "talk_to_agents"] });
      const ada = adaOf(state);
      ada.ownerUserId = "u-joao";
      ada.owns = false;
      ada.canManage = false;
    });
    await click(within(adaTile()).getByRole("button", { name: /Por que Ada/ }));
    const card = screen().getByRole("dialog", { name: /Por que Ada/ });
    expect(card.textContent).toContain("Quem conecta a IA de Ada");
    expect(card.textContent).toContain("João");
    expect(within(card).queryByRole("button")).toBeNull();
  });

  test("a limit says when it is back; a cause that is someone else's alone shows nothing here", async () => {
    await withAi({ code: "limit", resetsAt: "2030-01-02T15:00:00.000Z" });
    expect(chips()[0]?.textContent).toMatch(/^Sem limite · volta /);
    cleanup();
    await withAi({ code: "not_yours", people: ["u-joao"] });
    expect(chips()).toEqual([]);
    expect(within(adaTile()).queryByRole("img", { name: "Microfone desligado" })).toBeNull();
    expect(document.querySelector("[data-mark='ai']")).toBeNull();
    cleanup();
    // Mine alone: the chip, but it still talks with the others, so its microphone stays on.
    await withAi({ code: "not_yours", people: ["u-walter"] }, {}, (state) => {
      const ada = adaOf(state);
      ada.brain = { kind: "claude_code", model: null, planOwnerOnly: { ownerUserId: "u-joao", canOpen: false } };
    });
    expect(chips().map((c) => c.textContent)).toEqual(["Não responde a você"]);
    expect(within(adaTile()).queryByRole("img", { name: "Microfone desligado" })).toBeNull();
    await click(within(adaTile()).getByRole("button", { name: /Por que Ada/ }));
    const card = screen().getByRole("dialog", { name: /Por que Ada/ });
    expect(within(card).getByRole("button", { name: /João/ })).toBeTruthy();
  });

  test("out of voice time too: the chip says the AI, the muted mark keeps the voice time's words", async () => {
    await withAi({ code: "failing" }, { capped: true });
    expect(chips().map((c) => c.textContent)).toEqual(["IA sem resposta"]);
    expect(within(adaTile()).getByRole("img", { name: /O tempo de voz deste mês acabou/ })).toBeTruthy();
  });

  test("before the call: an agent with no AI says so where it is invited, and can still be invited", async () => {
    const state = voiceChannel(seedState());
    state.voiceCalls = fakeVoiceCalls({ ownAi: true });
    state.aiStatus = { any: true, agents: [{ agentId: ATLAS_ID, state: "no_ai" }] };
    await open(state);
    await click(screen().getAllByRole("button", { name: "Iniciar chamada" })[0] as HTMLElement);
    await click(within(stage()).getByRole("button", { name: "Convidar" }));
    const atlas = within(screen().getByRole("dialog", { name: "Convidar para a chamada" })).getByRole("button", {
      name: /Atlas/,
    });
    expect(atlas.querySelector(".ac-mediarow__meta")?.textContent).toBe("Sem IA");
    await click(atlas);
    expect(state.calls.some((c) => c.method === "calls.inviteAgent" && c.args[1] === ATLAS_ID)).toBe(true);
  });

  test("the call's page: an agent that can't answer says why in the people list, its details a press away", async () => {
    await withAi({ code: "no_ai" });
    await click(callPage().getByRole("button", { name: "Pessoas" }));
    const side = callPage().getByRole("complementary", { name: "Ao lado da chamada" });
    await click(within(side).getByRole("button", { name: /^Sem IA/ }));
    expect(
      within(screen().getByRole("dialog", { name: /^Sem IA/ })).getByRole("button", { name: "Conectar uma IA" }),
    ).toBeTruthy();
  });

  test("an agent's DM: the call button says why it won't answer, and still calls", async () => {
    const state = seedState();
    seedDm(state, { type: "agent", id: ADA_ID });
    state.voiceCalls = fakeVoiceCalls({ ownAi: true });
    state.aiStatus = { any: true, agents: [{ agentId: ADA_ID, state: "no_ai" }] };
    await renderApp(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, { api: createFakeApi(state) });
    await settle(8);
    await click(screen().getByRole("button", { name: "Ligar para Ada: Sem IA" }));
    expect(state.calls.some((c) => c.method === "calls.start")).toBe(true);
  });

  test("where the server's own AI speaks in calls, an agent with no AI answers there: nothing says it won't", async () => {
    const state = seedState();
    seedDm(state, { type: "agent", id: ADA_ID });
    state.voiceCalls = fakeVoiceCalls();
    state.aiStatus = { any: true, agents: [{ agentId: ADA_ID, state: "no_ai" }] };
    await renderApp(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, { api: createFakeApi(state) });
    await settle(8);
    expect(screen().getByRole("button", { name: "Ligar para Ada" })).toBeTruthy();
  });

  test("an agent waiting for its voice reads as ringing, never as full", async () => {
    const state = withCall(seedState());
    const call = state.voiceCalls?.live[0];
    call?.participants.push({ kind: "agent", id: ATLAS_ID, state: "joining", voice: "on" });
    await open(state);
    await click(screen().getByRole("button", { name: "Entrar" }));
    expect(stage().querySelector(`[data-call-identity="a:${ATLAS_ID}"]`)?.textContent).toContain("Chamando");
  });

  test("an agent sharing its screen: its camera stays while the screen opens, never a dark tile; sharing mine says agents see it", async () => {
    FakeRfb.held = [];
    const devices = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getDisplayMedia: () => {} } });
    try {
      const api = createFakeApi(withCall(seedState(), { screens: [`a:${ADA_ID}`] }));
      fakeBrowserOf.get(api)?.desktops.set(ADA_ID, { available: true, reason: null, running: true });
      // The screen's socket never connects here: what opens is the point, not the stream.
      const realtime = fakeSockets();
      const screens: string[] = [];
      const createSocket: SocketFactory = (url) => {
        if (!url.includes("/api/desktop")) return realtime.factory(url);
        screens.push(url);
        return { addEventListener() {}, close() {}, binaryType: "blob" } as unknown as ReturnType<SocketFactory>;
      };
      await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api, createSocket });
      await settle(6);
      await click(screen().getByRole("button", { name: "Entrar" }));
      await settle(8);
      const tile = stage().querySelector(`[data-call-identity="a:${ADA_ID}"]`);
      expect(tile?.textContent).toContain("Abrindo a tela");
      expect(tile?.textContent).not.toContain("Compartilhando a tela");
      // Still opening (its socket never connects here): the camera in front, the screen mounted behind it.
      expect(within(tile as HTMLElement).getByRole("img", { name: /Câmera de Ada/ })).toBeTruthy();
      const view = tile?.querySelector(".call-tile-stack__screen[data-behind] .dsk-screen");
      expect(view).toBeTruthy();
      expect(tile?.querySelector(".ac-call-tile__face")).toBeNull();
      // Watch only, as a browser card's view: never control, never a wake.
      expect(screens.some((u) => u.includes(ADA_ID) && u.includes("mode=watch") && u.includes("preview"))).toBe(true);
      expect(within(stage()).getByRole("button", { name: /os agentes da chamada também veem/ })).toBeTruthy();
      // The same view wherever its tile goes, its camera off too: one mounted again would connect again.
      const opened = screens.length;
      await click(within(stage()).getByRole("button", { name: "Fixar Você para mim" }));
      expect(stage().querySelector('[data-call-identity="u:u-walter"][data-main]')).not.toBeNull();
      const menu = await openMenu("Ações para Ada");
      await click(within(menu).getByRole("menuitem", { name: "Desligar a câmera de Ada" }));
      await click(within(stage()).getByRole("button", { name: "Fixar Ada para mim" }));
      expect(stage().querySelector("[data-call-identity][data-main] .dsk-screen")).toBe(view as Element);
      expect(screens).toHaveLength(opened);
    } finally {
      if (devices) Object.defineProperty(navigator, "mediaDevices", devices);
      else Reflect.deleteProperty(navigator, "mediaDevices");
    }
  });

  test("an agent's screen this person can't watch leaves its camera on, with the screen still trying out of sight", async () => {
    await open(withCall(seedState(), { screens: [`a:${ADA_ID}`] }));
    await click(screen().getByRole("button", { name: "Entrar" }));
    await settle(8);
    const tile = stage().querySelector(`[data-call-identity="a:${ADA_ID}"]`) as HTMLElement;
    // Never what looks like its camera going off, nor "sharing" over a screen nobody sees.
    expect(within(tile).getByRole("img", { name: /Câmera de Ada/ })).toBeTruthy();
    expect(tile.textContent).not.toMatch(/Compartilhando a tela|Abrindo a tela/);
    expect(
      tile.querySelector(".ac-call-tile__video:not([data-hidden]) .call-tile-stack__screen[data-behind] .dsk-screen"),
    ).not.toBeNull();
    expect(tile.querySelector(".ac-call-tile__face")).toBeNull();
  });

  test("an agent's screen that can't show, with its camera off, leaves its face", async () => {
    await open(withCall(seedState(), { screens: [`a:${ADA_ID}`], cameraOff: [`a:${ADA_ID}`] }));
    await click(screen().getByRole("button", { name: "Entrar" }));
    await settle(8);
    const tile = stage().querySelector(`[data-call-identity="a:${ADA_ID}"]`);
    expect(tile?.querySelector(".ac-call-tile__video[data-hidden] .dsk-screen")).not.toBeNull();
    expect(tile?.querySelector(".ac-call-tile__face")).not.toBeNull();
  });

  /** A browser with two cameras (named, as after the camera was allowed) that can cut a person out. */
  const withCameras = () => {
    const devices = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");
    Object.defineProperty(window, "WebGL2RenderingContext", { configurable: true, value: function WebGL2() {} });
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: () => {},
        enumerateDevices: async () => [
          { kind: "videoinput", deviceId: "cam-built-in", label: "Built-in camera" },
          { kind: "videoinput", deviceId: "cam-desk", label: "Desk camera" },
          { kind: "audioinput", deviceId: "mic-1", label: "Microphone" },
        ],
        addEventListener: () => {},
        removeEventListener: () => {},
      },
    });
    return () => {
      if (devices) Object.defineProperty(navigator, "mediaDevices", devices);
      else Reflect.deleteProperty(navigator, "mediaDevices");
      Reflect.deleteProperty(window, "WebGL2RenderingContext");
      localStorage.removeItem("agentes.call.background");
      localStorage.removeItem("agentes.call.camera");
    };
  };
  const cameraPanel = async () => {
    await click(within(stage()).getByRole("button", { name: "Configurações da câmera" }));
    return screen().getByRole("dialog", { name: "Configurações da câmera" });
  };

  test("the camera's chevron opens its panel: my preview for me alone, which camera, and the backgrounds", async () => {
    const restore = withCameras();
    try {
      const state = withCall(seedState());
      await open(state);
      await click(screen().getByRole("button", { name: "Entrar" }));
      // The camera and its chevron are one split control; the old background button is gone.
      const split = [...stage().querySelectorAll(".ac-call-controls__split")].find((s) =>
        s.querySelector('[aria-label="Desligar câmera"]'),
      );
      expect(split?.querySelector('[aria-label="Configurações da câmera"]')).not.toBeNull();
      expect(within(stage()).queryByRole("button", { name: "Fundo" })).toBeNull();
      const panel = await cameraPanel();
      // Camera off: a preview of this device's own that nothing sends, said over it.
      expect(state.voiceCalls?.room?.previews).toHaveLength(1);
      expect(panel.textContent).toContain("Só você vê isto");
      expect(panel.querySelector("video")).toBe(state.voiceCalls?.room?.previews?.[0] ?? null);
      // The two blurs show my own camera, not one of the pictures.
      for (const name of ["Desfocar um pouco", "Desfocar muito"]) {
        const tile = within(panel).getByRole("button", { name });
        expect(tile.querySelector("canvas")).toBeNull();
        expect(tile.querySelector("video")?.dataset.shows).toBe(`u:${state.me?.user.id} plain`);
      }
      await pick(within(panel).getByRole("combobox", { name: "Câmera" }), "Desk camera");
      expect(state.voiceCalls?.room?.cameras).toEqual(["cam-desk"]);
      expect(localStorage.getItem("agentes.call.camera")).toBe("cam-desk");
      expect(within(panel).getByRole("button", { name: "Nenhum" }).getAttribute("aria-pressed")).toBe("true");
      await click(within(panel).getByRole("button", { name: "Desfocar muito" }));
      expect(state.voiceCalls?.room?.backgrounds).toEqual(["blur-strong"]);
      expect(within(panel).getByRole("button", { name: "Desfocar muito" }).getAttribute("aria-pressed")).toBe("true");
      expect(localStorage.getItem("agentes.call.background")).toBe("blur-strong");
      // Closed, the preview lets the camera go.
      await act(async () => fireEvent.keyDown(panel, { key: "Escape" }));
      await settle(4);
      expect(state.voiceCalls?.room?.previews).toEqual([]);
    } finally {
      restore();
    }
  });

  test("a call ringing while the panel is open never reopens its preview", async () => {
    const restore = withCameras();
    try {
      const state = withCall(seedState());
      const sockets = fakeSockets();
      await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state), createSocket: sockets.factory });
      await settle(6);
      await click(screen().getByRole("button", { name: "Entrar" }));
      await cameraPanel();
      expect(state.voiceCalls?.room?.previewsOpened).toBe(1);
      const socket = sockets.sockets.find((s) => s.url.includes("/api/ws")) ?? sockets.last();
      await act(async () => socket.open());
      const ring = {
        type: "call.ringing",
        callId: "call-x",
        channelId: GENERAL_ID,
        from: { kind: "agent", id: ATLAS_ID },
      };
      await act(async () => socket.push({ type: "event", scope: "user", event: ring }));
      await settle(6);
      expect(state.voiceCalls?.room?.previewsOpened).toBe(1);
    } finally {
      restore();
    }
  });

  test("with the camera on the panel shows what the call sends, with no preview of its own", async () => {
    const restore = withCameras();
    try {
      const state = withCall(seedState());
      await open(state);
      await click(screen().getByRole("button", { name: "Entrar" }));
      await click(within(stage()).getByRole("button", { name: "Desligar câmera" }));
      const panel = await cameraPanel();
      expect(state.voiceCalls?.room?.previews ?? []).toHaveLength(0);
      expect(panel.textContent).not.toContain("Só você vê isto");
    } finally {
      restore();
    }
  });

  test("a browser that can't cut a person out says so and keeps the camera as it was", async () => {
    const restore = withCameras();
    try {
      const state = withCall(seedState(), { backgroundFails: true });
      await open(state);
      await click(screen().getByRole("button", { name: "Entrar" }));
      const panel = await cameraPanel();
      await click(within(panel).getByRole("button", { name: "Céu à noite" }));
      expect(screen().getByText(/Este navegador não consegue trocar seu fundo/)).toBeTruthy();
      expect(within(panel).getByRole("button", { name: "Nenhum" }).getAttribute("aria-pressed")).toBe("true");
      expect(localStorage.getItem("agentes.call.background")).toBeNull();
    } finally {
      restore();
    }
  });

  test("a background kept from before that can't start here turns the camera on plain and says so", async () => {
    Object.defineProperty(window, "WebGL2RenderingContext", { configurable: true, value: function WebGL2() {} });
    localStorage.setItem("agentes.call.background", "blur-strong");
    await open(withCall(seedState(), { backgroundFails: true }));
    await click(screen().getByRole("button", { name: "Entrar" }));
    await click(within(stage()).getByRole("button", { name: "Desligar câmera" }));
    expect(screen().getByText(/Este navegador não consegue trocar seu fundo/)).toBeTruthy();
    localStorage.removeItem("agentes.call.background");
    Reflect.deleteProperty(window, "WebGL2RenderingContext");
  });

  test("no camera chevron where the browser has no camera to open", async () => {
    await open(withCall(seedState()));
    await click(screen().getByRole("button", { name: "Entrar" }));
    expect(within(stage()).queryByRole("button", { name: "Configurações da câmera" })).toBeNull();
  });

  test("the header button starts the call; Invite asks the server for an agent", async () => {
    const state = voiceChannel(seedState());
    state.voiceCalls = fakeVoiceCalls();
    await open(state);
    // No call going on: no bar over the conversation, the header's button starts one.
    expect(document.querySelector(".call-strip")).toBeNull();
    await click(screen().getAllByRole("button", { name: "Iniciar chamada" })[0] as HTMLElement);
    expect(state.calls.some((c) => c.method === "calls.start" && c.args[0] === ENG_ID)).toBe(true);
    await click(within(stage()).getByRole("button", { name: "Convidar" }));
    const dialog = screen().getByRole("dialog", { name: "Convidar para a chamada" });
    await click(within(dialog).getByRole("button", { name: /Atlas/ }));
    expect(state.calls.some((c) => c.method === "calls.inviteAgent" && c.args[1] === ATLAS_ID)).toBe(true);
  });

  test("Invite with the channel's members unread says so with Try again, never that everyone is here", async () => {
    const state = voiceChannel(seedState());
    state.voiceCalls = fakeVoiceCalls();
    const api = createFakeApi(state);
    api.chat.members = async () => {
      throw new Error("offline");
    };
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(6);
    await click(screen().getAllByRole("button", { name: "Iniciar chamada" })[0] as HTMLElement);
    await click(within(stage()).getByRole("button", { name: "Convidar" }));
    const dialog = within(screen().getByRole("dialog", { name: "Convidar para a chamada" }));
    expect(dialog.getByRole("button", { name: "Tentar de novo" })).toBeTruthy();
  });

  test("Invite with the agents unread still offers the people, with Try again under them", async () => {
    const state = voiceChannel(seedState());
    state.voiceCalls = fakeVoiceCalls();
    const api = createFakeApi(state);
    api.agents.list = async () => {
      throw new Error("offline");
    };
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(6);
    await click(screen().getAllByRole("button", { name: "Iniciar chamada" })[0] as HTMLElement);
    await click(within(stage()).getByRole("button", { name: "Convidar" }));
    const dialog = within(screen().getByRole("dialog", { name: "Convidar para a chamada" }));
    expect(dialog.getByRole("button", { name: /João/ })).toBeTruthy();
    expect(dialog.getByRole("button", { name: "Tentar de novo" })).toBeTruthy();
  });

  test("Invite has the channel's people too: one rings, shows ringing on the stage, and is no longer offered", async () => {
    const state = voiceChannel(seedState());
    state.voiceCalls = fakeVoiceCalls();
    await open(state);
    await click(screen().getAllByRole("button", { name: "Iniciar chamada" })[0] as HTMLElement);
    await click(within(stage()).getByRole("button", { name: "Convidar" }));
    let dialog = screen().getByRole("dialog", { name: "Convidar para a chamada" });
    // People first, then agents, each under its heading; never me.
    expect([...dialog.querySelectorAll(".call-invite__group")].map((h) => h.textContent)).toEqual([
      "Pessoas",
      "Agentes",
    ]);
    expect(within(dialog).queryByRole("button", { name: /Walter/ })).toBeNull();
    await click(within(dialog).getByRole("button", { name: /João/ }));
    expect(state.calls.some((c) => c.method === "calls.invitePerson" && c.args[1] === "u-joao")).toBe(true);
    expect(screen().queryByRole("dialog", { name: "Convidar para a chamada" })).toBeNull();
    const tile = stage().querySelector<HTMLElement>('[data-call-identity="u:u-joao"]');
    expect(tile?.textContent).toContain("Chamando");
    // Not in the call yet: no microphone to be off.
    expect(tile?.querySelector('[aria-label="Microfone desligado"]')).toBeNull();
    await click(within(stage()).getByRole("button", { name: "Convidar" }));
    dialog = screen().getByRole("dialog", { name: "Convidar para a chamada" });
    // Still listed, last and off, with why.
    const joao = within(dialog).getByRole<HTMLButtonElement>("button", { name: /João/ });
    expect(joao.disabled).toBe(true);
    expect(joao.textContent).toContain("Chamando");
    expect([...dialog.querySelectorAll(".call-invite button")].at(-1)).toBe(joao);
    expect([...dialog.querySelectorAll(".call-invite__group")].map((h) => h.textContent)).toEqual([
      "Agentes",
      "Na chamada",
    ]);
  });

  test("invite an agent: a search over the rows, and the inviting row stays, off, with the loader after its words", async () => {
    const state = voiceChannel(seedState());
    // The worst case the rows must hold: a long name and a long role, whole.
    const like = state.agents.find((a) => a.id === ADA_ID);
    if (like)
      state.agents.push({
        ...like,
        id: "00000000-0000-4000-8000-0000000000d9",
        name: "Maximiliano Bartholomew Fitzgerald",
        handle: "maximiliano",
        role: "Suporte para as contas corporativas na Europa e na Ásia",
      });
    state.voiceCalls = fakeVoiceCalls();
    const api = createFakeApi(state);
    let answer = () => {};
    const invited = api.calls.inviteAgent;
    api.calls.inviteAgent = (...args) =>
      new Promise((ok) => {
        answer = () => ok(invited(...args));
      });
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(6);
    await click(screen().getAllByRole("button", { name: "Iniciar chamada" })[0] as HTMLElement);
    await click(within(stage()).getByRole("button", { name: "Convidar" }));
    const dialog = screen().getByRole("dialog", { name: "Convidar para a chamada" });
    const search = within(dialog).getByRole("searchbox", { name: "Buscar pessoas e agentes" });
    await act(async () => fireEvent.change(search, { target: { value: "atl" } }));
    expect(within(dialog).queryByRole("button", { name: /Ada/ })).toBeNull();
    await act(async () => fireEvent.change(search, { target: { value: "" } }));
    const atlas = within(dialog).getByRole("button", { name: /Atlas/ });
    const ada = within(dialog).getByRole("button", { name: /Ada/ });
    const slot = atlas.querySelector(".ac-mediarow__busy");
    // On the head's first line, out of its flow, standing in the room the row's end column keeps: a long role can't
    // push it onto a line of its own.
    expect(slot?.parentElement?.classList.contains("ac-mediarow__head")).toBe(true);
    expect(atlas.lastElementChild?.classList.contains("ac-mediarow__end")).toBe(true);
    expect(slot?.childElementCount).toBe(0);
    await click(atlas);
    // The same row, off, its loader in the room it kept; the other rows off with it.
    expect(within(dialog).getByRole("button", { name: /Atlas/ })).toBe(atlas);
    expect(atlas.getAttribute("aria-busy")).toBe("true");
    expect(atlas.querySelector(".ac-mediarow__busy")).toBe(slot);
    expect(slot?.childElementCount).toBe(1);
    expect(atlas.closest("fieldset")?.disabled).toBe(true);
    expect(ada.getAttribute("aria-busy")).toBeNull();
    await act(async () => answer());
    await settle(6);
    expect(screen().queryByRole("dialog", { name: "Convidar para a chamada" })).toBeNull();
  });

  test("back in its conversation: a bar with who is in the call, and its controls and Open in one row", async () => {
    const state = withCall(seedState(), { speaking: [`a:${ADA_ID}`] });
    const eng = state.channels.find((c) => c.id === ENG_ID);
    if (eng) eng.voice = false;
    await open(state);
    await click(screen().getByRole("button", { name: "Entrar" }));
    await toEng();
    const bar = document.querySelector<HTMLElement>(".call-strip[data-channel]");
    if (!bar) throw new Error("no call bar");
    // The kit's face pile: each face over the one before it.
    const faces = [...bar.querySelectorAll<HTMLElement>(".call-strip__faces.ac-avatar-stack > .ac-avatar")];
    expect(faces).toHaveLength(2);
    expect(bar.querySelector(".call-strip__who b")?.textContent).toBe("2 na chamada");
    const speaking = faces.filter((f) => f.dataset.speaking !== undefined);
    expect(speaking.map((f) => f.getAttribute("aria-label"))).toEqual(["Ada"]);
    // The kit lays out its controls and what sits after leave in one row, icons only.
    const row = bar.querySelector(".ac-call-controls--sm .ac-call-controls__row");
    for (const name of ["Silenciar", "Desligar câmera", "Levantar a mão", "Sair", "Abrir a chamada"])
      expect(row?.contains(within(bar).getByRole("button", { name }))).toBe(true);
    expect(bar.querySelector(".ac-btn__label")).toBeNull();
    await click(within(bar).getByRole("button", { name: "Abrir a chamada" }));
    expect(stage().textContent).toContain("Ada");
  });

  test("while the call connects, the bar says Connecting alone, never 0 in the call", async () => {
    const state = seedState();
    state.voiceCalls = fakeVoiceCalls({ room: { hang: true } });
    await open(state);
    await click(screen().getAllByRole("button", { name: "Iniciar chamada" })[0] as HTMLElement);
    const bar = document.querySelector<HTMLElement>(".call-strip[data-channel]");
    if (!bar) throw new Error("no call bar");
    expect(bar.textContent).toContain("Conectando");
    expect(bar.textContent).not.toContain("0 na chamada");
    expect(bar.querySelector(".call-strip__who b")).toBeNull();
  });

  test("while the call connects, the stage holds my tile and who is in the call, each saying so, never a bare page", async () => {
    const state = withCall(seedState(), { hang: true });
    await open(state);
    await click(screen().getByRole("button", { name: "Entrar" }));
    const tiles = [...stage().querySelectorAll<HTMLElement>("[data-call-identity]")];
    expect(tiles.map((el) => el.dataset.callIdentity)).toEqual([`u:${state.me?.user.id}`, `a:${ADA_ID}`]);
    for (const tile of tiles)
      expect(tile.querySelector('.ac-call-tile__dropped[aria-label="Conectando"]')).not.toBeNull();
    expect(callPage().getByRole("status").textContent).toBe("Conectando");
  });

  test("the microphone's chevron: which microphone with its level, which speaker, and noise suppression", async () => {
    const state = withCall(seedState());
    await open(state);
    await click(screen().getByRole("button", { name: "Entrar" }));
    const split = [...stage().querySelectorAll(".ac-call-controls__split")].find((s) =>
      s.querySelector('[aria-label="Silenciar"]'),
    );
    const chevron = split?.querySelector<HTMLElement>('[aria-label="Configurações do microfone"]');
    if (!chevron) throw new Error("no microphone chevron");
    await click(chevron);
    const panel = document.querySelector<HTMLElement>(".call-mic");
    if (!panel) throw new Error("no microphone panel");
    expect(within(panel).getByRole("combobox", { name: "Dispositivo de entrada" })).toBeTruthy();
    expect(within(panel).getByRole("img", { name: "Nível do microfone" })).toBeTruthy();
    await click(within(panel).getByRole("radio", { name: "Desligada" }));
    expect(state.voiceCalls?.room?.noises).toEqual(["off"]);
    expect(JSON.parse(localStorage.getItem("agentes.call.audio") ?? "{}").noise).toBe("off");
    localStorage.removeItem("agentes.call.audio");
  });

  test("strong noise suppression kept from before that can't start here falls back to standard, kept so, said once", async () => {
    localStorage.setItem("agentes.call.audio", JSON.stringify({ noise: "strong" }));
    const state = withCall(seedState());
    await open(state);
    await click(screen().getByRole("button", { name: "Entrar" }));
    const room = fakeMediaRooms.at(-1);
    if (!room) throw new Error("no room");
    await act(async () => room.noiseFellBack());
    expect(screen().getAllByText("A supressão forte de ruído não funciona aqui. A chamada usa a padrão.")).toHaveLength(
      1,
    );
    expect(JSON.parse(localStorage.getItem("agentes.call.audio") ?? "{}").noise).toBe("standard");
    const split = [...stage().querySelectorAll(".ac-call-controls__split")].find((s) =>
      s.querySelector('[aria-label="Silenciar"]'),
    );
    const chevron = split?.querySelector<HTMLElement>('[aria-label="Configurações do microfone"]');
    if (!chevron) throw new Error("no microphone chevron");
    await click(chevron);
    const panel = document.querySelector<HTMLElement>(".call-mic");
    if (!panel) throw new Error("no microphone panel");
    expect(within(panel).getByRole("radio", { name: "Padrão" }).getAttribute("aria-checked")).toBe("true");
    localStorage.removeItem("agentes.call.audio");
  });

  test("talking while muted says so with Unmute; my tile says when my connection is weak or my camera reaches nobody", async () => {
    const state = withCall(seedState());
    await open(state);
    await click(screen().getByRole("button", { name: "Entrar" }));
    await click(within(stage()).getByRole("button", { name: "Silenciar" }));
    const room = fakeMediaRooms.at(-1);
    if (!room) throw new Error("no room");
    await act(async () => room.mutedSpeech());
    await settle(2);
    await click(screen().getByRole("button", { name: "Ligar microfone" }));
    expect(state.voiceCalls?.room?.mics?.at(-1)).toBe(true);
    const mine = () => stage().querySelector<HTMLElement>(`[data-call-identity="u:${state.me?.user.id}"]`);
    await act(async () => room.link({ poor: true, cameraStuck: false }));
    expect(mine()?.querySelector(".ac-call-tile__chip")?.textContent).toBe("Conexão instável");
    await click(within(stage()).getByRole("button", { name: "Desligar câmera" }));
    await act(async () => room.link({ poor: true, cameraStuck: true }));
    expect(mine()?.querySelector(".ac-call-tile__chip")?.textContent).toBe("Os outros não veem sua câmera");
    await act(async () => room.link({ poor: false, cameraStuck: false }));
    expect(mine()?.querySelector(".ac-call-tile__chip")).toBeNull();
  });

  test("someone on a weak connection has the mark by their name, unless their tile says Reconnecting already", async () => {
    const state = withCall(
      seedState(),
      { weak: ["u:u-joao", "u:u-bia"], away: ["u:u-bia"] },
      [ADA_ID],
      ["u-joao", "u-bia"],
    );
    await open(state);
    await click(screen().getByRole("button", { name: "Entrar" }));
    const marks = [...stage().querySelectorAll(".ac-call-tile__weak")];
    expect(marks.map((m) => m.closest("[data-call-identity]")?.getAttribute("data-call-identity"))).toEqual([
      "u:u-joao",
    ]);
    expect(marks[0]?.getAttribute("aria-label")).toMatch(/^A conexão de .+ está instável$/);
  });

  test("someone whose connection dropped says Reconnecting on their tile, and nobody else", async () => {
    const state = withCall(seedState(), { away: ["u:u-joao"] }, [ADA_ID], ["u-joao"]);
    await open(state);
    await click(screen().getByRole("button", { name: "Entrar" }));
    const dropped = (who: string) =>
      stage().querySelector(`[data-call-identity="${who}"] .ac-call-tile__dropped[aria-label="Reconectando"]`);
    expect(dropped("u:u-joao")).not.toBeNull();
    expect(dropped(`a:${ADA_ID}`)).toBeNull();
    expect(dropped(`u:${state.me?.user.id}`)).toBeNull();
  });

  test("a microphone nobody hears says so over the call, with the microphones to pick from, until it is heard or put away", async () => {
    const state = withCall(seedState());
    await open(state);
    await click(screen().getByRole("button", { name: "Entrar" }));
    const room = fakeMediaRooms.at(-1);
    if (!room) throw new Error("no room");
    const notice = () => stage().querySelector<HTMLElement>(".call-notice");
    expect(notice()).toBeNull();
    await act(async () => room.micTrouble("silent"));
    expect(within(notice() as HTMLElement).getByText("Não estamos ouvindo seu microfone.")).toBeTruthy();
    expect(within(notice() as HTMLElement).getByRole("combobox", { name: "Dispositivo de entrada" })).toBeTruthy();
    await act(async () => room.micTrouble(null));
    expect(notice()).toBeNull();
    await act(async () => room.micTrouble("faint"));
    expect(notice()?.textContent).toContain("Seu microfone está muito baixo.");
    await click(within(notice() as HTMLElement).getByRole("button", { name: "Fechar" }));
    expect(notice()).toBeNull();
    // Reading another page, the small window's bar says it.
    await act(async () => room.micTrouble("silent"));
    await click(document.querySelector<HTMLElement>(`nav a[href$="/c/${GENERAL_ID}"]`) as HTMLElement);
    expect(document.querySelector(".call-mini")?.textContent).toContain("Não estamos ouvindo seu microfone.");
  });

  test("away from the call: the small window's bar is where and how long, one group of mic, camera and hand, and Leave; Back sits in its corner", async () => {
    const state = withCall(seedState());
    const eng = state.channels.find((c) => c.id === ENG_ID);
    if (eng) eng.voice = false;
    await open(state);
    await click(screen().getByRole("button", { name: "Entrar" }));
    const nav = screen().getByRole("navigation", { name: "Navegação do workspace" });
    await click(within(nav).getByRole("link", { name: /general/ }));
    const mini = document.querySelector<HTMLElement>(".call-mini");
    if (!mini) throw new Error("no small window");
    expect(mini.querySelector(".ac-call-controls__start .call-mini__who b")?.textContent).toBe("eng");
    const group = mini.querySelector(".ac-call-controls__main");
    for (const name of ["Silenciar", "Desligar câmera", "Levantar a mão"])
      expect(group?.contains(within(mini).getByRole("button", { name }))).toBe(true);
    expect(
      mini.querySelector(".ac-call-controls__end")?.contains(within(mini).getByRole("button", { name: "Sair" })),
    ).toBe(true);
    const back = within(mini).getByRole("button", { name: "Voltar para a chamada" });
    expect(mini.querySelector(".call-mini__corner")?.contains(back)).toBe(true);
    await click(back);
    expect(stage().textContent).toContain("Ada");
    expect(document.querySelector(".call-mini")).toBeNull();
  });

  test("the small window shows who speaks, is dragged anywhere and pulls to the nearer side when let go", async () => {
    const state = withCall(seedState(), { speakingLater: [`a:${ATLAS_ID}`] }, [ADA_ID, ATLAS_ID]);
    const eng = state.channels.find((c) => c.id === ENG_ID);
    if (eng) eng.voice = false;
    await open(state);
    await click(screen().getByRole("button", { name: "Entrar" }));
    const nav = screen().getByRole("navigation", { name: "Navegação do workspace" });
    await click(within(nav).getByRole("link", { name: /general/ }));
    const mini = document.querySelector<HTMLElement>(".call-mini");
    if (!mini) throw new Error("no small window");
    // At its default size one face shows: Atlas, who speaks, not Ada who joined first.
    const tiles = [...mini.querySelectorAll<HTMLElement>("[data-call-identity]")];
    expect(tiles.map((el) => el.dataset.callIdentity)).toEqual([`a:${ATLAS_ID}`]);
    // Starts in the bottom right corner; dragged to the left half and let go, it pulls to the left edge.
    expect(Number.parseFloat(mini.style.left)).toBeGreaterThan(window.innerWidth / 2);
    const startLeft = mini.style.left;
    const tile = mini.querySelector("[data-call-identity]");
    await act(async () => {
      fireEvent.pointerDown(mini, { button: 0, clientX: 900, clientY: 600, pointerId: 1 });
      fireEvent.pointerMove(mini, { clientX: 300, clientY: 400, pointerId: 1 });
    });
    // While dragged it moves by a transform alone: nothing in it is drawn again for each move.
    expect(mini.style.left).toBe(startLeft);
    expect(mini.style.transform).toBe("translate(-600px, -200px)");
    expect(mini.querySelector("[data-call-identity]")).toBe(tile);
    await act(async () => {
      fireEvent.pointerUp(mini, { clientX: 300, clientY: 400, pointerId: 1 });
    });
    expect(mini.style.transform).toBe("");
    await settle(2);
    expect(mini.style.left).toBe("16px");
    expect(JSON.parse(localStorage.getItem("agentes.call.mini") ?? "{}").x).toBe(16);
    // Nudged along the left edge, it pulls back to the same edge, not left where it was let go.
    await act(async () => {
      fireEvent.pointerDown(mini, { button: 0, clientX: 100, clientY: 400, pointerId: 1 });
      fireEvent.pointerMove(mini, { clientX: 130, clientY: 300, pointerId: 1 });
      fireEvent.pointerUp(mini, { clientX: 130, clientY: 300, pointerId: 1 });
    });
    await settle(2);
    const kept = JSON.parse(localStorage.getItem("agentes.call.mini") ?? "{}");
    expect(mini.style.left).toBe("16px");
    expect(mini.style.top).toBe(`${kept.y}px`);
    localStorage.removeItem("agentes.call.mini");
  });

  test("a join that never finishes can be left from the call's page, and its seat goes", async () => {
    const room: FakeRoom = { hang: true };
    const state = withCall(seedState(), room);
    await open(state);
    await click(screen().getByRole("button", { name: "Entrar" }));
    expect(room.signal?.aborted).toBe(false);
    const leave = within(stage()).getByRole("button", { name: "Sair" }) as HTMLButtonElement;
    expect(leave.disabled).toBe(false);
    expect((within(stage()).getByRole("button", { name: "Silenciar" }) as HTMLButtonElement).disabled).toBe(true);
    await click(leave);
    // The media still connecting is told, so its microphone closes with it.
    expect(room.signal?.aborted).toBe(true);
    expect(state.calls.filter((c) => c.method === "calls.leave")).toHaveLength(1);
    expect(conversation().getByRole("button", { name: "Entrar" })).toBeTruthy();
  });

  test("leaving before the server answered the join lets its seat go once it does", async () => {
    const state = withCall(seedState());
    const api = createFakeApi(state);
    const start = api.calls.start;
    let answer = () => {};
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    api.calls.start = async (...args) => {
      await held;
      return start(...args);
    };
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(6);
    const rooms = fakeMediaRooms.length;
    await click(screen().getByRole("button", { name: "Entrar" }));
    await click(within(stage()).getByRole("button", { name: "Sair" }));
    await act(async () => answer());
    await settle(8);
    expect(fakeMediaRooms).toHaveLength(rooms);
    expect(state.calls.some((c) => c.method === "calls.leave")).toBe(true);
    expect(document.querySelector("main.call-page")).toBeNull();
  });

  test("my microphone opens while the server starts the call, and closes at once when that fails or I leave", async () => {
    const devices = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");
    const peer = Object.getOwnPropertyDescriptor(window, "RTCPeerConnection");
    const opened: { stopped: boolean }[] = [];
    Object.defineProperty(window, "RTCPeerConnection", { configurable: true, value: function Peer() {} });
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: async () => {
          const track = { stopped: false, stop: () => void Object.assign(track, { stopped: true }) };
          opened.push(track);
          return { getAudioTracks: () => [track] };
        },
      },
    });
    try {
      const api = createFakeApi(withCall(seedState()));
      const { start } = api.calls;
      let fail: ((error: Error) => void) | undefined;
      api.calls.start = (...args) => new Promise((_, reject) => (fail = reject)).then(() => start(...args));
      await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
      await settle(6);
      await click(screen().getByRole("button", { name: "Entrar" }));
      expect(opened).toEqual([expect.objectContaining({ stopped: false })]);
      await click(within(stage()).getByRole("button", { name: "Sair" }));
      expect(opened[0]?.stopped).toBe(true);
      await click(screen().getByRole("button", { name: "Entrar" }));
      expect(opened[1]?.stopped).toBe(false);
      await act(async () => fail?.(new Error("down")));
      await settle(4);
      expect(opened.map((t) => t.stopped)).toEqual([true, true]);
    } finally {
      if (devices) Object.defineProperty(navigator, "mediaDevices", devices);
      else Reflect.deleteProperty(navigator, "mediaDevices");
      if (peer) Object.defineProperty(window, "RTCPeerConnection", peer);
      else Reflect.deleteProperty(window, "RTCPeerConnection");
    }
  });

  test("no WebRTC here: the way out is the browser, and the call started on the server is left at once", async () => {
    const state = voiceChannel(seedState());
    state.voiceCalls = fakeVoiceCalls({ room: { fail: "no_webrtc" } });
    await open(state);
    await click(screen().getAllByRole("button", { name: "Iniciar chamada" })[0] as HTMLElement);
    expect(screen().getByRole("alert").textContent).toContain("Abrir no navegador");
    expect(state.calls.some((c) => c.method === "calls.leave")).toBe(true);
  });

  test("my other device is in the call: this one failing to connect leaves the call with it, never takes it away", async () => {
    const seeded = seedState();
    const state = withCall(seeded, { fail: "connect" }, [ADA_ID], [seeded.me?.user.id ?? ""]);
    await open(state);
    await click(screen().getByRole("button", { name: "Entrar" }));
    expect(state.calls.some((c) => c.method === "calls.start")).toBe(true);
    expect(state.calls.some((c) => c.method === "calls.leave")).toBe(false);
  });
});

const recap = (patch: Partial<CallRecapCard> = {}): CallRecapCard => ({
  v: 1,
  callId: "call-eng",
  title: "Standup",
  startedAt: NOW.toISOString(),
  endedAt: new Date(NOW.getTime() + 14 * 60_000).toISOString(),
  durationMs: 14 * 60_000,
  participants: [
    { kind: "person", id: "u-walter", name: "Walter" },
    { kind: "agent", id: ADA_ID, name: "Ada" },
  ],
  actionItems: [
    { id: "i1", text: "Tentar a migração de novo", owner: { kind: "agent", id: ADA_ID }, due: null, taskNumber: null },
  ],
  decisions: ["O lançamento do iOS espera os novos ícones."],
  sections: [{ title: "Deploy", text: "A migração travou a tabela.", atMs: 65_000 }],
  words: 320,
  state: "posted",
  ...patch,
});

const recapMessage = (card: CallRecapCard): Message => ({
  id: "m-recap",
  channelId: ENG_ID,
  threadId: null,
  author: { type: "agent", id: ATLAS_ID },
  body: "Call recap: Standup",
  mentionedAgentIds: [],
  agentRunId: null,
  meta: { bodyCode: "call_recap", bodyParams: { name: "Standup" }, callRecap: card },
  createdAt: new Date(NOW.getTime() + 15 * 60_000).toISOString(),
});

describe("the call's recap", () => {
  test("action items with their owners first, decisions, Make tasks once, and the transcript", async () => {
    const state = seedState();
    state.voiceCalls = fakeVoiceCalls({
      recaps: { "call-eng": recap() },
      transcripts: {
        "call-eng": [
          { speaker: `u:u-walter`, startMs: 0, endMs: 2000, text: "Bom dia.", lang: "pt" },
          { speaker: `a:${ADA_ID}`, startMs: 3000, endMs: 6000, text: "O login foi corrigido.", lang: "pt" },
        ],
      },
    });
    state.messages.push(recapMessage(recap()));
    await open(state);
    const card = screen().getByRole("region", { name: "Abrir o resumo" });
    expect(card.textContent).toContain("Standup terminou");
    expect(card.textContent).toContain("14 minutos");
    expect(card.textContent).toContain("Tentar a migração de novo");
    expect(card.textContent).toContain("O lançamento do iOS espera os novos ícones.");
    // Each item and each decision is its own row in a list (a hairline between rows), the owner in the column after
    // the words.
    const rows = [...card.querySelectorAll(".ac-itemlist > .ac-itemrow")];
    expect(rows.map((r) => r.querySelector(".ac-itemrow__text")?.textContent)).toEqual([
      "Tentar a migração de novo",
      "O lançamento do iOS espera os novos ícones.",
    ]);
    expect(rows[0]?.lastElementChild?.className).toBe("ac-itemrow__by");
    expect(rows[0]?.lastElementChild?.textContent).toContain("Ada");
    await click(within(card).getByRole("button", { name: "Criar tarefas" }));
    expect(state.calls.some((c) => c.method === "calls.makeTasks")).toBe(true);
    await click(within(card).getByRole("button", { name: "Abrir o resumo" }));
    const panel = screen().getByRole("dialog", { name: "Standup" });
    // Kit tabs move on the press, as a pointer does.
    await act(async () => fireEvent.mouseDown(within(panel).getByRole("tab", { name: "Transcrição" }), { button: 0 }));
    await settle(8);
    expect(panel.textContent).toContain("O login foi corrigido.");
  });

  test("a recording under a minute says its seconds, a longer one its minutes", async () => {
    const state = seedState();
    const saved = (id: string, durationMs: number) => ({
      recordingId: id,
      messageId: `m-${id}`,
      artifactId: id,
      durationMs,
    });
    state.messages.push(recapMessage(recap({ recordings: [saved("r1", 22_400), saved("r2", 32 * 60_000)] })));
    await open(state);
    const rows = [...document.querySelectorAll(".call-recap__recording > span")].map((r) => r.textContent);
    expect(rows).toEqual(["Gravada · 22 segundos", "Gravada · 32 minutos"]);
  });

  test("the card is there as the call ends, writing, and fills in where it stands", async () => {
    const state = seedState();
    state.voiceCalls = fakeVoiceCalls();
    const writing = recap({ state: "writing", endedAt: new Date().toISOString(), actionItems: [], decisions: [] });
    state.messages.push(recapMessage(writing));
    const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(6);
    const card = screen().getByRole("region", { name: "Abrir o resumo" });
    expect(within(card).getByRole("status").textContent).toContain("Escrevendo o resumo");
    expect((within(card).getByRole("button", { name: "Abrir o resumo" }) as HTMLButtonElement).disabled).toBe(true);
    // Its job wrote it: the same message, now the recap.
    const socket = r.sockets.last();
    await act(async () => socket.open());
    const event = {
      type: "call_recap.updated",
      channelId: ENG_ID,
      threadId: null,
      messageId: "m-recap",
      recap: recap(),
    };
    await act(async () => socket.push({ type: "event", channelId: ENG_ID, event }));
    await settle(4);
    expect(within(card).queryByRole("status")).toBeNull();
    expect(card.textContent).toContain("Tentar a migração de novo");
    expect((within(card).getByRole("button", { name: "Abrir o resumo" }) as HTMLButtonElement).disabled).toBe(false);
  });

  test("a recap that couldn't be written says so, and opens on the transcript", async () => {
    const state = seedState();
    state.voiceCalls = fakeVoiceCalls({
      transcripts: {
        "call-eng": [
          { speaker: `a:${ADA_ID}`, startMs: 3000, endMs: 6000, text: "O login foi corrigido.", lang: "pt" },
        ],
      },
    });
    state.messages.push(recapMessage(recap({ state: "failed", actionItems: [], decisions: [] })));
    await open(state);
    const card = screen().getByRole("region", { name: "Abrir o resumo" });
    expect(within(card).getByRole("status").textContent).toContain("Não foi possível escrever o resumo");
    await click(within(card).getByRole("button", { name: "Ler a transcrição" }));
    await settle(8);
    expect(screen().getByRole("dialog", { name: "Standup" }).textContent).toContain("O login foi corrigido.");
  });

  test("a transcript that couldn't be read says so with Try again, never that there is none", async () => {
    const state = seedState();
    state.voiceCalls = fakeVoiceCalls();
    state.messages.push(recapMessage(recap({ state: "failed", actionItems: [], decisions: [] })));
    const api = createFakeApi(state);
    api.calls.transcript = async () => {
      throw new Error("offline");
    };
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(6);
    await click(screen().getByRole("button", { name: "Ler a transcrição" }));
    await settle(8);
    const dialog = within(screen().getByRole("dialog", { name: "Standup" }));
    expect(dialog.queryByText("Esta chamada não tem transcrição.")).toBeNull();
    expect(dialog.getByRole("button", { name: "Tentar de novo" })).toBeTruthy();
  });

  test("a recap no agent's AI could write says so, with an AI to connect, and keeps the transcript", async () => {
    const state = seedState();
    state.voiceCalls = fakeVoiceCalls();
    const ai = { agentId: ADA_ID, code: "no_ai" as const, reason: "no_key" as const };
    state.aiStatus = { any: true, agents: [{ agentId: ADA_ID, state: "no_ai" }] };
    state.messages.push(recapMessage(recap({ state: "failed", ai, actionItems: [], decisions: [] })));
    await open(state);
    const card = screen().getByRole("region", { name: "Abrir o resumo" });
    expect(within(card).getByRole("status").textContent).toBe(
      "Sem resumo: nenhum agente da chamada tem uma IA conectada.",
    );
    expect(within(card).getByRole("button", { name: "Ler a transcrição" })).toBeTruthy();
    await click(within(card).getByRole("button", { name: "Conectar uma IA" }));
    await settle(8);
    expect(screen().getByRole("dialog", { name: /IA/ })).toBeTruthy();
  });

  test("once that agent has an AI, its recap no longer says it has none nor offers one", async () => {
    const state = seedState();
    state.voiceCalls = fakeVoiceCalls();
    const ai = { agentId: ADA_ID, code: "no_ai" as const, reason: "no_key" as const };
    state.aiStatus = { any: true, agents: [{ agentId: ADA_ID, state: "ready" }] };
    state.messages.push(recapMessage(recap({ state: "failed", ai, actionItems: [], decisions: [] })));
    await open(state);
    const card = screen().getByRole("region", { name: "Abrir o resumo" });
    expect(within(card).getByRole("status").textContent).toBe("Não foi possível escrever o resumo");
    expect(within(card).queryByRole("button", { name: "Conectar uma IA" })).toBeNull();
    expect(within(card).getByRole("button", { name: "Ler a transcrição" })).toBeTruthy();
  });

  test("the transcript downloads as text and as a CSV a spreadsheet opens", async () => {
    const saved: { url: string; name: string }[] = [];
    const { fileSaver } = await import("../src/components/artifacts/fileSaver");
    const real = fileSaver.save;
    fileSaver.save = (url, name) => void saved.push({ url, name });
    try {
      const state = seedState();
      state.voiceCalls = fakeVoiceCalls({
        transcripts: {
          "call-eng": [
            { speaker: "u:u-walter", startMs: 0, endMs: 2000, text: "=SUM(1) bom dia, pessoal", lang: "pt" },
            { speaker: `a:${ADA_ID}`, startMs: 65_000, endMs: 66_000, text: 'O "login" foi corrigido.', lang: "pt" },
          ],
        },
      });
      state.messages.push(recapMessage(recap()));
      await open(state);
      const card = screen().getByRole("region", { name: "Abrir o resumo" });
      await click(within(card).getByRole("button", { name: "Abrir o resumo" }));
      const panel = screen().getByRole("dialog", { name: "Standup" });
      await act(async () =>
        fireEvent.mouseDown(within(panel).getByRole("tab", { name: "Transcrição" }), { button: 0 }),
      );
      await settle(8);
      await click(within(panel).getByRole("button", { name: "Baixar texto" }));
      await click(within(panel).getByRole("button", { name: "Baixar CSV" }));
      const [text, csv] = saved.map((f) => ({ ...f, body: decodeURIComponent(f.url.split(",").slice(1).join(",")) }));
      expect(text?.name).toBe(`standup-${NOW.toISOString().slice(0, 10)}.txt`);
      expect(text?.body).toContain('[1:05] Ada: O "login" foi corrigido.');
      expect(csv?.name.endsWith(".csv")).toBe(true);
      expect(csv?.body.startsWith("\uFEFFHora,Quem falou,Fala\n")).toBe(true);
      // A line a spreadsheet would run as a formula reads as words; quotes are doubled.
      expect(csv?.body).toContain(`0:00,Walter,"'=SUM(1) bom dia, pessoal"`);
      expect(csv?.body).toContain('1:05,Ada,"O ""login"" foi corrigido."');
    } finally {
      fileSaver.save = real;
    }
  });

  test("tasks made: the button stays, done and disabled", async () => {
    const state = seedState();
    state.voiceCalls = fakeVoiceCalls();
    const made = recap({ state: "tasks_made" });
    made.actionItems = made.actionItems.map((item) => ({ ...item, taskNumber: 42 }));
    state.messages.push(recapMessage(made));
    await open(state);
    const card = screen().getByRole("region", { name: "Abrir o resumo" });
    expect((within(card).getByRole("button", { name: "Tarefas criadas" }) as HTMLButtonElement).disabled).toBe(true);
    expect(card.textContent).toContain("#42");
  });

  test("posted with no sender: no face, name or time header over it, its time in its facts", async () => {
    const state = seedState();
    state.voiceCalls = fakeVoiceCalls();
    const m = recapMessage(recap());
    state.messages.push(m);
    await open(state);
    const card = screen().getByRole("region", { name: "Abrir o resumo" });
    expect(card.closest(".ac-msg")).toBeNull();
    const row = card.closest("[data-message-id]");
    expect(row?.getAttribute("data-message-id")).toBe("m-recap");
    expect(row?.textContent).not.toContain("Atlas");
    expect(card.querySelector(".ac-card__head")?.textContent).toContain(formatTime("pt-BR", m.createdAt));
  });

  test("the voice time used up is a line of its own, with no sender", async () => {
    const state = seedState();
    state.voiceCalls = fakeVoiceCalls();
    state.messages.push({
      ...recapMessage(recap()),
      id: "m-capped",
      body: "Voice time for this month is used up.",
      meta: { bodyCode: "call_voice_capped", bodyParams: { date: "2027-01-01" } },
    });
    await open(state);
    const line = document.querySelector<HTMLElement>('[data-message-id="m-capped"]');
    expect(line?.classList.contains("ac-eventpill")).toBe(true);
    expect(line?.closest(".ac-msg")).toBeNull();
    expect(line?.textContent).not.toContain("Atlas");
  });
});

describe("the call's sounds", () => {
  test("joining, muting and unmuting, then leaving each play their sound; a ring plays the ring", async () => {
    const played: SoundName[] = [];
    setSoundPlayer((name) => played.push(name));
    try {
      const state = withCall(seedState());
      const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
      await settle(6);
      await click(screen().getByRole("button", { name: "Entrar" }));
      expect(played).toContain("callStart");
      expect(played).not.toContain("agentJoin");
      await click(within(stage()).getByRole("button", { name: "Silenciar" }));
      expect(played.at(-1)).toBe("mute");
      await click(within(stage()).getByRole("button", { name: "Silenciar" }));
      expect(played.at(-1)).toBe("unmute");
      await click(within(stage()).getByRole("button", { name: "Sair" }));
      expect(played.at(-1)).toBe("callEnd");
      const socket = r.sockets.sockets.find((s) => s.url.includes("/api/ws")) ?? r.sockets.last();
      await act(async () => socket.open());
      const ring = { type: "call.ringing", callId: "call-x", channelId: ENG_ID, from: { kind: "agent", id: ATLAS_ID } };
      await act(async () => socket.push({ type: "event", scope: "user", event: ring }));
      await settle(6);
      expect(played.at(-1)).toBe("ring");
    } finally {
      setSoundPlayer(null);
    }
  });
});

describe("a dropped call", () => {
  /** The room this tab is in now drops this way. */
  const drop = async (status: "reconnecting" | "lost" | "gone") => {
    const room = fakeMediaRooms.at(-1);
    if (!room) throw new Error("no room");
    await act(async () => room.status(status));
    await settle(6);
  };
  /** Back online: the next rejoin goes at once. */
  const online = async () => {
    await act(async () => void window.dispatchEvent(new Event("online")));
    await settle(10);
  };
  const tiles = () => [...stage().querySelectorAll<HTMLElement>(".ac-call-tile")];
  /** Whose tiles show the drop's mark. */
  const droppedTiles = () =>
    [...stage().querySelectorAll<HTMLElement>("[data-call-identity]")]
      .filter((slot) => slot.querySelector("[data-dropped]"))
      .map((slot) => slot.dataset.callIdentity);

  test("Reconnecting with its time on the stage and my tile, then back in the same call: mic and captions as they were", async () => {
    const played: SoundName[] = [];
    setSoundPlayer((name) => played.push(name));
    try {
      const media: FakeRoom = {
        captions: [{ id: "k1", speaker: `a:${ADA_ID}`, text: "O deploy falhou.", final: true, lang: "pt" }],
      };
      const state = withCall(seedState(), media);
      await open(state);
      await click(screen().getByRole("button", { name: "Entrar" }));
      await click(within(stage()).getByRole("button", { name: "Legendas" }));
      await click(within(stage()).getByRole("button", { name: "Silenciar" }));
      const rooms = fakeMediaRooms.length;

      await drop("reconnecting");
      expect(within(stage()).getByRole("status").textContent).toContain("Reconectando…");
      expect(within(stage()).getByRole("status").textContent).toMatch(/0:0\d/);
      expect(tiles().length).toBeGreaterThan(1);
      // One mark, on my own tile: the others' faces stay as they are.
      expect(droppedTiles()).toEqual([`u:${state.me?.user.id}`]);
      expect(within(stage()).getAllByRole("img", { name: "Reconectando" }).length).toBe(1);
      await act(async () => new Promise((r) => setTimeout(r, 1_100)));
      expect(played).toContain("callDown");
      expect(played).not.toContain("callEnd");

      // The media library gave up: our own rejoin asks core for a fresh join and connects a new room.
      await drop("lost");
      expect(stage().textContent).toContain("Reconectando…");
      await online();
      expect(state.calls.some((c) => c.method === "calls.token")).toBe(true);
      expect(fakeMediaRooms.length).toBe(rooms + 1);
      expect(stage().textContent).not.toContain("Reconectando");
      for (const tile of tiles()) expect(tile.hasAttribute("data-dropped")).toBe(false);
      expect(within(stage()).getByRole("button", { name: "Silenciar" }).getAttribute("aria-pressed")).toBe("true");
      // The new room is told the microphone is off too: a fresh connection may open it.
      expect(media.mics).toEqual([true, false, false]);
      expect(within(stage()).getByRole("region", { name: "Legendas" }).textContent).toContain("O deploy falhou.");
      expect(played.at(-1)).toBe("reconnected");
      expect(state.calls.some((c) => c.method === "calls.leave")).toBe(false);
    } finally {
      setSoundPlayer(null);
    }
  });

  test("left while a rejoin asks for its join: its late answer opens nothing, and the call joined since keeps its microphone", async () => {
    const media: FakeRoom = {};
    const api = createFakeApi(withCall(seedState(), media));
    const { token } = api.calls;
    let answer = () => {};
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    api.calls.token = (...args) => held.then(() => token(...args));
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(6);
    await click(screen().getByRole("button", { name: "Entrar" }));
    await drop("lost");
    await online();
    await click(within(stage()).getByRole("button", { name: "Sair" }));
    await click(screen().getByRole("button", { name: "Entrar" }));
    const rooms = fakeMediaRooms.length;
    await act(async () => answer());
    await settle(6);
    expect(fakeMediaRooms.length).toBe(rooms);
    expect(media.signal?.aborted).toBe(false);
  });

  test("the browser offline shows Reconnecting at once, media still up; back online, the same call with no rejoin", async () => {
    const state = withCall(seedState());
    await open(state);
    await click(screen().getByRole("button", { name: "Entrar" }));
    const rooms = fakeMediaRooms.length;
    const onLine = Object.getOwnPropertyDescriptor(window.navigator, "onLine");
    Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => false });
    try {
      await act(async () => void window.dispatchEvent(new Event("offline")));
      await settle(6);
      expect(within(stage()).getByRole("status").textContent).toContain("Reconectando…");
      // The media's own word while still offline doesn't end it.
      await drop("reconnecting");
      const room = fakeMediaRooms.at(-1);
      await act(async () => room?.status("connected"));
      await settle(6);
      expect(stage().textContent).toContain("Reconectando…");
    } finally {
      if (onLine) Object.defineProperty(window.navigator, "onLine", onLine);
      else delete (window.navigator as { onLine?: boolean }).onLine;
    }
    await online();
    expect(stage().textContent).not.toContain("Reconectando");
    expect(fakeMediaRooms.length).toBe(rooms);
    expect(state.calls.some((c) => c.method === "calls.token")).toBe(false);
  });

  test("back online while the media still says Reconnecting: Reconnecting until it's back", async () => {
    const state = withCall(seedState());
    await open(state);
    await click(screen().getByRole("button", { name: "Entrar" }));
    await act(async () => void window.dispatchEvent(new Event("offline")));
    await drop("reconnecting");
    await online();
    expect(stage().textContent).toContain("Reconectando…");
    const room = fakeMediaRooms.at(-1);
    await act(async () => room?.status("connected"));
    await settle(6);
    expect(stage().textContent).not.toContain("Reconectando");
  });

  test("past the limit: Couldn't reconnect, with Leave and Try again; Try again rejoins", async () => {
    const state = withCall(seedState(), { down: true });
    await open(state);
    await click(screen().getByRole("button", { name: "Entrar" }));
    const realNow = Date.now;
    try {
      await drop("lost");
      Date.now = () => realNow() + 3 * 60_000;
      await online();
    } finally {
      Date.now = realNow;
    }
    const alert = within(stage()).getByRole("alert");
    expect(alert.textContent).toContain("Não foi possível reconectar");
    expect(within(alert).getByRole("button", { name: "Sair" })).toBeTruthy();
    expect(droppedTiles()).toEqual([`u:${state.me?.user.id}`]);
    expect(within(stage()).getAllByRole("img", { name: "Não foi possível reconectar" }).length).toBe(1);

    if (state.voiceCalls?.room) state.voiceCalls.room.down = false;
    await click(within(alert).getByRole("button", { name: "Tentar de novo" }));
    expect(stage().textContent).toContain("Reconectando…");
    await online();
    expect(stage().textContent).not.toContain("Reconectando");
    expect(within(stage()).queryByRole("alert")).toBeNull();
  });

  test("media that would go on retrying for ever is let go past the limit: Couldn't reconnect", async () => {
    const state = withCall(seedState(), {});
    await open(state);
    await click(screen().getByRole("button", { name: "Entrar" }));
    const media = state.voiceCalls?.room?.signal;
    expect(media?.aborted).toBe(false);
    const realNow = Date.now;
    const realTimeout = globalThis.setTimeout;
    let atLimit: (() => void) | undefined;
    try {
      globalThis.setTimeout = ((run: () => void, ms?: number) => {
        if (ms === undefined || ms < 110_000 || ms > 120_000) return realTimeout(run, ms);
        atLimit = run;
        return realTimeout(() => {}, 0);
      }) as typeof setTimeout;
      await drop("reconnecting");
      globalThis.setTimeout = realTimeout;
      expect(atLimit).toBeDefined();
      Date.now = () => realNow() + 2 * 60_000;
      await act(async () => atLimit?.());
      await settle(10);
    } finally {
      globalThis.setTimeout = realTimeout;
      Date.now = realNow;
    }
    expect(within(stage()).getByRole("alert").textContent).toContain("Não foi possível reconectar");
    expect(media?.aborted).toBe(true);
  });

  test("Leave after Couldn't reconnect leaves the call", async () => {
    const state = withCall(seedState(), { down: true });
    await open(state);
    await click(screen().getByRole("button", { name: "Entrar" }));
    const realNow = Date.now;
    try {
      await drop("lost");
      Date.now = () => realNow() + 3 * 60_000;
      await online();
    } finally {
      Date.now = realNow;
    }
    // Let go by the media server meanwhile, as it does with a device it hears nothing of.
    const calls = state.voiceCalls;
    const mine = (p: { id: string }) => p.id === state.me?.user.id;
    if (calls)
      calls.live = calls.live.map((c) => ({
        ...c,
        participants: c.participants.map((p) => (mine(p) ? { ...p, state: "left" as const } : p)),
      }));
    await click(within(within(stage()).getByRole("alert")).getByRole("button", { name: "Sair" }));
    expect(screen().queryByRole("region", { name: "A chamada" })).toBeNull();
    expect(state.calls.some((c) => c.method === "calls.leave")).toBe(true);
  });

  test("the room deleted because the call ended says it ended, never Reconnecting", async () => {
    const state = withCall(seedState());
    await open(state);
    await click(screen().getByRole("button", { name: "Entrar" }));
    const call = state.voiceCalls?.live[0];
    if (call) call.state = "ended";
    await drop("gone");
    expect(screen().queryByText(/Reconectando/)).toBeNull();
    expect(screen().getByText("A chamada terminou.")).toBeTruthy();
    expect(state.calls.some((c) => c.method === "calls.token")).toBe(false);
  });

  test("the room gone while the call is live (the media server restarted) is rejoined", async () => {
    const state = withCall(seedState());
    await open(state);
    await click(screen().getByRole("button", { name: "Entrar" }));
    await drop("gone");
    expect(stage().textContent).toContain("Reconectando…");
    await online();
    expect(state.calls.some((c) => c.method === "calls.token")).toBe(true);
    expect(stage().textContent).not.toContain("Reconectando");
  });

  test("in the call's bar: Reconnecting with its time in place of the clock", async () => {
    const state = withCall(seedState());
    const eng = state.channels.find((c) => c.id === ENG_ID);
    if (eng) eng.voice = false;
    await open(state);
    await click(screen().getByRole("button", { name: "Entrar" }));
    await toEng();
    await drop("reconnecting");
    const bar = document.querySelector<HTMLElement>(".call-strip[data-channel]");
    if (!bar) throw new Error("no call bar");
    expect(bar.textContent).toContain("Reconectando…");
    expect(bar.querySelector(".call-drop-line")).not.toBeNull();
  });
});

describe("a call ringing me", () => {
  test("the ring names who calls; Answer joins that conversation's call, Decline tells the server", async () => {
    const state = withCall(seedState());
    const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(6);
    const ring = { type: "call.ringing", callId: "call-eng", channelId: ENG_ID, from: { kind: "agent", id: ATLAS_ID } };
    const socket = r.sockets.sockets.find((s) => s.url.includes("/api/ws")) ?? r.sockets.last();
    await act(async () => socket.open());
    await act(async () => socket.push({ type: "event", scope: "user", event: ring }));
    await settle(6);
    const dialog = screen().getByRole("dialog", { name: "Atlas está ligando" });
    const order = within(dialog)
      .getAllByRole("button")
      .map((b) => b.textContent);
    expect(order.indexOf("Recusar")).toBeLessThan(order.indexOf("Atender"));
    await click(within(dialog).getByRole("button", { name: "Recusar" }));
    expect(state.calls.some((c) => c.method === "calls.decline" && c.args[0] === "call-eng")).toBe(true);
    await act(async () => socket.push({ type: "event", scope: "user", event: ring }));
    await settle(6);
    await click(
      within(screen().getByRole("dialog", { name: "Atlas está ligando" })).getByRole("button", { name: "Atender" }),
    );
    // That call, by its id: never a new one to whoever rang.
    expect(state.calls.some((c) => c.method === "calls.token" && c.args[0] === "call-eng")).toBe(true);
    expect(state.calls.some((c) => c.method === "calls.start")).toBe(false);
    expect(screen().queryAllByRole("button", { name: "Sair" }).length).toBeGreaterThan(0);
    expect(screen().queryByRole("dialog", { name: "Atlas está ligando" })).toBeNull();
  });

  test("answered as whoever rang hung up: it says the call ended, and calls nobody back", async () => {
    const state = withCall(seedState());
    if (state.voiceCalls) state.voiceCalls.live = [];
    const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(6);
    const ring = { type: "call.ringing", callId: "call-eng", channelId: ENG_ID, from: { kind: "agent", id: ATLAS_ID } };
    const socket = r.sockets.sockets.find((s) => s.url.includes("/api/ws")) ?? r.sockets.last();
    await act(async () => socket.open());
    await act(async () => socket.push({ type: "event", scope: "user", event: ring }));
    await settle(6);
    await click(
      within(screen().getByRole("dialog", { name: "Atlas está ligando" })).getByRole("button", { name: "Atender" }),
    );
    await settle(6);
    expect(state.calls.some((c) => c.method === "calls.start")).toBe(false);
    expect(document.body.textContent).toContain("A chamada terminou.");
    expect(state.voiceCalls?.live).toHaveLength(0);
  });
});

describe("a call ringing me from a DM I don't have yet", () => {
  test("the ring says who calls alone, never a place with no name", async () => {
    const state = withCall(seedState());
    const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(6);
    const ring = {
      type: "call.ringing",
      callId: "call-new",
      channelId: "dm-just-opened",
      from: { kind: "agent", id: ATLAS_ID },
    };
    const socket = r.sockets.sockets.find((s) => s.url.includes("/api/ws")) ?? r.sockets.last();
    await act(async () => socket.open());
    await act(async () => socket.push({ type: "event", scope: "user", event: ring }));
    await settle(6);
    const dialog = screen().getByRole("dialog", { name: "Atlas está ligando" });
    expect(dialog.textContent).not.toContain("Chamada de voz em");
    expect(dialog.textContent).toContain("Chamada de voz");
  });
});

describe("a call ringing me from a channel someone invited me to", () => {
  test("it says a voice call, never a place with no name, and Answer opens the channel, not a DM", async () => {
    const state = withCall(seedState());
    const [going] = state.voiceCalls?.live ?? [];
    if (going) state.voiceCalls?.live.push({ ...going, id: "call-new", channelId: "c-just-added", participants: [] });
    const r = await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(state) });
    await settle(6);
    const ring = {
      type: "call.ringing",
      callId: "call-new",
      channelId: "c-just-added",
      kind: "channel",
      from: { kind: "person", id: "u-joao" },
    };
    const socket = r.sockets.sockets.find((s) => s.url.includes("/api/ws")) ?? r.sockets.last();
    await act(async () => socket.open());
    await act(async () => socket.push({ type: "event", scope: "user", event: ring }));
    await settle(6);
    const dialog = screen().getByRole("dialog", { name: "João está ligando" });
    expect(dialog.textContent).toContain("Chamada de voz");
    expect(dialog.textContent).not.toContain("Chamada de voz em");
    await click(within(dialog).getByRole("button", { name: "Atender" }));
    expect(state.calls.some((c) => c.method === "calls.token" && c.args[0] === "call-new")).toBe(true);
    expect(r.router.state.location.pathname).toBe(`/org/${ORG_ID}/call/c-just-added`);
  });
});

describe("a ring with worst-case data", () => {
  test("a long name from a long channel wraps, and Decline and Answer are the row's only buttons", async () => {
    const state = withCall(seedState());
    for (const a of state.agents) if (a.id === ATLAS_ID) a.name = "Aleksandra Wiśniewska-Kowalczyk";
    const eng = state.channels.find((c) => c.id === ENG_ID);
    if (eng) eng.name = "quarterly-reconciliation-northwind-industries-holdings";
    const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(6);
    const ring = { type: "call.ringing", callId: "call-eng", channelId: ENG_ID, from: { kind: "agent", id: ATLAS_ID } };
    const socket = r.sockets.sockets.find((s) => s.url.includes("/api/ws")) ?? r.sockets.last();
    await act(async () => socket.open());
    await act(async () => socket.push({ type: "event", scope: "user", event: ring }));
    await settle(6);
    const dialog = screen().getByRole("dialog", { name: "Aleksandra Wiśniewska-Kowalczyk está ligando" });
    expect(dialog.textContent).toContain("quarterly-reconciliation-northwind-industries-holdings");
    const row = dialog.querySelector(".call-ring__acts");
    expect([...(row?.querySelectorAll("button") ?? [])].map((b) => b.textContent)).toEqual(["Recusar", "Atender"]);
  });
});

describe("answering a call from a DM with no message yet", () => {
  test("Answer opens the call's own page by that DM's channel, never a channel page that doesn't exist", async () => {
    const state = withCall(seedState());
    const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(6);
    const ring = {
      type: "call.ringing",
      callId: "call-dm",
      channelId: "dm-u-joao",
      from: { kind: "person", id: "u-joao" },
    };
    const socket = r.sockets.sockets.find((s) => s.url.includes("/api/ws")) ?? r.sockets.last();
    await act(async () => socket.open());
    await act(async () => socket.push({ type: "event", scope: "user", event: ring }));
    await settle(6);
    await click(within(screen().getByRole("dialog")).getByRole("button", { name: "Atender" }));
    await settle(6);
    expect(r.router.state.location.pathname).toBe(`/org/${ORG_ID}/call/dm-u-joao`);
  });
});

describe("worst-case data", () => {
  test("long names, a long recap and many in the call keep every control reachable", async () => {
    const state = withCall(seedState(), {
      capped: true,
      captions: [
        {
          id: "k1",
          speaker: `a:${ADA_ID}`,
          text: "bartholomew.fitzgerald@northwind-industries-holdings.example.com asked for the quarterly reconciliation",
          final: true,
          lang: "en",
        },
      ],
    });
    for (const a of state.agents) if (a.id === ADA_ID) a.name = "Aleksandra Wiśniewska-Kowalczyk";
    const call = state.voiceCalls?.live[0];
    call?.participants.push(
      { kind: "agent", id: ATLAS_ID, state: "joining", voice: "on" },
      ...Array.from({ length: 12 }, (_, i) => ({
        kind: "person" as const,
        id: `u-guest-${i}`,
        state: "in" as const,
        voice: null,
      })),
    );
    state.messages.push(
      recapMessage(
        recap({
          title: "Quarterly reconciliation with Northwind Industries Holdings and the finance team",
          actionItems: Array.from({ length: 8 }, (_, i) => ({
            id: `i${i}`,
            text: `Send bartholomew.fitzgerald@northwind-industries-holdings.example.com the reconciled ledger ${i + 1}`,
            owner: { kind: "agent" as const, id: ADA_ID },
            due: "2027-01-15",
            taskNumber: null,
          })),
        }),
      ),
    );
    await open(state);
    await click(screen().getByRole("button", { name: "Entrar" }));
    const room = stage();
    expect(room.textContent).toContain("Aleksandra Wiśniewska-Kowalczyk");
    expect(room.querySelector(`[data-call-identity="a:${ATLAS_ID}"]`)?.textContent).toContain("Chamando");
    expect(within(room).getByRole("button", { name: "Sair" })).toBeTruthy();
    expect(screen().getByRole("region", { name: "Abrir o resumo" }).textContent).toContain("ledger 8");
  });

  test("the bar over a conversation: a long name and many in the call show five faces and keep every control", async () => {
    const state = withCall(seedState(), { speaking: [`a:${ADA_ID}`] });
    const eng = state.channels.find((c) => c.id === ENG_ID);
    if (eng) {
      eng.voice = false;
      eng.name = "quarterly-finance-reconciliation";
    }
    const call = state.voiceCalls?.live[0];
    call?.participants.push(
      ...Array.from({ length: 12 }, (_, i) => ({
        kind: "person" as const,
        id: `u-guest-${i}`,
        state: "in" as const,
        voice: null,
      })),
    );
    await open(state);
    await click(screen().getByRole("button", { name: "Entrar" }));
    await toEng();
    const bar = document.querySelector<HTMLElement>(".call-strip[data-channel]");
    if (!bar) throw new Error("no call bar");
    expect(bar.querySelectorAll(".call-strip__faces.ac-avatar-stack > .ac-avatar")).toHaveLength(5);
    expect(bar.querySelector(".ac-avatar-stack__more")?.textContent).toBe("+9");
    for (const name of ["Silenciar", "Levantar a mão", "Sair", "Abrir a chamada"])
      expect(within(bar).getByRole("button", { name })).toBeTruthy();
  });
});

describe("who is in a call", () => {
  /** Ada in #eng's call, Atlas in a DM's call between others. */
  const inCalls = () => {
    const state = withCall(seedState());
    state.voiceCalls?.live.push({
      id: "call-dm",
      channelId: "dm-others",
      kind: "dm",
      state: "live",
      startedAt: NOW.toISOString(),
      endedAt: null,
      endReason: null,
      participants: [{ kind: "agent", id: ATLAS_ID, state: "in", voice: "on" }],
    });
    state.channelMembers[GENERAL_ID] = [
      { type: "person", id: "u-walter" },
      { type: "agent", id: ADA_ID },
      { type: "agent", id: ATLAS_ID },
    ];
    return state;
  };

  test("another channel's members name the call's channel, never a DM", async () => {
    await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(inCalls()) });
    await settle(8);
    const column = document.querySelector(".members-side") as HTMLElement;
    expect(within(column).getByText("Em chamada em #eng")).toBeTruthy();
    expect(within(column).getByText("Em chamada")).toBeTruthy();
  });

  test("an agent's sidebar row says its call over its work", async () => {
    await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(inCalls()) });
    await settle(8);
    const row = (id: string) => document.querySelector(`[data-agent-row="${id}"] .sidebar__preview`)?.textContent;
    expect(row(ADA_ID)).toBe("Em chamada em #eng");
    expect(row(ATLAS_ID)).toBe("Em chamada");
  });

  test("the call's own channel says the call", async () => {
    await open(inCalls());
    expect(screen().getAllByText("Na chamada").length).toBeGreaterThan(0);
  });
});

// Last: a screen watched here leaves its picture for a minute to the next view of it, which is then up at once.
describe("which screen takes the stage's main place", () => {
  test("an agent's screen takes the main place once its picture is up, never a face waiting for one", async () => {
    FakeRfb.held = [];
    await openScreens(withCall(seedState(), { screens: [`a:${ATLAS_ID}`] }, [ATLAS_ID]), [ATLAS_ID]);
    expect(stage().querySelector(".call-agent-screen")).not.toBeNull();
    expect(mainTile()).toBeUndefined();
    expect(stage().querySelector(".call-grid")).not.toBeNull();
    await act(async () => FakeRfb.held?.at(-1)?.());
    await settle(4);
    expect(mainTile()).toBe(`a:${ATLAS_ID}`);
    expect(stage().querySelector("[data-call-identity][data-main]")?.hasAttribute("data-sharing")).toBe(true);
    // One this person can't see leaves the place to the tiles.
    cleanup();
    await openScreens(withCall(seedState(), { screens: [`a:${ATLAS_ID}`] }, [ATLAS_ID]), []);
    expect(mainTile()).toBeUndefined();
  });

  test("an agent that left while its screen was up and comes back with it on waits for its new picture", async () => {
    FakeRfb.held = [];
    await openScreens(withCall(seedState(), { screens: [`a:${ADA_ID}`] }, [ADA_ID]), [ADA_ID]);
    await act(async () => FakeRfb.held?.at(-1)?.());
    await settle(4);
    expect(mainTile()).toBe(`a:${ADA_ID}`);
    const room = fakeMediaRooms.at(-1);
    const ada = {
      identity: `a:${ADA_ID}`,
      kind: "agent" as const,
      id: ADA_ID,
      speaking: false,
      micOn: true,
      cameraOn: true,
      screenOn: true,
      activity: "listening" as const,
      voice: "on" as const,
      hand: null,
      reconnecting: false,
      weak: false,
      quiet: false,
    };
    await act(async () => room?.members([]));
    await settle(4);
    // Longer than the picture it left is kept.
    const now = Date.now;
    Date.now = () => now() + 61_000;
    try {
      await act(async () => room?.members([ada]));
      await settle(4);
      expect(mainTile()).toBeUndefined();
      await act(async () => FakeRfb.held?.at(-1)?.());
      await settle(4);
      expect(mainTile()).toBe(`a:${ADA_ID}`);
    } finally {
      Date.now = now;
    }
  });

  test("a screen nobody asked for never takes the main place from one asked for; the newest asked wins, and my pin over both", async () => {
    const main = mainTile;
    const join = async (asked: Record<string, boolean>) => {
      const state = withCall(seedState(), { screens: [`a:${ADA_ID}`, `a:${ATLAS_ID}`] }, [ADA_ID, ATLAS_ID]);
      const call = state.voiceCalls?.live[0];
      if (!call) throw new Error("no call");
      const said = (by: Record<string, boolean>) => ({
        ...call,
        participants: call.participants.map((p) => (p.id in by ? { ...p, screenAsked: by[p.id] } : p)),
      });
      call.participants = said(asked).participants;
      const socket = await openScreens(state, [ADA_ID, ATLAS_ID]);
      await act(async () => socket.open());
      return async (by: Record<string, boolean>) => {
        const event = { type: "call.updated", channelId: ENG_ID, call: said(by) };
        await act(async () => socket.push({ type: "event", channelId: ENG_ID, event }));
        await settle(4);
      };
    };
    // Atlas's screen came last, opened by its own work.
    const now = await join({ [ADA_ID]: true, [ATLAS_ID]: false });
    expect(main()).toBe(`a:${ADA_ID}`);
    await click(within(stage()).getByRole("button", { name: "Fixar Atlas para mim" }));
    expect(main()).toBe(`a:${ATLAS_ID}`);
    // Its picture zooms and moves under the mouse, so its menu is what lets it go.
    const pinned = stage().querySelector("[data-call-identity][data-main] .ac-call-tile") as HTMLElement;
    await act(async () => void fireEvent.contextMenu(pinned, { clientX: 40, clientY: 60 }));
    await settle(4);
    await click(screen().getByRole("menuitem", { name: "Desafixar" }));
    expect(main()).toBe(`a:${ADA_ID}`);
    await now({ [ADA_ID]: true, [ATLAS_ID]: true });
    expect(main()).toBe(`a:${ATLAS_ID}`);
    cleanup();
    // Ada's asked for after Atlas's, though hers was up first.
    const then = await join({ [ADA_ID]: false, [ATLAS_ID]: true });
    expect(main()).toBe(`a:${ATLAS_ID}`);
    await then({ [ADA_ID]: true, [ATLAS_ID]: true });
    expect(main()).toBe(`a:${ADA_ID}`);
    cleanup();
    // An older server says nothing of it: the newest, as it was.
    await join({});
    expect(main()).toBe(`a:${ATLAS_ID}`);
  });
});
