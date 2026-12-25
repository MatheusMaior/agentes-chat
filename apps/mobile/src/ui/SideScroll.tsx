import { LinearGradient } from "expo-linear-gradient";
import { type ReactElement, type ReactNode, useContext, useEffect, useRef } from "react";
import {
  type LayoutChangeEvent,
  Platform,
  type ScrollViewProps,
  type StyleProp,
  StyleSheet,
  View,
  type ViewStyle,
} from "react-native";
import { GestureDetector, type PanGesture, useExclusiveGestures, useNativeGesture } from "react-native-gesture-handler";
import Animated, {
  type SharedValue,
  scrollTo,
  useAnimatedRef,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useSharedValue,
} from "react-native-reanimated";
import { scheduleOnUI } from "react-native-worklets";
import { revealFilter } from "./filter-layout";
import { withAlpha } from "./palette";
import { type StartPull, StartPullContext } from "./start-pull";
import { useTheme } from "./theme";

const IOS = Platform.OS === "ios";
/** How wide each edge's fade is, and how far a scroll takes it from nothing to whole. */
const FADE = 28;
/** What shows past what is brought into sight: more of the strip waits there. */
const PAST = 24;

export interface SideScrollProps
  extends Omit<ScrollViewProps, "horizontal" | "onScroll" | "onLayout" | "onContentSizeChange" | "style"> {
  children: ReactNode;
  /** The color behind the strip, which its edges fade into: the page's own by default, none on a glass (null). */
  fade?: string | null;
  /** The strip's box (its place in the page); the fades lie at its edges. With none, the scroll view itself. */
  style?: StyleProp<ViewStyle>;
  /**
   * A strip that grows at its end (the files waiting in the field): `true` while what it holds counts. What comes in at
   * its end slides into sight when it was laid out holding something that counted, so its first content shows from the
   * start, also after a stand-in alone (a card holding the place of files still coming) gave `false`.
   */
  endOnGrow?: boolean;
  /** What of it is in effect (the word a list goes by): brought in whole as it changes, the least the strip can move. */
  reveal?: { x: number; width: number } | undefined;
}

/**
 * A strip that scrolls sideways (a shelf, the facts under a title, chips, pinned faces): the system's horizontal scroll
 * view, with a fade at each edge where more of it waits past that edge, so it reads as scrollable without a scroll bar.
 * The right fade shows while there is more to the right and goes at the end; the left one comes in once it has moved
 * from its start. Both follow the scroll on the UI thread; a strip that fits shows none. When less of it is left than
 * where it was scrolled to, it comes back to its new end. On a screen that a pull to the right moves (`StartPull`), a
 * pull that way on a strip at its start is the screen's.
 */
export function SideScroll(props: SideScrollProps) {
  const useStartPull = useContext(StartPullContext);
  return useStartPull ? <PulledStrip {...props} useStartPull={useStartPull} /> : <Strip {...props} />;
}

function PulledStrip({ useStartPull, ...props }: SideScrollProps & { useStartPull: StartPull }) {
  const atStart = useSharedValue(true);
  const pull = useStartPull(atStart);
  return <Strip {...props} atStart={atStart} pull={pull} />;
}

interface PulledProps {
  pull: PanGesture;
  children: ReactElement;
}

/** The strip's scroll view inside the pull, one view around it on both systems. */
const Pulled = IOS ? AfterPull : InPull;

function InPull({ pull, children }: PulledProps) {
  return <GestureDetector gesture={pull}>{children}</GestureDetector>;
}

const SCROLLS = { delaysChildPressedState: false } as const;

/** On the iPhone the scroll view would take the drag before the pull does: it waits for the pull to give it up. */
function AfterPull({ pull, children }: PulledProps) {
  const scrolls = useNativeGesture(SCROLLS);
  return <GestureDetector gesture={useExclusiveGestures(pull, scrolls)}>{children}</GestureDetector>;
}

function Strip({
  children,
  fade,
  style,
  endOnGrow = false,
  reveal,
  atStart,
  pull,
  ...props
}: SideScrollProps & { atStart?: SharedValue<boolean>; pull?: PanGesture }) {
  const { colors, reducedMotion } = useTheme();
  const tone = fade === undefined ? colors.bg : fade;
  const scroller = useAnimatedRef<Animated.ScrollView>();
  // How wide its content was last laid out, and whether what it held then counted (`endOnGrow` then).
  const laidOut = useRef({ width: 0, held: false });
  const x = useSharedValue(0);
  const room = useSharedValue(0);
  const width = useSharedValue(0);
  const onScroll = useAnimatedScrollHandler({
    onScroll: (e) => {
      x.value = e.contentOffset.x;
      atStart?.set(e.contentOffset.x <= 0);
      room.value = e.contentSize.width;
      width.value = e.layoutMeasurement.width;
    },
  });
  useEffect(() => {
    if (!reveal) return;
    const glides = !reducedMotion;
    scheduleOnUI(() => {
      "worklet";
      const to = revealFilter(reveal, x.get(), width.get(), PAST);
      if (to !== null) scrollTo(scroller, to, 0, glides);
    });
  }, [reveal, reducedMotion, scroller, x, width]);
  const left = useAnimatedStyle(() => ({ opacity: Math.min(1, Math.max(0, x.value / FADE)) }));
  const right = useAnimatedStyle(() => {
    const past = room.value - width.value - x.value;
    return { opacity: Math.min(1, Math.max(0, past / FADE)) };
  });
  const scroll = (
    <Animated.ScrollView
      {...props}
      style={tone === null ? [styles.box, style] : undefined}
      ref={scroller}
      horizontal
      showsHorizontalScrollIndicator={false}
      onScroll={onScroll}
      scrollEventThrottle={16}
      onLayout={(e: LayoutChangeEvent) => {
        width.value = e.nativeEvent.layout.width;
      }}
      onContentSizeChange={(w) => {
        room.value = w;
        const before = laidOut.current;
        laidOut.current = { width: w, held: endOnGrow };
        if (before.held && w > before.width) scroller.current?.scrollToEnd({ animated: !reducedMotion });
        // Less of it than where it was scrolled to (one taken out at its end): back to its new end, never blank
        // past it (Android keeps the old place).
        const end = Math.max(0, w - width.value);
        if (w < before.width && x.value > end) scroller.current?.scrollTo({ x: end, animated: !reducedMotion });
      }}
    >
      {children}
    </Animated.ScrollView>
  );
  const strip = pull ? <Pulled pull={pull}>{scroll}</Pulled> : scroll;
  if (tone === null) return strip;
  return (
    <View style={[styles.box, style]}>
      {strip}
      <Animated.View pointerEvents="none" style={[styles.left, left]}>
        <LinearGradient
          colors={[tone, withAlpha(tone, 0)]}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 0 }}
          style={StyleSheet.absoluteFill}
        />
      </Animated.View>
      <Animated.View pointerEvents="none" style={[styles.right, right]}>
        <LinearGradient
          colors={[withAlpha(tone, 0), tone]}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 0 }}
          style={StyleSheet.absoluteFill}
        />
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { flexGrow: 0 },
  left: { position: "absolute", top: 0, bottom: 0, left: 0, width: FADE },
  right: { position: "absolute", top: 0, bottom: 0, right: 0, width: FADE },
});
