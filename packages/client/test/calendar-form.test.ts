import { describe, expect, test } from "bun:test";
import type { CalendarEvent } from "../src/api/types";
import { canEditEvent, eventZoneNote, mayJoin, myRsvp, toItems } from "../src/lib/calendar";
import {
  eventFields,
  eventPreset,
  eventRange,
  eventRule,
  moveEventStart,
  repeatEvent,
  saveEvent,
} from "../src/lib/calendar-form";

const zone = "America/Sao_Paulo";
const draft = { start: new Date(2026, 11, 15, 9, 30), end: new Date(2026, 11, 15, 10) };
const owner = { type: "person", id: "u-owner" } as const;
const guest = { type: "person", id: "u-guest" } as const;
const daily: CalendarEvent = {
  id: "sync",
  seriesId: "sync",
  title: "Daily",
  description: "",
  start: "2026-12-15T12:30:00Z",
  end: "2026-12-15T13:00:00Z",
  occurrenceStart: "2026-12-15T12:30:00Z",
  allDay: false,
  timezone: zone,
  recurrence: "none",
  rule: { freq: "daily", times: ["09:30"], timezone: zone, start: "2026-12-01" },
  createdBy: owner,
  participants: [owner, guest],
  rsvp: [],
  channelId: null,
  issueId: null,
};

describe("event form", () => {
  test("details name the calendar's clock only when the event editor will show different hours", () => {
    expect(eventZoneNote(daily, "UTC", "pt-BR")).toBe(" · UTC");
    expect(eventZoneNote(daily, zone, "pt-BR")).toBe("");
    expect(eventZoneNote(daily, "America/Argentina/Buenos_Aires", "pt-BR")).toBe("");
    expect(eventZoneNote({ ...daily, allDay: true }, "UTC", "pt-BR")).toBe("");
  });

  test("creation uses the grid's zone and keeps a meeting's length across midnight", () => {
    const fields = eventFields(draft, zone);
    expect(saveEvent(fields, null, owner.id).input).toMatchObject({
      start: "2026-12-15T12:30:00.000Z",
      end: "2026-12-15T13:00:00.000Z",
      participants: [owner],
    });
    const late = moveEventStart(fields, { startTime: "23:45" });
    expect(late).toMatchObject({ startDay: "2026-12-15", endDay: "2026-12-16", endTime: "00:15" });
    expect(moveEventStart(late, { startDay: "2027-01-31" })).toMatchObject({ endDay: "2027-02-01", endTime: "00:15" });
    expect(moveEventStart(late, { startTime: "08:15" })).toMatchObject({ endDay: "2026-12-15", endTime: "08:45" });
    expect(eventRange({ ...fields, endTime: "09:15" }).duration).toBeLessThan(0);
  });

  test("editing a later occurrence uses its own zone, keeps the original organizer and only patches changes", () => {
    const fields = eventFields(daily, "Asia/Tokyo");
    expect(fields).toMatchObject({ startTime: "09:30", endTime: "10:00", people: [guest] });
    expect(saveEvent(fields, daily, "admin").patch).toEqual({});
    expect(saveEvent({ ...fields, people: [] }, daily, "admin").patch).toEqual({ participants: [owner] });
    expect(saveEvent({ ...fields, title: "Standup" }, daily, owner.id).patch).toEqual({ title: "Standup" });
    const changed = { ...fields, rule: { ...fields.rule, timezone: "UTC" } };
    expect(saveEvent(changed, daily, owner.id).patch).toEqual({
      timezone: "UTC",
      start: "2026-12-15T09:30:00.000Z",
      end: "2026-12-15T10:00:00.000Z",
    });
  });

  test("a guest edit keeps seconds and the chosen occurrence of a repeated hour", () => {
    const event = {
      ...daily,
      timezone: "America/New_York",
      rule: null,
      start: "2026-11-01T06:15:32Z",
      end: "2026-11-01T06:45:32Z",
    };
    const fields = eventFields(event, zone);
    expect(fields).toMatchObject({ startTime: "01:15", endTime: "01:45" });
    expect(saveEvent({ ...fields, people: [] }, event, owner.id).patch).toEqual({ participants: [owner] });
  });

  test("a weekly meeting can move just once, while a new pattern needs a series", () => {
    const event: CalendarEvent = {
      ...daily,
      rule: { freq: "weekly", byWeekday: ["TU"], timezone: zone, times: ["09:30"], start: "2026-12-01" },
    };
    const moved = moveEventStart(eventFields(event, zone), { startDay: "2026-12-17" });
    expect(saveEvent(moved, event, owner.id)).toMatchObject({
      changesRule: false,
      patch: { start: "2026-12-17T12:30:00.000Z", rule: { byWeekday: ["TH"] } },
    });
    expect(saveEvent({ ...moved, rule: repeatEvent(moved.rule, "daily") }, event, owner.id).changesRule).toBe(true);
  });

  test("a call is sent only where one is chosen or taken off, and one in a channel I can't see is left as it is", () => {
    const fields = eventFields(draft, zone);
    expect(fields.callIn).toBeNull();
    expect(saveEvent(fields, null, owner.id).input).not.toHaveProperty("call");
    expect(saveEvent({ ...fields, callIn: "launch" }, null, owner.id).input).toMatchObject({
      channelId: "launch",
      call: true,
    });
    const call = { ...daily, channelId: "launch", call: true };
    const held = eventFields(call, zone);
    expect(held.callIn).toBe("launch");
    expect(saveEvent({ ...held, title: "Standup" }, call, owner.id).patch).toEqual({ title: "Standup" });
    expect(saveEvent({ ...held, callIn: null }, call, owner.id).patch).toEqual({ channelId: null, call: false });
    const hidden = { ...call, channelId: null };
    expect(saveEvent({ ...eventFields(hidden, zone), title: "Standup" }, hidden, owner.id).patch).toEqual({
      title: "Standup",
    });
  });

  test("the end of an all-day event is inclusive across daylight saving time", () => {
    const fields = {
      ...eventFields(draft, "America/New_York"),
      allDay: true,
      startDay: "2026-03-08",
      endDay: "2026-03-09",
    };
    const { input } = saveEvent(fields, null, owner.id);
    expect(input).toMatchObject({
      startDate: "2026-03-08",
      endDate: "2026-03-09",
      start: "2026-03-08T05:00:00.000Z",
      end: "2026-03-10T04:00:00.000Z",
    });
    expect(eventRange(fields).duration).toBe(47 * 3_600_000);
  });

  test("a preset follows a new day, an explicit weekday pattern stays intact", () => {
    const fields = eventFields(draft, zone);
    const weekly = repeatEvent(fields.rule, "weekly");
    expect(weekly.byWeekday).toEqual(["TU"]);
    expect(moveEventStart({ ...fields, rule: weekly }, { startDay: "2026-12-17" }).rule.byWeekday).toEqual(["TH"]);
    const custom = { ...weekly, interval: 2, count: 8, byWeekday: ["TU", "FR"] as ("TU" | "FR")[] };
    const moved = moveEventStart({ ...fields, rule: custom }, { startDay: "2026-12-17" });
    expect(eventRule(moved)).toMatchObject({ start: "2026-12-17", interval: 2, count: 8, byWeekday: ["TU", "FR"] });
    expect(eventPreset(moved.rule)).toBe("custom");
    expect(repeatEvent(custom, "business")).toMatchObject({
      freq: "daily",
      interval: 1,
      count: null,
      byWeekday: ["MO", "TU", "WE", "TH", "FR"],
    });
    expect(repeatEvent(custom, "yearly")).toMatchObject({ freq: "yearly", count: null });
    const fridays = { ...fields.rule, freq: "yearly" as const, byMonth: [5], byWeekday: ["FR" as const] };
    expect(eventPreset(fridays)).toBe("custom");
    expect(eventPreset(repeatEvent(fridays, "yearly"))).toBe("yearly");
    expect(saveEvent({ ...fields, rule: repeatEvent(custom, "once") }, daily, owner.id).patch.rule).toBeNull();
  });

  test("a single event can have its own seriesId, and only editors can change it", () => {
    const single = { ...daily, rule: null, occurrenceStart: null };
    const events = [single, daily, { ...single, id: "exception" }];
    expect(
      toItems({ events, routines: [], reminders: [], proposals: [], deadlines: [] }).map((i) => i.recurring),
    ).toEqual([false, true, true]);
    expect(canEditEvent({ permissions: [] }, owner, owner.id)).toBe(true);
    expect(canEditEvent({ permissions: ["configure"] }, owner, guest.id)).toBe(true);
    expect(canEditEvent({ permissions: ["post"] }, owner, guest.id)).toBe(false);
  });

  test("a call is sent only where one is chosen or taken off: an older server gets nothing it doesn't know", () => {
    const plain = eventFields(draft, zone);
    expect(saveEvent({ ...plain, title: "Launch review" }, null, owner.id).input).not.toHaveProperty("call");
    const chosen = saveEvent({ ...plain, title: "Launch review", callIn: "launch" }, null, owner.id);
    expect(chosen.input).toMatchObject({ channelId: "launch", call: true });

    // A channel an event is only linked to isn't a call, and an edit leaves it as it is.
    const linked = { ...daily, channelId: "launch" };
    expect(eventFields(linked, zone).callIn).toBeNull();
    expect(saveEvent({ ...eventFields(linked, zone), title: "Sync" }, linked, owner.id).patch).toEqual({
      title: "Sync",
    });

    const held = { ...linked, call: true };
    expect(eventFields(held, zone).callIn).toBe("launch");
    expect(saveEvent(eventFields(held, zone), held, owner.id).patch).toEqual({});
    const moved = { ...eventFields(held, zone), callIn: "daily" };
    expect(saveEvent(moved, held, owner.id).patch).toEqual({ channelId: "daily", call: true });
    expect(saveEvent({ ...eventFields(held, zone), callIn: null }, held, owner.id).patch).toEqual({
      channelId: null,
      call: false,
    });
    // In a channel its editor may not see: kept as it is.
    const hidden = { ...held, channelId: null };
    expect(saveEvent(eventFields(hidden, zone), hidden, owner.id).patch).toEqual({});
  });

  test("who made an event is asked nothing; who else is on it answers", () => {
    const event = {
      createdBy: owner,
      rsvp: [
        { ...owner, status: "accepted" as const },
        { ...guest, status: "needs_action" as const },
      ],
    };
    expect(myRsvp(event, owner.id)).toBeNull();
    expect(myRsvp(event, guest.id)).toBe("needs_action");
    expect(myRsvp({ ...event, createdBy: { type: "agent", id: "a1" } }, owner.id)).toBe("accepted");
  });

  test("a call is joined from five minutes before to its end, an outside meeting any time until it ends", () => {
    const [start, end] = ["2026-11-18T14:00:00Z", "2026-11-18T14:45:00Z"];
    const on = (iso: string, call: boolean) => mayJoin({ start, end, call }, new Date(iso));
    expect(on("2026-11-18T13:54:59Z", true)).toBe(false);
    expect(on("2026-11-18T13:55:00Z", true)).toBe(true);
    expect(on("2026-11-18T14:45:00Z", true)).toBe(false);
    expect(on("2026-11-11T14:00:00Z", false)).toBe(true);
    expect(on("2026-11-18T14:45:00Z", false)).toBe(false);
  });
});
