import { heicPixels, type Pixels, psdPixels, rawJpeg, tiffOrientation, tiffPages } from "./picture-decode";

/**
 * The page's decoders on a thread of their own, for one file (`picture-file.ts`): the page ends it when an answer takes
 * too long, whatever the file made it do. It answers one question at a time, after a first message once it is loaded.
 */

/** `tiff` answers how many pages there are, each asked for after. `wasm`: libheif's own code, already here. */
export type PictureQuestion =
  | { kind: "tiff"; file: Blob }
  | { kind: "psd"; file: Blob }
  | { kind: "raw"; file: Blob }
  | { kind: "heic"; file: Blob; wasm: ArrayBuffer }
  | { kind: "page"; page: number };
export interface PictureAnswers {
  tiff: number;
  page: Pixels;
  psd: Pixels;
  heic: Pixels;
  /** The JPEG the camera put inside, and how far it is to be turned: nothing where it says so itself. */
  raw: { jpeg: Uint8Array<ArrayBuffer>; degrees: number };
}
export type FromPictures = { answer: PictureAnswers[PictureQuestion["kind"]] } | { failed: string };

const page = self as unknown as {
  onmessage: ((e: MessageEvent<PictureQuestion>) => void) | null;
  postMessage(message: FromPictures | "ready", transfer?: Transferable[]): void;
  window?: unknown;
};

let pages: Awaited<ReturnType<typeof tiffPages>> = [];

async function answer(question: PictureQuestion): Promise<PictureAnswers[PictureQuestion["kind"]]> {
  if (question.kind === "page") {
    const read = pages.at(question.page);
    if (!read) throw new Error("No such page");
    return read();
  }
  const bytes = new Uint8Array(await question.file.arrayBuffer());
  if (question.kind === "psd") return psdPixels(bytes);
  if (question.kind === "heic") return heicPixels(bytes, question.wasm);
  if (question.kind === "tiff") {
    // UTIF looks there for another library to turn CMYK with.
    page.window ??= page;
    pages = await tiffPages(bytes);
    return pages.length;
  }
  const found = rawJpeg(bytes);
  if (!found) throw new Error("This raw file carries no picture");
  const degrees = found.oriented ? 0 : ({ 3: 180, 6: 90, 8: 270 }[tiffOrientation(bytes)] ?? 0);
  return { jpeg: found.jpeg.slice(), degrees };
}

page.onmessage = async ({ data }) => {
  try {
    const said = await answer(data);
    const large = typeof said === "number" ? null : "rgba" in said ? said.rgba : said.jpeg;
    page.postMessage({ answer: said }, large ? [large.buffer as ArrayBuffer] : []);
  } catch (error) {
    page.postMessage({ failed: String(error) });
  }
};
page.postMessage("ready");
