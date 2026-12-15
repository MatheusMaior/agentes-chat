import type { Actor, CalendarEvent } from "@agenteschat/client";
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
import { FIELD_LIMITS } from "@agenteschat/client/lib/field-limits";
import { workDuration } from "@agenteschat/client/lib/long-work";
import {
  Button,
  ChipField,
  DatePicker,
  Dialog,
  DialogBody,
  DialogFooter,
  Field,
  Input,
  Locked,
  overLimit,
  PHONE_QUERY,
  Switch,
  Textarea,
  TimeSelect,
  useMatchMedia,
} from "@agenteschat/ui";
import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { actorFromKey, actorKey, useActors } from "@/components/actors";
import { type PickKey, useMemberRows } from "@/components/MemberPicker";
import { useOrg } from "@/components/org-context";
import { ZoneSelect } from "@/components/ZoneSelect";
import { useEdited } from "@/hooks/useEdited";
import { useTextLimit } from "@/hooks/useTextLimit";
import { CustomRepeatDialog, EventRepeat } from "./EventRepeat";

function Guests({
  organizer,
  people,
  onChange,
}: {
  organizer: Actor;
  people: Actor[];
  onChange: (people: Actor[]) => void;
}) {
  const { t } = useTranslation();
  const actors = useActors();
  const picked = new Set(people.map((p) => actorKey(p) as PickKey));
  const rows = useMemberRows("", new Set([actorKey(organizer) as PickKey]), picked, { me: true });
  const remove = (key: string) => onChange(people.filter((p) => actorKey(p) !== key));
  return (
    <Field label={t("calendar.form.participants")} id="ev-guests">
      <ChipField
        tokens={people.map((person) => ({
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
        empty={() => t("calendar.form.participantsEmpty")}
        onPick={({ value, picked }) => {
          if (picked) return remove(value);
          const person = actorFromKey(value);
          if (person) onChange([...people, person]);
        }}
        onRemove={remove}
      />
    </Field>
  );
}

/** Start and end stay aligned, even when the event spans two dates. */
function Schedule({
  fields,
  onChange,
  duration,
}: {
  fields: EventFields;
  onChange: (next: EventFields) => void;
  duration: number;
}) {
  const { t, i18n } = useTranslation();
  const phone = useMatchMedia(PHONE_QUERY);
  const { allDay, startDay, startTime, endDay, endTime } = fields;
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
    <div className="cal-form__schedule">
      <div className="cal-form__when" data-allday={allDay || undefined}>
        <label className="ac-field__label" htmlFor="ev-sd">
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
        <label className="ac-field__label" htmlFor="ev-ed">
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
      <div className="cal-form__options">
        <label className="cal-form__switch" htmlFor="ev-allday">
          <Switch id="ev-allday" checked={allDay} onCheckedChange={(v) => onChange({ ...fields, allDay: v })} />
          {t("calendar.form.allDay")}
        </label>
        <span aria-live="polite" className="small muted tabular">
          {duration <= 0 ? (
            <span className="ac-field__error">{t("calendar.form.timeInvalid")}</span>
          ) : (
            !allDay && workDuration(t, duration)
          )}
        </span>
      </div>
    </div>
  );
}

/** A newly revealed field can sit partly behind the footer on a short screen. */
function focusDetail(input: HTMLInputElement | HTMLTextAreaElement | null) {
  input?.focus({ preventScroll: true });
  input?.scrollIntoView?.({ block: "center" });
}

export function EventDialog({
  initial,
  viewZone,
  onClose,
  onSave,
  saving,
}: {
  initial: EventDraft | CalendarEvent;
  viewZone: string;
  onClose: () => void;
  onSave: (save: EventSave) => void;
  saving: boolean;
}) {
  const { t } = useTranslation();
  const { me } = useOrg();
  const phone = useMatchMedia(PHONE_QUERY);
  const titleInput = useRef<HTMLInputElement>(null);
  const event = "id" in initial ? initial : null;
  const [fields, setFields] = useState(() => eventFields(initial, viewZone));
  const [custom, setCustom] = useState(false);
  const [showLocation, setShowLocation] = useState(Boolean(event?.location));
  const [showDescription, setShowDescription] = useState(Boolean(event?.description));
  const locationInput = useRef<HTMLInputElement>(null);
  const descriptionInput = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    if (showLocation && !event?.location) focusDetail(locationInput.current);
  }, [showLocation, event?.location]);
  useLayoutEffect(() => {
    if (showDescription && !event?.description) focusDetail(descriptionInput.current);
  }, [showDescription, event?.description]);
  const { title, allDay, location, description, people } = fields;
  const rule = eventRule(fields);
  const { duration } = eventRange(fields);
  const unsaved = useEdited(true, fields);
  const descriptionLimit = useTextLimit(FIELD_LIMITS.eventDescription);
  const ready = !!title.trim() && duration > 0 && !overLimit(description, descriptionLimit) && !saving;
  const set = (patch: Partial<EventFields>) => setFields((prev) => ({ ...prev, ...patch }));
  const override = event?.seriesId && event.seriesId !== event.id;
  return (
    <>
      <Dialog
        open
        onOpenChange={(o) => !o && onClose()}
        title={event ? t("calendar.form.editTitle") : t("calendar.new")}
        initialFocus={phone || event ? undefined : titleInput}
        unsaved={unsaved}
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (ready) onSave(saveEvent(fields, event, me.user.id));
          }}
        >
          <Locked when={saving}>
            <DialogBody>
              <Field label={t("calendar.form.title")} id="ev-title">
                <Input
                  ref={titleInput}
                  maxLength={200}
                  value={title}
                  onChange={(e) => set({ title: e.target.value })}
                  placeholder={t("calendar.form.titlePlaceholder")}
                />
              </Field>
              <Schedule fields={fields} onChange={setFields} duration={duration} />
              <div className="cal-form__repeat">
                {!override && (
                  <EventRepeat rule={rule} onChange={(rule) => set({ rule })} onCustomize={() => setCustom(true)} />
                )}
                <Field label={t("recurrence.timezone")} id="ev-zone">
                  <ZoneSelect value={rule.timezone} onChange={(timezone) => set({ rule: { ...rule, timezone } })} />
                </Field>
              </div>
              <Guests
                organizer={event?.createdBy ?? { type: "person", id: me.user.id }}
                people={people}
                onChange={(people) => set({ people })}
              />
              {showLocation && (
                <Field label={t("calendar.form.location")} id="ev-loc">
                  <Input
                    ref={locationInput}
                    maxLength={300}
                    value={location}
                    onChange={(e) => set({ location: e.target.value })}
                    placeholder={t("calendar.form.locationPlaceholder")}
                  />
                </Field>
              )}
              {showDescription && (
                <Field label={t("calendar.form.description")} id="ev-desc">
                  <Textarea
                    ref={descriptionInput}
                    autoGrow
                    rows={2}
                    limit={descriptionLimit}
                    value={description}
                    onChange={(e) => set({ description: e.target.value })}
                  />
                </Field>
              )}
              {(!showLocation || !showDescription) && (
                <div className="ac-acts cal-form__extras">
                  {!showLocation && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      icon="link"
                      wrap
                      onClick={() => setShowLocation(true)}
                    >
                      {t("calendar.form.addLocation")}
                    </Button>
                  )}
                  {!showDescription && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      icon="note"
                      wrap
                      onClick={() => setShowDescription(true)}
                    >
                      {t("calendar.form.addDescription")}
                    </Button>
                  )}
                </div>
              )}
            </DialogBody>
          </Locked>
          <DialogFooter>
            <Button type="button" onClick={onClose}>
              {t("calendar.form.cancel")}
            </Button>
            <Button type="submit" variant="primary" disabled={!ready} loading={saving}>
              {event ? t("calendar.form.save") : t("calendar.form.create")}
            </Button>
          </DialogFooter>
        </form>
      </Dialog>
      {custom && (
        <CustomRepeatDialog
          initial={rule}
          allDay={allDay}
          onClose={() => setCustom(false)}
          onApply={(rule) => {
            set({ rule });
            setCustom(false);
          }}
        />
      )}
    </>
  );
}
