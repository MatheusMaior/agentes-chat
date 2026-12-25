import { createContext } from "react";

/**
 * What a request card tells its decision (`DecisionRow`) and the buttons in it. Apart from the row itself, so the kit's
 * `Button` and `HoldButton` read it without importing what draws them.
 */

/**
 * What the other buttons stand on (the chat's `askKey`): white and lifted on the agent's bubble, the plate's gray on a
 * white card. Every `Button` and `HoldButton` of the decision's size (`ask`) inside it takes it: the main one the ink,
 * the others with words keys, each filling its room. Null elsewhere.
 */
export const DecisionKeys = createContext<{ fill: string; lift: string | null } | null>(null);

/**
 * The request card's room at its sides and under its last line, so its decision (`DecisionRow`) stands 8 from those
 * edges whatever the card's padding. Null away from a card: the row keeps its place.
 */
export const DecisionEdges = createContext<{ x: number; y: number } | null>(null);

/** How a request went, said by the key that decided it as it takes the row (`DecisionRow`). */
export interface DecisionOutcome {
  /** It went through: the main key says so with a check. Refused: the other one, with an ×. */
  done: boolean;
  /** In a word: "Approved", "Refused". */
  words: string;
  /** The agent's color: the check bursts once in its two tones. */
  tone?: string | null | undefined;
}
/** The outcome the decision's row says now; null while it waits. */
export const DecisionMade = createContext<DecisionOutcome | null>(null);
