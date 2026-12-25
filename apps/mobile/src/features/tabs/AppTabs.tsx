import { useIsFocused } from "expo-router";
import { type ReactNode, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { type HostInstance, Platform, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { composerGlass } from "@/ui/field-surface";
import { liquidHere } from "@/ui/Glass";
import { AndroidTabsShown } from "@/ui/navigation";
import { os } from "@/ui/Text";
import { useToastAnchor } from "@/ui/Toast";
import { useWide } from "@/ui/TwoPane";
import { type Foot, TabFoot } from "@/ui/tab-foot";
import { useTheme } from "@/ui/theme";
import { MenuHost } from "../menu/MenuHost";
import { AlongStrip, STRIP_HEIGHT } from "../work-along/WorkAlong";
import { BottomBar, CALL_ROOM } from "./BottomBar";
import { BAR, barParts, barRoom } from "./bar";
import { BarContext, type BarControl, createBarControl, useBarState } from "./control";
import { ACCESSORY, SystemTabBar, showTab } from "./SystemTabBar";
import { SEARCH_MOVES, useBarMotion } from "./use-bar-motion";

const ANDROID = Platform.OS === "android";
/** Material's navigation bar, on a wide window: 80 over the system's navigation inset. */
const NAVIGATION_BAR = 80;

export interface AppTabsProps {
  /** Unread conversations, and what waits on you. */
  chats: number;
  waiting: number;
  /** Long work, or a call, goes with you across the tabs (`useHasWorkAlong`): a wide window has a line for it. */
  along: boolean;
  /** This phone is in a call, which stands over the bar. */
  onCall: boolean;
}

/**
 * The app's tabs and what stands around them. On a phone the bar at their foot is ours (`BottomBar`), over the system's
 * tabs with their own bar hidden: each place keeps its screen and its stack in them. A wide window (an iPad, an
 * unfolded iPhone Duo) keeps the system's tab bar, with the work line in its accessory or on a strip. Under them all is
 * the menu (`MenuHost`). One tree for both, so a window that turns wide mounts no tab again.
 *
 * What the bar shows reaches it as counts, and what moves it stays on the UI thread (`useBarMotion`): the tabs are
 * drawn again for neither.
 */
export function AppTabs({ chats, waiting, along, onCall }: AppTabsProps) {
  const wide = useWide();
  const { bottom } = useSafeAreaInsets();
  const glass = composerGlass(liquidHere, useTheme());
  const [control] = useState(createBarControl);
  const parts = useMemo(() => barParts(os, bottom), [bottom]);
  const motion = useBarMotion(control, parts, glass);
  const host = useRef<HostInstance>(null);
  useLayoutEffect(() => control.tabs.hand((route) => showTab(host.current, route)), [control]);
  const strip = wide && along && !ACCESSORY;
  const foot = useMemo<Foot | null>(() => {
    if (wide) return strip ? { node: <AlongStrip />, height: STRIP_HEIGHT } : null;
    return { node: null, height: barRoom(os, bottom, parts) + (onCall ? CALL_ROOM : 0), bar: motion.foot };
  }, [wide, strip, bottom, parts, onCall, motion.foot]);
  // Hidden, the system's bar has nothing to say: a new count draws no tab again.
  const tabs = (
    <SystemTabBar
      chats={wide ? chats : 0}
      waiting={wide ? waiting : 0}
      along={along && wide}
      hidden={!wide}
      host={host}
    />
  );
  return (
    <BarContext.Provider value={wide ? null : control}>
      <TabFoot.Provider value={foot}>
        {ANDROID ? (
          <ToastRoom
            control={control}
            height={wide ? NAVIGATION_BAR + bottom + (strip ? STRIP_HEIGHT : 0) : parts.top + (onCall ? CALL_ROOM : 0)}
            lift={parts.field - BAR.gap}
          />
        ) : null}
        <MenuHost>
          {ANDROID ? <Under control={control}>{tabs}</Under> : tabs}
          {wide ? null : (
            <BottomBar
              control={control}
              motion={motion}
              parts={parts}
              glass={glass}
              chats={chats}
              waiting={waiting}
              onCall={onCall}
            />
          )}
        </MenuHost>
      </TabFoot.Provider>
    </BarContext.Provider>
  );
}

/**
 * Android: what the search covers is out of TalkBack's reach, and not drawn once the search's page is whole over it; it
 * is back in the frame that closes the search. The iPhone reads the bar's layer alone, as a modal. A native view at all
 * times (`collapsable`), so the tabs never move from one parent to another.
 */
function Under({ control, children }: { control: BarControl; children: ReactNode }) {
  const covered = useBarState(control, (s) => s.searching);
  const [whole, setWhole] = useState(false);
  useEffect(() => {
    if (!covered) return;
    const timer = setTimeout(() => setWhole(true), 2 * SEARCH_MOVES.duration);
    return () => {
      clearTimeout(timer);
      setWhole(false);
    };
  }, [covered]);
  return (
    <View collapsable={false} style={[styles.fill, covered && whole ? styles.unseen : null]} aria-hidden={covered}>
      {children}
    </View>
  );
}

/**
 * Android: while the tabs are in view (no screen pushed over them), the snackbar keeps over the bar, and over the
 * search's field where that rides the keyboard (`lift`). A leaf of its own that draws nothing: the tabs read no focus.
 */
function ToastRoom({ control, height, lift }: { control: BarControl; height: number; lift: number }) {
  const focused = useIsFocused();
  const rides = useBarState(control, (s) => s.searching);
  const tabsShown = useContext(AndroidTabsShown);
  useLayoutEffect(() => {
    if (focused && tabsShown) tabsShown.current = true;
  }, [focused, tabsShown]);
  useToastAnchor(focused ? { height, ridesKeyboard: rides, keyboardLift: lift } : null);
  return null;
}

const styles = StyleSheet.create({ fill: { flex: 1 }, unseen: { opacity: 0 } });
