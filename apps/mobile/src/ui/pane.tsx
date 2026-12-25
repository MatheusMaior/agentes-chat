import { HeaderHeightContext } from "expo-router/react-navigation";
import {
  type ComponentRef,
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { type LayoutChangeEvent, StyleSheet, useWindowDimensions, View, type ViewStyle } from "react-native";
import Animated, { type AnimatedStyle, type SharedValue } from "react-native-reanimated";
import { SafeAreaProvider, useSafeAreaFrame, useSafeAreaInsets } from "react-native-safe-area-context";
import { Button } from "./Button";
import { BAR_SUBTITLE, BAR_TITLE, useScrollFade } from "./cover";
import { Glass } from "./Glass";
import { BarMenu, type HeaderAction, type HeaderMenuItem, type SFSymbolName } from "./headerActions";
import { IconButton } from "./IconButton";
import type { IconName } from "./icons.data";
import { HeaderSlot, type HeaderSlotStore, useHeaderSlot } from "./navigation";
import { withAlpha } from "./palette";
import {
  MATERIAL_PANE_BAR,
  PANE_BAR_HEIGHT,
  PANE_BAR_SIDE,
  PANE_BUTTON,
  PANE_CAPSULE_PAD,
  paneBarHeight,
  paneTitleRoom,
} from "./pane-bar";
import { readableSide } from "./readable";
import { os, Text } from "./Text";
import { useTheme } from "./theme";

/**
 * A screen drawn inside a pane of a two-pane layout (ADR 0212: the iPhone Duo's inner display) rather than as a
 * navigator's screen. The screen sets its bar as it always does (`PushedHeader`, `LargeTitleScreen`), and inside a
 * pane that bar is the pane's own, drawn by the pane at its top with our own views instead of the navigator's options;
 * what the screen reads of its place (the bar's height, its width, the safe area) is the pane's. Outside a pane
 * nothing changes.
 */

/** A word on the right of the bar that saves (`PushedHeader`'s `action`). */
interface PaneWord {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  /** Android: what it does is under way (a save): its button keeps its place with its own spinner and takes no press. */
  busy?: boolean;
}

/** What a screen in a pane asks its bar to show, as it would set a navigation bar's options. */
export interface PaneHeaderSpec {
  /** Words (the bar's title) or a view of the screen's own (the conversation's pill, a title that fades in). */
  title?: ReactNode;
  /** A line under the title. */
  subtitle?: string | undefined;
  subtitleColor?: string | undefined;
  /** A view at the bar's start (the workspace's mark on a tab's root). No back button: the list is beside the pane. */
  left?: ReactNode;
  /** Buttons at the bar's start. */
  leftActions?: HeaderAction[] | undefined;
  /** A view at the bar's end, in place of `actions`. */
  right?: ReactNode;
  /** The screen's own view first among `actions`, in their group (a count beside a mark). */
  lead?: ReactNode;
  /** The screen's own view at the bar's end, past `actions` and out of their group (you, on a tab's root). */
  tail?: ReactNode;
  /**
   * Buttons at the bar's end, our icon buttons on every platform (in one glass capsule on iOS, side by side on
   * Android's app bar). A `menu` on Android is Material 3's menu from the button itself (`BarMenu`), as the native bar's
   * is; on iOS it calls `onPress`, which lists the same choices in the app's sheet.
   */
  actions?: HeaderAction[] | undefined;
  /** A word at the bar's end that saves, our small primary button. */
  word?: PaneWord | undefined;
  /**
   * Clear, over the screen, which keeps its own room under it (`useHeaderHeight`): a bar over art or a conversation.
   * Otherwise the bar stands above the screen, in `tone`, and the screen lays out below it.
   */
  over?: boolean;
  /** The color of a bar that stands above the screen (the grouped gray of settings-like screens); the page's by default. */
  tone?: string | undefined;
  /**
   * A clear bar's list (`over`): its material (a blur in the page's tone, a hairline at its foot) comes in as `y` goes
   * `from` → `to`, as the system's bar takes its own once a list passes under it. Without it the bar stays clear.
   */
  scroll?: PaneScroll | undefined;
}

/** The scroll a clear pane bar follows for its material (`PaneHeaderSpec.scroll`). */
export interface PaneScroll {
  y: SharedValue<number>;
  from: number;
  to: number;
}

/** A button of the bar, as the pane draws it: its press and its menu's picks always reach the screen's latest handlers. */
export interface BarButton {
  key: string;
  icon: IconName;
  /** The matching SF Symbol, which the menu's description carries (`BarMenu`). */
  sf: SFSymbolName;
  label: string;
  disabled: boolean;
  /** The choices of a button with a menu, as the bar shows them (Android opens them from the button). */
  menu?: Omit<HeaderMenuItem, "onPress">[] | undefined;
  onPress: () => void;
  /** A choice of its menu picked, by its place in the menu. */
  pick: (index: number) => void;
}

/** The bar as the pane draws it: plain values, the screen's own views in slots (redrawn alone as they change). */
export interface PaneBarState {
  over: boolean;
  tone: string | null;
  text: string;
  subtitle: string | null;
  subtitleColor: string | null;
  title: HeaderSlotStore | null;
  left: HeaderSlotStore | null;
  right: HeaderSlotStore | null;
  lead: HeaderSlotStore | null;
  tail: HeaderSlotStore | null;
  actions: BarButton[];
  leftActions: BarButton[];
  word: { label: string; disabled: boolean; busy: boolean; onPress: () => void } | null;
  scroll: PaneScroll | null;
}

/** The bar the screen in a pane set last; the pane draws it. */
export interface PaneBarStore {
  get(): PaneBarState | null;
  set(bar: PaneBarState): void;
  /** The screen leaving takes its bar away, never one a screen after it already set. */
  clear(bar: PaneBarState): void;
  subscribe(listener: () => void): () => void;
}

function createBarStore(): PaneBarStore {
  let bar: PaneBarState | null = null;
  const listeners = new Set<() => void>();
  const tell = () => {
    for (const l of listeners) l();
  };
  return {
    get: () => bar,
    set(next) {
      if (next === bar) return;
      bar = next;
      tell();
    },
    clear(was) {
      if (bar !== was) return;
      bar = null;
      tell();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** The pane a screen is drawn in. */
export interface PaneValue {
  /** The pane's width: what a screen sizes by the window's width sizes by this inside it (`useContentWidth`). */
  width: number;
  /**
   * How far the pane's bottom edge stands above the window's: the keyboard rises from the window's edge, and on Android
   * the tabs' content ends above their bar. 0 where the pane reaches the window's bottom (iOS: the bar floats over it).
   */
  below: number;
  bar: PaneBarStore;
}

const PaneContext = createContext<PaneValue | null>(null);

/** The pane the screen is drawn in (ADR 0212), or null for a navigator's screen. */
export function usePane(): PaneValue | null {
  return useContext(PaneContext);
}

/** The width the screen lays out in: its pane's inside one, the window's elsewhere. */
export function useContentWidth(): number {
  const pane = usePane();
  const { width } = useWindowDimensions();
  return pane ? pane.width : width;
}

/** The margin each side of a screen's content gets on a large screen (`readableSide` of its width): 0 on a phone. */
export function useReadableSide(): number {
  return readableSide(useContentWidth());
}

/**
 * A screen's content in the readable column: its own paddings inside, the margins of a large screen around it (none on
 * a phone). Art that runs edge to edge (a cover's sky) stays outside it. `moves`: it all moves by that style, always or
 * never.
 */
export function ReadableColumn({ children, moves }: { children?: ReactNode; moves?: AnimatedStyle<ViewStyle> }) {
  const side = { paddingHorizontal: useReadableSide() };
  return moves ? <Animated.View style={[side, moves]}>{children}</Animated.View> : <View style={side}>{children}</View>;
}

/**
 * A pane of a two-pane layout around a screen (ADR 0212): it draws the bar the screen sets (`usePaneHeader`), at the
 * top, clear over the screen or above it, and tells the screen its bar's height (`useHeaderHeight` reads it, as a
 * navigator's) and its width (`usePane`). The screen mounts once the pane knows its width, so nothing sized by it
 * starts at a guess. `ownInsets`: what the screen reads of the safe area is the pane's own (`SafeAreaProvider`), so a
 * composer at its foot keeps clear of the tab bar floating over it, which the window's insets know nothing of.
 */
export function Pane({
  children,
  ownInsets = false,
  testID,
}: {
  children: ReactNode;
  ownInsets?: boolean;
  testID?: string;
}) {
  const { top } = useSafeAreaInsets();
  const frame = useSafeAreaFrame();
  const ref = useRef<ComponentRef<typeof View>>(null);
  const [width, setWidth] = useState(0);
  const [below, setBelow] = useState(0);
  const [bar] = useState(createBarStore);
  const windowHeight = frame.height;
  const onLayout = useCallback(
    (e: LayoutChangeEvent) => {
      setWidth(Math.round(e.nativeEvent.layout.width));
      ref.current?.measureInWindow((_x, y, _width, height) =>
        setBelow(Math.max(0, Math.round(windowHeight - (y + height)))),
      );
    },
    [windowHeight],
  );
  const value = useMemo<PaneValue | null>(() => (width > 0 ? { width, below, bar } : null), [width, below, bar]);
  const barHeight = top + BAR_HEIGHT;
  return (
    <View ref={ref} style={styles.fill} onLayout={onLayout} testID={testID}>
      {value ? (
        <PaneContext.Provider value={value}>
          <HeaderHeightContext.Provider value={barHeight}>
            <PaneBarHost bar={bar} top={top} width={width} over={false} />
            <View style={styles.fill}>
              {ownInsets ? <SafeAreaProvider style={styles.fill}>{children}</SafeAreaProvider> : children}
            </View>
            <PaneBarHost bar={bar} top={top} width={width} over />
          </HeaderHeightContext.Provider>
        </PaneContext.Provider>
      ) : null}
    </View>
  );
}

/** The bar where it stands: above the screen (`over` false) or clear over it; nothing until the screen sets one. */
function PaneBarHost({ bar, top, width, over }: { bar: PaneBarStore; top: number; width: number; over: boolean }) {
  const state = useSyncExternalStore(bar.subscribe, bar.get, bar.get);
  if (!state || state.over !== over) return null;
  return ANDROID ? <MaterialPaneBar state={state} top={top} /> : <PaneBar state={state} top={top} width={width} />;
}

type Described = Pick<BarButton, "key" | "icon" | "sf" | "label" | "disabled" | "menu">;

/** Only what the bar shows of a button and its menu: its press and its picks go through the latest handlers. */
const describe = (list: HeaderAction[] | undefined): Described[] =>
  (list ?? []).map(({ icon, sf, label, disabled, menu }) => ({
    key: `${icon}:${label}`,
    icon,
    sf,
    label,
    disabled: disabled ?? false,
    menu: menu?.map(({ label: l, icon: i, sf: s, destructive, checked }) => ({
      label: l,
      icon: i,
      sf: s,
      destructive,
      checked,
    })),
  }));

/**
 * Sets the bar of the pane the screen is in, as a navigator's screen sets its options; nothing outside a pane. The bar
 * changes only when what it shows does (a conversation redraws as agents write): the screen's views are kept in slots
 * (`useHeaderSlot`) and presses reach its latest handlers.
 */
export function usePaneHeader(spec: PaneHeaderSpec) {
  const bar = usePane()?.bar ?? null;
  const { title, left, right, lead, tail } = spec;
  const titleView = title != null && typeof title !== "string" ? title : null;
  const titleSlot = useHeaderSlot(titleView);
  const leftSlot = useHeaderSlot(left ?? null);
  const rightSlot = useHeaderSlot(right ?? null);
  const leadSlot = useHeaderSlot(lead ?? null);
  const tailSlot = useHeaderSlot(tail ?? null);
  const latest = useRef(spec);
  useLayoutEffect(() => {
    latest.current = spec;
  });
  // The scroll's value is a shared one: the same object every render, so the bar isn't set again as the list moves.
  const scrollY = spec.scroll?.y ?? null;
  const scrollFrom = spec.scroll?.from ?? 0;
  const scrollTo = spec.scroll?.to ?? 0;
  const plain = JSON.stringify({
    over: spec.over ?? false,
    tone: spec.tone ?? null,
    text: typeof title === "string" ? title : "",
    subtitle: spec.subtitle || null,
    subtitleColor: spec.subtitleColor ?? null,
    views: [titleView !== null, left != null, right != null, lead != null, tail != null],
    actions: describe(spec.actions),
    leftActions: describe(spec.leftActions),
    word: spec.word
      ? { label: spec.word.label, disabled: spec.word.disabled ?? false, busy: spec.word.busy ?? false }
      : null,
  });
  const state = useMemo<PaneBarState>(() => {
    const p = JSON.parse(plain) as {
      over: boolean;
      tone: string | null;
      text: string;
      subtitle: string | null;
      subtitleColor: string | null;
      views: [boolean, boolean, boolean, boolean, boolean];
      actions: Described[];
      leftActions: Described[];
      word: { label: string; disabled: boolean; busy: boolean } | null;
    };
    const [hasTitle, hasLeft, hasRight, hasLead, hasTail] = p.views;
    return {
      over: p.over,
      tone: p.tone,
      text: p.text,
      subtitle: p.subtitle,
      subtitleColor: p.subtitleColor,
      title: hasTitle ? titleSlot : null,
      left: hasLeft ? leftSlot : null,
      right: hasRight ? rightSlot : null,
      lead: hasLead ? leadSlot : null,
      tail: hasTail ? tailSlot : null,
      actions: p.actions.map((a, i) => ({
        ...a,
        onPress: () => latest.current.actions?.[i]?.onPress(),
        pick: (j: number) => latest.current.actions?.[i]?.menu?.[j]?.onPress(),
      })),
      leftActions: p.leftActions.map((a, i) => ({
        ...a,
        onPress: () => latest.current.leftActions?.[i]?.onPress(),
        pick: (j: number) => latest.current.leftActions?.[i]?.menu?.[j]?.onPress(),
      })),
      word: p.word ? { ...p.word, onPress: () => latest.current.word?.onPress() } : null,
      scroll: scrollY ? { y: scrollY, from: scrollFrom, to: scrollTo } : null,
    };
  }, [plain, titleSlot, leftSlot, rightSlot, leadSlot, tailSlot, scrollY, scrollFrom, scrollTo]);
  useLayoutEffect(() => {
    if (!bar) return;
    bar.set(state);
    return () => bar.clear(state);
  }, [bar, state]);
}

/**
 * A clear pane bar's material, coming in with its list's scroll: a blur, the page's tone over it and a hairline at its
 * foot, so the list passing under the title and the buttons never reads through them (the system's bar does this by
 * itself outside a pane). On Android Material 3's scrolled app bar instead: the bars' solid tone (`colors.chrome`), no
 * divider.
 */
function PaneBackdrop({ scroll, tone }: { scroll: PaneScroll; tone: string }) {
  const { colors } = useTheme();
  const fade = useScrollFade(scroll.y, scroll.from, scroll.to, true);
  if (ANDROID)
    return (
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: colors.chrome }, fade]} />
    );
  return (
    <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, fade]}>
      <Glass intensity={80} style={StyleSheet.absoluteFill} />
      <View style={[StyleSheet.absoluteFill, { backgroundColor: withAlpha(tone, BACKDROP_TONE) }]} />
      <View style={[styles.hairline, { backgroundColor: colors.line }]} />
    </Animated.View>
  );
}

/** How much of the page's tone lies over the blur: enough that text under it doesn't read through. */
const BACKDROP_TONE = 0.6;

/** Whether anything stands at the bar's end. */
const endsBar = (s: PaneBarState) =>
  s.right !== null || s.lead !== null || s.tail !== null || s.actions.length > 0 || s.word !== null;

/**
 * The pane's bar on iOS: its title (words, or the screen's view) and line centred on the pane, our icon buttons in a
 * glass capsule at its end and whatever the screen puts at its start; no back button. Its empty parts let touches
 * through to the screen under a clear bar.
 */
function PaneBar({ state, top, width }: { state: PaneBarState; top: number; width: number }) {
  const { colors } = useTheme();
  const [ends, setEnds] = useState({ start: 0, end: 0 });
  const measured = (side: "start" | "end") => (e: LayoutChangeEvent) => {
    const w = Math.ceil(e.nativeEvent.layout.width);
    setEnds((was) => (was[side] === w ? was : { ...was, [side]: w }));
  };
  const hasStart = state.left !== null || state.leftActions.length > 0;
  const hasEnd = endsBar(state);
  // Centred on the pane: the title keeps clear of the wider end on both sides.
  const room = paneTitleRoom(width, Math.max(hasStart ? ends.start : 0, hasEnd ? ends.end : 0));
  return (
    <View
      pointerEvents="box-none"
      style={[
        styles.bar,
        { height: top + PANE_BAR_HEIGHT, paddingTop: top },
        state.over ? styles.over : { backgroundColor: state.tone ?? colors.bg },
      ]}
    >
      {state.over && state.scroll ? <PaneBackdrop scroll={state.scroll} tone={state.tone ?? colors.bg} /> : null}
      <View pointerEvents="box-none" style={styles.row}>
        <View pointerEvents="box-none" style={styles.middle}>
          <View style={[styles.title, { maxWidth: room }]}>
            {state.title ? (
              <HeaderSlot slot={state.title} />
            ) : state.text ? (
              <Text variant="body" numberOfLines={1} accessibilityRole="header" style={styles.titleText}>
                {state.text}
              </Text>
            ) : null}
            {state.subtitle ? (
              <Text variant="caption" numberOfLines={1} style={{ color: state.subtitleColor ?? colors.muted }}>
                {state.subtitle}
              </Text>
            ) : null}
          </View>
        </View>
        {hasStart ? (
          <View style={[styles.end, styles.start]} onLayout={measured("start")}>
            {state.left ? <HeaderSlot slot={state.left} /> : null}
            {state.leftActions.length > 0 ? <PaneButtons buttons={state.leftActions} /> : null}
          </View>
        ) : null}
        {hasEnd ? (
          <View style={[styles.end, styles.finish]} onLayout={measured("end")}>
            {state.right ? (
              <PaneCapsule>
                <HeaderSlot slot={state.right} />
              </PaneCapsule>
            ) : state.lead || state.actions.length > 0 ? (
              <PaneButtons buttons={state.actions} lead={state.lead} />
            ) : null}
            {state.tail ? <HeaderSlot slot={state.tail} /> : null}
            {state.word ? (
              <Button
                size="bar"
                variant="primary"
                label={state.word.label}
                disabled={state.word.disabled}
                onPress={state.word.onPress}
              />
            ) : null}
          </View>
        ) : null}
      </View>
    </View>
  );
}

/**
 * The pane's bar on Android: Material 3's small app bar (`MATERIAL_PANE_BAR`), 64 tall. Whatever the screen puts at
 * its start (a back button 4 from the edge, a view of its own at the 16-point keyline), then its title at the start,
 * in Title Large over its line in Label Medium (16 from the edge, 56 after a back button), then its icon buttons side
 * by side with no container (a menu opening from its button), the last 4 from the edge, or the screen's own view in
 * their place, and the word that saves after them (while it saves, the same button with its own spinner). A word or a
 * view of the screen's own that ends the bar ends where the glyphs' do, 16 from the edge. Clear over the screen it
 * takes the bars' tone as the list scrolls under it (`PaneBackdrop`); above the screen it is the screen's tone. Its
 * empty parts let touches through to the screen under a clear bar.
 */
function MaterialPaneBar({ state, top }: { state: PaneBarState; top: number }) {
  const { colors } = useTheme();
  const hasStart = state.left !== null || state.leftActions.length > 0;
  const hasEnd = endsBar(state);
  return (
    <View
      pointerEvents="box-none"
      style={[
        styles.materialBar,
        { height: top + MATERIAL_PANE_BAR.height, paddingTop: top },
        state.over ? styles.over : { backgroundColor: state.tone ?? colors.bg },
      ]}
    >
      {state.over && state.scroll ? <PaneBackdrop scroll={state.scroll} tone={state.tone ?? colors.bg} /> : null}
      <View pointerEvents="box-none" style={styles.row}>
        {hasStart ? (
          <View style={styles.end}>
            {state.left ? (
              <View style={styles.materialLead}>
                <HeaderSlot slot={state.left} />
              </View>
            ) : null}
            {state.leftActions.length > 0 ? <PaneButtons buttons={state.leftActions} /> : null}
          </View>
        ) : null}
        <View pointerEvents="box-none" style={[styles.materialTitle, hasStart ? styles.afterStart : null]}>
          {state.title ? (
            <HeaderSlot slot={state.title} />
          ) : state.text ? (
            <Text variant={BAR_TITLE.variant} numberOfLines={1} accessibilityRole="header" style={BAR_TITLE.style}>
              {state.text}
            </Text>
          ) : null}
          {state.subtitle ? (
            <Text
              variant={BAR_SUBTITLE.variant}
              numberOfLines={1}
              style={[BAR_SUBTITLE.style, { color: state.subtitleColor ?? colors.muted }]}
            >
              {state.subtitle}
            </Text>
          ) : null}
        </View>
        {hasEnd ? (
          // What ends the bar, the word or else the screen's own view, keeps 12 more past its 4 (`materialEnd`); a last
          // icon button needs none.
          <View style={[styles.end, state.word || state.right ? styles.materialEnd : null]}>
            {state.right ? (
              <PaneCapsule>
                <HeaderSlot slot={state.right} />
              </PaneCapsule>
            ) : state.lead || state.actions.length > 0 ? (
              <PaneButtons buttons={state.actions} lead={state.lead} />
            ) : null}
            {state.tail ? <HeaderSlot slot={state.tail} /> : null}
            {state.word ? (
              // Its own box, as the native bar's word: the button sits centred on the row, not at its top.
              <View>
                <Button
                  size="bar"
                  variant="primary"
                  label={state.word.label}
                  disabled={state.word.disabled}
                  loading={state.word.busy}
                  onPress={state.word.onPress}
                />
              </View>
            ) : null}
          </View>
        ) : null}
      </View>
    </View>
  );
}

/**
 * The bar's buttons in one capsule, the screen's own view first (`lead`). On Android a button with a menu opens
 * Material 3's menu from itself (`BarMenu`), as the native bar's does; every other button, and every button on iOS,
 * calls its `onPress` (a menu's there lists the same choices in the app's sheet).
 */
function PaneButtons({ buttons, lead = null }: { buttons: BarButton[]; lead?: HeaderSlotStore | null }) {
  return (
    <PaneCapsule>
      {lead ? <HeaderSlot slot={lead} /> : null}
      {buttons.map((b) =>
        ANDROID && b.menu ? (
          <BarMenu
            key={b.key}
            action={{ icon: b.icon, sf: b.sf, label: b.label, disabled: b.disabled, menu: b.menu }}
            onPick={b.pick}
          />
        ) : (
          <IconButton key={b.key} icon={b.icon} label={b.label} disabled={b.disabled} onPress={b.onPress} />
        ),
      )}
    </PaneCapsule>
  );
}

/**
 * One capsule around a bar's buttons, as the system groups them, on iOS: glass. Android's app bar has no container
 * around its icon buttons: they stand side by side on the bar.
 */
function PaneCapsule({ children }: { children: ReactNode }) {
  if (ANDROID) return <View style={styles.buttons}>{children}</View>;
  return (
    <Glass liquid interactive={false} intensity={40} style={styles.capsule}>
      {children}
    </Glass>
  );
}

const ANDROID = os === "android";
/** The pane bar's height under the pane's top inset on this system. */
const BAR_HEIGHT = paneBarHeight(os);

const styles = StyleSheet.create({
  fill: { flex: 1 },
  bar: { paddingHorizontal: PANE_BAR_SIDE },
  materialBar: { paddingHorizontal: MATERIAL_PANE_BAR.edge },
  // The title takes the room between the two ends, at the start (Material 3's small app bar), Material's room around it.
  materialTitle: {
    flex: 1,
    minWidth: 0,
    alignItems: "flex-start",
    marginLeft: MATERIAL_PANE_BAR.titleInset,
    marginRight: MATERIAL_PANE_BAR.titleGap,
  },
  afterStart: { marginLeft: MATERIAL_PANE_BAR.titleGap },
  // A view of the screen's own at the start (the workspace's mark) at the 16-point keyline, as the native bar's start
  // views stand; a button's 48 points already hold its glyph there.
  materialLead: { marginLeft: MATERIAL_PANE_BAR.titleInset },
  // A word, or a view of the screen's own (an agent's face, a busy page's spinner), that ends the bar ends where a last
  // icon's glyph would: 12 past the bar's 4, 16 from the pane's edge, as on a pushed screen's bar (`barEnd`). A last
  // icon button's 48 already holds its glyph there.
  materialEnd: { marginRight: 12 },
  buttons: { flexDirection: "row", alignItems: "center" },
  over: { position: "absolute", top: 0, left: 0, right: 0 },
  hairline: { position: "absolute", left: 0, right: 0, bottom: 0, height: StyleSheet.hairlineWidth },
  row: { flex: 1, flexDirection: "row", alignItems: "center" },
  middle: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  title: { alignItems: "center", minWidth: 0 },
  titleText: { fontWeight: "600" },
  end: { flexDirection: "row", alignItems: "center", gap: 8 },
  start: { marginRight: "auto" },
  finish: { marginLeft: "auto" },
  capsule: {
    flexDirection: "row",
    alignItems: "center",
    padding: PANE_CAPSULE_PAD,
    borderRadius: PANE_BUTTON / 2 + PANE_CAPSULE_PAD,
  },
});
