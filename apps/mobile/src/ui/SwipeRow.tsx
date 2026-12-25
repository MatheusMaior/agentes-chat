import { NavigationContext } from "expo-router/react-navigation";
import { type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Dimensions, Platform, StyleSheet, View } from "react-native";
import { GestureDetector, type PanGestureConfig, usePanGesture } from "react-native-gesture-handler";
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { haptics } from "./haptics";
import { heldTouch } from "./held-touch";
import type { IconName } from "./Icon";
import { Pressable } from "./Pressable";
import { SwipeBehind } from "./SwipeBehind";
import { SwipeKeys } from "./SwipeKeys";
import {
  ACT_AT,
  fullSwipe,
  heldAt,
  holdFrom,
  keysWidth,
  SWIPE_OFF,
  staysOpen,
  swipeActs,
  swipeArmed,
  swipeInsets,
  swipeOffsets,
  swipeSlop,
} from "./swipe";
import { closeWaitingRows, noteWaitingRow } from "./swipe-open";

/** What a swipe does. */
export interface SwipeAction {
  /** Said whole, to a screen reader. */
  label: string;
  /** What the iPhone's key shows under its plate where the label is too long for it (past `WORD_MAX` letters). */
  word?: string;
  icon: IconName;
  /** The filled symbol: what is on, and a press turns off. */
  filled?: boolean;
  /** It destroys something: red. */
  danger?: boolean;
  onAction: () => void;
}

/** One action, or several from the row to the edge: the outermost is the one a full swipe does, and Android's only one. */
type Side = SwipeAction | readonly SwipeAction[] | undefined;
const actionsOf = (side: Side): readonly SwipeAction[] => (side ? ("label" in side ? [side] : side) : []);

const ANDROID = Platform.OS === "android";
/** Open on its keys, the row lands with a trace of give; back in its place with none, so it never passes it. */
const OPENS = { duration: 340, dampingRatio: 0.92 } as const;
const CLOSES = { duration: 300, dampingRatio: 1, overshootClamping: true } as const;
/** The line past which letting go acts: a tap as the finger crosses it, a tick when it changes its mind. */
const through = ANDROID ? haptics.selection : haptics.light;
const back = haptics.selection;
const PAN: PanGestureConfig = {
  hitSlop: swipeInsets(ANDROID),
  failOffsetY: [-SWIPE_OFF, SWIPE_OFF],
  enableTrackpadTwoFingerGesture: !ANDROID,
};

/**
 * A list row that swipes to what it offers, as each system's lists do. The row follows the finger point for point from
 * where it took it, on the UI thread, and the finger never passes back over the row's own place.
 *
 * On the iPhone it uncovers its keys (`SwipeKeys`): let go past half their way, or with a flick, and it waits open on
 * them; a tap on a key does it, any other touch closes the row (`swipe-open`). Pulled on across the screen the
 * outermost key takes the whole way, felt as it does, and letting go does it; with `full` off no key does (the row has
 * nothing a blind swipe should do) and the row only gives a little past them. On Android it is Material 3's swipe to
 * act (`SwipeBehind`): the outermost action alone, done as the finger lets go past the line; the others stay in the
 * row's other ways to them.
 *
 * At rest it is the row and a gesture: what stands behind is made when a finger moves it. `left` is what a swipe to the
 * right uncovers, `right` one to the left. The row's content must be opaque, since it covers the keys.
 */
export function SwipeRow({
  left,
  right,
  full = true,
  children,
}: {
  left?: Side;
  right?: Side;
  /** The iPhone's full swipe: the outermost key is done by pulling the row on across the screen. */
  full?: boolean;
  children: ReactNode;
}) {
  const lefts = actionsOf(left);
  const rights = actionsOf(right);
  /** What stands behind the row: a finger moved it to this side, or it waits open there. */
  const [behind, setBehind] = useState<0 | 1 | -1>(0);
  const [open, setOpen] = useState(false);
  const x = useSharedValue(0);
  /** Where the finger came down, and where the row stands less what the gesture counts. */
  const down = useSharedValue(0);
  const from = useSharedValue(0);
  const toward = useSharedValue<1 | -1>(1);
  const armed = useSharedValue(false);
  /** The touch is a hold's: the row stays where it is. */
  const held = useSharedValue(false);
  // As wide as the window until the keys are laid out: a finger that crosses it before then still did the whole swipe.
  const row = useSharedValue(Dimensions.get("window").width);

  const outer = useRef({ left: lefts[lefts.length - 1], right: rights[rights.length - 1] });
  outer.current = { left: lefts[lefts.length - 1], right: rights[rights.length - 1] };
  /** What letting go may do: the action the finger found as it took the row, whatever the row offers by then. */
  const lead = useRef<SwipeAction | undefined>(undefined);

  const close = useCallback(() => {
    noteWaitingRow(close, false);
    setOpen(false);
    x.set(
      withSpring(0, CLOSES, (rested) => {
        "worklet";
        if (rested) scheduleOnRN(setBehind, 0);
      }),
    );
  }, [x]);
  useEffect(() => () => noteWaitingRow(close, false), [close]);
  // Its screen goes behind another while it waits: it closes there, or the first tap over here would be taken for it.
  const navigation = useContext(NavigationContext);
  useEffect(() => {
    if (!open || !navigation) return;
    return navigation.addListener("blur", close);
  }, [open, navigation, close]);

  const starts = useCallback(
    (side: 1 | -1) => {
      closeWaitingRows(close);
      lead.current = side === 1 ? outer.current.left : outer.current.right;
      setBehind(side);
    },
    [close],
  );
  /** Let go: the row's outermost action done (`felt`: the finger crossed its line before), or the row left open. */
  const lands = useCallback(
    (acts: boolean, felt: boolean, stays: boolean) => {
      noteWaitingRow(close, stays);
      setOpen(stays);
      if (!acts) return;
      if (!felt) through();
      lead.current?.onAction();
    },
    [close],
  );

  const leftWidth = keysWidth(lefts.length);
  const rightWidth = keysWidth(rights.length);
  // One config for as long as what it can do is the same: a new one sends every setting and callback over again.
  const pan = useMemo((): PanGestureConfig => {
    const slop = swipeSlop(ANDROID, open);
    return {
      ...PAN,
      activeOffsetX: swipeOffsets(ANDROID, leftWidth > 0, rightWidth > 0, open),
      onBegin: (e) => {
        "worklet";
        heldTouch.set(false);
        down.set(e.absoluteX);
      },
      onActivate: (e) => {
        "worklet";
        held.set(heldTouch.get());
        if (held.get()) return;
        const at = x.get();
        // An iPad's trackpad scrolls the row under a pointer that stays where it is: only the gesture's own count moves.
        const went = e.absoluteX - down.get() || e.translationX;
        const side = (at === 0 ? went : at) > 0 ? 1 : -1;
        toward.set(side);
        // From where the row is: neither the drag's own first points nor a row caught on its way back make it jump.
        from.set(holdFrom(at, went, e.translationX, slop));
        armed.set(false);
        scheduleOnRN(starts, side);
      },
      onUpdate: (e) => {
        "worklet";
        if (held.get()) return;
        const side = toward.get();
        const moved = Math.max(0, (from.get() + e.translationX) * side);
        const width = side === 1 ? leftWidth : rightWidth;
        x.set((ANDROID || full ? moved : heldAt(moved, width)) * side);
        const was = armed.get();
        const now = ANDROID ? swipeArmed(moved, ACT_AT, was) : full && fullSwipe(moved, width, row.get(), was);
        if (now === was) return;
        armed.set(now);
        scheduleOnRN(now ? through : back);
      },
      onDeactivate: (e) => {
        "worklet";
        if (held.get()) return;
        const side = toward.get();
        // Where the finger lifted: the last points of a quick one may have come with no update of their own.
        const moved = Math.max(0, (from.get() + e.translationX) * side);
        const speed = e.velocityX * side;
        const width = side === 1 ? leftWidth : rightWidth;
        const felt = armed.get();
        const past = ANDROID ? swipeActs(moved, speed, felt) : full && fullSwipe(moved, width, row.get(), felt);
        const acts = !e.canceled && past;
        const stays = !ANDROID && !e.canceled && !acts && staysOpen(moved, speed, width, open);
        x.set(
          withSpring(stays ? width * side : 0, { ...(stays ? OPENS : CLOSES), velocity: e.velocityX }, (rested) => {
            "worklet";
            if (rested && !stays) scheduleOnRN(setBehind, 0);
          }),
        );
        scheduleOnRN(lands, acts, felt, stays);
      },
    };
  }, [leftWidth, rightWidth, full, open, x, down, from, toward, armed, held, row, starts, lands]);
  const gesture = usePanGesture(pan);
  const at = useAnimatedStyle(() => ({ transform: [{ translateX: x.get() }] }));
  const actions = behind === 1 ? lefts : rights;
  const outermost = actions[actions.length - 1];
  return (
    <View>
      {behind === 0 || !outermost ? null : ANDROID ? (
        <SwipeBehind action={outermost} toward={behind} x={x} armed={armed} />
      ) : (
        <SwipeKeys
          key={behind}
          actions={actions}
          full={full}
          toward={behind}
          x={x}
          armed={armed}
          row={row}
          open={open}
          onKey={(action) => {
            haptics.light();
            close();
            action.onAction();
          }}
        />
      )}
      <GestureDetector gesture={gesture}>
        <Animated.View collapsable={false} style={at}>
          {children}
          {/* Open, the row itself is only the way to close it, as in the system's lists. */}
          {open ? <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={close} /> : null}
        </Animated.View>
      </GestureDetector>
    </View>
  );
}
