import {
  DarkTheme,
  DefaultTheme,
  router as expoRouter,
  type Href,
  type NativeStackNavigationOptions,
  type Theme as NavigationTheme,
  Stack,
  useFocusEffect,
  useNavigation,
  useRoute,
} from "expo-router";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useTranslation } from "react-i18next";
import { Platform, type ScrollEvent, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { type AnyHref, withPath } from "@/features/dock/logic";
import {
  afterSheets,
  leaveSectionSheet,
  openSectionLink,
  placeNow,
  type SheetOpen,
  sectionSheetUp,
} from "@/features/dock/sheets";
import { isStill, landsOnRoot, STILL_PARAM, withConversationUnder } from "@/features/links/landing";
import { leaveHeldScreens } from "@/features/shared/hold-screen";
import { androidStackProps, needsHeaderBlur, pushOnce } from "@/lib/nav";
import { withAlpha } from "./palette";
import { useTheme } from "./theme";

/**
 * Options for the native navigators (react-native-screens through expo-router): the theme the native
 * headers read, the large-title stacks of the tabs, pushed screens and form sheets. Colors always come
 * from our theme, so light/dark follows the person's choice.
 */

const legacyBlur = needsHeaderBlur(Platform.OS, Platform.Version);
const ANDROID = Platform.OS === "android";

/** One main stack's first tab focus, shared by its screen options and the header's scroll tint. */
export const AndroidTabsShown = createContext<{ current: boolean } | null>(null);

/**
 * The bar's own title: on Android Material 3's small app bar title (Title Large: 22sp, regular, in the system's sans
 * serif, which the native header otherwise draws at AppCompat's 20dp medium), in sp so it follows the system's font
 * size; the system's own on iOS. `color`: the bar's ink.
 */
export function barTitleStyle(color: string): NativeStackNavigationOptions["headerTitleStyle"] {
  return ANDROID ? { color, fontFamily: "sans-serif", fontWeight: "400", fontSize: 22 } : { color };
}

const push = pushOnce((...args: Parameters<typeof expoRouter.push>) => expoRouter.push(...args));

/** The ways to follow a link that the app places itself (`follow`). */
type Follow = "push" | "navigate" | "replace" | "dismissTo";
type FollowOptions = Parameters<typeof expoRouter.push>[1];

/** A section's sheet opened in place of its hidden tab (`openSectionLink`), each push once per tap. */
const sheetRouter: SheetOpen = {
  push: (href) => push(href as Href),
  navigate: (href) => expoRouter.navigate(href as Href),
  dismissTo: (href) => expoRouter.dismissTo(href as Href),
};

/**
 * A link followed where it lives on this phone now (`placeNow`, the iPhone's toolbar and its section sheets,
 * `features/dock`): while a section sheet is up, a conversation (the app's main place, where the lightbox presents)
 * opens on the screens under it, named with their group, and the sheet closes as it opens (TrueSheet's navigator goes
 * back to its base route and hands it the screen), a link to the conversation in front there too; a tab's root closes
 * the sheet and is followed from the screens under it once the sheet is gone, and so is a conversation over another
 * one in front there (a thread of it included), pushed: in one action only TrueSheet's navigator gets the link's push,
 * and the conversation in front took the new one's params in its place; on the docked iPhone a section's tab root
 * opens its sheet, its tab being hidden; anything else as expo-router places it (inside a sheet, in the sheet's copy of
 * the screens). What closes the sheet asks first about what in it isn't saved (`leaveSectionSheet`).
 */
function follow(how: Follow, href: Href, options?: FollowOptions) {
  const place = placeNow(href as AnyHref);
  if (place.kind === "sheet") return openSectionLink(href as AnyHref, place.section, how, sheetRouter);
  if (place.kind === "leave") {
    // A conversation is pushed whatever the link asked: any other way takes the place of the conversation in front (its
    // route has no id of its own), and what the link would replace was in the sheet, gone with it.
    const then = place.push ? "push" : how;
    leaveSectionSheet((close) => {
      afterSheets(() => FOLLOW[then](href, options));
      close();
    });
    return;
  }
  const open = (to: Href) => (how === "push" ? push(to, options) : expoRouter[how](to, options));
  if (place.kind === "base") leaveSectionSheet(() => open(withPath(href as AnyHref, place.path) as Href));
  else open(href);
}

const FOLLOW: Record<Follow, (href: Href, options?: FollowOptions) => void> = {
  push: (href, options) => follow("push", href, options),
  navigate: (href, options) => follow("navigate", href, options),
  replace: (href, options) => follow("replace", href, options),
  dismissTo: (href, options) => follow("dismissTo", href, options),
};

const isFollow = (key: string | symbol): key is Follow =>
  key === "push" || key === "navigate" || key === "replace" || key === "dismissTo";

/**
 * The app's router: expo-router's, whose screens a quick double tap would push twice (its stack only folds a push of a
 * screen marked `singular`), pushing each screen once per tap (`pushOnce`), and following each link where it lives on
 * this phone (`follow`: the iPhone's section sheets). expo-router binds its methods after the first render, so each is
 * read when called. Every screen imports this one, never expo-router's.
 */
export const router: typeof expoRouter = new Proxy(expoRouter, {
  get: (target, key, receiver) => (isFollow(key) ? FOLLOW[key] : Reflect.get(target, key, receiver)),
});

/** A piece of the native header that changes with the screen (actions, a custom title). */
export interface HeaderSlotStore {
  get(): ReactNode;
  set(node: ReactNode): void;
  subscribe(listener: () => void): () => void;
}

function createSlot(initial: ReactNode): HeaderSlotStore {
  let node = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => node,
    set(next) {
      if (next === node) return;
      node = next;
      for (const l of listeners) l();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/**
 * Keeps `node` (an element rebuilt on every render of the screen) in a stable store, so the screen's
 * header options stay the same object and `setOptions` isn't called on every render; `HeaderSlot` shows
 * the latest node inside the header.
 */
export function useHeaderSlot(node: ReactNode): HeaderSlotStore {
  const [slot] = useState(() => createSlot(node));
  useLayoutEffect(() => {
    slot.set(node);
  });
  return slot;
}

/** Renders the latest node of a `useHeaderSlot` store. */
export function HeaderSlot({ slot }: { slot: HeaderSlotStore }) {
  const node = useSyncExternalStore(slot.subscribe, slot.get, slot.get);
  return <>{node}</>;
}

/** React Navigation's theme from ours (back button tint, header text, userInterfaceStyle of the bars). */
export function useNavigationTheme(): NavigationTheme {
  const { colors, scheme } = useTheme();
  return useMemo(() => {
    const base = scheme === "dark" ? DarkTheme : DefaultTheme;
    return {
      ...base,
      dark: scheme === "dark",
      colors: {
        ...base.colors,
        primary: colors.ink,
        background: colors.bg,
        card: colors.bg,
        text: colors.ink,
        border: colors.line,
        notification: colors.ink,
      },
    };
  }, [colors, scheme]);
}

/**
 * The bar over content that scrolls under it: the system glass on iOS 26 (nothing set, so the system
 * draws it), a blur on older iOS, an opaque bar on Android (content starts below it).
 */
function useScrollUnderBar(): NativeStackNavigationOptions {
  const { colors, scheme } = useTheme();
  return useMemo<NativeStackNavigationOptions>(() => {
    if (Platform.OS === "ios") {
      return legacyBlur
        ? {
            headerTransparent: true,
            headerBlurEffect: scheme === "dark" ? "systemChromeMaterialDark" : "systemChromeMaterialLight",
          }
        : {};
    }
    return { headerTransparent: false, headerStyle: { backgroundColor: colors.bg } };
  }, [colors.bg, scheme]);
}

/**
 * The window's side insets as a screen's padding (ADR 0212): the controls the iPhone Duo's outer display keeps on its
 * right, a notch in landscape. A screen's content stays clear of them while its color still fills behind them; on a
 * portrait iPhone they are zero. A screen that places its own controls by these insets (an agent's computer, the
 * image viewer, a presentation) takes none here.
 */
export function useSideInsets() {
  const { left, right } = useSafeAreaInsets();
  return useMemo(() => ({ paddingLeft: left, paddingRight: right }), [left, right]);
}

/**
 * A tab's stack root, for a large title the screen draws (`LargeTitleScreen`: on Android, and on iOS where art stands
 * behind the bar): a clear bar whose title fades in on scroll. A tab root under the system's large title (iOS) sets
 * the system's bar over these, as the pushed screens do: under this clear bar the system's large title stayed expanded
 * over the list.
 */
export function useLargeTitleOptions(): NativeStackNavigationOptions {
  const { colors } = useTheme();
  const side = useSideInsets();
  return useMemo<NativeStackNavigationOptions>(
    () => ({
      headerShown: true,
      headerTransparent: true,
      headerStyle: { backgroundColor: "transparent" },
      headerShadowVisible: false,
      headerLargeTitleEnabled: false,
      headerTitleStyle: barTitleStyle(colors.ink),
      headerTintColor: colors.ink,
      contentStyle: { backgroundColor: colors.bg, ...side },
    }),
    [colors, side],
  );
}

/**
 * The stack inside a tab (Conversas, Agentes, Atividade): its root screen sets its large title (`LargeTitleScreen`).
 * The title is set here too so the first frame already has it, and so is `root`, more of the root's own options its
 * first frame already needs (the search tab on Android: no bar, its search bar stands in the bar's place).
 */
export function TabStack({ title, root }: { title: string; root?: NativeStackNavigationOptions }) {
  const options = useLargeTitleOptions();
  return (
    <Stack screenOptions={options}>
      <Stack.Screen name="index" options={root ? { title, ...root } : { title }} />
    </Stack>
  );
}

/**
 * A pushed screen (conversation, mission, agent, delete account): native bar, back chevron only, the
 * edge swipe back, the platform's push animation. Opaque by default (lists and composers lay out below
 * it); `PushedHeader` switches a screen to a bar its content scrolls under. The back button is each system's own:
 * iOS's chevron, Android's toolbar arrow (its own room before the title, its own ripple and label).
 */
export function usePushedOptions(): NativeStackNavigationOptions {
  const { colors, reducedMotion } = useTheme();
  const { t } = useTranslation();
  const side = useSideInsets();
  const backTitle = t("mobile.common.back");
  return useMemo<NativeStackNavigationOptions>(
    () => ({
      headerShown: true,
      title: "",
      headerBackButtonDisplayMode: "minimal",
      // Hidden by the minimal button, but VoiceOver reads it: without it the back button was named after the
      // route group under it, "(tabs)".
      headerBackTitle: backTitle,
      headerTransparent: false,
      headerStyle: { backgroundColor: colors.bg },
      headerShadowVisible: false,
      headerTitleStyle: barTitleStyle(colors.ink),
      headerTintColor: colors.ink,
      gestureEnabled: true,
      // From the right on both platforms (Android's default rises from below); a cross-fade with less motion.
      animation: reducedMotion ? "fade" : "slide_from_right",
      contentStyle: { backgroundColor: colors.bg, ...side },
    }),
    [colors, backTitle, reducedMotion, side],
  );
}

/**
 * Back to the screen this one was opened from, so leaving a flow lands where the person was; `fallback` (home by
 * default) when it was opened by a link with nothing under it.
 */
export function goBack(fallback: Href = "/") {
  if (router.canGoBack()) router.back();
  else landOn(fallback);
}

/**
 * Leaves this screen for `href`, taking its place. A tab's root (or the sign-in) is already at the bottom of the
 * stack, so the screens over it are dismissed down to it: expo-router makes a new route on `replace`, and the tabs then
 * sat twice in the stack (a second tab bar slid over, a swipe back showed the copy, the app's root hooks ran twice).
 * Any other screen replaces this one.
 */
export function landOn(href: Href) {
  if (landsOnRoot(href)) router.dismissTo(href);
  else router.replace(href);
}

/**
 * Closes the screens and sheets over the tabs, down to Conversas, when any are open: what a workspace leaves behind
 * when another one comes on screen. Each of them reads the workspace on screen, so one left there shows the new
 * workspace's nothing (a conversation with no name and no messages). True when something was closed.
 */
export function closeToHome(): boolean {
  try {
    if (!router.canDismiss()) return false;
    router.dismissTo("/");
    return true;
  } catch {
    // The router isn't up yet: nothing is pushed.
    return false;
  }
}

/**
 * Runs `go`, which puts another workspace on screen, once what is open here may go: each screen with something not saved
 * asks first, and one that stays drops `go`, this workspace still on screen. A section's sheet is gone by then:
 * `closeToHome` waits for one still up, and would then close what `go` opened too.
 */
export function leaveWorkspace(go: () => void) {
  if (!sectionSheetUp()) return leaveHeldScreens(go);
  leaveSectionSheet((close) =>
    leaveHeldScreens(() => {
      afterSheets(go);
      close();
    }),
  );
}

/** `<Redirect>` for a screen with nothing to show: it lands (`landOn`) where it sends the person. */
export function LandOn({ href }: { href: Href }) {
  useFocusEffect(useCallback(() => landOn(href), [href]));
  return null;
}

/**
 * A thread's screen puts its conversation under it when it came from anywhere else (`withConversationUnder`), once:
 * the stack is reset with the same routes and that one more, so nothing on screen moves or loads again. `threadId`
 * null (not a thread, or not known yet to be one a conversation holds): nothing yet.
 */
export function useConversationUnder(channelId: string, threadId: string | null) {
  const navigation = useNavigation();
  const route = useRoute();
  const done = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, as soon as it is a thread
  useEffect(() => {
    if (!threadId || done.current) return;
    done.current = true;
    const state = navigation.getState();
    const routes = state && withConversationUnder(state.routes, route.key, channelId, threadId);
    if (!routes) return;
    // No `stale: false`: the navigator gives the new route its key and keeps the others as they are.
    navigation.dispatch({ type: "RESET", payload: { index: state.index + 1, routes } });
  }, [threadId]);
}

/**
 * A screen opened in place (`stillHref`, no slide) drops that mark once it is up, so going back slides as it does from
 * any pushed screen (the stack's options read the mark: `isStill`).
 */
export function useSettleStill(params: unknown) {
  const still = isStill(params);
  useEffect(() => {
    if (!still) return;
    const frame = requestAnimationFrame(() => router.setParams({ [STILL_PARAM]: undefined }));
    return () => cancelAnimationFrame(frame);
  }, [still]);
}

/** The bar of a pushed screen whose content scrolls under it (needs `contentInsetAdjustmentBehavior="automatic"`). */
export function useScrollUnderPushedOptions(): NativeStackNavigationOptions {
  const bar = useScrollUnderBar();
  return useMemo<NativeStackNavigationOptions>(
    () =>
      // On iOS, clear the opaque defaults of `usePushedOptions` (options merge by spread, so an explicit
      // `undefined` lets iOS 26 draw its own glass bar).
      Platform.OS === "ios" ? { headerTransparent: undefined, headerStyle: undefined, ...bar } : bar,
    [bar],
  );
}

/** Over a full-bleed cover (the agent's sky): a clear bar on both platforms, the back button over the art. */
export const coverBarOptions: NativeStackNavigationOptions = {
  headerTransparent: true,
  headerStyle: { backgroundColor: "transparent" },
};

/**
 * A conversation draws its soft edge past the name. Start with that clear bar instead of changing it at layout. The
 * system's top edge under it is turned off on the conversation's own list while it is on screen (`chatScrollAnchor`),
 * never through these options: the navigator turns off the edge of the first list it finds and never turns it back on,
 * and React Native hands that list to the next screen that mounts one (You, Settings), whose bar then had no edge
 * effect under it.
 */
export const chatBarOptions: NativeStackNavigationOptions = Platform.OS === "ios" ? coverBarOptions : {};

/**
 * A pushed screen's opaque bar on Android once its page scrolls under it: the bars' tone (`colors.chrome`, Material 3's
 * container color on scroll), and its resting color again back at the top. Returns the page's scroll view's `onScroll`:
 * nothing on iOS, where the system's bar does this itself, nor with `on` false (a page in a pane, ADR 0212, whose bar
 * is the pane's). The tone goes in the header's native props, which win over the color the screen's `PushedHeader`
 * sets, so a bar whose options change while the page is scrolled (its word that saves turning on) keeps it; a screen of
 * a sheet's navigator has no such bar and is left alone.
 */
export function useScrolledBar(on = true): ((e: ScrollEvent) => void) | undefined {
  const navigation = useNavigation();
  const route = useRoute();
  const { colors } = useTheme();
  const tabsShown = useContext(AndroidTabsShown);
  const scrolled = useRef(false);
  const tone = colors.chrome;
  const paint = useCallback(
    (now: boolean) => {
      const state = navigation.getState();
      if (state?.type !== "stack") return;
      const options: NativeStackNavigationOptions = {
        // setOptions replaces the whole native props object, including the layer below the page.
        unstable_nativeProps: androidStackProps(
          Boolean(tabsShown?.current),
          state.routes,
          route,
          now ? tone : undefined,
        ),
      };
      navigation.setOptions(options);
    },
    [navigation, route, tabsShown, tone],
  );
  // The theme changing while the page is scrolled: the bar takes the new theme's tone.
  useEffect(() => {
    if (scrolled.current) paint(true);
  }, [paint]);
  const onScroll = useCallback(
    (e: ScrollEvent) => {
      const now = e.nativeEvent.contentOffset.y > 0;
      if (now === scrolled.current) return;
      scrolled.current = now;
      paint(now);
    },
    [paint],
  );
  return ANDROID && on ? onScroll : undefined;
}

/** From this navigation inset on, the system's bar is three-button navigation's (48dp), not gesture navigation's handle. */
const THREE_BUTTON_NAV = 40;
/** How much of the page's color the band behind the buttons keeps. */
const NAV_SCRIM = 0.8;

/**
 * Behind Android's three-button navigation, on a page that scrolls under it with no bar of its own at its foot: a
 * translucent band in the page's color, as the system draws when it enforces the bar's contrast (the app turns that off
 * so its tab bar paints the strip itself, `plugins/with-android-theme.js`), so the buttons never stand on the rows
 * passing under them. Nothing with gesture navigation (a thin handle) nor on iOS.
 */
export function NavBarScrim({ color }: { color: string }) {
  const { bottom } = useSafeAreaInsets();
  if (!ANDROID || bottom < THREE_BUTTON_NAV) return null;
  return (
    <View
      pointerEvents="none"
      style={[styles.navScrim, { height: bottom, backgroundColor: withAlpha(color, NAV_SCRIM) }]}
    />
  );
}

const styles = StyleSheet.create({
  navScrim: { position: "absolute", left: 0, right: 0, bottom: 0 },
});
