/** A calm card's corner fills in a Bayer order, reversing from its current step when the pointer leaves. */
import { type RefObject, useLayoutEffect, useRef } from "react";
import { GROUND_STEP_MS, GROUND_STEPS, groundCells } from "./look";

export { GROUND_STEP_MS, GROUND_STEPS };

const masks = new Map<number, string>();

/**
 * The cells lit at `step` (1 to 7) as a mask: an 8 px tile holding the 4 × 4 order once, each cell 2 px. Null at 0 (no
 * cell) and at 8 (all of them, no mask).
 */
export function groundMask(step: number): string | null {
  if (step <= 0 || step >= GROUND_STEPS) return null;
  const hit = masks.get(step);
  if (hit) return hit;
  const lit = groundCells(step);
  let cells = "";
  for (let i = 0; i < 16; i++)
    if (lit[i]) cells += `<rect x="${(i % 4) * 2}" y="${Math.floor(i / 4) * 2}" width="2" height="2"/>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8" shape-rendering="crispEdges">${cells}</svg>`;
  const url = `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
  masks.set(step, url);
  return url;
}

const reduced = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Writes a step on the ground: hidden at 0, masked between, whole at 8. */
function paint(el: HTMLElement, step: number) {
  el.dataset.step = String(step);
  const mask = groundMask(step) ?? "";
  el.style.setProperty("mask-image", mask);
  el.style.setProperty("-webkit-mask-image", mask);
}

/** Update the layer directly. The chart, ink and layout stay still through the transition. */
export function useGroundDither(ground: RefObject<HTMLElement | null>, live: boolean, want: boolean) {
  const step = useRef(want ? GROUND_STEPS : 0);
  useLayoutEffect(() => {
    const el = ground.current;
    if (!el) return;
    if (!live) {
      // A card can move between the board and a standalone preview mid-transition.
      step.current = 0;
      paint(el, GROUND_STEPS);
      return;
    }
    const target = want ? GROUND_STEPS : 0;
    const go = (next: number) => {
      step.current = next;
      paint(el, next);
    };
    if (step.current === target || reduced()) {
      go(target);
      return;
    }
    const timer = setInterval(() => {
      const next = step.current + (target > step.current ? 1 : -1);
      go(next);
      if (next === target) clearInterval(timer);
    }, GROUND_STEP_MS);
    return () => clearInterval(timer);
  }, [ground, live, want]);
}
