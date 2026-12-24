import { expect, test } from "bun:test";
import type { CalendarProposal, CalendarRange } from "../src/api/types";
import { toItems } from "../src/lib/calendar";
import { itemKind, proposalKind } from "../src/lib/calendar-kind";

const event = (id: string, over: object) => ({
  id,
  title: id,
  description: "",
  start: "2026-11-18T14:00:00Z",
  end: "2026-11-18T14:45:00Z",
  allDay: false,
  timezone: "UTC",
  recurrence: "none",
  participants: [],
  rsvp: [],
  channelId: null,
  issueId: null,
  createdBy: { type: "person", id: "u-maya" },
  ...over,
});

test("what an event is: a call, the service of the meeting its place holds, or an event", () => {
  const events = [
    event("call", { call: true, channelId: "launch", inCall: [{ type: "person", id: "u-maya" }] }),
    event("a call in a channel the viewer can't see", { call: true }),
    event("meet", { location: "https://meet.google.com/abc-defg-hij" }),
    event("teams", { location: "Join: https://teams.microsoft.com/l/meetup-join/19%3ameeting_x/0" }),
    event("zoom is a place", { location: "https://zoom.us/j/1234567890" }),
    event("linked", { channelId: "launch" }),
    event("room", { location: "Room 2" }),
  ];
  const range = {
    events,
    routines: [],
    deadlines: [{ issueId: "i", number: 1, title: "Pricing page", date: "2026-11-19" }],
    proposals: [],
    reminders: [
      {
        id: "r",
        message: "Send the invoice",
        at: "2026-11-18T17:00:00Z",
        agentId: "a",
        channelId: "c",
        threadId: null,
      },
    ],
  } as unknown as CalendarRange;
  const items = toItems(range);
  expect(items.map(itemKind)).toEqual(["call", "call", "meet", "teams", "event", "event", "event", "reminder", "task"]);
  expect(items[0]).toMatchObject({ channelId: "launch", inCall: [{ type: "person", id: "u-maya" }] });
  // A server from before calls in the calendar: a channel is only a link.
  expect(items[5]).toMatchObject({ call: false });
});

test("a proposal's kind, from what its card may say", () => {
  const p = (over: Partial<CalendarProposal>) => proposalKind(over as CalendarProposal);
  expect(p({ callChannelId: "launch" })).toBe("call");
  expect(p({ meeting: "teams", location: null })).toBe("teams");
  expect(p({})).toBe("event");
});
