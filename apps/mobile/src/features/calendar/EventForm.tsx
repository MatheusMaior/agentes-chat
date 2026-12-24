import {
  type Actor,
  type CalendarEvent,
  type Channel,
  type SeriesScope,
  useCalendarAction,
  useChannels,
  useDms,
} from "@agenteschat/client";
import {
  type EventFields,
  eventFields,
  eventPreset,
  eventPresets,
  eventRange,
  eventRule,
  moveEventStart,
  repeatEvent,
  saveEvent,
} from "@agenteschat/client/lib/calendar-form";
import { errorText } from "@agenteschat/client/lib/errors";
import { FIELD_LIMITS } from "@agenteschat/client/lib/field-limits";
import { formatWallTime, toYmd } from "@agenteschat/client/lib/format";
import { workDuration } from "@agenteschat/client/lib/long-work";
import { can } from "@agenteschat/client/lib/permissions";
import { rightHandOf } from "@agenteschat/client/lib/right-hand";
import { browserTimezone, zoneDisplayName } from "@agenteschat/client/lib/routines";
import { eventMeeting, LOCATION_MAX } from "@agenteschat/ui/meeting-link";
import { useLocalSearchParams } from "expo-router";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import {
  EmptyState,
  GROUPED_ROW,
  GroupedFooter,
  GroupedHeader,
  GroupedList,
  GroupedRow,
  type IconName,
  PressScale,
  SkeletonList,
  Text,
  useSystemText,
  useTheme,
  useToast,
} from "@/ui";
import { goBack, router } from "@/ui/navigation";
import { SPACE } from "@/ui/rhythm";
import { useCallsAvailable, useMeetingWays } from "../calls/queries";
import { ZoneSheet } from "../me/AccountPage";
import { HALF_HOURS, nextDays } from "../routines/rule";
import { chooseAction, NEXT_FIELD, SettingsPage, useUnsavedGuard } from "../settings/parts";
import { Face } from "../shared/Face";
import { LoadFailed } from "../shared/FirstUse";
import { useDirectory, useMeId } from "../shared/hooks";
import { pickOne } from "../shared/PickerSheet";
import { successHaptic } from "../shared/parts";
import { overLimit, TextArea } from "../shared/TextArea";
import { useListedEvent } from "./EventScreen";
import { useCallPlaces } from "./hooks";
import { KindIcon } from "./KindIcon";
import { dayOfYmd, isSeries, offersLodi, repeatWord, seriesOf, shortDate, whereText } from "./logic";
import { closePeoplePick, openPeoplePick, sameActor } from "./people-pick";

const DESCRIPTION_LIMIT = { max: FIELD_LIMITS.eventDescription };
const BACK = "/calendar";
/** The days the Data rows offer: from today (or the event's own day, earlier), four months ahead. */
const DAYS_AHEAD = 120;
/** A participant's face, filling the grouped row's leading column. */
const FACE = GROUPED_ROW.lead;
/** The icon of where it is held. */
const ICON = 22;

const daysBetween = (a: string, b: string) =>
  Math.round(((dayOfYmd(b)?.getTime() ?? 0) - (dayOfYmd(a)?.getTime() ?? 0)) / 86_400_000);

/** "Novo evento", pushed from the calendar's "+" (`?day=`: the day chosen under the month). */
export function NewEventRoute() {
  const { day } = useLocalSearchParams<{ day?: string }>();
  return <EventForm event={null} day={dayOfYmd(day) ?? new Date()} />;
}

/** "Editar evento", pushed from an event's page: the event read from the list's range (`key`, `from`, `to`). */
export function EditEventRoute() {
  const { t } = useTranslation();
  const { key, from, to } = useLocalSearchParams<{ key?: string; from?: string; to?: string }>();
  const { range, event } = useListedEvent(key, from, to);
  if (event) return <EventForm key={event.id} event={event} day={new Date(event.start)} />;
  return (
    <SettingsPage title={t("calendar.form.editTitle")}>
      {range.isLoading ? (
        <SkeletonList rows={3} />
      ) : range.isError ? (
        <LoadFailed onRetry={() => void range.refetch()} />
      ) : (
        <EmptyState size="panel" title={t("common.gone")} />
      )}
    </SettingsPage>
  );
}

/**
 * An event's title, when, where and who: a place or a pasted meeting link, or a call held in a channel (on a server
 * with calls); the rest folded. A Google Meet or Teams link this server can send the coordinator to brings its switch,
 * off at first. Edits and series choices use the same rules as the web.
 */
export function EventForm({ event, day }: { event: CalendarEvent | null; day: Date }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const toast = useToast();
  // The title in the size of a heading (20), the rest in the body's; both grow with the system's text size.
  const titleText = useSystemText("title3");
  const dir = useDirectory();
  const meId = useMeId();
  const { orgId, org } = useOrg();
  const action = useCalendarAction(orgId);
  // A new event starts on the next half hour of today, or at 09:00 on another day; 30 minutes long.
  const [fields, setFields] = useState(() => {
    const zone = browserTimezone() || (meId && dir.memberById.get(meId)?.timezone) || "UTC";
    if (event) return eventFields(event, zone);
    const now = new Date();
    const next = Math.ceil((now.getHours() * 60 + now.getMinutes() + 1) / 30) * 30;
    const minutes = toYmd(day) === toYmd(now) && next < 24 * 60 ? next : 9 * 60;
    const start = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, minutes);
    return eventFields({ start, end: new Date(start.getTime() + 30 * 60_000) }, zone);
  });
  const set = (patch: Partial<EventFields>) => setFields((prev) => ({ ...prev, ...patch }));
  const { title, location, description, allDay, startDay, endDay, startTime, endTime, people, callIn } = fields;
  const [showZone, setShowZone] = useState(false);
  const rule = eventRule(fields);
  // Folded unless the event already uses one of them.
  const [more, setMore] = useState(
    () => allDay || Boolean(description) || rule.timezone !== (browserTimezone() || rule.timezone),
  );
  const meeting = eventMeeting(location);
  const ways = useMeetingWays(meeting !== null);
  const calls = useCallsAvailable();
  const channels = useChannels(orgId).data;
  const dms = useDms(orgId).data;
  const placeOf = useCallPlaces();
  const lodi = rightHandOf(dir.agents);
  const isLodi = (who: Actor) => who.type === "agent" && who.id === lodi?.id;
  const lodiIn = people.some(isLodi);
  const lodiSwitch =
    lodi && !callIn && offersLodi({ location, allDay, ways, on: lodiIn, maySend: can(org, "bring_agents_out") })
      ? lodi
      : null;
  const { duration } = eventRange(fields);
  const ready =
    title.trim().length > 0 && duration > 0 && !overLimit(description, DESCRIPTION_LIMIT) && !action.isPending;
  const [opened] = useState(() => JSON.stringify(fields));
  const leave = useUnsavedGuard(JSON.stringify(fields) !== opened);
  useEffect(() => () => closePeoplePick(), []);

  const submit = () => {
    if (!ready) return;
    const { input, patch, changesRule } = saveEvent(fields, event, meId);
    const failed = (error: unknown) => toast({ title: errorText(t, error, locale), icon: "x" });
    const done = (words: string) => () => {
      successHaptic();
      toast({ title: words });
      leave();
      goBack(BACK);
    };
    if (!event) {
      action.mutate(
        { type: "create", input: { ...input, recurrence: "none" } },
        { onSuccess: done(t("calendar.form.created")), onError: failed },
      );
      return;
    }
    if (Object.keys(patch).length === 0) {
      leave();
      goBack(BACK);
      return;
    }
    const run = (scope?: SeriesScope) =>
      action.mutate(
        { type: "update", id: event.id, patch, ...(scope ? { series: seriesOf(event, scope) } : {}) },
        { onSuccess: done(t("calendar.saved")), onError: failed },
      );
    const scopes: SeriesScope[] = changesRule ? ["following", "all"] : ["this", "following", "all"];
    if (isSeries(event))
      chooseAction(
        t("calendar.series.editTitle"),
        scopes.map((scope) => ({
          label: t(`calendar.series.${scope}`),
          onPress: () => run(scope),
        })),
        t("common.cancel"),
      );
    else run();
  };

  // Each value from the app's list of choices (as a routine's day and time), the one in use checked.
  const choose = (heading: string, options: { label: string; checked: boolean; onPress: () => void }[]) =>
    void pickOne({
      title: heading,
      value: String(options.findIndex((o) => o.checked)),
      options: options.map((o, i) => ({ key: String(i), label: o.label })),
    }).then((key) => {
      if (key !== null) options[Number(key)]?.onPress();
    });
  const dayWord = (ymd: string) => shortDate(locale, dayOfYmd(ymd) ?? new Date());
  const hourWord = (hhmm: string) => formatWallTime(locale, hhmm);
  const dayList = (from: string, current: string) => {
    const today = toYmd(new Date());
    const first = from < today ? from : today;
    const list = nextDays(dayOfYmd(first) ?? new Date(), DAYS_AHEAD + daysBetween(first, today));
    return list.includes(current) ? list : [...list, current].sort();
  };
  const pickStartDay = () =>
    choose(
      t("calendar.form.startDate"),
      dayList(startDay, startDay).map((ymd) => ({
        label: dayWord(ymd),
        checked: ymd === startDay,
        onPress: () => setFields(moveEventStart(fields, { startDay: ymd })),
      })),
    );
  const pickEndDay = () =>
    choose(
      t("calendar.form.endDate"),
      dayList(startDay, endDay)
        .filter((ymd) => ymd >= startDay)
        .map((ymd) => ({ label: dayWord(ymd), checked: ymd === endDay, onPress: () => set({ endDay: ymd }) })),
    );
  const timeList = (current: string) => (HALF_HOURS.includes(current) ? HALF_HOURS : [...HALF_HOURS, current].sort());
  const pickStartTime = () =>
    choose(
      t("calendar.form.startTime"),
      timeList(startTime).map((hhmm) => ({
        label: hourWord(hhmm),
        checked: hhmm === startTime,
        onPress: () => setFields(moveEventStart(fields, { startTime: hhmm })),
      })),
    );
  const pickEndTime = () =>
    choose(
      t("calendar.form.endTime"),
      timeList(endTime).map((hhmm) => ({
        label: hourWord(hhmm),
        checked: hhmm === endTime,
        onPress: () => set({ endTime: hhmm }),
      })),
    );
  const preset = eventPreset(rule);
  const pickRepeat = () =>
    choose(
      t("mobile.calendar.repeats"),
      eventPresets.map((p) => ({
        label: repeatWord(t, locale, repeatEvent(rule, p)),
        checked: preset === p,
        onPress: () => set({ rule: repeatEvent(rule, p) }),
      })),
    );
  const addPeople = () => {
    openPeoplePick({ value: people, organizer: event?.createdBy, apply: (people) => set({ people }) });
    router.push("/calendar/people" as never);
  };
  const pickCall = async () => {
    const icon = (ch: Channel): IconName => (ch.voice ? "sound" : ch.visibility === "private" ? "lock" : "hash");
    const picked = await pickOne({
      title: t("mobile.calendar.callInChannel"),
      value: callIn,
      options: [
        ...(channels ?? [])
          .filter((ch) => ch.isMember && ch.can?.post !== false)
          .map((ch) => ({ key: ch.id, label: ch.name, leading: { kind: "icon" as const, name: icon(ch) } })),
        ...(dms ?? []).map((dm) => ({
          key: dm.channelId,
          label: dm.with.name,
          leading:
            dm.with.type === "agent"
              ? { kind: "agent" as const, agentId: dm.with.id }
              : { kind: "person" as const, userId: dm.with.id },
        })),
      ],
    });
    if (picked) set({ callIn: picked });
  };
  const nameOf = (who: Actor) => dir.nameOf(who);
  const zone = rule.timezone;
  const override = event?.seriesId && event.seriesId !== event.id;

  const startChips: WhenChip[] = [
    { key: "day", label: dayWord(startDay), onPress: pickStartDay },
    ...(allDay ? [] : [{ key: "time", label: hourWord(startTime), onPress: pickStartTime }]),
  ];
  const endChips: WhenChip[] = [
    { key: "day", label: dayWord(endDay), onPress: pickEndDay },
    ...(allDay ? [] : [{ key: "time", label: hourWord(endTime), onPress: pickEndTime }]),
  ];

  return (
    <SettingsPage
      title={event ? t("calendar.form.editTitle") : t("calendar.new")}
      action={{
        label: event ? t("calendar.form.save") : t("mobile.routines.create"),
        disabled: !ready,
        onPress: submit,
      }}
      locked={action.isPending}
      toolbar
    >
      <View style={styles.fields}>
        <GroupedList>
          <TextArea
            key="title"
            value={title}
            onChangeText={(title) => set({ title })}
            placeholder={t("calendar.form.title")}
            accessibilityLabel={t("calendar.form.title")}
            multiline={false}
            minHeight={52}
            maxLength={200}
            style={[styles.inGroup, titleText]}
            {...NEXT_FIELD}
          />
        </GroupedList>
        <View>
          <GroupedList>
            <WhenRow key="start" label={t("mobile.calendar.starts")} chips={startChips} />
            <WhenRow key="end" label={t("mobile.calendar.ends")} chips={endChips} />
            {override ? null : (
              <GroupedRow
                key="repeat"
                label={t("mobile.calendar.repeats")}
                value={repeatWord(t, locale, rule)}
                menu
                onPress={pickRepeat}
              />
            )}
          </GroupedList>
          {duration <= 0 ? (
            <GroupedFooter>{t("calendar.form.timeInvalid")}</GroupedFooter>
          ) : allDay ? null : (
            <GroupedFooter>{workDuration(t, duration)}</GroupedFooter>
          )}
        </View>
        <GroupedList>
          {callIn ? (
            <GroupedRow
              key="call"
              leading={<KindIcon kind="call" size={ICON} />}
              label={whereText(t, "call", null, placeOf(callIn))}
              labelLines={2}
              remove={{
                label: t("common.removeName", { name: whereText(t, "call", null, placeOf(callIn)) }),
                onPress: () => set({ callIn: null }),
              }}
            />
          ) : null}
          {callIn && !location ? null : (
            <View key="location" style={styles.place}>
              {meeting ? (
                <View style={styles.placeMark}>
                  <KindIcon kind={meeting.platform} size={ICON} />
                </View>
              ) : null}
              <View style={styles.placeField}>
                <TextArea
                  value={location}
                  onChangeText={(location) => set({ location })}
                  placeholder={t("calendar.form.location")}
                  accessibilityLabel={t("calendar.form.location")}
                  multiline={false}
                  minHeight={48}
                  maxLength={LOCATION_MAX}
                  autoCapitalize="none"
                  style={[styles.inGroup, meeting && styles.afterMark]}
                  {...NEXT_FIELD}
                />
              </View>
            </View>
          )}
          {calls && !callIn && !meeting ? (
            <GroupedRow
              key="pickCall"
              accent
              label={t("mobile.calendar.callInChannel")}
              onPress={() => void pickCall()}
            />
          ) : null}
        </GroupedList>
        <View>
          <GroupedHeader>{t("calendar.form.participants")}</GroupedHeader>
          <GroupedList>
            {people
              .filter((p) => !lodiSwitch || !isLodi(p))
              .map((p) => (
                <GroupedRow
                  key={`${p.type}:${p.id}`}
                  leading={<Face who={p} size={FACE} live={false} />}
                  label={nameOf(p)}
                  remove={{
                    label: t("common.removeName", { name: nameOf(p) }),
                    onPress: () => set({ people: people.filter((x) => !sameActor(x, p)) }),
                  }}
                />
              ))}
            <GroupedRow key="add" accent label={t("mobile.calendar.addPeople")} onPress={addPeople} />
            {lodiSwitch ? (
              <GroupedRow
                key="lodi"
                leading={<Face who={{ type: "agent", id: lodiSwitch.id }} size={FACE} live={false} />}
                label={t("mobile.calendar.lodiJoins", { name: lodiSwitch.name })}
                toggle={lodiIn}
                onPress={() =>
                  set({
                    people: lodiIn
                      ? people.filter((p) => !isLodi(p))
                      : [...people, { type: "agent", id: lodiSwitch.id }],
                  })
                }
              />
            ) : null}
          </GroupedList>
        </View>
        {more ? (
          <GroupedList>
            <GroupedRow
              key="allDay"
              label={t("calendar.form.allDay")}
              toggle={allDay}
              onPress={() => set({ allDay: !allDay })}
            />
            <GroupedRow
              key="timezone"
              label={t("recurrence.timezone")}
              value={zoneDisplayName(zone, locale) ?? zone}
              menu
              onPress={() => setShowZone(true)}
            />
            <TextArea
              key="description"
              value={description}
              onChangeText={(description) => set({ description })}
              placeholder={t("calendar.form.description")}
              accessibilityLabel={t("calendar.form.description")}
              minHeight={96}
              limit={DESCRIPTION_LIMIT}
              style={styles.inGroup}
            />
          </GroupedList>
        ) : (
          <GroupedList>
            <GroupedRow key="more" accent label={t("common.more")} onPress={() => setMore(true)} />
          </GroupedList>
        )}
      </View>
      <ZoneSheet
        open={showZone}
        title={t("recurrence.timezone")}
        value={zone}
        onClose={() => setShowZone(false)}
        onPick={(timezone) => {
          set({ rule: { ...rule, timezone } });
          setShowZone(false);
        }}
      />
    </SettingsPage>
  );
}

interface WhenChip {
  key: string;
  label: string;
  onPress: () => void;
}

/**
 * "Começa" or "Termina" as a row of its group: the label, then its day and its hour as value chips on the plate, as
 * the system's date rows show them; each chip opens its own list of choices.
 */
function WhenRow({ label, chips }: { label: string; chips: readonly WhenChip[] }) {
  const { colors: c } = useTheme();
  return (
    <View style={styles.when}>
      <Text variant="body" style={styles.whenLabel}>
        {label}
      </Text>
      <View style={styles.chips}>
        {chips.map((chip) => (
          <PressScale
            key={chip.key}
            fill={false}
            haptic={false}
            onPress={chip.onPress}
            accessibilityRole="button"
            accessibilityLabel={`${label}, ${chip.label}`}
            style={[styles.chip, { backgroundColor: c.plate }]}
            contentStyle={styles.chipIn}
          >
            <Text variant="body" style={styles.digits}>
              {chip.label}
            </Text>
          </PressScale>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  // Under the page's own 4 pt top: the groups 8 under the bar, 12 apart.
  fields: { paddingTop: SPACE[1], gap: SPACE[3] },
  // The mark of the service a pasted link opens, before the field: the rows' own side.
  place: { flexDirection: "row", alignItems: "center" },
  placeField: { flex: 1, minWidth: 0 },
  placeMark: { paddingStart: GROUPED_ROW.padX },
  afterMark: { paddingStart: SPACE[3] },
  // A field as a row of its group: the row's own sides, no border, fill or corners of its own.
  inGroup: { borderRadius: 0, borderWidth: 0, backgroundColor: "transparent", paddingHorizontal: GROUPED_ROW.padX },
  // A row's height and sides, the chips at its end.
  when: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
    minHeight: GROUPED_ROW.minHeight,
    paddingHorizontal: GROUPED_ROW.padX,
    paddingVertical: 8,
  },
  whenLabel: { flexGrow: 1, flexShrink: 0 },
  chips: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8, maxWidth: "100%" },
  chip: { maxWidth: "100%", borderRadius: 8, borderCurve: "continuous" },
  chipIn: { paddingHorizontal: 11, paddingVertical: 6 },
  digits: { fontVariant: ["tabular-nums"] },
});
