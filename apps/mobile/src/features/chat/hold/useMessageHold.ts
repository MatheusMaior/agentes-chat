import { textOrMedia } from "@agenteschat/client/lib/media";
import { plainLines } from "@agenteschat/ui/markdown";
import { useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Dimensions, Keyboard } from "react-native";
import { type PanGestureConfig, usePanGesture } from "react-native-gesture-handler";
import { useAnimatedStyle, useSharedValue } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { useScreenReaderOn } from "@/lib/screen-reader";
import { haptics, holdFree } from "@/ui";
import { useRowLook } from "../look";
import { useRowDirectory, useRowMeId } from "../row-data";
import { useLatest } from "../screen/hooks";
import type { MessageActionsContext } from "../sheets";
import { HOLD_DEAD, HOLD_DELAY, HOLD_TALL, type HoldBox, holdLiftOf, movedPast, targetAt, unionBox } from "./logic";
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
} from "./store";

/** Where a view is drawn in the window, or null when it isn't laid out. */
const windowBox = (view: NativeView | null) =>
  new Promise<HoldBox | null>((resolve) => {
    if (!view) {
      resolve(null);
      return;
    }
    view.measureInWindow((x, y, width, height) => resolve(width > 0 && height > 0 ? { x, y, width, height } : null));
  });

/** The lines of a tall message's start, as its lifted preview shows them. */
const PREVIEW_LINES = 8;

/**
 * A message's row held (ADR 0310): after `HOLD_DELAY` with the finger still, the row is measured and drawn into a
 * picture (its very pixels), and the menu over every screen lifts that picture where the row was, its reactions above
 * and its actions under it. The same finger may slide onto a reaction or an action and lift there to pick it, past a
 * small dead zone (`HOLD_DEAD`): the menu opening under a finger that never moved picks nothing. The row's own copy
 * hides while the lifted one shows. With a screen reader the row's press opens it instead (`open`), with no finger to
 * follow. Its bubble and its files tell it where they are, and its album what it holds, through `parts`.
 *
 * A finger that moves before the hold fails it at once (the system's own allowance, 10 points), so a scroll and a
 * swipe to answer start as before; the swipe waits for that (`SwipeReply`'s `waitFor`).
 */
export function useMessageHold({ context, mine }: { context: MessageActionsContext; mine: boolean }) {
  const { t } = useTranslation();
  const meId = useRowMeId();
  const dir = useRowDirectory();
  const bubbles = useRowLook().style === "bubbles";
  const reader = useScreenReaderOn();
  const rowRef = useRef<NativeView | null>(null);
  const bubble = useRef<NativeView | null>(null);
  const files = useRef<NativeView | null>(null);
  const album = useRef<HeldAlbum | null>(null);
  const top = useRef(0);
  const parts = useMemo<HoldParts>(() => ({ bubble, files, album, top }), []);
  // Its menu goes with the row: a conversation closing under it leaves nothing open.
  useEffect(() => () => dropHold(parts), [parts]);
  const shown = useSharedValue(1);
  const lifting = useRef(false);

  const lift = useLatest(async () => {
    if (lifting.current) return;
    lifting.current = true;
    try {
      haptics.medium();
      Keyboard.dismiss();
      const [frame, bubbleBox, filesBox] = await Promise.all([
        windowBox(rowRef.current),
        windowBox(bubble.current),
        windowBox(files.current),
      ]);
      if (!frame) return;
      const m = context.message;
      const tall = frame.height > Dimensions.get("window").height * HOLD_TALL;
      const image = tall ? null : await snapshotOf(rowRef).catch(() => null);
      const words = plainLines(textOrMedia(t, m.body, m.meta))
        .slice(0, PREVIEW_LINES)
        .join("\n");
      const lifted = holdLiftOf(frame, unionBox(bubbleBox, filesBox), bubbles, mine, top.current);
      openHold({
        owner: parts,
        context,
        frame,
        image,
        preview: image ? null : { name: dir.nameOf(m.author) || t("mobile.chat.someone"), words },
        anchor: lifted.anchor,
        crop: image ? lifted.crop : 0,
        top: lifted.top,
        mine,
        album: album.current,
        meId,
        dir,
        hide: () => {
          shown.value = 0;
        },
        restore: () => {
          shown.value = 1;
        },
        measure: () => windowBox(rowRef.current),
      });
    } finally {
      lifting.current = false;
    }
  });

  // One config for the row's life, as the swipe's: a new one on each render sent its settings to the native side again.
  const on = !reader;
  const config = useMemo(
    (): PanGestureConfig => ({
      // A finger on a control's own hold inside the row (hold to approve) turns it off until it lifts.
      enabled: on ? holdFree : false,
      activateAfterLongPress: HOLD_DELAY,
      maxPointers: 1,
      onActivate: (e) => {
        "worklet";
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
      onDeactivate: () => {
        "worklet";
        const f = holdFinger.value;
        holdFinger.value = { ...f, down: false };
        const key = holdHover.value;
        if (f.moved && key) scheduleOnRN(pickHeld, key);
      },
    }),
    [on, lift],
  );
  const gesture = usePanGesture(config);
  const style = useAnimatedStyle(() => ({ opacity: shown.value }));
  return { rowRef, parts, gesture, style, open: reader ? lift : undefined };
}
