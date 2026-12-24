import type { UsageOverview } from "@agenteschat/client";
import { formatTokensShort } from "@agenteschat/client/lib/format";
import { dayAxis, overviewDays } from "@agenteschat/client/lib/usage-overview";
import {
  dayMarks,
  firstDay,
  recordUse,
  splitsDays,
  type UsageCut,
  type UsageCuts,
} from "@agenteschat/client/lib/usage-parts";
import { dayMiddle, daySquares, markDots, markTop, planDays, recordPlace } from "@agenteschat/ui/usage/days";
import { dayInk } from "@agenteschat/ui/usage/tones";
import { Canvas, Group, Picture, rect } from "@shopify/react-native-skia";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { GestureDetector } from "react-native-gesture-handler";
import Animated, {
  Easing,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { ChartAxis, haptics, Text, textLineOf, useFontScale, useTheme } from "@/ui";
import { AgentFace } from "../shared/Face";
import { useChartCursor } from "./charts";
import type { CutTones } from "./cut-tones";
import { dayUnder } from "./logic";
import { squaresPicture } from "./squares";

const HEIGHT = 224;
const RISE = { duration: 900, easing: Easing.out(Easing.cubic) };
const FACE = 24;

/** The chart's box, its days' columns, and the finger on one of them. */
export function useDayPlan(view: UsageOverview) {
  const [width, setWidth] = useState(0);
  const first = firstDay(view);
  const days = useMemo(() => overviewDays(view), [view]);
  const totals = useMemo(() => days.map((d) => d.total), [days]);
  const plan = useMemo(() => planDays({ width, height: HEIGHT }, totals, first), [width, totals, first]);
  const actual = view.days.length;
  const cursor = useChartCursor(actual, (x) => dayUnder(plan, x, actual));
  const hot = cursor.index;
  // A tick a day as the finger crosses them, as a picker's.
  const felt = useRef(hot);
  useEffect(() => {
    if (hot !== null && hot !== felt.current) haptics.selection();
    felt.current = hot;
  }, [hot]);
  return { plan, days, totals, first, cursor, hot, setWidth };
}

/**
 * The period's days as columns of squares, each a round number of tokens (ADR 0296, addendum of 2026-12-23): by who
 * used them, or one of them alone lit over the rest. The record day carries the face that used it most; a finger on a
 * day fades the others, and the page's number becomes that day's.
 */
export function DayChart({
  view,
  chart,
  cuts,
  tones,
  focus,
  label,
  reading,
}: {
  view: UsageOverview;
  chart: ReturnType<typeof useDayPlan>;
  cuts: UsageCuts;
  tones: CutTones;
  /** One agent, model or account alone, in its tone. */
  focus: { cut: UsageCut; tone: string } | null;
  label: string;
  /** The day under the finger, for a screen reader. */
  reading: string | undefined;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const { colors: c, scheme, reducedMotion } = useTheme();
  const { plan, days, totals, first, cursor, hot, setWidth } = chart;
  const { width, height, base } = plan;
  const drawn = plan.unit > 0;
  const line = textLineOf("caption", useFontScale()).height;
  const ink = dayInk(scheme === "dark");
  const marks = useMemo(() => (first ? [] : dayMarks(Math.max(0, ...totals))), [first, totals]);
  const ground = useMemo(
    () =>
      drawn
        ? squaresPicture(
            [
              { color: ink.rest, alpha: 1, rects: marks.flatMap((n) => markDots(plan, n)) },
              { color: ink.rest, alpha: 1, rects: [0, base + 2, plan.right, 1] },
            ],
            width,
            height,
          )
        : null,
    [drawn, plan, marks, ink, width, height, base],
  );
  const named = splitsDays(cuts);
  const columns = useMemo(
    () =>
      drawn
        ? squaresPicture(
            daySquares(plan, {
              days,
              series: named ? cuts.shown.map((p) => ({ tone: tones.page.get(p.key) ?? ink.on, days: p.days })) : [],
              focus: focus && named ? { tone: focus.tone, days: focus.cut.days } : null,
              hot,
              ink,
            }),
            width,
            height,
          )
        : null,
    [drawn, plan, days, named, cuts, tones, focus, hot, ink, width, height],
  );
  const rise = useSharedValue(reducedMotion ? 1 : 0);
  useEffect(() => {
    if (!drawn) return;
    rise.set(reducedMotion ? 1 : withTiming(1, RISE));
  }, [drawn, reducedMotion, rise]);
  const risen = useDerivedValue(() => rect(0, base * (1 - rise.get()), width, base * rise.get()));
  const arrived = useAnimatedStyle(() => ({ opacity: Math.max(0, (rise.get() - 0.9) * 10) }));

  const record = first ? null : recordUse(cuts, totals.slice(0, view.days.length), focus?.cut ?? null);
  const middle = record ? dayMiddle(plan, record.at) : 0;
  const place = record && drawn ? recordPlace(plan, totals, record.at) : null;
  const ticks = dayAxis(t, locale, days).flatMap((text, i) =>
    text ? [{ label: text, x: dayMiddle(plan, i), today: hot === null ? !!days[i]?.today : hot === i }] : [],
  );
  const tokens = (n: number) => formatTokensShort(t, locale, n);
  return (
    <GestureDetector gesture={cursor.gesture}>
      <View
        {...cursor.controls}
        accessibilityLabel={label}
        accessibilityValue={{ text: reading ?? "" }}
        onLayout={(e) => setWidth(Math.floor(e.nativeEvent.layout.width))}
      >
        <View style={{ height }}>
          {ground && columns ? (
            <Canvas style={{ width, height }}>
              <Picture picture={ground} />
              <Group clip={risen}>
                <Picture picture={columns} />
              </Group>
            </Canvas>
          ) : null}
          {drawn
            ? marks.map((n) => (
                <Text
                  key={n}
                  variant="caption"
                  tone="muted"
                  style={[styles.mark, { top: markTop(plan, n) - line / 2 }]}
                >
                  {tokens(n)}
                </Text>
              ))
            : null}
          {record && place && hot === null ? (
            <Animated.View
              style={[
                styles.record,
                { top: place.top - FACE - 4 },
                place.before
                  ? { right: width - middle - FACE / 2, flexDirection: "row-reverse" }
                  : { left: middle - (record.best ? FACE / 2 : 0) },
                arrived,
              ]}
            >
              {record.best ? <AgentFace agentId={record.best.key} size={FACE} live={false} /> : null}
              <Text variant="caption" tone="ink" style={styles.value}>
                {tokens(record.tokens)}
              </Text>
            </Animated.View>
          ) : null}
        </View>
        {/* The days' names in the room the chart leaves under its floor. */}
        <View style={{ marginTop: base + 4 - height }}>
          <ChartAxis ticks={drawn ? ticks : []} width={plan.right} gap={4} />
        </View>
        {/* The finger's day, a hair under its column. */}
        {hot !== null && drawn ? (
          <View
            style={[
              styles.finger,
              { left: dayMiddle(plan, hot) - plan.barWidth / 2 - 1, top: base + 2, width: plan.barWidth + 2 },
              { backgroundColor: c.ink },
            ]}
          />
        ) : null}
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  mark: { position: "absolute", right: 0, fontVariant: ["tabular-nums"] },
  record: { position: "absolute", flexDirection: "row", alignItems: "center", gap: 8 },
  value: { fontWeight: "600", fontVariant: ["tabular-nums"] },
  finger: { position: "absolute", height: 2 },
});
