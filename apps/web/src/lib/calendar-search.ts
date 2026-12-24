import { dateOnly, toYmd } from "@agenteschat/client/lib/format";
import type { WebCalendarView } from "@/components/calendar/CalendarHeader";
import { openSearch } from "./open-param";

export interface CalendarSearch {
  open?: string | number;
  /** `YYYY-MM-DD`: the day it opens at. */
  day?: string;
  view?: WebCalendarView;
}

// The router loads this at startup, so it takes only the type from the calendar's own files.
export function calendarSearch(search: Record<string, unknown>): CalendarSearch {
  const { day, view } = search;
  return {
    ...openSearch(search),
    // Only an existing day. Explicit undefined drops an invalid value the router would otherwise keep.
    day: typeof day === "string" && toYmd(dateOnly(day)) === day ? day : undefined,
    view: view === "agenda" || view === "week" || view === "month" ? view : undefined,
  };
}
