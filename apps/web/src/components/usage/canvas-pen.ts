import type { Ctx2D } from "@agenteschat/ui/agent/engine";
import type { Box, Pen, PenFont, PenText, PixelArt, Shot } from "@agenteschat/ui/usage/pen";

/** The page's own faces, as it has them now. */
export function penFonts(): Record<PenFont, string> {
  const css = getComputedStyle(document.documentElement);
  const sans = css.getPropertyValue("--font-sans").trim() || "sans-serif";
  const of = (name: string) => css.getPropertyValue(name).trim() || sans;
  return { sans, mono: of("--font-mono"), brand: of("--font-brand"), dot: of("--font-dot") };
}

export const canvasOf = (w: number, h: number) => {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  return canvas;
};

/** A picture of whole pixels once made is kept: the same art is stamped on every frame of a story. */
const arts = new WeakMap<PixelArt, HTMLCanvasElement>();
function artCanvas(art: PixelArt) {
  const kept = arts.get(art);
  if (kept) return kept;
  const canvas = canvasOf(art.w, art.h);
  const image = new ImageData(art.w, art.h);
  new Uint32Array(image.data.buffer).set(art.data);
  canvas.getContext("2d")?.putImageData(image, 0, 0);
  arts.set(art, canvas);
  return canvas;
}

/** The posters' pen (`@agenteschat/ui/usage/pen`) on a canvas, `scale` of its pixels to one of the poster's. */
export function canvasPen(canvas: HTMLCanvasElement, scale: number, fonts: Record<PenFont, string>): Pen | null {
  const g = canvas.getContext("2d");
  if (!g) return null;
  g.setTransform(scale, 0, 0, scale, 0, 0);
  g.globalAlpha = 1;
  g.clearRect(0, 0, canvas.width / scale, canvas.height / scale);
  // Letters apart need the canvas's own spacing; a browser without it gets them one by one.
  const spaces = typeof (g as { letterSpacing?: string }).letterSpacing === "string";
  let alpha = 1;
  const dress = (style: Pick<PenText, "font" | "weight" | "size" | "track">) => {
    g.font = `${style.weight} ${style.size}px ${fonts[style.font]}`;
    if (spaces) g.letterSpacing = `${style.track ?? 0}px`;
  };
  const widthOf = (words: string, track = 0) => {
    const width = g.measureText(words).width;
    // The last letter's own space is no part of the words.
    return spaces ? width - track : width + track * Math.max(0, [...words].length - 1);
  };
  const pen: Pen = {
    rect(x, y, w, h, color) {
      g.fillStyle = color;
      g.fillRect(x, y, w, h);
    },
    rects(rects, color) {
      g.fillStyle = color;
      for (let i = 0; i < rects.length; i += 4)
        g.fillRect(rects[i] as number, rects[i + 1] as number, rects[i + 2] as number, rects[i + 3] as number);
    },
    shape(points, color) {
      g.fillStyle = color;
      g.beginPath();
      for (let i = 0; i < points.length; i += 2) g.lineTo(points[i] as number, points[i + 1] as number);
      g.closePath();
      g.fill();
    },
    text(words, x, y, style) {
      dress(style);
      g.fillStyle = style.color;
      g.globalAlpha = alpha * (style.alpha ?? 1);
      const track = style.track ?? 0;
      const width = style.align && style.align !== "left" ? widthOf(words, track) : 0;
      let left = x - (style.align === "center" ? width / 2 : style.align === "right" ? width : 0);
      if (spaces || track === 0) g.fillText(words, left, y);
      else
        for (const letter of words) {
          g.fillText(letter, left, y);
          left += g.measureText(letter).width + track;
        }
      g.globalAlpha = alpha;
    },
    measure(words, style) {
      dress(style);
      return widthOf(words, style.track);
    },
    agent(x, y, paint) {
      g.save();
      g.translate(x, y);
      paint(g as unknown as Ctx2D);
      g.restore();
    },
    pixels(art, x, y, px) {
      g.imageSmoothingEnabled = false;
      g.drawImage(artCanvas(art), x, y, art.w * px, art.h * px);
      g.imageSmoothingEnabled = true;
    },
    group(o, paint) {
      const before = alpha;
      g.save();
      if (o.clip) {
        g.beginPath();
        g.rect(o.clip.x, o.clip.y, o.clip.w, o.clip.h);
        g.clip();
      }
      if (o.x || o.y) g.translate(o.x ?? 0, o.y ?? 0);
      if (o.scale !== undefined) g.scale(o.scale, o.scale);
      alpha = before * (o.alpha ?? 1);
      g.globalAlpha = alpha;
      paint();
      g.restore();
      alpha = before;
    },
    shot() {
      const copy = canvasOf(canvas.width, canvas.height);
      copy.getContext("2d")?.drawImage(canvas, 0, 0);
      return { shot: copy };
    },
    stamp(shot: Shot, from: Box, to: Box, opacity) {
      g.globalAlpha = alpha * opacity;
      g.drawImage(
        shot.shot as HTMLCanvasElement,
        from.x * scale,
        from.y * scale,
        from.w * scale,
        from.h * scale,
        to.x,
        to.y,
        to.w,
        to.h,
      );
      g.globalAlpha = alpha;
    },
  };
  return pen;
}
