import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { CallView } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { openMenu } from "./catalog";
import { ADA_ID, createFakeApi, ENG_ID, NOW, ORG_ID, seedDm, seedState } from "./fake-api";
import { type FakeRoom, fakeMediaRooms, fakeVoiceCalls } from "./fakes/calls";
import { renderApp, screen, settle } from "./render";

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  localStorage.clear();
});

type State = ReturnType<typeof seedState>;
const ME = "u-walter";
const NOA = "u-noa";
/** A direct conversation between João and Ada, on no list of mine. */
const THEIRS = "dm-joao-ada";

const click = async (el: HTMLElement) => {
  await act(async () => fireEvent.click(el));
  await settle(8);
};

const person = (id: string, more: Partial<CallView["participants"][number]> = {}) =>
  ({ kind: "person", id, state: "in", voice: null, ...more }) as const;
const ada = { kind: "agent", id: ADA_ID, state: "in", voice: "on" } as const;

const live = (call: Partial<CallView> & Pick<CallView, "id" | "channelId" | "participants">): CallView => ({
  kind: "dm",
  state: "live",
  startedAt: NOW.toISOString(),
  endedAt: null,
  endReason: null,
  ...call,
});

const withNoa = (state: State) => {
  const joao = state.members.find((m) => m.userId === "u-joao");
  if (joao) state.members.push({ ...joao, userId: NOA, name: "Noa", email: "noa@example.com" });
  return state;
};

/** João's direct call with Ada, which someone brought me into. */
const asGuest = (state: State, room: FakeRoom = {}) => {
  state.voiceCalls = fakeVoiceCalls({
    room,
    guests: true,
    live: [
      live({
        id: "call-theirs",
        channelId: THEIRS,
        guest: true,
        participants: [ada, person("u-joao"), person(ME, { state: "ringing", guest: true })],
      }),
    ],
  });
  return state;
};

const openAt = async (state: State, path = `/org/${ORG_ID}/c/${ENG_ID}`) => {
  const r = await renderApp(path, { api: createFakeApi(state) });
  await settle(6);
  const socket = r.sockets.sockets.find((s) => s.url.includes("/api/ws")) ?? r.sockets.last();
  await act(async () => socket.open());
  return { r, socket };
};
const page = () => document.querySelector<HTMLElement>("main.call-page");
const path = (r: Awaited<ReturnType<typeof renderApp>>) => r.router.state.location.pathname;
const guestRow = () => screen().queryByRole("link", { name: "Entrar: Chamada direta" });

describe("a guest in someone's direct call", () => {
  test("the ring and the call's page say Direct call, and its conversation is never followed", async () => {
    const { r, socket } = await openAt(asGuest(seedState()));
    const ring = {
      type: "call.ringing",
      callId: "call-theirs",
      channelId: THEIRS,
      kind: "dm",
      from: { kind: "person", id: "u-joao" },
    };
    await act(async () => socket.push({ type: "event", scope: "user", event: ring }));
    await settle(6);
    const dialog = screen().getByRole("dialog", { name: "João está ligando" });
    expect(dialog.textContent).toContain("Chamada direta");
    await click(within(dialog).getByRole("button", { name: "Atender" }));
    expect(path(r)).toBe(`/org/${ORG_ID}/call/${THEIRS}`);
    expect(page()?.getAttribute("aria-label")).toBe("Chamada direta");
    expect(within(page() as HTMLElement).getByRole("heading", { level: 1 }).textContent).toContain("Chamada direta");
    expect(JSON.stringify(socket.sent)).not.toContain(THEIRS);
  });

  test("the chat panel holds one line, not the conversation, and nobody is invited or recorded from here", async () => {
    await openAt(asGuest(seedState()));
    await click(guestRow() as HTMLElement);
    const here = within(page() as HTMLElement);
    if (!here.queryByRole("complementary")) await click(here.getByRole("button", { name: "Chat" }));
    const side = here.getByRole("complementary");
    expect(side.textContent).toContain("Este chat, a transcrição e a gravação ficam na conversa direta.");
    expect(side.querySelector("textarea, [contenteditable]")).toBeNull();
    const bar = document.querySelector<HTMLElement>(".call-stage .ac-call-controls");
    if (!bar) throw new Error("no call bar");
    expect(within(bar).queryByRole("button", { name: "Convidar" })).toBeNull();
    expect(within(bar).queryByRole("button", { name: "Gravar" })).toBeNull();
    // What an agent in it does here is the people's of the conversation to change.
    const menu = await openMenu("Ações para Ada");
    expect(within(menu).queryByRole("menuitem", { name: "Tirar da chamada" })).toBeNull();
  });

  test("leaving goes to the workspace's home, and a row above the direct messages is the way back in", async () => {
    const { r } = await openAt(asGuest(seedState()));
    await click(guestRow() as HTMLElement);
    expect(path(r)).toBe(`/org/${ORG_ID}/call/${THEIRS}`);
    // In it, the row steps aside.
    expect(guestRow()).toBeNull();
    const bar = document.querySelector<HTMLElement>(".call-stage .ac-call-controls") as HTMLElement;
    await click(within(bar).getByRole("button", { name: "Sair" }));
    expect(page()).toBeNull();
    expect(path(r)).not.toContain(THEIRS);
    const row = guestRow() as HTMLElement;
    expect(row.textContent).toContain("Chamada direta");
    const people = document.querySelector('[data-section="people"]') as HTMLElement;
    expect(row.compareDocumentPosition(people) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await click(row);
    expect(path(r)).toBe(`/org/${ORG_ID}/call/${THEIRS}`);
  });

  test("the call ended for everyone reaches a guest on their own events: home, and why", async () => {
    const state = asGuest(seedState());
    const { r, socket } = await openAt(state);
    await click(guestRow() as HTMLElement);
    const call = state.voiceCalls?.live[0] as CallView;
    const ended = { ...call, state: "ended" as const, endedAt: NOW.toISOString(), endReason: "ended" };
    if (state.voiceCalls) state.voiceCalls.live = [];
    await act(async () =>
      socket.push({ type: "event", scope: "user", event: { type: "call.ended", channelId: THEIRS, call: ended } }),
    );
    await settle(8);
    expect(page()).toBeNull();
    expect(path(r)).not.toContain(THEIRS);
    expect(document.body.textContent).toContain("A chamada terminou");
    expect(guestRow()).toBeNull();
  });

  test("a call that couldn't connect says so on its page, with Try again", async () => {
    const { r } = await openAt(asGuest(seedState(), { fail: "connect" }));
    await click(guestRow() as HTMLElement);
    expect(path(r)).toBe(`/org/${ORG_ID}/call/${THEIRS}`);
    expect(within(page() as HTMLElement).getByRole("alert")).toBeTruthy();
    expect(within(page() as HTMLElement).getByRole("button", { name: "Tentar de novo" })).toBeTruthy();
  });

  test("away from it, the small window and the sidebar's card name it Direct call", async () => {
    await openAt(asGuest(seedState()));
    await click(guestRow() as HTMLElement);
    await click(document.querySelector<HTMLElement>(`nav a[href$="/c/${ENG_ID}"]`) as HTMLElement);
    expect(screen().getByRole("complementary", { name: "Chamada direta" })).toBeTruthy();
    expect(document.querySelector(".call-mini__who b")?.textContent).toBe("Chamada direta");
    expect(within(screen().getByRole("region", { name: "Na chamada" })).getByText("Chamada direta")).toBeTruthy();
    expect(fakeMediaRooms.length).toBeGreaterThan(0);
  });
});

describe("bringing someone into my direct call", () => {
  /** My direct conversation with João, its call on, Noa a guest in it (or not yet). */
  const mine = (guests: boolean | undefined, people: CallView["participants"] = [], role?: "member") => {
    const state = withNoa(seedState());
    const channelId = seedDm(state, { type: "person", id: "u-joao" });
    const org = state.me?.organizations[0];
    if (org && role) org.role = role;
    state.voiceCalls = fakeVoiceCalls({
      ...(guests === undefined ? {} : { guests }),
      live: [live({ id: "call-mine", channelId, participants: [person("u-joao"), ...people] })],
    });
    return { state, at: `/org/${ORG_ID}/call/${channelId}` };
  };
  const join = async () => click(within(page() as HTMLElement).getByRole("button", { name: "Entrar" }));
  const inviting = async () => {
    const bar = document.querySelector<HTMLElement>(".call-stage .ac-call-controls") as HTMLElement;
    await click(within(bar).getByRole("button", { name: "Convidar" }));
    return within(screen().getByRole("dialog"));
  };

  test("the list has everyone else, marked as only for the call, and picking one rings them", async () => {
    const { state, at } = mine(true);
    await openAt(state, at);
    await join();
    const list = await inviting();
    const noa = list.getByRole("button", { name: /Noa/ });
    expect(noa.textContent).toContain("Não está nesta conversa, entra só na chamada");
    await click(noa);
    expect(state.calls.some((c) => c.method === "calls.invitePerson" && c.args[1] === NOA)).toBe(true);
  });

  test("on a server that takes no guests, the conversation's people alone", async () => {
    const { state, at } = mine(undefined);
    await openAt(state, at);
    await join();
    expect((await inviting()).queryByRole("button", { name: /Noa/ })).toBeNull();
  });

  test("a guest is marked for everyone, and a member who isn't an admin can take them out, not the others", async () => {
    const { state, at } = mine(true, [person(NOA, { guest: true })], "member");
    await openAt(state, at);
    await join();
    const shut = async (menu: HTMLElement) => {
      await act(async () => fireEvent.keyDown(menu, { key: "Escape" }));
      await settle(2);
    };
    let menu = await openMenu("Ações para João");
    expect(within(menu).queryByRole("menuitem", { name: "Tirar da chamada" })).toBeNull();
    await shut(menu);
    menu = await openMenu("Ações para Noa");
    expect(menu.textContent).toContain("Não está nesta conversa");
    await shut(menu);
    await click(within(page() as HTMLElement).getByRole("button", { name: "Pessoas" }));
    const side = within(page() as HTMLElement).getByRole("complementary");
    const row = [...side.querySelectorAll("li")].find((li) => li.textContent?.includes("Noa"));
    expect(row?.textContent).toContain("Não está nesta conversa");
    expect(side.textContent?.match(/Não está nesta conversa/g)).toHaveLength(1);
    await click(within(page() as HTMLElement).getByRole("button", { name: "Pessoas" }));
    menu = await openMenu("Ações para Noa");
    await click(within(menu).getByRole("menuitem", { name: "Tirar da chamada" }));
    expect(state.calls.some((c) => c.method === "calls.removePerson" && c.args[1] === NOA)).toBe(true);
  });
});
