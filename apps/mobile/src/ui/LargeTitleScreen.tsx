import { type NativeStackNavigationOptions, Stack, useIsFocused } from "expo-router";
import { useHeaderHeight } from "expo-router/react-navigation";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { Platform, type ScrollEvent, StyleSheet, View } from "react-native";
import { useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";
import Animated, {
  type AnimatedRef,
  type SharedValue,
  useAnimatedRef,
  useAnimatedStyle,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { frameClock } from "@/agent/clock";
import { LivePause, useStillWhileScrolling } from "@/agent/live";
import { CoverBarBackdrop, CoverParallax, FadingHeaderTitle } from "./cover";
import { type HeaderAction, useHeaderActionOptions } from "./headerActions";
import { InSectionSheet } from "./inSectionSheet";
import { LargeTitleHead, useLargeTitleScroll } from "./LargeTitleHead";
import { useScrollUnderPushedOptions } from "./navigation";
import { PULL_TINT, PullOrbit } from "./PullOrbit";
import { ReadableColumn, usePane, usePaneHeader } from "./pane";
import { RefreshControl } from "./RefreshControl";
import { SCREEN_X } from "./rhythm";
import { SearchSwap } from "./SearchSwap";
import { closeWaitingRows } from "./SwipeRow";
import { pullWhileSearching } from "./search-swap";
import { SearchSlot, type SearchSlotBar, type SearchSlotValue } from "./searchSlot";
import { os, Text } from "./Text";
import { ToolbarFade } from "./ToolbarFade";
import { useTheme } from "./theme";
import { titleFold } from "./title-snap";

/**
 * What the tab roots keep at their foot, over the tab bar (the work-along strip where the bar has no accessory): what
 * it draws, and the room their lists keep for it at their end, so no row moves under it. `own`: our bar stands in the
 * system tab bar's place (`features/dock`), drawn by the tabs' layout: the room is all of it, over the bottom safe
 * area.
 */
export const TabFoot = createContext<{ node: ReactNode; height: number; own?: boolean } | null>(null);

/** A pull to refresh: whether it is reloading, and what a pull does (`usePullRefresh`). */
export interface PullRefresh {
  refreshing: boolean;
  onRefresh: () => void;
}

export interface LargeTitleScreenProps {
  title: string;
  /** A line under the large title (it scrolls with the content). */
  subtitle?: string;
  /** Buttons in the bar (native bar buttons on iOS). */
  actions?: HeaderAction[];
  /** The bar's leading item (the workspace's mark, which opens Você; the X that ends a choice). */
  left?: ReactNode;
  /** Native buttons on the bar's leading side (iOS). */
  leftActions?: HeaderAction[];
  /** Under the large title, scrolling with it (Conversas: the greeting and what changed). */
  below?: ReactNode;
  /**
   * The large title drawn in the content rather than the system's (iOS), for art standing behind the bar and the
   * title that scrolls along with them (`backdrop`: Conversas' sky). Android always draws it: its bar has none.
   */
  drawnTitle?: boolean;
  /** Art behind the clear bar, the large title and `below`, with `drawnTitle` (Conversas: the sky). */
  backdrop?: ReactNode;
  children?: ReactNode;
  /**
   * Pull to refresh. Under the system's large title, the system's wheel (as on the pushed screens); where the title is
   * drawn, the pixel orbit in the gap a pull-down opens, the wheel hidden on iOS (`PullOrbit`). While a search at the
   * root's foot shows its content in the list, a pull asks for the search's results instead (`SearchSlot`). In a
   * section sheet there is none (`RefreshControl`): a drag down from the list's top moves the sheet.
   */
  pull?: PullRefresh;
  /** Room under the content (default 24; the system already keeps content clear of the tab bar). */
  bottomInset?: number;
  /** The person starts scrolling the list (Conversas closes its open "Esperando você" card). */
  onScrollBeginDrag?: () => void;
  /** The list came to rest after a scroll (let go without a glide, or at the glide's end): the Drive's cards look. */
  onScrollEnd?: () => void;
  /**
   * Drawn fixed over the screen's foot, under the bar's band and the tab foot, never scrolling: what shows as the list
   * is pulled past its end (Conversas: the team peeking up from behind the tab bar), handed the list's scroll view to
   * read the pull from on the UI thread, and how much of the screen the bar (`top`) and the tab bar and foot (`bottom`)
   * cover. Used with `drawnTitle`.
   */
  pastEnd?: (scroll: AnimatedRef<Animated.ScrollView>, edges: { top: number; bottom: number }) => ReactNode;
  /**
   * The grouped gray background (settings-like screens) with white cards on it; the tabs, lists and chat
   * stay on the plain (white, in light) background.
   */
  grouped?: boolean;
  /**
   * The large title folded away and the bar's own title in its place (a search field under it took the focus, as
   * the system's search bar rises into the navigation); content that should slide up with it carries a
   * `LinearTransition` layout.
   */
  collapsed?: boolean;
  /**
   * Wraps the whole screen in views of the caller's (Chats: the swipe that opens You, `features/you-sky`). They
   * hold the screen as their first child, so the scroll view still leads the chain of first views the system follows.
   */
  frame?: ((screen: ReactNode) => ReactNode) | undefined;
}

/**
 * A tab's root screen (Conversas, Drive, Agentes, Caixa, Buscar). On iOS the large title is the system's, as on
 * the pushed screens (`PushedLargeTitle`): it folds into the bar as the list scrolls and the bar takes the system's
 * material over what passes under it, so the title and the buttons always read. Where art stands behind the bar
 * (`drawnTitle`), and on Android, the title is drawn in the content instead. Agents inside stop moving while the
 * screen is not showing.
 *
 * On both paths the scroll view is the screen's first view, and what stands at its foot comes after it: the system
 * finds the list there for the bar at the top. A root that carries the iPhone's bottom toolbar (`features/dock`) lays a
 * light fade over the list's foot under it (`ToolbarFade`), where iOS 26 drew no soft edge of its own.
 */
export function LargeTitleScreen(own: LargeTitleScreenProps) {
  // A pane has no navigation bar to hold the system's large title (ADR 0212): there it is always drawn.
  const pane = usePane();
  // A search on at a tab root's foot (`SearchSlot`) answers here, in the root's own list (`SearchSwap`).
  const slot = useContext(SearchSlot);
  // A frame draws the same screen inside it (`frame`).
  const { frame, ...bare } = own;
  if (frame) return frame(<LargeTitleScreen {...bare} />);
  const base = pane ? { ...own, drawnTitle: true } : own;
  // While the search's content is in view, a pull asks for the search's again and what the root draws past the list's
  // end steps aside. The list keeps its refresh control (`pullWhileSearching`): one taken away remounts its content.
  const props: ScreenProps = slot?.active
    ? { ...base, slot, pull: pullWhileSearching(base.pull, slot.pull), pastEnd: undefined }
    : { ...base, slot };
  return IOS && !props.drawnTitle ? <SystemTitleScreen {...props} /> : <DrawnTitleScreen {...props} />;
}

/** A tab root's props, and the search at its foot when it has one (the iPhone's toolbar, `SearchSlot`). */
type ScreenProps = LargeTitleScreenProps & { slot: SearchSlotValue | null };

/**
 * The bar's items while a search at the root's foot is on (`SearchSlotBar`): its close alone, at the leading side, in
 * place of the root's buttons and mark. Null: the screen's own.
 */
function searchItems(search: SearchSlotBar | null) {
  return search ? { leftActions: [search.close] } : null;
}

/**
 * The list's drag and glide handlers that hold the idle faces still while it moves, as a conversation's do
 * (`useStillWhileScrolling`: their frames share the thread that places the rows; an agent at work keeps moving): a
 * drag or a glide holds them, its end lets them go. Each also runs the screen's own handler for that event (`then`),
 * and either end the screen's `onScrollEnd`, as the pushed screens' large title does (`PushedLargeTitle`).
 */
function useStillList(then: {
  onScrollBeginDrag?: (() => void) | undefined;
  onScrollEndDrag?: ((e: ScrollEvent) => void) | undefined;
  onMomentumScrollEnd?: ((e: ScrollEvent) => void) | undefined;
  onScrollEnd?: (() => void) | undefined;
}) {
  const { hold, settle } = useStillWhileScrolling();
  const {
    onScrollBeginDrag: began,
    onScrollEndDrag: dragEnded,
    onMomentumScrollEnd: glideEnded,
    onScrollEnd: ended,
  } = then;
  const onScrollBeginDrag = useCallback(() => {
    hold();
    closeWaitingRows();
    began?.();
  }, [hold, began]);
  const onScrollEndDrag = useCallback(
    (e: ScrollEvent) => {
      settle();
      dragEnded?.(e);
      ended?.();
    },
    [settle, dragEnded, ended],
  );
  const onMomentumScrollEnd = useCallback(
    (e: ScrollEvent) => {
      settle();
      glideEnded?.(e);
      ended?.();
    },
    [settle, glideEnded, ended],
  );
  return { onScrollBeginDrag, onScrollEndDrag, onMomentumScrollBegin: hold, onMomentumScrollEnd };
}

/**
 * The system's large title over the tab's scroll view, set up as the pushed screens': the system's bar (the tab
 * stacks' clear one is for a drawn title, and under it the system's large title never folded while the list scrolled
 * inside the tabs) and the scroll view as the screen's first view, insets left to the system.
 */
function SystemTitleScreen({
  title,
  subtitle,
  actions,
  left,
  leftActions,
  below,
  children,
  pull,
  bottomInset = 24,
  onScrollBeginDrag,
  onScrollEnd,
  grouped = false,
  collapsed: folded = false,
  slot,
}: ScreenProps) {
  const { colors } = useTheme();
  const focused = useIsFocused();
  const inSheet = useContext(InSectionSheet);
  const foot = useContext(TabFoot);
  const bar = useScrollUnderPushedOptions();
  const searching = slot?.active ?? false;
  const search = slot?.bar ?? null;
  // The large title folds away while the search's content is in view, as for a field under it: the bar keeps one
  // height while the search's results scroll, and never grows back over them.
  const collapsed = folded || searching;
  const actionOptions = useHeaderActionOptions(searchItems(search) ?? { right: actions, left, leftActions });
  const still = useStillList({ onScrollBeginDrag, onScrollEnd });
  const headerHeight = useHeaderHeight();
  const list = useAnimatedRef<Animated.ScrollView>();
  const barTitle = search?.title ?? title;
  // Stable options: `setOptions` runs when the title or the actions change, not on every render.
  const options = useMemo<NativeStackNavigationOptions>(
    () => ({
      ...actionOptions,
      ...bar,
      title: barTitle,
      headerTitle: barTitle,
      // Folded away for a search, the bar's own title stands.
      headerLargeTitleEnabled: !collapsed,
      headerLargeTitleShadowVisible: false,
      headerLargeTitleStyle: { color: colors.ink },
    }),
    [actionOptions, bar, barTitle, collapsed, colors.ink],
  );
  const content = () => (
    <>
      {subtitle ? (
        <Text variant="small" tone="muted" style={styles.subtitle}>
          {subtitle}
        </Text>
      ) : null}
      {below}
      {/* On a large screen the content keeps to the readable column (ADR 0212). */}
      <ReadableColumn>{children}</ReadableColumn>
    </>
  );
  return (
    <>
      <Stack.Screen options={options} />
      <LivePause paused={!focused}>
        <Animated.ScrollView
          ref={list}
          contentInsetAdjustmentBehavior="automatic"
          style={[styles.screen, { backgroundColor: grouped ? colors.grouped : colors.bg }]}
          onScrollBeginDrag={still.onScrollBeginDrag}
          onScrollEndDrag={still.onScrollEndDrag}
          onMomentumScrollBegin={still.onMomentumScrollBegin}
          onMomentumScrollEnd={still.onMomentumScrollEnd}
          refreshControl={pull ? <RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} /> : undefined}
          keyboardDismissMode="on-drag"
          // Inside a section sheet the stack and sheet both deliver the touch. With "handled" the
          // scroll view can take it back from the button just to blur the field. A drag still dismisses.
          keyboardShouldPersistTaps={inSheet ? "always" : "handled"}
          automaticallyAdjustKeyboardInsets={inSheet}
          // The search's way back takes the list to where the root was, past what the search's content holds then
          // (React Native measures a scroll against the content it has; the root's own comes back in the same frame).
          scrollToOverflowEnabled={slot !== null}
          contentContainerStyle={{ paddingBottom: bottomInset + (foot?.height ?? 0) }}
        >
          {slot ? (
            // Its top under the bar's foot, which the insets left to the system put there.
            <SearchSwap active={searching} body={slot.body} scroll={list} rest={-headerHeight}>
              {content}
            </SearchSwap>
          ) : (
            content()
          )}
        </Animated.ScrollView>
      </LivePause>
      {slot ? <ToolbarFade color={grouped ? colors.grouped : colors.bg} /> : null}
      {searching ? null : foot?.node}
    </>
  );
}

/**
 * The large title in Funnel Display drawn as part of the content: it scrolls away with it, the bar's own title fades
 * in as it goes (like Mail's) and a scroll never rests with the title half gone (`useLargeTitleScroll`). The bar is
 * clear over the large title and turns into the system glass (iOS 26 scroll edge; a blur before; on Android the bars'
 * solid tone, Material 3's scrolled app bar) once content passes under it. On Android the list keeps room for the
 * keyboard at its end (`KeyboardRoom`), so what a search finds stays within reach while it is typed.
 */
function DrawnTitleScreen({
  title,
  subtitle,
  actions,
  left,
  leftActions,
  below,
  backdrop,
  children,
  pull,
  bottomInset = 24,
  onScrollBeginDrag,
  onScrollEnd,
  grouped = false,
  collapsed = false,
  pastEnd,
  slot,
}: ScreenProps) {
  const { colors } = useTheme();
  const headerHeight = useHeaderHeight();
  const safe = useSafeAreaInsets();
  const foot = useContext(TabFoot);
  const footRoom = foot?.height ?? 0;
  // The system tab bar's room, unless our bar stands in its place: then the foot's height is all of it.
  const tabBar = foot?.own ? 0 : TAB_BAR;
  const searching = slot?.active ?? false;
  const search = slot?.bar ?? null;
  // On iOS the scroll view is inset by the clear bar ourselves (contentInset, resting at minus the header
  // height): the automatic adjustment didn't apply under the tab stacks' clear bar inside the system tabs, so the
  // list rested under the bar with the large title hidden, shown only while pulled. Android lays it out from the top,
  // under the bar. Folded away for a search, or set aside for the search's content, there is no title to settle.
  const titled = useLargeTitleScroll(IOS ? headerHeight : 0, { snap: !collapsed && !searching });
  // The title's settling once the list stops, and the faces held still while it moves.
  const still = useStillList({
    onScrollBeginDrag,
    onScrollEndDrag: titled.onScrollEndDrag,
    onMomentumScrollEnd: titled.onMomentumScrollEnd,
    onScrollEnd,
  });
  const scroll = { ...titled, ...still };
  const { y } = scroll;
  const actionOptions = useHeaderActionOptions(searchItems(search) ?? { right: actions, left, leftActions });
  // The bar's plain title: the search's while it is on; the screen's, folded or under the search's content.
  const plainTitle = search?.title ?? (collapsed || searching ? title : null);
  // Stable options: `setOptions` runs when the title or the actions change, not on every render.
  const options = useMemo<NativeStackNavigationOptions>(
    () => ({
      ...actionOptions,
      title: plainTitle ?? title,
      // Folded, the bar's plain title stands (no fade to drive; set, not left out, as options merge); else it fades
      // in as the large one leaves.
      headerTitle: plainTitle ?? (() => <FadingHeaderTitle y={y} from={FOLD.barFrom} to={FOLD.barTo} text={title} />),
    }),
    [actionOptions, plainTitle, title, y],
  );
  // In a pane (ADR 0212) the same bar is the pane's own, clear over the art: the title that fades in, the mark at its
  // start, the buttons at its end. Outside one this sets nothing.
  const pane = usePane();
  const paneTitle = useMemo(
    () => (collapsed ? title : <FadingHeaderTitle y={y} from={FOLD.barFrom} to={FOLD.barTo} text={title} />),
    [collapsed, title, y],
  );
  usePaneHeader({
    title: paneTitle,
    left,
    leftActions,
    actions,
    over: true,
    // Its material comes in as its title does, as the system's bar outside a pane.
    scroll: { y, from: FOLD.barFrom, to: FOLD.barTo },
  });
  // The root's own content, handed its scroll: the list's, or while the search's content is in view, where the root
  // was (`SearchSwap`), so its title and art stay as they were as it fades.
  const root = (at: SharedValue<number>) => (
    <>
      {/* The art reaches up behind the clear bar and the status bar on both platforms (no band above it). */}
      <View style={backdrop ? { marginTop: -headerHeight, paddingTop: headerHeight } : undefined}>
        {/* As the agent's cover: it lags behind the list, and stretches into the gap a pull-down opens. */}
        {backdrop ? (
          <CoverParallax y={at} style={StyleSheet.absoluteFill}>
            {backdrop}
          </CoverParallax>
        ) : null}
        <LargeTitleHead y={at} title={title} subtitle={subtitle} collapsed={collapsed} tight={Boolean(below)} />
        {below}
      </View>
      <ReadableColumn>{children}</ReadableColumn>
    </>
  );
  return (
    <View style={[styles.screen, { backgroundColor: grouped ? colors.grouped : colors.bg }]}>
      {pane ? null : <Stack.Screen options={options} />}
      <TitleFocus>
        <Animated.ScrollView
          ref={scroll.ref}
          onScroll={scroll.onScroll}
          onScrollBeginDrag={scroll.onScrollBeginDrag}
          onScrollEndDrag={scroll.onScrollEndDrag}
          onMomentumScrollBegin={scroll.onMomentumScrollBegin}
          onMomentumScrollEnd={scroll.onMomentumScrollEnd}
          scrollEventThrottle={16}
          // The pixel orbit stands in for the wheel, hidden on iOS (Android keeps its own over the content). Android's
          // comes down under the clear bar (the list starts under it, at the top of the screen: from there it stopped
          // under the status bar, behind the bar's buttons), in the theme's colors (its white disc stayed in dark).
          refreshControl={
            pull ? (
              <RefreshControl
                refreshing={pull.refreshing}
                onRefresh={pull.onRefresh}
                tintColor={PULL_TINT}
                {...(IOS
                  ? {}
                  : { progressViewOffset: headerHeight, colors: [colors.ink], progressBackgroundColor: colors.raised })}
              />
            ) : undefined
          }
          contentInsetAdjustmentBehavior="never"
          {...(IOS
            ? {
                contentInset: { top: headerHeight, bottom: safe.bottom + tabBar + footRoom },
                scrollIndicatorInsets: { top: headerHeight, bottom: safe.bottom + tabBar + footRoom },
                contentOffset: { x: 0, y: -headerHeight },
              }
            : {})}
          keyboardDismissMode="on-drag"
          keyboardShouldPersistTaps="handled"
          // The search's way back takes the list to where the root was, past what the search's content holds then
          // (React Native measures a scroll against the content it has; the root's own comes back in the same frame).
          scrollToOverflowEnabled={slot !== null}
          contentContainerStyle={{
            paddingTop: IOS ? 0 : headerHeight,
            paddingBottom: bottomInset + (IOS ? 0 : footRoom),
          }}
        >
          {slot ? (
            // Its top under the clear bar, where the inset of the bar's height rests it (only the iPhone's toolbar has a
            // slot, so only iOS).
            <SearchSwap active={searching} body={slot.body} scroll={scroll.ref} rest={-headerHeight} y={y}>
              {root}
            </SearchSwap>
          ) : (
            root(y)
          )}
          {IOS ? null : <KeyboardRoom />}
          {pull ? (
            // On iOS the content starts under the bar's inset: the gap opens above that.
            <View pointerEvents="none" style={[styles.pullMark, { top: -PULL_MARK - (IOS ? headerHeight : 0) }]}>
              <PullOrbit refreshing={pull.refreshing} />
            </View>
          ) : null}
        </Animated.ScrollView>
      </TitleFocus>
      {/* Over the list's rows, under the team standing past its end: the rows soften under the toolbar, the agents
          standing at the foot stay whole. */}
      {slot ? <ToolbarFade color={grouped ? colors.grouped : colors.bg} /> : null}
      {pastEnd?.(scroll.ref, { top: headerHeight, bottom: IOS ? safe.bottom + tabBar + footRoom : footRoom })}
      <CoverBarBackdrop y={y} from={0} to={12} height={headerHeight} />
      {searching ? null : foot?.node}
    </View>
  );
}

/** Keep the outgoing title, cover and scroll view out of a focus change. The clock already holds the
 * whole screen still during a push. Switch its faces to their off-screen state once that hold ends. */
function TitleFocus({ children }: { children: ReactNode }) {
  const focused = useIsFocused();
  const [away, setAway] = useState(!focused);
  useEffect(() => {
    if (focused) setAway(false);
    else if (!away)
      return frameClock.watchStill((still) => {
        if (!still) setAway(true);
      });
  }, [focused, away]);
  return <LivePause paused={!focused && away}>{children}</LivePause>;
}

/**
 * Android: room at the list's end for the keyboard while it is up. The window doesn't shrink for it (the keyboard
 * library keeps the app edge to edge) and it rises over the tab bar, so without this the results under its top edge
 * stayed out of reach until a drag put it away. As tall as the keyboard stands over the list's foot, the navigation bar
 * and the system's navigation under it, following the keyboard as it moves.
 */
function KeyboardRoom() {
  const { height } = useReanimatedKeyboardAnimation();
  const { bottom } = useSafeAreaInsets();
  const under = NAV_BAR + bottom;
  const room = useAnimatedStyle(() => ({ height: Math.max(0, -height.value - under) }));
  return <Animated.View style={room} />;
}

const IOS = Platform.OS === "ios";
/** How the large title folds into the bar on this system. */
const FOLD = titleFold(os);
/** Room for the system tab bar over the list's end (iOS; the floating bar and its margin), so the last row clears it. */
const TAB_BAR = 76;
/** Android's navigation bar under a tab's root: Material Components' bottom navigation, 80 over the system's inset. */
const NAV_BAR = 80;

/** The pull-down's gap, where the orbit sits (the system's wheel takes about as much). */
const PULL_MARK = 56;

const styles = StyleSheet.create({
  screen: { flex: 1 },
  // Under the system's large title, at the screen's sides as the lists and cards under it.
  subtitle: { paddingHorizontal: SCREEN_X, paddingBottom: 10 },
  // Above the content's top edge: only a pull-down brings it into view (the system's wheel sits there too).
  pullMark: {
    position: "absolute",
    left: 0,
    right: 0,
    height: PULL_MARK,
    alignItems: "center",
    justifyContent: "center",
  },
});
