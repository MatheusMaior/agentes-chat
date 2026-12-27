import { type AgentColorName, gradientOf } from "@agenteschat/ui/agent/engine";
import { RINGS_FADE_MS, type RippleMode, ripplesMove } from "@agenteschat/ui/sky/ripples";
import { isDarkSurface, type SkyHour, skyHourOf, workspaceInk, workspaceTones } from "@agenteschat/ui/sky/workspace";
import { useEffect, useState } from "react";
import type { StyleProp, ViewStyle } from "react-native";
import { useSharedValue, withTiming } from "react-native-reanimated";
import { useServer } from "@/lib/server";
import { useTheme } from "@/ui/theme";
import { Dither } from "./Dither";
import { callTones, darkClouds, fromSurface } from "./math";
import { skyTones } from "./pixel-sky";

export interface SkyProps {
  color?: AgentColorName;
  /** How far the surface goes into the agent's color (default 0.9; the home uses 0.7). */
  depth?: number;
  /** Fade to the bottom from this height share (default 0.55, as on the web). */
  fade?: number;
  /**
   * The surface it blends into: the screen's background (default), a raised card,
   * or the grouped gray.
   */
  surface?: "bg" | "raised" | "grouped";
  style?: StyleProp<ViewStyle>;
}

/** The pixel sky (home greeting, agent cover, auth): a glow low in the middle and a few stars. */
export function Sky({ color = "sky", depth = 0.9, fade = 0.55, surface = "bg", style }: SkyProps) {
  const { colors } = useTheme();
  return <Dither kind="sky" tones={fromSurface(colors[surface], depth, color)} pixel={4} fade={fade} style={style} />;
}

const RIPPLE_MODES: readonly RippleMode[] = ["quiet", "listening", "speaking", "thinking"];

/**
 * An agent's call tile sky, "voice ripples" (`@agenteschat/ui` sky/ripples, the web's `CallTileSky`): a quiet sky in its
 * color from the sunken surface, rings travelling out from behind the face while it speaks, three pixel motes circling
 * it while it thinks. The phone hears no voice level, so a speaking agent's rings keep one middle strength.
 */
export function RippleSky({
  color,
  mode,
  style,
}: {
  color: AgentColorName;
  mode: RippleMode;
  style?: StyleProp<ViewStyle>;
}) {
  const { colors } = useTheme();
  const tones = callTones(color, colors.sunken);
  const speaking = mode === "speaking";
  const rings = useSharedValue(speaking ? 1 : 0);
  // The sky moves until its rings are gone: stopped with the voice, they would jump as they fade.
  const [ringing, setRinging] = useState(speaking);
  useEffect(() => {
    rings.value = withTiming(speaking ? 1 : 0, { duration: RINGS_FADE_MS });
    const gone = setTimeout(() => setRinging(speaking), speaking ? 0 : RINGS_FADE_MS);
    return () => clearTimeout(gone);
  }, [speaking, rings]);
  return (
    <Dither
      kind="ripples"
      animated={ripplesMove(mode) || ringing}
      tones={[...tones, gradientOf(color)[0]]}
      pixel={3}
      extra={{ top: tones.length - 1, mode: RIPPLE_MODES.indexOf(mode), level: 0.4 }}
      liveWork={rings}
      style={style}
    />
  );
}

/**
 * The sign-in's sky: the home sky's glow and stars, the glow's middle on the team at `glow` (a share of the drawing's
 * height from its top), fading out from `fade` to its foot.
 */
export function TeamSky({ glow, fade, style }: { glow: number; fade: number; style?: StyleProp<ViewStyle> }) {
  const { colors } = useTheme();
  return (
    <Dither
      kind="team"
      tones={fromSurface(colors.bg, 0.9, "sky")}
      pixel={4}
      fade={fade}
      extra={{ glow }}
      style={style}
    />
  );
}

/**
 * The same sky on a sheet, behind who calls (`RingPage`): an agent's in its own color. Its glow keeps to the light
 * tones, as the first deep one would come out as a few specks at the face's edges.
 */
export function CallerSky({ glow, color = "sky", style }: { glow: number } & Pick<SkyProps, "color" | "style">) {
  const { colors } = useTheme();
  const tones = fromSurface(colors.grouped, 0.9, color);
  tones[4] = tones[3] ?? colors.grouped;
  return <Dither kind="team" tones={tones} pixel={4} extra={{ glow }} style={style} />;
}

/** The host of a server's address ("" when it isn't one). */
function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

/** The hour of a server's sky (`host`), or of the current one's: the Cloud's is day, a server of one's own dusk. */
export function useSkyHour(host?: string): SkyHour {
  const current = useServer();
  return skyHourOf(host ?? hostOf(current));
}

/** How many of the sky's tones a band of it goes up to: the last ones are the opening's and a long pull's. */
const BAND_TONES = 6;

/**
 * The workspace sky's palette as its shader takes it: the field's tones (0 to `top`), then what is drawn over the field
 * (6 and 7: a cloud's body and lit top, or a dim and a bright star). Another server's (`host`), or the current one's.
 */
export function useWorkspaceTones(host?: string): { hour: SkyHour; top: number; tones: string[] } {
  const { colors } = useTheme();
  const hour = useSkyHour(host);
  const tones = skyTones(hour, colors.bg).slice(0, BAND_TONES);
  const deepest = tones[tones.length - 1] ?? colors.bg;
  const ink = hour === "day" && isDarkSurface(colors.bg) ? darkClouds(deepest) : workspaceInk(hour, colors.bg);
  return { hour, top: tones.length - 1, tones: [...tones, ink.dim, ink.bright] };
}

/**
 * The workspace's sky in a band or a card (as behind its header on the web): the Cloud's is day with pixel clouds
 * drifting by, a server of one's own the same sky at dusk with a few stars (`@agenteschat/ui` sky/workspace, drawn by
 * the `workspace` shader). Tones 0..5 are the field's, 6 and 7 what is drawn over it. Conversas' own, with its clouds at
 * three depths, is `PixelSky.tsx`.
 */
export function WorkspaceSky({
  fade = 0.55,
  fadeTop = 0,
  fadeLeft,
  host,
  style,
}: {
  fade?: number;
  /** Comes in from nothing down to this height share (a band mid-screen, never a hard top line); 0 = none. */
  fadeTop?: number;
  /** Comes in from nothing from the first width share to the second (words on the left stand on bare ground). */
  fadeLeft?: readonly [number, number];
  /** Another server's sky (where a connection leads, a workspace elsewhere: ADR 0154); the current server's by default. */
  host?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const sky = useWorkspaceTones(host);
  return (
    <Dither
      kind="workspace"
      tones={sky.tones}
      pixel={4}
      fade={fade}
      fadeTop={fadeTop}
      fadeLeft={fadeLeft}
      extra={{ hour: sky.hour === "day" ? 0 : 1, top: sky.top }}
      style={style}
    />
  );
}

/** The team's night (the first run's plan step): the ground the agents sleep on, dark in both themes. */
export const NIGHT_GROUND = "#0d1433";

/**
 * The sky at night, in both themes: the workspace's dusk drawn over a deep blue ground, its few stars lit. The team
 * sleeps under it until the plan (the web's `Pass`, ADR 0264). `fade`: down to the ground from this height share.
 */
export function NightSky({ fade = 1, style }: { fade?: number; style?: StyleProp<ViewStyle> }) {
  const tones = workspaceTones("dusk", NIGHT_GROUND);
  const ink = workspaceInk("dusk", NIGHT_GROUND);
  const deepest = tones[tones.length - 1] ?? NIGHT_GROUND;
  return (
    <Dither
      kind="workspace"
      tones={[...tones, deepest, deepest, ink.dim, ink.bright]}
      pixel={4}
      fade={fade}
      extra={{ hour: 1, top: tones.length - 1 }}
      style={style}
    />
  );
}
