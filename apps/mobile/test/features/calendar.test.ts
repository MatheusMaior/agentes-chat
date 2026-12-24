import { describe, expect, test } from "bun:test";
import type { CalendarEvent, CalendarProposal } from "@agenteschat/client";
import { type CalItem, rowsOn } from "@agenteschat/client/lib/calendar";
import {
  dayHeading,
  dayOfYmd,
  eventWhen,
  firstRows,
  isOn,
  isOver,
  joinOf,
  MONTHS_AHEAD,
  MONTHS_BACK,
  monthKinds,
  monthTitle,
  monthWeeks,
  offersLodi,
  pagerMonths,
  readRange,
  rowKind,
  rowLine,
  type ScheduleDay,
  schedule,
  shortDate,
  whereText,
} from "../../src/features/calendar/logic";
import { translator } from "./fixtures";

// The phone's Calendar (the month's icons and the schedule under them): pure rules, on a Friday with sample items.
const t = await translator("en");
const FRIDAY = new Date(2026, 10, 27);
const at = (day: number, h: number, m = 0, month = 10) => new Date(2026, month, day, h, m);

const item = (over: Partial<CalItem> & Pick<CalItem, "key" | "kind" | "start" | "end">): CalItem => ({
  source: "person",
  title: over.key,
  allDay: false,
  recurring: false,
  people: [],
  ...over,
});
const MEET = "https://meet.google.com/abc-defg-hij";
const meeting = item({ key: "review", kind: "event", start: at(27, 14), end: at(27, 15), location: MEET });
const standup = item({ key: "standup", kind: "event", start: at(27, 9, 30), end: at(27, 10) });
const due = item({
  key: "due-128",
  kind: "deadline",
  source: "deadline",
  start: at(27, 0),
  end: at(28, 0),
  allDay: true,
  owner: { type: "agent", id: "a-iris" },
});
const reminder = item({
  key: "remind",
  kind: "reminder",
  source: "reminder",
  start: at(27, 18),
  end: at(27, 18, 30),
  agentId: "a-iris",
});
const monday = item({
  key: "planning",
  kind: "event",
  start: at(30, 10),
  end: at(30, 10, 45),
  call: true,
  channelId: "c-launch",
});
// Runs past midnight into the 10th.
const night = item({ key: "night", kind: "event", start: at(9, 23, 0, 11), end: at(10, 1, 0, 11) });
// An all-day event over three days of the next month.
const trip = item({
  key: "trip",
  kind: "event",
  start: at(2, 0, 0, 11),
  end: at(5, 0, 0, 11),
  allDay: true,
});
const items = [meeting, standup, due, reminder, monday, trip];
const proposal: CalendarProposal = {
  id: "p1",
  agentId: "a-theo",
  title: "Summer campaign",
  start: at(27, 16, 30).toISOString(),
  end: at(27, 17).toISOString(),
  participants: [],
  note: null,
  status: "pending",
};
const dismissed: CalendarProposal = {
  ...proposal,
  id: "p2",
  start: at(29, 10).toISOString(),
  end: at(29, 11).toISOString(),
  status: "dismissed",
};
const proposals = [proposal, dismissed];
const keysOf = (rows: ReturnType<typeof rowsOn>) =>
  rows.map((r) => (r.kind === "entry" ? r.entry.key : `proposal ${r.proposal.id}`));

describe("the month", () => {
  test("a month's grid: its weeks from Sunday, the days outside it blank, four to six weeks", () => {
    // November 2026 starts on a Sunday: five weeks, the last with the 29th and the 30th.
    const november = monthWeeks(new Date(2026, 10, 1));
    expect(november).toHaveLength(5);
    expect(november[0]?.[0]).toEqual(new Date(2026, 10, 1));
    expect(november[4]?.map((d) => d?.getDate() ?? null)).toEqual([29, 30, null, null, null, null, null]);
    // February 2026: 28 days from a Sunday, four weeks; August 2026: 31 days from a Saturday, six.
    expect(monthWeeks(new Date(2026, 1, 1))).toHaveLength(4);
    const august = monthWeeks(new Date(2026, 7, 1));
    expect(august).toHaveLength(6);
    expect(august[0]?.filter(Boolean)).toHaveLength(1);
  });

  test("the pager holds a year back and two ahead, this month in its place", () => {
    const months = pagerMonths(FRIDAY);
    expect(months).toHaveLength(MONTHS_BACK + 1 + MONTHS_AHEAD);
    expect(months[MONTHS_BACK]).toEqual(new Date(2026, 10, 1));
    expect(months[0]).toEqual(new Date(2025, 10, 1));
  });

  test("the title is the month, with its year only when it isn't this year's", () => {
    expect(monthTitle("pt-BR", new Date(2026, 10, 1), FRIDAY)).toBe("Novembro");
    expect(monthTitle("pt-BR", new Date(2027, 0, 1), FRIDAY)).toBe("Janeiro de 2027");
  });

  test("a short date drops the abbreviations' dots", () => {
    const words = shortDate("pt-BR", FRIDAY);
    expect(words).toContain("27");
    expect(words).not.toContain(".");
  });

  test("one read covers the month and the next, the same for every day of it", () => {
    const november = { from: new Date(2026, 10, 1).toISOString(), to: new Date(2027, 0, 1).toISOString() };
    expect(readRange(new Date(2026, 10, 1))).toEqual(november);
    expect(readRange(FRIDAY)).toEqual(november);
  });

  test("a day shows the icons of what it holds, in its order, three at most; a dismissed proposal none", () => {
    const kinds = monthKinds(items, proposals, FRIDAY);
    expect(Object.fromEntries(kinds)).toEqual({ "2026-11-27": ["task", "event", "meet"], "2026-11-30": ["call"] });
    // An all-day event on each of its days; one that only runs past midnight on the day it starts.
    expect([...monthKinds([...items, night], [], new Date(2026, 11, 1)).keys()]).toEqual([
      "2026-12-02",
      "2026-12-03",
      "2026-12-04",
      "2026-12-09",
    ]);
  });

  test("a link's day reads back to its local midnight, anything else to nothing", () => {
    expect(dayOfYmd("2026-11-27")).toEqual(FRIDAY);
    expect(dayOfYmd("27/11/2026")).toBeNull();
    expect(dayOfYmd("2026-02-30")).toBeNull();
    expect(dayOfYmd("2026-13-01")).toBeNull();
    expect(dayOfYmd(undefined)).toBeNull();
  });
});

describe("the schedule", () => {
  const JANUARY = new Date(2027, 0, 1);
  const shown = (days: readonly ScheduleDay[]) => days.map((d) => [d.day.getDate(), ...keysOf(d.rows)]);
  const at2 = at(27, 14, 27);

  test("from the chosen day on, only the days that have something, what is over today set apart", () => {
    const { days, earlier } = schedule(items, proposals, FRIDAY, JANUARY, at2);
    expect(shown(days)).toEqual([
      [27, "due-128", "review", "proposal p1", "remind"],
      [30, "planning"],
      [2, "trip"],
      [3, "trip"],
      [4, "trip"],
    ]);
    expect(earlier).toBe(1);
    expect(shown(schedule(items, proposals, FRIDAY, JANUARY, at2, true).days)[0]).toContain("standup");
  });

  test("a day chosen with nothing on it stays, a past one keeps what it had", () => {
    expect(shown(schedule(items, proposals, new Date(2026, 10, 28), JANUARY, at2).days).slice(0, 2)).toEqual([
      [28],
      [30, "planning"],
    ]);
    const later = schedule(items, [], FRIDAY, JANUARY, at(30, 9));
    expect(shown(later.days)[0]).toEqual([27, "due-128", "standup", "review", "remind"]);
    // Opened on the day it runs into, what started the night before is there.
    expect(shown(schedule([night], [], at(10, 0, 0, 11), JANUARY, at2).days)).toEqual([[10, "night"]]);
    expect(shown(schedule([night], [], at(9, 0, 0, 11), JANUARY, at2).days)).toEqual([[9, "night"]]);
  });

  test("a long schedule stops at a day's end, and says there is more", () => {
    const { days } = schedule(items, proposals, FRIDAY, JANUARY, at2);
    expect(firstRows(days, 5).more).toBe(true);
    expect(shown(firstRows(days, 5).days).map(([d]) => d)).toEqual([27, 30]);
    expect(firstRows(days, 1).days).toHaveLength(1);
    expect(firstRows(days, 40)).toEqual({ days, more: false });
  });

  test("a reminder is over once its time came, an event once it ended; only an event is on", () => {
    expect(isOver(reminder, at(27, 18))).toBe(true);
    expect(isOver(meeting, at(27, 14, 30))).toBe(false);
    expect(isOver(meeting, at(27, 15))).toBe(true);
    expect(isOn(meeting, at(27, 14, 30))).toBe(true);
    expect(isOn(meeting, at(27, 15))).toBe(false);
    expect(isOn(reminder, at(27, 18, 10))).toBe(false);
  });

  test("a day's heading: today and tomorrow named, the rest by weekday, the month once it is another", () => {
    const heading = (d: Date) => dayHeading(t, "en", d, FRIDAY, FRIDAY);
    expect(heading(FRIDAY)).toEqual(["Today", "Friday 27"]);
    expect(heading(at(28, 0))).toEqual(["Tomorrow", "Saturday 28"]);
    expect(heading(at(30, 0))).toEqual(["Monday", "30"]);
    expect(heading(at(2, 0, 0, 11))).toEqual(["Wednesday", "Dec 2"]);
  });
});

describe("what a row says", () => {
  const launch = { name: "launch", dm: false, voice: false };
  const daily = { name: "daily", dm: false, voice: true };
  const line = (it: CalItem, place: Parameters<typeof rowLine>[2] = null, inCall = 0) => {
    const [row] = rowsOn([it], [], it.start);
    return row && [rowKind(row), rowLine(t, row, place, inCall)];
  };

  test("where it is and how long, by its kind", () => {
    expect(line(meeting)).toEqual(["meet", "Google Meet, 1 h"]);
    expect(line(monday, launch)).toEqual(["call", "Call in #launch, 45 min"]);
    expect(line(monday, daily)).toEqual(["call", "daily, 45 min"]);
    expect(line(monday, { name: "Maya", dm: true, voice: false })).toEqual(["call", "Call with Maya, 45 min"]);
    expect(line(standup)).toEqual(["event", "Event, 30 min"]);
    expect(line({ ...standup, location: "Room 2" })).toEqual(["event", "Room 2, 30 min"]);
    expect(line(trip)).toEqual(["event", "Event, all day"]);
    expect(line(due)).toEqual(["task", "Task due"]);
    expect(line(reminder)).toEqual(["reminder", "Reminder"]);
  });

  test("who is in a call that is on; a call in a channel the viewer can't see names none", () => {
    expect(line(monday, daily, 2)?.[1]).toBe("daily, 2 in the call");
    expect(line({ ...monday, channelId: null })?.[1]).toBe("Call, 45 min");
  });

  test("a proposal says the service or the channel, never a link", () => {
    expect(whereText(t, "teams", null)).toBe("Teams");
    expect(whereText(t, "event", "https://example.com/a-very-long-path/that-nobody-reads/at-all")).toBe("example.com");
  });

  test("Join: a call's channel where there are calls, the meeting's address, nothing for the rest", () => {
    expect(joinOf(monday, true)).toEqual({ channelId: "c-launch" });
    expect(joinOf(monday, false)).toBeNull();
    expect(joinOf({ ...monday, channelId: null }, true)).toBeNull();
    expect(joinOf(meeting, false)).toEqual({ url: "https://meet.google.com/abc-defg-hij" });
    expect(joinOf(standup, true)).toBeNull();
  });

  test("Lodi joins: only a meeting it may be sent to, on or for who may turn it on", () => {
    const o = { location: meeting.location, allDay: false, ways: ["meet"], on: false, maySend: true };
    expect(offersLodi(o)).toBe(true);
    expect(offersLodi({ ...o, ways: ["teams"] })).toBe(false);
    expect(offersLodi({ ...o, allDay: true })).toBe(false);
    expect(offersLodi({ ...o, maySend: false })).toBe(false);
    expect(offersLodi({ ...o, maySend: false, on: true })).toBe(true);
    expect(offersLodi({ ...o, location: "Room 2" })).toBe(false);
  });

  test("an event's own time: its day by name, its days, both ends over midnight", () => {
    const event = (over: Partial<CalendarEvent>) => eventWhen(t, "en", over as CalendarEvent, FRIDAY);
    const iso = (d: Date) => d.toISOString();
    expect(event({ start: iso(at(27, 14)), end: iso(at(27, 14, 45)) })).toBe("Today, 2:00 PM to 2:45 PM");
    expect(event({ start: iso(at(28, 22)), end: iso(at(29, 0)) })).toBe("Tomorrow, 10:00 PM to 12:00 AM");
    expect(event({ start: iso(at(28, 22)), end: iso(at(29, 1)) })).toBe("Tomorrow, 10:00 PM to Sun, Nov 29, 1:00 AM");
    expect(event({ allDay: true, startDate: "2026-11-27", endDate: "2026-11-27" })).toBe("Today, all day");
    expect(event({ allDay: true, startDate: "2026-12-02", endDate: "2026-12-04" })).toBe(
      "Wed, Dec 2 to Fri, Dec 4, all day",
    );
  });

  test("days and times are each said the language's own way", async () => {
    const pt = await translator("pt-BR");
    const event = (over: Partial<CalendarEvent>) => eventWhen(pt, "pt-BR", over as CalendarEvent, FRIDAY);
    expect(event({ start: at(27, 14).toISOString(), end: at(27, 15).toISOString() })).toContain("14:00 às 15:00");
    expect(event({ allDay: true, startDate: "2026-11-27", endDate: "2026-11-28" })).toStartWith("Hoje a Amanhã");
  });
});
