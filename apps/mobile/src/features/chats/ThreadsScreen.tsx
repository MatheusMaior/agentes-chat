import {
  type ThreadInfo,
  useApi,
  useMarkAllThreadsRead,
  useTasksUnread,
  useThreadList,
  useThreadMutation,
} from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { stopThreadWork } from "@agenteschat/client/lib/threads";
import { Fragment, useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { STORED } from "@/lib/storage";
import { Button, type HeaderAction, PAGE_X, RefreshControl, SkeletonList, Text, useToast } from "@/ui";
import { router } from "@/ui/navigation";
import { LoadFailed } from "../shared/FirstUse";
import { useOrgId, usePullRefresh } from "../shared/hooks";
import { PushedLargeTitle } from "../shared/PushedLargeTitle";
import { THREAD_LIST } from "../shared/queries";
import { TeamSkyEmpty } from "../shared/TeamSkyEmpty";
import { ConversationItem } from "./ConversationRowView";
import { CollapsibleSection, useCollapsedSections } from "./HomeSection";
import { type ConversationRow, THREAD_SECTIONS, threadRows, threadSections, unreadThreadCount } from "./logic";
import { askThreadWork } from "./thread-work";
import { useRowStates } from "./useHomeNow";
import { useConversationRows, useRowFacts } from "./useRows";
import { useWaitingItems } from "./useWaitingItems";

/** Rows whose agent moves (a long list stays light). */
const LIVE_ROWS = 8;
/** The rows say what waits on me in each thread, never who works: a thread knows its own (`threadWorkState`). */
const NO_WORK: never[] = [];

/**
 * Threads: threads and missions, a screen pushed over the tabs (`/conversations/threads`) from You › Work or a link to
 * them, in a team's workspace and a personal one alike; the tab bar has the Drive in their place (ADR 0035, addendum of
 * 2026-11-29). Under the native large title with the back button in its bar, the sections Missões and
 * Threads (collapsible, remembered) in Conversas' rows, each with its faint line ("Missão · #produto") over the name
 * and what waits on you there or its state in words, as Conversas says it; what is closed sits at the end of its
 * section. What waits on you is in Caixa, not repeated here. Loading: rows of its own shape. Empty: the sky with the
 * team, and the way to the conversations. One pane on every screen: a row pushes its thread or mission, on a large
 * screen too (ADR 0212), where the list keeps to the readable column. With replies unread, the bar's "Marcar tudo como
 * lido" reads every thread the count counts and the tasks' conversations. "Selecionar" lists the open threads I may
 * close, each a check, with a strip
 * over them: "Selecionar todas" and "Fechar", which asks first whether to stop work still running, as the web does.
 */
export function ThreadsScreen() {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const orgId = useOrgId();
  const markAllRead = useMarkAllThreadsRead(orgId);
  const unreadTasks = useTasksUnread(orgId).unread;
  // Rows kept while nothing in them changes, their words worked out once here: a row redraws only when its own did.
  const list = useConversationRows();
  const factsOf = useRowFacts();
  const stateOf = useRowStates({ rows: list.rows, work: NO_WORK, waiting: useWaitingItems().items });
  const { collapsed, toggle } = useCollapsedSections(STORED.threadsCollapsed, THREAD_SECTIONS);
  const rows = threadRows(list.rows);
  const pull = usePullRefresh(() => list.refetch());
  const bulk = useBulkClose();
  // The rows' threads as the server sent them: who may close each, and whether work runs there.
  const threads = useThreadList(orgId, THREAD_LIST);
  const threadData = threads.data;
  const infos = useMemo(
    () => new Map((threadData?.pages.flatMap((p) => p.threads) ?? []).map((x) => [x.id, x])),
    [threadData],
  );
  const [picked, setPicked] = useState<ReadonlySet<string> | null>(null);
  const closable = rows.filter(
    (r): r is Extract<ConversationRow, { kind: "thread" | "mission" }> =>
      r.kind === "thread" && !r.closed && infos.get(r.threadId)?.canManage === true,
  );
  const sections = threadSections(picked ? closable : rows);
  const onPick = useCallback(
    (r: ConversationRow) =>
      r.kind === "thread" &&
      setPicked((now) => {
        const next = new Set(now);
        if (next.has(r.threadId)) next.delete(r.threadId);
        else next.add(r.threadId);
        return next;
      }),
    [],
  );
  const chosen = [...(picked ?? [])].flatMap((id) => infos.get(id) ?? []);
  const actions: HeaderAction[] = picked
    ? [{ icon: "check", sf: "checkmark", label: t("mobile.common.done"), onPress: () => setPicked(null) }]
    : [
        ...(unreadThreadCount(list.rows) + unreadTasks > 0 || markAllRead.isPending
          ? [
              {
                icon: "checks",
                sf: "checkmark.circle",
                label: t("unreads.markAll"),
                disabled: markAllRead.isPending,
                onPress: () =>
                  markAllRead.mutate(undefined, {
                    onError: (error) => toast({ title: errorText(t, error, i18n.language), icon: "x" }),
                  }),
              } satisfies HeaderAction,
            ]
          : []),
        ...(closable.length > 0
          ? [
              {
                icon: "checkc",
                sf: "checklist",
                label: t("threads.pickShort"),
                onPress: () => setPicked(new Set()),
              } satisfies HeaderAction,
            ]
          : []),
      ];
  let live = 0;
  return (
    <PushedLargeTitle
      title={t("mobile.threads.title")}
      {...(actions.length > 0 ? { actions } : {})}
      refreshControl={<RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} />}
    >
      {list.loading ? (
        // The sections as they will stand (closed if closed, no count until known): nothing moves when rows land.
        <>
          <CollapsibleSection
            title={t("mobile.threads.section.missions")}
            roomy
            collapsed={collapsed.includes("missions")}
            onToggle={() => toggle("missions")}
          >
            <SkeletonList rows={2} roomy />
          </CollapsibleSection>
          <CollapsibleSection
            title={t("mobile.threads.section.threads")}
            roomy
            collapsed={collapsed.includes("threads")}
            onToggle={() => toggle("threads")}
          >
            <SkeletonList rows={3} roomy />
          </CollapsibleSection>
        </>
      ) : (list.failed || (threads.isError && !threadData)) && rows.length === 0 ? (
        // Nothing kept to read: the list's error, with the way to ask again.
        <LoadFailed onRetry={() => void list.refetch()} size="page" />
      ) : rows.length === 0 ? (
        <TeamSkyEmpty
          title={t("mobile.empty.threads.title")}
          text={t("mobile.empty.threads.text")}
          action={
            <Button
              variant="secondary"
              size="sm"
              label={t("mobile.empty.threads.action")}
              onPress={() => router.navigate("/")}
            />
          }
        />
      ) : (
        <>
          {picked ? (
            <View style={styles.strip}>
              <Text variant="subhead" tone="muted" numberOfLines={1}>
                {t("threads.selected", { count: chosen.length })}
              </Text>
              <View style={styles.buttons}>
                {chosen.length < closable.length ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    label={t("threads.selectAll", { count: closable.length })}
                    onPress={() => setPicked(new Set(closable.map((r) => r.threadId)))}
                  />
                ) : null}
                <Button
                  variant="secondary"
                  size="sm"
                  label={t("threads.actions.close")}
                  disabled={chosen.length === 0}
                  onPress={() => bulk(chosen, () => setPicked(null))}
                />
              </View>
            </View>
          ) : null}
          {sections.map((s) => {
            // One kind alone needs no heading: "Threads" under the title "Threads" said it twice, and a heading
            // folded away would hide the whole list.
            const alone = sections.length === 1;
            const off = !alone && collapsed.includes(s.key);
            const items = s.rows.map((r) => (
              <ConversationItem
                key={r.key}
                roomy
                row={r}
                facts={factsOf(r, stateOf(r))}
                live={!off && live++ < LIVE_ROWS}
                {...(picked ? { onPick, picked: picked.has(r.threadId) } : {})}
              />
            ));
            return alone ? (
              <Fragment key={s.key}>{items}</Fragment>
            ) : (
              <CollapsibleSection
                key={s.key}
                title={t(`mobile.threads.section.${s.key}`)}
                roomy
                collapsed={off}
                onToggle={() => toggle(s.key)}
              >
                {items}
              </CollapsibleSection>
            );
          })}
        </>
      )}
    </PushedLargeTitle>
  );
}

/** Closes the picked threads, all at once. Work still on in one asks first (`askThreadWork`). */
function useBulkClose() {
  const { t } = useTranslation();
  const toast = useToast();
  const orgId = useOrgId();
  const api = useApi();
  const mutation = useThreadMutation(orgId);
  return (threads: ThreadInfo[], done: () => void) => {
    const close = async (stop: boolean) => {
      if (stop && !(await stopThreadWork(api, orgId, threads)))
        return toast({ title: t("agentComputer.kept.stopFailed"), icon: "x" });
      done();
      const closed = await Promise.all(
        threads.map((thread) =>
          mutation.mutateAsync({ type: "action", thread, action: "close" }).then(
            () => true,
            () => false,
          ),
        ),
      );
      const count = closed.filter(Boolean).length;
      if (count > 0) toast({ title: t("threads.toast.closeMany", { count }), icon: "check" });
      if (count < threads.length) toast({ title: t("mobile.app.failed"), icon: "x" });
    };
    askThreadWork(t, threads, "close", (stop) => void close(stop));
  };
}

const styles = StyleSheet.create({
  // Under the large title, on the list's own side margin, as Agentes' strip.
  strip: { paddingHorizontal: PAGE_X, paddingTop: 4, paddingBottom: 12, gap: 8 },
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
});
