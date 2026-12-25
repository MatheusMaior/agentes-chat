import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import {
  type ArtifactDetail,
  type CallMeetingCard,
  type CallRecapCard,
  MEETING_REASONS,
  type Message,
} from "@agenteschat/client";
import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { ADA_ID, createFakeApi, ENG_ID, NOW, ORG_ID, seedState } from "./fake-api";
import { fakeVoiceCalls } from "./fakes/calls";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const card = (patch: Partial<CallMeetingCard> = {}): CallMeetingCard => ({
  v: 1,
  meetingId: "meet-1",
  callId: "call-meet",
  agentId: ADA_ID,
  byUserId: "u-joao",
  platform: "meet",
  state: "starting",
  reason: null,
  shown: null,
  startedAt: ago(2),
  stateAt: ago(1),
  joinedAt: null,
  endedAt: null,
  againUntil: null,
  ...patch,
});
const ended = (reason: CallMeetingCard["reason"], patch: Partial<CallMeetingCard> = {}) =>
  card({ state: "ended", reason, endedAt: ago(0), ...patch });
const inside = (patch: Partial<CallMeetingCard> = {}) => card({ state: "in", joinedAt: ago(5), ...patch });

const message = (id: string, meta: Message["meta"]): Message => ({
  id,
  channelId: ENG_ID,
  threadId: null,
  author: { type: "agent", id: ADA_ID },
  body: "Outside meeting",
  mentionedAgentIds: [],
  agentRunId: null,
  meta,
  createdAt: NOW.toISOString(),
});

type State = ReturnType<typeof seedState>;
/** #eng holding these meetings' cards, and `more` of the conversation. */
async function open(
  cards: CallMeetingCard[],
  prepare: (state: State, api: ReturnType<typeof createFakeApi>) => void = () => {},
) {
  const state = seedState();
  state.voiceCalls = fakeVoiceCalls({ meetings: Object.fromEntries(cards.map((c) => [c.meetingId, c])) });
  for (const c of cards) state.messages.push(message(`m-${c.meetingId}`, { bodyCode: "call_meeting", callMeeting: c }));
  const api = createFakeApi(state);
  prepare(state, api);
  const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(6);
  const socket = r.sockets.last();
  await act(async () => socket.open());
  const change = async (meeting: CallMeetingCard) => {
    const event = { type: "call_meeting.updated", channelId: ENG_ID, messageId: `m-${meeting.meetingId}`, meeting };
    await act(async () => socket.push({ type: "event", channelId: ENG_ID, event }));
    await settle(4);
  };
  /** The connection drops with what happens meanwhile unheard, and comes back. */
  const drop = async () => {
    const was = r.sockets.last();
    await act(async () => was.drop());
    await waitFor(() => expect(r.sockets.last()).not.toBe(was), { timeout: 3000 });
    await act(async () => r.sockets.last().open());
    await settle(4);
  };
  return { state, api, change, drop, router: r.router };
}
const cards = () => screen().getAllByRole("region", { name: /^Lodi · / });
const only = () => screen().getByRole("region", { name: /^Lodi · / });
const button = (name: string, within_ = only()) => within(within_).getByRole("button", { name }) as HTMLButtonElement;
const press = async (name: string) => {
  await act(async () => fireEvent.click(button(name)));
  await settle(4);
};
const status = () => within(only()).getByRole("status").textContent;
const names = (el = only()) =>
  within(el)
    .queryAllByRole("button")
    .map((b) => b.textContent);
const asked = (state: State) => state.calls.filter((c) => c.method.startsWith("calls."));

describe("an outside meeting's card", () => {
  test("one card follows the meeting: on the way, at the door, in, showing a file, over", async () => {
    const { change } = await open([card({ stateAt: ago(4) })]);
    const clock = () =>
      only().querySelector(".call-meeting__state time, .call-meeting__state > :last-child")?.textContent;
    expect(status()).toBe("O Lodi está a caminho");
    // Where the host lets it in stands there before it is needed.
    const how = only().querySelector(".call-meeting__how")?.textContent;
    expect(how).toContain("Lodi AI");
    expect(names()).toEqual(["Cancelar"]);

    await change(card({ state: "waiting", stateAt: ago(3) }));
    expect(only().querySelector(".call-meeting__how")?.textContent).toBe(how as string);
    expect(clock()).toMatch(/^(2:5\d|3:0\d)$/);
    expect(names()).toEqual(["Cancelar"]);

    await change(inside());
    expect(status()).toBe("O Lodi está na reunião");
    expect(only().querySelector(".call-meeting__how")).toBeNull();
    expect(clock()).toMatch(/^(4:5\d|5:0\d)$/);
    expect(names()).toEqual(["Sair"]);

    await change(inside({ shown: { kind: "file", id: "gone" } }));
    expect(only().querySelector(".call-meeting__shown b")?.textContent).toBe("um arquivo");
    expect(names()).toEqual(["Parar de mostrar", "Sair"]);

    await change(ended("meeting_ended", { joinedAt: ago(5) }));
    expect(status()).toBe("A reunião terminou");
    expect(only().querySelector(".call-meeting__shown")).toBeNull();
    expect(names()).toEqual(["Mandar outro link"]);
    expect(cards()).toHaveLength(1);
  });

  test("Cancel, Leave and Stop showing each ask once, wait, and leave the card as the server answers", async () => {
    const { state, api } = await open([inside({ shown: { kind: "file", id: "gone" } })]);
    const calls = state.voiceCalls;
    if (!calls) throw new Error("no calls");
    const answer = api.calls.showInMeeting;
    let go = () => {};
    api.calls.showInMeeting = async (...args) => {
      await new Promise<void>((done) => {
        go = done;
      });
      return answer(...args);
    };
    await press("Parar de mostrar");
    expect(
      within(only())
        .getAllByRole("button")
        .every((b) => (b as HTMLButtonElement).disabled),
    ).toBe(true);
    go();
    await settle(4);
    expect(asked(state).at(-1)).toMatchObject({ method: "calls.showInMeeting", args: ["meet-1", null] });
    expect(names()).toEqual(["Sair"]);

    // Refused: why, in the card, and the button there to try again.
    calls.meetingRefuses = "meeting.busy";
    await press("Sair");
    expect(only().querySelector(".ac-notice")?.textContent).toContain("Lodi");
    expect(button("Sair").disabled).toBe(false);
    calls.meetingRefuses = undefined;
    await press("Sair");
    expect(asked(state).at(-1)).toMatchObject({ method: "calls.leaveMeeting", args: ["meet-1"] });
    expect(within(only()).getByRole("status").textContent).toBe("O Lodi saiu da reunião");
    expect(only().querySelector(".ac-notice")).toBeNull();
  });

  test("a card Lodi was sent out again after asks for no link any more", async () => {
    const { change } = await open([ended("sign_in_needed"), card({ meetingId: "meet-2" })], (s) => {
      const last = s.messages.at(-1);
      if (last) last.createdAt = new Date(NOW.getTime() + 60_000).toISOString();
    });
    expect(cards().map((el) => names(el))).toEqual([[], ["Cancelar"]]);
    // It still leads to what is its own.
    await change(ended("bots_blocked", { platform: "teams" }));
    expect(names(cards()[0])).toEqual(["Copiar o nome da opção"]);
  });

  test("nobody let Lodi in: who sent it asks again, once; anyone else sends another link", async () => {
    const later = new Date(Date.now() + 3_600_000).toISOString();
    const { state, change } = await open([ended("not_admitted", { againUntil: later })], (s) => {
      if (s.me) s.me.user.id = "u-joao";
    });
    expect(names()).toEqual(["Pedir de novo"]);
    await press("Pedir de novo");
    expect(asked(state).at(-1)).toMatchObject({ method: "calls.meetingAgain", args: ["meet-1"] });
    // The new asking has a card of its own: this one stays as it ended, with nothing to press, its link gone too.
    await change(ended("not_admitted"));
    expect(status()).toContain("Ninguém");
    expect(names()).toEqual([]);
  });

  test("Send another link puts the person at the composer, talking to Lodi", async () => {
    await open([ended("sign_in_needed")]);
    await press("Mandar outro link");
    expect(document.activeElement?.closest(".composer, .ac-composer, form")).not.toBeNull();
  });

  test("a company that keeps AI guests out: the setting's own name is copied for its admin", async () => {
    const wrote: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text: string) => void wrote.push(text) },
    });
    await open([ended("bots_blocked", { platform: "teams" })]);
    await press("Copiar o nome da opção");
    expect(wrote).toEqual([expect.stringContaining("ExternalBotAccessMode")]);
    expect(names()).toEqual(["Copiado"]);
  });

  test("over with a recap in the conversation: the way on is the recap", async () => {
    const recap = { v: 1, callId: "call-meet", title: "Plano", outside: true, startedAt: ago(30), endedAt: ago(1) };
    const { state } = await open([ended("alone", { joinedAt: ago(30) })], (s) => {
      s.messages.push(
        message("m-recap", {
          bodyCode: "call_recap",
          callRecap: {
            ...recap,
            state: "ready",
            durationMs: 29 * 60_000,
            participants: [],
            overview: "",
            decisions: [],
            actionItems: [],
            openQuestions: [],
            transcriptUntil: null,
          } as unknown as CallRecapCard,
        }),
      );
    });
    expect(state.messages.some((m) => m.id === "m-recap")).toBe(true);
    expect(names()).toEqual(["Ver o resumo"]);
    expect(document.querySelector(".call-recap")?.textContent).toContain("Reunião de fora");
  });

  test("on Teams, until it ends, it says nobody can be told apart there and to ask here; on Meet it never does", async () => {
    const line = "No Teams, o Lodi não consegue saber quem é quem. Melhor pedir aqui.";
    const says = () => screen().queryAllByText(line).length;
    for (const [c, times] of [
      [card({ platform: "teams" }), 1],
      [card({ platform: "teams", state: "waiting" }), 1],
      [inside({ platform: "teams" }), 1],
      [ended("meeting_ended", { platform: "teams" }), 0],
      [card(), 0],
      [inside(), 0],
    ] as const) {
      await open([c], (state) => {
        state.meetingGoogle = { available: true, signsIn: false, email: null, offer: true };
        if (state.me) state.me.user.id = "u-joao";
      });
      expect(says()).toBe(times);
      if (c.platform === "teams") expect(screen().queryByRole("button", { name: "Conectar o Google" })).toBeNull();
      cleanup();
    }
  });

  test("at its worst: a file's whole name and an agent's screen, each said in full", async () => {
    const title = `Planejamento ${"consolidado".repeat(9)} final revisado para a reunião de quinta.xlsx`;
    await open(
      [
        inside({ shown: { kind: "file", id: "long" } }),
        inside({ meetingId: "meet-2", platform: "teams", joinedAt: ago(171), shown: { kind: "screen", id: ADA_ID } }),
        ended("sign_in_needed", { meetingId: "meet-3" }),
      ],
      (_, api) => {
        api.artifacts.get = async () => ({ id: "long", kind: "spreadsheet", title, version: 1 }) as ArtifactDetail;
      },
    );
    const [file, screenOf] = cards();
    expect(file?.querySelector(".call-meeting__shown")?.textContent).toBe(`A reunião está vendo ${title}`);
    expect(screenOf?.querySelector(".call-meeting__shown")?.textContent).toBe("A reunião está vendo Tela de Ada");
    expect(names(screenOf)).toEqual(["Parar de mostrar", "Sair"]);
  });

  test("asks an older server still holds are not drawn: Lodi does what each may have, or says no, in the meeting", async () => {
    const asks = [{ id: "one", text: "How many red chairs are left?", at: ago(1) }];
    const meeting = { ...inside(), asks } as CallMeetingCard;
    await open([meeting], (s) => {
      if (s.me) s.me.user.id = "u-joao";
    });
    expect(only().textContent).not.toContain("red chairs");
    expect(names()).toEqual(["Sair"]);
  });

  describe("who was there from outside", () => {
    const recapped = (outsiders?: { name: string }[]) =>
      message("m-recap", {
        bodyCode: "call_recap",
        callRecap: {
          v: 1,
          callId: "call-meet",
          title: "Catalog",
          outside: true,
          startedAt: ago(30),
          endedAt: ago(1),
          state: "posted",
          participants: [{ kind: "agent", id: ADA_ID, name: "Ada" }],
          ...(outsiders ? { outsiders } : {}),
        } as unknown as CallRecapCard,
      });
    const opened = async () => {
      await act(async () => fireEvent.click(screen().getByRole("button", { name: "Abrir o resumo" })));
      await settle(4);
      return screen().getByRole("dialog", { name: "Catalog" });
    };
    const long = "Wolfeschlegelsteinhausenbergerdorff".repeat(3).slice(0, 80);

    test("the recap names them after the workspace's own; an older one, or a meeting of our own, says nothing", async () => {
      await open([], (s) => s.messages.push(recapped([{ name: "R" }, { name: long }])));
      expect((await opened()).textContent).toContain(`Também na reunião: R, ${long}`);
      cleanup();
      for (const none of [undefined, []]) {
        await open([], (s) => s.messages.push(recapped(none)));
        expect((await opened()).textContent).not.toContain("Também na reunião");
        cleanup();
      }
      const forty = Array.from({ length: 40 }, (_, i) => ({ name: `Guest ${i}` }));
      await open([], (s) => s.messages.push(recapped(forty)));
      // Every name is there to read, never "and 38 more".
      expect((await opened()).textContent).toMatch(/Guest 0, .*Guest 39/);
    });

    test("the transcript names who said each line there, and nobody when nobody is known", async () => {
      await open([], (s) => {
        s.messages.push(recapped([{ name: "Rui Prado" }]));
        const at = (startMs: number) => ({
          startMs,
          endMs: startMs + 500,
          lang: null,
          speaker: "u:meet_1",
          outside: true,
        });
        s.voiceCalls = fakeVoiceCalls({
          transcripts: {
            "call-meet": [
              { ...at(0), name: "Rui Prado", text: "The dates look good." },
              { ...at(600), name: "Bia Lemos", text: "I agree." },
              { ...at(1200), text: "Who was that?" },
            ] as never,
          },
        });
      });
      const tab = within(await opened()).getByRole("tab", { name: "Transcrição" });
      await act(async () => fireEvent.mouseDown(tab, { button: 0 }));
      await settle(8);
      const said = [...document.querySelectorAll(".call-recap__line")].map((l) => l.textContent);
      expect(said).toEqual(["0:00Rui PradoThe dates look good.", "0:00Bia LemosI agree.", "0:01AlguémWho was that?"]);
    });
  });

  test("a refusal that has a way on leads there: what Lodi is busy with, or the plans for who pays", async () => {
    const later = new Date(Date.now() + 3_600_000).toISOString();
    const { state, router } = await open([ended("not_admitted", { againUntil: later })], (s) => {
      if (s.me) s.me.user.id = "u-joao";
      s.authConfig = { ...s.authConfig, billingUrl: "https://billing.example.com" };
    });
    const calls = state.voiceCalls;
    if (!calls) throw new Error("no calls");
    calls.meetingRefuses = "meeting.already_there";
    await press("Pedir de novo");
    // Someone who doesn't read where it is: nothing to open.
    expect(names()).toEqual(["Pedir de novo"]);
    calls.meetingRefuses = "meeting.voice_capped";
    await press("Pedir de novo");
    expect(names()).toEqual(["Ver planos", "Pedir de novo"]);
    calls.meetingRefuses = "meeting.already_there";
    calls.meetingRefusal = { channelId: ENG_ID, messageId: "m-elsewhere" };
    await press("Pedir de novo");
    await press("Abrir");
    expect(router.state.location.href).toContain("m-elsewhere");
  });

  test("someone whose role doesn't write here reads the card and presses nothing", async () => {
    const { change } = await open([inside()], (s) => {
      for (const o of s.me?.organizations ?? []) o.permissions = ["read"];
    });
    expect(names()).toEqual([]);
    expect(within(only()).getByRole("status").textContent).toBe("O Lodi está na reunião");
    await change(ended("removed"));
    expect(names()).toEqual([]);
    // What only reads or copies is theirs too.
    await change(ended("bots_blocked", { platform: "teams" }));
    expect(names()).toEqual(["Copiar o nome da opção"]);
  });

  test("an end that never reached this tab: the card is read again once the connection is back", async () => {
    const { state, api, drop } = await open([inside()], (s) => {
      // The conversation went on since: what it reads again is what came after this.
      const since = new Date(NOW.getTime() + 60 * 60_000).toISOString();
      s.messages.push({ ...message("m-since", {}), body: "E o orçamento?", createdAt: since });
    });
    const read = api.calls.meeting;
    api.calls.meeting = async (...args) => {
      await new Promise((done) => setTimeout(done, 20)); // its own answer, not the conversation's
      return read(...args);
    };
    // Read whole once while it is open: from then on a short drop brings only what is newer than its last message.
    await drop();
    expect(names()).toEqual(["Sair"]);
    const over = ended("alone", { stateAt: ago(0) });
    if (state.voiceCalls?.meetings) state.voiceCalls.meetings["meet-1"] = over;
    state.messages = state.messages.map((m) =>
      m.id === "m-meet-1" ? message(m.id, { bodyCode: "call_meeting", callMeeting: over }) : m,
    );
    await drop();
    await waitFor(() => expect(status()).toBe("Todo mundo saiu, então o Lodi saiu também"), { timeout: 3000 });
    expect(only().querySelector(".call-clock")).toBeNull();
  });

  test("an answer slower than the meeting's end doesn't put Lodi back in it", async () => {
    const { state, api, change } = await open([inside({ shown: { kind: "file", id: "gone" } })]);
    const calls = state.voiceCalls;
    if (!calls) throw new Error("no calls");
    const answer = api.calls.showInMeeting;
    let go = () => {};
    api.calls.showInMeeting = async (...args) => {
      const late = await answer(...args);
      await new Promise<void>((done) => {
        go = done;
      });
      return late;
    };
    await press("Parar de mostrar");
    await change(ended("removed", { joinedAt: ago(5), stateAt: ago(0) }));
    await act(async () => go());
    await settle(4);
    expect(status()).toBe("O Lodi foi removido");
  });

  test("a refusal said in one state is gone in the next", async () => {
    const { state, change } = await open([card({ state: "waiting" })]);
    if (state.voiceCalls) state.voiceCalls.meetingRefuses = "meeting.busy";
    await press("Cancelar");
    expect(only().querySelector(".ac-notice")).not.toBeNull();
    await change(inside());
    expect(only().querySelector(".ac-notice")).toBeNull();
  });

  test("a live outside meeting is nobody's call to join from here", async () => {
    await open([inside()], (s) => {
      s.voiceCalls?.live.push({
        id: "call-meet",
        channelId: ENG_ID,
        kind: "channel",
        state: "live",
        startedAt: ago(5),
        endedAt: null,
        endReason: null,
        meetingId: "meet-1",
        participants: [{ kind: "agent", id: ADA_ID, state: "in", voice: "on" }],
      });
    });
    expect(screen().queryByRole("button", { name: "Entrar" })).toBeNull();
    const call = screen().getByRole("button", { name: "O Lodi está em uma reunião de fora, enviado daqui" });
    expect((call as HTMLButtonElement).disabled).toBe(true);
  });

  test("every way it can end says why and has a way on, on both services", async () => {
    const all = MEETING_REASONS.flatMap((reason, i) => [
      ended(reason, { meetingId: `g-${i}` }),
      ended(reason, { meetingId: `t-${i}`, platform: "teams", joinedAt: ago(9) }),
    ]);
    await open(all);
    expect(cards()).toHaveLength(all.length);
    for (const el of cards()) {
      expect(within(el).getByRole("status").textContent).not.toMatch(/callMeeting|\{\{|^$/);
      expect(names(el)).toHaveLength(1);
    }
    expect(document.body.textContent).toContain("Um link do Teams funciona.");
  });
});
