import { type ErrorBoundaryProps, type NativeStackNavigationOptions, Stack, useLocalSearchParams } from "expo-router";
import { useMemo, useRef } from "react";
import { Platform } from "react-native";
import { slideListeners } from "@/agent/live";
import { conversationSlide } from "@/features/chats/home-push";
import { BASE_GROUP, CONVERSATION_ROUTE, SECTION_ROUTE, SHEET_GROUP, sectionLanding } from "@/features/dock/logic";
import { SectionSheetStack, useSectionOptions } from "@/features/dock/SectionSheet";
import { noteBaseStack, type StackState } from "@/features/dock/sheets";
import { noteScreenMove } from "@/features/lightbox/screen";
import { isStill, STILL_PARAM } from "@/features/links/landing";
import { ScreenError } from "@/features/shared/ScreenError";
import { isFromSky, YOU_SKY_PARAM, YOU_SKY_PUSH } from "@/features/you-sky/logic";
import { youArrived } from "@/features/you-sky/opener";
import { androidStackProps, type NativeStackRoute } from "@/lib/nav";
import { markChatOpening, PERF_BENCH } from "@/lib/perf-bench";
import { coverBarOptions, usePushedOptions, useScrollUnderPushedOptions, useSideInsets, useTheme } from "@/ui";
import { AndroidTabsShown, chatBarOptions, LandOn } from "@/ui/navigation";
import { noteTransitionEnd } from "@/ui/transition";

/**
 * Every screen here comes twice (`(main,sheet)`: expo-router's array group, one copy per group, the same files):
 * `(main)`, the app's screens under its sheets, whose first screen is the tabs (a link straight to a pushed screen
 * still has them under it, the back button works), and `(sheet)`, the same screens inside a section sheet on the
 * iPhone, whose first screen is the section's (`section/[name]`). A link without a group lands in the copy it is
 * followed from.
 */
export const unstable_settings = { anchor: "(tabs)", sheet: { anchor: "section/[name]" } };

/** A screen that breaks while drawing shows what happened and a way back, instead of closing the app. */
export function ErrorBoundary(props: ErrorBoundaryProps) {
  return <ScreenError {...props} />;
}

/**
 * The stack's listeners: the slide's hold on the shared clock (`slideListeners`), the lightbox told as a screen
 * starts to come or go (`noteScreenMove`: it comes back as the screen it opened over slides back in), and a screen
 * opened in place (`stillHref`) dropping that mark once it is up, so going back slides as from any pushed screen. A conversation drops
 * it itself too (`useSettleStill`); the pages a split pushes in place when an iPhone Duo closes (ADR 0212: You's, the
 * settings' sections, an agent's) and a start screen that isn't a conversation have only this.
 */
const stackListeners = ({
  navigation,
  route,
}: {
  navigation: { setParams: (params: object) => void };
  route: { key: string; name?: string; params?: object | undefined };
}) => ({
  transitionStart: (e: { data?: { closing?: boolean } }) => {
    if (PERF_BENCH && !e.data?.closing && route.name === "chat/[channelId]") markChatOpening("transitionStart");
    slideListeners.transitionStart();
    noteScreenMove(route.key, e.data?.closing ? "disappear" : "appear");
  },
  gestureCancel: () => noteScreenMove(route.key, "cancel"),
  transitionEnd: (e: { data?: { closing?: boolean } }) => {
    slideListeners.transitionEnd();
    // What the screen holds back for its slide (`useTransitionDone`) comes at once from now on, even in a part that
    // mounts later.
    if (!e.data?.closing) noteTransitionEnd(route.key);
    if (!e.data?.closing && isStill(route.params)) navigation.setParams({ [STILL_PARAM]: undefined });
    // The You screen opened by the swipe's sky drops its crossfade once it is up: going back slides (ADR 0035).
    if (!e.data?.closing && isFromSky(route.params)) {
      youArrived();
      navigation.setParams({ [YOU_SKY_PARAM]: undefined });
    }
  },
});

/**
 * The listeners of the screens under the sheets: the stack's own, and each new state of it told to the app's router
 * (`noteBaseStack`, whatever changed it): a conversation followed from a section sheet over another one in front here
 * is pushed over it (`placeOf`).
 */
const mainListeners = (props: Parameters<typeof stackListeners>[0]) => ({
  ...stackListeners(props),
  state: (e: { data?: { state?: StackState } }) => noteBaseStack(e.data?.state),
});

/**
 * Create an agent's screens (`new-agent/*`): where it starts, its AI and apps, its card, and bringing agents from
 * another app.
 */
const NEW_AGENT_ROUTES = [
  "new-agent/index",
  "new-agent/setup",
  "new-agent/card",
  "new-agent/import",
  "new-agent/import-preview",
];

/** Código's screens on the grouped gray (ADR 0215): the list, a new session and where it works, a session's Git and
 * Files, a folder, a diff and who is in it. */
const CODING_GROUPED_ROUTES = [
  "coding/index",
  "coding/new",
  "coding/where",
  "coding/[sessionId]/index",
  "coding/[sessionId]/files",
  "coding/[sessionId]/diff",
  "coding/[sessionId]/people",
];

/**
 * Which copy this is: expo-router hands a layout its own segment in the navigator above it, `(main)` or `(sheet)`
 * (`../_layout.tsx` presents the latter as a sheet). The same stack in both: options and listeners, nothing kept; the
 * screens under the sheets also tell the app's router what is in front of them (`mainListeners`).
 */
export default function AppScreens({ segment }: { segment?: string }) {
  return segment === SHEET_GROUP ? <SheetCopy /> : <MainStack />;
}

/**
 * The app's screens under its sheets: the native tabs, and the screens pushed over them with the platform's push (the
 * tab bar hides there; the native back button and the edge swipe go back), Você and its screens among them. The
 * sheets present over all of it (`../_layout.tsx`). Header options are set here so the first frame of a push already
 * has its bar; `PushedHeader` fills in the title and actions.
 *
 * Every screen is pushed with its bar over content that scrolls under it unless it is listed in `own`: a new route
 * never ships without a bar and a way back. A screen opened in place (`stillHref`: the start screen at launch) comes
 * in without its slide. A section's first screen (`SECTION_ROUTE`) has its tab root's bar, over a pushed screen's back
 * and slide for when it is pushed inside a sheet (`useSectionOptions`).
 */
function MainStack() {
  const defaults = useScreenOptions("main");
  const tabsShown = useRef(false);
  const screenOptions = useMemo(() => {
    if (Platform.OS !== "android") return defaults;
    return ({
      route,
      navigation,
    }: {
      route: NativeStackRoute;
      navigation: { getState(): { routes: readonly NativeStackRoute[] } | undefined };
    }): NativeStackNavigationOptions => {
      const options = defaults({ route });
      if (route.name === "(tabs)" || options.animation === "none") return options;
      return {
        ...options,
        unstable_nativeProps: androidStackProps(tabsShown.current, navigation.getState()?.routes, route),
      };
    };
  }, [defaults]);
  return (
    <AndroidTabsShown.Provider value={tabsShown}>
      <Stack screenOptions={screenOptions} screenListeners={mainListeners}>
        <Stack.Screen name="(tabs)" />
      </Stack>
    </AndroidTabsShown.Provider>
  );
}

/** Where a section opens on Android: its tab, or Apps and the app store pushed over the tabs (`sectionLanding`). */
const androidPlace = (name: string | undefined) => `/${BASE_GROUP}${sectionLanding(name)}`;

/**
 * The screens inside a section sheet, the system's stack: the section's first screen, and everything opened from it
 * pushed inside the sheet with the system's back and edge swipe (`SectionSheetStack`: the router knows a sheet is up,
 * its color follows the screen in front). Android draws no native stack inside a sheet (react-native-screens: a
 * ScreenContainer must sit under the root view, and the sheet's is not), and no bar there opens one: a link here lands
 * on the same place under the sheets instead.
 */
function SheetCopy() {
  const { name } = useLocalSearchParams<{ name?: string }>();
  if (Platform.OS === "android") return <LandOn href={androidPlace(name)} />;
  return <SheetStack />;
}

function SheetStack() {
  const screenOptions = useScreenOptions("sheet");
  return <SectionSheetStack screenOptions={screenOptions} screenListeners={stackListeners} />;
}

const iosVersion = Platform.OS === "ios" ? Number.parseInt(Platform.Version, 10) : 0;

function useScreenOptions(stack: "main" | "sheet") {
  const { colors, reducedMotion } = useTheme();
  const pushed = usePushedOptions();
  const scrollUnder = useScrollUnderPushedOptions();
  const side = useSideInsets();
  const section = useSectionOptions();
  return useMemo(() => {
    const base: NativeStackNavigationOptions = {
      headerShown: false,
      contentStyle: { backgroundColor: colors.bg },
      gestureEnabled: true,
    };
    // Pushed with the opaque bar: lists and composers lay out below it.
    const solid = { ...base, ...pushed };
    // The default: pushed, its content scrolling under the bar.
    const page = { ...solid, ...scrollUnder };
    // Over a full-bleed cover (a sky): a clear bar, the back button over the art.
    const cover = { ...solid, ...coverBarOptions };
    // A transparent header can end up behind the list when Android reattaches a DM after a pop.
    // Let the native stack reserve its space and give it the same surface as the pane's bar.
    const chat = {
      ...solid,
      ...(Platform.OS === "android" ? { headerStyle: { backgroundColor: colors.chrome } } : chatBarOptions),
    };
    // Screens that only find where to go and replace themselves: no bar, no slide.
    const bare = { ...base, animation: "none" as const };
    const connectAi = { ...page, contentStyle: { backgroundColor: colors.grouped, ...side } };
    const own: Record<string, NativeStackNavigationOptions> = {
      "(tabs)": base,
      "chat/[channelId]": chat,
      // Writing a wiki page: its text and the tools over the keys lay out below an opaque bar (nothing under it).
      "wiki-write": solid,
      // A task's description: its text and the tools over the keys, as a wiki page's.
      "issue-description": solid,
      "block/[id]": solid,
      // A message's table in full screen: its header row stands below an opaque bar as the rows scroll under it.
      table: solid,
      "agent/[id]": cover,
      // The wiki's graph: its night fills the screen behind the bar.
      "wiki-map": cover,
      "connectors/[id]": cover,
      // A connection's "Who uses it": the connection's own art under a clear bar, as on its screen.
      "connectors/who": cover,
      // A service's own page: its sky under a clear bar, the system's back over it.
      "connectors/service/[id]": cover,
      // A plugin's page in the store (ADR 0280): its sky under a clear bar, as a service's.
      "connectors/plugin/[id]": cover,
      // Connecting by an address: a plug's art under a clear bar, as a service's page.
      "connectors/address": cover,
      // Você: a pushed page with a clear bar over its sky; its screens pushed over it on the grouped gray.
      "me/index": cover,
      // On the sign-in's ruler, its own sky (the scanner: the camera): a clear bar, the system's back over it.
      "me/team-server": cover,
      "me/scan": cover,
      // A background photo's preview: the photo fills the screen, a clear bar and the back button over it.
      "me/chat-wallpaper-photo": cover,
      "connectors/oauth": bare,
      "connectors/plugin-return": bare,
      // A bare link to a browser request: finds its conversation and replaces itself with it.
      "handoff/[id]": bare,
      // A web link that needs a lookup or another workspace first: the bar's back is the way out of a slow one.
      link: { ...solid, animation: "none" },
      // Connect an AI: one pushed screen per question, a sky under a clear bar, on the grouped gray.
      "connect-ai/index": connectAi,
      "connect-ai/have": connectAi,
      "connect-ai/plan": connectAi,
      "connect-ai/key": connectAi,
      // "Who uses X?": the day over its list, on the same gray.
      "who-uses": connectAi,
      // Create an agent: its pushed screens on the grouped gray they draw on (no white flash in a push).
      ...Object.fromEntries(NEW_AGENT_ROUTES.map((name) => [name, connectAi])),
      // Código: its grouped screens on the gray they draw on, as the steps above (no white flash in a push).
      ...Object.fromEntries(CODING_GROUPED_ROUTES.map((name) => [name, connectAi])),
      // Pictures and videos opened from the Drive, a link or a notice (a message's open in the lightbox): pushed,
      // faded in as a photo opens, black, the viewer's own bars over the picture. A screen of the stack, so the file's
      // conversation pushes over it and its back comes back to the picture (ADR 0208); as a modal, whatever was pushed
      // from it opened hidden under it.
      images: {
        ...base,
        animation: "fade",
        contentStyle: { backgroundColor: "#000000" },
      },
      // A file: pushed with its bar opaque over the file itself (a web view lays out below it, as a block does).
      "file/[id]": solid,
      // A live spreadsheet (ADR 0196): the grid, its bars and the keyboard's cell bar lay out below an opaque bar.
      "spreadsheet/[id]": solid,
      // A live presentation and a live canvas (ADR 0196): their slides, their plane and their tools lay out below an
      // opaque bar, as the words of a text box do over the keyboard.
      "slides/[id]": solid,
      "canvas/[id]": solid,
      // A live document (ADR 0200): its page and the format bar over the keyboard lay out below an opaque bar.
      "document/[id]": solid,
      "slide-text/[id]": solid,
      "slide-layout/[id]": solid,
      // Presenting: no bar, black around the slides, faded in; the edge swipe is the pager's (× leaves). Never a
      // modal, as the computer's screen below (the app's toasts present over it).
      "slides-show/[id]": {
        ...base,
        animation: "fade",
        gestureEnabled: false,
        contentStyle: { backgroundColor: "#000000" },
      },
      // The usage period's story: its pictures over the whole screen, as a presentation's slides. × leaves.
      "usage-recap": {
        ...base,
        animation: "fade",
        gestureEnabled: false,
        contentStyle: { backgroundColor: "#07080f" },
      },
      // An agent's computer and a shared browser profile's live view: pushed with the opaque bar, their picture laid
      // out below it. Never a modal: the app's sheets, pickers and toasts they open present over them, where under a
      // modal they opened hidden and the screen stopped answering.
      // The computer's screen places its own banner and edges by the side insets (`useSideInsets` would add them twice).
      "computer/[agentId]": { ...solid, contentStyle: { backgroundColor: colors.bg } },
      "browser-profile/[profileId]": solid,
      // A session's terminal (ADR 0215): the shell's page and its key row lay out below an opaque bar.
      "coding/[sessionId]/terminal": solid,
    };
    return ({ route }: { route: { name: string; params?: object } }): NativeStackNavigationOptions => {
      if (route.name === SECTION_ROUTE) return section(route.params);
      const options = own[route.name] ?? page;
      if (isStill(route.params)) return { ...options, animation: "none" };
      if (route.name === CONVERSATION_ROUTE) {
        const slide = conversationSlide(stack, iosVersion, reducedMotion, route.params);
        if (slide) return { ...options, ...slide };
      }
      // The You screen opened by the swipe on Chats: a crossfade between the two equal skies (`YOU_SKY_PUSH`).
      if (isFromSky(route.params)) return { ...options, ...YOU_SKY_PUSH };
      return options;
    };
  }, [colors, pushed, scrollUnder, side, section, stack, reducedMotion]);
}
