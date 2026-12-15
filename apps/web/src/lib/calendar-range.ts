import { addDays } from "@agenteschat/client/lib/calendar";
import { dateOnly, toYmd } from "@agenteschat/client/lib/format";
import { zonedInstant } from "@agenteschat/ui/recurrence";

/** A half-open range of calendar dates. Each midnight has its own UTC offset. */
export function calendarBounds(from: Date, to: Date, zone: string) {
  const midnight = (d: Date) => zonedInstant(toYmd(d), "00:00", zone).toISOString();
  return [midnight(from), midnight(to)] as const;
}

export function routineDayRange(day: string, zone: string) {
  const start = dateOnly(day);
  return calendarBounds(start, addDays(start, 1), zone);
}
