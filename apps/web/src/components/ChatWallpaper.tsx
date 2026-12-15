import type { Wallpaper, WallpaperHue } from "@agenteschat/client/lib/wallpaper";
import { cx, drawnKey, useDarkTheme } from "@agenteschat/ui";
import { WALLPAPER_PAGE } from "@agenteschat/ui/sky/wallpaper";
import { useEffect, useRef } from "react";
import { hasCachedWallpaper, paintWallpaper } from "@/lib/wallpaper-paint";
import "./chat-wallpaper.css";

/**
 * A conversation's background (packages/client/src/lib/wallpaper.ts), resolved, filling the box it is in under
 * everything else there (the box isolates it: `chat-wallpaper.css`). The sky, the drawings and a color are painted on
 * a canvas sized to the box, again only when the box's size, the theme or the background changes; a photo is the
 * box's cover image, its point of interest kept on screen, darkened in the dark theme by its `dim`. `strength` under 1
 * lays the page over it (the looks with no bubbles take it at half). `small`: a picker's tile or a thumbnail.
 */
export function ChatWallpaper({
  wallpaper,
  strength = 1,
  small = false,
  bands,
  className,
}: {
  wallpaper: Wallpaper;
  strength?: number;
  small?: boolean;
  /** "auto" left in `wallpaper` (the DMs' picker): these colors side by side. */
  bands?: readonly WallpaperHue[];
  className?: string;
}) {
  const dark = useDarkTheme();
  const box = useRef<HTMLSpanElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const sizeRef = useRef<{ w: number; h: number } | null>(null);
  const photo = wallpaper.kind === "photo" ? wallpaper : null;
  // Read by the paint below, which runs only when what it draws changes (`drawn`), not on every render.
  const latest = useRef({ wallpaper, bands, dark, small, drawn: "" });
  const color = "color" in wallpaper ? wallpaper.color : "";
  // With the sky as drawn now: the crowd and "auto" draw `sky`, which follows the workspace's accent.
  const drawn = photo ? "" : `${wallpaper.kind}:${color}:${bands?.join(",") ?? ""}:${drawnKey("sky")}`;
  latest.current = { wallpaper, bands, dark, small, drawn };

  useEffect(() => {
    const el = box.current;
    if (!el || photo) return;
    let frame = 0;
    let resizeTimer: ReturnType<typeof setTimeout> | undefined;
    const drawNow = (w: number, h: number) => {
      const target = canvas.current;
      const cur = latest.current;
      if (!cur.drawn || !target || w <= 0 || h <= 0) return;
      const opts = { dark: cur.dark, small: cur.small, bands: cur.bands, ratio: window.devicePixelRatio };
      cancelAnimationFrame(frame);
      // Cached bitmaps, flat colors and tiny tiles blit immediately; heavy first-time full-column pixel/path paints
      // yield to the next animation frame so the conversation messages paint first without blocking the click.
      if (
        cur.small ||
        cur.wallpaper.kind === "color" ||
        cur.wallpaper.kind === "none" ||
        hasCachedWallpaper(w, h, cur.wallpaper, opts) ||
        typeof requestAnimationFrame !== "function"
      ) {
        paintWallpaper(target, w, h, cur.wallpaper, opts);
      } else {
        frame = requestAnimationFrame(() => {
          frame = 0;
          const now = latest.current;
          if (!now.drawn || !canvas.current) return;
          paintWallpaper(canvas.current, w, h, now.wallpaper, {
            dark: now.dark,
            small: now.small,
            bands: now.bands,
            ratio: window.devicePixelRatio,
          });
        });
      }
    };
    const update = (width: number, height: number) => {
      const w = Math.round(width);
      const h = Math.round(height);
      const prev = sizeRef.current;
      if (prev && prev.w === w && prev.h === h) return;
      const hadSize = prev !== null;
      sizeRef.current = { w, h };
      clearTimeout(resizeTimer);
      const cur = latest.current;
      const cheap = cur.small || cur.wallpaper.kind === "color" || cur.wallpaper.kind === "none";
      // During live window drags, let CSS scale the existing bitmap at 60/120 Hz and re-rasterize crisply once resize settles.
      if (
        hadSize &&
        !cheap &&
        !hasCachedWallpaper(w, h, cur.wallpaper, {
          dark: cur.dark,
          small: cur.small,
          bands: cur.bands,
          ratio: window.devicePixelRatio,
        })
      ) {
        resizeTimer = setTimeout(() => {
          resizeTimer = undefined;
          drawNow(w, h);
        }, 120);
        return;
      }
      drawNow(w, h);
    };
    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      sizeRef.current = { w: Math.round(rect.width), h: Math.round(rect.height) };
      drawNow(sizeRef.current.w, sizeRef.current.h);
    }
    if (typeof ResizeObserver === "undefined")
      return () => {
        clearTimeout(resizeTimer);
        cancelAnimationFrame(frame);
      };
    const observer = new ResizeObserver((entries) => {
      const r = entries[0]?.contentRect;
      if (r) update(r.width, r.height);
    });
    observer.observe(el);
    return () => {
      clearTimeout(resizeTimer);
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [photo]);

  useEffect(() => {
    const target = canvas.current;
    const size = sizeRef.current;
    if (!drawn || !size || !target || size.w <= 0 || size.h <= 0) return;
    const { wallpaper: w, bands: b } = latest.current;
    const opts = { dark, small, bands: b, ratio: window.devicePixelRatio };
    if (
      small ||
      w.kind === "color" ||
      w.kind === "none" ||
      hasCachedWallpaper(size.w, size.h, w, opts) ||
      typeof requestAnimationFrame !== "function"
    ) {
      paintWallpaper(target, size.w, size.h, w, opts);
      return;
    }
    const frame = requestAnimationFrame(() => {
      if (canvas.current) paintWallpaper(canvas.current, size.w, size.h, w, opts);
    });
    return () => cancelAnimationFrame(frame);
  }, [drawn, dark, small]);

  const page = WALLPAPER_PAGE[dark ? "dark" : "light"];
  return (
    // Spans, so it may sit in a button (a picker's tile); each layer is a block by its position.
    <span ref={box} className={cx("chat-wallpaper", className)} data-kind={wallpaper.kind} aria-hidden="true">
      {photo ? (
        <>
          <span
            className="chat-wallpaper__photo"
            style={{
              backgroundImage: `url("${photo.url}")`,
              backgroundPosition: `${photo.x * 100}% ${photo.y * 100}%`,
            }}
          />
          {dark && photo.dim > 0 && <span className="chat-wallpaper__dim" style={{ opacity: photo.dim }} />}
        </>
      ) : (
        <canvas ref={canvas} className="chat-wallpaper__canvas" />
      )}
      {strength < 1 && <span className="chat-wallpaper__veil" style={{ background: page, opacity: 1 - strength }} />}
    </span>
  );
}

/** A background in small, in its own rounded box with a hairline: a settings row's, an option's. */
export function WallpaperThumb({
  wallpaper,
  bands,
  className,
}: {
  wallpaper: Wallpaper;
  bands?: readonly WallpaperHue[];
  className?: string;
}) {
  return (
    <span className={cx("wallpaper-thumb", className)} aria-hidden="true">
      <ChatWallpaper wallpaper={wallpaper} bands={bands} small />
    </span>
  );
}
