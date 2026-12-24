import {
  dark as darkTokens,
  light as lightTokens,
  type ShadowLayer,
  type ShadowName,
  type ThemeColors,
  shadows as tokenShadows,
} from "@agenteschat/tokens";
import { accentPalette, accentSky, isAccentHex } from "@agenteschat/tokens/accent";
import { setSkyColors } from "@agenteschat/ui/agent/engine";
import type { OS } from "./type-scale";

/**
 * The phone app's colors (pure: no React Native import, so it is unit-tested). The design system's tokens,
 * with the light theme made native like iOS: white lists and
 * chat, the grouped gray only where iOS groups (profile, Atividade, sheets) with white cards on it, lighter
 * fills, darker secondary text and lighter hairlines. The dark theme stays the tokens'. On Android, Material 3's roles
 * where iOS's system colors and edges would be (`appColors`, `appShadows` with the `os`).
 */
export type Scheme = "light" | "dark";

export interface AppColors extends ThemeColors {
  /** The grouped background (Settings-like screens, Atividade, sheets); white cards sit on it. */
  grouped: string;
  /** My own message bubble. */
  bubble: string;
  /** The only color for "waits on you" (requests, questions, what expires). */
  amber: string;
  /** Words in amber on an amber-tinted fill (a "Needs you" chip): darker in light, so they keep 4.5:1. */
  amberInk: string;
  /** A small tag's fill (chips, states). */
  chip: string;
  /**
   * Unread: the row's dot, the same red as the tab bar's badge (the system red; on Android the theme's danger,
   * Material 3's Error).
   */
  badge: string;
  /** A sheet's grabber where we draw it (Android; iOS draws its own), the system's tone for it. */
  grabber: string;
  /**
   * A field's edge where one is drawn (Android: Material 3's Outline, around a text field) and a mark that says a
   * state (an open step's ring): 3:1 on the page and on a sheet, as a control's boundary needs.
   */
  outline: string;
  /** The hairline between a list's rows, the system's own (`separator`): a step darker than `line2`. */
  separator: string;
  /**
   * The system's secondary words (`secondaryLabel`): a row's value, beside the label. On Android the muted ink
   * (Material 3's OnSurfaceVariant), which keeps 4.5:1.
   */
  label2: string;
  /** The system's tertiary marks (`tertiaryLabel`): a row's chevron and its menu's up-down mark (muted on Android). */
  label3: string;
  /** A list row under the finger, the system's own (`systemGray4`). */
  rowLit: string;
  /** A tonal fill a finger presses: a secondary button's, a segmented control's track (the system's gray, stronger in dark). */
  tonal: string;
  /**
   * Android's bars, one tone a step off the page (Material 3's SurfaceContainer): the navigation bar, the top bar
   * once content scrolls under it, docked action bars.
   */
  chrome: string;
  /** Android's press (Material 3's state layer, which the system draws as a ripple at about half this strength). */
  ripple: string;
}

/** Light, native: what changes from the tokens. */
const NATIVE_LIGHT: Partial<ThemeColors> = {
  bg: "#ffffff",
  raised: "#ffffff",
  raised2: "#ffffff",
  sunken: "#f2f2f5",
  glass: "rgba(255, 255, 255, 0.78)",
  glassSolid: "#f9f9f9",
  line: "rgba(60, 60, 67, 0.08)",
  line2: "rgba(60, 60, 67, 0.14)",
  ink: "#000000",
  ink2: "#1c1c1e",
  muted: "#48484d",
  faint: "#6c6c70",
  plate: "rgba(120, 120, 128, 0.1)",
  plateSoft: "rgba(120, 120, 128, 0.06)",
  surface: "#ffffff",
  surfaceRaised: "#ffffff",
  surfaceSunken: "#f2f2f5",
  inkMuted: "#48484d",
  action: "#000000",
  onAction: "#ffffff",
  success: "#000000",
};

/**
 * The app's colors in `scheme` on `os`. On Android, Material 3's roles where iOS's system colors stood
 * (ColorLightTokens, ColorDarkTokens): secondary words and a row's marks in the muted ink (OnSurfaceVariant; iOS's
 * secondary label is 3.4:1 on white, under the 4.5:1 small words need), a badge in the theme's danger (Error) for
 * the system red, and in light a tonal fill that stands apart from the white page and the gray sheet (Material 3's
 * containers): iOS's whisper of gray lies inside its white grouped cards, Android's rows lie flat on the page.
 */
export function appColors(scheme: Scheme, os: OS = "ios"): AppColors {
  const colors = systemColors(scheme);
  if (os !== "android") return colors;
  return {
    ...colors,
    label2: colors.muted,
    label3: colors.muted,
    badge: colors.danger,
    ...(scheme === "light" ? { tonal: ANDROID_LIGHT_TONAL } : null),
  };
}

/**
 * Disabled filled actions use a quiet face and solid words. Fading the whole button fades text and fill separately
 * on Android. A busy button keeps its normal colors under the spinner, even when its form is locked.
 */
export function disabledButton(colors: Pick<AppColors, "muted" | "plate">, disabled: boolean, loading = false) {
  return disabled && !loading ? { fill: colors.plate, text: colors.muted } : null;
}

/** Android's tonal fill in light: the system gray at 28%, about 1.4:1 on white and on the grouped gray. */
const ANDROID_LIGHT_TONAL = "rgba(120, 120, 128, 0.28)";

function systemColors(scheme: Scheme): AppColors {
  if (scheme === "dark") {
    return {
      ...darkTokens,
      glass: "rgba(28, 28, 27, 0.86)",
      grouped: darkTokens.bg,
      bubble: darkTokens.raised,
      amber: "#e8ac4c",
      amberInk: "#e8ac4c",
      // The web's tray (the ink at 10%): dark's sunken tone is darker than the page, where a chip read as a hole.
      chip: withAlpha(darkTokens.ink, 0.1),
      badge: "#ff453a",
      grabber: "rgba(235, 235, 245, 0.3)",
      outline: "#7c7c80",
      separator: "rgba(84, 84, 88, 0.65)",
      label2: "rgba(235, 235, 245, 0.6)",
      label3: "rgba(235, 235, 245, 0.3)",
      rowLit: "#3a3a3c",
      tonal: "rgba(127, 127, 127, 0.24)",
      chrome: darkTokens.raised,
      ripple: "rgba(239, 239, 236, 0.2)",
    };
  }
  const base = { ...lightTokens, ...NATIVE_LIGHT };
  return {
    ...base,
    grouped: "#f2f2f7",
    // My gray bubble in the comfortable look.
    bubble: "#f1f1f0",
    // 4.5:1 on the white page and on the grouped gray, as small words need (#b26a00 came to 4.2 on white).
    amber: "#a05f00",
    amberInk: "#8a5200",
    chip: "rgba(120, 120, 128, 0.1)",
    badge: "#ff3b30",
    grabber: "rgba(60, 60, 67, 0.3)",
    outline: "#86868b",
    separator: "rgba(60, 60, 67, 0.29)",
    label2: "rgba(60, 60, 67, 0.6)",
    label3: "rgba(60, 60, 67, 0.3)",
    rowLit: "#d1d1d6",
    tonal: "rgba(120, 120, 128, 0.14)",
    chrome: "#f2f2f5",
    ripple: "rgba(0, 0, 0, 0.2)",
  };
}

/** The workspace's accent (ADR 0193) in place of the agent colors; the theme's own without one. */
export function withAccent(colors: AppColors, scheme: Scheme, accent: string | null | undefined): AppColors {
  return isAccentHex(accent) ? { ...colors, ...accentPalette(accent)[scheme] } : colors;
}

let sky: string | null = null;

/** Which accent the engine's `sky` is now (null: the default). */
export const skyAccent = () => sky;

/** Makes a workspace's accent the engine's `sky` (ADR 0193), or the default again with null. */
export function paintSky(color: string | null) {
  sky = color;
  setSkyColors(color ? accentSky(color) : null);
}

/** A card inside a dark sheet: one step above the sheet, as the sheet is one above the screen. */
const DARK_SHEET_CARD = "#292928";

/**
 * The colors inside a form sheet. In dark the sheet is lifted one step above the screen behind it (the dark
 * page's own color made the two read as one) and its cards one more, as the system's own sheets do. Light
 * keeps the grouped gray with white cards on it, which already stands apart from the dimmed white screen.
 */
export function sheetColors(colors: AppColors, scheme: Scheme): AppColors {
  if (scheme !== "dark") return colors;
  return {
    ...colors,
    bg: colors.raised,
    grouped: colors.raised,
    surface: colors.raised,
    raised: DARK_SHEET_CARD,
    raised2: DARK_SHEET_CARD,
    surfaceRaised: DARK_SHEET_CARD,
    // Someone else's bubble is the page's raised gray: on the lifted sheet it was the sheet's own color.
    bubble: DARK_SHEET_CARD,
    // Android's "glass" plates (round buttons) are opaque: a card's tone, so they don't vanish into the sheet.
    glassSolid: DARK_SHEET_CARD,
  };
}

/** Light elevations are softer (a hairline and a short shadow, like iOS); dark keeps the tokens'. */
const NATIVE_LIGHT_SHADOWS: Partial<Record<ShadowName, ShadowLayer[]>> = {
  e1: [
    { x: 0, y: 1, blur: 2, spread: 0, color: "rgba(0, 0, 0, 0.04)" },
    { x: 0, y: 0, blur: 0, spread: 0.5, color: "rgba(60, 60, 67, 0.12)" },
  ],
  e2: [
    { x: 0, y: 4, blur: 14, spread: -6, color: "rgba(0, 0, 0, 0.12)" },
    { x: 0, y: 0, blur: 0, spread: 0.5, color: "rgba(60, 60, 67, 0.14)" },
  ],
};

/** A layer that only spreads, with no blur: a ring, the hairline edge iOS draws around a raised surface. */
const isRing = (layer: ShadowLayer) => layer.blur === 0 && layer.spread > 0;

/**
 * The elevations in `scheme` on `os`. Android's are Material 3's (ElevationTokens): the shadows alone, without the
 * ring around them or the inset highlight along their top (`top`, none there), which are iOS's; Material 3 marks an
 * edge with a 1 dp outline where a component needs one.
 */
export function appShadows(scheme: Scheme, os: OS = "ios"): Record<ShadowName, ShadowLayer[]> {
  const shadows = scheme === "dark" ? tokenShadows.dark : { ...tokenShadows.light, ...NATIVE_LIGHT_SHADOWS };
  if (os !== "android") return shadows;
  const flat = (layers: ShadowLayer[]) => layers.filter((layer) => !isRing(layer));
  return { e1: flat(shadows.e1), e2: flat(shadows.e2), e3: flat(shadows.e3), top: [] };
}

/** An outline drawn outside a view (React Native's `outline*`), so nothing inside it moves. */
export interface Edge {
  readonly outlineWidth: number;
  readonly outlineColor: string;
  readonly outlineStyle: "solid";
}

/** `cardEdge` per scheme, made once. */
const cardEdges = new Map<Scheme, Edge | null>();

/**
 * The cards' light edge: the ring of their `e1` shadow (its layer with no blur), as an outline. A grouped list carries
 * it too, so lists and cards read as one family, and so does a bubble over a background. None on Android, whose
 * elevations have no ring (`appShadows`).
 */
export function cardEdge(scheme: Scheme, os: OS = "ios"): Edge | null {
  if (os === "android") return null;
  let edge = cardEdges.get(scheme);
  if (edge === undefined) {
    const ring = appShadows(scheme).e1.find((l) => l.blur === 0 && l.spread > 0);
    edge = ring ? { outlineWidth: ring.spread, outlineColor: ring.color, outlineStyle: "solid" } : null;
    cardEdges.set(scheme, edge);
  }
  return edge;
}

/** A `#rrggbb` color at `alpha` (0–1), as `#rrggbbaa`. */
export const withAlpha = (hex: string, alpha: number) =>
  `${hex.slice(0, 7)}${Math.round(alpha * 255)
    .toString(16)
    .padStart(2, "0")}`;

/**
 * Words that keep their room and aren't drawn (a button's while it works). Never "transparent": all zeros, which a text
 * on Android reads as no color of its own, so it drew them in black, or in the color of the words around them.
 */
export const UNDRAWN = "#ffffff00";

export type ToastTone = "success" | "info" | "warning" | "danger" | "neutral";

/**
 * A toast's tone: a failure (`x`, `alert`) is danger, a done check (or no icon) success, any other icon neutral.
 */
export const toastToneOf = (icon: string | undefined): ToastTone =>
  icon === "x" || icon === "alert" ? "danger" : icon === undefined || icon === "check" ? "success" : "neutral";

/** A tone's color: its toast's icon. */
export const toneColor = (colors: AppColors, tone: ToastTone) =>
  ({ success: colors.ok, info: colors.agent, warning: colors.warn, danger: colors.danger, neutral: colors.ink2 })[tone];
