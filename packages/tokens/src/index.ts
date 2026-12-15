/**
 * @agenteschat/tokens: the design system's values for platforms without CSS
 * (the phone app, emails, the server's error page). The values are generated
 * from `packages/ui/src/styles/tokens.css`, the one source (`bun run tokens`).
 * Names are the CSS custom properties in camelCase (`--line2` → `line2`,
 * `--raised-2` → `raised2`).
 */
import { fonts as cssFonts, dark, light } from "./generated";

export { agentRadius, dark, durations, light, motion, radius, shadows, space, text, tracking } from "./generated";

export interface ThemeColors {
  bg: string;
  raised: string;
  raised2: string;
  sunken: string;
  /** The app shell: the sidebar's paper and the work area beside it. */
  side: string;
  pane: string;
  glass: string;
  glassSolid: string;
  line: string;
  line2: string;
  lineStrong: string;
  fieldLine: string;
  fieldHighlight: string;
  fieldShade: string;
  ink: string;
  ink2: string;
  muted: string;
  faint: string;
  /** The keyboard focus ring's color (`--focus-color`, the strong line). */
  focusColor: string;
  agent: string;
  agent2: string;
  agentSoft: string;
  onAgent: string;
  ok: string;
  warn: string;
  warnSoft: string;
  onWarn: string;
  danger: string;
  info: string;
  plate: string;
  plateSoft: string;
  scrim: string;
  /** Names from v1 (aliases that follow the theme). */
  surface: string;
  surfaceRaised: string;
  surfaceSunken: string;
  inkMuted: string;
  action: string;
  onAction: string;
  attention: string;
  onAttention: string;
  attentionSoft: string;
  success: string;
  /** Someone else's bubble on the web (`--msg-bubble`): the gray a step off the page. */
  msgBubble: string;
  /** The face of every card in a message (`--msg-card-face`): the bubbles' own gray (ADR 0259, 2026-12-14). */
  msgCardFace: string;
  /** What a card in a message holds stands on this (`--msg-card-well`): the page's color on the bubbles' gray. */
  msgCardWell: string;
  /**
   * What a request in a bubble holds (its second button, its options) stands on a key (`--msg-key`): white over the
   * bubble's gray in light, a lighter plate in dark (ADR 0273, addendum of 2026-12-14, second round).
   */
  msgKey: string;
}

export const themes = { light, dark } as const;
export type ThemeName = keyof typeof themes;

/** One layer of a CSS `box-shadow` (px). */
export interface ShadowLayer {
  x: number;
  y: number;
  blur: number;
  spread: number;
  color: string;
  inset?: boolean;
}

export type ShadowName = "e1" | "e2" | "e3" | "top";

/** Font families: the first family of each CSS stack; display and dot come from the brand pages. */
export const fonts = { sans: cssFonts.sans, display: "Funnel Display", dot: "Doto", mono: cssFonts.mono } as const;
