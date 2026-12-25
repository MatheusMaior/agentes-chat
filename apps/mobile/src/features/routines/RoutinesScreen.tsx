import { type Routine, useRoutines } from "@agenteschat/client";
import { createsRoutinesFor } from "@agenteschat/client/lib/audience";
import { plainInline } from "@agenteschat/client/lib/markdown";
import { routineStateTime, routineStateWords } from "@agenteschat/client/lib/routine-view";
import { memo, useDeferredValue, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import { useRealtime } from "@/providers/realtime";
import {
  CodeWords,
  Filters,
  LIST_AVATAR,
  LIST_PREVIEW,
  ListRow,
  RefreshControl,
  SCREEN_X,
  SearchField,
  SkeletonList,
  Text,
  useTheme,
} from "@/ui";
import { router } from "@/ui/navigation";
import { SPACE } from "@/ui/rhythm";
import { useFontScale } from "@/ui/text-scale";
import { CHROME_MAX_SCALE } from "@/ui/type-scale";
import { CalendarTabs } from "../calendar/CalendarTabs";
import { useRowDirectory, useRowNamesComputers } from "../chat/row-data";
import { CollapsibleSection } from "../chats/HomeSection";
import { routineHref, widgetHref } from "../links/logic";
import { mayCreate } from "../new/logic";
import { AgentFace } from "../shared/Face";
import { FirstUse, LoadFailed, NoResults } from "../shared/FirstUse";
import { useDirectory, useNow, useOrgId, usePullRefresh } from "../shared/hooks";
import { PushedLargeTitle } from "../shared/PushedLargeTitle";
import { useNextShort, useSay, useWhenText } from "./hooks";
import {
  isAtWork,
  isDoneOnce,
  isRunning,
  routineSections,
  routineTitle,
  STATUS_FILTERS,
  type StatusFilter,
} from "./logic";

/** While a run works (or waits), the list is asked again this often: its state and its next run move on. */
const WORKING_POLL_MS = 15_000;
/** The same with the socket open, which brings every run's queueing, start and end (`routine.runs`). */
const WORKING_POLL_LIVE_MS = 60_000;
/** From this many routines on, the list has its search and its filters. */
const SEARCH_FROM = 8;
/** Rows whose agent's face moves (a long list stays light). */
const LIVE_ROWS = 6;

/** Where a routine opens: its screen, or a widget's routine its widget (ADR 0135: it is changed there). */
const openRoutine = (r: Routine) =>
  router.push(r.target.type === "widget" ? widgetHref(r.target.widgetId, r.target.dashboardId) : routineHref(r.id));

/**
 * Rotinas, the calendar's other half: one plain list, the live ones and then the paused ones. A row is its agent's
 * face, its name, when it repeats under it and its next run at the end; what needs a look takes the "when" line in the
 * waiting color. The one-offs that already ran fold under "Concluídos". A long list has a search and its filters. The
 * bar's "+" makes one (with none yet, the empty state's own button). A row opens its routine, where its actions are.
 */
export function RoutinesScreen() {
  const { t } = useTranslation();
  const dir = useDirectory();
  const routines = useRoutines(useOrgId());
  const now = useNow(60_000);
  const { refetch } = routines;
  const pull = usePullRefresh(refetch);
  const whenText = useWhenText();
  const [q, setQ] = useState("");
  // The list follows the field a beat behind: a letter typed draws the field first.
  const query = useDeferredValue(q);
  const [status, setStatus] = useState<StatusFilter>("all");
  const [showDone, setShowDone] = useState(false);
  const list = useMemo(() => routines.data ?? [], [routines.data]);
  const sections = useMemo(() => routineSections(list, { status, query }, whenText), [list, status, query, whenText]);
  const current = [...sections.live, ...sections.paused];
  const working = list.some(isAtWork);
  const socketOpen = useRealtime().status === "open";
  useEffect(() => {
    if (!working) return;
    const timer = setInterval(() => void refetch(), socketOpen ? WORKING_POLL_LIVE_MS : WORKING_POLL_MS);
    return () => clearInterval(timer);
  }, [working, socketOpen, refetch]);
  const openNew = () => router.push("/routines/new");
  // Some agent this person may make a routine for (`createsRoutinesFor`: they set up its routines and it answers them).
  const createsRoutines = dir.agents.some((a) => createsRoutinesFor(a));
  const mayNew = mayCreate(useOrg().org, "routine", { createsRoutines });
  return (
    <PushedLargeTitle
      title={t("routines.title")}
      {...(mayNew ? { actions: [{ icon: "plus", sf: "plus", label: t("routines.new"), onPress: openNew }] } : {})}
      refreshControl={<RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} />}
    >
      <CalendarTabs value="routines" />
      {routines.isLoading ? (
        // Loading: the rows' own shape, never a spinner.
        <SkeletonList rows={4} />
      ) : routines.isError && !routines.data ? (
        <LoadFailed onRetry={() => void refetch()} size="page" />
      ) : list.length === 0 ? (
        <FirstUse place="routines" acts={mayNew} label={t("routines.new")} onPress={openNew} />
      ) : (
        <>
          {list.length >= SEARCH_FROM ? (
            <>
              <View style={styles.search}>
                <SearchField
                  value={q}
                  onChangeText={setQ}
                  placeholder={t("routines.search")}
                  accessibilityLabel={t("routines.search")}
                  returnKeyType="search"
                />
              </View>
              <Filters
                items={STATUS_FILTERS.map((s) => ({ key: s, label: t(`routines.status.${s}`) }))}
                value={status}
                onChange={(k) => setStatus(k as StatusFilter)}
              />
            </>
          ) : null}
          {current.map((r, i) => (
            <RoutineRow key={r.id} routine={r} now={now} live={i < LIVE_ROWS} whenText={whenText} />
          ))}
          {current.length === 0 && sections.filtered ? (
            <NoResults
              icon="filter"
              title={t("routines.noResults")}
              label={t("filters.clearAll")}
              onPress={() => {
                setQ("");
                setStatus("all");
              }}
            />
          ) : null}
          {sections.done.length > 0 && status === "all" ? (
            <CollapsibleSection
              title={t("routines.done")}
              collapsed={!showDone}
              onToggle={() => setShowDone((v) => !v)}
            >
              {sections.done.map((r) => (
                <RoutineRow key={r.id} routine={r} now={now} live={false} whenText={whenText} />
              ))}
            </CollapsibleSection>
          ) : null}
        </>
      )}
    </PushedLargeTitle>
  );
}

/**
 * A routine's row: its words (when it runs, its state, what's next) worked out again only when the routine or the
 * minute changes, not at each letter typed in the search.
 */
const RoutineRow = memo(function RoutineRow({
  routine: r,
  now,
  live,
  whenText,
}: {
  routine: Routine;
  now: number;
  live: boolean;
  whenText: ReturnType<typeof useWhenText>;
}) {
  const { t, i18n } = useTranslation();
  const { colors } = useTheme();
  const dir = useRowDirectory();
  const say = useSay();
  const nextShort = useNextShort();
  const state = routineStateWords(r, routineStateTime(t, i18n.language, r), useRowNamesComputers());
  // Something needs a look (a reason it paused, failures, waiting for a computer or a person): it says so in place of
  // when it runs.
  const needsLook = !isDoneOnce(r) && state.tone === "waiting";
  const sub = needsLook ? say(state) : whenText(r);
  const time = nextShort(r, new Date(now));
  return (
    <ListRow
      leading={<AgentFace agentId={r.agentId} size={LIST_AVATAR} live={live} mode={isRunning(r) ? "run" : "idle"} />}
      title={routineTitle(r)}
      // Whole at the large text sizes, where two lines hold a word or two.
      titleLines={useFontScale() > CHROME_MAX_SCALE ? 0 : 2}
      time={time}
      sub={
        needsLook ? (
          <Text variant="small" numberOfLines={2} style={{ color: colors.amber }}>
            {sub}
          </Text>
        ) : (
          <Text variant="small" tone="muted" numberOfLines={2} style={LIST_PREVIEW}>
            <CodeWords text={sub} />
          </Text>
        )
      }
      onPress={() => openRoutine(r)}
      accessibilityRole="button"
      accessibilityLabel={[routineTitle(r), dir.nameOf({ type: "agent", id: r.agentId }), plainInline(sub), time]
        .filter(Boolean)
        .join(", ")}
    />
  );
});

const styles = StyleSheet.create({
  search: { paddingHorizontal: SCREEN_X, paddingVertical: SPACE[2] },
});
