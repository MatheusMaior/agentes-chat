import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

interface Entry {
  el: HTMLElement;
  child: Element | null;
  over: number | undefined;
  under: number | undefined;
  getCut: () => boolean;
  applyCut: (next: boolean) => void;
}

/**
 * One shared ResizeObserver for every clipped message in the page: when a conversation opens with dozens of rows,
 * WebKit delivers them in one batch instead of firing 100 individual observers that each call `flushSync` and force
 * synchronous layout. All heights are read in a single read pass before any React state write runs.
 */
let sharedObserver: ResizeObserver | null = null;
let sharedObserverCtor: typeof ResizeObserver | null = null;
const observed = new Map<Element, Entry>();
/** Maps an observed first-child element back to its parent `.msg-clip` box. */
const childToParent = new WeakMap<Element, HTMLElement>();

function getObserver(): ResizeObserver | null {
  if (typeof ResizeObserver === "undefined") return null;
  if (sharedObserver && sharedObserverCtor === ResizeObserver) return sharedObserver;
  sharedObserver?.disconnect();
  sharedObserverCtor = ResizeObserver;
  sharedObserver = new ResizeObserver((entries) => {
    const dirty = new Set<Entry>();
    if (!entries || entries.length === 0) {
      for (const item of observed.values()) dirty.add(item);
    } else {
      for (const entry of entries) {
        const direct = observed.get(entry.target);
        if (direct) dirty.add(direct);
        const parent = childToParent.get(entry.target);
        if (parent) {
          const p = observed.get(parent);
          if (p) dirty.add(p);
        }
      }
    }
    if (dirty.size === 0) return;
    // Read phase: measure every dirty box before triggering any React commit or DOM mutation.
    const updates: Array<{ item: Entry; next: boolean }> = [];
    for (const item of dirty) {
      if (!item.el.isConnected) continue;
      if (item.el.checkVisibility?.({ contentVisibilityAuto: true }) === false) continue;
      const was = item.getCut();
      const height = item.el.scrollHeight;
      const limit = (was ? item.under : item.over) ?? item.el.clientHeight;
      const next = height > limit + 1;
      if (next !== was) updates.push({ item, next });
    }
    if (updates.length === 0) return;
    // Single synchronous commit only for rows whose clipped state actually changed, before this frame paints.
    flushSync(() => {
      for (const { item, next } of updates) item.applyCut(next);
    });
  });
  for (const item of observed.values()) {
    sharedObserver.observe(item.el);
    if (item.child) sharedObserver.observe(item.child);
  }
  return sharedObserver;
}

/**
 * A box with a `max-height` holds more than it shows, at this width: measured when it lays out and again whenever its
 * content changes size (fonts, pictures, the page's width). While `active` is off (the box shows whole) it keeps its
 * last answer. With `over`, the answer is whether its content is taller than that instead: for a box whose
 * `max-height` depends on the answer, which would otherwise stay cut after its content shrank back under the limit.
 * Once cut, such a box shows whole again only under `under`: content near `over` at one width and under it at another
 * flipped it on every frame when cutting it took the conversation's scrollbar away and widened the column.
 */
export function useOverflows(box: RefObject<HTMLElement | null>, active = true, over?: number, under = over): boolean {
  const [cut, setCut] = useState(false);
  const cutRef = useRef(false);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !active) return;
    const applyCut = (next: boolean) => {
      if (next === cutRef.current) return;
      cutRef.current = next;
      setCut(next);
    };
    const ro = getObserver();
    // A message has an explicit limit. Read it in the observer's initial delivery, after layout
    // and before paint. Even checking visibility during each row's mount can lay out the whole chat.
    // Other boxes have only their CSS max-height, which can already be masking overflow.
    if ((!ro || over === undefined) && el.checkVisibility?.({ contentVisibilityAuto: true }) !== false) {
      applyCut(el.scrollHeight > ((cutRef.current ? under : over) ?? el.clientHeight) + 1);
    }
    if (!ro) return;
    const child = el.firstElementChild;
    const item: Entry = { el, child, over, under, getCut: () => cutRef.current, applyCut };
    observed.set(el, item);
    ro.observe(el);
    if (child) {
      childToParent.set(child, el);
      ro.observe(child);
    }
    return () => {
      observed.delete(el);
      ro.unobserve(el);
      if (child) {
        childToParent.delete(child);
        ro.unobserve(child);
      }
    };
  }, [box, active, over, under]);
  return cut;
}
