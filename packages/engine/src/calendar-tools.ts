import { type Database, eq, inArray, schema } from "@agenteschat/db";
import { LOCATION_MAX } from "@agenteschat/ui/meeting-link";
import { runPerson } from "./authority";
import {
  actorHandles,
  agentEvents,
  type CalendarDeps,
  type CalendarEventView,
  type EventRule,
  findFreeTime,
  personEvents,
  proposeCalendarEvent,
  resolveParticipants,
} from "./calendar";
import { channelNamed } from "./lodi-actions/shared";
import { rightHandReader } from "./right-hand";
import { agentSearchChannels } from "./search";
import type { ToolContext, ToolDefinition, ToolOutput, ToolSource } from "./tools/types";

const str = (v: unknown) => (typeof v === "string" ? v : "");
const failed = (error: unknown): ToolOutput => ({
  content: `Failed: ${error instanceof Error ? error.message : String(error)}`,
  isError: true,
});
const handles = (v: unknown) => (Array.isArray(v) ? v.map(String) : []);

/** The org's time zone, read as the org itself (no person involved). */
async function orgTimezone(deps: CalendarDeps, orgId: string) {
  const settings = schema.organizationSettings;
  const [row] = await deps.db.select({ tz: settings.timezone }).from(settings).where(eq(settings.orgId, orgId));
  return row?.tz ?? "UTC";
}

/** Its line for an agent: `where` and who only of one it may tell all about. */
async function eventLines(
  db: Database,
  orgId: string,
  events: CalendarEventView[],
  open: (e: CalendarEventView) => boolean,
) {
  const ids = [...new Set(events.flatMap((e) => (e.call && e.channelId ? [e.channelId] : [])))];
  const [names, rooms] = await Promise.all([
    actorHandles(
      db,
      orgId,
      events.flatMap((e) => e.participants),
    ),
    ids.length
      ? db
          .select({ id: schema.channels.id, name: schema.channels.name, kind: schema.channels.kind })
          .from(schema.channels)
          .where(inArray(schema.channels.id, ids))
      : [],
  ]);
  const said = (list: CalendarEventView["participants"]) =>
    list.map((a) => names.get(`${a.type}:${a.id}`) ?? a.type).join(" ");
  return events.map((e) => {
    const room = rooms.find((r) => r.id === e.channelId);
    const where = [
      e.location ? `at ${e.location}` : "",
      e.call ? `call${room ? (room.kind === "dm" ? " in a direct conversation" : ` in #${room.name}`) : ""}` : "",
      e.inCall.length ? `in it now: ${said(e.inCall)}` : "",
      `with ${said(e.participants)}`,
    ];
    const details = open(e) ? where.filter(Boolean).join("; ") : `${e.participants.length} participants`;
    return `${e.start} → ${e.end} ${e.title} (${details}) id=${e.id}`;
  });
}

/** The channel a call named by an agent is held in, as `person` sees it; what is wrong with the name otherwise. */
export async function callChannelNamed(
  ctx: Pick<ToolContext, "db" | "orgId" | "channelId">,
  person: string,
  name: string,
) {
  if (name.toLowerCase() === "here") return { id: ctx.channelId };
  return channelNamed(ctx, person, name);
}

/**
 * Calendar tools through the Tool Gateway: `list_events` and
 * `find_free_time` (`calendar:read`), `propose_event` (`calendar:write`).
 * Agents never create events for people: a proposal is a card the person
 * who asked confirms.
 */
export function createCalendarToolSource(deps: CalendarDeps): ToolSource {
  const tools: ToolDefinition[] = [
    {
      name: "list_events",
      description:
        "List calendar events you attend or that belong to channels you're in, for the next days: when, where (a place, a meeting's link, a call in a channel and who is in it now) and with whom.",
      scope: "calendar:read",
      inputSchema: {
        type: "object",
        properties: { days: { type: "integer", minimum: 1, maximum: 60 } },
        additionalProperties: false,
      },
      async execute(input, ctx) {
        try {
          const days = typeof input.days === "number" ? input.days : 7;
          const from = new Date();
          const to = new Date(from.getTime() + days * 86_400_000);
          const view = { db: ctx.db, calls: deps.calls };
          const reader = await rightHandReader(ctx);
          const person = reader ?? (await runPerson(ctx.db, ctx.orgId, ctx.runId));
          const events = reader
            ? await personEvents(view, reader, ctx.orgId, from, to)
            : await agentEvents(
                view,
                ctx.orgId,
                ctx.agentId,
                await agentSearchChannels(ctx.db, ctx.orgId, ctx.agentId, ctx.channelId, ctx.runId),
                person,
                from,
                to,
              );
          if (events.length === 0) return { content: "No events." };
          events.sort((a, b) => a.start.localeCompare(b.start));
          // Nobody is behind the run: of an event no channel here shows, no link and no names.
          const open = (e: CalendarEventView) => person !== null || e.channelId !== null;
          return { content: (await eventLines(ctx.db, ctx.orgId, events, open)).join("\n") };
        } catch (error) {
          return failed(error);
        }
      },
    },
    {
      name: "find_free_time",
      description:
        "Find free slots (weekdays, 9:00 to 18:00 in the workspace time zone) when all the given people and agents are free.",
      scope: "calendar:read",
      inputSchema: {
        type: "object",
        properties: {
          participants: {
            type: "array",
            items: { type: "string" },
            minItems: 1,
            maxItems: 20,
            description: "@handles",
          },
          duration_minutes: { type: "integer", minimum: 15, maximum: 480 },
          days: { type: "integer", minimum: 1, maximum: 30 },
        },
        required: ["participants", "duration_minutes"],
        additionalProperties: false,
      },
      async execute(input, ctx) {
        try {
          const who = await resolveParticipants(ctx.db, ctx.orgId, handles(input.participants));
          const timezone = await orgTimezone(deps, ctx.orgId);
          const slots = await findFreeTime(ctx.db, ctx.orgId, who, {
            durationMinutes: Number(input.duration_minutes),
            from: new Date(),
            days: typeof input.days === "number" ? input.days : 7,
            timezone,
          });
          if (slots.length === 0) return { content: "No common free slot in that period." };
          return {
            content: `Free for everyone (${timezone}):\n${slots.map((s) => `${s.start} → ${s.end}`).join("\n")}`,
          };
        } catch (error) {
          return failed(error);
        }
      },
    },
    {
      name: "propose_event",
      description:
        "Propose an event to the person who asked. Nothing is created until they confirm the card; never claim the event exists before that. An event can be held as a call in a channel (`call`), where the agents invited join once a person is in it, or in a Google Meet or Teams meeting (its link as `location`), which Lodi joins only when invited. Invite an agent to either only when the person wants it there.",
      scope: "calendar:write",
      inputSchema: {
        type: "object",
        properties: {
          title: { type: "string", minLength: 1, maxLength: 200 },
          description: { type: "string", maxLength: 5000 },
          start: { type: "string", description: "ISO 8601 with offset" },
          end: { type: "string", description: "ISO 8601 with offset" },
          participants: { type: "array", items: { type: "string" }, maxItems: 30, description: "@handles" },
          location: { type: "string", maxLength: LOCATION_MAX, description: "A place, or an outside meeting's link." },
          call: {
            type: "string",
            maxLength: 100,
            description: 'Held as a call in this channel: "#name", or "here" for this conversation.',
          },
          note: { type: "string", maxLength: 300 },
          recurrence: {
            type: "object",
            description:
              'Only if it repeats. E.g. {"freq":"weekly","byWeekday":["MO","WE"]}, {"freq":"weekly","interval":2}, {"freq":"monthly","byWeekday":["2TU"]}, {"freq":"daily","until":"2026-12-31"}. Time and start come from `start`.',
            properties: {
              freq: { enum: ["daily", "weekly", "monthly", "yearly"] },
              interval: { type: "integer", minimum: 1, maximum: 52 },
              byWeekday: { type: "array", items: { type: "string", maxLength: 4 }, maxItems: 7 },
              byMonthDay: { type: "array", items: { type: "integer", minimum: -31, maximum: 31 }, maxItems: 31 },
              byMonth: { type: "array", items: { type: "integer", minimum: 1, maximum: 12 }, maxItems: 12 },
              bySetPos: { type: "array", items: { type: "integer", minimum: -31, maximum: 31 }, maxItems: 5 },
              until: { type: "string", description: "YYYY-MM-DD" },
              count: { type: "integer", minimum: 1, maximum: 1000 },
            },
            required: ["freq"],
            additionalProperties: false,
          },
        },
        required: ["title", "start", "end"],
        additionalProperties: false,
      },
      async execute(input, ctx) {
        try {
          const participants = await resolveParticipants(ctx.db, ctx.orgId, handles(input.participants));
          const person = await runPerson(ctx.db, ctx.orgId, ctx.runId);
          const place = str(input.call).trim();
          if (place && !person)
            return { content: "Only a person's request can hold a call in a channel.", isError: true };
          const room = place && person ? await callChannelNamed(ctx, person, place) : null;
          if (typeof room === "string") return { content: room, isError: true };
          const p = await proposeCalendarEvent(deps, ctx, {
            title: str(input.title),
            description: str(input.description),
            start: str(input.start),
            end: str(input.end),
            participants,
            location: str(input.location),
            callChannelId: room?.id ?? null,
            note: str(input.note) || undefined,
            recurrence: (input.recurrence as EventRule | undefined) ?? null,
          });
          return {
            content: `Proposed "${p.title}" (${p.start} → ${p.end}). It waits for the person's confirmation.`,
            data: { calendarProposal: { id: p.id } },
          };
        } catch (error) {
          return failed(error);
        }
      },
    },
  ];
  return { name: "calendar", tools: async () => tools };
}
