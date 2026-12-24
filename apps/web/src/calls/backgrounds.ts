// The phone's typecheck reaches this file through the web screens its pictures draw: it names Vite's `?worker` itself.
/// <reference types="vite/client" />
import type { CallBackground } from "@agenteschat/client/lib/call-backgrounds";
import { ProcessorWrapper } from "#segmenter";
import type { FromCutout, ToCutout } from "./cutout.worker";
import CutoutWorker from "./cutout.worker?worker";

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

/** A camera track that holds its own cut-out (livekit-client's local video track). */
export interface CameraTrack {
  getProcessor(): unknown;
  setProcessor(processor: CutoutProcessor): Promise<void>;
  stopProcessor(): Promise<void>;
}

type Shown = Exclude<CallBackground, { kind: "off" }>;
type Look = { background: Shown };

/**
 * The page's end of the cut-out's worker (`cutout.worker.ts`), as the processor's transformer: it hands each camera
 * frame over and puts what comes back in its place. One frame at a time: the camera's frames that come while one is
 * being drawn are dropped, so a slow device shows fewer pictures and the page stays free.
 */
class WorkerCutout {
  transformer?: TransformStream<VideoFrame, VideoFrame>;
  private worker: Worker | null = null;
  private drawn: ((frame: VideoFrame | null) => void) | null = null;
  private settled: { resolve(): void; reject(error: Error): void } | null = null;

  constructor(private background: Shown) {}

  async init() {
    this.transformer = new TransformStream({ transform: (frame, controller) => this.transform(frame, controller) });
    // A camera restarted on another device keeps the worker, its model loaded.
    if (this.worker) return;
    const worker = new CutoutWorker();
    this.worker = worker;
    worker.onmessage = ({ data }: MessageEvent<FromCutout>) => {
      if (data.type === "frame") this.drawn?.(data.frame);
      else if (data.type === "failed") this.settled?.reject(new Error(data.reason));
      else this.settled?.resolve();
    };
    worker.onerror = (event) => {
      this.settled?.reject(new Error(event.message || "the worker didn't start"));
      this.drawn?.(null);
    };
    await this.ask({ type: "start", background: this.background, runtime: SEGMENTER_FILES, model: MODEL_URL });
  }

  async update({ background }: Look) {
    this.background = background;
    if (this.worker) await this.ask({ type: "background", background });
  }

  async transform(frame: VideoFrame, controller: TransformStreamDefaultController<VideoFrame>) {
    if (!this.worker || this.drawn) return frame.close();
    const drawing = new Promise<VideoFrame | null>((resolve) => {
      this.drawn = resolve;
    });
    this.send({ type: "frame", frame }, [frame]);
    const drawn = await drawing;
    this.drawn = null;
    if (drawn) controller.enqueue(drawn);
  }

  async restart() {
    await this.init();
  }

  async destroy({ willProcessorRestart } = { willProcessorRestart: false }) {
    if (willProcessorRestart) return;
    this.worker?.terminate();
    this.worker = null;
    this.drawn?.(null);
    this.settled?.reject(new Error("stopped"));
  }

  private send(message: ToCutout, transfer: Transferable[] = []) {
    this.worker?.postMessage(message, transfer);
  }

  /** What the worker answers once it is done: ready, or the new background shown. */
  private async ask(message: ToCutout) {
    try {
      await new Promise<void>((resolve, reject) => {
        this.settled = { resolve, reject };
        this.send(message);
      });
    } finally {
      this.settled = null;
    }
  }
}

type CutoutProcessor = ProcessorWrapper<Look, WorkerCutout>;

/** A cut-out putting `background` behind the person; its start failing (runtime, model, WebGL) is a `BackgroundError`. */
export function processorFor(background: Shown): CutoutProcessor {
  const processor = new ProcessorWrapper<Look, WorkerCutout>(new WorkerCutout(background), "call-background");
  const init = processor.init.bind(processor);
  processor.init = (options) =>
    init(options).catch(async (error) => {
      await processor.transformer.destroy({ willProcessorRestart: false });
      throw new BackgroundError(error);
    });
  return processor;
}

/** Puts `background` behind the person on this camera track, switching in place when one is on already. */
export async function applyBackground(track: CameraTrack, background: CallBackground): Promise<void> {
  const current = track.getProcessor() as CutoutProcessor | undefined;
  if (background.kind === "off") {
    if (current) await track.stopProcessor();
    return;
  }
  if (current) return current.updateTransformerOptions({ background });
  await track.setProcessor(processorFor(background));
}

/** How long a new cut-out gets to draw its first picture before the camera stays plain. */
const FIRST_FRAME_MS = 8_000;

/** A cut-out on a camera track of our own. */
export interface Cutout {
  /** The camera with `background` behind the person, already drawing. */
  track: MediaStreamTrack;
  /** What it draws behind the person now. */
  readonly kind: "blur" | "art";
  switchTo(background: Shown): Promise<void>;
  stop(): Promise<void>;
}

/**
 * Starts a cut-out on `camera` and resolves once its track has a picture, so whoever swaps it in never sends a frozen
 * or black frame: the segmenter loads and the first frame draws while the plain camera keeps going out. Any failure
 * is a `BackgroundError`.
 */
export async function startCutout(camera: MediaStreamTrack, background: Shown): Promise<Cutout> {
  const processor = processorFor(background);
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
    return {
      track,
      kind: background.kind,
      stop,
      switchTo: (next) => processor.updateTransformerOptions({ background: next }),
    };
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
