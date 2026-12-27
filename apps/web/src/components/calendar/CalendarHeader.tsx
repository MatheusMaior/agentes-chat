import { upperFirst } from "@agenteschat/client/lib/format";
import { ROUTINE_ORDERS, type RoutineOrder } from "@agenteschat/client/lib/routine-view";
import { Button, Icon, Menu, MenuItem, MenuSeparator, PHONE_QUERY, Segmented, useMatchMedia } from "@agenteschat/ui";
import { Link, useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";

/** The calendar's views, each with its keys (Google Calendar's own). */
export const VIEW_KEYS = { agenda: ["a", "4"], week: ["w", "2"], month: ["m", "3"] } as const;
export type WebCalendarView = keyof typeof VIEW_KEYS;
const VIEWS = Object.keys(VIEW_KEYS) as WebCalendarView[];

/** Month and year in the reader's language, and the month alone where there is no room for the year. */
const monthTitle = (locale: string, month: Date) => ({
  whole: upperFirst(new Intl.DateTimeFormat(locale, { month: "long", year: "numeric" }).format(month), locale),
  short: upperFirst(new Intl.DateTimeFormat(locale, { month: "long" }).format(month), locale),
});

export interface CalendarNav {
  month: Date;
  view: WebCalendarView;
  onView: (view: WebCalendarView) => void;
  /** One period back (-1), on (1), or to today (0). */
  onStep: (dir: -1 | 0 | 1) => void;
}

/** The one header of the calendar's two halves: what shows, the way through it, its view, the other half, Create. */
export function CalendarHeader({
  nav,
  reconnectId,
  order,
  create,
}: {
  nav?: CalendarNav;
  /** The viewer's Google Calendar connection, where it needs its sign-in again. */
  reconnectId?: string | null;
  /** The routines' order, where there is more than one to order. */
  order?: { value: RoutineOrder; onChange: (order: RoutineOrder) => void };
  create?: { label: string; onPress: () => void };
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const navigate = useNavigate();
  const phone = useMatchMedia(PHONE_QUERY);
  const period = nav?.view === "week" ? "week" : "month";
  const month = nav && monthTitle(i18n.language, nav.month);
  let title: ReactNode = t("routines.title");
  if (nav && month)
    title = phone ? (
      <Menu
        label={t("calendar.nav")}
        trigger={
          <Button variant="bare">
            {month.short}
            <Icon className="cal-bar__chev" name="chevronDown" size={14} tone="muted" />
          </Button>
        }
      >
        <MenuItem onSelect={() => nav.onStep(0)}>{t("calendar.today")}</MenuItem>
        <MenuItem icon="chevronLeft" onSelect={() => nav.onStep(-1)}>
          {t(`calendar.prev.${period}`)}
        </MenuItem>
        <MenuItem icon="chevronRight" onSelect={() => nav.onStep(1)}>
          {t(`calendar.next.${period}`)}
        </MenuItem>
      </Menu>
    ) : (
      month.whole
    );
  return (
    <header className="cal-bar">
      <div className="cal-bar__lead">
        <h1 className="ac-pagehead__title cal-bar__title">{title}</h1>
        {nav && !phone && (
          <nav className="cal-bar__nav" aria-label={t("calendar.nav")}>
            {([-1, 1] as const).map((dir) => {
              const label = t(`calendar.${dir < 0 ? "prev" : "next"}.${period}`);
              return (
                <Button
                  key={dir}
                  className="cal-bar__step"
                  variant="ghost"
                  size="sm"
                  iconOnly
                  icon={dir < 0 ? "chevronLeft" : "chevronRight"}
                  aria-label={label}
                  title={label}
                  onClick={() => nav.onStep(dir)}
                />
              );
            })}
          </nav>
        )}
      </div>
      {reconnectId && (
        <Link
          className="ac-link cal-bar__link"
          to="/org/$orgId/settings/$section"
          params={{ orgId: org.id, section: "connectors" }}
          search={{ service: `on:${reconnectId}` }}
        >
          {t("calendar.external.reconnect")}
        </Link>
      )}
      <div className="cal-bar__end">
        {nav && (
          <Menu
            align="end"
            label={t("calendar.view")}
            trigger={
              <Button
                className="cal-bar__view"
                aria-label={`${t("calendar.view")}, ${t(`calendar.views.${nav.view}`)}`}
              >
                {t(`calendar.views.${nav.view}`)}
                <Icon name="chevronDown" size={14} />
              </Button>
            }
          >
            {VIEWS.map((view) => (
              <MenuItem
                key={view}
                hint={VIEW_KEYS[view][0].toUpperCase()}
                current={view === nav.view}
                onSelect={() => nav.onView(view)}
              >
                {t(`calendar.views.${view}`)}
              </MenuItem>
            ))}
            <MenuSeparator />
            <MenuItem hint="T" onSelect={() => nav.onStep(0)}>
              {t("calendar.today")}
            </MenuItem>
          </Menu>
        )}
        {order && (
          <Menu
            align="end"
            label={t("drive.sortBy")}
            trigger={
              <Button
                icon={phone ? "sortDesc" : undefined}
                iconOnly={phone}
                aria-label={`${t("drive.sortBy")}, ${t(`routines.order.${order.value}`)}`}
                title={phone ? t("drive.sortBy") : undefined}
              >
                {!phone && (
                  <>
                    {t(`routines.order.${order.value}`)}
                    <Icon name="chevronDown" size={14} />
                  </>
                )}
              </Button>
            }
          >
            {ROUTINE_ORDERS.map((o) => (
              <MenuItem key={o} current={o === order.value} onSelect={() => order.onChange(o)}>
                {t(`routines.order.${o}`)}
              </MenuItem>
            ))}
          </Menu>
        )}
        <Segmented
          className="cal-bar__half"
          label={t("calendar.half")}
          value={nav ? "calendar" : "routines"}
          onValueChange={(half) => void navigate({ to: `/org/$orgId/${half}`, params: { orgId: org.id } })}
          options={(["calendar", "routines"] as const).map((half) => ({
            value: half,
            label: <Icon name={half} size={18} label={t(`${half}.title`)} />,
            title: t(`${half}.title`),
          }))}
        />
        {create && (
          <Button
            variant="primary"
            icon="plus"
            iconOnly={phone}
            aria-label={phone ? create.label : undefined}
            title={phone ? create.label : undefined}
            onClick={create.onPress}
          >
            {!phone && t("calendar.create")}
          </Button>
        )}
      </div>
    </header>
  );
}
