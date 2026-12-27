import { and, type Database, eq, isNotNull, isNull, or, schema, sql } from "@agenteschat/db";
import { eventMeeting } from "@agenteschat/ui/meeting-link";
import { TtlCache } from "./cache";
import { calendarSpan } from "./calendar";
import { type ComposioConnectors, composioFailure, composioServiceOf } from "./connectors/composio";
import { composioToolkitUrl } from "./connectors/presets";
import { signedInBySql } from "./connectors/signed-in-by";
import { valueAtPath } from "./format";
import { composioUserId } from "./mail/accounts";
import { can, requirePermission } from "./organizations";
import { monthStartUtc } from "./usage";

const { connectorConnections } = schema;
const DAY_MS = 86_400_000;

/** An event of the viewer's own Google Calendar: only read here, and kept nowhere. */
export interface ExternalEventView {
  id: string;
  /** "" when it has none. */
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  /** All-day events: the days, inclusive ("YYYY-MM-DD"). */
  startDate: string | null;
  endDate: string | null;
  location: string | null;
  /** The Google Meet it is held in, where its place names no meeting. */
  meetUrl: string | null;
  /** Its page at Google. */
  url: string | null;
}

export interface ExternalCalendarView {
  events: ExternalEventView[];
  /** The connection to sign in to again: until then there is nothing to show. */
  reconnectId: string | null;
}

const NOTHING: ExternalCalendarView = { events: [], reconnectId: null };
const CALENDAR_URL = composioToolkitUrl("googlecalendar");
/** The schedule's two whole months, and an hour more where a clock changes in them. */
const MAX_DAYS = 63;
// ponytail: one page, so a longer list ends early; follow `nextPageToken` if anyone has this many in two months.
const MAX_EVENTS = 1000;

/** Each read is a call of the workspace's month at Composio (ADR 0107 §7): one per window for this long. */
const reads = new TtlCache<ExternalEventView[]>(5 * 60_000, 1000);

/**
 * What is read for a range: the two whole months from the one it starts in, a day more on each side for the viewer's
 * zone. The month, its weeks and the schedule are all cut from that one call.
 */
function readWindow(from: Date, to: Date) {
  const month = monthStartUtc(new Date(from.getTime() + DAY_MS));
  const end = Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 2, 1) + DAY_MS;
  return {
    timeMin: new Date(month.getTime() - DAY_MS).toISOString(),
    timeMax: new Date(Math.max(end, to.getTime())).toISOString(),
  };
}

const text = (value: unknown, path: string) => {
  const found = valueAtPath(value, path);
  return typeof found === "string" && found ? found : null;
};

/** One item of Google's `events.list`; null for what isn't on the person's calendar as something to go to. */
function externalEvent(item: unknown): ExternalEventView | null {
  const id = text(item, "id");
  const [startDate, endDate] = [text(item, "start.date"), text(item, "end.date")];
  const start = startDate ?? text(item, "start.dateTime");
  const end = endDate ?? text(item, "end.dateTime");
  if (!id || !start || !end || Number.isNaN(Date.parse(start)) || Number.isNaN(Date.parse(end))) return null;
  if (text(item, "status") === "cancelled" || text(item, "eventType") === "workingLocation") return null;
  const guests = valueAtPath(item, "attendees");
  const me = Array.isArray(guests) ? guests.find((g) => valueAtPath(g, "self") === true) : null;
  if (text(me, "responseStatus") === "declined") return null;
  const location = text(item, "location");
  const url = text(item, "htmlLink");
  return {
    id,
    title: text(item, "summary") ?? "",
    start: new Date(start).toISOString(),
    end: new Date(end).toISOString(),
    allDay: startDate !== null,
    startDate,
    // Google's last day is the one after it ends.
    endDate: endDate && new Date(Date.parse(endDate) - DAY_MS).toISOString().slice(0, 10),
    location,
    meetUrl: eventMeeting(location) ? null : text(item, "hangoutLink"),
    url: url?.startsWith("https://") ? url : null,
  };
}

/**
 * The viewer's own Google Calendar between two instants, through an account they signed in to: their personal
 * connection, else one of the team's whose last sign-in was theirs, never anyone else's. Nothing of it is stored, so
 * agents and other people never meet it in the workspace's calendar. Whatever fails shows as nothing, but for a
 * sign-in they may make again.
 */
export async function externalCalendar(
  deps: {
    db: Database;
    composio: ComposioConnectors | null;
    log?: { warn(message: string, data?: Record<string, unknown>): void };
  },
  userId: string,
  orgId: string,
  fromIso: string,
  toIso: string,
): Promise<ExternalCalendarView> {
  const membership = await requirePermission(deps.db, userId, orgId, "read");
  const { from, to } = calendarSpan(fromIso, toIso, MAX_DAYS);
  const { composio } = deps;
  const service = composioServiceOf(CALENDAR_URL);
  if (!composio || !service) return NOTHING;
  const [connection] = await deps.db
    .select()
    .from(connectorConnections)
    .where(
      and(
        eq(connectorConnections.orgId, orgId),
        eq(connectorConnections.serverUrl, CALENDAR_URL),
        isNull(connectorConnections.revokedAt),
        isNotNull(connectorConnections.composioAccountId),
        or(
          eq(connectorConnections.ownerUserId, userId),
          // Not who added it: another person's Reconnect puts their own account in the same row.
          and(isNull(connectorConnections.ownerUserId), eq(signedInBySql, userId)),
        ),
      ),
    )
    .orderBy(
      sql`${connectorConnections.ownerUserId} is null`,
      sql`${connectorConnections.status} <> 'active'`,
      connectorConnections.createdAt,
    )
    .limit(1);
  const accountId = connection?.composioAccountId;
  if (!connection || !accountId) return NOTHING;
  const broken = {
    events: [],
    reconnectId: connection.ownerUserId || can(membership, "manage_connectors") ? connection.id : null,
  };
  if (connection.status === "needs_reconnect") return broken;
  const { timeMin, timeMax } = readWindow(from, to);
  try {
    const events = await reads.getOrLoad([accountId, timeMin, timeMax].join(" "), async () => {
      const data = await composio.client.executeTool(
        "GOOGLECALENDAR_EVENTS_LIST",
        {
          connectedAccountId: accountId,
          userId: composioUserId(orgId, connection.ownerUserId),
          toolkit: service.way.toolkit,
        },
        { calendarId: "primary", timeMin, timeMax, singleEvents: true, orderBy: "startTime", maxResults: MAX_EVENTS },
        service.way.version,
      );
      // Composio nests some answers under `response_data`.
      const items = valueAtPath(data, "response_data.items") ?? valueAtPath(data, "items");
      return (Array.isArray(items) ? items : []).flatMap((item) => externalEvent(item) ?? []);
    });
    const [first, last] = [from.toISOString(), to.toISOString()];
    return { events: events.filter((e) => e.end > first && e.start < last), reconnectId: null };
  } catch (error) {
    const failure = await composioFailure(deps, connection, error);
    return failure.data.code === "connector.needs_reconnect" ? broken : NOTHING;
  }
}
