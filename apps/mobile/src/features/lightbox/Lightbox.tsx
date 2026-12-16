import { useArtifact } from "@agenteschat/client";
import { mediaKindOfArtifact } from "@agenteschat/client/lib/files";
import { Image } from "expo-image";
import { useRootNavigationState } from "expo-router";
import { StatusBar } from "expo-status-bar";
import type { VideoThumbnail } from "expo-video";
import {
  type MutableRefObject,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { BackHandler, type LayoutChangeEvent, StyleSheet, useWindowDimensions, View } from "react-native";
import { GestureDetector, useExclusiveGestures, usePanGesture, useTapGesture } from "react-native-gesture-handler";
import PagerView from "react-native-pager-view";
import Animated, {
  cancelAnimation,
  measure,
  ReduceMotion,
  type SharedValue,
  setNativeProps,
  useAnimatedReaction,
  useAnimatedRef,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN, scheduleOnUI } from "react-native-worklets";
import { haptics, useReducedMotion } from "@/ui";
import { requestComposerReply } from "../chat/composer-request";
import { GAP, PageSlot, PageVideo, PLAYED_S, useViewerControls, viewerStyles } from "../files/ImageViewer";
import { pictureKey, pictureWasDrawn, standInOf, usePicture } from "../files/source";
import { keptStill } from "../files/VideoPlayer";
import { ViewerBars } from "../files/ViewerBars";
import type { VideoMoment } from "../files/video-controls";
import { PageWait, ZoomPicture } from "../files/ZoomPicture";
import type { PictureTap } from "../files/zoom";
import { useMediaPins, useOpenFileTalk } from "../live-files/talk/hooks";
import {
  commentSelection,
  draftPin,
  type Mark,
  type MediaPin,
  picturePins,
  pinUnder,
  pointMark,
} from "../live-files/talk/logic";
import { PicturePins } from "../live-files/talk/PicturePins";
import { takeReveal, useRevealFor, useTalkAbout } from "../live-files/talk/store";
import { useMeId, useOrgId } from "../shared/hooks";
import {
  AT_REST,
  type Box,
  type Frame,
  fitIn,
  frameAt,
  type Placement,
  pullCloses,
  pulledPlacement,
  restingFrame,
  shownBox,
} from "./geometry";
import { freshLink } from "./link";
import { focusedScreenKey, LEAVE_WAIT_MS, type NavState, onScreenMove } from "./screen";
import {
  clearLightbox,
  type LightboxItem,
  type Lightbox as Open,
  setLightboxAside,
  type TileImage,
  tileOf,
  useLightbox,
  useLightboxHost,
  type ViewRef,
} from "./store";

/**
 * A message's pictures and videos, full screen over the screens it is mounted over (`AppLayout`, and a sheet that
 * shows messages): always there, nothing and no touches while closed. Opening, the tapped picture grows out of its
 * tile: the very pixels the tile drew, from the tile's box (cropped as the tile showed it, with its corners) to its
 * place on the screen as the black comes up behind it, on one spring that never overshoots; the tile is empty
 * meanwhile, as if lifted. Closing (its ×, Android's back, a pull let go far or fast enough), the tile is measured again
 * and the picture lands back in it from wherever it is, the tile showing it again in the frame it lands. A tile out of
 * sight (scrolled away) has nothing to land in: the picture fades where it is. The bars, paging, zooming, the file's
 * conversation (ADR 0208: its line, its pins, a touch held to mark a point, a played video's moment) and its actions
 * are the viewer's own (`ViewerBars`, `ZoomPicture`, `PageVideo`). A video grows into the whole screen, under the bars,
 * going on from its tile's moment, and gives its own moment back to the tile as it lands there. With reduced motion it
 * fades in and out instead.
 */
export function Lightbox() {
  const host = useLightboxHost();
  const open = useLightbox();
  const mine = open && open.host === host ? open : null;
  const dims = useWindowDimensions();
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const hostRef = useAnimatedRef<View>();
  const onLayout = useCallback((e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    if (width > 0 && height > 0)
      setSize((s) => (s && s.width === width && s.height === height ? s : { width, height }));
  }, []);
  const screen = size ?? dims;
  return (
    <Animated.View
      ref={hostRef}
      collapsable={false}
      onLayout={onLayout}
      pointerEvents={mine ? "box-none" : "none"}
      style={StyleSheet.absoluteFill}
    >
      {mine ? <LightboxView key={mine.id} open={mine} hostRef={hostRef} screen={screen} /> : null}
    </Animated.View>
  );
}

/** A quick, nearly critically damped lift. Stop at the target so the crop never overshoots its tile. */
const SPRING = { mass: 1, damping: 60, stiffness: 1100, overshootClamping: true };
/** A pull let go short of closing springs back from the speed it was let go at. */
const BACK_SPRING = { stiffness: 800, damping: 50, mass: 1, overshootClamping: true };
/** Fading in and out with no tile to grow from or land in, or with reduced motion (an opacity change, kept then). */
const FADE = { duration: 140, reduceMotion: ReduceMotion.Never };
/** Stepping aside for a screen pushed from it, and coming back as the screen it opened over slides back in. */
const ASIDE_OUT = { duration: 120, reduceMotion: ReduceMotion.Never };
const ASIDE_IN = { duration: 220, reduceMotion: ReduceMotion.Never };
/** How the bars' fade follows the opening (`Chrome`'s drag: gone at 80, so they come in over the spring's last 20%). */
const BARS_FOLLOW = 400;
// The worklets below run on the UI thread. Each helper is declared above the worklets that call it (a module's worklet
// captures what it calls when it is defined), none has a default parameter, and none throws: an error on the UI thread
// ends the app, so a view that went away is skipped.

/** Hides or shows a tile, in the frame the lightbox's picture appears or lands (no blink). */
function setTileHidden(ref: ViewRef | null, hidden: boolean) {
  "worklet";
  // A ref whose view never mounted has no node to set.
  if (!ref || !(ref as unknown as { value?: unknown }).value) return;
  try {
    setNativeProps(ref, { opacity: hidden ? 0 : 1 });
  } catch {
    // Its view went with its row.
  }
}

/** Every tile shown again (the lightbox went while one was hidden). */
function showTiles(refs: (ViewRef | null)[]) {
  "worklet";
  for (const ref of refs) setTileHidden(ref, false);
}

/**
 * A tile's box in the lightbox's own points (both measured the same way, so a lightbox in a sheet is right too); null
 * when it isn't mounted, or isn't in sight (nothing to grow from or land in).
 */
function measureIn(ref: ViewRef | null, host: ViewRef): Box | null {
  "worklet";
  if (!ref || !(ref as unknown as { value?: unknown }).value) return null;
  if (!(host as unknown as { value?: unknown }).value) return null;
  try {
    const m = measure(ref);
    const h = measure(host);
    if (!m || !h || !(m.width > 0) || !(m.height > 0)) return null;
    const box = { x: m.pageX - h.pageX, y: m.pageY - h.pageY, width: m.width, height: m.height };
    const inSight = box.y + box.height > 0 && box.y < h.height && box.x + box.width > 0 && box.x < h.width;
    return inSight ? box : null;
  } catch {
    return null;
  }
}

/**
 * The first UI frame after layout has both the host and the tile in the same coordinate space.
 * Measure and start on that frame's clock. A close asked for meanwhile wins.
 */
function startOpening(
  ref: ViewRef | null,
  host: ViewRef,
  tiles: SharedValue<Record<number, Box | null>>,
  index: number,
  progress: SharedValue<number>,
  closing: SharedValue<boolean>,
  animated: boolean,
) {
  "worklet";
  requestAnimationFrame(() => {
    if (closing.value) return;
    const box = animated ? measureIn(ref, host) : null;
    tiles.value = { [index]: box };
    progress.value = box ? withSpring(1, SPRING) : withTiming(1, FADE);
  });
}

/** Closes, once: the tile measured again where it is now (the list may have moved), then the spring back into it. */
function startClosing(
  ref: ViewRef | null,
  host: ViewRef,
  tiles: SharedValue<Record<number, Box | null>>,
  index: number,
  progress: SharedValue<number>,
  closing: SharedValue<boolean>,
  animated: boolean,
) {
  "worklet";
  if (closing.value) return;
  closing.value = true;
  const box = animated ? measureIn(ref, host) : null;
  tiles.value = { ...tiles.value, [index]: box };
  progress.value = box ? withSpring(0, SPRING) : withTiming(0, FADE);
}

function LightboxView({
  open,
  hostRef,
  screen,
}: {
  open: Open;
  hostRef: ViewRef;
  screen: { width: number; height: number };
}) {
  const orgId = useOrgId();
  const reduced = useReducedMotion();
  const navigation = useRootNavigationState() as NavState | undefined;
  const screenKey = focusedScreenKey(navigation);
  const pager = useRef<PagerView>(null);
  const { items } = open;
  const [index, setIndex] = useState(open.index);
  const [paging, setPaging] = useState(false);
  const { chrome, zoomed, onTap, onZoom, onPage, setChrome, onBars } = useViewerControls();
  // A finger on a video's timeline: the pages hold still under it.
  const [holding, setHolding] = useState(false);
  // Any touch on the bars lets the page's tap under it go, and starts a playing video's rest over (`ViewerVideo`): they
  // go together. A picture's pages aren't drawn again for it.
  const [restTick, setRestTick] = useState(0);
  const videoInSight = items[index]?.kind === "video";
  const touched = useCallback(() => {
    onBars();
    if (videoInSight) setRestTick((n) => n + 1);
  }, [onBars, videoInSight]);
  // 0 at the tile, 1 open; closing once.
  const openProgress = useSharedValue(0);
  const closing = useSharedValue(false);
  // Where each page's tile is, for its picture to grow out of and land back in.
  const tileBoxes = useSharedValue<Record<number, Box | null>>({});
  // A pull of the finger (the page in sight follows it); closing, it stays where it was let go.
  const pullX = useSharedValue(0);
  const pullY = useSharedValue(0);
  // The tiles' views, by page, looked up again as the person pages (an album tile, a row that came into the list).
  // biome-ignore lint/correctness/useExhaustiveDependencies: read again on each page
  const refs = useMemo(() => items.map((it) => tileOf(it.key)?.ref ?? null), [items, index]);
  const animated = !reduced;

  // Closed: the store lets it go (this unmounts).
  const id = open.id;
  const done = useCallback(() => clearLightbox(id), [id]);
  useAnimatedReaction(
    () => closing.value && openProgress.value === 0,
    (gone, wasGone) => {
      if (gone && !wasGone) scheduleOnRN(done);
    },
  );

  // Start just once, from the original tile. Swiping to another item keeps the viewer open.
  // biome-ignore lint/correctness/useExhaustiveDependencies: opened once, from the tile it opened at
  useLayoutEffect(() => {
    scheduleOnUI(
      startOpening,
      refs[open.index] ?? null,
      hostRef,
      tileBoxes,
      open.index,
      openProgress,
      closing,
      animated,
    );
  }, []);
  // `away`: it goes to another screen as it closes (the album's conversation), so it fades where it is rather than
  // landing in a tile that leaves with its screen.
  const requestClose = useCallback(
    (away = false) => {
      scheduleOnUI(
        startClosing,
        refs[index] ?? null,
        hostRef,
        tileBoxes,
        index,
        openProgress,
        closing,
        animated && !away,
      );
    },
    [refs, index, hostRef, tileBoxes, openProgress, closing, animated],
  );
  const close = useCallback(() => requestClose(), [requestClose]);

  // The message the pictures came with (ADR 0208's viewer): Reply answers it in its conversation, which takes the quote
  // and the focus once it is in front (over it already, or back from the album's screen); "Show in conversation" goes
  // back there from the album.
  const from = open.from;
  const reply = useMemo(() => {
    if (!from || from.message.local) return undefined;
    return () => {
      requestComposerReply(from.message);
      requestClose(Boolean(from.back));
      from.back?.();
    };
  }, [from, requestClose]);
  const show = useMemo(() => {
    const back = from?.back;
    if (!back) return undefined;
    return () => {
      requestClose(true);
      back();
    };
  }, [from, requestClose]);

  // How much of it shows: all of it, but for a screen pushed from it (its conversation, the Drive).
  const shown = useSharedValue(1);
  // The tile of the page in sight is empty while its picture is out: from the first frame it shows to the frame it
  // lands back. Paging hands that over to the next tile; going (a sheet closed under it), every tile shows again; while
  // it steps aside for a pushed screen, the tile shows its picture under that screen as it slides.
  const hiddenIndex = useSharedValue(-1);
  useAnimatedReaction(
    () => (openProgress.value > 0 && shown.value >= 1 ? index : -1),
    (next) => {
      const prev = hiddenIndex.value;
      if (next === prev) return;
      if (prev >= 0) setTileHidden(refs[prev] ?? null, false);
      if (next >= 0) setTileHidden(refs[next] ?? null, true);
      hiddenIndex.value = next;
    },
  );
  useEffect(
    () => () => {
      scheduleOnUI(
        showTiles,
        items.map((it) => tileOf(it.key)?.ref ?? null),
      );
    },
    [items],
  );

  // Its conversation (ADR 0208) and the Drive are pushed as screens: the lightbox steps aside once that screen is in
  // front (never before: it would blink, and the screen open under it), and comes back on the picture once the screen
  // it opened over is in front again. Asked for once: a second tap while the first opens does nothing. A sheet that
  // presents over it (Share) leaves it where it is.
  const openedOn = useRef(screenKey);
  const leaving = useRef<number | null>(null);
  const [aside, setAside] = useState(false);
  // The screen it opened over starts to slide back in (a back, a swipe back): it comes back as that starts, not once
  // the slide has ended (the route's key changes only then), and goes again if a swipe back is let go of.
  const [returning, setReturning] = useState(false);
  useEffect(
    () =>
      onScreenMove((key, move) => {
        if (move === "cancel") setReturning(false);
        else if (key === openedOn.current) setReturning(move === "appear");
      }),
    [],
  );
  useEffect(() => {
    if (aside) {
      if (screenKey === openedOn.current) {
        setAside(false);
        setReturning(false);
      }
      return;
    }
    const asked = leaving.current;
    if (asked === null || screenKey === openedOn.current) return;
    leaving.current = null;
    if (Date.now() - asked < LEAVE_WAIT_MS) setAside(true);
  }, [aside, screenKey]);
  const leave = useCallback((go: () => void) => {
    const asked = leaving.current;
    if (asked !== null && Date.now() - asked < LEAVE_WAIT_MS) return;
    leaving.current = Date.now();
    go();
  }, []);
  useEffect(() => {
    setLightboxAside(id, aside);
  }, [id, aside]);
  const hidden = aside && !returning;
  useEffect(() => {
    shown.value = withTiming(hidden ? 0 : 1, hidden ? ASIDE_OUT : ASIDE_IN);
  }, [hidden, shown]);
  const showing = useAnimatedStyle(() => ({ opacity: shown.value }));

  // Android's back closes it, as its × does (not while a screen pushed from it is up: back goes there).
  useEffect(() => {
    if (aside) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      close();
      return true;
    });
    return () => sub.remove();
  }, [close, aside]);

  const backdrop = useAnimatedStyle(() => {
    const pulled = Math.min(Math.abs(pullY.value) / (screen.height / 2), 1);
    return { opacity: Math.sqrt(openProgress.value) * (1 - pulled) };
  });
  // The bars come in over the spring's end and go at its start, and fade under a pull.
  const drag = useDerivedValue(() => Math.abs(pullY.value) + (1 - openProgress.value) * BARS_FOLLOW);

  const item = items[index];
  const detail = useArtifact(orgId, item?.file.id ?? null, item?.version).data;
  const media = mediaKindOfArtifact(detail);
  const talkFile = media ? detail : undefined;
  const openTalk = useOpenFileTalk(talkFile);
  const pins = useMediaPins(talkFile);
  // The comment being written about a point: the person's pin on the spot, until it is sent.
  const meId = useMeId();
  const about = useTalkAbout(talkFile?.conversation?.channelId ?? "");
  const draft = useMemo(
    () => (talkFile ? draftPin(about, talkFile.id, meId ? { type: "user", id: meId } : null) : null),
    [about, talkFile, meId],
  );
  const openPin = useCallback(
    (messageId: string) => leave(() => openTalk({ messageId, selection: null })),
    [leave, openTalk],
  );
  // A touch held on the picture marks the spot: the conversation opens about it.
  const markHere = useCallback(
    (where: { mark: Mark; time?: number }) => {
      if (!talkFile) return;
      haptics.medium();
      leave(() => openTalk({ selection: commentSelection(pins, where, talkFile.shownVersion) }));
    },
    [talkFile, pins, openTalk, leave],
  );
  // The moment the video in sight is at: a played one's line opens the conversation about it.
  const videoClock = useRef<(() => number) | null>(null);
  const openLine = useCallback(() => {
    const time = media === "video" ? (videoClock.current?.() ?? 0) : 0;
    leave(() => {
      if (talkFile && time > PLAYED_S) openTalk({ selection: commentSelection(pins, { time }, talkFile.shownVersion) });
      else openTalk({ selection: null });
    });
  }, [media, talkFile, pins, openTalk, leave]);

  const turn = (to: number) => {
    if (reduced) pager.current?.setPageWithoutAnimation(to);
    else pager.current?.setPage(to);
  };
  const full = useMemo(() => ({ x: 0, y: 0, width: screen.width, height: screen.height }), [screen]);

  return (
    <Animated.View
      style={[StyleSheet.absoluteFill, showing]}
      pointerEvents={hidden ? "none" : "box-none"}
      onAccessibilityEscape={close}
      accessibilityElementsHidden={hidden}
      importantForAccessibility={hidden ? "no-hide-descendants" : "auto"}
    >
      {hidden ? null : <StatusBar style="light" hidden={!chrome} animated />}
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.black, backdrop]} />
      <PagerView
        ref={pager}
        // As wide as the screen and the gap: each page holds its picture at the screen's width, the gap's black on
        // either side, seen only as they slide.
        style={[styles.pager, { width: screen.width + GAP, marginLeft: -GAP / 2 }]}
        initialPage={open.index}
        scrollEnabled={!zoomed && !holding && items.length > 1}
        overdrag
        offscreenPageLimit={1}
        onPageSelected={(e) => {
          const next = Math.round(e.nativeEvent.position);
          setIndex(next);
          if (next !== index) onPage();
        }}
        onPageScrollStateChanged={(e) => setPaging(e.nativeEvent.pageScrollState !== "idle")}
      >
        {items.map((it, i) => (
          <View
            key={it.key}
            style={viewerStyles.page}
            collapsable={false}
            accessibilityElementsHidden={i !== index}
            importantForAccessibility={i === index ? "auto" : "no-hide-descendants"}
          >
            {Math.abs(i - index) <= 1 ? (
              <PageSlot visible={i === index}>
                <Page
                  item={it}
                  pageIndex={i}
                  active={i === index && !aside}
                  screen={screen}
                  area={full}
                  paging={paging}
                  openProgress={openProgress}
                  closing={closing}
                  tileBoxes={tileBoxes}
                  tileRef={refs[i] ?? null}
                  hostRef={hostRef}
                  pullX={pullX}
                  pullY={pullY}
                  animated={animated}
                  draft={i === index ? draft : null}
                  pins={i === index && it.kind === "image" ? pins : NO_PINS}
                  videoClock={videoClock}
                  chrome={chrome}
                  restTick={restTick}
                  drag={drag}
                  onChrome={setChrome}
                  onHold={setHolding}
                  onTap={onTap}
                  onZoom={onZoom}
                  onPin={openPin}
                  onMark={markHere}
                />
              </PageSlot>
            ) : null}
          </View>
        ))}
      </PagerView>
      <ViewerBars
        detail={detail}
        items={items}
        index={index}
        chrome={chrome}
        zoomed={zoomed}
        drag={drag}
        width={screen.width}
        message={from?.message ?? null}
        onClose={close}
        onTurn={turn}
        onLine={openLine}
        onDrive={leave}
        onTouch={touched}
        onReply={reply}
        onShow={show}
      />
    </Animated.View>
  );
}

const STILL_FRAME = { ...restingFrame(AT_REST), growing: false, fades: false };

/**
 * One page. The page in sight follows a pull of the finger (at 1×, and not while the pages slide); let go far or fast
 * enough, it closes from where it is. Its frame (`frameAt`): growing out of its tile or landing back in it while the
 * spring runs, at rest or under the pull once open. While the spring runs the picture is drawn in the window that
 * crops it as its tile did (the tile's pixels); once open, the viewer's own picture (`ZoomPicture`) or video
 * (`PageVideo`) takes its place at the same pixels, the window under it until it has drawn. A video's room is the
 * whole screen too, under the bars: the whole page takes its pull and its taps (a tap goes to its player), and its
 * controls sit over it with the bars, fading as they do.
 */
function Page({
  item,
  pageIndex,
  active,
  screen,
  area,
  paging,
  openProgress,
  closing,
  tileBoxes,
  tileRef,
  hostRef,
  pullX,
  pullY,
  animated,
  draft,
  pins,
  videoClock,
  chrome,
  restTick,
  drag,
  onChrome,
  onHold,
  onTap,
  onZoom,
  onPin,
  onMark,
}: {
  item: LightboxItem;
  pageIndex: number;
  active: boolean;
  screen: { width: number; height: number };
  area: Box;
  paging: boolean;
  openProgress: SharedValue<number>;
  closing: SharedValue<boolean>;
  tileBoxes: SharedValue<Record<number, Box | null>>;
  tileRef: ViewRef | null;
  hostRef: ViewRef;
  pullX: SharedValue<number>;
  pullY: SharedValue<number>;
  animated: boolean;
  draft: MediaPin | null;
  pins: MediaPin[];
  videoClock: MutableRefObject<(() => number) | null>;
  /** The bars show: a video's controls show and rest with them. */
  chrome: boolean;
  restTick: number;
  drag: Readonly<SharedValue<number>>;
  onChrome: (shown: boolean) => void;
  onHold: (holding: boolean) => void;
  onTap: () => void;
  onZoom: (zoomed: boolean) => void;
  onPin: (messageId: string) => void;
  onMark: (where: { mark: Mark; time?: number }) => void;
}) {
  const orgId = useOrgId();
  const { file, version } = item;
  const video = item.kind === "video";
  // What its tile showed, read once: the first frame, and what grows out of it and lands back.
  const [tile] = useState(() => tileOf(item.key));
  const radius = tile?.radius ?? 0;
  const contain = tile?.contain ?? false;
  const [zoomed, setZoomed] = useState(false);
  const [aspect, setAspect] = useState<number | null>(tile?.aspect ?? null);
  // A tile opened as latest can still supply the precise revision it drew.
  const imageVersion = version ?? file.detail?.shownVersion;
  const picture = usePicture(orgId, video ? null : file.id, imageVersion);
  // A video's cover (what its tile showed, else the one read for it before), its tile's link while it has life, and
  // the moment the tile was at (its player goes on from there).
  const [handed] = useState(() =>
    video
      ? {
          source: freshLink(tile?.video, Date.now()),
          frame: (tile?.image as VideoThumbnail | null | undefined) ?? keptStill(pictureKey(file.id, version)),
          moment: tile?.handOff?.() ?? null,
        }
      : undefined,
  );
  // The moment its video is at: given back to its tile as the page goes (the lightbox closed, or paged far from it).
  const moment = useRef<VideoMoment | null>(null);
  const keepMoment = useCallback((m: VideoMoment) => {
    moment.current = m;
  }, []);
  useEffect(
    () => () => {
      if (moment.current) tile?.handBack?.(moment.current.time);
    },
    [tile],
  );
  // A picture's tile shows the server's small copy (`useTilePicture`), or one a tile drew before (its tile out of
  // sight): the lightbox opens on it, and once that is drawn already, the whole picture takes its place as soon as
  // it is drawn itself, with no spinner over it meanwhile.
  const small = video
    ? null
    : ((tile?.image as Exclude<TileImage, VideoThumbnail> | null | undefined) ?? standInOf(file.id, imageVersion));
  const still = video ? (handed?.frame ?? null) : (small ?? picture.source ?? null);
  const standIn = pictureWasDrawn(small?.cacheKey);
  // The viewer's own picture has drawn (a frame later, so it is on screen): the window under it goes.
  const drawn = useSharedValue(video ? 1 : 0);
  const onDrawn = useCallback(
    (px: { width: number; height: number }) => {
      setAspect((a) => a ?? px.width / px.height);
      requestAnimationFrame(() => {
        drawn.value = 1;
      });
    },
    [drawn],
  );
  const shownPins = useMemo(() => picturePins(pins), [pins]);
  // A comment's line about a moment of this video opened it: it starts there, once.
  const waiting = useRevealFor(file.id);
  const [startAt, setStartAt] = useState<number | undefined>(undefined);
  useEffect(() => {
    if (!waiting) return;
    if (video && waiting.selection.time !== undefined) setStartAt(waiting.selection.time);
    takeReveal(file.id);
  }, [waiting, video, file.id]);

  // Catch a returning picture where it is. The opening transform already interpolates towards
  // the pulled placement, so even a quick pull during the lift follows the finger continuously.
  const from = useSharedValue({ x: 0, y: 0 });
  const pull = usePanGesture({
    enabled: active && !zoomed && !paging,
    activeOffsetY: [-10, 10],
    failOffsetX: [-10, 10],
    maxPointers: 1,
    onActivate: () => {
      "worklet";
      if (closing.value) return;
      cancelAnimation(pullX);
      cancelAnimation(pullY);
      from.value = { x: pullX.value, y: pullY.value };
    },
    onUpdate: (e) => {
      "worklet";
      if (closing.value) return;
      pullX.value = from.value.x + e.translationX;
      pullY.value = from.value.y + e.translationY;
    },
    onDeactivate: (e) => {
      "worklet";
      if (closing.value) return;
      if (pullCloses(from.value.y + e.translationY, e.velocityY, e.canceled)) {
        // Closing from where it was let go: the pull stays, the spring carries it back into its tile.
        startClosing(tileRef, hostRef, tileBoxes, pageIndex, openProgress, closing, animated);
        return;
      }
      pullX.value = withSpring(0, { ...BACK_SPRING, velocity: e.canceled ? 0 : e.velocityX });
      pullY.value = withSpring(0, { ...BACK_SPRING, velocity: e.canceled ? 0 : e.velocityY });
    },
  });
  // Taps toggle the controls even while waiting for a link or recovering from a load error.
  const videoTap = useRef<(() => void) | null>(null);
  const tapPage = useCallback(() => {
    if (videoTap.current) videoTap.current();
    else onTap();
  }, [onTap]);
  const tap = useTapGesture({
    enabled: active && !paging,
    onDeactivate: (e) => {
      "worklet";
      if (e.canceled || closing.value) return;
      scheduleOnRN(tapPage);
    },
  });
  // A finger that moves first is the pull; one lifted before it moved, the tap.
  const pullOrTap = useExclusiveGestures(pull, tap);

  // Its frame this moment: growing or landing (the window crops it), or at rest or under the pull.
  const frame = useDerivedValue<Frame & { growing: boolean; fades: boolean }>(() => {
    if (!active) return STILL_FRAME;
    const p = openProgress.value;
    const placed: Placement = pulledPlacement(pullX.value, pullY.value, screen, radius);
    const box = tileBoxes.value[pageIndex];
    if (p < 1 && box && aspect) {
      return {
        ...frameAt(p, shownBox(box, aspect, contain), area, aspect, placed, radius),
        growing: true,
        fades: false,
      };
    }
    // Nothing to grow from or land in (its tile out of sight, its shape not known yet): it fades where it is.
    return { ...restingFrame(placed), growing: p < 1, fades: p < 1 };
  });
  const moving = useAnimatedStyle(() => {
    const f = frame.value;
    return {
      opacity: f.fades ? openProgress.value : 1,
      transform: [{ translateX: f.translateX }, { translateY: f.translateY }, { scale: f.scale }],
    };
  });
  const whole = useMemo(() => fitIn(aspect ?? area.width / area.height, area), [aspect, area]);
  // A video lands back as it plays: its own frame shrinks into the tile (its cover would jump in for its last moment).
  const live = useDerivedValue(() => video && closing.value);
  const cropping = useAnimatedStyle(() => {
    const f = frame.value;
    return {
      opacity: (f.growing && !live.value) || drawn.value === 0 ? 1 : 0,
      borderRadius: f.radius,
      transform: [{ scaleX: f.cropX }, { scaleY: f.cropY }],
    };
  });
  const uncropping = useAnimatedStyle(() => {
    const f = frame.value;
    return { transform: [{ scaleX: 1 / f.cropX }, { scaleY: 1 / f.cropY }] };
  });
  const resting = useAnimatedStyle(() => ({ opacity: frame.value.growing && !live.value ? 0 : 1 }));
  // The video's own box (its frame whole in its room), its corners rounding to the tile's as it lands.
  const videoCorners = useAnimatedStyle(() => {
    const f = frame.value;
    return { borderRadius: f.radius * Math.min(f.cropX, f.cropY) };
  });

  const tapped = useCallback(
    (at: PictureTap) => {
      // A pin under the finger opens its message; anywhere else the bars come and go.
      const pin = pinUnder(shownPins, at);
      if (pin) onPin(pin.messageId);
      else onTap();
    },
    [shownPins, onPin, onTap],
  );
  const held = useCallback(
    (at: PictureTap) => {
      const mark = pointMark(at);
      if (mark) onMark({ mark });
    },
    [onMark],
  );
  const zoomChanged = useCallback(
    (now: boolean) => {
      setZoomed(now);
      if (active) onZoom(now);
    },
    [active, onZoom],
  );

  // Its frame (growing or landing, else at rest or under the pull) around what the page shows once open.
  const moved = (content: ReactNode) => (
    <Animated.View
      style={[styles.area, { left: area.x, top: area.y, width: area.width, height: area.height }, moving]}
      pointerEvents="box-none"
    >
      {/* Growing or landing: the picture in the window that crops it as its tile did. */}
      <Animated.View
        pointerEvents="none"
        style={[styles.window, { left: whole.x, top: whole.y, width: whole.width, height: whole.height }, cropping]}
      >
        <Animated.View style={[StyleSheet.absoluteFill, uncropping]}>
          {still ? (
            <Image
              source={still}
              contentFit="contain"
              transition={0}
              accessible={false}
              style={StyleSheet.absoluteFill}
            />
          ) : null}
        </Animated.View>
      </Animated.View>
      {/* Keep touch targets mounted and hittable throughout the lift. Only their contents fade. */}
      {content}
    </Animated.View>
  );

  return (
    <View style={{ width: screen.width, height: screen.height }}>
      {video ? (
        <PageVideo
          id={file.id}
          version={version}
          name={file.title ?? ""}
          active={active}
          startAt={startAt}
          videoClock={videoClock}
          handed={handed}
          chrome={chrome}
          restTick={restTick}
          drag={drag}
          tapRef={videoTap}
          onChrome={onChrome}
          onHold={onHold}
          onMoment={keepMoment}
          layout={(surface, controls) => (
            <>
              {/* The whole page takes the pull and the taps, the black around the picture too. */}
              <GestureDetector gesture={pullOrTap}>
                <View style={StyleSheet.absoluteFill} collapsable={false}>
                  {moved(
                    <Animated.View
                      style={[
                        styles.window,
                        { left: whole.x, top: whole.y, width: whole.width, height: whole.height },
                        videoCorners,
                        resting,
                      ]}
                      collapsable={false}
                    >
                      {surface}
                    </Animated.View>,
                  )}
                </View>
              </GestureDetector>
              {controls}
            </>
          )}
        />
      ) : (
        moved(
          picture.source ? (
            <ZoomPicture
              source={picture.source}
              cacheKey={picture.key}
              screen={screen}
              pull={pull}
              pictureStyle={resting}
              enabled={active && !paging}
              active={active}
              onTap={tapped}
              onLongPress={active ? held : undefined}
              onZoom={zoomChanged}
              onRetry={picture.retry}
              onSourceError={picture.onError}
              onDrawn={onDrawn}
              standIn={standIn}
              overlay={
                shownPins.length > 0 || draft
                  ? (zoom) => <PicturePins pins={shownPins} zoom={zoom} draft={draft} />
                  : undefined
              }
            />
          ) : (
            <GestureDetector gesture={pullOrTap}>
              <View style={StyleSheet.absoluteFill} collapsable={false}>
                <Animated.View style={[StyleSheet.absoluteFill, resting]}>
                  <PageWait
                    failed={picture.failed}
                    retrying={picture.retrying}
                    standIn={standIn}
                    onRetry={picture.retry}
                  />
                </Animated.View>
              </View>
            </GestureDetector>
          ),
        )
      )}
    </View>
  );
}

const NO_PINS: MediaPin[] = [];

const styles = StyleSheet.create({
  black: { backgroundColor: "#000" },
  pager: { flex: 1 },
  area: { position: "absolute" },
  window: { position: "absolute", overflow: "hidden" },
});
