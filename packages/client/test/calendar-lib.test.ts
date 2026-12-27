import { describe, expect, test } from "bun:test";
import { resources } from "@agenteschat/i18n";
import i18next, { type TFunction } from "i18next";
import type { Actor, ExternalCalendar, ExternalEvent } from "../src/api/types";
import {
  addDays,
  type CalItem,
  clockRange,
  clockText,
  dayEntries,
  dayRoutines,
  dragRange,
  HOUR_PX,
  initialScrollMinutes,
  isOnNow,
  isOver,
  itemMark,
  itemWhen,
  layoutBars,
  layoutDay,
  newEventStart,
  onDay,
  placeMark,
  placeText,
  proposalConfirmedText,
  proposalConfirmText,
  proposalDetail,
  routinePreview,
  scheduledRoutines,
  startOfWeek,
  toItems,
} from "../src/lib/calendar";

const day = new Date(2026, 9, 14);
const at = (h: number, m = 0, d = day) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, m);
const item = (key: string, start: Date, end: Date, allDay = false): CalItem => ({
  key,
  kind: "event",
  source: "person",
  title: key,
  start,
  end,
  allDay,
  recurring: false,
  people: [],
});

const reminder = (key: string, start: Date): CalItem => ({
  ...item(key, start, new Date(start.getTime() + 60_000)),
  kind: "reminder",
  source: "reminder",
});

describe("calendar layout", () => {
  test("a busy day shows three upcoming routines, with the full count, even when one runs every 15 minutes", () => {
    const slots = Array.from({ length: 80 }, (_, i) => ({
      routineId: String(i),
      name: "Report",
      agentId: "ada",
      at: at(0, i * 15).toISOString(),
      target: { type: "dm" as const },
    }));
    const repeated = slots.map((slot) => ({ ...slot, routineId: "0" }));
    const result = (hour: number) => routinePreview([...slots, ...repeated], at(hour));
    expect(result(12).total).toBe(80);
    expect(result(12).preview.map((slot) => slot.at)).toEqual([at(12), at(12), at(12, 15)].map((d) => d.toISOString()));
    expect(result(23).preview.map((slot) => slot.at)).toEqual(
      [at(19, 30), at(19, 45), at(19, 45)].map((d) => d.toISOString()),
    );
    expect(routinePreview([], at(0))).toEqual({ total: 0, preview: [] });
  });

  test("the selected day's list keeps visible records and their permissions in forecast order", () => {
    const late = { id: "late", canManage: true };
    const early = { id: "early", canManage: false };
    const schedules = [late, { id: "other-day", canManage: true }, early];
    const slots = ["unknown", "early", "late", "early"].map((routineId, i) => ({
      routineId,
      name: "Report",
      agentId: "ada",
      at: at(9 + i).toISOString(),
      target: { type: "dm" as const },
    }));
    expect(scheduledRoutines(schedules, slots, at(8))).toEqual([
      { routine: early, at: at(10).toISOString() },
      { routine: late, at: at(11).toISOString() },
    ]);
    expect(scheduledRoutines(schedules, slots, at(11))).toEqual([
      { routine: late, at: at(11).toISOString() },
      { routine: early, at: at(12).toISOString() },
    ]);
  });

  test("one forecast per routine, even with the same name, out of order or repeated throughout the day", () => {
    const slot = (routineId: string, hour: number) => ({
      routineId,
      name: "Report",
      agentId: "ada",
      at: at(hour).toISOString(),
      target: { type: "dm" as const },
    });
    const slots = [slot("a", 16), slot("a", 8), slot("b", 11), slot("a", 12)];
    expect(dayRoutines(slots, at(8))).toEqual([slot("a", 8), slot("b", 11)]);
    expect(dayRoutines(slots, at(10))).toEqual([slot("b", 11), slot("a", 12)]);
    expect(dayRoutines(slots, at(17))).toEqual([slot("b", 11), slot("a", 16)]);
    expect(
      dayRoutines(
        [
          { ...slot("rem", 8), target: { type: "conversation", channelId: "c", threadId: null, reminder: true } },
          { ...slot("widget", 9), target: { type: "widget", widgetId: "w", dashboardId: "d" } },
          { ...slot("a", 9), target: { type: "conversation", channelId: "c", threadId: null } },
        ],
        at(8),
      ).map((r) => r.routineId),
    ).toEqual(["a"]);
  });

  test("a day's rows for the month and the schedule: all day first, then by time", () => {
    const rows = dayEntries(
      [
        reminder("late", at(18, 30)),
        item("lunch", at(12), at(13)),
        item("holiday", at(0), at(0, 0, new Date(2026, 9, 15)), true),
        item("tomorrow", at(9, 0, new Date(2026, 9, 15)), at(10, 0, new Date(2026, 9, 15))),
      ],
      day,
    );
    expect(rows.map((r) => r.key)).toEqual(["holiday", "lunch", "late"]);
  });

  test("a reminder late at night stays on its day, in the grid, tall enough to read", () => {
    const [late] = toItems({
      events: [],
      routines: [],
      deadlines: [],
      proposals: [],
      reminders: [
        {
          id: "r",
          message: "m",
          at: at(23, 50).toISOString(),
          forUserId: "u",
          channelId: "c",
          threadId: null,
          agentId: "a",
          createdBy: "u",
          canCancel: true,
        },
      ],
    });
    const reminder = late as CalItem;
    const next = new Date(2026, 9, 15);
    expect(onDay(reminder, day)).toBe(true);
    expect(onDay(reminder, next)).toBe(false);
    expect(layoutDay([reminder], day).map((p) => [p.top, p.height])).toEqual([[1430, 1]]);
    // Its line needs room of its own: what starts right after goes beside it, not over it.
    const moment = { ...reminder, start: at(9), end: at(9, 1) };
    expect(layoutDay([moment, item("next", at(9, 10), at(10))], day).map((p) => p.width)).toEqual([0.5, 0.5]);
  });

  test("each item knows whose it is: who made an event, a reminder's agent, who has a task; no routine run", () => {
    const event = (id: string, createdBy: { type: "person" | "agent"; id: string }) => ({
      id,
      title: id,
      description: "",
      start: at(10).toISOString(),
      end: at(11).toISOString(),
      allDay: false,
      timezone: "UTC",
      recurrence: "none" as const,
      participants: [],
      rsvp: [],
      channelId: null,
      issueId: null,
      createdBy,
    });
    const items = toItems({
      events: [event("by-person", { type: "person", id: "u-ana" }), event("by-agent", { type: "agent", id: "ag-ada" })],
      // A routine's runs: never an item of the calendar.
      routines: [
        { routineId: "r1", name: "Diária", agentId: "ag-atlas", at: at(7).toISOString(), target: { type: "dm" } },
      ],
      reminders: [
        {
          id: "rem",
          message: "m",
          at: at(9).toISOString(),
          forUserId: "u-ana",
          channelId: "c",
          threadId: null,
          agentId: "ag-ada",
          createdBy: "u-ana",
          canCancel: true,
        },
      ],
      deadlines: [
        {
          issueId: "i1",
          number: 128,
          title: "Login",
          date: "2026-10-14",
          assignees: [
            { type: "agent", id: "ag-ada" },
            { type: "person", id: "u1" },
          ],
        },
        { issueId: "i2", number: 129, title: "Nobody", date: "2026-10-14", assignees: [] },
        { issueId: "i3", number: 130, title: "Older server", date: "2026-10-14" },
      ],
      proposals: [],
    });
    expect(items.map((it) => [it.key, it.owner])).toEqual([
      ["by-person", { type: "person", id: "u-ana" }],
      ["by-agent", { type: "agent", id: "ag-ada" }],
      ["reminder-rem", { type: "agent", id: "ag-ada" }],
      ["deadline-i1", { type: "agent", id: "ag-ada" }],
      ["deadline-i2", undefined],
      ["deadline-i3", undefined],
    ]);
  });

  const placed = (items: CalItem[]) =>
    Object.fromEntries(layoutDay(items, day).map((p) => [p.item.key, [p.top, p.height, p.left, p.width, p.over]]));

  test("events that start together share the width; a later one takes it all again", () => {
    expect(placed([item("a", at(9), at(10)), item("b", at(9, 15), at(11)), item("d", at(14), at(15))])).toEqual({
      a: [540, 60, 0, 0.5, false],
      b: [555, 105, 0.5, 0.5, false],
      d: [840, 60, 0, 1, false],
    });
  });

  test("one that starts while another is on lies over it, stepped in, so both names show", () => {
    expect(
      placed([item("long", at(9), at(12)), item("inside", at(10), at(10, 30)), item("deep", at(10, 30), at(11))]),
    ).toEqual({
      long: [540, 180, 0, 1, false],
      inside: [600, 30, 0.2, 0.8, true],
      deep: [630, 30, 0.2, 0.8, true],
    });
  });

  test("an hour with more names than fit folds what is left into one place that has them all", () => {
    const four = ["a", "b", "c", "d"].map((k) => item(k, at(9), at(10)));
    const [first, rest, ...none] = layoutDay(four, day);
    expect(none).toEqual([]);
    expect([first?.item.key, first?.more, first?.width]).toEqual(["a", undefined, 0.5]);
    expect(rest?.more?.map((it) => it.key)).toEqual(["b", "c", "d"]);
  });

  test("two folded places one after the other never lie over each other", () => {
    const early = ["a", "b", "c"].map((k) => item(k, at(9), at(10)));
    const late = ["d", "e", "f"].map((k) => item(k, at(9, 30), at(11)));
    const folded = layoutDay([...early, ...late], day).filter((p) => p.more);
    expect(folded.map((p) => [p.top, p.height])).toEqual([
      [540, 30],
      [570, 30],
    ]);
  });

  test("all-day and multi-day items become bars in lanes", () => {
    const days = Array.from({ length: 7 }, (_, i) => addDays(startOfWeek(day), i));
    const bars = layoutBars(
      [
        item("trip", at(0, 0, days[1] as Date), at(0, 0, days[4] as Date), true),
        item("deadline", at(0, 0, days[2] as Date), at(0, 0, days[3] as Date), true),
        item("late", at(22, 0, days[5] as Date), at(2, 0, days[6] as Date)),
      ],
      days,
    );
    expect(bars.map((b) => [b.item.key, b.from, b.span, b.lane])).toEqual([
      ["trip", 1, 3, 0],
      ["deadline", 2, 1, 1],
      ["late", 5, 2, 0],
    ]);
  });

  test("drag to create: snapped to 15 minutes; a click gives 30 minutes", () => {
    const r = dragRange(day, 9 * HOUR_PX + 5, 10.5 * HOUR_PX + 3);
    expect([r.start.getHours(), r.start.getMinutes(), r.end.getHours(), r.end.getMinutes()]).toEqual([9, 0, 10, 30]);
    const click = dragRange(day, 14 * HOUR_PX, 14 * HOUR_PX);
    expect([click.start.getHours(), click.end.getHours(), click.end.getMinutes()]).toEqual([14, 14, 30]);
  });

  test("the grid opens around 07:00, or a little before an earlier event", () => {
    expect(initialScrollMinutes([], [day])).toBe(7 * 60);
    expect(initialScrollMinutes([item("early", at(6), at(7))], [day])).toBe(5 * 60 + 30);
  });

  test("a week starts on the day its language starts it", () => {
    expect([startOfWeek(day, 1), startOfWeek(day, 0)].map((d) => d.getDate())).toEqual([12, 11]);
    expect(startOfWeek(new Date(2026, 9, 18), 1).getDate()).toBe(12);
  });

  test("a new event starts at the next whole hour today, at 9 on another day", () => {
    expect(newEventStart(day, at(14, 20))).toEqual(at(15));
    expect(newEventStart(day, at(23, 20))).toEqual(at(23));
    expect(newEventStart(addDays(day, 1), at(14, 20))).toEqual(at(9, 0, addDays(day, 1)));
  });
});

const i18n = i18next.createInstance();
void i18n.init({ lng: "pt-BR", resources, initAsync: false, interpolation: { escapeValue: false } });
const t = i18n.t.bind(i18n) as TFunction;
const en = i18n.getFixedT("en") as TFunction;
const flat = (text: string) => text.replace(/\s/g, " ");

describe("times as the calendar says them", () => {
  test("a round hour needs no minutes, and both ends share one half of the day", () => {
    expect([at(14), at(14, 30), at(0)].map((d) => flat(clockText("en", d)))).toEqual(["2 PM", "2:30 PM", "12 AM"]);
    expect([at(14), at(9, 5)].map((d) => clockText("pt-BR", d))).toEqual(["14:00", "09:05"]);
    expect(flat(clockRange(en, "en", at(14), at(14, 45)))).toBe("2 to 2:45 PM");
    expect(flat(clockRange(en, "en", at(11, 30), at(12, 30)))).toBe("11:30 AM to 12:30 PM");
    expect(clockRange(t, "pt-BR", at(14), at(14, 45))).toBe("14:00 às 14:45");
  });

  test("the day is today or tomorrow by name; an all-day event says its days, a reminder one time", () => {
    const now = at(8);
    const say = (it: CalItem) => flat(itemWhen(en, "en", it, now));
    expect(say(item("a", at(14), at(14, 45)))).toBe("Today, 2 to 2:45 PM");
    expect(say(reminder("r", at(17, 0, addDays(day, 1))))).toBe("Tomorrow, 5 PM");
    expect(say(item("d", at(0), addDays(day, 1), true))).toBe("Today");
    // It opens a line, so a day by its name has a capital too.
    expect(itemWhen(t, "pt-BR", item("far", at(10, 0, addDays(day, 5)), at(11, 0, addDays(day, 5))), now)).toBe(
      "Seg, 19 out, 10:00 às 11:00",
    );
    expect(say(item("trip", at(0), addDays(day, 3), true))).toBe("Today – Fri, Oct 16");
    expect(say(item("night", at(22), at(2, 0, addDays(day, 1))))).toBe("Today, 10 PM – Tomorrow, 2 AM");
  });
});

describe("the viewer's own Google Calendar", () => {
  const google = (over: Partial<ExternalEvent>): ExternalCalendar => ({
    events: [
      {
        id: "g1",
        title: "Dentist",
        start: new Date(2026, 9, 14, 8, 30).toISOString(),
        end: new Date(2026, 9, 14, 9, 30).toISOString(),
        allDay: false,
        startDate: null,
        endDate: null,
        location: null,
        meetUrl: null,
        url: "https://calendar.example.com/g1",
        ...over,
      },
    ],
    reconnectId: null,
  });
  const none = { events: [], routines: [], deadlines: [], proposals: [] };

  test("stands among the items under its own mark, whatever it is held in, and is nobody's to edit here", () => {
    const [item] = toItems(none, google({ location: "https://meet.google.com/abc-defg-hij" }));
    if (!item) throw new Error("no item");
    expect(itemMark(item)).toBe("google");
    expect(placeMark(item)).toBe("meet");
    expect(item).toMatchObject({ title: "Dentist", allDay: false, url: "https://calendar.example.com/g1" });
    expect([item.eventId, item.owner]).toEqual([undefined, undefined]);
    expect(item.start).toEqual(new Date(2026, 9, 14, 8, 30));
  });

  test("held in a Meet and a room, it keeps both", () => {
    const meetUrl = "https://meet.google.com/abc-defg-hij";
    expect(toItems(none, google({ location: "Room 2", meetUrl }))[0]).toMatchObject({
      location: meetUrl,
      room: "Room 2",
    });
    expect(toItems(none, google({ location: "Room 2" }))[0]).toMatchObject({ location: "Room 2", room: null });
  });

  test("all day it covers its days whole; with no title it goes by the calendar's name", () => {
    const [item] = toItems(none, google({ title: "", allDay: true, startDate: "2026-10-14", endDate: "2026-10-15" }));
    expect(item?.title).toBe("Google Calendar");
    expect(item?.start).toEqual(new Date(2026, 9, 14));
    expect(item?.end).toEqual(new Date(2026, 9, 16));
  });

  test("waits for the workspace's calendar", () => {
    expect(toItems(undefined, google({}))).toEqual([]);
  });
});

describe("what an item is, and where", () => {
  const meet = "https://meet.google.com/abc-defg-hij";

  test("its mark: a call here, a meeting elsewhere, an event, a reminder, a task", () => {
    const marks = [
      { kind: "event" as const, call: true, location: meet },
      { kind: "event" as const, location: meet },
      { kind: "event" as const, location: "Room 2" },
      { kind: "event" as const },
      { kind: "reminder" as const },
      { kind: "deadline" as const },
    ].map(itemMark);
    expect(marks).toEqual(["call", "meet", "event", "event", "reminder", "task"]);
  });

  test("its place in words: never a meeting's link, never a private channel's name", () => {
    expect(placeText(en, { call: true }, { name: "launch" })).toBe("Call in #launch");
    expect(placeText(en, { call: true }, { name: "Daily", voice: true })).toBe("Daily");
    expect(placeText(en, { call: true }, { name: "Maya", dm: true })).toBe("Call with Maya");
    expect(placeText(en, { call: true }, null)).toBe("Call");
    expect(placeText(en, { location: meet })).toBe("Google Meet");
    // An agent's proposal says only which platform its link is on.
    expect(placeText(en, { meeting: "meet" })).toBe("Google Meet");
    expect(placeText(en, { location: "Room 2" })).toBe("Room 2");
    expect(placeText(en, {})).toBe("");
  });

  test("on now from its first minute to its last; a moment is over once it came", () => {
    const it = item("a", at(9), at(10));
    expect([at(8, 59), at(9), at(9, 59), at(10)].map((now) => isOnNow(it, now))).toEqual([false, true, true, false]);
    expect([at(9, 59), at(10)].map((now) => isOver(it, now))).toEqual([false, true]);
    expect(isOver(reminder("r", at(9)), at(9))).toBe(true);
    expect(isOnNow({ ...it, allDay: true }, at(9, 30))).toBe(false);
  });
});

describe("an agent's event proposal", () => {
  const me: Actor = { type: "person", id: "u-ana" };
  const names: Record<string, string> = { "u-ana": "Ana", "u-bruno": "Bruno", theo: "Theo" };
  const nameOf = (a: Actor) => names[a.id] ?? a.id;
  const proposal = (participants: Actor[]) => ({
    start: new Date(2026, 11, 17, 10, 10).toISOString(),
    end: new Date(2026, 11, 17, 10, 40).toISOString(),
    participants,
  });

  test("it invites only when it names someone besides who confirms: else the button only confirms", () => {
    const words = (participants: Actor[]) => [
      proposalConfirmText(t, proposal(participants), me.id),
      proposalConfirmedText(t, proposal(participants), me.id),
    ];
    expect(words([])).toEqual(["Confirmar", "Evento criado."]);
    // Who confirms makes the event: naming them invites nobody.
    expect(words([me])).toEqual(["Confirmar", "Evento criado."]);
    expect(words([me, { type: "person", id: "u-bruno" }])).toEqual([
      "Confirmar e convidar",
      "Evento criado e convites enviados.",
    ]);
    expect(words([{ type: "agent", id: "theo" }])[0]).toBe("Confirmar e convidar");
  });

  test("under its title, when it is and who goes, or its time alone when it names nobody", () => {
    expect(proposalDetail(t, "pt-BR", proposal([]), nameOf)).toBe("qui, 17 dez, 10:10–10:40");
    expect(proposalDetail(t, "pt-BR", proposal([me, { type: "person", id: "u-bruno" }]), nameOf)).toBe(
      "qui, 17 dez, 10:10–10:40 · Ana e Bruno",
    );
    expect(proposalDetail(t, "pt-BR", proposal([me]), nameOf, "Google Meet")).toBe(
      "qui, 17 dez, 10:10–10:40 · Ana · Google Meet",
    );
  });
});
