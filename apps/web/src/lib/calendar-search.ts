import type { CalendarView } from "@agenteschat/client/lib/calendar";
import { dateOnly, toYmd } from "@agenteschat/client/lib/format";
import { isTimeZone } from "@agenteschat/client/lib/routines";
import { openSearch } from "./open-param";

// The router loads these validators at startup. Date ranges belong to the lazy calendar and routines pages.
export type CalendarLocation = { day?: string; zone?: string };

/** Only an existing day. Explicit undefined drops an invalid value the router would otherwise keep. */
function location(search: Record<string, unknown>): CalendarLocation {
  return {
    day: typeof search.day === "string" && toYmd(dateOnly(search.day)) === search.day ? search.day : undefined,
    zone: typeof search.zone === "string" && isTimeZone(search.zone) ? search.zone : undefined,
  };
}

export function calendarSearch(
  search: Record<string, unknown>,
): CalendarLocation & { open?: string | number; view?: CalendarView } {
  const { view } = search;
  return {
    ...openSearch(search),
    ...location(search),
    view: view === "week" || view === "month" || view === "day" || view === "agenda" ? view : undefined,
  };
}

export function routineSearch(
  search: Record<string, unknown>,
): CalendarLocation & { open?: string | number; scheduled?: boolean } {
  const spot = location(search);
  return { ...openSearch(search), ...spot, scheduled: spot.day && search.scheduled === true ? true : undefined };
}
