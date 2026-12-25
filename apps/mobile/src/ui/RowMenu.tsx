import { Platform, StyleSheet, View } from "react-native";
import { BAR_BUTTON, barGlassTint, barSymbolOf } from "./bar-button";
import { liquidHere } from "./Glass";
import { BarMenu } from "./headerActions";
import type { IconName } from "./Icon";
import { type SFSymbolName, sfSymbolOf } from "./icons.sf";
import { withAlpha } from "./palette";
import { FLOAT, TOUCH } from "./rhythm";
import { useTheme } from "./theme";
import { useFieldGlass } from "./useFieldSurface";

/**
 * SwiftUI through Expo UI, for the system's own menu (iOS only: Android opens Material 3's, the bar's `BarMenu`).
 */
const swift = Platform.OS === "ios" ? (require("@expo/ui/swift-ui") as typeof import("@expo/ui/swift-ui")) : null;
const mods =
  Platform.OS === "ios"
    ? (require("@expo/ui/swift-ui/modifiers") as typeof import("@expo/ui/swift-ui/modifiers"))
    : null;

/** One action in a row's menu. */
export interface RowMenuItem {
  label: string;
  /** Our line icon; on iOS its SF Symbol (`sfSymbolOf`), as every icon of the app there. */
  icon: IconName;
  /** iOS: the system's own symbol for what our set has no drawing of. */
  sf?: SFSymbolName;
  onPress: () => void;
  /** Red, and the system's destructive role on iOS ("Remove from workspace"). */
  destructive?: boolean;
  /** Shown, not pickable, while what it does is under way. */
  disabled?: boolean;
  /** A second line under the label: what the choice holds now ("Ana and #design" under Share). */
  sub?: string | undefined;
  /** One of several ways to see it, and whether it is the one in effect: the system's check beside it. */
  checked?: boolean;
  /**
   * The group it stands in: consecutive actions of one group form a section, with the system's line between sections
   * (what talks to someone above what removes them).
   */
  section?: string;
}

export interface RowMenuProps {
  /** What the button says to a screen reader ("Mais ações para Ana"). */
  label: string;
  /** Over the actions, small and faint, where the system's menu has a title (iOS): whom or what they act on. */
  title?: string;
  items: readonly RowMenuItem[];
  /**
   * As the finger lands on the "…", before the menu shows: to read what an action will need (what goes with a person
   * Remove takes out), so choosing it asks at once.
   */
  onOpen?: () => void;
  /**
   * Where it stands: at a row's end (`row`, the quiet circle), over a picture (`media`: the bar buttons' 44 circle of
   * glass on iOS 26, a blurred one before it, as the viewer's other buttons; Material 3's icon button on Android), or
   * beside the words over a list (`float`: a circle of glass as tall as their capsule, `GlassTabs`; with no glass, the
   * quiet circle of a row's end).
   */
  look?: "row" | "media" | "float";
  /** What the button shows (default: the "…"). */
  icon?: IconName;
}

/**
 * The circle the "…" stands in: 32 across, in the 44 target a row's buttons have (`TOUCH`), so it overhangs the
 * circle by 6 on each side.
 */
const CIRCLE = 32;
/** The "…" symbol: 15 points, semibold, so its three dots read at the circle's size as a bar's "…" does at 44. */
const SYMBOL = { size: 15, weight: "semibold" } as const;
/**
 * The circle is the ink this faint, as the system's bordered buttons fill theirs (tertiarySystemFill), in both themes
 * and on every iOS. Not glass: on iOS 26 the glass drew a 44-point bubble with a rim at the end of every row, far
 * louder than the quiet circle the row was drawn with.
 */
const FILL_ALPHA = 0.08;

/** A bar's glass on this system (`barGlassTint`), for the ⋯ over a picture. */
const GLASS_TINT = barGlassTint(Platform.OS, Platform.Version);
/** Over a picture before iOS 26: the blurred circle a plated icon button draws there (`IconButton` `plate`). */
const MEDIA_CIRCLE = 40;
/** Beside a capsule of words: their weight (15 points, medium), a step up as a glyph. */
const FLOAT_SYMBOL = { size: 17, weight: "medium" } as const;

/** Consecutive items of one section together, in their order. */
function groupsOf(items: readonly RowMenuItem[]) {
  const groups: RowMenuItem[][] = [];
  items.forEach((item, i) => {
    const last = groups[groups.length - 1];
    if (last && i > 0 && items[i - 1]?.section === item.section) last.push(item);
    else groups.push([item]);
  });
  return groups;
}

/**
 * A row's "…", wherever a row has actions on what it shows (a person, an account, a computer): a button that
 * looks like one, a quiet filled circle with the "…" in the middle. A tap opens the system's own menu from it (SwiftUI's `Menu`, the menu a
 * bar's "…" opens), each action with its symbol, the destructive ones red, a line between groups. On Android,
 * Material 3's menu from an icon button, as a bar's "…" opens (`BarMenu`).
 */
export function RowMenu({ label, title, items, look = "row", icon = "more" }: Omit<RowMenuProps, "onOpen">) {
  const { colors, scheme } = useTheme();
  const glass = useFieldGlass();
  if (items.length === 0) return null;
  const media = look === "media";
  const float = look === "float" && glass;
  const symbolName = (sfSymbolOf(icon) ?? "ellipsis") as SFSymbolName;
  const place = float ? styles.float : media ? undefined : swift ? styles.ios : styles.android;
  if (!swift || !mods) {
    return (
      <View style={place}>
        <BarMenu
          action={{
            icon,
            sf: symbolName,
            label,
            menu: items.map((it) => ({
              label: it.label,
              icon: it.icon,
              sf: (sfSymbolOf(it.icon) ?? "circle") as SFSymbolName,
              ...(it.destructive ? { destructive: true } : {}),
              ...(it.disabled ? { disabled: true } : {}),
              ...(it.sub ? { sub: it.sub } : {}),
              ...(it.checked !== undefined ? { checked: it.checked } : {}),
              ...(it.section ? { section: it.section } : {}),
            })),
          }}
          onPick={(j) => items[j]?.onPress()}
        />
      </View>
    );
  }
  const { accessibilityLabel, buttonStyle, contentShape, font, foregroundStyle, frame } = mods;
  const { menuIndicator, menuStyle, shapes, background, glassEffect, imageScale } = mods;
  const groups = groupsOf(items);
  const action = (it: RowMenuItem) => {
    const sf = it.sf ?? sfSymbolOf(it.icon);
    const role = it.destructive ? { role: "destructive" as const } : {};
    const off = it.disabled ? [mods.disabled(true)] : [];
    // One of several ways: SwiftUI's toggle, which its menu draws as the system's row with a check.
    if (it.checked !== undefined)
      return (
        <swift.Toggle
          key={it.label}
          label={it.label}
          {...(sf ? { systemImage: sf as never } : {})}
          isOn={it.checked}
          onIsOnChange={() => it.onPress()}
          modifiers={off}
        />
      );
    // A second line: the system's menu row draws a label's second text as its subtitle.
    if (it.sub)
      return (
        <swift.Button key={it.label} onPress={it.onPress} {...role} modifiers={off}>
          <swift.Label {...(sf ? { systemImage: sf as never } : {})}>
            <swift.VStack alignment="leading">
              <swift.Text>{it.label}</swift.Text>
              <swift.Text>{it.sub}</swift.Text>
            </swift.VStack>
          </swift.Label>
        </swift.Button>
      );
    return (
      <swift.Button
        key={it.label}
        label={it.label}
        {...(sf ? { systemImage: sf as never } : {})}
        {...role}
        modifiers={off}
        onPress={it.onPress}
      />
    );
  };
  // Over a picture: the bar buttons' symbol in their glass circle (iOS 26), else in the blurred one of a plate.
  const symbol = barSymbolOf("more", liquidHere);
  const face = media
    ? [
        font({ size: symbol.size, weight: symbol.weight }),
        imageScale(symbol.scale),
        foregroundStyle(colors.ink),
        ...(liquidHere
          ? [
              frame({ width: BAR_BUTTON.size, height: BAR_BUTTON.size }),
              contentShape(shapes.circle()),
              glassEffect({
                glass: { variant: "regular", interactive: true, ...(GLASS_TINT ? { tint: GLASS_TINT } : {}) },
                shape: "circle",
              }),
            ]
          : [
              frame({ width: MEDIA_CIRCLE, height: MEDIA_CIRCLE }),
              background({ type: "material", material: "ultraThin" }, shapes.circle()),
              frame({ width: TOUCH, height: TOUCH }),
              contentShape(shapes.circle()),
            ]),
      ]
    : float
      ? [
          font({ size: FLOAT_SYMBOL.size, weight: FLOAT_SYMBOL.weight }),
          foregroundStyle(colors.ink),
          frame({ width: FLOAT, height: FLOAT }),
          glassEffect({ glass: { variant: "regular", interactive: true }, shape: "circle" }),
          frame({ width: TOUCH, height: TOUCH }),
          contentShape(shapes.circle()),
        ]
      : [
          font({ size: SYMBOL.size, weight: SYMBOL.weight }),
          foregroundStyle(colors.ink),
          frame({ width: CIRCLE, height: CIRCLE }),
          background(withAlpha(colors.ink, FILL_ALPHA), shapes.circle()),
          // The whole 44 answers the finger, the circle in its middle.
          frame({ width: TOUCH, height: TOUCH }),
          contentShape(shapes.circle()),
        ];
  return (
    <View style={place}>
      <swift.Host style={styles.box} alignment="center" colorScheme={scheme}>
        <swift.Menu
          label={<swift.Image systemName={symbolName as never} modifiers={face} />}
          modifiers={[menuStyle("button"), buttonStyle("plain"), menuIndicator("hidden"), accessibilityLabel(label)]}
        >
          {groups.map((group, i) =>
            // The first group carries the menu's title, as the system's menus head their choices.
            i === 0 && title ? (
              <swift.Section key={group[0]?.label} title={title}>
                {group.map(action)}
              </swift.Section>
            ) : (
              <swift.Section key={group[0]?.label}>{group.map(action)}</swift.Section>
            ),
          )}
        </swift.Menu>
      </swift.Host>
    </View>
  );
}

/**
 * The room the "…" takes at a row's end on iOS: its 44 target, overhanging the 32 circle by 6, pulled back by as much
 * at the end, so the circle's edge stands where the row's other marks end (16 from the row's end). A row keeps this
 * room in its line and draws the menu over it from outside its own press (`GroupedRow`).
 */
export const ROW_MENU_ROOM = { width: TOUCH, height: TOUCH, marginRight: -(TOUCH - CIRCLE) / 2 } as const;

const styles = StyleSheet.create({
  box: { width: TOUCH, height: TOUCH },
  ios: { marginRight: ROW_MENU_ROOM.marginRight },
  // Material's icon button (its 48 target around a 24 glyph), pulled back by its 12 at the end, as a list's trailing
  // icon stands.
  android: { marginRight: -12 },
  // The circle's edges are where the row lays it out: its target reaches past them.
  float: { width: TOUCH, height: TOUCH, marginHorizontal: (FLOAT - TOUCH) / 2 },
});
