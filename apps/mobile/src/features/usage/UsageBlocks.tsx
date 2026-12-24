import type { UsageOverview } from "@agenteschat/client";
import { hourLabel } from "@agenteschat/client/lib/calendar";
import { formatTokensShort } from "@agenteschat/client/lib/format";
import {
  hourTip,
  type UsageCut,
  usageFacts,
  usageHours,
  usageKinds,
  weekdayName,
} from "@agenteschat/client/lib/usage-parts";
import { mix } from "@agenteschat/ui/sky/math";
import { DAY_CELL, HOUR_STEPS, hourStep, type Rects, WEEK_ROWS } from "@agenteschat/ui/usage/days";
import { Canvas, Picture } from "@shopify/react-native-skia";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { GestureDetector } from "react-native-gesture-handler";
import { ChartAxis, haptics, Text, textLineOf, useFontScale } from "@/ui";
import { useContentWidth } from "@/ui/pane";
import { useColors } from "../shared/hooks";
import { useChartCursor } from "./charts";
import { compactUsage, hourUnder, shareColumns } from "./logic";
import { Swatch, UsageCard } from "./parts";
import { squaresPicture } from "./squares";

/*
 * Under the period (ADR 0296, addendum of 2026-12-23), as the web's: its numbers, the week by hour and what the tokens
 * were, of everything or of the one alone on the page, in its tone.
 */

interface PartProps {
  view: UsageOverview;
  /** The one alone on the page, and its tone. */
  cut: UsageCut | null;
}

export function UsageFacts({ view, cut }: PartProps) {
  const { t, i18n } = useTranslation();
  const compact = compactUsage(useContentWidth(), useFontScale());
  const facts = usageFacts(t, i18n.language, view, cut);
  if (facts.length === 0) return null;
  return (
    <UsageCard>
      <View style={styles.grid} accessibilityLabel={t("usageOverview.facts.label")}>
        {facts.map((f) => (
          <View key={f.key} style={[styles.half, compact && styles.whole]}>
            <Text variant="footnote" tone="muted">
              {f.label}
            </Text>
            <Text variant="subhead" tone="ink" style={[styles.bold, styles.tabular]}>
              {f.value}
            </Text>
            {f.more ? (
              <Text variant="footnote" tone="muted" style={styles.tabular}>
                {f.more}
              </Text>
            ) : null}
          </View>
        ))}
      </View>
    </UsageCard>
  );
}

/** The gap between two hours, and the room the days' names take before them. */
const HOUR_GAP = 2;
const DAYS_ROOM = 36;

/** The week by hour, Monday first: how many answers left at each. A finger on one says it in the sentence's place. */
export function WeekHours({ view, cut, tone }: PartProps & { tone: string | null }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const c = useColors();
  const scale = useFontScale();
  const [width, setWidth] = useState(0);
  const words = usageHours(t, locale, view, cut);
  const hours = (cut ? cut.hours : view.hours) ?? [];
  const max = words?.max ?? 0;
  const row = Math.ceil(textLineOf("caption", scale).height);
  const left = Math.round(DAYS_ROOM * Math.min(1.5, Math.max(1, scale)));
  const cell = Math.max(0, (width - left) / 24);
  const picture = useMemo(() => {
    if (cell <= HOUR_GAP) return null;
    const groups = HOUR_STEPS.map((k): Rects => ({ color: mix(c.raised, tone ?? c.ink, k), alpha: 1, rects: [] }));
    WEEK_ROWS.forEach((start, y) => {
      for (let h = 0; h < 24; h++)
        groups[hourStep(hours[start + h] ?? 0, max)]?.rects.push(h * cell, y * row, cell - HOUR_GAP, row - HOUR_GAP);
    });
    return squaresPicture(groups, width - left, row * WEEK_ROWS.length);
  }, [cell, row, width, left, hours, max, tone, c.raised, c.ink]);
  const cursor = useChartCursor(hours.length, (x, y) =>
    cell > 0 ? hourUnder(x - left, y, { width: cell, height: row }) : null,
  );
  const felt = useRef(cursor.index);
  useEffect(() => {
    if (cursor.index !== null && cursor.index !== felt.current) haptics.selection();
    felt.current = cursor.index;
  }, [cursor.index]);
  if (!words) return null;
  const on = cursor.index;
  const at = on === null ? null : { x: left + (on % 24) * cell, y: WEEK_ROWS.indexOf(on - (on % 24)) * row };
  const names = [0, 6, 12, 18];
  return (
    <UsageCard title={words.title}>
      <Said line={words.line} reading={on === null ? null : hourTip(t, locale, on, hours[on] ?? 0)} />
      <View>
        <GestureDetector gesture={cursor.gesture}>
          <View
            accessible
            accessibilityRole="image"
            accessibilityLabel={`${t("usageOverview.when.label")}. ${words.line}`}
            onLayout={(e) => setWidth(Math.floor(e.nativeEvent.layout.width))}
            style={{ height: row * WEEK_ROWS.length }}
          >
            {WEEK_ROWS.map((start, y) => (
              <Text
                key={start}
                variant="caption"
                tone="muted"
                numberOfLines={1}
                style={[styles.day, { top: y * row - HOUR_GAP / 2, width: left }]}
              >
                {weekdayName(locale, start)}
              </Text>
            ))}
            {picture ? (
              <Canvas style={[styles.hours, { left, width: width - left, height: row * WEEK_ROWS.length }]}>
                <Picture picture={picture} />
              </Canvas>
            ) : null}
            {at ? (
              <View
                style={[
                  styles.hour,
                  { left: at.x - HOUR_GAP, top: at.y - HOUR_GAP, width: cell + HOUR_GAP, height: row + HOUR_GAP },
                  { borderColor: c.ink },
                ]}
              />
            ) : null}
          </View>
        </GestureDetector>
        <ChartAxis
          width={width}
          ticks={width > 0 ? names.map((h) => ({ label: hourLabel(locale, h), x: left + (h + 0.5) * cell })) : []}
          gap={4}
        />
      </View>
    </UsageCard>
  );
}

/** A card's sentence, or the reading in its place: as tall as the sentence, so nothing under the finger moves. */
function Said({ line, reading }: { line: string; reading: string | null }) {
  const [height, setHeight] = useState(0);
  return (
    <View style={{ minHeight: reading ? height : 0 }}>
      <Text
        variant="small"
        tone={reading ? "ink" : "muted"}
        style={reading ? [styles.bold, styles.tabular] : undefined}
        onLayout={(e) => {
          if (!reading) setHeight(Math.ceil(e.nativeEvent.layout.height));
        }}
      >
        {reading ?? line}
      </Text>
    </View>
  );
}

/** From the lightest, what the tokens were. */
const KIND_STEPS = [0.3, 0.55, 0.78, 1];
const KIND_ROWS = 3;
/** Between two kinds, one square's room. */
const KIND_GAP = 1;

export function TokenKinds({ view, cut, tone }: PartProps & { tone: string | null }) {
  const { t, i18n } = useTranslation();
  const c = useColors();
  const [width, setWidth] = useState(0);
  const kinds = usageKinds(t, i18n.language, view, cut);
  if (!kinds) return null;
  const tones = KIND_STEPS.map((k) => mix(c.raised, tone ?? c.ink, k));
  const gaps = kinds.list.filter((k) => k.tokens > 0).length - 1;
  const columns = shareColumns(
    kinds.list.map((k) => k.tokens),
    Math.max(0, Math.floor((width + 1) / DAY_CELL) - gaps * KIND_GAP),
  );
  const height = KIND_ROWS * DAY_CELL - 1;
  const groups: Rects[] = [];
  let x = 0;
  columns.forEach((n, i) => {
    if (n === 0) return;
    const rects: number[] = [];
    for (let col = 0; col < n; col++)
      for (let row = 0; row < KIND_ROWS; row++)
        rects.push((x + col) * DAY_CELL, row * DAY_CELL, DAY_CELL - 1, DAY_CELL - 1);
    groups.push({ color: tones[i] ?? c.ink, alpha: 1, rects });
    x += n + KIND_GAP;
  });
  return (
    <UsageCard title={t("usageOverview.inside.title")}>
      {kinds.line ? (
        <Text variant="small" tone="muted">
          {kinds.line}
        </Text>
      ) : null}
      <View onLayout={(e) => setWidth(Math.floor(e.nativeEvent.layout.width))} style={{ height }}>
        {width > 0 ? (
          <Canvas style={{ width, height }}>
            <Picture picture={squaresPicture(groups, width, height)} />
          </Canvas>
        ) : null}
      </View>
      <View style={styles.kinds} accessibilityLabel={t("usageOverview.kinds.label")}>
        {kinds.list.map((k, i) => (
          <View key={k.key} style={styles.kind}>
            <Swatch color={tones[i] ?? c.ink} />
            <Text variant="small" tone="ink2" style={styles.grow}>
              {k.label}
            </Text>
            <Text variant="small" tone="ink" style={[styles.bold, styles.tabular]}>
              {formatTokensShort(t, i18n.language, k.tokens)}
            </Text>
          </View>
        ))}
      </View>
    </UsageCard>
  );
}

const styles = StyleSheet.create({
  grow: { flex: 1, minWidth: 0 },
  bold: { fontWeight: "600" },
  tabular: { fontVariant: ["tabular-nums"] },
  grid: { flexDirection: "row", flexWrap: "wrap", rowGap: 16 },
  half: { width: "50%", paddingRight: 12 },
  whole: { width: "100%" },
  day: { position: "absolute", left: 0 },
  hours: { position: "absolute", top: 0 },
  hour: { position: "absolute", borderWidth: 2, borderRadius: 2 },
  kinds: { gap: 8 },
  kind: { flexDirection: "row", alignItems: "center", gap: 8 },
});
