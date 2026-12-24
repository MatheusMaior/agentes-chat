import {
  type CountedPointer,
  type CursorLook,
  type CursorSpot,
  cursorLook,
  cursorTagFlips,
  cursorTagLifts,
  type PointerView,
  pointerAtRest,
  pointerInView,
  pointerShare,
} from "@agenteschat/client";
import { fitScale, type Size } from "@agenteschat/client/lib/screen-view";

/** How a box shows the picture, and the box's size: the edges that would cut the arrow's bubble. */
export type PointerBox = PointerView & { boxWidth: number; boxHeight: number };

/**
 * What the agent's arrow does for one gesture: where it goes, its look (`cursorLook`: rings, held, the mark beside its
 * head and the bubble's words), the bubble turned left where the box's right edge leaves it no room and lifted above
 * the arrow where the box's bottom would cut it, both by where the tip lands in the box (a pinch and a pan move the
 * picture under it). `rest` for a gesture over by `now` (`pointerAtRest`): a view shown later (a card opened, control
 * handed back) places it there, never replays it, with no rings.
 */
export function pointerStep(
  p: CountedPointer,
  view: PointerBox,
  now: number,
): CursorLook & { to: CursorSpot; flip: boolean; lift: boolean; rest: boolean } {
  const rest = pointerAtRest(p, now);
  const to = pointerShare(p);
  const tip = pointerInView(to, view);
  // A solve point alone is a plain point: its look shows only while its attempt solves (`AgentPointer`'s `solving`).
  const look = cursorLook(p.act === "solve" ? "move" : p.act);
  return {
    ...look,
    presses: rest ? 0 : look.presses,
    to,
    flip: cursorTagFlips(tip.x, view.boxWidth),
    lift: cursorTagLifts(tip.y, view.boxHeight),
    rest,
  };
}

/** The browser card's view of the desktop: the whole screen scaled to fit, pinned at the box's top left. */
export const watchView = (box: Size, desk: Size): PointerBox => ({
  s: fitScale(box, desk),
  x: 0,
  y: 0,
  ...desk,
  boxWidth: box.width,
  boxHeight: box.height,
});
