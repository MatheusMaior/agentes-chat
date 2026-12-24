import {
  type NativeStackNavigationOptions,
  Stack,
  useFocusEffect,
  useLocalSearchParams,
  useNavigation,
  useRoute,
} from "expo-router";
import {
  type ComponentProps,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import type { ColorValue } from "react-native";
import { Lightbox } from "@/features/lightbox/Lightbox";
import { type HeaderAction, SheetClose } from "@/ui/headerActions";
import { InSectionSheet } from "@/ui/inSectionSheet";
import { goBack, router, useLargeTitleOptions, usePushedOptions, useSideInsets } from "@/ui/navigation";
import { useTheme } from "@/ui/theme";
import { createHolds, HoldSheet } from "../shared/hold-screen";
import {
  type DockPlace,
  isGroupedSection,
  isMenuSection,
  isSheetSection,
  SECTION_TITLE,
  type SheetSection,
  sectionSheetHref,
} from "./logic";
import { afterSheets, holdDocked, holdSectionSheet } from "./sheets";

/**
 * A section's sheet opened from the screens under the sheets (the toolbar's menu, a hidden tab's root): pushed once no
 * sheet is still sliding away (`afterSheets`). `base`: the preview's own routes under a measuring build (`DockBase`).
 */
export function openSectionSheet(name: SheetSection, base = "", query = "") {
  afterSheets(() => router.push(sectionSheetHref(name, base, query) as never));
}

/** A route's params as a query (`a=1&b=2`), what has none left out, and expo-router's own (`__…`). */
const queryOf = (params: Record<string, string | string[] | undefined>) =>
  Object.entries(params)
    .flatMap(([key, value]) =>
      value === undefined || key.startsWith("__")
        ? []
        : (Array.isArray(value) ? value : [value]).map((v) => [key, v] as const),
    )
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join("&");

/**
 * A tab root in its docked form (`SectionRoot`): the router knows the toolbar stands in the tab bar's place while one
 * is (`holdDocked`). The sections' tabs are hidden there and open as sheets: one of their roots coming into focus
 * anyway (a link opened before the app knew, a notification, a navigation that went around the app's router) lands on
 * Chats and opens its sheet over it, with the root's params (a file to outline). No timer: the two navigations
 * queue in order, and the sheet waits for one still leaving.
 */
export function useDockedRoot(section: DockPlace, base: string) {
  useEffect(holdDocked, []);
  const params = useLocalSearchParams<Record<string, string | string[] | undefined>>();
  const query = queryOf(params);
  useFocusEffect(
    useCallback(() => {
      if (!isMenuSection(section)) return;
      router.navigate((base || "/(main)") as never);
      openSectionSheet(section, base, query);
    }, [section, base, query]),
  );
}

/**
 * The first frame of a section's first screen (`SECTION_ROUTE`): its tab root's bar (`TabStack`: the large title, the
 * title the screen sets too, the same background), Apps' and the app store's on the grouped gray their screens draw
 * on. Under them, the pushed screens' back and slide (`usePushedOptions`): a section pushed inside another section's
 * sheet (View in Drive from a file in the Agents sheet, a link to Inbox while a sheet is up) goes back as every pushed
 * screen does, the chevron alone (VoiceOver still reads "Back"), where it showed the title of the screen under it, and
 * comes in with a fade under Reduce Motion. On the sheet's first screen they do nothing: it has the sheet's close, and
 * the sheet slides.
 */
export function useSectionOptions(): (params: object | undefined) => NativeStackNavigationOptions {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const side = useSideInsets();
  const largeTitle = useLargeTitleOptions();
  const { headerBackButtonDisplayMode, headerBackTitle, animation } = usePushedOptions();
  return useCallback(
    (params) => {
      const name = (params as { name?: unknown } | undefined)?.name;
      const section = isSheetSection(name) ? name : null;
      return {
        headerBackButtonDisplayMode,
        headerBackTitle,
        animation,
        ...largeTitle,
        title: section ? t(SECTION_TITLE[section]) : "",
        contentStyle: { backgroundColor: isGroupedSection(section) ? colors.grouped : colors.bg, ...side },
      };
    },
    [t, colors, side, largeTitle, headerBackButtonDisplayMode, headerBackTitle, animation],
  );
}

/**
 * The first screen of a sheet that holds a stack (a section's): the sheet's close leads its bar (`SheetClose`: the
 * system's xmark, on the leading side, said "Close"), and a flick down closes it too. The same screen pushed inside a
 * sheet (a section opened from another one) has the system's back instead.
 */
export function SheetRoot({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const navigation = useNavigation();
  const route = useRoute();
  const first = navigation.getState()?.routes[0]?.key === route.key;
  const close = useMemo<HeaderAction | null>(
    () => (first ? { icon: "x", sf: "xmark", label: t("mobile.common.close"), onPress: () => goBack() } : null),
    [first, t],
  );
  return <SheetClose.Provider value={close}>{children}</SheetClose.Provider>;
}

type StackProps = ComponentProps<typeof Stack>;
type ScreenOptions = (props: { route: { name: string; params?: object } }) => NativeStackNavigationOptions;

/** A screen's own background, as its options give it (a plain style in every set of options of the app). */
const backgroundOf = ({ contentStyle }: NativeStackNavigationOptions): ColorValue | undefined =>
  contentStyle && typeof contentStyle === "object" && !Array.isArray(contentStyle)
    ? (contentStyle as { backgroundColor?: ColorValue }).backgroundColor
    : undefined;

/**
 * The stack inside a section sheet (TrueSheet's sheet, `app/(app)/_layout.tsx`): the system's own, its bar, back and
 * edge swipe. The router knows a sheet is up from its first frame until it is gone, and how to close it
 * (`holdSectionSheet`, in a layout effect: before any screen in it follows a link). The sheet's own color follows the
 * screen in front (`screenOptions`' background for it): the screens are the app's own, on their own backgrounds, never
 * the sheets' gray around them.
 *
 * A drag down from the top of the list in front closes the sheet, as in the system's sheets: UIKit's sheet takes that
 * drag from the scroll view it starts in, unless the scroll view has a refresh control, which iOS hands the pull first.
 * So no list here has one (`InSectionSheet`: the app's `RefreshControl` draws none). TrueSheet is pointed at no scroll
 * view (`scrollableRef`): it follows one per sheet, never a stack's screen in front, and on iOS it would add its own
 * keyboard inset to that one, hide iOS 26's scroll edge effects under the bar (its default) and report the list's
 * drags; the drag at the top is UIKit's either way.
 */
export function SectionSheetStack({
  screenOptions,
  screenListeners,
  children,
}: {
  screenOptions: ScreenOptions;
  screenListeners?: StackProps["screenListeners"];
  children?: ReactNode;
}) {
  // The sheet's own route, in the navigator of sheets this layout is a screen of.
  const sheet = useNavigation();
  const latest = useRef(sheet);
  latest.current = sheet;
  // The screens in it with something not saved (`useHoldScreen`): while there is one, a flick bounces back
  // (`dismissible`) and tells the sheet, which asks each before it goes.
  const [{ hold, leave }] = useState(() =>
    createHolds((some) => latest.current.setOptions({ dismissible: !some } as never)),
  );
  useEffect(
    () =>
      sheet.addListener("sheetDismissAttempt" as never, () =>
        leave(() => latest.current.dispatch({ type: "DISMISS" })),
      ),
    [sheet, leave],
  );
  // Held once, for as long as the sheet is mounted (let go, what waits for the sheets runs). A link that leaves it
  // closes it: back down to the navigator's base route, every sheet over it closing (TrueSheet).
  useLayoutEffect(
    () =>
      holdSectionSheet((go) =>
        leave(() =>
          go(() => {
            const base = latest.current.getState()?.routes[0]?.name;
            if (base) latest.current.dispatch({ type: "POP_TO", payload: { name: base } });
          }),
        ),
      ),
    [leave],
  );
  // Set again only when the color changes.
  const shown = useRef<ColorValue | undefined>(undefined);
  const follow = useCallback(
    (background: ColorValue | undefined) => {
      if (background === undefined || background === shown.current) return;
      shown.current = background;
      sheet.setOptions({ backgroundColor: background } as never);
    },
    [sheet],
  );
  const listeners = useCallback(
    (props: { navigation: unknown; route: { key: string; name: string; params?: object } }) => {
      const own = typeof screenListeners === "function" ? screenListeners(props as never) : (screenListeners ?? {});
      return {
        ...own,
        focus: (e: unknown) => {
          (own as { focus?: (e: unknown) => void }).focus?.(e);
          follow(backgroundOf(screenOptions({ route: props.route })));
        },
      };
    },
    [screenListeners, screenOptions, follow],
  );
  return (
    <HoldSheet.Provider value={hold}>
      <InSectionSheet.Provider value>
        <Stack screenOptions={screenOptions} screenListeners={listeners as never}>
          {children}
        </Stack>
        {/* Pictures and videos a screen here shows (an issue's attachments) open over it: the sheet presents over the
            app's own lightbox. A conversation's open under the sheet, where the conversation opens. */}
        <Lightbox />
      </InSectionSheet.Provider>
    </HoldSheet.Provider>
  );
}
