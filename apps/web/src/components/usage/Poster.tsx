import { posterAlt } from "@agenteschat/client/lib/usage-parts";
import { useElementWidth } from "@agenteschat/ui";
import type { PenFont } from "@agenteschat/ui/usage/pen";
import { POSTER_SIZES } from "@agenteschat/ui/usage/posters";
import { type CSSProperties, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { type PosterShot, paintPoster, posterFonts } from "./poster-canvas";

/** Sharper than the screen helps nobody, and a story draws one every frame. */
const SHARPEST = 2;

/** One of the usage pictures, as wide as its box. `night` from 0 to 1; without it, as the shot says. */
export function Poster({ shot, night, hidden }: { shot: PosterShot; night?: number; hidden?: boolean }) {
  const { t } = useTranslation();
  const { id, format, data, look } = shot;
  const [box, width] = useElementWidth<HTMLDivElement>();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [fonts, setFonts] = useState<Record<PenFont, string> | null>(null);
  useEffect(() => {
    let on = true;
    void posterFonts(data).then((faces) => on && setFonts(faces));
    return () => {
      on = false;
    };
  }, [data]);
  const { w, h } = POSTER_SIZES[format];
  const dark = night ?? (look.night ? 1 : 0);
  const { workspace, names, cost, reveal } = look;
  useLayoutEffect(() => {
    const el = canvas.current;
    if (!el || !fonts || width < 4) return;
    const wide = Math.round(width * Math.min(SHARPEST, Math.max(1, devicePixelRatio || 1)));
    const tall = Math.round((wide * h) / w);
    if (el.width !== wide || el.height !== tall) {
      el.width = wide;
      el.height = tall;
    }
    paintPoster(el, { id, format, data, look: { night: dark >= 1, workspace, names, cost, reveal } }, dark, fonts);
  }, [fonts, width, w, h, id, format, data, workspace, names, cost, reveal, dark]);
  return (
    <div className="uso-poster" ref={box} style={{ "--w": w, "--h": h } as CSSProperties}>
      <canvas
        ref={canvas}
        {...(hidden ? { "aria-hidden": true } : { role: "img", "aria-label": posterAlt(t, data, id, names) })}
      />
    </div>
  );
}
