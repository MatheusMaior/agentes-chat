import { eventMeeting } from "@agenteschat/ui/meeting-link";
import { offsetMinutes } from "@agenteschat/ui/timezones";
import type { TFunction } from "i18next";
import type {
  Actor,
  CalendarEvent,
  CalendarProposal,
  CalendarRange,
  ExternalCalendar,
  RoutineTarget,
} from "../api/types";
import type { MeetingPlatform } from "../calls/types";
import { MEETING_PLATFORMS } from "./call-card";
import {
  clockHour,
  dateFormat,
  dateOnly,
  formatTime,
  joinNames,
  relativeDay,
  toYmd,
  upperFirst,
  uses12h,
} from "./format";
import { can } from "./permissions";
import { timezoneName } from "./routines";

export { uses12h };

/** "ter, 20 out": a day as the calendar writes it, in the reader's language. */
export const shortDay = (locale: string, d: Date) =>
  new Intl.DateTimeFormat(locale, { weekday: "short", day: "numeric", month: "short" })
    .format(d)
    .replace(/\./g, "")
    .replace(/ de /g, " ");

/** "ter, 20 out, 15:00–15:30": an event's or a proposal's day and times. */
export const slotText = (locale: string, start: string, end: string) =>
  `${shortDay(locale, new Date(start))}, ${formatTime(locale, start)}–${formatTime(locale, end)}`;

/** The hour as short as the language says it, with its half of the day apart: "2" and "PM", "14:30" and "". */
function clockParts(locale: string, d: Date) {
  const exact = uses12h(locale) && d.getMinutes() === 0;
  const parts = dateFormat(locale, {
    hour: clockHour(locale),
    ...(exact ? {} : { minute: "2-digit" }),
  }).formatToParts(d);
  const period = parts.find((p) => p.type === "dayPeriod")?.value ?? "";
  const first = parts[0]?.type === "dayPeriod";
  const time = parts
    .filter((p) => p.type !== "dayPeriod")
    .map((p) => p.value)
    .join("")
    .trim();
  return { time, period, first };
}

/** "2 PM", "2:30 PM", "14:00": a time in the calendar, where a round hour needs no minutes. */
export function clockText(locale: string, d: Date) {
  const { time, period, first } = clockParts(locale, d);
  return (first ? [period, time] : [time, period]).filter(Boolean).join(" ");
}

/** "2 to 2:45 PM", "11:30 AM to 12:30 PM", "14:00 to 14:45": the half of the day once when both ends share it. */
export function clockRange(t: TFunction, locale: string, start: Date, end: Date) {
  const [from, to] = [clockParts(locale, start), clockParts(locale, end)];
  const once = from.period && from.period === to.period;
  return t("calendar.timeRange", {
    from: once && !from.first ? from.time : clockText(locale, start),
    to: once && from.first ? to.time : clockText(locale, end),
  });
}

type ProposalParts = Pick<CalendarProposal, "start" | "end" | "participants">;

/**
 * "ter, 20 out, 15:00–15:30 · Ana e Bruno · Google Meet": when an agent's event proposal is, who goes and `place`, what
 * it is held in (`placeText`). Its time alone with neither.
 */
export function proposalDetail(
  t: TFunction,
  locale: string,
  p: ProposalParts,
  nameOf: (a: Actor) => string,
  place = "",
) {
  const when = slotText(locale, p.start, p.end);
  const who = p.participants.length > 0 && joinNames(p.participants.map(nameOf), t);
  return [who ? t("calendar.proposalDetail", { when, people: who }) : when, place].filter(Boolean).join(" · ");
}

/**
 * Whether confirming a proposal as `userId` invites anyone: someone it names other than the one who confirms, who makes
 * the event and is never invited to it (`createCalendarEvent`). Nobody, and confirming only puts it on their calendar.
 */
const invitesOthers = (p: Pick<ProposalParts, "participants">, userId: string | null | undefined) =>
  p.participants.some((a) => !(a.type === "person" && a.id === userId));

/** A proposal's main button for `userId`: "Confirmar e convidar" only when it invites someone, else "Confirmar". */
export const proposalConfirmText = (
  t: TFunction,
  p: Pick<ProposalParts, "participants">,
  userId: string | null | undefined,
) => (invitesOthers(p, userId) ? t("calendar.confirm") : t("calendar.confirmAlone"));

/** What `userId` confirming it did: "Evento criado e convites enviados." only when someone was invited. */
export const proposalConfirmedText = (
  t: TFunction,
  p: Pick<ProposalParts, "participants">,
  userId: string | null | undefined,
) => (invitesOthers(p, userId) ? t("calendar.confirmed") : t("calendar.confirmedAlone"));

export type RsvpStatus = CalendarEvent["rsvp"][number]["status"];

/** The viewer's answer to an event they're invited to; null when they aren't, or when it is their own. */
export const myRsvp = (event: Pick<CalendarEvent, "rsvp" | "createdBy"> | undefined, userId: string) =>
  event?.createdBy.type === "person" && event.createdBy.id === userId
    ? null
    : (event?.rsvp.find((r) => r.type === "person" && r.id === userId)?.status ?? null);

/** Mirrors the engine's `CALL_EARLY_MS`: who is in an event's call is told, and its agents come, from then on. */
const CALL_EARLY_MS = 5 * 60_000;

/** Whether an event has a way in now: until it is over, and for a call here not days before it. */
export const mayJoin = (e: { start: Date | string; end: Date | string; call?: boolean }, now: Date) =>
  new Date(e.end) > now && (!e.call || new Date(e.start).getTime() - CALL_EARLY_MS <= now.getTime());

/** Mirrors the calendar's requireEventEditor for both the editor and the drag handles. */
export const canEditEvent = (org: Parameters<typeof can>[0], creator: Actor | undefined, meId: string | null) =>
  (creator?.type === "person" && creator.id === meId) || can(org, "configure");

/** Keep long meeting tokens out of the event summary. A room name stays plain text. */
export function eventLink(location?: string | null) {
  if (!location || !/^https?:\/\//i.test(location)) return null;
  try {
    const url = new URL(location);
    return { href: location, label: location.length > 42 || url.username ? url.host : location };
  } catch {
    return null;
  }
}

/** The card uses the calendar's clock and the editor uses the event's. Label the former when they differ. */
export function eventZoneNote(
  event: Pick<CalendarEvent, "allDay" | "timezone" | "start" | "end">,
  viewZone: string,
  locale: string,
) {
  if (event.allDay || !event.timezone || event.timezone === viewZone) return "";
  const different = [event.start, event.end].some((iso) => {
    const at = new Date(iso);
    return offsetMinutes(viewZone, at) !== offsetMinutes(event.timezone, at);
  });
  return different ? ` · ${timezoneName(viewZone, locale)}` : "";
}

/** Pixels per hour in the week's grid. */
export const HOUR_PX = 64;
/** Snap for drag-to-create, move and resize. */
export const SNAP_MIN = 15;

export type CalendarView = "day" | "week" | "month" | "agenda";
/** Where an item comes from (its left color); `google`: the viewer's own Google Calendar, which only shows here. */
export type ItemSource = "person" | "agent" | "reminder" | "deadline" | "google";

export interface CalItem {
  key: string;
  kind: "event" | "reminder" | "deadline";
  source: ItemSource;
  title: string;
  start: Date;
  end: Date;
  allDay: boolean;
  recurring: boolean;
  /** The agent behind it (agent events, reminders): its avatar and color. */
  agentId?: string;
  /**
   * Whose it is: who made an event, the agent of a reminder, who has a task due. The calendar opens
   * the item with their face.
   */
  owner?: Actor;
  /** A task due that several have: all of them, `owner` being the first. */
  owners?: Actor[];
  eventId?: string;
  seriesId?: string | null;
  occurrenceStart?: string | null;
  /** A reminder: its id, who set it and whether this person may cancel it. */
  reminderId?: string;
  setBy?: string | null;
  canCancel?: boolean;
  issueId?: string;
  issueNumber?: number;
  people: Actor[];
  description?: string;
  location?: string | null;
  /** Held as a call in `channelId`; null too for a channel the viewer may not see. */
  call?: boolean;
  channelId?: string | null;
  /** Who was in that call as the calendar was read. */
  inCall?: Actor[];
  /** A reminder: the conversation it is posted in. */
  target?: RoutineTarget;
  /** An event of Google Calendar: its page there. */
  url?: string | null;
  /** An event of Google Calendar held in a Google Meet (its `location`): the place it has as well. */
  room?: string | null;
}

export const GOOGLE_CALENDAR = { name: "Google Calendar", mark: "/brands/googlecalendar.svg" } as const;

/**
 * What an item is, as its icon says it: a call here, a meeting elsewhere, an event with neither, a moment, a task, or
 * something of the viewer's own Google Calendar.
 */
export type ItemMark = "call" | MeetingPlatform | "event" | "reminder" | "task" | "google";

/** What an event is held in. */
export const placeMark = (it: Pick<CalItem, "call" | "location">): "call" | MeetingPlatform | "event" =>
  it.call ? "call" : (eventMeeting(it.location)?.platform ?? "event");

export function itemMark(it: Pick<CalItem, "kind" | "call" | "location"> & { source?: ItemSource }): ItemMark {
  if (it.kind === "reminder") return "reminder";
  if (it.kind === "deadline") return "task";
  return it.source === "google" ? "google" : placeMark(it);
}

/** The channel an event's call is in, as the viewer knows it (`dm`: named by who is on the other side). */
export interface CallPlace {
  name: string;
  dm?: boolean;
  voice?: boolean;
}

/**
 * Where it is held, in words: "Call in #launch", a voice channel by its name, "Google Meet", else the place as typed.
 * "" for nowhere. A call whose channel the viewer may not see (`channel` null) says only that it is one.
 */
export function placeText(
  t: TFunction,
  at: { call?: boolean; location?: string | null; meeting?: MeetingPlatform | null },
  channel?: CallPlace | null,
) {
  if (at.call) {
    if (!channel) return t("calendar.mark.call");
    if (channel.dm) return t("call.withName", { name: channel.name });
    return channel.voice ? channel.name : t("calendar.callIn", { channel: channel.name });
  }
  const platform = at.meeting ?? eventMeeting(at.location)?.platform;
  if (platform) return MEETING_PLATFORMS[platform].name;
  return eventLink(at.location)?.label ?? at.location ?? "";
}

/** On now: an event with a time that has started and not ended. */
export const isOnNow = (it: Pick<CalItem, "kind" | "allDay" | "start" | "end">, now: Date) =>
  it.kind === "event" && !it.allDay && it.start <= now && it.end > now;

/** A moment (a reminder) is over once its time came; anything else once it ended. */
export const isOver = (it: Pick<CalItem, "kind" | "start" | "end">, now: Date) =>
  it.kind === "reminder" ? it.start <= now : it.end <= now;

// ── Dates (local days) ──────────────────────────────────────────────────────

export const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
export const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
export const addMinutes = (d: Date, n: number) => new Date(d.getTime() + n * 60_000);
/** The same wall-clock time `n` days later (addDays drops the time). */
export const shiftDays = (d: Date, n: number) =>
  new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, d.getHours(), d.getMinutes(), d.getSeconds());
/** The first day of `d`'s week, weeks starting on `weekStart` (0 Sunday, 1 Monday). */
export const startOfWeek = (d: Date, weekStart: 0 | 1 = 1) =>
  addDays(startOfDay(d), -((d.getDay() + 7 - weekStart) % 7));
export const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
export const minutesOfDay = (d: Date) => d.getHours() * 60 + d.getMinutes();

/** The range to fetch for a view: [from, to). */
export function viewRange(view: CalendarView, focus: Date, weekStart: 0 | 1 = 1): { from: Date; to: Date } {
  const day = startOfDay(focus);
  if (view === "day") return { from: day, to: addDays(day, 1) };
  if (view === "agenda") return { from: day, to: addDays(day, 30) };
  const from = startOfWeek(view === "week" ? day : new Date(day.getFullYear(), day.getMonth(), 1), weekStart);
  return { from, to: addDays(from, view === "week" ? 7 : 42) };
}

// ── Items ───────────────────────────────────────────────────────────────────

/** One forecast per routine for a single day's range. Show its next slot or, after the last one, its last slot.
 * The server caps slots per routine per range, so a week or month's data can miss later days entirely. */
export function dayRoutines(slots: CalendarRange["routines"], now: Date) {
  const instant = now.toISOString();
  const byId = new Map<string, (typeof slots)[number]>();
  for (const slot of slots) {
    const { target, routineId } = slot;
    if (target.type === "widget" || (target.type === "conversation" && target.reminder)) continue;
    const previous = byId.get(routineId);
    if (!previous || (previous.at < instant ? slot.at > previous.at : slot.at >= instant && slot.at < previous.at)) {
      byId.set(routineId, slot);
    }
  }
  return [...byId.values()].sort((a, b) => a.at.localeCompare(b.at));
}

/** Keep the next three in sight. Towards the end of the day, fill the remaining places with the most recent. */
export function routinePreview(slots: CalendarRange["routines"], now: Date) {
  const sorted = dayRoutines(slots, now);
  const instant = now.toISOString();
  const next = sorted.findIndex((slot) => slot.at >= instant);
  const start = Math.max(0, Math.min(next < 0 ? sorted.length : next, sorted.length - 3));
  return { total: sorted.length, preview: sorted.slice(start, start + 3) };
}

/** The date filter uses the very same forecast as the preview, in time order. Keep the full rows' permissions. */
export function scheduledRoutines<T extends { id: string }>(list: T[], slots: CalendarRange["routines"], now: Date) {
  const byId = new Map(list.map((routine) => [routine.id, routine]));
  return dayRoutines(slots, now).flatMap(({ routineId, at }) => {
    const routine = byId.get(routineId);
    return routine ? [{ routine, at }] : [];
  });
}

/** When an event stands on the calendar. All-day: the days themselves (`endDate` inclusive), never shifted by a zone. */
function eventSpan(e: Pick<CalendarEvent, "allDay" | "startDate" | "endDate" | "start" | "end">) {
  const start = e.allDay && e.startDate ? startOfDay(dateOnly(e.startDate)) : new Date(e.start);
  let end = new Date(e.end);
  if (e.allDay) end = e.endDate ? addDays(dateOnly(e.endDate), 1) : startOfDay(end);
  return { start, end: end > start ? end : addMinutes(start, 30) };
}

/**
 * Only events, reminders and due dates occupy the calendar, with the viewer's own Google Calendar among them. Routine
 * forecasts stay separate (ADR 0053).
 */
export function toItems(range: CalendarRange | undefined, external?: ExternalCalendar): CalItem[] {
  if (!range) return [];
  return [
    ...(external?.events ?? []).map(
      (e): CalItem => ({
        key: `google-${e.id}`,
        kind: "event",
        source: "google",
        title: e.title || GOOGLE_CALENDAR.name,
        ...eventSpan(e),
        allDay: e.allDay,
        recurring: false,
        people: [],
        location: e.meetUrl ?? e.location,
        room: e.meetUrl && e.location,
        url: e.url,
      }),
    ),
    ...range.events.map((e): CalItem => {
      const agentAuthor = e.createdBy.type === "agent";
      return {
        key: e.occurrenceStart ? `${e.seriesId ?? e.id}@${e.occurrenceStart}` : e.id,
        kind: "event",
        source: agentAuthor ? "agent" : "person",
        title: e.title,
        ...eventSpan(e),
        allDay: e.allDay,
        // Single events also carry their own id in seriesId. A detached occurrence has a different one.
        recurring:
          Boolean(e.rule && e.rule.freq !== "once") ||
          e.recurrence !== "none" ||
          Boolean(e.seriesId && e.seriesId !== e.id),
        agentId: agentAuthor ? e.createdBy.id : undefined,
        owner: e.createdBy,
        eventId: e.id,
        seriesId: e.seriesId ?? null,
        occurrenceStart: e.occurrenceStart ?? null,
        people: e.participants,
        description: e.description,
        location: e.location ?? null,
        call: Boolean(e.call),
        channelId: e.channelId,
        inCall: e.inCall,
      };
    }),
    ...(range.reminders ?? []).map(
      (r): CalItem => ({
        key: `reminder-${r.id}`,
        kind: "reminder",
        source: "reminder",
        title: r.message,
        // A moment, not a meeting: a minute long, so one at 23:50 stays on its day; `layoutDay` draws it tall enough to read.
        start: new Date(r.at),
        end: addMinutes(new Date(r.at), 1),
        allDay: false,
        recurring: false,
        agentId: r.agentId,
        owner: { type: "agent", id: r.agentId },
        reminderId: r.id,
        setBy: r.createdBy,
        canCancel: r.canCancel,
        people: [],
        target: { type: "conversation", channelId: r.channelId, threadId: r.threadId, reminder: true },
      }),
    ),
    ...range.deadlines.map((d): CalItem => {
      const [y, m, day] = d.date.split("-").map(Number);
      const start = new Date(y ?? 2000, (m ?? 1) - 1, day ?? 1);
      return {
        key: `deadline-${d.issueId}`,
        kind: "deadline",
        source: "deadline",
        title: d.title,
        start,
        end: addDays(start, 1),
        allDay: true,
        recurring: false,
        issueId: d.issueId,
        issueNumber: d.number,
        owner: d.assignees?.[0],
        owners: d.assignees?.length ? d.assignees : undefined,
        people: [],
      };
    }),
  ];
}

/** All-day, or crossing midnight: drawn as a bar above the hour grid. */
export const isBarItem = (it: CalItem) =>
  it.allDay || it.end.getTime() - startOfDay(it.start).getTime() > 86_400_000 + 60_000;

/** Whether an item touches a day. */
export const onDay = (it: CalItem, d: Date) => it.start < addDays(startOfDay(d), 1) && it.end > startOfDay(d);

/** "Today", "Tomorrow", else "Thu, Nov 19". */
function dayText(locale: string, d: Date, now: Date) {
  const near = ([0, 1] as const).find((n) => sameDay(d, addDays(now, n)));
  return upperFirst(near === undefined ? shortDay(locale, d) : relativeDay(locale, near), locale);
}

/** "Today, 2 to 2:45 PM": when an item is. All day it is its day, or its first to its last; a moment has one time. */
export function itemWhen(
  t: TFunction,
  locale: string,
  it: Pick<CalItem, "kind" | "start" | "end" | "allDay">,
  now: Date,
) {
  const day = (d: Date) => dayText(locale, d, now);
  const at = (d: Date) => `${day(d)}, ${clockText(locale, d)}`;
  if (it.kind === "reminder") return at(it.start);
  const last = it.allDay ? addDays(it.end, -1) : it.end;
  if (sameDay(it.start, last))
    return it.allDay ? day(it.start) : `${day(it.start)}, ${clockRange(t, locale, it.start, it.end)}`;
  const write = it.allDay ? day : at;
  return `${write(it.start)} – ${write(last)}`;
}

/** When a new event on `day` starts: at the next whole hour today, at 9 on another day. */
export function newEventStart(day: Date, now: Date) {
  const hour = sameDay(day, now) ? Math.min(23, now.getHours() + 1) : 9;
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour);
}

// ── Layout ──────────────────────────────────────────────────────────────────

export interface Placed {
  item: CalItem;
  /** Minutes from midnight (clipped to the day). */
  top: number;
  /** How long it is in minutes. */
  height: number;
  /** Where it stands across the column: 0 to 1. */
  left: number;
  width: number;
  /** It lies over one that is still on. */
  over: boolean;
  /** It stands for these too, which its hour has no room to name. */
  more?: CalItem[];
}

/** An item's line needs about 20 minutes of the grid, however short it is. */
const LINE_MIN = 20;
/** How far one that lies over another is stepped in, and how deep that goes. */
const STEP = 0.2;
const STEPS = 2;
/** How far apart two that start near each other may be and still share the width. */
const NEAR_MIN = 30;
/** Names side by side in one day of the week: past these the hour folds into "3 more". */
const ABREAST = 2;

/**
 * Timed items of one day. Those that start within half an hour of each other share the width; one that starts later
 * lies over what is still on, stepped in, so both names stay readable.
 */
export function layoutDay(items: CalItem[], day: Date): Placed[] {
  const dayStart = startOfDay(day).getTime();
  const dayEnd = addDays(startOfDay(day), 1).getTime();
  const timed = items
    .filter((it) => !isBarItem(it) && onDay(it, day))
    .map((item) => {
      const s = Math.max(item.start.getTime(), dayStart);
      const e = Math.min(item.end.getTime(), dayEnd);
      return { item, s, e, reach: Math.max(e, s + LINE_MIN * 60_000) };
    })
    .sort((a, b) => a.s - b.s || b.e - a.e);
  interface Group {
    s: number;
    reach: number;
    level: number;
    cols: (typeof timed)[];
  }
  const groups: Group[] = [];
  for (const it of timed) {
    let group = groups.at(-1);
    if (!group || it.s >= group.reach || it.s - group.s >= NEAR_MIN * 60_000) {
      const under = groups.filter((g) => g.reach > it.s);
      const level = under.length > 0 ? Math.min(STEPS, Math.max(...under.map((g) => g.level)) + 1) : 0;
      group = { s: it.s, reach: 0, level, cols: [] };
      groups.push(group);
    }
    const free = group.cols.find((col) => (col.at(-1)?.reach ?? 0) <= it.s);
    if (free) free.push(it);
    else group.cols.push([it]);
    group.reach = Math.max(group.reach, it.reach);
  }
  return groups.flatMap(({ s: from, level, cols }) => {
    const abreast = Math.min(cols.length, ABREAST);
    const left = level * STEP;
    const width = (1 - left) / abreast;
    const place = ({ item, s, e }: (typeof timed)[number], col: number): Placed => ({
      item,
      top: (s - dayStart) / 60_000,
      height: (e - s) / 60_000,
      left: left + col * width,
      width,
      over: level > 0,
    });
    if (cols.length <= ABREAST) return cols.flatMap((col, i) => col.map((it) => place(it, i)));
    const rest = cols.slice(ABREAST - 1).flat();
    return [
      ...cols.slice(0, ABREAST - 1).flatMap((col, i) => col.map((it) => place(it, i))),
      // Only as tall as its group's start, so the next group's own never lies over it.
      ...rest.slice(0, 1).map((it) => ({
        ...place({ ...it, s: from, e: from + NEAR_MIN * 60_000 }, ABREAST - 1),
        more: rest.map((r) => r.item),
      })),
    ];
  });
}

/** A row of a day in the month and the schedule. */
export interface DayEntry {
  key: string;
  item: CalItem;
  at: Date;
}

/** One day's items as one list of rows: all day first, then by time. */
export function dayEntries(items: CalItem[], day: Date): DayEntry[] {
  return items
    .filter((it) => onDay(it, day))
    .map((item): DayEntry => ({ key: item.key, item, at: item.start }))
    .sort((a, b) => Number(b.item.allDay) - Number(a.item.allDay) || a.at.getTime() - b.at.getTime());
}

/** An all-day row of a day (a task due, an all-day event): first in its day, with no time of its own. */
export const isAllDayEntry = (e: DayEntry) => e.item.allDay;

/** The agents' proposals still waiting for an answer that fall on `day`, by their start. */
export const proposalsOn = (proposals: readonly CalendarProposal[], day: Date) =>
  proposals
    .filter((p) => p.status === "pending" && sameDay(new Date(p.start), day))
    .sort((a, b) => a.start.localeCompare(b.start));

/** One row of a day in the order it shows: an item, or an agent's proposed time placed at its start. */
export type DayRow = { kind: "entry"; entry: DayEntry } | { kind: "proposal"; proposal: CalendarProposal };

/** A day's rows with its proposals among them, by time (all day first). */
export function dayRows(entries: readonly DayEntry[], proposals: readonly CalendarProposal[]): DayRow[] {
  const rows: (DayRow & { at: number; allDay: boolean })[] = [
    ...entries.map((entry) => ({
      kind: "entry" as const,
      entry,
      at: entry.at.getTime(),
      allDay: isAllDayEntry(entry),
    })),
    ...proposals.map((proposal) => ({
      kind: "proposal" as const,
      proposal,
      at: new Date(proposal.start).getTime(),
      allDay: false,
    })),
  ];
  return rows
    .sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.at - b.at)
    .map(({ at: _at, allDay: _allDay, ...row }) => row as DayRow);
}

/** The rows of one day of a range. */
export const rowsOn = (items: CalItem[], proposals: readonly CalendarProposal[], day: Date) =>
  dayRows(dayEntries(items, day), proposalsOn(proposals, day));

/**
 * The days of a range that have something (an item that falls on them, all its days for one that spans several, or a
 * proposal waiting), by `YYYY-MM-DD`: one quiet dot each on the grid and the strip.
 */
export function busyDays(
  items: readonly CalItem[],
  proposals: readonly CalendarProposal[],
  from: Date,
  to: Date,
): Set<string> {
  const out = new Set<string>();
  for (let d = startOfDay(from); d < to; d = addDays(d, 1)) if (items.some((it) => onDay(it, d))) out.add(toYmd(d));
  for (const p of proposals) if (p.status === "pending") out.add(toYmd(new Date(p.start)));
  return out;
}

export interface Bar {
  item: CalItem;
  /** First visible day index and how many days it covers. */
  from: number;
  span: number;
  lane: number;
}

/** All-day and multi-day items as bars over the visible days, stacked in lanes. */
export function layoutBars(items: CalItem[], days: Date[]): Bar[] {
  const bars: Bar[] = [];
  const lanes: number[][] = [];
  const sorted = items.filter(isBarItem).sort((a, b) => a.start.getTime() - b.start.getTime());
  for (const item of sorted) {
    const idx = days.map((d, i) => (onDay(item, d) ? i : -1)).filter((i) => i >= 0);
    if (idx.length === 0) continue;
    const from = idx[0] as number;
    const span = (idx[idx.length - 1] as number) - from + 1;
    let lane = lanes.findIndex((used) => used.every((u) => u < from || u >= from + span));
    if (lane < 0) {
      lane = lanes.length;
      lanes.push([]);
    }
    for (let i = from; i < from + span; i++) lanes[lane]?.push(i);
    bars.push({ item, from, span, lane });
  }
  return bars;
}

/** A y offset in the grid (px) → minutes from midnight, snapped. */
export function yToMinutes(y: number, hourPx = HOUR_PX, snap = SNAP_MIN) {
  const min = (Math.max(0, y) / hourPx) * 60;
  return Math.min(24 * 60, Math.round(min / snap) * snap);
}

/**
 * A drag in a day column (from y0 to y1, px) → the new event's time range.
 * A click without a drag gives 30 minutes from where it was clicked.
 */
export function dragRange(day: Date, y0: number, y1: number, hourPx = HOUR_PX) {
  const a = yToMinutes(Math.min(y0, y1), hourPx);
  const b = yToMinutes(Math.max(y0, y1), hourPx);
  const startMin = Math.min(a, 24 * 60 - SNAP_MIN * 2);
  const endMin = b - a < SNAP_MIN ? startMin + 30 : b;
  const base = startOfDay(day);
  return { start: addMinutes(base, startMin), end: addMinutes(base, Math.min(endMin, 24 * 60)) };
}

/** Where the week opens: around 07:00, or a little before the first timed item. */
export function initialScrollMinutes(items: CalItem[], days: Date[]) {
  const firsts = days.flatMap((d) => layoutDay(items, d).map((p) => p.top - 30));
  return Math.max(0, Math.min(7 * 60, ...firsts));
}

/** An hour's label: "1 AM" … "12 PM" in 12-hour locales, "01:00" … "23:00" otherwise. */
export function hourLabel(locale: string, h: number) {
  if (uses12h(locale)) return new Intl.DateTimeFormat(locale, { hour: "numeric" }).format(new Date(2000, 0, 1, h));
  return `${String(h).padStart(2, "0")}:00`;
}
