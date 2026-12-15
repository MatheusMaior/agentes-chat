import { type ReactNode, useEffect, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";
import { GestureDetector, useExclusiveGestures, usePanGesture, useTapGesture } from "react-native-gesture-handler";
import Animated, {
  ReduceMotion,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { CHROME_MAX_SCALE, Glass, Icon, type IconName, PressScale, Text, TOOL_H, TOUCH, useFontScale } from "@/ui";
import { useColors } from "../shared/hooks";
import { videoClock } from "./logic";
import {
  barParts,
  canSeek,
  KNOB,
  knobAt,
  momentAt,
  type SecondClock,
  scrubTells,
  steppedMoment,
  trackAt,
  type VideoPhase,
  type VideoVariant,
  videoTime,
} from "./video-controls";

/** The timeline's line, across. */
const RAIL = 4;
/** The knob grows a little under the finger (UI thread), at once with reduced motion. */
const GRIP = { duration: 120 };
/** The controls' fade: a plain fade, kept with reduced motion (it slides nothing). */
const FADE = { duration: 180, reduceMotion: ReduceMotion.Never };

export interface VideoBarProps {
  variant: VideoVariant;
  /** Its width before it is laid out (the place it sits in knows it): which parts fit from the first frame. */
  width: number;
  phase: VideoPhase;
  /** Its length in seconds, 0 until known. */
  duration: number;
  /** Where it is, 0 to 1: set from the player's reports, gliding between them on the UI thread. */
  progress: SharedValue<number>;
  clock: SecondClock;
  muted: boolean;
  onPlay: () => void;
  onPause: () => void;
  onReplay: () => void;
  onSeek: (seconds: number) => void;
  onMute: () => void;
  /** A finger holds the timeline (true), or let it go: the controls stay meanwhile. */
  onHold: (holding: boolean) => void;
}

/**
 * Give playback a distinct key in the viewer. The stronger track, clock and sound sit on the same row,
 * each control keeping its full touch area even when the clock must shorten or leave.
 */
export function VideoBar({
  variant,
  width: guess,
  phase,
  duration,
  progress,
  clock,
  muted,
  onPlay,
  onPause,
  onReplay,
  onSeek,
  onMute,
  onHold,
}: VideoBarProps) {
  const { t } = useTranslation();
  const c = useColors();
  const [width, setWidth] = useState(guess);
  const viewer = variant === "viewer";
  const parts = barParts(width, variant, duration, Math.min(useFontScale(), CHROME_MAX_SCALE), TOUCH);
  // The moment under a scrubbing finger, for the clock (null: where the player is).
  const [scrubAt, setScrubAt] = useState<number | null>(null);
  const key: { icon: IconName; label: string; onPress: () => void } =
    phase === "playing"
      ? { icon: "pause", label: t("mobile.files.video.pause"), onPress: onPause }
      : phase === "ended"
        ? { icon: "replay", label: t("mobile.files.video.replay"), onPress: onReplay }
        : { icon: "play", label: t("mobile.files.video.play"), onPress: onPlay };
  const controls = (
    <>
      <PressScale
        to={0.9}
        onPress={key.onPress}
        accessibilityRole="button"
        accessibilityLabel={key.label}
        style={styles.key}
        contentStyle={styles.center}
      >
        {viewer ? (
          <View style={[styles.center, styles.play, { backgroundColor: c.ink }]}>
            <Icon name={key.icon} size={20} color={c.bg} filled />
          </View>
        ) : (
          <Icon name={key.icon} size={20} color={c.ink} filled />
        )}
      </PressScale>
      {canSeek(duration) ? (
        <Timeline
          progress={progress}
          duration={duration}
          clock={clock}
          onSeek={onSeek}
          onHold={onHold}
          onScrub={setScrubAt}
        />
      ) : (
        <View style={styles.timeline}>
          <View style={[styles.rail, { backgroundColor: c.line2 }]} />
        </View>
      )}
      {parts.clock ? <Clock clock={clock} duration={duration} withLength={parts.length} scrubAt={scrubAt} /> : null}
      {parts.sound ? (
        <PressScale
          to={0.9}
          onPress={onMute}
          accessibilityRole="button"
          accessibilityLabel={muted ? t("mobile.files.video.unmute") : t("mobile.files.video.mute")}
          style={styles.key}
          contentStyle={styles.center}
        >
          <Icon name={muted ? "mute" : "sound"} size={20} color={c.ink} filled />
        </PressScale>
      ) : null}
    </>
  );
  const bar = [styles.bar, { borderColor: c.line2 }, !parts.sound && styles.barEnd];
  return (
    <View onLayout={(e) => setWidth(Math.round(e.nativeEvent.layout.width))}>
      {/* A stable tint over the moving video, without having to blur each full-screen frame. */}
      {viewer ? (
        <View style={[bar, { backgroundColor: c.glass }]}>{controls}</View>
      ) : (
        <Glass liquid interactive={false} intensity={70} style={bar}>
          {controls}
        </Glass>
      )}
    </View>
  );
}

/** The clock, drawn again only when the second changes (`SecondClock`), or the moment under a scrubbing finger. */
function Clock({
  clock,
  duration,
  withLength,
  scrubAt,
}: {
  clock: SecondClock;
  duration: number;
  withLength: boolean;
  scrubAt: number | null;
}) {
  const second = useSyncExternalStore(clock.subscribe, clock.get);
  return (
    // The timeline says the same to the screen reader, as its value.
    <Text
      variant="footnote"
      tone="ink2"
      numberOfLines={1}
      maxFontSizeMultiplier={CHROME_MAX_SCALE}
      accessible={false}
      style={styles.clock}
    >
      {videoTime(scrubAt ?? second, duration, withLength)}
    </Text>
  );
}

/**
 * The timeline: a drag along it scrubs (the knob under the finger, the clock at that moment) and lets go there; a tap
 * goes there. Both on the UI thread with shared values; the player seeks once, when the finger lifts. A move up or
 * down first fails it, so the viewer's pull to close and a conversation's scroll keep that finger. With a screen
 * reader it is adjustable: a swipe up or down steps `SEEK_STEP_S`.
 */
function Timeline({
  progress,
  duration,
  clock,
  onSeek,
  onHold,
  onScrub,
}: {
  progress: SharedValue<number>;
  duration: number;
  clock: SecondClock;
  onSeek: (seconds: number) => void;
  onHold: (holding: boolean) => void;
  onScrub: (seconds: number | null) => void;
}) {
  const { t } = useTranslation();
  const c = useColors();
  const second = useSyncExternalStore(clock.subscribe, clock.get);
  const track = useSharedValue(0);
  const scrubbing = useSharedValue(false);
  const scrub = useSharedValue(0);
  const grip = useSharedValue(0);
  // The last second told to the clock, and when: at most every `SCRUB_TELL_MS`, never once a frame.
  const told = useSharedValue({ second: -1, at: 0 });
  // Made on the JS thread, for the worklets to hand back: the finger let go at `seconds`.
  const seekTo = (seconds: number) => {
    onScrub(null);
    onSeek(seconds);
  };
  const follow = (x: number) => {
    "worklet";
    const at = trackAt(x, track.value, KNOB);
    scrub.value = at;
    const s = Math.floor(momentAt(at, duration));
    const now = Date.now();
    if (!scrubTells(s, told.value.second, now, told.value.at)) return;
    told.value = { second: s, at: now };
    scheduleOnRN(onScrub, s);
  };
  const pan = usePanGesture({
    activeOffsetX: [-4, 4],
    failOffsetY: [-12, 12],
    maxPointers: 1,
    // A touch on the timeline (a tap too, which begins here) holds the controls in sight until it lifts.
    onBegin: () => {
      "worklet";
      scheduleOnRN(onHold, true);
    },
    onActivate: (e) => {
      "worklet";
      told.value = { second: -1, at: 0 };
      scrubbing.value = true;
      grip.value = withTiming(1, GRIP);
      follow(e.x);
    },
    onUpdate: (e) => {
      "worklet";
      follow(e.x);
    },
    onDeactivate: (e) => {
      "worklet";
      scrubbing.value = false;
      if (e.canceled) {
        scheduleOnRN(onScrub, null);
        return;
      }
      // Where the finger let go, not the last frame drawn before it.
      const at = trackAt(e.x, track.value, KNOB);
      progress.value = at;
      scheduleOnRN(seekTo, momentAt(at, duration));
    },
    onFinalize: () => {
      "worklet";
      scrubbing.value = false;
      grip.value = withTiming(0, GRIP);
      scheduleOnRN(onHold, false);
    },
  });
  const tap = useTapGesture({
    onDeactivate: (e) => {
      "worklet";
      if (e.canceled) return;
      const at = trackAt(e.x, track.value, KNOB);
      progress.value = at;
      scheduleOnRN(seekTo, momentAt(at, duration));
    },
  });
  const gesture = useExclusiveGestures(pan, tap);
  // The played part ends under the knob's middle: the whole line scaled from its left edge (transform only).
  const fill = useAnimatedStyle(() => {
    const w = track.value;
    const x = knobAt(scrubbing.value ? scrub.value : progress.value, w, KNOB) + KNOB / 2;
    return { transform: [{ translateX: (x - w) / 2 }, { scaleX: w > 0 ? Math.min(1, x / w) : 0 }] };
  });
  const knob = useAnimatedStyle(() => ({
    transform: [
      { translateX: knobAt(scrubbing.value ? scrub.value : progress.value, track.value, KNOB) },
      { scale: 1 + 0.3 * grip.value },
    ],
  }));
  return (
    <GestureDetector gesture={gesture}>
      <View
        style={styles.timeline}
        onLayout={(e) => {
          track.value = e.nativeEvent.layout.width;
        }}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={t("mobile.files.video.seek")}
        accessibilityValue={{
          text: t("mobile.files.video.at", { time: videoClock(second), length: videoClock(duration) }),
        }}
        accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
        onAccessibilityAction={(e) =>
          onSeek(steppedMoment(second, e.nativeEvent.actionName === "increment" ? 1 : -1, duration))
        }
      >
        <View style={[styles.rail, { backgroundColor: c.outline }]} />
        <Animated.View style={[styles.rail, { backgroundColor: c.ink }, fill]} />
        <Animated.View style={[styles.knob, { backgroundColor: c.ink }, knob]} />
      </View>
    </GestureDetector>
  );
}

/**
 * The controls of a message's video, faded together (its bar and its corner button): in on a tap, out once they rest
 * (`controlsRest`). Hidden, they take no touch.
 */
export function ControlsFade({
  visible,
  style,
  children,
}: {
  visible: boolean;
  style: StyleProp<ViewStyle>;
  children: ReactNode;
}) {
  const shown = useSharedValue(visible ? 1 : 0);
  useEffect(() => {
    shown.value = withTiming(visible ? 1 : 0, FADE);
  }, [visible, shown]);
  const fade = useAnimatedStyle(() => ({ opacity: shown.value }));
  return (
    <Animated.View
      pointerEvents={visible ? "box-none" : "none"}
      accessibilityElementsHidden={!visible}
      importantForAccessibility={visible ? "auto" : "no-hide-descendants"}
      style={[style, fade]}
    >
      {children}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: "row",
    alignItems: "center",
    height: TOUCH,
    borderRadius: TOUCH / 2,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  play: { width: TOOL_H, height: TOOL_H, borderRadius: TOOL_H / 2 },
  // With no sound button, the clock keeps off the bar's round end.
  barEnd: { paddingRight: 12 },
  key: { width: TOUCH, height: TOUCH, borderRadius: TOUCH / 2 },
  center: { alignItems: "center", justifyContent: "center" },
  timeline: { flex: 1, height: TOUCH, marginHorizontal: 4 },
  rail: { position: "absolute", left: 0, right: 0, top: (TOUCH - RAIL) / 2, height: RAIL, borderRadius: RAIL / 2 },
  knob: { position: "absolute", left: 0, top: (TOUCH - KNOB) / 2, width: KNOB, height: KNOB, borderRadius: KNOB / 2 },
  clock: { paddingHorizontal: 4, fontVariant: ["tabular-nums"] },
});
