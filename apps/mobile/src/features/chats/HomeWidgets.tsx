import { frozenBoard, homeDashboardPicker, useHomeBoard, useSetHomeDashboard, type Widget } from "@agenteschat/client";
import { phoneSpan } from "@agenteschat/ui/widgets/spec";
import { memo, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";
import { useOrg } from "@/providers/org";
import {
  Icon,
  type IconName,
  ListRow,
  PAGE_X,
  Pressable,
  ROOMY_ROW,
  SideScroll,
  Text,
  useFontScale,
  usePulse,
  useTheme,
} from "@/ui";
import { router } from "@/ui/navigation";
import { SPACE } from "@/ui/rhythm";
import { newWidgetHref } from "../dashboards/BoardScreen";
import { HOME, stripCardHeight, widgetsInOrder } from "../dashboards/logic";
import { useDefaultDashboardAction } from "../dashboards/menu";
import { WidgetPeek } from "../dashboards/WidgetPeek";
import { useFailed } from "../routines/hooks";
import { LoadFailed } from "../shared/FirstUse";
import { useColors } from "../shared/hooks";
import { type PickOption, pickOne } from "../shared/PickerSheet";
import { Tile } from "../shared/parts";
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
 * The home's widgets (ADR 0135 §15, §24): a strip of cards with no title, since each says what it is, that ends on what
 * there is to do with them (add one, switch boards when there are several, see them all). Each widget takes one or two
 * columns; tapping one opens it. A board with none yet is one row in the list's own shape, the way to the first one,
 * and nothing at all for who can't add one.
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
  // Boards besides My Home: there is one to switch to.
  const several = (home.list?.dashboards.length ?? 0) > 0;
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
  if (!home.error && !home.loading && widgets.length === 0 && !canAdd && !several) return null;
  // Closed on this phone before, it keeps its title, which opens it again.
  return (
    <CollapsibleSection
      title={title}
      roomy
      bare
      collapsed={collapsed}
      onToggle={onToggle}
      {...(hold ? { hold: hold(title) } : {})}
    >
      {home.error ? (
        <LoadFailed size="inline" onRetry={() => void home.refetch()} />
      ) : home.loading ? (
        <StripLoading />
      ) : widgets.length > 0 ? (
        <SideScroll
          key={board?.id}
          accessibilityLabel={title}
          snapToOffsets={stripStops(widgets)}
          decelerationRate="fast"
          contentContainerStyle={styles.strip}
        >
          {widgets.map((w) => (
            <View key={w.id} style={isWide(w) ? styles.wide : styles.item}>
              <WidgetPeek widget={w} canEdit={canAdd} board={where} compact />
            </View>
          ))}
          {/* The strip ends on round buttons on no plate, their words under them: "Add" (who edits this board), the
              other boards when there are some, "See all". */}
          <View style={styles.ends}>
            {canAdd ? (
              <StripButton icon="plus" label={t("widgets.add.word")} said={t("widgets.add.label")} onPress={add} />
            ) : null}
            {several ? <StripButton icon="swap" label={t("dashboards.switch")} onPress={switchBoard} /> : null}
            <StripButton icon="right" label={t("dashboards.seeAll")} onPress={seeAll} />
          </View>
        </SideScroll>
      ) : (
        <ListRow
          roomy
          leading={<ChartTile />}
          title={canAdd ? t("dashboards.empty.title") : t("dashboards.switch")}
          sub={canAdd ? t("mobile.chats.firstWidget") : title}
          subLines={1}
          chevron
          opens={canAdd}
          accessibilityRole="button"
          onPress={canAdd ? add : switchBoard}
        />
      )}
    </CollapsibleSection>
  );
});

/** Where a conversation's row has a face: the chart of what will stand here. */
function ChartTile() {
  const c = useColors();
  return (
    <Tile size={ROOMY_ROW.avatar}>
      <Icon name="chart" size={22} color={c.muted} />
    </Tile>
  );
}

/** The strip while its board loads: cards of its own size, so nothing under it moves when they land. */
function StripLoading() {
  const c = useColors();
  const pulse = usePulse();
  const height = stripCardHeight(useFontScale());
  return (
    <Animated.View
      style={[styles.strip, styles.loading, pulse]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {[0, 1, 2].map((i) => (
        <View key={i} style={[styles.item, styles.bone, { height, backgroundColor: c.plate }]} />
      ))}
    </Animated.View>
  );
}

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
      <Text variant="footnote" tone="muted" style={styles.word} numberOfLines={2}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  word: { fontWeight: "500", textAlign: "center" },
  // A step off what stands over it, with room above and below for the cards' hairline and shadow.
  strip: { paddingHorizontal: PAGE_X, gap: GAP, paddingTop: SPACE[3], paddingBottom: SPACE[2] },
  loading: { flexDirection: "row", overflow: "hidden" },
  bone: { borderRadius: 20, borderBottomLeftRadius: 6 },
  // The end's buttons side by side, as one pair (each its own 84 of room).
  ends: { flexDirection: "row" },
  all: { width: 84, alignItems: "center", justifyContent: "center", gap: 8 },
  allButton: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center" },
  pressed: { opacity: 0.7 },
  item: { width: STRIP_WIDGET },
  wide: { width: STRIP_WIDE },
});
