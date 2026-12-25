import { memo, type ReactNode, useMemo } from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import Animated, { useAnimatedStyle } from "react-native-reanimated";
import { cloudSize, FROM_LEFT, SKY_CELL, SkyCloud, SkyField, SkyStars, useSkyLook, useSkyMoves } from "@/sky/PixelSky";
import {
  BAR_CLOUDS,
  barCloudAt,
  depthShift,
  FOLDED_CLOUDS,
  FOLDS,
  placesOn,
  SKY_CLOUDS,
  SKY_FOOT,
  SKY_HEAD,
  SKY_MELT,
  type SkyPlace,
  smooth,
  uncovered,
} from "@/sky/pixel-sky";
import type { ArtPlace } from "@/ui";
import { BAR_FADE } from "@/ui/bar-fade";
import { useContentWidth } from "@/ui/pane";
import { useReducedMotion } from "@/ui/theme";
import { useTellsSky } from "../launch/fold";

/** As much of the screen's height as a pull ever uncovers, which stands drawn over the bar. */
const PULLED_OPEN = 0.36;
const DEPTHS = ["far", "mid", "near"] as const;

/**
 * The sky behind Conversas' bar and the right hand's field: a field that goes with the page and melts under it, with
 * clouds at three depths that a pull and the scroll leave behind one another. Pulled down, more of the sky comes from
 * over the screen. The home draws again at every message and step, and none of this with it. As the app opens, the
 * whole screen's sky folds into this one (`LaunchSplash`).
 */
export const HomeSky = memo(function HomeSky({ at }: { at: ArtPlace }) {
  const root = useTellsSky(at);
  const look = useSkyLook();
  const moving = useSkyMoves();
  const width = useContentWidth();
  const pull = PULLED_OPEN * useWindowDimensions().height;
  // Drawn for a header as tall as it usually is, and moved by what it measures.
  const tall = pull + at.bar + SKY_HEAD + SKY_FOOT;
  const clouds = useMemo(
    () => placesOn(SKY_CLOUDS, width).filter((place) => uncovered(place, SKY_CELL, at.bar, pull)),
    [width, at.bar, pull],
  );
  return (
    <View
      ref={root}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[StyleSheet.absoluteFill, FROM_LEFT]}
    >
      <SkyField look={look} width={width} height={tall} melt={SKY_MELT} style={styles.field} />
      {DEPTHS.map((depth) => (
        <Layer key={depth} at={at} depth={depth} over={pull}>
          {depth === "far" && look.hour === "dusk" ? (
            <SkyStars look={look} width={width} height={tall} melt={SKY_MELT} />
          ) : (
            clouds
              .filter((place) => place.depth === depth)
              .map((place) => (
                <SkyCloud
                  key={`${place.x} ${place.y}`}
                  place={place}
                  look={look}
                  width={width}
                  top={pull + at.bar + place.y}
                  moving={moving}
                />
              ))
          )}
        </Layer>
      ))}
    </View>
  );
});

/** What stands at one depth, the size of the sky itself, moved off the page by how far it is. */
function Layer({
  at,
  depth,
  over,
  children,
}: {
  at: ArtPlace;
  depth: SkyPlace["depth"];
  over: number;
  children: ReactNode;
}) {
  const reduced = useReducedMotion();
  const { y } = at;
  const away = useAnimatedStyle(() => ({ transform: [{ translateY: reduced ? 0 : depthShift(depth, y.value) }] }));
  return <Animated.View style={[styles.layer, { top: -over }, away]}>{children}</Animated.View>;
}

/** Over how much of its foot the bar's own sky melts, and how much deeper than the header's it is there. */
const BAR_MELT = 26;
const BAR_LIFT = 34;
/** How much of the bar's sky stands over the screen while it is still on its way up with the header's. */
const BAR_OVER = 96;

/**
 * What Conversas' bar stands on once the list goes under it: the sky's own foot, which the header's comes up to and
 * stops at. Its clouds go up with the list, far slower than it, and come in again from under the bar.
 */
export const HomeSkyBar = memo(function HomeSkyBar({ at }: { at: ArtPlace }) {
  const look = useSkyLook();
  const moving = useSkyMoves();
  const width = useContentWidth();
  const { y, head, bar } = at;
  const clouds = useMemo(
    () => placesOn(BAR_CLOUDS, width).filter((place) => look.hour === "day" || place.depth !== "far"),
    [width, look.hour],
  );
  const folds = useAnimatedStyle(() => {
    const gone = Math.max(0, y.value);
    return {
      opacity: smooth(FOLDS.from, FOLDS.to, gone),
      transform: [{ translateY: Math.max(0, head.value + SKY_FOOT - BAR_FADE - gone) }],
    };
  });
  const height = BAR_OVER + bar + BAR_FADE;
  return (
    <Animated.View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.bar, FROM_LEFT, { height }, folds]}
    >
      <SkyField look={look} width={width} height={height} melt={BAR_MELT} lift={BAR_LIFT} style={styles.barField} />
      {clouds.map((place) => (
        <BarCloud key={`${place.x} ${place.y}`} at={at} place={place}>
          <SkyCloud place={place} look={look} width={width} top={0} moving={moving} />
        </BarCloud>
      ))}
    </Animated.View>
  );
});

/** Over how many points a cloud comes in at the bar's foot. */
const COMES_IN = 30;
/** The least a cloud in the bar goes at once, in points: under it there is nothing to see, and every step is work. */
const STEP = 0.5;

function BarCloud({ at, place, children }: { at: ArtPlace; place: SkyPlace & { up: number }; children: ReactNode }) {
  const reduced = useReducedMotion();
  const { y, bar } = at;
  const tall = cloudSize(place.shape).height;
  const goes = useAnimatedStyle(() => {
    const top = barCloudAt(place, tall, bar, reduced ? 0 : y.value);
    return {
      opacity: smooth(FOLDED_CLOUDS.from, FOLDED_CLOUDS.to, y.value) * Math.min(1, Math.max(0, (bar - top) / COMES_IN)),
      transform: [{ translateY: Math.round(top / STEP) * STEP }],
    };
  });
  return <Animated.View style={[styles.barCloud, { height: tall }, goes]}>{children}</Animated.View>;
}

const styles = StyleSheet.create({
  field: { bottom: -SKY_FOOT },
  layer: { position: "absolute", left: 0, right: 0, bottom: -SKY_FOOT },
  bar: { position: "absolute", top: -BAR_OVER, left: 0, right: 0 },
  barField: { bottom: 0 },
  barCloud: { position: "absolute", top: BAR_OVER, left: 0, right: 0 },
});
