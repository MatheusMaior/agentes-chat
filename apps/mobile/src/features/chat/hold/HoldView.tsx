import { usePinMessage, useResolveComment, useToggleReaction } from "@agenteschat/client";
import {
  BlendMode,
  Canvas,
  Group,
  LinearGradient,
  Mask,
  Rect,
  RoundedRect,
  rect,
  type SkImage,
  Skia,
  Image as SkiaImage,
  vec,
} from "@shopify/react-native-skia";
import { useQueryClient } from "@tanstack/react-query";
import { BlurView } from "expo-blur";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  BackHandler,
  Keyboard,
  type LayoutChangeEvent,
  Platform,
  ScrollView,
  type StyleProp,
  StyleSheet,
  View,
  type ViewStyle,
} from "react-native";
import { GestureDetector, useTapGesture } from "react-native-gesture-handler";
import Animated, {
  Easing,
  interpolate,
  Keyframe,
  type SharedValue,
  useAnimatedProps,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN, scheduleOnUI } from "react-native-worklets";
import {
  CHROME_MAX_SCALE,
  Glass,
  haptics,
  Icon,
  type IconName,
  motion,
  PressScale,
  Text,
  useTheme,
  useToast,
} from "@/ui";
import { BarFade } from "@/ui/BarFade";
import { withAlpha } from "@/ui/palette";
import { RowPressable } from "@/ui/RowPressable";
import { ANDROID_MENU_CORNER } from "@/ui/rhythm";
import { useSaveAll } from "../../files/actions";
import { useOrgId } from "../../shared/hooks";
import { QUICK_REACTIONS } from "../logic";
import { type MessageAction, messageActionsOf, reactionToggleOf } from "../sheets";
import { PILL_EMOJI_X } from "./flight";
import {
  albumActionsOf,
  albumWordOf,
  barCutAt,
  barFadeAt,
  HOLD_GROUND,
  HOLD_VEIL,
  type HoldBox,
  type HoldEdge,
  type HoldLift,
  type HoldPress,
  type HoldTarget,
  headBox,
  holdBehindOf,
  holdMenuOf,
  holdMostOf,
  holdRowsFor,
  liftedBox,
  onItsWay,
  placeHold,
  placeMore,
  pressShift,
  restOf,
} from "./logic";
import {
  endHold,
  flyReaction,
  type Held,
  holdHover,
  holdIn,
  holdTargets,
  holdTurn,
  type NativeView,
  setHoldPicker,
  useFlight,
} from "./store";

export { ReactionFlight } from "./ReactionFlight";

const ANDROID = Platform.OS === "android";
const AnimatedBlur = Animated.createAnimatedComponent(BlurView);

/** The reactions' capsule (the prototype's, each system's): its height, its sides, each emoji's room and the "+". */
const REACTIONS = ANDROID
  ? { height: 56, pad: 8, size: 44, apart: 2, plus: 44, plusApart: 4, plusIcon: 24 }
  : { height: 52, pad: 6, size: 42, apart: 2, plus: 36, plusApart: 4, plusIcon: 22 };
/**
 * The menu as each system draws its own: iOS's (24 corners, 7 above and under its rows of 44, the icon 18 in and 13
 * from its words, a hairline 18 in with 6 around it) and Material 3's (16 corners, 8 above and under its rows of 48,
 * 12 in and between, a full-width divider with 8 around it).
 */
const MENU = ANDROID
  ? {
      radius: ANDROID_MENU_CORNER,
      pad: 8,
      row: 48,
      start: 12,
      end: 12,
      apart: 12,
      icon: 24,
      rule: 8,
      ruleSide: 0,
      min: 248,
      max: 280,
    }
  : { radius: 24, pad: 7, row: 44, start: 18, end: 20, apart: 13, icon: 22, rule: 6, ruleSide: 18, min: 250, max: 300 };
const RULE = ANDROID ? 1 : StyleSheet.hairlineWidth;
/** Between the reactions, the message and the menu, and from the screen's sides and its bars. */
const GAP = 8;
/** The fade at the foot of a tall message's lifted start. */
const FADE = 40;
/** A long message's start, lifted in place of the whole of it: a card as wide as a bubble can be. */
const PREVIEW_MAX = 420;
const PREVIEW_LINES = 8;
/** Quick and settled, never past its mark (the lift and the menu coming in). */
const SPRING_IN = { mass: 0.75, damping: 300, stiffness: 1200, overshootClamping: true };
const OUT = { duration: 180, easing: Easing.out(Easing.cubic) };
const QUIET = { duration: 120 };
/** When the row is measured again on the way back to it, and how the lifted message follows it there. */
const SETTLES = [40, 100];
const SETTLE = { duration: 80 };
/** Every how long a message that is back looks whether its row is there too, and how many times at most. */
const LOOK = 32;
const LOOKS = 12;
/** Where a pill that is not there yet will likely be: its middle under the row, and from my bubble's end. */
const PILL_UNDER = 25;
const PILL_AWAY = 30;
/** How much a reaction grows under a finger that slides onto it. */
const GROWN = 1.25;
/** The reactions come one after the other, from the side the message stands on, each a little past its size and back. */
const POP = 360;
const popOf = (order: number) =>
  new Keyframe({
    0: { opacity: 0, transform: [{ translateY: 12 }, { scale: 0.2 }] },
    62: { opacity: 1, transform: [{ translateY: -3 }, { scale: 1.16 }], easing: motion.easeOut },
    100: { opacity: 1, transform: [{ translateY: 0 }, { scale: 1 }], easing: motion.easeOut },
  })
    .duration(POP)
    .delay(50 + order * 18);
const POPS = Array.from({ length: QUICK_REACTIONS.length + 1 }, (_, i) => popOf(i));
/** The veil over the screens, which blur under it: Android's in `HoldBehind`, the iPhone's in the menu's material. */
const VEIL = HOLD_VEIL[holdBehindOf(Platform.OS, Number(Platform.Version))];
/** The material's strength once in, in each theme (iOS). */
const BLURRED = { light: 40, dark: 50 };
/** Drawn over a ground, what is darker than it is left to it. */
const LIGHTER = Skia.Paint();
LIGHTER.setBlendMode(BlendMode.Lighten);
/** The menu under "More": what of its rows still shows, and how much they blur (iOS), as the system's submenus do. */
const DIMMED = 0.35;
const DIM_BLUR = 20;

type Lit = {
  key: string;
  label: string;
  icon?: IconName | undefined;
  leading?: ReactNode;
  danger?: boolean | undefined;
};
type Card = "reactions" | "menu";

/** How long the menu waits for the lifted copy's drawing at most: it comes in without it rather than not at all. */
const DRAWN_BY = 500;
/** In how many frames a canvas's own surface shows what it drew, at the latest (Android, `CopyCanvas`). */
const SURFACE_BY = 12;

/** Written before `rise`, which takes it along to the UI thread as it is made. */
const dismissKeyboard = () => Keyboard.dismiss();

/**
 * The lifted copy, drawn by now (`CopyCanvas`), stands over its row for two frames before the row goes and the copy
 * rises: with the row gone at once the message blinked.
 */
function rise(id: number, row: SharedValue<number>, pressed: SharedValue<number>, quiet: boolean) {
  "worklet";
  globalThis.requestAnimationFrame(() =>
    globalThis.requestAnimationFrame(() => {
      if (holdTurn.value !== id) return;
      row.value = 0;
      holdIn.value = quiet ? withTiming(1, QUIET) : withSpring(1, SPRING_IN);
      pressed.value = quiet ? 0 : withSpring(0, SPRING_IN);
      // Not before: the list goes down with the keyboard, and the row with it, from under its copy.
      scheduleOnRN(dismissKeyboard);
    }),
  );
}

/**
 * The lifted copy reaches its row's place (`to`, which may have moved since it was last read), and gives way to it in
 * one frame: a later one left the words twice where the row had moved meanwhile. Its views go two frames after, for
 * taken away at once they left the place empty for a blink.
 */
function giveBack(
  to: number | null,
  landing: SharedValue<number | null>,
  row: SharedValue<number>,
  taken: SharedValue<number>,
  done: () => void,
) {
  "worklet";
  const show = () => {
    "worklet";
    row.value = 1;
    taken.value = 0;
    globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(() => scheduleOnRN(done)));
  };
  const at = landing.value;
  if (to === null || at === null || Math.abs(to - at) < 1) show();
  else landing.value = withTiming(to, SETTLE, show);
}

/**
 * A held message lifted (ADR 0310): over the blurred conversation, where it was, moved only as far as its reactions
 * above and its menu under it need; a tap outside, Back or a pick closes it, and it lands back in its row.
 */
export function HoldView({ held }: { held: Held }) {
  const { t } = useTranslation();
  const { colors, scheme, reducedMotion, shadows } = useTheme();
  const insets = useSafeAreaInsets();
  const toast = useToast();
  const qc = useQueryClient();
  const orgId = useOrgId();
  const m = held.context.message;
  const toggle = useToggleReaction(orgId, m.id).mutate;
  // Asked of the promise: the menu is gone before either is answered.
  const pin = usePinMessage(orgId).mutateAsync;
  const resolve = useResolveComment(orgId).mutateAsync;
  const saveAll = useSaveAll();
  const root = useRef<NativeView>(null);
  const [origin, setOrigin] = useState<{ x: number; y: number } | null>(null);
  const [area, setArea] = useState<{ width: number; height: number } | null>(null);
  const [menuSize, setMenuSize] = useState<{ width: number; height: number } | null>(null);
  const [moreSize, setMoreSize] = useState<{ width: number; height: number } | null>(null);
  const [previewHeight, setPreviewHeight] = useState<number | null>(null);
  const [more, setMore] = useState(false);
  /** How far pressed in it still is: it starts as its row is under the finger and grows to its size as it rises. */
  const pressed = useSharedValue(held.press ? 1 : 0);
  /** 1 once the lifted message stands over its row, drawn: the row goes right after (`rise`). */
  const taken = useSharedValue(0);
  /** Where the lifted message lands as it closes: the row's place then. */
  const landing = useSharedValue<number | null>(null);
  /** On the way back: its row as that began, how far its list stood from its end, and where the row rests (`restOf`). */
  const way = useRef<{ from: HoldBox; toEnd: number | null; rest: HoldBox } | null>(null);
  /** How much of its foot leaves on the way: a reaction taken back goes with the room of its pill. */
  const lost = useSharedValue(0);
  /** Its row changes over its words, not under them: a pin's line comes or goes there. */
  const above = useRef(false);
  const risen = useRef(false);
  /** How many of the lifted copy's canvases have their drawing. */
  const drawn = useRef(0);
  const closing = useRef(false);
  /** On its way out: the conversation under it takes the touches again. */
  const [leaving, setLeaving] = useState(false);
  const settling = useRef<ReturnType<typeof setTimeout>[]>([]);
  const after = useRef<(() => void)[]>([]);

  const finish = useCallback(() => {
    endHold(held.id);
    for (const then of after.current.splice(0)) then();
  }, [held.id]);
  /** Where the lifted message stands over its row, with the row there. */
  const over = (row: HoldBox) => {
    const y = liftedBox(row, held.lift).y - (origin?.y ?? 0);
    return above.current && way.current ? y + row.height - way.current.from.height : y;
  };
  /**
   * Where its row rests, by how it reads now: the lifted message is sent there each time that is another place. Says
   * whether the row is still on its way.
   */
  const aim = (now: HoldBox) => {
    const on = way.current;
    if (!on) return false;
    // A finger may have taken the list since.
    const rest = restOf(on.from, now, held.toEnd() === null ? null : on.toEnd);
    if (rest.y !== on.rest.y || rest.height !== on.rest.height) {
      on.rest = rest;
      landing.value = withTiming(over(rest), SETTLE);
      const shorter = held.frame.height - rest.height;
      if (shorter >= 1 && !above.current) lost.value = withTiming(shorter + held.lift.reach, SETTLE);
    }
    return onItsWay(on.from.y, now.y, rest.y);
  };
  const land = useLatestCallback((looks: number = LOOKS) => {
    settling.current.forEach(clearTimeout);
    const there = (now: HoldBox | null) => {
      // The list is still making room for a reaction's pill: the words wait where their row is going.
      if (now && looks > 0 && aim(now)) settling.current = [setTimeout(() => land(looks - 1), LOOK)];
      else scheduleOnUI(giveBack, now && over(now), landing, held.row, taken, finish);
    };
    held.measure().then(there, () => there(null));
  });
  // Closes it, then runs `then` once the menu is gone from the screen (the words to select, a sheet to open). The
  // lifted message lands where its row is then: the keyboard going down may have moved it.
  const close = useLatestCallback((then?: () => void) => {
    if (then) after.current.push(then);
    if (closing.current) return;
    closing.current = true;
    setLeaving(true);
    holdTurn.value = 0;
    setHoldPicker(null);
    holdTargets.value = [];
    holdHover.value = null;
    const how = reducedMotion ? QUIET : OUT;
    const out = () => {
      // One shown by its start has nothing to land: its row comes back as the start leaves.
      if (!held.image) held.row.value = withTiming(1, how);
      holdIn.value = withTiming(0, how, (done) => {
        if (done) scheduleOnRN(land);
      });
    };
    const toEnd = held.toEnd();
    held.measure().then((now) => {
      if (now && origin) {
        way.current = { from: now, toEnd, rest: held.frame };
        landing.value = over(now);
        // A reaction's pill makes the row taller, and the list may move it: it lands where the row ends up.
        settling.current = SETTLES.map((ms) =>
          setTimeout(() => void held.measure().then((then) => then && aim(then)), ms),
        );
      }
      out();
    }, out);
  });
  useEffect(() => () => settling.current.forEach(clearTimeout), []);

  const actions = messageActionsOf(held.context, close, {
    t,
    orgId,
    meId: held.meId,
    dir: held.dir,
    toast,
    qc,
    toggle,
    pin,
    resolve,
  });
  // The album's own, first under Reply: see them all (its screen, or the lightbox for two or three), save them all.
  const album = held.album;
  const count = album?.files.length ?? 0;
  const albumActions: MessageAction[] = albumActionsOf(count).map((key) =>
    key === "album"
      ? {
          key,
          icon: ANDROID ? "photos" : "apps",
          label: t(`mobile.chat.hold.${albumWordOf(album?.files ?? [])}`, { count }),
          onPress: () => close(album?.open),
        }
      : {
          key,
          icon: ANDROID ? "download" : "photos",
          label: t("mobile.files.album.saveAll", { count }),
          onPress: () => {
            close();
            if (album) void saveAll.save(album.files);
          },
        },
  );
  const all = [...actions.groups.flat(), ...albumActions];
  const reactions = !m.local;
  // The reaction picked leaves the capsule itself: its place there is empty while it flies.
  const flight = useFlight();
  const flown = flight && !flight.landed && flight.messageId === m.id ? flight.emoji : null;

  // Measured again each time it opens.
  const closeMore = () => {
    setMore(false);
    setMoreSize(null);
  };
  const run = useLatestCallback((key: string) => {
    // On its way out it takes no second tap: a double one did the action twice.
    if (closing.current) return;
    if (key.startsWith("react:")) {
      const emoji = key.slice("react:".length);
      if (emoji !== "+") {
        const { reaction, on } = reactionToggleOf(qc, orgId, m, held.meId, emoji);
        const from = boxes.current.get(key)?.box;
        const scale = holdHover.value === key ? GROWN : 1;
        const joins = held.hasPill(reaction);
        actions.react(emoji);
        // It flies to its pill, which stands under the message's words, at its side.
        if (!on || !from || !place || !origin || reducedMotion) return;
        const across = held.mine ? right - PILL_AWAY : left + HOLD_GROUND.reach + PILL_EMOJI_X;
        flyReaction({
          host: held.host,
          messageId: m.id,
          reaction,
          emoji,
          joins,
          from: {
            x: place.reactions.x + from.x + from.width / 2,
            y: place.reactions.y + from.y + from.height / 2,
            scale,
          },
          guess: { x: across, y: frame.y + frame.height + PILL_UNDER },
          find: () =>
            held.pillOf(reaction).then((pill) => pill && { ...pill, x: pill.x - origin.x, y: pill.y - origin.y }),
        });
        return;
      }
      const others = held.context.onMoreReactions;
      close(others ? () => others(m) : undefined);
      return;
    }
    if (key === "more") {
      haptics.selection();
      // A finger that slid onto it left it lit, still so once "More" closes.
      holdHover.value = null;
      setMore(true);
      return;
    }
    if (key === "less") {
      closeMore();
      return;
    }
    const action = all.find((a) => a.key === key);
    if (!action) return;
    above.current = key === "pin";
    action.onPress?.();
    // An action that opens what takes its place (a reminder's sheet, a mission) leaves the menu to go now.
    close();
  });
  useEffect(() => {
    setHoldPicker(run);
  }, [run]);

  // The host's place in the window, and its size: the row was measured in the window.
  const onRoot = useCallback((e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    setArea({ width, height });
    root.current?.measureInWindow((x, y) => setOrigin({ x, y }));
  }, []);

  // Known from the first drawing, but for the host's own place (the window's corner, but on a sheet): the lifted copy's
  // canvases are drawn while the menu is still measured.
  const frame: HoldBox = { ...held.frame, x: held.frame.x - (origin?.x ?? 0), y: held.frame.y - (origin?.y ?? 0) };
  const left = held.lift.anchor.left - (origin?.x ?? 0);
  const right = held.lift.anchor.right - (origin?.x ?? 0);
  // A long message's start, as wide as its bubble (inside the screen).
  const previewWidth = area ? Math.min(right - left, area.width - 2 * GAP, PREVIEW_MAX) : 0;
  const previewX = held.mine ? right - previewWidth : left;
  const lifted: HoldBox | null = held.image
    ? liftedBox(frame, held.lift)
    : area && previewHeight !== null
      ? { x: previewX, y: frame.y + held.lift.top, width: previewWidth, height: previewHeight }
      : null;
  // As many actions before "More" as leave the whole message in sight (fewer for a tall one), once it is measured.
  const most =
    lifted && area
      ? holdRowsFor({
          actions: all,
          room: area.height - insets.top - insets.bottom - 2 * GAP,
          reactions: reactions ? REACTIONS.height : 0,
          message: lifted.height,
          gap: GAP,
          menu: { row: MENU.row, pad: MENU.pad, rule: RULE + 2 * MENU.rule },
        })
      : null;
  const menu = holdMenuOf(all, most ?? holdMostOf(all));
  const clear = { top: insets.top + GAP, bottom: insets.bottom + GAP };
  // The menus at their own width: the system's, and wider on iOS as far as the screen allows, so a row never wraps under
  // a large text size.
  const widest = area && !ANDROID ? Math.max(MENU.max, area.width - 2 * GAP) : MENU.max;
  const place =
    lifted && origin && area && menuSize && most !== null
      ? placeHold({
          screen: area,
          clear,
          row: lifted,
          anchor: { left, right },
          mine: held.mine,
          reactions: reactions ? { width: reactionsWidth(held), height: REACTIONS.height } : { width: 0, height: 0 },
          menu: menuSize,
          gap: GAP,
          side: GAP,
        })
      : null;
  const placed = place !== null;
  const morePlace =
    more && place && area && menuSize && moreSize
      ? placeMore({
          screen: area,
          clear,
          menu: { x: place.menu.x, y: place.menu.y, width: menuSize.width, height: menuSize.height },
          more: moreSize,
          mine: held.mine,
          gap: GAP,
          side: GAP,
        })
      : null;

  // The line that names who said a page's words stays where it is, and fades as they leave it.
  const headAt = held.image && held.lift.head > 0 ? headBox(frame, held.lift) : null;
  const canvases = held.image ? (headAt ? 2 : 1) : 0;
  // In once placed, with its copy drawn there.
  const goUp = useLatestCallback(() => {
    if (risen.current) return;
    risen.current = true;
    taken.value = 1;
    scheduleOnUI(rise, held.id, held.row, pressed, reducedMotion);
  });
  const onDrawn = useCallback(() => {
    drawn.current += 1;
    if (drawn.current >= canvases) goUp();
  }, [canvases, goUp]);
  useEffect(() => {
    if (!placed) return;
    if (canvases === 0) {
      goUp();
      return;
    }
    const late = setTimeout(goUp, DRAWN_BY);
    return () => clearTimeout(late);
  }, [placed, canvases, goUp]);

  // Back, a tap outside and the screen reader's escape close it (or close "More" first).
  const back = useLatestCallback(() => {
    if (more) closeMore();
    else close();
  });
  useEffect(() => {
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      // On its way out it is the conversation's, as a touch is.
      if (closing.current) return false;
      back();
      return true;
    });
    return () => sub.remove();
  }, [back]);

  // A finger sliding onto another reaction or row is felt each time.
  const feel = useCallback(() => haptics.selection(), []);
  useAnimatedReaction(
    () => holdHover.value,
    (now, before) => {
      if (now && now !== before) scheduleOnRN(feel);
    },
  );

  // What the finger can reach, in the window: each part's place in its card, the card's place known once placed.
  const boxes = useRef(new Map<string, { card: Card; box: HoldBox }>());
  const publish = useLatestCallback(() => {
    if (!origin || !place) return;
    const list: HoldTarget[] = [];
    for (const [key, { card, box }] of boxes.current) {
      const at = card === "reactions" ? place.reactions : place.menu;
      list.push({ key, x: origin.x + at.x + box.x, y: origin.y + at.y + box.y, width: box.width, height: box.height });
    }
    holdTargets.value = list;
  });
  const target = useCallback(
    (key: string, card: Card) => (e: LayoutChangeEvent) => {
      boxes.current.set(key, { card, box: e.nativeEvent.layout });
      publish();
    },
    [publish],
  );
  // Published again whenever the cards move.
  const cardsAt =
    place && origin
      ? [origin.x, origin.y, place.reactions.x, place.reactions.y, place.menu.x, place.menu.y].join()
      : "";
  useEffect(() => {
    if (cardsAt) publish();
  }, [cardsAt, publish]);

  const tap = useTapGesture({
    onDeactivate: (e) => {
      "worklet";
      if (!e.canceled) scheduleOnRN(back);
    },
  });

  const fromY = lifted?.y ?? 0;
  const toY = place?.rowY ?? 0;
  /** How much of it shows as it is lifted, and whether that is all of it. */
  const shown = place?.shown ?? lifted?.height ?? 0;
  const whole = shown === lifted?.height;
  const preview = !held.image;
  const scale = held.press?.scale ?? 1;
  const press = held.press && inHost(held.press, origin);
  const still = { x: 0, y: 0 };
  const shift = press && lifted ? pressShift({ ...lifted, height: shown }, press) : still;
  const headShift = press && headAt ? pressShift(headAt, press) : still;
  const strength = BLURRED[scheme];
  // Each part wears its animated style from the start, unseen by its opacity: one given to a view already there comes
  // on without its values, and the menu showed whole, the message at the top of the screen, for a frame.
  const veil = useAnimatedStyle(() => ({ opacity: holdIn.value }));
  const blurProps = useAnimatedProps(() => ({ intensity: holdIn.value * strength }));
  const lift = useAnimatedStyle(() => {
    // A long message's start comes in where it shows; a message lifted whole rises from its row and lands back there.
    const from = preview ? toY : (landing.value ?? fromY);
    const p = preview ? 0 : pressed.value;
    return {
      opacity: preview ? holdIn.value : taken.value,
      transform: [
        { translateX: shift.x * p },
        { translateY: from + (toY - from) * holdIn.value + shift.y * p },
        { scale: 1 - (1 - scale) * p },
      ],
    };
  });
  const headOut = useAnimatedStyle(() => {
    const p = pressed.value;
    return {
      opacity: taken.value * (1 - holdIn.value),
      transform: [
        { translateX: headShift.x * p },
        // Over its row, wherever it is by now (the keyboard going down took the list along).
        { translateY: (landing.value ?? fromY) - fromY + headShift.y * p },
        { scale: 1 - (1 - scale) * p },
      ],
    };
  });
  const foot = useAnimatedStyle(() => ({ height: shown - (whole ? lost.value : 0) }));
  const reactionsIn = useAnimatedStyle(() => ({
    opacity: holdIn.value,
    transform: [{ scale: interpolate(holdIn.value, [0, 1], [0.6, 1]) }],
  }));
  const menuIn = useAnimatedStyle(() => ({
    opacity: holdIn.value,
    transform: [{ scale: interpolate(holdIn.value, [0, 1], [0.7, 1]) }],
  }));
  const side = held.mine ? "right" : "left";
  const shadow = ANDROID ? shadows.e2 : shadows.e3;

  // The rows in order, a rule before each group but the first (its key the row after it).
  const rows: ({ rule: true; key: string } | (Lit & { rule?: false }))[] = [];
  menu.groups.forEach((group, g) => {
    group.forEach((a, i) => {
      if (g > 0 && i === 0) rows.push({ rule: true, key: `rule:${a.key}` });
      rows.push(litOf(a));
    });
  });
  const moreRows = menu.more.map(litOf);

  return (
    <View
      ref={root}
      collapsable={false}
      pointerEvents={leaving ? "none" : "auto"}
      onLayout={onRoot}
      style={StyleSheet.absoluteFill}
      accessibilityViewIsModal
      onAccessibilityEscape={back}
    >
      {/* The conversation under it: blurred and veiled, closing it on a tap. */}
      <GestureDetector gesture={tap}>
        <Animated.View
          style={[StyleSheet.absoluteFill, veil]}
          accessible
          accessibilityRole="button"
          accessibilityLabel={t("mobile.common.close")}
        >
          {ANDROID ? null : (
            <AnimatedBlur
              animatedProps={blurProps}
              tint={scheme === "dark" ? "systemUltraThinMaterialDark" : "systemUltraThinMaterialLight"}
              style={StyleSheet.absoluteFill}
            />
          )}
          <View style={[StyleSheet.absoluteFill, { backgroundColor: withAlpha(colors.bg, VEIL[scheme]) }]} />
        </Animated.View>
      </GestureDetector>

      {/* The message, where it was, moved only as far as its reactions and its menu need. */}
      {lifted && held.image ? (
        <UnderBar
          edge={held.edge && { ...held.edge, at: held.edge.at - (origin?.y ?? 0) }}
          box={lifted}
          top={headAt?.y ?? lifted.y}
          landing={landing}
          taken={taken}
        >
          {headAt ? (
            <Animated.View
              style={[
                styles.at,
                { left: headAt.x, top: headAt.y, width: headAt.width, height: headAt.height },
                styles.cut,
                headOut,
              ]}
            >
              <CopyCanvas style={StyleSheet.absoluteFill} placed={placed} onDrawn={onDrawn}>
                <SkiaImage
                  image={held.image}
                  x={0}
                  y={held.lift.head - held.lift.top}
                  width={headAt.width}
                  height={frame.height}
                  fit="fill"
                />
              </CopyCanvas>
            </Animated.View>
          ) : null}
          <Animated.View style={[styles.at, { left: lifted.x, top: 0, width: lifted.width, height: shown }, lift]}>
            {held.lift.reach > 0 ? (
              <Animated.View
                style={[StyleSheet.absoluteFill, { borderRadius: HOLD_GROUND.radius, boxShadow: shadow }, veil]}
              />
            ) : null}
            <Animated.View style={[styles.cut, foot]}>
              <Lifted
                image={held.image}
                row={frame}
                lift={held.lift}
                width={lifted.width}
                height={lifted.height}
                shown={shown}
                ground={colors.raised}
                // The page's own black under a table or a fold's fade would read as a patch on the ground: only what is
                // lighter than the ground is drawn over it. A picture keeps its own dark.
                lighter={scheme === "dark" && !held.album}
                progress={holdIn}
                placed={placed}
                onDrawn={onDrawn}
              />
            </Animated.View>
          </Animated.View>
        </UnderBar>
      ) : null}
      {area && !held.image && held.preview ? (
        // A message too tall to lift whole: who wrote it and its start, measured unseen first (its height places it).
        <Animated.View
          pointerEvents="none"
          onLayout={(e) => setPreviewHeight(Math.ceil(e.nativeEvent.layout.height))}
          style={[
            styles.at,
            styles.preview,
            { left: previewX, top: 0, width: previewWidth, backgroundColor: colors.raised },
            lift,
          ]}
        >
          <Text variant="footnote" tone="ink2" numberOfLines={1}>
            {held.preview.name}
          </Text>
          <Text variant="body" numberOfLines={PREVIEW_LINES}>
            {held.preview.words}
          </Text>
        </Animated.View>
      ) : null}

      {/* The quick reactions over it, as large as a finger, and "+" for every other. */}
      {reactions && place ? (
        <Animated.View
          style={[
            styles.at,
            styles.capsule,
            {
              left: place.reactions.x,
              top: place.reactions.y,
              height: REACTIONS.height,
              borderRadius: REACTIONS.height / 2,
              paddingHorizontal: REACTIONS.pad,
              transformOrigin: `${side} bottom`,
              boxShadow: shadow,
            },
            ANDROID ? { backgroundColor: scheme === "dark" ? colors.raised2 : colors.bg } : null,
            reactionsIn,
          ]}
        >
          {ANDROID ? null : (
            <Glass
              liquid
              interactive={false}
              style={[StyleSheet.absoluteFill, { borderRadius: REACTIONS.height / 2 }]}
            />
          )}
          {QUICK_REACTIONS.map((emoji, i) => (
            <Reaction
              key={emoji}
              hoverKey={`react:${emoji}`}
              label={t("mobile.chat.reactWith", { emoji })}
              onPress={() => run(`react:${emoji}`)}
              onLayout={target(`react:${emoji}`, "reactions")}
              apart={i > 0 ? REACTIONS.apart : 0}
              order={held.mine ? QUICK_REACTIONS.length - i : i}
            >
              <Text
                variant="display2"
                maxFontSizeMultiplier={CHROME_MAX_SCALE}
                style={[styles.emoji, flown === emoji && styles.flown]}
              >
                {emoji}
              </Text>
            </Reaction>
          ))}
          {held.context.onMoreReactions ? (
            <Reaction
              hoverKey="react:+"
              label={t("mobile.chat.hold.moreReactions")}
              onPress={() => run("react:+")}
              onLayout={target("react:+", "reactions")}
              size={REACTIONS.plus}
              apart={REACTIONS.plusApart}
              order={held.mine ? 0 : QUICK_REACTIONS.length}
              plate
            >
              <Icon name="smile" size={REACTIONS.plusIcon} color={colors.ink} />
            </Reaction>
          ) : null}
        </Animated.View>
      ) : null}

      {/* The actions under it, once the message is measured: measured unseen first, then placed. */}
      {most !== null ? (
        <Animated.View
          onLayout={(e) => {
            const { width, height } = e.nativeEvent.layout;
            setMenuSize((s) => (s && s.width === width && s.height === height ? s : { width, height }));
          }}
          style={[
            styles.at,
            {
              left: place ? place.menu.x : 0,
              top: place ? place.menu.y : 0,
              minWidth: MENU.min,
              maxWidth: widest,
              transformOrigin: `${side} top`,
            },
            menuIn,
          ]}
        >
          <MenuCard dim={more} shadow={shadow}>
            {rows.map((row) =>
              row.rule ? (
                <Rule key={row.key} />
              ) : (
                <MenuRow key={row.key} item={row} onPress={() => run(row.key)} onLayout={target(row.key, "menu")} />
              ),
            )}
            {moreRows.length > 0 ? (
              <>
                <Rule />
                <MenuRow
                  item={{ key: "more", label: t("mobile.chat.hold.more"), icon: "more" }}
                  trailing="right"
                  onPress={() => run("more")}
                  onLayout={target("more", "menu")}
                />
              </>
            ) : null}
          </MenuCard>
        </Animated.View>
      ) : null}

      {/* "More": the rest in a card of its own over the menu's foot, as the system's own menus open a submenu. */}
      {more && place && area ? (
        <MoreCard
          rows={moreRows}
          title={t("mobile.chat.hold.more")}
          at={morePlace}
          widest={widest}
          tallest={area.height - clear.top - clear.bottom}
          shadow={shadow}
          progress={holdIn}
          onSize={(size) => setMoreSize((s) => (s && s.width === size.width && s.height === size.height ? s : size))}
          onBack={() => run("less")}
          onRun={run}
        />
      ) : null}
    </View>
  );
}

/** A pressed point of the window, in the host's own coordinates. */
const inHost = (press: HoldPress, origin: { x: number; y: number } | null): HoldPress => ({
  ...press,
  x: press.x - (origin?.x ?? 0),
  y: press.y - (origin?.y ?? 0),
});

/** A function that keeps its identity and runs what the latest render made. */
function useLatestCallback<A extends unknown[], R>(fn: (...args: A) => R) {
  const ref = useRef(fn);
  ref.current = fn;
  return useCallback((...args: A) => ref.current(...args), []);
}

/** The capsule's width: its six reactions, and "+" where the conversation can pick another. */
function reactionsWidth(held: Held) {
  const quick = QUICK_REACTIONS.length * REACTIONS.size + (QUICK_REACTIONS.length - 1) * REACTIONS.apart;
  const plus = held.context.onMoreReactions ? REACTIONS.plusApart + REACTIONS.plus : 0;
  return 2 * REACTIONS.pad + quick + plus;
}

function litOf(a: MessageAction): Lit {
  return { key: a.key, label: a.label, icon: a.icon, leading: a.leading, danger: a.danger };
}

/**
 * The lifted copies stand over every screen, the conversation's bar too, which their row goes under (`edge`): what of
 * them was under it lit up over its title. They come out from under it as they rise and go back as they land, cut and
 * faded as their row is, by views that move in step with theirs: what a canvas draws shows a frame after its view
 * moves. `box` and `top`: where they stand over their row.
 */
function UnderBar({
  edge,
  box,
  top,
  landing,
  taken,
  children,
}: {
  edge: HoldEdge | null;
  box: HoldBox;
  top: number;
  landing: SharedValue<number | null>;
  taken: SharedValue<number>;
  children: ReactNode;
}) {
  const { colors } = useTheme();
  const { at, reach } = edge ?? { at: 0, reach: 0 };
  const from = box.y;
  const cut = useAnimatedStyle(() => ({ transform: [{ translateY: barCutAt(at, holdIn.value) }] }));
  const still = useAnimatedStyle(() => ({ transform: [{ translateY: -barCutAt(at, holdIn.value) }] }));
  const fade = useAnimatedStyle(() => ({
    opacity: taken.value * barFadeAt({ at, reach }, top + (landing.value ?? from) - from, holdIn.value),
  }));
  return (
    <Animated.View
      pointerEvents="none"
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
      style={[StyleSheet.absoluteFill, styles.cut, cut]}
    >
      <Animated.View style={[StyleSheet.absoluteFill, still]}>{children}</Animated.View>
      {reach > 0 ? (
        <Animated.View style={[styles.at, { left: box.x, top: 0, width: box.width, height: reach }, fade]}>
          <BarFade color={colors.bg} bar={0} reach={reach} />
        </Animated.View>
      ) : null}
    </Animated.View>
  );
}

/**
 * A canvas of the lifted copy, which says when it has the drawing it leaves its row with (`onDrawn`): Skia reads what
 * a canvas holds in tasks of its own, after the screen has the canvas, and on a busy phone the row went from under an
 * empty one. On Android its surface may show the drawing some frames later still (`SURFACE_BY`): until then it is
 * painted into the screen itself under that surface, and no longer, for what is half see-through comes out gray there.
 */
function CopyCanvas({
  placed,
  onDrawn,
  style,
  children,
}: {
  placed: boolean;
  onDrawn: () => void;
  style: StyleProp<ViewStyle>;
  children: ReactNode;
}) {
  const [drawn, setDrawn] = useState(false);
  const [surfaced, setSurfaced] = useState(!ANDROID);
  useEffect(() => {
    if (drawn) onDrawn();
  }, [drawn, onDrawn]);
  useEffect(() => {
    if (!drawn || surfaced) return;
    let left = SURFACE_BY;
    let frame = requestAnimationFrame(function next() {
      left -= 1;
      if (left > 0) frame = requestAnimationFrame(next);
      else setSurfaced(true);
    });
    return () => cancelAnimationFrame(frame);
  }, [drawn, surfaced]);
  // The same drawing whatever this canvas goes through: Skia records it again for new children.
  const drawing = useMemo(
    () => (
      <>
        {children}
        <Handed when={placed} to={setDrawn} />
      </>
    ),
    [children, placed],
  );
  return (
    <Canvas style={style} androidWarmup={drawn && !surfaced}>
      {drawing}
    </Canvas>
  );
}

/** Drawn with the rest of its canvas, whose drawing is handed over as Skia ends that commit: the next task has it. */
function Handed({ when, to }: { when: boolean; to: (handed: true) => void }) {
  useLayoutEffect(() => {
    if (!when) return;
    const next = setTimeout(() => to(true), 0);
    return () => clearTimeout(next);
  }, [when, to]);
  return null;
}

/**
 * The held row's picture without what is left out of it (`lift`), on its ground when it has one, which comes in as the
 * message rises and goes as it lands; a tall one's start, fading at its foot.
 */
function Lifted({
  image,
  row,
  lift,
  width,
  height,
  shown,
  ground,
  lighter,
  progress,
  placed,
  onDrawn,
}: {
  image: SkImage;
  row: HoldBox;
  lift: HoldLift;
  width: number;
  /** The whole of it, and how much of it shows. */
  height: number;
  shown: number;
  ground: string;
  /** On its ground, only what is lighter than it shows. */
  lighter: boolean;
  progress: SharedValue<number>;
  placed: boolean;
  onDrawn: () => void;
}) {
  const { crop, top, reach } = lift;
  const picture = (
    <Group clip={rect(0, reach, width, height)}>
      <SkiaImage image={image} x={-crop.start} y={reach - top} width={row.width} height={row.height} fit="fill" />
    </Group>
  );
  return (
    <CopyCanvas style={{ width, height: shown }} placed={placed} onDrawn={onDrawn}>
      {reach > 0 ? (
        <RoundedRect
          x={0}
          y={0}
          width={width}
          height={shown}
          r={HOLD_GROUND.radius}
          color={ground}
          opacity={progress}
        />
      ) : null}
      <Group layer={reach > 0 && lighter ? LIGHTER : false}>
        {shown < height ? (
          <Mask
            mask={
              <Rect x={0} y={0} width={width} height={shown}>
                <LinearGradient start={vec(0, shown - FADE)} end={vec(0, shown)} colors={["black", "transparent"]} />
              </Rect>
            }
          >
            {picture}
          </Mask>
        ) : (
          picture
        )}
      </Group>
    </CopyCanvas>
  );
}

/**
 * The menu's card: the system's glass on iOS (the blur before iOS 26; `frosted`, that blur alone, which nothing under it
 * reads through), Material's surface on Android. Under "More" (`dim`) it steps back: a little smaller, its rows faded
 * and, on iOS, blurred, the card's own material kept whole (a glass under a faded view loses its material).
 */
function MenuCard({
  dim,
  frosted = false,
  shadow,
  children,
}: {
  dim: boolean;
  frosted?: boolean;
  shadow: string;
  children: ReactNode;
}) {
  const { colors, scheme } = useTheme();
  const faded = useSharedValue(dim ? 1 : 0);
  // The rows' blur is there once it was first needed, and stays to blur them back in.
  const [stepped, setStepped] = useState(dim);
  if (dim && !stepped) setStepped(true);
  useEffect(() => {
    faded.value = withTiming(dim ? 1 : 0, { duration: 160 });
  }, [dim, faded]);
  const back = useAnimatedStyle(() => ({ transform: [{ scale: 1 - faded.value * 0.04 }] }));
  const rows = useAnimatedStyle(() => ({ opacity: 1 - faded.value * (1 - DIMMED) }));
  const blurred = useAnimatedProps(() => ({ intensity: faded.value * DIM_BLUR }));
  return (
    <Animated.View
      pointerEvents={dim ? "none" : "auto"}
      importantForAccessibility={dim ? "no-hide-descendants" : "auto"}
      accessibilityElementsHidden={dim}
      style={[styles.shrink, { borderRadius: MENU.radius, boxShadow: shadow }, back]}
    >
      <View
        style={[
          styles.card,
          { borderRadius: MENU.radius, paddingVertical: MENU.pad },
          ANDROID ? { backgroundColor: colors.chrome } : null,
        ]}
      >
        {ANDROID ? null : (
          <Glass
            liquid={!frosted}
            interactive={false}
            style={[StyleSheet.absoluteFill, { borderRadius: MENU.radius }]}
          />
        )}
        <Animated.View style={[styles.shrink, rows]}>{children}</Animated.View>
        {stepped && !ANDROID ? (
          <AnimatedBlur
            animatedProps={blurred}
            pointerEvents="none"
            tint={scheme === "dark" ? "systemUltraThinMaterialDark" : "systemUltraThinMaterialLight"}
            style={StyleSheet.absoluteFill}
          />
        ) : null}
      </View>
    </Animated.View>
  );
}

/**
 * "More" opened: the rest in a card of its own, at its own width (`widest` at most), over the menu's foot
 * (`placeMore`), under a head that goes back; frosted on iOS, so the menu under it never reads through. Measured unseen
 * first (`onSize`), then placed (`at`); its rows scroll where the screen is too short for them (`tallest`). It goes with
 * the rest as the hold closes (`progress`).
 */
function MoreCard({
  rows,
  title,
  at,
  widest,
  tallest,
  shadow,
  progress,
  onSize,
  onBack,
  onRun,
}: {
  rows: Lit[];
  title: string;
  at: { x: number; y: number } | null;
  widest: number;
  tallest: number;
  shadow: string;
  progress: SharedValue<number>;
  onSize: (size: { width: number; height: number }) => void;
  onBack: () => void;
  onRun: (key: string) => void;
}) {
  const placed = at !== null;
  const shown = useSharedValue(0);
  useEffect(() => {
    if (placed) shown.value = withSpring(1, SPRING_IN);
  }, [placed, shown]);
  const style = useAnimatedStyle(() => ({
    opacity: shown.value * progress.value,
    transform: [{ translateY: (1 - shown.value) * 12 }, { scale: interpolate(shown.value, [0, 1], [0.96, 1]) }],
  }));
  return (
    <Animated.View
      pointerEvents={placed ? "auto" : "none"}
      onLayout={(e) => onSize({ width: e.nativeEvent.layout.width, height: e.nativeEvent.layout.height })}
      style={[
        styles.at,
        { left: at?.x ?? 0, top: at?.y ?? 0, minWidth: MENU.min, maxWidth: widest, maxHeight: tallest },
        style,
      ]}
    >
      <MenuCard dim={false} frosted shadow={shadow}>
        <MenuRow item={{ key: "less", label: title, icon: "chev" }} strong onPress={onBack} />
        <Rule />
        <ScrollView style={styles.shrink} alwaysBounceVertical={false}>
          {rows.map((it) => (
            <MenuRow key={it.key} item={it} onPress={() => onRun(it.key)} />
          ))}
        </ScrollView>
      </MenuCard>
    </Animated.View>
  );
}

/** One of the menu's rows: lit under a finger that slides onto it, pressed as the system's lists press. */
function MenuRow({
  item,
  trailing,
  strong = false,
  onPress,
  onLayout,
}: {
  item: Lit;
  trailing?: IconName;
  strong?: boolean;
  onPress: () => void;
  onLayout?: ((e: LayoutChangeEvent) => void) | undefined;
}) {
  const { colors } = useTheme();
  const key = item.key;
  const lit = useAnimatedStyle(() => ({ opacity: holdHover.value === key ? 1 : 0 }));
  const ink = item.danger ? colors.danger : colors.ink;
  return (
    <View onLayout={onLayout}>
      <Animated.View
        pointerEvents="none"
        style={[StyleSheet.absoluteFill, { backgroundColor: ANDROID ? colors.ripple : colors.rowLit }, lit]}
      />
      <RowPressable
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={item.label}
        style={[styles.row, { minHeight: MENU.row, paddingLeft: MENU.start, paddingRight: MENU.end, gap: MENU.apart }]}
      >
        {item.leading ? (
          <View style={[styles.center, { width: MENU.icon }]}>{item.leading}</View>
        ) : item.icon ? (
          <Icon name={item.icon} size={MENU.icon} color={ANDROID && !item.danger ? colors.muted : ink} />
        ) : null}
        {/* Its own width, not the card's: the card is as wide as its widest row, as the system's menus are (a label
            that grew would stretch every card to the widest it may be). */}
        <Text
          variant={ANDROID ? "label" : "body"}
          maxFontSizeMultiplier={CHROME_MAX_SCALE}
          style={[styles.label, { color: ink }, strong ? styles.strong : null]}
        >
          {item.label}
        </Text>
        {trailing ? (
          <View style={styles.end}>
            <Icon name={trailing} size={ANDROID ? 24 : 16} color={colors.faint} />
          </View>
        ) : null}
      </RowPressable>
    </View>
  );
}

function Rule() {
  const { colors } = useTheme();
  return (
    <View
      style={{
        height: RULE,
        marginVertical: MENU.rule,
        marginHorizontal: MENU.ruleSide,
        backgroundColor: ANDROID ? colors.line2 : colors.separator,
      }}
    />
  );
}

/** A reaction in the capsule: pops in at its turn (`order`), grows under a finger that slides onto it. */
function Reaction({
  hoverKey,
  label,
  onPress,
  onLayout,
  size = REACTIONS.size,
  apart,
  order,
  plate = false,
  children,
}: {
  hoverKey: string;
  label: string;
  onPress: () => void;
  onLayout: (e: LayoutChangeEvent) => void;
  size?: number;
  apart: number;
  order: number;
  plate?: boolean;
  children: ReactNode;
}) {
  const { colors, reducedMotion } = useTheme();
  const pop = reducedMotion ? undefined : POPS[order];
  const grown = useAnimatedStyle(() => ({
    transform: [{ scale: withSpring(holdHover.value === hoverKey ? GROWN : 1, { damping: 18, stiffness: 320 }) }],
  }));
  return (
    <Animated.View onLayout={onLayout} style={[{ marginLeft: apart }, grown]}>
      <Animated.View {...(pop ? { entering: pop } : {})}>
        <PressScale
          to={0.88}
          haptic={false}
          onPress={onPress}
          accessibilityRole="button"
          accessibilityLabel={label}
          style={{ width: size, height: size, borderRadius: size / 2 }}
          contentStyle={[
            styles.center,
            { width: size, height: size, borderRadius: size / 2 },
            plate ? { backgroundColor: colors.tonal } : null,
          ]}
        >
          {children}
        </PressScale>
      </Animated.View>
    </Animated.View>
  );
}

const PREVIEW_PAD = { x: 16, y: 12, lines: 4 };

const styles = StyleSheet.create({
  at: { position: "absolute" },
  capsule: { flexDirection: "row", alignItems: "center" },
  emoji: { textAlign: "center" },
  flown: { opacity: 0 },
  center: { alignItems: "center", justifyContent: "center" },
  card: { overflow: "hidden", flexShrink: 1 },
  cut: { overflow: "hidden" },
  shrink: { flexShrink: 1 },
  row: { flexDirection: "row", alignItems: "center" },
  label: { flexShrink: 1 },
  end: { marginStart: "auto" },
  strong: { fontWeight: "600" },
  preview: {
    borderRadius: 18,
    paddingHorizontal: PREVIEW_PAD.x,
    paddingVertical: PREVIEW_PAD.y,
    gap: PREVIEW_PAD.lines,
  },
});
