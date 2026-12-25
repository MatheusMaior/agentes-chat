import { useCallback, useEffect, useMemo, useRef } from "react";
import { Keyboard } from "react-native";
import { useGenericKeyboardHandler, useKeyboardContext } from "react-native-keyboard-controller";
import {
  type SharedValue,
  useAnimatedReaction,
  useDerivedValue,
  useSharedValue,
  withDelay,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN, scheduleOnUI } from "react-native-worklets";
import { useScreenReaderOn } from "@/lib/screen-reader";
import type { FootBar, ListAt } from "@/ui/tab-foot";
import { motion, useReducedMotion } from "@/ui/theme";
import { type BarParts, barGround, type Fold, foldAfter, IN_PLACE, liftAt } from "./bar";
import type { BarControl } from "./control";

/** The places aside and back: they stop on a line, with no overshoot. */
const FOLDS = { duration: 360, dampingRatio: 1 } as const;
/** The search opening over the places and closing. */
export const SEARCH_MOVES = { duration: motion.base, easing: motion.easeOut } as const;
/** With no keyboard on the screen by now (one of its own is connected), the field takes the places' room. */
const NO_KEYBOARD_MS = 900;

/** Where the bar's parts are, on the UI thread. */
export interface BarMotion {
  /** How far over its place the field stands (`liftAt`). */
  lift: SharedValue<number>;
  /** How far aside the places are, 0 to 1. */
  fold: SharedValue<number>;
  /** How far open the search is, 0 to 1. */
  search: SharedValue<number>;
  /** The keyboard up is the field's own: the field rides it. */
  rides: SharedValue<boolean>;
  /** The field's native view, which the keyboard names as it starts to come up. */
  fieldTag: SharedValue<number>;
  /** What the roots stand over (`TabFoot`). */
  foot: FootBar;
}

/**
 * Moves the bar at the tabs' foot. The places step aside for a list being read and come back (`foldAfter`), never with
 * Reduce Motion or a screen reader on; the search opens over them; the field rides its own keyboard. All of it on the UI
 * thread: JavaScript hears when the places went, not where they are.
 *
 * On the iPhone the keyboard says where it will end as it starts, inside its own animation, so the field has to be known
 * as its owner by then: the event names the focused field, which is ours or isn't, before any focus reaches JavaScript.
 * For the same reason the search closes in this order: the places' room given back while the keyboard still hides the
 * change, then the focus taken, so the field lands where it belongs in one move.
 */
export function useBarMotion(control: BarControl, parts: BarParts, glass: boolean): BarMotion {
  const reduced = useReducedMotion();
  const reader = useScreenReaderOn();
  const keyboard = useKeyboardContext().reanimated;
  const fold = useSharedValue(0);
  const search = useSharedValue(0);
  const rides = useSharedValue(false);
  const fieldTag = useSharedValue(-1);
  const list = useSharedValue<ListAt | null>(null);
  const read = useSharedValue<Fold>(IN_PLACE);
  // The search is open: the list in front is its own, and the places stay aside whatever moves under it.
  const held = useSharedValue(false);
  const still = useSharedValue(false);
  const { height, progress } = keyboard;

  const { field } = parts;
  const lift = useDerivedValue<number>(() => {
    const up = rides.get() ? progress.get() : 0;
    return liftAt(fold.get(), up > 0 ? -height.get() : 0, up, field);
  }, [field, rides, fold, height, progress]);

  useGenericKeyboardHandler(
    {
      onStart: (e) => {
        "worklet";
        if (e.height > 0) rides.set(e.target === fieldTag.get());
      },
      onEnd: (e) => {
        "worklet";
        if (e.height === 0) rides.set(false);
        else if (held.get() && rides.get()) fold.set(1);
      },
    },
    [],
  );

  // What the list says reaches JavaScript late, and the list may have turned again since: it is never sent back to it.
  const byList = useRef(false);
  const told = useCallback(
    (aside: boolean) => {
      byList.current = true;
      control.fold(aside);
      byList.current = false;
    },
    [control],
  );
  useAnimatedReaction(
    () => list.get(),
    (at) => {
      if (!at || held.get() || still.get()) return;
      const was = read.get();
      const now = foldAfter(was, at.y, at.end);
      if (now.aside === was.aside && now.turn === was.turn) return;
      read.set(now);
      if (now.aside === was.aside) return;
      fold.set(withSpring(now.aside ? 1 : 0, FOLDS));
      scheduleOnRN(told, now.aside);
    },
    [fold, read, held, still, told],
  );

  useEffect(() => {
    const on = reduced || reader;
    still.set(on);
    if (!on || control.get().searching) return;
    read.set(IN_PLACE);
    fold.set(0);
    control.fold(false);
  }, [reduced, reader, still, read, fold, control]);

  useEffect(() => {
    const quiet = () => {
      control.field.get()?.blur();
      Keyboard.dismiss();
    };
    const shut = () => {
      "worklet";
      held.set(false);
      read.set(IN_PLACE);
      search.set(reduced ? 0 : withTiming(0, SEARCH_MOVES));
      const hidden = rides.get() && progress.get() > 0.5;
      fold.set(hidden || reduced ? 0 : withSpring(0, FOLDS));
      scheduleOnRN(quiet);
    };
    let { tab, searching, folded } = control.get();
    return control.subscribe(() => {
      const now = control.get();
      const moved = now.tab !== tab;
      const turned = now.searching !== searching;
      const back = folded && !now.folded;
      tab = now.tab;
      searching = now.searching;
      folded = now.folded;
      if (turned && searching) {
        held.set(true);
        search.set(reduced ? 1 : withTiming(1, SEARCH_MOVES));
        // Under the keyboard the places' room changes hands unseen (`onEnd`); with none coming, it does so in sight.
        const typing = control.field.get()?.focused() ?? false;
        const aside = reduced ? withTiming(1, { duration: 0 }) : withSpring(1, FOLDS);
        fold.set(typing ? withDelay(NO_KEYBOARD_MS, aside) : aside);
      } else if (turned) scheduleOnUI(shut);
      else if (!searching && (moved || (back && !byList.current))) {
        // Another list in front, or another workspace's in the same one: the bar stands whole over it, wherever the one
        // before was left.
        read.set(IN_PLACE);
        fold.set(reduced ? 0 : withSpring(0, FOLDS));
      }
    });
  }, [control, reduced, held, read, search, rides, progress, fold]);

  const ground = useMemo(() => barGround(parts, glass), [parts, glass]);
  return useMemo(
    () => ({
      lift,
      fold,
      search,
      rides,
      fieldTag,
      foot: {
        lift,
        list,
        covered: { get: () => control.get().searching, subscribe: control.subscribe },
        onTop: control.onTop,
        ground,
      },
    }),
    [lift, fold, search, rides, fieldTag, list, control, ground],
  );
}
