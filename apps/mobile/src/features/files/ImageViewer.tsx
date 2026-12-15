import { type ArtifactDetail, useArtifact } from "@agenteschat/client";
import { whoSees } from "@agenteschat/client/lib/drive";
import { formatBytes, mediaKindOfArtifact } from "@agenteschat/client/lib/files";
import { Image } from "expo-image";
import { LinearGradient } from "expo-linear-gradient";
import { useIsFocused, useNavigation } from "expo-router";
import { StatusBar } from "expo-status-bar";
import type { VideoPlayer as Player, VideoThumbnail } from "expo-video";
import {
  type ComponentProps,
  type MutableRefObject,
  type ReactNode,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { ActivityIndicator, Platform, StyleSheet, useWindowDimensions, View } from "react-native";
import {
  GestureDetector,
  GestureHandlerRootView,
  useExclusiveGestures,
  usePanGesture,
  useTapGesture,
} from "react-native-gesture-handler";
import PagerView from "react-native-pager-view";
import Animated, {
  cancelAnimation,
  ReduceMotion,
  type SharedValue,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import { useScreenReaderOn } from "@/lib/screen-reader";
import {
  CHROME_MAX_SCALE,
  haptics,
  Icon,
  IconButton,
  SCREEN_X,
  sidesPastFold,
  Text,
  TOUCH,
  useFoldRoom,
  useTheme,
} from "@/ui";
import { ThemeSchemeOverride } from "@/ui/theme";
import { useSettled } from "../chat/screen/opening";
import { useMediaPins, useOpenFileTalk, useTalkFocus } from "../live-files/talk/hooks";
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
import { useDirectory, useMeId, useOrgId } from "../shared/hooks";
import { showActionSheet } from "../shared/PickerSheet";
import { goBack } from "../shared/parts";
import { savedAt, useFileActions, useSavedWhen } from "./actions";
import {
  decodeFileList,
  fileInfo,
  initialViewerControls,
  type MediaView,
  viewerControls,
  viewerHeading,
  viewerMenu,
} from "./logic";
import { pictureKey, standInOf, usePicture, useRemoteFile } from "./source";
import { keptStill, ViewerVideo } from "./VideoPlayer";
import { ViewerToolbar } from "./ViewerToolbar";
import type { VideoMoment } from "./video-controls";
import { PageWait, ZoomPicture } from "./ZoomPicture";
import { awaySpeed, type PictureTap, pullCloses, pullDirection, pulledPlacement, type Size } from "./zoom";

/** The viewer pushed by a file link and the one growing out of a chat tile share the same gestures. */
export function useViewerControls() {
  const [{ chrome, zoomed }, update] = useReducer(viewerControls, initialViewerControls);
  const onPage = useCallback(() => update("page"), []);
  const onZoom = useCallback((now: boolean) => update(now ? "zoom" : "fit"), []);
  const onTap = useCallback(() => update("tap"), []);
  const setChrome = useCallback((visible: boolean) => update(visible ? "show" : "hide"), []);
  const reader = useScreenReaderOn();
  return { chrome: chrome || reader, zoomed, onTap, onZoom, onPage, setChrome };
}

/**
 * Full-screen media opened from a file link or Drive. Shares navigation, zoom, file actions and
 * conversation pins with the chat lightbox. A conversation pushes over this screen so Back returns
 * to the same page. A long press marks a point on the picture, a video retains the current moment.
 */
export function ImageViewer({
  files: rawFiles,
  at,
  focusId = null,
}: {
  files: string | string[] | undefined;
  at: string | undefined;
  focusId?: string | null;
}) {
  return (
    // Gestures get their own root in the modal (the app's sits under it). Toasts need none: the app's draw above any
    // screen, a modal included.
    <GestureHandlerRootView style={styles.screen}>
      <Viewer rawFiles={rawFiles} at={at} focusId={focusId} />
    </GestureHandlerRootView>
  );
}

const DIM = "rgba(255,255,255,0.76)";
const ANDROID = Platform.OS === "android";
/** The black between two pictures as they slide. */
export const GAP = 20;
/** A pull let go short of closing: back fast from the speed it was let go at, with the slightest bounce (it was thrown). */
const BACK_SPRING = { stiffness: 700, damping: 50, mass: 1 };
/** A pull that closes: the picture carries on the way it was going, at the speed it left the finger. */
const AWAY_SPRING = { stiffness: 180, damping: 26, mass: 1, overshootClamping: true };
/**
 * A pull that closes with reduced motion: the picture fades where it was let go, as the screen does. An opacity
 * change, kept with reduced motion (the system setting would otherwise skip it).
 */
const FADE_OUT = { duration: 180, reduceMotion: ReduceMotion.Never };
/** A video that has played past this (seconds): its line opens the conversation about that moment. */
export const PLAYED_S = 0.5;

function Viewer({
  rawFiles,
  at,
  focusId,
}: {
  rawFiles: string | string[] | undefined;
  at: string | undefined;
  focusId: string | null;
}) {
  const orgId = useOrgId();
  const { reducedMotion } = useTheme();
  const { width, height } = useWindowDimensions();
  const screen = useMemo(() => ({ width, height }), [width, height]);
  const pager = useRef<PagerView>(null);
  const files = useMemo(() => decodeFileList(rawFiles), [rawFiles]);
  const first = Math.min(Math.max(Math.trunc(Number(at)) || 0, 0), Math.max(files.length - 1, 0));
  const [index, setIndex] = useState(first);
  const [paging, setPaging] = useState(false);
  const { chrome, zoomed, onTap, onZoom, onPage, setChrome } = useViewerControls();
  // A finger on a video's timeline: the pages hold still under it.
  const [holding, setHolding] = useState(false);
  // Any touch on the bars starts a playing video's rest over (`ViewerVideo`): they go together.
  const [restTick, setRestTick] = useState(0);
  const touched = useCallback(() => setRestTick((n) => n + 1), []);
  // A screen pushed over the viewer (its conversation) lets the video's player go; back, it goes on from its moment.
  const focused = useIsFocused();
  // The pull to close, in finger travel (the picture follows it exactly down and up, loosely sideways), and how far a
  // closing picture carried on.
  const pullX = useSharedValue(0);
  const pullY = useSharedValue(0);
  const away = useSharedValue(0);
  // Closing once: a closing picture takes no other pull, and the viewer is one step back, never two.
  const leaving = useSharedValue(false);
  const drag = useDerivedValue(() => pullY.value + away.value);
  const current = files[index];
  const detail = useArtifact(orgId, current?.id ?? null, current?.version).data;
  const closed = useRef(false);
  const close = useCallback(() => {
    if (closed.current) return;
    closed.current = true;
    goBack();
  }, []);
  // The page it is on, kept in its route: a message's line about this picture, tapped in its conversation pushed over
  // it, comes back here rather than opening a second viewer (`fileUnder`).
  const navigation = useNavigation();
  useEffect(() => {
    navigation.setParams({ at: String(index) } as never);
  }, [navigation, index]);

  // ── The file's conversation (ADR 0208) ────────────────────────────────────────────────────────────────────────
  // A picture or a video (a PDF opens on its own screen); its comments, numbered as the conversation has them.
  const media = mediaKindOfArtifact(detail);
  const talkFile = media ? detail : undefined;
  const pins = useMediaPins(talkFile);
  const openTalk = useOpenFileTalk(talkFile);
  // A link or a notice named one of its messages: the conversation is pushed at it once the viewer is in.
  const settled = useSettled(false);
  useTalkFocus(talkFile, settled ? focusId : null);
  // The comment being written about a point: the person's pin on the spot, the number it will take, until it is sent.
  const meId = useMeId();
  const about = useTalkAbout(talkFile?.conversation?.channelId ?? "");
  const draft = useMemo(
    () => (talkFile ? draftPin(about, talkFile.id, meId ? { type: "user", id: meId } : null) : null),
    [about, talkFile, meId],
  );
  const openPin = useCallback((messageId: string) => openTalk({ messageId, selection: null }), [openTalk]);
  // A touch held on the picture marks the spot: the conversation opens about it, "About point 4 of the image".
  const markHere = useCallback(
    (where: { mark: Mark; time?: number }) => {
      if (!talkFile) return;
      haptics.medium();
      openTalk({ selection: commentSelection(pins, where, talkFile.shownVersion) });
    },
    [talkFile, pins, openTalk],
  );
  // The moment the video in sight is at (its page tells it): a played one's line opens the conversation about it.
  const videoClock = useRef<(() => number) | null>(null);
  const openLine = useCallback(() => {
    const time = media === "video" ? (videoClock.current?.() ?? 0) : 0;
    if (talkFile && time > PLAYED_S) openTalk({ selection: commentSelection(pins, { time }, talkFile.shownVersion) });
    else openTalk({ selection: null });
  }, [media, talkFile, pins, openTalk]);

  // The toolbar arrows page through the same gallery as a swipe.
  const turn = (to: number) => {
    if (reducedMotion) pager.current?.setPageWithoutAnimation(to);
    else pager.current?.setPage(to);
  };

  return (
    <View style={styles.screen} onAccessibilityEscape={close}>
      <StatusBar style="light" hidden={!chrome} animated />
      {/* Black under the pages: a screen of the stack, nothing of the one under it shows through as it is pulled. */}
      <View style={[StyleSheet.absoluteFill, styles.black]} />
      <PagerView
        ref={pager}
        // As wide as the screen and the gap: each page holds its picture at the screen's width, the gap's black on
        // either side, seen only as they slide.
        style={[styles.pager, { width: width + GAP, marginLeft: -GAP / 2 }]}
        initialPage={first}
        scrollEnabled={!zoomed && !holding && files.length > 1}
        overdrag
        offscreenPageLimit={1}
        onPageSelected={(e) => {
          const next = Math.round(e.nativeEvent.position);
          if (next !== index) onPage();
          setIndex(next);
        }}
        onPageScrollStateChanged={(e) => setPaging(e.nativeEvent.pageScrollState !== "idle")}
      >
        {files.map((f, i) => (
          <View
            key={`${f.id}@${f.version ?? ""}`}
            style={styles.page}
            collapsable={false}
            accessibilityElementsHidden={i !== index}
            importantForAccessibility={i === index ? "auto" : "no-hide-descendants"}
          >
            {/* The one in sight and one each side: they load as they come near. */}
            {Math.abs(i - index) <= 1 ? (
              <PageSlot visible={i === index}>
                <Page
                  id={f.id}
                  {...(f.version !== undefined ? { version: f.version } : {})}
                  {...(f.view ? { view: f.view } : {})}
                  screen={screen}
                  active={i === index}
                  focused={focused}
                  paging={paging}
                  pullX={pullX}
                  pullY={pullY}
                  away={away}
                  leaving={leaving}
                  draft={i === index ? draft : null}
                  pins={i === index && media === "image" ? pins : NO_PINS}
                  videoClock={videoClock}
                  chrome={chrome}
                  restTick={restTick}
                  drag={drag}
                  onChrome={setChrome}
                  onHold={setHolding}
                  onTap={onTap}
                  onZoom={onZoom}
                  onClose={close}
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
        index={index}
        count={files.length}
        chrome={chrome}
        zoomed={zoomed}
        drag={drag}
        width={width}
        onClose={close}
        onTurn={turn}
        onLine={openLine}
        onTouch={touched}
      />
    </View>
  );
}

/** Leave each native pager cell in place. The tapped photo mounts first, then its neighbours at
 * lower priority. A page selected in the meantime never waits for the background render. */
export function PageSlot({ visible, children }: { visible: boolean; children: ReactNode }) {
  const ready = useDeferredValue(true, visible);
  return visible || ready ? children : null;
}

const NO_PINS: MediaPin[] = [];

/**
 * One page: a picture (`ZoomPicture`) or a video (`PageVideo`, the whole screen under the bars, playing while in sight,
 * a tap on it going to its player) and, on the one in sight at 1×, the pull to close, there from the first frame: a
 * page still loading, or one that couldn't, is swiped away as a picture is. The picture stays under the finger
 * (`pulledPlacement`) and can be caught again while it springs back; let go, where it would come to rest decides
 * (`pullCloses`), and it leaves or springs back from the speed it was let go at. A picture's open comments are pinned
 * on it (ADR 0208): a tap on a pin opens its message, a touch held on the picture marks that point (`onMark`, the
 * draft's pin on it), any other tap shows or hides the bars.
 */
function Page({
  id,
  version,
  view,
  screen,
  active,
  paging,
  pullX,
  pullY,
  away,
  leaving,
  draft,
  pins,
  videoClock,
  focused,
  chrome,
  restTick,
  drag,
  onChrome,
  onHold,
  onTap,
  onZoom,
  onClose,
  onPin,
  onMark,
}: {
  id: string;
  version?: number;
  /** A picture or a video, when the place it opened from knew: drawn at once, before its details load. */
  view?: MediaView;
  screen: Size;
  active: boolean;
  paging: boolean;
  pullX: SharedValue<number>;
  pullY: SharedValue<number>;
  away: SharedValue<number>;
  leaving: SharedValue<boolean>;
  /** The comment being written about a point of this page's picture: its pin, on the page in sight. */
  draft: MediaPin | null;
  pins: MediaPin[];
  /** Where the page in sight tells the moment its video is at. */
  videoClock: MutableRefObject<(() => number) | null>;
  /** The viewer is the screen in front (nothing pushed over it): its video plays only then. */
  focused: boolean;
  /** The bars show: a video's controls show and rest with them. */
  chrome: boolean;
  restTick: number;
  drag: Readonly<SharedValue<number>>;
  onChrome: (shown: boolean) => void;
  onHold: (holding: boolean) => void;
  onTap: () => void;
  onZoom: (zoomed: boolean) => void;
  onClose: () => void;
  onPin: (messageId: string) => void;
  onMark: (where: { mark: Mark; time?: number }) => void;
}) {
  const orgId = useOrgId();
  const { reducedMotion } = useTheme();
  const artifact = useArtifact(orgId, id, version);
  const info = artifact.data ? fileInfo(artifact.data) : null;
  // Known from where it opened, else once its details load (a picture when they can't).
  const video = info ? info.view === "video" : view ? view === "video" : artifact.isError ? false : null;
  // A picture as its message drew it: the copy already on the phone, with no link to wait for, else the link the
  // message or the Drive holds. A video reads its own (`PageVideo`).
  const imageVersion = version ?? artifact.data?.shownVersion;
  const picture = usePicture(orgId, video === false ? id : null, imageVersion);
  // The server's small copy a tile drew of it (a Drive card's): there at once, under the whole picture until that is
  // drawn over it, with no spinner meanwhile.
  const standIn = useMemo(() => standInOf(id, imageVersion), [id, imageVersion]);
  const [whole, setWhole] = useState(false);
  const onDrawn = useCallback(() => {
    // A frame later, so the whole picture is on screen before the one under it goes.
    requestAnimationFrame(() => setWhole(true));
  }, []);
  const [zoomed, setZoomed] = useState(false);
  const zoomChanged = useCallback(
    (now: boolean) => {
      setZoomed(now);
      if (active) onZoom(now);
    },
    [active, onZoom],
  );
  // Its open comments' pins, on a picture (ADR 0208).
  const shownPins = useMemo(() => picturePins(pins), [pins]);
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
  // A comment's line about a moment of this video opened it: it starts there, once.
  const waiting = useRevealFor(id);
  const [startAt, setStartAt] = useState<number | undefined>(undefined);
  useEffect(() => {
    if (!waiting || video === null) return;
    if (video && waiting.selection.time !== undefined) setStartAt(waiting.selection.time);
    takeReveal(id);
  }, [waiting, video, id]);
  // Where a pull caught mid-spring started from, so the picture stays under the finger; the spot the finger took, from
  // the picture's center, which the picture shrinks around; and how much of it shows (it fades out with reduced motion).
  const from = useSharedValue({ x: 0, y: 0 });
  const grab = useSharedValue({ x: 0, y: 0 });
  const shown = useSharedValue(1);
  const pull = usePanGesture({
    enabled: active && !zoomed && !paging,
    activeOffsetY: [-10, 10],
    failOffsetX: [-10, 10],
    maxPointers: 1,
    onActivate: (e) => {
      "worklet";
      const resting = Math.abs(pullX.value) < 0.5 && Math.abs(pullY.value) < 0.5;
      cancelAnimation(pullX);
      cancelAnimation(pullY);
      from.value = { x: pullX.value, y: pullY.value };
      // From rest, where the finger is (in the window, as the picture fills it). Caught mid-spring, the spot it took
      // before, so the picture doesn't jump.
      if (resting)
        grab.value = {
          x: e.absoluteX - e.translationX - screen.width / 2,
          y: e.absoluteY - e.translationY - screen.height / 2,
        };
    },
    onUpdate: (e) => {
      "worklet";
      if (leaving.value) return;
      pullX.value = from.value.x + e.translationX;
      pullY.value = from.value.y + e.translationY;
    },
    onDeactivate: (e) => {
      "worklet";
      if (leaving.value) return;
      if (e.canceled) {
        pullX.value = withSpring(0, BACK_SPRING);
        pullY.value = withSpring(0, BACK_SPRING);
        return;
      }
      const travel = from.value.y + e.translationY;
      if (pullCloses(travel, e.velocityY, screen.height)) {
        leaving.value = true;
        if (reducedMotion) shown.value = withTiming(0, FADE_OUT);
        else {
          const direction = pullDirection(travel, e.velocityY);
          // The picture follows the finger 1:1 up and down, so the finger's speed is its own.
          away.value = withSpring(direction * screen.height, {
            ...AWAY_SPRING,
            velocity: awaySpeed(direction, e.velocityY),
          });
        }
        scheduleOnRN(onClose);
        return;
      }
      pullX.value = withSpring(0, { ...BACK_SPRING, velocity: e.velocityX });
      pullY.value = withSpring(0, { ...BACK_SPRING, velocity: e.velocityY });
    },
  });
  const placed = useAnimatedStyle(() => {
    if (!active) return { opacity: 1, transform: [{ translateX: 0 }, { translateY: 0 }, { scale: 1 }] };
    const at = pulledPlacement(pullX.value, pullY.value, screen, grab.value);
    return {
      opacity: shown.value,
      transform: [{ translateX: at.x }, { translateY: at.y + away.value }, { scale: at.scale }],
    };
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
      if (e.canceled || leaving.value) return;
      scheduleOnRN(tapPage);
    },
  });
  // A finger that moves first is the pull; one lifted before it moved, the tap.
  const pullOrTap = useExclusiveGestures(pull, tap);
  const key = picture.key;
  if (video)
    return (
      <PageVideo
        id={id}
        {...(version !== undefined ? { version } : {})}
        name={info?.name ?? ""}
        active={active && focused}
        startAt={startAt}
        videoClock={videoClock}
        chrome={chrome}
        restTick={restTick}
        drag={drag}
        tapRef={videoTap}
        onChrome={onChrome}
        onHold={onHold}
        layout={(surface, controls) => (
          <View style={screen}>
            {/* The picture moves under the pull; its controls stay with the bars, fading as they do. */}
            <Animated.View style={[screen, placed]}>
              <GestureDetector gesture={pullOrTap}>
                <View style={screen} collapsable={false}>
                  {surface}
                </View>
              </GestureDetector>
            </Animated.View>
            {controls}
          </View>
        )}
      />
    );
  return (
    <Animated.View style={[screen, placed]}>
      {standIn && !whole && !video ? (
        <Image
          source={standIn}
          contentFit="contain"
          transition={0}
          accessible={false}
          style={StyleSheet.absoluteFill}
        />
      ) : null}
      {video === false && picture.source ? (
        <ZoomPicture
          source={picture.source}
          cacheKey={key}
          screen={screen}
          pull={pull}
          enabled={active && !paging}
          active={active}
          onTap={tapped}
          onLongPress={active ? held : undefined}
          onZoom={zoomChanged}
          onRetry={picture.retry}
          onSourceError={picture.onError}
          onDrawn={onDrawn}
          standIn={standIn !== null}
          overlay={
            shownPins.length > 0 || draft
              ? (zoom) => <PicturePins pins={shownPins} zoom={zoom} draft={draft} />
              : undefined
          }
        />
      ) : (
        <GestureDetector gesture={pullOrTap}>
          <View style={screen} collapsable={false}>
            <PageWait
              failed={picture.failed}
              retrying={picture.retrying}
              standIn={standIn !== null && !video}
              onRetry={() => {
                picture.retry();
                if (artifact.isError) void artifact.refetch();
              }}
            />
          </View>
        </GestureDetector>
      )}
    </Animated.View>
  );
}

/**
 * A video's page: our player (`ViewerVideo`) over the whole screen, under the bars, from a link of its own read once
 * (`once`), so the app coming back to the front, or a new link anywhere, never starts it over. A player is mounted only
 * while its page is in sight (`active`): out of sight its cover shows, and back in sight it goes on from where it was,
 * playing if it played. One this phone can't play says so (it can still be sent, shared or opened in the Drive below).
 * Its controls show and rest with the bars (`chrome`, `restTick`: any touch on them); in sight, it tells the viewer the
 * moment it is at (`videoClock`), which the line of its conversation opens about once it has played (ADR 0208), and
 * goes to a comment's moment (`startAt`). In the lightbox, `handed` is what its tile in the message holds: the cover it
 * showed, its link while that has life ahead (the player starts from it at once) and its moment. `layout` places the
 * picture and the controls (the page that moves under a pull, and the controls over it).
 */
export function PageVideo({
  id,
  version,
  name,
  active,
  startAt,
  videoClock,
  handed,
  chrome,
  restTick,
  drag,
  tapRef,
  onChrome,
  onHold,
  onMoment,
  layout,
}: {
  id: string;
  version?: number | undefined;
  name: string;
  active: boolean;
  /** The moment it starts from (a comment's). */
  startAt: number | undefined;
  videoClock: MutableRefObject<(() => number) | null>;
  handed?:
    | {
        source: { uri: string; headers?: Record<string, string> } | null;
        frame: VideoThumbnail | null;
        moment: VideoMoment | null;
      }
    | undefined;
  chrome: boolean;
  restTick: number;
  drag: Readonly<SharedValue<number>>;
  /** Where the page's tap on the picture goes while a player is mounted. */
  tapRef: MutableRefObject<(() => void) | null>;
  onChrome: (shown: boolean) => void;
  onHold: (holding: boolean) => void;
  /** Where it was left and whether it played, as it changes (the lightbox gives it back to the tile). */
  onMoment?: ((moment: VideoMoment) => void) | undefined;
  layout: (surface: ReactNode, controls: ReactNode) => ReactNode;
}) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const { width } = useWindowDimensions();
  const barsBottom = useViewerBottom();
  // The tile's link failed to play: a link of its own instead, before saying it can't play.
  const [ownLink, setOwnLink] = useState(false);
  const fromTile = handed?.source && !ownLink ? handed.source : null;
  // A link of its own only when the tile handed none (opened from the Drive, a link, a notice, or an old link).
  const link = useRemoteFile(orgId, fromTile ? null : id, version, { once: true });
  // Its player: the moment it is at, read when its conversation opens.
  const player = useRef<Player | null>(null);
  const ownPlayer = useCallback((p: Player | null) => {
    player.current = p;
  }, []);
  useEffect(() => {
    if (!active) return;
    const read = () => {
      try {
        return player.current?.currentTime ?? 0;
      } catch {
        // Released with its page.
        return 0;
      }
    };
    videoClock.current = read;
    return () => {
      if (videoClock.current === read) videoClock.current = null;
    };
  }, [active, videoClock]);
  const [unplayable, setUnplayable] = useState(false);
  const source = useMemo(
    () => fromTile ?? (link.data ? { uri: link.data.uri, headers: link.data.headers } : null),
    [fromTile, link.data],
  );
  // The cover its message showed: it opens on it, never on black, while the player gets ready.
  const poster = handed?.frame ?? keptStill(pictureKey(id, version));
  // Where its player starts each time its page comes in sight, and whether it plays: the tile's moment first, else from
  // the start, playing; then where it was left. A comment's moment moves it there.
  const last = useRef<VideoMoment>(handed?.moment ?? { time: 0, playing: true });
  const jumped = useRef<number | undefined>(undefined);
  if (startAt !== undefined && startAt !== jumped.current) {
    jumped.current = startAt;
    last.current = { time: startAt, playing: last.current.playing };
  }
  const keep = useCallback(
    (moment: VideoMoment) => {
      last.current = moment;
      onMoment?.(moment);
    },
    [onMoment],
  );
  const cover = poster ? (
    <Image source={poster} contentFit="contain" transition={0} accessible={false} style={StyleSheet.absoluteFill} />
  ) : null;
  if (unplayable)
    return layout(
      <View style={[StyleSheet.absoluteFill, styles.center, styles.cantPlay]}>
        <Icon name="play" size={30} color={DIM} />
        <Text variant="footnote" style={[styles.cantPlayText, { color: DIM }]}>
          {t("mobile.files.video.cantPlay")}
        </Text>
      </View>,
      null,
    );
  if (!source)
    return layout(
      <>
        {link.isError ? null : cover}
        <PageWait icon="play" failed={link.isError} retrying={link.isFetching} onRetry={() => void link.refetch()} />
      </>,
      null,
    );
  // Out of sight: its cover, and no player.
  if (!active) return layout(cover, null);
  return (
    <ViewerVideo
      key={`${id}@${version ?? "latest"}${fromTile ? "" : ":own"}`}
      source={source}
      name={name}
      startAt={last.current.time}
      autoPlay={last.current.playing}
      jumpTo={startAt}
      poster={poster}
      onFailed={() => (fromTile ? setOwnLink(true) : setUnplayable(true))}
      onMoment={keep}
      onPlayer={ownPlayer}
      shown={chrome}
      onShown={onChrome}
      restTick={restTick}
      onHold={onHold}
      tapRef={tapRef}
      barWidth={width - SCREEN_X * 2}
      layout={(surface, bar) =>
        layout(
          surface,
          <VideoChrome visible={chrome} drag={drag} bottom={barsBottom}>
            {bar}
          </VideoChrome>,
        )
      }
    />
  );
}

/** One row on every page, so the timeline is in place even before metadata arrives. */
function useViewerBottom() {
  return Math.max(12, useSafeAreaInsets().bottom) + TOUCH + 8;
}

/** Shared by the viewer screen and chat lightbox. */
export function ViewerBars(props: ComponentProps<typeof BarContent>) {
  // Both ways into the viewer put controls over black or a dark gradient. Scope the palette
  // to the controls, so opening a conversation or sheet keeps the workspace's appearance.
  return (
    <ThemeSchemeOverride scheme="dark">
      <BarContent {...props} />
    </ThemeSchemeOverride>
  );
}

function BarContent({
  detail,
  index,
  count,
  chrome,
  zoomed,
  drag,
  width,
  onClose,
  onTurn,
  onLine,
  onDrive,
  onTouch,
}: {
  detail: ArtifactDetail | undefined;
  index: number;
  count: number;
  chrome: boolean;
  zoomed: boolean;
  drag: Readonly<SharedValue<number>>;
  width: number;
  onClose: () => void;
  onTurn: (to: number) => void;
  onLine: () => void;
  onDrive?: ((go: () => void) => void) | undefined;
  onTouch?: (() => void) | undefined;
}) {
  const { t, i18n } = useTranslation();
  const dir = useDirectory();
  const meId = useMeId() ?? "";
  const savedWhen = useSavedWhen();
  const insets = useSafeAreaInsets();
  const sides = sidesPastFold(insets, useFoldRoom());
  const paddingLeft = SCREEN_X + sides.left;
  const paddingRight = SCREEN_X + sides.right;
  const actions = useFileActions(detail);
  const media = mediaKindOfArtifact(detail);
  const info = detail ? fileInfo(detail) : null;
  const who = detail ? whoSees(t, detail, dir.nameOf, meId) : null;
  const heading =
    detail && info ? viewerHeading(dir.nameOf(detail.createdBy), info.name, savedWhen(savedAt(detail)), who) : null;
  const more = () => {
    if (!detail || !info || actions.busy) return;
    const type = t(`mobile.files.type.${info.type}`);
    const size = info.size === null ? type : `${type} · ${formatBytes(i18n.language, info.size)}`;
    const options = {
      download: { icon: "download", label: t("artifacts.download"), sub: size, onPress: () => void actions.download() },
      photos: { icon: "photos", label: t("mobile.files.savePhotos"), onPress: actions.savePhotos },
      share: { icon: "person", label: t("share.button"), sub: who ?? undefined, onPress: actions.shareSheet },
      drive: {
        icon: "drive",
        label: t("mobile.files.drive"),
        onPress: () => (onDrive ? onDrive(actions.drive) : actions.drive()),
      },
    } as const;
    const keys = viewerMenu(info.view, detail.inDrive !== false);
    showActionSheet(
      info.name,
      keys.map((key) => options[key]),
    );
  };
  const touch = media === "video" ? onTouch : undefined;
  return (
    <>
      <Chrome
        visible={chrome}
        drag={drag}
        onTouch={touch}
        style={[styles.top, { paddingTop: insets.top + 4, paddingLeft, paddingRight }]}
      >
        <LinearGradient pointerEvents="none" colors={SHADE_DOWN} locations={SHADE_STOPS} style={styles.shadeTop} />
        <IconButton
          icon={ANDROID ? "back" : "x"}
          label={ANDROID ? t("mobile.common.back") : t("mobile.common.close")}
          onPress={onClose}
          bar
        />
        <View accessible accessibilityRole="header" accessibilityLabel={heading?.spoken} style={styles.heading}>
          {heading ? (
            <>
              <Text variant="title" numberOfLines={1} maxFontSizeMultiplier={CHROME_MAX_SCALE}>
                {heading.title}
              </Text>
              <View style={styles.meta}>
                {who ? <Icon name="lock" size={12} color={DIM} /> : null}
                <Text variant="footnote" style={styles.date} numberOfLines={1} maxFontSizeMultiplier={CHROME_MAX_SCALE}>
                  {heading.subtitle}
                </Text>
              </View>
            </>
          ) : null}
        </View>
        <Tool
          icon="more"
          label={t("mobile.files.more")}
          busy={actions.busy === "download" || actions.busy === "photos"}
          disabled={!detail || actions.busy !== null}
          onPress={more}
        />
      </Chrome>
      <Chrome
        visible={chrome}
        drag={drag}
        onTouch={touch}
        style={[styles.bottom, { paddingBottom: Math.max(12, insets.bottom), paddingLeft, paddingRight }]}
      >
        <LinearGradient pointerEvents="none" colors={SHADE_UP} locations={SHADE_STOPS} style={styles.shadeBottom} />
        <ViewerToolbar
          width={width - paddingLeft - paddingRight}
          file={media ? detail : undefined}
          index={index}
          count={zoomed ? 0 : count}
          onTurn={onTurn}
          media={{
            onLine,
            share: (
              <Tool
                icon="share"
                label={t("mobile.files.sendCopy")}
                busy={actions.busy === "share"}
                disabled={!detail || actions.busy !== null}
                onPress={actions.share}
              />
            ),
          }}
        />
      </Chrome>
    </>
  );
}

/** The bars fade on a tap and under a pull. */
export function Chrome({
  visible,
  drag,
  style,
  onTouch,
  children,
}: {
  visible: boolean;
  drag: Readonly<SharedValue<number>>;
  style: object[];
  onTouch?: (() => void) | undefined;
  children: ReactNode;
}) {
  const shown = useSharedValue(visible ? 1 : 0);
  useEffect(() => {
    shown.value = withTiming(visible ? 1 : 0, { duration: 140 });
  }, [visible, shown]);
  const anim = useAnimatedStyle(() => ({
    opacity: shown.value * (1 - Math.min(Math.abs(drag.value) / 80, 1)),
  }));
  return (
    <Animated.View
      pointerEvents={visible ? "box-none" : "none"}
      accessibilityElementsHidden={!visible}
      importantForAccessibility={visible ? "auto" : "no-hide-descendants"}
      style={[...style, anim]}
      onTouchStart={onTouch}
    >
      {children}
    </Animated.View>
  );
}

/**
 * A video's controls in the viewer: over the picture just above the bottom bar (`bottom`, its height), on the screen's
 * sides (kept past a book fold, as the bar under them), coming and going with the bars and fading under a pull.
 */
export function VideoChrome({
  visible,
  drag,
  bottom,
  children,
}: {
  visible: boolean;
  drag: Readonly<SharedValue<number>>;
  bottom: number;
  children: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  const sides = sidesPastFold(insets, useFoldRoom());
  // Dark from the controls' middle down to the screen's foot (over the bottom bar's own shade, so no edge shows where
  // they meet), fading out well above them: the controls read over any video.
  const middle = (VIDEO_SHADE_PAST + TOUCH / 2) / (VIDEO_SHADE_PAST + TOUCH + bottom);
  return (
    <Chrome
      visible={visible}
      drag={drag}
      style={[styles.videoBar, { bottom, paddingLeft: SCREEN_X + sides.left, paddingRight: SCREEN_X + sides.right }]}
    >
      <LinearGradient
        pointerEvents="none"
        colors={VIDEO_SHADE}
        locations={[0, Math.min(0.9, middle), 1]}
        style={[styles.videoShade, { bottom: -bottom }]}
      />
      <ThemeSchemeOverride scheme="dark">{children}</ThemeSchemeOverride>
    </Chrome>
  );
}

/** Show progress in the same target that started the action. */
function Tool({
  icon,
  label,
  busy,
  disabled,
  onPress,
}: {
  icon: "more" | "share";
  label: string;
  busy: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  if (busy)
    return (
      <View accessible accessibilityLabel={label} accessibilityState={{ busy }} style={[styles.round, styles.center]}>
        <ActivityIndicator color={colors.ink} />
      </View>
    );
  return <IconButton bar icon={icon} label={label} disabled={disabled} onPress={onPress} />;
}

/** The bars' shade: dark under their words, gone past them (it fades with the bars). */
export const SHADE_DOWN = ["rgba(0,0,0,0.84)", "rgba(0,0,0,0.66)", "rgba(0,0,0,0)"] as const;
export const SHADE_UP = ["rgba(0,0,0,0)", "rgba(0,0,0,0.66)", "rgba(0,0,0,0.78)"] as const;
export const SHADE_STOPS = [0, 0.55, 1] as const;
/** How far the shade runs past a bar into the picture. */
const SHADE_PAST = 56;
/** The shade behind a video's controls (one touch target tall): how dark under them, how far above. */
const VIDEO_SHADE = ["rgba(0,0,0,0)", "rgba(0,0,0,0.42)", "rgba(0,0,0,0.42)"] as const;
const VIDEO_SHADE_PAST = 96;

/** The bars' and the buttons' styles, shared with the lightbox (`Lightbox`). */
export const viewerStyles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "transparent" },
  black: { backgroundColor: "#000" },
  pager: { flex: 1 },
  page: { alignItems: "center", justifyContent: "center" },
  // A video's controls, over the picture, on the screen's sides.
  videoBar: { position: "absolute", left: 0, right: 0, paddingHorizontal: SCREEN_X },
  videoShade: { position: "absolute", left: 0, right: 0, top: -VIDEO_SHADE_PAST },
  cantPlay: { gap: 8, paddingHorizontal: 32 },
  cantPlayText: { textAlign: "center" },
  top: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingBottom: 8,
  },
  heading: { flex: 1, minWidth: 0, alignItems: ANDROID ? "flex-start" : "center" },
  meta: { flexDirection: "row", alignItems: "center", gap: 4 },
  date: { flexShrink: 1, color: DIM },
  shadeTop: { position: "absolute", top: 0, left: 0, right: 0, bottom: -SHADE_PAST },
  shadeBottom: { position: "absolute", top: -SHADE_PAST, left: 0, right: 0, bottom: 0 },
  round: { width: TOUCH, height: TOUCH, borderRadius: TOUCH / 2 },
  center: { alignItems: "center", justifyContent: "center" },
  bottom: { position: "absolute", left: 0, right: 0, bottom: 0, paddingTop: 8 },
});

const styles = viewerStyles;
