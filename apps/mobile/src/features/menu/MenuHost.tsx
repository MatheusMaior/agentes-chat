import { useQueryClient } from "@tanstack/react-query";
import { useIsFocused, useNavigation } from "expo-router";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { BackHandler, Platform, Pressable, StyleSheet, useWindowDimensions } from "react-native";
import { GestureDetector } from "react-native-gesture-handler";
import Animated, { useAnimatedStyle, useSharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { PERF_BENCH } from "@/lib/perf-bench";
import { displayCornerRadius } from "@/ui/display-corner";
import { haptics } from "@/ui/haptics";
import { withAlpha } from "@/ui/palette";
import { closeWaitingRows } from "@/ui/swipe-open";
import { useWide } from "@/ui/TwoPane";
import { TextCap } from "@/ui/text-scale";
import { useTheme } from "@/ui/theme";
import { CONTENT_MAX_SCALE } from "@/ui/type-scale";
import { useAfterLaunch } from "../launch/after-launch";
import { WORKSPACES_ACROSS } from "../me/WorkspacesPages";
import { stage } from "../preview/stage";
import { useOrgId } from "../shared/hooks";
import { useBarControl } from "../tabs/control";
import { MenuContext, type MenuControl } from "./control";
import { lift, menuWidth, PICK_MS, progress } from "./logic";
import { MenuPanel } from "./MenuPanel";
import { type Home, settle } from "./settle";
import { usePull } from "./usePull";

const IOS = Platform.OS === "ios";
/** The home's corners beside the menu: the phone's own on iOS, Material's largest container's on Android. */
const ANDROID_CORNER = 28;
const LEAST_CORNER = 12;
/** The panel's views are made this long after the app is in view, so the first pull has them at once. */
const DRAWN_AFTER_MS = 500;
/** Left by the menu for another screen, it goes back over its place once that screen covers it. */
const COVERED_MS = 600;
const TABS_ROUTE = "(tabs)";

/**
 * The menu under the app's home (ADR 0035, addendum of 2026-12-22): the workspaces, the places of the one you are in
 * and you. The tabs lie over it and slide off to the right, under the finger that pulls Conversas or at a tap on its
 * name; a strip of the home stays in sight, and a tap on it, a pull to the left or Android's back brings it over again.
 *
 * It holds the tabs in every layout, so they are never mounted again as a window turns wide, where there is no menu
 * (`control` null: the panes and the tab bar are in sight there). Its own state redraws the panel alone: the tabs keep
 * their elements. The home moves by a transform on the UI thread; its corners, edge and hush are the same frame's. The
 * panel is made a moment after the launch, hidden, and reads what it shows from the first touch that may open it.
 *
 * One view holds the tabs, moves and clips them: the iPhone's test tools (XCTest, and what stands on it) stop reading a
 * screen some 60 views deep, and Conversas' widgets are near it.
 */
export function MenuHost({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const { colors, scheme, reducedMotion } = useTheme();
  const { width: screen, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const wide = useWide();
  const orgId = useOrgId();
  const queries = useQueryClient();
  const navigation = useNavigation();
  const focused = useIsFocused();
  const launched = useAfterLaunch();
  const width = menuWidth(screen);

  const x = useSharedValue(0);
  const awake = useSharedValue(false);
  const shown = useSharedValue(1);
  const [open, setOpen] = useState(false);
  const [drawn, setDrawn] = useState(false);
  const [live, setLive] = useState(false);

  const home = useMemo<Home>(
    () => ({ x, width, awake, fades: reducedMotion, shown, told: setOpen }),
    [x, width, awake, reducedMotion, shown],
  );
  const wake = useCallback(() => {
    setLive(true);
    // The other workspaces' unread, asked again when it is old by now.
    void queries.refetchQueries({ queryKey: [WORKSPACES_ACROSS], type: "active", stale: true });
  }, [queries]);
  const openMenu = useCallback(() => {
    closeWaitingRows();
    wake();
    settle(home, true, 0);
  }, [wake, home]);
  const close = useCallback(() => settle(home, false, 0), [home]);
  /** Over its place at once, with nobody looking: another screen covers it, or the window turned wide. */
  const rest = useCallback(() => {
    x.set(0);
    awake.set(false);
    setOpen(false);
  }, [x, awake]);

  const menu = useMemo<MenuControl>(() => ({ ...home, open: openMenu, close, wake }), [home, openMenu, close, wake]);
  const pan = usePull(menu, { opening: false, enabled: open && !wide });

  // A measuring build's preview opens it and closes it with nobody at the screen.
  useEffect(() => {
    if (!PERF_BENCH) return;
    stage.menu = menu;
    return () => {
      if (stage.menu === menu) stage.menu = null;
    };
  }, [menu]);

  useEffect(() => {
    if (!launched || drawn) return;
    const timer = setTimeout(() => setDrawn(true), DRAWN_AFTER_MS);
    return () => clearTimeout(timer);
  }, [launched, drawn]);

  // The window changed under it open: the home stays at the menu's side, or takes the whole of a wide one.
  const wasWidth = useRef(width);
  useEffect(() => {
    const changed = wasWidth.current !== width;
    wasWidth.current = width;
    if (!open) return;
    if (wide) rest();
    else if (changed) x.set(width);
  }, [open, wide, width, x, rest]);

  // Another screen pushed over the tabs (a place picked here, a notice tapped): the menu isn't what they come back to.
  // A sheet over it leaves the tabs in front of their stack, and the menu as it was.
  useEffect(() => {
    if (focused || !open) return;
    const timer = setTimeout(() => {
      const stack = navigation.getState();
      if (stack && stack.routes[stack.index]?.name !== TABS_ROUTE) rest();
    }, COVERED_MS);
    return () => clearTimeout(timer);
  }, [focused, open, navigation, rest]);

  // Another place, or the search, brought to the front from elsewhere (a notice, a link): it comes whole over the menu,
  // which is Conversas' own.
  const isOpen = useRef(open);
  isOpen.current = open;
  const bar = useBarControl();
  useEffect(
    () =>
      bar?.subscribe(() => {
        const { tab, searching } = bar.get();
        if (isOpen.current && (searching || tab !== "chats")) close();
      }),
    [bar, close],
  );

  useEffect(() => {
    if (!open || !focused) return;
    const back = BackHandler.addEventListener("hardwareBackPress", () => {
      close();
      return true;
    });
    return () => back.remove();
  }, [open, focused, close]);

  // A workspace picked: once its home is drawn and the plate has reached it, the home comes back as that one's. One
  // chosen anywhere else (the sheet, a notice) finds the menu closed, and nothing of the home moves.
  const pickedAt = useRef(0);
  const onPick = useCallback(() => {
    pickedAt.current = Date.now();
  }, []);
  const at = useRef(orgId);
  useEffect(() => {
    if (at.current === orgId) return;
    at.current = orgId;
    // The one left is one of the others now, with what was read there.
    void queries.invalidateQueries({ queryKey: [WORKSPACES_ACROSS] });
    const timer = setTimeout(
      () => {
        if (isOpen.current) close();
      },
      Math.max(0, PICK_MS - (Date.now() - pickedAt.current)),
    );
    return () => clearTimeout(timer);
  }, [orgId, close, queries]);

  const corner = IOS
    ? Math.max(LEAST_CORNER, displayCornerRadius("ios", screen, height, insets.bottom))
    : ANDROID_CORNER;
  const dark = scheme === "dark";
  const host = useAnimatedStyle(() => ({ opacity: shown.get() }));
  const under = useAnimatedStyle(() => ({ opacity: x.get() > 0 ? 1 : 0 }));
  const place = useAnimatedStyle(() => ({ transform: [{ translateX: x.get() }] }));
  const rounded = useAnimatedStyle(() => ({ borderRadius: corner * lift(x.get()) }));
  const edge = useAnimatedStyle(() => ({ opacity: lift(x.get()), borderRadius: corner * lift(x.get()) }));
  const hush = useAnimatedStyle(() => ({ opacity: progress(x.get(), width) }));

  return (
    <MenuContext.Provider value={wide ? null : menu}>
      <GestureDetector gesture={pan}>
        <Animated.View collapsable={false} style={[styles.fill, { backgroundColor: colors.bg }, host]}>
          <Animated.View
            style={[styles.under, { width }, under]}
            pointerEvents={open ? "auto" : "none"}
            accessibilityElementsHidden={!open}
            importantForAccessibility={open ? "auto" : "no-hide-descendants"}
            onAccessibilityEscape={close}
          >
            {(drawn || live) && !wide ? (
              <TextCap max={CONTENT_MAX_SCALE}>
                <MenuPanel
                  x={x}
                  width={width}
                  under={corner}
                  awake={awake}
                  open={open}
                  live={live}
                  onPick={onPick}
                  close={close}
                />
              </TextCap>
            ) : null}
          </Animated.View>
          {IOS && !dark ? (
            <Animated.View
              pointerEvents="none"
              style={[StyleSheet.absoluteFill, styles.shade, { backgroundColor: colors.bg }, place, edge]}
            />
          ) : null}
          {/* Open, nothing in the home hears the finger: a row's own swipe would go with the pull that closes the menu
              (Android looks for gestures under the strip's button too). */}
          <Animated.View
            style={[styles.fill, styles.clip, place, rounded]}
            pointerEvents={open ? "none" : "auto"}
            accessibilityElementsHidden={open}
            importantForAccessibility={open ? "no-hide-descendants" : "auto"}
          >
            {children}
            <Animated.View
              pointerEvents="none"
              style={[StyleSheet.absoluteFill, { backgroundColor: withAlpha(colors.ink, dark ? 0.07 : 0.05) }, hush]}
            />
            <Animated.View
              pointerEvents="none"
              style={[
                StyleSheet.absoluteFill,
                styles.edge,
                { borderColor: withAlpha(colors.ink, dark ? 0.22 : 0.1) },
                edge,
              ]}
            />
          </Animated.View>
          {/* Over the strip of the home in sight, always there to follow it: what it holds comes and goes. */}
          <Animated.View pointerEvents="box-none" style={[StyleSheet.absoluteFill, place]}>
            {open ? (
              <Pressable
                style={StyleSheet.absoluteFill}
                accessibilityRole="button"
                accessibilityLabel={t("mobile.menu.close")}
                onPress={() => {
                  haptics.light();
                  close();
                }}
              />
            ) : null}
          </Animated.View>
        </Animated.View>
      </GestureDetector>
    </MenuContext.Provider>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  under: { position: "absolute", left: 0, top: 0, bottom: 0 },
  clip: { overflow: "hidden", borderCurve: "continuous" },
  edge: { borderWidth: StyleSheet.hairlineWidth, borderCurve: "continuous" },
  // The system's own shadow (a path of the rounded shape), not a picture of a screen this size.
  shade: {
    borderCurve: "continuous",
    shadowColor: "#0d0d0f",
    shadowOpacity: 0.1,
    shadowRadius: 13,
    shadowOffset: { width: -4, height: 0 },
  },
});
