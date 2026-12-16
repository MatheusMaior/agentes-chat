/** How the files waiting in the field are sized (`AttachmentStrip`): pure, for the strip, the flights and the tests. */
// The spacing steps themselves (the kit's `SPACE`): the kit's own module reads the system, which this one never does.
import { space } from "@agenteschat/tokens";
import type { Frame } from "./attach/geometry";

/** A waiting file's card: one width whatever it holds, the next card's start in sight past it on a phone. */
export const CARD_W = 248;
/** Its picture (a photo, a video's still, a document's paper): a square as tall as its words' three lines. */
export const PIC = 48;
/** From the card's edges to what it holds. */
export const CARD_PAD = space[2];
/** The card's height: its picture and the padding around it. It grows past it only with a larger text size. */
export const CARD_H = PIC + 2 * CARD_PAD;

/** The picture's corner inside a card whose corner is `cardRadius`: concentric, the padding between them. */
export const picRadius = (cardRadius: number) => cardRadius - CARD_PAD;

/** Where a card's picture sits in the window, from the card's own frame: a photo flying in lands there. */
export const picIn = (card: Frame): Frame => ({ x: card.x + CARD_PAD, y: card.y + CARD_PAD, w: PIC, h: PIC });

/**
 * How far under its line's top a line's capitals start: the line centres the font's own (`capsMiddle`), and the system
 * fonts' capitals are 0.71 of its size (SF Pro, Roboto). The name's column rises this much, so its capitals start at
 * the picture's top, as the web's card does (`.ac-captop`).
 */
export const capsDrop = (fontSize: number, lineHeight: number) => lineHeight / 2 - 0.355 * fontSize;
