import { type AgentColorName, mixHex } from "@agenteschat/ui/agent/engine";
import { memo, useMemo } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { useFrameTime } from "@/agent/live";
import { useReducedMotion, useTheme } from "@/ui/theme";
import { CellCanvas } from "../browser/TrailPixels";
import { RUN_SLOTS } from "./logic";
import { RUN_CELL, type RunPixel, type RunTones, STRIP_ROWS, stripCells, stripRunAt, stripWidth } from "./run-pixels";

/** A routine's runs in pixels (./run-pixels.ts, the web's drawings) on Skia canvases. */

/** The pixels' tones from the theme (the dots as the agent's month draws them). */
export function useRunTones(): RunTones {
  const { colors } = useTheme();
  return useMemo(
    () => ({
      raised: colors.raised,
      danger: colors.danger,
      warn: colors.warn,
      dot: mixHex(colors.raised, colors.faint, 0.45),
    }),
    [colors.raised, colors.danger, colors.warn, colors.faint],
  );
}

/**
 * The last runs as a strip of pixel columns, oldest left; a run at work flickers in the newest slot. `label` says
 * them: a screen reader hears the strip as one image. With `onPick`, a tap picks the run under the finger (its index
 * in `runs`, `-1` for the one at work).
 */
export const RunStrip = memo(function RunStrip({
  runs,
  color,
  label,
  running = false,
  onPick,
}: {
  /** Newest first (`runPixels`). */
  runs: readonly RunPixel[];
  color: AgentColorName;
  label: string;
  running?: boolean;
  onPick?: (index: number) => void;
}) {
  const tones = useRunTones();
  const reduced = useReducedMotion();
  // A run at work is redrawn about 12 times a second, as on the web: the clock steps at that rate, so the strip
  // renders only when its frame changes (the epsilon keeps a step's float error from reading as the frame before).
  const frame = Math.floor(useFrameTime(running && !reduced, 0, 12) * 12 + 1e-6);
  const key = runs.map((r) => `${r.status}:${r.weight ?? 1}`).join(",");
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for the runs
  const cells = useMemo(
    () => stripCells(runs, color, tones, { slots: RUN_SLOTS, running, t: frame / 12 }),
    [key, color, tones, running, frame],
  );
  const w = stripWidth(RUN_SLOTS) * RUN_CELL;
  const h = STRIP_ROWS * RUN_CELL;
  const canvas = <CellCanvas runs={cells} width={w} height={h} cx={RUN_CELL} />;
  if (!onPick || (runs.length === 0 && !running))
    return (
      <View style={{ width: w, height: h }} accessible accessibilityRole="image" accessibilityLabel={label}>
        {canvas}
      </View>
    );
  return (
    <Pressable
      style={({ pressed }) => [{ width: w, height: h }, pressed ? styles.pressed : null]}
      // A finger's 44 points tall around the strip's 20.
      hitSlop={{ top: 12, bottom: 12 }}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={(e) => {
        const i = stripRunAt(e.nativeEvent.locationX, runs.length, RUN_SLOTS, running);
        if (i !== null) onPick(i);
      }}
    >
      {canvas}
    </Pressable>
  );
});

const styles = StyleSheet.create({
  pressed: { opacity: 0.6 },
});
