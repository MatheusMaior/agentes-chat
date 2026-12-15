import { Stack, useIsFocused } from "expo-router";
import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { BackHandler, Platform, ScrollView, StyleSheet, type TextInputInstance, View } from "react-native";
import { useKeyboardHandler } from "react-native-keyboard-controller";
import Animated, {
  Easing,
  interpolate,
  LinearTransition,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  LargeTitleScreen,
  LivePause,
  RefreshControl,
  SCREEN_X,
  SearchField,
  TabFoot,
  useReducedMotion,
  useTheme,
} from "@/ui";
import { searchBarSurface } from "@/ui/field-surface";
import { ReadableColumn, usePane } from "@/ui/pane";
import { focusSearchField, SEARCH_BAR, SEARCH_RADIUS } from "@/ui/SearchField";
import { useDocked } from "../dock/here";
import { type SearchModel, type SearchWords, useSearchModel, useSearchPull } from "./model";
import { SearchBody } from "./SearchBody";

/** The screen's own field, under its large title: the words and the focus are the screen's. */
function useOwnWords() {
  const [q, setQ] = useState("");
  const [searching, setSearching] = useState(false);
  const field = useRef<TextInputInstance>(null);
  const words = useMemo<SearchWords>(
    () => ({
      q,
      setQ,
      searching,
      setSearching,
      focus: () => focusSearchField(field.current),
      blur: () => field.current?.blur(),
    }),
    [q, searching],
  );
  return { words, field };
}

/**
 * Buscar, its own tab: the large title with the search field under it; when the field takes the focus the title folds
 * away and the field rises into the navigation with "Cancelar", as the system's search bar does. The tab opens with
 * the keyboard down (the field takes the focus when the person taps it), so the recent searches and conversations
 * under it are in sight. What it shows is `SearchBody`'s: the recent searches, the filters in words and the recent
 * conversations; with words, the results in place. A pull asks for the conversations and the results again.
 *
 * On the iPhone where the system's bottom toolbar holds the tabs (`useDocked`) the field is the toolbar's, at the
 * foot of every root (`features/dock/SectionBar`), whose search this page shows in its list (`SearchSlot`).
 *
 * On an Android phone the tab is Material's search instead (`BarSearch`): no large title, the search bar at the top.
 */
export function SearchScreen() {
  const { t } = useTranslation();
  const docked = useDocked();
  // A pane (a wide window, ADR 0212) has its own bar: there the tab keeps its title over the field.
  const pane = usePane();
  if (docked) return <LargeTitleScreen title={t("mobile.find.title")} />;
  if (Platform.OS === "android" && !pane) return <BarSearch />;
  return <OwnSearch />;
}

/** Android's back clears the words first (like Cancelar), not the app. */
function useBackCancels(model: SearchModel, focused: boolean) {
  useEffect(() => {
    if (!model.active || !focused) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      model.cancel();
      return true;
    });
    return () => sub.remove();
  });
}

function OwnSearch() {
  const { t } = useTranslation();
  const focused = useIsFocused();
  const reduced = useReducedMotion();
  const { words, field } = useOwnWords();
  const model = useSearchModel(words);
  const pull = useSearchPull(model);
  useBackCancels(model, focused);

  // Android draws its large title in the content: the field and what follows slide up as it folds away (and back
  // down when it returns). iOS's is the system's, which moves the content itself; there nothing animates here.
  const layout = reduced || Platform.OS === "ios" ? undefined : LinearTransition.duration(220);
  return (
    <LargeTitleScreen title={t("mobile.find.title")} collapsed={model.active} pull={pull}>
      <Animated.View layout={layout}>
        <View style={styles.search}>
          <SearchField
            ref={field}
            value={model.q}
            onChangeText={model.change}
            onSubmitEditing={model.remember}
            placeholder={t("mobile.find.placeholder")}
            onFocus={() => model.setSearching(true)}
            onCancel={model.cancel}
            showCancel={model.active}
            autoCapitalize="none"
          />
        </View>
        <SearchBody model={model} />
      </Animated.View>
    </LargeTitleScreen>
  );
}

/**
 * Android's search, laid out as Material 3's (SearchBar.kt): the search bar in the top bar's row, on the page's own 16
 * from its sides (its filters and results start there: Material's 8 left the bar standing out past them) and 4 above
 * and under it (a 64 bar), with no title. While the search is on (the bar has the focus, words or
 * chips) it is the search view: the bar's own container grows edge to edge and up under the status bar, 72 tall with
 * the field 8 from its top and bottom (its words never move sideways), a 1dp line in the outline's tone under it, and
 * the bar's back arrow ends the search, as the system's back does. Growing into the view takes 600 ms on the emphasized
 * decelerate curve after 100 ms; going back, 350 ms after 100 ms.
 */
const BAR_SIDE = SCREEN_X;
const BAR_ROOM = 4;
const VIEW_ROOM = 8;
const TOP_BAR = SEARCH_BAR.height + 2 * BAR_ROOM;
const VIEW_HEADER = SEARCH_BAR.height + 2 * VIEW_ROOM;
const VIEW_IN = { duration: 600, easing: Easing.bezier(0.05, 0.7, 0.1, 1) };
const VIEW_OUT = { duration: 350, easing: Easing.bezier(0, 1, 0, 1) };
const VIEW_DELAY = 100;
/**
 * Android's tab bar (Material's navigation bar, 80 tall over the system's navigation) stays under the keyboard, so the
 * results keep room only for what the keyboard covers past it.
 */
const NAVIGATION_BAR = 80;

function BarSearch() {
  const { t } = useTranslation();
  const focused = useIsFocused();
  const { colors, fieldEdges } = useTheme();
  const reduced = useReducedMotion();
  const safe = useSafeAreaInsets();
  const foot = useContext(TabFoot);
  const { words, field } = useOwnWords();
  const model = useSearchModel(words);
  const pull = useSearchPull(model);
  useBackCancels(model, focused);

  const open = model.active;
  const k = useSharedValue(open ? 1 : 0);
  useEffect(() => {
    k.set(reduced ? (open ? 1 : 0) : withDelay(VIEW_DELAY, withTiming(open ? 1 : 0, open ? VIEW_IN : VIEW_OUT)));
  }, [open, reduced, k]);
  const top = safe.top;
  // The top bar's room: the 64 bar under the status bar, 72 for the view.
  const band = useAnimatedStyle(() => ({ height: top + interpolate(k.get(), [0, 1], [TOP_BAR, VIEW_HEADER]) }));
  // The bar's container: the resting field, then the view's whole top, its corners squared as it grows.
  const shape = useAnimatedStyle(() => {
    const v = k.get();
    const side = interpolate(v, [0, 1], [BAR_SIDE, 0]);
    return {
      left: side,
      right: side,
      top: interpolate(v, [0, 1], [top + BAR_ROOM, 0]),
      height: interpolate(v, [0, 1], [SEARCH_BAR.height, top + VIEW_HEADER]),
      borderRadius: interpolate(v, [0, 1], [SEARCH_RADIUS, 0]),
    };
  });
  // The field inside it stays put on the screen: 8 from the sides, down 4 more as the room grows to 72.
  const row = useAnimatedStyle(() => {
    const v = k.get();
    const side = interpolate(v, [0, 1], [0, BAR_SIDE]);
    return { left: side, right: side, top: interpolate(v, [0, 1], [0, top + VIEW_ROOM]) };
  });
  const rule = useAnimatedStyle(() => ({ opacity: k.get() }));
  const keyboard = useKeyboardRoom();
  return (
    <View style={[styles.screen, { backgroundColor: colors.bg }]}>
      <Stack.Screen options={NO_BAR} />
      <Animated.View style={band}>
        <Animated.View style={[styles.shape, searchBarSurface(colors, fieldEdges, open ? "expanded" : "bar"), shape]}>
          <Animated.View style={[styles.row, row]}>
            <SearchField
              ref={field}
              bare
              value={model.q}
              onChangeText={model.change}
              onSubmitEditing={model.remember}
              placeholder={t("mobile.find.placeholder")}
              onFocus={() => model.setSearching(true)}
              onCancel={model.cancel}
              showCancel={model.active}
              autoCapitalize="none"
            />
          </Animated.View>
        </Animated.View>
        <Animated.View pointerEvents="none" style={[styles.rule, { backgroundColor: colors.lineStrong }, rule]} />
      </Animated.View>
      <LivePause paused={!focused}>
        <ScrollView
          style={styles.screen}
          keyboardDismissMode="on-drag"
          keyboardShouldPersistTaps="handled"
          refreshControl={
            <RefreshControl
              refreshing={pull.refreshing}
              onRefresh={pull.onRefresh}
              colors={[colors.ink]}
              progressBackgroundColor={colors.raised}
            />
          }
          contentContainerStyle={{ paddingTop: 8, paddingBottom: 24 + (open ? 0 : (foot?.height ?? 0)) }}
        >
          <ReadableColumn>
            <SearchBody model={model} />
          </ReadableColumn>
          <Animated.View style={keyboard} />
        </ScrollView>
      </LivePause>
      {/* The view covers the screen down to the tab bar: the work line under it comes back with the list. */}
      {open ? null : foot?.node}
    </View>
  );
}

/** No native bar over Android's search: the search bar is the top bar. */
const NO_BAR = { headerShown: false } as const;

/**
 * Room at the end of the results for the part of the keyboard over them, set once the keyboard settles (one layout,
 * none while it moves) and dropped as it starts to close.
 */
function useKeyboardRoom() {
  const room = useSharedValue(0);
  useKeyboardHandler(
    {
      onStart: (e) => {
        "worklet";
        if (e.height === 0) room.set(0);
      },
      onEnd: (e) => {
        "worklet";
        room.set(Math.max(0, e.height - NAVIGATION_BAR));
      },
    },
    [],
  );
  return useAnimatedStyle(() => ({ height: room.get() }));
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  search: { paddingHorizontal: SCREEN_X, paddingBottom: 8 },
  shape: { position: "absolute" },
  row: { position: "absolute" },
  rule: { position: "absolute", left: 0, right: 0, bottom: 0, height: 1 },
});
