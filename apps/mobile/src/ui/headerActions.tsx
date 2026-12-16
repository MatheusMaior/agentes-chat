import { formatInt } from "@agenteschat/client/lib/format";
import type { NativeStackNavigationOptions } from "expo-router";
import { createContext, type ReactNode, useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Platform, StyleSheet, View } from "react-native";
import { ScrollToTopGuard } from "react-native-screens/experimental";
import { needsHeaderBlur } from "@/lib/nav";
import { Icon } from "./Icon";
import { IconButton } from "./IconButton";
import type { IconName } from "./icons.data";
import type { SFSymbolName } from "./icons.sf";
import { HeaderSlot, useHeaderSlot } from "./navigation";
import { PressScale } from "./PressScale";
import { Text } from "./Text";
import { useTheme } from "./theme";
import { CHROME_MAX_SCALE } from "./type-scale";

export type { SFSymbolName };

/** One choice in a bar button's menu (`HeaderAction.menu`). */
export interface HeaderMenuItem {
  label: string;
  /** Our line icon (Android's menu row). */
  icon: IconName;
  /** The matching SF Symbol (iOS). */
  sf: SFSymbolName;
  onPress: () => void;
  destructive?: boolean;
  /** The choice in effect: the system's checkmark beside it. */
  checked?: boolean;
  /** While what it does is under way (a switch being saved): shown, not pickable (iOS). */
  disabled?: boolean | undefined;
  /**
   * A second line under the label (iOS: the system's menu row's subtitle; Android: Body Small under the words): what the
   * choice holds now ("4 in line").
   */
  sub?: string | undefined;
  /**
   * The group it stands in: consecutive choices of one group form a section, with the system's line between sections
   * (iOS: inline submenus; Android: Material 3's divider). No choice in a group: one list, as before.
   */
  section?: string | undefined;
}

/**
 * A button in a native header: the system bar button on iOS (glass on iOS 26), our icon button on Android. With
 * `menu`, the button opens that menu from itself: the system's menu on iOS (above any screen, a modal one included),
 * Material 3's on Android (`BarMenu`). A pane's bar (ADR 0212) opens the same Material 3 menu from the button on
 * Android; on iOS it calls `onPress`, where the screen lists the same choices in the app's sheet.
 */
export interface HeaderAction {
  /** Our line icon (Android). */
  icon: IconName;
  /** The matching SF Symbol (iOS). */
  sf: SFSymbolName;
  label: string;
  onPress: () => void;
  /** While what it starts is under way. */
  disabled?: boolean;
  menu?: HeaderMenuItem[];
  /** Over the menu's choices on iOS ("Show chats"); Material 3's menu has no title. */
  menuTitle?: string;
  /**
   * A count on the button: the system's badge on iOS 26 (the theme's ink, or amber for what waits on the person: never
   * red, which is the tab bar's unread), Material 3's on Android (`BadgedBarButton`). In the person's language, past
   * `max` (99) as "99+"; nothing at zero. iOS before 26 has no badge on a bar item, so none is set there: whatever it
   * counts is said with the button too (its `accessibilityLabel`, its menu's rows).
   */
  badge?: { count: number; tone?: "amber" | undefined; max?: number | undefined } | undefined;
  /**
   * UIKit's `identifier` (iOS 26): it matches the item across a push's or a pop's transition. It doesn't keep the item
   * when the bar is set again: react-native-screens then makes new items.
   */
  id?: string | undefined;
  /** What a screen reader says, when it is more than the label (the counts on it); the label otherwise. */
  accessibilityLabel?: string | undefined;
  /**
   * The label as the button's words instead of its icon: a choice that names where the screen stands ("Cloud" over the
   * sign-in, its menu the other places). iOS: the system's bar button with a title; Android: Material 3's text
   * button in the bar, its menu's chevron after the words.
   */
  text?: boolean | undefined;
}

const IOS = Platform.OS === "ios";
/**
 * Where a bar button can carry a count (`HeaderAction.badge`): the system's bar on iOS 26 and later
 * (`UIBarButtonItemBadge`), and Android, which draws Material 3's. Before iOS 26 the system's bar items have no badge:
 * none is described there. What it counts is still said in the button's `accessibilityLabel` and its menu's rows,
 * so the bar is set again when that changes, as on iOS 26.
 */
const BADGES = !IOS || !needsHeaderBlur(Platform.OS, Platform.Version);

/**
 * Jetpack Compose's Material 3 views through Expo UI, for what Android draws of its own over the screen from a bar
 * button (its menu). Loaded only there.
 */
const compose =
  Platform.OS === "android" ? (require("@expo/ui/jetpack-compose") as typeof import("@expo/ui/jetpack-compose")) : null;
const composeModifiers =
  Platform.OS === "android"
    ? (require("@expo/ui/jetpack-compose/modifiers") as typeof import("@expo/ui/jetpack-compose/modifiers"))
    : null;
/** The menu's anchor is the button's whole box (Compose places the menu from its anchor's edges). */
const ANCHOR = composeModifiers ? [composeModifiers.fillMaxSize()] : [];

/** A count on a button as the bar is set with it: its words and, amber, its fill (`HeaderAction.badge`). */
interface DescribedBadge {
  count: number;
  max: number;
  tone?: "amber" | undefined;
  text: string;
  fill?: string | undefined;
}

type Described = Omit<HeaderAction, "onPress" | "menu" | "badge"> & {
  menu?: Omit<HeaderMenuItem, "onPress">[];
  badge?: DescribedBadge | undefined;
};

/**
 * A system bar button's image (iOS): the system's own symbol, as every icon of the app on iOS (`Icon`), so a bar of
 * system buttons, a bar of our own views and a menu's rows show the same drawings.
 */
const barIcon = ({ sf }: { sf: SFSymbolName }) => ({ type: "sfSymbol" as const, name: sf });

/** The most a badge counts before it says "99+". */
const BADGE_MAX = 99;
/**
 * A badge's words on iOS: 12-point semibold. The navigator always sends the badge a font (the system's, regular),
 * which the bar then sets at 14 points.
 */
const BADGE_FONT = { fontSize: 12, fontWeight: "600" } as const;

/** A count as a badge says it: in the person's language, "99+" past `max`. */
const countText = (locale: string, count: number, max: number) =>
  count > max ? `${formatInt(locale, max)}+` : formatInt(locale, count);

/**
 * What iOS 26 adds to a bar item: its `identifier` (the same item across a push's or a pop's transition) and its badge,
 * filled with the navigator's own `notification` color (the theme's ink) unless it has a fill of its own (amber); the
 * navigator picks the words' black or white by the fill's lightness.
 */
const itemExtras = (a: Pick<Described, "id" | "badge">) => ({
  ...(a.id ? { identifier: a.id } : {}),
  ...(a.badge
    ? {
        badge: {
          value: a.badge.text,
          style: { ...BADGE_FONT, ...(a.badge.fill ? { backgroundColor: a.badge.fill } : {}) },
        },
      }
    : {}),
});

/**
 * A menu's choices in their sections (`HeaderMenuItem.section`): each run of one section an inline submenu, which the
 * system's menu draws as a group with its line between groups. Each may have its checkmark on or off on its own
 * (`multiselectable`): a section holds independent choices, not one pick among them. No section named: as they are.
 */
function sectioned<T>(menu: readonly Pick<HeaderMenuItem, "section">[], rows: T[]) {
  if (!menu.some((m) => m.section !== undefined)) return rows;
  const groups: { section: string | undefined; rows: T[] }[] = [];
  rows.forEach((row, j) => {
    const section = menu[j]?.section;
    const last = groups[groups.length - 1];
    if (last && last.section === section) last.rows.push(row);
    else groups.push({ section, rows: [row] });
  });
  return groups.map((g) => ({
    type: "submenu" as const,
    label: "",
    inline: true,
    multiselectable: true,
    items: g.rows,
  }));
}

/**
 * The close of the sheet a screen is the first screen of (a section sheet on the iPhone, `features/dock`): on iOS the
 * system's own bar button with its xmark, first on the bar's leading side, where a screen pushed inside the sheet has
 * the system's back. The screen's own leading view (the tab roots' workspace mark) gives way to it. Given by the sheet
 * around its first screen; none anywhere else.
 */
export const SheetClose = createContext<HeaderAction | null>(null);

/**
 * Header options for a screen's actions. On iOS the right actions are native `UIBarButtonItem`s
 * (`unstable_headerRightItems`): UIKit places, sizes and groups them in the bar, where a React view in
 * `headerRight` could be laid out in the wrong place on iOS 26. `lead` is a view of our own that has no system form (a
 * count beside a mark: an agent's tasks, a computer's line), first in the same group: a custom item that shares the
 * buttons' glass, so the bar is one capsule whether it shows or not. `left` is a custom element (the avatar on
 * Início), shown without the shared glass behind it; on a sheet's first screen its close stands there instead
 * (`SheetClose`), the system's buttons on the left. On Android both are React views in the bar, the right ones
 * (`lead` first) Material 3's top app bar actions: icon buttons side by side with no container around them
 * (`HeaderCapsule`), a `menu` opening Material 3's menu from its button (`BarMenu`).
 * The options only change when what the actions show changes (their icons, labels, counts, menus' words); presses
 * always reach the latest handlers. Each change sets the bar again, and react-native-screens 4.30 then drops its items
 * and makes new ones, which may close a menu open from one: a bar's words should change when someone acts, not with
 * each step of an agent's work. A pick in a menu is resolved by its place: react-native-screens names each row by its
 * path and calls the row at that path in the items it holds when the finger lifts (`pick`), so a menu keeps its rows in
 * their places while it may be open (`workRows`).
 */
export function useHeaderActionOptions({
  right,
  lead,
  left,
  leftActions,
}: {
  right?: HeaderAction[] | undefined;
  /** Our own view first among the right actions, in their group (see above). */
  lead?: ReactNode;
  left?: ReactNode;
  /**
   * Buttons on the left: on iOS native ones (unlike a custom `left` view, they keep the large title collapsing), on
   * Android the bar's own.
   */
  leftActions?: HeaderAction[] | undefined;
}): NativeStackNavigationOptions {
  const { i18n } = useTranslation();
  const { colors } = useTheme();
  // A sheet's close leads its first screen's bar (iOS: the sheets that hold a stack are the iPhone's).
  const sheetClose = useContext(SheetClose);
  const close = IOS ? sheetClose : null;
  const leading = close ? [close, ...(leftActions ?? [])] : leftActions;
  const latest = useRef(right);
  const latestLeft = useRef(leading);
  useLayoutEffect(() => {
    latest.current = right;
    latestLeft.current = leading;
  });
  const leftSlot = useHeaderSlot(close ? null : (left ?? null));
  const hasLeft = left != null && !close;
  const leadSlot = useHeaderSlot(lead ?? null);
  const hasLead = lead != null;
  const describe = (list: HeaderAction[] | undefined): Described[] =>
    (list ?? []).map(({ icon, sf, label, disabled, menu, menuTitle, badge, id, accessibilityLabel, text }) => ({
      icon,
      sf,
      label,
      text,
      disabled,
      menuTitle,
      id,
      accessibilityLabel,
      // Its words and its fill: the bar is set again when what the badge says changes, and only then (never where
      // the bar can't draw one: `BADGES`).
      badge:
        BADGES && badge && badge.count > 0
          ? {
              count: badge.count,
              max: badge.max ?? BADGE_MAX,
              tone: badge.tone,
              text: countText(i18n.language, badge.count, badge.max ?? BADGE_MAX),
              fill: badge.tone === "amber" ? colors.amberInk : undefined,
            }
          : undefined,
      menu: menu?.map(({ label: l, icon: i, sf: s, destructive, checked, disabled: off, sub, section }) => ({
        label: l,
        icon: i,
        sf: s,
        destructive,
        checked,
        disabled: off,
        sub,
        section,
      })),
    }));
  const signature = JSON.stringify([describe(right), describe(leading)]);
  return useMemo<NativeStackNavigationOptions>(() => {
    const [actions, lefts] = JSON.parse(signature) as Described[][];
    const press = (i: number) => () => latest.current?.[i]?.onPress();
    // The row at that place in the latest menu: the same row as long as the menu keeps its rows in their places.
    const pick = (i: number, j: number) => () => latest.current?.[i]?.menu?.[j]?.onPress();
    const pressLeft = (i: number) => () => latestLeft.current?.[i]?.onPress();
    const options: NativeStackNavigationOptions = {};
    if (IOS) {
      // Shares the buttons' glass (no `hidesSharedBackground`): one capsule with them.
      const leadItem = {
        type: "custom" as const,
        element: (
          <BarPressable>
            <HeaderSlot slot={leadSlot} />
          </BarPressable>
        ),
      };
      options.unstable_headerRightItems =
        actions.length || hasLead
          ? () => [
              ...(hasLead ? [leadItem] : []),
              ...actions.map((a, i) =>
                a.menu
                  ? {
                      type: "menu" as const,
                      label: a.label,
                      accessibilityLabel: a.accessibilityLabel ?? a.label,
                      ...(a.text ? {} : { icon: barIcon(a) }),
                      ...itemExtras(a),
                      menu: {
                        ...(a.menuTitle ? { title: a.menuTitle } : {}),
                        items: sectioned(
                          a.menu,
                          a.menu.map((m, j) => ({
                            type: "action" as const,
                            // The menu's row reads its `title` (the item's type has no label of its own).
                            title: m.label,
                            label: m.label,
                            // Its second line: the navigator's `description`, the row's subtitle.
                            ...(m.sub ? { description: m.sub } : {}),
                            icon: { type: "sfSymbol" as const, name: m.sf },
                            destructive: m.destructive,
                            ...(m.checked !== undefined
                              ? { state: m.checked ? ("on" as const) : ("off" as const) }
                              : {}),
                            ...(m.disabled ? { disabled: true } : {}),
                            onPress: pick(i, j),
                          })),
                        ),
                      },
                    }
                  : {
                      type: "button" as const,
                      label: a.label,
                      accessibilityLabel: a.accessibilityLabel ?? a.label,
                      ...(a.text ? {} : { icon: barIcon(a) }),
                      ...itemExtras(a),
                      disabled: a.disabled,
                      onPress: press(i),
                    },
              ),
            ]
          : undefined;
      options.unstable_headerLeftItems = lefts.length
        ? () =>
            lefts.map((a, i) => ({
              type: "button" as const,
              label: a.label,
              accessibilityLabel: a.accessibilityLabel ?? a.label,
              ...(a.text ? {} : { icon: barIcon(a) }),
              ...itemExtras(a),
              onPress: pressLeft(i),
            }))
        : hasLeft
          ? () => [
              {
                type: "custom" as const,
                element: (
                  <BarPressable>
                    <HeaderSlot slot={leftSlot} />
                  </BarPressable>
                ),
                hidesSharedBackground: true,
              },
            ]
          : undefined;
    } else {
      options.headerRight =
        actions.length || hasLead
          ? () => (
              <HeaderCapsule>
                {hasLead ? <HeaderSlot slot={leadSlot} /> : null}
                {actions.map((a, i) => {
                  const button = a.menu ? (
                    <BarMenu key={`${a.icon}:${a.label}`} action={a} onPick={(j) => pick(i, j)()} />
                  ) : a.text ? (
                    <BarTextButton
                      key={`${a.icon}:${a.label}`}
                      label={a.label}
                      accessibilityLabel={a.accessibilityLabel ?? a.label}
                      disabled={a.disabled ?? false}
                      onPress={press(i)}
                    />
                  ) : (
                    <IconButton
                      key={`${a.icon}:${a.label}`}
                      icon={a.icon}
                      label={a.accessibilityLabel ?? a.label}
                      disabled={a.disabled ?? false}
                      onPress={press(i)}
                    />
                  );
                  // A count on it: Material 3's badge on its icon, amber for what waits on the person.
                  return a.badge ? (
                    <BadgedBarButton
                      key={`${a.icon}:${a.label}`}
                      count={a.badge.count}
                      max={a.badge.max}
                      tone={a.badge.tone}
                    >
                      {button}
                    </BadgedBarButton>
                  ) : (
                    button
                  );
                })}
              </HeaderCapsule>
            )
          : undefined;
      // Native buttons on the left: their words (`text`) or their icons, in the bar's leading place. That is Material 3's
      // navigation icon's, where the system's back stands (its 48 target 4 from the edge, in the ink): the bar holds a
      // view 16 in, so they are pulled 12 back to it, and a text button's words then start on the title's 16. That view
      // takes touches past its box too (patches/react-native-screens: it no longer clips its children), so the whole 48
      // answers the finger.
      options.headerLeft = lefts.length
        ? () => (
            <View style={styles.navigation}>
              <HeaderCapsule>
                {lefts.map((a, i) =>
                  a.text ? (
                    <BarTextButton
                      key={`${a.icon}:${a.label}`}
                      label={a.label}
                      accessibilityLabel={a.accessibilityLabel ?? a.label}
                      disabled={a.disabled ?? false}
                      onPress={pressLeft(i)}
                    />
                  ) : (
                    <IconButton
                      key={`${a.icon}:${a.label}`}
                      icon={a.icon}
                      mark={<Icon name={a.icon} size={24} color={colors.ink} />}
                      label={a.accessibilityLabel ?? a.label}
                      disabled={a.disabled ?? false}
                      onPress={pressLeft(i)}
                    />
                  ),
                )}
              </HeaderCapsule>
            </View>
          )
        : hasLeft
          ? () => <HeaderSlot slot={leftSlot} />
          : undefined;
    }
    return options;
  }, [signature, hasLeft, leftSlot, hasLead, leadSlot, colors.ink]);
}

/** A menu row's icon: Material 3's list item leading icon (ListTokens.ItemLeadingIconSize). */
const MENU_ICON = 24;

/**
 * A bar button with a menu on Android: Material 3's menu from the button itself (Jetpack Compose's `DropdownMenu`
 * through Expo UI), as the system's opens from it on iOS. It drops under the button and stays on the screen (at the
 * bar's end, its end on the button's), in the bars' tone (SurfaceContainer), with the rest Compose's own (MenuDefaults:
 * 4-point corners, its shadow, rows 112 to 280 wide); each row a 24-point icon and the choice in Label Large. The choice
 * in effect is a selectable row (the check in place of its icon, a tonal fill, read as selected), a destructive one is
 * in the danger color. A pick closes the menu, then does its thing; a tap outside it or back only closes it. The menu's
 * Compose view lies under the button, the button's size, and takes no touch: the button presses as every other one.
 */
export function BarMenu({ action, onPick }: { action: Described; onPick: (index: number) => void }) {
  const { colors, scheme } = useTheme();
  const [open, setOpen] = useState(false);
  if (!compose) return null;
  const { Column, DropdownMenu, DropdownMenuItem, Host, HorizontalDivider, RNHostView, SelectableDropdownMenuItem } =
    compose;
  const { Text: Label } = compose;
  const menu = action.menu ?? [];
  const choose = (j: number) => () => {
    setOpen(false);
    onPick(j);
  };
  // A row's words, in the row's Label Large (Compose's text takes no style from the row: it is set here), in ink or,
  // destructive, the danger color; its second line (`sub`) under them in Body Small, in the menu's icon color.
  const label = (m: Omit<HeaderMenuItem, "onPress">) => (
    <Label color={m.destructive ? colors.danger : colors.ink} style={{ typography: "labelLarge" }}>
      {m.label}
    </Label>
  );
  const words = (m: Omit<HeaderMenuItem, "onPress">) =>
    m.sub ? (
      <Column>
        {label(m)}
        <Label color={colors.muted} style={{ typography: "bodySmall" }}>
          {m.sub}
        </Label>
      </Column>
    ) : (
      label(m)
    );
  // A new group (`section`) starts under Material 3's divider, 8 above and below it.
  const startsGroup = (j: number) => j > 0 && menu[j]?.section !== menu[j - 1]?.section;
  // Our icon in the row: React Native's drawing hosted in the Compose row (it is the app's own on Android), in the
  // menu's icon color or, destructive, the danger color.
  const glyph = (name: IconName, color: string) => (
    <RNHostView matchContents>
      <Icon name={name} size={MENU_ICON} color={color} />
    </RNHostView>
  );
  const tint = (m: Omit<HeaderMenuItem, "onPress">) => (m.destructive ? colors.danger : colors.muted);
  return (
    <View>
      <View style={StyleSheet.absoluteFill} pointerEvents="none">
        <Host colorScheme={scheme} style={StyleSheet.absoluteFill}>
          <DropdownMenu
            expanded={open}
            onDismissRequest={() => setOpen(false)}
            color={colors.chrome}
            modifiers={ANCHOR}
          >
            <DropdownMenu.Items>
              {menu.flatMap((m, j) => [
                ...(startsGroup(j) && composeModifiers
                  ? [
                      <HorizontalDivider
                        key={`divider:${m.label}`}
                        color={colors.separator}
                        modifiers={[composeModifiers.padding(0, 8, 0, 8)]}
                      />,
                    ]
                  : []),
                m.checked !== undefined ? (
                  <SelectableDropdownMenuItem
                    key={m.label}
                    selected={m.checked}
                    enabled={!m.disabled}
                    onClick={choose(j)}
                    colors={{ containerColor: colors.chrome, selectedContainerColor: colors.tonal }}
                  >
                    <SelectableDropdownMenuItem.LeadingIcon>
                      {glyph(m.icon, tint(m))}
                    </SelectableDropdownMenuItem.LeadingIcon>
                    <SelectableDropdownMenuItem.SelectedLeadingIcon>
                      {glyph("check", m.destructive ? colors.danger : colors.ink)}
                    </SelectableDropdownMenuItem.SelectedLeadingIcon>
                    <SelectableDropdownMenuItem.Text>{words(m)}</SelectableDropdownMenuItem.Text>
                  </SelectableDropdownMenuItem>
                ) : (
                  <DropdownMenuItem key={m.label} enabled={!m.disabled} onClick={choose(j)}>
                    <DropdownMenuItem.LeadingIcon>{glyph(m.icon, tint(m))}</DropdownMenuItem.LeadingIcon>
                    <DropdownMenuItem.Text>{words(m)}</DropdownMenuItem.Text>
                  </DropdownMenuItem>
                ),
              ])}
            </DropdownMenu.Items>
          </DropdownMenu>
        </Host>
      </View>
      {action.text ? (
        <BarTextButton
          label={action.label}
          accessibilityLabel={action.accessibilityLabel ?? action.label}
          disabled={action.disabled ?? false}
          menu
          onPress={() => setOpen(true)}
        />
      ) : (
        <IconButton
          icon={action.icon}
          label={action.label}
          disabled={action.disabled ?? false}
          onPress={() => setOpen(true)}
        />
      )}
    </View>
  );
}

/**
 * A bar's text button on Android (`HeaderAction.text`): Material 3's text button (ButtonTokens: 40 tall in its 48
 * target, 12 on each side, Label Large in the primary's place, the page's ink here) with, for a menu, its chevron after
 * the words; the press a ripple across the pill.
 */
function BarTextButton({
  label,
  accessibilityLabel,
  disabled,
  menu = false,
  onPress,
}: {
  label: string;
  accessibilityLabel: string;
  disabled: boolean;
  menu?: boolean;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  return (
    <PressScale
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={menu ? { expanded: false } : undefined}
      ripple={{ borderless: false, radius: TEXT_BUTTON_H / 2 }}
      style={styles.textTarget}
      contentStyle={[styles.textButton, disabled ? styles.off : null]}
    >
      <Text variant="label" maxFontSizeMultiplier={CHROME_MAX_SCALE} numberOfLines={1} style={{ color: colors.ink }}>
        {label}
      </Text>
      {menu ? <Icon name="chev" size={18} color={colors.muted} /> : null}
    </PressScale>
  );
}

/** Material 3's text button: 40 tall (ButtonTokens.ContainerHeight) in the 48 target. */
const TEXT_BUTTON_H = 40;

/**
 * Our own pressable views in a native bar (its buttons, the conversation's pill, Início's avatar). On iPadOS 26 and
 * iPhone iOS 27 a tap on the bar also scrolls the screen's list to its top, a tap on one of them included: the
 * conversation jumped up when its computer or "…" was pressed. The guard keeps the tap theirs (react-native-screens'
 * workaround until React Native fixes it: react-native#56061); nothing on Android.
 */
export function BarPressable({ children }: { children: ReactNode }) {
  return <ScrollToTopGuard>{children}</ScrollToTopGuard>;
}

/**
 * The right side of a bar of our own views. Nothing of its own on either system: iOS draws the glass capsule around a
 * bar's buttons itself, and Material 3's top app bar has no container around its actions (AppBarTokens), so on
 * Android they stand side by side, 48 apart with no space between (IconButtonSpace), on the bar's own surface.
 */
export function HeaderCapsule({ children }: { children: ReactNode }) {
  if (IOS) return <>{children}</>;
  return <View style={styles.row}>{children}</View>;
}

/**
 * A count on a bar button's icon (Android: a conversation's counted buttons, its agent's tasks and the computer's
 * line), around the button. Material 3's large badge (BadgeTokens): 16 tall and at least as wide, round, the count in
 * Label Small (11/16, medium, +0.5) on the error color, in the page's color (white on the light theme's red, near black
 * on the dark theme's). Where BadgedBox puts it on the 24-point icon centred in the button: its start on the icon's
 * middle, its top 2 over the icon (14 over the button's middle). It takes no touch: the button under it does. `amber`:
 * it counts what waits on the person, in the app's one color for that (its darker ink, which keeps the page's color
 * readable on it).
 */
export function BadgedBarButton({
  count,
  max,
  tone,
  children,
}: {
  count: number;
  max?: number | undefined;
  tone?: "amber" | undefined;
  children: ReactNode;
}) {
  const { colors } = useTheme();
  const { i18n } = useTranslation();
  // In the person's language ("1.284" in Portuguese) and "99+" past `max`, as `Count` says a number.
  const text = max !== undefined && count > max ? `${formatInt(i18n.language, max)}+` : formatInt(i18n.language, count);
  const words = (
    <Text variant="caption" maxFontSizeMultiplier={CHROME_MAX_SCALE} style={[styles.badgeText, { color: colors.bg }]}>
      {text}
    </Text>
  );
  return (
    <View>
      {children}
      {tone === "amber" ? (
        <View pointerEvents="none" style={[styles.badge, { backgroundColor: colors.amberInk }]}>
          {words}
        </View>
      ) : (
        <View pointerEvents="none" style={[styles.badge, { backgroundColor: colors.danger }]}>
          {words}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center" },
  // The toolbar holds a view 16 in; Material 3's navigation icon stands 4 in.
  navigation: { marginStart: -12 },
  // Its 48 target around the 40 pill (`TEXT_BUTTON_H`), as an icon button's: 4 above and below.
  textTarget: { paddingVertical: 4 },
  textButton: {
    height: TEXT_BUTTON_H,
    borderRadius: TEXT_BUTTON_H / 2,
    paddingHorizontal: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  off: { opacity: 0.38 },
  badge: {
    position: "absolute",
    left: "50%",
    top: "50%",
    marginTop: -14,
    minWidth: 16,
    minHeight: 16,
    paddingHorizontal: 4,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
  },
  badgeText: { fontSize: 11, lineHeight: 16, fontWeight: "500", letterSpacing: 0.5, textAlign: "center" },
});
