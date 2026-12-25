import { mixHex } from "@agenteschat/ui/agent/engine";
import { LinearGradient } from "expo-linear-gradient";
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Platform, Pressable, Text as RNText, StyleSheet, View } from "react-native";
import {
  GestureDetector,
  GestureStateManager,
  type LongPressGestureConfig,
  useLongPressGesture,
} from "react-native-gesture-handler";
import Animated, {
  Easing,
  makeMutable,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN, scheduleOnUI } from "react-native-worklets";
import { BUTTON_SIZES, type ButtonSize, buttonLabel, primaryLook, slopOf } from "./Button";
import { haptics } from "./haptics";
import { holdTaps, holdTick } from "./hold-clock";
import { isGliding, ListGlide } from "./list-glide";
import { PRESS_IN, PRESS_OUT } from "./PressScale";
import { disabledButton } from "./palette";
import { motion, useTheme } from "./theme";
import { CHROME_MAX_SCALE } from "./type-scale";

/** Android keeps the button's size under the finger (Material's controls don't shrink): its fill is the press. */
const ANDROID = Platform.OS === "android";

/** Let go early, the fill snaps back fast; once confirmed it drains a little slower, the decision made. */
const LET_GO = { duration: motion.base, easing: motion.easeOut };
const DRAIN = { duration: motion.panel, easing: motion.easeOut };
/**
 * Confirmed, it stays full until what it asked for shows and takes its place, or for this long when nothing does (ms):
 * emptied at once, on a phone slow to draw the card's answer the hold looked as if it had failed.
 */
const STAYS = 1200;

export interface HoldButtonProps {
  /** "Segure para aprovar". One label: a shorter one while held would shrink the button under the finger. */
  label: string;
  onConfirm: () => void;
  /** How long to hold (default 700 ms). */
  durationMs?: number;
  /** Not yet: dimmed, and holding does nothing (as `Button`'s). */
  disabled?: boolean;
  /** The button's height and type (default `md`); a request card's footer uses `card`. */
  size?: ButtonSize;
}

/** The hold's own curve: the fill starts slow and speeds up, so the end of the hold is felt coming. */
const HOLD_EASE = Easing.bezierFn(0.4, 0, 1, 1);
/** Let go too soon it shakes its head once, so a tap reads as "hold": 3 points to each side, dying out (220 ms). */
const NUDGE = [-3, 3, -2, 0].map((x, i) => ({ x, duration: i === 0 ? 40 : 60 }));
/**
 * The press's mark for iOS: a message's system menu (`SystemMenu`) starts before a hold fills, so a hold inside the
 * message (an approval's) was cancelled and the menu opened instead. A press that starts on a view with this `testID`
 * (its accessibilityIdentifier) opens no menu (`patches/expo-router@58.0.23.patch`).
 */
export const OWN_HOLD = "own-hold";

/**
 * False while a finger holds a `HoldButton`. A message row's own hold (`useMessageHold`, a gesture that starts at
 * 380 ms) is on only while this is true: otherwise it took the finger from an approval's 700 ms hold inside the message
 * and opened the message's menu instead, on iOS and Android alike. Turned off with the finger down, an iPhone's went on
 * to its time all the same (`patches/react-native-gesture-handler@3.3.0.patch`).
 */
export const holdFree = makeMutable(true);

/** The fill of a hold over the button's own: 30% toward the page, so the words keep their contrast over it. */
export const heldFill = (fill: string, page: string) => mixHex(fill, page, 0.3);

/**
 * A finger that rested this long on the button (ms) is holding it, and from then on it is the button's alone. What
 * stands around it (a message's swipes, the list, the screen's way back) took a thumb that rolled 12 points, and the
 * approval was lost. One that leaves before that swipes and scrolls as from anywhere else.
 */
const TAKES = 300;
/** A thumb rolls while it holds: this far from where it landed (points) it still holds. */
const ROLLS = 24;

/** Past the drawing of a message that came as a finger left (ms). */
const TOLD_AGAIN = 450;
let again: ReturnType<typeof setTimeout> | undefined;
/**
 * The rows have their own hold again, told as the finger left (`letGo`). One being drawn right then read the value
 * before and began to listen after, deaf to its own hold from then on: this it hears.
 */
function tellAgain() {
  clearTimeout(again);
  again = setTimeout(
    () =>
      holdFree.modify((free) => {
        "worklet";
        return free;
      }),
    TOLD_AGAIN,
  );
}

/**
 * Where a hold is: none, or let go too soon (`rest`), filling under the finger, `full` with JavaScript still to hear of
 * it, and `heard`, what it confirms asked.
 */
type Stage = "rest" | "filling" | "full" | "heard";

/** A hold, as the UI thread keeps it. */
interface Hold {
  /** A finger is on the button. */
  down: SharedValue<boolean>;
  /** Which hold it is: with another begun, or this one let go, its frames stop. */
  turn: SharedValue<number>;
  stage: SharedValue<Stage>;
  /** Which drawing of the button is on the screen (`useAsks`). */
  drawn: SharedValue<number>;
  /** How much of it is filled, 0 to 1. */
  fill: SharedValue<number>;
  /** 1 pressed in, 0 at rest. */
  press: SharedValue<number>;
}

/**
 * The finger is on the button: the fill goes by it from this very frame, whatever JavaScript is busy with, and the rows
 * leave the finger alone (`holdFree`). Run from the press, which JavaScript hears of when it can, a phone busy drawing
 * the conversation filled late or not at all, and opened the message's menu over the hold.
 */
function begin(h: Hold, long: number, reduced: boolean, filled: (drawn: number) => void) {
  "worklet";
  h.down.value = true;
  holdFree.value = false;
  // The last one is still to be heard: asked twice, it would be done twice.
  if (h.stage.value === "full") return;
  const turn = h.turn.value + 1;
  const drawn = h.drawn.value;
  h.turn.value = turn;
  h.stage.value = "filling";
  if (!ANDROID) h.press.value = reduced ? 1 : withTiming(1, PRESS_IN);
  scheduleOnRN(haptics.light);
  let at = 0;
  let taps = 0;
  let last = 0;
  const frame = (now: number) => {
    if (h.turn.value !== turn) return;
    const next = holdTick(at, last > 0 ? now - last : 0, long);
    last = now;
    at = next.at;
    if (next.done) {
      h.stage.value = "full";
      filled(drawn);
      return;
    }
    h.fill.value = reduced ? at / long : HOLD_EASE(at / long);
    const due = reduced ? 0 : holdTaps(at, long);
    if (due > taps) scheduleOnRN(haptics.light);
    taps = due;
    globalThis.requestAnimationFrame(frame);
  };
  globalThis.requestAnimationFrame(frame);
}

/** JavaScript heard of a hold that filled. It stays full, the sign that the finger was enough. */
function heard(h: Hold, reduced: boolean) {
  "worklet";
  if (h.stage.value !== "full") return;
  h.stage.value = "heard";
  h.fill.value = withDelay(STAYS, withTiming(0, DRAIN));
  if (!ANDROID) h.press.value = reduced ? 0 : withTiming(0, PRESS_OUT);
}

/** The finger left, or something else took it (the list's scroll): a hold still filling asks nothing. */
function letGo(h: Hold, reduced: boolean) {
  "worklet";
  if (!h.down.value) return;
  h.down.value = false;
  holdFree.value = true;
  scheduleOnRN(tellAgain);
  if (h.stage.value !== "filling") return;
  h.turn.value += 1;
  h.stage.value = "rest";
  h.fill.value = withTiming(0, LET_GO);
  if (!ANDROID) h.press.value = reduced ? 0 : withTiming(0, PRESS_OUT);
}

/** Off, with a finger on it or not: its fill goes with its look. */
function turnOff(h: Hold, reduced: boolean) {
  "worklet";
  letGo(h, reduced);
  if (h.stage.value === "heard") h.fill.value = withTiming(0, DRAIN);
}

/** A press that ended on the button and wasn't a hold. */
function shake(h: Hold, nudge: SharedValue<number>) {
  "worklet";
  if (h.stage.value !== "rest") return;
  const [first, ...rest] = NUDGE.map(({ x, duration }) => withTiming(x, { duration }));
  if (first !== undefined) nudge.value = withSequence(first, ...rest);
}

/** Drawings kept, for a finger that landed on one of them: far more than are made while it holds. */
const KEPT = 100;

/**
 * What is confirmed is what the button said as the finger landed: a card of several can take one more request while it
 * is held, and JavaScript hears of the finger later than that. So each drawing has a number, the UI thread knows which
 * one is on the screen (`drawn`), and a hold says which it began on. Disabled or gone since, it asks nothing.
 */
function useAsks(onConfirm: () => void, disabled: boolean) {
  const [asks] = useState(() => ({ last: 0, by: new Map<number, () => void>() }));
  const drawn = useSharedValue(0);
  useLayoutEffect(() => {
    if (disabled) {
      asks.by.clear();
      return;
    }
    asks.last++;
    asks.by.set(asks.last, onConfirm);
    asks.by.delete(asks.last - KEPT);
    drawn.value = asks.last;
  }, [asks, onConfirm, disabled, drawn]);
  useLayoutEffect(() => () => asks.by.clear(), [asks]);
  return { drawn, asks: asks.by };
}

/**
 * Hold to confirm (high-risk approvals): the button rests as `Button`'s primary (the ink, solid, its words padded as
 * `Button`'s) and a lighter shade of the ink sweeps in from the left while held, slowly then faster, with light taps
 * that come closer together and a success one when full. Released early it snaps back fast on an ease-out, the taps
 * stop, nothing asked, and it shakes its head once (never when a scroll took the finger). With reduced motion the fill
 * is linear (it shows time passing) with one tap at the start, and nothing shakes. No icon: the words are the button. On Android it keeps its
 * size (the fill alone answers the finger), the taps are the success one alone (`haptics.light` plays nothing there),
 * and it uses the same disabled colors as a primary button.
 */
export function HoldButton({ label, onConfirm, durationMs = 700, disabled = false, size = "md" }: HoldButtonProps) {
  const theme = useTheme();
  const { t } = useTranslation();
  const look = primaryLook(theme);
  const off = disabledButton(theme.colors, disabled);
  const s = BUTTON_SIZES[size];
  const reduced = theme.reducedMotion;
  const { drawn, asks } = useAsks(onConfirm, disabled);
  const glide = useContext(ListGlide);
  const down = useSharedValue(false);
  const turn = useSharedValue(0);
  const stage = useSharedValue<Stage>("rest");
  const fill = useSharedValue(0);
  const press = useSharedValue(0);
  const nudge = useSharedValue(0);
  const hold = useMemo<Hold>(
    () => ({ down, turn, stage, drawn, fill, press }),
    [down, turn, stage, drawn, fill, press],
  );
  const confirm = useCallback(
    (at: number) => {
      scheduleOnUI(heard, hold, reduced);
      const ask = asks.get(at);
      if (!ask) return;
      haptics.success();
      ask();
    },
    [asks, hold, reduced],
  );
  const config = useMemo(
    (): LongPressGestureConfig => ({
      enabled: !disabled,
      minDuration: TAKES,
      maxDistance: ROLLS,
      shouldCancelWhenOutside: false,
      // Where the press itself takes a finger.
      hitSlop: slopOf(s.height),
      onBegin: (e) => {
        "worklet";
        // It only stops the list: resting there, it isn't a yes to what came under it, and moving on it scrolls.
        if (isGliding(glide)) return GestureStateManager.fail(e.handlerTag);
        begin(hold, durationMs, reduced, (at) => scheduleOnRN(confirm, at));
      },
      onFinalize: (e) => {
        "worklet";
        letGo(hold, reduced);
        // Lifted once the button had taken it. A shorter press is the view's own to tell (`tooSoon`).
        if (!e.canceled && !reduced) shake(hold, nudge);
      },
    }),
    [disabled, s.height, glide, hold, nudge, durationMs, reduced, confirm],
  );
  const finger = useLongPressGesture(config);
  // Off with the finger still down (the request decided elsewhere), or approved and its card gone with it.
  useEffect(() => {
    if (disabled) scheduleOnUI(turnOff, hold, reduced);
  }, [disabled, hold, reduced]);
  useEffect(() => () => scheduleOnUI(letGo, hold, true), [hold]);
  const tooSoon = () => {
    if (!reduced) scheduleOnUI(shake, hold, nudge);
  };

  const fillStyle = useAnimatedStyle(() => ({ transform: [{ scaleX: fill.value }] }));
  const pressStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: nudge.value }, { scale: 1 - 0.03 * press.value }],
  }));
  const { bg } = theme.colors;

  return (
    <GestureDetector gesture={finger}>
      <Animated.View
        style={[
          {
            minHeight: s.height,
            borderRadius: s.radius,
            boxShadow: look.shadow,
            alignSelf: "stretch",
            maxWidth: "100%",
            backgroundColor: off?.fill,
          },
          pressStyle,
        ]}
      >
        <Pressable
          onPress={tooSoon}
          testID={OWN_HOLD}
          disabled={disabled}
          accessibilityRole="button"
          accessibilityLabel={label}
          accessibilityHint={t("mobile.a11y.hold")}
          accessibilityState={{ disabled }}
          hitSlop={slopOf(s.height)}
          style={[styles.face, { borderRadius: s.radius, paddingHorizontal: s.padding }]}
        >
          {off ? null : <LinearGradient colors={look.gradient} style={StyleSheet.absoluteFill} />}
          <Animated.View style={[StyleSheet.absoluteFill, { transformOrigin: "left" }, fillStyle]} pointerEvents="none">
            <LinearGradient
              colors={[heldFill(look.gradient[0], bg), heldFill(look.gradient[1], bg)] as const}
              style={StyleSheet.absoluteFill}
            />
          </Animated.View>
          <View style={[styles.edge, { backgroundColor: look.highlight }]} />
          {/* A long translation wraps inside the padding rather than ending in … on a narrow card. */}
          <RNText
            maxFontSizeMultiplier={CHROME_MAX_SCALE}
            style={[buttonLabel(s), styles.words, { color: off?.text ?? look.text }]}
          >
            {label}
          </RNText>
        </Pressable>
      </Animated.View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  face: {
    flexGrow: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    overflow: "hidden",
  },
  edge: { position: "absolute", left: 0, right: 0, top: 0, height: 1 },
  words: { flexShrink: 1, textAlign: "center", paddingVertical: 4 },
});
