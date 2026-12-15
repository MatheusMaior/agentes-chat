import { useCalendar } from "@agenteschat/client";
import { routinePreview } from "@agenteschat/client/lib/calendar";
import { formatTime } from "@agenteschat/client/lib/format";
import { Disclosure, GroupHeading, Icon } from "@agenteschat/ui";
import { Link } from "@tanstack/react-router";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useActors } from "@/components/actors";
import { DetailsLink } from "@/components/details-link";
import { ErrorState, LoadingList } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { routineDayRange } from "@/lib/calendar-range";

export function DayRoutines({
  day,
  zone,
  today,
  now,
  compact,
}: {
  day: string;
  zone: string;
  today: boolean;
  now: Date;
  compact: boolean;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const actors = useActors();
  const range = useCalendar(org.id, ...routineDayRange(day, zone));
  const { preview, total } = useMemo(() => routinePreview(range.data?.routines ?? [], now), [range.data, now]);
  if (range.isError && !range.data) return <ErrorState error={range.error} onRetry={() => void range.refetch()} />;
  if (range.isLoading || range.isPlaceholderData) return <LoadingList count={1} />;
  if (!total) return null;
  const label = t(today ? "calendar.todayRoutines" : "calendar.dayRoutines");
  const more = total > preview.length;
  const list = (
    <>
      {preview.map((slot) => {
        const agent = { type: "agent" as const, id: slot.agentId };
        const time = formatTime(i18n.language, slot.at, zone);
        return (
          <DetailsLink
            key={slot.routineId}
            item={{ kind: "routine", id: slot.routineId }}
            className="cal-forecast__link"
          >
            <span className="cal-forecast__agent">{actors.avatar(agent, compact ? "xs" : "sm")}</span>
            <span>{slot.name}</span>
            <time className="small muted tabular" dateTime={slot.at}>
              {time}
            </time>
          </DetailsLink>
        );
      })}
      <Link
        to="/org/$orgId/routines"
        params={{ orgId: org.id }}
        search={{ day, zone, scheduled: more || undefined }}
        className="cal-forecast__all"
      >
        {more ? t("calendar.seeDayRoutines", { total }) : t("calendar.allRoutines")}
        <Icon name="arrowRight" size={16} />
      </Link>
    </>
  );
  if (compact) {
    return (
      <Disclosure
        className="cal-forecast"
        summary={
          <span className="cal-forecast__summary">
            <Icon name="repeat" size={16} tone="muted" />
            {t("routines.horizon.agentRoutines", { count: total })}
          </span>
        }
      >
        <div>{list}</div>
      </Disclosure>
    );
  }
  return (
    <section className="cal-forecast" aria-label={label}>
      <GroupHeading title={label} count={total} />
      {list}
    </section>
  );
}
