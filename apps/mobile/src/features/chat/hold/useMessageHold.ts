import { textOrMedia } from "@agenteschat/client/lib/media";
import { plainLines } from "@agenteschat/ui/markdown";
import { useContext, useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Dimensions } from "react-native";
import { GestureStateManager, type PanGestureConfig, usePanGesture } from "react-native-gesture-handler";
import {
  cancelAnimation,
  Easing,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN, scheduleOnUI } from "react-native-worklets";
import { useScreenReaderOn } from "@/lib/screen-reader";
import { haptics, holdFree, useReducedMotion } from "@/ui";
import { isGliding, ListGlide } from "@/ui/list-glide";
import { useRowDirectory, useRowMeId } from "../row-data";
import { useLatest } from "../screen/hooks";
import type { MessageActionsContext } from "../sheets";
import { warmHold } from "./HoldMenu";
import {
  atRest,
  HOLD_DEAD,
  HOLD_DELAY,
  HOLD_TALL,
  type HoldBox,
  type HoldList,
  type HoldPress,
  holdLiftOf,
  movedPast,
  PRESS_AFTER,
  pressOf,
  pressShift,
  targetAt,
  unionBox,
} from "./logic";
import { snapshotOf } from "./snapshot";
import {
  dropHold,
  type HeldAlbum,
  type HoldParts,
  holdFinger,
  holdHover,
  holdTargets,
  type NativeView,
  openHold,
  pickHeld,
  pressRest,
  pressTo,
  pressTurn,
} from "./store";

/** Where a view is drawn in the window, or null when it isn't laid out. */
export const windowBox = (view: NativeView | null) =>
  new Promise<HoldBox | null>((resolve) => {
    if (!view) {
      resolve(null);
      return;
    }
    view.measureInWindow((x, y, width, height) => resolve(width > 0 && height > 0 ? { x, y, width, height } : null));
  });

/** The lines of a tall message's start, as its lifted preview shows them. */
const PREVIEW_LINES = 8;

/** In as slowly as the hold lasts, so it lifts as it is all the way in; out at once. */
const PRESS_IN = { duration: HOLD_DELAY - PRESS_AFTER, easing: Easing.bezier(0.4, 0, 0.6, 1) };
const PRESS_OUT = { duration: 160, easing: Easing.out(Easing.cubic) };
/** A row nobody presses: one object for all of them, so another being pressed sends none of them anything. */
const FLAT = [{ translateX: 0 }, { translateY: 0 }, { scale: 1 }];

/** The row gives way, unless the finger left, moved or lifted it while its place was read. */
function pressIn(turn: number, shown: SharedValue<number>, scale: number, x: number, y: number) {
  "worklet";
  if (pressTurn.value !== turn) return;
  pressTo.value = { scale, x, y };
  shown.value = withTiming(2, PRESS_IN);
}

/**
 * A message's row held (ADR 0310): after `HOLD_DELAY` with the finger still, the row is measured and drawn into a
 * picture (its very pixels), and the menu over every screen lifts that picture where the row was, its reactions above
 * and its actions under it. The same finger may slide onto a reaction or an action and lift there to pick it, past a
 * small dead zone (`HOLD_DEAD`): the menu opening under a finger that never moved picks nothing. The row's own copy
 * hides while the lifted one shows. With a screen reader the row's press opens it instead (`open`), with no finger to
 * follow. Its bubble and its files tell it where they are, and its album what it holds, through `parts`.
 *
 * A finger that rests presses the row in first, from `PRESS_AFTER` on: the message answers it before it lifts, and the
 * lifted copy rises from there. The menu's views are read meanwhile, the first time.
 *
 * A finger that moves before the hold fails it at once (the system's own allowance, 10 points), so a scroll and a
 * swipe to answer start as before; the swipe waits for that (`SwipeReply`'s `waitFor`).
 */
export function useMessageHold({
  context,
  mine,
  list,
}: {
  context: MessageActionsContext;
  mine: boolean;
  list: HoldList;
}) {
  const { t } = useTranslation();
  const meId = useRowMeId();
  const dir = useRowDirectory();
  const reader = useScreenReaderOn();
  const reduced = useReducedMotion();
  const rowRef = useRef<NativeView | null>(null);
  const bubble = useRef<NativeView | null>(null);
  const files = useRef<NativeView | null>(null);
  const head = useRef<NativeView | null>(null);
  const album = useRef<HeldAlbum | null>(null);
  const top = useRef(0);
  const bare = useRef(false);
  const parts = useMemo<HoldParts>(
    () => ({ bubble, files, head, album, top, bare, pills: { current: new Map() } }),
    [],
  );
  // Its menu goes with the row: a conversation closing under it leaves nothing open.
  useEffect(() => () => dropHold(parts), [parts]);
  /** The row's own copy: 1 at rest, 0 while the lifted one shows, up to 2 as a finger presses it in. */
  const shown = useSharedValue(1);
  const lifting = useRef(false);
  /** How it is pressed now: its width at rest, and the pressed point from its corner. */
  const pressing = useRef<{ press: HoldPress; width: number; at: { x: number; y: number } } | null>(null);

  const measure = async () => {
    const [frame, bubbleBox, filesBox, headBox] = await Promise.all([
      windowBox(rowRef.current),
      windowBox(bubble.current),
      windowBox(files.current),
      windowBox(head.current),
    ]);
    return frame ? { frame, content: unionBox(bubbleBox, filesBox), head: headBox } : null;
  };

  const press = useLatest(async (turn: number, x: number, y: number) => {
    if (lifting.current) return;
    const at = await measure();
    if (!at || lifting.current) return;
    const { frame } = at;
    const to = pressOf((!bare.current && at.content) || frame, { x: frame.x + x, y: frame.y + y });
    const by = pressShift(frame, to);
    pressing.current = { press: to, width: frame.width, at: { x: to.x - frame.x, y: to.y - frame.y } };
    scheduleOnUI(pressIn, turn, shown, to.scale, by.x, by.y);
    warmHold();
  });

  const lift = useLatest(async () => {
    if (lifting.current) return;
    lifting.current = true;
    const pressed = pressing.current;
    pressing.current = null;
    let opened = false;
    try {
      haptics.medium();
      const now = await measure();
      if (!now) return;
      const rest = (box: HoldBox) => (pressed ? atRest(box, now.frame, pressed.width, pressed.at) : box);
      const frame = rest(now.frame);
      const m = context.message;
      const tall = frame.height > Dimensions.get("window").height * HOLD_TALL;
      const image = tall ? null : await snapshotOf(rowRef).catch(() => null);
      const edge = await list.edge();
      const words = plainLines(textOrMedia(t, m.body, m.meta))
        .slice(0, PREVIEW_LINES)
        .join("\n");
      opened = openHold({
        owner: parts,
        context,
        frame,
        image,
        press: pressed && {
          scale: pressed.press.scale,
          x: frame.x + pressed.at.x,
          y: frame.y + pressed.at.y,
        },
        preview: image ? null : { name: dir.nameOf(m.author) || t("mobile.chat.someone"), words },
        lift: holdLiftOf({
          row: frame,
          content: now.content && rest(now.content),
          head: now.head && rest(now.head),
          bare: bare.current,
          mine,
          emptyTop: top.current,
        }),
        edge,
        mine,
        album: album.current,
        meId,
        dir,
        row: shown,
        measure: () => windowBox(rowRef.current),
        toEnd: list.toEnd,
        hasPill: (reaction) => parts.pills.current.has(reaction),
        pillOf: (reaction) => windowBox(parts.pills.current.get(reaction) ?? null),
      });
    } finally {
      lifting.current = false;
      if (!opened) shown.value = withTiming(1, PRESS_OUT);
    }
  });

  // One config for the row's life, as the swipe's: a new one on each render sent its settings to the native side again.
  const on = !reader;
  const presses = !reduced;
  const glide = useContext(ListGlide);
  const config = useMemo(
    (): PanGestureConfig => ({
      // A finger on a control's own hold inside the row (hold to approve) turns it off until it lifts. That takes the
      // phone a moment, and nothing of the message answers the finger meanwhile (`holdFree`, below).
      enabled: on ? holdFree : false,
      activateAfterLongPress: HOLD_DELAY,
      maxPointers: 1,
      onBegin: (e) => {
        "worklet";
        // It only stops the list: resting there, it opens nothing, and moving on it scrolls or answers.
        if (isGliding(glide)) return GestureStateManager.fail(e.handlerTag);
        if (!presses) return;
        const turn = Date.now();
        const { x, y } = e;
        pressTurn.value = turn;
        pressRest.value = 0;
        pressRest.value = withDelay(
          PRESS_AFTER,
          withTiming(1, { duration: 0 }, (rested) => {
            if (rested && holdFree.value && pressTurn.value === turn) scheduleOnRN(press, turn, x, y);
          }),
        );
      },
      onActivate: (e) => {
        "worklet";
        if (!holdFree.value) return;
        pressTurn.value = 0;
        holdFinger.value = {
          x: e.absoluteX,
          y: e.absoluteY,
          startX: e.absoluteX,
          startY: e.absoluteY,
          down: true,
          moved: false,
        };
        holdHover.value = null;
        scheduleOnRN(lift);
      },
      onUpdate: (e) => {
        "worklet";
        const f = holdFinger.value;
        if (!f.down) return;
        const at = { x: e.absoluteX, y: e.absoluteY };
        const moved = f.moved || movedPast({ x: f.startX, y: f.startY }, at, HOLD_DEAD);
        holdFinger.value = { ...f, x: at.x, y: at.y, moved };
        if (moved) holdHover.value = targetAt(holdTargets.value, at.x, at.y);
      },
      onDeactivate: (e) => {
        "worklet";
        const f = holdFinger.value;
        holdFinger.value = { ...f, down: false };
        const key = holdHover.value;
        // Taken by the system (a call coming in), it chose nothing: the menu waits as it was.
        if (e.canceled) holdHover.value = null;
        else if (f.moved && key) scheduleOnRN(pickHeld, key);
      },
      // It moved, or left before the hold: the row comes back. One that lifted waits pressed in for its lifted copy.
      onFinalize: (e) => {
        "worklet";
        if (!e.canceled) return;
        pressTurn.value = 0;
        cancelAnimation(pressRest);
        // From its first frame on, when it still reads 1.
        if (shown.value >= 1) shown.value = withTiming(1, PRESS_OUT);
      },
    }),
    [on, presses, glide, lift, press, shown],
  );
  const gesture = usePanGesture(config);
  const style = useAnimatedStyle(() => {
    const at = shown.value;
    if (at <= 1) return { opacity: at, transform: FLAT };
    const to = pressTo.value;
    const p = at - 1;
    return {
      opacity: 1,
      transform: [{ translateX: to.x * p }, { translateY: to.y * p }, { scale: 1 - (1 - to.scale) * p }],
    };
  });
  return { rowRef, parts, gesture, style, open: reader ? lift : undefined };
}
