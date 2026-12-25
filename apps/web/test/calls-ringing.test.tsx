import { afterEach, beforeEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { ApiError, type CallParticipant, type CallView } from "@agenteschat/client";
import type { CallMember } from "@agenteschat/client/lib/call-store";
import { type SoundName, setSoundPlayer } from "@agenteschat/client/lib/sounds";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { STALE_MS } from "../src/app/query-client";
import { openMenu } from "./catalog";
import { ADA_ID, ATLAS_ID, createFakeApi, ENG_ID, ORG_ID, seedDm, seedState } from "./fake-api";
import { fakeMediaRooms, fakeVoiceCalls } from "./fakes/calls";
import { renderApp, screen, settle } from "./render";

/** Who is being called rings like anyone called, on every screen of the call, until they are really in it. */

const ME = "u-walter";
const T0 = "2026-12-01T10:00:00.000Z";
let played: SoundName[] = [];

beforeEach(() => {
  played = [];
  setSoundPlayer((name) => played.push(name));
});
afterEach(() => {
  setSoundPlayer(null);
  cleanup();
  sessionStorage.clear();
});

const click = async (el: HTMLElement, rounds = 10) => {
  await act(async () => fireEvent.click(el));
  await settle(rounds);
};
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const seat = (
  kind: "agent" | "person",
  id: string,
  state: CallParticipant["state"],
  joinedAt: string | null | "unsaid" = null,
): CallParticipant => ({
  kind,
  id,
  state,
  voice: kind === "agent" ? "on" : null,
  ...(joinedAt === "unsaid" ? {} : { joinedAt }),
});
const member = (kind: "agent" | "person", id: string): CallMember => ({
  identity: `${kind === "agent" ? "a" : "u"}:${id}`,
  kind,
  id,
  speaking: false,
  micOn: true,
  cameraOn: kind === "agent",
  screenOn: false,
  activity: kind === "agent" ? "listening" : null,
  voice: null,
  hand: null,
  quiet: false,
});

/** Joined to a live call with these seats: Ada's or João's direct call, or #eng's. `says` pushes what comes next. */
async function inCall(
  where: "ada" | "joao" | "eng",
  seats: CallParticipant[],
  patch: Partial<CallView> = {},
  guests = false,
) {
  const state = seedState();
  const eng = state.channels.find((c) => c.id === ENG_ID);
  if (eng) eng.voice = true;
  const dm = where === "ada" ? ({ type: "agent", id: ADA_ID } as const) : ({ type: "person", id: "u-joao" } as const);
  const channelId = where === "eng" ? ENG_ID : seedDm(state, dm);
  const call: CallView = {
    id: "call-1",
    channelId,
    kind: where === "eng" ? "channel" : "dm",
    state: "live",
    startedAt: ago(65_000),
    startedBy: { kind: "person", id: ME },
    endedAt: null,
    endReason: null,
    participants: seats,
    ...patch,
  };
  state.voiceCalls = fakeVoiceCalls({ live: [call], guests });
  const path =
    where === "eng"
      ? `c/${ENG_ID}`
      : where === "ada"
        ? `dm/agent/${ADA_ID}`
        : `dm/person/${encodeURIComponent("u-joao")}`;
  const r = await renderApp(`/org/${ORG_ID}/${path}`, { api: createFakeApi(state) });
  await settle(8);
  const socket = r.sockets.sockets.find((s) => s.url.includes("/api/ws")) ?? r.sockets.last();
  await act(async () => socket.open());
  await settle(4);
  await click(screen().getByRole("button", { name: "Entrar" }));
  const mine = () => state.voiceCalls?.live[0]?.participants.find((p) => p.id === ME) ?? seat("person", ME, "in", T0);
  const says = async (next: CallParticipant[], room?: CallMember[], patched: Partial<CallView> = {}) => {
    const now = { ...call, participants: [...next, mine()], ...patched };
    if (state.voiceCalls) state.voiceCalls.live = [now];
    await act(async () => {
      if (room) fakeMediaRooms.at(-1)?.members([member("person", ME), ...room]);
      const type = now.state === "ended" ? "call.ended" : "call.updated";
      socket.push({ type: "event", channelId, event: { type, channelId, call: now } });
      socket.push({ type: "event", scope: "user", event: { type: "calls.changed" } });
    });
    await settle(8);
  };
  const told = (event: { type: string; [key: string]: unknown }) =>
    act(async () => socket.push({ type: "event", scope: "user", event }));
  return { state, says, told, channelId };
}
const joao = (state: CallParticipant["state"], joinedAt: string | null = null): CallParticipant => ({
  ...seat("person", "u-joao", state, joinedAt),
  guest: true,
});

const tile = (identity: string) => {
  const el = document.querySelector<HTMLElement>(`.call-stage [data-call-identity="${identity}"] .ac-call-tile`);
  if (!el) throw new Error(`no tile for ${identity}`);
  return el;
};
const facts = () => document.querySelector(".call-page__facts")?.textContent ?? "";
const ADA = `a:${ADA_ID}`;
const ATLAS = `a:${ATLAS_ID}`;

test("a direct call to an agent rings: its tile, its line and its tone, and nothing says it is in; the pickup starts the clock at 0:00", async () => {
  const { says } = await inCall("ada", [seat("agent", ADA_ID, "joining")]);
  const bar = () => document.querySelectorAll(".call-stage .ac-call-controls button").length;
  const controls = bar();
  expect(tile(ADA).dataset.state).toBe("ringing");
  expect(tile(ADA).textContent).toContain("Chamando");
  expect(tile(ADA).querySelector(".ac-ring-out")).not.toBeNull();
  // No camera, microphone or menu of someone who isn't there.
  expect(within(tile(ADA)).queryByRole("img", { name: "Câmera ligada" })).toBeNull();
  expect(within(tile(ADA)).queryByRole("button")).toBeNull();
  expect(facts()).toContain("Chamando");
  expect(facts()).not.toMatch(/\d/);
  expect(document.body.textContent).not.toContain("em instantes");
  await act(async () => new Promise((done) => setTimeout(done, 750)));
  expect(played).toContain("ringBack");

  // In the room but not hearing yet, for the server: it goes on ringing.
  await says([seat("agent", ADA_ID, "joining")], [member("agent", ADA_ID)]);
  expect(tile(ADA).dataset.state).toBe("ringing");
  expect(tile(ADA).hasAttribute("data-video")).toBe(false);

  const slot = tile(ADA);
  await says([seat("agent", ADA_ID, "in", ago(0))], [member("agent", ADA_ID)]);
  // The same tile, its camera over the face it rang with until it has faded in.
  expect(tile(ADA)).toBe(slot);
  expect(tile(ADA).dataset.state).toBe("listening");
  expect(tile(ADA).hasAttribute("data-video")).toBe(true);
  expect(tile(ADA).querySelector(".ac-ring-out")).toBeNull();
  expect(tile(ADA).textContent).not.toContain("Chamando");
  expect(facts()).toMatch(/^0:0[01]2 na chamada$/);

  expect(controls).toBeGreaterThan(0);
  expect(bar()).toBe(controls);

  // Its voice restarts: it reconnects, never rings, and the clock goes on.
  await says([seat("agent", ADA_ID, "joining", ago(0))], []);
  expect(tile(ADA).hasAttribute("data-dropped")).toBe(true);
  expect(within(tile(ADA)).getByRole("img", { name: "Reconectando" })).toBeTruthy();
  expect(tile(ADA).dataset.state).not.toBe("ringing");
  expect(facts()).toMatch(/^0:0\d2 na chamada$/);
});

test("the caller's tone stops as nobody is called any more, and never plays for one added to a channel's call", async () => {
  const rang = () => played.filter((name) => name === "ringBack").length;
  const wait = () => act(async () => new Promise((done) => setTimeout(done, 750)));
  const { says } = await inCall("ada", [seat("agent", ADA_ID, "joining")]);
  await says([seat("agent", ADA_ID, "left")], []);
  await wait();
  expect(rang()).toBe(0);
  cleanup();
  await inCall("eng", [seat("agent", ATLAS_ID, "joining")]);
  await wait();
  expect(rang()).toBe(0);
});

test("a person rung directly looks the same, and one who joins late never leaves an empty place", async () => {
  const { says } = await inCall("joao", [seat("person", "u-joao", "ringing")]);
  expect(tile("u:u-joao").dataset.state).toBe("ringing");
  expect(facts()).toBe("Chamando");
  await says([seat("person", "u-joao", "joining")]);
  expect(tile("u:u-joao").dataset.state).toBe("ringing");
  await says([seat("person", "u-joao", "in", ago(0))], [member("person", "u-joao")]);
  expect(tile("u:u-joao").dataset.state).toBeUndefined();
  expect(facts()).toMatch(/^0:0[01]2 na chamada$/);
});

test("an agent that called me is connecting: no ringing, no tone, and the clock runs from my answer", async () => {
  await inCall("ada", [seat("agent", ADA_ID, "joining"), seat("person", ME, "in", ago(3000))], {
    startedBy: { kind: "agent", id: ADA_ID },
  });
  expect(tile(ADA).textContent).toContain("Conectando");
  expect(tile(ADA).dataset.state).not.toBe("ringing");
  expect(facts()).not.toContain("Chamando");
  await act(async () => new Promise((done) => setTimeout(done, 750)));
  expect(played).not.toContain("ringBack");
});

test("a channel's call: only the added agent's tile rings, uncounted, last in the people and named as ringing; one in but not there yet too", async () => {
  const { says } = await inCall("eng", [seat("person", "u-joao", "in", T0), seat("agent", ATLAS_ID, "joining")]);
  expect(tile(ATLAS).dataset.state).toBe("ringing");
  expect(facts()).toMatch(/^1:\d\d2 na chamada$/);
  await click(screen().getByRole("button", { name: "Pessoas" }));
  const side = within(screen().getByRole("complementary", { name: "Ao lado da chamada" }));
  const rows = side.getAllByRole("listitem");
  expect(rows).toHaveLength(3);
  expect(rows[2]?.textContent).toContain("Atlas");
  expect(rows[2]?.textContent).toContain("Chamando");
  expect(document.querySelector(".call-page__side-count")?.textContent).toBe("2");
  // The invite list says why it can't be picked again.
  await click(within(document.querySelector(".call-stage") as HTMLElement).getByRole("button", { name: "Convidar" }));
  const row = within(screen().getByRole("dialog")).getByRole("button", { name: /Atlas/ });
  expect(row.textContent).toContain("Chamando");

  await says([seat("person", "u-joao", "in", T0), seat("agent", ATLAS_ID, "in", ago(0))]);
  expect(tile(ATLAS).dataset.state).toBe("ringing");
  await says(
    [seat("person", "u-joao", "in", T0), seat("agent", ATLAS_ID, "in", ago(0))],
    [member("person", "u-joao"), member("agent", ATLAS_ID)],
  );
  expect(tile(ATLAS).dataset.state).toBe("listening");
  expect(facts()).toMatch(/^1:\d\d3 na chamada$/);
});

test("nobody picked up: the conversation names who, with Call again; one that had been in just ends", async () => {
  const { says } = await inCall("ada", [seat("agent", ADA_ID, "joining")]);
  await says([seat("agent", ADA_ID, "missed")], undefined, { state: "ended" });
  const notice = document.querySelector<HTMLElement>(".call-notice");
  expect(notice?.textContent).toContain("Ada não atendeu");
  expect(within(notice as HTMLElement).getByRole("button", { name: "Ligar de novo" })).toBeTruthy();
  cleanup();
  const met = await inCall("ada", [seat("agent", ADA_ID, "in", T0)]);
  await met.says([seat("agent", ADA_ID, "left", T0)], undefined, { state: "ended" });
  expect(document.querySelector(".call-notice")?.textContent).toContain("A chamada terminou.");
});

test("a guest being called rings like anyone: on their tile, marked, uncounted and last in the people", async () => {
  await inCall("ada", [joao("ringing"), seat("agent", ADA_ID, "in", T0)], {}, true);
  expect(tile("u:u-joao").dataset.state).toBe("ringing");
  expect(tile("u:u-joao").textContent).toContain("Chamando");
  expect(facts()).toContain("2 na chamada");
  await click(screen().getByRole("button", { name: "Pessoas" }));
  const rows = within(screen().getByRole("complementary", { name: "Ao lado da chamada" })).getAllByRole("listitem");
  expect(rows).toHaveLength(3);
  expect(rows[2]?.textContent).toContain("João");
  expect(rows[2]?.textContent).toContain("Não está nesta conversa");
  expect(rows[2]?.textContent).toContain("Chamando");
});

test("a guest still being called can be taken out, from their tile and from the people", async () => {
  const seats = [joao("ringing"), seat("agent", ADA_ID, "in", T0)];
  const { state, says } = await inCall("ada", seats, {}, true);
  const removed = () => state.calls.filter((c) => c.method === "calls.removePerson" && c.args[1] === "u-joao").length;
  const choices = (menu: HTMLElement) => within(menu).getAllByRole("menuitem");
  let menu = await openMenu("Ações para João");
  // Nothing to mute or pin in someone who isn't there.
  expect(choices(menu).map((e) => e.textContent)).toEqual(["Ver perfil", "Tirar da chamada"]);
  await click(choices(menu)[1] as HTMLElement);
  expect(removed()).toBe(1);
  // Rung again.
  await says(seats);
  await click(screen().getByRole("button", { name: "Pessoas" }));
  const people = within(screen().getByRole("complementary", { name: "Ao lado da chamada" }));
  menu = await openMenu(people.getByRole("button", { name: "Ações para João" }));
  await click(within(menu).getByRole("menuitem", { name: "Tirar da chamada" }));
  expect(removed()).toBe(2);
});

test("a guest whose silence ended the call is named, and Call again rings them into the next one", async () => {
  const over = { state: "ended", endReason: "empty" } as const;
  const { state, says, channelId } = await inCall("ada", [joao("ringing"), seat("agent", ADA_ID, "in", T0)], {}, true);
  await says([seat("agent", ADA_ID, "left", T0), joao("missed")], undefined, over);
  const notice = document.querySelector<HTMLElement>(".call-notice") as HTMLElement;
  expect(notice.textContent).toContain("João não atendeu");
  await click(within(notice).getByRole("button", { name: "Ligar de novo" }));
  const asked = state.calls.filter((c) => c.method === "calls.start" || c.method === "calls.invitePerson").slice(-2);
  expect(asked.map((c) => [c.method, c.args[1]])).toEqual([
    ["calls.start", expect.any(String)],
    ["calls.invitePerson", "u-joao"],
  ]);
  expect(asked[0]?.args[0]).toBe(channelId);
  cleanup();
  // A server that takes no guests (any more) has nobody to ring again.
  const older = await inCall("ada", [joao("ringing"), seat("agent", ADA_ID, "in", T0)]);
  await older.says([seat("agent", ADA_ID, "left", T0), joao("missed")], undefined, over);
  expect(document.querySelector(".call-notice")?.textContent).toContain("A chamada terminou.");
});

test("taken out while someone still rang: that is what it says, never who didn't pick up nor that it ended", async () => {
  const { says, told, channelId } = await inCall("ada", [seat("agent", ADA_ID, "joining")]);
  await told({ type: "call.ring_ended", callId: "call-1", channelId, reason: "removed" });
  await says([seat("agent", ADA_ID, "missed")], undefined, { state: "ended" });
  const said = document.querySelector(".call-notice")?.textContent;
  expect(said).toContain("Tiraram você da chamada");
  expect(said).not.toContain("não atendeu");
  expect(said).not.toContain("terminou");
});

test("the media says it ended first: still who didn't pick up, never a plain end that then changes", async () => {
  const { state } = await inCall("ada", [seat("agent", ADA_ID, "joining")]);
  if (state.voiceCalls) state.voiceCalls.live = [];
  await act(async () => fakeMediaRooms.at(-1)?.status("ended"));
  await settle(8);
  expect(document.querySelector(".call-notice")?.textContent).toContain("Ada não atendeu");
});

test("away from the call: its small window, the sidebar's card and the conversation's bar say Ringing where the clock goes", async () => {
  const { says } = await inCall("ada", [seat("agent", ADA_ID, "joining")]);
  await click(document.querySelector<HTMLElement>(`nav a[href*="/dm/agent/${ADA_ID}"]`) as HTMLElement);
  expect(document.querySelector(".call-strip .call-clock")?.textContent).toBe("Chamando");
  await click(document.querySelector<HTMLElement>(`nav a[href$="/c/${ENG_ID}"]`) as HTMLElement);
  const mini = () => document.querySelector<HTMLElement>(".call-mini");
  expect(mini()?.querySelector(".call-mini__time")?.textContent).toBe("Chamando");
  expect(mini()?.querySelector(`[data-call-identity="${ADA}"] [data-state="ringing"]`)).not.toBeNull();
  expect(document.querySelector(".ac-voice-conn__state")?.textContent).toBe("Chamando");
  await says([seat("agent", ADA_ID, "in", ago(0))], [member("agent", ADA_ID)]);
  expect(mini()?.querySelector(".call-mini__time")?.textContent).toMatch(/^0:0\d$/);
  expect(document.querySelector(".ac-voice-conn__state")?.textContent).toBe("Conectado");
});

test("a server from before joinedAt: the tile rings, the clock is the call's own, and one seen in reconnects", async () => {
  const older = { startedBy: undefined };
  const { says } = await inCall("ada", [seat("agent", ADA_ID, "joining", "unsaid")], older);
  expect(tile(ADA).dataset.state).toBe("ringing");
  expect(facts()).toMatch(/^1:\d\d/);
  await says([seat("agent", ADA_ID, "in", "unsaid")], [member("agent", ADA_ID)], older);
  expect(tile(ADA).dataset.state).toBe("listening");
  await says([seat("agent", ADA_ID, "joining", "unsaid")], [], older);
  expect(tile(ADA).hasAttribute("data-dropped")).toBe(true);
});

test("a call that ended before this tab was in it leaves no conversation ringing", async () => {
  const state = seedState();
  const channelId = seedDm(state, { type: "agent", id: ADA_ID });
  state.voiceCalls = fakeVoiceCalls({ room: { fail: "connect" } });
  const api = createFakeApi(state);
  const { start, leave } = api.calls;
  api.calls.start = async (...args) => {
    const answer = await start(...args);
    const call: CallView = { ...answer.call, kind: "dm", participants: [seat("agent", ADA_ID, "joining")] };
    // Its agent was refused at once: it is over on the server, whose word came before this answer.
    if (state.voiceCalls) state.voiceCalls.live = [];
    return { ...answer, call: { ...call, startedBy: { kind: "person", id: ME } } };
  };
  api.calls.leave = async (...args) => leave(...args).catch(() => {});
  const { services } = await renderApp(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, { api });
  // A list just read is not read again as a page shows it, as in the app.
  services.queryClient.setDefaultOptions({ queries: { retry: false, staleTime: STALE_MS } });
  await settle(8);
  await click(screen().getByRole("button", { name: "Ligar para Ada" }), 16);
  expect(state.calls.some((c) => c.method === "calls.start" && c.args[0] === channelId)).toBe(true);
  const notice = document.querySelector<HTMLElement>(".call-notice");
  if (!notice) throw new Error("the failed call says nothing");
  await click(within(notice).getByRole("button", { name: "Fechar" }));
  expect(document.querySelectorAll(".call-strip")).toHaveLength(0);
});

test("a call the server refuses says why, and never blames the connection", async () => {
  const state = seedState();
  seedDm(state, { type: "agent", id: ADA_ID });
  state.voiceCalls = fakeVoiceCalls();
  const api = createFakeApi(state);
  api.calls.start = async () => {
    throw new ApiError(403, "audience.only", "Ada answers only its team", { agentName: "Ada", names: ["Maya Demo"] });
  };
  await renderApp(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, { api });
  await settle(8);
  await click(screen().getByRole("button", { name: "Ligar para Ada" }), 16);
  expect(document.body.textContent).toContain("Maya Demo");
  expect(document.querySelector(".call-notice")).toBeNull();
});

test("no call to an agent that doesn't answer me", async () => {
  const state = seedState();
  seedDm(state, { type: "agent", id: ADA_ID });
  state.voiceCalls = fakeVoiceCalls();
  const ada = state.agents.find((a) => a.id === ADA_ID);
  Object.assign(ada ?? {}, { audience: { mode: "owner" }, ownerUserId: "u-maya" });
  await renderApp(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, { api: createFakeApi(state) });
  await settle(8);
  expect(document.body.textContent).toContain("Ada");
  expect(screen().queryAllByRole("button", { name: "Ligar para Ada" })).toHaveLength(0);
});
