import {
  opensComputer,
  useAllowWidget,
  useAskWidgetChange,
  useBuildOnceAi,
  useDesktopStatus,
  useRefreshWidget,
  useRemoveWidget,
  useUpdateWidget,
  useWidget,
  useWidgetLacksAi,
  type WidgetDetail,
  type WidgetSchedule,
  type WidgetUpdate,
  type WidgetWait,
  widgetAllowWords,
  widgetCardStatus,
  widgetPressText,
  widgetWaitFix,
  widgetWaiting,
} from "@agenteschat/client";
import { managesAgent } from "@agenteschat/client/lib/audience";
import { upcomingAt, whenAt } from "@agenteschat/client/lib/format";
import { plainInline } from "@agenteschat/client/lib/markdown";
import { WIDGET_SCHEDULES } from "@agenteschat/ui/widgets/spec";
import { LinearGradient } from "expo-linear-gradient";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, Platform, StyleSheet, TextInput, View } from "react-native";
import { KeyboardAwareScrollView, KeyboardStickyView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useOrg } from "@/providers/org";
import {
  Button,
  GroupedHeader,
  GroupedList,
  GroupedRow,
  Icon,
  Locked,
  PressScale,
  padPastFold,
  RefreshControl,
  systemText,
  Text,
  useFoldRoom,
  useTheme,
  useToast,
} from "@/ui";
import { router } from "@/ui/navigation";
import { ToastAnchorInView } from "@/ui/Toast";
import { openAgentEdit } from "../agents/AgentEditScreen";
import { openAgentAi } from "../ai/AgentAiScreen";
import { openComputer } from "../computer/AgentComputerRow";
import { HomeWidgetRow } from "../home-widgets/HomeWidgetRow";
import { homeWidgets } from "../home-widgets/store";
import { boardHref, routineHref } from "../links/logic";
import { useFailed } from "../routines/hooks";
import { useDirectory, useOrgId, useOwnsAgent, usePullRefresh } from "../shared/hooks";
import { useKeptText } from "../shared/kept-text";
import { FocusLive, goBack, PushedHeader, successHaptic } from "../shared/parts";
import { useCustomHandlers } from "./custom-actions";
import { useAgentLook, useWidgetAiWay, useWidgetMode, useWidgetWords } from "./hooks";
import { HOME, shownWidgetTitle } from "./logic";
import { usePickMenu } from "./menu";
import { MissingScreen } from "./parts";
import { widgetEditHref } from "./WidgetEditScreen";
import { WidgetModePicker } from "./WidgetModePicker";
import { WidgetCard } from "./WidgetView";

const ANDROID = Platform.OS === "android";
/** "Ask … for a change": a conversation's field, 48 tall and round. */
const FIELD_RADIUS = 24;

/** Rows of the history shown (the server keeps the latest 20). */
const HISTORY_SHOWN = 10;

/**
 * A widget opened from a board (ADR 0135). Its compact bar carries the title. Right below the reading,
 * editors can change the widget, organize the board or adjust the schedule and alert. The latest updates
 * explain failures and the bottom composer sends change requests to the agent.
 */
export function WidgetScreen({ id }: { id: string }) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const q = useWidget(orgId, id);
  const { org } = useOrg();
  const w = q.data;
  if (!w)
    return (
      <MissingScreen
        title=""
        state={q.isLoading ? "loading" : q.isError ? "failed" : "gone"}
        onRetry={() => void q.refetch()}
        gone={t("dashboards.errors.widgetNotFound")}
      />
    );
  return <Detail key={w.id} widget={org?.deletion || w.draft ? { ...w, canEdit: false } : w} refetch={q.refetch} />;
}

function Detail({ widget: w, refetch }: { widget: WidgetDetail; refetch: () => Promise<unknown> }) {
  const { t, i18n } = useTranslation();
  const { colors: c } = useTheme();
  const insets = useSafeAreaInsets();
  const orgId = useOrgId();
  const toast = useToast();
  const failed = useFailed();
  const words = useWidgetWords();
  const look = useAgentLook(w.agentId);
  const display = useWidgetMode(w.id);
  const pull = usePullRefresh(refetch);
  const refresh = useRefreshWidget(orgId);
  const allow = useAllowWidget(orgId);
  const update = useUpdateWidget(orgId);
  const remove = useRemoveWidget(orgId);
  useBuildOnceAi(orgId, w, w.canEdit);
  const needsAi = useWidgetLacksAi(orgId, w);
  const aiWay = useWidgetAiWay(needsAi ? w.agentId : null, w.failure?.detail);
  const pick = usePickMenu();
  // A custom widget's buttons and ticks work here (ADR 0324 §5).
  const custom = useCustomHandlers(w);
  const home = w.dashboard.kind === "home";
  const screen = w.draft ? null : homeWidgets;
  // A refresh that waits stands still: Update now on it goes on now, or says why it can't.
  const waiting = widgetWaiting(w, words.now);
  const status = widgetCardStatus(w, words.now);
  const busy = status === "building" || status === "updating";
  const shown = shownWidgetTitle(w.title, w.kind, (k) => t(k));

  const updateNow = () =>
    refresh.mutate(w.id, {
      onSuccess: () => toast({ title: t("mobile.dashboards.widget.refreshing", { name: look.name }) }),
      onError: failed,
    });
  const setSchedule = (schedule: WidgetSchedule) => {
    if (schedule === w.schedule) return;
    update.mutate(
      { widgetId: w.id, schedule },
      {
        onSuccess: () => {
          successHaptic();
          const when = t(`widgets.schedulesInline.${schedule}`);
          toast({ title: t("mobile.dashboards.widget.scheduleSaved", { schedule: when }) });
        },
        onError: failed,
      },
    );
  };
  // How often: five schedules, the app's picker (as New widget's), the one in use checked.
  const pickSchedule = () =>
    pick(
      t("dashboards.newWidget.updates"),
      WIDGET_SCHEDULES.map((s) => ({ key: s, label: t(`widgets.schedules.${s}`) })),
      w.schedule,
      setSchedule,
    );
  // The same words as the web's confirmation (ADR 0135): its routine stops and its history goes.
  const confirmRemove = () =>
    Alert.alert(
      t("widgets.removeConfirm.title", { title: shown }),
      w.schedule === "manual"
        ? t("widgets.removeConfirm.textManual")
        : t("widgets.removeConfirm.textRoutine", { name: look.name || t("channel.unknownAgent") }),
      [
        { text: t("mobile.common.cancel"), style: "cancel" },
        {
          text: t("widgets.removeConfirm.confirm"),
          style: "destructive",
          onPress: () =>
            remove.mutate(w.id, {
              onSuccess: () => {
                successHaptic();
                toast({ title: t("mobile.dashboards.widget.removed") });
                goBack();
              },
              onError: failed,
            }),
        },
      ],
    );

  // "Allow" (ADR 0135, addendum of 2026-12-23): what its agent may use from now on is said before it is allowed, in
  // the web's words.
  const toAllow = w.failure?.allow ?? [];
  const confirmAllow = () => {
    const said = widgetAllowWords(t, toAllow, look.name || t("channel.unknownAgent"));
    Alert.alert(
      said.title,
      [said.body, ...said.tools.map((tool) => [tool.covers, tool.caution].filter(Boolean).join(" "))].join("\n\n"),
      [
        { text: t("mobile.common.cancel"), style: "cancel" },
        {
          text: t("widgets.failure.allow.action"),
          onPress: () =>
            allow.mutate(
              { widgetId: w.id, keys: toAllow.map((a) => a.key) },
              { onSuccess: successHaptic, onError: failed },
            ),
        },
      ],
    );
  };

  const alertLine = w.alert.enabled
    ? w.alert.condition
      ? t("widgets.alert.line", { condition: w.alert.condition })
      : t("widgets.alert.lineAny")
    : t("widgets.alert.none");
  // Only a coming update is said: "Only when you ask" needs no second line saying it doesn't update by itself.
  const next = w.nextRunAt
    ? t("widgets.panel.next", { name: look.name, when: upcomingAt(t, i18n.language, w.nextRunAt) })
    : undefined;
  const history = w.history.slice(0, HISTORY_SHOWN);
  // A failed update says why (the agent's own words when it reported them), as the web's panel does: the card's
  // balloon says only that it couldn't update (ADR 0135 §22).
  const historyLabel = (u: WidgetUpdate) =>
    u.status === "ok"
      ? u.press
        ? widgetPressText(t, u.press)
        : plainInline(u.summary ?? "") || t("widgets.panel.updated")
      : u.failureCode === "agent_reported" && u.summary
        ? plainInline(u.summary)
        : words.failure({ failure: { code: u.failureCode ?? "error", detail: u.summary || null }, agentId: w.agentId });
  const historyNote = (u: WidgetUpdate) => {
    const notes = [
      u.alert ? t("widgets.panel.alerted", { text: u.alert }) : null,
      u.change ? t("widgets.panel.changed", { text: u.change }) : null,
    ];
    return notes.filter(Boolean).join(" · ");
  };
  return (
    <View style={[styles.screen, { backgroundColor: c.grouped }]}>
      <PushedHeader
        title={shown}
        solid={false}
        grouped
        {...(w.canEdit
          ? {
              actions: [
                {
                  icon: "play" as const,
                  sf: "arrow.clockwise" as const,
                  label: t("widgets.menu.refresh"),
                  disabled: busy,
                  onPress: updateNow,
                },
              ],
            }
          : {})}
      />
      <FocusLive>
        <KeyboardAwareScrollView
          contentInsetAdjustmentBehavior="automatic"
          refreshControl={<RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} />}
          // The ask at the bottom: the keyboard drags away with the page (on Android, a drag puts it away), and the
          // page grows by the keyboard on both systems, so its end still scrolls clear of the ask over it.
          keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ paddingBottom: insets.bottom + (w.canEdit ? 96 : 28) }}
        >
          <View style={styles.in}>
            <WidgetCard
              big
              // Its name is the bar's: the card under it draws the data alone.
              head={null}
              widget={{
                title: w.title,
                kind: w.kind,
                spec: w.spec,
                status: w.status,
                agentId: w.agentId,
                refreshedAt: w.refreshedAt,
                schedule: w.schedule,
                w: 8,
                needsAi,
                wait: w.wait,
                step: w.step ?? null,
                look: w.look ?? null,
                lastRun: w.lastRun ?? null,
              }}
              custom={custom}
            />
            {waiting?.code === "usage_pause" && w.canEdit ? (
              <View style={styles.failure}>
                <Text variant="footnote" tone="muted" style={styles.grow}>
                  {t(
                    !waiting.canContinue
                      ? "usageCard.forbidden"
                      : waiting.source === "budget"
                        ? "usageCard.hintBudget"
                        : "usageCard.hint",
                  )}
                </Text>
                <Button
                  size="sm"
                  variant="secondary"
                  label={t("usageCard.continue")}
                  loading={refresh.isPending}
                  disabled={!waiting.canContinue}
                  onPress={updateNow}
                />
              </View>
            ) : waiting ? (
              <WaitFix agentId={w.agentId} wait={waiting} />
            ) : null}
            {/* That it failed is its agent's word in the card (ADR 0135 §22), why is the history's: here only the way
                out. No AI to build with: Connect, or who can (never Resolve, which comes back once one is there); else
                Allow when all it lacks is a permission this person may give, or Resolve. */}
            {w.status === "failed" && w.failure ? (
              needsAi ? (
                aiWay ? (
                  <View style={styles.failure}>
                    {"connect" in aiWay ? (
                      <Button size="sm" variant="secondary" label={t("connectAi.title.any")} onPress={aiWay.connect} />
                    ) : (
                      <Text variant="footnote" tone="muted" style={styles.grow}>
                        {aiWay.locked}
                      </Text>
                    )}
                  </View>
                ) : null
              ) : w.canEdit ? (
                <View style={styles.failure}>
                  <Button
                    size="sm"
                    variant="secondary"
                    label={t(toAllow.length ? "widgets.failure.allow.action" : "widgets.failure.resolve")}
                    loading={refresh.isPending || allow.isPending}
                    onPress={toAllow.length ? confirmAllow : updateNow}
                  />
                </View>
              ) : null
            ) : null}

            <WidgetModePicker {...display} />
            {screen || w.canEdit ? (
              <>
                <View style={styles.gap} />
                <GroupedList>
                  {w.canEdit ? (
                    <>
                      <GroupedRow
                        icon="pen"
                        label={t("widgets.panel.edit")}
                        chevron
                        onPress={() => router.push(widgetEditHref(w.id, "title"))}
                      />
                      <GroupedRow
                        icon="list"
                        label={t("widgets.organize.start")}
                        chevron
                        onPress={() => router.push(`/board-organize/${home ? HOME : w.dashboard.id}`)}
                      />
                    </>
                  ) : null}
                  {screen ? <HomeWidgetRow store={screen} widget={w} /> : null}
                </GroupedList>
              </>
            ) : null}

            <GroupedHeader>{t("widgets.panel.how")}</GroupedHeader>
            <GroupedList>
              <GroupedRow
                icon="clock"
                label={t(`widgets.schedules.${w.schedule}`)}
                sub={next}
                subLines={2}
                menu={w.canEdit}
                {...(w.canEdit ? { onPress: pickSchedule } : {})}
              />
              <GroupedRow
                icon="bell"
                label={alertLine}
                labelLines={2}
                // Where an alert goes, only with one set (as the web's): under "No alerts" it read as a broken line.
                sub={w.alert.enabled ? t("widgets.alert.where") : undefined}
                chevron={w.canEdit}
                {...(w.canEdit ? { onPress: () => router.push(widgetEditHref(w.id, "alert")) } : {})}
              />
              {w.sources.length > 0 ? (
                <GroupedRow
                  icon="server"
                  label={w.sources.join(" · ")}
                  labelLines={2}
                  sub={t("widgets.panel.reads", { name: look.name })}
                />
              ) : null}
              {w.routineId && w.schedule !== "manual" ? (
                <GroupedRow
                  icon="list"
                  label={t("mobile.dashboards.widget.routine")}
                  chevron
                  onPress={() => router.push(routineHref(w.routineId))}
                />
              ) : null}
              <GroupedRow
                icon="chart"
                label={home ? t("dashboards.home") : w.dashboard.title}
                chevron
                onPress={() => router.push(boardHref(home ? HOME : w.dashboard.id))}
              />
            </GroupedList>

            <GroupedHeader>{t("widgets.panel.history")}</GroupedHeader>
            <GroupedList>
              {history.length === 0 ? (
                <GroupedRow label={t("widgets.panel.noHistory")} faint />
              ) : (
                history.map((u) => (
                  <GroupedRow
                    key={u.id}
                    label={historyLabel(u)}
                    labelLines={u.status === "ok" ? 2 : 0}
                    sub={whenAt(t, i18n.language, u.at)}
                    belowText={historyNote(u)}
                  />
                ))
              )}
            </GroupedList>

            {w.canEdit ? (
              <>
                <View style={styles.gap} />
                <GroupedList>
                  <GroupedRow
                    icon="trash"
                    label={home ? t("widgets.menu.removeHome") : t("widgets.menu.removeBoard")}
                    danger
                    disabled={remove.isPending}
                    onPress={confirmRemove}
                  />
                </GroupedList>
              </>
            ) : null}
          </View>
        </KeyboardAwareScrollView>
      </FocusLive>
      {w.canEdit ? <AskChange widget={w} name={look.name} /> : null}
    </View>
  );
}

/**
 * What ends a widget's wait sooner, under it, for who may do it (`widgetWaitFix`): the agent's budget or AI on its
 * screens, or its computer for whoever may watch it.
 */
function WaitFix({ agentId, wait }: { agentId: string; wait: WidgetWait }) {
  const { t } = useTranslation();
  const { orgId } = useOrg();
  const dir = useDirectory();
  // Its owner, or one who holds the role that answers for it (ADR 0085, addendum of 2026-11-21).
  const owns = useOwnsAgent();
  const owner = owns(dir.anyAgent(agentId));
  // Its budget for who manages the agent (the server's `canManage`); its AI for them and its owner.
  const fix = widgetWaitFix(wait, { admin: managesAgent(dir.agentById.get(agentId)), owner });
  const watches = opensComputer(useDesktopStatus(orgId, agentId, { enabled: fix === "openComputer" }));
  if (!fix || (fix === "openComputer" && !watches)) return null;
  const go = fix === "openComputer" ? openComputer : fix === "raiseBudget" ? openAgentEdit : openAgentAi;
  return (
    <View style={styles.failure}>
      <Button
        size="sm"
        variant="secondary"
        label={t(fix === "openComputer" ? "queue.openComputer" : `usageCard.${fix}`)}
        onPress={() => go(agentId)}
      />
    </View>
  );
}

/**
 * "Ask Theo for a change": a field at the bottom; what is sent goes to the agent, who redoes the widget in place. While
 * the workspace is being deleted it says why it takes none, as a conversation does (ADR 0088 §7). Folded like a book,
 * the field keeps to the half past the fold, never across it (ADR 0212); its fade still spans the screen. On Android
 * the snackbar keeps over the bar while the widget is in view, rising with it on the keyboard. The field is raised, as
 * a conversation's; send is a quiet circle until there are words to send, then the ink one.
 */
function AskChange({ widget: w, name }: { widget: WidgetDetail; name: string }) {
  const { t } = useTranslation();
  const { colors: c, shadows, fieldEdges } = useTheme();
  const insets = useSafeAreaInsets();
  const foldSide = useFoldRoom();
  const { orgId, org } = useOrg();
  const toast = useToast();
  const failed = useFailed();
  const ask = useAskWidgetChange(orgId);
  const { text, write: setText } = useKeptText(`widget-ask:${w.id}`);
  // Android: the bar's height as last laid out, which the snackbar keeps over.
  const [height, setHeight] = useState(0);
  const send = () => {
    const words = text.trim();
    if (!words || ask.isPending) return;
    // Not `mutate`'s callbacks: they don't run once the screen is left, and words that went would be there again.
    ask.mutateAsync({ widgetId: w.id, text: words }).then(() => {
      successHaptic();
      setText("");
      toast({ title: t("widgets.panel.sent", { name }), agentId: w.agentId });
    }, failed);
  };
  const ready = text.trim().length > 0 && !ask.isPending;
  return (
    <KeyboardStickyView
      offset={{ opened: insets.bottom }}
      onLayout={ANDROID ? (e) => setHeight(Math.round(e.nativeEvent.layout.height)) : undefined}
      style={styles.dock}
    >
      <View
        style={
          ANDROID
            ? [
                styles.docked,
                { paddingBottom: insets.bottom + 12, backgroundColor: c.chrome },
                foldSide && padPastFold(foldSide, 16),
              ]
            : [styles.box, { paddingBottom: insets.bottom + 8 }, foldSide && padPastFold(foldSide, 12)]
        }
      >
        {/* iOS fades the page into the field; Android docks it in Material 3's bar, in the bars' tone. */}
        {ANDROID ? null : (
          <LinearGradient
            pointerEvents="none"
            colors={[`${c.grouped}00`, c.grouped]}
            locations={[0, 0.3]}
            style={StyleSheet.absoluteFill}
          />
        )}
        {org?.deletion ? (
          <Text variant="footnote" tone="muted" style={styles.readOnly}>
            {t("deleting.composer")}
          </Text>
        ) : (
          <Locked when={ask.isPending}>
            <View
              style={[
                styles.field,
                { backgroundColor: c.raised },
                fieldEdges?.shadow ?? { boxShadow: `${shadows.e1}, ${shadows.top}` },
              ]}
            >
              <TextInput
                value={text}
                onChangeText={setText}
                placeholder={t("widgets.menu.change", { name })}
                placeholderTextColor={c.faint}
                accessibilityLabel={t("widgets.panel.ask")}
                multiline
                maxLength={1000}
                style={[styles.input, systemText("body"), { color: c.ink }]}
              />
              <PressScale
                to={0.9}
                onPress={send}
                disabled={!ready}
                accessibilityRole="button"
                accessibilityLabel={t("widgets.panel.send")}
                style={[styles.send, { backgroundColor: ready ? c.ink : c.plate }]}
                contentStyle={styles.sendIn}
              >
                <Icon name="send" size={18} color={ready ? c.bg : c.faint} />
              </PressScale>
            </View>
          </Locked>
        )}
      </View>
      {ANDROID ? <ToastAnchorInView height={height} ridesKeyboard keyboardLift={insets.bottom} /> : null}
    </KeyboardStickyView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  in: { paddingHorizontal: 16, paddingTop: 8 },
  grow: { flex: 1, minWidth: 0 },
  // Under the card, start-aligned: a failure's or a wait's way out (its button), or who can give it an AI.
  failure: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 4, paddingTop: 10 },
  gap: { height: 20 },
  dock: { position: "absolute", left: 0, right: 0, bottom: 0 },
  box: { paddingHorizontal: 12, paddingTop: 16 },
  // Material 3's docked bar on Android: 16 at its sides, 12 over its field (and under it, over the navigation bar).
  docked: { paddingHorizontal: 16, paddingTop: 12 },
  field: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 6,
    minHeight: 48,
    borderRadius: FIELD_RADIUS,
    paddingLeft: 16,
    paddingRight: 6,
    paddingVertical: 6,
  },
  input: {
    flex: 1,
    maxHeight: 120,
    paddingTop: 6,
    paddingBottom: 6,
    // Android: no extra font padding, so the line sits in the middle of the send button's height (as the composer's).
    ...Platform.select({ android: { includeFontPadding: false, textAlignVertical: "center" as const } }),
  },
  // As a conversation's line in place of its composer.
  readOnly: { textAlign: "center", paddingHorizontal: 16, paddingVertical: 12 },
  send: { width: 36, height: 36, borderRadius: 18 },
  sendIn: { alignItems: "center", justifyContent: "center" },
});
