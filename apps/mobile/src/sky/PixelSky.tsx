import { isDarkSurface, type SkyHour } from "@agenteschat/ui/sky/workspace";
import { memo, useMemo } from "react";
import { PixelRatio, type StyleProp, StyleSheet, type ViewStyle } from "react-native";
import { useLivePaused } from "@/agent/live";
import { ditherPixels, hasPixels, keepPixels, type PixelPictureProps, PixelPictureView } from "@/lib/app-perf";
import { useReducedMotion, useTheme } from "@/ui/theme";
import {
  CLOUD_ART,
  type CloudShape,
  cloudCells,
  type Depth,
  driftOf,
  fieldLines,
  SKY_WAVE,
  type SkyPlace,
  skyColumns,
  skyRows,
  skyTones,
  starCells,
  toneBytes,
} from "./pixel-sky";
import { useSkyHour } from "./Sky";

/**
 * The workspace's sky as native pictures of its cells (`PixelPictureView`), so standing behind a list costs it nothing:
 * the field, its clouds one by one, a dusk's stars. Where each stands is the caller's.
 */

/** A cell's side: the app's own pixel, 4 points, as near them as whole pixels of this screen come. */
export const SKY_CELL = PixelRatio.roundToNearestPixel(4);

/** What a sky is drawn from: its hour and the page it melts into. */
export interface SkyLook {
  hour: SkyHour;
  surface: string;
  dark: boolean;
}

/** The current workspace's sky over the page. */
export function useSkyLook(): SkyLook {
  const surface = useTheme().colors.bg;
  const hour = useSkyHour();
  return useMemo(() => ({ hour, surface, dark: isDarkSurface(surface) }), [hour, surface]);
}

/** Whether the sky goes by: not with Reduce Motion on, nor out of sight (`LivePause`). With the app away it stops itself. */
export function useSkyMoves(): boolean {
  const reduced = useReducedMotion();
  const paused = useLivePaused();
  return !reduced && !paused;
}

/** The picture called `key`, drawn if it isn't kept. */
function kept(key: string, draw: (key: string) => void): string {
  if (PixelPictureView && !hasPixels(key)) draw(key);
  return key;
}

/**
 * The field itself: as wide as `width` and at least `height` tall, melting over the last `melt` points of its foot. Two
 * of them with one foot draw the same cells there. `lift`: how far over the sky's own foot this one's stands.
 */
export const SkyField = memo(function SkyField({
  look,
  width,
  height,
  melt,
  lift = 0,
  open,
  style,
}: {
  look: SkyLook;
  width: number;
  height: number;
  melt: number;
  lift?: number;
  open?: PixelPictureProps["open"];
  style?: StyleProp<ViewStyle>;
}) {
  const columns = skyColumns(width, SKY_CELL);
  const rows = skyRows(height, SKY_CELL);
  const picture = useMemo(
    () =>
      kept(`sky ${look.hour} ${look.surface} ${columns} ${rows} ${melt} ${lift}`, (key) =>
        ditherPixels(
          key,
          columns,
          fieldLines({ rows, cell: SKY_CELL, dark: look.dark, melt, lift }),
          toneBytes(skyTones(look.hour, look.surface)),
          SKY_WAVE,
        ),
      ),
    [look, columns, rows, melt, lift],
  );
  if (!PixelPictureView) return null;
  return (
    <PixelPictureView
      picture={picture}
      {...(open ? { open } : {})}
      style={[styles.drawing, { width: columns * SKY_CELL, height: rows * SKY_CELL }, style]}
    />
  );
});

/** How large a cloud is, in points. */
export const cloudSize = (shape: CloudShape) => ({
  width: CLOUD_ART[shape][0].length * SKY_CELL,
  height: CLOUD_ART[shape].length * SKY_CELL,
});

/** A cloud's picture, by its shape and how far it is. */
export const useCloudPicture = (shape: CloudShape, depth: Depth, { hour, dark }: SkyLook) =>
  useMemo(
    () =>
      kept(`cloud ${shape} ${depth} ${hour} ${dark}`, (key) => {
        const { columns, cells } = cloudCells(shape, depth, hour, dark);
        keepPixels(key, columns, cells);
      }),
    [shape, depth, hour, dark],
  );

/** One cloud going by across a sky `width` wide, its top at `top`. `rise`: how it comes in the first time. */
export const SkyCloud = memo(function SkyCloud({
  place,
  look,
  width,
  top,
  moving,
  rise,
}: {
  place: SkyPlace;
  look: SkyLook;
  width: number;
  top: number;
  moving: boolean;
  rise?: PixelPictureProps["rise"];
}) {
  const picture = useCloudPicture(place.shape, place.depth, look);
  const size = cloudSize(place.shape);
  const drift = useMemo(() => driftOf(place, size.width, width), [place, size.width, width]);
  if (!PixelPictureView) return null;
  return (
    <PixelPictureView
      picture={picture}
      moving={moving}
      drift={drift}
      {...(rise ? { rise } : {})}
      style={[styles.drawing, size, { top }]}
    />
  );
});

/** A dusk's stars, standing still over its field, none of them in the `melt` of its foot. */
export const SkyStars = memo(function SkyStars({
  look,
  width,
  height,
  melt,
  rise,
}: {
  look: SkyLook;
  width: number;
  height: number;
  melt: number;
  rise?: PixelPictureProps["rise"];
}) {
  const columns = skyColumns(width, SKY_CELL);
  const rows = skyRows(height, SKY_CELL);
  const picture = useMemo(
    () =>
      kept(`stars ${look.surface} ${columns} ${rows} ${melt}`, (key) =>
        keepPixels(key, columns, starCells(columns, rows, Math.ceil(melt / SKY_CELL), look.surface).cells),
      ),
    [look, columns, rows, melt],
  );
  if (!PixelPictureView) return null;
  return (
    <PixelPictureView
      picture={picture}
      {...(rise ? { rise } : {})}
      style={[styles.drawing, styles.foot, { width: columns * SKY_CELL, height: rows * SKY_CELL }]}
    />
  );
});

/** What holds these: they are placed from the left, whichever way the phone's language is read. */
export const FROM_LEFT = { direction: "ltr" } as const;

const styles = StyleSheet.create({
  drawing: { position: "absolute", left: 0 },
  foot: { bottom: 0 },
});
