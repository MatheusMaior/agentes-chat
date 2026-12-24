import {
  AGENT_ARROW,
  type CountedPointer,
  CURSOR_IDLE_MS,
  CURSOR_MARKS,
  CURSOR_REST_OPACITY,
  type CursorLook,
  type CursorMarkKind,
  type CursorSpot,
  captchaSolvingSince,
  cursorLook,
  cursorSolves,
  desktopPointerOf,
  glideMs,
  glidePoint,
  glideStart,
  nextPointer,
  pixelCells,
  pointerInView,
  useCaptchaFor,
} from "@agenteschat/client";
import { useSeat } from "@agenteschat/client/lib/seat-context";
import { actionTone } from "@agenteschat/ui/agent/engine";
import { memo, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import Animated, {
  Easing,
  type SharedValue,
  useAnimatedReaction,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import Svg, { G, Rect } from "react-native-svg";
import { scheduleOnRN } from "react-native-worklets";
import { Text, useReducedMotion } from "@/ui";
import { AgentFace } from "../shared/Face";
import { useConnection } from "../shared/hooks";
import { type PointerBox, pointerStep } from "./agent-pointer";

/** A site is a light page in both themes, so the arrow's edge and the bubble's are light on it too. */
const PAPER = "#ffffff";
const SHADOW = "#0a1428";
/** The hard shadow's offset, in the grids' pixels of one point each (the web's 1 px). */
const DROP = 1;
const RING = 22;
const RING_MS = 500;
const FADE_MS = 600;
/** The widget outline's distance out from the widget, and how far its ring travels (the web's `.brw-cur-solve`). */
const SOLVE_GAP = 5;
const SOLVE_RING = 10;
const SOLVE_BEAT_MS = 1600;

/**
 * Where the agent's pointer last went on its desktop (ADR 0062): the server sends it to whoever has the screen open,
 * and its last one as the screen's stream opens, before the picture shows, so this listens from the start. `n`
 * counts its gestures.
 */
function useDesktopPointer(agentId: string): CountedPointer | null {
  const connection = useConnection();
  const shared = useSeat(agentId) !== undefined;
  const [pointer, setPointer] = useState<CountedPointer | null>(null);
  useEffect(() => {
    setPointer(null);
    if (!connection) return;
    return connection.onUserEvent((event) => {
      const to = desktopPointerOf(event, agentId, shared);
      if (to) setPointer((was) => nextPointer(was, to));
    });
  }, [connection, agentId, shared]);
  return pointer;
}

/** A ring around the point a click landed on, `k` of the way out: it grows and fades, gone at 1. */
function ringLook(k: number, at: CursorSpot) {
  "worklet";
  return {
    opacity: k >= 1 ? 0 : 1 - k,
    transform: [{ translateX: at.x }, { translateY: at.y }, { scale: 0.35 + k }],
  };
}

/** A pixel grid of the cursor's (`AGENT_ARROW`, `CURSOR_MARKS`), one point a cell, with its hard shadow. */
export const Pixels = memo(function Pixels({ rows, tone }: { rows: readonly string[]; tone: string }) {
  const cells = pixelCells(rows);
  const [wide, tall] = [(rows[0]?.length ?? 0) + DROP, rows.length + DROP];
  return (
    <Svg width={wide} height={tall} viewBox={`0 0 ${wide} ${tall}`}>
      <G opacity={0.38}>
        {cells.map((c) => (
          <Rect key={`s${c.x}-${c.y}`} x={c.x + DROP} y={c.y + DROP} width={1.02} height={1.02} fill={SHADOW} />
        ))}
      </G>
      {cells.map((c) => (
        <Rect
          key={`${c.x}-${c.y}`}
          x={c.x}
          y={c.y}
          width={1.02}
          height={1.02}
          fill={c.kind === "edge" ? PAPER : tone}
          opacity={c.kind === "faint" ? 0.35 : 1}
        />
      ))}
    </Svg>
  );
});

/**
 * The gesture's mark beside the arrow's head, as the web's `.brw-cur__mark`: a blinking caret, chevrons sliding the
 * page's way, a spinner turning in quarter steps, an arrow on its way to a page (twice, then gone). Still with
 * reduced motion. Mounted again for each gesture, so each starts from its beginning.
 */
function Mark({ kind, turn, flip, tone }: { kind: CursorMarkKind; turn: number; flip: boolean; tone: string }) {
  const reduced = useReducedMotion();
  const k = useSharedValue(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: started once, as it mounts.
  useEffect(() => {
    if (reduced) return;
    const once = (ms: number, easing = Easing.out(Easing.quad)) => withTiming(1, { duration: ms, easing });
    const from0 = (to: number) => withSequence(withTiming(0, { duration: 0 }), to);
    if (kind === "caret")
      k.value = withRepeat(
        withSequence(withDelay(500, withTiming(1, { duration: 0 })), withDelay(500, withTiming(0, { duration: 0 }))),
        -1,
      );
    if (kind === "scroll") k.value = withRepeat(from0(once(800)), -1);
    if (kind === "spin") k.value = withRepeat(from0(once(800, Easing.steps(4, false))), -1);
    if (kind === "open") k.value = withRepeat(from0(once(600)), 2);
    if (kind === "shield")
      k.value = withRepeat(
        withSequence(
          withDelay(SOLVE_BEAT_MS / 2, withTiming(1, { duration: 0 })),
          withDelay(SOLVE_BEAT_MS / 2, withTiming(0, { duration: 0 })),
        ),
        -1,
      );
  }, []);
  const motion = useAnimatedStyle(() => {
    if (reduced) return {};
    const v = k.value;
    // In and out as it slides: full at a third of its way.
    const seen = v < 0.35 ? v / 0.35 : (1 - v) / 0.65;
    if (kind === "caret") return { opacity: 1 - v };
    if (kind === "shield") return { opacity: 1 - 0.45 * v };
    if (kind === "spin") return { transform: [{ rotate: `${v * 360}deg` }] };
    if (kind === "scroll") return { opacity: seen, transform: [{ translateY: -2 + 5 * v }] };
    return { opacity: seen, transform: [{ translateX: -2 + 5 * v }] };
  });
  const rows = CURSOR_MARKS[kind];
  const wide = rows[0]?.length ?? 0;
  return (
    <View style={[styles.mark, { left: flip ? -3 - wide : 12, transform: [{ rotate: `${turn}deg` }] }]}>
      <Animated.View style={motion}>
        <Pixels rows={rows} tone={tone} />
      </Animated.View>
    </View>
  );
}

type PointerProps = {
  agentId: string;
  name: string;
  color: string | undefined;
  view: Readonly<SharedValue<PointerBox>>;
  /** Since when an automatic verification of the agent's solves (`captchaSolvingSince`); null for none. */
  solving?: number | null;
};

/**
 * The widget an automatic verification solves, outlined a few points out as on the web: the agent's color between
 * paper edges, and a ring that keeps leaving it in steps (none with reduced motion). `box` is in the picture's
 * pixels, `size` the picture's.
 */
function SolveOutline({
  box,
  size,
  view,
  tone,
}: {
  box: NonNullable<CountedPointer["box"]>;
  size: { width: number; height: number };
  view: Readonly<SharedValue<PointerBox>>;
  tone: string;
}) {
  const reduced = useReducedMotion();
  const k = useSharedValue(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: started once, as it mounts.
  useEffect(() => {
    if (!reduced) k.value = withRepeat(withTiming(1, { duration: SOLVE_BEAT_MS, easing: Easing.steps(8, false) }), -1);
  }, []);
  const { x, y, width, height } = box;
  const around = (out: number) => {
    "worklet";
    const a = pointerInView({ x: x / size.width, y: y / size.height }, view.value);
    const b = pointerInView({ x: (x + width) / size.width, y: (y + height) / size.height }, view.value);
    return { left: a.x - out, top: a.y - out, width: b.x - a.x + 2 * out, height: b.y - a.y + 2 * out };
  };
  const outline = useAnimatedStyle(() => around(SOLVE_GAP));
  const ring = useAnimatedStyle(() => ({
    ...around(SOLVE_GAP + SOLVE_RING * k.value),
    opacity: reduced ? 0 : 0.8 * (1 - k.value),
  }));
  return (
    <>
      <Animated.View style={[styles.solve, styles.solveEdge, { borderColor: tone }, outline]} />
      <Animated.View style={[styles.solve, { borderColor: tone }, ring]} />
    </>
  );
}

/**
 * The agent's cursor over the picture of its page or its desktop (ADR 0040 §7.2), as the web's `AgentCursor`: the
 * pixel arrow in the agent's color, the system arrow's size, gliding on an arc to each point its computer says as the
 * gesture starts, a ring on a click (two on a double), held down while it drags, the gesture's mark beside its head,
 * and a bubble with its face and the gesture's few words in the person's language (its name once it rests), dimmed
 * where it rests after a quiet while.
 * `view` is how the box shows the picture (a desktop's camera, which a pinch or a pan moves, or a letterboxed page),
 * so the arrow follows the picture at its own fixed size. Null `pointer` draws nothing. Decoration: never touched,
 * skipped by screen readers, the steps under the picture already say what the agent does.
 */
export const AgentPointer = memo(function AgentPointer({
  agentId,
  name,
  color,
  pointer,
  view,
  solving = null,
}: PointerProps & { pointer: CountedPointer | null }) {
  const reduced = useReducedMotion();
  // While it solves the cursor stays at full strength: never dimmed to rest.
  const solves = pointer !== null && cursorSolves(pointer, solving);
  const solvesNow = useRef(solves);
  solvesNow.current = solves;
  const { t: say } = useTranslation();
  const from = useSharedValue<CursorSpot>({ x: 0, y: 0 });
  const to = useSharedValue<CursorSpot>({ x: 0, y: 0 });
  const t = useSharedValue(1);
  const ratio = useSharedValue(1);
  const seen = useSharedValue(0);
  const squash = useSharedValue(1);
  // Each ring's way out, 0 to 1 (at rest: gone).
  const ringA = useSharedValue(1);
  const ringB = useSharedValue(1);
  const placed = useRef(false);
  const [look, setLook] = useState<{ gesture: (CursorLook & { n: number }) | null; flip: boolean; lift: boolean }>({
    gesture: null,
    flip: false,
    lift: false,
  });
  const latest = useRef(pointer);
  latest.current = pointer;

  // A view's last pointer comes with its first picture, before the box is laid out: the name's side and height are
  // worked out again for each size the box takes, as a resting pointer stays until the next gesture.
  const relook = () => {
    const p = latest.current;
    if (!p) return;
    const { flip, lift } = pointerStep(p, view.value, Date.now());
    setLook((l) => (l.flip === flip && l.lift === lift ? l : { ...l, flip, lift }));
  };
  useAnimatedReaction(
    () => ({ w: view.value.boxWidth, h: view.value.boxHeight }),
    (box, was) => {
      if (was && box.w === was.w && box.h === was.h) return;
      scheduleOnRN(relook);
    },
  );

  const share = useDerivedValue(() => glidePoint(from.value, to.value, t.value, ratio.value));
  const cursor = useAnimatedStyle(() => {
    const at = pointerInView(share.value, view.value);
    return { opacity: seen.value, transform: [{ translateX: at.x }, { translateY: at.y }] };
  });
  const arrow = useAnimatedStyle(() => ({ transform: [{ scale: squash.value }] }));
  const ring0 = useAnimatedStyle(() => ringLook(ringA.value, pointerInView(to.value, view.value)));
  const ring1 = useAnimatedStyle(() => ringLook(ringB.value, pointerInView(to.value, view.value)));

  // biome-ignore lint/correctness/useExhaustiveDependencies: one run per gesture (`n`), reading the newest point.
  useEffect(() => {
    if (!pointer) {
      // Shown again later, it comes in from a little off its next point, as on its first gesture.
      placed.current = false;
      seen.value = 0;
      return;
    }
    const step = pointerStep(pointer, view.value, Date.now());
    const shape = pointer.height / pointer.width;
    if (step.rest) {
      placed.current = true;
      ratio.value = shape;
      from.value = step.to;
      to.value = step.to;
      t.value = 1;
      squash.value = 1;
      setLook({ gesture: null, flip: step.flip, lift: step.lift });
      seen.value = solvesNow.current ? 1 : CURSOR_REST_OPACITY;
      return;
    }
    const start = glideStart(placed.current ? glidePoint(from.value, to.value, t.value, ratio.value) : null, step.to);
    const timers: ReturnType<typeof setTimeout>[] = [];
    ratio.value = shape;
    setLook({ gesture: { ...step, n: pointer.n }, flip: step.flip, lift: step.lift });
    squash.value = step.held && !reduced ? withTiming(0.84, { duration: 90 }) : 1;
    const fadeIn = placed.current && !reduced;
    placed.current = true;
    const arrived = () => {
      if (step.presses > 0 && !reduced) {
        squash.value = withSequence(withTiming(0.84, { duration: 90 }), withDelay(50, withTiming(1, { duration: 90 })));
        const ring = (k: SharedValue<number>, delay: number) => {
          k.value = withDelay(
            delay,
            withSequence(
              withTiming(0, { duration: 0 }),
              withTiming(1, { duration: RING_MS, easing: Easing.steps(5, false) }),
            ),
          );
        };
        ring(ringA, 0);
        if (step.presses === 2) ring(ringB, 150);
      }
      timers.push(
        setTimeout(() => {
          setLook((l) => ({ ...l, gesture: null }));
          squash.value = 1;
          if (solvesNow.current) return;
          seen.value = reduced ? CURSOR_REST_OPACITY : withTiming(CURSOR_REST_OPACITY, { duration: FADE_MS });
        }, CURSOR_IDLE_MS),
      );
    };
    if (reduced) {
      from.value = step.to;
      to.value = step.to;
      t.value = 1;
      arrived();
    } else {
      from.value = start;
      t.value = 0;
      to.value = step.to;
      const ms = glideMs(Math.hypot(step.to.x - start.x, (step.to.y - start.y) * shape));
      t.value = withTiming(1, { duration: ms, easing: Easing.linear });
      timers.push(setTimeout(arrived, ms));
    }
    seen.value = fadeIn ? withTiming(1, { duration: FADE_MS }) : 1;
    return () => {
      for (const id of timers) clearTimeout(id);
    };
  }, [pointer?.n, reduced]);
  // A solve that starts or ends while the cursor rests: full strength, then back to rest.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when solving starts or ends.
  useEffect(() => {
    if (!pointer || look.gesture) return;
    seen.value = solves ? 1 : reduced ? CURSOR_REST_OPACITY : withTiming(CURSOR_REST_OPACITY, { duration: FADE_MS });
  }, [solves]);

  if (!pointer) return null;
  const tone = actionTone(color);
  const gesture = solves ? { ...cursorLook("solve"), n: pointer.n } : look.gesture;
  const box = solves && pointer.act === "solve" ? pointer.box : undefined;
  return (
    <View
      pointerEvents="none"
      style={styles.layer}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {box ? <SolveOutline key={pointer.n} box={box} size={pointer} view={view} tone={tone} /> : null}
      <Animated.View style={[styles.ring, { borderColor: tone }, ring0]} />
      <Animated.View style={[styles.ring, { borderColor: tone }, ring1]} />
      <Animated.View style={[styles.cursor, cursor]}>
        <Animated.View style={[styles.arrow, arrow]}>
          <Pixels rows={AGENT_ARROW} tone={tone} />
        </Animated.View>
        {gesture?.mark ? (
          <Mark
            key={`${gesture.mark}-${gesture.n}`}
            kind={gesture.mark}
            turn={gesture.turn}
            flip={look.flip}
            tone={tone}
          />
        ) : null}
        <View style={[styles.who, { backgroundColor: tone }, whoAt(look.flip, look.lift)]}>
          <View style={[styles.face, faceAt(look.flip, look.lift)]}>
            <AgentFace agentId={agentId} size={12} live={false} />
          </View>
          <Text variant="caption" numberOfLines={1} style={[styles.words, gesture?.words ? null : styles.name]}>
            {gesture?.words ? say(`browser.cursor.${gesture.words}`) : name}
          </Text>
        </View>
      </Animated.View>
    </View>
  );
});

/**
 * The agent's cursor over its desktop, listening for its gestures itself: each one re-renders only this. Drawn while
 * the view shows that screen live (`enabled`).
 */
export function DesktopAgentPointer({ enabled, ...props }: PointerProps & { enabled: boolean }) {
  const pointer = useDesktopPointer(props.agentId);
  // The agent's automatic verification: its cursor says so while it solves.
  const solving = captchaSolvingSince(useCaptchaFor({ agentId: props.agentId }));
  return <AgentPointer solving={solving} {...props} pointer={enabled ? pointer : null} />;
}

/** The bubble turned left where the box's right edge is near, lifted over the arrow near its bottom (`pointerStep`). */
function whoAt(flip: boolean, lift: boolean) {
  if (!flip && !lift) return null;
  return [
    flip ? styles.whoFlip : null,
    lift ? (flip ? styles.whoLiftFlip : styles.whoLift) : null,
    { transform: [{ translateX: flip ? "-100%" : 0 }, { translateY: lift ? "-100%" : 0 }] },
  ];
}

/** The face's tile squared in the bubble's small corner, by the tip. */
const faceAt = (flip: boolean, lift: boolean) =>
  flip ? null : lift ? { borderBottomLeftRadius: 0 } : { borderTopLeftRadius: 0 };

const styles = StyleSheet.create({
  layer: { position: "absolute", left: 0, top: 0, right: 0, bottom: 0, overflow: "hidden" },
  // As large as the box, its top left corner on the tip: the bubble lays out against that room, never against none.
  cursor: { position: "absolute", left: 0, top: 0, right: 0, bottom: 0 },
  arrow: { position: "absolute", left: 0, top: 0, transformOrigin: "left top" },
  mark: { position: "absolute", top: 0 },
  solve: { position: "absolute", borderWidth: 2, borderRadius: 4 },
  solveEdge: {
    boxShadow: `0px 0px 0px 1px ${PAPER}, inset 0px 0px 0px 1px ${PAPER}, 1px 1px 0px 1px rgba(10, 20, 40, 0.38)`,
  },
  ring: {
    position: "absolute",
    left: -RING / 2,
    top: -RING / 2,
    width: RING,
    height: RING,
    borderWidth: 2,
    opacity: 0,
  },
  // Under the arrow's tail, never over the tip: paper words on the agent's color, with the arrow's paper edge.
  who: {
    position: "absolute",
    left: 10,
    top: 14,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    height: 20,
    padding: 2,
    borderRadius: 10,
    borderTopLeftRadius: 2,
    boxShadow: `0px 0px 0px 1px ${PAPER}, 1px 1px 0px 1px rgba(10, 20, 40, 0.38)`,
  },
  // The bubble's radius less its padding.
  face: {
    width: 16,
    height: 16,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: PAPER,
  },
  // Its right edge 4 pt left of the tip, at any width of the words.
  whoFlip: { left: -4, borderTopLeftRadius: 10, borderTopRightRadius: 2 },
  // Its bottom edge 4 pt above the tip, the arrow under it.
  whoLift: { top: -4, borderTopLeftRadius: 10, borderBottomLeftRadius: 2 },
  whoLiftFlip: { top: -4, borderTopRightRadius: 10, borderBottomRightRadius: 2 },
  words: { paddingRight: 6, color: PAPER, fontWeight: "600" },
  name: { maxWidth: 110 },
});
