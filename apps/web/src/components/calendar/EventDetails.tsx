import type { CalendarEvent } from "@agenteschat/client";
import {
  addDays,
  type CalItem,
  canEditEvent,
  eventLink,
  eventZoneNote,
  myRsvp,
  sameDay,
  shortDay,
} from "@agenteschat/client/lib/calendar";
import { formatTime, toYmd } from "@agenteschat/client/lib/format";
import { Button, CloseButton, CountBadge, Disclosure, Icon, Segmented } from "@agenteschat/ui";
import { useTranslation } from "react-i18next";
import { actorKey, useActors } from "@/components/actors";
import { useOrg } from "@/components/org-context";
import { fromApiRule, ruleSentence } from "@/lib/recurrence";
import { timeRange } from "./EventChip";

/** The grid's clock, including both dates for a meeting across midnight. All-day ends are exclusive in the grid. */
function eventWhen(locale: string, item: CalItem, allDay: string) {
  const { start, end } = item;
  const day = (d: Date) => shortDay(locale, d);
  if (item.allDay) {
    const last = addDays(end, -1);
    return `${sameDay(start, last) ? day(start) : `${day(start)} – ${day(last)}`} · ${allDay}`;
  }
  if (sameDay(start, end)) return `${day(start)} · ${timeRange(locale, item)}`;
  const at = (d: Date) => `${day(d)}, ${formatTime(locale, d.toISOString())}`;
  return `${at(start)} – ${at(end)}`;
}

/** The same event card in the agenda, grid and month. Editing and answering an invitation are independent. */
export function EventDetails({
  item,
  event,
  viewZone,
  onClose,
  onEdit,
  onDelete,
  onRespond,
  responding,
}: {
  item: CalItem;
  event: CalendarEvent;
  viewZone: string;
  onClose: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onRespond: (status: "accepted" | "declined") => void;
  responding: boolean;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const actors = useActors();
  const { createdBy, location, description } = event;
  const editable = canEditEvent(org, createdBy, actors.meId);
  const mine = myRsvp(event, actors.meId);
  const answers = new Map(event.rsvp.filter((r) => r.type === "person").map((r) => [r.id, r.status]));
  // The organizer and my answer each have their own place on the card.
  const people = item.people.filter(
    (p) => actorKey(p) !== actorKey(createdBy) && !(p.type === "person" && p.id === actors.meId),
  );
  const rule = event.rule && event.rule.freq !== "once" ? fromApiRule(event.rule, toYmd(item.start)) : null;
  const link = eventLink(location);
  const notes = description && <p className="cal-event__description">{description}</p>;
  const guests = people.length > 0 && (
    <ul className="cal-details__people" aria-label={t("calendar.form.participants")}>
      {people.map((p) => {
        const answer = p.type === "person" ? answers.get(p.id) : undefined;
        return (
          <li key={actorKey(p)}>
            {actors.avatar(p)}
            <span>
              {actors.name(p)}
              {answer && answer !== "needs_action" && (
                <span className="muted">{` · ${t(`calendar.rsvp.${answer}`)}`}</span>
              )}
            </span>
          </li>
        );
      })}
    </ul>
  );
  return (
    <section className="cal-details cal-event" aria-label={item.title}>
      <div className="cal-event__head">
        <h3 className="cal-event__title">{item.title}</h3>
        <div className="ac-acts">
          {editable && (
            <>
              <Button
                variant="ghost"
                size="sm"
                iconOnly
                icon="edit"
                aria-label={t("calendar.edit")}
                title={t("calendar.edit")}
                onClick={onEdit}
              />
              <Button
                variant="ghost"
                size="sm"
                iconOnly
                icon="trash"
                aria-label={t("calendar.delete")}
                title={t("calendar.delete")}
                onClick={onDelete}
              />
            </>
          )}
          <CloseButton onClick={onClose} />
        </div>
      </div>
      <div className="cal-event__facts">
        <span className="ac-iconline cal-details__row tabular">
          <Icon name="calendar" size={16} tone="muted" />
          <span>
            {eventWhen(i18n.language, item, t("calendar.allDay"))}
            {eventZoneNote(event, viewZone, i18n.language)}
          </span>
        </span>
        {item.recurring && (
          <span className="ac-iconline cal-details__row">
            <Icon name="repeat" size={16} tone="muted" />
            <span>
              {rule
                ? ruleSentence(t, i18n.language, { ...rule, times: [] }, new Date(), false)
                : t("calendar.recurring")}
            </span>
          </span>
        )}
        {location && (
          <span className="ac-iconline cal-details__row">
            <Icon name={link ? "link" : "pin"} size={16} tone="muted" />
            {link ? (
              <a className="ac-link" href={link.href} title={link.href} target="_blank" rel="noreferrer">
                {link.label}
              </a>
            ) : (
              <span>{location}</span>
            )}
          </span>
        )}
      </div>
      {description && (description.length > 160 || description.split("\n").length > 3) ? (
        <Disclosure summary={t("calendar.form.description")}>{notes}</Disclosure>
      ) : (
        notes
      )}
      <div className="cal-event__group">
        <div className="cal-details__owner">
          {actors.avatar(createdBy)}
          <span>{t("calendar.organizer", { name: actors.name(createdBy) })}</span>
        </div>
        {people.length > 5 ? (
          <Disclosure
            summary={
              <span className="ac-iconline">
                {t("calendar.form.participants")} <CountBadge>{people.length}</CountBadge>
              </span>
            }
          >
            {guests}
          </Disclosure>
        ) : (
          guests
        )}
      </div>
      {mine && (
        <div className="cal-event__reply" aria-busy={responding}>
          <span>{t("calendar.rsvp.going")}</span>
          <Segmented
            size="sm"
            label={t("calendar.rsvp.going")}
            value={mine}
            options={[
              { value: "accepted", label: t("calendar.rsvp.accept"), mark: <Icon name="check" size={14} /> },
              { value: "declined", label: t("calendar.rsvp.decline"), mark: <Icon name="close" size={14} /> },
            ]}
            onValueChange={(next) => {
              if (!responding && next !== "needs_action" && next !== mine) onRespond(next);
            }}
          />
        </div>
      )}
    </section>
  );
}
