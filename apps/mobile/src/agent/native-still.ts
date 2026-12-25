import { ImageFormat, Skia } from "@shopify/react-native-skia";
import { DRAWS_AVATARS, drawNativeAvatar, hasNativeAvatar, storeNativeAvatar } from "@/lib/app-perf";
import { drawingNumbers } from "./drawing-numbers";
import type { CompiledOp } from "./recorder";
import { replay } from "./skia-ctx";

/**
 * Draws a still picture once, `width` by `height` points at `px` device pixels to one, and keeps it in native memory
 * under `key`: every row that shows it renders a plain native image (`StaticAvatarView`) instead of a GPU canvas, a
 * surface or a Metal layer of its own. Android draws it from its numbers; elsewhere a CPU Skia surface does, and its PNG
 * is what is kept. False when this build has no native store or the drawing failed.
 */
export function keepStill(
  key: string,
  width: number,
  height: number,
  px: number,
  drawing: () => readonly CompiledOp[],
): boolean {
  if (hasNativeAvatar(key)) return true;
  if (DRAWS_AVATARS) return drawNativeAvatar(key, drawingNumbers(width, height, px, drawing()));
  const surface = Skia.Surface.Make(Math.max(1, Math.round(width * px)), Math.max(1, Math.round(height * px)));
  if (!surface) return false;
  try {
    const canvas = surface.getCanvas();
    canvas.scale(px, px);
    replay(canvas, drawing());
    surface.flush();
    const image = surface.makeImageSnapshot();
    try {
      const bytes = image.encodeToBytes(ImageFormat.PNG);
      return bytes.length > 0 && storeNativeAvatar(key, bytes, px);
    } finally {
      image.dispose();
    }
  } finally {
    surface.dispose();
  }
}
