import type { ReactNode } from "react";
import { useCallback, useEffect, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import Animated, {
  FadeIn,
  FadeOut,
  LayoutAnimationConfig,
  LinearTransition,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withTiming,
} from "react-native-reanimated";
import { TAB_BADGE } from "@/lib/nav";
import { readValueSync, STORED, writeValue } from "@/lib/storage";
import {
  Count,
  Disclosure,
  haptics,
  Icon,
  IconButton,
  type IconName,
  motion,
  ROOMY_ROW,
  ROW_PRESS_DELAY,
  RowPressable,
  SCREEN_X,
  Text,
  useReducedMotion,
} from "@/ui";
import { HAS_SYSTEM_MENU, type MenuSymbol, SystemMenu, SystemMenuActions } from "@/ui/SystemMenu";
import { useColors } from "../shared/hooks";
import { showActionSheet } from "../shared/PickerSheet";
import { HOME_SECTIONS, type HomeSection, parseCollapsed, toggleCollapsed } from "./logic";

/**
 * The sections the person collapsed, remembered across launches: Conversas' by default (Início's widgets, the pinned
 * strip, Recentes, the other channels; a key it no longer has is dropped), or another list's (`store`, `keys`: the
 * Threads list's Missões and Threads; null `keys`: any ids, Agentes' groups).
 */
export function useCollapsedSections<K extends string = HomeSection>(
  store: string = STORED.homeCollapsed,
  keys: readonly K[] | null = HOME_SECTIONS as unknown as readonly K[],
) {
  const [collapsed, setCollapsed] = useState<K[]>(() => parseCollapsed(readValueSync(store), keys));
  const toggle = useCallback(
    (key: K) => {
      setCollapsed((list) => {
        const next = toggleCollapsed(list, key, keys);
        void writeValue(store, next.length > 0 ? JSON.stringify(next) : null);
        return next;
      });
    },
    [store, keys],
  );
  return { collapsed, toggle };
}

/**
 * What changes place in a list travels there (a conversation that goes to the top with a new message, the sections
 * under one that closes): a short glide on the ease for things that move on screen, done in `panel` time. A spring
 * here (its long settle on every row and section a refresh resized) kept the whole home swaying.
 */
export const LIST_MOVE = LinearTransition.duration(motion.panel).easing(motion.easeInOut);

/** A list's first rows fade in one after the other, this far apart; from the sixth on, together. */
const LAND_GAP = 20;
const LAND_ROWS = 6;
const LAND_MS = 240;

/**
 * One row (or block) of a list. With `land` on its first render (the list's first load, `useFirstLoad`) it fades in
 * where it stands, `index` rows after the first (rising into place too, a list of them read as a wave). It is a value we drive rather than an
 * `entering`, because the sections skip their rows' entering when the list mounts; a row that mounts later is just
 * there. With `moves` it travels to its new place when the list reorders or something above it changes size. Give it
 * the row's key. With reduced motion it is a plain box. Only a row that lands (or comes in fresh) holds a value to
 * drive (`LandingRow`): the rest, nearly all of a long list once it loaded, are plain boxes with no animation state.
 */
export function LandRow({
  land = false,
  fresh = false,
  index = 0,
  moves = false,
  children,
}: {
  land?: boolean;
  /** New since the person was last here (a team just made): it fades in once where it stands. */
  fresh?: boolean;
  index?: number;
  moves?: boolean;
  children: ReactNode;
}) {
  const reduced = useReducedMotion();
  // Decided once, when the row mounts: later renders never replay it.
  const [arrives] = useState(land && !reduced);
  const comes = fresh && !reduced;
  // A row already in place that turns fresh (its team made while Conversas was away) lands from then on: drawn again
  // from nothing, as it fades in from nothing anyway. Once landing, it stays so (it never draws again for it).
  const [lands, setLands] = useState(arrives || comes);
  if (comes && !lands) setLands(true);
  const layout = moves && !reduced ? LIST_MOVE : undefined;
  if (lands)
    return (
      <LandingRow arrives={arrives} comes={comes} index={index} layout={layout}>
        {children}
      </LandingRow>
    );
  return <Animated.View layout={layout}>{children}</Animated.View>;
}

/** A row that lands: it fades in where it stands, `index` rows after the first (`LandRow`). */
function LandingRow({
  arrives,
  comes,
  index,
  layout,
  children,
}: {
  arrives: boolean;
  comes: boolean;
  index: number;
  layout: typeof LIST_MOVE | undefined;
  children: ReactNode;
}) {
  const [delay] = useState(Math.min(index, LAND_ROWS) * LAND_GAP);
  const shown = useSharedValue(arrives || comes ? 0 : 1);
  useEffect(() => {
    if (!arrives) return;
    shown.set(withDelay(delay, withTiming(1, { duration: LAND_MS, easing: motion.easeOut })));
  }, [arrives, delay, shown]);
  useEffect(() => {
    if (!comes) return;
    shown.set(0);
    shown.set(withDelay(delay, withTiming(1, { duration: LAND_MS, easing: motion.easeOut })));
  }, [comes, delay, shown]);
  const look = useAnimatedStyle(() => ({ opacity: shown.get() }));
  return (
    <Animated.View layout={layout} style={look}>
      {children}
    </Animated.View>
  );
}

/** One action of a section's held header: the app's sheet shows `icon`, iOS's own menu the SF Symbol `symbol`. */
export interface SectionAction {
  key: string;
  label: string;
  icon: IconName;
  symbol: MenuSymbol;
  onPress: () => void;
}

/** A section's held header: its actions, and the menu's name read aloud where the app's sheet opens it. */
export interface SectionHold {
  label: string;
  actions: SectionAction[];
}

/**
 * A section of Conversas: the title (20, semibold: a step over the rows' 17-point names, so a section reads above its
 * rows) and a chevron that turns when collapsed; tapping the header collapses or opens it. No count of its rows beside
 * the title (owner's decision: the titles stand alone); closed, an unread count still says what waits in it.
 */
export function CollapsibleSection({
  title,
  collapsed,
  onToggle,
  menu,
  picker,
  hold,
  mark,
  kept,
  unread,
  children,
}: {
  title: string;
  /** Closed, what still shows under the header (a sector's live agents and unread channels, ADR 0240). */
  kept?: ReactNode;
  /** Closed, its unread count beside the title; `hot` in red (a DM or a mention calls on me). */
  unread?: { count: number; hot: boolean };
  /** Before the title: a sector's mark (`RoleMark`), in Conversas' Setores. */
  mark?: ReactNode;
  collapsed: boolean;
  onToggle: () => void;
  /**
   * A setor's menu, for who may change it: a long press on the header, and a "…" before the chevron, so it is found
   * without knowing the long press.
   */
  menu?: { label: string; onPress: () => void };
  /** The widgets' board switcher stays reachable with the section folded, outside the header's press and hold. */
  picker?: { label: string; onPress: () => void } | undefined;
  /**
   * A menu found by holding the header only (no "…"): Conversas' own parts, to hide one or arrange them (Você ›
   * Personalizar Conversas). On iOS the system's menu over the lifted header, as a message's (`SystemMenu`); elsewhere
   * the app's sheet.
   */
  hold?: SectionHold;
  children: ReactNode;
}) {
  const c = useColors();
  const system = hold && !menu && HAS_SYSTEM_MENU ? hold : null;
  const sheet =
    hold && !system ? { label: hold.label, onPress: () => void showActionSheet(title, hold.actions) } : undefined;
  const held = menu ?? sheet;
  const reduced = useReducedMotion();
  const chevron = useAnimatedStyle(() => ({
    transform: [{ rotate: withTiming(collapsed ? "-90deg" : "0deg", { duration: reduced ? 0 : 200 }) }],
  }));
  // A full-width row: it lights a beat after the finger lands, as the list's rows do (not when a scroll starts).
  const head = (
    <Pressable
      unstable_pressDelay={ROW_PRESS_DELAY}
      onPress={onToggle}
      {...(held
        ? {
            // Felt as the hold takes, as a row's menu is.
            onLongPress: () => {
              haptics.medium();
              held.onPress();
            },
            delayLongPress: 380,
            accessibilityActions: [{ name: "menu", label: held.label }],
            onAccessibilityAction: (e: { nativeEvent: { actionName: string } }) => {
              if (e.nativeEvent.actionName === "menu") held.onPress();
            },
          }
        : {})}
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{ expanded: !collapsed }}
      style={({ pressed }) => [styles.head, picker && styles.pickTitle, pressed && styles.pressed]}
    >
      {mark}
      <Text variant="title3" tone="ink" style={styles.title} accessibilityRole="header" numberOfLines={1}>
        {title}
      </Text>
      {collapsed && unread && unread.count > 0 ? (
        <Count
          value={unread.count}
          max={99}
          inverted
          {...(unread.hot ? { fill: TAB_BADGE.background, color: TAB_BADGE.text } : {})}
        />
      ) : null}
      <View style={styles.grow} />
      {menu ? (
        <View style={styles.menu}>
          <IconButton icon="more" small label={menu.label} onPress={menu.onPress} />
        </View>
      ) : null}
      <Animated.View style={chevron}>
        <Icon name="chev" size={14} color={c.faint} />
      </Animated.View>
    </Pressable>
  );
  const header = system ? (
    // The system lifts the header and shows the part's actions; a tap still collapses it.
    <SystemMenu
      actions={
        <SystemMenuActions
          groups={[system.actions.map((a) => ({ key: a.key, label: a.label, icon: a.symbol, onPress: a.onPress }))]}
        />
      }
    >
      {head}
    </SystemMenu>
  ) : (
    head
  );
  return (
    // The section travels when one above it closes or opens, instead of jumping there.
    <Animated.View layout={reduced ? undefined : LIST_MOVE}>
      {picker ? (
        <View style={styles.withPicker}>
          <View style={styles.grow}>{header}</View>
          <View style={styles.picker}>
            <IconButton icon="swap" label={picker.label} onPress={picker.onPress} />
          </View>
        </View>
      ) : (
        header
      )}
      {/* Opened while the list shows, its rows fade in; open when the list mounts, they just show. Closed, they fade
          out where they were while what is under the section comes up. */}
      <LayoutAnimationConfig skipEntering>
        {collapsed ? (
          (kept ?? null)
        ) : (
          <Animated.View
            entering={reduced ? undefined : FadeIn.duration(160)}
            exiting={reduced ? undefined : FadeOut.duration(150)}
          >
            {children}
          </Animated.View>
        )}
      </LayoutAnimationConfig>
    </Animated.View>
  );
}

/**
 * "Ver todas as conversas" under a section's first rows, aligned with the text column (`.more`). A full-width row: it
 * lights a beat after the finger lands, as the list's rows do, so a scroll starting on it never flashes it.
 */
export function SeeAllRow({ label, onPress }: { label: string; onPress: () => void }) {
  const c = useColors();
  return (
    <RowPressable onPress={onPress} hold accessibilityRole="button" style={styles.more}>
      <Text variant="small" tone="muted" style={styles.medium}>
        {label}
      </Text>
      <Disclosure color={c.muted} />
    </RowPressable>
  );
}

const styles = StyleSheet.create({
  // The screen's sides (SCREEN_X), 28 above (one step between the home's blocks, from the right hand's field on) and 10
  // below, over what the section holds.
  head: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingTop: 28,
    paddingHorizontal: SCREEN_X,
    paddingBottom: 10,
  },
  pressed: { opacity: 0.6 },
  withPicker: { flexDirection: "row", alignItems: "center", gap: 8, paddingRight: SCREEN_X },
  pickTitle: { paddingRight: 0 },
  picker: { marginTop: 16 },
  title: { fontWeight: "600", flexShrink: 1 },
  // The toolbar's 32 over the title's 25-point line: the header keeps its height.
  menu: { marginVertical: -4 },
  grow: { flex: 1 },
  more: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingVertical: 12,
    paddingLeft: ROOMY_ROW.inset,
    paddingRight: 16,
  },
  medium: { fontWeight: "500" },
  sectorLine: { height: StyleSheet.hairlineWidth, marginHorizontal: SCREEN_X, marginVertical: 4 },
});
