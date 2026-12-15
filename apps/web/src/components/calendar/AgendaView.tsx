import type { CalendarProposal } from "@agenteschat/client";
import { type CalItem, type DayRow, itemOwners, rowsOn, sameDay, uses12h } from "@agenteschat/client/lib/calendar";
import { formatTime, toYmd, upperFirst } from "@agenteschat/client/lib/format";
import { AvatarStack, Button, EmptyState, Icon, Popover } from "@agenteschat/ui";
import { type ReactElement, type ReactNode, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useActors } from "@/components/actors";
import { useRightHandLook } from "@/hooks/useRightHandLook";
import { dayLabel, timeRange } from "./EventChip";
import "./agenda.css";

/** A continuous agenda. Keep the selected day even if it's quiet. Skip the gaps after it. */
export function AgendaView({
  days,
  items,
  proposals,
  today,
  now,
  openKey,
  onOpenKey,
  details,
  proposalDetails,
  onNew,
  onClearFilters,
  tools,
  datePicker,
  routines,
}: {
  days: Date[];
  items: CalItem[];
  proposals: CalendarProposal[];
  today: Date;
  now: Date;
  openKey: string | null;
  onOpenKey: (key: string | null) => void;
  details: (item: CalItem) => ReactNode;
  proposalDetails: (item: CalendarProposal) => ReactNode;
  onNew?: () => void;
  onClearFilters?: () => void;
  tools: ReactNode;
  datePicker?: (trigger: ReactElement) => ReactNode;
  routines?: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const look = useRightHandLook();
  const locale = i18n.language;
  const groups = useMemo(
    () => days.map((d) => ({ d, rows: rowsOn(items, proposals, d) })).filter((g, i) => i === 0 || g.rows.length),
    [days, items, proposals],
  );
  const weekday = new Intl.DateTimeFormat(locale, { weekday: "long" });
  const date = new Intl.DateTimeFormat(locale, { day: "numeric", month: "long" });
  const dated = new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: datePicker ? "short" : "long",
    year: "numeric",
  });
  const relative = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  const heading = (d: Date, first: boolean) => {
    const name = sameDay(d, today)
      ? t("calendar.today")
      : upperFirst(sameDay(d, tomorrow) ? relative.format(1, "day") : weekday.format(d), locale);
    const text = (today.getFullYear() === d.getFullYear() ? date : dated).format(d);
    const stamp = (
      <time className="muted" dateTime={toYmd(d)}>
        {text}
      </time>
    );
    if (first && datePicker) {
      return datePicker(
        <Button variant="bare" className="cal-agenda__pick" aria-label={`${name}, ${text}, ${t("calendar.miniMonth")}`}>
          <span>
            {name}
            <Icon name="chevronDown" size={14} tone="muted" />
          </span>
          {stamp}
        </Button>,
      );
    }
    return (
      <>
        {name}
        {stamp}
      </>
    );
  };

  return (
    <section className="cal-agenda" data-ampm={uses12h(locale) || undefined} aria-label={t("calendar.next30")}>
      {groups.map(({ d, rows }, i) => (
        <section key={toYmd(d)} className="cal-agenda__day" aria-label={dayLabel(locale, d)}>
          <div className="cal-agenda__head">
            <h2 className="cal-agenda__title">{heading(d, i === 0)}</h2>
            {i === 0 && tools}
          </div>
          {i === 0 && routines}
          {!rows.length &&
            (onClearFilters ? (
              <EmptyState size="panel" actions={<Button onClick={onClearFilters}>{t("filters.clearAll")}</Button>}>
                {t("calendar.noResults")}
              </EmptyState>
            ) : groups.length === 1 ? (
              <EmptyState
                size="page"
                agent={look}
                title={t("calendar.agendaEmptyTitle")}
                actions={
                  onNew && (
                    <Button variant="primary" icon="plus" onClick={onNew}>
                      {t("calendar.new")}
                    </Button>
                  )
                }
              >
                {t("calendar.agendaEmpty")}
              </EmptyState>
            ) : (
              <p className="cal-agenda__quiet muted">{t("calendar.emptyDay")}</p>
            ))}
          {rows.map((row) => {
            const item = row.kind === "entry" ? row.entry.item : null;
            const key = `${toYmd(d)}/${row.kind === "entry" ? row.entry.key : row.proposal.id}`;
            return (
              <AgendaRow
                key={key}
                row={row}
                now={now}
                open={openKey === key || (item && openKey === item.key && sameDay(d, item.start)) || false}
                onOpenChange={(open) => onOpenKey(open ? key : null)}
              >
                {row.kind === "proposal" ? proposalDetails(row.proposal) : details(row.entry.item)}
              </AgendaRow>
            );
          })}
        </section>
      ))}
    </section>
  );
}

/** The time stays in its own column. Only a place or an outstanding proposal needs a second line. */
function AgendaRow({
  row,
  now,
  open,
  onOpenChange,
  children,
}: {
  row: DayRow;
  now: Date;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const actors = useActors();
  const item = row.kind === "entry" ? row.entry.item : undefined;
  const proposal = row.kind === "proposal" ? row.proposal : undefined;
  const title =
    row.kind === "proposal"
      ? row.proposal.title
      : item?.kind === "deadline"
        ? t("calendar.deadline", { number: item.issueNumber, title: item.title })
        : row.entry.item.title;
  const at = (d: Date) => formatTime(i18n.language, d.toISOString());
  const start = row.kind === "entry" ? row.entry.at : new Date(row.proposal.start);
  const end = row.kind === "entry" ? row.entry.item.end : new Date(row.proposal.end);
  const time = item ? timeRange(i18n.language, item) : `${at(start)}–${at(end)}`;
  const label =
    item?.kind === "deadline"
      ? t("calendar.eventAria", { title, time: t("issues.due") })
      : item?.allDay
        ? t("calendar.allDayAria", { title })
        : t("calendar.eventAria", { title, time });
  const people =
    row.kind === "proposal"
      ? [{ type: "agent" as const, id: row.proposal.agentId }]
      : row.entry.item.people.length
        ? row.entry.item.people
        : itemOwners(row.entry.item);
  const meta = proposal ? t("calendar.proposal") : item?.location;
  const kind = proposal ? "proposal" : item?.kind;
  return (
    <Popover
      open={open}
      onOpenChange={onOpenChange}
      label={proposal ? t("calendar.proposal") : title}
      side="right"
      align="start"
      className="cal-pop"
      trigger={
        <Button
          variant="bare"
          className="cal-entry"
          data-past={(!proposal && (kind === "reminder" ? start <= now : end <= now)) || undefined}
          aria-label={proposal ? `${label}, ${meta}` : label}
        >
          <span className="cal-entry__range tabular">
            {kind === "deadline" ? (
              t("issues.due")
            ) : item?.allDay ? (
              t("calendar.allDay")
            ) : (
              <time dateTime={start.toTimeString().slice(0, 5)}>{at(start)}</time>
            )}
            {!item?.allDay && kind !== "reminder" && (
              <time className="cal-entry__end muted" dateTime={end.toTimeString().slice(0, 5)}>
                {at(end)}
              </time>
            )}
          </span>
          <span className="cal-entry__mark" aria-hidden="true">
            {kind === "event" ? (
              <span className="cal-entry__dot" />
            ) : (
              <Icon name={kind === "reminder" ? "bell" : kind === "deadline" ? "issues" : "calendar"} size={16} />
            )}
          </span>
          <span className="cal-entry__text">
            <span>
              {title}
              {item?.recurring && <Icon name="repeat" inline size={14} className="muted" />}
            </span>
            {meta && <span className="small muted">{meta}</span>}
          </span>
          {people.length > 0 && (
            <span className="cal-entry__people">
              <AvatarStack>{people.slice(0, 3).map((person) => actors.avatar(person))}</AvatarStack>
            </span>
          )}
        </Button>
      }
    >
      {children}
    </Popover>
  );
}
