import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import Svg, { Path } from "react-native-svg";
import { Text, useTheme } from "@/ui";
import { withAlpha } from "@/ui/palette";

/** A document's sheet, 36 by 46, its top corner folded: its outline, then the fold (the web's, `FilePaper`). */
const SHEET = "M5 0H25L36 11V41a5 5 0 0 1-5 5H5a5 5 0 0 1-5-5V5a5 5 0 0 1 5-5z";
const FOLD = "M25 0V8a3 3 0 0 0 3 3H36";
/** The corner the fold leaves off the sheet: a first page drawn square under it is covered there. */
const CORNER = "M25 0H36V11z";
/** Its lines are drawn on the sheet's edge, half of them past it: the drawing is half a point larger all round. */
const BOX = "-0.5 -0.5 37 47";

/**
 * A document as a sheet of paper, as the web's composer draws it: its corner folded, its type's letters at its foot
 * ("PDF", "XLSX"). A first page the app draws (`page`, a PDF's) lies over the letters once it is there, under the fold,
 * its square corner covered in `ground`, the colors the paper lies on from the bottom up.
 */
export function FilePaper({ type, page, ground }: { type: string; page?: ReactNode; ground?: readonly string[] }) {
  const { colors: c, scheme } = useTheme();
  const dark = scheme === "dark";
  const face = dark ? c.raised2 : c.raised;
  return (
    <View style={styles.paper} accessible={false} importantForAccessibility="no-hide-descendants">
      <Svg width={37} height={47} viewBox={BOX} style={styles.drawing}>
        <Path d={SHEET} fill={face} />
      </Svg>
      {type ? (
        <Text variant="caption" tone="ink2" style={styles.type} numberOfLines={1} maxFontSizeMultiplier={1}>
          {type.slice(0, 4)}
        </Text>
      ) : null}
      {page ? <View style={styles.page}>{page}</View> : null}
      <Svg width={37} height={47} viewBox={BOX} style={styles.drawing} pointerEvents="none">
        {page ? (ground ?? []).map((tone) => <Path key={tone} d={CORNER} fill={tone} />) : null}
        <Path d={SHEET} fill="none" stroke={c.line2} strokeWidth={1} />
        {/* The fold's back: the page's sunken tone in light; in dark the face a step lighter, the web's ink at 18%. */}
        <Path d={FOLD} fill={dark ? face : c.sunken} />
        <Path
          d={FOLD}
          fill={dark ? withAlpha(c.ink, 0.18) : "none"}
          stroke={c.line2}
          strokeWidth={1}
          strokeLinejoin="round"
        />
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  paper: { width: 36, height: 46 },
  drawing: { position: "absolute", left: -0.5, top: -0.5 },
  // The letters at the sheet's foot, a drawing's: they keep their size whatever the text size.
  type: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 6,
    fontSize: 10,
    lineHeight: 12,
    fontWeight: "700",
    letterSpacing: 0.4,
    textAlign: "center",
  },
  // The first page: the sheet's box with its round corners, its folded corner covered by the drawing over it.
  page: { position: "absolute", left: 0, top: 0, width: 36, height: 46, borderRadius: 5, overflow: "hidden" },
});
