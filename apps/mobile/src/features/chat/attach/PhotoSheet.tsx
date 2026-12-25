import { Image } from "expo-image";
import { AssetField, MediaType, Query, usePermissions } from "expo-media-library";
import { memo, type RefObject, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { FlatList, StyleSheet, View } from "react-native";
import Animated, {
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { Icon, Pressable, PressScale, Text, useTheme } from "@/ui";
import { CHROME_MAX_SCALE } from "@/ui/type-scale";
import { GRID, PANEL } from "./geometry";
import { GlassButton, PanelGlass } from "./PanelGlass";
import { accessOf, type LibraryStatus, libraryStatus, readable } from "./routes";
import { CROSSFADE_MS, PANEL_OUT } from "./useAttachPanel";

/** The newest photos the grid shows; "All photos" opens the whole library (and videos) in the system's picker. */
const PAGE = 180;

export interface LibraryPhoto {
  /** The library's address (`ph://…`): the image view draws it, and it is the photo's id. */
  id: string;
  filename: string | null;
  width: number | null;
  height: number | null;
}

export interface PhotoLibrary {
  /** Newest first; empty until read. */
  photos: LibraryPhoto[];
  status: LibraryStatus;
}

/**
 * The library's newest photos, read as the panel opens (so the grid is ready when Photos is tapped) when access was
 * given before. It never asks: the panel goes back into the "+" for that (`routes`). Limited access reads the photos
 * the person chose.
 */
export function usePhotoLibrary(): PhotoLibrary {
  const [permission] = usePermissions({ granularPermissions: ["photo"] });
  const [photos, setPhotos] = useState<LibraryPhoto[] | null>(null);
  const access = accessOf(permission);
  const canRead = access !== null && readable(access);
  useEffect(() => {
    if (!canRead) return;
    let live = true;
    new Query()
      .eq(AssetField.MEDIA_TYPE, MediaType.IMAGE)
      .orderBy({ key: AssetField.CREATION_TIME, ascending: false })
      .limit(PAGE)
      .exeForMetadata()
      .then((list) => {
        if (live) setPhotos(list.map((a) => ({ id: a.id, filename: a.filename, width: a.width, height: a.height })));
      })
      // Unreadable after all: the "+"'s own picker takes over (`empty`).
      .catch(() => {
        if (live) setPhotos([]);
      });
    return () => {
      live = false;
    };
  }, [canRead]);
  return { photos: photos ?? [], status: libraryStatus(access, photos === null ? null : photos.length) };
}

/**
 * The library's photos in square cells, laid out at the sheet's full size (the panel scales it into the menu's
 * footprint and out of it). A tap picks a photo or lets it go; its place in the order shows in its corner. The cells
 * whose copies are flying to the field are cut on the frame the copies leave from them (`lifted`). A tap never takes
 * the keyboard away: it stays up under the panel.
 */
export function PhotoGrid({
  width,
  height,
  columns,
  bottom,
  library,
  selected,
  lifted,
  scrollY,
  onToggle,
}: {
  width: number;
  height: number;
  columns: number;
  /** Room under the last row for the controls over the sheet. */
  bottom: number;
  library: PhotoLibrary;
  selected: string[];
  lifted: ReadonlySet<string>;
  /** How far the grid is scrolled, read when the picked photos leave their cells. */
  scrollY: RefObject<number>;
  onToggle: (photo: LibraryPhoto, index: number) => void;
}) {
  const { t } = useTranslation();
  const slot = width / columns;
  // The panel grows into the grid only with photos to show (`photosRoute`); this is for the library changing under it.
  if (library.status !== "ready")
    return (
      <View style={[styles.note, { width, height, paddingBottom: bottom }]}>
        {library.status === "off" || library.status === "empty" ? (
          <Text variant="callout" tone="muted" style={styles.noteText} maxFontSizeMultiplier={CHROME_MAX_SCALE}>
            {library.status === "off" ? t("mobile.plus.noPhotos") : t("mobile.plus.photosEmpty")}
          </Text>
        ) : null}
      </View>
    );
  return (
    <FlatList
      key={columns}
      data={library.photos}
      numColumns={columns}
      keyExtractor={(p) => p.id}
      renderItem={({ item, index }) => (
        <PhotoCell
          photo={item}
          index={index}
          slot={slot}
          order={selected.indexOf(item.id) + 1}
          lifted={lifted.has(item.id)}
          label={t("mobile.plus.photo")}
          onToggle={onToggle}
        />
      )}
      extraData={`${selected.join()}|${[...lifted].join()}`}
      initialNumToRender={columns * 8}
      maxToRenderPerBatch={columns * 4}
      windowSize={5}
      keyboardShouldPersistTaps="always"
      keyboardDismissMode="none"
      showsVerticalScrollIndicator={false}
      scrollEventThrottle={16}
      onScroll={(e) => {
        scrollY.current = e.nativeEvent.contentOffset.y;
      }}
      contentContainerStyle={{ paddingBottom: bottom }}
      style={{ width, height }}
    />
  );
}

/** A photo's cell: the picture cut square, the panel showing between cells, its order in a ring when picked. */
const PhotoCell = memo(function PhotoCell({
  photo,
  index,
  slot,
  order,
  lifted,
  label,
  onToggle,
}: {
  photo: LibraryPhoto;
  index: number;
  slot: number;
  order: number;
  lifted: boolean;
  label: string;
  onToggle: (photo: LibraryPhoto, index: number) => void;
}) {
  const { colors, reducedMotion } = useTheme();
  const picked = order > 0;
  // The number stays while the ring fades out: let go, the photo still says which it was.
  const lastOrder = useRef(order);
  if (picked) lastOrder.current = order;
  const shown = useSharedValue(picked ? 1 : 0);
  useEffect(() => {
    shown.set(
      reducedMotion ? withTiming(picked ? 1 : 0, { duration: CROSSFADE_MS }) : withSpring(picked ? 1 : 0, PANEL_OUT),
    );
  }, [picked, reducedMotion, shown]);
  const badge = useAnimatedStyle(() => ({
    opacity: shown.get(),
    transform: [{ scale: 0.6 + 0.4 * shown.get() }],
  }));
  return (
    <Pressable
      onPress={() => onToggle(photo, index)}
      accessibilityRole="imagebutton"
      accessibilityLabel={label}
      accessibilityState={{ selected: picked }}
      style={{ width: slot, height: slot, opacity: lifted ? 0 : 1 }}
    >
      <View style={[styles.cell, { backgroundColor: colors.sunken }]}>
        <Image
          source={{ uri: photo.id }}
          recyclingKey={photo.id}
          contentFit="cover"
          cachePolicy="memory"
          transition={0}
          style={StyleSheet.absoluteFill}
        />
      </View>
      <Animated.View
        pointerEvents="none"
        style={[styles.badge, { backgroundColor: colors.ink, borderColor: colors.bg }, badge]}
      >
        <Text variant="footnote" style={[styles.badgeText, { color: colors.bg }]} maxFontSizeMultiplier={1}>
          {lastOrder.current > 0 ? String(lastOrder.current) : ""}
        </Text>
      </Animated.View>
    </Pressable>
  );
});

/**
 * The photos' controls over the sheet's bottom edge: ‹ back to the menu, and the pill. With nothing picked the pill
 * is "All photos" (the system's library, with albums and videos); with photos picked it turns to ink and says how
 * many it adds, growing to its words.
 */
export function PhotoBar({
  on,
  shown,
  count,
  onBack,
  onConfirm,
}: {
  on: boolean;
  shown: SharedValue<number>;
  count: number;
  onBack: () => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      <GlassButton on={on} shown={shown} label={t("mobile.common.back")} onPress={onBack}>
        <BackGlyph />
      </GlassButton>
      <ConfirmPill on={on} shown={shown} count={count} onPress={onConfirm} />
    </>
  );
}

function BackGlyph() {
  const { colors } = useTheme();
  return <Icon name="back" size={22} color={colors.ink} weight="semibold" />;
}

function ConfirmPill({
  on,
  shown,
  count,
  onPress,
}: {
  on: boolean;
  shown: SharedValue<number>;
  count: number;
  onPress: () => void;
}) {
  const { t } = useTranslation();
  const { colors, reducedMotion } = useTheme();
  const picked = count > 0;
  const words = picked ? t("mobile.plus.addPhotos", { count }) : t("mobile.plus.allPhotos");
  const ink = useSharedValue(picked ? 1 : 0);
  useEffect(() => {
    ink.set(withTiming(picked ? 1 : 0, { duration: CROSSFADE_MS }));
  }, [ink, picked]);
  // Its width follows its words: measured off a copy no one sees, sprung to (set at once the first time).
  const [measured, setMeasured] = useState(0);
  const width = useSharedValue(0);
  useEffect(() => {
    if (measured <= 0) return;
    const to = measured + PILL_PAD * 2;
    width.set(width.get() === 0 || reducedMotion ? to : withSpring(to, PANEL_OUT));
  }, [measured, reducedMotion, width]);
  const size = useAnimatedStyle(() => (width.get() > 0 ? { width: width.get() } : {}));
  const plain = useAnimatedStyle(() => ({ opacity: (1 - ink.get()) * shown.get() }));
  const inked = useAnimatedStyle(() => ({ opacity: ink.get() * shown.get() }));
  // The ink goes with the words: left behind, it would stay over the field while the panel goes.
  const fill = useAnimatedStyle(() => ({ opacity: ink.get() * shown.get() }));
  return (
    <View pointerEvents="box-none" style={styles.pillSlot}>
      <Text
        variant="body"
        numberOfLines={1}
        maxFontSizeMultiplier={CHROME_MAX_SCALE}
        onLayout={(e) => setMeasured(Math.ceil(e.nativeEvent.layout.width))}
        style={[styles.pillWords, styles.sizer]}
      >
        {words}
      </Text>
      <Animated.View style={[styles.pill, size]}>
        <PressScale
          to={0.95}
          haptic={false}
          onPress={onPress}
          accessibilityRole="button"
          accessibilityLabel={words}
          style={StyleSheet.absoluteFill}
        >
          <PanelGlass on={on} style={[StyleSheet.absoluteFill, styles.pillShape]} />
          <Animated.View
            pointerEvents="none"
            style={[StyleSheet.absoluteFill, styles.pillShape, { backgroundColor: colors.ink }, fill]}
          />
          <View pointerEvents="none" style={styles.pillLine}>
            <Animated.Text
              numberOfLines={1}
              maxFontSizeMultiplier={CHROME_MAX_SCALE}
              style={[styles.pillWords, { color: colors.ink }, plain]}
            >
              {t("mobile.plus.allPhotos")}
            </Animated.Text>
          </View>
          <View pointerEvents="none" style={styles.pillLine}>
            <Animated.Text
              numberOfLines={1}
              maxFontSizeMultiplier={CHROME_MAX_SCALE}
              style={[styles.pillWords, { color: colors.bg }, inked]}
            >
              {picked ? words : ""}
            </Animated.Text>
          </View>
        </PressScale>
      </Animated.View>
    </View>
  );
}

const PILL_PAD = 20;

const styles = StyleSheet.create({
  note: { alignItems: "center", justifyContent: "center", paddingHorizontal: 32, gap: 16 },
  noteText: { textAlign: "center" },
  cell: {
    position: "absolute",
    left: 0,
    top: 0,
    right: GRID.between,
    bottom: GRID.between,
    overflow: "hidden",
  },
  badge: {
    position: "absolute",
    right: GRID.between + 6,
    bottom: GRID.between + 6,
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: 2,
    alignItems: "center",
    justifyContent: "center",
  },
  badgeText: { fontWeight: "600", fontVariant: ["tabular-nums"] },
  pillSlot: { flex: 1, alignItems: "flex-end" },
  pill: { height: PANEL.control },
  pillShape: { borderRadius: PANEL.control / 2, borderCurve: "continuous" },
  pillWords: { fontWeight: "600" },
  // One line of the pill's words, in its middle (two, crossfading: "All photos" and "Add N photos").
  pillLine: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center" },
  sizer: { position: "absolute", right: 0, opacity: 0 },
});
