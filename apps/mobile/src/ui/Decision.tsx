import {
  Children,
  isValidElement,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { type LayoutChangeEvent, Text as RNText, StyleSheet, View, type ViewStyle } from "react-native";
import Animated, {
  type CSSTransitionProperties,
  cubicBezier,
  Easing,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { BUTTON_SIZES, buttonLabel, primaryLook } from "./Button";
import { evenHalves } from "./button-sizes";
import { DecisionEdges, DecisionKeys, DecisionMade, type DecisionOutcome } from "./decision-context";
import { HoldButton, heldFill } from "./HoldButton";
import { Icon } from "./Icon";
import { SPACE } from "./rhythm";
import { SparkCheck } from "./SparkCheck";
import { useReducedMotion, useTheme } from "./theme";
import { CHROME_MAX_SCALE } from "./type-scale";

/**
 * A request's decision in the conversation (ADR 0273, addendum of 2026-12-22), the same on every request card: its main
 * action the kit's own ink, the card's one strong button, at the end (on the right, as an alert ends), and its other
 * choice a key of the card beside it, both 8 from the card's edges, whose corner is theirs and those 8. Always side by
 * side: even halves while their words fit in half, else each as wide as its words. Only when the two don't fit one row
 * (a very narrow phone, the largest text) does each take a line of its own, the main one on top, as a phone's alert
 * stacks its buttons: never a label cut or broken.
 */

/** How far a decision stands from its card's edges. */
export const DECISION_CLEAR = SPACE[2];

/** How long the key says how it went before the card's own line takes its place, or the next request comes. */
export const DECISION_STAYS = 820;

/**
 * An outcome as its key says it: `outcome` for `DECISION_STAYS` from when it comes on a card that was waiting on
 * screen, then null; `toTheEnd` where the card itself goes away then (over the field), so it never turns into
 * something else on its way out. Null also for a card that was decided when it was drawn (scrolled back into view), and
 * with reduced motion, where the card's own line says it at once. Taken back (the server refused it), it can be said
 * again.
 */
export function useDecisionMade(outcome: DecisionOutcome | null, toTheEnd = false): DecisionOutcome | null {
  const reduced = useReducedMotion();
  const decided = outcome !== null;
  const [said, setSaid] = useState(decided);
  useEffect(() => {
    if (!decided) {
      setSaid(false);
      return;
    }
    if (toTheEnd) return;
    const timer = setTimeout(() => setSaid(true), DECISION_STAYS);
    return () => clearTimeout(timer);
  }, [decided, toTheEnd]);
  return decided && !said && !reduced ? outcome : null;
}

/** A key's words, as its button says them (`label`); undefined for a part that draws a button of its own. */
const wordsOf = (key: ReactNode) =>
  isValidElement<{ label?: unknown }>(key) && typeof key.props.label === "string" ? key.props.label : undefined;

/** Where a key stands in its row. */
interface KeyFrame {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * The decision's row: `main` at the end, `other` before it; one alone takes the whole row (a question's Skip once its
 * answers are the choices over it). `other` may be a list (a step's Skip, Back and Decline, versions that weigh the
 * same): each a half of its own, two to a line. Last in its card: it reaches to 8 from the card's sides and bottom
 * (`DecisionEdges`).
 *
 * Decided here (`DecisionMade`), the key that did it grows across the row and says how it went, the others leaving
 * under it (`MadeKey`). The row keeps its size, so the card and the conversation under it never move.
 */
export function DecisionRow({ main, other }: { main?: ReactNode; other?: ReactNode }) {
  const edges = useContext(DecisionEdges);
  const made = useContext(DecisionMade);
  const others = Children.toArray(other).filter(isValidElement);
  const words = [...(main ? [main] : []), ...others].map(wordsOf);
  const cell = words.length > 2 || evenHalves(words) ? styles.half : styles.words;
  const frames = useRef(new Map<string, KeyFrame>());
  const width = useRef(0);
  const at = (key: string) => (e: LayoutChangeEvent) => {
    const { x, y, width: w, height } = e.nativeEvent.layout;
    frames.current.set(key, { x, y, width: w, height });
  };
  // The key that decided it: the main one, or the one beside it. A row with only one of them says it with that one.
  const first = others[0] ? String(others[0].key) : MAIN;
  const by = made ? (made.done && main ? MAIN : first) : null;
  const key = by === MAIN ? main : others[0];
  const from = by ? frames.current.get(by) : undefined;
  const leaving = by && from ? GONE : HERE;
  return (
    <View
      onLayout={(e) => {
        width.current = e.nativeEvent.layout.width;
      }}
      pointerEvents={by ? "none" : "auto"}
      style={[
        styles.row,
        edges ? { marginHorizontal: DECISION_CLEAR - edges.x, marginBottom: DECISION_CLEAR - edges.y } : null,
      ]}
    >
      {main ? (
        <Animated.View key={MAIN} onLayout={at(MAIN)} style={[cell, leaving]}>
          {main}
        </Animated.View>
      ) : null}
      {others.map((button) => (
        // Each keeps the key `toArray` gives it.
        <Animated.View key={button.key} onLayout={at(String(button.key))} style={[cell, leaving]}>
          {button}
        </Animated.View>
      ))}
      {made && from ? (
        <MadeKey
          made={made}
          from={from}
          width={width.current}
          said={wordsOf(key) ?? ""}
          held={isValidElement(key) && key.type === HoldButton}
        />
      ) : null}
    </View>
  );
}

/** The main key's name among the row's (`toArray` never gives this one). */
const MAIN = "main";

/** The key that decided it, growing from where it stood (`from`) across the row, its words turning into how it went. */
function MadeKey({
  made,
  from,
  width,
  said,
  held,
}: {
  made: DecisionOutcome;
  from: KeyFrame;
  width: number;
  /** What the key said until now. */
  said: string;
  /** A finger held it until it was full. */
  held: boolean;
}) {
  const theme = useTheme();
  const keys = useContext(DecisionKeys);
  const size = BUTTON_SIZES.ask;
  const label = buttonLabel(size);
  const ink = made.done ? primaryLook(theme).text : theme.colors.ink;
  const fill = made.done ? theme.colors.ink : (keys?.fill ?? theme.colors.tonal);
  const grow = useSharedValue(0);
  const turn = useSharedValue(0);
  useLayoutEffect(() => {
    grow.set(withTiming(1, GROW));
    turn.set(withTiming(1, TURN));
  }, [grow, turn]);
  const frame = useAnimatedStyle(() => ({
    left: from.x * (1 - grow.get()),
    width: from.width + (width - from.width) * grow.get(),
  }));
  // A key held full goes on from its fill: the plain key at once over it was a jump in color.
  const filled = useAnimatedStyle(() => ({ opacity: 1 - grow.get() }));
  const before = useAnimatedStyle(() => ({ opacity: interpolate(turn.get(), [0, 0.25], [1, 0], "clamp") }));
  const after = useAnimatedStyle(() => {
    const p = interpolate(turn.get(), [0.25, 1], [0, 1], "clamp");
    return { opacity: p, transform: [{ scale: 0.86 + 0.14 * p }] };
  });
  return (
    <Animated.View
      pointerEvents="none"
      style={[
        styles.made,
        { top: from.y, height: from.height, borderRadius: size.radius, backgroundColor: fill },
        !made.done && keys?.lift ? { boxShadow: keys.lift } : null,
        frame,
      ]}
    >
      {held ? (
        <Animated.View
          style={[
            StyleSheet.absoluteFill,
            { borderRadius: size.radius, backgroundColor: heldFill(fill, theme.colors.bg) },
            filled,
          ]}
        />
      ) : null}
      <Animated.View style={[styles.saying, before]}>
        <RNText numberOfLines={1} maxFontSizeMultiplier={CHROME_MAX_SCALE} style={[label, { color: ink }]}>
          {said}
        </RNText>
      </Animated.View>
      <Animated.View style={[styles.saying, after]}>
        {made.done ? (
          <SparkCheck size={MARK} color={ink} tone={made.tone} />
        ) : (
          <Icon name="x" size={MARK} color={ink} weight="semibold" />
        )}
        <RNText
          accessibilityLiveRegion="polite"
          numberOfLines={1}
          maxFontSizeMultiplier={CHROME_MAX_SCALE}
          style={[label, { color: ink }]}
        >
          {made.words}
        </RNText>
      </Animated.View>
    </Animated.View>
  );
}

/** The check or the × before how it went, a step over its letters. */
const MARK = 18;
/** The key reaching across the row, and its words turning into the outcome, over a little before it stops. */
const GROW = { duration: 360, easing: Easing.bezier(0.32, 0.72, 0, 1) };
const TURN = { duration: 340, easing: Easing.linear };
/** What it leaves behind goes in place, quicker than the key grows over it. */
type Leaving = Pick<ViewStyle, "opacity" | "transform"> & CSSTransitionProperties<ViewStyle>;
const HERE: Leaving = { opacity: 1, transform: [{ scale: 1 }] };
const GONE: Leaving = {
  opacity: 0,
  transform: [{ scale: 0.94 }],
  transitionProperty: ["opacity", "transform"],
  transitionDuration: 200,
  transitionTimingFunction: cubicBezier(0.23, 1, 0.32, 1),
};

const styles = StyleSheet.create({
  // Row-reversed: the main one first in the code, at the end on screen, and on top once they wrap.
  row: { flexDirection: "row-reverse", flexWrap: "wrap", gap: SPACE[2] },
  // Half the row (the gap takes the rest of what 48% leaves), or as wide as its words where a larger text needs it: a
  // line of its own then.
  half: { flexGrow: 1, flexShrink: 0, flexBasis: "auto", minWidth: "48%" },
  // As wide as its words, what is left of the row shared between them.
  words: { flexGrow: 1, flexShrink: 0, flexBasis: "auto" },
  made: { position: "absolute" },
  saying: {
    ...StyleSheet.absoluteFill,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: SPACE[2],
  },
});
