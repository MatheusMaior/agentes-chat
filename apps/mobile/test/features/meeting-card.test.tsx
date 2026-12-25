import { expect, test } from "bun:test";
import {
  type ApiClient,
  ApiError,
  type CallMeetingCard,
  cacheMessageMeta,
  type Message,
  useMessages,
} from "@agenteschat/client";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { act, useState } from "react";
import {
  ADA_ID,
  ATLAS_ID,
  controls,
  ENG_ID,
  GENERAL_ID,
  ORG_ID,
  on,
  phone,
  press,
  seedState,
  settle,
  show,
  until,
  words,
} from "../render";

const { connect, draft, openChat, pass, sockets } = await import("../chat");
const { useCallEntry, useCallStrip } = await import("../../src/features/calls/entry");
const { Text } = await import("../../src/ui");
const { EventLine } = await import("../../src/features/chat/EventLine");
const { callRecapOf } = await import("../../src/features/calls/logic");
const { openRecap, RecapCard } = await import("../../src/features/calls/RecapCard");
const { RecapScreen } = await import("../../src/features/calls/RecapScreen");

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const MIN = 60_000;
const ME = seedState().me?.user.id ?? "";

const cardOf = (patch: Partial<CallMeetingCard> = {}): CallMeetingCard => ({
  v: 1,
  meetingId: "m1",
  callId: "call-1",
  agentId: ADA_ID,
  byUserId: ME,
  platform: "meet",
  state: "waiting",
  reason: null,
  shown: null,
  startedAt: ago(5 * MIN),
  stateAt: ago(42_500),
  joinedAt: null,
  endedAt: null,
  againUntil: null,
  ...patch,
});
const ended = (reason: CallMeetingCard["reason"], patch: Partial<CallMeetingCard> = {}) =>
  cardOf({ state: "ended", reason, endedAt: ago(MIN), ...patch });
const again = { againUntil: new Date(Date.now() + 50 * MIN).toISOString() };

const line = (meta: Message["meta"], id = "msg-meeting"): Message => ({
  ...(seedState().messages[0] as Message),
  id,
  channelId: GENERAL_ID,
  author: { type: "agent", id: ADA_ID },
  body: "Lodi: outside meeting",
  createdAt: ago(6 * MIN),
  meta,
});
const draw = (
  card: CallMeetingCard | Record<string, unknown>,
  { writes = true, ...options }: Parameters<typeof show>[1] & { writes?: boolean } = {},
) =>
  show(
    <EventLine
      message={line({ bodyCode: "call_meeting", bodyParams: { name: "Lodi" }, callMeeting: card } as Message["meta"])}
      gap={0}
      canWrite={writes}
    />,
    options,
  );

/** The service's own mark, drawn from the server's `/brands/`. */
const mark = () => document.querySelector("[data-picture*='/brands/']")?.getAttribute("data-picture") ?? "";

/** The card from the conversation's own messages, as its list draws it: an answer changes it there. */
let client: QueryClient;
function Conversation() {
  client = useQueryClient();
  const message = useMessages(ORG_ID, GENERAL_ID).data?.find((m) => m.id === "msg-meeting");
  return message ? <EventLine message={message} gap={0} canWrite /> : null;
}

test("while Lodi asks to be let in: the words, the clock, where the host admits, and Cancel, held while it goes", async () => {
  const left = Promise.withResolvers<CallMeetingCard>();
  const asked: string[] = [];
  const state = seedState();
  state.messages.push(line({ bodyCode: "call_meeting", callMeeting: cardOf() } as Message["meta"]));
  await show(<Conversation />, {
    state,
    server: (api) => {
      api.calls.leaveMeeting = (_, id) => {
        asked.push(id);
        return left.promise;
      };
    },
  });
  expect(words()).toContain("Lodi · Google Meet");
  expect(mark()).toContain("/brands/googlemeet.svg");
  expect(words()).toContain("Lodi is asking to join. The host has to let Lodi in.");
  expect(words()).toMatch(/0:4[2-9]/);
  expect(words()).toContain("press ⋮ beside Lodi AI, then Admit entry");
  expect(controls()).toEqual(["Cancel"]);
  await press("Cancel");
  expect(controls()).toEqual(["Cancel (off)"]);
  left.resolve(ended("left"));
  await settle();
  expect(asked).toEqual(["m1"]);
  expect(words()).toContain("Lodi stopped asking to join");
});

test("Teams says where its own host looks, from the first second", async () => {
  await draw(cardOf({ platform: "teams", state: "starting", stateAt: ago(0) }));
  expect(words()).toContain("Lodi · Teams");
  expect(mark()).toContain("/brands/microsoftteams.svg");
  expect(words()).toContain("Lodi is on the way");
  expect(words()).toContain("Look under “Suspected threats” too.");
});

test("in the meeting: its own clock and Leave; what it shows is named, with Stop showing", async () => {
  const joined = { state: "in", stateAt: ago(12 * MIN), joinedAt: ago(12 * MIN + 4_000) } as const;
  await draw(cardOf(joined));
  expect(words()).toContain("Lodi is in the meeting");
  expect(words()).toMatch(/12:0[4-9]/);
  expect(words()).not.toContain("Admit entry");
  expect(controls()).toEqual(["Leave"]);
  const shown: (string | null)[] = [];
  await draw(cardOf({ ...joined, shown: { kind: "screen", id: ATLAS_ID } }), {
    server: (api) => {
      api.calls.showInMeeting = async (_, __, file) => {
        shown.push(file);
        return cardOf(joined);
      };
    },
  });
  expect(words()).toContain("The meeting sees Atlas's screen");
  expect(controls()).toEqual(["Stop showing", "Leave"]);
  await press("Stop showing");
  expect(shown).toEqual([null]);
  // A file this person can't open keeps its name to itself.
  await draw(cardOf({ ...joined, shown: { kind: "file", id: "not-mine" } }));
  expect(words()).toContain("The meeting sees a file");
});

test("asks an older server still holds are not drawn: Lodi does what each may have, or says no, in the meeting", async () => {
  const asks = [{ id: "one", text: "How many red chairs are left?", at: ago(MIN) }];
  await draw({ ...cardOf({ state: "in", stateAt: ago(MIN), joinedAt: ago(MIN) }), asks } as CallMeetingCard);
  expect(words()).not.toContain("red chairs");
  expect(controls()).toEqual(["Leave"]);
});

test("refused because Lodi is there already, it opens where", async () => {
  await draw(ended("not_admitted", again), {
    server: (api) => {
      api.calls.meetingAgain = async () => {
        throw new ApiError(409, "meeting.already_there", "Lodi is in that meeting.", {
          channelId: ENG_ID,
          messageId: "msg-there",
        });
      };
    },
  });
  await press("Ask again");
  await press("Open it");
  expect(phone.opened).toEqual([`/chat/${ENG_ID}?m=msg-there`]);
});

test("at the largest text sizes the clock goes under the words, never beside them", async () => {
  const beside = () => on().getByText("Lodi is in the meeting").parentElement?.textContent ?? "";
  const card = cardOf({ state: "in", joinedAt: ago(170 * MIN) });
  await draw(card);
  expect(beside()).toContain("2:50:0");
  await draw(card, { width: 320, fontScale: 3 });
  expect(beside()).not.toContain("2:50:0");
  expect(words()).toContain("2:50:0");
});

test("each end says its cause and offers its one way out", async () => {
  const cases: [CallMeetingCard, string, string[]][] = [
    [ended("not_admitted", again), "Nobody let Lodi in", ["Ask again"]],
    [ended("refused_by_platform", again), "Google Meet turned Lodi away", ["Ask again"]],
    [ended("lost", again), "Lodi lost the connection", ["Ask again"]],
    [ended("refused_by_host"), "The host said no", ["Send another link"]],
    [ended("sign_in_needed"), "signed in", ["Send another link"]],
    [ended("check_needed"), "a check only a person can do", ["Send another link"]],
    [ended("bots_blocked", { platform: "teams" }), "Their Teams admin can change that.", ["Copy the setting's name"]],
    [ended("left"), "Lodi stopped asking to join", ["Send another link"]],
    // Too late for one press, or sent by someone else: the link goes again.
    [ended("not_admitted", { againUntil: ago(MIN) }), "Nobody let Lodi in", ["Send the link again"]],
    [ended("lost", { ...again, byUserId: "u-other" }), "Lodi lost the connection", ["Send the link again"]],
    // Only Teams has a setting to change.
    [ended("bots_blocked"), "Google Meet turned Lodi away", ["Send the link again"]],
    // A cause from a newer server.
    [ended(null), "Lodi is out of the meeting", []],
  ];
  for (const [card, says, acts] of cases) {
    await draw(card);
    expect(words()).toContain(says);
    expect(controls()).toEqual(acts);
  }
  await draw(cases[6]?.[0] as CallMeetingCard);
  await press("Copy the setting's name");
  expect(phone.copied).toEqual(["Manage external bots and their access to meetings (ExternalBotAccessMode)"]);
});

test("Ask again asks once; refused, it says why and can be pressed again", async () => {
  let refuse = true;
  const state = seedState();
  const asked = ended("not_admitted", again);
  state.messages.push(line({ bodyCode: "call_meeting", callMeeting: asked } as Message["meta"]));
  await show(<Conversation />, {
    state,
    server: (api) => {
      api.calls.meetingAgain = async () => {
        if (refuse)
          throw new ApiError(
            409,
            "meeting.busy",
            "Every seat Lodi has is taken right now. Try again in a few minutes.",
          );
        return cardOf({ meetingId: "m2" });
      };
    },
  });
  await press("Ask again");
  expect(words()).toContain("Every seat Lodi has is taken right now. Try again in a few minutes.");
  refuse = false;
  await press("Ask again");
  // The new meeting has its own card, and this one's hour is spent.
  expect(controls()).toEqual([]);
  await act(async () =>
    cacheMessageMeta(client, ORG_ID, GENERAL_ID, "msg-meeting", () => ({
      callMeeting: { ...asked, againUntil: null },
    })),
  );
  await settle();
  expect(controls()).toEqual([]);
});

test("asked again since, the old card offers nothing more, on any phone; its sender may still ask while it is allowed", async () => {
  const state = seedState();
  const old = line({ bodyCode: "call_meeting", callMeeting: ended("not_admitted") } as Message["meta"]);
  const next = line({ bodyCode: "call_meeting", callMeeting: cardOf({ meetingId: "m2" }) } as Message["meta"], "msg-2");
  state.messages.push(old, { ...next, createdAt: ago(MIN) });
  await show(<Conversation />, { state });
  expect(words()).toContain("Nobody let Lodi in");
  expect(controls()).toEqual([]);
  // The later one was another meeting: this one's link is still kept.
  old.meta = { ...old.meta, callMeeting: ended("not_admitted", again) };
  await show(<Conversation />, { state });
  expect(controls()).toEqual(["Ask again"]);
});

test("scrolled away and back while a press is on its way, its button is still off", async () => {
  const state = seedState();
  state.messages.push(line({ bodyCode: "call_meeting", callMeeting: cardOf() } as Message["meta"]));
  let scroll: (away: boolean) => void = () => {};
  function List() {
    const [away, setAway] = useState(false);
    scroll = setAway;
    // The conversation keeps its messages whatever rows are drawn.
    useMessages(ORG_ID, GENERAL_ID);
    return away ? null : <Conversation />;
  }
  const answer = Promise.withResolvers<CallMeetingCard>();
  await show(<List />, {
    state,
    server: (api) => {
      api.calls.leaveMeeting = () => answer.promise;
    },
  });
  await press("Cancel");
  await act(async () => scroll(true));
  await act(async () => scroll(false));
  await settle();
  expect(controls()).toEqual(["Cancel (off)"]);
  answer.resolve(ended("left"));
  await settle();
  expect(words()).toContain("Lodi stopped asking to join");
});

/** #eng with this card in it, on its screen and socket. */
const inChannel = (card: CallMeetingCard, server?: (api: ApiClient) => void) => {
  const state = seedState();
  const meta = { bodyCode: "call_meeting", bodyParams: { name: "Lodi" }, callMeeting: card } as Message["meta"];
  state.messages.push({ ...line(meta), channelId: ENG_ID, createdAt: ago(0) });
  return openChat({ state, ...(server ? { server } : {}) });
};

test("another link in a channel starts with who takes it there", async () => {
  await inChannel(ended("refused_by_host"));
  await press("Send another link");
  await pass();
  expect(draft()).toBe("@ada ");
});

test("the end of a meeting missed while offline shows once back, and a slower answer never brings it back", async () => {
  const joined = cardOf({ state: "in", stateAt: ago(12 * MIN), joinedAt: ago(12 * MIN) });
  const over = ended("meeting_ended", { joinedAt: joined.joinedAt, stateAt: ago(0) });
  let now = joined;
  const slow = Promise.withResolvers<CallMeetingCard>();
  const shown = { kind: "screen", id: ATLAS_ID } as const;
  await inChannel({ ...joined, shown }, (api) => {
    api.calls.meeting = async () => ({ ...now, shown: now.state === "in" ? shown : null });
    api.calls.showInMeeting = () => slow.promise;
  });
  await press("Stop showing");
  now = over;
  await act(async () => sockets.at(-1)?.drop());
  await until(() => expect(sockets.length).toBe(2));
  await connect(ENG_ID);
  await until(() => expect(words()).toContain("The meeting ended"));
  slow.resolve(joined);
  await pass();
  expect(words()).toContain("The meeting ended");
  expect(words()).not.toContain("Lodi is in the meeting");
});

test("a place Lodi can't get into names the other one only while the server offers it", async () => {
  const down = ended("page_changed", again);
  await draw(down);
  expect(words()).toContain("Lodi couldn't get into Google Meet. We're on it.");
  expect(words()).not.toContain("link works");
  await draw(down, {
    server: (api) => {
      api.calls.meetingWays = async () => ({ guest: ["teams"] });
    },
  });
  expect(words()).toContain("A Teams link works.");
});

test("over, it opens the meeting's recap once the conversation has it, which says it was an outside meeting", async () => {
  const over = ended("meeting_ended", { joinedAt: ago(13 * MIN) });
  await draw(over);
  expect(words()).toContain("The meeting ended");
  expect(words()).toContain("12 minutes");
  expect(controls()).toEqual([]);
  const recap = {
    v: 1,
    callId: "call-1",
    title: "Launch",
    startedAt: ago(13 * MIN),
    endedAt: ago(MIN),
    durationMs: 12 * MIN,
    participants: [],
    actionItems: [],
    decisions: [],
    sections: [],
    words: 100,
    state: "posted",
    outside: true,
  };
  const posted = line({ bodyCode: "call_recap", callRecap: recap } as Message["meta"], "msg-recap");
  const state = seedState();
  state.messages.push(line({ bodyCode: "call_meeting", callMeeting: over } as Message["meta"]), posted);
  await show(<Conversation />, { state });
  await until(() => expect(controls()).toEqual(["Open the recap"]));
  await press("Open the recap");
  expect(phone.opened).toEqual(["/call-recap/call-1"]);
  await show(<EventLine message={posted} gap={0} />);
  expect(words()).toContain("Outside meeting");
});

test("who can't write there reads it with nothing to press; a card this version can't read stays its line", async () => {
  await draw(cardOf(), { writes: false });
  expect(words()).toContain("Lodi is asking to join.");
  expect(controls()).toEqual([]);
  await draw({ ...cardOf(), platform: "zoom" });
  expect(words()).toContain("Lodi: outside meeting");
  expect(controls()).toEqual([]);
});

test("the recap names who was there from outside, and who said each line; an older one names nobody", async () => {
  const recap = { v: 1, callId: "call-1", title: "Catalog", outside: true, state: "posted", participants: [] };
  const drawn = async (outsiders?: { name: string }[]) => {
    const card = callRecapOf({ callRecap: { ...recap, startedAt: ago(30 * MIN), endedAt: ago(MIN), outsiders } });
    if (!card) throw new Error("no recap");
    openRecap(card);
    const at = (startMs: number) => ({ speaker: "u:meet_1", startMs, endMs: startMs + 500, lang: null, outside: true });
    const items = [
      { ...at(0), name: "Rui Prado", text: "The dates look good." },
      { ...at(600), name: "Bia Lemos", text: "I agree." },
      { ...at(1200), text: "Who was that?" },
      { ...at(1800), speaker: `u:${ME}`, text: "It was me." },
    ];
    await show(<RecapScreen callId="call-1" />, {
      server: (api) => {
        // `addAgent` tells the phone these are its own calls (`phoneCallsShape`).
        Object.assign(api.calls, { addAgent: async () => null, transcript: async () => ({ items }) });
      },
    });
    return words();
  };
  const long = "Wolfeschlegelsteinhausenbergerdorff".repeat(3).slice(0, 80);
  expect(await drawn([{ name: "R" }, { name: long }])).toContain(`Also there: R, ${long}`);
  await press("Transcript");
  await settle();
  expect(words()).toMatch(
    /Rui Prado.*The dates look good\..*Bia Lemos.*I agree\..*Someone.*Who was that\?.*Walter.*It was me\./,
  );
  for (const none of [undefined, []]) expect(await drawn(none)).not.toContain("Also there");
  const forty = await drawn(Array.from({ length: 40 }, (_, i) => ({ name: `Guest ${i}` })));
  expect([forty.includes("Guest 0,"), forty.includes("Guest 39")]).toEqual([true, true]);
});

test("a conversation whose call is an outside meeting offers no Call and no Join", async () => {
  function Entries() {
    const entry = useCallEntry({ channelId: GENERAL_ID, thread: false, dm: false, voice: true });
    return (
      <>
        <Text>{`Menu: ${entry?.label ?? "none"}`}</Text>
        {useCallStrip(GENERAL_ID, true)}
      </>
    );
  }
  const drawn = async (meetingId: string | null) => {
    const call = {
      id: "call-1",
      channelId: GENERAL_ID,
      kind: "channel",
      state: "live",
      startedAt: ago(MIN),
      participants: [{ kind: "agent", id: ADA_ID, state: "in", voice: "on" }],
      meetingId,
    };
    await show(<Entries />, {
      server: (api) =>
        Object.assign(api, {
          calls: { addAgent: async () => call, available: async () => ({ available: true }), live: async () => [call] },
        }),
    });
    await until(() => expect(words()).toContain(meetingId ? "Menu: none" : "Menu: Join the call"));
    return controls();
  };
  expect(await drawn(null)).toEqual(["Join the call"]);
  expect(await drawn("m1")).toEqual([]);
});

test("Call in an agent's DM says why the agent won't answer, and still calls", async () => {
  function Entry() {
    const entry = useCallEntry({ channelId: GENERAL_ID, thread: false, dm: true, voice: false, agentId: ADA_ID });
    return <Text>{`Menu: ${entry?.label ?? "none"}, ${entry?.sub ?? "nothing under it"}`}</Text>;
  }
  const drawn = (state: "ready" | "no_ai", ownAi = true, seeds = seedState()) =>
    show(<Entry />, {
      state: { ...seeds, aiStatus: { any: true, agents: [{ agentId: ADA_ID, state }] } },
      server: (api) =>
        Object.assign(api, {
          calls: {
            addAgent: async () => null,
            available: async () => ({ available: true, ownAi }),
            live: async () => [],
          },
        }),
    });
  await drawn("no_ai");
  await until(() => expect(words()).toContain("Menu: Call, No AI"));
  await drawn("ready");
  await until(() => expect(words()).toContain("Menu: Call, nothing under it"));
  // The server's own AI speaks in its calls: it answers there with none of its own.
  await drawn("no_ai", false);
  await until(() => expect(words()).toContain("Menu: Call, "));
  await settle(4);
  expect(words()).toContain("Menu: Call, nothing under it");
  // One that answers only its owner takes no call from me.
  const theirs = seedState();
  Object.assign(theirs.agents.find((a) => a.id === ADA_ID) ?? {}, {
    audience: { mode: "owner" },
    ownerUserId: "u-maya",
  });
  await drawn("ready", true, theirs);
  await until(() => expect(words()).toContain("Menu: none"));
  await settle(4);
  expect(words()).toContain("Menu: none");
});

test("a call's recap no agent's AI could write says so, with an AI to connect beside the transcript", async () => {
  const card = {
    v: 1,
    callId: "call-1",
    title: "Standup",
    startedAt: ago(30 * MIN),
    endedAt: ago(16 * MIN),
    durationMs: 14 * MIN,
    participants: [{ kind: "agent", id: ADA_ID, name: "Ada" }],
    actionItems: [],
    decisions: [],
    sections: [],
    words: 320,
    state: "failed",
  };
  const ai = { agentId: ADA_ID, code: "no_ai", reason: "no_key" };
  const drawn = (state: "ready" | "no_ai") =>
    show(<RecapCard message={line({ bodyCode: "call_recap", callRecap: { ...card, ai } } as Message["meta"])} />, {
      state: { ...seedState(), aiStatus: { any: true, agents: [{ agentId: ADA_ID, state }] } },
    });
  // Connected since: no longer the reason, nor what to do.
  await drawn("ready");
  await until(() => expect(words()).toContain("The recap couldn't be written"));
  expect(controls()).not.toContain("Connect an AI");
  expect(controls()).toContain("Read the transcript");
  await drawn("no_ai");
  expect(words()).toContain("No recap: no agent in the call has an AI connected.");
  expect(controls()).toEqual(expect.arrayContaining(["Connect an AI", "Read the transcript"]));
  const limit = { ...card, state: "writing", ai: { agentId: ADA_ID, code: "limit" } };
  await show(<RecapCard message={line({ bodyCode: "call_recap", callRecap: limit } as Message["meta"])} />);
  expect(words()).toContain("The recap comes when the agents' AI limit resets.");
  expect(controls()).toContain("Read the transcript");
});
