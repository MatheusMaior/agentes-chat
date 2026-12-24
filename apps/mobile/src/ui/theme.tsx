import { durations, motion as motionCurves, radius as radii, type ShadowLayer } from "@agenteschat/tokens";
import { isAccentHex } from "@agenteschat/tokens/accent";
import * as SystemUI from "expo-system-ui";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import { AccessibilityInfo, Appearance, Platform, useColorScheme } from "react-native";
import {
  Easing,
  ReducedMotionConfig,
  ReduceMotion,
  useReducedMotion as useInitialReducedMotion,
} from "react-native-reanimated";
import { readValueSync, STORED, writeValue } from "@/lib/storage";
import { type FieldEdges, fieldEdges } from "./field-surface";
import { type AppColors, appColors, appShadows, paintSky, type Scheme, skyAccent, withAccent } from "./palette";
import type { OS } from "./type-scale";

/**
 * The theme for React Native, from `@agenteschat/tokens` (tokens.css is the source of truth), with the light
 * theme made native like iOS, and Material 3's colors and elevations on Android (`palette.ts`). Rules (design system):
 * neutral cards, chips with icons (never colored dots), the brand blue only for agent identity, amber only for what
 * waits on you, names in ink, the mono font only for code; counts in the system font (Doto only for a rare hero
 * number).
 */
export type { AppColors, Scheme } from "./palette";
export { weights } from "./type-scale";
export type ThemePreference = "system" | Scheme;

/** The system the app runs on: the palette and the elevations take Android's own there. */
const os: OS = Platform.OS === "android" ? "android" : "ios";

/** A token shadow as React Native's `boxShadow` string (New Architecture: layers, spread and inset). */
export const boxShadow = (layers: readonly ShadowLayer[]) =>
  layers.map((l) => `${l.inset ? "inset " : ""}${l.x}px ${l.y}px ${l.blur}px ${l.spread}px ${l.color}`).join(", ");

/**
 * Brand font families (static files: React Native has no variable axes), built into the app (expo-font's config
 * plugin), so a title never waits for a font to load. Each platform names a built-in font its own way: iOS by the
 * font's PostScript name (its `name` table), Android by the file's name without its extension. Elsewhere (the web, the
 * tests) a plain family name. Body and UI text use the system font (SF Pro / Roboto) through `Text`
 * and `systemText`, with `weights`.
 */
export const fonts = {
  /** Funnel Display Light: large titles (`FunnelDisplay-Light.ttf`, PostScript name "FunnelDisplay-Light"). */
  display: "FunnelDisplay-Light",
  /**
   * Doto, ROND 100 instance (weight 600): only a rare large hero number (`Count hero`). The file is
   * `Doto-Rond100-SemiBold.ttf`; its PostScript name is "DotoRounded-SemiBold".
   */
  dot: Platform.select({ ios: "DotoRounded-SemiBold", android: "Doto-Rond100-SemiBold", default: "Doto" }),
  /** Code only. */
  mono: Platform.select({ ios: "Menlo", default: "monospace" }),
} as const;

const bezier = (c: readonly number[]) => c as unknown as [number, number, number, number];

/**
 * Motion: the token curves and durations (ms: `fast` presses, menus and exits, `base` dialogs, toasts and arrivals,
 * `panel` a sheet's slide), the easings for Reanimated (built once, here) and its springs in Apple's two parameters
 * (`withSpring(to, { ...motion.snap, velocity })`): a spring for whatever a finger lets go of, an easing for the rest.
 */
export const motion = {
  spring: bezier(motionCurves.spring),
  out: bezier(motionCurves.out),
  ios: bezier(motionCurves.ios),
  ...durations,
  /** Strong ease-out: what enters, leaves or answers a press (it starts fast, so the change is seen at once). */
  easeOut: Easing.bezier(0.23, 1, 0.32, 1),
  /** Strong ease-in-out: what moves or morphs while it stays on screen. */
  easeInOut: Easing.bezier(0.77, 0, 0.175, 1),
  /** Settles where it goes, no overshoot. */
  settle: { duration: 400, dampingRatio: 1 },
  /** Back into place after a drag, keeping a little of the finger's momentum. */
  snap: { duration: 400, dampingRatio: 0.8 },
  /** A sheet or a drawer let go of. */
  sheet: { duration: 300, dampingRatio: 0.8 },
  /** A small overshoot (the notice island's shape). */
  pop: { damping: 13, stiffness: 260, mass: 0.7 },
  /**
   * What moves to a new place (a row that reorders, a section under one that closes): settles with no overshoot, and
   * a finger can interrupt it. In damping and stiffness, for `LinearTransition.springify()`.
   */
  nav: { damping: 30, stiffness: 260, mass: 1 },
  /** A celebration (a face that hops, a pixel that pops): one clear overshoot. Rare. */
  bounce: { damping: 15, stiffness: 240, mass: 1 },
} as const;

export interface Theme {
  scheme: Scheme;
  colors: AppColors;
  /** A stronger rim when the system asks for extra contrast. Light keeps the platform's native edges. */
  fieldEdges: FieldEdges;
  moreContrast: boolean;
  reducedTransparency: boolean;
  /**
   * The elevations as `boxShadow`s. On Android they have no ring and `top` (iOS's inset highlight) is empty, which a
   * `boxShadow` list after a comma skips.
   */
  shadows: { e1: string; e2: string; e3: string; top: string };
  radius: typeof radii;
  fonts: typeof fonts;
  motion: typeof motion;
  /** The person asked the phone for less motion: static agents, no orbit walk, no springs. */
  reducedMotion: boolean;
  preference: ThemePreference;
  setPreference(preference: ThemePreference): void;
}

export function makeTheme(
  scheme: Scheme,
  reducedMotion = false,
  moreContrast = false,
  reducedTransparency = false,
): Omit<Theme, "preference" | "setPreference"> {
  const s = appShadows(scheme, os);
  return {
    scheme,
    colors: appColors(scheme, os),
    fieldEdges: fieldEdges(scheme, moreContrast),
    moreContrast,
    reducedTransparency,
    shadows: { e1: boxShadow(s.e1), e2: boxShadow(s.e2), e3: boxShadow(s.e3), top: boxShadow(s.top) },
    radius: radii,
    fonts,
    motion,
    reducedMotion,
  };
}

const ThemeContext = createContext<Theme | null>(null);

/** The person's choice as kept on this phone ("system" when none). */
function storedPreference(): ThemePreference {
  const saved = readValueSync(STORED.theme);
  return saved === "light" || saved === "dark" ? saved : "system";
}

/**
 * System light/dark, or the person's choice (kept on this phone, read synchronously: the first frame is already in
 * it), and the system's motion and contrast settings.
 */
export function ThemeProvider({ children }: { children: ReactNode }) {
  const system = useColorScheme();
  const [preference, setPref] = useState<ThemePreference>(storedPreference);
  const reducedMotion = useReducedMotionSetting();
  const startedReduced = useInitialReducedMotion();
  const moreContrast = useAccessibilitySetting(
    os === "android" ? "highTextContrastChanged" : "darkerSystemColorsChanged",
    os === "android" ? AccessibilityInfo.isHighTextContrastEnabled : AccessibilityInfo.isDarkerSystemColorsEnabled,
  );

  const reducedTransparency = useAccessibilitySetting(
    "reduceTransparencyChanged",
    AccessibilityInfo.isReduceTransparencyEnabled,
  );

  const setPreference = useCallback((next: ThemePreference) => {
    setPref(next);
    void writeValue(STORED.theme, next);
  }, []);

  // The person's choice is the system's for the app too: the keyboard, the menus, the sheets and the bars' glass follow
  // it (iOS sets the windows' interface style, Android the app's night mode), not only our colors; `useColorScheme`
  // then reads it back, and "system" lets go of it.
  useEffect(() => {
    Appearance.setColorScheme(preference === "system" ? "unspecified" : preference);
  }, [preference]);

  const scheme: Scheme = preference === "system" ? (system === "dark" ? "dark" : "light") : preference;
  const value = useMemo<Theme>(
    () => ({ ...makeTheme(scheme, reducedMotion, moreContrast, reducedTransparency), preference, setPreference }),
    [scheme, reducedMotion, moreContrast, reducedTransparency, preference, setPreference],
  );
  // Android's window under the screens (seen while one slides in or the keyboard resizes them): the page's color.
  const bg = value.colors.bg;
  useEffect(() => {
    if (Platform.OS === "android") SystemUI.setBackgroundColorAsync(bg).catch(() => {});
  }, [bg]);
  return (
    <ThemeContext.Provider value={value}>
      {/* Reanimated keeps the setting the app opened with. Changed since, it is told: what may move again would still end
          in its first frame, which on Android can leave a part that comes in unseen. */}
      {reducedMotion !== startedReduced ? (
        <ReducedMotionConfig mode={reducedMotion ? ReduceMotion.Always : ReduceMotion.Never} />
      ) : null}
      {children}
    </ThemeContext.Provider>
  );
}

/** A part of the screen with colors of its own (a sheet's content): the same theme, other colors. */
export function ThemeColorsOverride({ colors, children }: { colors: AppColors; children: ReactNode }) {
  const theme = useTheme();
  const value = useMemo(() => ({ ...theme, colors }), [theme, colors]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

/** A fixed backdrop needs matching ink, elevations and native glass, even when the phone uses the other scheme. */
export function ThemeSchemeOverride({ scheme, children }: { scheme: Scheme; children: ReactNode }) {
  const theme = useTheme();
  const accent = skyAccent();
  const value = useMemo(() => {
    if (scheme === theme.scheme) return theme;
    const surface = makeTheme(scheme, theme.reducedMotion, theme.moreContrast, theme.reducedTransparency);
    return { ...theme, ...surface, colors: withAccent(surface.colors, scheme, accent) };
  }, [theme, scheme, accent]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

/**
 * The active workspace's accent (ADR 0193) on the agent colors of everything under it, and as the engine's `sky`: the
 * color of every agent with none of its own and of the sky art. None: the theme's own.
 */
export function AccentProvider({ accent, children }: { accent: string | null | undefined; children: ReactNode }) {
  const theme = useTheme();
  const color = isAccentHex(accent) ? accent.toLowerCase() : null;
  // Before the screens under it render (its effects run after theirs). Idempotent; the effect keeps it and clears it.
  if (skyAccent() !== color) paintSky(color);
  useLayoutEffect(() => {
    paintSky(color);
    return () => paintSky(null);
  }, [color]);
  const value = useMemo(() => ({ ...theme, colors: withAccent(theme.colors, theme.scheme, color) }), [theme, color]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

const fallback: Theme = { ...makeTheme("light"), preference: "system", setPreference: () => {} };

/** The current theme (light outside a provider). */
export function useTheme(): Theme {
  return useContext(ThemeContext) ?? fallback;
}

function useAccessibilitySetting(
  event: "reduceMotionChanged" | "reduceTransparencyChanged" | "highTextContrastChanged" | "darkerSystemColorsChanged",
  read: () => Promise<boolean>,
  initialValue = false,
): boolean {
  const [enabled, setEnabled] = useState(initialValue);
  useEffect(() => {
    if (event === "reduceTransparencyChanged" && Platform.OS !== "ios") return;
    let initial = true;
    read()
      .then((v) => {
        if (initial) setEnabled(v);
      })
      .catch(() => {});
    const sub = AccessibilityInfo.addEventListener(event, (value) => {
      initial = false;
      setEnabled(value);
    });
    return () => {
      initial = false;
      sub.remove();
    };
  }, [event, read]);
  return enabled;
}

export function useReducedMotionSetting(): boolean {
  // A dock can mount before AccessibilityInfo answers. Starting a fade and then disabling it can leave
  // the tray transparent. Reanimated has the startup setting synchronously, and the listener keeps it live.
  const initial = useInitialReducedMotion();
  return useAccessibilitySetting("reduceMotionChanged", AccessibilityInfo.isReduceMotionEnabled, initial);
}

/** Whether to keep things still (reads the theme's setting). */
export const useReducedMotion = () => useTheme().reducedMotion;
