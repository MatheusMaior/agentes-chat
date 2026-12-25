import { memo, useContext, useMemo } from "react";
import { StyleSheet, useWindowDimensions } from "react-native";
import Animated, {
  type AnimatedRef,
  type SharedValue,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import { haptics, TabFoot, useReducedMotion } from "@/ui";
import { usePullPastEnd } from "../chat/ChatPeek";
import { armedAfter, PEEK_SIZE } from "../chat/peek";
import { AgentFace } from "../shared/Face";
import { TEAM_PEEK_GAP, teamFacePose, teamPeekSpan, teamRow } from "./team-peek";

/** The tap as the last face arrives: once per pull, from the UI thread. */
const tap = () => haptics.light();

/**
 * The end of Chats (iOS, `LargeTitleScreen`'s `pastEnd`): pulled past its last row, the team peeks up from behind
 * the search's field at the foot, wherever the field is (in a wide window, the tab bar), the right hand in the middle
 * first, the others out from it, looking up at the person; the phone taps once as the last one arrives, and they go
 * back down with the bounce. The conversation's peek (`ChatPeek`) with a row of faces: the same pull read on the UI
 * thread, the same numbers, transform and opacity only, still frames, no touch.
 *
 * `agents`: who peeks (`teamPeekers`), their ids joined by spaces, so the row is drawn again only for another team.
 */
export const TeamPeek = memo(function TeamPeek({
  scroll,
  agents,
}: {
  scroll: AnimatedRef<Animated.ScrollView>;
  agents: string;
}) {
  const foot = useContext(TabFoot);
  const { width } = useWindowDimensions();
  // Across the screen on the tab bar; on the field of our bar, as many faces as its straight top holds.
  const span = teamPeekSpan(width, foot?.bar !== undefined);
  const row = useMemo(() => teamRow(agents ? agents.split(" ").slice(0, span.faces) : []), [agents, span.faces]);
  const pull = usePullPastEnd(scroll, row.length > 0);
  const reduced = useReducedMotion();
  const safe = useSafeAreaInsets();
  // A list read down to its end has the places aside and the field on their line (`FootBar.lift`): the edge the faces
  // come up from goes there with it.
  const inPlace = useSharedValue(0);
  const lift = foot?.bar?.lift ?? inPlace;
  const rides = useAnimatedStyle(() => ({ transform: [{ translateY: -lift.get() }] }), [lift]);
  const armed = useSharedValue(false);
  // On the frame the pull crosses the line, nothing else leaves the UI thread.
  useAnimatedReaction(
    () => pull.get(),
    (now) => {
      const was = armed.get();
      const next = armedAfter(was, now);
      if (next === was) return;
      armed.set(next);
      if (next) scheduleOnRN(tap);
    },
  );
  if (row.length === 0) return null;
  const lastRank = Math.max(...row.map((f) => f.rank));
  return (
    <Animated.View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      // Its bottom edge is the top of what stands at the foot: the field's, or the tab bar's with the work line's strip
      // on it, both of which the safe area and the foot add up to with the field in its place. Below it, cut. Its
      // sides: the screen's, or the field's (`teamPeekSpan`).
      style={[styles.box, { left: span.left, right: span.right, bottom: safe.bottom + (foot?.height ?? 0) }, rides]}
    >
      {row.map((f) => (
        <TeamFace key={f.id} agentId={f.id} pull={pull} rank={f.rank} lastRank={lastRank} reduced={reduced} />
      ))}
    </Animated.View>
  );
});

function TeamFace({
  agentId,
  pull,
  rank,
  lastRank,
  reduced,
}: {
  agentId: string;
  pull: SharedValue<number>;
  rank: number;
  lastRank: number;
  reduced: boolean;
}) {
  const style = useAnimatedStyle(() => {
    const pose = teamFacePose(pull.get(), rank, lastRank, reduced);
    return { opacity: pose.opacity, transform: [{ translateY: pose.y }] };
  }, [rank, lastRank, reduced]);
  return (
    <Animated.View style={style}>
      <AgentFace agentId={agentId} size={PEEK_SIZE} live={false} framed={false} gaze="up" />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  // A row, centered between its sides, as tall as a face; what is below its bottom edge is cut, so the faces come up
  // from behind the bar.
  box: {
    position: "absolute",
    height: PEEK_SIZE,
    flexDirection: "row",
    justifyContent: "center",
    gap: TEAM_PEEK_GAP,
    overflow: "hidden",
  },
});
