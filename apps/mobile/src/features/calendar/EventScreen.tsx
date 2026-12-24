import {
  type Actor,
  ApiError,
  type SeriesScope,
  useCalendar,
  useCalendarAction,
  useChannels,
  useIssues,
} from "@agenteschat/client";
import {
  canEditEvent,
  eventLink,
  eventZoneNote,
  mayJoin,
  myRsvp,
  type RsvpStatus,
  startOfDay,
} from "@agenteschat/client/lib/calendar";
import { itemKind } from "@agenteschat/client/lib/calendar-kind";
import { errorText } from "@agenteschat/client/lib/errors";
import { joinNames, toYmd } from "@agenteschat/client/lib/format";
import { can } from "@agenteschat/client/lib/permissions";
import { rightHandOf } from "@agenteschat/client/lib/right-hand";
import { browserTimezone } from "@agenteschat/client/lib/routines";
import { eventMeeting } from "@agenteschat/ui/meeting-link";
import { useLocalSearchParams } from "expo-router";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import {
  Button,
  EmptyState,
  GROUPED_ROW,
  GroupedHeader,
  GroupedList,
  GroupedRow,
  Icon,
  Segmented,
  SkeletonList,
  Text,
  useToast,
} from "@/ui";
import { goBack, router } from "@/ui/navigation";
import { SPACE } from "@/ui/rhythm";
import { useMeetingWays } from "../calls/queries";
import { chatHref } from "../links/logic";
import { openLink } from "../links/open-link";
import { fromApiRule } from "../routines/rule";
import { chooseAction, SettingsPage } from "../settings/parts";
import { Face } from "../shared/Face";
import { LoadFailed } from "../shared/FirstUse";
import { useDirectory, useMeId, useNow, useOrgId } from "../shared/hooks";
import { useCallPlaces, useJoin, useWhoIsIn } from "./hooks";
import { KindIcon } from "./KindIcon";
import { eventsByKey, eventWhen, isSeries, offersLodi, readRange, repeatWord, seriesOf, whereText } from "./logic";

/** A participant's face, filling the grouped row's leading column; the icons stand in the middle of it. */
const FACE = GROUPED_ROW.lead;
const ICON = 22;
const BACK = "/calendar";

/**
 * The event of a list's key, read from the same range the list read (`from`, `to`: the calendar's own read, passed in
 * the route), so both stay one cache; without them, the range the calendar reads for today.
 */
export function useListedEvent(key: string | undefined, from: string | undefined, to: string | undefined) {
  const orgId = useOrgId();
  const bounds = from && to ? { from, to } : readRange(new Date());
  const range = useCalendar(orgId, bounds.from, bounds.to);
  const event = key ? eventsByKey(range.data).get(key) : undefined;
  return { range, event, bounds };
}

/** The route's own words for the list's read: the event's key and the range it came from. */
export const listedParams = (key: string, from: string, to: string) =>
  `key=${encodeURIComponent(key)}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;

/**
 * An event, pushed from the calendar's list: its title and organizer on top; when it is and how it repeats; where it is
 * held with who is in the call, and Join; "Are you going?" for who is invited (the answer saved at once); who else
 * takes part, each person's answer in its color, and the switch that sends the coordinator to an outside meeting; the
 * description; the task or the conversation it belongs to. The bar's menu has Edit (the form of Novo evento, filled in)
 * and Delete, asked first. A change of a recurring event asks which occurrences it reaches, in the app's own menu.
 */
export function EventScreen() {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const toast = useToast();
  const { orgId, org } = useOrg();
  const meId = useMeId();
  const dir = useDirectory();
  const { key, from, to } = useLocalSearchParams<{ key?: string; from?: string; to?: string }>();
  const { range, event, bounds } = useListedEvent(key, from, to);
  const action = useCalendarAction(orgId);
  const now = new Date(useNow(60_000));
  const placeOf = useCallPlaces();
  const joinable = event ? mayJoin(event, now) : false;
  const whoIsIn = useWhoIsIn(joinable);
  const { joinFor, pending: joining } = useJoin();
  const ways = useMeetingWays(Boolean(eventMeeting(event?.location)));
  const lodi = rightHandOf(dir.agents);

  const edit = () => {
    if (key) router.push(`/calendar/edit?${listedParams(key, bounds.from, bounds.to)}` as never);
  };
  if (!event) {
    return (
      <SettingsPage title="">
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

  const failed = (error: unknown) => toast({ title: errorText(t, error, locale), icon: "x" });
  const editable = canEditEvent(org, event.createdBy, meId);
  const mine = meId ? myRsvp(event, meId) : null;
  const respond = (status: string) => {
    if (action.isPending || status === mine || (status !== "accepted" && status !== "declined")) return;
    action.mutate({ type: "respond", id: event.id, status }, { onError: failed });
  };
  /** A recurring event asks which of its occurrences a change reaches. */
  const askScope = (title: string, run: (scope?: SeriesScope) => void, destructive = false) => {
    if (!isSeries(event)) return run();
    chooseAction(
      title,
      (["this", "following", "all"] as const).map((scope) => ({
        label: t(`calendar.series.${scope}`),
        destructive,
        onPress: () => run(scope),
      })),
      t("common.cancel"),
    );
  };
  const remove = () => {
    const run = (scope?: SeriesScope) => {
      action.mutate(
        { type: "remove", id: event.id, ...(scope ? { series: seriesOf(event, scope) } : {}) },
        { onError: failed },
      );
      // Gone from the list at once (a single event; a series once the answer comes): back to it.
      goBack(BACK);
    };
    if (isSeries(event)) askScope(t("calendar.series.deleteTitle"), run, true);
    else
      chooseAction(
        t("mobile.calendar.deleteAsk"),
        [{ label: t("calendar.delete"), destructive: true, onPress: () => run() }],
        t("common.cancel"),
      );
  };
  const menu = [
    { label: t("calendar.edit"), icon: "pen" as const, sf: "pencil" as const, onPress: edit },
    { label: t("calendar.delete"), icon: "trash" as const, sf: "trash" as const, destructive: true, onPress: remove },
  ];

  const answers = new Map(event.rsvp.filter((r) => r.type === "person").map((r) => [r.id, r.status]));
  const guests = event.participants;
  const lodiIn = guests.some((p) => p.type === "agent" && p.id === lodi?.id);
  const over = new Date(event.end) <= now;
  const lodiSwitch =
    lodi &&
    editable &&
    !over &&
    offersLodi({
      location: event.location,
      allDay: event.allDay,
      ways,
      on: lodiIn,
      maySend: can(org, "bring_agents_out"),
    })
      ? lodi
      : null;
  const setLodi = () => {
    if (!lodiSwitch) return;
    const rest = guests.filter((p) => p.type !== "agent" || p.id !== lodiSwitch.id);
    const participants = lodiIn ? rest : [...rest, { type: "agent" as const, id: lodiSwitch.id }];
    const run = (scope?: SeriesScope) =>
      action.mutate(
        { type: "update", id: event.id, patch: { participants }, ...(scope ? { series: seriesOf(event, scope) } : {}) },
        { onError: failed },
      );
    askScope(t("calendar.series.editTitle"), run);
  };
  // Who else takes part (my own answer is above, the coordinator's its switch): the people, then the agents.
  const others = guests
    .filter(
      (p) =>
        !(p.type === "person" && p.id === meId) &&
        !(p.type === event.createdBy.type && p.id === event.createdBy.id) &&
        !(p.type === "agent" && p.id === lodiSwitch?.id),
    )
    .sort((a, b) => Number(a.type === "agent") - Number(b.type === "agent"));
  const answerOf = (p: Actor) => answerRow(answers.get(p.id), t);
  const repeats =
    isSeries(event) && event.rule ? repeatWord(t, locale, fromApiRule(event.rule, toYmd(new Date(event.start)))) : null;
  const kind = itemKind({ ...event, kind: "event" });
  const place = placeOf(event.call ? event.channelId : null);
  const link = eventLink(event.location);
  const people = joinable ? whoIsIn(event) : [];
  const run = joinable ? joinFor(event) : null;
  // The channel of a call is its place, above; any other is the conversation the event was made in.
  const linked = event.call ? null : event.channelId;
  return (
    <SettingsPage
      title=""
      {...(editable
        ? {
            actions: [
              {
                icon: "more" as const,
                sf: "ellipsis" as const,
                label: t("mobile.chat.options"),
                onPress: () => chooseAction(event.title, menu, t("common.cancel")),
                menu,
              },
            ],
          }
        : {})}
    >
      <View style={styles.page}>
        <View style={styles.title}>
          <Text variant="display2">{event.title}</Text>
          <Text variant="subhead" tone="ink2">
            {t("calendar.organizer", { name: dir.nameOf(event.createdBy) })}
          </Text>
        </View>
        <GroupedList>
          <GroupedRow
            key="when"
            leading={
              <Lead>
                <Icon name="clock" size={ICON} />
              </Lead>
            }
            label={
              eventWhen(t, locale, event, startOfDay(now)) +
              (event.allDay ? "" : eventZoneNote(event, browserTimezone() || "UTC", locale))
            }
            labelLines={0}
            {...(repeats ? { sub: repeats, subLines: 0 } : {})}
          />
          {event.call ? (
            <GroupedRow
              key="call"
              leading={
                <Lead>{place?.voice ? <Icon name="sound" size={ICON} /> : <KindIcon kind="call" size={ICON} />}</Lead>
              }
              label={whereText(t, "call", null, place)}
              labelLines={0}
              {...(people.length > 0
                ? {
                    sub: t("mobile.calendar.areIn", {
                      count: people.length,
                      names: joinNames(people.map(dir.nameOf), t),
                    }),
                    subLines: 0,
                  }
                : {})}
              {...(event.channelId && place
                ? { chevron: true, onPress: () => router.push(chatHref(event.channelId ?? "") as never) }
                : {})}
            />
          ) : null}
          {event.location ? (
            <GroupedRow
              key="location"
              leading={
                <Lead>
                  {kind === "meet" || kind === "teams" ? (
                    <KindIcon kind={kind} size={ICON} />
                  ) : (
                    <Icon name={link ? "link" : "pin"} size={ICON} />
                  )}
                </Lead>
              }
              label={whereText(t, event.call ? "event" : kind, event.location)}
              labelLines={0}
              {...(link ? { onPress: () => openLink(link.href), chevron: true } : {})}
            />
          ) : null}
        </GroupedList>
        {event.joinError && !over ? (
          <Text variant="footnote" tone="danger">
            {errorText(t, new ApiError(409, event.joinError, ""), locale)}
          </Text>
        ) : null}
        {run ? (
          <Button
            variant={new Date(event.start) <= now ? "primary" : "secondary"}
            wide
            label={t("call.join")}
            loading={joining}
            onPress={run}
          />
        ) : null}
        {mine ? (
          <View>
            <GroupedHeader>{t("mobile.calendar.going")}</GroupedHeader>
            <Segmented
              wide
              items={[
                { key: "accepted", label: t("calendar.rsvp.accept") },
                { key: "declined", label: t("calendar.rsvp.decline") },
              ]}
              value={mine === "needs_action" ? "" : mine}
              onChange={respond}
            />
          </View>
        ) : null}
        {others.length > 0 || lodiSwitch ? (
          <View>
            {others.length > 0 ? <GroupedHeader>{t("calendar.form.participants")}</GroupedHeader> : null}
            <GroupedList>
              {others.map((p) => (
                <GroupedRow
                  key={`${p.type}:${p.id}`}
                  leading={<Face who={p} size={FACE} live={false} />}
                  label={dir.nameOf(p)}
                  {...(p.type === "person" ? answerOf(p) : {})}
                />
              ))}
              {lodiSwitch ? (
                <GroupedRow
                  key="lodi"
                  leading={<Face who={{ type: "agent", id: lodiSwitch.id }} size={FACE} live={false} />}
                  label={t("mobile.calendar.lodiJoins", { name: lodiSwitch.name })}
                  toggle={lodiIn}
                  disabled={action.isPending}
                  onPress={setLodi}
                />
              ) : null}
            </GroupedList>
          </View>
        ) : null}
        {event.description ? (
          <View>
            <GroupedHeader>{t("calendar.form.description")}</GroupedHeader>
            <GroupedList>
              <View key="description" style={styles.description}>
                <Text variant="body" tone="ink2" selectable>
                  {event.description}
                </Text>
              </View>
            </GroupedList>
          </View>
        ) : null}
        {event.issueId ? (
          <EventLinks issueId={event.issueId} channelId={linked} />
        ) : linked ? (
          <GroupedList>
            <ChannelRow key="channel" channelId={linked} />
          </GroupedList>
        ) : null}
      </View>
    </SettingsPage>
  );
}

/** A person's answer as a row's value in its color: "vai" green, "não vai" red, "não respondeu" faint. */
function answerRow(status: RsvpStatus | undefined, t: ReturnType<typeof useTranslation>["t"]) {
  if (status === "accepted") return { value: t("calendar.rsvp.accepted"), valueTone: "ok" as const };
  if (status === "declined") return { value: t("calendar.rsvp.declined"), valueTone: "danger" as const };
  return { value: t("mobile.calendar.noAnswer") };
}

/** An icon where the rows under it have a face. */
const Lead = ({ children }: { children: ReactNode }) => <View style={styles.lead}>{children}</View>;

/**
 * The task an event belongs to, its number and title (read from the tasks' list, only for an event with a task), and
 * the conversation it was made in: rows that open them.
 */
function EventLinks({ issueId, channelId }: { issueId: string; channelId: string | null }) {
  const { t } = useTranslation();
  const issues = useIssues(useOrgId(), "", "", { poll: false });
  const issue = issues.data?.find((i) => i.id === issueId);
  if (!issue && !channelId) return null;
  return (
    <GroupedList>
      {issue ? (
        <GroupedRow
          key="issue"
          label={t("mobile.calendar.task")}
          value={`#${issue.number} ${issue.title}`}
          chevron
          onPress={() => router.push(`/issues/${issue.number}` as never)}
        />
      ) : null}
      {channelId ? <ChannelRow key="channel" channelId={channelId} /> : null}
    </GroupedList>
  );
}

/** The conversation an event was made in, by its channel's name when it has one. */
function ChannelRow({ channelId }: { channelId: string }) {
  const { t } = useTranslation();
  const name = useChannels(useOrgId()).data?.find((ch) => ch.id === channelId)?.name;
  return (
    <GroupedRow
      label={t("mobile.calendar.conversation")}
      {...(name ? { value: `#${name}` } : {})}
      chevron
      onPress={() => router.push(chatHref(channelId) as never)}
    />
  );
}

const styles = StyleSheet.create({
  // Under the page's own 4 pt top: the blocks 12 apart, as a form's.
  page: { paddingTop: SPACE[1], gap: SPACE[3] },
  // On the page's edge, where the cards start (4 more set it off them).
  title: { paddingBottom: SPACE[1], gap: SPACE[1] },
  lead: { width: FACE, alignItems: "center" },
  description: { paddingHorizontal: SPACE[4], paddingVertical: SPACE[3] },
});
