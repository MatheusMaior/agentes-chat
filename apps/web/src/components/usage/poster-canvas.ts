import { fineBayer } from "@agenteschat/ui/usage/city";
import type { PenFont } from "@agenteschat/ui/usage/pen";
import {
  drawPoster,
  POSTER_SIZES,
  type PosterData,
  type PosterFormat,
  type PosterId,
  type PosterLook,
} from "@agenteschat/ui/usage/posters";
import { canvasOf, canvasPen, penFonts } from "./canvas-pen";

/*
 * The usage pictures on a canvas (ADR 0296, addendum of 2026-12-23): on the dialog's stage, in the recap, and whole for
 * the clipboard, a file or a conversation. Nothing is sent anywhere to be drawn.
 */

export interface PosterShot {
  id: PosterId;
  format: PosterFormat;
  data: PosterData;
  look: PosterLook;
}

const FACES: readonly [PenFont, number][] = [
  ["sans", 400],
  ["sans", 600],
  ["sans", 700],
  ["mono", 500],
  ["mono", 700],
  ["brand", 300],
  ["dot", 700],
  ["dot", 900],
];
/** Every letter the pictures may write: a face comes in parts, and a name may need another one. */
const lettersOf = ({ agents, words }: PosterData) =>
  [
    ...new Set(
      `${JSON.stringify(words)}${agents.map((a) => a.name).join("")}${words.number(1_234_567_890)}${words.tokens(1.5e9)}${words.tokens(1.5e6)}${words.tokens(1500)}`,
    ),
  ].join("");
let loaded: { key: string; fonts: Promise<Record<PenFont, string>> } | null = null;
/** A canvas draws with the faces that are there: these, once loaded for every word of the pictures. */
export function posterFonts(data: PosterData) {
  const letters = lettersOf(data);
  const key = `${document.documentElement.lang}:${letters}`;
  if (loaded?.key !== key) {
    const fonts = penFonts();
    const all =
      typeof document.fonts?.load === "function"
        ? FACES.map(([face, weight]) => document.fonts.load(`${weight} 40px ${fonts[face]}`, letters).catch(() => []))
        : [];
    loaded = { key, fonts: Promise.all(all).then(() => fonts) };
  }
  return loaded.fonts;
}

function draw(canvas: HTMLCanvasElement, shot: PosterShot, night: boolean, fonts: Record<PenFont, string>) {
  const pen = canvasPen(canvas, canvas.width / POSTER_SIZES[shot.format].w, fonts);
  if (pen) drawPoster(pen, shot.id, shot.format, shot.data, { ...shot.look, night });
}

/** A square of the dusk, in the poster's pixels. */
const DUSK_PX = 12;
/** Where the night has fallen: from the top down, in a dither. */
function duskMask(k: number, w: number, h: number) {
  const cols = Math.ceil(w / DUSK_PX);
  const rows = Math.ceil(h / DUSK_PX);
  const mask = canvasOf(cols, rows);
  const image = new ImageData(cols, rows);
  for (let y = 0; y < rows; y++) {
    const fallen = k * 2.3 - (y / rows) * 1.3;
    for (let x = 0; x < cols; x++) if (fallen > fineBayer(x, y)) image.data[(y * cols + x) * 4 + 3] = 255;
  }
  mask.getContext("2d")?.putImageData(image, 0, 0);
  return mask;
}

/** The day and the night of one picture, drawn once while one turns into the other. */
const pairs = new WeakMap<HTMLCanvasElement, { shot: string; day: HTMLCanvasElement; night: HTMLCanvasElement }>();

/** Draws a picture as wide as its canvas; `night` from 0 (day) to 1, in between with the dusk falling over it. */
export function paintPoster(
  canvas: HTMLCanvasElement,
  shot: PosterShot,
  night: number,
  fonts: Record<PenFont, string>,
) {
  if (night <= 0 || night >= 1 || shot.id === "night") {
    draw(canvas, shot, night > 0, fonts);
    return;
  }
  const g = canvas.getContext("2d");
  if (!g) return;
  const { workspace, names, cost } = shot.look;
  const key = [shot.id, shot.format, canvas.width, workspace, names, cost].join();
  let pair = pairs.get(canvas);
  if (pair?.shot !== key) {
    const [day, dark] = [canvasOf(canvas.width, canvas.height), canvasOf(canvas.width, canvas.height)];
    draw(day, shot, false, fonts);
    draw(dark, shot, true, fonts);
    pair = { shot: key, day, night: dark };
    pairs.set(canvas, pair);
  }
  const fallen = canvasOf(canvas.width, canvas.height);
  const f = fallen.getContext("2d");
  if (!f) return;
  f.drawImage(pair.night, 0, 0);
  f.globalCompositeOperation = "destination-in";
  f.imageSmoothingEnabled = false;
  const { w, h } = POSTER_SIZES[shot.format];
  f.drawImage(duskMask(night, w, h), 0, 0, canvas.width, canvas.height);
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalAlpha = 1;
  g.drawImage(pair.day, 0, 0);
  g.drawImage(fallen, 0, 0);
}

/** A picture as a file, a wide one half as large again: its words are small in a link's preview. Swappable for tests. */
export const posterPicture = {
  async png(shot: PosterShot): Promise<Blob> {
    const { w, h } = POSTER_SIZES[shot.format];
    const scale = shot.format === "wide" ? 1.5 : 1;
    const canvas = canvasOf(w * scale, h * scale);
    paintPoster(canvas, shot, shot.look.night ? 1 : 0, await posterFonts(shot.data));
    return new Promise((done, failed) =>
      canvas.toBlob((blob) => (blob ? done(blob) : failed(new Error("no picture"))), "image/png"),
    );
  },
};
