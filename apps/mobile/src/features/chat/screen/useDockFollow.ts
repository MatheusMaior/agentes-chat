import type { LegendListRef } from "@legendapp/list/react-native";
import { type ComponentRef, type RefObject, useCallback, useEffect, useLayoutEffect, useState } from "react";
import type { LayoutChangeEvent, View } from "react-native";
import type { SharedValue } from "react-native-reanimated";
import type { AskStore } from "../ask-store";
import { createDockFollow } from "../dock-follow";
import { rememberDockHeight } from "../dock-height";
import type { ListEnd } from "../list-end";
import { useLatest } from "./hooks";
import type { FollowEnd } from "./useFollowEnd";

/**
 * The conversation's list over a dock that changes height: the dock measured, by its layout or as a commit lands
 * (`measure`), and the list following it (`createDockFollow`).
 */
export function useDockFollow({
  place,
  opening,
  boxRef,
  boxHeight,
  listEnd,
  asks,
  follow,
  focused,
  listShows,
  isPlaced,
  watchList,
}: {
  /** The conversation this is, for the height it opens with the next time. */
  place: string;
  /** The dock's height the list was given before the dock measured itself (`openingDockHeight`). */
  opening: number;
  boxRef: RefObject<ComponentRef<typeof View> | null>;
  boxHeight: SharedValue<number>;
  listEnd: ListEnd;
  asks: AskStore;
  follow: Pick<FollowEnd, "aimed" | "atEnd" | "dock" | "dragging" | "gliding" | "listRef" | "movement" | "readHold">;
  focused: boolean;
  /** The list is mounted and has rows. */
  listShows: boolean;
  /** The conversation has shown, at its place (`useListPlacement`). */
  isPlaced: () => boolean;
  /** A look at the waiting requests' cards: their band ends where the dock starts. */
  watchList: () => void;
}) {
  const { aimed, atEnd, dock, dragging, gliding, listRef, movement, readHold } = follow;
  const { move, roomWith, keyboardMoves } = listEnd;
  const held = useLatest(() => readHold || dragging.current);
  // The screen's `atEnd` is false while the list is still on its way down to a message just sent: the list's own follow
  // (`maintainScrollAtEnd`) is on then, and is what counts.
  const followsEnd = useLatest(() => {
    if (atEnd) return true;
    const state = listRef.current?.getState();
    return !!state && (state.isFollowingEnd || state.isAtEnd);
  });
  const inFront = useLatest(() => focused);
  const toEnd = useLatest(() => void listRef.current?.scrollToEnd(movement));
  const [following] = useState(() =>
    createDockFollow(opening, {
      move,
      tell: (height) => listRef.current?.reportContentInset({ bottom: roomWith(height) }),
      placed: isPlaced,
      focused: inFront,
      held,
      atEnd: followsEnd,
      gliding: () => gliding.current || (listRef.current?.getState().isGlidingToEnd ?? false),
      keyboardMoves,
      short: () => listRef.current?.getState().distanceFromEnd ?? 0,
      toEnd,
      aim: () => aimed.current,
      frame: (run) => {
        const id = requestAnimationFrame(run);
        return () => cancelAnimationFrame(id);
      },
      later: (run, ms) => {
        const id = setTimeout(run, ms);
        return () => clearTimeout(id);
      },
    }),
  );
  useEffect(() => following.stop, [following]);
  // A glide of the list's own (a message coming in, a row growing) says so before it takes its aim.
  useLayoutEffect(() => {
    if (!listShows) return;
    return listRef.current?.getState().listen("endGlide", following.glides);
  }, [listShows, listRef, following]);

  const take = useCallback(
    (height: number) => {
      if (height === dock.get()) return;
      boxHeight.set(height);
      // Only what is drawn from it redraws (`DockHeight`); the waiting requests look again at their band's new bottom.
      dock.set(height);
      watchList();
      following.take(height);
      const waiting = asks.getDock();
      // Folded it opens whole the next time.
      if (!waiting.folded) rememberDockHeight(height, waiting.entries.length + (asks.getAway() ? 1 : 0), place);
    },
    [dock, boxHeight, asks, watchList, following, place],
  );
  const onLayout = useCallback((e: LayoutChangeEvent) => take(e.nativeEvent.layout.height), [take]);
  // Asked in the commit that changes the dock: the list has its new room before anything of it is on screen, and a
  // message that came with a request aims at the end over both.
  const measure = useCallback(() => {
    boxRef.current?.measure((_x, _y, _width, height) => {
      if (height > 0) take(height);
    });
  }, [boxRef, take]);
  // The dock's room told to the list as it mounts (Legend List's own chat example, #586): the keyboard's list hears it
  // only through a round trip from the UI thread, which can land after the list said it was placed at its end, and the
  // conversation opened with its last message under the dock.
  const attachList = useCallback(
    (list: LegendListRef | null) => {
      listRef.current = list;
      list?.reportContentInset({ bottom: roomWith(following.height()) });
    },
    [listRef, roomWith, following],
  );
  return { attachList, measure, onLayout };
}
