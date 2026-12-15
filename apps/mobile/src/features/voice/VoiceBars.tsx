import {
  Canvas,
  Group,
  LinearGradient,
  Mask,
  Path,
  Rect,
  rect,
  Skia,
  type SkPath,
  vec,
} from "@shopify/react-native-skia";
import { useMemo, useState } from "react";
import { type LayoutChangeEvent, StyleSheet, View, type ViewStyle } from "react-native";
import { type SharedValue, useDerivedValue } from "react-native-reanimated";
import {
  WAVE_CELL as CELL,
  columnsIn,
  WAVE_HANDLE as HANDLE,
  handleAt,
  handleRoom,
  WAVE_PITCH as PITCH,
  playedColumns,
} from "./logic";

/** How much of the left end fades into the field while a recording grows from the right. */
const FADE = 0.35;
/** The wave's own alpha along that end, for a field of glass: clear at the edge, whole past it. */
const CLEAR_TO_WHOLE = ["rgba(0,0,0,0)", "rgba(0,0,0,1)"];

/** A column's cells, split so each can take its own tone: the first and last cell (`edge`) and the rest (`inner`). */
export interface WavePaths {
  inner: SkPath;
  edge: SkPath;
}

/**
 * `peaks` as columns of cells, each centered on the middle row. `tail`: the newest columns at the right end, the way a
 * live recording looks (the rest of the width stays empty); otherwise spread over the width, clear of the handle's
 * room at both ends (`playedColumns`).
 */
export function wavePaths(
  peaks: readonly number[],
  width: number,
  height: number,
  tail = false,
  /** A column of one or two cells is all fill (its ends tone only a taller column's top and bottom). */
  shortSolid = false,
): WavePaths {
  const inner = Skia.PathBuilder.Make();
  const edge = Skia.PathBuilder.Make();
  const rows = Math.max(1, Math.floor(height / CELL));
  const spread = tail ? null : playedColumns(width);
  const n = spread ? spread.count : columnsIn(width);
  const shown = tail ? peaks.slice(-n) : stretched(peaks, n);
  // Right-aligned when live: the last column ends at the right edge.
  const startAt = spread ? spread.start : width - shown.length * PITCH + (PITCH - CELL);
  shown.forEach((level, i) => {
    const cells = Math.max(1, Math.min(rows, Math.round(level * rows)));
    const top = Math.round((rows - cells) / 2);
    const x = startAt + i * PITCH;
    const ends = !shortSolid || cells > 2;
    for (let c = 0; c < cells; c++) {
      const r = rect(x, (top + c) * CELL, CELL, CELL);
      if (ends && (c === 0 || c === cells - 1)) edge.addRect(r);
      else inner.addRect(r);
    }
  });
  return { inner: inner.build(), edge: edge.build() };
}

export const emptyWave = (): WavePaths => ({ inner: Skia.Path.Make(), edge: Skia.Path.Make() });

function stretched(peaks: readonly number[], n: number): number[] {
  if (peaks.length === 0) return Array.from({ length: n }, () => 0.06);
  return Array.from({ length: n }, (_, i) => peaks[Math.floor((i * peaks.length) / n)] ?? 0.06);
}

/**
 * A wave drawn by Skia on the UI thread: the paths and `progress` change without a render of anything around it, so a
 * playing or recording wave never touches React. Two tones, as the agent's sky has: `tones[0]` fills a column, `tones[1]`
 * its two ends; both the same for a wave in ink. What `progress` has passed is in the tones, the rest in `off`.
 */
export function PixelWave({
  inner,
  edge,
  progress,
  tones,
  off,
  offEdge,
  onWidth,
  height,
  handle = false,
  room = 0,
  fade,
  style,
}: {
  inner: SharedValue<SkPath>;
  edge: SharedValue<SkPath>;
  progress: SharedValue<number>;
  tones: readonly [string, string];
  off: string;
  /** The column ends not played yet: `off` when not given. */
  offEdge?: string;
  onWidth?: (width: number) => void;
  height: number;
  /** A square at `progress`, to grab and drag, on a spread wave (`wavePaths` without `tail`). */
  handle?: boolean;
  /** With `handle`: the whole columns within this much of it are left out, so it never sits on the wave. */
  room?: number;
  /**
   * The field's color: the left end of a growing recording fades into it. `null`: a field with no color of its own (the
   * glass on iOS 26 and later), where the wave itself fades out toward that end.
   */
  fade?: string | null;
  style?: ViewStyle;
}) {
  const [width, setWidth] = useState(0);
  const layout = (e: LayoutChangeEvent) => {
    const next = e.nativeEvent.layout.width;
    setWidth(next);
    onWidth?.(next);
  };
  // Where the audio is: the handle's middle, and how far the played tones reach.
  const at = useDerivedValue(() => (handle ? handleAt(progress.value, width) + HANDLE / 2 : width * progress.value));
  const clip = useDerivedValue(() => rect(0, 0, at.value, height));
  const handleX = useDerivedValue(() => at.value - HANDLE / 2);
  // Where the columns start (`playedColumns`, as `wavePaths` lays them), for the room around the handle.
  const start = useMemo(() => (handle && room > 0 ? playedColumns(width).start : null), [handle, room, width]);
  const clear = useDerivedValue(() => {
    if (start === null) return rect(0, 0, 0, 0);
    const r = handleRoom(handleAt(progress.value, width), start, room);
    return rect(r.left, 0, r.width, height);
  });
  const columns = (
    <Group clip={clear} invertClip>
      <Path path={inner} color={off} />
      <Path path={edge} color={offEdge ?? off} />
      <Group clip={clip}>
        <Path path={inner} color={tones[0]} />
        <Path path={edge} color={tones[1]} />
      </Group>
    </Group>
  );
  return (
    // Skia's canvas has no layout event on Fabric. Measure the space left by the player controls instead.
    <View onLayout={layout} style={[styles.canvas, { height }, style]}>
      <Canvas style={StyleSheet.absoluteFill}>
        {fade === null ? (
          <Mask
            mode="alpha"
            mask={
              <Rect x={0} y={0} width={width} height={height}>
                <LinearGradient start={vec(0, 0)} end={vec(width * FADE, 0)} colors={CLEAR_TO_WHOLE} />
              </Rect>
            }
          >
            {columns}
          </Mask>
        ) : (
          columns
        )}
        {fade ? (
          <Rect x={0} y={0} width={width * FADE} height={height}>
            <LinearGradient start={vec(0, 0)} end={vec(width * FADE, 0)} colors={[fade, transparent(fade)]} />
          </Rect>
        ) : null}
        {handle ? (
          <Rect x={handleX} y={height / 2 - HANDLE / 2} width={HANDLE} height={HANDLE} color={tones[0]} />
        ) : null}
      </Canvas>
    </View>
  );
}

/** The same color with no alpha, for a gradient's far end ("#rrggbb" or "rgb(a)(…)"). */
function transparent(color: string): string {
  if (/^#[0-9a-f]{6}$/i.test(color)) return `${color}00`;
  const m = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i.exec(color);
  return m ? `rgba(${m[1]}, ${m[2]}, ${m[3]}, 0)` : "transparent";
}

const styles = StyleSheet.create({ canvas: { flex: 1, minWidth: 0 } });
