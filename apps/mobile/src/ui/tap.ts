import { createContext, useContext, useRef } from "react";
import { type GestureResponderEvent, type PressableProps, ScrollView } from "react-native";

/** How far a finger goes and still taps (points). Farther, it was moving the list. */
const TAP_SLOP = 16;

/**
 * After how long a press is a hold (ms, from the finger's landing), as React Native counts it: its own time, or what the
 * part asks for on top of the wait for its look.
 */
export const holdAfter = ({
  delayLongPress,
  unstable_pressDelay,
}: Pick<PressableProps, "delayLongPress" | "unstable_pressDelay">) =>
  delayLongPress == null ? 500 : delayLongPress + (unstable_pressDelay ?? 0);

/**
 * On for what stands over a list without being in it (a request over the field): a finger that moves there means to
 * scroll too.
 */
export const OverList = createContext(false);

/**
 * Tells a tap from a finger that moved what it touched. A list ends the press it takes over, but that reaches us a
 * moment after the finger's own events: on a busy phone a short flick lifted first, and the row it began on opened. So
 * the finger says it, by where it landed (`landed`, as the touch starts) against where it lifts (`slid`, on the press):
 * up or down, and sideways too in a strip that goes sideways, over a list, or where `aside` asks. Only where something
 * scrolls, or `always`: elsewhere a thumb that rolls still presses, as the system's buttons take it. A press with no
 * finger (a screen reader's) has no place, and is always a tap.
 *
 * It tells a tap from a hold too (`rested`). React Native counts a long press from when it hears the finger land, and a
 * busy phone hears it land and lift at once: a conversation held for a second opened, in place of its menu.
 */
export function useTap({ always = false, aside = false }: { always?: boolean; aside?: boolean } = {}) {
  // React Native's own word for the scroll view a part stands in: null in none.
  const scroll = useContext(ScrollView.Context);
  const over = useContext(OverList);
  // By finger: with two of them on a row, the one that lifts is told by its own landing.
  const from = useRef<Record<string, { x: number; y: number; time: number }>>({});
  const slid = (e: GestureResponderEvent) => {
    if (!always && !over && !scroll) return false;
    const { identifier, pageX, pageY }: Partial<GestureResponderEvent["nativeEvent"]> = e.nativeEvent;
    const at = from.current[String(identifier)];
    if (!at || pageX === undefined || pageY === undefined) return false;
    const sideways = aside || over || Boolean(scroll?.horizontal);
    return Math.abs(pageY - at.y) > TAP_SLOP || (sideways && Math.abs(pageX - at.x) > TAP_SLOP);
  };
  /** How long the finger that lifts was down (ms), by the time its own events were made. */
  const rested = (e: GestureResponderEvent) => {
    const { identifier, timestamp } = e.nativeEvent;
    const at = from.current[String(identifier)];
    return at ? timestamp - at.time : 0;
  };
  return {
    landed: (e: GestureResponderEvent) => {
      const { identifier, pageX, pageY, timestamp } = e.nativeEvent;
      from.current[String(identifier)] = { x: pageX, y: pageY, time: timestamp };
    },
    slid,
    rested,
    /** What a tap does, or a hold told only as the finger lifts (`after`, ms); a finger that moved does nothing. */
    only:
      (
        run: (e: GestureResponderEvent) => void,
        hold?: ((e: GestureResponderEvent) => void) | null | undefined,
        after = holdAfter({}),
      ) =>
      (e: GestureResponderEvent) => {
        if (slid(e)) return;
        if (hold && rested(e) >= after) hold(e);
        else run(e);
      },
  };
}
