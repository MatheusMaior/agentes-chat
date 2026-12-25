import { DEFAULT_SKY, gradientOf, type Pose, type SkyPair } from "@agenteschat/ui/agent/engine";
import { memo, type ReactNode, useMemo } from "react";
import { Image, PixelRatio, Platform, StyleSheet, type ViewStyle } from "react-native";
import Animated, { type AnimatedStyle, type SharedValue, useAnimatedStyle } from "react-native-reanimated";
import { agentFrame } from "@/agent/AgentAvatar";
import type { AgentLookInput } from "@/agent/looks";
import { keepStill } from "@/agent/native-still";
import { agentLayout, pressed, STILL_T } from "@/agent/poses";
import { type PixelPictureProps, PixelPictureView, StaticAvatarView } from "@/lib/app-perf";
import {
  cloudSize,
  FROM_LEFT,
  SKY_CELL,
  SkyCloud,
  SkyField,
  SkyStars,
  useCloudPicture,
  useSkyLook,
  useSkyMoves,
} from "@/sky/PixelSky";
import { placesOn, SKY_CLOUDS, SKY_FOOT, SKY_MELT, type SkyPlace, skyRows } from "@/sky/pixel-sky";
import { useTheme } from "@/ui/theme";
import type { HomeSkyPlace, Landing } from "./fold";
import {
  agentAsks,
  bankAt,
  bankOf,
  blinksAt,
  changedAt,
  cloudsGo,
  crouchAt,
  dipAt,
  feetOf,
  footOf,
  GLAD,
  goesWith,
  LANDS,
  LEAPING,
  LOGO,
  LOGO_LOOK,
  leapAt,
  NATIVE_IMAGE,
  OFF,
  openedAt,
  SHUT,
  type Stage,
  skyAsks,
  skyAt,
  skyLeft,
  swayAt,
  touchAt,
} from "./logic";

/** What the opening moves by, on the UI thread. */
export interface OpeningClock {
  /** ms since its first frame. */
  since: SharedValue<number>;
  /** ms into the fold, under zero before it. */
  fold: SharedValue<number>;
  /** How far the sky is up, to leave the person room for what they can do (0 to 1). */
  up: SharedValue<number>;
}

const DEPTHS = ["far", "mid", "near"] as const;
/** How the clouds come in, by how far they are: from so many points lower, after a wait, in so long (ms). */
const RISES: Record<SkyPlace["depth"], NonNullable<PixelPictureProps["rise"]>> = {
  far: [44, 90, 560],
  mid: [90, 90, 560],
  near: [150, 90, 560],
};
const BANK_RISES: NonNullable<PixelPictureProps["rise"]> = [190, 40, 520];
export const BANK = cloudSize("bank");

/**
 * The sky as the app opens: it comes in cell by cell from the agent outward, and its clouds up from under it, by the
 * system's own animations, which go on while the app is busy building its first screen. All of it folds into the
 * `home`'s, which has the same cells and the same clouds, or lifts off the screen with none.
 */
export const OpeningSky = memo(function OpeningSky({
  stage,
  clock,
  home,
}: {
  stage: Stage;
  clock: OpeningClock;
  home: HomeSkyPlace | null;
}) {
  const look = useSkyLook();
  const moving = useSkyMoves();
  const { width, height } = stage;
  const { fold, up } = clock;
  const full = footOf(stage);
  const open = useMemo((): NonNullable<PixelPictureProps["open"]> => {
    const middle = skyRows(full, SKY_CELL) - (full - height / 2) / SKY_CELL;
    return [width / 2 / SKY_CELL, middle, Math.hypot(width / 2, height * 0.62) / SKY_CELL, 40, 420];
  }, [width, height, full]);
  const clouds = useMemo(() => placesOn(SKY_CLOUDS, width), [width]);
  const asks = skyAsks(stage);
  const left = useAnimatedStyle(() => ({ opacity: home ? skyLeft(fold.value) : 1 }));
  const field = useAnimatedStyle(() => {
    const foot = home ? home.bar + home.head.value + SKY_FOOT : 0;
    return { transform: [{ translateY: skyAt(fold.value, up.value, asks, foot - full) }] };
  });
  return (
    <Animated.View style={[StyleSheet.absoluteFill, FROM_LEFT, left]} needsOffscreenAlphaCompositing>
      <Animated.View style={[StyleSheet.absoluteFill, field]}>
        <SkyField look={look} width={width} height={full} melt={SKY_MELT} open={open} style={styles.field} />
      </Animated.View>
      {DEPTHS.map((depth) => (
        <Goes
          key={depth}
          clock={clock}
          asks={goesWith(depth, asks)}
          goes={cloudsGo(depth, stage, home ? home.bar : null)}
        >
          {depth === "far" && look.hour === "dusk" ? (
            <SkyStars look={look} width={width} height={full} melt={SKY_MELT} rise={RISES.far} />
          ) : (
            clouds
              .filter((place) => place.depth === depth)
              .map((place) => (
                <SkyCloud
                  key={`${place.x} ${place.y}`}
                  place={place}
                  look={look}
                  width={width}
                  top={openedAt(place.y, depth, stage)}
                  moving={moving}
                  rise={RISES[depth]}
                />
              ))
          )}
        </Goes>
      ))}
      <AgentCloud stage={stage} clock={clock} home={home} />
    </Animated.View>
  );
});

/** What stands at one depth, the size of the screen, moved with the sky. */
function Goes({
  clock,
  asks,
  goes,
  children,
}: {
  clock: OpeningClock;
  asks: number;
  goes: number;
  children: ReactNode;
}) {
  const { fold, up } = clock;
  const moves = useAnimatedStyle(() => ({
    transform: [{ translateY: skyAt(fold.value, up.value, asks, goes) }],
  }));
  return <Animated.View style={[StyleSheet.absoluteFill, moves]}>{children}</Animated.View>;
}

/**
 * The agent's own cloud. It stands twice in the same place: with the sky, and in `front` of the agent's feet until the
 * leap takes them out of it.
 */
export function AgentCloud({
  stage,
  clock,
  home,
  front = false,
}: {
  stage: Stage;
  clock: OpeningClock;
  home: HomeSkyPlace | null;
  front?: boolean;
}) {
  const picture = useCloudPicture("bank", "hero", useSkyLook());
  const { since, fold, up } = clock;
  const asks = agentAsks(stage);
  const goes = cloudsGo("hero", stage, home ? home.bar : null);
  const moves = useAnimatedStyle(() => {
    const f = fold.value;
    return {
      opacity: front && f >= OFF ? 0 : 1,
      transform: [{ translateY: bankAt(f, up.value, asks, goes) + swayAt(since.value, f) + dipAt(f) }],
    };
  });
  if (!PixelPictureView) return null;
  return (
    <Animated.View style={[styles.bank, { left: (stage.width - BANK.width) / 2, top: bankOf(stage) }, moves]}>
      <PixelPictureView picture={picture} rise={BANK_RISES} style={BANK} />
    </Animated.View>
  );
}

const ANDROID = Platform.OS === "android";
/**
 * The system's own launch image, by its name in the app, so the splash starts on it to the pixel and needs nothing drawn
 * for it. On Android it stands in the middle of the 288 points a launch icon is given.
 */
const LAUNCH_IMAGE = { uri: ANDROID ? "splashscreen_logo" : "SplashScreenLogo" };
const SIDE = ANDROID ? 288 : NATIVE_IMAGE;
const FEET = SIDE / 2 + LOGO / 2;

/**
 * The app's agent, from the launch image on: on its cloud, then off into the right hand's field (`landing`), taking its
 * looks on the way, or away with its cloud. It is moved from its feet.
 */
export function OpeningAgent({
  stage,
  clock,
  landing,
  waits,
  onSeen,
}: {
  stage: Stage;
  clock: OpeningClock;
  /** Where it goes, once it goes. */
  landing: Landing | null;
  /** It has been there for a while: it blinks. */
  waits: boolean;
  /** The launch image's stand-in is on the screen. */
  onSeen: () => void;
}) {
  const { since, fold, up } = clock;
  const { width, height } = stage;
  const feet = feetOf(stage);
  const asks = agentAsks(stage);
  const away = cloudsGo("hero", stage, landing?.sky ? landing.sky.bar : null);
  const to = landing?.face ? landing.face.stand : null;
  const glad = useStill(landing ? LOGO_LOOK : null, GLAD, "glad", DEFAULT_SKY);
  const shut = useStill(waits ? LOGO_LOOK : null, SHUT, "shut", DEFAULT_SKY);
  const hand = useStill(landing?.face ? landing.face.look : null, LEAPING, "leaping");
  const moves = useAnimatedStyle(() => {
    const f = fold.value;
    const from = { x: width / 2, feet: feet + asks * up.value, size: LOGO };
    const at = to
      ? leapAt(f, from, to)
      : { ...from, feet: feet + bankAt(f, up.value, asks, away), squash: crouchAt(f) };
    const { wide, tall } = pressed(at.squash + touchAt(since.value));
    const size = at.size / LOGO;
    return {
      opacity: to && f >= LANDS ? 0 : 1,
      transform: [
        { translateX: at.x - width / 2 },
        { translateY: at.feet - feet + swayAt(since.value, f) },
        { scaleX: size * wide },
        { scaleY: size * tall },
      ],
    };
  });
  const blinks = useAnimatedStyle(() => ({ opacity: fold.value < 0 && blinksAt(since.value) ? 1 : 0 }));
  const own = useAnimatedStyle(() => ({ opacity: to && changedAt(fold.value) >= 1 ? 0 : 1 }));
  const theirs = useAnimatedStyle(() => ({ opacity: changedAt(fold.value) }));
  return (
    <Animated.View style={[styles.agent, { left: (width - SIDE) / 2, top: (height - SIDE) / 2 }, moves]}>
      <Image source={LAUNCH_IMAGE} fadeDuration={0} onLoad={onSeen} style={[styles.image, glad && styles.gone]} />
      <Still of={shut} style={blinks} />
      <Still of={glad} style={own} />
      <Still of={hand} style={theirs} />
    </Animated.View>
  );
}

/** One of its pictures, its feet where the launch image's are. */
function Still({ of, style }: { of: AgentStill | null; style: AnimatedStyle<ViewStyle> }) {
  if (!of || !StaticAvatarView) return null;
  const { key, tile } = of;
  const box = { left: (SIDE - tile) / 2, top: FEET - tile, width: tile, height: tile };
  return (
    <Animated.View style={[styles.still, box, style]}>
      <StaticAvatarView avatarKey={key} style={{ width: tile, height: tile }} />
    </Animated.View>
  );
}

interface AgentStill {
  key: string;
  /** Its side: its body is as large in it as the launch image's. */
  tile: number;
}

/**
 * The agent in a pose, drawn once into native memory when there is a `look` to draw. `body`: the launch image's own blue,
 * for a workspace's accent, there by now, makes another color of `sky`.
 */
function useStill(look: AgentLookInput | null, pose: Pose, name: string, body?: SkyPair): AgentStill | null {
  const dark = useTheme().scheme === "dark";
  return useMemo(() => {
    if (!look || !StaticAvatarView) return null;
    const { color, eyes, accessory } = look;
    const px = PixelRatio.get();
    const tile = LOGO / agentLayout(1, accessory !== undefined && accessory !== "none").inner;
    const key = `launch|${name}|${gradientOf(body ?? color).join()}|${eyes}|${accessory ?? ""}|${dark}|${px}`;
    const extra = { px, pose, body };
    const kept = keepStill(key, tile, tile, px, () =>
      agentFrame({ color, eyes, accessory }, tile, "idle", STILL_T, 0, true, undefined, undefined, dark, extra),
    );
    return kept ? { key, tile } : null;
  }, [look, pose, name, body, dark]);
}

const styles = StyleSheet.create({
  field: { bottom: -SKY_MELT },
  bank: { position: "absolute", ...BANK },
  agent: { position: "absolute", width: SIDE, height: SIDE, transformOrigin: [SIDE / 2, FEET, 0] },
  image: { width: SIDE, height: SIDE },
  still: { position: "absolute" },
  gone: { opacity: 0 },
});
