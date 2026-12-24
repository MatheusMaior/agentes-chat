import {
  type Artifact,
  type ArtifactDetail,
  type ArtifactLiveContent,
  type LivePresent,
  useArtifact,
} from "@agenteschat/client";
import { whoSees } from "@agenteschat/client/lib/drive";
import { formatPercent } from "@agenteschat/client/lib/format";
import { Image } from "expo-image";
import { memo, type ReactNode, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ActivityIndicator, Platform, Text as RNText, StyleSheet, View } from "react-native";
import { IconButton, PressScale, SCREEN_X, systemText, Text, useFontScale, useInfoHint, useTheme, weights } from "@/ui";
import { cropLine } from "@/ui/crop";
import { useContentWidth } from "@/ui/pane";
import { readableSide } from "@/ui/readable";
import { useRowDirectory } from "../chat/row-data";
import { type FileRef, makesSmall, pdfPreviewable } from "../files/logic";
import { useOpenFile } from "../files/open";
import { PdfCover, useInSight } from "../files/pdf-preview";
import { pictureKey, useRemoteFile, useTilePicture } from "../files/source";
import { VideoStill } from "../files/VideoPlayer";
import { PresentFaces, useInItNow } from "../live-files/shared/HereFaces";
import { LiveCover } from "../live-files/shared/LiveCover";
import { Face } from "../shared/Face";
import { useMeId, useOrgId, useWhen } from "../shared/hooks";
import { MONO, useSurface } from "../shared/parts";
import { type CardPreview, cardPreview, cardShape, driveColumns, GRID_GAP, kindKey } from "./logic";
import type { Uploading } from "./useDriveUpload";

const CROP = cropLine();

// Android already outlines the preview. Drawing a second edge with two rounded shadows
// on every tile stalls the first frame of the grid, including while a file uploads.
function usePreviewSurface() {
  const surface = useSurface();
  return Platform.OS === "android" ? { backgroundColor: surface.backgroundColor } : surface;
}

export function useDriveGrid() {
  const screen = useContentWidth();
  const width = screen - 2 * (readableSide(screen) + SCREEN_X);
  const columns = driveColumns(width, useFontScale());
  return { columns, points: columns === 1 ? width : (width - GRID_GAP) / 2 };
}

/** A Drive item as it's opened: at its version, its kind and name saying what it is before its details load. */
export const driveRef = (a: Pick<Artifact, "id" | "kind" | "title" | "version">): FileRef => ({
  id: a.id,
  version: a.version,
  title: a.title,
  kind: a.kind,
});

/**
 * A Drive card: the real preview at the item's version (a document's first lines under its title, a table's first
 * rows, a diff's first changed lines, the picture itself, a PDF's first page, a file's type tile, a live file's grid,
 * first slide or canvas map), then the name, who made it, when, and the faces of who is in a live file now (`present`,
 * asked for the whole grid at once); a private one, a lock beside who made it whose tap says who sees it (also in the
 * card's accessibility label), as the web card's. The kind is only in that label: the preview shows it. A tap opens it
 * as every file opens (`openFile`): a picture or a video in the picture viewer, among the grid's (`siblings`, in the
 * grid's order), a live file on its own screen.
 */
export const DriveCard = memo(function DriveCard({
  artifact: a,
  wide,
  highlighted = false,
  siblings,
  onLongPress,
  present,
}: {
  artifact: Artifact;
  wide: boolean;
  highlighted?: boolean;
  siblings?: readonly FileRef[];
  /** Its actions (open, send a copy, rename, move, delete); `open` opens it as a tap does. */
  onLongPress?: (a: Artifact, open: () => void) => void;
  present?: readonly LivePresent[];
}) {
  const { t } = useTranslation();
  const { colors: c } = useTheme();
  const surface = usePreviewSurface();
  const dir = useRowDirectory();
  const when = useWhen();
  const kind = kindKey(a);
  const author = dir.nameOf(a.createdBy);
  const who = whoSees(t, a, dir.nameOf, useMeId() ?? "");
  const lock = useInfoHint({ name: who ?? "", text: who ?? "", icon: "lock", size: 12, variant: "footnote" });
  const open = useOpenFile();
  const inItNow = useInItNow(present);
  return (
    // Opening it is navigation, as every file's: the card gives under the finger, no tap.
    <PressScale
      to={0.97}
      haptic={false}
      fill={false}
      onPress={() => void open(driveRef(a), siblings)}
      {...(onLongPress ? { onLongPress: () => onLongPress(a, () => void open(driveRef(a), siblings)) } : {})}
      accessibilityRole="button"
      accessibilityLabel={[a.title, t(`mobile.drive.kind.${kind}`), author, who, when.short(a.updatedAt), inItNow]
        .filter(Boolean)
        .join(", ")}
      style={styles.card}
    >
      <View
        style={[
          styles.preview,
          wide && styles.wide,
          surface,
          { borderColor: c.line2 },
          highlighted && { borderWidth: 2, borderColor: c.ink },
        ]}
      >
        <View style={styles.crop}>
          <Preview artifact={a} />
        </View>
      </View>
      <Text variant="subhead" numberOfLines={wide ? 3 : 2} style={styles.name}>
        {a.title}
      </Text>
      <View style={styles.by}>
        <Face who={a.createdBy} size={16} live={false} />
        <Text variant="footnote" tone="faint" numberOfLines={wide ? 2 : 1} style={styles.grow}>
          {author ? t("mobile.drive.by", { name: author, when: when.short(a.updatedAt) }) : when.short(a.updatedAt)}
        </Text>
        {who ? lock.button : null}
        <PresentFaces present={present} ring={c.bg} said />
      </View>
      {who ? lock.text : null}
    </PressScale>
  );
});

function Preview({ artifact: a }: { artifact: Artifact }) {
  const orgId = useOrgId();
  const image = cardShape(a) === "image";
  // At its exact version: never stale, and shared with the viewer.
  const detail = useArtifact(orgId, image ? null : a.id, a.version);
  if (image) return <ImagePreview artifact={a} />;
  const content = detail.data?.content;
  if (!content) return <Placeholder />;
  const p = cardPreview(a.title, content);
  if (p.kind === "image") return <ImagePreview artifact={a} detail={detail.data} />;
  if (p.kind === "live") return <LivePreview content={p.content} />;
  if (p.kind === "video") return <VideoPreview artifact={a} ext={p.ext} />;
  // A PDF shows its first page over its type's tile, downloaded only once its card is in sight: the grid draws every
  // card at once.
  if (p.kind === "file" && detail.data && pdfPreviewable(detail.data))
    return (
      <PdfCover detail={detail.data} waitForSight>
        <ContentPreview preview={p} />
      </PdfCover>
    );
  return <ContentPreview preview={p} />;
}

/** A live file's preview at the card's size (its slide and its canvas map fit the box). */
function LivePreview({ content }: { content: ArtifactLiveContent }) {
  const [box, setBox] = useState({ width: 0, height: 0 });
  return (
    <View
      style={StyleSheet.absoluteFill}
      onLayout={(e) => {
        const { width, height } = e.nativeEvent.layout;
        // The same box keeps its object: a layout pass that changed nothing doesn't draw the cover again.
        setBox((was) => (was.width === width && was.height === height ? was : { width, height }));
      }}
    >
      {box.width > 0 ? <LiveCover content={content} width={box.width} height={box.height} /> : null}
    </View>
  );
}

/**
 * A video's card: its still (`VideoStill`: a moment in, with its length, read once per version and shared with the
 * message's tile and the viewer) over its type's tile, which stays while the still is read and when this phone can't
 * open the video. Its link is read only once the card comes in sight: the grid draws every card at once.
 */
function VideoPreview({ artifact: a, ext }: { artifact: Artifact; ext: string }) {
  const sight = useInSight(true);
  const link = useRemoteFile(useOrgId(), sight.seen ? a.id : null, a.version);
  const source = useMemo(() => (link.data ? { uri: link.data.uri, headers: link.data.headers } : null), [link.data]);
  return (
    <View
      ref={sight.ref}
      onLayout={sight.seen ? undefined : sight.look}
      style={StyleSheet.absoluteFill}
      accessible={false}
      aria-hidden
    >
      <ContentPreview preview={{ kind: "file", ext }} />
      <VideoStill source={source} stillKey={pictureKey(a.id, a.version)} />
    </View>
  );
}

/**
 * A picture's card: the server's small copy (`useTilePicture`), wide enough for the grid's current column,
 * which the viewer opens on while the whole picture loads. Its type says whether the server makes
 * one when its details are here (a name that doesn't say), else its name.
 */
function ImagePreview({ artifact: a, detail }: { artifact: Artifact; detail?: ArtifactDetail | undefined }) {
  const { colors: c } = useTheme();
  const { points } = useDriveGrid();
  const picture = useTilePicture(useOrgId(), a.id, a.version, {
    points,
    small: makesSmall(detail, a.title),
  });
  if (!picture.source) return <View style={[StyleSheet.absoluteFill, { backgroundColor: c.sunken }]} />;
  return (
    <Image
      source={picture.source}
      recyclingKey={picture.key}
      onLoad={picture.drawn}
      onError={picture.onError}
      // Kept decoded in memory too: a card scrolled back or a grid drawn again shows it without decoding it anew.
      cachePolicy="memory-disk"
      contentFit="cover"
      transition={160}
      style={StyleSheet.absoluteFill}
      accessible={false}
    />
  );
}

/**
 * A file on its way into the Drive, in a card's shape until it's there: a spinner where its preview goes, its name and
 * "Sending the file…", a large one's percentage once it moves, and the × that stops it.
 */
export function UploadingCard({ file, onCancel }: { file: Uploading; onCancel: () => void }) {
  const { name, percent } = file;
  const wide = useDriveGrid().columns === 1;
  const { t, i18n } = useTranslation();
  const { colors: c } = useTheme();
  const surface = usePreviewSurface();
  return (
    <View style={styles.card}>
      <View style={[styles.preview, wide && styles.wide, styles.waiting, surface, { borderColor: c.line2 }]}>
        <ActivityIndicator color={c.faint} />
      </View>
      <Text variant="subhead" numberOfLines={wide ? 3 : 1} style={styles.name}>
        {name}
      </Text>
      <View style={styles.sending}>
        <Text
          variant="footnote"
          tone="faint"
          numberOfLines={wide ? 2 : 1}
          style={styles.grow}
          accessibilityLabel={t("mobile.chat.attach.sending", { name })}
        >
          {percent === null ? t("mobile.chat.uploading") : formatPercent(i18n.language, percent)}
        </Text>
        <IconButton small icon="x" label={t("drive.cancelUpload", { name })} onPress={onCancel} />
      </View>
    </View>
  );
}

/** Before the content arrives: neutral lines. */
function Placeholder() {
  const { colors: c } = useTheme();
  return (
    <View style={styles.pad}>
      {[90, 75, 82].map((w) => (
        <View key={w} style={[styles.line, { width: `${w}%`, backgroundColor: c.sunken }]} />
      ))}
    </View>
  );
}

/**
 * Crop a text preview inside its padding, above the separate kind strip.
 */
function Above({ children }: { children: ReactNode }) {
  return (
    <View style={[styles.above, styles.abovePad]}>
      <View style={[styles.clip, styles.lines]}>{children}</View>
    </View>
  );
}

function ContentPreview({
  preview: p,
}: {
  preview: Exclude<CardPreview, { kind: "image" } | { kind: "live" } | { kind: "video" }>;
}) {
  const { colors: c, fonts } = useTheme();
  switch (p.kind) {
    case "document":
      return (
        <Above>
          <RNText
            numberOfLines={2}
            maxFontSizeMultiplier={1}
            style={[styles.docHead, { fontFamily: fonts.display, color: c.ink }]}
          >
            {p.head}
          </RNText>
          {p.lines.map((l, i) => (
            <RNText
              // biome-ignore lint/suspicious/noArrayIndexKey: a static preview
              key={i}
              numberOfLines={1}
              maxFontSizeMultiplier={1}
              // A crop of the page, cut at the card's edge: an "…" read as words cut short.
              style={[styles.docLine, { color: c.muted }, CROP]}
            >
              {l}
            </RNText>
          ))}
        </Above>
      );
    case "table": {
      const cols = Math.max(1, p.columns.length);
      const cell = (text: string, head: boolean, key: string) => (
        <View
          key={key}
          style={[
            styles.cell,
            { width: `${100 / cols}%`, borderColor: c.line2 },
            head && { backgroundColor: c.sunken },
          ]}
        >
          <View style={styles.cellClip}>
            <RNText
              numberOfLines={1}
              maxFontSizeMultiplier={1}
              style={[styles.cellText, { color: head ? c.ink2 : c.muted }, head && styles.bold, CROP]}
            >
              {text}
            </RNText>
          </View>
        </View>
      );
      return (
        <View style={[styles.above, styles.table]}>
          {p.columns.map((h, j) => cell(h, true, `h${j}`))}
          {p.rows.flatMap((r, i) => r.map((v, j) => cell(v, false, `${i}:${j}`)))}
        </View>
      );
    }
    case "diff":
      return (
        <Above>
          {p.lines.map((l, i) => (
            <RNText
              // biome-ignore lint/suspicious/noArrayIndexKey: a static preview
              key={i}
              numberOfLines={1}
              maxFontSizeMultiplier={1}
              style={[
                styles.code,
                { fontFamily: MONO, color: l.kind === "add" ? c.ok : l.kind === "del" ? c.danger : c.faint },
                CROP,
              ]}
            >
              {l.kind === "add" ? "+ " : l.kind === "del" ? "- " : "  "}
              {l.text}
            </RNText>
          ))}
        </Above>
      );
    case "file":
      return (
        <View style={styles.fileWrap}>
          <View style={[styles.fileTile, { backgroundColor: c.sunken }]}>
            <RNText maxFontSizeMultiplier={1} style={[styles.fileExt, { color: c.muted }]}>
              {p.ext}
            </RNText>
          </View>
        </View>
      );
  }
}

const styles = StyleSheet.create({
  card: { flex: 1, minWidth: 0 },
  wide: { aspectRatio: 2 },
  preview: {
    aspectRatio: 4 / 3,
    borderRadius: 14,
    borderWidth: Platform.OS === "android" ? 1 : StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  crop: { flex: 1, overflow: "hidden" },
  pad: { padding: 12, gap: 4 },
  // The kind strip has its own row outside the preview.
  above: { flex: 1, overflow: "hidden" },
  abovePad: { padding: 12 },
  clip: { flex: 1, overflow: "hidden" },
  // A cell's words cropped inside its padding, not at its line.
  cellClip: { overflow: "hidden" },
  lines: { gap: 4 },
  line: { height: 5, borderRadius: 2, marginBottom: 2 },
  // The built-in display font is its Light face already; Android finds a built-in font by its file name, and a weight
  // would make it look for (or fake) another face.
  docHead: {
    fontSize: 15,
    lineHeight: 17,
    marginBottom: 4,
    ...(Platform.OS === "android" ? {} : { fontWeight: "300" }),
  },
  docLine: { fontSize: 10, lineHeight: 13 },
  table: { flexDirection: "row", flexWrap: "wrap" },
  cell: {
    overflow: "hidden",
    borderRightWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 6,
    paddingVertical: 5,
  },
  cellText: { fontSize: 9 },
  bold: { fontWeight: "700" },
  code: { fontSize: 9.5, lineHeight: 14 },
  fileWrap: { flex: 1, alignItems: "center", justifyContent: "center", paddingBottom: 16 },
  fileTile: { width: 52, height: 62, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  fileExt: { ...systemText("caption", weights.bold) },
  name: { fontWeight: "600", marginTop: 8 },
  by: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 4 },
  grow: { flex: 1, minWidth: 0 },
  waiting: { alignItems: "center", justifyContent: "center" },
  sending: { flexDirection: "row", alignItems: "center", gap: 8 },
});
