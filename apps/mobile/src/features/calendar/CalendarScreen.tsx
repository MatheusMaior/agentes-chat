import { type CalendarProposal, useCalendar, useCalendarAction } from "@agenteschat/client";
import { type CalItem, proposalConfirmedText, sameDay, startOfDay, toItems } from "@agenteschat/client/lib/calendar";
import { errorText } from "@agenteschat/client/lib/errors";
import { toYmd } from "@agenteschat/client/lib/format";
import { can } from "@agenteschat/client/lib/permissions";
import { useLocalSearchParams } from "expo-router";
import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import { Button, type HeaderAction, RefreshControl, SCREEN_X, SkeletonList, Text, useToast } from "@/ui";
import { router } from "@/ui/navigation";
import { SPACE } from "@/ui/rhythm";
import { chatHref } from "../links/logic";
import { LoadFailed } from "../shared/FirstUse";
import { useDirectory, useMeId, useNow, useOrgId, usePullRefresh } from "../shared/hooks";
import { PushedLargeTitle } from "../shared/PushedLargeTitle";
import { successHaptic } from "../shared/parts";
import { CalendarTabs } from "./CalendarTabs";
import { CalRow, DayHeading, type RowContext, rowProps } from "./DayParts";
import { listedParams } from "./EventScreen";
import { useCallPlaces, useJoin, useWhoIsIn } from "./hooks";
import {
  dayOfYmd,
  firstRows,
  isOn,
  monthKinds,
  monthStartOf,
  monthTitle,
  pagerMonths,
  readRange,
  SCHEDULE_ROWS,
  schedule,
} from "./logic";
import { MonthGrid } from "./MonthGrid";

/**
 * Calendário, pushed from Você › Trabalho: the month as the system's large title, the switch to the routines, the small
 * month with the icons of what each day holds, and the schedule under it, on one screen: from the chosen day (today at
 * first) on, only the days that have something. What is on now stands out with Join; what is over today waits behind
 * "Earlier today". A tap on a day starts the schedule there; a swipe on the grid pages months. The bar has "+" (for who
 * may post) and, away from today, the way back to it. A row opens what it stands for: an event its page, a reminder its
 * conversation, a task due the task; an agent's proposed time has its two answers.
 */
export function CalendarScreen() {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const toast = useToast();
  const orgId = useOrgId();
  const { org } = useOrg();
  const dir = useDirectory();
  const meId = useMeId();
  const { day: linked } = useLocalSearchParams<{ day?: string }>();
  // What is on now and what is over follow this clock, a tick a minute; the day changes with it at midnight.
  const nowMs = useNow(60_000);
  const now = useMemo(() => new Date(nowMs), [nowMs]);
  const todayYmd = toYmd(now);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new day only when the date changes
  const today = useMemo(() => startOfDay(new Date(nowMs)), [todayYmd]);
  const months = useMemo(() => pagerMonths(today), [today]);
  const [selected, setSelected] = useState<Date>(() => dayOfYmd(linked) ?? startOfDay(new Date()));
  const month = useMemo(() => monthStartOf(selected), [selected]);
  const [earlier, setEarlier] = useState(false);
  const [max, setMax] = useState(SCHEDULE_ROWS);

  const { from, to } = useMemo(() => readRange(month), [month]);
  const range = useCalendar(orgId, from, to);
  const items = useMemo(() => toItems(range.data), [range.data]);
  const proposals = useMemo(() => range.data?.proposals ?? [], [range.data?.proposals]);
  // Another month's read on its way: the rows' own shape, not the last month's rows under this one.
  const loading = range.isLoading || range.isPlaceholderData;
  const pull = usePullRefresh(range.refetch);
  const kinds = useMemo(
    () => (loading ? new Map() : monthKinds(items, proposals, month)),
    [loading, items, proposals, month],
  );
  const all = useMemo(
    () => schedule(items, proposals, selected, new Date(to), now, earlier),
    [items, proposals, selected, to, now, earlier],
  );
  const shown = useMemo(() => firstRows(all.days, max), [all.days, max]);

  const onDay = useCallback((day: Date) => {
    setSelected(day);
    setEarlier(false);
    setMax(SCHEDULE_ROWS);
  }, []);
  // A month paged to starts on today when it holds today, else on its first day, as the system's calendar does.
  const onMonth = useCallback((next: Date) => onDay(sameDay(next, monthStartOf(today)) ? today : next), [onDay, today]);

  const placeOf = useCallPlaces();
  const { joinFor, pending: joining } = useJoin();
  const whoIsIn = useWhoIsIn(items.some((it) => it.call && isOn(it, now)));
  const onOpen = useCallback(
    (it: CalItem) => {
      if (it.kind === "event") router.push(`/calendar/event?${listedParams(it.key, from, to)}` as never);
      else if (it.kind === "reminder" && it.target && "channelId" in it.target)
        router.push(chatHref(it.target.channelId, "threadId" in it.target ? it.target.threadId : null) as never);
      else if (it.kind === "deadline" && it.issueNumber) router.push(`/issues/${it.issueNumber}` as never);
    },
    [from, to],
  );
  const action = useCalendarAction(orgId);
  const onAnswer = (proposal: CalendarProposal, decision: "confirm" | "dismiss") =>
    action.mutate(
      { type: decision, id: proposal.id },
      {
        onSuccess: () => {
          if (decision !== "confirm") return;
          successHaptic();
          toast({ title: proposalConfirmedText(t, proposal, meId), agentId: proposal.agentId });
        },
        onError: (error) => toast({ title: errorText(t, error, locale), icon: "x" }),
      },
    );
  const ctx: RowContext = {
    locale,
    now,
    meId,
    t,
    nameOf: dir.nameOf,
    placeOf,
    whoIsIn,
    joinFor,
    joining,
    onOpen,
    busy: action.isPending,
    onAnswer,
  };

  const openNew = () => router.push(`/calendar/new?day=${toYmd(selected)}` as never);
  const actions: HeaderAction[] = [
    ...(sameDay(selected, today)
      ? []
      : [
          {
            icon: "calendar" as const,
            sf: "calendar" as const,
            label: t("calendar.today"),
            onPress: () => onDay(today),
          },
        ]),
    ...(can(org, "post")
      ? [{ icon: "plus" as const, sf: "plus" as const, label: t("calendar.new"), onPress: openNew }]
      : []),
  ];

  return (
    <PushedLargeTitle
      title={monthTitle(locale, month, today)}
      actions={actions}
      refreshControl={<RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} />}
    >
      <CalendarTabs value="calendar" />
      <MonthGrid
        months={months}
        month={month}
        today={today}
        selected={selected}
        kinds={kinds}
        onMonth={onMonth}
        onDay={onDay}
      />
      {loading ? (
        <SkeletonList rows={4} />
      ) : range.isError && !range.data ? (
        <LoadFailed onRetry={() => void range.refetch()} />
      ) : (
        <>
          {shown.days.map(({ day, rows }) => (
            <View key={toYmd(day)}>
              <DayHeading day={day} today={today} month={month} />
              {all.earlier > 0 && !earlier && sameDay(day, today) ? (
                <View style={styles.words}>
                  <Button
                    variant="text"
                    size="sm"
                    muted
                    label={t("mobile.calendar.earlier")}
                    onPress={() => setEarlier(true)}
                  />
                </View>
              ) : null}
              {rows.length === 0 ? (
                <Text variant="body" tone="muted" style={styles.words}>
                  {t("mobile.calendar.nothingThatDay")}
                </Text>
              ) : (
                rows.map((row) => (
                  <CalRow key={row.kind === "entry" ? row.entry.key : `p-${row.proposal.id}`} {...rowProps(row, ctx)} />
                ))
              )}
            </View>
          ))}
          {shown.more ? (
            <View style={styles.more}>
              <Button
                variant="secondary"
                wide
                label={t("notifications.more")}
                onPress={() => setMax((n) => n + SCHEDULE_ROWS)}
              />
            </View>
          ) : null}
        </>
      )}
    </PushedLargeTitle>
  );
}

const styles = StyleSheet.create({
  words: { alignItems: "flex-start", paddingHorizontal: SCREEN_X, paddingVertical: SPACE[1] },
  more: { paddingHorizontal: SCREEN_X, paddingTop: SPACE[4] },
});
