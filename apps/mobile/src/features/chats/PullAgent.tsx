import { drawnKey } from "@agenteschat/ui/agent/engine";
import { memo, useCallback, useEffect, useMemo, useState } from "react";
import { PixelRatio, StyleSheet, View } from "react-native";
import Animated, {
  cancelAnimation,
  type DerivedValue,
  Easing,
  useAnimatedReaction,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { agentFrame } from "@/agent/AgentAvatar";
import type { AgentLookInput } from "@/agent/looks";
import { keepStill } from "@/agent/native-still";
import { agentLayout, pressed, STILL_T } from "@/agent/poses";
import { blowSky, PixelPictureView, StaticAvatarView } from "@/lib/app-perf";
import { cloudSize, FROM_LEFT, SkyCloud, useCloudPicture, useSkyLook, useSkyMoves } from "@/sky/PixelSky";
import { placesOn, WIND_MARKS } from "@/sky/pixel-sky";
import type { PullPlace } from "@/ui";
import { useContentWidth } from "@/ui/pane";
import { useReducedMotion, useTheme } from "@/ui/theme";
import { whenFree } from "../launch/tab-root";
import {
  AHEAD,
  bodyAt,
  CAUGHT_MS,
  CHEER_MS,
  cloudAt,
  FACES,
  faceAt,
  facePose,
  feetAt,
  type PullMoment,
  pullShown,
} from "./pull-agent";

/** How tall its body is. */
const BODY = 50;
/** The room all of it takes, from so far over the bar's foot: what fades on Android is cut at its own edges. */
const OVER = 112;
const ROOM = 188;
const CLOUD = cloudSize("big");
/** The agent over the top of its cloud at most, and how deep in it what is still down there is cut, behind its front. */
const HEAD = 72;
const DEEP = 40;
/** The longest it counts how long it has been in the air: a pull lets go well before. */
const LONG_MS = 60_000;
const LINEAR = { easing: Easing.linear } as const;
const WIND_IN = { duration: 260 } as const;

/**
 * Conversas pulled down: the right hand comes up from behind a cloud with its eyes on the finger, is off in the wind for
 * as long as the news take, the sky rushing by, and lands glad once they `came`. All of it goes with the page and moves
 * on the UI thread: its faces are stills drawn once, at free moments after the launch, and one is shown at a time. With
 * Reduce Motion it stands there and nothing blows.
 */
export const PullAgent = memo(function PullAgent({
  at,
  look,
  came,
}: {
  at: PullPlace;
  look: AgentLookInput;
  came: boolean;
}) {
  const { y, bar, stage, held, armed, finger } = at;
  const width = useContentWidth();
  const reduced = useReducedMotion();
  const sky = useSkyLook();
  const cloud = useCloudPicture("big", "hero", sky);
  const away = stage === "away";
  const aloft = useSharedValue(0);
  const caught = useSharedValue(CAUGHT_MS);
  const cheered = useSharedValue(CHEER_MS);
  const glad = useSharedValue(false);

  useEffect(() => {
    if (!away || reduced) return;
    aloft.set(0);
    aloft.set(withTiming(LONG_MS, { duration: LONG_MS, ...LINEAR }));
    return () => {
      cancelAnimation(aloft);
      aloft.set(0);
    };
  }, [away, reduced, aloft]);
  useEffect(() => {
    if (stage !== "back" || !came) return;
    glad.set(true);
    if (reduced) return;
    cheered.set(0);
    cheered.set(withTiming(CHEER_MS, { duration: CHEER_MS, ...LINEAR }));
  }, [stage, came, reduced, glad, cheered]);
  // The pull took: where letting go refreshes on Android, as it refreshes on the iPhone.
  useAnimatedReaction(
    () => armed.get() || away,
    (now, before) => {
      if (!now || before || reduced) return;
      caught.set(0);
      caught.set(withTiming(CAUGHT_MS, { duration: CAUGHT_MS, ...LINEAR }));
    },
  );
  // How far the page is pulled: a list that only scrolls has nothing here worked out again.
  const down = useDerivedValue(() => Math.max(0, -y.get()));
  // It stays glad down to the page's rest, or until a finger pulls again.
  useAnimatedReaction(
    () => down.get() < 3 || (stage === "rest" && held.get()),
    (over) => {
      if (over) glad.set(false);
    },
  );

  const moment = useDerivedValue((): PullMoment => {
    const has = held.get();
    return {
      away: away || (armed.get() && !has),
      held: has,
      glad: glad.get(),
      caught: caught.get(),
      cheered: cheered.get(),
      aloft: aloft.get(),
      aside: finger.get() - width / 2,
    };
  });
  const shown = useAnimatedStyle(() => ({ opacity: pullShown(down.get()) }));
  const goes = useAnimatedStyle(() => ({ transform: [{ translateY: OVER + cloudAt(down.get(), aloft.get()) }] }));

  const tile = Math.round(BODY / agentLayout(1, look.accessory !== undefined && look.accessory !== "none").inner);
  const bodyGoes = useAnimatedStyle(() => {
    const { up, squash } = bodyAt(moment.get());
    const { wide, tall } = pressed(squash);
    return {
      transform: [{ translateY: HEAD + feetAt(down.get()) - up - tile }, { scaleX: wide }, { scaleY: tall }],
    };
  });
  return (
    <Animated.View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.room, FROM_LEFT, { top: bar - OVER }, shown]}
    >
      {stage === "rest" || reduced ? null : <Wind blowing={away} width={width} />}
      <Animated.View style={[styles.out, goes]}>
        <View style={styles.window}>
          <Animated.View style={[styles.body, { left: (width - tile) / 2, width: tile, height: tile }, bodyGoes]}>
            <Faces look={look} tile={tile} moment={moment} />
          </Animated.View>
        </View>
        {PixelPictureView ? (
          <PixelPictureView picture={cloud} style={[styles.cloud, CLOUD, { left: (width - CLOUD.width) / 2 }]} />
        ) : null}
      </Animated.View>
    </Animated.View>
  );
});

/** Its faces side by side in a strip behind a window one of them wide. The first is drawn alone, the others follow. */
function Faces({ look, tile, moment }: { look: AgentLookInput; tile: number; moment: DerivedValue<PullMoment> }) {
  const dark = useTheme().scheme === "dark";
  const px = PixelRatio.get();
  const { color, eyes, accessory } = look;
  const name = `pull|${drawnKey(color)}|${eyes}|${accessory ?? ""}|${tile}|${dark}|${px}`;
  const draw = useCallback(
    (face: number) =>
      keepStill(`${name}|${face}`, tile, tile, px, () =>
        agentFrame({ color, eyes, accessory }, tile, "idle", STILL_T, 0, true, undefined, undefined, dark, {
          px,
          pose: facePose(face),
        }),
      ),
    [name, tile, px, color, eyes, accessory, dark],
  );
  const drawn = useDrawn(name, draw);
  const goes = useAnimatedStyle(() => ({
    transform: [{ translateX: drawn === FACES ? -tile * faceAt(moment.get()) : 0 }],
  }));
  if (!StaticAvatarView || drawn === 0) return null;
  const Still = StaticAvatarView;
  const faces = drawn === FACES ? Array.from({ length: FACES }, (_, face) => face) : [AHEAD];
  return (
    <Animated.View style={[styles.strip, { width: tile * faces.length }, goes]}>
      {faces.map((face) => (
        <Still key={face} avatarKey={`${name}|${face}`} style={{ width: tile, height: tile }} />
      ))}
    </Animated.View>
  );
}

/** How many of the faces called `name` are drawn: the one that looks ahead, then all of them, one at each free moment. */
function useDrawn(name: string, draw: (face: number) => boolean): number {
  const [has, setHas] = useState({ name, count: 0 });
  useEffect(() => {
    const left = Array.from({ length: FACES }, (_, face) => face).filter((face) => face !== AHEAD);
    let next = AHEAD;
    const step = () => {
      if (!draw(next)) return;
      if (next === AHEAD) setHas({ name, count: 1 });
      const after = left.shift();
      if (after === undefined) return setHas({ name, count: FACES });
      next = after;
      cancel = whenFree(step);
    };
    let cancel = whenFree(step);
    return () => cancel();
  }, [name, draw]);
  return has.name === name ? has.count : 0;
}

/** What the wind carries past it, and the sky's own clouds going by with it for as long as it blows. */
function Wind({ blowing, width }: { blowing: boolean; width: number }) {
  const look = useSkyLook();
  const moving = useSkyMoves();
  const strength = useSharedValue(0);
  const marks = useMemo(() => placesOn(WIND_MARKS, width), [width]);
  useEffect(() => {
    strength.set(withTiming(blowing ? 1 : 0, WIND_IN));
    if (!blowing || !moving) return;
    blowSky(true);
    return () => blowSky(false);
  }, [blowing, moving, strength]);
  const seen = useAnimatedStyle(() => ({ opacity: strength.get() }));
  return (
    <Animated.View style={[StyleSheet.absoluteFill, seen]}>
      {marks.map((place) => (
        <SkyCloud
          key={`${place.x} ${place.y}`}
          place={place}
          look={look}
          width={width}
          top={OVER + place.y}
          moving={moving}
        />
      ))}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  room: { position: "absolute", left: 0, right: 0, height: ROOM },
  out: { position: "absolute", top: 0, left: 0, right: 0, height: CLOUD.height },
  window: { position: "absolute", top: -HEAD, left: 0, right: 0, height: HEAD + DEEP, overflow: "hidden" },
  body: { position: "absolute", top: 0, overflow: "hidden", transformOrigin: "50% 100%" },
  cloud: { position: "absolute", top: 0 },
  strip: { flexDirection: "row" },
});
