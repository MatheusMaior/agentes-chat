import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { MeetingInviteCard, Message } from "@agenteschat/client";
import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { ADA_ID, createFakeApi, ENG_ID, NOW, ORG_ID, seedState } from "./fake-api";
import { fakeVoiceCalls } from "./fakes/calls";
import { renderApp, screen, settle, showIn } from "./render";

afterEach(() => cleanup());

const from = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
const card = (patch: Partial<MeetingInviteCard> = {}): MeetingInviteCard => ({
  inviteId: "inv-1",
  platform: "meet",
  title: "Design review",
  startsAt: from(3 * 24 * 60),
  endsAt: from(3 * 24 * 60 + 60),
  repeats: false,
  role: "organizer",
  organizer: null,
  state: "asked",
  by: null,
  soon: false,
  joined: false,
  error: null,
  ...patch,
});
const guest = (patch: Partial<MeetingInviteCard> = {}) =>
  card({ role: "guest", organizer: "sam@example.com", platform: "teams", ...patch });
const soon = (patch: Partial<MeetingInviteCard> = {}) =>
  card({ state: "going", by: "yes", soon: true, startsAt: from(9), endsAt: from(69), ...patch });

const message = (id: string, meetingInvite: MeetingInviteCard, minute = 0): Message => ({
  id,
  channelId: ENG_ID,
  threadId: null,
  author: { type: "agent", id: ADA_ID },
  body: "Lodi: meeting invitation",
  mentionedAgentIds: [],
  agentRunId: null,
  meta: { bodyCode: "meeting_invite", bodyParams: { name: "Lodi" }, meetingInvite },
  createdAt: new Date(NOW.getTime() + minute * 60_000).toISOString(),
});

type State = ReturnType<typeof seedState>;
/** #eng holding these cards, each in a message of its own. */
async function open(cards: MeetingInviteCard[], prepare: (state: State) => void = () => {}) {
  const state = seedState();
  state.voiceCalls = fakeVoiceCalls();
  cards.forEach((c, i) => {
    state.messages.push(message(`m-${i}`, c, i));
  });
  prepare(state);
  const api = createFakeApi(state);
  const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(6);
  const socket = r.sockets.last();
  await act(async () => socket.open());
  const change = async (invite: MeetingInviteCard) => {
    store(state, invite);
    const event = { type: "meeting_invite.updated", channelId: ENG_ID, messageId: "m-0", invite };
    await act(async () => socket.push({ type: "event", channelId: ENG_ID, event }));
    await settle(4);
  };
  return { state, api, change, services: r.services };
}
/** The first card's message as the server holds it. */
const store = (state: State, meetingInvite: MeetingInviteCard) => {
  const held = state.messages.find((m) => m.id === "m-0");
  if (held) held.meta = { ...held.meta, meetingInvite };
};
const cards = () => screen().getAllByRole("region", { name: /^Lodi · / });
const only = () => screen().getByRole("region", { name: /^Lodi · / });
const names = (el = only()) =>
  within(el)
    .queryAllByRole("button")
    .map((b) => b.textContent);
const says = (el = only()) => el.querySelector(".call-meeting__line [role=status]")?.textContent ?? "";
/** What the gray line under the card's name says. */
const facts = (el = only()) => el.querySelector(".ac-card__sub")?.textContent ?? "";
const press = async (name: string) => {
  await act(async () => fireEvent.click(within(only()).getByRole("button", { name })));
  await settle(4);
};
const answers = (state: State) =>
  state.calls.filter((c) => c.method === "calls.answerMeetingInvite").map((c) => c.args[1]);

describe("a calendar invitation's card", () => {
  test("its organizer says yes, no or always, and takes each back", async () => {
    const { state } = await open([card()]);
    expect(only().getAttribute("aria-label")).toBe("Lodi · Google Meet");
    expect(says()).toMatch(/^Você convidou o Lodi para Design review, .+\d{2}:\d{2}\.$/);
    expect(names()).toEqual(["Sim", "Não", "Sempre entrar nas reuniões que eu organizo"]);
    await press("Sim");
    expect(says()).toMatch(/^Estarei lá, .+\d{2}:\d{2}\.$/);
    expect(names()).toEqual(["Desfazer"]);
    // The sentence no longer names the meeting: the card's head does.
    expect(facts()).toContain("Design review");
    await press("Desfazer");
    expect(facts()).not.toContain("Design review");
    await press("Não");
    expect(says()).toBe("Não vou.");
    expect(facts()).toContain("Design review");
    await press("Desfazer");
    await press("Sempre entrar nas reuniões que eu organizo");
    expect(says()).toContain("nas próximas reuniões que você organizar");
    expect(answers(state)).toEqual(["yes", "undo", "no", "undo", "always"]);
  });

  test("a guest reads who organizes it, no word of a host who lets Lodi in, and has no always", async () => {
    const { change } = await open([guest({ repeats: true })]);
    expect(only().getAttribute("aria-label")).toBe("Lodi · Teams");
    expect(says()).toContain("sam@example.com");
    // On the guest list, Lodi is let in with nobody asked.
    expect(only().textContent).not.toContain("deixar o Lodi entrar");
    expect(names()).toEqual(["Sim", "Não"]);
    // Asked again for every date: their yes promises this one alone.
    expect(only().textContent).not.toContain("se repetir");
    await change(guest({ repeats: true, state: "going", by: "yes" }));
    expect(only().textContent).not.toContain("se repetir");
  });

  test("a repeating event says that its organizer's yes and no cover every date", async () => {
    await open([card({ repeats: true })]);
    expect(only().textContent).toContain("cada vez que ela se repetir");
    await press("Sim");
    expect(says()).toContain("cada vez que ela se repetir");
    await press("Desfazer");
    await press("Não");
    expect(says()).toBe("Não vou a esta nem a nenhuma vez que ela se repetir.");
  });

  test("minutes before: Skip with its undo, and Ask me first only where a yes stands for more than this date", async () => {
    const { state, change } = await open([soon()]);
    expect(says()).toMatch(/^Vou entrar em Design review às \d{2}:\d{2}\.$/);
    expect(names()).toEqual(["Pular"]);
    await press("Pular");
    expect(says()).toBe("Não vou entrar.");
    expect(names()).toEqual(["Desfazer"]);
    await change(soon({ repeats: true }));
    expect(names()).toEqual(["Pular", "Perguntar antes"]);
    await change(soon({ repeats: true, role: "guest", organizer: "sam@example.com" }));
    expect(names()).toEqual(["Pular"]);
    await change(soon({ by: "always" }));
    await press("Perguntar antes");
    expect(names()).toEqual(["Pular"]);
    expect(document.body.textContent).toContain("Vou perguntar antes das próximas.");
    expect(answers(state)).toEqual(["skip", "ask_first"]);
    // Sent already, before its start: the meeting's own card has the way out.
    await change(soon({ by: "always", joined: true }));
    expect(names()).toEqual([]);
    // It started: nothing left to take back here.
    await change(soon({ state: "skipped", startsAt: from(-1) }));
    expect(names()).toEqual([]);
  });

  test("changed, called off, over: each says so with nothing to press, an unanswered question past its time too", async () => {
    const { change } = await open([card({ state: "changed" })]);
    expect(says()).toBe("O link ou o organizador mudou, então estou perguntando de novo.");
    expect(facts()).toContain("Design review");
    expect(names()).toEqual([]);
    await change(card({ state: "off" }));
    expect(says()).toBe("Design review foi cancelada, então não vou.");
    for (const over of [card({ state: "past" }), card({ startsAt: from(-90), endsAt: from(-30) })]) {
      await change(over);
      expect(says()).toBe("Design review já terminou.");
      expect(names()).toEqual([]);
    }
    // Late into it, the question still stands.
    await change(card({ startsAt: from(-5), endsAt: from(30) }));
    expect(names()).toContain("Sim");
  });

  test("it couldn't go: why, in the words a pasted link gets, with what Lodi is busy with one press away", async () => {
    const params = { channelId: ENG_ID, messageId: "m-elsewhere" };
    const { change } = await open([card({ state: "failed", error: { code: "meeting.workspace_full" } })]);
    expect(says()).toBe("Não consegui entrar em Design review.");
    expect(only().querySelector(".ac-notice")?.textContent).toMatch(/\S/);
    expect(names()).toEqual([]);
    await change(card({ state: "failed", error: { code: "meeting.already_there", params } }));
    expect(names()).toEqual(["Abrir"]);
    // No cause to act on: the way on is said all the same.
    await change(card({ state: "failed" }));
    expect(only().textContent).toContain("Me mande o link da reunião aqui e eu entro.");
  });

  test("a card left behind is read from its own message: its invitation asks about the next date in another", async () => {
    const { state } = await open([guest({ repeats: true, state: "no", startsAt: from(-90), endsAt: from(-30) })]);
    expect(state.calls).toContainEqual({ method: "chat.messages", args: [ENG_ID, { around: "m-0", limit: 1 }] });
    expect(says()).toBe("Não vou.");
    expect(names()).toEqual([]);
  });

  test("its longest answers wrap inside the card in the longest languages", async () => {
    const { services } = await open([card({ repeats: true })]);
    for (const lang of ["de", "ru", "fr"] as const) {
      await showIn(services, lang);
      const buttons = within(only()).getAllByRole("button");
      expect(buttons).toHaveLength(3);
      for (const b of buttons) expect(b.classList.contains("ac-btn--wrap")).toBe(true);
    }
  });

  test("an older message of the same invitation keeps its last state and has no buttons", async () => {
    await open([card({ state: "going", by: "yes" }), soon()]);
    const [old, last] = cards();
    expect(says(old)).toContain("Estarei lá");
    expect(names(old)).toEqual([]);
    expect(names(last)).toEqual(["Pular"]);
  });

  test("while an answer is on its way everything waits; refused, it says why and can be pressed again", async () => {
    const { state, api } = await open([card()]);
    const calls = state.voiceCalls;
    if (!calls) throw new Error("no calls");
    const answer = api.calls.answerMeetingInvite;
    let go = () => {};
    api.calls.answerMeetingInvite = async (...args) => {
      await new Promise<void>((done) => {
        go = done;
      });
      return answer(...args);
    };
    calls.meetingRefuses = "meeting.off";
    await press("Sim");
    const buttons = within(only()).getAllByRole("button") as HTMLButtonElement[];
    expect(buttons.map((b) => b.disabled)).toEqual([true, true, true]);
    await act(async () => go());
    await settle(4);
    expect(only().querySelector(".ac-notice")?.textContent).toMatch(/\S/);
    calls.meetingRefuses = undefined;
    await press("Sim");
    await act(async () => go());
    await settle(4);
    expect(only().querySelector(".ac-notice")).toBeNull();
    expect(says()).toContain("Estarei lá");
  });

  test("an answer that no longer fits brings the card as it is now", async () => {
    const { state } = await open([card()]);
    const calls = state.voiceCalls;
    if (!calls) throw new Error("no calls");
    store(state, card({ state: "off" }));
    calls.meetingRefuses = "meeting.invite_changed";
    await press("Sim");
    await waitFor(() => expect(says()).toContain("foi cancelada"));
    expect(only().querySelector(".ac-notice")).toBeNull();
  });

  test("at its worst: a stranger's title is plain text, whole; none at all reads as untitled", async () => {
    const title = `<b>Q&A</b> **[x](https://example.com)** {{when}} $t(common.cancel) ${"planejamento".repeat(12)}`;
    const organizer = `${"someone.with.a.long.name".repeat(4)}@subsidiary.example.com`;
    const { change } = await open([guest({ title, organizer })]);
    expect(only().querySelector('b[dir="auto"]')?.textContent).toBe(title);
    expect(only().querySelector("a")).toBeNull();
    expect(says()).toContain(organizer);
    await change(card({ title: "", repeats: true }));
    expect(says()).toContain("Reunião sem título");
  });

  test("someone whose role doesn't write here reads the card and presses nothing", async () => {
    await open([card()], (s) => {
      for (const o of s.me?.organizations ?? []) o.permissions = ["read"];
    });
    expect(says()).toContain("Design review");
    expect(names()).toEqual([]);
  });
});
