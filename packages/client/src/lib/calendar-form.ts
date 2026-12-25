import { BUSINESS_DAYS, type RecurrenceRule, ruleFor, weekdayOfYmd, zonedInstant } from "@agenteschat/ui/recurrence";
import type { Actor, CalendarEvent, CalendarEventPatch } from "../api/types";
import { toYmd } from "./format";
import { fromApiRule, onceRule, toApiRule } from "./recurrence";

export interface EventDraft {
  /** The wall clock displayed in the calendar. */
  start: Date;
  end: Date;
  allDay?: boolean;
}

export interface EventFields {
  title: string;
  location: string;
  description: string;
  allDay: boolean;
  startDay: string;
  endDay: string;
  startTime: string;
  endTime: string;
  rule: RecurrenceRule;
  /** Guests only. The organizer is fixed. */
  people: Actor[];
  /** The channel it is held in as a call; null when it isn't one, or for a channel the viewer may not see. */
  callIn: string | null;
}

export interface EventSave {
  input: CalendarEventPatch & { title: string; start: string; end: string; participants: Actor[] };
  patch: CalendarEventPatch;
  /** Only a change of repeat pattern requires editing more than one occurrence. */
  changesRule: boolean;
}

const hm = (d: Date) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
const dayAfter = (day: string) => new Date(Date.parse(day) + 86_400_000).toISOString().slice(0, 10);

function wallTimes(source: CalendarEvent | EventDraft, timezone: string) {
  if (!("id" in source)) {
    return {
      startDay: toYmd(source.start),
      endDay: toYmd(source.end),
      startTime: hm(source.start),
      endTime: hm(source.end),
    };
  }
  const start = onceRule(source.start, timezone);
  // All-day ends are inclusive in the form, exclusive on the wire.
  const end = onceRule(source.allDay ? new Date(Date.parse(source.end) - 1).toISOString() : source.end, timezone);
  return {
    startDay: (source.allDay && source.startDate) || start.start,
    endDay: (source.allDay && source.endDate) || end.start,
    startTime: (!source.allDay && start.times[0]) || "09:00",
    endTime: (!source.allDay && end.times[0]) || "09:30",
  };
}

export function eventFields(source: CalendarEvent | EventDraft, viewZone: string): EventFields {
  const event = "id" in source ? source : null;
  const timezone = event?.timezone || viewZone;
  const times = wallTimes(source, timezone);
  return {
    title: event?.title ?? "",
    location: event?.location ?? "",
    description: event?.description ?? "",
    allDay: source.allDay ?? false,
    ...times,
    rule: event?.rule
      ? fromApiRule(event.rule, times.startDay)
      : { freq: "once", interval: 1, start: times.startDay, times: [times.startTime], timezone },
    people: event?.participants.filter((p) => p.type !== event.createdBy.type || p.id !== event.createdBy.id) ?? [],
    callIn: event?.call ? event.channelId : null,
  };
}

/** The calendar supplies the start, time and zone. A preset's weekday/day of month follows a new date. */
export function eventRule(fields: EventFields): RecurrenceRule {
  const { rule, startDay, allDay, startTime } = fields;
  return {
    ...rule,
    start: startDay,
    times: [allDay ? "00:00" : startTime],
    ...(rule.freq === "weekly" && !rule.byWeekday?.length ? { byWeekday: [weekdayOfYmd(startDay)] } : {}),
  };
}

export const eventPresets = ["once", "daily", "business", "weekly", "monthly", "yearly"] as const;
export type EventPreset = (typeof eventPresets)[number];

export function repeatEvent(rule: RecurrenceRule, preset: EventPreset): RecurrenceRule {
  const base = { ...rule, count: null, until: null };
  return preset === "business" ? { ...ruleFor("daily", base), byWeekday: BUSINESS_DAYS } : ruleFor(preset, base);
}

/** Advanced rules stay intact until explicitly replaced. */
export function eventPreset(rule: RecurrenceRule): EventPreset | "custom" {
  if (rule.freq === "once") return "once";
  if (rule.interval !== 1 || rule.count || rule.until || rule.bySetPos) return "custom";
  switch (rule.freq) {
    case "daily":
      if (!rule.byWeekday?.length) return "daily";
      return rule.byWeekday.length === 5 && BUSINESS_DAYS.every((d) => rule.byWeekday?.includes(d))
        ? "business"
        : "custom";
    case "weekly":
      return !rule.byWeekday?.length || (rule.byWeekday.length === 1 && rule.byWeekday[0] === weekdayOfYmd(rule.start))
        ? "weekly"
        : "custom";
    case "monthly":
      return !rule.byMonthDay?.length ||
        (rule.byMonthDay.length === 1 && rule.byMonthDay[0] === Number(rule.start.slice(-2)))
        ? "monthly"
        : "custom";
    case "yearly":
      return rule.byMonth?.length ? "custom" : "yearly";
    default:
      return "custom";
  }
}

/** Add wall-clock minutes, independent of the device's time zone. Let the end roll over midnight. */
export function moveEventStart(
  fields: EventFields,
  change: Partial<Pick<EventFields, "startDay" | "startTime">>,
): EventFields {
  const { startDay, startTime, endDay, endTime } = fields;
  const next = { ...fields, ...change };
  const wallMs = (d: string, t: string) => Date.parse(`${d}T${t}:00Z`);
  const duration = wallMs(endDay, endTime) - wallMs(startDay, startTime);
  const end = new Date(
    wallMs(next.startDay, next.startTime) + (duration > 0 || fields.allDay ? duration : 30 * 60_000),
  );
  next.endDay = end.toISOString().slice(0, 10);
  next.endTime = end.toISOString().slice(11, 16);
  const preset = eventPreset(eventRule(fields));
  if (change.startDay && (preset === "weekly" || preset === "monthly"))
    next.rule = repeatEvent(eventRule(next), preset);
  return next;
}

export function eventRange({ rule, startDay, endDay, startTime, endTime, allDay }: EventFields) {
  const start = zonedInstant(startDay, allDay ? "00:00" : startTime, rule.timezone);
  const end = zonedInstant(allDay ? dayAfter(endDay) : endDay, allDay ? "00:00" : endTime, rule.timezone);
  return { start, end, duration: end.getTime() - start.getTime() };
}

const keys = (list: Actor[]) =>
  list
    .map((p) => `${p.type}:${p.id}`)
    .sort()
    .join(",");

/** One patch format on both clients. Opening a later occurrence must not rewrite the series' first day. */
export function saveEvent(fields: EventFields, event: CalendarEvent | null, meId: string | null): EventSave {
  const { allDay, startDay, endDay, people } = fields;
  const rule = eventRule(fields);
  const { start, end } = eventRange(fields);
  const organizer = event?.createdBy ?? (meId ? { type: "person" as const, id: meId } : null);
  const participants = organizer ? [organizer, ...people] : people;
  const input = {
    title: fields.title.trim(),
    start: start.toISOString(),
    end: end.toISOString(),
    allDay,
    timezone: rule.timezone,
    participants,
    rule: rule.freq === "once" ? null : toApiRule(rule),
    ...(allDay ? { startDate: startDay, endDate: endDay } : {}),
    location: fields.location.trim() || null,
    description: fields.description.trim(),
    ...(fields.callIn ? { channelId: fields.callIn, call: true } : {}),
  };
  const patch: CalendarEventPatch = {};
  let changesRule = false;
  if (event) {
    const previous = eventFields(event, rule.timezone);
    if (input.title !== event.title) patch.title = input.title;
    if (allDay !== event.allDay) patch.allDay = allDay;
    if (input.timezone !== event.timezone) patch.timezone = input.timezone;
    // Compare what the form shows. An unrelated edit must keep seconds and an ambiguous DST hour intact.
    const changedClock = patch.timezone !== undefined || patch.allDay !== undefined;
    if (changedClock || startDay !== previous.startDay || (!allDay && fields.startTime !== previous.startTime))
      patch.start = input.start;
    if (changedClock || endDay !== previous.endDay || (!allDay && fields.endTime !== previous.endTime))
      patch.end = input.end;
    if (allDay && (startDay !== event.startDate || endDay !== event.endDate || patch.timezone)) {
      patch.startDate = startDay;
      patch.endDate = endDay;
    }
    if (input.location !== (event.location ?? null)) patch.location = input.location;
    if (input.description !== (event.description ?? "")) patch.description = input.description;
    const before =
      previous.rule.freq !== "once"
        ? toApiRule(eventRule({ ...fields, rule: { ...previous.rule, timezone: rule.timezone } }))
        : null;
    if (JSON.stringify(input.rule) !== JSON.stringify(before)) {
      patch.rule = input.rule;
      // Moving a weekly or monthly meeting also moves its preset. The user can still move just this one.
      const preset = eventPreset(rule);
      changesRule = preset === "custom" || preset !== eventPreset(eventRule(previous));
    }
    if (keys(participants) !== keys(event.participants)) patch.participants = participants;
    if (fields.callIn !== previous.callIn) {
      patch.channelId = fields.callIn;
      patch.call = Boolean(fields.callIn);
    }
  }
  return { input, patch, changesRule };
}
