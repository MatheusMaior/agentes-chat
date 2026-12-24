import type { CalendarEvent, CalendarProposal, CalendarRange, SeriesScope } from "@agenteschat/client";
import {
  addDays,
  type CalItem,
  type DayRow,
  eventLink,
  isAllDayEntry,
  rowsOn,
  sameDay,
  startOfDay,
} from "@agenteschat/client/lib/calendar";
import { type CalKind, itemKind, proposalKind } from "@agenteschat/client/lib/calendar-kind";
import { MEETING_PLATFORMS } from "@agenteschat/client/lib/call-card";
import { dateFormat, formatTime, toYmd, upperFirst } from "@agenteschat/client/lib/format";
import { workDuration } from "@agenteschat/client/lib/long-work";
import { eventMeeting } from "@agenteschat/ui/meeting-link";
import type { TFunction } from "i18next";
import { type RecurrenceRule, ruleSentence } from "../routines/rule";

/**
 * Calendário on the phone: the month as the large title, its small grid with the icons of what each day holds, and
 * under it the schedule from the chosen day on, only the days that have something. Events, reminders, tasks due and the
 * times agents propose; routines have their own half (ADR 0053). Everything here is pure (no React Native), so
 * `bun test` runs it; the item model itself is the web's (`@agenteschat/client/lib/calendar`).
 */

/** A week of the grid: Sunday first, as the system's calendar in the languages the app speaks. */
const WEEK_DAYS = 7;
/** The month pager's months around this one: a year back, two ahead. */
export const MONTHS_BACK = 12;
export const MONTHS_AHEAD = 24;
/** The icons a day of the grid has room for. */
export const DAY_KINDS = 3;
/** Rows the schedule draws at first, and at each "Show more": its days aren't recycled. */
export const SCHEDULE_ROWS = 40;

/** The Sunday (local midnight) of the week `d` falls in. */
const weekStartOf = (d: Date) => addDays(startOfDay(d), -d.getDay());

/** The first day (local midnight) of the month `d` falls in. */
export const monthStartOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), 1);

/** The first day of the month `n` months after `month`'s. */
export const addMonths = (month: Date, n: number) => new Date(month.getFullYear(), month.getMonth() + n, 1);

/** The pager's months, oldest first: `MONTHS_BACK` before this month, this month, then `MONTHS_AHEAD`. */
export function pagerMonths(today: Date): Date[] {
  const here = monthStartOf(today);
  return Array.from({ length: MONTHS_BACK + 1 + MONTHS_AHEAD }, (_, i) => addMonths(here, i - MONTHS_BACK));
}

/**
 * A month's grid: its weeks, Sunday first, each seven cells; a cell outside the month is null (the grid leaves it
 * blank, as the system's calendar does). Four to six weeks, as the month needs.
 */
export function monthWeeks(month: Date): (Date | null)[][] {
  const first = monthStartOf(month);
  const next = addMonths(first, 1);
  const weeks: (Date | null)[][] = [];
  for (let start = weekStartOf(first); start < next; start = addDays(start, WEEK_DAYS))
    weeks.push(
      Array.from({ length: WEEK_DAYS }, (_, i) => addDays(start, i)).map((d) =>
        d.getMonth() === first.getMonth() ? d : null,
      ),
    );
  return weeks;
}

/**
 * What the screen reads: the shown month and the one after it, so the schedule goes on past the month's end. The same
 * whichever of the month's days is chosen.
 */
export const readRange = (month: Date): { from: string; to: string } => ({
  from: monthStartOf(month).toISOString(),
  to: addMonths(month, 2).toISOString(),
});

/** A `YYYY-MM-DD` back to its local midnight; null when it isn't one. */
export function dayOfYmd(ymd: unknown): Date | null {
  if (typeof ymd !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return null;
  const [y, m, d] = ymd.split("-").map(Number);
  const day = new Date(y ?? 2000, (m ?? 1) - 1, d ?? 1);
  return toYmd(day) === ymd ? day : null;
}

/** "sexta-feira": a day's name in the reader's language. */
export const weekdayName = (locale: string, d: Date) => dateFormat(locale, { weekday: "long" }).format(d);

/** "sex, 27 de nov": a day with its weekday and month, short (an event's Dia, the form's day chips). */
export const shortDate = (locale: string, d: Date) =>
  dateFormat(locale, { weekday: "short", day: "numeric", month: "short" }).format(d).replace(/\./g, "");

/** Leave out the time and zone, which have their own rows in the form. */
export const repeatWord = (t: TFunction, locale: string, rule: RecurrenceRule) =>
  rule.freq === "once"
    ? t("calendar.form.noRepeat")
    : ruleSentence(t, locale, { ...rule, times: [] }, new Date(), false);

/** The large title: the month ("Novembro"), with its year when it isn't this year's ("Janeiro de 2028"). */
export const monthTitle = (locale: string, month: Date, today: Date) =>
  upperFirst(
    dateFormat(
      locale,
      month.getFullYear() === today.getFullYear() ? { month: "long" } : { month: "long", year: "numeric" },
    ).format(month),
    locale,
  );

/** A reminder (a moment) is over once its time came; anything else once it ended. */
export const isOver = (item: CalItem, now: Date) => (item.kind === "reminder" ? item.start <= now : item.end <= now);

/** On now: started and not ended yet (a reminder is a moment, never on). */
export const isOn = (item: CalItem, now: Date) => item.kind !== "reminder" && item.start <= now && item.end > now;

/** What a row of a day is, by its icon. */
export const rowKind = (row: DayRow): CalKind =>
  row.kind === "proposal" ? proposalKind(row.proposal) : itemKind(row.entry.item);

/** The rows of a day a timed item starts on, not the ones it only runs into; an all-day one shows on each of its days. */
const startsOn = (row: DayRow, day: Date) =>
  row.kind === "proposal" || isAllDayEntry(row.entry) || sameDay(row.entry.at, day);

/** The kinds of what each day of a month holds, by `YYYY-MM-DD`, in the day's order: at most `DAY_KINDS` each. */
export function monthKinds(items: CalItem[], proposals: readonly CalendarProposal[], month: Date) {
  const out = new Map<string, CalKind[]>();
  const to = addMonths(month, 1);
  for (let d = monthStartOf(month); d < to; d = addDays(d, 1)) {
    const rows = rowsOn(items, proposals, d).filter((row) => startsOn(row, d));
    if (rows.length > 0) out.set(toYmd(d), rows.slice(0, DAY_KINDS).map(rowKind));
  }
  return out;
}

export interface ScheduleDay {
  day: Date;
  rows: DayRow[];
}

const isRowOver = (row: DayRow, now: Date) => row.kind === "entry" && isOver(row.entry.item, now);

/**
 * The schedule from `from` (its first day always there, even empty) to `to`: the days that have something. What is over
 * today is counted in `earlier` and left out unless `all`.
 */
export function schedule(
  items: CalItem[],
  proposals: readonly CalendarProposal[],
  from: Date,
  to: Date,
  now: Date,
  all = false,
): { days: ScheduleDay[]; earlier: number } {
  const days: ScheduleDay[] = [];
  let earlier = 0;
  for (let day = startOfDay(from); day < to; day = addDays(day, 1)) {
    const first = sameDay(day, from);
    let rows = rowsOn(items, proposals, day).filter((row) => first || startsOn(row, day));
    if (sameDay(day, now)) {
      earlier = rows.filter((row) => isRowOver(row, now)).length;
      if (!all) rows = rows.filter((row) => !isRowOver(row, now));
    }
    if (first || rows.length > 0) days.push({ day, rows });
  }
  return { days, earlier };
}

/** The days of a schedule that hold its first `max` rows, whole days only; `more`: some were left out. */
export function firstRows(days: readonly ScheduleDay[], max: number): { days: ScheduleDay[]; more: boolean } {
  const kept: ScheduleDay[] = [];
  let rows = 0;
  for (const d of days) {
    if (kept.length > 0 && rows + d.rows.length > max) return { days: kept, more: true };
    kept.push(d);
    rows += d.rows.length;
  }
  return { days: kept, more: false };
}

/** A day's heading: "Today" and "Wednesday 18", or its weekday and "20" ("Dec 4" past the month shown). */
export function dayHeading(t: TFunction, locale: string, day: Date, today: Date, month: Date): [string, string] {
  const date =
    day.getMonth() === month.getMonth()
      ? String(day.getDate())
      : dateFormat(locale, { day: "numeric", month: "short" }).format(day).replace(/\./g, "");
  const weekday = upperFirst(weekdayName(locale, day), locale);
  if (sameDay(day, today)) return [t("calendar.today"), `${weekday} ${date}`];
  if (sameDay(day, addDays(today, 1))) return [t("mobile.calendar.tomorrow"), `${weekday} ${date}`];
  return [weekday, date];
}

/** Where a call is held: a channel (a voice one is named without the "#", its speaker beside it) or who a DM is with. */
export interface CallPlace {
  name: string;
  dm: boolean;
  voice: boolean;
}

const join = (t: TFunction, what: string, more: string) => t("mobile.calendar.line", { what, more });

/** What something is, in words: where it is held when it says, else its kind. `place`: null when it can't be seen. */
export function whereText(t: TFunction, kind: CalKind, location?: string | null, place?: CallPlace | null): string {
  switch (kind) {
    case "call":
      if (!place) return t("mobile.calendar.call");
      if (place.voice) return place.name;
      return place.dm
        ? t("mobile.calendar.callWith", { name: place.name })
        : t("mobile.calendar.callIn", { place: `#${place.name}` });
    case "meet":
    case "teams":
      return MEETING_PLATFORMS[kind].name;
    case "reminder":
      return t("channel.reminder");
    case "task":
      return t("mobile.calendar.taskDue");
    default:
      return eventLink(location)?.label ?? (location?.trim() || t("mobile.calendar.event"));
  }
}

/** A row's second line: "Call in #launch, 45 min", or how many are in the call now; "Reminder", "Task due". */
export function rowLine(t: TFunction, row: DayRow, place: CallPlace | null, inCall = 0): string {
  const kind = rowKind(row);
  const it = row.kind === "entry" ? row.entry.item : row.proposal;
  const where = whereText(t, kind, it.location, place);
  if (kind === "reminder" || kind === "task") return where;
  if (row.kind === "entry" && row.entry.item.allDay) return join(t, where, t("mobile.calendar.allDay"));
  if (inCall > 0) return join(t, where, t("call.people", { count: inCall }));
  return join(t, where, workDuration(t, new Date(it.end).getTime() - new Date(it.start).getTime()));
}

/** An event's own time: "Today, 2:00 PM to 2:45 PM", its days when it takes all of them, both ends over midnight. */
export function eventWhen(t: TFunction, locale: string, e: CalendarEvent, today: Date): string {
  const word = (d: Date) =>
    sameDay(d, today)
      ? t("calendar.today")
      : sameDay(d, addDays(today, 1))
        ? t("mobile.calendar.tomorrow")
        : upperFirst(shortDate(locale, d), locale);
  // Several languages say days and times apart ("Dal … al", "Dalle … alle").
  const days = (from: string, to: string) => t("mobile.calendar.dayRange", { from, to });
  if (e.allDay) {
    const first = dayOfYmd(e.startDate) ?? new Date(e.start);
    const last = dayOfYmd(e.endDate) ?? addDays(new Date(e.end), -1);
    return join(
      t,
      toYmd(first) >= toYmd(last) ? word(first) : days(word(first), word(last)),
      t("mobile.calendar.allDay"),
    );
  }
  const [start, end] = [new Date(e.start), new Date(e.end)];
  const [from, to] = [formatTime(locale, e.start), formatTime(locale, e.end)];
  // Ending at midnight sharp is still that evening.
  if (sameDay(start, new Date(Math.max(end.getTime() - 1, start.getTime()))))
    return join(t, word(start), t("mobile.calendar.timeRange", { from, to }));
  return days(join(t, word(start), from), join(t, word(end), to));
}

/**
 * What Join opens: the channel's call (only on a server with calls, for who sees the channel), the outside meeting, or
 * nothing.
 */
export function joinOf(
  e: Pick<CalendarEvent, "call" | "channelId" | "location"> | Pick<CalItem, "call" | "channelId" | "location">,
  calls: boolean,
): { channelId: string } | { url: string } | null {
  if (e.call) return calls && e.channelId ? { channelId: e.channelId } : null;
  const meeting = eventMeeting(e.location);
  return meeting && { url: meeting.url };
}

/** Whether "Lodi joins" shows: an outside meeting this workspace may send it to, on now or for who may turn it on. */
export function offersLodi(o: {
  location: string | null | undefined;
  allDay: boolean;
  ways: readonly string[];
  on: boolean;
  maySend: boolean;
}): boolean {
  const meeting = eventMeeting(o.location);
  return Boolean(meeting && !o.allDay && o.ways.includes(meeting.platform) && (o.on || o.maySend));
}

/** Range events by the key their items use (an occurrence: its series and its start), as the web keeps them. */
export function eventsByKey(range: CalendarRange | undefined): Map<string, CalendarEvent> {
  const map = new Map<string, CalendarEvent>();
  for (const e of range?.events ?? [])
    map.set(e.occurrenceStart ? `${e.seriesId ?? e.id}@${e.occurrenceStart}` : e.id, e);
  return map;
}

/** A recurring event: a change or a delete asks which occurrences. */
export const isSeries = (e: CalendarEvent | undefined) => Boolean(e?.rule && e.rule.freq !== "once");

/** What a change of one occurrence of a series says, given which ones it reaches. */
export const seriesOf = (e: CalendarEvent, scope: SeriesScope) => ({
  scope,
  occurrenceStart: e.occurrenceStart ?? e.start,
});
