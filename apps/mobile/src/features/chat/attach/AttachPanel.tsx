import { BlurView } from "expo-blur";
import { useCameraPermissions } from "expo-camera";
import { File } from "expo-file-system";
import { Image } from "expo-image";
import { useIsFocused } from "expo-router";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Platform, Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import { OverKeyboardView } from "react-native-keyboard-controller";
import Animated, {
  type DerivedValue,
  Extrapolation,
  interpolate,
  type SharedValue,
  useAnimatedStyle,
  useDerivedValue,
} from "react-native-reanimated";
import { COMPOSER_FILE_RADIUS, haptics, Icon, PressScale, Text, useTheme } from "@/ui";
import { CHROME_MAX_SCALE } from "@/ui/type-scale";
import { MAX_PENDING, type PendingFile } from "../AttachmentStrip";
import { CARD_H, CARD_W, picIn, picRadius } from "../attachment-size";
import type { PlusPick } from "../sheets";
import { askCamera, askPhotos } from "./ask";
import { CameraBar, type CameraHandle, CameraPane, type Facing, type Flash } from "./CameraSheet";
import {
  barInset,
  cellFrame,
  type Flight,
  type Frame,
  gridColumns,
  landingGuess,
  leavingFrame,
  mix,
  onScreen,
  PANEL,
  type PanelFrames,
} from "./geometry";
import { readyToUpload } from "./library-photo";
import { type MenuRow, opensInPanel } from "./menu";
import { PanelGlass } from "./PanelGlass";
import { type LibraryPhoto, PhotoBar, PhotoGrid, usePhotoLibrary } from "./PhotoSheet";
import { UPLOAD_TYPE, uploadFormat, uploadName } from "./photo-file";
import { accessOf, cameraRoute, type PanelRoute, photosRoute } from "./routes";
import {
  type AttachLink,
  PANEL_OUT,
  type PanelSheet,
  type AttachPanel as PanelState,
  useAttachPanel,
} from "./useAttachPanel";

const NOTHING_LIFTED: ReadonlySet<string> = new Set();
/** A file's card in the field: a photo lands on its picture (`picIn`), in that picture's corner. */
const CARD = { w: CARD_W, h: CARD_H };
const PIC_RADIUS = picRadius(COMPOSER_FILE_RADIUS);
/**
 * The longest a pick waits for the panel to have read its access (it reads it as it opens, in a few hundredths of a
 * second): past it, the "+"'s own way takes over rather than the tap doing nothing.
 */
const WAIT_MS = 1000;

/** A file for the field, before it has an id. */
export type NewFile = Omit<PendingFile, "id" | "state">;

export interface AttachPanelProps {
  /** The conversation's hold on the panel (`useAttachLink`): the "+", the way to open it, the field's thumbnails. */
  link: AttachLink;
  /** How many more files the message takes. */
  room: number;
  /** Puts what was picked in the field: answers their entries there, in order (fewer past the limit). */
  onAdd: (files: NewFile[]) => PendingFile[];
  /** A pick that isn't the panel's own, once the panel is gone: a file, Paste, GIFs, a summary, a reminder, or the
   * whole library ("All photos") in the system's picker. */
  onPick: (pick: PlusPick) => void;
}

/**
 * The "+"'s attachment panel (iOS): it grows out of the "+" as a menu of glass over the keyboard, which stays up
 * under it, and grows on into the newest photos or the camera, in place. Picked photos leave their cells and fly
 * into their thumbnails in the field while the panel goes back into the "+"; a picture taken leaves as the whole
 * preview. Anything else the menu offers closes it and goes on as the "+"'s sheet does (`onPick`). Android keeps the
 * sheet: its blur can't see through the window over the keyboard, and its photo access goes through the system's
 * picker.
 */
export function AttachPanel(props: AttachPanelProps) {
  return Platform.OS === "ios" ? <PanelHost {...props} /> : null;
}

function PanelHost({ link, ...rest }: AttachPanelProps) {
  const panel = useAttachPanel(link);
  const focused = useIsFocused();
  const { mode, frames, dismiss } = panel;
  // Another screen over the conversation (a notification opened): the panel isn't left over it.
  useEffect(() => {
    if (!focused && mode !== "closed") dismiss();
  }, [focused, mode, dismiss]);
  const visible = mode !== "closed" && frames !== null;
  return (
    <OverKeyboardView visible={visible}>
      {visible ? <PanelBody panel={panel} frames={frames} {...rest} /> : null}
    </OverKeyboardView>
  );
}

function PanelBody({
  panel,
  frames,
  room,
  onAdd,
  onPick,
}: Omit<AttachPanelProps, "link"> & { panel: PanelState; frames: PanelFrames }) {
  const { t } = useTranslation();
  const screen = useWindowDimensions();
  const { mode, sheet, closing, flights } = panel;
  const [selected, setSelected] = useState<string[]>([]);
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const [facing, setFacing] = useState<Facing>("back");
  const [flash, setFlash] = useState<Flash>("off");
  const camera = useRef<CameraHandle>(null);
  const capturing = useRef(false);
  const scrollY = useRef(0);
  const library = usePhotoLibrary();
  const [cameraPermission] = useCameraPermissions();
  const cameraAccess = accessOf(cameraPermission);
  const waiting = useRef<PanelSheet | null>(null);
  const waitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flying = flights.length > 0;
  const sheetActive = mode === sheet && !flying && !closing;
  const columns = gridColumns(frames.sheet.w);
  const inset = barInset(frames.radius.sheet);
  const barRoom = inset + PANEL.control + PANEL.edge;
  // What is already waiting in the field: a new thumbnail lands after them.
  const before = MAX_PENDING - room;
  const lifted = useMemo(
    () => (panel.launched ? new Set(flights.map((f) => f.uri)) : NOTHING_LIFTED),
    [flights, panel.launched],
  );
  const rect = usePanelRect(panel, frames);
  const { open, sheetShown } = panel;
  const sheetFrame = frames.sheet;
  const openFade = useDerivedValue(() => interpolate(open.get(), [0.12, 0.6], [0, 1], Extrapolation.CLAMP));
  // The controls' glyphs and ink: with the sheet's contents, and gone before the panel is back to the "+"'s size.
  const controls = useDerivedValue(() => sheetShown.get() * openFade.get());
  // The controls ride the panel's bottom edge at its scale: they grow out of the menu with the sheet, and go back into
  // the "+" with it (a photo added, a dismiss), never left behind over the field.
  const barLift = inset + PANEL.control;
  const barTop = sheetFrame.y + sheetFrame.h - barLift;
  const barRide = useAnimatedStyle(() => {
    const r = rect.get();
    const k = r.w / sheetFrame.w;
    return {
      transform: [{ translateX: r.x - sheetFrame.x }, { translateY: r.y + r.h - barLift * k - barTop }, { scale: k }],
    };
  });

  const routeOf = (into: PanelSheet): PanelRoute =>
    into === "photos" ? photosRoute(library.status, room) : cameraRoute(cameraAccess, room);
  const stopWaiting = () => {
    waiting.current = null;
    if (waitTimer.current !== null) clearTimeout(waitTimer.current);
    waitTimer.current = null;
  };
  const go = (into: PanelSheet, route: PanelRoute) => {
    switch (route) {
      case "sheet":
        panel.showSheet(into);
        return;
      case "ask":
        panel.askFor(into, into === "photos" ? askPhotos : askCamera);
        return;
      case "wait":
        waiting.current = into;
        waitTimer.current = setTimeout(() => {
          if (waiting.current !== into) return;
          stopWaiting();
          panel.dismiss(() => onPick(into));
        }, WAIT_MS);
        return;
      default:
        panel.dismiss(() => onPick(into));
    }
  };
  const pick = (p: PlusPick) => {
    stopWaiting();
    if (opensInPanel(p)) go(p, routeOf(p));
    else panel.dismiss(() => onPick(p));
  };
  // A pick made before the panel had read its access goes as soon as it has (no dependencies: the answer is read
  // from this render's library and camera).
  useEffect(() => {
    const into = waiting.current;
    if (!into) return;
    const route = routeOf(into);
    if (route === "wait") return;
    stopWaiting();
    if (mode === "menu" && !closing) go(into, route);
  });
  useEffect(
    () => () => {
      if (waitTimer.current !== null) clearTimeout(waitTimer.current);
    },
    [],
  );
  const back = () => {
    setSelected([]);
    panel.backToMenu();
  };
  const toggle = useCallback(
    (photo: LibraryPhoto) => {
      const now = selectedRef.current;
      if (now.includes(photo.id)) {
        haptics.selection();
        setSelected(now.filter((id) => id !== photo.id));
        return;
      }
      if (now.length >= room) {
        haptics.warning();
        return;
      }
      haptics.selection();
      setSelected([...now, photo.id]);
    },
    [room],
  );

  /** Each file starts being made once its photo has landed, so it is ready (or nearly) when the message goes. */
  const warmUp = (files: PendingFile[]) =>
    setTimeout(() => {
      for (const f of files) void readyToUpload(f).catch(() => undefined);
    }, PANEL_OUT.duration + 200);

  const confirm = () => {
    if (flying || closing) return;
    // Nothing picked: the pill is "All photos", the whole library (albums, videos) in the system's picker.
    if (selected.length === 0) {
      panel.dismiss(() => onPick("photos"));
      return;
    }
    const chosen = selected.flatMap((id) => {
      const index = library.photos.findIndex((p) => p.id === id);
      const photo = library.photos[index];
      return photo ? [{ photo, index }] : [];
    });
    haptics.medium();
    const added = onAdd(
      chosen.map(({ photo }) => {
        // What it goes up as is settled from its original at send (`readyToUpload`); its name says so meanwhile.
        const format = uploadFormat(photo.filename);
        return {
          uri: photo.id,
          name: uploadName(photo.filename, format),
          type: UPLOAD_TYPE[format],
          ...(photo.width && photo.height ? { width: photo.width, height: photo.height } : {}),
        };
      }),
    );
    const leaving = added.flatMap((file, i): Flight[] => {
      const from = chosen.find((c) => c.photo.id === file.uri);
      if (!from) return [];
      const cell = cellFrame(from.index, columns, frames.sheet.w, scrollY.current);
      return [
        {
          id: file.id,
          uri: file.uri,
          from: leavingFrame(cell, frames.sheet),
          fromRadius: 0,
          guess: picIn(landingGuess(frames.circle, before + i, CARD)),
        },
      ];
    });
    panel.leaveWith(leaving);
    warmUp(added);
  };

  const shoot = async () => {
    if (capturing.current || flying || closing) return;
    if (room <= 0) {
      haptics.warning();
      return;
    }
    capturing.current = true;
    haptics.medium();
    try {
      const shot = await camera.current?.take();
      if (!shot) {
        haptics.error();
        return;
      }
      const bytes = new File(shot.uri).size;
      const added = onAdd([
        {
          uri: shot.uri,
          name: "photo.jpg",
          type: "image/jpeg",
          width: shot.width,
          height: shot.height,
          ...(bytes ? { size: bytes } : {}),
        },
      ]);
      const file = added[0];
      if (!file) {
        panel.dismiss();
        return;
      }
      // The picture leaves as the whole preview, the sheet's own corners and all.
      panel.leaveWith([
        {
          id: file.id,
          uri: file.uri,
          from: frames.sheet,
          fromRadius: frames.radius.sheet,
          guess: picIn(landingGuess(frames.circle, before, CARD)),
        },
      ]);
    } finally {
      capturing.current = false;
    }
  };

  return (
    <View accessibilityViewIsModal pointerEvents={flying ? "none" : "box-none"} style={StyleSheet.absoluteFill}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("mobile.common.close")}
        onPress={() => panel.dismiss()}
        style={StyleSheet.absoluteFill}
      />
      <PanelSurface
        panel={panel}
        frames={frames}
        rect={rect}
        openFade={openFade}
        interactive={mode === "menu" && !closing ? "menu" : sheetActive ? "sheet" : "none"}
        menu={<PanelMenu rows={panel.rows} width={frames.menu.w} height={frames.menu.h} onPick={pick} />}
        sheet={
          sheet === "camera" ? (
            <CameraPane
              ref={camera}
              width={frames.sheet.w}
              height={frames.sheet.h}
              allowed={Boolean(cameraAccess?.granted)}
              running={mode === "camera"}
              facing={facing}
              flash={flash}
              lifted={panel.launched}
            />
          ) : (
            <PhotoGrid
              width={frames.sheet.w}
              height={frames.sheet.h}
              columns={columns}
              bottom={barRoom}
              library={library}
              selected={selected}
              lifted={lifted}
              scrollY={scrollY}
              onToggle={toggle}
            />
          )
        }
      />
      {/* The sheet's controls sit beside the panel, not in it: glass under its faded layers draws nothing. */}
      <Animated.View
        pointerEvents={sheetActive ? "box-none" : "none"}
        style={[
          styles.bar,
          { left: frames.sheet.x, width: frames.sheet.w, top: barTop, paddingHorizontal: inset },
          barRide,
        ]}
      >
        {sheet === "camera" ? (
          <CameraBar
            on={sheetActive}
            shown={controls}
            flash={flash}
            onBack={back}
            onShoot={() => void shoot()}
            onFlip={() => {
              haptics.selection();
              setFacing((was) => (was === "back" ? "front" : "back"));
            }}
            onFlash={() => {
              haptics.selection();
              setFlash((was) => (was === "off" ? "on" : "off"));
            }}
          />
        ) : (
          <PhotoBar on={sheetActive} shown={controls} count={selected.length} onBack={back} onConfirm={confirm} />
        )}
      </Animated.View>
      {/* Over everything, the field included: the last of the way is over the composer. */}
      {flights.map((f) => (
        <FlyingPhoto
          key={f.id}
          flight={f}
          shown={panel.launched}
          attach={panel.attach}
          targets={panel.targets}
          screenW={screen.width}
          onReady={panel.copyReady}
        />
      ))}
    </View>
  );
}

interface PanelRect {
  x: number;
  y: number;
  w: number;
  h: number;
  r: number;
}

/** Where the panel is on the screen, frame by frame: the circle, the menu or the sheet, or on its way between them. */
function usePanelRect(panel: PanelState, frames: PanelFrames): DerivedValue<PanelRect> {
  const { open, morph } = panel;
  const { circle, menu: m, sheet: s, radius } = frames;
  return useDerivedValue(() => {
    const k = morph.get();
    const o = open.get();
    return {
      x: mix(o, circle.x, mix(k, m.x, s.x)),
      y: mix(o, circle.y, mix(k, m.y, s.y)),
      w: mix(o, circle.w, mix(k, m.w, s.w)),
      h: mix(o, circle.h, mix(k, m.h, s.h)),
      r: mix(o, radius.circle, mix(k, radius.menu, radius.sheet)),
    };
  });
}

/**
 * The one surface: the "+"'s circle, then the menu, then the sheet, never two views handing off, so its corners and
 * its glass stay continuous. What it shows is laid out at its own size and scaled to the panel's width (the grid
 * shrinks into the menu's footprint and the menu blows up out of it). Its own opacity is never animated (it carries
 * the glass): each layer in it fades instead, a beat after it opens so the circle reads as a circle first.
 */
function PanelSurface({
  panel,
  frames,
  rect,
  openFade,
  interactive,
  menu,
  sheet,
}: {
  panel: PanelState;
  frames: PanelFrames;
  rect: DerivedValue<PanelRect>;
  /** Its contents' share of the way out of the circle: the circle reads as the circle first. */
  openFade: DerivedValue<number>;
  interactive: "menu" | "sheet" | "none";
  menu: ReactNode;
  sheet: ReactNode;
}) {
  const { scheme } = useTheme();
  const { menuShown, sheetShown, blur, closing } = panel;
  const { menu: m, sheet: s } = frames;
  const frame = useAnimatedStyle(() => {
    const r = rect.get();
    return { left: r.x, top: r.y, width: r.w, height: r.h };
  });
  const shape = useAnimatedStyle(() => ({ borderRadius: rect.get().r }));
  const menuStyle = useAnimatedStyle(() => ({
    opacity: menuShown.get() * openFade.get(),
    transform: [{ scale: rect.get().w / m.w }],
  }));
  const sheetStyle = useAnimatedStyle(() => ({
    opacity: sheetShown.get() * openFade.get(),
    transform: [{ scale: rect.get().w / s.w }],
  }));
  // Below 1: a full blur's tint reads as the panel dimming rather than softening.
  const blurStyle = useAnimatedStyle(() => ({ opacity: blur.get() * 0.85 * openFade.get() }));
  return (
    <Animated.View pointerEvents="box-none" style={[styles.panel, frame]}>
      <PanelGlass on={!closing} style={[StyleSheet.absoluteFill, shape]} />
      {/* The clip is here, not on the panel: no glass sits under an `overflow: hidden`. */}
      <Animated.View pointerEvents="box-none" style={[StyleSheet.absoluteFill, styles.clip, shape]}>
        <Animated.View
          pointerEvents={interactive === "sheet" ? "auto" : "none"}
          style={[styles.content, { width: s.w, height: s.h }, sheetStyle]}
        >
          {sheet}
        </Animated.View>
        <Animated.View
          pointerEvents={interactive === "menu" ? "auto" : "none"}
          style={[styles.content, { width: m.w, height: m.h }, menuStyle]}
        >
          {menu}
        </Animated.View>
        <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, blurStyle]}>
          <BlurView intensity={20} tint={scheme === "dark" ? "dark" : "light"} style={StyleSheet.absoluteFill} />
        </Animated.View>
      </Animated.View>
    </Animated.View>
  );
}

/** The menu: a row per pick, its icon under the "+"'s glyph and its words. */
function PanelMenu({
  rows,
  width,
  height,
  onPick,
}: {
  rows: MenuRow[];
  width: number;
  height: number;
  onPick: (pick: PlusPick) => void;
}) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  return (
    <View style={[styles.menu, { width, height }]}>
      {rows.map((row) => (
        <PressScale
          key={row.pick}
          onPress={() => onPick(row.pick)}
          accessibilityRole="button"
          accessibilityLabel={t(row.label)}
          style={styles.row}
          contentStyle={styles.rowIn}
        >
          <Icon name={row.icon} size={22} color={colors.ink} />
          <Text variant="body" numberOfLines={1} maxFontSizeMultiplier={CHROME_MAX_SCALE} style={styles.rowLabel}>
            {t(row.label)}
          </Text>
        </PressScale>
      ))}
    </View>
  );
}

/**
 * A photo's copy on its way to its thumbnail: from its cell (or the whole preview) to the thumbnail's frame in the
 * field as it was measured (`targets`), or to where it should be until then. The thumbnail shows on the frame the
 * copy lands and goes, so the photo is never on the screen twice.
 */
function FlyingPhoto({
  flight,
  shown,
  attach,
  targets,
  screenW,
  onReady,
}: {
  flight: Flight;
  /** Drawn: until every copy is, each one waits over its cell unseen (`launched`). */
  shown: boolean;
  attach: SharedValue<number>;
  targets: SharedValue<Record<string, Frame>>;
  screenW: number;
  onReady: (id: string) => void;
}) {
  const { colors } = useTheme();
  const style = useAnimatedStyle(() => {
    const a = attach.get();
    const to = onScreen(targets.get()[flight.id] ?? flight.guess, screenW);
    return {
      left: mix(a, flight.from.x, to.x),
      top: mix(a, flight.from.y, to.y),
      width: mix(a, flight.from.w, to.w),
      height: mix(a, flight.from.h, to.h),
      borderRadius: mix(a, flight.fromRadius, PIC_RADIUS),
    };
  });
  return (
    <Animated.View
      pointerEvents="none"
      style={[styles.flying, { backgroundColor: colors.sunken }, style, !shown && styles.unseen]}
    >
      <Image
        source={{ uri: flight.uri }}
        contentFit="cover"
        transition={0}
        priority="high"
        onLoad={() => onReady(flight.id)}
        onError={() => onReady(flight.id)}
        style={StyleSheet.absoluteFill}
      />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  panel: { position: "absolute" },
  clip: { overflow: "hidden", borderCurve: "continuous" },
  content: { position: "absolute", left: 0, top: 0, transformOrigin: "top left" },
  menu: { paddingVertical: PANEL.menuPad },
  row: { height: PANEL.row },
  rowIn: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16 },
  rowLabel: { flexShrink: 1 },
  bar: {
    position: "absolute",
    height: PANEL.control,
    transformOrigin: "top left",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  flying: { position: "absolute", overflow: "hidden", borderCurve: "continuous" },
  unseen: { opacity: 0 },
});
