import { space } from "@agenteschat/tokens";

/**
 * `PictureCarousel`'s arithmetic. Pure (no React Native import), so it is unit-tested.
 */

/**
 * How wide it is before it is laid out: a screen's content (the page's 16 off each side, `SCREEN_X`), so it opens at
 * its size with its picture in it, never as an empty box that fills in later.
 */
export const firstCarouselWidth = (screen: number) => Math.max(0, screen - 2 * space[4]);

/** The slide a swipe settled on, from where the paging list stopped. */
export const settledSlide = (offset: number, width: number, count: number) =>
  width > 0 ? Math.min(count - 1, Math.max(0, Math.round(offset / width))) : 0;

/** Whether slide `i` draws: the one shown or one beside it, so a swipe never reveals an empty slide. */
export const slideDraws = (i: number, shown: number) => Math.abs(i - shown) <= 1;

/**
 * Whether what is in use just arrived: a carousel opened before it was known (a cold deep link) moves to it once, then
 * stays where the person put it.
 */
export const firstArrival = <T>(seen: T | null | undefined, now: T | null | undefined) => seen == null && now != null;
