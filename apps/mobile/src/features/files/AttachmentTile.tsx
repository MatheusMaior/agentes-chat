import type { ArtifactContent, ArtifactDetail } from "@agenteschat/client";
import { documentStart, parseDelimited, patchCounts } from "@agenteschat/client/lib/artifacts";
import { fileIcon } from "@agenteschat/client/lib/files";
import { Image } from "expo-image";
import { LinearGradient } from "expo-linear-gradient";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { ActivityIndicator, Text as RNText, StyleSheet, View } from "react-native";
import { Icon, type IconName, LineIcon, PressScale, Text, useTheme } from "@/ui";
import { BUBBLE_X, SPACE } from "@/ui/rhythm";
import { os } from "@/ui/Text";
import { askKey, CHAT_TEXT_MAX_SCALE, chatNameOf, chatTitleOf } from "../chat/logic";
import { useCardPlace, useMessageCardCorners, useMessageCardFrame, useRowLook } from "../chat/look";
import { MessageText } from "../chat/MessageText";
import { LiveCover } from "../live-files/shared/LiveCover";
import { BUBBLE_RADIUS } from "../shared/bubble-part";
import { useColors, useOrgId } from "../shared/hooks";
import { MONO } from "../shared/parts";
import { extensionOf, type FileInfo, type FileRef, fileFacts, fileInfo, isCodeName, makesSmall } from "./logic";
import { openFile } from "./open";
import { PdfCover } from "./pdf-preview";
import { pictureFade, useTilePicture } from "./source";

/**
 * An attachment as a tile (as on the web): what it holds drawn small on top (its cover: a document's start, a table's
 * first rows, a change's files, a text file's first lines, else its type) and its name, whole, with its kind and size
 * under it. A picture is only the picture: its name and size are what a screen reader hears and what the picture
 * viewer's header says. A tap opens it (`openFile`): a picture or a video in the picture viewer, among the message's
 * (`siblings`), the rest in the file screen.
 */

/** What a cover shows of a table, a code change or a text file: the rest is in the file screen. */
const COVER_ROWS = 4;
const COVER_COLUMNS = 3;
const COVER_FILES = 3;
const COVER_LINES = 10;
/** The start of a document drawn on its cover (cut at a line). */
const COVER_CHARS = 700;
/** A signed percentage ("+12%", "−3%"): its cell takes the up or down tone. */
const SIGNED = /^([+\-−])\s?\d[\d.,]*\s?%$/;
/** A column of numbers, amounts or percentages lines up on the right. */
const NUMBER = /^[+\-−]?\s?(?:[A-Z]{0,3}\$|€|£)?\s?\d[\d.,\s]*%?$/;

const KIND_ICON: Record<Exclude<ArtifactContent["kind"], "file">, IconName> = {
  document: "doc",
  table: "list",
  diff: "code",
  diagram: "chart",
  html: "globe",
  block: "globe",
  poll: "check",
  choices: "check",
  spreadsheet: "spreadsheet",
  slides: "slides",
  canvas: "canvas",
};

export interface TileFile {
  id: string;
  version?: number;
  title: string;
}

export function AttachmentTile({
  file,
  detail,
  failed = false,
  picture: seen = false,
  width,
  single = false,
  siblings,
  onHold,
}: {
  file: TileFile;
  detail: ArtifactDetail | undefined;
  failed?: boolean;
  /** Known to be a picture before it loads (by its name), so its tile never sheds a foot once it does. */
  picture?: boolean;
  width: number;
  /** Alone on its message: a taller cover. */
  single?: boolean;
  /** The message's pictures and videos in the order they show: a picture's tap pages through them in the viewer. */
  siblings?: readonly FileRef[];
  /** Holding it: the file's own actions where the system has no menu on it (`FileHold`). */
  onHold?: (() => void) | undefined;
}) {
  const { t, i18n } = useTranslation();
  const c = useColors();
  // In a message, the corners every card there has (a bubble's in bubbles); its own shape elsewhere.
  const cardCorners = useMessageCardCorners();
  const place = useCardPlace();
  const info = detail ? fileInfo(detail) : null;
  const content = detail?.content;
  const name = detail?.kind === "file" ? info?.name || file.title : detail?.title || file.title;
  const picture = info ? info.view === "image" : seen;
  const meta = !detail
    ? failed
      ? t("mobile.files.loadFailed")
      : t("mobile.common.loading")
    : metaOf(t, detail, i18n.language || "en");
  const icon: IconName =
    !content || content.kind === "file" ? (picture ? "image" : fileIconOf(info?.type)) : KIND_ICON[content.kind];
  const open = () => openFile({ ...file, detail }, siblings);
  if (place === "bubbles" && !picture && (!content || content.kind === "file")) {
    return <FileBubble name={name} meta={meta} icon={info ? icon : undefined} onPress={open} onHold={onHold} />;
  }
  const coverHeight = single ? 150 : 104;
  // A picture draws its small copy from the first frame, at the message's version, never waiting for its details (the
  // same version they load at, so nothing draws again when they come); by its details once they're here.
  const pictureVersion =
    info?.view === "image" ? detail?.shownVersion : !detail && seen && !failed ? file.version : undefined;
  return (
    // Opening it is navigation: the tile gives under the finger, no tap.
    <PressScale
      haptic={false}
      onPress={open}
      onLongPress={onHold}
      accessibilityRole={picture ? "imagebutton" : "button"}
      accessibilityLabel={`${name}, ${meta}`}
      style={[styles.tile, { width, backgroundColor: c.raised, borderColor: picture ? c.line : c.line2 }, cardCorners]}
    >
      <View
        style={[styles.cover, !picture && styles.coverOverFoot, { height: coverHeight, borderBottomColor: c.line }]}
        accessible={false}
        importantForAccessibility="no-hide-descendants"
      >
        {pictureVersion !== undefined ? (
          <PictureCover
            fileId={file.id}
            version={pictureVersion}
            points={Math.max(width, coverHeight)}
            small={makesSmall(detail, file.title)}
          />
        ) : !detail ? (
          <View style={[StyleSheet.absoluteFill, { backgroundColor: c.sunken }]}>
            {failed ? <TypeCover icon="file" label={extensionOf(file.title).toUpperCase()} /> : null}
          </View>
        ) : (
          <Cover detail={detail} width={width} height={coverHeight} />
        )}
      </View>
      {picture ? null : (
        <View style={styles.foot}>
          <LineIcon name={icon} size={14} color={c.faint} variant="footnote" />
          <View style={styles.grow}>
            <Text variant="footnote" style={styles.title}>
              {name}
            </Text>
            <Text variant="caption" tone="faint">
              {meta}
            </Text>
          </View>
        </View>
      )}
    </PressScale>
  );
}

/** An uploaded file is one line of conversation. The whole name wraps and the actions stay on the file itself. */
export function FileBubble({
  name,
  meta,
  icon,
  onPress,
  onHold,
  sending,
}: {
  name: string;
  meta: string;
  icon?: IconName | undefined;
  onPress?: () => void;
  onHold?: (() => void) | undefined;
  sending?: boolean;
}) {
  const { colors, scheme } = useTheme();
  const frame = useMessageCardFrame();
  const { text } = useRowLook();
  const tile = askKey("bubbles", colors, scheme, os);
  const label = meta ? `${name}, ${meta}` : name;
  const content = (
    <View style={styles.summary}>
      <View style={[styles.glyph, { backgroundColor: tile.fill }, tile.lift ? { boxShadow: tile.lift } : null]}>
        {sending ? (
          <ActivityIndicator color={colors.muted} />
        ) : (
          <Icon name={icon ?? fileIconOf(fileIcon(name))} size={20} color={colors.muted} />
        )}
      </View>
      <View style={styles.facts}>
        <Text
          variant="cardTitle"
          style={[text && chatTitleOf(text), styles.fileName]}
          maxFontSizeMultiplier={CHAT_TEXT_MAX_SCALE}
        >
          {name}
        </Text>
        {meta ? (
          <Text
            variant="caption"
            tone="muted"
            style={text && chatNameOf(text, true)}
            maxFontSizeMultiplier={CHAT_TEXT_MAX_SCALE}
          >
            {meta}
          </Text>
        ) : null}
      </View>
    </View>
  );
  const style = [styles.bubble, frame.style];
  return onPress ? (
    <PressScale
      fill={false}
      haptic={false}
      onPress={onPress}
      onLongPress={onHold}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={style}
    >
      {content}
    </PressScale>
  ) : (
    <View style={style} accessible accessibilityLabel={label}>
      {content}
    </View>
  );
}

function fileIconOf(type: string | undefined): IconName {
  switch (type) {
    case "video":
      return "play";
    case "table":
      return "list";
    case "code":
    case "diff":
      return "code";
    case "archive":
      return "archive";
    case "text":
      return "text";
    case "pdf":
    case "document":
      return "doc";
    case "slides":
      return "slides";
    default:
      return "file";
  }
}

/** Under a tile's name: its kind and how big it is ("Tabela · 15 linhas", "2 arquivos · +58 −31", "PDF · 1,2 MB"). */
function metaOf(t: TFunction, detail: ArtifactDetail, locale: string) {
  const content = detail.content;
  if (content.kind === "file") {
    return fileFacts(content.name || detail.title, content.size, locale);
  }
  const kind = t(`artifacts.kind.${content.kind}`);
  if (content.kind === "table") return `${kind} · ${t("artifacts.rows", { count: content.rows.length })}`;
  // A live file says how big it is, not its version: it is always as it is now (ADR 0196).
  if (content.kind === "spreadsheet")
    return `${kind} · ${t("mobile.live.card.sheets", { count: content.preview.sheets })}`;
  if (content.kind === "slides") return `${kind} · ${t("mobile.live.card.slides", { count: content.preview.count })}`;
  if (content.kind === "canvas") return kind;
  if (content.kind === "diff") {
    const total = { added: 0, removed: 0 };
    for (const f of content.files) {
      const n = patchCounts(f.patch);
      total.added += n.added;
      total.removed += n.removed;
    }
    return `${t("artifacts.files", { count: content.files.length })} · ${t("artifacts.counts", total)}`;
  }
  return `${kind} · ${t("artifacts.version", { version: detail.shownVersion })}`;
}

/** What a file that isn't a picture holds, drawn small (a picture's is `PictureCover`). */
function Cover({ detail, width, height }: { detail: ArtifactDetail; width: number; height: number }) {
  const content = detail.content;
  switch (content.kind) {
    case "spreadsheet":
    case "slides":
    case "canvas":
      return <LiveCover content={content} width={width} height={height} />;
    case "document":
      return <TextCover markdown={documentStart(content.markdown, COVER_CHARS)} />;
    case "table":
      return <TableCover columns={content.columns} rows={content.rows} />;
    case "diff":
      return <FilesCover files={content.files} />;
    case "file": {
      const info = fileInfo(detail);
      // A PDF shows its first page (`PdfCover`), over what it showed before until the page is drawn.
      if (info.view === "pdf") return <PdfCover detail={detail}>{fileCover(info, content.text)}</PdfCover>;
      return fileCover(info, content.text);
    }
    default:
      // A diagram or a page draws only in the file screen (a web view): here its kind's icon.
      return <TypeCover icon={KIND_ICON[content.kind]} label="" />;
  }
}

/** A file's cover from what the server read of it: a table's first rows, a text's first lines, else its type. */
function fileCover(info: FileInfo, text: string | undefined) {
  const ext = extensionOf(info.name);
  if (text?.trim()) {
    if (ext === "csv" || ext === "tsv") {
      const [head = [], ...rows] = parseDelimited(text, ext === "tsv" ? "\t" : ",", COVER_ROWS + 1);
      return <TableCover columns={head} rows={rows} />;
    }
    if (info.view === "markdown") return <TextCover markdown={documentStart(text, COVER_CHARS)} />;
    return <LinesCover text={text} code={isCodeName(`x.${ext}`)} />;
  }
  return <TypeCover icon={fileIconOf(info.type)} label={ext.toUpperCase()} />;
}

/** Fades a cover's text out at its foot. */
function Fade() {
  const c = useColors();
  return <LinearGradient pointerEvents="none" colors={[`${c.raised}00`, c.raised]} style={styles.fade} />;
}

function TextCover({ markdown }: { markdown: string }) {
  return (
    <View style={styles.pad}>
      <MessageText body={markdown} small selectable={false} />
      <Fade />
    </View>
  );
}

function LinesCover({ text, code }: { text: string; code: boolean }) {
  const c = useColors();
  return (
    <View style={styles.pad}>
      <RNText style={[code ? styles.code : styles.lines, { color: c.ink2 }]}>
        {text.split("\n").slice(0, COVER_LINES).join("\n")}
      </RNText>
      <Fade />
    </View>
  );
}

function TableCover({ columns, rows }: { columns: string[]; rows: string[][] }) {
  const c = useColors();
  const cols = columns.slice(0, COVER_COLUMNS);
  const shown = rows.slice(0, COVER_ROWS);
  const numeric = cols.map((_, j) => {
    const cells = shown.map((r) => (r[j] ?? "").trim()).filter(Boolean);
    return cells.length > 0 && cells.every((x) => NUMBER.test(x));
  });
  const line = (cells: string[], head: boolean, key: string) => (
    <View key={key} style={[styles.row, { borderBottomColor: c.line }]}>
      {cols.map((_, j) => {
        const cell = (cells[j] ?? "").trim();
        const sign = head ? undefined : SIGNED.exec(cell)?.[1];
        const color = head ? c.faint : sign ? (sign === "+" ? c.ok : c.danger) : c.ink2;
        return (
          <RNText
            // biome-ignore lint/suspicious/noArrayIndexKey: a static drawing
            key={j}
            numberOfLines={1}
            style={[styles.cell, head && styles.head, numeric[j] && styles.num, { color }]}
          >
            {cell}
          </RNText>
        );
      })}
    </View>
  );
  return (
    <View>
      {line(cols, true, "head")}
      {shown.map((r, i) => line(r, false, `r${i}`))}
    </View>
  );
}

function FilesCover({ files }: { files: { path: string; patch: string }[] }) {
  const c = useColors();
  return (
    <View>
      {files.slice(0, COVER_FILES).map((f) => {
        const n = patchCounts(f.patch);
        return (
          <View key={f.path} style={[styles.row, styles.fileRow, { borderBottomColor: c.line }]}>
            <RNText numberOfLines={1} ellipsizeMode="head" style={[styles.path, { color: c.ink2 }]}>
              {f.path}
            </RNText>
            <RNText style={[styles.count, { color: c.ok }]}>+{n.added}</RNText>
            <RNText style={[styles.count, { color: c.danger }]}>−{n.removed}</RNText>
          </View>
        );
      })}
    </View>
  );
}

/** A picture's cover: the server's small copy at the cover's pixels (`useTilePicture`), cropped to the cover. */
function PictureCover({
  fileId,
  version,
  points,
  small,
}: {
  fileId: string;
  version: number;
  /** The cover's longest side. */
  points: number;
  /** The server makes it small (`makesSmall`). */
  small: boolean;
}) {
  const orgId = useOrgId();
  const c = useColors();
  const picture = useTilePicture(orgId, fileId, version, { points, small });
  const { key, source, failed } = picture;
  return (
    <View style={[StyleSheet.absoluteFill, { backgroundColor: c.sunken }]}>
      {source && !failed ? (
        <Image
          source={source}
          recyclingKey={key}
          cachePolicy="memory-disk"
          contentFit="cover"
          transition={pictureFade(key)}
          onLoad={picture.drawn}
          style={StyleSheet.absoluteFill}
          onError={picture.onError}
          accessible={false}
        />
      ) : null}
      {failed ? <TypeCover icon="image" label="" /> : null}
    </View>
  );
}

/** No preview: the type's icon and its extension, quiet in the middle. */
function TypeCover({ icon, label }: { icon: IconName; label: string }) {
  const c = useColors();
  return (
    <View style={styles.type}>
      <Icon name={icon} size={26} color={c.faint} />
      {label ? <RNText style={[styles.typeLabel, { color: c.faint }]}>{label}</RNText> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  bubble: { maxWidth: "100%" },
  summary: { flexDirection: "row", alignItems: "center", gap: SPACE[3], padding: SPACE[2], paddingRight: BUBBLE_X },
  glyph: {
    width: 44,
    height: 44,
    borderRadius: BUBBLE_RADIUS - SPACE[2],
    alignItems: "center",
    justifyContent: "center",
  },
  facts: { minWidth: 0, flexShrink: 1 },
  fileName: { fontWeight: "500", letterSpacing: 0 },
  // The shape of every attachment tile (as the web's): rounded, the bottom left corner cut, a hairline.
  tile: {
    overflow: "hidden",
    borderRadius: 16,
    borderBottomLeftRadius: 4,
    borderWidth: StyleSheet.hairlineWidth,
  },
  cover: { overflow: "hidden" },
  coverOverFoot: { borderBottomWidth: StyleSheet.hairlineWidth },
  // The icon on the name's first line, however many lines the name wraps to.
  foot: { flexDirection: "row", alignItems: "flex-start", gap: 8, paddingHorizontal: 10, paddingVertical: 8 },
  grow: { flex: 1, minWidth: 0 },
  title: { fontWeight: "600" },
  pad: { flex: 1, paddingHorizontal: 10, paddingTop: 8, overflow: "hidden" },
  fade: { position: "absolute", left: 0, right: 0, bottom: 0, height: 36 },
  lines: { fontSize: 12, lineHeight: 17 },
  code: { fontFamily: MONO, fontSize: 10.5, lineHeight: 15 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  fileRow: { paddingVertical: 6 },
  cell: { flex: 1, fontSize: 11.5 },
  head: { fontWeight: "600" },
  num: { textAlign: "right", fontVariant: ["tabular-nums"] },
  path: { flex: 1, minWidth: 0, fontFamily: MONO, fontSize: 10.5 },
  count: { fontSize: 11, fontWeight: "600", fontVariant: ["tabular-nums"] },
  type: { flex: 1, alignItems: "center", justifyContent: "center", gap: 6 },
  typeLabel: { fontSize: 11, fontWeight: "700", letterSpacing: 0.6 },
});
