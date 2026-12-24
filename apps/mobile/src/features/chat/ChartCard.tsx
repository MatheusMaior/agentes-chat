import {
  barPointText,
  barSegments,
  type ChartSpec,
  chartShares,
  chartTable,
  formatChartValue,
} from "@agenteschat/client/lib/chart";
import type { AgentColorName, SkyPair } from "@agenteschat/ui/agent/engine";
import {
  areaCells,
  areaClip,
  barCells,
  CHART_CELL,
  chartAreaTones,
  chartInk,
  chartRamp,
  chartSlices,
  lineTops,
  ringCells,
  seriesLinePoints,
  seriesTone,
  smoothPath,
} from "@agenteschat/ui/sky/chart";
import { Canvas, Circle, DashPathEffect, Group, Path, Skia } from "@shopify/react-native-skia";
import { Fragment, memo, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { type LayoutChangeEvent, Pressable, ScrollView, type ScrollViewInstance, StyleSheet, View } from "react-native";
import Animated, { FadeIn, useDerivedValue, useSharedValue, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  ChartAxis,
  EmptyState,
  motion,
  SheetBar,
  Text,
  useReducedMotion,
  useRouteSheetScrollable,
  useTheme,
} from "@/ui";
import { router } from "@/ui/navigation";
import { os } from "@/ui/Text";
import { weightOn, weights } from "@/ui/type-scale";
import { CellImage } from "../dashboards/cell-image";
import { useColors } from "../shared/hooks";
import { FullScreenButton } from "./CodeCard";
import {
  barRowValues,
  barThickness,
  chartGap,
  chartLegend,
  chartPick,
  columnValue,
  columnValues,
  deltaParts,
  ringCenter,
} from "./chart-look";
import type { Inline } from "./logic";
import { useWordsSurface } from "./look";
import { Table } from "./MessageSpans";

/** Charts already drawn once (by their data): a row the list mounts again doesn't grow its chart in twice. */
const drawn = new Set<string>();
const keyOf = (spec: ChartSpec) => JSON.stringify([spec.type, spec.title, spec.labels, spec.series, spec.value]);

/** The chart open in full screen (a route can't carry the data in its URL). */
let opened: { spec: ChartSpec; accent: AgentColorName } | null = null;

/**
 * A chart draws itself in once, the first time it shows (rare, and it explains the data: its bars grow from zero, its
 * line runs left to right), on the strong ease-out every entrance uses.
 */
const EASE = motion.easeOut;

/**
 * A chart in a message, lying flat on its words (no card of its own): its title, and under it the subtitle, or what a
 * tap on a bar, a point or a slice picked (the label in semibold, then its values); full screen beside the title, where
 * the chart shows big with its data as a table under it (a tap on the title opens it too). Clean shapes (rounded bars,
 * a smooth line, a round ring) with a fine dither inside in the agent's tones, drawn on Skia from the same cells as the
 * web (`@agenteschat/ui/sky/chart`).
 */
export const ChartCard = memo(function ChartCard({
  spec,
  accent = "sky",
}: {
  spec: ChartSpec;
  accent?: AgentColorName;
}) {
  const { i18n } = useTranslation();
  const reduced = useReducedMotion();
  // The color under the words: the line's open points are filled with it.
  const surface = useWordsSurface();
  // Its data names it (`keyOf`): it grows in only the first time it shows.
  const [key] = useState(() => keyOf(spec));
  const [still] = useState(() => {
    const seen = drawn.has(key);
    drawn.add(key);
    return seen;
  });
  const [picked, setPicked] = useState<number | null>(null);
  const pick = picked === null ? null : chartPick(spec, picked, i18n.language);
  const open = () => {
    opened = { spec, accent };
    router.push("/chart");
  };
  return (
    <View>
      <View style={styles.head}>
        <Pressable
          onPress={open}
          accessibilityRole="button"
          style={({ pressed }) => [styles.titles, pressed && styles.pressed]}
        >
          <Text variant="callout" tone="ink" style={styles.strong}>
            {spec.title}
          </Text>
          {pick ? (
            // Each pick's words fade in over the last one's place.
            <Animated.View key={picked} entering={reduced ? undefined : FadeIn.duration(160)}>
              <Text variant="footnote" tone="ink2" numberOfLines={1} style={styles.num}>
                <Text variant="footnote" tone="ink" style={styles.strong}>
                  {pick.label}
                </Text>
                {` · ${pick.value}`}
              </Text>
            </Animated.View>
          ) : spec.subtitle ? (
            <Text variant="footnote" tone="faint">
              {spec.subtitle}
            </Text>
          ) : null}
        </Pressable>
        <View style={styles.headTool}>
          <FullScreenButton onPress={open} plate />
        </View>
      </View>
      <View style={{ marginTop: chartGap(spec) }}>
        <ChartView spec={spec} accent={accent} still={still} surface={surface} onPick={setPicked} />
      </View>
    </View>
  );
});

/** The full screen chart (`/chart`, a sheet): the chart big, its table under it. */
export function ChartSheet() {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  // The sheet's scroll view (dragging at its top moves the sheet).
  const scroll = useRef<ScrollViewInstance>(null);
  useRouteSheetScrollable(scroll);
  const chart = opened;
  if (!chart) {
    return (
      // Opened again with nothing to show (the app started over on it): said as every empty place says it, with the
      // sheet's bar to close it.
      <View style={styles.sheet}>
        <SheetBar onClose={() => router.back()} />
        <View style={styles.gone}>
          <EmptyState size="panel" icon="chart" title={t("mobile.chart.gone")} />
        </View>
      </View>
    );
  }
  return (
    <ScrollView
      ref={scroll}
      style={styles.flex}
      // The bar (× alone) rides pinned at the top, on the sheet's color as the chart passes under it.
      stickyHeaderIndices={[0]}
      contentContainerStyle={{ paddingBottom: 24 + insets.bottom }}
    >
      <SheetBar onClose={() => router.back()} />
      {/* The title on a row of its own under the bar, the sheet's whole width: never cut beside its buttons. */}
      <Text variant="title" style={styles.sheetTitle}>
        {chart.spec.title}
      </Text>
      <View style={styles.sheetBody}>
        {chart.spec.subtitle ? (
          <Text variant="footnote" tone="faint">
            {chart.spec.subtitle}
          </Text>
        ) : null}
        <ChartView spec={chart.spec} accent={chart.accent} big />
        <ChartTable spec={chart.spec} />
      </View>
    </ScrollView>
  );
}

/** The chart itself, with no card around it: a message's chart card, and a chart inside a live block (ADR 0113). */
export function ChartView({
  spec,
  accent,
  big = false,
  still = false,
  surface,
  onPick,
}: {
  spec: ChartSpec;
  accent: AgentColorName;
  big?: boolean;
  /** Drawn at once, without growing in (already seen). */
  still?: boolean;
  /** The color under it, which a line's open points are filled with (the sunken gray unless said). */
  surface?: string;
  /**
   * What a tap picked (a label's index, null when let go), for a head that says it (a message's chart, in its
   * subtitle's place); without it the chart says it on a line of its own under it (`Picked`).
   */
  onPick?: (i: number | null) => void;
}) {
  const pick = onPick ? { onPick } : {};
  switch (spec.type) {
    case "bar":
      return spec.vertical || spec.series.length > 1 ? (
        <SeriesBars spec={spec} accent={accent} big={big} still={still} {...pick} />
      ) : (
        <Bars spec={spec} accent={accent} big={big} still={still} {...pick} />
      );
    case "line":
      return <Line spec={spec} accent={accent} big={big} still={still} {...(surface ? { surface } : {})} {...pick} />;
    case "pie":
      return <Pie spec={spec} accent={accent} big={big} {...pick} />;
    default:
      return <BigNumber spec={spec} accent={accent} big={big} still={still} />;
  }
}

function ChartTable({ spec }: { spec: ChartSpec }) {
  const c = useColors();
  const { t, i18n } = useTranslation();
  const { header, rows } = chartTable(spec, i18n.language, {
    item: t("mobile.chart.item"),
    share: t("mobile.chart.share"),
  });
  const cell = (text: string): Inline[] => [{ kind: "text", text }];
  return (
    <Table
      header={header.map(cell)}
      rows={rows.map((r) => r.map(cell))}
      align={header.map((_, j) => (j ? "right" : "left"))}
      surface={c.sunken}
    />
  );
}

/* ---------- pieces ---------- */

function useWidth(): [number, (e: LayoutChangeEvent) => void] {
  const [width, setWidth] = useState(0);
  return [width, (e) => setWidth(Math.round(e.nativeEvent.layout.width))];
}

/** What was tapped, under the chart ("first_trip_soft · 15%"). */
export function Picked({ text }: { text: string | null }) {
  const reduced = useReducedMotion();
  // Each pick's words fade in over the last one's place.
  return (
    <Animated.View key={text ?? ""} entering={reduced || !text ? undefined : FadeIn.duration(160)}>
      <Text variant="footnote" tone="muted" style={styles.picked} numberOfLines={1}>
        {text ?? " "}
      </Text>
    </Animated.View>
  );
}

/**
 * The label a tap picked: tapped again it's let go. Said to the head that shows it (`onPick`) as it changes.
 */
function usePicked(onPick?: (i: number | null) => void): [number | null, (i: number) => void] {
  const [picked, setPicked] = useState<number | null>(null);
  const toggle = (i: number) => {
    const next = picked === i ? null : i;
    setPicked(next);
    onPick?.(next);
  };
  return [picked, toggle];
}

/* ---------- bars ---------- */

function Bars({
  spec,
  accent,
  big,
  still,
  onPick,
}: {
  spec: ChartSpec;
  accent: AgentColorName;
  big: boolean;
  still: boolean;
  onPick?: (i: number | null) => void;
}) {
  const { i18n } = useTranslation();
  const values = spec.series[0]?.values ?? [];
  const max = Math.max(0, ...values) || 1;
  const [rail, onRail] = useWidth();
  const [picked, toggle] = usePicked(onPick);
  const height = barThickness(1, big);
  return (
    <View style={styles.bars}>
      {spec.labels.map((label, i) => {
        const value = values[i] ?? 0;
        return (
          <Pressable
            // biome-ignore lint/suspicious/noArrayIndexKey: the rows of one chart, in order
            key={i}
            onPress={() => toggle(i)}
            accessibilityRole="button"
            accessibilityLabel={`${label}: ${formatChartValue(value, spec.unit, i18n.language)}`}
            style={({ pressed }) => [
              styles.barRow,
              picked !== null && picked !== i ? styles.dim : null,
              pressed && styles.pressed,
            ]}
          >
            <BarLine label={label} values={barRowValues(spec, i, i18n.language)} />
            <View style={{ height }} onLayout={i === 0 ? onRail : undefined}>
              <Bar
                width={rail * (Math.max(0, value) / max)}
                height={height}
                accent={accent}
                lead={value === max}
                still={still}
              />
            </View>
          </Pressable>
        );
      })}
      {onPick ? null : (
        <Picked
          text={
            picked === null
              ? null
              : `${spec.labels[picked]} · ${formatChartValue(values[picked] ?? 0, spec.unit, i18n.language)}`
          }
        />
      )}
    </View>
  );
}

/**
 * A bar's first line: its label, and at the end its value (in semibold), or each series' after the first in the quiet
 * tone, a faint dot between them. The bar runs the whole width under it.
 */
function BarLine({ label, values }: { label: string; values: string[] }) {
  return (
    <View style={styles.barLine}>
      <Text variant="subhead" tone="ink2" numberOfLines={1} style={styles.flex}>
        {label}
      </Text>
      <Text variant="subhead" tone="muted" style={styles.num}>
        {values.map((v, k) =>
          k === 0 ? (
            // biome-ignore lint/suspicious/noArrayIndexKey: the series' values, in order
            <Text key={k} variant="subhead" tone="ink" style={styles.strong}>
              {v}
            </Text>
          ) : (
            // biome-ignore lint/suspicious/noArrayIndexKey: the series' values, in order
            <Fragment key={k}>
              <Text variant="subhead" tone="faint">
                {" · "}
              </Text>
              {v}
            </Fragment>
          ),
        )}
      </Text>
    </View>
  );
}

function Bar({
  width,
  height,
  accent,
  lead,
  still,
}: {
  width: number;
  height: number;
  accent: AgentColorName;
  lead: boolean;
  still: boolean;
}) {
  const c = useColors();
  const reduced = useReducedMotion() || still;
  const grown = useSharedValue(reduced ? width : 0);
  useEffect(() => {
    grown.value = reduced ? width : withTiming(width, { duration: 600, easing: EASE });
  }, [width, reduced, grown]);
  // The bar grows by its clip, on the canvas: the cells stay where they are drawn, and no view is laid out again
  // while it grows (a width that changes every frame laid the row out every frame).
  const clip = useDerivedValue(() =>
    Skia.RRectXY(Skia.XYWHRect(0, 0, Math.max(0, grown.value), height), BAR_RADIUS, BAR_RADIUS),
  );
  const cols = Math.max(1, Math.round(width / CHART_CELL));
  const rows = Math.max(1, Math.round(height / CHART_CELL));
  const ramp = useMemo(() => chartRamp(accent), [accent]);
  const cells = useMemo(() => barCells(cols, rows, lead), [cols, rows, lead]);
  return (
    <View style={[StyleSheet.absoluteFill, styles.railTrack, { backgroundColor: c.plate }]}>
      {width > 0 ? (
        <Canvas style={{ width, height }}>
          <Group clip={clip}>
            <CellImage cells={cells} cols={cols} rows={rows} tones={ramp} cell={CHART_CELL} />
          </Group>
        </Canvas>
      ) : null}
    </View>
  );
}

/**
 * Bars of several series (side by side, or stacked as parts of each label's total) or going up as columns, as the web
 * draws them: plain fills, one tone of the agent's per series, a legend naming them. Tap a label for its values.
 */
function SeriesBars({
  spec,
  accent,
  big,
  still,
  onPick,
}: {
  spec: ChartSpec;
  accent: AgentColorName;
  big: boolean;
  still: boolean;
  onPick?: (i: number | null) => void;
}) {
  const { i18n } = useTranslation();
  const { scheme } = useTheme();
  const c = useColors();
  const dark = scheme === "dark";
  const reduced = useReducedMotion() || still;
  const bars = useMemo(() => barSegments(spec), [spec]);
  const slices = useMemo(() => chartSlices(accent, dark), [accent, dark]);
  const [picked, toggle] = usePicked(onPick);
  const one = spec.series.length === 1;
  const tone = (k: number) => (one ? chartInk(accent, dark) : seriesTone(slices, k, spec.series.length));
  const vertical = spec.vertical === true;
  const stacked = spec.stacked === true;
  const total = (i: number) => spec.series.reduce((a, s) => a + (s.values[i] ?? 0), 0);
  // Columns are round on top only; stacked, parts meet square and only each stack's free end is rounded.
  const corners = (end: boolean) => {
    if (!stacked) return vertical ? styles.roundTop : null;
    if (!end) return styles.square;
    return vertical ? styles.roundTop : styles.roundEnd;
  };
  const lanes = stacked ? 1 : spec.series.length;
  // Few columns of one series say each value over its column, the last one (the latest) in semibold.
  const valued = columnValues(spec);
  const [row, onRow] = useWidth();
  const slot = spec.labels.length ? (row - COLUMN_GAP * (spec.labels.length - 1)) / spec.labels.length : 0;
  const top = (i: number) => `${Math.max(0, ...(bars[i] ?? []).map((b) => b.to)) * 100}%` as const;
  // A column: its parts side by side, or stacked on one another.
  const track = (i: number) => (
    <View style={[styles.seriesTrack, styles.flex, (stacked || valued) && styles.stackRoom]}>
      {stacked ? (
        // On its own stack, however short, so it reads as that column's total.
        <Text
          variant="caption"
          tone="ink2"
          numberOfLines={1}
          style={[styles.columnTotal, styles.strong, { bottom: top(i) }]}
        >
          {formatChartValue(total(i), spec.unit, i18n.language)}
        </Text>
      ) : valued ? (
        <Text
          variant="caption"
          tone={i === spec.labels.length - 1 ? "ink" : "muted"}
          numberOfLines={1}
          style={[styles.columnTotal, i === spec.labels.length - 1 && styles.strong, { bottom: top(i) }]}
        >
          {columnValue(spec.series[0]?.values[i] ?? 0, spec.unit, i18n.language, slot)}
        </Text>
      ) : null}
      {(bars[i] ?? []).map((b) => {
        const lane = `${((stacked ? 0 : b.series) / lanes) * 100}%` as const;
        const size = `${100 / lanes}%` as const;
        return (
          <Animated.View
            key={b.series}
            entering={reduced ? undefined : FadeIn.duration(400)}
            style={[
              styles.seriesBar,
              corners(b.end),
              { backgroundColor: tone(b.series) },
              { left: lane, width: size, height: `${(b.to - b.from) * 100}%`, bottom: `${b.from * 100}%` },
            ]}
          />
        );
      })}
    </View>
  );
  // A row's bars under its line: stacked, one bar of the parts; side by side, a thin lane of its own per series. Each
  // as round at its ends as it is thick.
  const thick = barThickness(lanes, big);
  const round = { height: thick, borderRadius: thick / 2 };
  const part = (b: { series: number; from: number; to: number; end: boolean }) => (
    <Animated.View
      key={b.series}
      entering={reduced ? undefined : FadeIn.duration(400)}
      style={[
        styles.seriesBar,
        styles.across,
        { borderRadius: thick / 2 },
        corners(b.end),
        { backgroundColor: tone(b.series), left: `${b.from * 100}%`, width: `${(b.to - b.from) * 100}%` },
      ]}
    />
  );
  const rowBars = (i: number) =>
    stacked ? (
      <View style={[styles.lane, round, { backgroundColor: c.plate }]}>{(bars[i] ?? []).map(part)}</View>
    ) : (
      <View style={styles.lanes}>
        {(bars[i] ?? []).map((b) => (
          <View key={b.series} style={[styles.lane, round, { backgroundColor: c.plate }]}>
            {part(b)}
          </View>
        ))}
      </View>
    );
  const press = (i: number) => ({
    onPress: () => toggle(i),
    accessibilityRole: "button" as const,
    accessibilityLabel: barPointText(spec, i, i18n.language),
  });
  return (
    <View>
      {chartLegend(spec) ? <SeriesLegend spec={spec} tone={tone} /> : null}
      {vertical ? (
        <>
          <View onLayout={onRow} style={[styles.columns, { height: big ? 240 : 150, borderBottomColor: c.line2 }]}>
            {spec.labels.map((_, i) => (
              <Pressable
                // biome-ignore lint/suspicious/noArrayIndexKey: the labels of one chart, in order
                key={i}
                {...press(i)}
                style={({ pressed }) => [
                  styles.column,
                  picked !== null && picked !== i ? styles.dim : null,
                  pressed && styles.pressed,
                ]}
              >
                {track(i)}
              </Pressable>
            ))}
          </View>
          <View style={styles.columnLabels}>
            {spec.labels.map((l, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: the labels, in order
              <Text key={i} variant="caption" tone="faint" numberOfLines={1} style={styles.columnLabel}>
                {l}
              </Text>
            ))}
          </View>
        </>
      ) : (
        <View style={styles.bars}>
          {spec.labels.map((label, i) => (
            <Pressable
              // biome-ignore lint/suspicious/noArrayIndexKey: the rows of one chart, in order
              key={i}
              {...press(i)}
              style={({ pressed }) => [
                styles.barRow,
                picked !== null && picked !== i ? styles.dim : null,
                pressed && styles.pressed,
              ]}
            >
              <BarLine label={label} values={barRowValues(spec, i, i18n.language)} />
              {rowBars(i)}
            </Pressable>
          ))}
        </View>
      )}
      {onPick ? null : <Picked text={picked === null ? null : barPointText(spec, picked, i18n.language)} />}
    </View>
  );
}

/**
 * Names each series of a chart beside its tone, over the plot: a short bar for a bar's series, a stroke for a line's.
 */
function SeriesLegend({ spec, tone }: { spec: ChartSpec; tone: (k: number) => string }) {
  const stroke = spec.type === "line";
  return (
    <View style={styles.seriesLegend}>
      {spec.series.map((s, k) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the series, in order
        <View key={k} style={styles.legendItem}>
          <View style={[styles.key, stroke && styles.keyStroke, { backgroundColor: tone(k) }]} />
          <Text variant="footnote" tone="muted">
            {s.name}
          </Text>
        </View>
      ))}
    </View>
  );
}

/* ---------- line ---------- */

/** The line and its dithered area; `spark` draws it bare (no points, no labels), as a widget's trend (ADR 0135). */
export function Line({
  spec,
  accent,
  big,
  spark = false,
  height,
  still = false,
  surface,
  onPick,
}: {
  spec: ChartSpec;
  /** Its agent's color, or a widget's look's tone (ADR 0324). */
  accent: AgentColorName | SkyPair;
  big: boolean;
  spark?: boolean;
  height?: number;
  still?: boolean;
  /** The color under it, which its open points are filled with (the sunken gray unless said). */
  surface?: string;
  onPick?: (i: number | null) => void;
}) {
  const { i18n } = useTranslation();
  const { scheme } = useTheme();
  const c = useColors();
  const dark = scheme === "dark";
  const reduced = useReducedMotion() || still;
  const [width, onLayout] = useWidth();
  const h = height ?? (big ? 240 : 150);
  const values = spec.series[0]?.values ?? [];
  const [picked, toggle] = usePicked(onPick);
  // Every series on one scale; the first draws with its area and points, the others as dashed lines over it.
  const lines = useMemo(
    () =>
      width > 10 && values.length > 1
        ? seriesLinePoints(
            spec.series.map((s) => s.values),
            width,
            h,
          )
        : [],
    [width, h, values, spec.series],
  );
  const points = lines[0] ?? [];
  const stroke = useMemo(() => (points.length ? Skia.Path.MakeFromSVGString(smoothPath(points)) : null), [points]);
  const others = useMemo(
    () => lines.slice(1).map((pts) => (pts.length > 1 ? Skia.Path.MakeFromSVGString(smoothPath(pts)) : null)),
    [lines],
  );
  const slices = useMemo(() => chartSlices(accent, dark), [accent, dark]);
  const several = spec.series.length > 1;
  const cols = Math.round(width / CHART_CELL);
  const rows = Math.round(h / CHART_CELL);
  const area = useMemo(
    () => (points.length ? areaCells(cols, rows, lineTops(points, cols)) : new Uint8Array(0)),
    [points, cols, rows],
  );
  // The dither cut on the curve itself, so it meets the stroke with no gap and no steps.
  const clip = useMemo(
    () => (points.length > 1 ? Skia.Path.MakeFromSVGString(areaClip(points, width, h)) : null),
    [points, width, h],
  );
  const [near, far] = chartAreaTones(accent, dark);
  const tones = useMemo(() => [null, near, far], [near, far]);
  const ink = chartInk(accent, dark);
  const drawn = useSharedValue(reduced ? 1 : 0);
  useEffect(() => {
    if (!stroke) return;
    drawn.value = reduced ? 1 : withTiming(1, { duration: 700, easing: EASE });
  }, [stroke, reduced, drawn]);
  const peak = values.indexOf(Math.max(...values));
  const pick = (x: number) => {
    let i = 0;
    points.forEach((p, j) => {
      if (Math.abs(p[0] - x) < Math.abs((points[i]?.[0] ?? 0) - x)) i = j;
    });
    toggle(i);
  };
  const lineTone = (k: number) => (k === 0 ? ink : seriesTone(slices, k, spec.series.length));
  return (
    <View>
      {!spark && several ? <SeriesLegend spec={spec} tone={lineTone} /> : null}
      <Pressable
        onLayout={onLayout}
        onPress={spark ? undefined : (e) => pick(e.nativeEvent.locationX)}
        style={{ height: h }}
      >
        {width > 0 && stroke ? (
          <Canvas style={{ width, height: h }}>
            <Group clip={clip ?? undefined}>
              <CellImage cells={area} cols={cols} rows={rows} tones={tones} cell={CHART_CELL} />
            </Group>
            {others.map((path, k) =>
              path ? (
                <Path
                  // biome-ignore lint/suspicious/noArrayIndexKey: the series, in order
                  key={k}
                  path={path}
                  color={seriesTone(slices, k + 1, spec.series.length)}
                  style="stroke"
                  strokeWidth={1.8}
                  end={drawn}
                >
                  <DashPathEffect intervals={[4, 4]} />
                </Path>
              ) : null,
            )}
            <Path
              path={stroke}
              color={ink}
              style="stroke"
              strokeWidth={big ? 2.4 : 1.8}
              strokeCap="round"
              end={drawn}
            />
            {!spark &&
              points.map(([x, y], i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: the points, in order
                <Group key={i}>
                  <Circle
                    cx={x}
                    cy={y}
                    r={i === peak || i === picked ? 4.5 : 3}
                    color={i === peak ? ink : (surface ?? c.sunken)}
                  />
                  <Circle
                    cx={x}
                    cy={y}
                    r={i === peak || i === picked ? 4.5 : 3}
                    color={ink}
                    style="stroke"
                    strokeWidth={2}
                  />
                </Group>
              ))}
          </Canvas>
        ) : null}
      </Pressable>
      {!spark ? (
        <>
          <ChartAxis
            width={width}
            ticks={points.map(([x], i) => ({ x, label: spec.labels[i] ?? "" }))}
            accessibilityLabel={spec.labels.join(", ")}
          />
          {onPick ? null : <Picked text={picked === null ? null : barPointText(spec, picked, i18n.language)} />}
        </>
      ) : null}
    </View>
  );
}

/* ---------- pie ---------- */

function Pie({
  spec,
  accent,
  big,
  onPick,
}: {
  spec: ChartSpec;
  accent: AgentColorName;
  big: boolean;
  onPick?: (i: number | null) => void;
}) {
  const { i18n } = useTranslation();
  const { scheme } = useTheme();
  const size = big ? 200 : 120;
  const shares = useMemo(() => chartShares(spec), [spec]);
  const slices = useMemo(() => chartSlices(accent, scheme === "dark"), [accent, scheme]);
  const values = spec.series[0]?.values ?? [];
  // Its total in the hole, short, its unit under it.
  const center = ringCenter(spec, i18n.language);
  const [picked, toggle] = usePicked(onPick);
  const side = Math.round(size / CHART_CELL);
  const cells = useMemo(() => ringCells(side, shares), [side, shares]);
  // A slice's tone by its place, round the palette again past its end.
  const tones = useMemo(() => shares.map((_, i) => slices[i % slices.length]), [shares, slices]);
  // The ring's clean edges as the clip: the outer circle clockwise, the inner one the other way (a hole).
  const ring = useMemo(() => {
    const c = size / 2;
    const r = c * 0.575;
    return Skia.Path.MakeFromSVGString(
      `M0,${c} a${c},${c} 0 1,1 ${2 * c},0 a${c},${c} 0 1,1 ${-2 * c},0 Z` +
        `M${c - r},${c} a${r},${r} 0 1,0 ${2 * r},0 a${r},${r} 0 1,0 ${-2 * r},0 Z`,
    );
  }, [size]);
  return (
    <View>
      <View style={styles.pie}>
        <View style={{ width: size, height: size }}>
          <Canvas style={{ width: size, height: size }}>
            {ring ? (
              <Group clip={ring}>
                <CellImage cells={cells} cols={side} rows={side} tones={tones} cell={CHART_CELL} />
              </Group>
            ) : (
              <CellImage cells={cells} cols={side} rows={side} tones={tones} cell={CHART_CELL} />
            )}
          </Canvas>
          <View style={[StyleSheet.absoluteFill, styles.pieCenter]} pointerEvents="none">
            <Text variant={big ? "title" : "subhead"} tone="ink" numberOfLines={1} style={[styles.num, styles.strong]}>
              {center.value}
            </Text>
            {center.under ? (
              <Text variant="caption" tone="faint" numberOfLines={1}>
                {center.under}
              </Text>
            ) : null}
          </View>
        </View>
        <View style={styles.legend}>
          {spec.labels.map((label, i) => (
            <Pressable
              // biome-ignore lint/suspicious/noArrayIndexKey: the slices, in order
              key={i}
              onPress={() => toggle(i)}
              accessibilityRole="button"
              accessibilityLabel={`${label}: ${formatChartValue(values[i] ?? 0, spec.unit, i18n.language)}`}
              style={({ pressed }) => [
                styles.legendRow,
                picked !== null && picked !== i ? styles.dim : null,
                pressed && styles.pressed,
              ]}
            >
              <View style={[styles.swatch, { backgroundColor: slices[i % slices.length] }]} />
              <Text variant="subhead" tone="ink2" numberOfLines={1} style={styles.flex}>
                {label}
              </Text>
              <Text variant="subhead" tone="ink" style={[styles.num, styles.strong]}>
                {formatChartValue(Math.round((shares[i] ?? 0) * 100), "%", i18n.language)}
              </Text>
            </Pressable>
          ))}
        </View>
      </View>
      {onPick ? null : (
        <Picked
          text={
            picked === null
              ? null
              : `${spec.labels[picked]} · ${formatChartValue(values[picked] ?? 0, spec.unit, i18n.language)}`
          }
        />
      )}
    </View>
  );
}

/* ---------- number ---------- */

function BigNumber({
  spec,
  accent,
  big,
  still,
}: {
  spec: ChartSpec;
  accent: AgentColorName;
  big: boolean;
  still: boolean;
}) {
  const { i18n } = useTranslation();
  const c = useColors();
  const hasLine = spec.labels.length > 1 && (spec.series[0]?.values.length ?? 0) > 1;
  const delta = spec.delta ? deltaParts(spec.delta) : null;
  return (
    <View style={styles.number}>
      <View>
        <Text style={[styles.numValue, { color: c.ink, fontSize: big ? 64 : 40, lineHeight: big ? 68 : 44 }]}>
          {formatChartValue(spec.value ?? 0, spec.unit, i18n.language)}
        </Text>
        {delta ? (
          // Green going up; going down or with no sign in the words' own tone (a fall can be good news).
          <Text variant="subhead" style={[styles.strong, { color: delta.way === "up" ? c.ok : c.ink2 }]}>
            {delta.text}
          </Text>
        ) : null}
      </View>
      {hasLine ? (
        <View style={styles.flex}>
          <Line spec={spec} accent={accent} big={big} spark height={big ? 100 : 52} still={still} />
        </View>
      ) : null}
    </View>
  );
}

/** A bar's rounded ends, its track's and its fill's: half a one-series bar's height, so its ends are round. */
const BAR_RADIUS = 4;
/** Between two columns, and between their labels under them. */
const COLUMN_GAP = 8;

const styles = StyleSheet.create({
  // The title's first line and full screen beside it, the button's middle on that line's.
  head: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  titles: { flex: 1 },
  headTool: { marginTop: -4, marginRight: -4 },
  // Semibold on iOS, Material's medium on Android (which has no semibold).
  strong: { fontWeight: weightOn(os, weights.semibold) },
  // Each row its line over its bar, a step apart from the next row.
  bars: { gap: 12 },
  barRow: { gap: 4 },
  barLine: { flexDirection: "row", alignItems: "baseline", gap: 8 },
  dim: { opacity: 0.5 },
  pressed: { opacity: 0.6 },
  railTrack: { borderRadius: BAR_RADIUS, overflow: "hidden" },
  seriesTrack: { position: "relative", borderRadius: BAR_RADIUS },
  // A series' thin lane with its bar inside, the lanes of one row a hair apart.
  lanes: { gap: 4 },
  lane: { overflow: "hidden" },
  across: { top: 0, bottom: 0 },
  stackRoom: { marginTop: 20 },
  seriesBar: { position: "absolute", borderRadius: BAR_RADIUS },
  square: { borderRadius: 0 },
  roundTop: { borderRadius: 0, borderTopLeftRadius: BAR_RADIUS, borderTopRightRadius: BAR_RADIUS },
  roundEnd: { borderRadius: 0, borderTopRightRadius: BAR_RADIUS, borderBottomRightRadius: BAR_RADIUS },
  columns: {
    flexDirection: "row",
    alignItems: "stretch",
    gap: COLUMN_GAP,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  column: { flex: 1, minWidth: 0 },
  columnTotal: {
    position: "absolute",
    left: 0,
    right: 0,
    lineHeight: 16,
    textAlign: "center",
    paddingBottom: 4,
    fontVariant: ["tabular-nums"],
  },
  columnLabels: { flexDirection: "row", gap: COLUMN_GAP, paddingTop: 8 },
  columnLabel: { flex: 1, minWidth: 0, textAlign: "center" },
  seriesLegend: { flexDirection: "row", flexWrap: "wrap", columnGap: 16, rowGap: 4, paddingBottom: 16 },
  legendItem: { flexDirection: "row", alignItems: "center", gap: 8 },
  key: { width: 12, height: 6, borderRadius: 3 },
  keyStroke: { height: 2.5 },
  picked: { paddingTop: 8, fontVariant: ["tabular-nums"] },
  pie: { flexDirection: "row", alignItems: "center", gap: 24 },
  // The hole's words, inside the ring's inner edge.
  pieCenter: { alignItems: "center", justifyContent: "center", paddingHorizontal: 24 },
  legend: { flex: 1, gap: 8 },
  legendRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  swatch: { width: 10, height: 10, borderRadius: 3 },
  num: { fontVariant: ["tabular-nums"] },
  flex: { flex: 1 },
  number: { flexDirection: "row", alignItems: "flex-end", gap: 16 },
  numValue: { fontWeight: "700", letterSpacing: -0.5, fontVariant: ["tabular-nums"] },
  sheet: { flex: 1 },
  gone: { flex: 1, justifyContent: "center", padding: 24 },
  sheetTitle: { paddingHorizontal: 16 },
  sheetBody: { paddingHorizontal: 16, paddingTop: 14, gap: 20 },
});
