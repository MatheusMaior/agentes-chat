import { rightHandOf } from "@agenteschat/client/lib/right-hand";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { FlatList, type ListRenderItemInfo, StyleSheet } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { RefreshControl, SkeletonList } from "@/ui";
import { NavBarScrim, router, useScrolledBar } from "@/ui/navigation";
import { usePane, useReadableSide } from "@/ui/pane";
import { closeWaitingRows } from "@/ui/swipe-open";
import { useRowMenus } from "../channel-sectors/menus";
import { FirstUse, LoadFailed } from "../shared/FirstUse";
import { useColors, useDirectory, usePullRefresh } from "../shared/hooks";
import { FocusLive, PushedHeader } from "../shared/parts";
import { useWorkingNow } from "../shared/queries";
import { SheetHostProvider } from "../shared/SheetHost";
import { useHidesQuietGeneral } from "./ChatsScreen";
import { filterRows, type ListFilter } from "./filter";
import { HomeRow } from "./HomeRow";
import { NoneLeft } from "./ListFilters";
import { type ConversationRow, recentRows, rightHandPin, withoutQuietGeneral } from "./logic";
import { useRowStates } from "./useHomeNow";
import { useConversationRows, useRowReader } from "./useRows";
import { useWaitingItems } from "./useWaitingItems";

/** Rows whose agent moves (a long list stays light). */
const LIVE_ROWS = 8;

/** Rows drawn on the push: a tall phone's screen of them, the rest as the list scrolls. */
const FIRST_ROWS = 14;

/**
 * Screens of rows kept drawn around what shows (the one on screen and three each side): each row is a swipe with its
 * own face, so a workspace with hundreds of conversations never holds them all.
 */
const ROW_WINDOW = 7;

const rowKey = (r: ConversationRow) => r.key;
/** A list that moves closes a row waiting open on its swipe, as the home's does. */
const onDrag = () => void closeWaitingRows();
/** No rows while the first page loads: the stand-ins show in their place. */
const NO_ROWS: readonly ConversationRow[] = [];

/**
 * Recentes in full, pushed from its "See all" on Conversas: every conversation (agents', people's and channels') by
 * latest activity with no grouping, or only those the words over the home's list chose (`show`), in the home's own rows: one tap deeper a row behaves as it does there (a swipe to
 * pin it or silence a channel, the long press's menu), under the same large title, and the same rows of its shape stand
 * in while it loads. An agent's row says it waits on you, or what it is doing. As on the home, the right hand has its
 * own field there and isn't listed, and a personal workspace (ADR 0159) leaves a quiet #general out while its person is
 * alone in it. The rows are a virtualized list, the screen's first scroll view (the system's large title folds over it):
 * only those near the screen are drawn. On Android, as on the other pushed lists with a large title, the bar takes the
 * bars' tone once the rows scroll under it (`useScrolledBar`), and the three-button navigation keeps its band over them
 * (`NavBarScrim`).
 */
export function ConversationListScreen({ show = "all" }: { show?: ListFilter }) {
  return (
    <SheetHostProvider>
      <ConversationList show={show} />
    </SheetHostProvider>
  );
}

function ConversationList({ show }: { show: ListFilter }) {
  const { t } = useTranslation();
  const c = useColors();
  const insets = useSafeAreaInsets();
  // On a large screen the rows keep to the readable column (ADR 0212), as `ReadableColumn` keeps a scroll view's.
  const side = useReadableSide();
  // In a pane (ADR 0212) the bar is the pane's: no navigator's bar to tone.
  const onScroll = useScrolledBar(usePane() === null);
  const list = useConversationRows();
  const { factsOf, waitsOf } = useRowReader();
  const dir = useDirectory();
  const hideGeneral = useHidesQuietGeneral();
  // The right hand has its own field on Conversas, never a row here (ADR 0137).
  const all = withoutQuietGeneral(rightHandPin(list.rows, rightHandOf(dir.agents)).rows, hideGeneral);
  const work = useWorkingNow();
  const waiting = useWaitingItems();
  const stateOf = useRowStates({ rows: list.rows, work, waiting: waiting.items });
  // As on the home, what the words look for is looked for in every conversation, the ones left out here too.
  const rows =
    show === "all" ? recentRows(all) : filterRows(recentRows(list.rows), show, (r) => waitsOf(r, stateOf(r)));
  const pull = usePullRefresh(list.refetch);
  // The home's own handlers for its rows: the long press's menu, and what the swipe's keys say.
  const { openRowMenu, rowActionsOf, favoriteOf, markOf } = useRowMenus();
  const holdLabel = t("sidebarFavorites.add");
  const renderRow = useCallback(
    ({ item: r, index: i }: ListRenderItemInfo<ConversationRow>) => (
      <HomeRow
        row={r}
        facts={factsOf(r, stateOf(r))}
        live={i < LIVE_ROWS}
        favorite={favoriteOf(r)}
        mark={markOf(r)}
        onHold={openRowMenu}
        holdLabel={holdLabel}
        holdActions={rowActionsOf}
      />
    ),
    [factsOf, stateOf, favoriteOf, markOf, openRowMenu, holdLabel, rowActionsOf],
  );
  const firstStep = {
    place: "chats" as const,
    acts: true,
    label: t("mobile.empty.chats.action"),
    icon: "chat" as const,
    onPress: () => router.push("/new-chat"),
  };
  return (
    <>
      <PushedHeader
        title={t(show === "all" ? "mobile.chats.recent" : `mobile.chats.filter.${show}`)}
        solid={false}
        largeTitle
      />
      <FocusLive>
        <FlatList
          data={list.loading ? NO_ROWS : rows}
          keyExtractor={rowKey}
          renderItem={renderRow}
          initialNumToRender={FIRST_ROWS}
          windowSize={ROW_WINDOW}
          contentInsetAdjustmentBehavior="automatic"
          style={[styles.screen, { backgroundColor: c.bg }]}
          contentContainerStyle={{ paddingHorizontal: side, paddingBottom: insets.bottom + 24 }}
          onScrollBeginDrag={onDrag}
          {...(onScroll ? { onScroll, scrollEventThrottle: 16 } : {})}
          refreshControl={<RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} />}
          ListEmptyComponent={
            list.loading ? (
              <SkeletonList rows={6} roomy />
            ) : list.failed && rows.length === 0 ? (
              <LoadFailed onRetry={() => void list.refetch()} size="page" />
            ) : show !== "all" ? (
              <NoneLeft filter={show} />
            ) : (
              <FirstUse {...firstStep} />
            )
          }
        />
      </FocusLive>
      <NavBarScrim color={c.bg} />
    </>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
});
