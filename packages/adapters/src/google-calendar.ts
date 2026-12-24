import { createGoogleTokens, type GoogleServiceAccount } from "./google-token";

export const GOOGLE_CALENDAR_URL = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
export const GOOGLE_CALENDAR_SCOPE = "https://www.googleapis.com/auth/calendar.events";
const PAGE = 2500;
const PAGES = 10;
const EVENT_FIELDS =
  "id,iCalUID,status,recurringEventId,summary,location,description,hangoutLink,conferenceData/entryPoints(entryPointType,uri),start,end,organizer(email,self),attendees(email,self,resource,responseStatus),attendeesOmitted,guestsCanSeeOtherGuests";

/** One date of an event as Google gives it (a repeating event comes as its dates). All of it was typed by others. */
export interface CalendarEvent {
  id: string;
  iCalUID: string;
  status?: string;
  recurringEventId?: string;
  summary?: string;
  location?: string;
  description?: string;
  hangoutLink?: string;
  conferenceData?: { entryPoints?: { entryPointType?: string; uri?: string }[] };
  /** `dateTime` absent: it lasts whole days. */
  start?: { dateTime?: string };
  end?: { dateTime?: string };
  organizer?: { email?: string; self?: boolean };
  attendees?: { email?: string; self?: boolean; resource?: boolean; responseStatus?: string }[];
  attendeesOmitted?: boolean;
  guestsCanSeeOtherGuests?: boolean;
}

export type CalendarAnswer = "accepted" | "declined" | "needsAction";

/** The calendar people invite the right hand on. Every call throws when it got no whole answer. */
export interface MeetingCalendar {
  /** Its address, lower case. */
  address: string;
  /**
   * The dates that aren't over at `from` and start before `until`, given to `page` some at a time: strangers write them,
   * and all their descriptions at once may be hundreds of megabytes. Answers `until`, or earlier when they were too many.
   */
  list(from: Date, until: Date, page: (events: CalendarEvent[]) => Promise<void>): Promise<Date>;
  /** One date as it is now; null: gone. */
  get(eventId: string): Promise<CalendarEvent | null>;
  /** Its own answer on the event, with no mail to anybody. */
  respond(eventId: string, answer: CalendarAnswer): Promise<void>;
}

/** Google Calendar as `address`, through a service account that may act as it (domain-wide delegation). */
export function createGoogleCalendar(options: {
  address: string;
  account: GoogleServiceAccount;
  fetch?: typeof fetch;
  timeoutMs?: number;
  now?: () => number;
}): MeetingCalendar {
  const http = options.fetch ?? fetch;
  const { address } = options;
  const tokens = createGoogleTokens({
    ...options,
    scope: GOOGLE_CALENDAR_SCOPE,
    subject: address,
    named: "calendar's service account",
  });

  /** The answer's body; null for an event that isn't there. Errors never carry the event or an address. */
  async function call<T>(method: string, path: string, query: Record<string, string>, body?: unknown) {
    const token = await tokens.token();
    const res = await http(`${GOOGLE_CALENDAR_URL}${path}?${new URLSearchParams(query)}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
    });
    const text = await res.text();
    if (res.status === 404 || res.status === 410) return null;
    if (res.status === 401) tokens.forget(token);
    if (!res.ok) throw new Error(`Google Calendar answered ${res.status}`);
    return (text ? JSON.parse(text) : {}) as T;
  }
  const one = (eventId: string) => `/${encodeURIComponent(eventId)}`;

  return {
    address,
    async list(from, until, page) {
      let pageToken = "";
      let last = from;
      // ponytail: one full read each time; past about 25,000 dates in the window, read only what changed (`updatedMin`).
      for (let i = 0; i < PAGES; i++) {
        const got = await call<{ items?: CalendarEvent[]; nextPageToken?: string }>("GET", "", {
          singleEvents: "true",
          orderBy: "startTime",
          timeMin: from.toISOString(),
          timeMax: until.toISOString(),
          maxResults: String(PAGE),
          fields: `nextPageToken,items(${EVENT_FIELDS})`,
          ...(pageToken ? { pageToken } : {}),
        });
        if (!got) throw new Error("Google Calendar has no such calendar");
        const events = got.items ?? [];
        const start = events.flatMap((e) => e.start?.dateTime ?? []).at(-1);
        if (start) last = new Date(start);
        await page(events);
        pageToken = got.nextPageToken ?? "";
        if (!pageToken) return until;
      }
      return last;
    },
    async get(eventId) {
      const event = await call<CalendarEvent>("GET", one(eventId), { fields: EVENT_FIELDS });
      return event && event.status !== "cancelled" ? event : null;
    },
    async respond(eventId, responseStatus) {
      // `attendeesOmitted`: only its own answer changes, whoever else is on the event.
      const body = { attendeesOmitted: true, attendees: [{ email: address, responseStatus }] };
      await call("PATCH", one(eventId), { sendUpdates: "none" }, body);
    },
  };
}
