import type { Box, Pen, PenFont, PenText, PixelArt, Shot } from "@agenteschat/ui/usage/pen";
import {
  AlphaType,
  ClipOp,
  ColorType,
  FilterMode,
  MipmapMode,
  type SkImage,
  Skia,
  type SkParagraph,
  type SkSurface,
  type SkTypeface,
  type SkTypefaceFontProvider,
} from "@shopify/react-native-skia";
import { File, Paths } from "expo-file-system";
import { Platform } from "react-native";
import { asCtx, compile, RecordingContext, withAlpha } from "@/agent/recorder";
import { buildPath, replay } from "@/agent/skia-ctx";
import { fileUri } from "@/lib/push-payload";

/*
 * The usage pictures' pen (`@agenteschat/ui/usage/pen`) on a Skia surface: the phone's `canvas-pen.ts`. Their words are
 * the system's, as the rest of the app's, and its own dot matrix and wordmark.
 */

const IOS = Platform.OS === "ios";
/** The faces the pictures write in, and the weights each has here. */
const SYSTEM: Record<"sans" | "mono", { family: string; weights: readonly number[] }> = {
  sans: { family: IOS ? "System" : "sans-serif", weights: [400, 600, 700] },
  mono: { family: IOS ? "Menlo" : "monospace", weights: [500, 700] },
};
/** The app's own fonts, as it carries them (`app.config.ts`). */
const OWN = { dot: "Doto-Rond100-SemiBold.ttf", brand: "FunnelDisplay-Light.ttf" } as const;

/** A face's name in the provider: one per weight, so nothing guesses which one is meant. */
function faceOf(font: PenFont, weight: number) {
  if (font === "dot" || font === "brand") return font;
  const { weights } = SYSTEM[font];
  return `${font}-${weights.findLast((w) => w <= weight) ?? weights[0]}`;
}

let loaded: Promise<SkTypefaceFontProvider> | null = null;
/** Every face, loaded once: a picture is drawn whole or not yet. A read that failed is tried again by the next one. */
export function penFaces(): Promise<SkTypefaceFontProvider> {
  loaded ??= (async () => {
    const provider = Skia.TypefaceFontProvider.Make();
    const system = Skia.FontMgr.System();
    for (const [font, { family, weights }] of Object.entries(SYSTEM))
      for (const weight of weights)
        provider.registerFont(
          system.matchFamilyStyle(family, { weight, width: 5, slant: 0 }) as SkTypeface,
          `${font}-${weight}`,
        );
    for (const [font, name] of Object.entries(OWN)) {
      const file = IOS ? new File(fileUri(Paths.bundle.uri), name) : new File(Paths.bundle, "fonts", name);
      const face = Skia.Typeface.MakeFreeTypeFaceFromData(Skia.Data.fromBytes(await file.bytes()));
      if (face) provider.registerFont(face, font);
    }
    return provider;
  })().catch((error) => {
    loaded = null;
    throw error;
  });
  return loaded;
}

/** Wider than any line of a picture: it is never broken in two. */
const ONE_LINE = 100_000;
/** Words are measured once at this size, and any other size is its part. */
const MEASURED = 100;

function paragraph(faces: SkTypefaceFontProvider, words: string, style: Omit<PenText, "align" | "alpha">): SkParagraph {
  const line = Skia.ParagraphBuilder.Make({ maxLines: 1 }, faces)
    .pushStyle({
      fontFamilies: [faceOf(style.font, style.weight)],
      fontSize: style.size,
      fontStyle: { weight: style.weight, width: 5, slant: 0 },
      color: Skia.Color(style.color),
      ...(style.track ? { letterSpacing: style.track } : {}),
    })
    .addText(words)
    .build();
  line.layout(ONE_LINE);
  return line;
}

/** A picture of whole pixels once made is kept: the same art is stamped on every picture. */
const arts = new WeakMap<PixelArt, SkImage>();
function artImage(art: PixelArt): SkImage | null {
  const kept = arts.get(art);
  if (kept) return kept;
  const bytes = new Uint8Array(art.data.buffer, art.data.byteOffset, art.data.byteLength);
  const image = Skia.Image.MakeImage(
    { width: art.w, height: art.h, alphaType: AlphaType.Unpremul, colorType: ColorType.RGBA_8888 },
    Skia.Data.fromBytes(bytes),
    art.w * 4,
  );
  if (image) arts.set(art, image);
  return image;
}

const widths = new Map<string, number>();
const rectOf = (b: Box) => ({ x: b.x, y: b.y, width: b.w, height: b.h });

/** Draws on `surface`, `scale` of its pixels to one of the picture's. */
export function skiaPen(surface: SkSurface, scale: number, faces: SkTypefaceFontProvider): Pen {
  const canvas = surface.getCanvas();
  canvas.scale(scale, scale);
  let alpha = 1;
  const rects = (list: readonly number[], color: string) =>
    replay(canvas, [{ op: "rects", color: withAlpha(color, alpha), rects: list as number[] }]);
  /** The last letter's own space is no part of the words. */
  const widthOf = (
    words: string,
    { font, weight, size, track = 0 }: Pick<PenText, "font" | "weight" | "size" | "track">,
  ) => {
    const key = `${faceOf(font, weight)}:${words}`;
    let width = widths.get(key);
    if (width === undefined) {
      const line = paragraph(faces, words, { font, weight, size: MEASURED, color: "#000000" });
      width = line.getMaxIntrinsicWidth();
      line.dispose();
      if (widths.size > 600) widths.clear();
      widths.set(key, width);
    }
    return (width * size) / MEASURED + track * Math.max(0, [...words].length - 1);
  };
  return {
    rect: (x, y, w, h, color) => rects([x, y, w, h], color),
    rects,
    shape(points, color) {
      const path = Array.from({ length: points.length / 2 }, (_, i) => ({
        k: i === 0 ? ("M" as const) : ("L" as const),
        x: points[i * 2] as number,
        y: points[i * 2 + 1] as number,
      }));
      replay(canvas, [{ op: "fill", path: [...path, { k: "Z" }], color: withAlpha(color, alpha) }]);
    },
    text(words, x, y, style) {
      if (!words) return;
      const line = paragraph(faces, words, { ...style, color: withAlpha(style.color, alpha * (style.alpha ?? 1)) });
      const width = style.align && style.align !== "left" ? widthOf(words, style) : 0;
      const left = x - (style.align === "center" ? width / 2 : style.align === "right" ? width : 0);
      line.paint(canvas, left, y - (line.getLineMetrics()[0]?.baseline ?? style.size));
      line.dispose();
    },
    measure: widthOf,
    agent(x, y, paint) {
      const recorded = new RecordingContext();
      paint(asCtx(recorded));
      canvas.save();
      canvas.translate(x, y);
      // The engine's strokes know no alpha: a faded agent is drawn whole on a layer of its own.
      if (alpha < 1) {
        const faded = Skia.Paint();
        faded.setAlphaf(alpha);
        canvas.saveLayer(faded);
      }
      replay(canvas, compile(recorded.commands));
      if (alpha < 1) canvas.restore();
      canvas.restore();
    },
    pixels(art, x, y, px) {
      const image = artImage(art);
      if (!image) return;
      canvas.drawImageRectOptions(
        image,
        { x: 0, y: 0, width: art.w, height: art.h },
        { x, y, width: art.w * px, height: art.h * px },
        FilterMode.Nearest,
        MipmapMode.None,
      );
    },
    group(o, paint) {
      const before = alpha;
      canvas.save();
      if (o.clip) {
        const { x, y, w, h } = o.clip;
        canvas.clipPath(buildPath([{ k: "RR", x, y, w, h, r: [0, 0, 0, 0] }]), ClipOp.Intersect, true);
      }
      if (o.x || o.y) canvas.translate(o.x ?? 0, o.y ?? 0);
      if (o.scale !== undefined) canvas.scale(o.scale, o.scale);
      alpha = before * (o.alpha ?? 1);
      paint();
      canvas.restore();
      alpha = before;
    },
    shot: (): Shot => ({ shot: surface.makeImageSnapshot() }),
    stamp(shot, from, to, opacity) {
      const paint = Skia.Paint();
      paint.setAlphaf(alpha * opacity);
      canvas.drawImageRectOptions(
        shot.shot as SkImage,
        rectOf({ x: from.x * scale, y: from.y * scale, w: from.w * scale, h: from.h * scale }),
        rectOf(to),
        FilterMode.Linear,
        MipmapMode.None,
        paint,
      );
    },
  };
}
