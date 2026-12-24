import { dayAxis } from "@agenteschat/client/lib/usage-overview";
import { mixHex } from "@agenteschat/ui/agent/engine";
import { Canvas, createPicture, Picture, Skia } from "@shopify/react-native-skia";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { GestureDetector } from "react-native-gesture-handler";
import { ChartAxis, Text } from "@/ui";
import { useColors } from "../shared/hooks";
import { Loaded } from "../shared/parts";
import { useChartCursor } from "./charts";
import { DAY_GAP, dayAt, dayReading, type UsageDay, type UsageSeries } from "./logic";
import { Swatch } from "./parts";

const HEIGHT = 150;
/** The dots of a day still to come. */
const AHEAD = 14;

/**
 * A person by agent, or an agent by account. The stripes and dots are a single Skia picture.
 * Moving the cursor over it only moves the highlight and changes the reading, without repainting all the stripes.
 */
export function UsageDays({
  days,
  series,
  label,
  amount,
}: {
  days: UsageDay[];
  series: UsageSeries[];
  label: string;
  amount: (value: number) => string;
}) {
  const { t, i18n } = useTranslation();
  const c = useColors();
  const [width, setWidth] = useState(0);
  const max = Math.max(0, ...days.map((d) => d.total)) || 1;
  const stride = (width + DAY_GAP) / Math.max(1, days.length);
  const col = Math.max(1, Math.min(40, stride - DAY_GAP));
  const actual = days.filter((d) => !d.ahead).length;
  const cursor = useChartCursor(actual, (x) => dayAt(x, width, days.length, actual));
  const selected = cursor.index;
  const day = days[selected ?? actual - 1];
  const reading = day ? dayReading(t, i18n.language, day, series, amount) : null;
  const labels = dayAxis(t, i18n.language, days);
  const ticks = labels.flatMap((text, i) =>
    text ? [{ label: text, x: (i + 0.5) * stride - DAY_GAP / 2, today: !!days[i]?.today }] : [],
  );
  const picture = useMemo(() => {
    if (!width || !days.length) return null;
    const dot = mixHex(c.lineStrong, c.raised, 0.55);
    return createPicture(
      (canvas) => {
        const paint = Skia.Paint();
        paint.setAntiAlias(false);
        days.forEach((d, i) => {
          const x = i * stride + (stride - DAY_GAP - col) / 2;
          if (d.ahead) {
            paint.setColor(Skia.Color(dot));
            for (let y = HEIGHT - 2; y > HEIGHT - AHEAD; y -= 3)
              for (let dx = 1; dx < col; dx += 3) canvas.drawRect(Skia.XYWHRect(x + dx, y, 1, 1), paint);
            return;
          }
          let base = HEIGHT;
          for (const s of series) {
            const value = d.parts[s.key] ?? 0;
            if (value <= 0) continue;
            // Today's lighter stripes distinguish a partial day from a slow one.
            const stripe = d.today ? 1 : 2;
            const light = mixHex(s.color, c.raised, d.today ? 0.7 : 0.4);
            const y0 = base - (value / max) * HEIGHT;
            const end = base < HEIGHT && base - y0 >= 2 ? base - 1 : base;
            for (let y = y0; y < end; y += 3) {
              paint.setColor(Skia.Color(s.color));
              canvas.drawRect(Skia.XYWHRect(x, y, col, Math.min(stripe, end - y)), paint);
              if (y + stripe < end) {
                paint.setColor(Skia.Color(light));
                canvas.drawRect(Skia.XYWHRect(x, y + stripe, col, Math.min(3 - stripe, end - y - stripe)), paint);
              }
            }
            base = y0;
          }
        });
      },
      { width, height: HEIGHT },
    );
  }, [days, series, width, stride, col, max, c.lineStrong, c.raised]);

  return (
    <View>
      <GestureDetector gesture={cursor.gesture}>
        <View
          {...cursor.controls}
          accessibilityLabel={label}
          accessibilityValue={{ text: reading?.spoken ?? "" }}
          onLayout={(e) => setWidth(Math.floor(e.nativeEvent.layout.width))}
          style={[styles.plot, { borderBottomColor: c.line }]}
        >
          {picture ? (
            <Canvas style={{ width, height: HEIGHT }}>
              <Picture picture={picture} />
            </Canvas>
          ) : null}
          {selected !== null && width > 0 ? (
            <>
              <View style={[styles.fade, { left: 0, width: selected * stride, backgroundColor: c.raised }]} />
              <View
                style={[
                  styles.fade,
                  {
                    right: 0,
                    width: Math.max(0, (days.length - selected - 1) * stride),
                    backgroundColor: c.raised,
                  },
                ]}
              />
              <View
                style={[
                  styles.marker,
                  { left: selected * stride, width: Math.max(1, stride - DAY_GAP), backgroundColor: c.ink },
                ]}
              />
            </>
          ) : null}
        </View>
      </GestureDetector>
      <ChartAxis ticks={ticks} width={width} gap={4} />
      {selected !== null && reading ? (
        <Loaded>
          <View style={styles.detail} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <Text variant="footnote" tone="ink" style={styles.value}>
              {reading.title}
            </Text>
            {reading.parts.map((part) => (
              <View key={part.key} style={styles.part}>
                <Swatch color={part.color} />
                <Text variant="footnote" tone="ink2" style={styles.partText}>
                  {part.text}
                </Text>
              </View>
            ))}
          </View>
        </Loaded>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  plot: { height: HEIGHT, borderBottomWidth: StyleSheet.hairlineWidth },
  fade: { position: "absolute", bottom: 0, top: 0, opacity: 0.55 },
  marker: { position: "absolute", bottom: 0, height: 2 },
  detail: { marginTop: 8, gap: 4 },
  value: { fontWeight: "600", fontVariant: ["tabular-nums"] },
  part: { flexDirection: "row", alignItems: "center", gap: 8 },
  partText: { flex: 1, fontVariant: ["tabular-nums"] },
});
