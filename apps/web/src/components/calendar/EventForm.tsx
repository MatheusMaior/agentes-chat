import { type Actor, type CalendarEvent, useCallsAvailable, useChannels, useDms } from "@agenteschat/client";
import { itemWhen } from "@agenteschat/client/lib/calendar";
import {
  type EventDraft,
  type EventFields,
  type EventSave,
  eventFields,
  eventRange,
  eventRule,
  moveEventStart,
  saveEvent,
} from "@agenteschat/client/lib/calendar-form";
import { MEETING_PLATFORMS } from "@agenteschat/client/lib/call-card";
import { FIELD_LIMITS } from "@agenteschat/client/lib/field-limits";
import { dateOnly } from "@agenteschat/client/lib/format";
import { workDuration } from "@agenteschat/client/lib/long-work";
import { browserTimezone } from "@agenteschat/client/lib/routines";
import {
  Button,
  ChipField,
  CloseButton,
  DatePicker,
  Dialog,
  Field,
  Icon,
  Locked,
  overLimit,
  PHONE_QUERY,
  SearchSelect,
  Switch,
  Textarea,
  TimeSelect,
  useMatchMedia,
} from "@agenteschat/ui";
import { eventMeeting, LOCATION_MAX } from "@agenteschat/ui/meeting-link";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { actorFromKey, actorKey, useActors } from "@/components/actors";
import { type PickKey, useMemberRows } from "@/components/MemberPicker";
import { useOrg } from "@/components/org-context";
import { ZoneSelect } from "@/components/ZoneSelect";
import { useEdited } from "@/hooks/useEdited";
import { useTextLimit } from "@/hooks/useTextLimit";
import { ruleSentence } from "@/lib/recurrence";
import { CardRow, isActor, LodiRow, useLodi } from "./EventCard";
import { CustomRepeatDialog, EventRepeat } from "./EventRepeat";
import { Mark, usePlace } from "./Mark";

type Change = (patch: Partial<EventFields>) => void;

function Guests({
  organizer,
  people,
  kept,
  onChange,
}: {
  organizer: Actor;
  people: Actor[];
  /** Lodi, while its own line says whether it goes. */
  kept: Actor | null;
  onChange: (people: Actor[]) => void;
}) {
  const { t } = useTranslation();
  const actors = useActors();
  const shown = kept ? people.filter((p) => !isActor(kept)(p)) : people;
  const picked = new Set(shown.map((p) => actorKey(p) as PickKey));
  const out = new Set([organizer, ...(kept ? [kept] : [])].map((a) => actorKey(a) as PickKey));
  const rows = useMemberRows("", out, picked, { me: true });
  const remove = (key: string) => onChange(people.filter((p) => actorKey(p) !== key));
  return (
    <CardRow icon="members">
      <label className="ac-visually-hidden" htmlFor="ev-guests">
        {t("calendar.form.participants")}
      </label>
      <ChipField
        id="ev-guests"
        className="cal-form__guests"
        tokens={shown.map((person) => ({
          key: actorKey(person),
          label: actors.name(person),
          leading: actors.avatar(person),
          removeLabel: t("common.removeName", { name: actors.name(person) }),
        }))}
        options={rows.map((row) => ({
          value: row.key,
          label: row.name,
          description: row.sub,
          words: row.sub,
          leading: actors.avatar({ type: row.kind, id: row.id }, "sm"),
          picked: picked.has(row.key),
        }))}
        listLabel={t("calendar.form.participantsSearch")}
        placeholder={t("calendar.form.participantsSearch")}
        morePlaceholder={t("calendar.form.addGuest")}
        empty={(q) => (q ? t("common.noMatch", { q }) : t("aiHub.detail.nobody"))}
        onPick={({ value, picked }) => {
          if (picked) return remove(value);
          const person = actorFromKey(value);
          if (person) onChange([...people, person]);
        }}
        onRemove={remove}
      />
    </CardRow>
  );
}

/** Its days and times, all day, how it repeats and whose clock it is on: folded under the words that say them. */
function When({
  fields,
  duration,
  single,
  onChange,
}: {
  fields: EventFields;
  duration: number;
  /** One date taken out of its series: it can't repeat. */
  single: boolean;
  onChange: (next: EventFields) => void;
}) {
  const { t, i18n } = useTranslation();
  const phone = useMatchMedia(PHONE_QUERY);
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState(false);
  const { allDay, startDay, startTime, endDay, endTime } = fields;
  const rule = eventRule(fields);
  const wall = (day: string, time: string) => {
    const [h = 0, m = 0] = time.split(":").map(Number);
    const d = dateOnly(day);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, m);
  };
  const start = wall(startDay, allDay ? "00:00" : startTime);
  const end = allDay ? new Date(wall(endDay, "00:00").getTime() + 86_400_000) : wall(endDay, endTime);
  const invalid = duration <= 0;
  const date = {
    locale: i18n.language,
    short: phone,
    labels: {
      previousMonth: t("common.previousMonth"),
      nextMonth: t("common.nextMonth"),
      choose: t("common.chooseDate"),
    },
  };
  return (
    <>
      <Button
        variant="bare"
        className="cal-card__row cal-form__summary"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <span className="cal-card__icon" aria-hidden="true">
          <Icon name="clock" size={18} tone="muted" />
        </span>
        <span className="cal-card__words">
          {invalid ? (
            <span className="ac-field__error">{t("calendar.form.timeInvalid")}</span>
          ) : (
            itemWhen(t, i18n.language, { kind: "event", allDay, start, end }, new Date())
          )}
          {rule.freq !== "once" && (
            <small>{ruleSentence(t, i18n.language, { ...rule, times: [] }, new Date(), false)}</small>
          )}
        </span>
        <Icon name="chevronDown" size={14} tone="muted" className="cal-form__chev" />
      </Button>
      {open && (
        <div className="cal-form__when">
          <div className="cal-form__times" data-allday={allDay || undefined}>
            <label className="ac-field__label cal-form__label" htmlFor="ev-sd">
              {t("calendar.form.startTime")}
            </label>
            <DatePicker
              {...date}
              id="ev-sd"
              aria-label={t("calendar.form.startDate")}
              value={startDay}
              onChange={(day) => onChange(moveEventStart(fields, { startDay: day }))}
            />
            {!allDay && (
              <TimeSelect
                id="ev-st"
                aria-label={t("calendar.form.startTime")}
                value={startTime}
                onChange={(time) => onChange(moveEventStart(fields, { startTime: time }))}
              />
            )}
            <label className="ac-field__label cal-form__label" htmlFor="ev-ed">
              {t("calendar.form.endTime")}
            </label>
            <DatePicker
              {...date}
              id="ev-ed"
              aria-label={t("calendar.form.endDate")}
              min={startDay}
              value={endDay}
              onChange={(day) => onChange({ ...fields, endDay: day })}
            />
            {!allDay && (
              <TimeSelect
                id="ev-et"
                aria-label={t("calendar.form.endTime")}
                value={endTime}
                onChange={(time) => onChange({ ...fields, endTime: time })}
              />
            )}
          </div>
          <div className="cal-form__allday">
            <label htmlFor="ev-allday">
              <Switch id="ev-allday" checked={allDay} onCheckedChange={(v) => onChange({ ...fields, allDay: v })} />
              {t("calendar.form.allDay")}
            </label>
            <span aria-live="polite" className="small muted tabular">
              {!allDay && !invalid && workDuration(t, duration)}
            </span>
          </div>
          {!single && (
            <EventRepeat
              rule={rule}
              onChange={(rule) => onChange({ ...fields, rule })}
              onCustomize={() => setCustom(true)}
            />
          )}
          <Field label={t("recurrence.timezone")} id="ev-zone">
            <ZoneSelect
              value={rule.timezone}
              onChange={(timezone) => onChange({ ...fields, rule: { ...rule, timezone } })}
            />
          </Field>
        </div>
      )}
      {custom && (
        <CustomRepeatDialog
          initial={rule}
          allDay={allDay}
          onClose={() => setCustom(false)}
          onApply={(rule) => {
            onChange({ ...fields, rule });
            setCustom(false);
          }}
        />
      )}
    </>
  );
}

/** A call in a channel, or a place typed or a link pasted, whose mark comes by itself. */
function Where({ fields, onChange }: { fields: EventFields; onChange: Change }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const actors = useActors();
  const place = usePlace();
  const calls = useCallsAvailable(org.id);
  const channels = useChannels(org.id);
  const dms = useDms(org.id);
  const { callIn, location } = fields;
  const meeting = eventMeeting(location);
  const input = useRef<HTMLInputElement>(null);
  if (callIn)
    return (
      <CardRow
        icon={place({ channelId: callIn }).channel?.voice ? "volume" : <Mark mark="call" size={18} />}
        end={<CloseButton label={t("calendar.form.noCall")} onClick={() => onChange({ callIn: null })} />}
      >
        {place({ call: true, channelId: callIn }).text}
      </CardRow>
    );
  const options = [
    ...(channels.data ?? [])
      .filter((c) => c.isMember)
      .map((c) => ({
        value: c.id,
        label: c.name,
        leading: <Icon name={c.voice ? "volume" : c.visibility === "private" ? "lock" : "channel"} size={16} />,
      })),
    ...(dms.data ?? []).map((d) => ({ value: d.channelId, label: d.with.name, leading: actors.avatar(d.with) })),
  ];
  return (
    <CardRow
      icon={meeting ? <Mark mark={meeting.platform} size={18} /> : /^https?:/i.test(location) ? "link" : "pin"}
      end={
        calls &&
        !location && (
          <SearchSelect
            size="sm"
            className="cal-form__call"
            aria-label={t("calendar.form.callIn")}
            value={undefined}
            options={options}
            onValueChange={(channelId) => onChange({ callIn: channelId })}
            renderValue={() => <Icon name="call" size={18} />}
            labels={{
              search: t("calendar.form.callIn"),
              searchPlaceholder: t("calendar.form.callIn"),
              list: t("calendar.form.callIn"),
            }}
          />
        )
      }
    >
      <input
        ref={input}
        className="cal-form__input"
        aria-label={
          meeting
            ? `${t("calendar.form.location")}, ${MEETING_PLATFORMS[meeting.platform].name}`
            : t("calendar.form.location")
        }
        maxLength={LOCATION_MAX}
        value={location}
        onChange={(e) => onChange({ location: e.target.value })}
        placeholder={t("calendar.form.locationPlaceholder")}
        dir="auto"
      />
    </CardRow>
  );
}

/** One small card to create or change an event: its name, when, where, who. */
export function EventForm({
  initial,
  onClose,
  onSave,
  saving,
}: {
  initial: EventDraft | CalendarEvent;
  onClose: () => void;
  onSave: (save: EventSave) => void;
  saving: boolean;
}) {
  const { t } = useTranslation();
  const { me } = useOrg();
  const phone = useMatchMedia(PHONE_QUERY);
  const titleInput = useRef<HTMLInputElement>(null);
  const event = "id" in initial ? initial : null;
  const [fields, setFields] = useState(() => eventFields(initial, browserTimezone() ?? "UTC"));
  const [noted, setNoted] = useState(Boolean(event?.description));
  const { title, location, description, people } = fields;
  const { duration } = eventRange(fields);
  const unsaved = useEdited(true, fields);
  const limit = useTextLimit(FIELD_LIMITS.eventDescription);
  const set: Change = (patch) => setFields((prev) => ({ ...prev, ...patch }));
  const lodi = useLodi(fields.callIn ? null : location);
  const goes = Boolean(lodi.agent && people.some(isActor(lodi.agent)));
  const lodiRow = lodi.agent && lodi.meeting && (lodi.offered || goes) ? lodi.agent : null;
  const ready = !!title.trim() && duration > 0 && !overLimit(description, limit) && !saving;
  const name = event ? t("calendar.form.editTitle") : t("calendar.new");
  return (
    <Dialog
      open
      bare
      onOpenChange={(o) => !o && onClose()}
      title={name}
      className="cal-form"
      scrimClassName="cal-form__scrim"
      initialFocus={phone || event ? undefined : titleInput}
      unsaved={unsaved}
    >
      <form
        className="cal-card"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) onSave(saveEvent(fields, event, me.user.id));
        }}
      >
        <Locked when={saving}>
          <div className="cal-card__head">
            <input
              ref={titleInput}
              className="cal-form__input cal-form__title"
              aria-label={t("calendar.form.title")}
              maxLength={200}
              value={title}
              onChange={(e) => set({ title: e.target.value })}
              placeholder={t("calendar.form.title")}
              dir="auto"
            />
            <CloseButton className="cal-card__more" onClick={onClose} />
          </div>
          <When
            fields={fields}
            duration={duration}
            single={Boolean(event?.seriesId && event.seriesId !== event.id)}
            onChange={setFields}
          />
          <Where fields={fields} onChange={set} />
          <Guests
            organizer={event?.createdBy ?? { type: "person", id: me.user.id }}
            people={people}
            kept={lodiRow}
            onChange={(people) => set({ people })}
          />
          {noted ? (
            <CardRow icon="note">
              <Textarea
                autoGrow
                autoFocus={!event?.description}
                rows={2}
                aria-label={t("calendar.form.description")}
                limit={limit}
                value={description}
                onChange={(e) => set({ description: e.target.value })}
              />
            </CardRow>
          ) : (
            <Button variant="bare" className="cal-card__row cal-form__add" onClick={() => setNoted(true)}>
              <span className="cal-card__icon" aria-hidden="true">
                <Icon name="note" size={18} />
              </span>
              {t("calendar.form.addDescription")}
            </Button>
          )}
          {lodiRow && (
            <div className="cal-card__agents">
              <LodiRow
                agent={lodiRow}
                checked={goes}
                onChange={(on) =>
                  set({ people: on ? [...people, lodiRow] : people.filter((p) => !isActor(lodiRow)(p)) })
                }
              />
            </div>
          )}
        </Locked>
        <Button type="submit" variant="primary" className="cal-form__save" disabled={!ready} loading={saving}>
          {t("calendar.form.save")}
        </Button>
      </form>
    </Dialog>
  );
}
