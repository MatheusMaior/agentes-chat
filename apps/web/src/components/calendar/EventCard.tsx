import { type Actor, ApiError, type CalendarEvent, useMeetingWays } from "@agenteschat/client";
import {
  type CalItem,
  canEditEvent,
  eventLink,
  eventZoneNote,
  GOOGLE_CALENDAR,
  isOnNow,
  isOver,
  itemMark,
  itemWhen,
  mayJoin,
  myRsvp,
  placeMark,
} from "@agenteschat/client/lib/calendar";
import { errorText } from "@agenteschat/client/lib/errors";
import { namesText, toYmd } from "@agenteschat/client/lib/format";
import { can } from "@agenteschat/client/lib/permissions";
import { rightHandOf } from "@agenteschat/client/lib/right-hand";
import { browserTimezone } from "@agenteschat/client/lib/routines";
import {
  Button,
  Disclosure,
  Icon,
  type IconName,
  MenuItem,
  MoreMenu,
  Notice,
  Segmented,
  Switch,
} from "@agenteschat/ui";
import { eventMeeting } from "@agenteschat/ui/meeting-link";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { actorKey, useActors } from "@/components/actors";
import { useOrg } from "@/components/org-context";
import { inlineWords } from "@/lib/markdown";
import { fromApiRule, ruleSentence } from "@/lib/recurrence";
import { JoinButton } from "./JoinButton";
import { Mark, useCallPeople, usePlace } from "./Mark";

/** Faces shown before the rest folds into "32 more". */
const FACES = 8;

/** Lodi, and whether this server can send it to a meeting held elsewhere. */
export function useLodi(location: string | null | undefined) {
  const { org } = useOrg();
  const { dir } = useActors();
  const lodi = rightHandOf(dir.agents) ?? null;
  const meeting = eventMeeting(location);
  const ways = useMeetingWays(org.id, Boolean(meeting));
  const agent: Actor | null = lodi && { type: "agent", id: lodi.id };
  return {
    agent,
    /** It may be sent to this one, by me. */
    offered: Boolean(agent && meeting && ways.includes(meeting.platform) && can(org, "bring_agents_out")),
    meeting,
  };
}

export const isActor = (a: Actor) => (b: Actor) => actorKey(a) === actorKey(b);

export function CardRow({ icon, end, children }: { icon: IconName | ReactNode; end?: ReactNode; children: ReactNode }) {
  return (
    <div className="cal-card__row">
      <span className="cal-card__icon" aria-hidden="true">
        {typeof icon === "string" ? <Icon name={icon as IconName} size={18} tone="muted" /> : icon}
      </span>
      <div className="cal-card__words">{children}</div>
      {end && <span className="cal-card__end">{end}</span>}
    </div>
  );
}

function Faces({ label, who, answers }: { label: string; who: Actor[]; answers?: Map<string, string> }) {
  const { t } = useTranslation();
  const actors = useActors();
  const [all, setAll] = useState(false);
  const shown = all || who.length <= FACES + 1 ? who : who.slice(0, FACES);
  return (
    <>
      <ul className="cal-card__faces" aria-label={label}>
        {shown.map((a) => {
          const answer = a.type === "person" ? answers?.get(a.id) : undefined;
          return (
            <li key={actorKey(a)}>
              {actors.avatar(a)}
              <span dir="auto">{actors.name(a)}</span>
              {(answer === "accepted" || answer === "declined") && (
                <span className="cal-card__answer">
                  <Icon
                    name={answer === "accepted" ? "check" : "close"}
                    size={14}
                    tone={answer === "accepted" ? "ok" : "muted"}
                    label={t(`calendar.rsvp.${answer}`)}
                  />
                </span>
              )}
            </li>
          );
        })}
      </ul>
      {shown.length < who.length && (
        <Button variant="link" className="cal-card__all" onClick={() => setAll(true)}>
          {t("calendar.more", { count: who.length - shown.length })}
        </Button>
      )}
    </>
  );
}

/** More than a few lines in the card. */
const isLong = (text: string) => text.length > 160 || text.split("\n").length > 3;

function CardHead({ title, long, menu }: { title: ReactNode; long?: boolean; menu?: ReactNode }) {
  return (
    <div className="cal-card__head">
      <h3 dir="auto" data-long={long || undefined}>
        {title}
      </h3>
      {menu && <MoreMenu className="cal-card__more">{menu}</MoreMenu>}
    </div>
  );
}

/** Where an event is held, with the way in, and what is under it. */
function PlaceRow({ item, now, children }: { item: CalItem; now: Date; children?: ReactNode }) {
  const place = usePlace()(item);
  if (!place.text) return null;
  const mark = placeMark(item);
  const link = mark === "event" && eventLink(item.location);
  return (
    <CardRow
      icon={place.channel?.voice ? "volume" : mark === "event" ? link ? "link" : "pin" : <Mark mark={mark} size={18} />}
      end={mayJoin(item, now) && <JoinButton item={item} main={isOnNow(item, now)} />}
    >
      {link ? (
        <a className="ac-link" href={link.href} title={link.href} target="_blank" rel="noreferrer">
          {link.label}
        </a>
      ) : (
        <span dir="auto">{place.text}</span>
      )}
      {children}
    </CardRow>
  );
}

/** An event opened: when, where with the way in, who, and whether Lodi goes. */
export function EventCard({
  item,
  event,
  now,
  onEdit,
  onDelete,
  onRespond,
  onPeople,
  busy,
}: {
  item: CalItem;
  event: CalendarEvent;
  now: Date;
  onEdit: () => void;
  onDelete: () => void;
  onRespond: (status: "accepted" | "declined") => void;
  /** Its whole list of who goes, changed here by the "Lodi joins" switch. */
  onPeople: (participants: Actor[]) => void;
  /** One of the above is on its way. */
  busy: boolean;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const actors = useActors();
  const live = isOnNow(item, now);
  const over = isOver(item, now);
  const lodi = useLodi(event.location);
  const inCall = useCallPeople(event, live);
  const editable = canEditEvent(org, event.createdBy, actors.meId);
  const mine = myRsvp(event, actors.meId);
  const goes = lodi.agent ? event.participants.some(isActor(lodi.agent)) : false;
  const people = item.people.filter((p) => p.type === "person");
  // In an outside meeting Lodi has a line of its own; anywhere else it is one of the agents.
  const agents = item.people.filter(
    (p) => p.type === "agent" && !(lodi.meeting && lodi.agent && isActor(lodi.agent)(p)),
  );
  const rule = event.rule && event.rule.freq !== "once" ? fromApiRule(event.rule, toYmd(item.start)) : null;
  const zone = eventZoneNote(event, browserTimezone() ?? "UTC", i18n.language);
  const { description } = event;
  const notes = description && (
    <p className="cal-card__notes" dir="auto">
      {inlineWords(description)}
    </p>
  );
  const under = [
    item.allDay && t("calendar.allDay"),
    item.recurring &&
      (rule ? ruleSentence(t, i18n.language, { ...rule, times: [] }, new Date(), false) : t("calendar.recurring")),
    zone.replace(/^ · /, ""),
  ].filter(Boolean);
  return (
    <section className="cal-card" aria-label={item.title}>
      <CardHead
        title={item.title}
        menu={
          editable && (
            <>
              <MenuItem icon="edit" onSelect={onEdit}>
                {t("calendar.edit")}
              </MenuItem>
              <MenuItem icon="trash" onSelect={onDelete}>
                {t("calendar.delete")}
              </MenuItem>
            </>
          )
        }
      />
      <CardRow icon="clock">
        {itemWhen(t, i18n.language, item, now)}
        {under.map((line) => (
          <small key={String(line)}>{line}</small>
        ))}
      </CardRow>
      <PlaceRow item={item} now={now}>
        {inCall.length > 0 && (
          <small>
            {t("calendar.whoIsIn", { count: inCall.length, names: namesText(t, inCall.map(actors.name), 3) })}
          </small>
        )}
      </PlaceRow>
      {people.length > 0 && (
        <CardRow icon="members">
          <Faces
            label={t("calendar.people")}
            who={people}
            answers={new Map(event.rsvp.filter((r) => r.type === "person").map((r) => [r.id, r.status]))}
          />
        </CardRow>
      )}
      {description && (
        <CardRow icon="note">
          {isLong(description) ? <Disclosure summary={t("calendar.form.description")}>{notes}</Disclosure> : notes}
        </CardRow>
      )}
      {(agents.length > 0 || goes || (lodi.offered && editable && !over)) && (
        <div className="cal-card__agents">
          {agents.length > 0 && (
            <CardRow icon="agent">
              <Faces label={t("calendar.agents")} who={agents} />
            </CardRow>
          )}
          {lodi.agent && lodi.meeting && (goes || (lodi.offered && editable && !over)) && (
            <LodiRow
              agent={lodi.agent}
              checked={goes}
              busy={busy}
              onChange={
                editable && !over && (goes || lodi.offered)
                  ? (on) =>
                      onPeople(
                        on
                          ? [...event.participants, lodi.agent as Actor]
                          : event.participants.filter((p) => !isActor(lodi.agent as Actor)(p)),
                      )
                  : undefined
              }
            />
          )}
        </div>
      )}
      {event.joinError && !over && (
        <Notice className="cal-card__notice" tone="warn" icon="alert">
          {errorText(t, new ApiError(409, event.joinError, "", {}))}
        </Notice>
      )}
      {mine && (
        <div className="cal-card__reply" aria-busy={busy}>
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
              if (!busy && next !== "needs_action" && next !== mine) onRespond(next);
            }}
          />
        </div>
      )}
    </section>
  );
}

/** "Lodi joins" of an outside meeting: a switch for who may change the event, else only said. */
export function LodiRow({
  agent,
  checked,
  busy = false,
  onChange,
}: {
  agent: Actor;
  checked: boolean;
  busy?: boolean;
  onChange?: (on: boolean) => void;
}) {
  const { t } = useTranslation();
  const actors = useActors();
  const words = t("calendar.joins", { name: actors.name(agent) });
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the switch inside is its control
    <label className="cal-card__row cal-card__lodi">
      <span className="cal-card__icon" aria-hidden="true">
        {actors.avatar(agent)}
      </span>
      <span className="cal-card__words">{words}</span>
      {onChange && <Switch aria-label={words} checked={checked} disabled={busy} onCheckedChange={onChange} />}
    </label>
  );
}

/** An event of the viewer's own Google Calendar, opened: when, where, and its page there, where it is changed. */
export function GoogleCard({ item, now }: { item: CalItem; now: Date }) {
  const { t, i18n } = useTranslation();
  return (
    <section className="cal-card" aria-label={item.title}>
      <CardHead title={item.title} />
      <CardRow icon="clock">
        {itemWhen(t, i18n.language, item, now)}
        {item.allDay && <small>{t("calendar.allDay")}</small>}
      </CardRow>
      <PlaceRow item={item} now={now} />
      {item.room && <PlaceRow item={{ ...item, location: item.room }} now={now} />}
      <CardRow icon={<Mark mark="google" size={18} />}>
        {item.url ? (
          <a className="ac-link" href={item.url} target="_blank" rel="noreferrer">
            {t("calendar.external.open")}
          </a>
        ) : (
          GOOGLE_CALENDAR.name
        )}
      </CardRow>
    </section>
  );
}

/** A reminder or a task due, opened: what it is, whose, and the one thing to do with it. */
export function ItemCard({ item, now, onCancel }: { item: CalItem; now: Date; onCancel?: () => void }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const actors = useActors();
  const { channel } = usePlace()({ channelId: item.target?.type === "conversation" ? item.target.channelId : null });
  const task = item.kind === "deadline";
  const owners = item.owners ?? (item.owner ? [item.owner] : []);
  const setBy = item.setBy && actors.name({ type: "person", id: item.setBy });
  return (
    <section className="cal-card" aria-label={item.title}>
      <CardHead
        title={task ? t("calendar.deadline", { number: item.issueNumber, title: item.title }) : inlineWords(item.title)}
        long={!task && isLong(item.title)}
        menu={
          onCancel && (
            <MenuItem icon="trash" onSelect={onCancel}>
              {t("calendar.cancelReminder")}
            </MenuItem>
          )
        }
      />
      <CardRow icon="clock">{itemWhen(t, i18n.language, item, now)}</CardRow>
      <CardRow
        icon={<Mark mark={itemMark(item)} size={18} />}
        end={
          task && (
            <Button asChild size="sm">
              <Link to="/org/$orgId/issues/$number" params={{ orgId: org.id, number: String(item.issueNumber) }}>
                {t("calendar.openIssue")}
              </Link>
            </Button>
          )
        }
      >
        {t(`calendar.mark.${task ? "task" : "reminder"}`)}
        {channel && (
          <small>{t("calendar.reminderPosted", { target: channel.dm ? channel.name : `#${channel.name}` })}</small>
        )}
        {setBy && <small>{t("calendar.reminderBy", { name: setBy })}</small>}
      </CardRow>
      {owners.length > 0 && (
        <CardRow icon={owners.every((o) => o.type === "agent") ? "agent" : "members"}>
          <Faces label={t("calendar.people")} who={owners} />
        </CardRow>
      )}
    </section>
  );
}
