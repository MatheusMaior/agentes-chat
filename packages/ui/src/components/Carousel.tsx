import { type PointerEvent, type ReactNode, useEffect, useRef } from "react";
import { cx } from "../cx";
import { useScrollSides } from "../hooks/useScrollSides";
import { Icon } from "../icons/Icon";
import { scrollMotion } from "../motion";

export interface CarouselProps {
  /** Names the row for screen readers ("Olhos"). */
  label: string;
  previousLabel: string;
  nextLabel: string;
  children: ReactNode;
  className?: string;
}

/**
 * One row of choices that slides sideways (the agent's eyes and what it
 * wears), item by item. An arrow floats over each edge with more to see (the
 * row fades under it), so the row starts where rows that fit do; trackpads and
 * touch scroll it too.
 */
export function Carousel({ label, previousLabel, nextLabel, children, className }: CarouselProps) {
  const track = useRef<HTMLDivElement>(null);
  const more = useScrollSides(track);
  const go = (direction: 1 | -1) => {
    const el = track.current;
    el?.scrollBy({ left: direction * el.clientWidth * 0.8, behavior: scrollMotion() });
  };
  return (
    <div className={cx("ac-carousel", className)} data-more={more}>
      <button
        type="button"
        className="ac-carousel__arrow"
        aria-label={previousLabel}
        disabled={more !== "start" && more !== "both"}
        onClick={() => go(-1)}
      >
        <Icon name="chevronLeft" size={14} />
      </button>
      {/* biome-ignore lint/a11y/useSemanticElements: a row of pressable choices, not a native fieldset */}
      <div ref={track} className="ac-carousel__track" role="group" aria-label={label}>
        {children}
      </div>
      <button
        type="button"
        className="ac-carousel__arrow"
        aria-label={nextLabel}
        disabled={more !== "end" && more !== "both"}
        onClick={() => go(1)}
      >
        <Icon name="chevronRight" size={14} />
      </button>
    </div>
  );
}

export interface PictureCarouselProps {
  /** Names the carousel for screen readers ("Câmera"). */
  label: string;
  previousLabel: string;
  nextLabel: string;
  count: number;
  /** The slide shown. A chevron, an arrow key, a swipe or a drag asks for another through `onIndex`. */
  index: number;
  onIndex: (index: number) => void;
  /**
   * Slide `i`. `near`: it is the one shown or beside it, so it draws in full; the others keep their place empty (a
   * long run of live pictures would all draw at once).
   */
  slide: (i: number, near: boolean) => ReactNode;
  className?: string;
}

/**
 * One large picture at a time, of many (an agent's camera room): a chevron over each side (the arrow keys move it
 * from them), a swipe on touch and a trackpad, and a drag with the mouse, each settling on one whole slide. Where it is
 * shown is the caller's (`index`), so a filter or a list beside it can move it too.
 */
export function PictureCarousel({
  label,
  previousLabel,
  nextLabel,
  count,
  index,
  onIndex,
  slide,
  className,
}: PictureCarouselProps) {
  const track = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; left: number } | null>(null);
  const shown = useRef(index);
  shown.current = index;
  /** The track's width the offset was last placed for: a scroll at another width is a resize's, not a person's. */
  const placedAt = useRef(0);
  const clamp = (i: number) => Math.min(count - 1, Math.max(0, i));
  // A new width keeps the slide shown: the old offset at the new width would settle on another slide.
  useEffect(() => {
    const el = track.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    placedAt.current = el.clientWidth;
    const observer = new ResizeObserver(() => {
      if (!el.clientWidth || el.clientWidth === placedAt.current) return;
      placedAt.current = el.clientWidth;
      el.scrollTo?.({ left: shown.current * el.clientWidth, behavior: "auto" });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  // The track follows `index`; a jump past the next slide goes there at once, not through every slide between.
  useEffect(() => {
    const el = track.current;
    if (!el?.clientWidth) return;
    const at = Math.round(el.scrollLeft / el.clientWidth);
    if (at !== index)
      el.scrollTo?.({
        left: index * el.clientWidth,
        behavior: Math.abs(at - index) > 1 ? "auto" : scrollMotion(),
      });
  }, [index]);
  // Only a settled slide counts: mid-swipe, or mid-way to a chevron's slide, the scroll passes others.
  const onScroll = () => {
    const el = track.current;
    if (!el?.clientWidth || drag.current) return;
    if (placedAt.current && el.clientWidth !== placedAt.current) return;
    const at = el.scrollLeft / el.clientWidth;
    if (Math.abs(at - Math.round(at)) > 0.01) return;
    if (el.dataset.drag) delete el.dataset.drag;
    if (Math.round(at) !== index) onIndex(clamp(Math.round(at)));
  };
  const endDrag = (e: PointerEvent<HTMLDivElement>) => {
    const el = track.current;
    const d = drag.current;
    if (!el || !d) return;
    drag.current = null;
    const dx = e.clientX - d.x;
    const w = el.clientWidth;
    if (!w) {
      delete el.dataset.drag;
      return;
    }
    const from = Math.round(d.left / w);
    // A fifth of a slide is enough to mean the next one.
    const to = clamp(Math.abs(dx) > w / 5 ? from - Math.sign(dx) : from);
    // Snapping stays off until the slide settles (`onScroll`), or it would jump there instead of gliding.
    if (dx === 0) delete el.dataset.drag;
    else el.dataset.drag = "settle";
    el.scrollTo?.({ left: to * w, behavior: scrollMotion() });
    if (to !== index) onIndex(to);
  };
  return (
    // biome-ignore lint/a11y/useSemanticElements: a carousel, not a native fieldset
    <div
      className={cx("ac-carousel", "ac-pics", className)}
      role="group"
      aria-label={label}
      onKeyDown={(e) => {
        const to = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: count - 1 }[e.key];
        if (to === undefined) return;
        e.preventDefault();
        if (clamp(to) !== index) onIndex(clamp(to));
      }}
    >
      <button
        type="button"
        className="ac-carousel__arrow"
        aria-label={previousLabel}
        disabled={index <= 0}
        onClick={() => onIndex(clamp(index - 1))}
      >
        <Icon name="chevronLeft" size={16} />
      </button>
      <div
        ref={track}
        className="ac-pics__track"
        onScroll={onScroll}
        onPointerDown={(e) => {
          const el = track.current;
          if (!el || e.pointerType !== "mouse" || e.button !== 0) return;
          drag.current = { x: e.clientX, left: el.scrollLeft };
          el.dataset.drag = "";
          el.setPointerCapture?.(e.pointerId);
        }}
        onPointerMove={(e) => {
          const el = track.current;
          if (el && drag.current) el.scrollLeft = drag.current.left - (e.clientX - drag.current.x);
        }}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      >
        {Array.from({ length: count }, (_, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the slides are places, numbered
          <div key={i} className="ac-pics__slide" aria-hidden={i !== index} inert={i !== index}>
            {slide(i, Math.abs(i - index) <= 1)}
          </div>
        ))}
      </div>
      <button
        type="button"
        className="ac-carousel__arrow"
        aria-label={nextLabel}
        disabled={index >= count - 1}
        onClick={() => onIndex(clamp(index + 1))}
      >
        <Icon name="chevronRight" size={16} />
      </button>
    </div>
  );
}
