import { BoundedMap } from "@agenteschat/ui/bounded-map";
import { useEventListener } from "expo";
import { Image } from "expo-image";
import { LinearGradient } from "expo-linear-gradient";
import { useIsFocused } from "expo-router";
import {
  createVideoPlayer,
  type VideoPlayer as Player,
  useVideoPlayer,
  type VideoThumbnail,
  VideoView,
} from "expo-video";
import {
  type MutableRefObject,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import {
  AccessibilityInfo,
  ActivityIndicator,
  PixelRatio,
  Pressable,
  Text as RNText,
  StyleSheet,
  View,
} from "react-native";
import Animated, { Easing, useSharedValue, withTiming } from "react-native-reanimated";
import { reportError } from "@/lib/error-reports";
import { useScreenReaderOn } from "@/lib/screen-reader";
import { INACTIVE_GRACE_MS, useAppActive } from "@/lib/useAppActive";
import { CHROME_MAX_SCALE, Glass, Icon, PressScale, TOUCH } from "@/ui";
import { useMessageCardCorners } from "../chat/look";
import { playableNow, type TileLink } from "../lightbox/link";
import { lightboxKey, openMedia, useMediaFrom } from "../lightbox/open";
import { useLightboxTile } from "../lightbox/store";
import { BUBBLE_RADIUS } from "../shared/bubble-part";
import { useColors } from "../shared/hooks";
import { onVoiceStarts, stopPlayback } from "../voice/playback";
import { type FileRef, stillAt, videoClock, videoHeight } from "./logic";
import { ControlsFade, VideoBar } from "./VideoBar";
import {
  BAR_REST_MS,
  canSeek,
  controlsRest,
  ENDED_REST_MS,
  firstPhase,
  fractionOf,
  phaseOnPlaying,
  resumeAt,
  secondClock,
  TIME_EVERY_S,
  type VideoMoment,
  type VideoPhase,
  type VideoVariant,
  videoTap,
} from "./video-controls";

/**
 * Android draws a video on a SurfaceView by default, a window of its own that ignores the rounded corners it sits in
 * and lags behind a moving or shrinking parent (the viewer's pull to close); a TextureView is drawn with the views
 * around it. iOS ignores the prop.
 */
const SURFACE = "textureView";

/**
 * A video in a message or on its way up is a still: its first frame and its length, read once per file (`id@version`,
 * or the phone's own file) by a player that lives only for that and is released at once. A live player per row held a
 * decoder and a stream for as long as the row was mounted, and Android has only a few decoders: past them a video that
 * plays fine failed and became its file's card. A player stays only while a video plays, one at a time (`takeSeat`):
 * the viewer's (`ViewerVideo`), or a tile's once play is tapped on it (`LiveVideo`).
 */
interface Still {
  /** The first frame as a native image (expo-image draws it); null when it couldn't be read. */
  frame: VideoThumbnail | null;
  /** Its length in seconds, 0 when unknown. */
  duration: number;
  /** This phone can't open it at all (a format it lacks, a file it can't read). */
  failed: boolean;
}

/** The stills read in this run, the latest 24: each holds a frame's pixels, so a long conversation reads old ones again. */
const stills = new BoundedMap<string, Still>(24);
const reading = new Map<string, Promise<Still>>();
/** A still's frame, in pixels across: a message's widest picture (300 points) on this screen. */
const STILL_PIXELS = Math.round(300 * Math.min(PixelRatio.get(), 3));
/** Playing this long with no first frame announced, the cover goes anyway (and it is reported). */
const COVER_MAX_MS = 1500;
/** Opening a video and decoding its cover each get a bounded turn. A slow open can't use up the cover's time. */
const STILL_WAIT_MS = 20_000;
/** Two read at a time: a conversation of videos never opens a decoder per video at once. */
const STILLS_AT_ONCE = 2;
let readingNow = 0;
const queued: (() => void)[] = [];
function takeTurn(): Promise<void> {
  if (readingNow < STILLS_AT_ONCE) {
    readingNow++;
    return Promise.resolve();
  }
  return new Promise((go) => {
    queued.push(go);
  });
}
function endTurn() {
  const next = queued.shift();
  // The turn goes straight to the next in line, so a new reader never slips in ahead of it.
  if (next) next();
  else readingNow--;
}

type StillSource = { uri: string; headers?: Record<string, string> };

/**
 * One still, read by a silent player released as soon as its frame and length are in. `kept`: remembered for the run; a
 * failure or a wait that ran out isn't, so the row tries again when it comes back, as a player of its own did.
 */
function readOnce(source: StillSource): Promise<Still & { kept: boolean }> {
  return new Promise((resolve) => {
    const player = silentPlayer(source);
    if (!player) {
      resolve({ frame: null, duration: 0, failed: true, kept: false });
      return;
    }
    let loaded = false;
    let done = false;
    const finish = (still: Still & { kept: boolean }) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      for (const s of subscriptions) s.remove();
      try {
        player.release();
      } catch {
        // Already released.
      }
      resolve(still);
    };
    const timeout = (duration: number) =>
      setTimeout(() => finish({ frame: null, duration, failed: false, kept: false }), STILL_WAIT_MS);
    let timer = timeout(0);
    const subscriptions = [
      player.addListener("sourceLoad", ({ duration }) => {
        if (done || loaded) return;
        loaded = true;
        clearTimeout(timer);
        timer = timeout(duration);
        // A moment into it (`stillAt`): its first frame is often black.
        player.generateThumbnailsAsync([stillAt(duration)], { maxWidth: STILL_PIXELS }).then(
          ([frame]) => finish({ frame: frame ?? null, duration, failed: false, kept: true }),
          () => finish({ frame: null, duration, failed: false, kept: true }),
        );
      }),
      // Only before it loaded: the file itself can't be opened here. Past that, it plays in the viewer.
      player.addListener("statusChange", ({ status }) => {
        if (status === "error" && !loaded) finish({ frame: null, duration: 0, failed: true, kept: false });
      }),
    ];
  });
}

/** A muted player that never plays, or null when this phone can't make one for the file. */
function silentPlayer(source: StillSource): Player | null {
  try {
    const player = createVideoPlayer(source);
    player.muted = true;
    return player;
  } catch {
    return null;
  }
}

function readStill(key: string, source: StillSource): Promise<Still> {
  const pending = reading.get(key);
  if (pending) return pending;
  const run = takeTurn()
    .then(() => readOnce(source))
    .then(({ kept, ...still }) => {
      if (kept) stills.set(key, still);
      return still;
    })
    .finally(() => {
      endTurn();
      reading.delete(key);
    });
  reading.set(key, run);
  return run;
}

/** The cover a message showed for a video (`stills`), for the viewer to open on: null when none was read yet. */
export const keptStill = (key: string): VideoThumbnail | null => stills.get(key)?.frame ?? null;

/**
 * A video's still by its key (`stills`), read once; undefined while it is read, and while there is no `source` yet (a
 * Drive card's link, read once the card is in sight): a still kept in this run shows without one.
 */
export function useStill(key: string, source: StillSource | null): Still | undefined {
  const [still, setStill] = useState(() => stills.get(key));
  // The link the still is read from: one per key (a message's video reads its link once), never a reason to read again.
  const from = useRef(source);
  from.current = source;
  const ready = source !== null;
  useEffect(() => {
    const kept = stills.get(key);
    if (kept) {
      setStill(kept);
      return;
    }
    setStill(undefined);
    const at = from.current;
    if (!ready || !at) return;
    let live = true;
    void readStill(key, at).then((s) => {
      if (live) setStill(s);
    });
    return () => {
      live = false;
    };
  }, [key, ready]);
  return still;
}

/**
 * One video at a time, in a message or in the viewer: the one in the seat is the only live player. Taking it, the one
 * before gives way (a tile lets its player go, its still and its moment staying; the viewer pauses); a voice message
 * starting makes it give way too (`onVoiceStarts`), and a video starting to play stops a voice message.
 */
let seat: (() => void) | null = null;
function takeSeat(giveWay: () => void) {
  const before = seat;
  seat = giveWay;
  if (before && before !== giveWay) before();
}
function claim(giveWay: () => void) {
  takeSeat(giveWay);
  stopPlayback();
}
function leaveSeat(giveWay: () => void) {
  if (seat === giveWay) seat = null;
}
function giveWayToVoice() {
  seat?.();
}
onVoiceStarts(giveWayToVoice);

/** The timeline glides from one report of the player to the next (`TIME_EVERY_S`), on the UI thread. */
const GLIDE = { duration: TIME_EVERY_S * 1000, easing: Easing.linear };
/** After a seek, reports from before it (still on their way) are let pass for this long, unless they are near it. */
const SEEK_WAIT_MS = 1000;
const SEEK_NEAR_S = 1;
/** The shade behind a tile's controls, top to bottom: under the corner button, clear, then under the bar. */
const TILE_SHADE = ["rgba(0,0,0,0.3)", "rgba(0,0,0,0)", "rgba(0,0,0,0)", "rgba(0,0,0,0.55)"] as const;
const TILE_SHADE_STOPS = [0, 0.3, 0.5, 1] as const;
/** A tile's controls and its corner button, in from its edges. */
const TILE_INSET = 8;
/** The corner button's glass plate, across (44 to the finger). */
const CORNER = 32;

export interface VideoPlayerProps {
  /** Where it plays from, with the session when the link is ours. */
  source: { uri: string; headers?: Record<string, string> };
  /** When `source` was read: it plays from it, here or in the lightbox, while it has life ahead (`freshLink`). */
  linkReadAt?: number | undefined;
  /**
   * Reads a new link, resolving to it (null when it couldn't): a tile plays only from a link with life ahead
   * (`playableNow`), and a player that failed tries once more on a new one.
   */
  renewLink?: (() => Promise<TileLink | null>) | undefined;
  /** Its still's key, the same for every link to this version of the file (`pictureKey`). */
  stillKey: string;
  name: string;
  /** Its width in the message (one shape, the video whole in it). */
  width?: number;
  /** Its height there: 16:9 for `width` unless the caller knows the video's own shape (`videoBox`). */
  height?: number;
  /** What its corner opens in the lightbox, among the message's pictures and videos. */
  opens?: { file: FileRef; siblings: readonly FileRef[] } | undefined;
  onLongPress?: (() => void) | undefined;
  /** It can't play on this device (a format it lacks): the caller shows the file's card instead. */
  onFailed?: () => void;
}

/** Where each message's video was left, by its still's key (the latest 24): played to there here, or in the viewer. */
const moments = new BoundedMap<string, VideoMoment>(24);

/**
 * A video in a message, played in place as the web's tile is. At rest, its first frame in a picture's shape with a
 * play key and its length in a small badge (no name over it, as a picture has none), and in its corner the way to the
 * viewer (`Lightbox`), its cover growing out of the tile there. A tap plays it here: only then is a player mounted
 * (`LiveVideo`), from the link the tile holds while it has life ahead (else from a new one, read first), with our
 * controls over it, resting out of sight while it plays (a tap brings them back, the next one pauses). Its player goes
 * when another video or a voice message starts (`takeSeat`), its row leaves the list, its screen loses focus, the app
 * goes to the back, or its end is left a while: its still comes back, the moment kept. The corner hands that moment to
 * the viewer, which gives its own back as it closes, paused.
 */
export function VideoPlayer({
  source,
  linkReadAt = 0,
  renewLink,
  stillKey,
  name,
  width = 300,
  height,
  opens,
  onLongPress,
  onFailed,
}: VideoPlayerProps) {
  const { t } = useTranslation();
  const mediaFrom = useMediaFrom();
  const h = height ?? videoHeight(width);
  const c = useColors();
  // In a message, the corners every card there has, as the picture's beside it (its loading frame had them).
  const cardCorners = useMessageCardCorners();
  // Its first frame and its length, read once (`useStill`): no player stays in the message at rest.
  const still = useStill(stillKey, source);
  const failed = still?.failed === true;
  const fail = useRef(onFailed);
  fail.current = onFailed;
  useEffect(() => {
    if (failed) fail.current?.();
  }, [failed]);
  const duration = still?.duration ?? 0;
  const length = duration > 0 ? videoClock(duration) : "";
  const frame = still?.frame ?? null;
  // Playing here: a player of its own, mounted on a tap and let go again (`release`), a new one each time (`key`).
  const [live, setLive] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // A new link read before it plays, and the one read (the message's own catches up a moment later).
  const [renewing, setRenewing] = useState(false);
  const [renewed, setRenewed] = useState<TileLink | null>(null);
  const link: TileLink = renewed && renewed.readAt > linkReadAt ? renewed : { ...source, readAt: linkReadAt };
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // A player that failed tries once more on a new link (an old one can run out under it), then the file's card shows.
  const retried = useRef(false);
  // The moment it was at when its corner opened the viewer: the viewer goes on from it (`handOff`).
  const handing = useRef<VideoMoment | null>(null);
  const go = () => {
    setAttempt((n) => n + 1);
    setLive(true);
  };
  const renewThen = (after: () => void) => {
    if (!renewLink) {
      after();
      return;
    }
    setRenewing(true);
    void renewLink().then(
      (fresh) => {
        if (!mounted.current) return;
        setRenewing(false);
        if (!fresh) return;
        setRenewed(fresh);
        after();
      },
      () => {
        if (mounted.current) setRenewing(false);
      },
    );
  };
  const start = () => {
    if (renewing) return;
    handing.current = null;
    if (playableNow(link, Date.now())) go();
    else renewThen(go);
  };
  const release = useCallback(() => setLive(false), []);
  const failedLive = () => {
    if (retried.current || !renewLink) {
      fail.current?.();
      return;
    }
    retried.current = true;
    setLive(false);
    renewThen(go);
  };
  const keep = useCallback((moment: VideoMoment) => moments.set(stillKey, moment), [stillKey]);
  const open = () => {
    if (!opens) return;
    handing.current = live ? (moments.get(stillKey) ?? null) : null;
    setLive(false);
    openMedia(opens.file, opens.siblings, mediaFrom);
  };
  // The tile the lightbox opens from (`Lightbox`): its cover grows out of it, the player plays from its link and goes
  // on from its moment, and the viewer's moment comes back to it.
  const tileRef = useLightboxTile(opens ? lightboxKey(opens.file) : null, {
    image: frame,
    aspect: frame && frame.width > 0 && frame.height > 0 ? frame.width / frame.height : h > 0 ? width / h : null,
    radius: BUBBLE_RADIUS,
    contain: true,
    video: { ...source, readAt: linkReadAt },
    handOff: () => {
      const kept = moments.get(stillKey);
      return handing.current ?? (kept && kept.time > 0 ? { time: kept.time, playing: false } : null);
    },
    handBack: (seconds) => {
      handing.current = null;
      moments.set(stillKey, { time: seconds, playing: false });
    },
  });
  const openWord = t("mobile.files.video.open");
  // Opening it in the viewer is navigation, as opening a picture: the press shows it, no tap.
  const corner = opens ? (
    <PressScale
      to={0.9}
      haptic={false}
      onPress={open}
      onLongPress={onLongPress}
      accessibilityRole="button"
      accessibilityLabel={`${openWord}: ${name}`}
      hitSlop={(TOUCH - CORNER) / 2}
      style={styles.cornerKey}
    >
      <Glass liquid interactive={false} intensity={70} style={[styles.cornerPlate, { borderColor: c.line2 }]}>
        <Icon name="expand" size={16} color={c.ink} />
      </Glass>
    </PressScale>
  ) : null;
  return (
    // At rest the whole tile plays it (its corner, inside, opens it); playing, its own controls take the touches.
    <PressScale
      onPress={live ? undefined : start}
      onLongPress={onLongPress}
      disabled={live}
      accessible={!live}
      accessibilityRole="button"
      accessibilityLabel={`${t("mobile.files.video.play")}: ${name}${length ? `, ${length}` : ""}`}
      accessibilityState={{ busy: renewing }}
      // At rest the corner is inside this one button: the screen reader reaches it as an action.
      accessibilityActions={!live && opens ? [{ name: "open", label: openWord }] : undefined}
      onAccessibilityAction={(e) => {
        if (e.nativeEvent.actionName === "open") open();
      }}
      style={[styles.inline, { width, height: h, backgroundColor: c.sunken, borderColor: c.line2 }, cardCorners]}
    >
      {/* What the lightbox measures and empties while the video is out. */}
      <Animated.View ref={tileRef} style={StyleSheet.absoluteFill} collapsable={false}>
        {live ? (
          <TileLive
            key={attempt}
            source={link}
            name={name}
            variant="tile"
            onLongPress={onLongPress}
            startAt={resumeAt(moments.get(stillKey)?.time ?? 0, duration, false)}
            autoPlay
            poster={frame}
            onFailed={failedLive}
            onMoment={keep}
            onRelease={release}
            barWidth={width - TILE_INSET * 2}
            layout={(surface, controls, shown) => (
              <>
                {surface}
                {/* Its bar and its corner come and go together, on a shade that keeps them readable over any video:
                    dark under the bar, lighter under the corner, clear through the middle. */}
                <ControlsFade visible={shown} style={StyleSheet.absoluteFill}>
                  <LinearGradient
                    pointerEvents="none"
                    colors={TILE_SHADE}
                    locations={TILE_SHADE_STOPS}
                    style={StyleSheet.absoluteFill}
                  />
                </ControlsFade>
                <ControlsFade visible={shown} style={styles.tileBar}>
                  {controls}
                </ControlsFade>
                {corner ? (
                  <ControlsFade visible={shown} style={styles.corner}>
                    {corner}
                  </ControlsFade>
                ) : null}
              </>
            )}
          />
        ) : (
          <>
            {frame ? (
              <Image
                source={frame}
                contentFit="contain"
                transition={0}
                accessible={false}
                style={StyleSheet.absoluteFill}
              />
            ) : null}
            <View style={styles.center} pointerEvents="none">
              <View style={[styles.big, { backgroundColor: c.raised }]}>
                {renewing ? <ActivityIndicator color={c.ink} /> : <Icon name="play" size={24} color={c.ink} />}
              </View>
            </View>
            {length ? (
              // The length as a video on its way up shows it (`MessageFiles`): a play mark and the time on a dark pill.
              <View style={styles.length} pointerEvents="none">
                <Icon name="play" size={9} color="#fff" />
                <RNText maxFontSizeMultiplier={CHROME_MAX_SCALE} style={styles.lengthText}>
                  {length}
                </RNText>
              </View>
            ) : null}
            {corner ? <View style={styles.corner}>{corner}</View> : null}
          </>
        )}
      </Animated.View>
    </PressScale>
  );
}

interface LiveVideoProps {
  /** Where it plays from, with the session when the link is ours: read once. */
  source: StillSource;
  name: string;
  variant: VideoVariant;
  /** Where it starts, in seconds: read once. */
  startAt: number;
  /** It plays at once (else it waits at `startAt`, paused): read once. */
  autoPlay: boolean;
  /** A comment's moment to go to, as it comes (ADR 0208). */
  jumpTo?: number | undefined;
  /** The cover over it, with a spinner, until its first frame is drawn. */
  poster: VideoThumbnail | null;
  /** This phone can't play it, or its link stopped working. */
  onFailed: () => void;
  /** Where to go on from (`resumeAt`) and whether it plays: as it plays, and as that changes. */
  onMoment?: ((moment: VideoMoment) => void) | undefined;
  /** Its player, to read the moment it is at (null once it goes). */
  onPlayer?: ((player: Player | null) => void) | undefined;
  /** The viewer's: whether its bars show, which these controls show and rest with. A tile keeps its own. */
  shown?: boolean | undefined;
  onShown?: ((shown: boolean) => void) | undefined;
  /** The viewer's: bumped on any touch of its bars, which starts the rest over. */
  restTick?: number | undefined;
  /** A finger holds the timeline (the viewer's pages hold still meanwhile), or let it go. */
  onHold?: ((holding: boolean) => void) | undefined;
  onLongPress?: (() => void) | undefined;
  /** The viewer's: where its page's tap on the picture lands. */
  tapRef?: MutableRefObject<(() => void) | null> | undefined;
  /** A tile's: its player goes (another video or a voice message started, its end was left, its screen or the app). */
  onRelease?: (() => void) | undefined;
  /** The controls' width before they are laid out. */
  barWidth: number;
  /**
   * Where the picture and the controls go: a tile lays them over each other; the viewer puts the picture in the page
   * that moves under a pull and the controls over it, with its bars.
   */
  layout: (surface: ReactNode, controls: ReactNode, shown: boolean) => ReactNode;
}

/**
 * A live player with our controls, the web player's (`VideoPlayer` in `@agenteschat/ui`): idle, playing, paused or
 * ended, a tap on the picture as a touch does there (`videoTap`), the controls resting out of sight while it plays and
 * staying while it doesn't (`controlsRest`), the clock and the timeline from the player's reports (`timeUpdate`, every
 * `TIME_EVERY_S`), never the system's controls, full screen or Now Playing entry. Every call to the player is guarded:
 * it may have been released with its place. With a screen reader on, the controls stay and the phase is said.
 */
function LiveVideo({
  source,
  name,
  variant,
  startAt,
  autoPlay,
  jumpTo,
  poster,
  onFailed,
  onMoment,
  onPlayer,
  shown,
  onShown,
  restTick = 0,
  onHold,
  onLongPress,
  tapRef,
  onRelease,
  barWidth,
  layout,
}: LiveVideoProps) {
  const { t } = useTranslation();
  const c = useColors();
  const tile = variant === "tile";
  const reader = useScreenReaderOn();
  // Read once: another link or moment is another player (its `key`).
  const [first] = useState(() => ({
    source: { uri: source.uri, ...(source.headers ? { headers: source.headers } : {}), metadata: { title: name } },
    at: startAt > 0 ? startAt : 0,
    play: autoPlay,
  }));
  const player = useVideoPlayer(first.source, (p) => {
    p.loop = false;
    p.timeUpdateEventInterval = TIME_EVERY_S;
    // The viewer's goes on with the app at the back, as it did, with no Now Playing entry (the module's own crashed
    // opening a second video once the first was let go); a tile's goes with its screen (`TileLive`).
    p.staysActiveInBackground = !tile;
  });
  const playerNow = useRef(player);
  playerNow.current = player;
  const [phase, setPhase] = useState<VideoPhase>(() => firstPhase(first.at, first.play));
  const phaseNow = useRef(phase);
  phaseNow.current = phase;
  const [duration, setDuration] = useState(0);
  const [muted, setMuted] = useState(false);
  const [buffering, setBuffering] = useState(false);
  const [drawn, setDrawn] = useState(false);
  // Playing once (its sound running): the cover goes a moment later at the latest.
  const [played, setPlayed] = useState(false);
  const [holding, setHolding] = useState(false);
  // Show the controls on entry. Only a playing video can put them to rest automatically.
  const [ownShown, setOwnShown] = useState(true);
  const showing = shown ?? ownShown;
  const showingNow = useRef(showing);
  showingNow.current = showing;
  const shownTo = useRef(onShown);
  shownTo.current = onShown;
  const setShowing = useCallback((now: boolean) => {
    if (shownTo.current) shownTo.current(now);
    else setOwnShown(now);
  }, []);
  const holdTo = useRef(onHold);
  holdTo.current = onHold;
  const momentTo = useRef(onMoment);
  momentTo.current = onMoment;
  const releaseTo = useRef(onRelease);
  releaseTo.current = onRelease;

  // ── Where it is ───────────────────────────────────────────────────────────────────────────────────────────────
  const progress = useSharedValue(0);
  const [clock] = useState(() => {
    const k = secondClock();
    k.set(first.at);
    return k;
  });
  const length = useRef(0);
  const at = useRef(first.at);
  // Before it loaded, where it goes once it has (where it starts, a comment's moment).
  const pending = useRef(first.at);
  const loaded = useRef(false);
  // A seek's moment, while the reports from before it may still come.
  const seeking = useRef<{ to: number; until: number } | null>(null);
  const track = (seconds: number, glide: boolean) => {
    const s = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
    at.current = s;
    // Hand off the latest moment even with no controls in sight. Leave the UI thread and clock subscribers idle.
    if (!showingNow.current) return;
    clock.set(s);
    const to = fractionOf(s, length.current);
    progress.value = glide ? withTiming(to, GLIDE) : to;
  };
  useLayoutEffect(() => {
    if (!showing) return;
    clock.set(at.current);
    progress.value = fractionOf(at.current, length.current);
  }, [showing, clock, progress]);
  const tell = (now: VideoPhase) =>
    momentTo.current?.({ time: resumeAt(at.current, length.current, now === "ended"), playing: now === "playing" });

  // What it does when another video takes the seat, or a voice message starts: it pauses, and a tile lets it go.
  const [giveWay] = useState(() => () => {
    try {
      playerNow.current.pause();
    } catch {
      // Released with its place.
    }
    releaseTo.current?.();
  });
  useEffect(() => {
    takeSeat(giveWay);
    return () => leaveSeat(giveWay);
  }, [giveWay]);
  useEffect(() => {
    onPlayer?.(player);
    return () => onPlayer?.(null);
  }, [player, onPlayer]);

  useEventListener(player, "sourceLoad", ({ duration: d }) => {
    length.current = canSeek(d) ? d : 0;
    setDuration(length.current);
    loaded.current = true;
    const to = pending.current;
    pending.current = 0;
    if (to > 0) {
      seeking.current = { to, until: Date.now() + SEEK_WAIT_MS };
      try {
        player.currentTime = to;
      } catch {
        // Released with its place.
      }
    }
    track(to > 0 ? to : at.current, false);
  });
  useEventListener(player, "timeUpdate", ({ currentTime }) => {
    const seek = seeking.current;
    if (seek) {
      if (Date.now() < seek.until && Math.abs(currentTime - seek.to) > SEEK_NEAR_S) return;
      seeking.current = null;
    }
    track(currentTime, phaseNow.current === "playing");
    tell(phaseNow.current);
  });
  useEventListener(player, "playingChange", ({ isPlaying }) => {
    if (isPlaying) {
      claim(giveWay);
      setPlayed(true);
    } else {
      try {
        track(player.currentTime, false);
      } catch {
        // Released with its place.
      }
    }
    const next = phaseOnPlaying(isPlaying, phaseNow.current);
    phaseNow.current = next;
    setPhase(next);
    tell(next);
  });
  useEventListener(player, "playToEnd", () => {
    phaseNow.current = "ended";
    setPhase("ended");
    track(length.current > 0 ? length.current : at.current, false);
    tell("ended");
  });
  useEventListener(player, "statusChange", ({ status }) => {
    setBuffering(status === "loading");
    if (status === "error") onFailed();
  });
  // It starts once the listeners above are on: a play from the player's setup reported before they were, and the
  // video played while its phase stayed new and the controls never rested.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, for the player it made
  useEffect(() => {
    if (!first.play) return;
    try {
      player.play();
    } catch {
      // Released with its place.
    }
  }, [player]);

  // ── The controls in sight ─────────────────────────────────────────────────────────────────────────────────────
  // Each touch of a control (`touches`, and the viewer's bars: `restTick`) starts the rest over.
  const [touches, setTouches] = useState(0);
  const rests = controlsRest(phase, holding, reader);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a touch (`touches`, `restTick`) starts the rest over
  useEffect(() => {
    if (!rests || !showing) return;
    const timer = setTimeout(() => setShowing(false), BAR_REST_MS);
    return () => clearTimeout(timer);
  }, [rests, showing, setShowing, touches, restTick]);
  // An interruption or the end may arrive with the bars hidden. Show how to resume or replay, then let a tap
  // clear the picture again. Screen readers keep the controls throughout.
  useEffect(() => {
    if (reader || phase === "paused" || phase === "ended") setShowing(true);
  }, [phase, reader, setShowing]);
  // Gone (another page, the viewer closing), the viewer's bars come back, and its pages move again.
  useEffect(
    () => () => {
      shownTo.current?.(true);
      holdTo.current?.(false);
    },
    [],
  );
  const wake = () => {
    setShowing(true);
    setTouches((n) => n + 1);
  };

  // ── What the controls do ──────────────────────────────────────────────────────────────────────────────────────
  const play = () => {
    wake();
    try {
      player.play();
    } catch {
      // Released with its place.
    }
  };
  const pause = () => {
    wake();
    try {
      player.pause();
    } catch {
      // Released with its place.
    }
  };
  const replay = () => {
    wake();
    track(0, false);
    seeking.current = { to: 0, until: Date.now() + SEEK_WAIT_MS };
    try {
      player.currentTime = 0;
      player.play();
    } catch {
      // Released with its place.
    }
  };
  const seek = (seconds: number) => {
    wake();
    const end = length.current;
    const to = Math.max(0, end > 0 ? Math.min(seconds, end) : seconds);
    track(to, false);
    if (!loaded.current) pending.current = to;
    else {
      seeking.current = { to, until: Date.now() + SEEK_WAIT_MS };
      try {
        player.currentTime = to;
      } catch {
        // Released with its place.
      }
    }
    // Moved from its start or its end, a tap goes on from there.
    if (phaseNow.current === "idle" || phaseNow.current === "ended") {
      phaseNow.current = "paused";
      setPhase("paused");
    }
    tell(phaseNow.current);
  };
  const flipSound = () => {
    wake();
    try {
      player.muted = !muted;
      setMuted(!muted);
    } catch {
      // Released with its place.
    }
  };
  const hold = (now: boolean) => {
    setHolding(now);
    holdTo.current?.(now);
    if (!now) wake();
  };
  const onPicture = () => {
    const what = videoTap(variant, phaseNow.current, showingNow.current, reader);
    if (what === "show") wake();
    else if (what === "hide") setShowing(false);
    else if (what === "pause") pause();
    else if (what === "replay") replay();
    else play();
  };
  // The viewer's page taps through one function that stays: a player that follows on the page takes it over.
  const pictureNow = useRef(onPicture);
  pictureNow.current = onPicture;
  const [tapped] = useState(() => () => pictureNow.current());
  useEffect(() => {
    if (!tapRef) return;
    tapRef.current = tapped;
    return () => {
      if (tapRef.current === tapped) tapRef.current = null;
    };
  }, [tapRef, tapped]);
  // A comment's moment (ADR 0208), once it comes.
  const seekTo = useRef(seek);
  seekTo.current = seek;
  const jumped = useRef(jumpTo);
  useEffect(() => {
    if (jumpTo === undefined || jumpTo === jumped.current) return;
    jumped.current = jumpTo;
    seekTo.current(jumpTo);
  }, [jumpTo]);

  // A tile left at its end lets its player go: its still and its play key come back.
  useEffect(() => {
    if (!tile || phase !== "ended") return;
    const timer = setTimeout(() => releaseTo.current?.(), ENDED_REST_MS);
    return () => clearTimeout(timer);
  }, [tile, phase]);
  // The cover never stays over a video that plays: it goes on the first frame, or a moment after playing starts (a
  // first frame the player never announced). A video that plays with no frame by then is reported.
  useEffect(() => {
    if (!played || drawn) return;
    const timer = setTimeout(() => {
      setDrawn(true);
      reportError(new Error("A video played with no frame drawn"), { where: "video.noFrame" });
    }, COVER_MAX_MS);
    return () => clearTimeout(timer);
  }, [played, drawn]);
  // With a screen reader on, each change of phase is said.
  const said = useRef(phase);
  useEffect(() => {
    if (phase === said.current) return;
    said.current = phase;
    if (!reader || phase === "idle") return;
    AccessibilityInfo.announceForAccessibility(
      phase === "playing"
        ? t("mobile.files.video.playing")
        : phase === "paused"
          ? t("mobile.files.video.paused")
          : t("mobile.files.video.ended"),
    );
  }, [phase, reader, t]);

  // Its wait: a tile's on the play key's plate, the viewer's white on its black.
  const waiting = tile ? (
    <View style={[styles.big, { backgroundColor: c.raised }]}>
      <ActivityIndicator color={c.ink} />
    </View>
  ) : (
    <ActivityIndicator color="#fff" />
  );
  const surface = (
    <>
      <VideoView
        player={player}
        nativeControls={false}
        contentFit="contain"
        fullscreenOptions={{ enable: false }}
        allowsPictureInPicture={false}
        surfaceType={SURFACE}
        accessibilityLabel={name}
        style={StyleSheet.absoluteFill}
        onFirstFrameRender={() => setDrawn(true)}
      />
      {/* A tile's picture takes its own taps; the viewer's page takes them for it (`tapRef`), with its pull. */}
      {tile ? (
        <Pressable accessible={false} onPress={onPicture} onLongPress={onLongPress} style={StyleSheet.absoluteFill} />
      ) : null}
      {drawn ? (
        buffering && phase === "playing" ? (
          <View style={styles.center} pointerEvents="none">
            {waiting}
          </View>
        ) : null
      ) : (
        // Opening on the cover it had in the message, never on black, until the player draws.
        <View style={[styles.center, tile ? { backgroundColor: c.sunken } : null]} pointerEvents="none">
          {poster ? (
            <Image
              source={poster}
              contentFit="contain"
              transition={0}
              accessible={false}
              style={StyleSheet.absoluteFill}
            />
          ) : null}
          {waiting}
        </View>
      )}
    </>
  );
  const controls = (
    <VideoBar
      variant={variant}
      width={barWidth}
      phase={phase}
      duration={duration}
      progress={progress}
      clock={clock}
      muted={muted}
      onPlay={play}
      onPause={pause}
      onReplay={replay}
      onSeek={seek}
      onMute={flipSound}
      onHold={hold}
    />
  );
  return layout(surface, controls, showing);
}

/** A tile's player, let go once its screen loses focus or the app goes to the back (a glance away keeps it). */
function TileLive({ onRelease, ...props }: LiveVideoProps & { onRelease: () => void }) {
  const focused = useIsFocused();
  const active = useAppActive(INACTIVE_GRACE_MS);
  const away = !focused || !active;
  useEffect(() => {
    if (away) onRelease();
  }, [away, onRelease]);
  return <LiveVideo {...props} onRelease={onRelease} />;
}

/**
 * A video in the viewer (`ImageViewer`, and the lightbox a message's videos open in), filling the screen under its
 * bars (`layout`), with our controls over it, which show with the bars and rest with them while it plays (`shown`).
 * Mounted only on the page in sight: the pages beside it show its cover, and one player is live at a time. `startAt`
 * and `autoPlay`: the moment it goes on from, and whether it was playing (a tile's, or its own before its page left
 * sight); `jumpTo`: a comment's moment (ADR 0208); `onPlayer`: its player, for the viewer to read the moment it is at.
 * Leaving the app it goes on, as it did, with no system controls or Now Playing entry; leaving the viewer ends it with
 * its page.
 */
export function ViewerVideo(props: Omit<LiveVideoProps, "variant" | "onRelease">) {
  return <LiveVideo {...props} variant="viewer" />;
}

/** A video on the phone at its first frame (picked, or on its way up): its still (`useStill`), covering. */
export function VideoFirstFrame({ uri }: { uri: string }) {
  const still = useStill(uri, { uri });
  return still?.frame ? (
    <Image source={still.frame} contentFit="cover" transition={0} accessible={false} style={StyleSheet.absoluteFill} />
  ) : null;
}

/**
 * A video where its picture goes (the Drive's card): its still (`useStill`, read once per version, `stillKey`, and
 * shared with the message's tile and the viewer, which opens on it), covering, with its length on the pill a message's
 * video has. Nothing until there is a frame (no `source` yet, still read, or a video this phone can't open): what is
 * under it shows.
 */
export function VideoStill({ source, stillKey }: { source: StillSource | null; stillKey: string }) {
  const still = useStill(stillKey, source);
  if (!still?.frame) return null;
  const length = still.duration > 0 ? videoClock(still.duration) : "";
  return (
    <>
      <Image
        source={still.frame}
        contentFit="cover"
        transition={160}
        accessible={false}
        style={StyleSheet.absoluteFill}
      />
      {length ? (
        <View style={styles.length} pointerEvents="none">
          <Icon name="play" size={9} color="#fff" />
          <RNText maxFontSizeMultiplier={CHROME_MAX_SCALE} style={styles.lengthText}>
            {length}
          </RNText>
        </View>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  // A picture's shape in a message (`MessageFiles`' `shot`): rounded, a hairline, its frame whole on the gray.
  inline: { borderRadius: 14, overflow: "hidden", borderWidth: StyleSheet.hairlineWidth },
  center: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  big: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: "center",
    justifyContent: "center",
    paddingLeft: 3,
    shadowColor: "#000",
    shadowOpacity: 0.35,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 6 },
    elevation: 6,
  },
  length: {
    position: "absolute",
    left: 8,
    bottom: 8,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 7,
    // Grows with a large text size (up to the chrome's cap) instead of the time spilling out of it.
    minHeight: 20,
    paddingVertical: 2,
    borderRadius: 10,
    backgroundColor: "rgba(0,0,0,0.6)",
  },
  lengthText: { color: "#fff", fontSize: 12, fontWeight: "600", fontVariant: ["tabular-nums"] },
  // A playing tile's bar along its bottom, and its way to the viewer in its top corner (at rest too).
  tileBar: { position: "absolute", left: TILE_INSET, right: TILE_INSET, bottom: TILE_INSET },
  corner: { position: "absolute", top: TILE_INSET, right: TILE_INSET },
  cornerKey: { width: CORNER, height: CORNER, borderRadius: CORNER / 2 },
  cornerPlate: {
    width: CORNER,
    height: CORNER,
    borderRadius: CORNER / 2,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
  },
});
