import type { CalendarView } from "@agenteschat/client/lib/calendar";
import { PageHeader, Segmented } from "@agenteschat/ui";
import { useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import type { CalendarLocation } from "@/lib/calendar-search";
import "./calendar-header.css";

type Section = CalendarView | "routines";

/** Both routes share a view switcher. Links to a routine keep their original address. */
export function CalendarHeader({
  mode,
  spot,
  onCalendar,
  action,
}: {
  mode: Section;
  spot: CalendarLocation;
  onCalendar?: (next: CalendarView) => void;
  action: ReactNode;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const navigate = useNavigate();
  const params = { orgId: org.id };
  const select = (next: Section) => {
    if (next === mode) return;
    if (next === "routines") void navigate({ to: "/org/$orgId/routines", params, search: spot });
    else if (onCalendar) onCalendar(next);
    else void navigate({ to: "/org/$orgId/calendar", params, search: { ...spot, view: next } });
  };
  return (
    <div className="cal-heading">
      <PageHeader title={t("calendar.title")} />
      <div className="cal-heading__views">
        <Segmented<Section>
          label={t("calendar.view")}
          value={mode}
          onValueChange={select}
          block
          options={[
            { value: "agenda", label: t("calendar.views.agenda") },
            { value: "day", label: t("calendar.views.day") },
            { value: "week", label: t("calendar.views.week") },
            { value: "month", label: t("calendar.views.month") },
            { value: "routines", label: t("routines.title") },
          ]}
        />
      </div>
      {action && <div className="cal-heading__action">{action}</div>}
    </div>
  );
}
