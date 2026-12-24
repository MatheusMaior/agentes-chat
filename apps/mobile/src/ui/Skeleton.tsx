import { type ReactNode, useEffect, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import Animated, {
  Easing,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { useLivePaused } from "@/agent/live";
import { useDrawingClock } from "@/sky/clock";
import { GAP, LIST_ROW, ROOMY_ROW, SIDE } from "./list-row";
import { SCREEN_X } from "./rhythm";
import { useReducedMotion, useTheme } from "./theme";

/**
 * The shape of a list while it loads: rows with the avatar's square and two bars where the name and the preview
 * go, pulsing softly together. A list that loads this way changes nothing when the data lands (the rows are the
 * same height), where a spinner or the word "Loading" left a blank page. With reduced motion the bars stay still.
 */
export function SkeletonRow({
  name = 42,
  preview = 80,
  roomy = false,
}: {
  name?: number;
  preview?: number;
  roomy?: boolean;
}) {
  const size = roomy ? ROOMY_ROW : LIST_ROW;
  const { colors } = useTheme();
  const pulse = usePulse();
  const bone = { backgroundColor: colors.plate };
  return (
    <Animated.View
      style={[styles.row, size.row, pulse]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <View style={[size.portrait, bone]} />
      <View style={styles.tx}>
        <View style={[styles.line, styles.name, bone, { width: `${name}%` }]} />
        <View style={[styles.line, styles.preview, bone, { width: `${preview}%` }]} />
      </View>
    </Animated.View>
  );
}

/** A few rows of a list, as `SkeletonRow`, each a little different so it reads as a list and not a pattern. */
export function SkeletonList({ rows = 4, roomy = false }: { rows?: number; roomy?: boolean }) {
  return (
    <View>
      {SHAPES.slice(0, rows).map((s, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: fixed shapes, never reordered
        <SkeletonRow key={i} name={s[0]} preview={s[1]} roomy={roomy} />
      ))}
    </View>
  );
}

/** How long the stand-in rows take to fade away once the real ones are in. */
const SKELETON_OUT = 220;

/**
 * A list's first load, so its rows can arrive over the stand-ins instead of replacing them at once. `skeleton`: the
 * stand-ins still show (loading, or fading away over the rows); `landing`: the data just came, for as long as the
 * stand-ins fade, which is when the rows mounting play their arrival. A refetch never loads again, so it plays
 * nothing; a screen that opens with its data, or a phone asked for less motion, has no arrival at all.
 */
export function useFirstLoad(loading: boolean): { skeleton: boolean; landing: boolean } {
  const reduced = useReducedMotion();
  const [phase, setPhase] = useState<"loading" | "landing" | "done">(loading ? "loading" : "done");
  // Told while rendering, so the rows' very first render already knows they arrive.
  let now = phase;
  if (loading) now = "loading";
  else if (phase === "loading") now = reduced ? "done" : "landing";
  if (now !== phase) setPhase(now);
  useEffect(() => {
    if (phase !== "landing") return;
    const timer = setTimeout(() => setPhase("done"), SKELETON_OUT);
    return () => clearTimeout(timer);
  }, [phase]);
  return { skeleton: now !== "done", landing: now === "landing" };
}

/**
 * The stand-ins of a list around its first load: in the list's place while it loads, then (`leaving`) lifted over
 * the rows that took that place and faded away, so the rows come in under them and nothing is swapped. Put it first
 * in the box that holds the rows, and take it out when `useFirstLoad` says the stand-ins are gone.
 */
export function SkeletonOver({ leaving, children }: { leaving: boolean; children: ReactNode }) {
  const k = useSharedValue(1);
  useEffect(() => {
    if (leaving) k.set(withTiming(0, { duration: SKELETON_OUT }));
  }, [k, leaving]);
  const look = useAnimatedStyle(() => ({ opacity: k.get() }));
  return (
    <Animated.View
      pointerEvents={leaving ? "none" : "auto"}
      style={[leaving && styles.over, look]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {children}
    </Animated.View>
  );
}

/** A kept list shows it is loading after this long: a quick switch never blinks. As the web's skeletons wait. */
const REFRESH_DELAY_MS = 150;

/**
 * A list kept on screen while its next tab or filter loads (`busy`: the query's `isPlaceholderData`): after 150 ms
 * what it held dims and a thin bar pulses along its top (on Android Material's linear progress indicator sweeps across
 * it), so the switch answers at once and nothing moves when the rows land. Every tabbed or filtered list loads this
 * way, as on the web; its first load is `SkeletonList`.
 */
export function Refreshing({ busy, label, children }: { busy: boolean; label: string; children: ReactNode }) {
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!busy) {
      setShown(false);
      return;
    }
    const timer = setTimeout(() => setShown(true), REFRESH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [busy]);
  const dim = useSharedValue(1);
  useEffect(() => {
    const to = shown ? 0.5 : 1;
    dim.set(reduced ? to : withTiming(to, { duration: 150 }));
  }, [dim, shown, reduced]);
  const look = useAnimatedStyle(() => ({ opacity: dim.get() }));
  return (
    <View accessibilityState={{ busy }}>
      <Animated.View style={look}>{children}</Animated.View>
      {shown ? <RefreshBar color={colors.ink} label={label} /> : null}
    </View>
  );
}

function RefreshBar({ color, label }: { color: string; label: string }) {
  return Platform.OS === "android" ? (
    <MaterialProgress color={color} label={label} />
  ) : (
    <PulseBar color={color} label={label} />
  );
}

function PulseBar({ color, label }: { color: string; label: string }) {
  const pulse = usePulse();
  return (
    <Animated.View
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      style={[styles.bar, { backgroundColor: color }, pulse]}
    />
  );
}

/**
 * Android's bar: Material 3's indeterminate linear progress indicator (ProgressIndicator.kt,
 * LinearProgressIndicatorTokens), the screen's whole width. A 4dp track in the tonal fill (its secondary container) and
 * two lines in `color` sweeping across it with round ends, 4dp of gap between a line and the track. One cycle is
 * 1750 ms: the first line's head runs 0–1000 ms and its tail 250–1250 ms, the second's head 650–1500 ms and its tail
 * 900–1750 ms, each on the emphasized accelerate curve.
 */
const SWEEP_MS = 1750;
/** Each end's [delay, duration] in the cycle (ms). */
const SWEEP_LINES = [
  { head: [0, 1000], tail: [250, 1000] },
  { head: [650, 850], tail: [900, 850] },
] as const;
const SWEEP_EASE = Easing.bezierFn(0.3, 0, 0.8, 0.15);
const SWEEP_THICK = 4;
const SWEEP_GAP = 4;
/** With less motion asked for, the sweep stands still at this moment of its cycle: a line part way across. */
const SWEEP_STILL_AT = 1000;

function MaterialProgress({ color, label }: { color: string; label: string }) {
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const paused = useLivePaused();
  const clock = useDrawingClock(!reduced && !paused);
  const width = useSharedValue(0);
  const track = colors.tonal;
  // Five pieces in the order Material draws them: the track after line 1, line 1, the track between, line 2, the
  // track before it. Each is a fraction of the width [from, to], or nothing.
  const afterFirst = useSweepPiece(clock, width, reduced, 0);
  const first = useSweepPiece(clock, width, reduced, 1);
  const between = useSweepPiece(clock, width, reduced, 2);
  const second = useSweepPiece(clock, width, reduced, 3);
  const beforeSecond = useSweepPiece(clock, width, reduced, 4);
  return (
    <View
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      onLayout={(e) => width.set(e.nativeEvent.layout.width)}
      style={styles.sweep}
    >
      <Animated.View style={[styles.piece, { backgroundColor: track }, afterFirst]} />
      <Animated.View style={[styles.piece, { backgroundColor: color }, first]} />
      <Animated.View style={[styles.piece, { backgroundColor: track }, between]} />
      <Animated.View style={[styles.piece, { backgroundColor: color }, second]} />
      <Animated.View style={[styles.piece, { backgroundColor: track }, beforeSecond]} />
    </View>
  );
}

/** One piece of the sweep (`piece`: its place in Material's drawing order) as a round-ended bar. */
function useSweepPiece(clock: SharedValue<number>, width: SharedValue<number>, reduced: boolean, piece: number) {
  return useAnimatedStyle(() => {
    const w = width.get();
    const at = reduced ? SWEEP_STILL_AT : clock.get() % SWEEP_MS;
    // Where one end is along the bar (0–1): still before its delay, eased across its duration, then held at the end.
    const run = (end: readonly [number, number]) => {
      const x = (at - end[0]) / end[1];
      return x <= 0 ? 0 : x >= 1 ? 1 : SWEEP_EASE(x);
    };
    const [one, two] = SWEEP_LINES;
    const head1 = run(one.head);
    const tail1 = run(one.tail);
    const head2 = run(two.head);
    const tail2 = run(two.tail);
    // The gap as a fraction of the width: round ends reach half the line's thickness past each end.
    const gap = w > 0 ? (SWEEP_GAP + SWEEP_THICK) / w : 1;
    // The track starts a gap after a line's head (from the bar's start before the line moves) and ends a gap before a
    // line's tail (at the bar's end once the line is gone).
    const after = (end: number) => (end > 0 ? end + gap : 0);
    const before = (end: number) => (end < 1 ? end - gap : 1);
    let span: [number, number] | null = null;
    if (piece === 0 && head1 < 1 - gap) span = [after(head1), 1];
    else if (piece === 1 && head1 - tail1 > 0) span = [tail1, head1];
    else if (piece === 2 && tail1 > gap) span = [after(head2), before(tail1)];
    else if (piece === 3 && head2 - tail2 > 0) span = [tail2, head2];
    else if (piece === 4 && tail2 > gap) span = [0, before(tail2)];
    if (!span || w <= 0) return { opacity: 0, left: 0, width: 0 };
    // Drawn as Material draws a round-ended line: its ends kept half a thickness inside the bar, the caps around them.
    const cap = SWEEP_THICK / 2;
    const clamp = (v: number) => Math.min(w - cap, Math.max(cap, v));
    const from = clamp(Math.min(span[0], span[1]) * w);
    const to = clamp(Math.max(span[0], span[1]) * w);
    return { opacity: 1, left: from - cap, width: to - from + SWEEP_THICK };
  });
}

/** Row shapes: the name's and the preview's widths, in percent of the text column. */
const SHAPES: [number, number][] = [
  [42, 80],
  [55, 70],
  [38, 86],
  [60, 64],
  [48, 75],
  [34, 78],
];

/** Half a pulse: down to its low in this long, back up in as long. */
const PULSE_HALF_MS = 700;
const PULSE_EASE = Easing.inOut(Easing.quad);

/**
 * The soft pulse every bone shares: 1 → 0.55 → 1 over 1.4 s, still with reduced motion. Off screen (`LivePause`) its
 * time stops where it was, and it carries on from there when it shows again.
 */
export function usePulse() {
  const reduced = useReducedMotion();
  const paused = useLivePaused();
  const clock = useDrawingClock(!reduced && !paused);
  return useAnimatedStyle(() => {
    if (reduced) return { opacity: 0.8 };
    const at = clock.get() % (2 * PULSE_HALF_MS);
    const down = at < PULSE_HALF_MS;
    const e = PULSE_EASE((down ? at : at - PULSE_HALF_MS) / PULSE_HALF_MS);
    return { opacity: down ? 1 - 0.45 * e : 0.55 + 0.45 * e };
  });
}

const styles = StyleSheet.create({
  // Over the rows, from the top of their box: the stand-ins take no room while they fade.
  over: { position: "absolute", top: 0, left: 0, right: 0 },
  // Over the kept list's top edge, taking no room: the list doesn't move when it comes or goes.
  bar: { position: "absolute", top: 0, left: SCREEN_X, right: SCREEN_X, height: 2, borderRadius: 1 },
  // Android's: the same place, the whole width, Material's 4dp.
  sweep: { position: "absolute", top: 0, left: 0, right: 0, height: SWEEP_THICK },
  piece: { position: "absolute", top: 0, height: SWEEP_THICK, borderRadius: SWEEP_THICK / 2 },
  // The same box as `ListRow`: 16 at the sides, the 48 avatar, 12 to the text, 72 tall.
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: GAP,
    paddingHorizontal: SIDE,
  },
  tx: { flex: 1, minWidth: 0, gap: 8 },
  line: { borderRadius: 6 },
  // Where the 17-point name and the 15-point preview sit.
  name: { height: 14 },
  preview: { height: 12 },
});
