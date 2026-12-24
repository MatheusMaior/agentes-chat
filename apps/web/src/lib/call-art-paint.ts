import { CALL_ART_PIXEL, type CallArt, paintCallArt } from "@agenteschat/ui/sky/call-art";

/** The camera's frame, in sky pixels. */
export const CALL_ART_W = 1280 / CALL_ART_PIXEL;
export const CALL_ART_H = 720 / CALL_ART_PIXEL;

/**
 * A call background (packages/ui/src/sky/call-art.ts) on a canvas, one canvas pixel per sky pixel: a picker's tile
 * shows it scaled up with `image-rendering: pixelated`. Nothing happens where there is no 2D canvas (a test's DOM).
 */
export function paintCallArtOn(canvas: HTMLCanvasElement | OffscreenCanvas, art: CallArt): boolean {
  const ctx = (typeof canvas.getContext === "function" ? canvas.getContext("2d") : null) as
    | CanvasRenderingContext2D
    | OffscreenCanvasRenderingContext2D
    | null;
  if (!ctx || typeof ImageData === "undefined") return false;
  canvas.width = CALL_ART_W;
  canvas.height = CALL_ART_H;
  const buf = paintCallArt(art, CALL_ART_W, CALL_ART_H);
  ctx.putImageData(new ImageData(new Uint8ClampedArray(buf.buffer as ArrayBuffer), CALL_ART_W, CALL_ART_H), 0, 0);
  return true;
}
