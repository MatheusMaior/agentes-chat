import { Children, createContext, isValidElement, type ReactNode, useContext } from "react";
import { StyleSheet, View } from "react-native";
import { SPACE } from "./rhythm";

/**
 * A request's decision in the conversation (ADR 0273, addendum of 2026-12-14, the second round), the same on every
 * request card: its main action the kit's own ink, the card's one strong button, at the end (on the right, as an
 * alert ends), and its other choice a key of the card beside it, as halves of the card's width, 8 from its edges, their
 * corner the card's less those 8. When either's words don't fit in half, each takes a line of its own, the main one on
 * top, as a phone's alert stacks its buttons: never a label cut or broken beside one that isn't.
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

/** How far a decision stands from its card's edges. */
export const DECISION_CLEAR = SPACE[2];

/**
 * The decision's row: `main` at the end, `other` before it, halves that wrap, the main one on top; one alone takes the
 * whole row (a question's Skip once its answers are the choices over it). `other` may be a list (a step's Skip, Back
 * and Decline, versions that weigh the same): each a half of its own, two to a line. Last in its card: it reaches to 8
 * from the card's sides and bottom (`DecisionEdges`).
 */
export function DecisionRow({ main, other }: { main?: ReactNode; other?: ReactNode }) {
  const edges = useContext(DecisionEdges);
  return (
    <View
      style={[
        styles.halves,
        edges ? { marginHorizontal: DECISION_CLEAR - edges.x, marginBottom: DECISION_CLEAR - edges.y } : null,
      ]}
    >
      {main ? <View style={styles.half}>{main}</View> : null}
      {Children.toArray(other).map((button) =>
        // Each keeps the key `toArray` gives it.
        isValidElement(button) ? (
          <View key={button.key} style={styles.half}>
            {button}
          </View>
        ) : null,
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  // Row-reversed: the main one first in the code, at the end on screen, and on top once they wrap.
  halves: { flexDirection: "row-reverse", flexWrap: "wrap", gap: SPACE[2] },
  // Each as wide as its words or half the row, whichever is more: two short ones share the row in halves (the gap
  // takes the rest of what 48% leaves), a long one pushes the other to a line of its own, where both fill the width.
  half: { flexGrow: 1, flexShrink: 0, flexBasis: "auto", minWidth: "48%" },
});
