import type { Message } from "@agenteschat/client";
import { voiceAudioGone, voiceAudioUrl, voiceClock, voiceExpired, voiceOf } from "@agenteschat/client/lib/voice";
import { steadyClock } from "@agenteschat/ui/voice/bars";
import { Skia, type SkPath } from "@shopify/react-native-skia";
import type { AudioSource } from "expo-audio";
import { LinearGradient } from "expo-linear-gradient";
import { memo, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { GestureDetector, useExclusiveGestures, usePanGesture, useTapGesture } from "react-native-gesture-handler";
import { useSharedValue } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { inCall } from "@/lib/audio-mode";
import { appHeaders, authedFetch, lastCookie } from "@/lib/auth";
import { reportError } from "@/lib/error-reports";
import { serverUrl } from "@/lib/server";
import { Icon, Pressable, PressScale, Text, TOUCH, useToast } from "@/ui";
import { BUBBLE_X, SPACE } from "@/ui/rhythm";
import { CHAT_TEXT_MAX_SCALE } from "../chat/logic";
import { useRowLook } from "../chat/look";
import { useRowDirectory } from "../chat/row-data";
import { withOpacity } from "../chat/turn";
import { useColors, useOrgId } from "../shared/hooks";
import { nextSpeed, spokenWords, voiceTones, waveAt } from "./logic";
import {
  lengthOf,
  type NowPlaying,
  placeOf,
  playingId,
  seekPlayback,
  setPlaybackSpeed,
  startingId,
  startPlayback,
  stopPlayback,
  subscribePlace,
  subscribePlayback,
} from "./playback";
import { setVoiceSpeed, subscribeVoiceSpeed, voiceSpeed } from "./speed";
import { PixelWave, wavePaths } from "./VoiceBars";

/** Six rows of the sky's cells: the wave the take was recorded with, the app's own. */
const WAVE = 24;
/** A column's top and bottom cells in a half tone of the column's, so it reads round, as the agents' sky. */
const ENDS = 0.55;
/** The speed chip, as the web's: one width for 1×, 1,5× and 2×, so nothing beside it moves as the speed goes round. */
const SPEED_H = 22;
const SPEED_W = 36;
/** The play button: big enough to hit at a glance, its glyph filled. */
const PLAY = 36;
/** Between the play button, the wave, the clock and the speed. */
const ROW_GAP = 12;
/** The list recycles rows: what a clip learnt lives outside them (where a clip stands: `placeOf`). */
const expired = new Set<string>();
/** A voice message's words show this many lines until their chevron opens them (the web's `.ac-voice__words`). */
const WORDS_FOLD = 3;
/** How much of what is behind them the folded words' last line ends in (the web's mask ends at 0.2 of the words). */
const FADE_END = 0.8;
/** The chevron's width beside the words. */
const CHEV_W = 24;

/** My bubble of a color of my own (`bubbleInk`): its words' color, and its fill, the play key's glyph. */
export interface OwnBubble {
  ink: string;
  fill: string;
}

/** The wave's path until it is measured: one, made the first time a player shows, for all of them (never changed). */
let blank: SkPath | null = null;
const blankPath = (): SkPath => {
  blank ??= Skia.Path.Make();
  return blank;
};

/** The speed's number as each language writes it, made once per language (not on each player's mount). */
const speedFormats = new Map<string, Intl.NumberFormat>();
function speedFormatOf(locale: string): Intl.NumberFormat {
  let format = speedFormats.get(locale);
  if (!format) {
    format = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
    speedFormats.set(locale, format);
  }
  return format;
}

/**
 * A voice message: the audio is the message, its words whole under the wave in the same card (ADR 0100, addendum of
 * 2026-12-14), in the message's own size, line and ink, and nowhere else. A recording the server no longer keeps stays
 * as a dimmed wave with its words.
 */
export const VoiceMessage = memo(function VoiceMessage({
  message,
  bare = false,
  under = false,
  tone,
  own,
  behind,
}: {
  message: Message;
  /** Inside the message's bubble (Bolhas, my own row): the bubble is its card, the player and its words its lines. */
  bare?: boolean;
  /** In a bubble, under what stands over it there (the words typed beside it, a quote): 4 under it. */
  under?: boolean;
  /** What it has played, in who said it: their name's color over the bubble. Ink when not given. */
  tone?: string;
  /** On my bubble of a color of my own: the bubble's words' color for the key, the wave, the clock and the words. */
  own?: OwnBubble | undefined;
  /** In a bubble: its colours, bottom layer first, so the folded words' last line fades into exactly what is there. */
  behind?: readonly string[];
}) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const dir = useRowDirectory();
  const look = useRowLook();
  const voice = voiceOf(message.meta);
  const words = useMemo(() => spokenWords(message), [message]);
  // On the Lock Screen and in the notification: who said it, as a voice note.
  const nowPlaying = { title: dir.nameOf(message.author), artist: t("mobile.voice.nowPlaying") };
  if (!voice) return null;
  const url = voiceAudioUrl(orgId, voice.clipId, serverUrl());
  return (
    <VoiceClip
      clipId={voice.clipId}
      // Read at the press: the session's cookie as it is then.
      source={() => ({ uri: url, headers: appHeaders(lastCookie()) })}
      peaks={voice.peaks}
      durationMs={voice.durationMs}
      words={words}
      sending={Boolean(message.local)}
      expiredAtStart={voiceExpired(voice)}
      isGone={() => voiceAudioGone(url, authedFetch as typeof fetch)}
      bare={bare}
      under={under}
      text={look.text}
      nowPlaying={nowPlaying}
      {...(tone ? { tone } : {})}
      {...(own ? { own } : {})}
      {...(behind ? { behind } : {})}
    />
  );
});

/**
 * The player of a sound, as a voice message draws it: play, the wave (a tap or a drag moves through it), the clock and
 * the speed every voice shares, with its words whole under it when it has some. An audio file plays in it too
 * (`FileVoice`).
 */
export function VoiceClip({
  clipId,
  source,
  peaks,
  durationMs: givenMs,
  words = null,
  sending = false,
  expiredAtStart = false,
  isGone,
  onFailed,
  bare = false,
  under = false,
  text = null,
  nowPlaying,
  tone,
  own,
  behind,
}: {
  /** The playback's id: one sound plays at a time, and each keeps its place. */
  clipId: string;
  source: () => AudioSource;
  peaks: readonly number[];
  /** 0 when not known yet: the player's own, once it has loaded. */
  durationMs: number;
  words?: string | null;
  sending?: boolean;
  expiredAtStart?: boolean;
  /** Asked when it fails: true when the server no longer keeps it (it dims). */
  isGone?: () => Promise<boolean>;
  /** Given: a sound that can't play hands its place back instead of offering to try again. */
  onFailed?: () => void;
  /** Inside a bubble: no card of its own, the player 8 from the bubble's sides, the words on its words' edge. */
  bare?: boolean;
  /** In a bubble, under what stands over it there: 4 under it. */
  under?: boolean;
  /** The conversation's words (`RowLook.text`): the words take their size and line. */
  text?: { fontSize: number; lineHeight: number } | null;
  /** What the system shows while it plays (the Lock Screen, the notification): who said it, or the file's name. */
  nowPlaying?: NowPlaying;
  /** What it has played, and its handle: who said it (`VoiceMessage`'s `tone`), ink when not given. */
  tone?: string;
  /** On my bubble of a color of my own (`VoiceMessage`'s `own`). */
  own?: OwnBubble;
  /** What is behind the words, bottom layer first (`VoiceMessage`'s `behind`); the card's own colour without it. */
  behind?: readonly string[];
}) {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const c = useColors();
  const learnt = useSyncExternalStore(subscribePlayback, () => lengthOf(clipId));
  const durationMs = givenMs > 0 ? givenMs : learnt;
  const playing = useSyncExternalStore(subscribePlayback, playingId) === clipId;
  // Asked to play and not moving yet: the button spins from the tap on.
  const starting = useSyncExternalStore(subscribePlayback, startingId) === clipId;
  const progress = useSharedValue(placeOf(clipId));
  // A finger on the wave: what the player says meanwhile doesn't move it (the two fought over the handle).
  const scrubbing = useSharedValue(false);
  // Until it is measured, an empty wave: one path for every player, never two made on each render to be dropped.
  const inner = useSharedValue(blankPath());
  const edge = useSharedValue(blankPath());
  const [width, setWidth] = useState(0);
  // The clock, from the clip's place read whole once a second: its length while it has no place.
  const second = useSyncExternalStore(subscribePlace, () => {
    const at = placeOf(clipId);
    return at > 0 ? Math.floor((at * durationMs) / 1000) : -1;
  });
  const time = second < 0 ? durationMs : second * 1000;
  const rate = useSyncExternalStore(subscribeVoiceSpeed, voiceSpeed);
  const [gone, setGone] = useState(() => expired.has(clipId) || expiredAtStart);
  const [broken, setBroken] = useState(false);
  const [open, setOpen] = useState(false);
  const [lines, setLines] = useState(0);
  // The words' last line's height, for the fade over it and the chevron beside it.
  const [line, setLine] = useState(0);
  const cut = Boolean(words) && lines > WORDS_FOLD;

  // A recycled row takes on another message.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the row shows another recording
  useEffect(() => {
    setGone(expired.has(clipId) || expiredAtStart);
    setBroken(false);
    setOpen(false);
    setLines(0);
  }, [clipId]);
  // The wave follows its clip's place on every tick without a render (the UI thread draws it), from wherever it stands
  // as the row is drawn (a clip that kept playing while its row was away included); never under a scrubbing finger.
  useEffect(() => {
    progress.value = placeOf(clipId);
    return subscribePlace((id) => {
      if (id !== clipId || scrubbing.value) return;
      progress.value = placeOf(clipId);
    });
  }, [clipId, progress, scrubbing]);
  // A speed picked on any row, or while this one was still starting, reaches it where it plays.
  useEffect(() => {
    if (playing) setPlaybackSpeed(clipId, rate);
  }, [playing, rate, clipId]);
  useEffect(() => {
    if (width <= 0) return;
    const wave = wavePaths(peaks, width, WAVE, false, true);
    inner.value = wave.inner;
    edge.value = wave.edge;
  }, [width, peaks, inner, edge]);

  const lose = () => {
    expired.add(clipId);
    setGone(true);
    seekPlayback(clipId, 0);
  };
  const toggle = () => {
    // Playing, or still starting: a tap stops it.
    if (playing || starting) {
      stopPlayback();
      return;
    }
    // A call holds the speaker: the message plays once it ends.
    if (inCall()) {
      toast({ title: t("mobile.phoneCall.voiceNoteWaits"), icon: "x" });
      return;
    }
    setBroken(false);
    // It plays at once; only a player that failed asks the server why (a player says nothing of it): a recording the
    // server no longer keeps dims, anything else offers to try again (or hands its place back, `onFailed`).
    const failed = (reason?: unknown) => {
      // What the player said (or what threw), kept for a sound that should have played: a phone where clips don't play
      // says why in the error reports. A recording past its retention is no failure.
      const report = () =>
        reportError(
          new Error(`Voice playback failed: ${reason instanceof Error ? reason.message : String(reason ?? "")}`),
          {
            where: "voice.playback",
          },
        );
      if (onFailed) {
        report();
        onFailed();
        return;
      }
      void (isGone?.() ?? Promise.resolve(false)).then((yes) => {
        if (yes) lose();
        else {
          report();
          setBroken(true);
        }
      });
    };
    void startPlayback({
      id: clipId,
      source: source(),
      durationMs,
      from: placeOf(clipId),
      speed: voiceSpeed(),
      onError: failed,
      ...(nowPlaying ? { nowPlaying } : {}),
    }).catch(failed);
  };
  const seek = (at: number) => seekPlayback(clipId, at);
  // The finger let go (`at`: where, null when the scrub was taken away): the player goes there, then the wave follows
  // the player again.
  const endScrub = (at: number | null) => {
    if (at !== null) seekPlayback(clipId, at);
    scrubbing.value = false;
    if (at === null) progress.value = placeOf(clipId);
  };
  const cycle = () => setVoiceSpeed(nextSpeed(rate));

  const canPlay = !sending && !gone;
  const pan = usePanGesture({
    enabled: canPlay,
    // Sideways, and only once the finger clearly means it: a move up or down first fails it and the list scrolls.
    activeOffsetX: [-10, 10],
    failOffsetY: [-6, 6],
    onActivate: (e) => {
      "worklet";
      scrubbing.value = true;
      if (width > 0) progress.value = waveAt(e.x, width);
    },
    onUpdate: (e) => {
      "worklet";
      if (width > 0) progress.value = waveAt(e.x, width);
    },
    onDeactivate: (e) => {
      "worklet";
      if (e.canceled) {
        scheduleOnRN(endScrub, null);
        return;
      }
      // Where the finger let go, not the last frame drawn before it.
      const at = width > 0 ? waveAt(e.x, width) : progress.value;
      progress.value = at;
      scheduleOnRN(endScrub, at);
    },
  });
  const tap = useTapGesture({
    enabled: canPlay,
    onDeactivate: (e) => {
      "worklet";
      if (e.canceled || width <= 0) return;
      const at = waveAt(e.x, width);
      progress.value = at;
      scheduleOnRN(seek, at);
    },
  });
  const scrub = useExclusiveGestures(pan, tap);

  // The speed as the language writes it ("1,5×" in Portuguese).
  const speedFormat = speedFormatOf(i18n.language);
  // The played part in who said it, the rest quiet; a column's ends in a half tone of each. On my bubble of a color of
  // my own, its words' color, as what the bubble says.
  const played = tone ?? own?.ink ?? c.ink;
  const tones = own ? voiceTones(own.fill, own.ink) : null;
  const off = gone ? c.line2 : (tones?.wave ?? c.faint);
  const quiet = tones ? { color: tones.clock } : null;
  return (
    <View style={styles.box}>
      <View style={bare ? styles.bare : [styles.card, { backgroundColor: c.raised, borderColor: c.line }]}>
        <View style={[styles.player, bare && styles.barePlayer, bare && under && styles.under]}>
          {gone ? null : (
            <PressScale
              to={0.92}
              disabled={!canPlay}
              onPress={toggle}
              accessibilityRole="button"
              accessibilityLabel={playing || starting ? t("voice.stop") : t("voice.play")}
              accessibilityState={{ busy: starting }}
              // 36 drawn, the 44 a finger needs.
              hitSlop={(TOUCH - PLAY) / 2}
              style={[styles.play, { backgroundColor: canPlay ? (own?.ink ?? c.ink) : c.sunken }]}
            >
              <View style={styles.center}>
                {starting ? (
                  <ActivityIndicator size="small" color={own?.fill ?? c.bg} />
                ) : (
                  // The filled glyphs (a line one read thin); play a touch right, where its weight sits.
                  <View style={playing ? null : styles.playNudge}>
                    <Icon
                      name={playing ? "pause" : "play"}
                      size={17}
                      filled
                      color={canPlay ? (own?.fill ?? c.bg) : c.muted}
                    />
                  </View>
                )}
              </View>
            </PressScale>
          )}
          <GestureDetector gesture={scrub}>
            <View style={[styles.wave, gone && styles.dim]} accessible={false}>
              <PixelWave
                inner={inner}
                edge={edge}
                progress={progress}
                tones={[played, withOpacity(played, ENDS)]}
                off={off}
                offEdge={withOpacity(off, ENDS)}
                onWidth={setWidth}
                height={WAVE}
                handle={!gone}
              />
            </View>
          </GestureDetector>
          {gone ? (
            <Text variant="caption" tone="faint" numberOfLines={1} style={quiet}>
              {t("voice.expired")}
            </Text>
          ) : (
            <Text variant="footnote" tone="muted" style={[styles.time, quiet]}>
              {steadyClock(voiceClock(time), voiceClock(durationMs))}
            </Text>
          )}
          {canPlay ? (
            // The kit's press, as the play button beside it: the chip eases down under the finger.
            <PressScale
              to={0.92}
              onPress={cycle}
              accessibilityRole="button"
              accessibilityLabel={t("voice.speed")}
              accessibilityValue={{ text: `${speedFormat.format(rate)}×` }}
              // 22 drawn, the 44 a finger needs.
              hitSlop={(TOUCH - SPEED_H) / 2}
              style={[styles.speed, { backgroundColor: own ? withOpacity(own.ink, 0.12) : c.plate }]}
              contentStyle={styles.speedIn}
            >
              <Text variant="caption" tone="muted" style={[styles.speedText, quiet]}>
                {`${speedFormat.format(rate)}×`}
              </Text>
            </PressScale>
          ) : null}
        </View>
        {words ? (
          // As the message's words: their size, line and ink (on my bubble, its words' color), as wide as the wave,
          // folded to their first lines, the last fading out, with one chevron at their right when there are more. The
          // twin, unseen and unfolded, counts the lines at this width: a folded text reports only what it shows on
          // Android.
          <View style={[styles.said, bare ? null : styles.words]}>
            <View style={styles.saidWords}>
              <Text
                variant="body"
                tone={text ? "ink2" : "ink"}
                selectable={false}
                numberOfLines={open ? undefined : WORDS_FOLD}
                style={[text, own ? { color: own.ink } : null]}
                {...(text ? { maxFontSizeMultiplier: CHAT_TEXT_MAX_SCALE } : {})}
              >
                {words}
              </Text>
              <Text
                variant="body"
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
                onTextLayout={(e) => {
                  setLines(e.nativeEvent.lines.length);
                  setLine(e.nativeEvent.lines[0]?.height ?? 0);
                }}
                style={[text, styles.twin]}
                {...(text ? { maxFontSizeMultiplier: CHAT_TEXT_MAX_SCALE } : {})}
              >
                {words}
              </Text>
              {cut && !open && line > 0
                ? (behind ?? (bare ? [] : [c.raised])).map((color, i) => (
                    <LinearGradient
                      // biome-ignore lint/suspicious/noArrayIndexKey: the layers behind one text, in order
                      key={i}
                      pointerEvents="none"
                      colors={[withOpacity(color, 0), withOpacity(color, FADE_END)]}
                      style={[styles.fade, { height: line }]}
                    />
                  ))
                : null}
            </View>
            {cut ? (
              // One chevron, its name for the screen reader; 16 drawn on the last line, the 44 a finger needs.
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={open ? t("folded.less") : t("channel.long.more")}
                accessibilityState={{ expanded: open }}
                hitSlop={{
                  top: Math.max(0, (TOUCH - (line || CHEV_W)) / 2),
                  bottom: Math.max(0, (TOUCH - (line || CHEV_W)) / 2),
                  left: (TOUCH - CHEV_W) / 2,
                  right: (TOUCH - CHEV_W) / 2,
                }}
                onPress={() => setOpen(!open)}
                style={({ pressed }) => [styles.chev, { height: line || CHEV_W }, pressed && styles.pressed]}
              >
                <View style={open ? styles.flip : undefined}>
                  <Icon name="chev" size={16} color={own?.ink ?? c.ink2} />
                </View>
              </Pressable>
            ) : null}
          </View>
        ) : null}
      </View>
      {broken ? (
        // Like a message that didn't go (MessageRow): why, then the way out.
        <Pressable
          onPress={toggle}
          accessibilityRole="button"
          hitSlop={14}
          style={({ pressed }) => pressed && styles.pressed}
        >
          <Text variant="caption" tone="danger">
            {t("voice.cantPlay")}
          </Text>
          <Text variant="caption" tone="ink" style={styles.retry}>
            {t("common.retry")}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/** A voice note's widest: the chat's cards' width on a phone. */
export const VOICE_MAX_W = 320;

const styles = StyleSheet.create({
  // As wide as the column gives it, up to the chat's card width: the wave spreads over it (a wave has no width of its
  // own, so a box sized by its content left a few columns of it).
  box: { gap: 6, width: "100%", maxWidth: VOICE_MAX_W },
  // The chat's card (files, tools, media): 14 round, the conversation's corner cut at the top left; the web's voice
  // card's room inside.
  card: {
    gap: SPACE[1],
    paddingVertical: 8,
    paddingLeft: 10,
    paddingRight: 14,
    borderTopLeftRadius: 6,
    borderTopRightRadius: 14,
    borderBottomRightRadius: 14,
    borderBottomLeftRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
  },
  // In a bubble: the bubble's own room and fill around it, the words 4 under the player as in the card.
  bare: { gap: SPACE[1] },
  // The play key and the speed's plate as far from the bubble's sides as from its top (8).
  barePlayer: { marginHorizontal: -(BUBBLE_X - SPACE[2]) },
  under: { marginTop: SPACE[1] },
  player: { flexDirection: "row", alignItems: "center", gap: ROW_GAP, minHeight: PLAY },
  play: { width: PLAY, height: PLAY, borderRadius: PLAY / 2 },
  playNudge: { marginLeft: 2 },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  wave: { flex: 1, minWidth: 0, height: WAVE, flexDirection: "row" },
  dim: { opacity: 0.5, marginLeft: 6 },
  time: { minWidth: 30, textAlign: "right", fontVariant: ["tabular-nums"] },
  speed: { width: SPEED_W, height: SPEED_H, borderRadius: 6 },
  speedIn: { alignItems: "center", justifyContent: "center" },
  speedText: { fontVariant: ["tabular-nums"], fontWeight: "700" },
  pressed: { opacity: 0.6 },
  twin: { position: "absolute", left: 0, right: 0, top: 0, opacity: 0 },
  said: { flexDirection: "row", alignItems: "flex-end", gap: SPACE[1] },
  saidWords: { flex: 1, minWidth: 0 },
  fade: { position: "absolute", left: 0, right: 0, bottom: 0 },
  chev: { width: CHEV_W, alignItems: "center", justifyContent: "center" },
  flip: { transform: [{ rotate: "180deg" }] },
  retry: { fontWeight: "600", textDecorationLine: "underline" },
  // On the card's words' edge, as far in as its other side (14).
  words: { paddingLeft: SPACE[1] },
});
