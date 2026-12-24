import { Canvas, Path, Rect, RoundedRect, Skia } from "@shopify/react-native-skia";
import { type ReactNode, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { type LayoutChangeEvent, type StyleProp, StyleSheet, type TextStyle, View } from "react-native";
import { CHROME_MAX_SCALE, Icon, Text, useTheme } from "@/ui";
import { SPACE } from "@/ui/rhythm";
import { Line } from "../chat/ChartCard";
import { DitherShape } from "./Dither";
import {
  boardPairLayout,
  DAY_DENSITY,
  type DaysSpec,
  daysGrid,
  type FunnelSpec,
  funnelSteps,
  PART_DENSITY,
  type RankSpec,
  rankShares,
  type ShareSpec,
  type StatsSpec,
  type StatusSpec,
  scoreFontRatio,
  shareParts,
  statColumns,
  statSize,
  tickOf,
  weeksThatFit,
} from "./kinds";
import { dotsFigure, formatWidgetNumber, roundRectPath, type WidgetTone, widgetTones } from "./logic";
import { SCORE_PAIR_WIDTH, ScorePlate, useCardLook, voiceStyle } from "./WidgetLook";

/**
 * The newer widget kinds on the phone (ADR 0135), as the web draws them: numbers side by side, a ranking, a calendar of
 * days, services and their checks, a funnel and the parts of a whole. Bars, ticks and cells in the agent's dither (one
 * canvas per chart, never one per bar), numbers tabular, and each list's columns the same on every row: a name, its
 * bar, its value at the right edge.
 */

type Box = { x: number; y: number; width: number; height: number };

/**
 * Where each row's slot (its bar, its ticks, a swatch) is inside the list that holds them, from the rows' and the
 * slots' own layouts: one canvas under the list draws them all where the text put them, at any text size.
 */
function useSlots(count: number) {
  const [rows, setRows] = useState<{ x: number; y: number }[]>([]);
  const [slots, setSlots] = useState<Box[]>([]);
  const onRow = (i: number) => (e: LayoutChangeEvent) => {
    const { x, y } = e.nativeEvent.layout;
    setRows((was) => (was[i]?.x === x && was[i]?.y === y ? was : Object.assign([...was], { [i]: { x, y } })));
  };
  const onSlot = (i: number) => (e: LayoutChangeEvent) => {
    const { x, y, width, height } = e.nativeEvent.layout;
    setSlots((was) => {
      const a = was[i];
      return a && a.x === x && a.y === y && a.width === width && a.height === height
        ? was
        : Object.assign([...was], { [i]: { x, y, width, height } });
    });
  };
  const rects: Box[] | null = useMemo(() => {
    const all: Box[] = [];
    for (let i = 0; i < count; i++) {
      const r = rows[i];
      const s = slots[i];
      if (!r || !s || s.width <= 0) return null;
      all.push({ x: r.x + s.x, y: r.y + s.y, width: s.width, height: s.height });
    }
    return all;
  }, [rows, slots, count]);
  return { rects, onRow, onSlot };
}

/** A canvas over the whole list, under its words; empty until every slot is placed. */
function SlotCanvas({ children, show }: { children: ReactNode; show: boolean }) {
  if (!show) return null;
  return (
    <Canvas pointerEvents="none" style={StyleSheet.absoluteFill}>
      {children}
    </Canvas>
  );
}

/** How a value moved: in the good color or the attention one, as the number's own line says it. */
export function Delta({
  delta,
  style,
}: {
  delta?: { text: string; up: boolean } | undefined;
  style?: StyleProp<TextStyle>;
}) {
  const { colors: c } = useTheme();
  if (!delta) return null;
  return (
    <Text variant="label" numberOfLines={1} style={[style, { color: delta.up ? c.ok : c.danger }]}>
      {delta.text}
    </Text>
  );
}

// ── Numbers side by side ─────────────────────────────────────────────────────

/** Two to four numbers of one story, each with its name, how it moved and a short line; a hairline between them. */
export function Stats({
  spec,
  color,
  wide,
  featured,
}: {
  spec: StatsSpec;
  color: WidgetTone;
  wide: boolean;
  featured: boolean;
}) {
  const { i18n } = useTranslation();
  const { colors: c } = useTheme();
  // On a card with a look its numbers speak in its voice (ADR 0324 §1).
  const look = useCardLook();
  const voice = look ? voiceStyle(look.voice) : null;
  const figure = (text: string) => (look?.voice === "dots" ? dotsFigure(text) : text);
  const items = spec.items.slice(0, 4);
  if (featured && !look?.score) {
    return <BoardPair items={items} locale={i18n.language} />;
  }
  if (look?.score) {
    const values = items.map((it) =>
      [it.prefix, figure(formatWidgetNumber(it.value, i18n.language)), it.suffix].filter(Boolean).join(" "),
    );
    const fontRatio = scoreFontRatio(values, look.voice);
    return (
      <View style={[styles.scoreRow, featured && styles.boardScore]}>
        {items.map((it, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the two metrics keep their positions
          <View key={index} style={[styles.stat, styles.score]} accessible>
            {featured && <ScorePlate value={values[index]} fontRatio={fontRatio} />}
            <Text
              variant={featured ? "footnote" : "body"}
              tone="muted"
              numberOfLines={featured ? 2 : 1}
              adjustsFontSizeToFit
              style={featured ? styles.centered : styles.scoreLabel}
            >
              {it.label}
            </Text>
            {!featured && <ScorePlate value={values[index]} fontRatio={fontRatio} />}
            <Delta delta={it.delta} />
          </View>
        ))}
      </View>
    );
  }
  const columns = statColumns(items.length, wide);
  const size = statSize(columns);
  const rows: (typeof items)[] = [];
  for (let i = 0; i < items.length; i += columns) rows.push(items.slice(i, i + columns));
  return (
    <View style={styles.statRows}>
      {rows.map((row, r) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the rows of one widget, in order
        <View key={r} style={styles.statRow}>
          {row.map((it, i) => (
            <View
              // biome-ignore lint/suspicious/noArrayIndexKey: the numbers of one widget, in order
              key={i}
              style={[
                styles.stat,
                i > 0 ? { borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: c.line2, paddingLeft: 12 } : null,
              ]}
            >
              <Text variant="footnote" tone="muted" numberOfLines={1}>
                {it.label}
              </Text>
              <View style={styles.statFigure}>
                {it.prefix ? <Text style={[styles.statAffix, { color: c.muted }]}>{it.prefix}</Text> : null}
                <Text
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.7}
                  style={[styles.statValue, voice, { fontSize: size, lineHeight: size + 4, color: c.ink }]}
                >
                  {figure(formatWidgetNumber(it.value, i18n.language))}
                  {it.suffix ? <Text style={[styles.statAffix, { color: c.muted }]}>{` ${it.suffix}`}</Text> : null}
                </Text>
              </View>
              <Delta delta={it.delta} />
              {it.spark && it.spark.length > 1 ? (
                <View style={styles.statSpark}>
                  <Line
                    spec={{
                      type: "line",
                      title: "",
                      labels: it.spark.map((_, k) => String(k)),
                      series: [{ name: "", values: it.spark }],
                    }}
                    accent={color}
                    big={false}
                    spark
                    height={28}
                  />
                </View>
              ) : null}
            </View>
          ))}
          {/* A last row short of a number keeps its columns as wide as the rows over it. */}
          {row.length < columns
            ? // biome-ignore lint/suspicious/noArrayIndexKey: empty places at a row's end, in order
              Array.from({ length: columns - row.length }, (_, k) => <View key={`pad${k}`} style={styles.stat} />)
            : null}
        </View>
      ))}
    </View>
  );
}

/** Keep both values at one size. Let a grouped reading borrow room from its neighbour before shrinking them. */
function BoardPair({ items, locale }: { items: StatsSpec["items"]; locale: string }) {
  const { colors: c } = useTheme();
  const [width, setWidth] = useState(0);
  const values = items.map((item) =>
    [item.prefix, formatWidgetNumber(item.value, locale), item.suffix].filter(Boolean).join(" "),
  );
  const { widths, size } = boardPairLayout(
    values[0] ?? "",
    values[1] ?? "",
    width - SPACE[4],
    items.map((it) => it.label),
  );
  return (
    <View style={styles.pair} onLayout={(e) => setWidth(Math.round(e.nativeEvent.layout.width))}>
      {items.map((item, index) => (
        <View
          // biome-ignore lint/suspicious/noArrayIndexKey: the two readings keep their positions
          key={index}
          accessible
          style={[
            styles.pairItem,
            { flex: widths[index] },
            index === 0 ? styles.pairFirst : [styles.pairSecond, { borderLeftColor: c.line2 }],
          ]}
        >
          <Text variant="display" numberOfLines={1} adjustsFontSizeToFit style={[styles.pairValue, { fontSize: size }]}>
            {values[index]}
          </Text>
          <Text variant="footnote" tone="muted" style={styles.centered}>
            {item.label}
          </Text>
          <Delta delta={item.delta} style={styles.centered} />
        </View>
      ))}
    </View>
  );
}

// ── A ranking ────────────────────────────────────────────────────────────────

/** A name per row, its bar lying down and its number at the right edge; the unit once, over the numbers. */
export function Rank({ spec, color }: { spec: RankSpec; color: WidgetTone }) {
  const { i18n } = useTranslation();
  const { colors: c, scheme } = useTheme();
  const tones = widgetTones(color, scheme === "dark");
  const rows = spec.rows.slice(0, 8);
  const shares = rankShares(rows.map((r) => r.value));
  const deltas = rows.some((r) => r.delta);
  const slots = useSlots(rows.length);
  return (
    <View>
      {spec.unit?.trim() ? (
        <Text
          variant="caption"
          tone="faint"
          numberOfLines={1}
          maxFontSizeMultiplier={CHROME_MAX_SCALE}
          style={styles.unitRight}
        >
          {spec.unit.trim()}
        </Text>
      ) : null}
      <View style={styles.list}>
        <SlotCanvas show={Boolean(slots.rects)}>
          {slots.rects?.map((r, i) => {
            const w = Math.max(3, Math.round(r.width * (shares[i] ?? 0)));
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: the bars of one widget, in order
              <Bar key={i} at={r} fill={w} track={c.plate} tone={tones} />
            );
          })}
        </SlotCanvas>
        {rows.map((row, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the rows of one widget, in order
          <View key={i} onLayout={slots.onRow(i)} style={styles.rankRow}>
            <Text variant="subhead" tone="ink2" numberOfLines={1} style={styles.rankLabel}>
              {row.label}
            </Text>
            <View onLayout={slots.onSlot(i)} style={styles.rankBar} />
            {deltas ? <Delta delta={row.delta} style={styles.rankDelta} /> : null}
            {deltas && !row.delta ? <View style={styles.rankDelta} /> : null}
            <Text
              variant="subhead"
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.6}
              style={[styles.valueRight, styles.rankValue, { color: c.ink }]}
            >
              {formatWidgetNumber(row.value, i18n.language)}
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
}

/** A bar lying down in its slot: the track, then the dither in the agent's tones with its outline. */
function Bar({
  at,
  fill,
  track,
  tone,
  lost,
}: {
  at: Box;
  fill: number;
  track: string;
  tone: { fill: string; stroke: string };
  /** A funnel's step: the room this step lost, after what it kept, in a light dither and no outline. */
  lost?: number;
}) {
  const r = Math.min(3, at.height / 2);
  return (
    <>
      <RoundedRect x={at.x} y={at.y} width={at.width} height={at.height} r={r} color={track} />
      {lost && lost > 0 ? (
        <DitherShape
          x={at.x + fill}
          y={at.y}
          width={lost}
          height={at.height}
          shape={roundRectPath(0, 0, lost, at.height, 0)}
          fill={tone.fill}
          density={0.3}
        />
      ) : null}
      <DitherShape
        x={at.x}
        y={at.y}
        width={fill}
        height={at.height}
        shape={roundRectPath(0.75, 0.75, fill - 1.5, at.height - 1.5, Math.max(0, r - 0.75))}
        fill={tone.fill}
        stroke={tone.stroke}
      />
    </>
  );
}

// ── A funnel ─────────────────────────────────────────────────────────────────

/**
 * Steps that lose people on the way: a row each, its name with how many of the step before went on, its number at the
 * right edge, and under them a track the first step wide (full: got here; light: lost at this step).
 */
export function Funnel({ spec, color }: { spec: FunnelSpec; color: WidgetTone }) {
  const { t, i18n } = useTranslation();
  const { colors: c, scheme } = useTheme();
  const tones = widgetTones(color, scheme === "dark");
  const steps = funnelSteps(spec.steps.slice(0, 6));
  const slots = useSlots(steps.length);
  return (
    <View style={styles.list}>
      <SlotCanvas show={Boolean(slots.rects)}>
        {slots.rects?.map((r, i) => {
          const s = steps[i];
          if (!s) return null;
          const kept = Math.max(3, Math.round(r.width * s.kept));
          const lost = Math.min(r.width - kept, Math.round(r.width * s.lost));
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: the steps of one widget, in order
            <Bar key={i} at={r} fill={kept} lost={lost} track={c.plate} tone={tones} />
          );
        })}
      </SlotCanvas>
      {steps.map((s, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the steps of one widget, in order
        <View key={i} onLayout={slots.onRow(i)} style={styles.funnelRow}>
          <View style={styles.funnelLine}>
            <Text variant="subhead" tone="ink2" numberOfLines={1} style={styles.grow}>
              {s.label}
              {s.went === null ? null : (
                <Text variant="footnote" tone="faint">
                  {`  ${t("widgets.kindWords.went", { pct: `${s.went}%` })}`}
                </Text>
              )}
            </Text>
            <Text variant="subhead" numberOfLines={1} style={[styles.valueRight, { color: c.ink }]}>
              {formatWidgetNumber(s.value, i18n.language)}
            </Text>
          </View>
          <View onLayout={slots.onSlot(i)} style={styles.funnelBar} />
        </View>
      ))}
    </View>
  );
}

// ── Services and their checks ────────────────────────────────────────────────

/** The widest a service's name and its state's words may take on the row. */
const LABEL_MAX = 132;
const VALUE_MAX = 118;

/**
 * A service per row: its mark, its name, its last checks as ticks (passed in the agent's tone, slow or down in the
 * attention one) and its state in words. Every row's ticks start and end on the same columns: the names and the words
 * take the widest one's room.
 */
export function Status({ spec, color }: { spec: StatusSpec; color: WidgetTone }) {
  const { colors: c, scheme } = useTheme();
  const tones = widgetTones(color, scheme === "dark");
  const rows = spec.rows.slice(0, 6);
  const slots = useSlots(rows.length);
  // The names' and the words' columns: as wide as their widest (measured), so every strip of ticks lines up.
  const [labelW, setLabelW] = useState<number[]>([]);
  const [valueW, setValueW] = useState<number[]>([]);
  const measured = labelW.filter(Boolean).length === rows.length && valueW.filter(Boolean).length === rows.length;
  // A long name or state never squeezes the ticks away: the columns stop at these.
  const labelCol = measured ? Math.min(LABEL_MAX, Math.max(...labelW)) : undefined;
  const valueCol = measured ? Math.min(VALUE_MAX, Math.max(...valueW)) : undefined;
  const keep = (set: typeof setLabelW, i: number) => (e: LayoutChangeEvent) => {
    const w = Math.ceil(e.nativeEvent.layout.width);
    set((was) => (was[i] === w ? was : Object.assign([...was], { [i]: w })));
  };
  return (
    <View style={styles.list}>
      <SlotCanvas show={Boolean(slots.rects)}>
        {slots.rects?.map((r, i) => {
          const checks = rows[i]?.checks ?? [];
          const n = Math.max(1, checks.length);
          const gap = n > 40 ? 1 : 2;
          const w = (r.width - gap * (n - 1)) / n;
          return checks.map((check, k) => {
            const kind = tickOf(check);
            return (
              <Rect
                // biome-ignore lint/suspicious/noArrayIndexKey: one service's checks, in order
                key={`${i}-${k}`}
                x={r.x + k * (w + gap)}
                y={r.y}
                width={Math.max(1, w)}
                height={r.height}
                color={kind === "ok" ? tones.stroke : c.warn}
                opacity={kind === "down" ? 1 : 0.55}
              />
            );
          });
        })}
      </SlotCanvas>
      {rows.map((row, i) => (
        <View
          // biome-ignore lint/suspicious/noArrayIndexKey: the services of one widget, in order
          key={i}
          onLayout={slots.onRow(i)}
          style={[
            styles.statusRow,
            i > 0 ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.line2 } : null,
          ]}
        >
          <Icon
            name={row.state === "ok" ? "check" : "info"}
            size={15}
            color={row.state === "ok" ? tones.stroke : c.warn}
          />
          <View style={labelCol ? { width: labelCol } : styles.measuring}>
            <Text variant="subhead" tone="ink2" numberOfLines={1} onLayout={labelCol ? undefined : keep(setLabelW, i)}>
              {row.label}
            </Text>
          </View>
          <View onLayout={slots.onSlot(i)} style={styles.ticks} />
          <View style={valueCol ? { width: valueCol } : styles.measuring}>
            <Text
              variant="footnote"
              numberOfLines={1}
              onLayout={valueCol ? undefined : keep(setValueW, i)}
              style={[
                styles.valueRight,
                row.state === "ok" ? { color: c.muted } : { color: c.warn, fontWeight: "600" },
              ]}
            >
              {row.value}
            </Text>
          </View>
        </View>
      ))}
    </View>
  );
}

// ── Parts of a whole ─────────────────────────────────────────────────────────

/** One bar cut in the agent's dither (the largest part densest), and the legend two by two with each part's percent. */
export function Share({ spec, color }: { spec: ShareSpec; color: WidgetTone }) {
  const { colors: c, scheme } = useTheme();
  const tones = widgetTones(color, scheme === "dark");
  const parts = shareParts(spec.parts.slice(0, 5));
  const [width, setWidth] = useState(0);
  const legend = useSlots(parts.length);
  const height = 28;
  const gap = 3;
  // Each part's room on the bar: its share of what the gaps leave, a sliver at the least.
  const room = Math.max(0, width - gap * (parts.length - 1));
  let x = 0;
  const segments = parts.map((p) => {
    const w = Math.max(4, Math.round(room * p.share));
    const at = x;
    x += w + gap;
    return { at, w };
  });
  return (
    <View style={styles.share}>
      <View onLayout={(e) => setWidth(Math.round(e.nativeEvent.layout.width))} style={{ height }}>
        {width > 0 ? (
          <Canvas pointerEvents="none" style={StyleSheet.absoluteFill}>
            {segments.map((s, i) => (
              <DitherShape
                // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one widget, in order
                key={i}
                x={s.at}
                y={0}
                width={s.w}
                height={height}
                shape={roundRectPath(0.75, 0.75, s.w - 1.5, height - 1.5, 3.25)}
                fill={tones.fill}
                stroke={tones.stroke}
                density={PART_DENSITY[i] ?? 0.07}
              />
            ))}
          </Canvas>
        ) : null}
      </View>
      <View style={[styles.legend, styles.list]}>
        <SlotCanvas show={Boolean(legend.rects)}>
          {legend.rects?.map((r, i) => (
            <DitherShape
              // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one widget, in order
              key={i}
              x={r.x}
              y={r.y}
              width={r.width}
              height={r.height}
              shape={roundRectPath(0.75, 0.75, r.width - 1.5, r.height - 1.5, 2.25)}
              fill={tones.fill}
              stroke={tones.stroke}
              density={PART_DENSITY[i] ?? 0.07}
            />
          ))}
        </SlotCanvas>
        {parts.map((p, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one widget, in order
          <View key={i} onLayout={legend.onRow(i)} style={styles.legendItem}>
            <View onLayout={legend.onSlot(i)} style={styles.swatch} />
            <Text variant="subhead" tone="ink2" numberOfLines={1} style={styles.grow}>
              {p.label}
            </Text>
            <Text variant="subhead" numberOfLines={1} style={[styles.valueRight, { color: c.ink }]}>
              {`${p.pct}%`}
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
}

// ── Days ─────────────────────────────────────────────────────────────────────

const CELL_GAP = 2;
const WEEKDAY_COL = 14;

/**
 * A calendar of days: a column a week (Monday on top), each day a cell in the agent's dither, denser the more it had,
 * the last day marked; the months over their first week, the weekdays down the side, and the key under it. As many
 * of the latest weeks as fit cells of at least 9 points.
 */
export function Days({ spec, color }: { spec: DaysSpec; color: WidgetTone }) {
  const { t, i18n } = useTranslation();
  const { colors: c, scheme } = useTheme();
  const tones = widgetTones(color, scheme === "dark");
  const [width, setWidth] = useState(0);
  const weeks = width > 0 ? weeksThatFit(width, 9, CELL_GAP, WEEKDAY_COL) : 0;
  const grid = useMemo(() => daysGrid(spec.values, spec.end, weeks || undefined), [spec.values, spec.end, weeks]);
  const cell = grid.weeks > 0 ? Math.floor((width - WEEKDAY_COL - CELL_GAP * (grid.weeks - 1)) / grid.weeks) : 0;
  const height = cell > 0 ? 7 * cell + 6 * CELL_GAP : 0;
  const xOf = (week: number) => WEEKDAY_COL + week * (cell + CELL_GAP);
  const yOf = (day: number) => day * (cell + CELL_GAP);
  // Each level's cells as one shape: four dithers and one plate for the empty days, never a shape per day.
  const shapes = useMemo(() => {
    const byLevel: string[][] = [[], [], [], [], []];
    for (const d of grid.cells) {
      const x = WEEKDAY_COL + d.week * (cell + CELL_GAP);
      byLevel[d.level]?.push(roundRectPath(x, d.day * (cell + CELL_GAP), cell, cell, 2));
    }
    return byLevel.map((parts) => parts.join(" "));
  }, [grid.cells, cell]);
  const empty = useMemo(() => (shapes[0] ? Skia.Path.MakeFromSVGString(shapes[0]) : null), [shapes]);
  const today = grid.cells.find((d) => d.today);
  const months = useMemo(() => {
    const name = new Intl.DateTimeFormat(i18n.language, { month: "short", timeZone: "UTC" });
    return grid.months.map((m) => ({
      ...m,
      word: name.format(new Date(Date.UTC(2026, m.month, 15))).replace(/\.$/, ""),
    }));
  }, [grid.months, i18n.language]);
  const weekdays = useMemo(() => {
    const name = new Intl.DateTimeFormat(i18n.language, { weekday: "narrow", timeZone: "UTC" });
    // 2026-01-05 is a Monday.
    return [0, 1, 2, 3, 4, 5, 6].map((d) => name.format(new Date(Date.UTC(2026, 0, 5 + d))));
  }, [i18n.language]);
  return (
    <View style={styles.days}>
      <View style={styles.months}>
        {cell > 0
          ? months.map((m) => (
              <Text
                key={m.week}
                variant="caption"
                tone="faint"
                numberOfLines={1}
                maxFontSizeMultiplier={CHROME_MAX_SCALE}
                style={[styles.month, { left: xOf(m.week) }]}
              >
                {m.word}
              </Text>
            ))
          : null}
      </View>
      <View onLayout={(e) => setWidth(Math.round(e.nativeEvent.layout.width))} style={{ height: height || 1 }}>
        {cell > 0 ? (
          <>
            <Canvas pointerEvents="none" style={StyleSheet.absoluteFill}>
              {empty ? <Path path={empty} color={c.plate} /> : null}
              {[1, 2, 3, 4].map((level) =>
                shapes[level] ? (
                  <DitherShape
                    key={level}
                    width={width}
                    height={height}
                    shape={shapes[level] ?? ""}
                    fill={tones.fill}
                    density={DAY_DENSITY[level - 1] ?? 0.5}
                  />
                ) : null,
              )}
              {today ? (
                <RoundedRect
                  x={xOf(today.week) + 0.75}
                  y={yOf(today.day) + 0.75}
                  width={cell - 1.5}
                  height={cell - 1.5}
                  r={2}
                  color={c.ink}
                  style="stroke"
                  strokeWidth={1.5}
                />
              ) : null}
            </Canvas>
            {[0, 2, 4, 6].map((d) => (
              <Text
                key={d}
                variant="caption"
                tone="faint"
                maxFontSizeMultiplier={CHROME_MAX_SCALE}
                style={[styles.weekday, { top: yOf(d) + cell / 2 - 7 }]}
              >
                {weekdays[d]}
              </Text>
            ))}
          </>
        ) : null}
      </View>
      <View style={styles.key}>
        <Text variant="caption" tone="faint" maxFontSizeMultiplier={CHROME_MAX_SCALE}>
          {t("widgets.kindWords.fewer")}
        </Text>
        <Canvas pointerEvents="none" style={styles.keyCells}>
          {[1, 2, 3, 4].map((level, i) => (
            <DitherShape
              key={level}
              x={i * 13}
              y={0}
              width={10}
              height={10}
              shape={roundRectPath(0, 0, 10, 10, 2)}
              fill={tones.fill}
              density={DAY_DENSITY[level - 1] ?? 0.5}
            />
          ))}
        </Canvas>
        <Text variant="caption" tone="faint" maxFontSizeMultiplier={CHROME_MAX_SCALE}>
          {t("widgets.kindWords.more")}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  grow: { flex: 1, minWidth: 0 },
  list: { position: "relative" },
  valueRight: { fontWeight: "600", fontVariant: ["tabular-nums"], textAlign: "right" },
  unitRight: { textAlign: "right", marginBottom: 4 },
  // Numbers side by side.
  statRows: { gap: 14 },
  pair: { flexDirection: "row", paddingVertical: SPACE[2] },
  pairItem: { minWidth: 0, gap: SPACE[1] },
  pairFirst: { paddingRight: SPACE[2] },
  pairSecond: { paddingLeft: SPACE[2], borderLeftWidth: StyleSheet.hairlineWidth },
  pairValue: {
    textAlign: "center",
    lineHeight: 44,
    fontVariant: ["tabular-nums"],
    fontWeight: "700",
    letterSpacing: -0.9,
  },
  centered: { textAlign: "center" },
  scoreRow: { flexDirection: "row", width: "100%", maxWidth: SCORE_PAIR_WIDTH, alignSelf: "center", gap: 16 },
  boardScore: { gap: 8, maxWidth: 216 },
  score: { gap: 4 },
  scoreLabel: { marginLeft: 4 },
  statRow: { flexDirection: "row", gap: 12 },
  stat: { flex: 1, minWidth: 0, gap: 2 },
  statFigure: { flexDirection: "row", alignItems: "baseline", gap: 3, minWidth: 0 },
  statValue: { fontWeight: "700", letterSpacing: -0.6, fontVariant: ["tabular-nums"], flexShrink: 1 },
  statAffix: { fontSize: 14, fontWeight: "600", letterSpacing: 0 },
  statSpark: { marginTop: 6 },
  // A ranking: the name's column, the bar, how it moved and the number, the same on every row.
  rankRow: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 5 },
  rankLabel: { width: "34%" },
  rankBar: { flex: 1, height: 10 },
  rankDelta: { width: 46, textAlign: "right" },
  rankValue: { width: 58 },
  // A funnel.
  funnelRow: { gap: 5, paddingVertical: 5 },
  funnelLine: { flexDirection: "row", alignItems: "baseline", gap: 10 },
  funnelBar: { height: 8 },
  // Services.
  statusRow: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 8 },
  // While the columns are measured, a word takes its own width.
  measuring: { flexShrink: 0 },
  ticks: { flex: 1, height: 16, minWidth: 24 },
  // Parts of a whole.
  share: { gap: 14 },
  legend: { flexDirection: "row", flexWrap: "wrap", rowGap: 8 },
  legendItem: { width: "50%", flexDirection: "row", alignItems: "center", gap: 8, paddingRight: 12 },
  swatch: { width: 14, height: 14 },
  // Days.
  days: { gap: 6 },
  months: { height: 14 },
  month: { position: "absolute", top: 0 },
  weekday: { position: "absolute", left: 0, width: WEEKDAY_COL - 2, lineHeight: 14 },
  key: { flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 6 },
  keyCells: { width: 49, height: 10 },
});
