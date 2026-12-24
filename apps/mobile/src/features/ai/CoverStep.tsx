import { Stack, useIsFocused } from "expo-router";
import { useHeaderHeight } from "expo-router/react-navigation";
import { StatusBar } from "expo-status-bar";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { BackHandler, Platform, StyleSheet, View } from "react-native";
import { KeyboardAwareScrollView, KeyboardStickyView } from "react-native-keyboard-controller";
import Animated, { type SharedValue, useAnimatedReaction } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import { Text, useTheme } from "@/ui";
import { CoverBarBackdrop, useCoverScroll } from "@/ui/cover";
import { NavBarScrim } from "@/ui/navigation";
import { ToastKeyboardLift } from "@/ui/Toast";
import { BottomBar, PushedHeader } from "../shared/parts";

const ANDROID = Platform.OS === "android";
/**
 * The bar's height on iOS (Android's is the navigator's), and the cover under it (the scene at its foot): short enough
 * that a key's field stands over the docked action on a phone (at 150 the action covered it).
 */
const BAR_HEIGHT = 44;
export const COVER_SCENE = 112;
/** The back arrow over the night, in both themes (the clock over it is white too). */
const NIGHT_INK = "#ffffff";
/** How far the title scrolls past the cover's foot before the bar takes it as its own. */
const TITLE_UNDER_BAR = 70;
/** Between a focused field and the keyboard (or the action over it) when the page scrolls it into view. */
const FIELD_CLEARANCE = 24;
/** The bar of a step that ended the flow. */
const NO_WAY_BACK = { headerBackVisible: false, gestureEnabled: false };

/**
 * A step under a night cover (every page of Adicionar IA, and "Quem usa?"): the scene edge to edge and up behind the
 * clear bar (`scene`, given the scroll and its whole height), then the step's title, big, with one line under it
 * (`line`: whose account, whom they answer; words, or a line of its own), then the page. The bar takes the title once it
 * has scrolled under it; over the night the clock reads in white, and on Android the back arrow too until the bar's band
 * comes over the night. `fields`: the page has a field, scrolled clear of the keyboard on both systems. `foot`: the
 * step's one action, pinned at the screen's foot over the keyboard. `day`: the scene is the day (a key that now thinks,
 * ADR 0160, addendum of 2026-12-13), whose light theme takes the page's own ink. `onEnd`: the flow is over, so nothing
 * goes back to a step already done: the bar has no arrow, a swipe does nothing and Android's back leaves as the button at
 * the foot does.
 */
export function CoverStep({
  scene,
  title,
  line,
  fields = false,
  day = false,
  onEnd,
  foot,
  children,
}: {
  scene: (y: SharedValue<number>, height: number) => ReactNode;
  title: string;
  line?: ReactNode;
  fields?: boolean;
  day?: boolean;
  onEnd?: () => void;
  foot?: ReactNode;
  children?: ReactNode;
}) {
  const { colors: c, scheme } = useTheme();
  // A light sky under the bar: the clock and the back arrow keep the theme's own dark ink.
  const night = !(day && scheme === "light");
  const insets = useSafeAreaInsets();
  // Where the bar ends: on Android the navigator's own (Material 3's 64-point bar under the status bar), on iOS its 44.
  const headerHeight = useHeaderHeight();
  const barBottom = ANDROID ? headerHeight : insets.top + BAR_HEIGHT;
  // The bar's title once the title under the cover has gone under it (set when the scroll crosses that line, never
  // per frame).
  const { y, onScroll } = useCoverScroll();
  const [titled, setTitled] = useState(false);
  useAnimatedReaction(
    () => y.value > COVER_SCENE + TITLE_UNDER_BAR,
    (now, before) => {
      if (now !== before) scheduleOnRN(setTitled, now);
    },
  );
  // Android: whether the bar still stands over the night, its band (`CoverBarBackdrop`) less than half in.
  const [overNight, setOverNight] = useState(true);
  useAnimatedReaction(
    () => y.value < COVER_SCENE,
    (now, before) => {
      if (now !== before) scheduleOnRN(setOverNight, now);
    },
  );
  const focused = useIsFocused();
  const tint = useMemo(() => ({ headerTintColor: overNight && night ? NIGHT_INK : c.ink }), [overNight, night, c.ink]);
  const ended = onEnd !== undefined;
  useEffect(() => {
    if (!onEnd || !focused) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      onEnd();
      return true;
    });
    return () => sub.remove();
  });
  // The action rides over the keyboard: what of it stays over the keyboard is kept clear of a focused field.
  const [footHeight, setFootHeight] = useState(0);
  const behind = insets.bottom;
  const room = foot ? Math.max(0, footHeight - insets.bottom) : 0;
  const content = (
    <>
      {scene(y, barBottom + COVER_SCENE)}
      <View style={styles.body}>
        <View style={styles.intro}>
          <Text variant="display2" accessibilityRole="header">
            {title}
          </Text>
          {typeof line !== "string" ? (
            line
          ) : line ? (
            <Text variant="subhead" tone="muted">
              {line}
            </Text>
          ) : null}
        </View>
        {children}
      </View>
    </>
  );
  const padding = { paddingBottom: (foot ? 0 : insets.bottom) + 32 };
  return (
    <View style={[styles.screen, { backgroundColor: c.grouped }]}>
      {fields ? (
        <KeyboardAwareScrollView
          onScroll={onScroll}
          scrollEventThrottle={16}
          keyboardShouldPersistTaps="handled"
          bottomOffset={room + FIELD_CLEARANCE}
          contentContainerStyle={padding}
        >
          {content}
        </KeyboardAwareScrollView>
      ) : (
        <Animated.ScrollView
          onScroll={onScroll}
          scrollEventThrottle={16}
          keyboardShouldPersistTaps="handled"
          automaticallyAdjustKeyboardInsets
          contentContainerStyle={padding}
        >
          {content}
        </Animated.ScrollView>
      )}
      {/* What the clear bar becomes once the cover is under it (the system draws it on iOS 26). */}
      <CoverBarBackdrop y={y} from={COVER_SCENE - 30} to={COVER_SCENE + 30} height={barBottom} />
      {foot ? (
        <KeyboardStickyView offset={{ opened: behind }} onLayout={(e) => setFootHeight(e.nativeEvent.layout.height)}>
          {/* Android: the snackbar keeps over the action as it rises. */}
          <ToastKeyboardLift lift={behind}>
            <BottomBar bottom={insets.bottom} ridesKeyboard>
              {foot}
            </BottomBar>
          </ToastKeyboardLift>
        </KeyboardStickyView>
      ) : (
        <NavBarScrim color={c.grouped} />
      )}
      {focused && night && (ANDROID ? overNight : !titled) ? <StatusBar style="light" /> : null}
      {/* The system's bar, clear over the cover: no title while the title shows under it. */}
      <PushedHeader title={titled ? title : ""} plate solid={false} />
      {ANDROID ? <Stack.Screen options={tint} /> : null}
      {ended ? <Stack.Screen options={NO_WAY_BACK} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  body: { paddingHorizontal: 16, paddingTop: 4 },
  // The step's words under the cover, in the lists' text column, 24 clear of what follows.
  intro: { paddingHorizontal: 16, paddingTop: 16, paddingBottom: 24, gap: 8 },
});
