import type { RunPosition } from "@agenteschat/client/lib/chat";
import { createContext, type ReactNode, useContext } from "react";
import type { ViewStyle } from "react-native";
import { type Corners, corners, RADIUS } from "@/ui/radius";

/**
 * A card under a message's words in a conversation of bubbles: a part of the same message, the one gap under the part
 * above it as every part of the message, in the bubbles' own gray with no hairline, its parts on wells of the page's
 * color, and the bubbles' light edge over a background instead of a card's shadow (ADR 0259, addendum of
 * 2026-12-14). Null elsewhere (a conversation of lines, Atividade, Início).
 */
export interface BubblePart {
  /** The card's face: someone else's bubble's gray, what fades into it or rings a face on it. */
  fill: string;
  edge: ViewStyle | null;
  /** A receipt, request or work update in the speaker's turn takes the same corners and final avatar as words. */
  corners?: Corners;
  face?: ReactNode;
}
export const BubblePartContext = createContext<BubblePart | null>(null);
export const useBubblePart = () => useContext(BubblePartContext);

export const BUBBLE_RADIUS = RADIUS.xl;

/** Only the two corners facing another bubble in the same run tighten, on the speaker's side. */
export function bubbleCorners(run: RunPosition, mine: boolean) {
  const top = run === "mid" || run === "end" ? RADIUS.sm : BUBBLE_RADIUS;
  const bottom = run === "mid" || run === "start" ? RADIUS.sm : BUBBLE_RADIUS;
  return mine ? corners(BUBBLE_RADIUS, top, bottom, BUBBLE_RADIUS) : corners(top, BUBBLE_RADIUS, BUBBLE_RADIUS, bottom);
}

/** An attachment is a separate piece, with air on every side. */
export const BUBBLE_PART_CORNERS = bubbleCorners("solo", false);
/**
 * A card in a message of the looks without bubbles: a white card with every corner round, as round as a bubble, since
 * there is no bubble to join (ADR 0273, addendum of 2026-12-14, the second round).
 */
export const MESSAGE_CARD_CORNERS = corners(BUBBLE_RADIUS, BUBBLE_RADIUS, BUBBLE_RADIUS, BUBBLE_RADIUS);
/** Mine on a page (ADR 0259, addendum of 2026-12-22): the only bubble there, round all the way at one line's height. */
export const MY_BUBBLE_CORNERS = corners(22, 22, 22, 22);
/**
 * A request's corner (ADR 0273, addendum of 2026-12-22): its keys' own (22) and the 8 they stand from its edges, so the
 * card and its keys read as one shape.
 */
export const REQUEST_RADIUS = 30;
/** A message card's corners on a request: its own, but the tight ones where it joins a run of bubbles, which stay. */
export function requestCorners(shape: Corners): Corners {
  const own = (corner: number) => (corner === RADIUS.sm ? corner : REQUEST_RADIUS);
  return corners(
    own(shape.borderTopLeftRadius),
    own(shape.borderTopRightRadius),
    own(shape.borderBottomRightRadius),
    own(shape.borderBottomLeftRadius),
  );
}
