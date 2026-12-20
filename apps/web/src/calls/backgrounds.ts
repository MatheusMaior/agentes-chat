import type { CallBackground } from "@agenteschat/client/lib/call-backgrounds";
import { CALL_ART_PIXEL } from "@agenteschat/ui/sky/call-art";
import { BackgroundProcessor, type BackgroundProcessorWrapper } from "#segmenter";
import { CALL_ART_H, CALL_ART_W, paintCallArtOn } from "../lib/call-art-paint";

/** A background's cut-out couldn't start on this device (its runtime or model didn't load, or no WebGL). */
export class BackgroundError extends Error {
  constructor(cause: unknown) {
    super("background", { cause });
  }
}

/**
 * The camera's background, cut out on this device (loaded only when someone picks one): the segmentation runtime
 * and its model are served by this server (the build copies them, see vite.config.ts), never fetched from elsewhere.
 */
/** Set by the build (vite.config.ts): the runtime's versioned folder. */
declare const __SEGMENTER_DIR__: string;
export const SEGMENTER_FILES = typeof __SEGMENTER_DIR__ === "string" ? __SEGMENTER_DIR__ : "/assets/segmenter";
/** The model, a static file of the app (apps/web/public). */
const MODEL_URL = "/segmenter.tflite";

/**
 * The cut-out's runtime and model fetched ahead (about 10 MB, once a page), when the camera's panel opens: a first
 * pick then starts from the browser's cache instead of holding the camera while they download.
 */
let warmed = false;
export function warmBackgrounds() {
  if (warmed) return;
  warmed = true;
  for (const url of [
    `${SEGMENTER_FILES}/vision_wasm_internal.js`,
    `${SEGMENTER_FILES}/vision_wasm_internal.wasm`,
    MODEL_URL,
  ])
    void fetch(url).catch(() => {
      warmed = false;
    });
}

const arts = new Map<string, Promise<string>>();

/** One of the product's pictures as an image address at the camera's size, painted once per page. */
export function artUrl(background: Extract<CallBackground, { kind: "art" }>): Promise<string> {
  let url = arts.get(background.id);
  if (!url) {
    url = new Promise<string>((resolve, reject) => {
      const sky = document.createElement("canvas");
      const out = document.createElement("canvas");
      out.width = CALL_ART_W * CALL_ART_PIXEL;
      out.height = CALL_ART_H * CALL_ART_PIXEL;
      const ctx = out.getContext("2d");
      if (!ctx || !paintCallArtOn(sky, background.id)) return reject(new Error("no canvas"));
      // Scaled up in whole squares, never smoothed: the pixel world stays pixels.
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(sky, 0, 0, out.width, out.height);
      out.toBlob((blob) => (blob ? resolve(URL.createObjectURL(blob)) : reject(new Error("no picture"))), "image/png");
    });
    arts.set(background.id, url);
    url.catch(() => arts.delete(background.id));
  }
  return url;
}

/** A camera track that holds its own cut-out (livekit-client's local video track). */
export interface CameraTrack {
  getProcessor(): unknown;
  setProcessor(processor: BackgroundProcessorWrapper): Promise<void>;
  stopProcessor(): Promise<void>;
}

const modeOf = async (background: Exclude<CallBackground, { kind: "off" }>) =>
  background.kind === "blur"
    ? ({ mode: "background-blur", blurRadius: background.radius } as const)
    : ({ mode: "virtual-background", imagePath: await artUrl(background) } as const);

/** A cut-out putting `background` behind the person; its start failing (runtime, model, WebGL) is a `BackgroundError`. */
export async function processorFor(
  background: Exclude<CallBackground, { kind: "off" }>,
): Promise<BackgroundProcessorWrapper> {
  const processor = BackgroundProcessor({
    ...(await modeOf(background)),
    assetPaths: { tasksVisionFileSet: SEGMENTER_FILES, modelAssetPath: MODEL_URL },
  });
  const init = processor.init.bind(processor);
  processor.init = (options) =>
    init(options).catch((error) => {
      throw new BackgroundError(error);
    });
  return processor;
}

/** Puts `background` behind the person on this camera track, switching in place when one is on already. */
export async function applyBackground(track: CameraTrack, background: CallBackground): Promise<void> {
  const current = track.getProcessor() as BackgroundProcessorWrapper | undefined;
  if (background.kind === "off") {
    if (current) await track.stopProcessor();
    return;
  }
  if (current) return current.switchTo(await modeOf(background));
  await track.setProcessor(await processorFor(background));
}

/** How long a new cut-out gets to draw its first picture before the camera stays plain. */
const FIRST_FRAME_MS = 8_000;

/** A cut-out on a camera track of our own. */
export interface Cutout {
  /** The camera with `background` behind the person, already drawing. */
  track: MediaStreamTrack;
  switchTo(background: Exclude<CallBackground, { kind: "off" }>): Promise<void>;
  stop(): Promise<void>;
}

/**
 * Starts a cut-out on `camera` and resolves once its track has a picture, so whoever swaps it in never sends a frozen
 * or black frame: the segmenter loads and the first frame draws while the plain camera keeps going out. Any failure
 * is a `BackgroundError`.
 */
export async function startCutout(
  camera: MediaStreamTrack,
  background: Exclude<CallBackground, { kind: "off" }>,
): Promise<Cutout> {
  const processor = await processorFor(background).catch((error) => {
    throw error instanceof BackgroundError ? error : new BackgroundError(error);
  });
  // The processor reads the camera through this element.
  const source = document.createElement("video");
  const stop = async () => {
    source.srcObject = null;
    processor.processedTrack?.stop();
    await processor.destroy();
  };
  try {
    await processor.init({ kind: "video" as never, track: camera, element: source });
    source.muted = true;
    source.srcObject = new MediaStream([camera]);
    void source.play().catch(() => {});
    const track = processor.processedTrack;
    if (!track) throw new BackgroundError(new Error("no processed track"));
    await firstFrame(track);
    return { track, stop, switchTo: async (next) => processor.switchTo(await modeOf(next)) };
  } catch (error) {
    await stop().catch(() => {});
    throw error instanceof BackgroundError ? error : new BackgroundError(error);
  }
}

function firstFrame(track: MediaStreamTrack) {
  return new Promise<void>((resolve, reject) => {
    const probe = document.createElement("video");
    probe.muted = true;
    const done = (error?: Error) => {
      clearTimeout(timer);
      probe.srcObject = null;
      if (error) reject(error);
      else resolve();
    };
    const timer = setTimeout(() => done(new BackgroundError(new Error("no first frame"))), FIRST_FRAME_MS);
    probe.addEventListener("loadeddata", () => done(), { once: true });
    probe.srcObject = new MediaStream([track]);
    void probe.play().catch(() => {});
  });
}
