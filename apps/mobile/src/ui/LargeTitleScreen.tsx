import { type NativeStackNavigationOptions, Stack, useIsFocused } from "expo-router";
import { useHeaderHeight } from "expo-router/react-navigation";
import { type ReactNode, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { type LayoutChangeEvent, Platform, type ScrollEvent, StyleSheet, View, type ViewStyle } from "react-native";
import { useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";
import Animated, {
  type AnimatedRef,
  type AnimatedStyle,
  LayoutAnimationConfig,
  type SharedValue,
  useAnimatedReaction,
  useAnimatedRef,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import { frameClock } from "@/agent/clock";
import { LivePause, useStillWhileScrolling } from "@/agent/live";
import { BarFade } from "./BarFade";
import { BAR_FADE } from "./bar-fade";
import { CoverBarBackdrop, FadingHeaderTitle, useScrollFade } from "./cover";
import { chatScrollAnchor } from "./EdgeBlur";
import { type HeaderAction, useHeaderActionOptions } from "./headerActions";
import { LargeTitleHead, useLargeTitleScroll } from "./LargeTitleHead";
import { ListGlide, useListGlide } from "./list-glide";
import { useScrollUnderPushedOptions } from "./navigation";
import { PullDown, PulledContent, type PulledPage, useBouncePull, useFinger, usePulledPage } from "./PullDown";
import { PullOrbit } from "./PullOrbit";
import { ReadableColumn, usePane, usePaneHeader } from "./pane";
import { PULL_HOLDS } from "./pull-down";
import { type PullStage, usePullStage } from "./pull-stage";
import { RefreshControl } from "./RefreshControl";
import { SCREEN_X } from "./rhythm";
import { closeWaitingRows } from "./swipe-open";
import { FootFollow, FootGround } from "./TabFoot";
import { os, Text } from "./Text";
import { TabFoot, useCovered } from "./tab-foot";
import { TextCap } from "./text-scale";
import { useTheme } from "./theme";
import { systemHoldsTitle, titleFold } from "./title-snap";
import { CONTENT_MAX_SCALE } from "./type-scale";
import { useRestingBar } from "./useRestingBar";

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
  /** The bar's leading item (the X that ends a choice). */
  left?: ReactNode;
  /** The bar's last item, past `actions` (you, `useTabHeader`). */
  tail?: ReactNode;
  /** Native buttons on the bar's leading side (iOS). */
  leftActions?: HeaderAction[];
  /** Under the large title, scrolling with it (Conversas: the greeting and what changed). */
  below?: ReactNode;
  /**
   * The large title drawn in the content rather than the system's (iOS), for art standing behind the bar and the
   * title that scrolls along with them (`backdrop`: Conversas' sky). Android always draws it: its bar has none.
   */
  drawnTitle?: boolean;
  /**
   * What stands as the title in the bar itself, at its start, handed the list's scroll (Conversas: the workspace's name,
   * which folds as the list goes under it): no large title stands under the bar then, and `below` comes first. `title` is
   * still what the way back and a screen reader say. Used with `drawnTitle`, in place of `left`.
   */
  barTitle?: (y: SharedValue<number>) => ReactNode;
  /**
   * Art behind the clear bar, the large title and `below`, with `drawnTitle` (Conversas: the sky). It goes with the page;
   * what of it moves otherwise reads where the page is (`ArtPlace`).
   */
  backdrop?: (at: ArtPlace) => ReactNode;
  /** What the bar stands on once the list goes under it, in place of the page's own color. Used with `backdrop`. */
  barGround?: (at: ArtPlace) => ReactNode;
  children?: ReactNode;
  /** Moves the page under all of that (Conversas: up after the sky as the app opens). Used with `drawnTitle`. */
  moves?: AnimatedStyle<ViewStyle>;
  /**
   * Pull to refresh. Under the system's large title, the system's wheel (as on the pushed screens); where the title is
   * drawn, the pixel orbit in the gap a pull-down opens, the wheel hidden on iOS (`PullOrbit`).
   */
  pull?: PullRefresh;
  /**
   * Art that tells the pull in the orbit's place, over the `backdrop` and behind `below` (Conversas: an agent up from
   * behind its cloud). It goes with the page and reads what the pull is at (`PullPlace`). Android's list then goes down
   * with the finger as the iPhone's does (`PullDown`). Used with `drawnTitle` and `pull`, always or never.
   */
  pullArt?: (at: PullPlace) => ReactNode;
  /** Room under the content (default 24; the system already keeps content clear of the tab bar). */
  bottomInset?: number;
  /** The person starts scrolling the list (Conversas closes its open "Esperando você" card). */
  onScrollBeginDrag?: () => void;
  /** The list came to rest after a scroll (let go without a glide, or at the glide's end): the Drive's cards look. */
  onScrollEnd?: () => void;
  /** Whose list it is (Conversas: the workspace): another one's starts at its top. Used with `drawnTitle`. */
  of?: string;
  /**
   * What the list shows now (Conversas: the word chosen over it). Another choice leaves the page where it is scrolled
   * to, however little it brings (`useHeldPlace`). Used with `drawnTitle`.
   */
  shows?: string;
  /**
   * A list that holds a few rows and takes some more (`more`) each time its end comes near (`NEAR_END`): asked once for
   * each length it has, and again when it is another list (`of`). Used with `drawnTitle`.
   */
  grows?: { of: string; more: () => void };
  /**
   * Drawn fixed over the screen's foot, under the bar's band and the tab foot, never scrolling: what shows as the list
   * is pulled past its end (Conversas: the team peeking up from behind the tab bar) or what is out of view in it, handed
   * the list's scroll view to read the pull from on the UI thread, and what of the list is in sight. Used with
   * `drawnTitle`.
   */
  pastEnd?: (scroll: AnimatedRef<Animated.ScrollView>, sight: ListSight) => ReactNode;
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
   * Wraps the whole screen in views of the caller's (Conversas: the pull that uncovers the menu, `features/menu`). They
   * hold the screen as their first child, so the scroll view still leads the chain of first views the system follows.
   */
  frame?: ((screen: ReactNode) => ReactNode) | undefined;
}

/**
 * Where a page is, for the art behind its bar (`backdrop`) and what that turns into once the page goes under it
 * (`barGround`): how far it has gone up from rest, under zero while it is pulled down; the bar's height with the status
 * bar's; and how tall what stands under the bar over the art is (`below`).
 */
export interface ArtPlace {
  y: SharedValue<number>;
  bar: number;
  head: SharedValue<number>;
}

/** And what its pull is at, for the art that tells it (`pullArt`). */
export interface PullPlace extends ArtPlace, Omit<PulledPage, "down"> {
  stage: PullStage;
}

/**
 * What of a list is in sight, for what is drawn over it (`pastEnd`): the bar covers `top` of the screen and what stands
 * at the foot `bottom`, `screen` tall. The list has gone `y` from its top, in the points of its content, whose first
 * `lead` are already the bar's (Android lays it out from the screen's own top). `content` is how long it is.
 */
export interface ListSight {
  y: SharedValue<number>;
  screen: SharedValue<number>;
  content: SharedValue<number>;
  top: number;
  bottom: number;
  lead: number;
}

/**
 * A tab's root screen (Conversas, Drive, Agentes, Caixa, Buscar). On iOS the large title is the system's, as on
 * the pushed screens (`PushedLargeTitle`): it folds into the bar as the list scrolls and the bar takes the system's
 * material over what passes under it, so the title and the buttons always read. Where art stands behind the bar
 * (`drawnTitle`), and on Android, the title is drawn in the content instead. Agents inside stop moving while the
 * screen is not showing.
 *
 * On both paths the scroll view is the screen's first view, and what stands at its foot comes after it: the system
 * finds the list there for the bar at the top. Over our bar at the foot of a phone's tabs (`TabFoot`'s `bar`), the list
 * tells it how it moves (`FootFollow`) and its rows dissolve on their way under it (`FootGround`).
 *
 * Its words grow with the system's text size as far as a conversation's (`CONTENT_MAX_SCALE`): a tab is a list, and
 * past it a row told three letters of each name.
 */
export function LargeTitleScreen(own: LargeTitleScreenProps) {
  const inPane = usePane() !== null;
  // A frame draws the same screen inside it (`frame`).
  const { frame, ...props } = own;
  if (frame) return frame(<LargeTitleScreen {...props} />);
  const Titled = systemHoldsTitle(os, { drawn: props.drawnTitle === true, inPane })
    ? SystemTitleScreen
    : DrawnTitleScreen;
  return (
    <TextCap max={CONTENT_MAX_SCALE}>
      <Titled {...props} />
    </TextCap>
  );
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
  return { onScrollBeginDrag, onScrollEndDrag, onMomentumScrollBegin: hold, onMomentumScrollEnd, settle };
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
  tail,
  leftActions,
  below,
  children,
  pull,
  bottomInset = 24,
  onScrollBeginDrag,
  onScrollEnd,
  grouped = false,
  collapsed = false,
}: LargeTitleScreenProps) {
  const { colors } = useTheme();
  const safe = useSafeAreaInsets();
  const foot = useContext(TabFoot);
  const ownBar = foot?.bar;
  const covered = useCovered(ownBar);
  const barLook = useScrollUnderPushedOptions();
  const actionOptions = useHeaderActionOptions({ right: actions, tail, left, leftActions });
  const { rest, hold, release } = useRestingBar(useHeaderHeight(), pull?.refreshing ?? false);
  const still = useStillList({
    onScrollBeginDrag: useCallback(() => {
      hold();
      onScrollBeginDrag?.();
    }, [hold, onScrollBeginDrag]),
    onScrollEnd: useCallback(() => {
      release();
      onScrollEnd?.();
    }, [release, onScrollEnd]),
  });
  const list = useAnimatedRef<Animated.ScrollView>();
  const glide = useListGlide(list);
  // Stable options: `setOptions` runs when the title or the actions change, not on every render.
  const options = useMemo<NativeStackNavigationOptions>(
    () => ({
      ...actionOptions,
      ...barLook,
      title,
      headerTitle: title,
      // Folded away for a search, the bar's own title stands.
      headerLargeTitleEnabled: !collapsed,
      headerLargeTitleShadowVisible: false,
      headerLargeTitleStyle: { color: colors.ink },
    }),
    [actionOptions, barLook, title, collapsed, colors.ink],
  );
  const ground = grouped ? colors.grouped : colors.bg;
  return (
    <>
      <Stack.Screen options={options} />
      <TitleFocus covered={covered}>
        <Animated.ScrollView
          ref={list}
          contentInsetAdjustmentBehavior="automatic"
          style={[styles.screen, { backgroundColor: ground }]}
          // The search over it takes the tap on the status bar while it is open: with two lists it goes to neither.
          scrollsToTop={!covered}
          onScrollBeginDrag={still.onScrollBeginDrag}
          onScrollEndDrag={still.onScrollEndDrag}
          onMomentumScrollBegin={still.onMomentumScrollBegin}
          onMomentumScrollEnd={still.onMomentumScrollEnd}
          refreshControl={pull ? <RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} /> : undefined}
          keyboardDismissMode="on-drag"
          keyboardShouldPersistTaps="handled"
          // Our bar takes it to its top, which the insets left to the system put over what React Native counts.
          scrollToOverflowEnabled={ownBar !== undefined}
          contentContainerStyle={{ paddingBottom: bottomInset + (foot?.height ?? 0) }}
        >
          {subtitle ? (
            <Text variant="small" tone="muted" style={styles.subtitle}>
              {subtitle}
            </Text>
          ) : null}
          {below}
          {/* What is there as the screen opens doesn't fade in: a list already read came in on an empty screen. On a
              large one the content keeps to the readable column (ADR 0212). */}
          <LayoutAnimationConfig skipEntering>
            <ListGlide.Provider value={glide}>
              <ReadableColumn>{children}</ReadableColumn>
            </ListGlide.Provider>
          </LayoutAnimationConfig>
        </Animated.ScrollView>
      </TitleFocus>
      {ownBar ? (
        <>
          <FootFollow bar={ownBar} list={list} header={rest} under={safe.bottom} />
          <FootGround bar={ownBar} color={ground} />
        </>
      ) : null}
      {foot?.node}
    </>
  );
}

/**
 * The large title in Funnel Display drawn as part of the content: it scrolls away with it, the bar's own title fades
 * in as it goes (like Mail's) and a scroll never rests with the title half gone (`useLargeTitleScroll`). The bar is
 * clear over the large title and takes its ground once content passes under it: on iOS the page's own color, which the
 * rows dissolve into (`BarGround`), on Android the bars' solid tone, Material 3's scrolled app bar, and on both the
 * screen's own where it has one (`barGround`). On Android the list keeps room for the keyboard at its end
 * (`KeyboardRoom`), so what a search finds stays within reach while it is typed.
 */
function DrawnTitleScreen({
  title,
  subtitle,
  actions,
  left,
  tail,
  leftActions,
  barTitle,
  below,
  backdrop,
  barGround,
  children,
  moves,
  pull,
  pullArt,
  bottomInset = 24,
  onScrollBeginDrag,
  onScrollEnd,
  grouped = false,
  collapsed = false,
  of,
  shows,
  grows,
  pastEnd,
}: LargeTitleScreenProps) {
  const { colors } = useTheme();
  const headerHeight = useHeaderHeight();
  const safe = useSafeAreaInsets();
  const foot = useContext(TabFoot);
  const footRoom = foot?.height ?? 0;
  const ownBar = foot?.bar;
  const covered = useCovered(ownBar);
  // The system tab bar's room, unless our bar stands in its place: then the foot's height is all of it.
  const endInset = IOS ? safe.bottom + (ownBar ? 0 : TAB_BAR) + footRoom : 0;
  // On iOS the scroll view is inset by the clear bar ourselves (contentInset, resting at minus the header height), and
  // its tab leaves it alone (`keepsOwnInsets`), or the system adds the bar's height to that again. Android lays it out
  // from the top, under the bar. Folded away for a search or standing in the bar itself, there is no title to settle.
  const inBar = barTitle !== undefined;
  const titled = useLargeTitleScroll(IOS ? headerHeight : 0, { snap: !collapsed && !inBar });
  const told = pull !== undefined && pullArt !== undefined;
  // Android's own pull moves what the list holds; the iPhone's is the list's bounce (`useBouncePull`).
  const ownPull = told && !IOS;
  const page = usePulledPage();
  const stage = usePullStage(pull?.refreshing ?? false, told);
  // With art, the page stays down until the art is back.
  const loading = told ? stage !== "rest" : (pull?.refreshing ?? false);
  // The title's settling once the list stops, and the faces held still while it moves.
  const still = useStillList({
    onScrollBeginDrag,
    onScrollEndDrag: titled.onScrollEndDrag,
    onMomentumScrollEnd: titled.onMomentumScrollEnd,
    onScrollEnd,
  });
  const { settle } = still;
  const onPullEnd = useCallback(() => {
    settle();
    onScrollEnd?.();
  }, [settle, onScrollEnd]);
  const scroll = { ...titled, ...still };
  const { y } = scroll;
  const glide = useListGlide(scroll.ref);
  const head = useSharedValue(0);
  useBouncePull({
    page,
    list: scroll.ref,
    y,
    rest: headerHeight,
    holds: told ? PULL_HOLDS : PULL_MARK,
    loading,
    on: IOS && pull !== undefined,
    onRefresh: pull?.onRefresh,
  });
  const artY = useArtY(y, page);
  const onFinger = useFinger(y, page);
  const at = useMemo(() => ({ y: artY, bar: headerHeight, head }), [artY, headerHeight, head]);
  const pullAt = useMemo(
    () => ({ ...at, held: page.held, finger: page.finger, armed: page.armed, stage }),
    [at, page, stage],
  );
  const nearEnd = useNearEnd(y, grows);
  useStartsOver(scroll.ref, IOS ? headerHeight : 0, of);
  const least = useHeldPlace({ of, shows, y, screen: nearEnd.screen, inset: IOS ? headerHeight + endInset : 0 });
  const lead = barTitle ? barTitle(y) : left;
  const actionOptions = useHeaderActionOptions({ right: actions, tail, left: lead, leftActions });
  // Stable options: `setOptions` runs when the title or the actions change, not on every render.
  const options = useMemo<NativeStackNavigationOptions>(
    () => ({
      ...actionOptions,
      title,
      // Folded, the bar's plain title stands (no fade to drive; set, not left out, as options merge); else it fades
      // in as the large one leaves; none beside one that stands in the bar itself.
      headerTitle: collapsed
        ? title
        : inBar
          ? NO_TITLE
          : () => <FadingHeaderTitle y={y} from={FOLD.barFrom} to={FOLD.barTo} text={title} />,
    }),
    [actionOptions, collapsed, title, inBar, y],
  );
  // In a pane (ADR 0212) the same bar is the pane's own, clear over the art: the title that fades in, the mark at its
  // start, the buttons at its end. Outside one this sets nothing.
  const pane = usePane();
  const paneTitle = useMemo(
    () =>
      collapsed ? title : inBar ? null : <FadingHeaderTitle y={y} from={FOLD.barFrom} to={FOLD.barTo} text={title} />,
    [collapsed, title, inBar, y],
  );
  usePaneHeader({
    title: paneTitle,
    left: lead,
    leftActions,
    actions,
    tail,
    over: true,
    // Its material comes in as its title does, as the system's bar outside a pane.
    scroll: { y, from: FOLD.barFrom, to: FOLD.barTo },
  });
  const ground = grouped ? colors.grouped : colors.bg;
  const art = Boolean(backdrop) || told;
  const held = (
    <ListGlide.Provider value={glide}>
      {/* The bar's ground is ours (`BarGround`): the system's own edge under it is off while this list shows. */}
      {pane ? null : chatScrollAnchor}
      {/* The art reaches up behind the clear bar and the status bar on both platforms (no band above it). */}
      <View
        style={art ? { marginTop: -headerHeight, paddingTop: headerHeight } : undefined}
        onLayout={backdrop ? (e) => head.set(e.nativeEvent.layout.height - headerHeight) : undefined}
      >
        {backdrop?.(at)}
        {told ? pullArt?.(pullAt) : null}
        {inBar ? null : (
          <LargeTitleHead y={y} title={title} subtitle={subtitle} collapsed={collapsed} tight={Boolean(below)} />
        )}
        {below}
      </View>
      <LayoutAnimationConfig skipEntering>
        <ReadableColumn {...(moves ? { moves } : {})}>{children}</ReadableColumn>
      </LayoutAnimationConfig>
      {/* Under the bar's search the keyboard is the search's, whose own list keeps the room. */}
      {IOS || covered ? null : <KeyboardRoom under={ownBar ? footRoom : NAV_BAR + safe.bottom} />}
      {pull && !told ? (
        // On iOS the content starts under the bar's inset: the gap opens above that.
        <View pointerEvents="none" style={[styles.pullMark, { top: -PULL_MARK - (IOS ? headerHeight : 0) }]}>
          <PullOrbit refreshing={pull.refreshing} />
        </View>
      ) : null}
    </ListGlide.Provider>
  );
  const list = (
    <Animated.ScrollView
      ref={scroll.ref}
      // The search over it takes the tap on the status bar while it is open: with two lists it goes to neither.
      scrollsToTop={!covered}
      onScroll={scroll.onScroll}
      onScrollBeginDrag={scroll.onScrollBeginDrag}
      onScrollEndDrag={scroll.onScrollEndDrag}
      onMomentumScrollBegin={scroll.onMomentumScrollBegin}
      onMomentumScrollEnd={scroll.onMomentumScrollEnd}
      onLayout={nearEnd.onLayout}
      onContentSizeChange={nearEnd.onContentSizeChange}
      {...(told && IOS ? { onTouchStart: onFinger, onTouchMove: onFinger } : {})}
      scrollEventThrottle={16}
      // The screen's art or the pixel orbit stands in for the wheel. Android keeps its own over the content where there
      // is no art: it comes down under the clear bar (the list starts under it, at the top of the screen: from there it
      // stopped under the status bar, behind the bar's buttons).
      refreshControl={
        pull && !IOS && !told ? (
          <RefreshControl refreshing={loading} onRefresh={pull.onRefresh} progressViewOffset={headerHeight} />
        ) : undefined
      }
      // The page waits past its own top while it loads (`useBouncePull`).
      scrollToOverflowEnabled={IOS && pull !== undefined}
      contentInsetAdjustmentBehavior="never"
      {...(IOS
        ? {
            contentInset: { top: headerHeight, bottom: endInset },
            scrollIndicatorInsets: { top: headerHeight, bottom: endInset },
            contentOffset: { x: 0, y: -headerHeight },
          }
        : {})}
      keyboardDismissMode="on-drag"
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{
        paddingTop: IOS || ownPull ? 0 : headerHeight,
        paddingBottom: bottomInset + (IOS ? 0 : footRoom),
        minHeight: least,
      }}
    >
      {ownPull ? (
        <PulledContent page={page} top={headerHeight}>
          {held}
        </PulledContent>
      ) : (
        held
      )}
    </Animated.ScrollView>
  );
  return (
    <View style={[styles.screen, { backgroundColor: ground }]}>
      {pane ? null : <Stack.Screen options={options} />}
      <TitleFocus covered={covered}>
        {pull && ownPull ? (
          <PullDown
            page={page}
            list={scroll.ref}
            y={y}
            loading={loading}
            onRefresh={pull.onRefresh}
            onBegan={still.onScrollBeginDrag}
            onEnded={onPullEnd}
          >
            {list}
          </PullDown>
        ) : (
          list
        )}
      </TitleFocus>
      {/* Over the list's rows, under the team standing past its end, which stays whole. */}
      {ownBar ? (
        <>
          <FootFollow bar={ownBar} list={scroll.ref} header={IOS ? headerHeight : 0} under={endInset} />
          <FootGround bar={ownBar} color={ground} />
        </>
      ) : null}
      {pastEnd?.(scroll.ref, {
        y,
        screen: nearEnd.screen,
        content: nearEnd.content,
        top: headerHeight,
        bottom: IOS ? endInset : footRoom,
        lead: IOS ? 0 : headerHeight,
      })}
      {backdrop && barGround && !pane ? (
        <TitleFocus covered={covered}>{barGround(at)}</TitleFocus>
      ) : IOS && !pane ? (
        <BarGround y={y} bar={headerHeight} color={ground} />
      ) : (
        <CoverBarBackdrop y={y} from={0} to={12} height={headerHeight} />
      )}
      {foot?.node}
    </View>
  );
}

/** The scroll over which the bar's ground comes in on iOS: whole before what stands first reaches the bar. */
const GROUND_IN = 16;

/**
 * iOS: what a bar over a drawn title stands on once the list goes under it, as a conversation's does (`BarFade`). The
 * system's own ended in a hairline that cut the rows, and on a black page it was a gray box.
 */
function BarGround({ y, bar, color }: { y: SharedValue<number>; bar: number; color: string }) {
  const seen = useScrollFade(y, 0, GROUND_IN, true);
  return (
    <Animated.View pointerEvents="none" style={[styles.ground, { height: bar + BAR_FADE }, seen]}>
      <BarFade color={color} bar={bar} />
    </Animated.View>
  );
}

/** How much of the list is left under the screen when its end counts as near, in screens: read ahead of a fling. */
const NEAR_END = 1.5;

/** Another list in the same place (`of`) starts at its top, `rest` over it, with nothing seen to scroll. */
function useStartsOver(list: AnimatedRef<Animated.ScrollView>, rest: number, of: string | undefined) {
  const shown = useRef(of);
  useLayoutEffect(() => {
    if (shown.current === of) return;
    shown.current = of;
    list.current?.scrollTo({ y: -rest, animated: false });
  }, [list, rest, of]);
}

/**
 * How tall the content is kept so that another choice of what the list shows (`shows`) leaves the page where it is
 * scrolled to. A choice of fewer rows ended the content short of there, and the whole page came down with it, the words
 * out from under the finger that pressed one. Read as the choice is made, `inset` being the screen's part that is not
 * the content's; nothing before the first one, nor in another list (`of`).
 */
function useHeldPlace({
  of,
  shows,
  y,
  screen,
  inset,
}: {
  of: string | undefined;
  shows: string | undefined;
  y: SharedValue<number>;
  screen: SharedValue<number>;
  inset: number;
}): number {
  const [held, setHeld] = useState({ of, least: 0 });
  const was = useRef({ of, shows });
  useLayoutEffect(() => {
    const before = was.current;
    was.current = { of, shows };
    if (before.of !== of || before.shows === shows) return;
    setHeld({ of, least: Math.max(0, y.get() + screen.get() - inset) });
  }, [of, shows, y, screen, inset]);
  return held.of === of ? held.least : 0;
}

/**
 * Asks a list for more rows as the end of the ones it holds comes within reach (`grows`), read from its scroll on the
 * UI thread and asked once for each length its content has.
 */
function useNearEnd(y: SharedValue<number>, grows: LargeTitleScreenProps["grows"]) {
  const screen = useSharedValue(0);
  const content = useSharedValue(0);
  const told = useSharedValue(0);
  const latest = useRef(grows);
  latest.current = grows;
  const [tell] = useState(() => () => latest.current?.more());
  const of = grows?.of;
  // biome-ignore lint/correctness/useExhaustiveDependencies: another list may be just as long as the one asked before it
  useEffect(() => told.set(0), [of, told]);
  useAnimatedReaction(
    () => {
      const length = content.get();
      const tall = screen.get();
      const near = length > 0 && tall > 0 && length - y.get() - tall < tall * NEAR_END;
      return near && length !== told.get() ? length : 0;
    },
    (length) => {
      if (length === 0) return;
      told.set(length);
      scheduleOnRN(tell);
    },
  );
  return {
    screen,
    content,
    onLayout: (e: LayoutChangeEvent) => screen.set(e.nativeEvent.layout.height),
    onContentSizeChange: (_width: number, height: number) => content.set(height),
  };
}

/** Keep the outgoing title, art and scroll view out of a focus change. The clock already holds the
 * whole screen still during a push. Switch its faces to their off-screen state once that hold ends. Under the bar's
 * search (`covered`) they stop at once: nothing of them is in view. */
function TitleFocus({ covered, children }: { covered: boolean; children: ReactNode }) {
  const focused = useIsFocused();
  const [away, setAway] = useState(!focused);
  useEffect(() => {
    if (focused) setAway(false);
    else if (!away)
      return frameClock.watchStill((still) => {
        if (!still) setAway(true);
      });
  }, [focused, away]);
  return <LivePause paused={covered || (!focused && away)}>{children}</LivePause>;
}

/**
 * Android: room at the list's end for the keyboard while it is up. The window doesn't shrink for it (the keyboard
 * library keeps the app edge to edge) and it rises over the tab bar, so without this the results under its top edge
 * stayed out of reach until a drag put it away. As tall as the keyboard stands over the list's foot, whatever bar is
 * under it (`under`) and the system's navigation, following the keyboard as it moves.
 */
function KeyboardRoom({ under }: { under: number }) {
  const { height } = useReanimatedKeyboardAnimation();
  const room = useAnimatedStyle(() => ({ height: Math.max(0, -height.value - under) }), [under]);
  return <Animated.View style={room} />;
}

const IOS = Platform.OS === "ios";
/** Where a page is for its art, pulled down too: Android's own pull moves the page and not the list. */
const useArtY: (y: SharedValue<number>, page: PulledPage) => SharedValue<number> = IOS
  ? (y) => y
  : function useDownY(y, { down }) {
      return useDerivedValue(() => y.get() - down.get());
    };
/**
 * The bar's own title where its leading item is the title: a view with nothing in it. Never null: the iPhone's bar then
 * draws the screen's `title` beside it, which stays set for the way back's menu and VoiceOver.
 */
const NO_TITLE = () => <View />;
/** How the large title folds into the bar on this system. */
const FOLD = titleFold(os);
/** Room for the system tab bar over the list's end (iOS; the floating bar and its margin), so the last row clears it. */
const TAB_BAR = 76;
/** Android's navigation bar under a tab's root: Material Components' bottom navigation, 80 over the system's inset. */
const NAV_BAR = 80;

/** The pull-down's gap, where the orbit sits (as much as the system's wheel takes). */
const PULL_MARK = 56;

const styles = StyleSheet.create({
  screen: { flex: 1 },
  ground: { position: "absolute", top: 0, left: 0, right: 0 },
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
