import { afterEach, expect, setSystemTime, test } from "bun:test";
import type { ApiClient, CalendarEvent, CalendarRange } from "@agenteschat/client";
import { toYmd } from "@agenteschat/client/lib/format";
import { LODI_ID, withRightHand } from "../../../web/test/fake-api";
import { fakeVoiceCalls } from "../../../web/test/fakes/calls";
import {
  ADA_ID,
  asked,
  controls,
  show as draw,
  ENG_ID,
  type FakeState,
  meWithRole,
  on,
  phone,
  press,
  pressable,
  seedState,
  settle,
  type,
  words,
} from "../render";

/** The fake server with its calls under the phone's own names (`phoneCallsShape`), once what they ask has arrived. */
const show: typeof draw = async (ui, options = {}) => {
  const server = (api: ApiClient) => {
    api.calls = Object.assign(api.calls, { addAgent: api.calls.inviteAgent });
    options.server?.(api);
  };
  const drawn = await draw(ui, { ...options, server });
  await settle();
  return drawn;
};

const { CalendarScreen } = await import("../../src/features/calendar/CalendarScreen");
const { EventScreen } = await import("../../src/features/calendar/EventScreen");
const { EventForm } = await import("../../src/features/calendar/EventForm");
const { OfferCard } = await import("../../src/features/ai/OfferCard");
const { RoutinesScreen } = await import("../../src/features/routines/RoutinesScreen");

const MEET = "https://meet.google.com/abc-defg-hij";
const MIN = 60_000;
const ago = (minutes: number) => new Date(Date.now() - minutes * MIN).toISOString();
const walter = { type: "person", id: "u-walter" } as const;
const joao = { type: "person", id: "u-joao" } as const;
const lodi = { type: "agent", id: LODI_ID } as const;

/** On now, for 45 minutes, unless told otherwise. */
const event = (over: Partial<CalendarEvent>): CalendarEvent => ({
  id: "ev",
  title: "Launch review",
  description: "",
  start: ago(10),
  end: ago(-35),
  allDay: false,
  timezone: "UTC",
  recurrence: "none",
  participants: [walter],
  rsvp: [],
  channelId: null,
  issueId: null,
  createdBy: walter,
  ...over,
});

const calendarIs =
  (events: CalendarEvent[], more: Partial<CalendarRange> = {}) =>
  (api: ApiClient) => {
    api.calendar = {
      ...api.calendar,
      range: async () => ({ events, routines: [], deadlines: [], proposals: [], ...more }),
    };
  };
const withCalls = (state = seedState(), calls: Parameters<typeof fakeVoiceCalls>[0] = {}) => {
  state.voiceCalls = fakeVoiceCalls(calls);
  return state;
};
const inCall = { channelId: ENG_ID, call: true };
const eventPage = (state: FakeState, ev: CalendarEvent) =>
  show(<EventScreen />, { state, server: calendarIs([ev]), params: { key: ev.id } });

/** Both people in the channel's call, as the live calls have it. */
const bothIn = (state: FakeState) => {
  state.voiceCalls?.live.push({
    id: "call-1",
    channelId: ENG_ID,
    kind: "channel",
    state: "live",
    startedAt: ago(5),
    endedAt: null,
    endReason: null,
    participants: [
      ...[walter, joao].map(({ id }) => ({ kind: "person", id, state: "in" })),
      { kind: "agent", id: ADA_ID, state: "joining" },
    ],
  } as never);
  return state;
};

test("the month and the schedule on one screen: a call on now says so, with who is in it and Join", async () => {
  const state = bothIn(withCalls());
  const due = { issueId: "i", number: 7, title: "Pricing page", date: toYmd(new Date(Date.now() + 86_400_000)) };
  await show(<CalendarScreen />, { state, server: calendarIs([event(inCall)], { deadlines: [due] }) });
  expect(words()).toContain("NowLaunch review");
  expect(words()).toContain("Call in #eng, 2 in the call");
  expect(words()).toContain("Pricing pageTask due");
  // Nothing of the old header: two halves, and "+".
  expect(
    on(on().getByRole("tablist"))
      .getAllByRole("button")
      .map((half) => half.textContent),
  ).toEqual(["Calendar", "Routines"]);
  await press("Join");
  expect(asked(state, "calls.start").map(([channel]) => channel)).toEqual([ENG_ID]);
});

test("an outside meeting on now opens its own address; one later has no Join in its row", async () => {
  await show(<CalendarScreen />, { server: calendarIs([event({ location: MEET })]) });
  expect(words()).toContain("Google Meet, 45 min");
  await press("Join");
  expect(phone.links).toEqual([MEET]);
  await show(<CalendarScreen />, {
    server: calendarIs([event({ location: MEET, start: ago(-120), end: ago(-150) })]),
  });
  expect(pressable("Join")).toBeNull();
});

test("Lodi in an outside meeting sent from the event's channel: nobody is in its call, and no Join into that meeting", async () => {
  const state = bothIn(withCalls());
  Object.assign(state.voiceCalls?.live[0] ?? {}, { meetingId: "m1" });
  await show(<CalendarScreen />, { state, server: calendarIs([event(inCall)]) });
  expect(words()).toContain("NowLaunch review");
  expect(words()).not.toContain("in the call");
  expect(pressable("Join")).toBeNull();
  await eventPage(state, event(inCall));
  expect(pressable("Join")).toBeNull();
});

test("a server from before calls in the calendar, or with none: the event shows, nothing to join", async () => {
  await show(<CalendarScreen />, { state: withCalls(), server: calendarIs([event({ channelId: ENG_ID })]) });
  expect(words()).toContain("Event, 45 min");
  expect(pressable("Join")).toBeNull();
  await show(<CalendarScreen />, { server: calendarIs([event(inCall)]) });
  expect(words()).toContain("Call in #eng, 45 min");
  expect(pressable("Join")).toBeNull();
  // Held in a channel this person can't see: a call, unnamed.
  await show(<CalendarScreen />, { state: withCalls(), server: calendarIs([event({ call: true })]) });
  expect(words()).toContain("Call, 45 min");
  expect(pressable("Join")).toBeNull();
});

afterEach(() => void setSystemTime());

test("what is over today waits behind Earlier today", async () => {
  // Noon: right after midnight nothing of today is over yet.
  setSystemTime(new Date().setHours(12, 0, 0, 0));
  const over = event({
    id: "early",
    title: "Stand-up",
    start: new Date(new Date().setHours(0, 0, 0, 0)).toISOString(),
  });
  await show(<CalendarScreen />, { server: calendarIs([{ ...over, end: over.start }, event({})]) });
  expect(words()).not.toContain("Stand-up");
  await press("Earlier today");
  expect(words()).toContain("Stand-up");
});

test("a proposal names the service and who comes, and is confirmed there", async () => {
  const proposal = {
    id: "p1",
    agentId: ADA_ID,
    title: "Kickoff",
    start: ago(-60),
    end: ago(-105),
    participants: [walter, joao, { type: "agent" as const, id: ADA_ID }],
    note: null,
    status: "pending" as const,
    location: null,
    meeting: "teams" as const,
  };
  await show(<CalendarScreen />, { server: calendarIs([], { proposals: [proposal] }) });
  expect(words()).toContain("Teams, 45 min");
  expect(words()).toContain("With João and Ada");
  expect(controls()).toEqual(expect.arrayContaining(["Confirm", "Another time"]));
});

test("an agent's proposal in the chat says where it is held: the service, or the channel of its call", async () => {
  const proposal = {
    id: "p1",
    agentId: ADA_ID,
    title: "Kickoff",
    start: ago(-60),
    end: ago(-105),
    participants: [joao],
    note: null,
    status: "pending" as const,
    requesterUserId: walter.id,
  };
  const card = (held: object) => {
    const calendarProposal = { ...proposal, ...held };
    const message = {
      id: "m1",
      channelId: ENG_ID,
      body: "",
      author: { type: "agent", id: ADA_ID },
      meta: { calendarProposal },
    };
    return show(<OfferCard message={message as never} />);
  };
  await card({ location: null, meeting: "meet" });
  expect(words()).toContain("Google Meet");
  await card({ callChannelId: ENG_ID });
  expect(words()).toContain("Call in #eng");
  // From an older server, or with no place: nothing about where.
  await card({});
  expect(words()).toContain("Kickoff");
  expect(words()).not.toContain("Event");
});

test("an event's page: when, where with who is in, Join, and Edit and Delete behind the menu", async () => {
  const state = bothIn(withCalls());
  const ev = event({ ...inCall, participants: [walter, joao, { type: "agent", id: ADA_ID }] });
  await eventPage(state, ev);
  expect(words()).toContain("Today, ");
  expect(words()).toContain("Walter and João are in");
  expect(words()).toContain("Ada");
  await press("Join");
  expect(asked(state, "calls.start").map(([channel]) => channel)).toEqual([ENG_ID]);
  // Nobody left in it, whatever the calendar said when it was read.
  await eventPage(withCalls(), { ...ev, inCall: [walter] });
  expect(words()).not.toContain("Walter is in");
  await press("Options");
  expect(controls()).toEqual(expect.arrayContaining(["Edit", "Delete"]));
});

test("Lodi joins: a switch on a meeting's page that sends the whole guest list, with or without it", async () => {
  const state = withCalls(withRightHand(seedState()), { meetings: {} });
  await eventPage(state, event({ location: MEET, participants: [walter, joao] }));
  await press("Lodi joins");
  expect(asked(state, "calendar.update")).toEqual([["ev", { participants: [walter, joao, lodi] }, undefined]]);

  const on = withCalls(withRightHand(seedState()), { meetings: {} });
  await eventPage(on, event({ location: MEET, participants: [walter, lodi], joinError: "meeting.workspace_full" }));
  expect(words()).toContain("Lodi");
  await press("Lodi joins");
  expect(asked(on, "calendar.update")).toEqual([["ev", { participants: [walter] }, undefined]]);

  // A recurring one asks which occurrences first.
  const weekly = withCalls(withRightHand(seedState()), { meetings: {} });
  const rule = { freq: "weekly", interval: 1, start: toYmd(new Date()), times: ["10:00"], timezone: "UTC" };
  await eventPage(weekly, event({ location: MEET, recurrence: "weekly", rule: rule as never }));
  await press("Lodi joins");
  expect(asked(weekly, "calendar.update")).toEqual([]);
  await press("This event");
  expect(asked(weekly, "calendar.update")[0]?.[2]).toMatchObject({ scope: "this" });

  // No meetings on this server, or an event with no meeting: no switch.
  await eventPage(withCalls(withRightHand(seedState())), event({ location: MEET }));
  expect(pressable("Lodi joins")).toBeNull();
  await eventPage(withCalls(withRightHand(seedState()), { meetings: {} }), event({ location: "Room 2" }));
  expect(pressable("Lodi joins")).toBeNull();
});

test("a guest reads the meeting and answers; the switch and the menu are who edits it's", async () => {
  const state = withCalls(withRightHand(seedState()), { meetings: {} });
  meWithRole(state, []);
  await eventPage(
    state,
    event({
      location: MEET,
      createdBy: joao,
      participants: [joao, walter],
      rsvp: [{ ...walter, status: "needs_action" }],
    }),
  );
  expect(pressable("Join")).not.toBeNull();
  expect(controls()).toEqual(expect.arrayContaining(["Going", "Not going"]));
  expect(pressable("Lodi joins")).toBeNull();
  expect(pressable("Options")).toBeNull();
});

test("my own event asks me nothing; one that is over has nothing to join or send", async () => {
  const state = withCalls(withRightHand(seedState()), { meetings: {} });
  const rsvp = [{ ...walter, status: "accepted" as const }];
  await eventPage(state, event({ location: MEET, rsvp }));
  expect(pressable("Join")).not.toBeNull();
  expect(pressable("Not going")).toBeNull();
  await eventPage(state, event({ location: MEET, rsvp, start: ago(120), end: ago(75) }));
  expect(pressable("Join")).toBeNull();
  expect(pressable("Lodi joins")).toBeNull();
});

test("the largest text size: a call on now keeps its words and its Join", async () => {
  await show(<CalendarScreen />, { state: withCalls(), server: calendarIs([event(inCall)]), fontScale: 3 });
  expect(words()).toContain("Launch review");
  expect(pressable("Join")).not.toBeNull();
});

const create = (state: FakeState) => show(<EventForm event={null} day={new Date()} />, { state });

test("create with a pasted link: Lodi joins appears, off, and turned on goes with the guests", async () => {
  const state = withCalls(withRightHand(seedState()), { meetings: {} });
  await create(state);
  await type("Title", "Kickoff");
  expect(pressable("Lodi joins")).toBeNull();
  await type("Location or link", MEET);
  await settle();
  await press("Lodi joins");
  await press("Create");
  expect(asked(state, "calendar.create")).toEqual([
    [expect.objectContaining({ title: "Kickoff", location: MEET, participants: [walter, lodi] })],
  ]);
  expect(asked(state, "calendar.create")[0]?.[0]).not.toHaveProperty("call");
});

test("create a call in a channel, only where there are calls", async () => {
  const state = withCalls();
  await create(state);
  await type("Title", "Daily");
  await press("Call in a channel");
  await press(/^eng/);
  expect(words()).toContain("Call in #eng");
  await press("Create");
  expect(asked(state, "calendar.create")).toEqual([[expect.objectContaining({ channelId: ENG_ID, call: true })]]);

  await create(seedState());
  expect(pressable("Call in a channel")).toBeNull();
});

test("what the first look leaves out is one press away, open when the event uses it", async () => {
  await create(seedState());
  expect(pressable("All day")).toBeNull();
  await press("More options");
  expect(controls()).toEqual(expect.arrayContaining(["All day"]));
  await show(<EventForm event={event({ description: "Agenda" })} day={new Date()} />, {});
  expect(controls()).toEqual(expect.arrayContaining(["All day"]));
});

test("routines are a plain list: the name, when it repeats and what is next, no filters for a few", async () => {
  await show(<RoutinesScreen />, {
    server: (api) => {
      const { list } = api.routines;
      api.routines = {
        ...api.routines,
        list: async (org: string) =>
          (await list(org)).slice(0, 1).map((r) => ({
            ...r,
            agentId: ADA_ID,
            name: "Morning digest",
            state: "active",
            active: true,
            nextRunAt: ago(-10.5),
            trigger: {
              type: "schedule",
              phrase: null,
              cron: "*/15 * * * *",
              timezone: "UTC",
              description: "",
            } as never,
          })),
      };
    },
  });
  expect(words()).toContain("Morning digest");
  expect(words()).toContain("In 10 min");
  expect(words()).toContain("15 minutes");
  expect(on().queryByLabelText("Search routines")).toBeNull();
  expect(words()).not.toContain("Next hours");
  expect(controls().filter((name) => name.includes("Morning digest"))).toHaveLength(1);
});
