/**
 * The system's bar button on iOS 26 and later: the glass circle a native bar draws around a button's symbol (a section
 * sheet's close, a pushed screen's back), as measured in the Simulator (iPhone 17, iOS 26.5 and 27.2): 44 points
 * across, 16 under a sheet's top edge and 16 from its side, its symbol drawn at 17 points at the large scale (an xmark
 * 17 points across, its strokes 2.07 wide: medium; the back's chevron 11 by 18.7, 2.55 wide: semibold). Pure data, so
 * the tests read it.
 */
export const BAR_BUTTON = {
  /** The glass circle's diameter, and the button's target. */
  size: 44,
  /** From a sheet's top edge and from its side to the circle. */
  edge: 16,
  /** A bar button's symbol (the close's xmark): its point size, its scale beside text of that size, its weight. */
  symbol: { size: 17, scale: "large", weight: "medium" },
  /** The back button's chevron, the system's back indicator: as heavy as a semibold symbol of the same size. */
  back: { size: 17, scale: "large", weight: "semibold" },
} as const;

/**
 * Before iOS 26 a sheet's bar has no glass: a navigation bar 56 tall from the sheet's top edge, its buttons on its
 * middle line, the first one's symbol starting at the bar's 16, the close's xmark at the regular weight. Measured in the
 * Simulator (iPhone 16, iOS 18.6) on a native bar's close in a sheet: 17 by 17, its strokes 1.62 wide (2.07 at the medium
 * weight), its middle 28 under the sheet's top edge and 27.2 from its side; the back's chevron as on iOS 26 (11 by
 * 18.7).
 */
export const BAR_BEFORE_26 = {
  /** The bar's height, from the sheet's top edge: its buttons and its title on its middle line. */
  row: 56,
  /** The close's xmark. */
  symbol: { size: 17, scale: "large", weight: "regular" },
} as const;

/** Whether this system draws its bars' buttons on glass (iOS 26 and later): `BAR_BUTTON`, else `BAR_BEFORE_26`. */
export const glassBars = (os: string, version: string | number | undefined): boolean =>
  os === "ios" && Number.parseInt(String(version), 10) >= 26;

/**
 * The configuration a bar draws `icon`'s symbol at: the back's chevron, or any other bar button's, on a bar of glass
 * (iOS 26) or before it.
 */
export const barSymbolOf = (icon: string, glass = true) =>
  icon === "back" ? BAR_BUTTON.back : glass ? BAR_BUTTON.symbol : BAR_BEFORE_26.symbol;

/**
 * On iOS 26 a bar's glass draws a little lighter than the regular glass SwiftUI gives a view, over the same backdrop
 * (measured on 26.5 over the dark sheet's #0f0f0e: the bar's circle 31 inside and its rim 58, a view's 22 and 48; over
 * white 255 and 253): a 4% white tint on the view's brings it to the bar's (31 and 59). 26.0 to 26.4 draw both glasses
 * as 26.5 does (the same pixels over the same sheets), but for 26.0's bar's rim, a little dimmer (45 where 26.5's is 53
 * over a sheet). On iOS 27 the two are the same (46 and 61 over that dark, 250 over white): no tint.
 */
export const BAR_GLASS_TINT_26 = "#ffffff0a";

/** The tint that makes a view's glass a bar's on this system (`Platform.OS`, `Platform.Version`), if any. */
export function barGlassTint(os: string, version: string | number): string | undefined {
  if (os !== "ios") return undefined;
  return Number.parseInt(String(version), 10) === 26 ? BAR_GLASS_TINT_26 : undefined;
}

/**
 * Where a bar draws its symbol in another color than SwiftUI gives a view's on the same glass, by system and look
 * (`"<major> <look>"`, or `"<major>.<minor> <look>"` for one release): measured at the middle of the xmark's strokes on
 * a native bar's close in a sheet. In light mode a bar's is a little lifted from black, where SwiftUI's is pure black: 26
 * (#1a1919) on iOS 26.0 to 26.5, 14 (#0e0e0e) on 27.2. In dark mode the two are the same (244 on 26.1 to 26.5, 254
 * and 255 on 27.2), but on 26.0, where SwiftUI's is pure white and a bar's 244 (#f4f4f3). A system this doesn't know
 * keeps SwiftUI's.
 */
export const BAR_SYMBOL_INK: Readonly<Record<string, string>> = {
  "26 light": "#1a1919",
  "27 light": "#0e0e0e",
  "26.0 dark": "#f4f4f3",
};

/** The bar's symbol color for a drawn bar button on this system in `scheme`, where it isn't SwiftUI's own. */
export function barSymbolInk(os: string, version: string | number, scheme: "light" | "dark"): string | undefined {
  if (os !== "ios") return undefined;
  const [major, minor = "0"] = String(version).split(".");
  return BAR_SYMBOL_INK[`${major}.${minor} ${scheme}`] ?? BAR_SYMBOL_INK[`${major} ${scheme}`];
}
