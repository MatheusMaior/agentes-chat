import { controlRadius } from "./radius";
import { type OS, type TypeStyle, type Weight, weights } from "./type-scale";

/** A button's size: its height, corner, side padding and its words' style and weight. */
export interface ButtonMetrics {
  height: number;
  radius: number;
  padding: number;
  text: TypeStyle;
  weight: Weight;
}

export type ButtonSize = "md" | "card" | "sm" | "bar" | "ask";

/**
 * In a card or a row: 34 tall, its target grown to 44 past it (`slopOf`), sized for a finger rather than a pointer.
 * Every button's corner is 30% of its height (`controlRadius`), as the web's; a request's keys alone are round (`ASK`).
 */
const SMALL: ButtonMetrics = {
  height: 34,
  radius: controlRadius(34),
  padding: 14,
  text: "subhead",
  weight: weights.semibold,
};

/**
 * Android: Material 3's common button sizes, with the house corner. Small (ButtonSmallTokens) is 40 tall with 16 at its sides and
 * Label Large words (14/20, 500), its target grown to 48 past it; medium (ButtonMediumTokens), the wide and
 * docked one, is 56 tall with 24 at its sides and Title Medium words (16/24, 500).
 */
const ANDROID_SMALL: ButtonMetrics = {
  height: 40,
  radius: controlRadius(40),
  padding: 16,
  text: "subhead",
  weight: weights.medium,
};

/**
 * A request's decision (ADR 0273, addendum of 2026-12-22): a finger's 44, its ends round, its words a message's size.
 * It is the conversation's one decision, so it is the one key that is a capsule: 8 from the card's edges, whose corner
 * is this one's and those 8 (`REQUEST_RADIUS`), the card and its keys read as one shape.
 */
const ASK: ButtonMetrics = {
  height: 44,
  radius: 22,
  padding: 12,
  text: "callout",
  weight: weights.semibold,
};
const ANDROID_ASK: ButtonMetrics = {
  height: 44,
  radius: 22,
  padding: 12,
  text: "headline",
  weight: weights.medium,
};

/** Every size on each system. `BUTTON_SIZES` (Button.tsx) is the running one's. */
export const BUTTON_SIZES_OF: Readonly<Record<OS, Readonly<Record<ButtonSize, ButtonMetrics>>>> = {
  ios: {
    md: { height: 50, radius: controlRadius(50), padding: 22, text: "headline", weight: weights.semibold },
    // A request's footer in the conversation: the in-card small button, so the card stays a message.
    card: SMALL,
    sm: SMALL,
    // A word in a screen's top bar (Salvar, Concluir).
    bar: SMALL,
    ask: ASK,
  },
  android: {
    md: {
      height: 56,
      radius: controlRadius(56),
      padding: 24,
      text: "headline",
      weight: weights.medium,
    },
    card: ANDROID_SMALL,
    sm: ANDROID_SMALL,
    // Material's bar button is its small one (filled buttons are allowed in its top app bars).
    bar: ANDROID_SMALL,
    ask: ANDROID_ASK,
  },
};

/** The longest words, in letters, that fit in half of a request's card on the narrowest phone we draw for. */
export const HALF_WORDS = 13;
/** Letters as wide as two of the others (Chinese, Japanese, Korean). */
const WIDE = /[\u1100-\u11ff\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uff60]/g;

/**
 * Whether a decision's keys stand as two even halves (`DecisionRow`): their words are short enough for half the card
 * ("Recusar", "Aprovar tudo"). With longer ones ("Segure para aprovar") each key is as wide as its words and the two
 * share what is left, so they still stand side by side. Words nobody told (a part that draws its own button) are long.
 */
export function evenHalves(words: readonly (string | undefined)[]): boolean {
  return words.every((w) => w !== undefined && w.length + (w.match(WIDE)?.length ?? 0) <= HALF_WORDS);
}
