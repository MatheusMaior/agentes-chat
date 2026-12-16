import { Image } from "expo-image";
import { memo, useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Platform, StyleSheet, View } from "react-native";
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { Icon, PressScale, useReducedMotion } from "@/ui";
import type { LightboxItem } from "../lightbox/store";
import { useColors, useOrgId } from "../shared/hooks";
import { messagePicture, STRIP, stripFrames } from "./logic";
import { pictureFade, useTilePicture } from "./source";
import { keptStill } from "./VideoPlayer";

const LOOK = Platform.OS === "android" ? "android" : "ios";
/** The frames glide to their places as the page turns, on the UI thread. */
const GLIDE = { duration: 240, easing: Easing.out(Easing.cubic) };
/** Frames kept drawn past either edge: one gliding out leaves in sight, one coming in is there before it shows. */
const PAST = 64;
/** A frame's target grows past its thin side, up and down, to a finger's. */
const REACH = { top: 8, bottom: 8 };

/**
 * The album's pictures under the viewer's words, the one in sight among them (ADR 0208's viewer, the approved look):
 * on iOS thin frames with the one in sight at its own shape in the middle, as Photos draws its strip; on Android
 * squares with the one in sight ringed. Each frame is the tile's own small copy (the one the conversation drew, from
 * the cache) or a video's kept cover; a tap turns to its page. They glide to their places as the pages turn; only the
 * ones near the screen are drawn.
 */
export function ViewerStrip({
  items,
  index,
  ratio,
  width,
  onTurn,
}: {
  items: readonly LightboxItem[];
  index: number;
  /** The shape of the one in sight (width over height), when known. */
  ratio: number | null;
  /** The screen's width: the strip runs edge to edge, the one in sight in its middle. */
  width: number;
  onTurn: (to: number) => void;
}) {
  const frames = useMemo(
    () => stripFrames(items.length, index, ratio, width / 2, LOOK),
    [items.length, index, ratio, width],
  );
  const height = LOOK === "android" ? STRIP.android.size : STRIP.ios.height;
  return (
    <View style={[styles.strip, { width, height }]}>
      {items.map((item, i) => {
        const frame = frames[i];
        if (!frame || frame.left + frame.width < -PAST || frame.left > width + PAST) return null;
        return (
          <Frame
            key={item.key}
            item={item}
            index={i}
            count={items.length}
            left={frame.left}
            width={frame.width}
            current={i === index}
            onTurn={onTurn}
          />
        );
      })}
    </View>
  );
}

const Frame = memo(function Frame({
  item,
  index,
  count,
  left,
  width,
  current,
  onTurn,
}: {
  item: LightboxItem;
  index: number;
  count: number;
  left: number;
  width: number;
  current: boolean;
  onTurn: (to: number) => void;
}) {
  const { t } = useTranslation();
  const c = useColors();
  const reduced = useReducedMotion();
  const x = useSharedValue(left);
  const w = useSharedValue(width);
  useEffect(() => {
    x.value = reduced ? left : withTiming(left, GLIDE);
    w.value = reduced ? width : withTiming(width, GLIDE);
  }, [left, width, reduced, x, w]);
  const place = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }], width: w.value }));
  const video = item.kind === "video";
  const label = t(video ? "mobile.files.album.videoOf" : "mobile.files.imageOf", { index: index + 1, count });
  return (
    <Animated.View style={[styles.frame, LOOK === "android" ? styles.square : styles.thin, place]}>
      <PressScale
        haptic={false}
        to={0.92}
        onPress={() => onTurn(index)}
        hitSlop={REACH}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ selected: current }}
        style={[StyleSheet.absoluteFill, styles.clip, { backgroundColor: c.sunken }]}
      >
        {video ? <VideoFace item={item} /> : <PictureFace item={item} />}
      </PressScale>
      {current && LOOK === "android" ? (
        <View pointerEvents="none" style={[styles.ring, { borderColor: c.ink }]} />
      ) : null}
    </Animated.View>
  );
});

function PictureFace({ item }: { item: LightboxItem }) {
  const orgId = useOrgId();
  const tile = messagePicture(item.file);
  // Only the server's small copy: a frame never loads a whole file (one it makes none of keeps the quiet tile).
  const picture = useTilePicture(orgId, tile.small ? tile.id : null, tile.version, {
    points: STRIP.ios.max,
    small: tile.small,
  });
  if (!picture.source || picture.failed) return null;
  return (
    <Image
      source={picture.source}
      recyclingKey={picture.key}
      cachePolicy="memory-disk"
      contentFit="cover"
      transition={pictureFade(picture.key)}
      onError={picture.onError}
      accessible={false}
      style={StyleSheet.absoluteFill}
    />
  );
}

/** A video's frame: the cover its tile made, else its mark. */
function VideoFace({ item }: { item: LightboxItem }) {
  const c = useColors();
  const still = keptStill(item.key);
  return still ? (
    <Image source={still} contentFit="cover" transition={0} accessible={false} style={StyleSheet.absoluteFill} />
  ) : (
    <View style={styles.mark}>
      <Icon name="play" size={12} color={c.muted} filled />
    </View>
  );
}

const { ring, ringGap, radius: squareRadius, size } = STRIP.android;
const RING_OUT = ring + ringGap;

const styles = StyleSheet.create({
  strip: { overflow: "visible" },
  frame: { position: "absolute", top: 0, left: 0 },
  thin: { height: STRIP.ios.height, borderRadius: STRIP.ios.radius },
  square: { height: size, borderRadius: squareRadius },
  clip: { overflow: "hidden", borderRadius: LOOK === "android" ? squareRadius : STRIP.ios.radius },
  // Around the one in sight, `ringGap` out, its corners following the square's (inside it, the square's radius plus
  // the gap).
  ring: {
    position: "absolute",
    top: -RING_OUT,
    left: -RING_OUT,
    right: -RING_OUT,
    bottom: -RING_OUT,
    borderWidth: ring,
    borderRadius: squareRadius + RING_OUT,
  },
  mark: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, alignItems: "center", justifyContent: "center" },
});
