import {
  drawPoster,
  POSTER_SIZES,
  type PosterData,
  type PosterFormat,
  type PosterId,
  type PosterLook,
} from "@agenteschat/ui/usage/posters";
import { ImageFormat, type SkImage, Skia, type SkTypefaceFontProvider } from "@shopify/react-native-skia";
import { useEffect, useRef, useState } from "react";
import { penFaces, skiaPen } from "./poster-pen";

/*
 * The usage pictures on the phone (ADR 0296, addendum of 2026-12-23), as the web's `poster-canvas.ts`: small for the
 * screen, whole for a file. Drawn on the device, from numbers the screen already shows.
 */

export interface PosterShot {
  id: PosterId;
  format: PosterFormat;
  data: PosterData;
  look: PosterLook;
}

function draw(shot: PosterShot, width: number, faces: SkTypefaceFontProvider): SkImage {
  const { w, h } = POSTER_SIZES[shot.format];
  const surface = Skia.Surface.Make(Math.round(width), Math.round((width * h) / w));
  if (!surface) throw new Error("no surface");
  drawPoster(skiaPen(surface, width / w, faces), shot.id, shot.format, shot.data, shot.look);
  const image = surface.makeImageSnapshot();
  surface.dispose();
  return image;
}

/** Swappable for tests. */
export const posterPicture = {
  /** For the screen, `width` pixels wide. */
  async small(shot: PosterShot, width: number): Promise<SkImage> {
    const faces = await penFaces();
    return draw(shot, width, faces);
  },
  /** Whole: a wide one half as large again, its words are small in a link's preview. */
  async png(shot: PosterShot): Promise<Uint8Array> {
    const { w } = POSTER_SIZES[shot.format];
    const image = draw(shot, shot.format === "wide" ? w * 1.5 : w, await penFaces());
    const bytes = image.encodeToBytes(ImageFormat.PNG);
    image.dispose();
    return bytes;
  },
};

/** Pictures are drawn one at a time, a breath apart, so a sheet that needs several never holds a finger. */
let last: Promise<unknown> = Promise.resolve();
function inTurn<T>(work: () => T | Promise<T>): Promise<T> {
  const next = last.then(() => new Promise<void>((go) => setTimeout(go, 0))).then(work);
  last = next.catch(() => {});
  return next;
}

/**
 * `shot` as an image `width` pixels wide; the one before stands until it is ready. Undefined: not drawn yet, or nothing
 * asked for; null: it couldn't be.
 */
export function usePosterImage(shot: PosterShot | null, width: number): SkImage | null | undefined {
  const [image, setImage] = useState<SkImage | null>();
  const now = useRef(shot);
  now.current = shot;
  const { id, format, data } = shot ?? {};
  const { night, workspace, names, cost, reveal } = shot?.look ?? {};
  // biome-ignore lint/correctness/useExhaustiveDependencies: by what the picture says, not by the object handed in.
  useEffect(() => {
    if (!now.current || width < 1) return;
    let on = true;
    void inTurn(() => (on && now.current ? posterPicture.small(now.current, width) : undefined))
      .then((made) => on && made && setImage(made))
      .catch(() => on && setImage(null));
    return () => {
      on = false;
    };
  }, [id, format, data, night, workspace, names, cost, reveal, width]);
  return image;
}
