import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { CHROME_MAX_SCALE, Text } from "@/ui";
import { useMessageCardCorners } from "../chat/look";
import { BUBBLE_RADIUS, bubbleCorners } from "../shared/bubble-part";
import { useColors } from "../shared/hooks";
import { albumLayout } from "./mosaic";

/** One frame around the entire album. Only the four visible tiles mount, in gallery and reading order. */
export function MediaMosaic({
  count,
  width,
  caption,
  children,
}: {
  count: number;
  width: number;
  caption: "start" | "end" | undefined;
  children: (index: number, box: { width: number; height: number }, label: string, overflow: boolean) => ReactNode;
}) {
  const { t } = useTranslation();
  const c = useColors();
  const cardCorners = useMessageCardCorners();
  const { height, cells, more } = albumLayout(count, width);
  return (
    <View
      style={[
        styles.album,
        { width, height, backgroundColor: c.bg },
        caption ? bubbleCorners("start", caption === "end") : cardCorners,
      ]}
    >
      {cells.map((cell, i) => {
        const overflow = i === cells.length - 1 && more > 0;
        const label = overflow
          ? t("artifacts.moreFiles", { count: more })
          : t("mobile.files.imageOf", { index: i + 1, count });
        return (
          <View key={`${cell.left > 0}-${cell.top > 0}`} style={[styles.cell, cell]}>
            {children(i, cell, label, overflow)}
            {overflow ? (
              <View
                pointerEvents="none"
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
                style={[StyleSheet.absoluteFill, styles.more]}
              >
                <Text variant="title" maxFontSizeMultiplier={CHROME_MAX_SCALE} style={styles.count}>
                  {`+${more}`}
                </Text>
              </View>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  album: { overflow: "hidden", borderRadius: BUBBLE_RADIUS },
  cell: { position: "absolute", overflow: "hidden" },
  more: { alignItems: "center", justifyContent: "center", backgroundColor: "rgba(0,0,0,0.52)" },
  count: { color: "#fff", fontVariant: ["tabular-nums"] },
});
