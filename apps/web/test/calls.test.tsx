import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { CallRecapCard, Message } from "@agenteschat/client";
import { formatTime } from "@agenteschat/client/lib/format";
import { type SoundName, setSoundPlayer } from "@agenteschat/client/lib/sounds";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, ATLAS_ID, createFakeApi, ENG_ID, GENERAL_ID, NOW, ORG_ID, seedState } from "./fake-api";
import { type FakeRoom, fakeMediaRooms, fakeVoiceCalls } from "./fakes/calls";
import { renderApp, screen, settle } from "./render";

afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

type State = ReturnType<typeof seedState>;

const click = async (el: HTMLElement, rounds = 8) => {
  await act(async () => fireEvent.click(el));
  await settle(rounds);
};
const open = async (state: State) => {
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
  await settle(6);
};

/** #eng as a voice channel: its page shows the whole call. */
const voiceChannel = (state: State) => {
  const eng = state.channels.find((c) => c.id === ENG_ID);
  if (eng) eng.voice = true;
  return state;
};

/** #eng with a call going on: Ada in it, dressed by `room`. */
const withCall = (state: State, room: FakeRoom = {}, agents = [ADA_ID]) => {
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
        participants: agents.map((id) => ({ kind: "agent" as const, id, state: "in" as const, voice: "on" as const })),
      },
    ],
  });
  return state;
};

const stage = () => screen().getByRole("region", { name: "A chamada" });

describe("calls in a conversation", () => {
  test("off for the workspace: no call button, no bar", async () => {
    await open(seedState());
    expect(screen().queryByRole("button", { name: "Iniciar chamada" })).toBeNull();
    expect(screen().queryByRole("button", { name: "Entrar" })).toBeNull();
  });

  test("someone's call: Join; in it, the tiles (Ada listening, with no chip for it), captions, and leaving says so", async () => {
    const state = withCall(seedState(), {
      captions: [
        { id: "k1", speaker: `a:${ADA_ID}`, text: "O deploy das 10h falhou na migração.", final: true, lang: "pt" },
      ],
    });
    await open(state);
    await click(screen().getByRole("button", { name: "Entrar" }));
    const room = stage();
    expect(room.textContent).toContain("Ada");
    expect(room.textContent).not.toContain("Ouvindo");
    expect(room.textContent).toContain("Você");
    // Ada stands on her own sky, its rings slow while she listens; a person's tile has none.
    const ada = room.querySelector(`[data-call-identity="a:${ADA_ID}"]`);
    expect(ada?.querySelector(".ac-call-tile__backdrop > .ac-call-sky")?.getAttribute("data-mode")).toBe("listening");
    expect(room.querySelector('[data-call-identity^="u:"] .ac-call-sky')).toBeNull();
    const captions = within(room).getByRole("region", { name: "Legendas" });
    expect(captions.textContent).toContain("falhou na migração");
    // Each line leads with its speaker's face, beside the name that says who it is.
    expect(captions.querySelector(".call-captions__line > .ac-avatar")).not.toBeNull();
    await click(within(room).getByRole("button", { name: "Sair" }));
    expect(screen().getByText("Você saiu da chamada.")).toBeTruthy();
    expect(state.calls.some((c) => c.method === "calls.leave")).toBe(true);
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
      await click(toggle);
      expect(within(stage()).queryByRole("region", { name: "Legendas" })).toBeNull();
      await click(toggle);
      const box = within(stage()).getByRole("region", { name: "Legendas" });
      expect(box.scrollTop).toBe(600);
    } finally {
      if (tall) Object.defineProperty(HTMLElement.prototype, "scrollHeight", tall);
      else delete (HTMLElement.prototype as { scrollHeight?: number }).scrollHeight;
    }
  });

  test("at the month's voice cap: the muted mark tells why and when voice comes back", async () => {
    await open(withCall(seedState(), { capped: true }));
    await click(screen().getByRole("button", { name: "Entrar" }));
    const mark = within(stage()).getByRole("img", { name: /O tempo de voz deste mês acabou/ });
    expect(mark.getAttribute("title")).toContain("Ada continua ouvindo");
    expect(mark.getAttribute("title")).toContain("1 de janeiro");
  });

  test("an agent waiting for its voice reads as joining in a moment, never as full", async () => {
    const state = withCall(seedState());
    const call = state.voiceCalls?.live[0];
    call?.participants.push({ kind: "agent", id: ATLAS_ID, state: "joining", voice: "on" });
    await open(state);
    await click(screen().getByRole("button", { name: "Entrar" }));
    expect(stage().textContent).toContain("Atlas entra em instantes");
  });

  test("the header button starts the call; invite an agent asks the server", async () => {
    const state = voiceChannel(seedState());
    state.voiceCalls = fakeVoiceCalls();
    await open(state);
    // The voice channel's card says who is in the call, never the channel's name again under its header.
    const idle = document.querySelector<HTMLElement>(".call-strip");
    expect(idle?.textContent).toContain("Ninguém está na chamada");
    expect(idle?.textContent).not.toContain("eng");
    await click(screen().getAllByRole("button", { name: "Iniciar chamada" })[0] as HTMLElement);
    expect(state.calls.some((c) => c.method === "calls.start" && c.args[0] === ENG_ID)).toBe(true);
    await click(within(stage()).getByRole("button", { name: "Convidar um agente" }));
    const dialog = screen().getByRole("dialog", { name: "Convidar um agente" });
    await click(within(dialog).getByRole("button", { name: /Atlas/ }));
    expect(state.calls.some((c) => c.method === "calls.inviteAgent" && c.args[1] === ATLAS_ID)).toBe(true);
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
    await click(within(stage()).getByRole("button", { name: "Convidar um agente" }));
    const dialog = screen().getByRole("dialog", { name: "Convidar um agente" });
    const search = within(dialog).getByRole("searchbox", { name: "Buscar agente" });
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
    expect(screen().queryByRole("dialog", { name: "Convidar um agente" })).toBeNull();
  });

  test("outside a voice channel: a bar with who is in the call, and its controls and Open in one row", async () => {
    const state = withCall(seedState(), { speaking: [`a:${ADA_ID}`] });
    const eng = state.channels.find((c) => c.id === ENG_ID);
    if (eng) eng.voice = false;
    await open(state);
    await click(screen().getByRole("button", { name: "Entrar" }));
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
    for (const name of ["Silenciar", "Sair", "Abrir a chamada"])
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

  test("away from its conversation: the small window keeps the controls and Back in one row", async () => {
    const state = withCall(seedState());
    const eng = state.channels.find((c) => c.id === ENG_ID);
    if (eng) eng.voice = false;
    await open(state);
    await click(screen().getByRole("button", { name: "Entrar" }));
    const nav = screen().getByRole("navigation", { name: "Navegação do workspace" });
    await click(within(nav).getByRole("link", { name: /general/ }));
    const mini = document.querySelector<HTMLElement>(".call-mini");
    if (!mini) throw new Error("no small window");
    const row = mini.querySelector(".ac-call-controls--sm .ac-call-controls__row");
    for (const name of ["Silenciar", "Sair", "Voltar para a chamada"])
      expect(row?.contains(within(mini).getByRole("button", { name }))).toBe(true);
  });

  test("no WebRTC here: the way out is the browser, and the call started on the server is left at once", async () => {
    const state = voiceChannel(seedState());
    state.voiceCalls = fakeVoiceCalls({ room: { fail: "no_webrtc" } });
    await open(state);
    await click(screen().getAllByRole("button", { name: "Iniciar chamada" })[0] as HTMLElement);
    expect(screen().getByRole("alert").textContent).toContain("Abrir no navegador");
    expect(state.calls.some((c) => c.method === "calls.leave")).toBe(true);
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
    await click(within(card).getByRole("button", { name: "Criar tarefas" }));
    expect(state.calls.some((c) => c.method === "calls.makeTasks")).toBe(true);
    await click(within(card).getByRole("button", { name: "Abrir o resumo" }));
    const panel = screen().getByRole("dialog", { name: "Standup" });
    // Kit tabs move on the press, as a pointer does.
    await act(async () => fireEvent.mouseDown(within(panel).getByRole("tab", { name: "Transcrição" }), { button: 0 }));
    await settle(8);
    expect(panel.textContent).toContain("O login foi corrigido.");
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

  test("Reconnecting with its time on the stage and every tile, then back in the same call: mic and captions as they were", async () => {
    const played: SoundName[] = [];
    setSoundPlayer((name) => played.push(name));
    try {
      const state = withCall(seedState(), {
        captions: [{ id: "k1", speaker: `a:${ADA_ID}`, text: "O deploy falhou.", final: true, lang: "pt" }],
      });
      await open(state);
      await click(screen().getByRole("button", { name: "Entrar" }));
      await click(within(stage()).getByRole("button", { name: "Silenciar" }));
      const rooms = fakeMediaRooms.length;

      await drop("reconnecting");
      expect(within(stage()).getByRole("status").textContent).toContain("Reconectando…");
      expect(within(stage()).getByRole("status").textContent).toMatch(/0:0\d/);
      expect(tiles().length).toBeGreaterThan(1);
      for (const tile of tiles()) expect(tile.hasAttribute("data-dropped")).toBe(true);
      expect(within(stage()).getAllByRole("img", { name: "Reconectando" }).length).toBe(tiles().length);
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
      expect(within(stage()).getByRole("region", { name: "Legendas" }).textContent).toContain("O deploy falhou.");
      expect(played.at(-1)).toBe("reconnected");
      expect(state.calls.some((c) => c.method === "calls.leave")).toBe(false);
    } finally {
      setSoundPlayer(null);
    }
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
    for (const tile of tiles()) expect(tile.hasAttribute("data-dropped")).toBe(true);
    expect(within(stage()).getAllByRole("img", { name: "Não foi possível reconectar" }).length).toBe(tiles().length);

    if (state.voiceCalls?.room) state.voiceCalls.room.down = false;
    await click(within(alert).getByRole("button", { name: "Tentar de novo" }));
    expect(stage().textContent).toContain("Reconectando…");
    await online();
    expect(stage().textContent).not.toContain("Reconectando");
    expect(within(stage()).queryByRole("alert")).toBeNull();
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
    await click(within(within(stage()).getByRole("alert")).getByRole("button", { name: "Sair" }));
    expect(screen().getByText("Você saiu da chamada.")).toBeTruthy();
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
    expect(state.calls.some((c) => c.method === "calls.start" && c.args[0] === ENG_ID)).toBe(true);
    expect(screen().queryByRole("dialog", { name: "Atlas está ligando" })).toBeNull();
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
  test("Answer opens that DM at its own address, not a channel that doesn't exist", async () => {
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
    expect(r.router.state.location.pathname).toBe(`/org/${ORG_ID}/dm/person/u-joao`);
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
    expect(room.textContent).toContain("Atlas entra em instantes");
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
    const bar = document.querySelector<HTMLElement>(".call-strip[data-channel]");
    if (!bar) throw new Error("no call bar");
    expect(bar.querySelectorAll(".call-strip__faces.ac-avatar-stack > .ac-avatar")).toHaveLength(5);
    expect(bar.querySelector(".ac-avatar-stack__more")?.textContent).toBe("+9");
    for (const name of ["Silenciar", "Legendas", "Sair", "Abrir a chamada"])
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
