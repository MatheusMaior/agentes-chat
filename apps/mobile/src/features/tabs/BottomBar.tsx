import { useIsFocused } from "expo-router";
import { memo, useEffect } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { useAnimatedStyle } from "react-native-reanimated";
import { PERF_BENCH } from "@/lib/perf-bench";
import { onPlaceAsked } from "../links/place-asked";
import { stage } from "../preview/stage";
import { useOrgId } from "../shared/hooks";
import { BarField } from "./BarField";
import { BarPlaces } from "./BarPlaces";
import { BAR, type BarParts } from "./bar";
import { type BarControl, useBarState } from "./control";
import { SearchLayer } from "./SearchLayer";
import type { BarMotion } from "./use-bar-motion";

export interface BottomBarProps {
  control: BarControl;
  motion: BarMotion;
  parts: BarParts;
  glass: boolean;
  /** Unread conversations, and what waits on you: a dot on their places. */
  chats: number;
  waiting: number;
}

/**
 * The bar at the foot of the phone's tabs (ADR 0035, addendum of 2026-12-22), over them and moving with them: the
 * search's field over the four places. Reading down a list the places step aside and the field comes down to their
 * line; the search opens from the field, on the keyboard, over whatever place is in front. It draws over the tabs and
 * holds none of them, so nothing it does draws a root again.
 *
 * Its box is a native view at all times (`collapsable`): one that only lays out is none until it is a modal, and as
 * the search opened its children, the focused field among them, were moved into the new one, which took the keyboard
 * down on the iPhone.
 */
export const BottomBar = memo(function BottomBar({ control, motion, parts, glass, chats, waiting }: BottomBarProps) {
  const searching = useBarState(control, (s) => s.searching);
  const { lift } = motion;
  const rides = useAnimatedStyle(() => ({ transform: [{ translateY: -lift.get() }] }), [lift]);
  return (
    <View
      collapsable={false}
      pointerEvents="box-none"
      accessibilityViewIsModal={searching}
      style={StyleSheet.absoluteFill}
    >
      {searching ? <SearchLayer control={control} motion={motion} parts={parts} /> : null}
      <BarPlaces control={control} motion={motion} parts={parts} chats={chats} waiting={waiting} />
      <Animated.View pointerEvents="box-none" style={[styles.field, { bottom: parts.field }, rides]}>
        <BarField control={control} motion={motion} glass={glass} />
      </Animated.View>
      <SearchEnds control={control} />
    </View>
  );
});

/**
 * What puts the search away besides its ×, in a leaf that draws nothing: another workspace, and whatever goes to one of
 * the places by its name. A screen opened from it leaves it as it was, to come back to, its keyboard down.
 */
function SearchEnds({ control }: { control: BarControl }) {
  const focused = useIsFocused();
  const orgId = useOrgId();
  useEffect(() => {
    if (!focused) control.field.get()?.blur();
  }, [focused, control]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the workspace is what ends it
  useEffect(() => () => control.close(), [orgId, control]);
  useEffect(() => onPlaceAsked(control.linked), [control]);
  // A measuring build's preview types and leaves the search with nobody at the screen.
  useEffect(() => {
    if (!PERF_BENCH) return;
    stage.search = {
      focus: () => control.field.get()?.focus(),
      type: control.type,
      cancel: control.close,
    };
    return () => {
      stage.search = null;
    };
  }, [control]);
  return null;
}

const styles = StyleSheet.create({
  field: { position: "absolute", left: BAR.side, right: BAR.side },
});
