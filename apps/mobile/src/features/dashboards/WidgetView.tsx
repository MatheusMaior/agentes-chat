import type {
  BarsWidgetSpec,
  GoalWidgetSpec,
  KpiWidgetSpec,
  LineWidgetSpec,
  ListWidgetSpec,
  TextWidgetSpec,
  WidgetHeight,
  WidgetKind,
  WidgetLastRun,
  WidgetSchedule,
  WidgetSpec,
  WidgetStatus,
  WidgetStep,
  WidgetWait,
  WidgetWidth,
} from "@agenteschat/client";
import { widgetCardStatus, widgetLastRunText, widgetStepActivity } from "@agenteschat/client";
import type { ChartSpec } from "@agenteschat/client/lib/chart";
import { type AgentColorName, mixHex } from "@agenteschat/ui/agent/engine";
import {
  areaCells,
  areaClip,
  CHART_CELL,
  chartAreaTones,
  chartInk,
  lineTops,
  nearestPoint,
  smoothPath,
} from "@agenteschat/ui/sky/chart";
import {
  standaloneReading,
  type WidgetBoardMode,
  type WidgetLook,
  wideWidgetNote,
  widgetCardLook,
} from "@agenteschat/ui/widgets/look";
import { phoneSpan } from "@agenteschat/ui/widgets/spec";
import { Canvas, DashPathEffect, Group, Path, Rect, Skia, Line as SkiaLine } from "@shopify/react-native-skia";
import { type ComponentRef, memo, type ReactNode, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  type LayoutChangeEvent,
  PixelRatio,
  Platform,
  type StyleProp,
  StyleSheet,
  type TextStyle,
  View,
} from "react-native";
import Animated, { Easing, FadeIn, useAnimatedStyle } from "react-native-reanimated";
import { useLivePaused } from "@/agent/live";
import { useDrawingClock } from "@/sky/clock";
import {
  CardHorizon,
  CHROME_MAX_SCALE,
  Icon,
  LineIcon,
  Pressable,
  PressScale,
  Text,
  TextCap,
  useFontScale,
  useReducedMotion,
  useTheme,
} from "@/ui";
import { Line, Picked } from "../chat/ChartCard";
import { AgentFace } from "../shared/Face";
import { useSurface } from "../shared/parts";
import { CustomButtons, type CustomHandlers, CustomView } from "./CustomView";
import { CellImage } from "./cell-image";
import { DitherShape } from "./Dither";
import { useAgentLook, useWidgetWords } from "./hooks";
import { noteOf } from "./kinds";
import { LoadingEdge } from "./LoadingEdge";
import {
  barValueText,
  barWords,
  bleedPoints,
  bleedSeries,
  bleedTip,
  dotsFigure,
  formatWidgetNumber,
  formatWithUnit,
  goalShare,
  hasTape,
  isTall,
  lookShade,
  pointTip,
  roundRectPath,
  shownButtons,
  shownWidgetTitle,
  softCardColor,
  stripCardHeight,
  topRoundedPath,
  type WidgetTone,
  widgetAgentLayout,
  widgetHasNotice,
  widgetTones,
} from "./logic";
import { Days, Delta, Funnel, Rank, Share, Stats, Status } from "./WidgetKinds";
import {
  type CardLook,
  CardLookProvider,
  GroundLayer,
  LookTheme,
  PixelProgress,
  SCORE_PAIR_WIDTH,
  ScoreNumber,
  Tape,
  useCardLook,
  voiceStyle,
} from "./WidgetLook";

/**
 * The phone's widget (ADR 0135): a block an agent keeps up to date, drawn from its spec like the web's. Numbers in
 * the app's sans at weight 700 with tabular figures; charts as the chat draws them (a clean stroke in the agent's
 * deep tone over a dither in its light one: the line is the chat's own); bars and a goal's fill as outlined shapes
 * filled with the same 1-point Bayer dither. A chart's unit is one quiet word above it (each bar reads only its
 * number); a note is a muted caption under a hairline. A number's trend (and a bare line on a board) runs edge to
 * edge along the card's bottom. Text has four roles: the title a label (13 semibold); what the card shows leads (the
 * number, a summary's first sentence at 17 semibold); then text at 15 and the detail at 13. While the agent builds it, a dither sweep; while it updates, the last data stays,
 * dimmed; when it failed, dimmed, its agent saying why in its balloon (ADR 0135 §22).
 */

/** The card's corners: three round ones and the design system's cut one (bottom left). */
const CARD_ROUND = 20;
const CARD_CUT = 6;
/** The card's corners as a style, for what stands around it (a reply's shadow and ring, ADR 0324 §6). */
export const WIDGET_CORNERS = {
  borderTopLeftRadius: CARD_ROUND,
  borderTopRightRadius: CARD_ROUND,
  borderBottomRightRadius: CARD_ROUND,
  borderBottomLeftRadius: CARD_CUT,
} as const;
/** With a look, its agent's face in the title line's corner (ADR 0324 §1). */
const CORNER_FACE = 20;
/** The room between a card's parts, on a board and on the strip. */
const GAP = 10;
const GAP_COMPACT = 8;
/**
 * The agent's word on a card (ADR 0135 §22): its balloon this far under the data; a trend this far under the balloon
 * (or the data), running into the card's bottom edge when it closes the card, else ending this far over the agent at
 * rest under it, its dither faded out by then; the agent at rest, with nothing to say, this far under what is over it.
 */
const BALLOON_TOP = 6;
const TREND_TOP = 12;
const TREND_BOTTOM = 6;
const REST_TOP = 6;

/**
 * Android measures a balloon's words with their letter spacing a hair narrower than its line breaking needs them, so
 * words that may wrap broke a short note in two ("vs." over "yesterday"). A trailing hair space adds that hair to the
 * measure, and a line's end leaves it out of the fit.
 */
const WRAP_SLACK = Platform.OS === "android" ? "\u200A" : "";
/** On the strip a trend takes the room the card's fixed height leaves, at least this tall. */
const COMPACT_TREND_LEAST = 24;

/** The card's padding: the edge-to-edge chart cancels it. */
const PAD_X = 18;
const PAD_Y = 16;
/** The home strip's card breathes the same all round (ADR 0135 §15). */
const COMPACT_PAD = 16;
/** A column's outline, a hair thinner than a goal's (the web's `.wk-bar__b`), its dither showing more (ADR 0135 §22). */
const COLUMN_EDGE = 1;
/** The build's band crosses the field once in this long, easing in and out. */
const SWEEP_MS = 1400;
const SWEEP_EASE = Easing.inOut(Easing.quad);

/** A view's laid-out width and height. */
function useBox(): [{ width: number; height: number }, (e: LayoutChangeEvent) => void] {
  const [box, setBox] = useState({ width: 0, height: 0 });
  return [
    box,
    (e) => {
      const width = Math.round(e.nativeEvent.layout.width);
      const height = Math.round(e.nativeEvent.layout.height);
      setBox((b) => (b.width === width && b.height === height ? b : { width, height }));
    },
  ];
}

function useWidth(): [number, (e: LayoutChangeEvent) => void] {
  const [width, setWidth] = useState(0);
  return [width, (e) => setWidth(Math.round(e.nativeEvent.layout.width))];
}

/** A series as the chat's chart spec, for its line. */
const lineSpec = (labels: string[], values: number[], unit?: string): ChartSpec => ({
  type: "line",
  title: "",
  labels,
  series: [{ name: "", values }],
  ...(unit ? { unit } : {}),
});

/** The rows a list shows on the home's strip. */
const COMPACT_ROWS = 3;
/** A strip card is short: a number and its line leave less room than a board's card, and that room still earns it. */
const COMPACT_HORIZON_ROOM = 56;

/** What a widget shows: its data by kind, the building sweep, or a quiet line when it has nothing yet. */
export const WidgetBody = memo(function WidgetBody({
  spec,
  status,
  agentId,
  needsAi = false,
  big = false,
  featured = false,
  bleed = false,
  compact = false,
  wide = false,
  mark,
  onLayout,
  pickable = false,
  showNote = true,
  tone,
  custom,
}: {
  spec: WidgetSpec | null;
  status: WidgetStatus;
  agentId: string;
  /** Its agent has no AI to build it with (`widgetNeedsAi`): with no data yet, the line says it builds once one is there. */
  needsAi?: boolean;
  /** The widget's own screen and the previews: bigger numbers and charts. */
  big?: boolean;
  /** On a board, center a standalone reading between the speaker and the controls. */
  featured?: boolean;
  /** The card draws the trend (or the bare line) along its bottom (`bleedSeries`): not here. */
  bleed?: boolean;
  /** The home's strip: the card's height, whole sentences only, the first rows only. */
  compact?: boolean;
  /** The strip's card takes two columns (an M or L widget): a line's note fits beside its number. */
  wide?: boolean;
  /** A state's mark (updating, waiting, failed) beside a number or a goal's share, where a small card has room. */
  mark?: ReactNode;
  /** Where the data ends: the card measures the room left under it (its horizon). */
  onLayout?: (e: LayoutChangeEvent) => void;
  /** Not a button itself (the widget's own screen): a tapped bar says its value. */
  pickable?: boolean;
  /**
   * The agent's note under the data: on a card the agent's foot says it (and, while it builds, what it is doing), so
   * the data stands alone there.
   */
  showNote?: boolean;
  /** Its charts' tone: its agent's color, or its look's (ADR 0324 §3). */
  tone?: WidgetTone | undefined;
  /** What a custom widget's buttons and ticks do here (ADR 0324 §5). */
  custom?: CustomHandlers | undefined;
}) {
  const { t } = useTranslation();
  const look = useAgentLook(agentId);
  if (!spec) {
    if (needsAi)
      return (
        <Text variant="footnote" tone="muted">
          {t("widgets.needsAi.body", { name: look.name })}
        </Text>
      );
    // On a card its agent's balloon says it failed (ADR 0135 §22): the empty data says nothing more.
    if (status === "failed")
      return showNote ? (
        <Text variant="footnote" tone="faint">
          {t("widgets.status.failed")}
        </Text>
      ) : null;
    return (
      <BuildingSweep
        color={look.color}
        text={t("widgets.status.building", { name: look.name })}
        showText={showNote}
        height={compact ? 44 : showNote ? 56 : 88}
      />
    );
  }
  if (status === "building") {
    return (
      <BuildingSweep
        color={look.color}
        text={t("widgets.status.building", { name: look.name })}
        showText={showNote}
        height={compact ? 44 : showNote ? 56 : 88}
      />
    );
  }
  // While it updates the last data stays as it was, legible (the card's edge and its foot say the agent is at it);
  // after a failure it dims.
  const dim = compact ? 1 : status === "failed" ? 0.5 : 1;
  return (
    // On the strip the columns take the card's room; anything else ends where its data does.
    <View
      onLayout={onLayout}
      style={[{ opacity: dim }, compact && (spec.kind === "bars" || spec.kind === "text") && styles.fill]}
    >
      <SpecBody
        spec={spec}
        color={tone ?? look.color}
        big={big || featured}
        featured={featured}
        bleed={bleed}
        compact={compact}
        wide={wide}
        mark={mark}
        pickable={pickable}
        showNote={showNote}
        custom={custom}
      />
    </View>
  );
});

function SpecBody({
  spec,
  color,
  big,
  featured,
  bleed,
  compact,
  wide,
  mark,
  pickable,
  showNote,
  custom,
}: {
  spec: WidgetSpec;
  color: WidgetTone;
  big: boolean;
  featured: boolean;
  bleed: boolean;
  compact: boolean;
  wide: boolean;
  mark?: ReactNode;
  pickable: boolean;
  showNote: boolean;
  custom?: CustomHandlers | undefined;
}) {
  switch (spec.kind) {
    case "kpi":
      return (
        <Kpi
          spec={spec}
          color={color}
          big={big}
          featured={featured}
          bleed={bleed}
          compact={compact}
          mark={mark}
          showNote={showNote}
        />
      );
    case "goal":
      return (
        <Goal
          spec={spec}
          color={color}
          big={big}
          featured={featured}
          compact={compact}
          mark={mark}
          showNote={showNote}
        />
      );
    case "bars":
      return compact ? (
        <CompactBars spec={spec} color={color} />
      ) : (
        <Bars spec={spec} color={color} big={big} pickable={pickable} showNote={showNote} />
      );
    case "line":
      return compact ? (
        <CompactLine spec={spec} wide={wide} showNote={showNote} />
      ) : (
        <LineBody spec={spec} color={color} big={big} bleed={bleed} showNote={showNote} />
      );
    case "list":
      return <List spec={spec} compact={compact} />;
    case "text":
      return <Summary spec={spec} compact={compact} />;
    case "stats":
      return (
        <View>
          <Stats spec={spec} color={color} wide={wide || big} featured={featured} />
          {showNote ? <Note text={spec.note} /> : null}
        </View>
      );
    case "rank":
      return (
        <View>
          <Rank spec={spec} color={color} />
          {showNote ? <Note text={spec.note} /> : null}
        </View>
      );
    case "days":
      return (
        <View>
          <Days spec={spec} color={color} />
          {showNote ? <Note text={spec.note} /> : null}
        </View>
      );
    case "status":
      return (
        <View>
          <Status spec={spec} color={color} />
          {showNote ? <Note text={spec.note} /> : null}
        </View>
      );
    case "funnel":
      return (
        <View>
          <Funnel spec={spec} color={color} />
          {showNote ? <Note text={spec.note} /> : null}
        </View>
      );
    case "share":
      return (
        <View>
          <Share spec={spec} color={color} />
          {showNote ? <Note text={spec.note} /> : null}
        </View>
      );
    case "custom":
      return (
        <View>
          <CustomView spec={spec} color={color} big={big} featured={featured} compact={compact} handlers={custom} />
          {showNote ? <Note text={spec.note} /> : null}
        </View>
      );
  }
}

/**
 * A number on a card with a look (ADR 0324 §1): larger, in the look's voice, shrinking to the card's width past it;
 * in dots its separators are round dots (`dotsFigure`). Null on the standard card.
 */
const numberLook = (look: CardLook | null, big: boolean): StyleProp<TextStyle> =>
  look?.lit ? [big ? styles.numLookBig : styles.numLook, voiceStyle(look.voice)] : null;
/** A number is never cut: on a look, alone in its card or on the home's strip it is set as small as it takes. */
const numberFit = (fits: boolean) => (fits ? { adjustsFontSizeToFit: true, minimumFontScale: 0.4 } : {});
const affixStyle = (look: CardLook | null): StyleProp<TextStyle> =>
  look?.lit ? [styles.affix, voiceStyle(look.voice), styles.affixLook] : styles.affix;
const voicedFigure = (text: string, look: CardLook | null) => (look?.voice === "dots" ? dotsFigure(text) : text);

/** The big number: what comes before and after it smaller, how it moved and the note each on a line, its trend. */
function Kpi({
  spec,
  color,
  big,
  featured,
  bleed,
  compact = false,
  mark,
  showNote = true,
}: {
  spec: KpiWidgetSpec;
  color: WidgetTone;
  big: boolean;
  featured: boolean;
  bleed: boolean;
  compact?: boolean;
  mark?: ReactNode;
  showNote?: boolean;
}) {
  const { i18n } = useTranslation();
  const { colors: c } = useTheme();
  const look = useCardLook();
  const spark = spec.spark ?? [];
  const trend = useMemo(
    () =>
      !bleed && spark.length > 1
        ? lineSpec(
            spark.map((_, i) => String(i)),
            spark,
          )
        : null,
    [spark, bleed],
  );
  const formatted = formatWidgetNumber(spec.value, i18n.language);
  const number = (
    <Text
      variant="display"
      numberOfLines={1}
      {...numberFit(look !== null || featured || compact)}
      style={[
        styles.num,
        big ? styles.numBig : null,
        numberLook(look, big),
        styles.shrink,
        { color: look?.score ? c.bg : c.ink },
      ]}
    >
      {voicedFigure(formatted, look)}
      {spec.suffix ? (
        <Text style={[affixStyle(look), { color: look?.score ? c.bg : c.muted }]}>{` ${spec.suffix}`}</Text>
      ) : null}
    </Text>
  );
  const figure = (
    <View style={[styles.figure, featured && styles.centerRow]}>
      {spec.prefix ? (
        <Text style={[affixStyle(look), { color: look?.score ? c.bg : c.muted }]}>{spec.prefix}</Text>
      ) : null}
      {number}
    </View>
  );
  return (
    <View>
      {/* What comes before the number ("US$") is a text of its own on the number's baseline: as the first, smaller
          part of the number's text, Android set the line's height by it and cut the top off the digits. */}
      <View style={styles.numRow}>
        <View style={styles.grow}>
          {look?.score ? (
            <ScoreNumber value={spec.prefix || spec.suffix ? undefined : formatted}>{figure}</ScoreNumber>
          ) : (
            figure
          )}
        </View>
        {mark}
      </View>
      {/* How it moved, on a line of its own (the quiet ink on the strip, one accent per screen: the waiting strip's;
          its color on a board), then the agent's note: neither cuts the other. */}
      {spec.delta && !(look?.score && !featured && !showNote && noteOf(spec)) ? (
        <Text
          variant="label"
          numberOfLines={1}
          style={[
            styles.delta,
            featured && styles.center,
            { color: compact ? c.ink2 : spec.delta.up ? c.ok : c.danger },
          ]}
        >
          {spec.delta.text}
        </Text>
      ) : null}
      {spec.note && showNote ? (
        <Text variant="footnote" tone={compact ? "faint" : "muted"} numberOfLines={compact ? 1 : 2}>
          {spec.note}
        </Text>
      ) : null}
      {trend ? (
        <View style={styles.spark}>
          <Line spec={trend} accent={color} big={false} spark height={big ? 60 : 30} />
        </View>
      ) : null}
    </View>
  );
}

/**
 * Progress towards a goal: the share, a track filled with the dither, the line and the note. On the strip a thinner
 * track and the line alone, whole in two lines (the note is on the widget's screen).
 */
function Goal({
  spec,
  color,
  big,
  featured,
  compact = false,
  mark,
  showNote = true,
}: {
  spec: GoalWidgetSpec;
  color: WidgetTone;
  big: boolean;
  featured: boolean;
  compact?: boolean;
  mark?: ReactNode;
  showNote?: boolean;
}) {
  const { colors: c, scheme } = useTheme();
  const look = useCardLook();
  const tones = widgetTones(color, scheme === "dark");
  const [width, onLayout] = useWidth();
  const height = big ? 16 : compact ? 8 : 12;
  // Inside the track's 1.5-point border.
  const inner = height - 3;
  const radius = Math.min(3, (inner - 1.5) / 2);
  const fill = Math.round(Math.max(0, width - 3) * goalShare(spec.pct));
  return (
    <View>
      <View style={[styles.numRow, featured && styles.centerRow]}>
        <Text
          variant="display"
          numberOfLines={1}
          {...numberFit(look !== null || compact)}
          style={[styles.num, big ? styles.numBig : null, numberLook(look, big), styles.shrink, { color: c.ink }]}
        >
          {voicedFigure(String(Math.round(spec.pct)), look)}
          <Text style={[affixStyle(look), { color: c.muted }]}>%</Text>
        </Text>
        {mark}
      </View>
      {look ? (
        // On a look its ten cells, as its other parts are drawn in pixels (ADR 0324 §1).
        <View style={styles.cells}>
          <PixelProgress pct={spec.pct} color={color} height={compact ? 8 : 12} />
        </View>
      ) : (
        <View onLayout={onLayout} style={[styles.track, { height, borderColor: c.line2 }]}>
          {fill > 3 ? (
            <Canvas style={{ width: fill, height: inner }}>
              <DitherShape
                width={fill}
                height={inner}
                shape={roundRectPath(0.75, 0.75, fill - 1.5, inner - 1.5, radius)}
                fill={tones.fill}
                stroke={tones.stroke}
              />
            </Canvas>
          ) : null}
        </View>
      )}
      <Text variant="footnote" tone="ink2" numberOfLines={big ? 3 : 2} style={featured && styles.center}>
        {spec.line}
        {spec.note && !compact && showNote ? (
          <Text variant="footnote" tone="faint">
            {` · ${spec.note}`}
          </Text>
        ) : null}
      </Text>
    </View>
  );
}

/** Columns with their value over them and their label under; the one an alert is about in the warning color. */
function Bars({
  spec,
  color,
  big,
  pickable,
  showNote = true,
}: {
  spec: BarsWidgetSpec;
  color: WidgetTone;
  big: boolean;
  pickable: boolean;
  showNote?: boolean;
}) {
  const { i18n } = useTranslation();
  const { colors: c, scheme } = useTheme();
  const tones = widgetTones(color, scheme === "dark");
  const [width, onLayout] = useWidth();
  const n = spec.values.length;
  const gap = n > 12 ? 3 : 8;
  const slot = n > 0 ? Math.max(0, (width - gap * (n - 1)) / n) : 0;
  const bw = Math.min(44, slot);
  const words = barWords(n, width);
  const height = big ? 140 : 84;
  const room = height - 18;
  const max = Math.max(0, ...spec.values) || 1;
  const [picked, setPicked] = useState<number | null>(null);
  const tip = pointTip(spec.labels, spec.values, (v) => formatWithUnit(v, spec.unit, i18n.language));
  const barHeight = (v: number) => Math.max(4, Math.round((Math.max(0, v) / max) * room));
  const dimmed = (i: number) => picked !== null && picked !== i;
  // A bar's own dimming in the canvas, as the column's view dims its value: the bar and its outline faded as one.
  const dimLayer = useMemo(() => {
    const paint = Skia.Paint();
    paint.setAlphaf(styles.dim.opacity);
    return paint;
  }, []);
  return (
    <View>
      <UnitTag unit={spec.unit} />
      <View onLayout={onLayout} style={[styles.bars, { height, gap }]}>
        {width > 0 && bw > 1 ? (
          // Every bar in one canvas under the columns: a native surface per chart, never one per bar (a board of bar
          // widgets held dozens). Each bar where its column centres it, on the pixel grid as the layout puts views.
          <Canvas pointerEvents="none" style={[styles.barsCanvas, { height: room }]}>
            {spec.values.map((v, i) => {
              const h = barHeight(v);
              return (
                // biome-ignore lint/suspicious/noArrayIndexKey: the bars of one widget, in order
                <Group key={i} layer={dimmed(i) ? dimLayer : false}>
                  <DitherShape
                    x={PixelRatio.roundToNearestPixel(i * (slot + gap) + (slot - bw) / 2)}
                    y={room - h}
                    width={bw}
                    height={h}
                    shape={topRoundedPath(0.5, 0.5, bw - 1, h - 0.5, 4)}
                    outline={topRoundedPath(0.5, 0.5, bw - 1, h - 0.5, 4, false)}
                    fill={tones.fill}
                    stroke={spec.alertIndex === i ? c.warn : tones.stroke}
                    strokeWidth={COLUMN_EDGE}
                  />
                </Group>
              );
            })}
          </Canvas>
        ) : null}
        {width > 0
          ? spec.values.map((v, i) => {
              const h = barHeight(v);
              const alert = spec.alertIndex === i;
              return (
                <Pressable
                  // biome-ignore lint/suspicious/noArrayIndexKey: the bars of one widget, in order
                  key={i}
                  disabled={!pickable}
                  onPress={() => setPicked((p) => (p === i ? null : i))}
                  style={[styles.bar, dimmed(i) ? styles.dim : null]}
                  accessible
                  accessibilityRole={pickable ? "button" : undefined}
                  accessibilityLabel={tip(i)}
                >
                  {words.values ? (
                    <Text
                      variant="caption"
                      numberOfLines={1}
                      // The short form already fits: this only guards a very large text size.
                      adjustsFontSizeToFit
                      minimumFontScale={0.75}
                      maxFontSizeMultiplier={CHROME_MAX_SCALE}
                      style={[styles.barValue, { color: alert ? c.warn : c.ink2 }]}
                    >
                      {barValueText(v, i18n.language, slot)}
                    </Text>
                  ) : null}
                  {/* The bar's room, drawn in the canvas under it: its value sits right over it. */}
                  {bw > 1 ? <View style={{ width: bw, height: h }} /> : null}
                </Pressable>
              );
            })
          : null}
      </View>
      <View style={[styles.axis, { gap, borderTopColor: c.line2 }]}>
        {spec.labels.map((label, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the labels, in order
          <Text key={i} variant="caption" tone="faint" numberOfLines={1} style={styles.axisLabel}>
            {i % words.every === 0 || i === n - 1 ? label : ""}
          </Text>
        ))}
      </View>
      {pickable ? <Picked text={picked === null ? null : tip(picked)} /> : null}
      {showNote ? <Note text={spec.note} /> : null}
    </View>
  );
}

/**
 * The home's strip: each column in a slot of its own over its label (every n-th when they don't all fit), as tall as
 * the card has room for. What they count is at the title line's end (`WidgetCard`); their values are on the widget's
 * screen (the card is one button named by its title).
 */
function CompactBars({ spec, color }: { spec: BarsWidgetSpec; color: WidgetTone }) {
  const { colors: c, scheme } = useTheme();
  const tones = widgetTones(color, scheme === "dark");
  const [box, setBox] = useState({ width: 0, height: 0 });
  const n = spec.values.length;
  const slot = n > 0 ? box.width / n : 0;
  // The slot less a gap, never wider than 26.
  const bw = Math.max(0, Math.min(26, slot - (n > 12 ? 3 : 10)));
  const words = barWords(n, box.width);
  const room = box.height;
  const max = Math.max(0, ...spec.values) || 1;
  return (
    <View style={[styles.fill, styles.compactBars]}>
      <View
        onLayout={(e) =>
          setBox({ width: Math.round(e.nativeEvent.layout.width), height: Math.round(e.nativeEvent.layout.height) })
        }
        style={[styles.fill, styles.barsCompact]}
      >
        {bw > 1 && room > 4 ? (
          // Every column in one canvas (a native surface per chart, never one per bar), each centred in its slot.
          <Canvas pointerEvents="none" style={StyleSheet.absoluteFill}>
            {spec.values.map((v, i) => {
              const h = Math.max(3, Math.round((Math.max(0, v) / max) * room));
              return (
                <DitherShape
                  // biome-ignore lint/suspicious/noArrayIndexKey: the bars of one widget, in order
                  key={i}
                  x={PixelRatio.roundToNearestPixel(i * slot + (slot - bw) / 2)}
                  y={room - h}
                  width={bw}
                  height={h}
                  shape={topRoundedPath(0.5, 0.5, bw - 1, h - 0.5, 4)}
                  outline={topRoundedPath(0.5, 0.5, bw - 1, h - 0.5, 4, false)}
                  fill={tones.fill}
                  stroke={spec.alertIndex === i ? c.warn : tones.stroke}
                  strokeWidth={COLUMN_EDGE}
                />
              );
            })}
          </Canvas>
        ) : null}
      </View>
      <View style={styles.axisCompact}>
        {spec.labels.map((label, i) => (
          <Text
            // biome-ignore lint/suspicious/noArrayIndexKey: the labels, in order
            key={i}
            variant="caption"
            tone="faint"
            numberOfLines={1}
            maxFontSizeMultiplier={CHROME_MAX_SCALE}
            style={styles.axisLabel}
          >
            {i % words.every === 0 || i === n - 1 ? label : ""}
          </Text>
        ))}
      </View>
    </View>
  );
}

/**
 * A line on the home's strip: what it is now (its last value, the unit after it) as the card's number and, on a wide
 * card, the note beside it. The line itself runs along the card's foot (`bleedSeries`).
 */
function CompactLine({ spec, wide, showNote }: { spec: LineWidgetSpec; wide: boolean; showNote: boolean }) {
  const { i18n } = useTranslation();
  const { colors: c } = useTheme();
  const last = spec.values[spec.values.length - 1];
  const unit = spec.unit?.trim();
  return (
    <View style={styles.numRow}>
      <Text
        variant="display"
        numberOfLines={1}
        {...numberFit(true)}
        style={[styles.num, styles.shrink, { color: c.ink }]}
      >
        {last === undefined ? "" : formatWidgetNumber(last, i18n.language)}
        {unit ? <Text style={[styles.affix, { color: c.muted }]}>{` ${unit}`}</Text> : null}
      </Text>
      {wide && spec.note && showNote ? (
        <Text variant="footnote" tone="muted" numberOfLines={2} style={styles.grow}>
          {spec.note}
        </Text>
      ) : null}
    </View>
  );
}

/** The chat's line: bare on a card, with its points and labels (tap one for its value) on the widget's screen. */
function LineBody({
  spec,
  color,
  big,
  bleed,
  showNote = true,
}: {
  spec: LineWidgetSpec;
  color: WidgetTone;
  big: boolean;
  bleed: boolean;
  showNote?: boolean;
}) {
  // The unit is the tag above: a tapped point reads only its number.
  const chart = useMemo(() => lineSpec(spec.labels, spec.values), [spec.labels, spec.values]);
  return (
    <View>
      <UnitTag unit={spec.unit} />
      {bleed ? null : <Line spec={chart} accent={color} big={big} spark={!big} height={big ? 160 : 80} />}
      {showNote ? <Note text={spec.note} /> : null}
    </View>
  );
}

/** What a chart's values count, once, as a quiet word above it ("runs per day"): a word, never a tag on a plate. */
function UnitTag({ unit }: { unit?: string | undefined }) {
  if (!unit?.trim()) return null;
  return (
    <Text
      variant="footnote"
      tone="faint"
      numberOfLines={1}
      maxFontSizeMultiplier={CHROME_MAX_SCALE}
      style={styles.unit}
    >
      {unit.trim()}
    </Text>
  );
}

/** A chart's note: a muted caption of up to two lines, under a hairline. */
function Note({ text }: { text?: string | undefined }) {
  const { colors: c } = useTheme();
  if (!text) return null;
  return (
    <Text variant="footnote" tone="muted" numberOfLines={2} style={[styles.note, { borderTopColor: c.line2 }]}>
      {text}
    </Text>
  );
}

/**
 * A trend along the card's bottom, edge to edge (the card's rounded corners clip it): the chat's clean stroke in the
 * agent's deep tone over its dither, which starts on the curve and thins out going down, and a square on the last
 * point. `fill` makes it as tall as its room (`height` at least), as it takes a card's free height. `edge`: its box
 * ends at the card's bottom edge, so its dither runs into that edge (still there, cut by the card) instead of thinning
 * out to none inside the box, which would leave a band of bare card under it. Given `tip` (the widget's own screen,
 * where the card is no button), a tap marks the nearest point with a crosshair and its square and says its value
 * above it; a screen reader steps through the points (swipe up or down).
 */
function BleedLine({
  values,
  color,
  height: least,
  fill = false,
  edge = false,
  tip,
  label,
}: {
  values: number[];
  color: WidgetTone;
  height: number;
  fill?: boolean;
  edge?: boolean;
  tip?: ((i: number) => string) | null;
  label?: string;
}) {
  const { colors: c, scheme } = useTheme();
  const dark = scheme === "dark";
  const reduced = useReducedMotion();
  const [box, onLayout] = useBox();
  const width = box.width;
  const height = fill ? Math.max(least, box.height) : least;
  const [picked, setPicked] = useState<number | null>(null);
  const [pill, setPill] = useState(0);
  const points = useMemo(() => (width > 10 ? bleedPoints(values, width, height) : []), [values, width, height]);
  const stroke = useMemo(() => (points.length > 1 ? Skia.Path.MakeFromSVGString(smoothPath(points)) : null), [points]);
  // The dither as one image (ADR 0135 §22): 1-point cells, a pixel each.
  const cols = Math.ceil(width / CHART_CELL);
  const rows = Math.ceil(height / CHART_CELL);
  // Running into the card's edge, the cells are counted over twice the box's height and only its top drawn (the image
  // reads the first `rows` rows): the dither still thins going down but hasn't run out by the edge, as the web paints
  // a chart that runs into a bottom edge (`paintLineArea`'s depth). Else it thins out to none inside the box.
  const depth = edge ? 2 : 1;
  const area = useMemo(() => {
    if (points.length < 2) return new Uint8Array(0);
    const tops = lineTops(points, cols);
    // The columns past the last point (kept short of the right edge for its square) take its height, so the area
    // reaches the card's right side as it does its left.
    for (let x = 1; x < cols; x++) if (Number.isNaN(tops[x] as number)) tops[x] = tops[x - 1] as number;
    return areaCells(cols, rows * depth, tops);
  }, [points, cols, rows, depth]);
  // The dither cut on the curve itself, so it meets the stroke with no gap and no steps.
  const clip = useMemo(
    () => (points.length > 1 ? Skia.Path.MakeFromSVGString(areaClip(points, width, height)) : null),
    [points, width, height],
  );
  const [near, far] = chartAreaTones(color, dark);
  const tones = useMemo(() => [null, near, far], [near, far]);
  const ink = chartInk(color, dark);
  const last = points[points.length - 1];
  const on = tip && picked !== null ? points[picked] : undefined;
  // The square stands out of the line in a ring of the card's own color.
  const ring = softCardColor(c.raised, c.grouped, dark);
  const square = (at: readonly [number, number], size: number) => (
    <>
      <Rect x={at[0] - size / 2 - 1.5} y={at[1] - size / 2 - 1.5} width={size + 3} height={size + 3} color={ring} />
      <Rect x={at[0] - size / 2} y={at[1] - size / 2} width={size} height={size} color={ink} />
    </>
  );
  const step = (by: number) =>
    setPicked((p) => Math.max(0, Math.min(points.length - 1, (p ?? points.length - 1) + by)));
  const canvas =
    width > 0 && stroke ? (
      <Canvas style={{ width, height }}>
        <Group clip={clip ?? undefined}>
          <CellImage cells={area} cols={cols} rows={rows} tones={tones} cell={CHART_CELL} />
        </Group>
        {on ? (
          <SkiaLine p1={{ x: on[0], y: 0 }} p2={{ x: on[0], y: height }} color={c.faint} strokeWidth={1}>
            <DashPathEffect intervals={[2, 3]} />
          </SkiaLine>
        ) : null}
        <Path path={stroke} color={ink} style="stroke" strokeWidth={1.8} strokeCap="round" strokeJoin="round" />
        {last && last !== on ? square(last, 7) : null}
        {on ? square(on, 9) : null}
      </Canvas>
    ) : null;
  const size = fill ? { flexGrow: 1, minHeight: least } : { height };
  if (!tip) {
    return (
      <View onLayout={onLayout} style={[styles.bleed, size]} accessible={false}>
        {canvas}
      </View>
    );
  }
  const text = on && picked !== null ? tip(picked) : null;
  return (
    <Pressable
      onLayout={onLayout}
      style={[styles.bleed, size]}
      onPress={(e) => {
        const i = nearestPoint(points, e.nativeEvent.locationX);
        setPicked((p) => (i < 0 || p === i ? null : i));
      }}
      accessible
      accessibilityRole="adjustable"
      {...(label ? { accessibilityLabel: label } : {})}
      accessibilityValue={{ text: tip(picked ?? Math.max(0, points.length - 1)) }}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={(e) => step(e.nativeEvent.actionName === "increment" ? 1 : -1)}
    >
      {canvas}
      {on && text ? (
        // The chat's tip: above its point, kept inside the card's sides.
        <Animated.View
          key={text}
          entering={reduced ? undefined : FadeIn.duration(120)}
          onLayout={(e) => setPill(Math.round(e.nativeEvent.layout.width))}
          pointerEvents="none"
          style={[
            styles.tip,
            {
              backgroundColor: c.ink,
              bottom: height - on[1] + 10,
              left: Math.max(4, Math.min(width - pill - 4, on[0] - pill / 2)),
              opacity: pill ? 1 : 0,
            },
          ]}
        >
          <Text variant="caption" numberOfLines={1} style={[styles.tipText, { color: c.raised }]}>
            {text}
          </Text>
        </Animated.View>
      ) : null}
    </Pressable>
  );
}

/** A few rows with a word each, in the warning or the good color when the agent says so. */
function List({ spec, compact = false }: { spec: ListWidgetSpec; compact?: boolean }) {
  const { colors: c } = useTheme();
  return (
    <View>
      {(compact ? spec.rows.slice(0, COMPACT_ROWS) : spec.rows).map((row, i) => (
        <View
          // biome-ignore lint/suspicious/noArrayIndexKey: the rows of one widget, in order
          key={i}
          style={[
            styles.row,
            compact ? styles.rowCompact : null,
            compact && i === 0 ? styles.rowFirst : null,
            i > 0 ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.line2 } : null,
          ]}
        >
          <Text variant="subhead" tone="ink" numberOfLines={1} style={styles.grow}>
            {row.text}
          </Text>
          {row.meta ? (
            <Text
              variant="footnote"
              numberOfLines={1}
              style={[
                styles.meta,
                row.tone ? styles.strong : null,
                { color: row.tone === "warn" ? c.warn : row.tone === "ok" ? c.ok : c.faint },
              ]}
            >
              {row.meta}
            </Text>
          ) : null}
        </View>
      ))}
    </View>
  );
}

/**
 * A few sentences: the first leads (17 semibold), the rest quieter at 15. On the home's strip only whole sentences
 * show: one that would end past the card's room isn't drawn (it is on the widget's screen), never cut in the middle.
 */
function Summary({ spec, compact = false }: { spec: TextWidgetSpec; compact?: boolean }) {
  const [room, setRoom] = useState(0);
  const [ends, setEnds] = useState<number[]>([]);
  const [lead, ...rest] = spec.items;
  const fits = (i: number) => !compact || (room > 0 && (ends[i] ?? Number.POSITIVE_INFINITY) <= room);
  return (
    <View
      style={[styles.items, compact && styles.fill]}
      onLayout={compact ? (e) => setRoom(Math.floor(e.nativeEvent.layout.height)) : undefined}
    >
      {lead ? (
        <Text variant="title" numberOfLines={compact ? 3 : undefined}>
          {lead}
        </Text>
      ) : null}
      {rest.map((item, i) => (
        <Text
          // biome-ignore lint/suspicious/noArrayIndexKey: the sentences of one widget, in order
          key={i}
          variant="subhead"
          tone="muted"
          onLayout={
            compact
              ? (e) => {
                  const end = Math.ceil(e.nativeEvent.layout.y + e.nativeEvent.layout.height);
                  setEnds((was) => {
                    if (was[i] === end) return was;
                    const next = [...was];
                    next[i] = end;
                    return next;
                  });
                }
              : undefined
          }
          style={fits(i) ? null : styles.hidden}
        >
          {item}
        </Text>
      ))}
    </View>
  );
}

/**
 * The first build: a field of the agent's dither with a denser band sweeping across it (still with reduced
 * motion, or while its run waits: `still`), and what is happening under it.
 */
export function BuildingSweep({
  color,
  text,
  height = 56,
  still = false,
  showText = true,
}: {
  color: AgentColorName;
  /** What is happening: under the sweep, and what a screen reader says. */
  text: string;
  height?: number;
  still?: boolean;
  /** False on a card: its foot says it beside the agent's face. */
  showText?: boolean;
}) {
  const { scheme } = useTheme();
  const reduced = useReducedMotion() || still;
  const tones = widgetTones(color, scheme === "dark");
  const [width, onLayout] = useWidth();
  const band = Math.max(24, Math.round(width * 0.4));
  // Off screen (a tab not shown, a screen pushed over the home) its time stops where it was, and it carries on from
  // there when it shows again: each pass is the eased crossing of `SWEEP_MS` on that time.
  const paused = useLivePaused();
  const clock = useDrawingClock(!reduced && !paused && width > 0);
  const sweep = useAnimatedStyle(() => {
    const at = SWEEP_EASE((clock.get() % SWEEP_MS) / SWEEP_MS);
    return { transform: [{ translateX: -band + at * (width + band) }] };
  });
  const box = roundRectPath(0, 0, width, height, 6);
  return (
    <View style={styles.building} accessibilityRole={still ? "text" : "progressbar"} accessibilityLabel={text}>
      <View onLayout={onLayout} style={[styles.field, { height }]}>
        {width > 0 ? (
          <>
            <Canvas style={StyleSheet.absoluteFill}>
              <DitherShape width={width} height={height} shape={box} fill={tones.fill} density={0.16} />
            </Canvas>
            <Animated.View
              style={[styles.band, { width: band, left: reduced ? (width - band) / 2 : 0 }, reduced ? null : sweep]}
            >
              <Canvas style={StyleSheet.absoluteFill}>
                <DitherShape
                  width={band}
                  height={height}
                  shape={roundRectPath(0, 0, band, height, 0)}
                  fill={tones.fill}
                  density={0.6}
                />
              </Canvas>
            </Animated.View>
          </>
        ) : null}
      </View>
      {showText ? (
        <Text variant="footnote" tone="muted" numberOfLines={3}>
          {text}
        </Text>
      ) : null}
    </View>
  );
}

export interface WidgetCardData {
  /** Empty while the agent hasn't named it yet: the card says the kind's word or "New widget". */
  title: string;
  /** What it shows, when known (the word a widget without a title shows). */
  kind?: WidgetKind | null;
  spec: WidgetSpec | null;
  status: WidgetStatus;
  agentId: string;
  refreshedAt: string | null;
  schedule: WidgetSchedule;
  /** Its width in the board's cells (ADR 0135 §23): half the board or more takes the whole row on the phone. */
  w: WidgetWidth;
  /** Its height in the board's rows: 4 stands taller on the phone, its data drawn big (`isTall`). */
  h?: WidgetHeight;
  /** Its agent has no AI to build it with (`widgetNeedsAi`): it says so, and builds once one is connected. */
  needsAi?: boolean;
  /** What its refresh waits on: said in place of its sweep or "updating…". */
  wait?: WidgetWait | null;
  /** While it builds or updates, the call its run is in ("reading GitHub"): the foot says it. */
  step?: WidgetStep | null;
  /** Its look (ADR 0324): a ground, a voice and a texture. Null or absent, the standard card. */
  look?: WidgetLook | null;
  /** Its latest slot when it didn't redo it (in line, or passed and why): said in the foot, as a wait is. */
  lastRun?: WidgetLastRun | null;
}

/** The card's soft surface (no border, no shadow): its background, by theme. */
export function useWidgetSurface() {
  const { colors: c, scheme } = useTheme();
  return useMemo(
    () => ({ backgroundColor: softCardColor(c.raised, c.grouped, scheme === "dark") }),
    [c.raised, c.grouped, scheme],
  );
}

/**
 * A widget on a board (ADR 0135): its title, with when it last updated at the line's end on a wide card; what it shows;
 * and the agent's word on it (ADR 0135 §22): what it says about the widget in a balloon with its face, no name, on one
 * line (whole on the widget's own screen), right under a number and closing the card under
 * any other data. A trend runs after it, edge to edge, to the card's bottom. With nothing to say the agent rests at the
 * card's foot (its face and name; on the strip, when the data was read), no hairline; what a refresh waits for in the
 * same place. A failure is the agent's word too, one short line: that it couldn't update (or needs an AI for it); why is
 * its screen's history. While the agent builds or updates it, a light runs round the card's edge and the
 * balloon says the call it is in, the face in its aura; the data it had stays legible. The card has the design
 * system's cut corner and a soft surface, neutral (the agent's tones are only in the data). `head` replaces the title
 * line, `above` goes between it and the data, `body` replaces the data and `footer` the agent's word (New widget's
 * card is its form; `null`: none, the note under the data).
 */
export function WidgetCard({
  widget: w,
  big = false,
  head,
  above,
  body,
  footer,
  onPress,
  label,
  compact = false,
  boardMode,
  custom,
}: {
  widget: WidgetCardData;
  big?: boolean;
  head?: ReactNode;
  above?: ReactNode;
  body?: ReactNode;
  footer?: ReactNode;
  onPress?: () => void;
  /** What a screen reader says for the whole card when it opens. */
  label?: string;
  /**
   * The home's strip (ADR 0135 §15): every card as tall as the others (`stripCardHeight`) and one or two columns wide
   * (`w`), the app's card breathing 16 all round, the data clipped to it and never dimmed, sentences only whole; the
   * agent's foot shorter, its face and what it says.
   */
  compact?: boolean;
  /** The viewer's preference for this widget on the board. The compact strip always uses Clean. Standalone previews omit it. */
  boardMode?: WidgetBoardMode | undefined;
  /** What a custom widget's buttons and ticks do here (ADR 0324 §5). */
  custom?: CustomHandlers | undefined;
}) {
  const { t, i18n } = useTranslation();
  const { colors: c, scheme } = useTheme();
  const soft = useWidgetSurface();
  const card = useSurface();
  const gap = compact ? GAP_COMPACT : GAP;
  // The home's strip: the app's card (lit top, cut corner), as every card that stands on the page.
  const stripHeight = stripCardHeight(useFontScale());
  const surface = compact ? [card, styles.compact, { height: stripHeight }] : soft;
  const padX = compact ? COMPACT_PAD : PAD_X;
  const look = useAgentLook(w.agentId);
  const words = useWidgetWords();
  const {
    look: cardLook,
    lit,
    resting,
    reading: readingLayout,
  } = useMemo(() => widgetCardLook(w.spec, w.look, boardMode), [w.spec, w.look, boardMode]);
  const looked = Boolean(cardLook);
  const [pressed, setPressed] = useState(false);
  const dark = scheme === "dark";
  const shade = useMemo(() => (cardLook ? lookShade(cardLook, lit, dark) : null), [cardLook, lit, dark]);
  const tone: WidgetTone = shade ? shade.chart : look.color;
  // A widget 4 rows tall on a board draws its data big, as on its own screen.
  const large = big || isTall(w.h ?? 2);
  // Half the board or more: the phone's whole row.
  const wide = phoneSpan(w.w) === 2;
  const title = shownWidgetTitle(w.title, w.kind, (key) => t(key));
  // A refresh that waits stands still and says what for: its data as it was, or (with none yet) under a still sweep.
  const status = widgetCardStatus({ status: w.status, wait: w.wait ?? null }, words.now);
  const waits = status !== w.status;
  const notice = widgetHasNotice(w, waits);
  const showReading = boardMode ? status !== "building" : status === "ok";
  const layout = !compact && !notice && showReading ? readingLayout : null;
  const cardLookValue = useMemo<CardLook | null>(
    () =>
      cardLook
        ? {
            voice: cardLook.voice,
            lit,
            score: layout === "score",
            go: lit && shade ? { fill: shade.tones.go, ink: shade.tones.goInk } : null,
          }
        : null,
    [cardLook, lit, shade, layout],
  );
  // The agent's word: on every card but the ones that bring their own (`footer`), and those that want none (`null`).
  const agentFoot = footer === undefined;
  const working = agentFoot && !waits && (status === "building" || status === "updating");
  // A failure in its agent's words (ADR 0135 §22): one short line, on a card and on the widget's own screen alike,
  // never the reason's paragraph (its screen's history says why, beside Resolve or Connect).
  const couldnt = t(w.needsAi ? "widgets.failure.saidNoAi" : "widgets.failure.said");
  // What it says, in its balloon: the call it is in while it builds or updates (the step worded as the web's balloon
  // says it), that it couldn't update after a failure, else its note; nothing while a refresh waits (the foot at rest says it).
  const said =
    !agentFoot || notice
      ? ""
      : status === "failed"
        ? couldnt
        : working
          ? (widgetStepActivity(t, w.step) ??
            t(status === "building" ? "widgets.doing.building" : "widgets.doing.updating"))
          : noteOf(w.spec);
  const { anchored, rests, trendLast } = widgetAgentLayout({
    showAgent: agentFoot,
    byTitle: !!boardMode && head === undefined,
    hasLook: looked,
    waiting: notice,
    speaking: Boolean(said),
  });
  const shownBody =
    body !== undefined ? (
      body
    ) : waits && !w.spec ? (
      <BuildingSweep still color={look.color} text={words.wait(w)} showText={!agentFoot} />
    ) : undefined;
  const drawn = shownBody === undefined && (status === "ok" || status === "updating" || status === "failed");
  const kind = w.spec?.kind;
  const bleed = drawn ? bleedSeries(w.spec, large, compact) : null;
  // A trend under the agent's word takes the card's free height: on a board two cards side by side stand as tall as
  // each other with no empty band between the number and its line; on the strip it fits the card's fixed height.
  const grows = agentFoot && Boolean(bleed);
  const bleedHeight =
    grows && compact
      ? COMPACT_TREND_LEAST
      : compact
        ? kind === "line"
          ? 56
          : 34
        : kind === "line"
          ? large
            ? 120
            : 76
          : large
            ? 72
            : 48;
  // A number's word comments on it, right under it; any other's closes the card.
  const number = drawn && (kind === "kpi" || kind === "goal");
  // The phone's home strip has its own height. Only use the board's larger reading on the mosaic itself.
  const featured = anchored && !compact && !notice && drawn && (kind === "goal" || Boolean(standaloneReading(w.spec)));
  // The data keeps its own height when something follows it closely (a number's word, a trend that takes the free
  // height); else it takes the card's free height and the word closes the card. On the strip the data gives way first.
  const kept = agentFoot && (grows || number);
  // A card with no foot of the agent's (a preview) keeps its marks: on the strip a state shows beside the number or at
  // the title line's end, an update as the agent's face in its aura (ADR 0084 §26). With the foot, the foot says it.
  const mark =
    compact && !agentFoot ? (
      <>
        {status === "updating" ? <AgentFace agentId={w.agentId} size={16} mode="run" live={false} /> : null}
        {waits ? <Icon name="pause" size={14} color={c.muted} /> : null}
        {status === "failed" ? <Icon name={w.needsAi ? "bolt" : "info"} size={14} color={c.warn} /> : null}
      </>
    ) : null;
  // What a strip's columns count, in words at the title line's end.
  const unitEnd = compact && w.spec?.kind === "bars" ? w.spec.unit?.trim() : undefined;
  // On the strip the foot names no one: with nothing to say about the data it says when the data was read, on every
  // card, in place of the title line's corner.
  const footTime =
    agentFoot && compact && !working && !waits && status === "ok" && w.refreshedAt && !noteOf(w.spec)
      ? words.ago(w.refreshedAt)
      : "";
  // When it last updated, at the title line's end where there's room (a wide card, its own screen): a half-width
  // card's title stays whole, its time is on its screen.
  // With a look its agent's face has that corner (ADR 0324 §1): its screen says when.
  const when =
    agentFoot &&
    !looked &&
    !working &&
    !waits &&
    status === "ok" &&
    w.refreshedAt &&
    (wide || big) &&
    !unitEnd &&
    !footTime
      ? words.ago(w.refreshedAt)
      : "";
  // A card with room to spare under its data gets the agents' horizon at its foot, as on the web: not under a trend
  // (it already runs along the foot), not on the big preview, not while it builds, not over the agent's foot.
  const horizon = Boolean(onPress) && !big && drawn && !bleed && !agentFoot && !looked;
  const [frame, setFrame] = useState({ width: 0, height: 0 });
  const frameRef = useRef<ComponentRef<typeof View>>(null);
  // Where the card stands on the screen: cards side by side continue one wave, as on the web.
  const [waveX, setWaveX] = useState(0);
  const [bodyTop, setBodyTop] = useState(0);
  const [dataHeight, setDataHeight] = useState(0);
  // From where the data ends to the card's bottom edge, its padding included (as the web measures it).
  const room = frame.height - (bodyTop + dataHeight);
  // The trend closes the card (under the agent's word, or on a card with no foot of the agent's) and runs into its
  // bottom edge; only over the agent at rest does it end short of it, its dither thinned out by then. Closing the card,
  // a growing trend's least height takes in that margin too, so no card changes size.
  const trendBox = grows
    ? [styles.trendGrows, trendLast ? null : styles.trendOverRest]
    : [styles.bleedBox, compact ? styles.bleedBoxCompact : null];
  const trend = bleed ? (
    <View style={trendBox}>
      <BleedLine
        values={bleed}
        color={tone}
        height={grows && trendLast ? bleedHeight + TREND_BOTTOM : bleedHeight}
        fill={grows}
        edge={trendLast}
        tip={onPress ? null : bleedTip(w.spec, i18n.language)}
        label={title}
      />
    </View>
  ) : null;
  // A custom widget's buttons close it, under what its agent says (not on the strip, which only opens it); its tape
  // runs along the card's foot, hidden while a calm card rests (ADR 0324 §4, §5).
  const customSpec = drawn && w.spec?.kind === "custom" ? w.spec : null;
  const buttons =
    customSpec && !compact && agentFoot && shownButtons(customSpec, custom?.can).length > 0 ? customSpec : null;
  const taped = hasTape(customSpec);
  const portrait = layout === "agent" && agentFoot && !above && !body && shade;
  const wideNote = Boolean(portrait && wideWidgetNote(said));
  const quote =
    portrait && said ? (
      <View style={[styles.quote, { backgroundColor: portrait.tones.ink }]}>
        <Text variant="footnote" style={[!wideNote && styles.center, { color: portrait.tones.ground }]}>
          {said}
        </Text>
        <View style={[styles.tail, wideNote && styles.tailAcross, { borderTopColor: portrait.tones.ink }]} />
      </View>
    ) : null;
  const footShown = Boolean((!anchored && !portrait && said) || trend || rests || buttons);
  const reading = (
    <>
      <View
        style={[
          compact ? (kept ? styles.bodyCompactKept : styles.bodyCompact) : kept ? styles.bodyKept : styles.body,
          featured && styles.featured,
        ]}
        onLayout={horizon ? (e) => setBodyTop(e.nativeEvent.layout.y) : undefined}
      >
        {shownBody === undefined ? (
          <WidgetBody
            spec={w.spec}
            status={status}
            agentId={w.agentId}
            needsAi={w.needsAi}
            big={large}
            featured={featured}
            bleed={Boolean(bleed)}
            compact={compact}
            wide={wide}
            mark={number ? (mark ?? undefined) : undefined}
            pickable={!onPress}
            showNote={!agentFoot}
            tone={tone}
            custom={custom}
            {...(horizon ? { onLayout: (e: LayoutChangeEvent) => setDataHeight(e.nativeEvent.layout.height) } : {})}
          />
        ) : (
          shownBody
        )}
      </View>
      {agentFoot ? (
        // The agent's word, a custom widget's buttons, the trend and the agent at rest, out to the card's sides and
        // its bottom edge, spaced by their own margins (the card's gap cancelled). Nothing to put there: none.
        footShown ? (
          <View style={[styles.bottom, kept ? styles.bottomGrows : null, { marginHorizontal: -padX, marginTop: -gap }]}>
            {!anchored && !portrait && said ? (
              <View style={[{ paddingHorizontal: padX }, trend || buttons ? null : styles.balloonLast]}>
                {layout === "score" ? (
                  <View style={[styles.scoreFoot, w.spec?.kind === "stats" && styles.pairFoot]}>
                    <AgentFace agentId={w.agentId} size={20} live={false} framed={false} />
                    <Text variant="subhead" tone="muted" style={styles.grow}>
                      {said}
                    </Text>
                    {w.spec?.kind === "kpi" && <Delta delta={w.spec.delta} style={styles.scoreChange} />}
                  </View>
                ) : (
                  <SayBalloon
                    agentId={w.agentId}
                    text={said}
                    working={working}
                    compact={compact}
                    whole={!onPress}
                    bubble={lit || (big && !boardMode)}
                  />
                )}
              </View>
            ) : null}
            {buttons ? (
              <View style={[{ paddingHorizontal: padX }, styles.buttons, trend || rests ? null : styles.balloonLast]}>
                <CustomButtons spec={buttons} handlers={custom} wide={wide || large} />
              </View>
            ) : null}
            {trend}
            {rests ? (
              <RestFoot widget={w} waits={waits} compact={compact} whole={!onPress} padX={padX} time={footTime} />
            ) : null}
          </View>
        ) : null
      ) : (
        <>
          {footer}
          {trend ? <View style={status === "ok" || compact ? null : styles.dim}>{trend}</View> : null}
        </>
      )}
    </>
  );
  const content = (
    <>
      {cardLook && shade ? (
        <GroundLayer
          key={resting ? "corner" : "ground"}
          tones={shade.tones}
          texture={cardLook.texture}
          want={lit || pressed}
          corner={resting ? widgetTones(tone, dark).stroke : null}
          round={CARD_ROUND}
          cut={layout && !boardMode ? CARD_ROUND : CARD_CUT}
          style={StyleSheet.absoluteFill}
        />
      ) : null}
      <CardLookProvider value={cardLookValue}>
        <LookTheme tones={lit && shade ? shade.tones : null} dark={shade?.dark ?? dark}>
          {horizon ? (
            <>
              <View
                ref={frameRef}
                pointerEvents="none"
                style={StyleSheet.absoluteFill}
                onLayout={(e) => {
                  const { width, height } = e.nativeEvent.layout;
                  setFrame((f) => (f.width === width && f.height === height ? f : { width, height }));
                  frameRef.current?.measureInWindow((x) => setWaveX(Math.round(x)));
                }}
              />
              {dataHeight > 0 && frame.width > 0 ? (
                <CardHorizon
                  width={frame.width}
                  room={room}
                  surface={compact ? c.raised : soft.backgroundColor}
                  x={waveX}
                  {...(compact ? { minRoom: COMPACT_HORIZON_ROOM } : {})}
                  style={styles.horizon}
                />
              ) : null}
            </>
          ) : null}
          {head === undefined ? (
            <View style={[styles.head, large ? styles.headTop : null]}>
              {anchored ? (
                <View importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
                  <AgentFace agentId={w.agentId} size={16} live={false} framed aura={working} />
                </View>
              ) : null}
              {compact || agentFoot || looked ? null : <AgentFace agentId={w.agentId} size={16} live={false} />}
              <Text variant="label" tone="muted" numberOfLines={large ? 2 : 1} style={[styles.title, styles.grow]}>
                {title}
              </Text>
              {when ? (
                <Text
                  variant="caption"
                  tone="faint"
                  numberOfLines={1}
                  maxFontSizeMultiplier={CHROME_MAX_SCALE}
                  style={styles.when}
                >
                  {when}
                </Text>
              ) : null}
              {unitEnd ? (
                <Text
                  variant="footnote"
                  tone="faint"
                  numberOfLines={1}
                  maxFontSizeMultiplier={CHROME_MAX_SCALE}
                  style={styles.unitEnd}
                >
                  {unitEnd}
                </Text>
              ) : null}
              {number ? null : mark}
              {looked && !anchored && !portrait && !said ? (
                // Who looks after it, in its sky tile (its aura while it works): the card's title names the card.
                <View importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
                  <AgentFace agentId={w.agentId} size={CORNER_FACE} live={false} framed aura={working} />
                </View>
              ) : null}
            </View>
          ) : (
            head
          )}
          {anchored && said ? (
            <View
              style={[
                styles.boardBubble,
                {
                  backgroundColor:
                    lit && shade ? mixHex(shade.tones.ground, shade.tones.ink, 0.05) : mixHex(c.raised, c.ink, 0.05),
                },
              ]}
              accessibilityRole={working ? "progressbar" : undefined}
            >
              <Text variant={compact ? "caption" : "footnote"} tone="muted" numberOfLines={featured ? 2 : 1}>
                {said}
              </Text>
            </View>
          ) : null}
          {above}
          {portrait ? (
            <>
              {wideNote && reading}
              <View style={[styles.withAgent, wideNote && styles.nextToNote]}>
                <View style={[styles.grow, styles.cardIn, wideNote && styles.quoteColumn]}>
                  {wideNote ? quote : reading}
                </View>
                <View style={styles.portrait}>
                  {!wideNote && quote}
                  <View style={styles.lean} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
                    <AgentFace
                      agentId={w.agentId}
                      size={112}
                      live={false}
                      framed={false}
                      ground={shade.dark ? "dark" : "light"}
                    />
                  </View>
                </View>
              </View>
            </>
          ) : (
            reading
          )}
          {/* A resting card hides the stripes and aligns its actions with the other cards. */}
          {taped && !resting && !compact ? <View style={styles.tapeRoom} /> : null}
          {taped && !resting ? <Tape style={styles.tape} /> : null}
          {working ? (
            <View pointerEvents="none" style={StyleSheet.absoluteFill}>
              <LoadingEdge color={look.color} round={CARD_ROUND} cut={CARD_CUT} />
            </View>
          ) : null}
        </LookTheme>
      </CardLookProvider>
    </>
  );
  const cardStyle = [styles.card, surface, layout && !boardMode && styles.openReading];
  // The home's strip keeps its cards' height at every text size: their words stop growing together.
  const inside = compact ? <TextCap max={CHROME_MAX_SCALE}>{content}</TextCap> : content;
  if (!onPress) return <View style={cardStyle}>{inside}</View>;
  return (
    <PressScale
      to={0.98}
      onPress={onPress}
      {...(resting ? { onPressIn: () => setPressed(true), onPressOut: () => setPressed(false) } : {})}
      accessibilityRole="button"
      accessibilityLabel={label ?? title}
      // Its padding is inside what is pressed: the press is the whole card's, and so is what it draws.
      style={[cardStyle, styles.bare]}
      contentStyle={[styles.cardIn, styles.padded, compact && styles.cardInCompact]}
      fill={false}
    >
      {inside}
    </PressScale>
  );
}

/**
 * What the agent says about the widget (ADR 0135 §22): a quiet muted line after the data, no fill of its own, its face
 * first (in its sky tile, its aura while it works) and the words, no name (the face says who), on one line ("…" past
 * it; whole on the widget's own screen, `whole`).
 */
function SayBalloon({
  agentId,
  text,
  working,
  compact,
  whole,
  bubble,
}: {
  agentId: string;
  text: string;
  working: boolean;
  compact: boolean;
  whole: boolean;
  bubble: boolean;
}) {
  const { colors: c } = useTheme();
  const variant = compact ? "caption" : "footnote";
  if (bubble)
    return (
      <View style={[styles.balloon, styles.speaking]} accessibilityRole={working ? "progressbar" : undefined}>
        <AgentFace agentId={agentId} size={28} live={false} aura={working} />
        <View style={[styles.speech, { backgroundColor: mixHex(c.bg, c.ink, 0.11) }]}>
          <Text variant={variant} numberOfLines={whole ? undefined : 2}>
            {text}
          </Text>
        </View>
      </View>
    );
  return (
    <View style={styles.balloon} accessibilityRole={working ? "progressbar" : undefined}>
      {/* On the words' first line, in its sky tile at 16 (bare, its body sat under the words' middle). */}
      <LineIcon variant={variant} size={16}>
        <AgentFace agentId={agentId} size={16} live={false} framed aura={working} />
      </LineIcon>
      <Text variant={variant} tone="muted" numberOfLines={whole ? undefined : compact ? 1 : 2} style={styles.shrink}>
        {whole ? `${text}${WRAP_SLACK}` : text}
      </Text>
    </View>
  );
}

/**
 * The agent at rest at the card's foot, when it has nothing to say about the widget (ADR 0135 §22), no hairline over
 * it: its face and its name on a board; on the strip, which names no one, its face and when the data was read
 * (`time`). What a refresh waits for in the same place, on one line too (whole on the widget's own screen, `whole`).
 * A failure isn't said here: the agent says it in its balloon.
 */
function RestFoot({
  widget: w,
  waits,
  compact,
  whole,
  padX,
  time,
}: {
  widget: WidgetCardData;
  waits: boolean;
  compact: boolean;
  whole: boolean;
  padX: number;
  time: string;
}) {
  const { colors: c } = useTheme();
  const { t } = useTranslation();
  const look = useAgentLook(w.agentId);
  const words = useWidgetWords();
  const box = [styles.rest, { paddingHorizontal: padX }];
  const lines = whole ? undefined : 1;
  // Its latest slot didn't redo it: the foot says so (and when), so a widget that stops updating never only looks old.
  if (!waits && w.lastRun && w.status === "ok") {
    return (
      <View style={box}>
        <LineIcon
          variant="caption"
          name={w.lastRun.status === "queued" ? "clock" : "pause"}
          size={13}
          color={c.muted}
        />
        <Text variant="caption" tone="muted" numberOfLines={lines} style={styles.grow}>
          {widgetLastRunText(t, w.lastRun)} · {words.ago(w.lastRun.at)}
        </Text>
      </View>
    );
  }
  if (waits) {
    return (
      <View style={box}>
        <LineIcon variant="caption" name="pause" size={13} color={c.muted} />
        <Text variant="caption" tone="muted" numberOfLines={lines} style={styles.grow}>
          {words.wait(w)}
        </Text>
      </View>
    );
  }
  return (
    <View style={box}>
      <LineIcon variant={compact ? "caption" : "footnote"} size={16}>
        <AgentFace agentId={w.agentId} size={16} live={false} framed />
      </LineIcon>
      {compact ? (
        <Text
          variant="caption"
          tone="faint"
          numberOfLines={1}
          maxFontSizeMultiplier={CHROME_MAX_SCALE}
          style={[styles.grow, styles.tabular]}
        >
          {time}
        </Text>
      ) : (
        <Text variant="footnote" numberOfLines={1} style={[styles.grow, styles.footName, { color: c.ink }]}>
          {look.name}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    ...WIDGET_CORNERS,
    paddingHorizontal: PAD_X,
    paddingTop: PAD_Y,
    paddingBottom: PAD_Y,
    gap: GAP,
    minWidth: 0,
    // The edge-to-edge trend is clipped by the rounded corners.
    overflow: "hidden",
    // Two widgets side by side stand as tall as each other.
    flexGrow: 1,
  },
  openReading: { borderBottomLeftRadius: CARD_ROUND },
  scoreFoot: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 16, marginBottom: 4 },
  pairFoot: { alignSelf: "center", width: "100%", maxWidth: SCORE_PAIR_WIDTH },
  scoreChange: { maxWidth: "40%" },
  nextToNote: { minHeight: 92, gap: 24 },
  quoteColumn: { justifyContent: "center", alignItems: "flex-start" },
  withAgent: { flexDirection: "row", gap: 12, alignItems: "stretch", minHeight: 148 },
  portrait: { width: "40%", alignItems: "center", justifyContent: "flex-end", gap: 32, marginBottom: -PAD_Y - 24 },
  lean: { transform: [{ rotate: "-11deg" }] },
  quote: { borderRadius: 16, paddingHorizontal: 12, paddingVertical: 8 },
  tail: {
    position: "absolute",
    left: "56%",
    bottom: -7,
    borderLeftWidth: 9,
    borderRightWidth: 3,
    borderTopWidth: 8,
    borderColor: "transparent",
  },
  tailAcross: { left: "100%", bottom: "46%", transform: [{ translateX: -3 }, { rotate: "-90deg" }] },
  center: { textAlign: "center" },
  centerRow: { justifyContent: "center" },
  featured: { flexGrow: 1, justifyContent: "center" },
  speaking: { alignItems: "flex-end", gap: 8 },
  speech: { flexShrink: 1, borderRadius: 16, borderBottomLeftRadius: 4, paddingHorizontal: 12, paddingVertical: 8 },
  cardIn: { gap: GAP, flexGrow: 1 },
  bare: { paddingHorizontal: 0, paddingTop: 0, paddingBottom: 0 },
  padded: { paddingHorizontal: PAD_X, paddingVertical: PAD_Y },
  cardInCompact: { gap: GAP_COMPACT, paddingHorizontal: COMPACT_PAD },
  head: { flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0 },
  // A big card's title may take two lines: the 16 face on the first (its line is 16 tall).
  headTop: { alignItems: "flex-start" },
  title: { fontWeight: "600", letterSpacing: 0.1 },
  body: { flexGrow: 1, minWidth: 0 },
  // Its own height: a trend under it takes the card's free height.
  bodyKept: { minWidth: 0 },
  num: { fontSize: 30, lineHeight: 34, fontWeight: "700", letterSpacing: -0.9, fontVariant: ["tabular-nums"] },
  numBig: { fontSize: 40, lineHeight: 44, letterSpacing: -1.2 },
  // On a look (ADR 0324 §1): its numbers larger, their affixes too.
  numLook: { fontSize: 52, lineHeight: 56 },
  numLookBig: { fontSize: 64, lineHeight: 68 },
  affix: { fontSize: 15, fontWeight: "600", letterSpacing: 0 },
  affixLook: { fontSize: 20, letterSpacing: 0 },
  // A goal's ten cells on a look, where its track would be.
  cells: { marginTop: 8, marginBottom: 8 },
  // The prefix and the number on one baseline, a space's width apart.
  figure: { flexDirection: "row", alignItems: "baseline", gap: 4 },
  // A long number gives way (and ends in "…"), never the prefix beside it.
  shrink: { flexShrink: 1, minWidth: 0 },
  strong: { fontWeight: "600" },
  spark: { marginTop: 6 },
  track: {
    borderRadius: 4,
    borderWidth: 1.5,
    overflow: "hidden",
    marginTop: 8,
    marginBottom: 6,
    justifyContent: "center",
  },
  unit: { marginBottom: 4 },
  // The strip's unit at the title line's end: the title gives way first.
  unitEnd: { flexShrink: 0, maxWidth: "45%" },
  bars: { flexDirection: "row", alignItems: "flex-end", paddingTop: 18 },
  // The bars' one canvas, along the columns' foot under their values (its height: the bars' room).
  barsCanvas: { position: "absolute", left: 0, right: 0, bottom: 0 },
  bar: { flex: 1, minWidth: 0, alignItems: "center", justifyContent: "flex-end", height: "100%" },
  barValue: { fontWeight: "700", fontVariant: ["tabular-nums"], marginBottom: 3 },
  axis: { flexDirection: "row", borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 4 },
  axisLabel: { flex: 1, minWidth: 0, textAlign: "center" },
  note: { marginTop: 14, paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth },
  row: { flexDirection: "row", alignItems: "baseline", gap: 8, paddingVertical: 6 },
  meta: { flexShrink: 0, maxWidth: "45%", fontVariant: ["tabular-nums"] },
  grow: { flex: 1, minWidth: 0 },
  items: { gap: 6 },
  // A sentence that would end past the strip card's room keeps its place but isn't drawn.
  hidden: { opacity: 0 },
  building: { gap: 8 },
  field: { borderRadius: 6, overflow: "hidden" },
  band: { position: "absolute", top: 0, bottom: 0 },
  // The agent's word, the trend and the agent at rest, out to the card's sides and bottom edge (its padding cancelled).
  bottom: { marginBottom: -PAD_Y },
  bottomGrows: { flexGrow: 1 },
  trendGrows: { flexGrow: 1, marginTop: TREND_TOP },
  // Over the agent at rest the trend ends this far over it; closing the card it runs into the card's bottom edge.
  trendOverRest: { marginBottom: TREND_BOTTOM },
  boardBubble: {
    alignSelf: "flex-start",
    maxWidth: "100%",
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 12,
    borderTopLeftRadius: 4,
  },
  balloon: {
    flexDirection: "row",
    alignItems: "flex-start",
    alignSelf: "flex-start",
    maxWidth: "100%",
    gap: 7,
    marginTop: BALLOON_TOP,
  },
  // With no trend after it, the balloon keeps the card's padding under it.
  balloonLast: { paddingBottom: PAD_Y },
  // At the card's foot, whatever is over it, with the card's padding under it.
  rest: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 7,
    marginTop: "auto",
    paddingTop: REST_TOP,
    paddingBottom: PAD_Y,
  },
  footName: { fontWeight: "600" },
  tabular: { fontVariant: ["tabular-nums"] },
  // A custom widget's buttons, under its data or what its agent says.
  buttons: { paddingTop: 12 },
  // Its tape along the card's foot, out to its sides (the card's corners clip it), and the room kept over it.
  tape: { position: "absolute", left: 0, right: 0, bottom: 0 },
  tapeRoom: { height: 8, marginTop: -GAP },
  // When it last updated, at the title line's end: the title gives way first.
  when: { flexShrink: 0, fontVariant: ["tabular-nums"] },
  // Out to the card's edges and its bottom: the card's padding cancelled.
  bleedBox: { marginHorizontal: -PAD_X, marginBottom: -PAD_Y, marginTop: -4 },
  bleed: { width: "100%" },
  tip: { position: "absolute", paddingHorizontal: 9, paddingVertical: 5, borderRadius: 9 },
  tipText: { fontWeight: "600", fontVariant: ["tabular-nums"] },
  dim: { opacity: 0.45 },
  // Along the card's bottom edge, under its text: the card's corners clip it.
  horizon: { left: 0, bottom: 0 },
  compact: { flexGrow: 0, gap: 8, paddingHorizontal: COMPACT_PAD },
  fill: { flex: 1, minHeight: 0 },
  compactBars: { gap: 4 },
  // The columns' room over their labels: the canvas fills it, each column centred in its label's slot.
  barsCompact: { flexDirection: "row", alignItems: "flex-end" },
  axisCompact: { flexDirection: "row" },
  bodyCompact: { flex: 1, minHeight: 0, minWidth: 0, overflow: "hidden" },
  // Its own height while it fits, then clipped: the word and the trend under it keep their room.
  bodyCompactKept: { flexShrink: 1, minHeight: 0, minWidth: 0, overflow: "hidden" },
  rowCompact: { paddingVertical: 7 },
  rowFirst: { paddingTop: 0 },
  // A number (or a line's last value) and what stands beside it: a state's mark, a wide line's note.
  numRow: { flexDirection: "row", alignItems: "center", gap: 12, minWidth: 0 },
  delta: { marginTop: 2 },
  bleedBoxCompact: { marginHorizontal: -COMPACT_PAD },
});
