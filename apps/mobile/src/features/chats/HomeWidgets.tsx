import { frozenBoard, homeDashboardPicker, useHomeBoard, useSetHomeDashboard, type Widget } from "@agenteschat/client";
import { phoneSpan } from "@agenteschat/ui/widgets/spec";
import { memo, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import { Button, EmptyState, Icon, type IconName, SideScroll, SkeletonList, Text, useTheme } from "@/ui";
import { router } from "@/ui/navigation";
import { newWidgetHref } from "../dashboards/BoardScreen";
import { HOME, widgetsInOrder } from "../dashboards/logic";
import { useDefaultDashboardAction } from "../dashboards/menu";
import { WidgetPeek } from "../dashboards/WidgetPeek";
import { useFailed } from "../routines/hooks";
import { LoadFailed } from "../shared/FirstUse";
import { useColors } from "../shared/hooks";
import { type PickOption, pickOne } from "../shared/PickerSheet";
import { CollapsibleSection, type SectionHold } from "./HomeSection";

/** Between the cards: the lists' 12. */
const GAP = 12;

/**
 * A widget's width on the strip (ADR 0135 §15): one a quarter of the board wide takes a column (two show whole and the
 * third peeks past the edge, so it reads as one that scrolls); one half the board wide or more takes two columns and
 * the gap between them, as on a board, so its rows and sentences show whole.
 */
const STRIP_WIDGET = 162;
const STRIP_WIDE = STRIP_WIDGET * 2 + GAP;
const isWide = (w: Widget) => phoneSpan(w.layout.w) === 2;

/** Where each card starts on the strip: its stops when a swipe lets go. */
function stripStops(widgets: readonly Widget[]): number[] {
  let x = 0;
  return widgets.map((w) => {
    const at = x;
    x += (isWide(w) ? STRIP_WIDE : STRIP_WIDGET) + GAP;
    return at;
  });
}

/**
 * The home's widgets (ADR 0135 §15, §24): switch boards beside the title, or open the full list from the picker or
 * the end of the strip. Each widget takes one or two columns. Tapping one opens it.
 */
export const HomeWidgets = memo(function HomeWidgets({
  collapsed,
  onToggle,
  hold,
}: {
  collapsed: boolean;
  onToggle: () => void;
  /** Its header's hold: Conversas' menu for this part (hide it, arrange them), given the title it shows. */
  hold?: (title: string) => SectionHold;
}) {
  const { t } = useTranslation();
  const { orgId, org } = useOrg();
  const home = useHomeBoard(orgId);
  const choose = useSetHomeDashboard(orgId);
  const failed = useFailed();
  const workspaceDefault = useDefaultDashboardAction(
    home.list?.dashboards.find((b) => b.id === home.chosenId),
    home.list,
  );
  // One object while the board stays: each card is memoized on it.
  const where = useMemo(() => ({ id: home.chosenId ?? HOME, home: !home.chosenId }), [home.chosenId]);
  const board = home.board && frozenBoard(home.board, org);
  const title = home.chosenId ? (board?.title ?? home.chosenTitle ?? "") : t("dashboards.home");
  const widgets: Widget[] = board ? widgetsInOrder(board.widgets) : [];
  const canAdd = Boolean(board?.canEdit);
  const add = () => router.push(newWidgetHref(home.chosenId ?? HOME));
  const seeAll = () => router.push("/dashboards");
  const switchBoard = async () => {
    if (!home.list || choose.isPending) return;
    const picker = homeDashboardPicker(t, home.list);
    const options: PickOption[] = picker.options.map(({ value, label, description }) => ({
      key: value,
      label,
      sub: description,
    }));
    if (workspaceDefault)
      options.push({ key: "set-default", label: workspaceDefault.label, leading: { kind: "icon", name: "globe" } });
    options.push({ key: "all", label: t("dashboards.seeAllBoards"), leading: { kind: "icon", name: "right" } });
    const key = await pickOne({ title: t("dashboards.switch"), value: picker.value, options });
    if (!key || key === picker.value) return;
    if (key === "all") return seeAll();
    if (key === "set-default") return workspaceDefault?.onPress();
    choose.mutate(key === HOME ? null : key, { onError: failed });
  };
  // A section of Conversas like the others: its header hides the widgets (remembered on this phone) and shows them.
  return (
    <CollapsibleSection
      title={title}
      collapsed={collapsed}
      onToggle={onToggle}
      picker={home.list?.dashboards.length ? { label: t("dashboards.switch"), onPress: switchBoard } : undefined}
      {...(hold ? { hold: hold(title) } : {})}
    >
      {home.error ? (
        <LoadFailed size="inline" onRetry={() => void home.refetch()} />
      ) : home.loading ? (
        <SkeletonList rows={1} />
      ) : widgets.length > 0 ? (
        <SideScroll
          key={board?.id}
          snapToOffsets={stripStops(widgets)}
          decelerationRate="fast"
          contentContainerStyle={styles.strip}
        >
          {widgets.map((w) => (
            <View key={w.id} style={isWide(w) ? styles.wide : styles.item}>
              <WidgetPeek widget={w} canEdit={canAdd} board={where} compact />
            </View>
          ))}
          {/* The strip ends on round buttons on no plate, their words under them: "Add" (who edits this board)
              beside "See all". */}
          <View style={styles.ends}>
            {canAdd ? (
              <StripButton icon="plus" label={t("widgets.add.word")} said={t("widgets.add.label")} onPress={add} />
            ) : null}
            <StripButton icon="right" label={t("dashboards.seeAll")} onPress={seeAll} />
          </View>
        </SideScroll>
      ) : (
        <EmptyState
          size="inline"
          title={t("dashboards.empty.title")}
          subtitle={t(canAdd ? "dashboards.empty.text" : "dashboards.empty.viewer")}
          action={
            <View style={styles.emptyActions}>
              {canAdd && <Button variant="secondary" size="sm" wrap label={t("widgets.add.label")} onPress={add} />}
              <Button variant="ghost" size="sm" wrap label={t("dashboards.seeAllBoards")} onPress={seeAll} />
            </View>
          }
        />
      )}
    </CollapsibleSection>
  );
});

/** A round button at the strip's end, its words under it; `said` is what VoiceOver reads when the words are short. */
function StripButton({
  icon,
  label,
  said,
  onPress,
}: {
  icon: IconName;
  label: string;
  said?: string;
  onPress: () => void;
}) {
  const c = useColors();
  const { shadows } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={said ?? label}
      style={({ pressed }) => [styles.all, pressed && styles.pressed]}
    >
      <View
        style={[
          styles.allButton,
          { backgroundColor: c.raised, boxShadow: `0px 0px 0px 0.5px ${c.line2}, ${shadows.e1}` },
        ]}
      >
        <Icon name={icon} size={20} color={c.ink2} />
      </View>
      <Text variant="footnote" tone="muted" style={styles.medium} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  medium: { fontWeight: "500" },
  // Room above and below: the cards' hairline and shadow are never cut by the strip's edge.
  strip: { paddingHorizontal: 16, gap: GAP, paddingTop: 4, paddingBottom: 6 },
  // The end's buttons side by side, as one pair (each its own 84 of room).
  ends: { flexDirection: "row" },
  all: { width: 84, alignItems: "center", justifyContent: "center", gap: 8 },
  allButton: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center" },
  pressed: { opacity: 0.7 },
  item: { width: STRIP_WIDGET },
  wide: { width: STRIP_WIDE },
  emptyActions: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 8 },
});
