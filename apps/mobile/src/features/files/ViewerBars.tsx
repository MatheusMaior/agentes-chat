import type { ArtifactDetail, Message } from "@agenteschat/client";
import { whoSees } from "@agenteschat/client/lib/drive";
import { formatBytes, mediaKindOfArtifact, pictureRatio } from "@agenteschat/client/lib/files";
import { appAuthor } from "@agenteschat/client/lib/via";
import { plainLines } from "@agenteschat/ui/markdown";
import { LinearGradient } from "expo-linear-gradient";
import { type ReactNode, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { ActivityIndicator, Platform, ScrollView, StyleSheet, View } from "react-native";
import Animated, { type SharedValue, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  CHROME_MAX_SCALE,
  Icon,
  IconButton,
  RowMenu,
  type RowMenuItem,
  SCREEN_X,
  sidesPastFold,
  Text,
  TOUCH,
  useFoldRoom,
  useTheme,
} from "@/ui";
import { SPACE } from "@/ui/rhythm";
import { ThemeSchemeOverride } from "@/ui/theme";
import type { LightboxItem } from "../lightbox/store";
import { FileTalkLine } from "../live-files/talk/TalkLine";
import { useDirectory, useMeId } from "../shared/hooks";
import { savedAt, useCopyImage, useFileActions, useSavedWhen } from "./actions";
import { fileInfo, type ViewerMenuKey, viewerMenu } from "./logic";
import { ViewerStrip } from "./ViewerStrip";

const ANDROID = Platform.OS === "android";
const DIM = "rgba(255,255,255,0.78)";
/** Material 3's floating toolbar on Android: 64 tall, fully round, 8 inside, its buttons 4 apart. */
const TOOLBAR_H = 64;
/** Material 3's small top app bar on Android. */
const APP_BAR_H = 64;
/** The words over the strip: at most this tall, the rest scrolled (never cut). */
const CAPTION_MAX = ANDROID ? 24 * 4 : 20 * 5;

/**
 * The room the bottom bar takes on a video's page (no words, no strip there): its controls sit right above it. iOS: the
 * row of glass buttons over the home indicator; Android: the floating toolbar.
 */
export function useViewerBottom() {
  const bottom = useSafeAreaInsets().bottom;
  return ANDROID
    ? Math.max(SPACE[4], bottom + SPACE[2]) + TOOLBAR_H + SPACE[2]
    : Math.max(12, bottom) + TOUCH + SPACE[2];
}

export interface ViewerBarsProps {
  detail: ArtifactDetail | undefined;
  /** Every picture and video it pages through, the strip's frames. */
  items: readonly LightboxItem[];
  index: number;
  chrome: boolean;
  zoomed: boolean;
  drag: Readonly<SharedValue<number>>;
  width: number;
  /** The message they came with: who sent them and when, its words, Reply. */
  message?: Message | null | undefined;
  onClose: () => void;
  onTurn: (to: number) => void;
  /** The file's conversation (ADR 0208). */
  onLine: () => void;
  /** A screen pushed from the viewer: the lightbox steps aside for it first. */
  onDrive?: ((go: () => void) => void) | undefined;
  /**
   * A finger landed on the bars: the page's own tap under them is let go (Android's ⋮ is a native menu the page still
   * saw), and a playing video's controls rest again later.
   */
  onTouch?: (() => void) | undefined;
  /** Answer the message in its conversation: the viewer closes on the way. */
  onReply?: (() => void) | undefined;
  /** The message in its conversation, when the viewer opened away from it (an album's screen). */
  onShow?: (() => void) | undefined;
}

/**
 * The viewer's bars, shared by the lightbox and the viewer screen, over black or a dark shade: the palette is dark for
 * them alone, so a conversation or a sheet opened from them keeps the workspace's.
 */
export function ViewerBars(props: ViewerBarsProps) {
  return (
    <ThemeSchemeOverride scheme="dark">
      <BarContent {...props} />
    </ThemeSchemeOverride>
  );
}

/**
 * The approved look, on each system's own. Top: who sent it, when, and where it is in the album ("today 2:32 PM · 3 of
 * 8"), between the close and the ⋯ (iOS: glass circles, the title in the middle; Android: Material 3's top app bar,
 * back, the title at its start, the ⋮). Bottom: the message's words (scrolled past a few lines, never cut), the strip
 * of the album's pictures (`ViewerStrip`), then Send a copy, the file's conversation and Reply (iOS: glass; Android:
 * Material 3's floating toolbar, with Save to Photos). A video's page has no words and no strip: its controls sit
 * just above the bottom row (`useViewerBottom`). The ⋯ holds the rest (`viewerMenu`).
 */
function BarContent({
  detail,
  items,
  index,
  chrome,
  zoomed,
  drag,
  width,
  message,
  onClose,
  onTurn,
  onLine,
  onDrive,
  onTouch,
  onReply,
  onShow,
}: ViewerBarsProps) {
  const { t, i18n } = useTranslation();
  const { colors } = useTheme();
  const dir = useDirectory();
  const meId = useMeId() ?? "";
  const savedWhen = useSavedWhen();
  const insets = useSafeAreaInsets();
  const sides = sidesPastFold(insets, useFoldRoom());
  const paddingLeft = SCREEN_X + sides.left;
  const paddingRight = SCREEN_X + sides.right;
  const actions = useFileActions(detail);
  const copyImage = useCopyImage(detail);
  const item = items[index];
  const media = mediaKindOfArtifact(detail);
  const video = media === "video" || item?.kind === "video";
  const info = detail ? fileInfo(detail) : null;
  const who = detail ? whoSees(t, detail, dir.nameOf, meId) : null;
  const count = items.length;
  const app = message?.author.type === "app" ? appAuthor(message.meta) : null;
  const author = message
    ? (app?.name ?? (dir.nameOf(message.author) || t("mobile.chat.someone")))
    : detail
      ? dir.nameOf(detail.createdBy).trim()
      : "";
  const title = author || info?.name || "";
  const when = message ? savedWhen(message.createdAt) : detail ? savedWhen(savedAt(detail)) : null;
  const place = count > 1 ? t("mobile.files.place", { index: index + 1, count }) : null;
  const subtitle = [when, place].filter(Boolean).join(" · ");
  const spoken = [author, info?.name, when, place, who].filter(Boolean).join(", ");
  const caption = message && !video ? plainLines(message.body).join("\n").trim() : "";
  const ratio = (detail?.content.kind === "file" ? pictureRatio(detail.content) : null) ?? null;
  const busy = actions.busy !== null;

  const size = info
    ? info.size === null
      ? t(`mobile.files.type.${info.type}`)
      : `${t(`mobile.files.type.${info.type}`)} · ${formatBytes(i18n.language, info.size)}`
    : undefined;
  const choices: Record<ViewerMenuKey, Omit<RowMenuItem, "section">> = {
    photos: { icon: "photos", label: t("mobile.files.savePhotos"), onPress: () => void actions.savePhotos() },
    copyImage: { icon: "copy", label: t("contextMenu.copyImage"), onPress: () => void copyImage() },
    download: { icon: "download", label: t("artifacts.download"), sub: size, onPress: () => void actions.download() },
    show: { icon: "message", label: t("mobile.files.showInChat"), onPress: () => onShow?.() },
    drive: {
      icon: "drive",
      label: t("mobile.files.drive"),
      onPress: () => (onDrive ? onDrive(actions.drive) : actions.drive()),
    },
    share: { icon: "person", label: t("share.button"), sub: who ?? undefined, onPress: actions.shareSheet },
  };
  const menu: RowMenuItem[] = viewerMenu(info?.view ?? null, detail?.inDrive !== false, Boolean(onShow)).map(
    ({ key, section }) => ({ ...choices[key], section, disabled: busy }),
  );

  const share = (
    <Tool
      icon="share"
      label={t("mobile.files.sendCopy")}
      busy={actions.busy === "share"}
      disabled={!detail || busy}
      onPress={() => void actions.share()}
    />
  );
  const reply = onReply ? (
    <IconButton icon="replyTo" label={t("channel.reply")} plate={!ANDROID} onPress={onReply} />
  ) : null;
  const talk = media ? <FileTalkLine file={detail} viewer="label" look="media" onOpen={onLine} /> : null;

  return (
    <>
      <Chrome
        visible={chrome}
        drag={drag}
        onTouch={onTouch}
        style={[
          styles.top,
          // Android: Material 3's top app bar, 64 under the status bar, its icon buttons' targets 4 from the edges.
          ANDROID
            ? {
                paddingTop: insets.top,
                height: insets.top + APP_BAR_H,
                paddingLeft: sides.left + 4,
                paddingRight: sides.right + 4,
              }
            : { paddingTop: insets.top + 4, paddingBottom: SPACE[2], paddingLeft, paddingRight },
        ]}
      >
        <LinearGradient pointerEvents="none" colors={SHADE_DOWN} locations={SHADE_STOPS} style={styles.shadeTop} />
        <IconButton
          icon={ANDROID ? "back" : "x"}
          label={ANDROID ? t("mobile.common.back") : t("mobile.common.close")}
          plate={!ANDROID}
          onPress={onClose}
        />
        <View accessible accessibilityRole="header" accessibilityLabel={spoken} style={styles.heading}>
          {title ? (
            <>
              <Text variant="title" numberOfLines={1} maxFontSizeMultiplier={CHROME_MAX_SCALE}>
                {title}
              </Text>
              {subtitle ? (
                <View style={styles.meta}>
                  {who ? <Icon name="lock" size={12} color={DIM} /> : null}
                  <Text
                    variant={ANDROID ? "subhead" : "footnote"}
                    numberOfLines={1}
                    maxFontSizeMultiplier={CHROME_MAX_SCALE}
                    style={styles.dim}
                  >
                    {subtitle}
                  </Text>
                </View>
              ) : null}
            </>
          ) : null}
        </View>
        {actions.busy === "download" || actions.busy === "photos" ? (
          <Busy label={t("mobile.files.more")} />
        ) : (
          <RowMenu look="media" label={t("mobile.files.more")} title={info?.name} items={menu} />
        )}
      </Chrome>
      <Chrome
        visible={chrome}
        drag={drag}
        onTouch={onTouch}
        style={[
          styles.bottom,
          {
            paddingBottom: ANDROID ? Math.max(SPACE[4], insets.bottom + SPACE[2]) : Math.max(12, insets.bottom),
            paddingLeft,
            paddingRight,
          },
        ]}
      >
        <LinearGradient pointerEvents="none" colors={SHADE_UP} locations={SHADE_STOPS} style={styles.shadeBottom} />
        {caption ? (
          <ScrollView
            style={{ maxHeight: CAPTION_MAX }}
            contentContainerStyle={styles.captionBox}
            showsVerticalScrollIndicator={false}
            bounces={false}
          >
            <Text
              variant={ANDROID ? "body" : "subhead"}
              maxFontSizeMultiplier={CHROME_MAX_SCALE}
              selectable
              style={styles.caption}
            >
              {caption}
            </Text>
          </ScrollView>
        ) : null}
        {!video && count > 1 && !zoomed ? (
          <View style={[styles.strip, { marginLeft: -paddingLeft, marginRight: -paddingRight }]}>
            <ViewerStrip items={items} index={index} ratio={ratio} width={width} onTurn={onTurn} />
          </View>
        ) : null}
        {ANDROID ? (
          <View style={[styles.toolbar, { backgroundColor: colors.chrome }]}>
            {share}
            {talk}
            {reply}
            <IconButton
              icon="download"
              label={t("mobile.files.savePhotos")}
              disabled={!detail || busy || !media}
              onPress={() => void actions.savePhotos()}
            />
          </View>
        ) : (
          <View style={styles.row}>
            {share}
            {talk ?? <View />}
            {reply ?? <View style={styles.room} />}
          </View>
        )}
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

/** Progress shows in the same place as the button that started it. */
function Tool({
  icon,
  label,
  busy,
  disabled,
  onPress,
}: {
  icon: "share";
  label: string;
  busy: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  if (busy) return <Busy label={label} />;
  return <IconButton plate={!ANDROID} icon={icon} label={label} disabled={disabled} onPress={onPress} />;
}

function Busy({ label }: { label: string }) {
  const { colors } = useTheme();
  return (
    <View
      accessible
      accessibilityLabel={label}
      accessibilityState={{ busy: true }}
      style={[styles.round, styles.center]}
    >
      <ActivityIndicator color={colors.ink} />
    </View>
  );
}

/** The bars' shade: dark under their words, gone past them (it fades with the bars). */
export const SHADE_DOWN = ["rgba(0,0,0,0.84)", "rgba(0,0,0,0.66)", "rgba(0,0,0,0)"] as const;
export const SHADE_UP = ["rgba(0,0,0,0)", "rgba(0,0,0,0.66)", "rgba(0,0,0,0.78)"] as const;
export const SHADE_STOPS = [0, 0.55, 1] as const;
/** How far the shade runs past a bar into the picture. */
const SHADE_PAST = 56;

const styles = StyleSheet.create({
  top: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: ANDROID ? 0 : SPACE[3],
  },
  // iOS centres the title between its two buttons, as a bar does; Android starts it 12 past the back's target.
  heading: { flex: 1, minWidth: 0, alignItems: ANDROID ? "flex-start" : "center", paddingLeft: ANDROID ? 12 : 0 },
  meta: { flexDirection: "row", alignItems: "center", gap: SPACE[1] },
  dim: { flexShrink: 1, color: DIM },
  shadeTop: { position: "absolute", top: 0, left: 0, right: 0, bottom: -SHADE_PAST },
  shadeBottom: { position: "absolute", top: -SHADE_PAST, left: 0, right: 0, bottom: 0 },
  bottom: { position: "absolute", left: 0, right: 0, bottom: 0, paddingTop: SPACE[2] },
  captionBox: { paddingBottom: SPACE[3] },
  caption: { color: "#ffffff" },
  strip: { marginBottom: ANDROID ? SPACE[3] : SPACE[6] },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: SPACE[2] },
  // Keeps the conversation in the middle when there is no Reply on its right.
  room: { width: TOUCH, height: TOUCH },
  toolbar: {
    alignSelf: "center",
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE[1],
    height: TOOLBAR_H,
    borderRadius: TOOLBAR_H / 2,
    paddingHorizontal: SPACE[2],
    boxShadow: "0 3px 6px rgba(0,0,0,0.4), 0 1px 3px rgba(0,0,0,0.3)",
  },
  round: { width: TOUCH, height: TOUCH, borderRadius: TOUCH / 2 },
  center: { alignItems: "center", justifyContent: "center" },
});
