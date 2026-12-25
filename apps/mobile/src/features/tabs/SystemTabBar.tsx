import { NativeTabs, type NativeTabsProps } from "expo-router/native-tabs";
import { memo, type RefObject, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { type HostInstance, Platform, useWindowDimensions } from "react-native";
import { alongInAccessory } from "@/features/work-along/logic";
import { AccessoryLine } from "@/features/work-along/WorkAlong";
import { androidTabBadge, TAB_BADGE, tabBadge } from "@/lib/nav";
import type { SFSymbolName } from "@/ui/icons.sf";
import { os } from "@/ui/Text";
import { type TabGlyph, tabGlyphKey } from "@/ui/tabGlyphs";
import { tabGlyphFamily } from "@/ui/tabIcons";
import { useTheme } from "@/ui/theme";
import { androidTabLabels, keepsOwnInsets } from "./logic";

/**
 * The tabs, the same in a team's and a personal workspace. `sf`: the system's symbols on iOS, outline and filled when
 * selected (as the system's own apps); Agentes keeps our agent, which the system has no drawing of. Android draws our
 * glyphs (Google's symbols where it has one).
 */
export const TABS: {
  name: string;
  glyph: TabGlyph;
  label: string;
  sf?: { default: SFSymbolName; selected: SFSymbolName };
  role?: "search";
}[] = [
  {
    name: "(chats)",
    glyph: "chats",
    label: "mobile.tabs.chats",
    // The app's chat bubble, in the system's own drawing.
    sf: { default: "bubble.left", selected: "bubble.left.fill" },
  },
  // The workspace's files, named as the Drive is everywhere, in the folder the system's Files app draws. Threads gave
  // it this place: their list is pushed from You › Work (ADR 0035, addendum of 2026-11-29).
  { name: "drive", glyph: "drive", label: "mobile.drive.title", sf: { default: "folder", selected: "folder.fill" } },
  { name: "agents", glyph: "agents", label: "mobile.tabs.agents" },
  {
    name: "activity",
    glyph: "activity",
    label: "mobile.tabs.activity",
    sf: { default: "tray", selected: "tray.fill" },
  },
  // The search role: on iOS 26 the round button apart at the bar's end (like Music); a plain tab on Android. The
  // magnifier never fills, as the system's search tab.
  {
    name: "search",
    glyph: "search",
    label: "mobile.tabs.search",
    sf: { default: "magnifyingglass", selected: "magnifyingglass" },
    role: "search",
  },
];

/** Each tab's glyph, outline and filled when selected, made once: the bar is not handed new icons on every draw. */
const ICONS = Object.fromEntries(
  TABS.map((tab) => [
    tab.name,
    {
      default: <NativeTabs.Trigger.VectorIcon family={tabGlyphFamily} name={tabGlyphKey(tab.glyph, false)} />,
      selected: <NativeTabs.Trigger.VectorIcon family={tabGlyphFamily} name={tabGlyphKey(tab.glyph, true)} />,
    },
  ]),
);

/** Android draws Material's navigation bar (`look`). */
const ANDROID = Platform.OS === "android";

/** iOS 26 holds the work-along line in the bar's own accessory; elsewhere it is a strip on the tab roots. */
export const ACCESSORY = alongInAccessory(Platform.OS, Platform.Version);

export interface SystemTabBarProps {
  /** Unread conversations (Conversas' badge) and what waits on you (Caixa's). */
  chats: number;
  waiting: number;
  /** A work line goes along: iOS 26 holds it in the bar's accessory. */
  along: boolean;
  /** The bar hidden, its tabs still holding their screens: on a phone the bar at their foot is ours (`BottomBar`). */
  hidden?: boolean;
  /** Where the tabs' native view is kept, for whoever asks it for a tab itself (`showTab`). */
  host?: RefObject<HostInstance | null>;
}

/**
 * One of the tabs, by its route, asked of their native view itself: in view on the next frame, as from a finger on the
 * system's own bar, since every tab's screen is there already. Only what is in view: React says the same a moment later
 * (`useGoToPlace`), and from then on what it says is what the view follows.
 */
export function showTab(host: HostInstance | null, route: string) {
  host?.setNativeProps({ navStateRequest: { selectedScreenKey: route, baseProvenance: 0 } });
}

/**
 * The tabs in the system tab bar: UITabBarController on iOS (Liquid Glass on iOS 26), Material's navigation bar on
 * Android, each tab's glyph outline and filled when selected, badges for unread conversations and what waits on you.
 * It draws only the bar and its tabs; the tabs' layout reads what it shows (and a preview of a measuring build hands
 * it numbers of its own). Drawn again only for what it is handed: a new inset or a call changes nothing in it.
 */
export const SystemTabBar = memo(function SystemTabBar({
  chats,
  waiting,
  along,
  hidden = false,
  host,
}: SystemTabBarProps) {
  const { t } = useTranslation();
  const { colors, scheme } = useTheme();
  const { width, fontScale } = useWindowDimensions();
  const counts: Record<string, number> = { "(chats)": chats, activity: waiting };
  // The bar's colors, built once per theme (the system bar is configured again whenever these change). Android's is
  // Material's navigation bar: Android's bar tone a step off the page's (`chrome`), the chosen tab's pill a tone of the
  // ink you can see (on the page's own color it vanished), the others' icons and labels in muted, labels 12 medium
  // (Material's Label Medium: the system's medium face, as a weight of 500 there draws the regular one), badges in the
  // error color, the press the app's ripple. iOS keeps the system's bar on the page's color, and draws badge text in
  // white whatever we ask: a red dark enough for it, in both themes.
  const look = useMemo(
    () =>
      ANDROID
        ? {
            iconColor: { default: colors.muted, selected: colors.ink },
            labelStyle: androidTabLabels(colors, width / TABS.length, fontScale),
            surface: colors.chrome,
            indicator: colors.tonal,
            badge: androidTabBadge(scheme, colors),
            ripple: colors.ripple,
            content: { backgroundColor: colors.bg },
          }
        : {
            iconColor: { default: colors.faint, selected: colors.ink },
            labelStyle: { default: { color: colors.faint }, selected: { color: colors.ink } },
            surface: colors.bg,
            indicator: colors.sunken,
            badge: TAB_BADGE,
            ripple: colors.plate,
            content: { backgroundColor: colors.bg },
          },
    [colors, scheme, width, fontScale],
  );
  // What is handed here goes to the tabs' native view as it is, a ref too (which the library's types leave out).
  const view = useMemo(() => ({ ref: host }) as NativeTabsProps["unstable_nativeProps"] & object, [host]);
  return (
    <NativeTabs
      hidden={hidden}
      unstable_nativeProps={view}
      tintColor={colors.ink}
      iconColor={look.iconColor}
      labelStyle={look.labelStyle}
      backgroundColor={look.surface}
      badgeBackgroundColor={look.badge.background}
      badgeTextColor={look.badge.text}
      indicatorColor={look.indicator}
      rippleColor={look.ripple}
      labelVisibilityMode="labeled"
      // iOS 26: reading down a list, the bar folds to the current tab and comes back on the way up (the system's own).
      minimizeBehavior="onScrollDown"
    >
      {along && ACCESSORY ? (
        <NativeTabs.BottomAccessory>
          <AccessoryLine />
        </NativeTabs.BottomAccessory>
      ) : null}
      {TABS.map((tab) => {
        const label = t(tab.label);
        const count = counts[tab.name] ?? 0;
        const badge = tabBadge(count);
        return (
          <NativeTabs.Trigger
            key={tab.name}
            name={tab.name}
            {...(tab.role ? { role: tab.role } : {})}
            accessibilityLabel={badge ? t("mobile.tabs.withCount", { label, count }) : label}
            contentStyle={look.content}
            disableAutomaticContentInsets={keepsOwnInsets(os, tab.name)}
          >
            {/* `sf` wins on iOS; `src` is Android's (and Agentes' on iOS). */}
            <NativeTabs.Trigger.Icon
              renderingMode="template"
              src={ICONS[tab.name]}
              {...(tab.sf ? { sf: tab.sf } : {})}
            />
            <NativeTabs.Trigger.Label>{label}</NativeTabs.Trigger.Label>
            {badge ? <NativeTabs.Trigger.Badge>{badge}</NativeTabs.Trigger.Badge> : null}
          </NativeTabs.Trigger>
        );
      })}
    </NativeTabs>
  );
});
