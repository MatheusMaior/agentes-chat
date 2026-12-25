import { LinearGradient } from "expo-linear-gradient";
import { useIsFocused } from "expo-router";
import { memo, useEffect, useMemo, useRef } from "react";
import { type NativeScrollEvent, type NativeSyntheticEvent, StyleSheet, View } from "react-native";
import Animated, { type AnimatedRef, useAnimatedStyle, useEvent, useSharedValue } from "react-native-reanimated";
import { useListEvents } from "./list-events";
import { withAlpha } from "./palette";
import type { FootBar } from "./tab-foot";

/**
 * Tells our bar how the root's list moves (`FootBar`) while the root is in front: on the UI thread, from the list's own
 * scroll events, so nothing renders as it scrolls. A leaf that draws nothing: a change of tab renders it alone.
 * `header` is how far under its top the list rests, `under` the room at the list's end that is not its content's.
 */
export function FootFollow({
  bar,
  list,
  header,
  under,
}: {
  bar: FootBar;
  list: AnimatedRef<Animated.ScrollView>;
  header: number;
  under: number;
}) {
  const focused = useIsFocused();
  const rest = useRef(header);
  const top = useSharedValue(header);
  const foot = useSharedValue(under);
  useEffect(() => {
    rest.current = header;
    top.set(header);
    foot.set(under);
  }, [header, under, top, foot]);
  const { list: at, onTop } = bar;
  const handler = useEvent<NativeSyntheticEvent<NativeScrollEvent>>(
    (e) => {
      "worklet";
      const from = top.get();
      at.set({
        y: e.contentOffset.y + from,
        end: e.contentSize.height + foot.get() + from - e.layoutMeasurement.height,
      });
    },
    ["onScroll"],
  );
  useEffect(() => {
    if (focused) return onTop(() => list.current?.scrollTo({ y: -rest.current, animated: true }));
  }, [focused, onTop, list]);
  useListEvents(list, handler, focused);
  return null;
}

/** The ground's color goes on this far under it, for when it rides up over the keyboard. */
const DEEP = 600;

/**
 * What our bar stands on over a root's list: the page's color, coming in over the list's foot, so the rows dissolve on
 * their way under it instead of passing sharp between its parts. It goes where the bar goes (`FootBar.lift`).
 */
export const FootGround = memo(function FootGround({ bar, color }: { bar: FootBar; color: string }) {
  const { lift, ground } = bar;
  const colors = useMemo(() => ground.alphas.map((alpha) => withAlpha(color, alpha)), [ground, color]);
  const moved = useAnimatedStyle(() => ({ transform: [{ translateY: -lift.get() }] }), [lift]);
  return (
    <Animated.View pointerEvents="none" style={[styles.ground, { height: ground.height }, moved]}>
      <LinearGradient
        colors={colors as [string, string, ...string[]]}
        locations={ground.locations as [number, number, ...number[]]}
        style={StyleSheet.absoluteFill}
      />
      <View style={[styles.deep, { backgroundColor: color }]} />
    </Animated.View>
  );
});

const styles = StyleSheet.create({
  ground: { position: "absolute", left: 0, right: 0, bottom: 0 },
  deep: { position: "absolute", left: 0, right: 0, top: "100%", height: DEEP },
});
