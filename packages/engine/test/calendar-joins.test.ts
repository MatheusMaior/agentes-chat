import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createFakeVoiceService, type FakeVoiceService } from "@agenteschat/adapters";
import { and, eq, schema } from "@agenteschat/db";
import {
  applyVoiceEvents,
  CALENDAR_JOINS_JOB,
  type CalendarActor,
  type CalendarDeps,
  type CalendarEventInput,
  type CallsEngine,
  calendarRange,
  confirmCalendarProposal,
  createCalendarEvent,
  createCalendarToolSource,
  createChannel,
  createLocalKeyWrapper,
  deleteCalendarEvent,
  endCall,
  forgetVoiceConfig,
  leaveCall,
  openPersonAgentDm,
  postPersonMessage,
  proposeCalendarEvent,
  removeAgent,
  rightHandId,
  runCalendarJoins,
  startMeeting,
  startOrJoinCall,
  updateCalendarEvent,
} from "../src";
import type { ToolContext } from "../src/tools/types";
import { addMember, everyoneWithout, type Fixture, SECRET, setup } from "./fixtures";

let f: Fixture;
let voice: FakeVoiceService;
let deps: CallsEngine;
let calendar: CalendarDeps;
let clock = new Date();
let lodi: CalendarActor;
let agent: CalendarActor;
let made = 0;

beforeAll(async () => {
  f = await setup({ rightHand: true });
  lodi = { type: "agent", id: (await rightHandId(f.db, f.org.id)) ?? "" };
  agent = { type: "agent", id: f.agent.id };
});
afterAll(() => f.close());

beforeEach(() => {
  forgetVoiceConfig();
  voice = createFakeVoiceService({ meetings: { guest: ["meet", "teams"] } });
  clock = new Date("2026-12-14T15:00:00Z");
  deps = {
    db: f.db,
    pubsub: f.pubsub,
    voice,
    gateway: f.gateway,
    replyModel: async () => f.agent.model,
    recapModel: async () => f.agent.model,
    now: () => clock,
    meetings: { keyWrappers: [createLocalKeyWrapper(SECRET)], appUrl: "https://app.example.com/" },
  };
  calendar = { db: f.db, pubsub: f.pubsub, publicUrl: "https://app.example.com", calls: deps };
});
afterEach(async () => {
  await f.db.delete(schema.calendarEvents);
  await f.db.delete(schema.callMeetings);
  await f.db.delete(schema.calls);
});

const later = (ms: number) => {
  clock = new Date(clock.getTime() + ms);
};
const MIN = 60_000;
const link = () => {
  const n = ++made;
  return `https://meet.google.com/${String.fromCharCode(97 + (n % 26), 97 + Math.floor(n / 26), 97)}-defg-hij`;
};
const at = (ms: number) => new Date(clock.getTime() + ms).toISOString();
const event = (input: Partial<CalendarEventInput> = {}, by = f.owner.id) =>
  createCalendarEvent(calendar, by, f.org.id, {
    title: "Catalog review",
    start: at(0),
    end: at(60 * MIN),
    participants: [],
    ...input,
  });
const meetEvent = (input: Partial<CalendarEventInput> = {}, by = f.owner.id) =>
  event({ location: link(), participants: [lodi], ...input }, by);
const room = (visibility: "public" | "private" = "public") =>
  createChannel(f.db, f.owner.id, f.org.id, { name: `room-${++made}`, visibility }, { pubsub: f.pubsub });
const run = (callId?: string) => runCalendarJoins(deps, callId);
const guest = async (eventId: string, who = lodi) => {
  const [row] = await f.db
    .select()
    .from(schema.calendarAttendees)
    .where(and(eq(schema.calendarAttendees.eventId, eventId), eq(schema.calendarAttendees.attendeeId, who.id)));
  return row;
};
const arrive = (callId: string, userId: string) =>
  applyVoiceEvents(deps, [
    {
      id: crypto.randomUUID(),
      type: "participant",
      callId,
      identity: `u:${userId}`,
      joined: true,
      at: `${clock.toISOString().slice(0, 19)}Z`,
    },
  ]);
const callIn = async (channelId: string, userId = f.owner.id) => {
  const { call } = await startOrJoinCall(deps, userId, f.org.id, channelId);
  await arrive(call.id, userId);
  return call.id;
};
const seat = async (callId: string, who = agent) => {
  const [row] = await f.db
    .select()
    .from(schema.callParticipants)
    .where(and(eq(schema.callParticipants.callId, callId), eq(schema.callParticipants.agentId, who.id)));
  return row?.state ?? null;
};
const seen = async (userId = f.owner.id, days = 1) =>
  (await calendarRange(calendar, userId, f.org.id, at(-60 * MIN), at(days * 24 * 60 * MIN))).events;

describe("Lodi joins an event's outside meeting", () => {
  test("at its start, once, from the DM of who turned it on; the job run twice sends nobody twice", async () => {
    const e = await meetEvent({ start: at(5 * MIN), end: at(35 * MIN) });
    await run();
    expect(voice.seats).toHaveLength(0);
    later(5 * MIN);
    await Promise.all([run(), run()]);
    await run();
    expect(voice.seats).toHaveLength(1);
    const row = await guest(e.id);
    const [meeting] = await f.db.select().from(schema.callMeetings);
    expect(row?.meetingId).toBe(meeting?.id ?? "");
    expect(meeting?.byUserId).toBe(f.owner.id);
    const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, lodi.id);
    const [call] = await f.db.select().from(schema.calls);
    expect(call?.channelId).toBe(dm.id);
    // Who sent it is them, nobody having pasted a link: its hello names them, and the card there is theirs.
    expect(voice.seats[0]?.hello).toContain("a pedido de ana");
    const [card] = await f.db.select().from(schema.messages).where(eq(schema.messages.channelId, dm.id));
    expect(card?.meta).toMatchObject({ bodyCode: "call_meeting", callMeeting: { byUserId: f.owner.id } });
    // Sent away while the event goes on: it doesn't come back by itself.
    await f.db.delete(schema.callMeetings);
    await f.db.delete(schema.calls);
    later(5 * MIN);
    await run();
    expect(voice.seats).toHaveLength(1);
  });

  test("a server that was down joins late within the event, never after it", async () => {
    const e = await meetEvent();
    const over = await meetEvent({ start: at(0), end: at(20 * MIN) });
    later(25 * MIN);
    await run();
    expect(voice.seats).toHaveLength(1);
    expect((await guest(e.id))?.meetingId).toBeTruthy();
    expect((await guest(over.id))?.joinedAt).toBeNull();
  });

  test("moved, deleted or without Lodi by its start: nobody goes; moved to later, it goes then", async () => {
    const moved = await meetEvent({ start: at(10 * MIN), end: at(40 * MIN) });
    const gone = await meetEvent({ start: at(10 * MIN), end: at(40 * MIN) });
    const off = await meetEvent({ start: at(10 * MIN), end: at(40 * MIN) });
    await updateCalendarEvent(calendar, f.owner.id, f.org.id, moved.id, { start: at(60 * MIN), end: at(90 * MIN) });
    await deleteCalendarEvent(calendar, f.owner.id, f.org.id, gone.id);
    await updateCalendarEvent(calendar, f.owner.id, f.org.id, off.id, { participants: [] });
    later(10 * MIN);
    await run();
    expect(voice.seats).toHaveLength(0);
    later(50 * MIN);
    await run();
    expect(voice.seats).toHaveLength(1);
  });

  test("a repeating event is joined each time, at its local hour across a daylight-saving change", async () => {
    clock = new Date("2027-03-12T14:00:00Z"); // Friday, 9:00 in New York; the clocks change on Sunday.
    await meetEvent({ end: at(30 * MIN), timezone: "America/New_York", rule: { freq: "daily" } });
    await run();
    expect(voice.seats).toHaveLength(1);
    const over = async () => {
      later(31 * MIN);
      await f.db.delete(schema.callMeetings);
      await f.db.delete(schema.calls);
    };
    await over();
    await run();
    expect(voice.seats).toHaveLength(1);
    clock = new Date("2027-03-15T12:59:00Z");
    await run();
    expect(voice.seats).toHaveLength(1);
    clock = new Date("2027-03-15T13:00:00Z");
    await run();
    expect(voice.seats).toHaveLength(2);
  });

  test("a new link is a new meeting: Lodi goes to it for who changed it", async () => {
    const admin = await addMember(f.db, f.org.id, "admin", "link-admin");
    const e = await meetEvent();
    await run();
    await updateCalendarEvent(calendar, admin.id, f.org.id, e.id, { location: link() });
    await run();
    expect(voice.seats).toHaveLength(2);
    const by = (await f.db.select().from(schema.callMeetings)).map((m) => m.byUserId);
    expect(by.sort()).toEqual([admin.id, f.owner.id].sort());
  });

  test("who turned it on left the workspace, or may not see the event any more: nobody goes, and it says so", async () => {
    const [left, out] = [await addMember(f.db, f.org.id, "member"), await addMember(f.db, f.org.id, "admin")];
    const theirs = await meetEvent({}, left.id);
    await f.db.delete(schema.organizationMembers).where(eq(schema.organizationMembers.userId, left.id));
    // An admin turned it on in an event they aren't in, and is an admin no longer.
    const mine = await event({ location: link(), participants: [{ type: "person", id: f.owner.id }] });
    await updateCalendarEvent(calendar, out.id, f.org.id, mine.id, { participants: [lodi] });
    expect((await guest(mine.id))?.addedById).toBe(out.id);
    await f.db.delete(schema.organizationMemberRoles).where(eq(schema.organizationMemberRoles.userId, out.id));
    await run();
    expect(voice.seats).toHaveLength(0);
    expect((await guest(theirs.id))?.joinError).toBe("forbidden");
    expect((await guest(mine.id))?.joinError).toBe("forbidden");
    expect((await seen()).find((e) => e.id === mine.id)?.joinError).toBe("forbidden");
  });

  test("a refusal that may pass is tried until ten minutes in; the month's voice being over is said at once", async () => {
    // Lodi is already in a call of that DM.
    const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, lodi.id);
    const busy = await callIn(dm.id);
    const e = await meetEvent();
    await run();
    expect(await guest(e.id)).toMatchObject({ joinedAt: null, joinError: null });
    later(10 * MIN);
    await run();
    expect((await guest(e.id))?.joinError).toBe("meeting.call_live");
    await endCall(deps, busy, "empty");

    voice.setAgentAnswer({ voice: "capped" });
    const capped = await meetEvent();
    await run();
    expect((await guest(capped.id))?.joinError).toBe("meeting.voice_capped");
    later(MIN);
    await run();
    expect(voice.seats).toHaveLength(0);
  });

  test("a worker that died while sending is made good; an all-day event and a Zoom link are gone to by nobody", async () => {
    const e = await meetEvent();
    await f.db
      .update(schema.calendarAttendees)
      .set({ joinedAt: clock })
      .where(eq(schema.calendarAttendees.id, (await guest(e.id))?.id ?? ""));
    await meetEvent({ location: "https://zoom.us/j/1234567890" });
    await meetEvent({ start: undefined, end: undefined, allDay: true, startDate: "2026-12-14" });
    later(MIN);
    await run();
    expect(voice.seats).toHaveLength(0);
    later(MIN);
    await run();
    expect(voice.seats).toHaveLength(1);
  });

  test("a server that sends nobody to meetings schedules nothing and refuses nothing", async () => {
    voice = createFakeVoiceService();
    deps = { ...deps, voice };
    calendar = { ...calendar, calls: deps };
    const e = await meetEvent();
    await run();
    expect(await guest(e.id)).toMatchObject({ joinedAt: null, joinError: null });
    const { calls: _, ...none } = calendar;
    calendar = none;
    expect((await meetEvent()).participants).toContainEqual(lodi);
    await expect(event({ channelId: f.general.id, call: true })).rejects.toMatchObject({ code: "call.unavailable" });
  });
});

describe("an event held as a call", () => {
  test("needs a channel its maker may call in; Join is the channel's call, and the event says who is in it", async () => {
    const secret = await room("private");
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    await expect(event({ call: true })).rejects.toThrow("channel");
    await expect(event({ call: true, channelId: secret.id }, bia.id)).rejects.toThrow();
    const e = await event({
      call: true,
      channelId: secret.id,
      start: at(4 * MIN),
      participants: [{ type: "person", id: bia.id }],
    });
    expect(e).toMatchObject({ call: true, channelId: secret.id, inCall: [] });
    await callIn(secret.id);
    expect((await seen())[0]?.inCall).toEqual([{ type: "person", id: f.owner.id }]);
    // Invited, and not of the private channel: a call, nothing about where or who.
    expect((await seen(bia.id))[0]).toMatchObject({ call: true, channelId: null, inCall: [] });

    const plain = await updateCalendarEvent(calendar, f.owner.id, f.org.id, e.id, { channelId: null });
    expect(plain).toMatchObject({ call: false, channelId: null });
  });

  test("its agents come once a person is in, from five minutes before, and never into an empty call", async () => {
    const hall = await room();
    const e = await event({ call: true, channelId: hall.id, start: at(10 * MIN), participants: [agent] });
    const { call } = await startOrJoinCall(deps, f.owner.id, f.org.id, hall.id);
    later(6 * MIN);
    await run();
    expect(await seat(call.id)).toBeNull();
    await arrive(call.id, f.owner.id);
    await run();
    expect(await seat(call.id)).toBe("in");
    expect((await seen()).find((x) => x.id === e.id)?.call).toBe(true);
  });

  test("a person coming in brings them at once, through the outbox", async () => {
    const hall = await room();
    await event({ call: true, channelId: hall.id, participants: [agent] });
    const callId = await callIn(hall.id);
    const jobs = (await f.db.select().from(schema.outbox)).filter(
      (j) => j.kind === CALENDAR_JOINS_JOB && (j.payload as { callId?: string }).callId === callId,
    );
    expect(jobs).toHaveLength(1);
    await run(callId);
    expect(await seat(callId)).toBe("in");
  });

  test("before its window, after its end, or in a channel only linked to it: nobody comes", async () => {
    const hall = await room();
    await event({ call: true, channelId: hall.id, start: at(6 * MIN), participants: [agent] });
    await event({ call: true, channelId: hall.id, start: at(-60 * MIN), end: at(0), participants: [agent] });
    await event({ channelId: hall.id, participants: [agent] });
    const callId = await callIn(hall.id);
    await run();
    expect(await seat(callId)).toBeNull();
  });

  test("taken out, it stays out of this call and of the event's next one; the call merely over, it comes to the next", async () => {
    const hall = await room();
    await event({ call: true, channelId: hall.id, participants: [agent] });
    const first = await callIn(hall.id);
    await run();
    later(MIN);
    await endCall(deps, first, "empty");
    later(MIN);
    const second = await callIn(hall.id);
    await run();
    expect(await seat(second)).toBe("in");
    await removeAgent(deps, f.owner.id, f.org.id, second, agent.id);
    later(MIN);
    await run();
    expect(await seat(second)).toBe("left");
    await leaveCall(deps, f.owner.id, f.org.id, second);
    later(MIN);
    const third = await callIn(hall.id);
    await run();
    expect(await seat(third)).toBeNull();
  });

  test("Lodi in an outside meeting sent from its channel is in no call of the event's, and taken out of it still comes to that one", async () => {
    const hall = await room();
    await event({ call: true, channelId: hall.id, participants: [lodi] });
    const { callId } = await startMeeting(deps, f.owner.id, f.org.id, hall.id, { link: link() });
    await f.db.update(schema.callParticipants).set({ state: "in" }).where(eq(schema.callParticipants.callId, callId));
    expect((await seen())[0]?.inCall).toEqual([]);
    later(MIN);
    // Its seat goes a moment before that call ends.
    const ticking = () => {
      later(1);
      return clock;
    };
    await removeAgent({ ...deps, now: ticking }, f.owner.id, f.org.id, callId, lodi.id);
    later(MIN);
    const held = await callIn(hall.id);
    await run();
    expect(await seat(held, lodi)).toBe("in");
  });

  test("taken out while the job that read the call still brings others: it isn't brought back", async () => {
    const hall = await room();
    const { id: _, ...look } = f.agent;
    const crowd = await f.db
      .insert(schema.agents)
      .values(Array.from({ length: 9 }, (_, i) => ({ ...look, handle: `guest-${i}`, name: `Guest ${i}` })))
      .returning();
    const guests: CalendarActor[] = crowd.map((a) => ({ type: "agent", id: a.id }));
    await event({ call: true, channelId: hall.id, participants: guests });
    const callId = await callIn(hall.id);
    let open = () => {};
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const slow = runCalendarJoins(
      {
        ...deps,
        voice: Object.assign(Object.create(voice), {
          addAgent: async (...args: Parameters<FakeVoiceService["addAgent"]>) => {
            await gate;
            return voice.addAgent(...args);
          },
        }),
      },
      callId,
    );
    const seats = () => Promise.all(guests.map((g) => seat(callId, g)));
    while ((await seats()).filter(Boolean).length < 8) await Bun.sleep(5);
    await run(callId);
    const last = guests[(await seats()).indexOf("in")] as CalendarActor;
    await removeAgent(deps, f.owner.id, f.org.id, callId, last.id);
    open();
    await slow;
    expect(await seat(callId, last)).toBe("left");
  });

  test("who invited it lost the channel: it isn't brought on their word", async () => {
    const secret = await room("private");
    const bia = await addMember(f.db, f.org.id, "member", "bia-out");
    const [member] = await f.db
      .insert(schema.channelMembers)
      .values({ orgId: f.org.id, channelId: secret.id, userId: bia.id })
      .returning();
    await event({ call: true, channelId: secret.id, participants: [agent] }, bia.id);
    await f.db.delete(schema.channelMembers).where(eq(schema.channelMembers.id, member?.id ?? ""));
    const callId = await callIn(secret.id);
    await run();
    expect(await seat(callId)).toBeNull();
  });
});

describe("agents and the calendar", () => {
  const asked = async (userId: string, channelId: string): Promise<ToolContext> => {
    const trigger = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, userId, f.org.id, channelId, {
      body: "@lodi what is on the calendar?",
    });
    const [r] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, trigger.id));
    if (!r) throw new Error("no run");
    return {
      db: f.db,
      orgId: f.org.id,
      agentId: r.agentId,
      runId: r.id,
      channelId,
      threadRootId: r.threadRootId,
      triggerMessageId: trigger.id,
    };
  };
  const tool = async (name: string, ctx: ToolContext, input: Record<string, unknown>) => {
    const tools = await createCalendarToolSource(calendar).tools(ctx);
    const out = await tools.find((t) => t.name === name)?.execute(input, ctx);
    if (!out) throw new Error(`no ${name}`);
    return out;
  };

  test("Lodi in someone's private event tells nobody else of it: neither its title nor its link", async () => {
    // The tools read the real clock.
    clock = new Date();
    const url = link();
    const board = await event({ title: "Board only", location: url, participants: [lodi], start: at(MIN) });
    const bia = await addMember(f.db, f.org.id, "member", "bia-asks");
    const hers = await openPersonAgentDm(f.db, f.org.id, bia.id, lodi.id);
    const inHers = await asked(bia.id, hers.id);
    const told = await tool("list_events", inHers, {});
    expect(told.content).not.toContain("Board only");
    expect(told.content).not.toContain(url);
    expect((await tool("get_event", inHers, { id: board.id })).isError).toBe(true);
    // Nor in a channel, where Lodi answers for whoever asks.
    await f.db
      .insert(schema.channelMembers)
      .values({ orgId: f.org.id, channelId: f.general.id, userId: bia.id })
      .onConflictDoNothing();
    const inChannel = await asked(bia.id, f.general.id);
    expect(inChannel.agentId).toBe(lodi.id);
    expect((await tool("list_events", inChannel, {})).content).not.toContain("Board only");
    expect((await tool("get_event", inChannel, { id: board.id })).isError).toBe(true);
    const own = await openPersonAgentDm(f.db, f.org.id, f.owner.id, lodi.id);
    const inOwn = await asked(f.owner.id, own.id);
    expect((await tool("list_events", inOwn, {})).content).toContain(url);
    expect((await tool("get_event", inOwn, { id: board.id })).content).toContain(url);
  });

  test("a proposal brings only the agents its card names, hides the meeting's link, and waits for a person's yes", async () => {
    clock = new Date();
    const caio = await addMember(f.db, f.org.id, "member", "caio");
    const dm = await openPersonAgentDm(f.db, f.org.id, caio.id, lodi.id);
    const ctx = await asked(caio.id, dm.id);
    const url = link();
    const p = await proposeCalendarEvent(calendar, ctx, {
      title: "Supplier call",
      start: at(0),
      end: at(30 * MIN),
      participants: [],
      location: url,
    });
    expect(p).toMatchObject({ meeting: "meet", location: null, callChannelId: null });
    expect(JSON.stringify(await f.db.select().from(schema.messages))).not.toContain(url);
    await run();
    expect(voice.seats).toHaveLength(0);
    const e = await confirmCalendarProposal(calendar, caio.id, f.org.id, p.id);
    expect(e.participants).toEqual([{ type: "person", id: caio.id }]);
    expect(e.location).toBe(url);

    const hall = await createChannel(
      f.db,
      caio.id,
      f.org.id,
      { name: `room-${++made}`, visibility: "private" },
      { pubsub: f.pubsub },
    );
    const call = await tool("propose_event", ctx, {
      title: "Stand-up",
      start: at(0),
      end: at(30 * MIN),
      participants: [`@${f.agent.handle}`],
      call: `#${hall.name}`,
    });
    const id = (call.data as { calendarProposal: { id: string } }).calendarProposal.id;
    const held = await confirmCalendarProposal(calendar, caio.id, f.org.id, id);
    expect(held).toMatchObject({ call: true, channelId: hall.id });
    expect(held.participants).toContainEqual(agent);
    expect(held.participants).not.toContainEqual(lodi);
  });
});

test("a role that can't take agents out can't have Lodi at an outside meeting, and still edits the rest", async () => {
  const bia = await addMember(f.db, f.org.id, "member", "bia-role");
  const before = await meetEvent({}, bia.id);
  await everyoneWithout(f.db, f.org.id, "bring_agents_out");
  await expect(meetEvent({}, bia.id)).rejects.toMatchObject({ code: "meeting.forbidden" });
  const plain = await event({ location: link() }, bia.id);
  await expect(
    updateCalendarEvent(calendar, bia.id, f.org.id, plain.id, { participants: [lodi] }),
  ).rejects.toMatchObject({ code: "meeting.forbidden" });
  expect((await guest(plain.id))?.id).toBeUndefined();
  expect((await updateCalendarEvent(calendar, bia.id, f.org.id, before.id, { title: "Renamed" })).title).toBe(
    "Renamed",
  );
  await run();
  expect(voice.seats).toHaveLength(0);
  expect((await guest(before.id))?.joinError).toBe("meeting.forbidden");
});
