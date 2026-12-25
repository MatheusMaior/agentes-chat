import { type CodingStep, linesOf, type Stretch, traceDays } from "@agenteschat/client";
import { dayLabel } from "@agenteschat/client/lib/format";
import { memo, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { type GestureResponderEvent, PixelRatio, StyleSheet, View } from "react-native";
import Animated, { css } from "react-native-reanimated";
import Svg, { Path } from "react-native-svg";
import { useLivePaused } from "@/agent/live";
import { loopStyle } from "@/agent/loop";
import { haptics, PressScale, RISE_IN, Text, TOUCH, useReducedMotion } from "@/ui";
import { SPACE } from "@/ui/rhythm";
import { useColors } from "../../shared/hooks";
import {
  stretchAt,
  TRACE_H,
  TRACE_SQUARE,
  TRACE_STEP,
  type TracePlan,
  type TraceSquare,
  type TraceTone,
  traceColor,
  tracePlan,
} from "./trace-cells";

const hidden = { accessibilityElementsHidden: true, importantForAccessibility: "no-hide-descendants" as const };

/**
 * A coding session's work as columns of squares (ADR 0320), the web's trace: how tall is how much, the color is what,
 * and always the whole session in the width there is. A tap opens the session at that moment.
 */
export function SessionTrace({
  steps,
  live = false,
  asking = false,
  onPick,
}: {
  steps: CodingStep[];
  live?: boolean;
  asking?: boolean;
  /** With the step to open at. */
  onPick: (position?: number) => void;
}) {
  const [width, setWidth] = useState(0);
  const plan = useMemo(() => tracePlan(steps, width, { live, asking }), [steps, width, live, asking]);
  const label = useTraceLabel(steps);
  return (
    <PressScale
      haptic={false}
      to={0.99}
      fill={false}
      onPress={(e) => onPick(stretchAt(plan.columns, e.nativeEvent.locationX)?.steps[0]?.position)}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={{ top: SPACE[1], bottom: SPACE[1] }}
    >
      <View style={styles.box} pointerEvents="none" onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
        {width > 0 ? <Columns plan={plan} width={width} /> : null}
      </View>
    </PressScale>
  );
}

/** The same trace on the session's own screen: a finger along it says what each moment was, and lets go there. */
export function TraceScrubber({
  steps,
  live = false,
  asking = false,
  onPeek,
  onPick,
}: {
  steps: CodingStep[];
  live?: boolean;
  asking?: boolean;
  onPeek: (stretch: Stretch | null) => void;
  onPick: (position: number) => void;
}) {
  const { t, i18n } = useTranslation();
  const c = useColors();
  const [width, setWidth] = useState(0);
  const plan = useMemo(() => tracePlan(steps, width, { live, asking }), [steps, width, live, asking]);
  const over = useRef<Stretch | null>(null);
  const [at, setAt] = useState<number | null>(null);
  const label = useTraceLabel(steps);
  const days = traceDays(plan.columns);
  const follow = (e: GestureResponderEvent) => {
    const stretch = stretchAt(plan.columns, e.nativeEvent.locationX);
    if (stretch === over.current) return;
    over.current = stretch;
    setAt(stretch ? plan.columns.indexOf(stretch) : null);
    haptics.selection();
    onPeek(stretch);
  };
  const leave = () => {
    over.current = null;
    setAt(null);
    onPeek(null);
  };
  return (
    <View
      style={styles.scrub}
      accessible
      accessibilityRole="image"
      accessibilityLabel={label}
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      onStartShouldSetResponder={() => true}
      onMoveShouldSetResponder={() => true}
      onResponderTerminationRequest={() => false}
      onResponderGrant={follow}
      onResponderMove={follow}
      onResponderRelease={() => {
        const position = over.current?.steps[0]?.position;
        leave();
        if (position !== undefined) onPick(position);
      }}
      onResponderTerminate={leave}
    >
      {width > 0 ? (
        // The touch's place is told by the view under the finger: only the scrubber itself may be it.
        <View pointerEvents="none">
          <View style={styles.box}>
            <Columns plan={plan} width={width} />
            {at === null ? null : (
              <View style={[styles.cursor, { left: at * TRACE_STEP - 1, backgroundColor: c.plate }]} />
            )}
          </View>
          {days.length > 0 ? (
            <View style={styles.days}>
              {days.map((d) => (
                <Text
                  key={d.at}
                  variant="caption"
                  tone="muted"
                  numberOfLines={1}
                  style={[styles.day, { left: d.i * TRACE_STEP }]}
                >
                  {dayLabel(t, i18n.language, d.at)}
                </Text>
              ))}
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function useTraceLabel(steps: CodingStep[]) {
  const { t } = useTranslation();
  const { additions, deletions } = linesOf(steps);
  return [
    t("coding.session.open"),
    t("chat.work.steps", { count: steps.length }),
    ...(additions + deletions ? [`+${additions} −${deletions}`] : []),
  ].join(", ");
}

const Columns = memo(function Columns({ plan, width }: { plan: TracePlan; width: number }) {
  return (
    <>
      <Still squares={plan.squares} width={width} />
      {plan.now ? <Now key={plan.now.key} x={plan.now.x} cells={plan.now.cells} /> : null}
    </>
  );
});

/** The squares as one path a tone, on whole pixels so each stays crisp. */
function toneShapes(squares: readonly TraceSquare[]): [TraceTone, string][] {
  const px = PixelRatio.roundToNearestPixel;
  const side = px(TRACE_SQUARE);
  const shapes = new Map<TraceTone, string>();
  for (const { x, y, tone } of squares)
    shapes.set(tone, `${shapes.get(tone) ?? ""}M${px(x)} ${px(y)}h${side}v${side}h${-side}z`);
  return [...shapes];
}

/** One shape a tone, drawn with the card itself: a canvas of its own came up empty on Android as the card changed. */
function Still({ squares, width }: { squares: TraceSquare[]; width: number }) {
  const c = useColors();
  const shapes = useMemo(() => toneShapes(squares), [squares]);
  return (
    <View style={styles.still} {...hidden}>
      <Svg width={width} height={TRACE_H}>
        {shapes.map(([tone, d]) => (
          <Path key={tone} d={d} fill={traceColor(c, tone)} />
        ))}
      </Svg>
    </View>
  );
}

const BREATHE = css.keyframes({ "0%": { opacity: 1 }, "50%": { opacity: 0.5 }, "100%": { opacity: 1 } });

/** The column at work: it lands, then breathes. */
function Now({ x, cells }: { x: number; cells: TracePlan["squares"][number]["tone"][] }) {
  const c = useColors();
  const reduced = useReducedMotion();
  const paused = useLivePaused();
  return (
    <Animated.View entering={reduced ? undefined : RISE_IN} style={[styles.now, { left: x }]} {...hidden}>
      <Animated.View style={[styles.column, reduced ? null : loopStyle(BREATHE, 1400, "ease-in-out", 300, paused)]}>
        {cells.map((tone, row) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a square is its height
          <View key={row} style={[styles.square, { backgroundColor: traceColor(c, tone) }]} />
        ))}
      </Animated.View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  box: { height: TRACE_H, alignSelf: "stretch" },
  still: { position: "absolute", left: 0, top: 0 },
  now: { position: "absolute", bottom: 0 },
  column: { flexDirection: "column-reverse", gap: TRACE_STEP - TRACE_SQUARE },
  square: { width: TRACE_SQUARE, height: TRACE_SQUARE },
  cursor: { position: "absolute", top: 0, bottom: 0, width: TRACE_STEP },
  // As tall as a finger, the squares and the days inside it.
  scrub: { minHeight: TOUCH, justifyContent: "center" },
  days: { height: SPACE[4], marginTop: SPACE[1] },
  day: { position: "absolute", top: 0 },
});
