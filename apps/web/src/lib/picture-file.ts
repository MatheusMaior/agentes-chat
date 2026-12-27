// The phone's typecheck reaches this file through the web screens its pictures draw: it names Vite's `?worker` itself.
/// <reference types="vite/client" />
import { extensionOf, isRawPicture } from "@agenteschat/client/lib/files";
import type { FromPictures, PictureAnswers, PictureQuestion } from "./picture.worker";
import PictureWorker from "./picture.worker?worker";
import type { Pixels } from "./picture-decode";

/**
 * Pictures most browsers can't draw (`isConvertedPicture`), as ones they can. The browser goes first (but for a TIFF of
 * many pages): Safari and the Mac app draw most of them. Then a worker of ours, loaded only when such a file is opened:
 * an iPhone's HEIC through libheif and a TIFF through UTIF, a Photoshop file from the flat picture it keeps, a camera's
 * raw file from the JPEG the camera put in it.
 */

/** A picture an `<img>` draws, with its sides, so its place is kept before it does. */
export interface DrawablePicture {
  blob: Blob;
  width: number;
  height: number;
}

/**
 * How long the worker has for one picture, or one page of a scan, before the file is taken for one made never to end:
 * about twice what a large one takes a slow computer. A HEIC of 48 megapixels takes one half a minute.
 */
const DECODE_MS = { heic: 60_000, other: 15_000 };
/** A scan's pages shown at most, each a picture of its own on the page: no real one has so many we could draw. */
const PAGES = 1_000;

/** The worker for one file, started by the first question. Ended by an answer that takes too long and by `closed`. */
function decoder(closed?: AbortSignal) {
  let worker: Worker | undefined;
  let started: Promise<void> | undefined;
  let ended: string | undefined;
  let refuse: (why: Error) => void = () => {};
  const end = (why: string) => {
    if (ended) return;
    ended = why;
    worker?.terminate();
    refuse(new Error(why));
  };
  closed?.addEventListener("abort", () => end("Nobody is looking anymore"), { once: true });
  const next = <T>(ask: (worker: Worker, answered: (data: T) => void) => void) =>
    new Promise<T>((done, fail) => {
      refuse = fail;
      if (ended || closed?.aborted) return fail(new Error(ended));
      worker ??= new PictureWorker();
      worker.onerror = () => end("The decoder didn't load");
      ask(worker, done);
    });
  return {
    end,
    async ask<K extends PictureQuestion["kind"]>(
      question: Extract<PictureQuestion, { kind: K }>,
    ): Promise<PictureAnswers[K]> {
      // Its download isn't the file's doing: the time starts once it says it is loaded.
      started ??= next((worker, loaded) => {
        worker.onmessage = () => loaded(undefined);
      });
      await started;
      const time = question.kind === "heic" ? DECODE_MS.heic : DECODE_MS.other;
      const timer = setTimeout(() => end("The picture takes too long to decode"), time);
      try {
        const said = await next<FromPictures>((worker, answered) => {
          worker.onmessage = ({ data }: MessageEvent<FromPictures>) => answered(data);
          worker.postMessage(question);
        });
        if ("failed" in said) throw new Error(said.failed);
        return said.answer as PictureAnswers[K];
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
type Decoder = ReturnType<typeof decoder>;

/**
 * The pictures to show for a file: one, or a TIFF's pages in order, up to the first that can't be drawn or is past what
 * is decoded (`left`: how many aren't there). Rejects when there is none. `closed`: nobody is looking anymore.
 */
export async function drawablePictures(
  file: Blob,
  name: string,
  closed?: AbortSignal,
): Promise<{ pictures: DrawablePicture[]; left: number }> {
  const start = String.fromCharCode(...new Uint8Array(await file.slice(0, 12).arrayBuffer()));
  const work = decoder(closed);
  try {
    const tiff = !isRawPicture(name) && /^(?:II\*\0|MM\0\*)/.test(start);
    const pages = tiff ? await work.ask({ kind: "tiff", file }).catch(() => 0) : 0;
    if (pages > 1) return await drawnPages(work, pages, closed);
    return { pictures: [(await drawnHere(file)) ?? (await converted(work, file, name, start, pages))], left: 0 };
  } finally {
    work.end("done");
  }
}

/** By its bytes over its name: a renamed file is what it holds. */
async function converted(work: Decoder, file: Blob, name: string, start: string, pages: number) {
  if (start.startsWith("8BPS")) return drawn(await work.ask({ kind: "psd", file }), "image/png");
  if (isRawPicture(name)) return rawPicture(await work.ask({ kind: "raw", file }));
  if (start.slice(4, 8) === "ftyp") {
    const { default: wasm } = await import("libheif-js/libheif-wasm/libheif.wasm?url");
    const code = await (await fetch(wasm)).arrayBuffer();
    return drawn(await work.ask({ kind: "heic", file, wasm: code }), "image/jpeg");
  }
  if (pages > 0) return drawn(await work.ask({ kind: "page", page: 0 }), "image/png");
  throw new Error(`No picture in this .${extensionOf(name)} file`);
}

/** A TIFF of many pages, never left to the browser: an `<img>` draws the first one and says nothing of the others. */
async function drawnPages(work: Decoder, pages: number, closed?: AbortSignal) {
  const pictures: DrawablePicture[] = [];
  for (let page = 0; page < Math.min(pages, PAGES) && !closed?.aborted; page++) {
    try {
      pictures.push(await drawn(await work.ask({ kind: "page", page }), "image/png"));
    } catch (error) {
      if (pictures.length === 0) throw error;
      break;
    }
  }
  return { pictures, left: pages - pictures.length };
}

/** The picture as it is, where this browser draws it itself. */
async function drawnHere(blob: Blob): Promise<DrawablePicture | null> {
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img.naturalWidth > 0 ? { blob, width: img.naturalWidth, height: img.naturalHeight } : null;
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** A canvas's picture as a blob; its memory given back at once, which Safari otherwise holds on to. */
async function canvasPicture(canvas: HTMLCanvasElement, type: string): Promise<DrawablePicture> {
  const { width, height } = canvas;
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, type, 0.92));
  canvas.width = 0;
  if (!blob) throw new Error("The picture is too large to draw");
  return { blob, width, height };
}

function drawn({ width, height, rgba }: Pixels, type: string): Promise<DrawablePicture> {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  canvas.getContext("2d")?.putImageData(new ImageData(rgba as Uint8ClampedArray<ArrayBuffer>, width, height), 0, 0);
  return canvasPicture(canvas, type);
}

async function rawPicture({ jpeg, degrees }: PictureAnswers["raw"]): Promise<DrawablePicture> {
  const file = new Blob([jpeg], { type: "image/jpeg" });
  if (!degrees) {
    const upright = await drawnHere(file);
    if (upright) return upright;
    throw new Error("The picture in this raw file is damaged");
  }
  const picture = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  const side = degrees !== 180;
  canvas.width = side ? picture.height : picture.width;
  canvas.height = side ? picture.width : picture.height;
  const at = canvas.getContext("2d");
  at?.translate(canvas.width / 2, canvas.height / 2);
  at?.rotate((degrees * Math.PI) / 180);
  at?.drawImage(picture, -picture.width / 2, -picture.height / 2);
  picture.close();
  return canvasPicture(canvas, "image/jpeg");
}
