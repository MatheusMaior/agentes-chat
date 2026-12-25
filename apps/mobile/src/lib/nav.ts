import { light } from "@agenteschat/tokens";
import { isStill } from "../features/links/landing";

/**
 * Pure helpers for the native navigation (tab bar, headers, sheets). No React Native imports, so the
 * unit tests can load them.
 */

/** The text of a tab's badge: nothing at zero, the count up to 99, then "99+". */
export function tabBadge(count: number): string | undefined {
  if (!Number.isFinite(count) || count <= 0) return undefined;
  return count > 99 ? "99+" : String(Math.floor(count));
}

/**
 * iOS before 26 has no Liquid Glass: a transparent native header needs a blur of its own there.
 * `version` is `Platform.Version` (a string like "18.4" on iOS, the API level number on Android).
 */
export function needsHeaderBlur(os: string, version: string | number): boolean {
  if (os !== "ios") return false;
  const major = Number.parseInt(String(version), 10);
  return Number.isFinite(major) && major < 26;
}

/**
 * How a pushed screen comes in: from the right on both systems (Android's own default rises from below), a cross-fade
 * with less motion. Android's is react-native-screens' slide of one screen over another, on the times and the easing our
 * patch gives it (350 ms in, 300 out, most of the way at once); its `slide_from_right` spent half of its 400 getting
 * halfway. iOS reads `slide_from_right` as the system's push.
 */
export function pushAnimation(os: string, reducedMotion: boolean) {
  if (reducedMotion) return "fade";
  return os === "android" ? "ios_from_right" : "slide_from_right";
}

export interface NativeStackRoute {
  name: string;
  key?: string;
  params?: object;
}

/**
 * A normal Android push detaches the tab's child fragment before its outgoing animation. That leaves
 * the navigation bar floating over a blank window. Keep only the tabs underneath their immediate
 * successor. This is a react-native-screens prop: the router still pushes an opaque card with its
 * usual slide, header and back behavior. A deeper push detaches the tabs as usual.
 *
 * Only keep tabs that actually appeared. A cold link has the same stack shape but no outgoing screen.
 * Mounting both fragments together there can cover the toolbar of the incoming conversation.
 */
export function androidStackProps(
  tabsShown: boolean,
  routes: readonly NativeStackRoute[] | undefined,
  route: NativeStackRoute,
  tone?: string,
) {
  const overTabs =
    tabsShown &&
    routes?.[0]?.name === "(tabs)" &&
    route.key !== undefined &&
    route.name !== "(tabs)" &&
    route.name !== "images" &&
    !isStill(route.params) &&
    // The descriptor for a new route can be read while the router still reports the previous stack.
    (routes.length === 1 || routes[1]?.key === route.key);
  return {
    ...(overTabs ? { stackPresentation: "transparentModal" as const } : {}),
    ...(tone !== undefined ? { headerConfig: { backgroundColor: tone } } : {}),
  };
}

export { contrastRatio } from "@agenteschat/ui/sky/math";

/**
 * The unread badge of the tab bar: a classic red with white text in both themes. iOS always draws badge
 * text in white (UIKit has no text color for tab badges), so the background must be dark enough for it;
 * the light theme's danger red is, and it stays legible on the dark bar too.
 */
export const TAB_BADGE = { background: light.danger, text: "#ffffff" } as const;

/**
 * Android's tab badge, Material's: the theme's error color with its on-error text (BadgeTokens), which Material's
 * navigation bar takes from us. The light theme's red keeps white text; the dark theme's lighter red takes the dark
 * page's color, as white on it couldn't be read.
 */
export function androidTabBadge(scheme: "light" | "dark", colors: { danger: string; bg: string }) {
  return { background: colors.danger, text: scheme === "dark" ? colors.bg : TAB_BADGE.text };
}

/** A quick double tap's two presses fall within this. */
export const AGAIN_MS = 600;

/**
 * `push` that takes the same screen pushed again within `AGAIN_MS` as the same tap (a double tap): it goes once, so
 * Back never shows that screen again. Another screen, or the same one later, goes as asked.
 */
export function pushOnce<A extends unknown[]>(push: (...args: A) => void, now: () => number = Date.now) {
  let last: { to: string; at: number } | null = null;
  return (...args: A) => {
    const to = JSON.stringify(args[0]);
    const at = now();
    if (last && last.to === to && at - last.at < AGAIN_MS) return;
    last = { to, at };
    push(...args);
  };
}

/**
 * Work that makes something and opens it, once per tap. `pushOnce` can't tell a double tap there: each thing made is a
 * screen of its own. Asked again while it runs, or within `AGAIN_MS` of having opened (its screen is still coming in
 * over what was tapped), it does nothing. What failed can be tried again at once.
 */
export function onePerTap(rest = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))) {
  let going = false;
  return async (work: () => Promise<void>): Promise<void> => {
    if (going) return;
    going = true;
    try {
      await work();
      await rest(AGAIN_MS);
    } finally {
      going = false;
    }
  };
}

/**
 * The press that saves a screen and closes it, once. `hold` locks the screen from that press until it is gone: on a slow
 * phone it still took presses as it closed, and one more saved again (its Desfazer gave nothing back) and closed the
 * screen under it too. `save` says false when it failed: the screen stays, and may be pressed again.
 */
export function endOnce(hold: (on: boolean) => void) {
  let ending = false;
  return async (save: () => boolean | Promise<boolean>, leave: () => void) => {
    if (ending) return;
    ending = true;
    hold(true);
    let saved = false;
    try {
      saved = await save();
    } finally {
      if (!saved) {
        ending = false;
        hold(false);
      }
    }
    if (saved) leave();
  };
}
