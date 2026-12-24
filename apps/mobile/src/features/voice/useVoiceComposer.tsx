import { keys, useApi } from "@agenteschat/client";
import { VOICE_MAX_MS, voiceClock } from "@agenteschat/client/lib/voice";
import { gradientOf, mixHex } from "@agenteschat/ui/agent/engine";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Platform, StyleSheet, View, type ViewStyle } from "react-native";
import { GestureDetector, useExclusiveGestures, usePanGesture, useTapGesture } from "react-native-gesture-handler";
import Animated, {
  type CSSTransitionProperties,
  cubicBezier,
  useAnimatedStyle,
  useSharedValue,
  type WithSpringConfig,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import {
  CHROME_MAX_SCALE,
  CLICK_IN,
  FADE_IN,
  FADE_OUT,
  Glass,
  haptics,
  Icon,
  PressScale,
  RISE_IN,
  Text,
  TOUCH,
  useTheme,
  useToast,
} from "@/ui";
import { TINT_TEXT } from "@/ui/Button";
import { COMPOSER_FIELD, FIELD_COLUMNS } from "@/ui/Composer";
import { voiceSurface } from "@/ui/field-surface";
import { withOpacity } from "../chat/turn";
import { Face } from "../shared/Face";
import { useColors, useDirectory } from "../shared/hooks";
import { agentLook } from "../shared/logic";
import { CANCEL_X, HOLD_MS, LOCK_Y, secondsLeft, slideIntent, waveAt } from "./logic";
import { FOLD_MS, LIVE_WAVE, useVoiceTake, type VoiceTarget } from "./useVoiceTake";
import { PixelWave } from "./VoiceBars";

/*
 * The ruler of a take in the composer (the field's own numbers, `Composer`'s `COMPOSER_FIELD` and `FIELD_COLUMNS`):
 *   capsule   the field's height (50 on iOS), fully round, the field's surface, the whole row's width, 8 above the
 *             field, which stays usable under it; the field's own send sends the take, the words and the files.
 *   inset     8 on every side: each 34 control sits 8 from the top, the bottom and the end it is near.
 *   controls  34 round, one size, the glyph alone; the trash in red.
 *   text      the clock starts 14 from the capsule's left edge.
 *   gaps      12 on each side of the wave; 8 between a time and a control, and between two controls.
 *   times     15/20 (subhead), muted, tabular figures; "0:04" until listened to, then "0:02 / 0:04".
 *   hands free  [ 8 | 6 clock | 12 | wave | 12 | pause 34 | 8 | trash 34 | 8 ]
 *   paused      [ 8 | play 34 | 12 | wave | 12 | time | 8 | mic 34 | 8 | trash 34 | 8 ]
 * Android, as the field's buttons there: a 52dp capsule, controls Material's 40dp icon buttons with 24dp glyphs, 6
 * from its edges, the clock still 14 from its left edge.
 * Holding the mic keeps the field (the gesture lives on its mic) with the live wave drawn over it.
 */
const ANDROID = Platform.OS === "android";
/** The mic and the take's controls: the field's round buttons. */
const MIC = FIELD_COLUMNS.button;
/** The controls' glyph: Material's 24dp icon on Android (IconButtonSmallTokens). */
const GLYPH = ANDROID ? 24 : 20;
/** The field's one-line height: the take's bar is as tall. */
const LEAD = COMPOSER_FIELD;
/** Each control's room inside the capsule: centered in its height, which its slop reaches. */
const INSET = FIELD_COLUMNS.inset;
/** Between a time and a control, and between two controls, which share it as their slop: each keeps `TOUCH` its own. */
const GAP = 8;
/** The microphone under the finger grows to 44 (the ruler's next size up), in its fill. */
const HELD = 44 / MIC;
/** The microphone takes a finger's target (`TOUCH`) from the start, before it grows. */
const MIC_SLOP = (TOUCH - MIC) / 2;
/** How far past the cancel and lock lines the finger still moves the button, less and less. */
const OVERSHOOT = 80;
/** A flick toward a line, from past half way, counts as crossing it (points per second). */
const FLICK = 900;

/** A thrown-away take's wave folds into where the trash is (its left end), as long as `FOLD_MS`. */
type Fold = Pick<ViewStyle, "opacity" | "transform"> & CSSTransitionProperties<ViewStyle>;
const FOLD_EASE = cubicBezier(0.23, 1, 0.32, 1);
const OPEN: Fold = {
  opacity: 1,
  transform: [{ scaleX: 1 }],
  transitionProperty: ["opacity", "transform"],
  transitionDuration: 0,
};
const FOLDED: Fold = {
  opacity: 0,
  transform: [{ scaleX: 0.04 }],
  transitionProperty: ["opacity", "transform"],
  transitionDuration: FOLD_MS,
  transitionTimingFunction: FOLD_EASE,
};

/** How far the finger is along the way to the cancel line, 0 to 1: the clock gives way to the trash. */
function towardTrash(x: number): number {
  "worklet";
  return Math.min(1, Math.max(0, x / CANCEL_X));
}

/** What the composer draws for voice; see `Composer`'s `voice`. */
export interface ComposerVoice {
  /** In the field's button slot: the microphone (hold to record), the send button (hands free), or nothing (paused). */
  mic: React.ReactNode | null;
  /** Over the field while recording: the composer keeps its size under it. */
  overlay: React.ReactNode | null;
  /** Hands free or paused: the take's row above the field, in the field's own capsule (see the ruler above). */
  bar: React.ReactNode | null;
  /**
   * Hands free or paused: sends the take with the words typed beside it (and the files waiting). False when it didn't
   * go (too short, or the files could not upload): the words stay.
   */
  send: ((text: string) => Promise<boolean>) | null;
  /** Above the field: the slide-to-cancel hint, or the recording line once hands free. */
  above: React.ReactNode | null;
  active: boolean;
  /** Goes up each time a take was too short: the field shakes. */
  nope: number;
}

/** Whether this person may record now, known before the press so holding the button never waits on the network. */
function useVoiceAllowed(orgId: string, enabled: boolean) {
  const api = useApi();
  const { data } = useQuery({
    queryKey: [...keys.org(orgId), "voice", "allowed"],
    enabled,
    staleTime: 60_000,
    queryFn: () => api.voice.allowed(orgId),
  });
  return data ?? null;
}

/** The finger past a line moves the button less the farther it goes (Apple's rubber band). */
function rubberband(overshoot: number, dimension: number, constant = 0.55): number {
  "worklet";
  return (overshoot * dimension * constant) / (dimension + constant * Math.abs(overshoot));
}

/** The microphone's offset for a finger at `t` along an axis whose line is at `limit` (negative: left or up). */
function follow(t: number, limit: number): number {
  "worklet";
  if (t > 0) return rubberband(t, OVERSHOOT);
  if (t >= limit) return t;
  return limit + rubberband(t - limit, OVERSHOOT);
}

/**
 * Voice in the composer: hold the microphone to record, slide left to cancel, up to record hands free; while held the
 * field itself is the recording (the clock, the wave growing from the right in the agent's tones, the face listening).
 * Hands free, the line above says "Gravando · 0:12" and the take's row above the field holds the clock, the wave,
 * Pausar and Apagar. Paused, the recording can be heard before it goes: play, the wave with its handle, "0:05 / 0:12",
 * the microphone that goes on with it and Apagar. The field, the "+" and the files stay usable under the row, and the
 * field's send sends it all as one message. Null where voice is off.
 *
 * The finger is followed 1:1 while held; past a line the button rubber-bands; on release it springs back at the
 * finger's own speed. Everything that moves per frame lives on the UI thread; React hears only of the phases.
 */
export function useVoiceComposer(
  input: Omit<VoiceTarget, "allowed" | "needsPlan"> & {
    enabled: boolean;
    /** The agent this conversation is with, if one: its face listens in the field and its tones color the wave. */
    agentId?: string | null;
    /** The mic's fill, the field's send button's (`ComposerProps.accent`): the ink when left out. */
    accent?: string | undefined;
    /** The held take and the hands-free row both follow the field's Liquid Glass setting. */
    glass?: boolean;
  },
): ComposerVoice | null {
  const { enabled, agentId = null, accent, glass = false, ...rest } = input;
  const { t } = useTranslation();
  const c = useColors();
  const { scheme, reducedMotion } = useTheme();
  const toast = useToast();
  const dir = useDirectory();
  const allowed = useVoiceAllowed(rest.orgId, enabled);
  const take = useVoiceTake({ ...rest, allowed: allowed?.allowed ?? null, needsPlan: allowed?.reason === "plan" });
  const x = useSharedValue(0);
  const y = useSharedValue(0);
  const scale = useSharedValue(1);
  const spent = useSharedValue(false);
  /** The press reached the hold (it records); one that never did gives the recorder back (`take.cool`). */
  const activated = useSharedValue(false);
  /** Slid off: the trash stays where the clock was while the wave folds into it. */
  const binned = useSharedValue(0);

  const agent = agentId ? dir.agentById.get(agentId) : undefined;
  const surface = voiceSurface(c, glass);
  // The mic is the field's one filled circle while nothing is typed: the send button's fill and glyph color.
  const micFill = accent ?? c.ink;
  const micInk = accent ? TINT_TEXT : c.bg;
  // The agent's sky, deep inside and light at the ends; in the dark the light tone and a paler one. Ink without one.
  const tones: readonly [string, string] = (() => {
    if (!agent) return [c.ink, c.ink];
    const [light, deep] = gradientOf(agentLook(agent).color);
    return scheme === "dark" ? [light, mixHex(light, "#ffffff", 0.4)] : [deep, light];
  })();

  const hint = () => toast({ title: t("voice.holdToRecord"), icon: "mic" });
  // A drag that commits: the light haptic, with "Travado" landing.
  const lockNow = () => {
    haptics.light();
    take.lock();
  };
  const settle = (vx: number, vy: number) => {
    "worklet";
    if (reducedMotion) {
      x.value = withTiming(0, { duration: 150 });
      y.value = withTiming(0, { duration: 150 });
      scale.value = withTiming(1, { duration: 150 });
      return;
    }
    const spring = (velocity: number): WithSpringConfig => ({ duration: 300, dampingRatio: 0.9, velocity });
    x.value = withSpring(0, spring(vx));
    y.value = withSpring(0, spring(vy));
    scale.value = withSpring(1, { duration: 250, dampingRatio: 1 });
  };
  const pan = usePanGesture({
    activateAfterLongPress: HOLD_MS,
    hitSlop: MIC_SLOP,
    // The finger landed: the recorder gets ready during the hold, so the take starts with its haptic.
    onBegin: () => {
      "worklet";
      activated.value = false;
      binned.value = 0;
      scheduleOnRN(take.warm);
    },
    onActivate: () => {
      "worklet";
      activated.value = true;
      spent.value = false;
      scale.value = reducedMotion ? HELD : withSpring(HELD, { duration: 250, dampingRatio: 0.7 });
      scheduleOnRN(take.start);
    },
    onUpdate: (e) => {
      "worklet";
      if (spent.value) return;
      x.value = follow(e.translationX, CANCEL_X);
      y.value = follow(e.translationY, LOCK_Y);
      const intent = slideIntent(e.translationX, e.translationY);
      if (!intent) return;
      // Once, on the frame the line is crossed: the haptic lands with the change it announces.
      spent.value = true;
      settle(e.velocityX, e.velocityY);
      if (intent === "cancel") binned.value = 1;
      if (intent === "cancel") scheduleOnRN(take.cancel, true);
      else scheduleOnRN(lockNow);
    },
    onDeactivate: (e) => {
      "worklet";
      settle(e.velocityX, e.velocityY);
      if (spent.value) return;
      spent.value = true;
      // A flick toward a line from past half way is the same intent as reaching it.
      if (e.velocityY < -FLICK && e.translationY < LOCK_Y / 2) scheduleOnRN(lockNow);
      else if (e.velocityX < -FLICK && e.translationX < CANCEL_X / 2) {
        binned.value = 1;
        scheduleOnRN(take.cancel, true);
      } else scheduleOnRN(take.release);
    },
    onFinalize: () => {
      "worklet";
      if (!activated.value) scheduleOnRN(take.cool);
    },
  });
  const tap = useTapGesture({
    maxDuration: HOLD_MS - 20,
    hitSlop: MIC_SLOP,
    onDeactivate: () => {
      "worklet";
      scheduleOnRN(hint);
    },
  });
  const press = useExclusiveGestures(pan, tap);

  const micStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: x.value }, { translateY: y.value }, { scale: scale.value }],
  }));
  // The hint goes with the finger and fades as it nears the line; the capsule rises a little toward it.
  const hintStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: x.value * 0.6 }],
    opacity: 1 + x.value / 140,
  }));
  const lockStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: Math.max(glass ? -8 : -30, y.value * 0.4) }],
  }));
  // On the way to the cancel line the clock gives way to the trash, which stays once slid off.
  const clockStyle = useAnimatedStyle(() => ({ opacity: 1 - Math.max(towardTrash(x.value), binned.value) }));
  const trashStyle = useAnimatedStyle(() => ({ opacity: Math.max(towardTrash(x.value), binned.value) }));

  const scrubStart = useSharedValue(0);
  const scrubWidth = useSharedValue(0);
  const scrub = usePanGesture({
    enabled: take.phase === "paused",
    activeOffsetX: [-2, 2],
    onBegin: (e) => {
      "worklet";
      if (scrubWidth.value > 0) scrubStart.value = waveAt(e.x, scrubWidth.value);
      take.progress.value = scrubStart.value;
    },
    onUpdate: (e) => {
      "worklet";
      if (scrubWidth.value > 0) take.progress.value = waveAt(e.x, scrubWidth.value);
    },
    onFinalize: () => {
      "worklet";
      scheduleOnRN(take.scrub, take.progress.value);
    },
  });

  if (!enabled) return null;
  const { phase } = take;
  // Thrown away: what showed the take stays while its wave folds (the held field, or the bar as it was).
  const folding = phase === "discarding";
  const holding = phase === "hold" || (folding && take.foldFrom === "hold");
  const locked = phase === "locked" || (folding && take.foldFrom === "locked");
  const paused = phase === "paused" || (folding && take.foldFrom === "paused");
  const left = secondsLeft(take.seconds * 1000);
  const clock = left !== null && !paused ? t("voice.left", { seconds: left }) : voiceClock(take.seconds * 1000);

  const mic =
    locked || paused ? null : (
      <GestureDetector gesture={press}>
        <Animated.View
          accessible
          accessibilityRole="button"
          accessibilityLabel={t("voice.holdToRecord")}
          // The gestures' slop counts only for a touch that reaches this view: on iOS the view's own takes it there.
          hitSlop={MIC_SLOP}
          // The capsule's one filled circle, the one that acts, at rest and held alike (send takes its place once
          // words are typed).
          style={[styles.button, { backgroundColor: micFill }, micStyle]}
        >
          <View style={styles.center}>
            <Icon name="mic" size={GLYPH} color={micInk} />
          </View>
        </Animated.View>
      </GestureDetector>
    );

  const wave = (handle: boolean) => (
    <PixelWave
      inner={take.inner}
      edge={take.edge}
      progress={take.progress}
      tones={tones}
      off={withOpacity(c.faint, 0.45)}
      onWidth={take.setWidth}
      height={LIVE_WAVE}
      handle={handle}
      {...(handle ? {} : { fade: surface })}
    />
  );
  // The wave and the scrub on it, one piece for the held field and the bar; thrown away, it folds into the trash.
  const waveBox = (
    <GestureDetector gesture={scrub}>
      <Animated.View
        style={[styles.wave, styles.foldOrigin, folding && !reducedMotion ? FOLDED : OPEN]}
        onLayout={(e) => {
          scrubWidth.value = e.nativeEvent.layout.width;
        }}
      >
        {wave(paused)}
      </Animated.View>
    </GestureDetector>
  );
  // One control the mic's size, the glyph alone; its slop fills the capsule's height. The trash is the row's last.
  const control = (icon: "pause" | "play" | "mic" | "trash", label: string, onPress: () => void) => (
    <PressScale
      to={0.9}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={{
        top: INSET,
        bottom: INSET,
        left: icon === "trash" ? GAP / 2 : INSET,
        right: icon === "trash" ? INSET : GAP / 2,
      }}
      style={styles.button}
    >
      <View style={styles.center}>
        <Icon name={icon} size={GLYPH} color={icon === "trash" ? c.danger : icon === "pause" ? c.muted : c.ink2} />
      </View>
    </PressScale>
  );
  const trash = control("trash", t("voice.delete"), () => void take.cancel(true));
  // Paused and not listened to yet, the whole length alone; once played or scrubbed, where it is of the whole.
  const started = take.listening || take.seconds !== take.total;
  const pausedTime = started
    ? `${voiceClock(take.seconds * 1000)} / ${voiceClock(take.total * 1000)}`
    : voiceClock(take.total * 1000);

  const lockHint =
    holding && !folding ? (
      <>
        <Icon name="lock" size={14} color={c.muted} />
        <Text variant="footnote" tone="muted" numberOfLines={glass ? 2 : 1} style={glass && styles.guideText}>
          {t("mobile.voice.slideUpToLock")}
        </Text>
      </>
    ) : null;

  // The waveform and mic share the bottom line on glass even when a file makes the field taller.
  const overlay = holding ? (
    <Animated.View
      entering={reducedMotion ? undefined : FADE_IN}
      exiting={reducedMotion ? undefined : FADE_OUT}
      style={[styles.overlay, styles.overlayLive, surface ? { backgroundColor: surface } : styles.glassTake]}
    >
      {folding || glass ? null : (
        <Animated.View
          entering={reducedMotion ? undefined : RISE_IN}
          exiting={reducedMotion ? undefined : FADE_OUT}
          style={styles.lock}
          pointerEvents="none"
        >
          <Animated.View style={lockStyle}>
            {/* The blur on iOS, over whatever passes behind it. */}
            <Glass interactive={false} style={styles.capsule} intensity={50}>
              {lockHint}
            </Glass>
          </Animated.View>
        </Animated.View>
      )}
      {agent ? (
        <View style={styles.face} pointerEvents="none">
          <Face who={{ type: "agent", id: agent.id }} size={22} framed={false} mode="run" />
        </View>
      ) : null}
      <View style={styles.clockBox}>
        <Animated.View style={clockStyle}>
          <Text
            variant="subhead"
            tone="muted"
            numberOfLines={1}
            style={[styles.time, left !== null && { color: c.danger }]}
          >
            {clock}
          </Text>
        </Animated.View>
        <Animated.View style={[styles.trash, trashStyle]} pointerEvents="none">
          <Icon name="trash" size={20} color={c.danger} />
        </Animated.View>
      </View>
      {waveBox}
    </Animated.View>
  ) : null;

  // Hands free or paused: the bar in the field's capsule, on the ruler above.
  const bar = locked ? (
    <>
      <Text
        variant="subhead"
        tone="muted"
        numberOfLines={1}
        style={[styles.time, styles.timeLead, left !== null && { color: c.danger }]}
      >
        {clock}
      </Text>
      <View style={styles.gapWide} />
      {waveBox}
      <View style={styles.gapWide} />
      {control("pause", t("voice.pause"), () => void take.pause())}
      <View style={styles.gap} />
      {trash}
    </>
  ) : paused ? (
    <>
      {control(
        take.listening ? "pause" : "play",
        take.listening ? t("voice.stop") : t("voice.listen"),
        () => void take.listen(),
      )}
      <View style={styles.gapWide} />
      {waveBox}
      <View style={styles.gapWide} />
      <Text
        variant="subhead"
        tone="muted"
        numberOfLines={1}
        maxFontSizeMultiplier={CHROME_MAX_SCALE}
        style={styles.time}
      >
        {pausedTime}
      </Text>
      <View style={styles.gap} />
      {take.total * 1000 < VOICE_MAX_MS ? (
        <>
          {control("mic", t("voice.resume"), () => void take.resume())}
          <View style={styles.gap} />
        </>
      ) : null}
      {trash}
    </>
  ) : null;

  const above = folding ? null : holding ? (
    <Animated.View
      entering={reducedMotion ? undefined : RISE_IN}
      exiting={reducedMotion ? undefined : FADE_OUT}
      style={glass && styles.guides}
      pointerEvents="none"
    >
      <Animated.View style={[styles.hint, glass ? styles.guide : styles.hintInset, hintStyle]}>
        <View style={styles.chev}>
          <Icon name="chev" size={13} color={glass ? c.muted : c.faint} />
        </View>
        <Text
          variant="footnote"
          tone={glass ? "muted" : "faint"}
          numberOfLines={glass ? 2 : 1}
          style={glass && styles.guideText}
        >
          {t("mobile.voice.slideToCancel")}
        </Text>
      </Animated.View>
      {glass ? <Animated.View style={[styles.hint, styles.guide, lockStyle]}>{lockHint}</Animated.View> : null}
    </Animated.View>
  ) : locked ? (
    <Animated.View
      entering={reducedMotion ? undefined : RISE_IN}
      exiting={reducedMotion ? undefined : FADE_OUT}
      style={styles.line}
      pointerEvents="none"
      accessibilityLiveRegion="polite"
    >
      <Glass interactive={false} style={styles.lineGlass} intensity={50}>
        <View style={[styles.dot, { backgroundColor: c.danger }]} />
        <Text variant="footnote" numberOfLines={1} style={styles.lineText}>
          <Text variant="footnote" style={styles.lineBold}>
            {t("mobile.voice.recording")}
          </Text>
          {` · ${clock}`}
        </Text>
      </Glass>
      <Animated.View
        entering={reducedMotion ? undefined : CLICK_IN}
        style={[styles.capsule, styles.capsuleInk, { backgroundColor: c.ink }]}
      >
        <Icon name="lock" size={14} color={c.bg} />
        <Text variant="footnote" numberOfLines={1} style={{ color: c.bg }}>
          {t("mobile.voice.locked")}
        </Text>
      </Animated.View>
    </Animated.View>
  ) : null;

  return {
    mic,
    overlay,
    bar,
    send: (locked || paused) && !folding ? take.send : null,
    above,
    // Sent, the field is plain already while the recorder closes behind it.
    active: phase !== "idle" && phase !== "sending",
    nope: take.nope,
  };
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  button: { width: MIC, height: MIC, borderRadius: MIC / 2 },
  overlay: {
    ...StyleSheet.absoluteFill,
    borderRadius: LEAD / 2,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  // Held: the text starts where the field's words do (14); the mic's slot (its inset and size) and a 12 gap stay free at
  // the end.
  overlayLive: { paddingLeft: 14, paddingRight: INSET + MIC + 12 },
  glassTake: { top: "auto", height: LEAD },
  face: { width: 22, height: 22 },
  time: { flexShrink: 0, fontVariant: ["tabular-nums"] },
  // The clock and the trash that takes its place on the way to the cancel line, at its start.
  clockBox: { flexShrink: 0, justifyContent: "center" },
  trash: { position: "absolute", left: 0 },
  foldOrigin: { transformOrigin: "left center" },
  // In the bar, the clock starts 14 from the capsule's edge, as the field's words: its inset and the rest.
  timeLead: { marginLeft: 14 - INSET },
  gap: { width: GAP },
  gapWide: { width: 12 },
  wave: { flex: 1, minWidth: 0, height: LIVE_WAVE, flexDirection: "row", alignItems: "center" },
  // Above the field's right end, over the microphone.
  lock: { position: "absolute", right: 0, bottom: LEAD + 16 },
  capsule: {
    height: 32,
    borderRadius: 16,
    paddingLeft: 8,
    paddingRight: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  capsuleInk: { flexShrink: 0 },
  // On glass, both hints fit in one row above the wave, outside the way back to the latest messages.
  guides: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingVertical: 8,
    gap: 12,
  },
  guide: { flexShrink: 1, gap: 4 },
  guideText: { flexShrink: 1 },
  hint: { flexDirection: "row", alignItems: "center", gap: 2, minHeight: 20 },
  // On a solid field the cancel hint starts where the field's text starts.
  hintInset: {
    paddingLeft: FIELD_COLUMNS.inset + FIELD_COLUMNS.button + FIELD_COLUMNS.gap,
    paddingBottom: 8,
  },
  chev: { transform: [{ rotate: "90deg" }] },
  line: { flexDirection: "row", alignItems: "center", gap: 8, paddingBottom: 8 },
  lineGlass: {
    flex: 1,
    minWidth: 0,
    height: 32,
    borderRadius: 16,
    paddingHorizontal: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  dot: { width: 8, height: 8, borderRadius: 4 },
  lineText: { flex: 1, minWidth: 0, fontVariant: ["tabular-nums"] },
  lineBold: { fontWeight: "600" },
});
