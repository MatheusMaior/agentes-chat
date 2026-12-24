import type { CallBackground } from "@agenteschat/client/lib/call-backgrounds";
import { CALL_ART_PIXEL } from "@agenteschat/ui/sky/call-art";
import { BackgroundTransformer } from "#segmenter";
import { CALL_ART_H, CALL_ART_W, paintCallArtOn } from "../lib/call-art-paint";

/**
 * The camera's cut-out on a thread of its own: loading the segmenter stops whatever thread it runs on for seconds, and
 * each frame takes it tens of milliseconds. `backgrounds.ts` sends it the camera's frames, one at a time, and gets
 * each back with the background behind the person.
 */

type Shown = Exclude<CallBackground, { kind: "off" }>;
export type ToCutout =
  | { type: "start"; background: Shown; runtime: string; model: string }
  | { type: "background"; background: Shown }
  | { type: "frame"; frame: VideoFrame };
/** `frame`: null when this one couldn't be drawn; the camera's own frame never comes back in its place. */
export type FromCutout =
  | { type: "ready" }
  | { type: "failed"; reason: string }
  | { type: "shown" }
  | { type: "frame"; frame: VideoFrame | null };

const page = self as unknown as {
  onmessage: ((e: MessageEvent<ToCutout>) => void) | null;
  postMessage(message: FromCutout, transfer?: Transferable[]): void;
  importScripts(url: string): void;
  HTMLVideoElement?: unknown;
};

// The transformer checks that its input is a video element, which it then only waits on to show the plain camera first.
page.HTMLVideoElement ??= class {};

if (import.meta.env.DEV) {
  // The development server runs workers as modules, where the segmenter's own `importScripts` is refused.
  page.importScripts = (url) => {
    const request = new XMLHttpRequest();
    request.open("GET", url, false);
    request.send();
    // biome-ignore lint/security/noGlobalEval: the runtime this server serves, as `importScripts` would run it
    // biome-ignore lint/complexity/noCommaOperator: called through a value, eval runs in the global scope
    (0, eval)(request.responseText);
  };
}

let cutout: BackgroundTransformer | null = null;

/** One of the product's pictures at the camera's size, scaled up in whole squares: the pixel world stays pixels. */
async function pictureOf(background: Extract<Shown, { kind: "art" }>): Promise<ImageBitmap> {
  const small = new OffscreenCanvas(1, 1);
  const out = new OffscreenCanvas(CALL_ART_W * CALL_ART_PIXEL, CALL_ART_H * CALL_ART_PIXEL);
  const ctx = out.getContext("2d");
  if (!ctx || !paintCallArtOn(small, background.id)) throw new Error("no canvas");
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(small, 0, 0, out.width, out.height);
  return createImageBitmap(out);
}

async function show(to: BackgroundTransformer, background: Shown) {
  if (background.kind === "blur") return to.update({ blurRadius: background.radius, imagePath: undefined });
  // Given as already loaded: the transformer would load it through an `Image`, which only a page has.
  to.backgroundImageAndPath = { imageData: await pictureOf(background), path: background.id };
  await to.update({ blurRadius: undefined, imagePath: background.id });
}

async function start({ background, runtime, model }: Extract<ToCutout, { type: "start" }>) {
  const next = new BackgroundTransformer({ assetPaths: { tasksVisionFileSet: runtime, modelAssetPath: model } });
  await show(next, background);
  await next.init({
    outputCanvas: new OffscreenCanvas(CALL_ART_W * CALL_ART_PIXEL, CALL_ART_H * CALL_ART_PIXEL),
    inputElement: new (page.HTMLVideoElement as new () => HTMLVideoElement)(),
  });
  if (!next.gl) throw new Error("no WebGL");
  // Else it sends the plain camera first, the room it is there to hide in it.
  next.isFirstFrame = false;
  cutout = next;
}

async function draw(frame: VideoFrame): Promise<VideoFrame | null> {
  if (!cutout) {
    frame.close();
    return null;
  }
  let drawn: VideoFrame | null = null;
  await cutout.transform(frame, {
    enqueue: (next: VideoFrame) => {
      drawn = next;
    },
  } as TransformStreamDefaultController<VideoFrame>);
  return drawn;
}

page.onmessage = async ({ data }) => {
  if (data.type === "frame") {
    const frame = await draw(data.frame).catch(() => null);
    page.postMessage({ type: "frame", frame }, frame ? [frame] : []);
    return;
  }
  try {
    if (data.type === "start") await start(data);
    else if (cutout) await show(cutout, data.background);
    page.postMessage({ type: data.type === "start" ? "ready" : "shown" });
  } catch (error) {
    page.postMessage({ type: "failed", reason: String(error) });
  }
};
