import { expect, test } from "bun:test";
import type { TFunction } from "i18next";
import { callMeetingUpdateOf, meetingInviteUpdateOf } from "../src/calls/events";
import {
  callMeetingOf,
  callRecapOf,
  inviteAnswers,
  inviteStateAt,
  inviteTime,
  meetingClock,
  meetingInviteOf,
  meetingWay,
  recapPeople,
  transcriptCsv,
  transcriptText,
  transcriptTurns,
} from "../src/lib/call-card";

const card = {
  v: 1 as const,
  meetingId: "m1",
  callId: "c1",
  agentId: "a1",
  byUserId: "u1",
  platform: "meet" as const,
  state: "ended" as const,
  reason: "not_admitted" as const,
  shown: null,
  startedAt: "2026-12-22T15:00:00.000Z",
  stateAt: "2026-12-22T15:10:00.000Z",
  joinedAt: null,
  endedAt: "2026-12-22T15:10:00.000Z",
  againUntil: "2026-12-22T16:10:00.000Z",
};

test("a meeting's card is read whole; one from a newer server keeps what this build knows, a broken one is none", () => {
  expect(callMeetingOf({ callMeeting: card })).toEqual(card);
  const shown = { kind: "screen", id: "a2" };
  expect(callMeetingOf({ callMeeting: { ...card, state: "in", reason: null, shown } })?.shown).toEqual({
    kind: "screen",
    id: "a2",
  });
  expect(
    callMeetingOf({ callMeeting: { ...card, reason: "a_new_reason", shown: { kind: "video", id: "x" } } }),
  ).toEqual({ ...card, reason: null });
  // An older server still sends what was asked there, for a yes nothing here gives any more.
  const asks = [{ id: "q1", text: "How many red chairs are left?", at: "2026-12-22T15:05:00.000Z" }];
  expect(callMeetingOf({ callMeeting: { ...card, asks } })).toEqual(card);
  for (const broken of [{ state: "dancing" }, { platform: "zoom" }, { meetingId: 3 }]) {
    expect(callMeetingOf({ callMeeting: { ...card, ...broken } })).toBeNull();
  }
  expect(callMeetingOf({})).toBeNull();
});

test("call_meeting.updated puts the card where its message is; anything else is not one", () => {
  const event = { type: "call_meeting.updated", channelId: "ch1", messageId: "msg1", meeting: card };
  expect(callMeetingUpdateOf(event)).toEqual({ channelId: "ch1", messageId: "msg1", meeting: card });
  expect(callMeetingUpdateOf({ ...event, type: "call_recording.updated" })).toBeNull();
  expect(callMeetingUpdateOf({ type: "call_meeting.updated" })).toBeNull();
});

test("a recap says it is of an outside meeting", () => {
  const recap = { callId: "c1", startedAt: card.startedAt, endedAt: card.endedAt };
  expect(callRecapOf({ callRecap: { ...recap, outside: true } })?.outside).toBe(true);
  expect(callRecapOf({ callRecap: recap })?.outside).toBeUndefined();
});

test("a recap names who was there from outside after the workspace's own; an older one names none", () => {
  const recap = { callId: "c1", startedAt: card.startedAt, endedAt: card.endedAt };
  const participants = [{ kind: "agent", id: "a1", name: "Lodi" }];
  const read = (outsiders?: unknown) => callRecapOf({ callRecap: { ...recap, participants, outsiders } });
  expect([read()?.outsiders, read("Rui")?.outsiders]).toEqual([[], []]);
  const some = read([{ name: "R" }, { name: "" }, null, { name: 3 }, { name: "Rui Prado" }]);
  expect(some && recapPeople(some)).toEqual([
    { kind: "agent", id: "a1", name: "Lodi" },
    { kind: "person", id: null, name: "R" },
    { kind: "person", id: null, name: "Rui Prado" },
  ]);
});

test("in the transcript a meeting's people are told apart by name, on screen and in both files", () => {
  const at = (startMs: number) => ({
    speaker: "u:meet_1",
    startMs,
    endMs: startMs + 500,
    lang: null,
    outside: true as const,
  });
  const turns = transcriptTurns([
    { ...at(0), name: "Rui Prado", text: "The dates" },
    { ...at(600), name: "Rui Prado", text: "look good." },
    { ...at(1200), name: "Bia Lemos", text: "I agree." },
    { ...at(1800), text: "Who was that?" },
  ]);
  expect(turns.map((t) => [t.name, t.text])).toEqual([
    ["Rui Prado", "The dates look good."],
    ["Bia Lemos", "I agree."],
    [undefined, "Who was that?"],
  ]);
  const nameOf = (t: { name?: string }) => t.name ?? "Someone";
  expect(transcriptText("Catalog", turns, nameOf)).toContain(
    "[0:00] Rui Prado: The dates look good.\n[0:01] Bia Lemos: I agree.",
  );
  expect(transcriptCsv(["At", "Who", "Words"], turns, nameOf)).toContain("Someone,Who was that?");
});

test("a meeting's card has one way on in every state", () => {
  const now = Date.parse("2026-12-22T15:30:00.000Z");
  const way = (patch: object, at: object = {}) =>
    meetingWay({ ...card, ...patch }, { me: "u1", now, recap: false, ...at });
  expect(way({ state: "starting" })).toBe("cancel");
  expect(way({ state: "waiting" })).toBe("cancel");
  expect(way({ state: "in" })).toBe("leave");
  // The link is kept for a while, and only for who sent Lodi.
  expect(way({})).toBe("again");
  expect(way({}, { me: "u2" })).toBe("link");
  expect(way({}, { now: Date.parse(card.againUntil) })).toBe("link");
  const blocked = { reason: "bots_blocked", againUntil: null };
  expect(way({ ...blocked, platform: "teams" })).toBe("setting");
  expect(way(blocked)).toBe("link");
  expect(way({ reason: "meeting_ended", againUntil: null }, { recap: true })).toBe("recap");
});

test("the clock runs since the state it shows, and stops as the meeting ends", () => {
  expect(meetingClock({ ...card, state: "waiting" })).toBe(card.stateAt);
  expect(meetingClock({ ...card, state: "in", joinedAt: "2026-12-22T15:01:00.000Z" })).toBe("2026-12-22T15:01:00.000Z");
  expect(meetingClock(card)).toBeNull();
});

const invite = {
  inviteId: "i1",
  platform: "meet" as const,
  title: "Design review",
  startsAt: "2026-12-22T15:00:00.000Z",
  endsAt: "2026-12-22T16:00:00.000Z",
  repeats: false,
  role: "guest" as const,
  organizer: "sam@example.com",
  state: "asked" as const,
  by: null,
  soon: false,
  joined: false,
  error: null,
};

test("an invitation's card is read whole, a broken one is none, and its event finds its message", () => {
  expect(meetingInviteOf({ meetingInvite: invite })).toEqual(invite);
  const error = { code: "meeting.busy", params: { n: 1 } };
  expect(meetingInviteOf({ meetingInvite: { ...invite, state: "failed", error } })?.error).toEqual(error);
  for (const broken of [{ state: "dancing" }, { platform: "zoom" }, { startsAt: "soon" }, { inviteId: null }])
    expect(meetingInviteOf({ meetingInvite: { ...invite, ...broken } })).toBeNull();
  const event = { type: "meeting_invite.updated", channelId: "ch1", messageId: "msg1", invite };
  expect(meetingInviteUpdateOf(event)).toEqual({ channelId: "ch1", messageId: "msg1", invite });
  expect(meetingInviteUpdateOf({ ...event, type: "call_meeting.updated" })).toBeNull();
});

test("a question and a no stay open until the meeting's end, a yes and a skip until its start", () => {
  const at = (time: string) => Date.parse(`2026-12-22T${time}:00.000Z`);
  const card = (patch: object) => ({ ...invite, ...patch });
  expect(inviteAnswers(card({}), at("15:30"))).toEqual(["yes", "no"]);
  expect(inviteAnswers(card({ state: "no" }), at("15:30"))).toEqual(["undo"]);
  expect(inviteAnswers(card({ state: "no" }), at("16:00"))).toEqual([]);
  for (const state of ["going", "skipped"]) {
    expect(inviteAnswers(card({ state }), at("14:59"))).toEqual(["undo"]);
    expect(inviteAnswers(card({ state }), at("15:00"))).toEqual([]);
  }
  // Lodi is on the way or in it: a Skip here would only be refused.
  const soon = { state: "going", by: "always", soon: true };
  expect(inviteAnswers(card(soon), at("14:55"))).toEqual(["skip", "ask_first"]);
  expect(inviteAnswers(card({ ...soon, joined: true }), at("14:55"))).toEqual([]);
  expect(inviteStateAt(card({}), at("16:00"))).toBe("past");
  expect(inviteStateAt(card({ endsAt: null }), at("15:00"))).toBe("past");
});

test("when the meeting is: a weekday within the week, the date before and after it", () => {
  const t = ((key: string, o: { time: string }) => `${key} ${o.time}`) as unknown as TFunction;
  const start = new Date(2026, 11, 24, 15, 0).toISOString();
  const seen = (day: number) => inviteTime(t, "en-GB", start, new Date(2026, 11, day, 9, 0));
  expect(seen(24)).toBe("format.todayAt 15:00");
  expect(seen(22)).toBe("Thu 15:00");
  expect(seen(10)).toMatch(/24 Dec.*15:00/);
  expect(seen(27)).toMatch(/24 Dec.*15:00/);
});
