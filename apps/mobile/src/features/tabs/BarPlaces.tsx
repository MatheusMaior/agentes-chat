import { memo, type RefObject, useCallback, useEffect, useMemo, useRef, useTransition } from "react";
import { useTranslation } from "react-i18next";
import { Platform, Pressable, StyleSheet, useWindowDimensions } from "react-native";
import { GestureDetector, type PanGestureConfig, usePanGesture } from "react-native-gesture-handler";
import Animated, { type SharedValue, useAnimatedStyle, useSharedValue, withSpring } from "react-native-reanimated";
import { SvgXml } from "react-native-svg";
import { scheduleOnRN, scheduleOnUI } from "react-native-worklets";
import { PERF_BENCH } from "@/lib/perf-bench";
import { haptics } from "@/ui/haptics";
import { rippleOf } from "@/ui/ripple";
import { tabGlyphSvg } from "@/ui/tabGlyphs";
import { useTheme } from "@/ui/theme";
import { stage } from "../preview/stage";
import {
  BAR,
  BAR_ROUTE,
  BAR_TABS,
  type BarParts,
  type BarTab,
  litAt,
  nearestPlace,
  placesAcross,
  placesShow,
  placeUnder,
  stretchAt,
} from "./bar";
import { type BarControl, useBarState } from "./control";
import { useGoToPlace } from "./use-bar";
import type { BarMotion } from "./use-bar-motion";

const ANDROID = Platform.OS === "android";

const LABEL: Record<BarTab, string> = {
  chats: "mobile.tabs.chats",
  drive: "mobile.drive.title",
  agents: "mobile.tabs.agents",
  activity: "mobile.tabs.activity",
};

/** Google's symbols fill more of their square than our line icons do. */
const GLYPH = ANDROID ? 24 : 26;
const { width: PLATE_W, height: PLATE_H } = BAR.plate;
/** The plate goes to the place picked. */
const GOES = { duration: 340, dampingRatio: 0.86 } as const;
/** Under a finger it comes to it, close behind. */
const FOLLOWS = { duration: 180, dampingRatio: 1 } as const;
/** How far a finger goes sideways before it holds the plate, and up or down before it can't. */
const HOLDS_AT = 8;
/** Held, the plate grows a touch, as the system's own does under a finger. */
const HELD = 0.07;
/** The places step down this far as they go. */
const STEPS_DOWN = 8;

/**
 * The four places under the search's field: one plate that goes to the place picked, its glyph filled as the plate
 * reaches it. A finger that slides along them takes the plate with it, a tick at each place, and lets go on the one it
 * wants. No words under them: a screen reader says each one, with what is new there. A dot says it to the eye, on the
 * places you are not on.
 */
export const BarPlaces = memo(function BarPlaces({
  control,
  motion,
  parts,
  chats,
  waiting,
}: {
  control: BarControl;
  motion: BarMotion;
  parts: BarParts;
  chats: number;
  waiting: number;
}) {
  const { t } = useTranslation();
  const { colors, reducedMotion } = useTheme();
  const { width } = useWindowDimensions();
  const goTo = useGoToPlace();
  const draw = useRef<((place: BarTab) => void) | null>(null);
  const tab = useBarState(control, (s) => s.tab);
  const away = useBarState(control, (s) => s.searching || s.folded);
  const at = useMemo(() => placesAcross(width), [width]);
  const on = tab === null ? -1 : BAR_TABS.indexOf(tab);

  // Where the plate is, in places, and between which two it goes.
  const aim = useSharedValue(Math.max(0, on));
  const from = useSharedValue(Math.max(0, on));
  const to = useSharedValue(Math.max(0, on));
  const held = useSharedValue(0);
  const over = useSharedValue(0);
  const send = useCallback(
    (i: number) => {
      "worklet";
      if (to.get() === i && from.get() !== to.get()) return;
      from.set(aim.get());
      to.set(i);
      aim.set(reducedMotion ? i : withSpring(i, GOES));
    },
    [aim, from, to, reducedMotion],
  );

  // The place asked for last: the one in front, but for the moment the app takes to draw it.
  const front = useRef(on);
  useEffect(() => {
    if (on < 0) return;
    const first = front.current < 0;
    front.current = on;
    if (first) {
      from.set(on);
      to.set(on);
      aim.set(on);
    } else scheduleOnUI(send, on);
  }, [on, send, from, to, aim]);

  // In view on the next frame, as from the system's own bar: the place's screen is there already. What the app draws
  // for it comes after, and gives way to the next touch: a place asked for meanwhile is drawn at once, the one before it
  // left out, or that one came back into view on the way.
  const go = useCallback(
    (i: number) => {
      const place = BAR_TABS[i];
      if (!place || i === front.current) return;
      front.current = i;
      const late = control.ask(place);
      control.tabs.get()?.(BAR_ROUTE[place]);
      if (late) goTo(place);
      else draw.current?.(place);
    },
    [control, goTo],
  );
  const pick = (i: number) => {
    if (i === front.current) {
      control.toTop();
      return;
    }
    // The plate leaves with the press, not once the place is drawn.
    scheduleOnUI(send, i);
    haptics.selection();
    go(i);
  };
  // A measuring build's walk taps the places with nobody at the screen.
  const tapped = useRef(pick);
  tapped.current = pick;
  useEffect(() => {
    if (!PERF_BENCH) return;
    stage.place = (place) => tapped.current(BAR_TABS.indexOf(place));
    return () => {
      stage.place = null;
    };
  }, []);
  const slide = useMemo((): PanGestureConfig => {
    return {
      enabled: !away,
      activeOffsetX: [-HOLDS_AT, HOLDS_AT],
      failOffsetY: [-2 * HOLDS_AT, 2 * HOLDS_AT],
      onActivate: () => {
        "worklet";
        over.set(nearestPlace(aim.get()));
        if (!reducedMotion) held.set(withSpring(1, FOLLOWS));
      },
      onUpdate: (e) => {
        "worklet";
        const under = placeUnder(e.x, at);
        from.set(under);
        to.set(under);
        aim.set(reducedMotion ? nearestPlace(under) : withSpring(under, FOLLOWS));
        const next = nearestPlace(under);
        if (next === over.get()) return;
        over.set(next);
        scheduleOnRN(haptics.selection);
      },
      onDeactivate: (e) => {
        "worklet";
        held.set(withSpring(0, FOLLOWS));
        const goes = nearestPlace(placeUnder(e.x, at));
        from.set(aim.get());
        to.set(goes);
        aim.set(reducedMotion ? goes : withSpring(goes, GOES));
        scheduleOnRN(go, goes);
      },
    };
  }, [away, at, aim, from, to, held, over, go, reducedMotion]);
  const pan = usePanGesture(slide);

  const { fold, search } = motion;
  const row = useAnimatedStyle(() => {
    const shown = placesShow(fold.get(), search.get());
    return { opacity: shown, transform: [{ translateY: STEPS_DOWN * (1 - shown) }] };
  });
  const plate = useAnimatedStyle(() => {
    const now = aim.get();
    const grown = 1 + HELD * held.get();
    return {
      transform: [
        { translateX: at.first + now * at.step - PLATE_W / 2 },
        { scaleX: grown * stretchAt(now, from.get(), to.get()) },
        { scaleY: grown },
      ],
    };
  }, [at]);

  const beside = Math.max(0, (at.step - PLATE_W) / 2);
  const reach = { left: beside, right: beside, top: BAR.gap, bottom: parts.places };
  const counts: Partial<Record<BarTab, number>> = { chats, activity: waiting };
  return (
    <GestureDetector gesture={pan}>
      <Animated.View
        pointerEvents={away ? "none" : "auto"}
        accessibilityRole="tablist"
        accessibilityElementsHidden={away}
        importantForAccessibility={away ? "no-hide-descendants" : "auto"}
        style={[styles.strip, { height: parts.field }, row]}
      >
        <PlaceDrawn control={control} goTo={goTo} draw={draw} />
        {on < 0 ? null : (
          <Animated.View
            pointerEvents="none"
            style={[styles.plate, { bottom: parts.places, backgroundColor: colors.tonal }, plate]}
          />
        )}
        {BAR_TABS.map((place, i) => {
          const count = counts[place] ?? 0;
          const label = t(LABEL[place]);
          return (
            <Pressable
              key={place}
              onPress={() => pick(i)}
              accessibilityRole="tab"
              accessibilityState={{ selected: i === on }}
              accessibilityLabel={count > 0 ? t("mobile.tabs.withCount", { label, count }) : label}
              android_ripple={rippleOf(colors.ripple, { borderless: true, radius: PLATE_W / 2 })}
              hitSlop={reach}
              style={[styles.place, { left: at.first + i * at.step - PLATE_W / 2, bottom: parts.places }]}
            >
              <PlaceGlyph place={place} i={i} aim={aim} dot={count > 0} />
            </Pressable>
          );
        })}
      </Animated.View>
    </GestureDetector>
  );
});

/**
 * Goes to a place in a transition, and tells the bar once the tabs are done with it. In a leaf that draws nothing: the
 * places aren't drawn again as it begins and ends.
 */
function PlaceDrawn({
  control,
  goTo,
  draw,
}: {
  control: BarControl;
  goTo: (place: BarTab) => void;
  draw: RefObject<((place: BarTab) => void) | null>;
}) {
  const [drawing, start] = useTransition();
  const last = useRef<BarTab | null>(null);
  useEffect(() => {
    draw.current = (place) => {
      last.current = place;
      start(() => goTo(place));
    };
    return () => {
      draw.current = null;
    };
  }, [draw, goTo]);
  useEffect(() => {
    if (!drawing && last.current) control.drawn(last.current);
  }, [drawing, control]);
  return null;
}

/** A place's glyph, its line in the quiet ink and its filled form in the ink, the second as the plate comes under it. */
const PlaceGlyph = memo(function PlaceGlyph({
  place,
  i,
  aim,
  dot,
}: {
  place: BarTab;
  i: number;
  aim: SharedValue<number>;
  dot: boolean;
}) {
  const { colors } = useTheme();
  const line = useMemo(() => tabGlyphSvg(place, false, colors.muted, ANDROID), [place, colors.muted]);
  const full = useMemo(() => tabGlyphSvg(place, true, colors.ink, ANDROID), [place, colors.ink]);
  const quiet = useAnimatedStyle(() => ({ opacity: 1 - litAt(aim.get(), i) }), [i]);
  const lit = useAnimatedStyle(() => ({ opacity: litAt(aim.get(), i) }), [i]);
  return (
    <>
      <Animated.View style={[styles.glyph, quiet]}>
        <SvgXml xml={line} width={GLYPH} height={GLYPH} />
        {dot ? (
          <Animated.View
            style={[styles.dot, { backgroundColor: colors.ink, boxShadow: `0px 0px 0px 2px ${colors.bg}` }]}
          />
        ) : null}
      </Animated.View>
      <Animated.View style={[styles.glyph, lit]}>
        <SvgXml xml={full} width={GLYPH} height={GLYPH} />
      </Animated.View>
    </>
  );
});

const DOT = 9;

const styles = StyleSheet.create({
  // From the screen's edge to the field's foot: the finger's whole room, down to where nothing else is.
  strip: { position: "absolute", left: 0, right: 0, bottom: 0 },
  plate: { position: "absolute", left: 0, width: PLATE_W, height: PLATE_H, borderRadius: PLATE_H / 2 },
  place: { position: "absolute", width: PLATE_W, height: PLATE_H },
  glyph: { ...StyleSheet.absoluteFill, pointerEvents: "none", alignItems: "center", justifyContent: "center" },
  // On the glyph's top right corner, clear of its strokes by a ring of the page.
  dot: { position: "absolute", left: 40, top: 5, width: DOT, height: DOT, borderRadius: DOT / 2 },
});
