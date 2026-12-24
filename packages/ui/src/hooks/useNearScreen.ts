import { type RefObject, useEffect, useState } from "react";
import { onScreenNow, scrollerOf } from "../device";

/** Comes near this far (px) before it scrolls into view, so what it loads is there when it arrives. */
const NEAR = 600;

/**
 * Tells whether `el` is near what is on screen (within `room` px), now and each time that changes, until the returned
 * function is called. The room is around the list that scrolls it: around the window it counts for nothing, since the
 * list cuts its rows first, and `scrollMargin` counts for nothing in Chrome where the list is masked, as a
 * conversation's is.
 */
export function watchNear(el: Element, tell: (near: boolean) => void, room = NEAR): () => void {
  if (typeof IntersectionObserver !== "function") {
    tell(true);
    return () => {};
  }
  const list = scrollerOf(el, true);
  const io = new IntersectionObserver((entries) => tell(onScreenNow(entries) ?? true), {
    // The document's own box is empty (the app is fixed over it): nothing would ever be near it.
    root: list === document.scrollingElement ? null : list,
    rootMargin: `${room}px 0px`,
  });
  io.observe(el);
  return () => io.disconnect();
}

/**
 * Whether `ref`'s element has come near the screen, once (it stays true): what a chat tile loads (a PDF's first page,
 * a video's first frame) waits for it, so a conversation with a hundred files costs nothing until scrolled to.
 * `skip`: true from the start (a viewer, already on screen).
 */
export function useNearScreen(ref: RefObject<Element | null>, skip = false): boolean {
  const [near, setNear] = useState(skip);
  useEffect(() => {
    if (near) return;
    const el = ref.current;
    if (!el) return setNear(true);
    return watchNear(el, setNear);
  }, [ref, near]);
  return near;
}
