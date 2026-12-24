import { busyWidgets, type Widget } from "@agenteschat/client";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { RefreshControl, useToast } from "@/ui";
import { router } from "@/ui/navigation";
import { FirstUse } from "../shared/FirstUse";
import { usePullRefresh } from "../shared/hooks";
import { PushedLargeTitle } from "../shared/PushedLargeTitle";
import { useBoard, useWidgetMode } from "./hooks";
import { mosaicRuns, snapHeight } from "./kinds";
import { HOME, widgetsInOrder } from "./logic";
import { useBoardMenu } from "./menu";
import { MissingScreen, ProposalBanner, useBoardAudience } from "./parts";
import { WidgetPeek } from "./WidgetPeek";

/** While a widget is being built or updated, the board is asked again this often (events usually come first). */
const BUSY_POLL_MS = 15_000;

/** "New widget" for a board (`home` for My Home). */
export const newWidgetHref = (dashboardId: string) => `/widget-new?dashboardId=${dashboardId}` as const;

/**
 * A dashboard, pushed (ADR 0135), with a large title as Routines (the system's on iOS, folding into the bar as it
 * scrolls; drawn on Android, the bar's title fading in). Under the name an agent's request to publish it; then its widgets on two columns (a 2-wide one takes the whole row, a 2-high one draws its
 * data big), or "Add widget" when empty. Who sees it is the bar's globe or lock (Share for who may change it, else a
 * tap says it), then "+" and "…" (Organize, Rename, Pin, Delete). `id` is `home` for My Home,
 * made the first time it is opened.
 */
export function BoardScreen({ id }: { id: string }) {
  const { t } = useTranslation();
  const { board, loading, failed, refetch } = useBoard(id);
  const menu = useBoardMenu(board);
  const pull = usePullRefresh(refetch);
  const audience = useBoardAudience();
  const toast = useToast();
  const busy = board ? busyWidgets(board.widgets).length > 0 : false;
  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(() => void refetch(), BUSY_POLL_MS);
    return () => clearInterval(timer);
  }, [busy, refetch]);
  if (!board) {
    return (
      <MissingScreen
        title={id === HOME ? t("dashboards.home") : ""}
        state={loading ? "loading" : failed ? "failed" : "gone"}
        onRetry={() => void refetch()}
        gone={t("dashboards.errors.notFound")}
      />
    );
  }
  const home = board.kind === "home";
  const title = home ? t("dashboards.home") : board.title;
  const add = () => router.push(newWidgetHref(home ? HOME : board.id));
  const share = () => router.push(`/board-share/${board.id}`);
  const widgets = widgetsInOrder(board.widgets);
  const runs = mosaicRuns(widgets.map((w) => ({ w: w.layout.w, widget: w })));
  const cell = (w: Widget) => (
    <MosaicCell key={w.id} widget={w} canEdit={board.canEdit} board={{ id: home ? HOME : board.id, home }} />
  );
  return (
    <PushedLargeTitle
      title={title}
      grouped
      refreshControl={<RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} />}
      // The system's own bar buttons: who sees it, a new widget and the "…" (the system's menu on iOS).
      actions={[
        ...(home
          ? []
          : [
              {
                icon: board.audience === "workspace" ? ("globe" as const) : ("lock" as const),
                sf: board.audience === "workspace" ? ("globe" as const) : ("lock" as const),
                label: board.canManage ? t("dashboards.share.action") : audience(board).title,
                onPress: board.canManage
                  ? share
                  : () => toast({ ...audience(board), icon: board.audience === "workspace" ? "globe" : "lock" }),
              },
            ]),
        // Empty, the page's own "Add widget" is the one way in.
        ...(board.canEdit && widgets.length > 0
          ? [{ icon: "plus" as const, sf: "plus" as const, label: t("widgets.add.label"), onPress: add }]
          : []),
        ...(menu ? [menu] : []),
      ]}
    >
      <View style={styles.in}>
        <ProposalBanner board={board} />
        {widgets.length === 0 ? (
          <FirstUse place="board" size="panel" acts={board.canEdit} label={t("widgets.add.label")} onPress={add} />
        ) : (
          <View style={styles.grid}>
            {runs.map((run) =>
              "wide" in run ? (
                cell(run.wide.widget)
              ) : (
                <View key={[...run.left, ...run.right].map((x) => x.widget.id).join("+")} style={styles.row}>
                  <View style={styles.column}>{run.left.map((x) => cell(x.widget))}</View>
                  <View style={styles.column}>{run.right.map((x) => cell(x.widget))}</View>
                </View>
              ),
            )}
          </View>
        )}
      </View>
    </PushedLargeTitle>
  );
}

/** Between the widgets, across and down. */
const GAP = 10;

/**
 * A widget on the board's mosaic: as tall as what it shows, up to the board's next step, so neighbors that nearly
 * match end on one line (their agent's feet side by side). Measured once as it is, then held at its step; measured
 * again when what it shows changes.
 */
function MosaicCell({
  widget: w,
  board,
  canEdit,
}: {
  widget: Widget;
  board: { id: string; home: boolean };
  canEdit: boolean;
}) {
  const { mode, setMode } = useWidgetMode(w.id);
  const key = `${mode}|${w.status}|${w.refreshedAt ?? ""}|${w.layout.w}|${w.layout.h}`;
  const [snap, setSnap] = useState<{ key: string; height: number } | null>(null);
  const held = snap?.key === key ? snap.height : undefined;
  return (
    <View
      style={held ? { minHeight: held } : null}
      onLayout={(e) => {
        if (held) return;
        const height = snapHeight(Math.round(e.nativeEvent.layout.height), GAP);
        setSnap((was) => (was?.key === key && was.height === height ? was : { key, height }));
      }}
    >
      <WidgetPeek widget={w} canEdit={canEdit} board={board} boardMode={mode} onModeChange={setMode} />
    </View>
  );
}

const styles = StyleSheet.create({
  in: { paddingHorizontal: 16, gap: 10 },
  grid: { gap: GAP },
  // Two columns of half widgets, each as tall as its own widgets: a mosaic, never a row stretched to its tallest.
  row: { flexDirection: "row", alignItems: "flex-start", gap: GAP },
  column: { flex: 1, minWidth: 0, gap: GAP },
});
