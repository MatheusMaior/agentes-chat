import type { UsageOutlook } from "@agenteschat/client";
import { formatPercent } from "@agenteschat/client/lib/format";
import { accountName } from "@agenteschat/client/lib/plan-usage";
import { burnAxis, burnBars, burnLabels, limitFrom, whoElse, whoUsed } from "@agenteschat/client/lib/usage-overview";
import {
  areaCells,
  areaClip,
  chartAreaTones,
  chartInk,
  lineTops,
  nearestPoint,
  smoothPath,
} from "@agenteschat/ui/sky/chart";
import { mix } from "@agenteschat/ui/sky/math";
import {
  Canvas,
  DashPathEffect,
  Group,
  LinearGradient,
  Path,
  Rect,
  rect,
  rrect,
  Skia,
  vec,
} from "@shopify/react-native-skia";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { GestureDetector } from "react-native-gesture-handler";
import { ChartAxis, Text, useTheme } from "@/ui";
import { CellImage } from "../dashboards/cell-image";
import { AgentFace } from "../shared/Face";
import { useColors, useDirectory } from "../shared/hooks";
import { agentLook } from "../shared/logic";
import { useChartCursor } from "./charts";
import { agentTones, outlookReading } from "./logic";
import { Swatch } from "./parts";

const BURN_H = 140;
/** The chart's top, over the limit, so a line reaching it still shows above it (percent). */
const CEIL = 112;
const PAD_TOP = 16;
/** Where the limit's line runs. */
const burnY = (p: number) => PAD_TOP + (1 - Math.min(p, CEIL) / CEIL) * (BURN_H - PAD_TOP - 4);
const LIMIT_Y = burnY(100);
/** A bar under the line takes about half its day (or week), 40 points wide at most (the web's). */
const BAR_SHARE = 0.56;
const BAR_MAX = 40;
const DAY_MS = 86_400_000;

/**
 * Each agent's tone where a chart or a bar tells them apart (the web's `useAgentTones`), for `ids` biggest first: its
 * colour, and a further shade of it for the next agents of one colour, so the biggest keeps its own.
 */
function useAgentTones(ids: readonly string[]) {
  const dir = useDirectory();
  const { scheme } = useTheme();
  const key = ids.join(",");
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for the ids it is made of.
  return useMemo(() => {
    const tones = agentTones(
      ids.map((id) => agentLook(dir.anyAgent(id)).color),
      scheme === "dark",
    );
    return new Map(ids.map((id, i) => [id, tones[i] ?? ""]));
  }, [key, dir, scheme]);
}

/**
 * The window so far (its line over a bar a day, or a week, split by agent; the dithered area under the line while no
 * one's use is known), on at this pace (dashed) to the limit or to when it renews.
 */
export function BurnChart({ outlook }: { outlook: UsageOutlook }) {
  const { t, i18n } = useTranslation();
  const { scheme } = useTheme();
  const c = useColors();
  const dark = scheme === "dark";
  const [width, setWidth] = useState(0);
  const start = Date.parse(outlook.start);
  const end = Date.parse(outlook.end);
  const span = Math.max(1, end - start);
  // Keep the endpoint squares whole at either end of the time axis.
  const x = (at: number) => 4 + ((at - start) / span) * (width - 8);
  const points = useMemo(
    () =>
      width > 10
        ? outlook.points.map((p): [number, number] => [
            4 + ((Date.parse(p.at) - start) / span) * (width - 8),
            burnY(p.percent),
          ])
        : [],
    [outlook.points, start, span, width],
  );
  const stroke = useMemo(() => (points.length > 1 ? Skia.Path.MakeFromSVGString(smoothPath(points)) : null), [points]);
  const clip = useMemo(
    () => (points.length > 1 ? Skia.Path.MakeFromSVGString(areaClip(points, width, BURN_H)) : null),
    [points, width],
  );
  const area = useMemo(
    () => (points.length > 1 ? areaCells(width, BURN_H, lineTops(points, width)) : new Uint8Array(0)),
    [points, width],
  );
  const [near, far] = chartAreaTones("sky", dark);
  const tones = useMemo(() => [null, near, far], [near, far]);
  const bars = useMemo(() => burnBars(outlook), [outlook]);
  const agentTone = useAgentTones((outlook.parts ?? []).map((p) => p.agentId));
  const ink = chartInk("sky", dark);
  const now = points.at(-1);
  const full = outlook.full ? Date.parse(outlook.full) : null;
  const labels = burnLabels(t, i18n.language, outlook);
  // At the limit nothing goes on at a pace: the red stretch says until when, the key when it renews.
  const ahead: [number, number] | null = labels.atLimit
    ? null
    : full !== null
      ? [x(full), LIMIT_Y]
      : [x(end), burnY(outlook.ends)];
  const short = full !== null;
  // Straight lines as SVG path text: Skia parses them, nothing to build.
  const dashed = now && ahead ? `M${now[0]},${now[1]} L${ahead[0]},${ahead[1]}` : null;
  const limit = `M0,${LIMIT_Y} L${width},${LIMIT_Y}`;
  const axis = burnAxis(i18n.language, outlook);
  const stop = limitFrom(outlook);
  const stopX = stop !== null ? Math.max(0, Math.min(width, x(stop))) : null;
  const name = outlook.account ? accountName(t, outlook.account) : null;
  const cursor = useChartCursor(points.length, (px) => (points.length ? nearestPoint(points, px) : null));
  const on = cursor.index !== null ? points[cursor.index] : undefined;
  const sample = cursor.index !== null ? outlook.points[cursor.index] : undefined;
  const reading = sample ? outlookReading(i18n.language, outlook, sample) : null;
  // A point closes the hour (the API's day) before it: its bar is that one's, the others fade while the finger is on.
  const hot = sample ? bars.find((b) => b.from <= Date.parse(sample.at) - 1 && Date.parse(sample.at) - 1 < b.to) : null;
  const barWidth = Math.min(BAR_MAX, ((width - 8) * (bars[0]?.span === "week" ? 7 : 1) * DAY_MS * BAR_SHARE) / span);
  const forecast = short ? c.danger : c.ink2;
  const ticks = axis.labels.map((l) => ({ label: l.label, x: x(l.at), today: l.today }));
  return (
    <View>
      {/* The two labels can coincide on the plot, especially just before a renewal. Let them wrap in a key. */}
      <View style={styles.key} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <View style={styles.keyItem}>
          <Swatch color={ink} />
          <Text variant="caption" tone="ink" style={[styles.bold, styles.tabular, styles.shrink]}>
            {reading ?? labels.now}
          </Text>
        </View>
        {!reading ? (
          <View style={styles.keyItem}>
            <Swatch color={forecast} />
            <Text variant="caption" style={[styles.bold, styles.tabular, styles.shrink, { color: forecast }]}>
              {labels.end}
            </Text>
          </View>
        ) : null}
      </View>
      <GestureDetector gesture={cursor.gesture}>
        <View
          {...cursor.controls}
          accessibilityLabel={name ? t("usageOverview.chart.label", { name }) : t("usageOverview.chart.apiLabel")}
          accessibilityValue={{ text: reading ?? `${labels.now}, ${labels.limit}, ${labels.end}` }}
          onLayout={(e) => setWidth(Math.floor(e.nativeEvent.layout.width))}
          style={{ height: BURN_H }}
        >
          {width > 10 && now && stroke ? (
            <Canvas style={{ width, height: BURN_H }}>
              {stopX !== null ? (
                <Rect x={stopX} y={PAD_TOP} width={width - stopX} height={BURN_H - PAD_TOP} color={`${c.danger}17`} />
              ) : null}
              {axis.lines.map((at) => (
                <Rect key={at} x={Math.round(x(at))} y={PAD_TOP} width={1} height={BURN_H - PAD_TOP} color={c.line} />
              ))}
              <Rect x={0} y={BURN_H - 1} width={width} height={1} color={c.line} />
              {bars.length === 0 ? (
                <Group clip={clip ?? undefined}>
                  <CellImage cells={area} cols={width} rows={BURN_H} tones={tones} />
                </Group>
              ) : (
                bars.map((bar) => {
                  if (bar.total <= 0) return null;
                  const left = x(Math.max(bar.from, start));
                  const right = x(Math.min(bar.to, end));
                  const w = Math.max(2, Math.min(barWidth, right - left - 4));
                  const h = Math.max(2, burnY(0) - burnY(bar.total));
                  const at = (left + right - w) / 2;
                  const foot = BURN_H - 1;
                  const pieces = [
                    ...bar.parts.map((p) => ({ key: p.agentId, value: p.percent, tone: agentTone.get(p.agentId) })),
                    ...(bar.others > 0 ? [{ key: "", value: bar.others, tone: c.faint }] : []),
                  ];
                  let top = foot;
                  return (
                    // Rounded at the top only: the corners below fall under the plot's edge.
                    <Group
                      key={bar.from}
                      clip={rrect(rect(at, foot - h, w, h + 4), 3, 3)}
                      opacity={hot && hot !== bar ? 0.45 : 1}
                    >
                      {pieces.map((piece, i) => {
                        const tall = (h * piece.value) / bar.total;
                        top -= tall;
                        const tone = piece.tone || c.faint;
                        // In rows like the web's: two of the tone and one lighter, today's lighter still.
                        const light = mix(tone, c.raised, bar.now ? 0.7 : 0.4);
                        const solid = bar.now ? 1 / 3 : 2 / 3;
                        return (
                          <Rect key={piece.key} x={at} y={top} width={w} height={Math.max(0, tall - (i > 0 ? 1 : 0))}>
                            <LinearGradient
                              start={vec(0, foot)}
                              end={vec(0, foot - 3)}
                              colors={[tone, tone, light, light]}
                              positions={[0, solid, solid, 1]}
                              mode="repeat"
                            />
                          </Rect>
                        );
                      })}
                    </Group>
                  );
                })
              )}
              <Path path={limit} color={short ? c.danger : c.faint} style="stroke" strokeWidth={1}>
                <DashPathEffect intervals={[4, 4]} />
              </Path>
              {dashed ? (
                <Path path={dashed} color={c.muted} style="stroke" strokeWidth={1.5} strokeCap="round">
                  <DashPathEffect intervals={[3, 4]} />
                </Path>
              ) : null}
              <Path path={stroke} color={ink} style="stroke" strokeWidth={1.75} strokeCap="round" />
              <Rect x={now[0] - 4} y={now[1] - 4} width={8} height={8} color={ink} />
              {ahead ? <Rect x={ahead[0] - 4} y={ahead[1] - 4} width={8} height={8} color={forecast} /> : null}
              {on ? (
                <>
                  <Rect x={on[0]} y={0} width={1} height={BURN_H} color={c.muted} />
                  <Rect x={on[0] - 6} y={on[1] - 6} width={12} height={12} color={c.raised} />
                  <Rect x={on[0] - 4} y={on[1] - 4} width={8} height={8} color={ink} />
                </>
              ) : null}
            </Canvas>
          ) : null}
          <Text
            variant="caption"
            style={[
              styles.tag,
              { bottom: BURN_H - LIMIT_Y + 4, color: short ? c.danger : c.muted, backgroundColor: c.raised },
            ]}
            aria-hidden
          >
            {labels.limit}
          </Text>
        </View>
      </GestureDetector>
      <ChartAxis width={width} ticks={width > 10 ? ticks : []} gap={4} />
      <WhoUsed parts={outlook.parts} used={outlook.used} />
    </View>
  );
}

/** Who used a window so far, as the web shows it: each agent's face, name and part of the limit, the smallest folded. */
function WhoUsed({ parts, used }: { parts: UsageOutlook["parts"]; used: number }) {
  const { t, i18n } = useTranslation();
  const who = whoUsed(parts, used);
  const rest = whoElse(t, i18n.language, who);
  if (who.shown.length === 0) return null;
  const spoken = [
    ...who.shown.map((p) => `${p.name || t("channel.unknownAgent")} ${formatPercent(i18n.language, p.percent)}`),
    ...(rest ? [rest] : []),
  ].join(", ");
  return (
    <View style={styles.who} accessible accessibilityLabel={`${t("usageOverview.parts")}: ${spoken}`}>
      <Text variant="footnote" tone="muted">
        {t("usageOverview.parts")}
      </Text>
      {who.shown.map((p) => (
        <View key={p.agentId} style={styles.whoItem}>
          <AgentFace agentId={p.agentId} size={16} live={false} />
          <Text variant="footnote" tone="ink2">
            {p.name || t("channel.unknownAgent")}
          </Text>
          <Text variant="footnote" tone="ink" style={[styles.bold, styles.tabular]}>
            {formatPercent(i18n.language, p.percent)}
          </Text>
        </View>
      ))}
      {rest ? (
        <Text variant="footnote" tone="muted">
          {rest}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  bold: { fontWeight: "600" },
  shrink: { flexShrink: 1 },
  tabular: { fontVariant: ["tabular-nums"] },
  tag: { position: "absolute", left: 4 },
  key: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    columnGap: 12,
    rowGap: 4,
  },
  keyItem: { flexDirection: "row", alignItems: "center", gap: 4, maxWidth: "100%" },
  who: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 12, rowGap: 4 },
  whoItem: { flexDirection: "row", alignItems: "center", gap: 4 },
});
