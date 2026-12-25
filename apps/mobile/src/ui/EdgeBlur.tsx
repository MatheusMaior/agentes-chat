import { requireNativeView, requireOptionalNativeModule } from "expo";
import { LinearGradient } from "expo-linear-gradient";
import { memo, useMemo } from "react";
import { Platform, type StyleProp, StyleSheet, View, type ViewProps, type ViewStyle } from "react-native";
import { type Edge, edgeStrengths, edgeWash } from "./edge-blur";
import { withAlpha } from "./palette";
import { useTheme } from "./theme";

/**
 * The soft edges' blur: iOS only. The one switch for it: off, a conversation keeps only the wash under the bar, and the
 * field's box its own ground.
 */
const nativeEdge =
  Platform.OS === "ios"
    ? requireOptionalNativeModule<{ hasDockEdge?: boolean; takesPastedImages?: boolean }>("ChatEdge")
    : null;
export const EDGE_BLUR = nativeEdge !== null;

const Material = EDGE_BLUR
  ? requireNativeView<ViewProps & { dark: boolean; strengths: number[] }>("ChatEdge", "ChatEdgeView")
  : null;
const Anchor =
  EDGE_BLUR && Number.parseInt(String(Platform.Version), 10) >= 26
    ? requireNativeView<ViewProps>("ChatEdge", "ChatScrollAnchor")
    : null;

/** Each conversation pairs its own list with its floating controls, including during a navigation transition. */
export const ChatEdgeScope = nativeEdge?.hasDockEdge ? requireNativeView<ViewProps>("ChatEdge", "ChatEdgeScope") : View;
const DockAnchor = nativeEdge?.hasDockEdge ? requireNativeView<ViewProps>("ChatEdge", "ChatDockAnchor") : null;
export const chatDockAnchor = DockAnchor ? (
  <DockAnchor pointerEvents="none" collapsable={false} style={{ position: "absolute", width: 0, height: 0 }} />
) : null;

/**
 * Keeps the list's native top scroll edge off while the conversation is on screen (it ended at the navigation bar,
 * halfway through the name pill), and turns it back on as the conversation leaves the window: React Native hands a list
 * that leaves the screen to the next screen that mounts one, and an edge left off there took the system's edge effect
 * from under that screen's bar (You, Settings: rows sharp under the title and the clock).
 */
export const chatScrollAnchor = Anchor ? (
  <Anchor pointerEvents="none" collapsable={false} style={{ position: "absolute", width: 0, height: 0 }} />
) : null;

/** A picture pasted in the field, written to a file of the app's. */
export type PastedImage = { uri: string; name: string; type: string; size: number; width: number; height: number };

/** Beside a text field on iOS, it takes the pictures pasted there; null on builds without it. */
export const PasteAnchor = nativeEdge?.takesPastedImages
  ? requireNativeView<ViewProps & { onPasteImage: (e: { nativeEvent: PastedImage }) => void }>(
      "ChatEdge",
      "ChatPasteAnchor",
    )
  : null;

/**
 * Where a conversation goes under the floating bar or the field (`edge`): it blurs more and more toward the screen's
 * edge (`edgeStrengths`) under a wash of the page's `color` (`edgeWash`), as the system's soft edge does under its own
 * bars, so a message passing there dissolves instead of being cut by a ruler. Sized and placed by `style`; never in
 * the way of a touch. `wash: false` over a background, whose own band (`WallpaperBand`) is the wash. The wash alone on
 * Android, on builds without the native view and with Reduce Transparency.
 */
export const EdgeBlur = memo(function EdgeBlur({
  edge,
  color,
  hold,
  wash = true,
  style,
}: {
  edge: Edge;
  color: string;
  /** How far from the edge the wash stays strong, as a share of the band (`edgeWash`). */
  hold: number;
  wash?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const { scheme, reducedTransparency } = useTheme();
  const strengths = useMemo(() => edgeStrengths(edge, hold), [edge, hold]);
  const { alphas, locations } = edgeWash(edge, hold);
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.band, style]}
    >
      {Material && !reducedTransparency ? (
        <Material dark={scheme === "dark"} strengths={strengths} style={StyleSheet.absoluteFill} />
      ) : null}
      {wash ? (
        <LinearGradient
          colors={[withAlpha(color, alphas[0]), withAlpha(color, alphas[1]), withAlpha(color, alphas[2])]}
          locations={locations}
          style={StyleSheet.absoluteFill}
        />
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  band: { position: "absolute", left: 0, right: 0, overflow: "hidden" },
});
