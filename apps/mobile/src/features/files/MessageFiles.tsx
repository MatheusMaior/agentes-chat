import type { ArtifactDetail, Message } from "@agenteschat/client";
import { filesShown, messageAlbum } from "@agenteschat/client/lib/artifacts";
import { formatBytes, mediaKindOfArtifact, pictureRatio, previewKindOfName } from "@agenteschat/client/lib/files";
import { keepWhole } from "@agenteschat/client/lib/format";
import { Image } from "expo-image";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ActivityIndicator, Text as RNText, StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";
import { Button, CHROME_MAX_SCALE, Icon, MESSAGE_CARD_X, PressScale, Text } from "@/ui";
import { router } from "@/ui/navigation";
import { ChoicesCard } from "../blocks/ChoicesCard";
import { LiveBlockCard } from "../blocks/LiveBlock";
import { PollCard } from "../blocks/PollCard";
import { FileCommentsLink } from "../chat/cards";
import { type HeldAlbum, useHoldParts } from "../chat/hold/store";
import { useCardPlace, useCardWell, useKeptWidth, useMessageCardCorners, useMessageCardFrame } from "../chat/look";
import { lightboxKey, MediaFrom, openMedia, useMediaFrom } from "../lightbox/open";
import { useLightboxTile } from "../lightbox/store";
import { LiveFileCard } from "../live-files/LiveFileCard";
import { opensLive } from "../live-files/routes";
import { BUBBLE_RADIUS, bubbleCorners } from "../shared/bubble-part";
import { useColors, useOrgId } from "../shared/hooks";
import { AttachmentTile, FileBubble } from "./AttachmentTile";
import { keepAlbumMessage } from "./album-messages";
import { FileHold } from "./FileHold";
import { FileVoice } from "./FileVoice";
import { isLocalMedia, type LocalFile, localRatio } from "./local-files";
import {
  albumRoute,
  extensionOf,
  extLabel,
  type FileInfo,
  type FileRef,
  fileFacts,
  fileInfo,
  isLocalPdf,
  isMediaFile,
  MIN_PHOTO_RATIO,
  mediaViewOf,
  messagePicture,
  singleImageBox,
  videoBox,
  videoClock,
} from "./logic";
import { MediaMosaic } from "./MediaMosaic";
import { openFile, useOpenFile } from "./open";
import { LocalPdfPage } from "./pdf-preview";
import { pictureFade, pictureKey, useArtifacts, useRemoteFile, useTilePicture } from "./source";
import { useStill, VideoFirstFrame, VideoPlayer } from "./VideoPlayer";

/** Files grouped in reading order. A picture opens the viewer at its own position in the complete set. */
export interface MessageFile {
  id: string;
  title: string;
  deleted: boolean;
  name?: string;
  contentType?: string;
  size?: number;
  /** A picture's size, from its ref on the message (`artifactsOf`). */
  width?: number;
  height?: number;
}

/** Widest a picture block gets in a message. */
const MAX_WIDTH = 300;
/**
 * From this many pictures and videos a tap on any of them opens the album's own screen at it, one under the other (as
 * WhatsApp lists an album); fewer open the viewer straight away, where paging through them is quick.
 */
const ALBUM_SCREEN_FROM = 4;

interface FilePosition {
  align?: "start" | "end";
  /** A picture and the words below it are two parts of the same bubble. */
  captioned?: boolean;
}

export function MessageFiles({
  files: all,
  align = "start",
  captioned,
  message,
}: FilePosition & {
  files: MessageFile[];
  /** The message they came on: the album's screen shows its words and answers it. */
  message?: Message | undefined;
}) {
  const { t } = useTranslation();
  const bubbled = useCardPlace() === "bubbles";
  const orgId = useOrgId();
  const openOne = useOpenFile();
  // Plan the bounds from the refs alone. Hidden photos and videos need no queries to be available to the pager.
  const [whole, setWhole] = useState(false);
  const available = all.filter((file) => !file.deleted);
  const album = messageAlbum(available, isMediaFile);
  const limit = filesShown(all.length);
  const files = whole ? all : album ? [...album.tiles, ...album.rows] : all.slice(0, limit);
  const live = files.filter((f) => !f.deleted);
  // A file in a message is the file as it is now, whichever version the message named: older ones open from Versões.
  const queries = useArtifacts(
    orgId,
    live.map((f) => ({ id: f.id })),
  );
  // The room the files have, kept across the list's unmounts: a row coming back draws its pictures at their size from
  // its first frame, not at the widest and then narrower (shorter), moving the rows under it.
  const [width, onWidth] = useKeptWidth(`files:${align}`);

  const tiles: { file: MessageFile; detail: ArtifactDetail | undefined; video: boolean }[] = [];
  // What lives in the conversation isn't a file: the thing itself (ADR 0113).
  const blocks: ArtifactDetail[] = [];
  // A live file is its own card: a preview of it as it is now, opening its screen (ADR 0196 §9).
  const liveFiles: ArtifactDetail[] = [];
  const sounds: { file: MessageFile; detail: ArtifactDetail | undefined }[] = [];
  const others: { file: MessageFile; detail: ArtifactDetail | undefined; failed: boolean }[] = [];
  live.forEach((file, i) => {
    const q = queries[i];
    const detail = q?.data;
    if (detail?.kind === "block" || detail?.kind === "poll" || detail?.kind === "choices") {
      blocks.push(detail);
      return;
    }
    if (detail && opensLive(detail.kind)) {
      liveFiles.push(detail);
      return;
    }
    const visual = mediaViewOf({ ...file, detail });
    const isAudio = detail
      ? fileInfo(detail).view === "audio"
      : !q?.isError && previewKindOfName(file.title) === "audio";
    if (visual) tiles.push({ file, detail, video: visual === "video" });
    else if (isAudio) sounds.push({ file, detail });
    else others.push({ file, detail, failed: Boolean(q?.isError) });
  });
  const removed = (album ? all : files).filter((f) => f.deleted);
  const blockWidth = Math.min(width || MAX_WIDTH, MAX_WIDTH);
  const folded = album && !whole ? album.media.slice(album.tiles.length) : [];
  const media: FileRef[] = [
    ...tiles.map(({ file, detail, video }) => ({
      ...file,
      detail,
      version: video && tiles.length === 1 ? undefined : detail?.shownVersion,
    })),
    ...folded,
  ];
  // A failed preview can leave just one visible tile. Keep the list reachable even without the overflow cell.
  const mosaic = tiles.length > 1;
  const hidden = whole ? 0 : album ? album.moreFiles + (mosaic ? 0 : folded.length) : all.length - files.length;
  // Four or more: any tile opens the album's screen at it (the "+N" one at the first it folds), each at its shape.
  const opensAlbum = mosaic && media.length >= ALBUM_SCREEN_FROM;
  const showAlbum = (index: number) => {
    if (message) keepAlbumMessage(message);
    const entries = media.map((ref) => ({
      ref,
      ratio:
        pictureRatio(ref.detail?.content.kind === "file" ? ref.detail.content : null) ??
        pictureRatio(ref as MessageFile),
    }));
    const from = message ? { channelId: message.channelId, messageId: message.id, threadId: message.threadId } : null;
    router.push(albumRoute(entries, index, from));
  };
  const openRest = () => {
    const rest = all.slice(files.length).filter((f) => !f.deleted);
    const first = rest[0];
    if (!first || !rest.every(isMediaFile)) {
      setWhole(true);
      return;
    }
    void openOne(
      first,
      all.filter((f) => !f.deleted),
    );
  };
  // The message they came on, for the lightbox its pictures open: its words and Reply (a lightbox over the
  // conversation itself answers in place).
  const mediaFrom = useMemo(() => (message ? { message } : null), [message]);
  // A held message's menu sees them all and saves them all (ADR 0310): its album as the tiles open it.
  const holdParts = useHoldParts();
  useEffect(() => {
    const first = media[0];
    if (!holdParts || !first) return;
    const album: HeldAlbum = {
      files: media,
      open: () => (opensAlbum ? showAlbum(0) : openMedia(first, media, mediaFrom)),
    };
    holdParts.album.current = album;
    return () => {
      if (holdParts.album.current === album) holdParts.album.current = null;
    };
  });
  const [only] = tiles;
  const onlyBox =
    only && !mosaic && !only.video
      ? singleImageBox(
          blockWidth,
          pictureRatio(only.detail?.content.kind === "file" ? only.detail.content : null) ?? pictureRatio(only.file),
          bubbled,
        )
      : null;
  const caption = captioned ? align : undefined;
  // The pictures, videos, PDFs and pages here that have comments (ADR 0208), in the message's order: each gets its
  // line.
  const commented = [...tiles, ...others].flatMap(({ file, detail }) => {
    const kind = mediaKindOfArtifact(detail);
    const talk = detail?.conversation;
    return detail && kind && talk && talk.count > 0 ? [{ file, detail, kind, talk }] : [];
  });
  // Opening a file or a picture is plain navigation: the press shows it, with no haptic.
  return (
    <MediaFrom.Provider value={mediaFrom}>
      <View ref={holdParts?.files} onLayout={onWidth} style={[styles.wrap, align === "end" && styles.end]}>
        {mosaic ? (
          <MediaMosaic width={blockWidth} count={media.length} caption={caption}>
            {(index, box, position, overflow) => {
              const tile = tiles[index];
              const opens = media[index];
              if (!tile || !opens) return null;
              const label = overflow
                ? t("artifacts.open", { title: t("artifacts.files", { count: available.length }) })
                : position;
              const props = {
                ...tile,
                opens,
                box,
                position: label,
                siblings: media,
                overflow,
                onOpen: opensAlbum ? () => showAlbum(index) : undefined,
              };
              const key = lightboxKey(opens);
              return tile.video ? <AlbumVideo key={key} {...props} /> : <InlineImage key={key} {...props} />;
            }}
          </MediaMosaic>
        ) : only && onlyBox ? (
          <View style={{ width: onlyBox.width }}>
            <InlineImage
              key={pictureKey(only.file.id, only.detail?.shownVersion)}
              {...only}
              opens={media[0] ?? only.file}
              box={onlyBox}
              caption={caption}
              siblings={media}
            />
          </View>
        ) : only?.video ? (
          <FileHold
            file={only.file}
            detail={only.detail}
            onOpen={() => openMedia({ ...only.file, detail: only.detail }, media, mediaFrom)}
          >
            {(onHold) => <InlineVideo {...only} width={blockWidth} siblings={media} onHold={onHold} />}
          </FileHold>
        ) : null}
        {sounds.map(({ file, detail }) => (
          <FileHold key={file.id} file={file} detail={detail}>
            {(onHold) => <InlineAudio file={file} detail={detail} width={blockWidth} onHold={onHold} />}
          </FileHold>
        ))}
        {blocks.map((b) =>
          b.kind === "poll" ? (
            <PollCard key={b.id} id={b.id} version={b.shownVersion} />
          ) : b.kind === "choices" ? (
            <ChoicesCard key={b.id} id={b.id} version={b.shownVersion} />
          ) : (
            <LiveBlockCard key={b.id} id={b.id} version={b.shownVersion} />
          ),
        )}
        {liveFiles.map((d) => (
          <FileHold key={d.id} file={d} detail={d}>
            {(onHold) => <LiveFileCard detail={d} width={blockWidth} onHold={onHold} />}
          </FileHold>
        ))}
        {others.map(({ file, detail, failed }) => (
          <View key={file.id} style={[{ width: blockWidth }, align === "end" && styles.end]}>
            <FileHold file={file} detail={detail} onOpen={() => openFile({ ...file, detail }, media)}>
              {(onHold) => (
                <AttachmentTile
                  file={file}
                  detail={detail}
                  failed={failed}
                  width={blockWidth}
                  single={files.length === 1}
                  siblings={media}
                  onHold={onHold}
                />
              )}
            </FileHold>
          </View>
        ))}
        {commented.map(({ file, detail, kind, talk }) => (
          <FileCommentsLink
            key={`talk:${file.id}`}
            talk={talk}
            media={kind}
            onPress={() =>
              openFile(
                { id: file.id, title: file.title, detail },
                // A PDF or a page opens on its own screen; a picture or a video among the message's.
                kind === "pdf" || kind === "page" ? undefined : media,
              )
            }
          />
        ))}
        {removed.map((file) => (
          <RemovedCard key={file.id} />
        ))}
        {hidden > 0 ? (
          <View style={{ width: blockWidth }}>
            <Button variant="secondary" wide label={t("artifacts.moreFiles", { count: hidden })} onPress={openRest} />
          </View>
        ) : null}
      </View>
    </MediaFrom.Provider>
  );
}

/**
 * An audio file on a message plays in place, in the voice-message player, with its name under it, which opens it. One
 * this phone can't play is its file's card.
 */
function InlineAudio({
  file,
  detail,
  width,
  onHold,
}: {
  file: MessageFile;
  detail: ArtifactDetail | undefined;
  width: number;
  onHold: (() => void) | undefined;
}) {
  const { t } = useTranslation();
  const title = detail?.title || file.title;
  const size = detail?.content.kind === "file" ? detail.content.size : undefined;
  const { i18n } = useTranslation();
  return (
    <View style={[styles.audio, { width }]}>
      <FileVoice
        id={file.id}
        name={title}
        wave={detail?.content.kind === "file" ? detail.content.wave : undefined}
        fallback={
          <AttachmentTile
            file={file}
            detail={detail}
            failed={false}
            picture={false}
            width={width}
            single
            siblings={[]}
            onHold={onHold}
          />
        }
      />
      <PressScale
        haptic={false}
        onPress={() => openFile({ id: file.id, title: file.title, detail })}
        onLongPress={onHold}
        accessibilityRole="button"
        accessibilityLabel={t("artifacts.open", { title })}
        style={styles.audioName}
      >
        <Text variant="caption" tone="muted">
          {size === undefined ? title : `${title} · ${formatBytes(i18n.language, size)}`}
        </Text>
      </PressScale>
    </View>
  );
}

interface MediaTile {
  file: MessageFile;
  detail: ArtifactDetail | undefined;
  opens: FileRef;
  box: { width: number; height: number };
  position?: string;
  siblings: readonly FileRef[];
  /** The "+N" tile: it stands for the files folded behind it. */
  overflow?: boolean;
  /** A tap opens this instead of the viewer (the album's screen). */
  onOpen?: (() => void) | undefined;
}

function InlineImage({
  caption,
  file,
  detail,
  opens,
  box: { width, height },
  position,
  siblings,
  overflow = false,
  onOpen,
}: MediaTile & { caption?: FilePosition["align"] }) {
  const inAlbum = Boolean(position);
  const label = [position, detail?.title || file.title].filter(Boolean).join(", ");
  const from = useMediaFrom();
  const open = () => openMedia(opens, siblings, from);
  const cardCorners = useMessageCardCorners();
  const { t } = useTranslation();
  const orgId = useOrgId();
  const c = useColors();
  const tile = messagePicture(opens);
  const picture = useTilePicture(orgId, tile.id, tile.version, {
    points: Math.max(width, height),
    small: tile.small,
  });
  const { key, source, failed } = picture;
  // Preserve the image’s own shape as the lightbox grows out of the crop.
  const [drawn, setDrawn] = useState<number | null>(null);
  // The tile the lightbox opens from: the picture it drew grows out of it and lands back in it (`Lightbox`).
  const ratio = pictureRatio(detail?.content.kind === "file" ? detail.content : null) ?? pictureRatio(file);
  const crop = inAlbum || (ratio ?? drawn ?? 1) < MIN_PHOTO_RATIO;
  const tileRef = useLightboxTile(lightboxKey(opens), {
    image: source && !failed ? source : null,
    aspect: drawn ?? ratio ?? (height > 0 ? width / height : null),
    radius: inAlbum ? 0 : BUBBLE_RADIUS,
    contain: !crop,
  });
  return (
    <FileHold file={file} detail={detail} onOpen={open}>
      {(onHold) => (
        <PressScale
          haptic={false}
          onPress={onOpen ?? open}
          onLongPress={onHold}
          accessibilityRole={overflow ? "button" : "imagebutton"}
          accessibilityLabel={overflow ? position : label || t("mobile.files.openImage")}
          accessibilityHint={overflow ? undefined : t("mobile.files.openImage")}
          style={[
            { width, height, backgroundColor: c.sunken },
            !inAlbum && [
              styles.shot,
              { borderColor: c.line2 },
              caption ? bubbleCorners("start", caption === "end") : cardCorners,
            ],
          ]}
        >
          <Animated.View ref={tileRef} style={StyleSheet.absoluteFill} collapsable={false}>
            {source && !failed ? (
              <Image
                source={source}
                recyclingKey={key}
                cachePolicy="memory-disk"
                contentFit={crop ? "cover" : "contain"}
                transition={pictureFade(key)}
                onLoad={(e) => {
                  picture.drawn();
                  if (e.source.width > 0 && e.source.height > 0) setDrawn(e.source.width / e.source.height);
                }}
                style={StyleSheet.absoluteFill}
                onError={picture.onError}
                accessible={false}
              />
            ) : null}
            {!overflow && (failed || !detail) ? (
              <View style={styles.center}>
                <Icon name="image" size={22} color={c.faint} />
              </View>
            ) : null}
          </Animated.View>
        </PressScale>
      )}
    </FileHold>
  );
}

/** The album keeps a still, even while another video is playing in the viewer. */
function AlbumVideo({
  file,
  detail,
  box: { width, height },
  opens,
  siblings,
  position,
  overflow = false,
  onOpen,
}: MediaTile) {
  const { t } = useTranslation();
  const c = useColors();
  const orgId = useOrgId();
  const link = useRemoteFile(orgId, detail ? file.id : null, opens.version, { once: true });
  const key = lightboxKey(opens);
  const still = useStill(key, link.data ?? null);
  const [failedFrame, setFailedFrame] = useState<string>();
  const frame = failedFrame === key ? null : still?.frame;
  const ref = useLightboxTile(key, {
    image: frame ?? null,
    aspect:
      pictureRatio(frame) ??
      pictureRatio(detail?.content.kind === "file" ? detail.content : null) ??
      pictureRatio(file) ??
      null,
    radius: 0,
    contain: false,
    video: link.data ? { ...link.data, readAt: link.dataUpdatedAt } : null,
  });
  const from = useMediaFrom();
  const open = () => openMedia(opens, siblings, from);
  const label = t("artifacts.open", { title: detail?.title || file.title });
  return (
    <FileHold file={file} detail={detail} onOpen={open}>
      {(onHold) => (
        <PressScale
          haptic={false}
          onPress={onOpen ?? open}
          onLongPress={onHold}
          accessibilityRole="button"
          accessibilityLabel={overflow ? position : `${t("mobile.files.type.video")}, ${label}`}
          style={{ width, height, backgroundColor: c.sunken }}
        >
          <Animated.View ref={ref} collapsable={false} style={StyleSheet.absoluteFill}>
            {frame ? (
              <Image
                source={frame}
                contentFit="cover"
                transition={0}
                accessible={false}
                onError={() => setFailedFrame(key)}
                style={StyleSheet.absoluteFill}
              />
            ) : null}
            <VideoLength duration={still?.duration} centered={!frame && !overflow} />
          </Animated.View>
        </PressScale>
      )}
    </FileHold>
  );
}

/** Give the play action the center of a bare tile. On a cover or under a +N count it stays in the corner. */
function VideoLength({ duration, centered = false }: { duration: number | undefined; centered?: boolean }) {
  const badge = (
    <View style={[styles.length, centered ? styles.play : styles.lengthCorner]} pointerEvents="none">
      <Icon name="play" size={centered ? 16 : 9} color="#fff" />
      {duration ? (
        <RNText maxFontSizeMultiplier={CHROME_MAX_SCALE} style={styles.lengthText}>
          {videoClock(duration)}
        </RNText>
      ) : null}
    </View>
  );
  return centered ? (
    <View style={styles.center} pointerEvents="none">
      {badge}
    </View>
  ) : (
    badge
  );
}

/**
 * A video on a message: its first frame; a tap plays it in place, its corner opens it in the viewer among the
 * message's pictures and videos (`siblings`); one this phone can't play becomes the file's card. Its link is read once,
 * at the newest version, so a link refreshed later never reloads the frame (a flash); it's read again when
 * the row comes back, or when it plays here from a link about to run out (`renewLink`).
 */
function InlineVideo({
  file,
  detail,
  width,
  siblings,
  onHold,
}: {
  file: MessageFile;
  detail: ArtifactDetail | undefined;
  width: number;
  siblings: readonly FileRef[];
  onHold: (() => void) | undefined;
}) {
  const cardCorners = useMessageCardCorners();
  const orgId = useOrgId();
  const c = useColors();
  const link = useRemoteFile(orgId, file.id, undefined, { once: true });
  const [failed, setFailed] = useState(false);
  // Its own shape from the first frame when the server read its size (its file's details, else its ref).
  const box = videoBox(
    width,
    pictureRatio(detail?.content.kind === "file" ? detail.content : null) ?? pictureRatio(file),
  );
  const source = useMemo(() => (link.data ? { uri: link.data.uri, headers: link.data.headers } : null), [link.data]);
  const refetch = link.refetch;
  const renewLink = useCallback(async () => {
    const read = await refetch();
    return read.data && !read.isError ? { ...read.data, readAt: read.dataUpdatedAt } : null;
  }, [refetch]);
  // A link that couldn't be read at all; a new one that failed keeps the one it has (a tap tries again).
  if (failed || (link.isError && !link.data))
    return <AttachmentTile file={file} detail={detail} width={width} single siblings={siblings} onHold={onHold} />;
  const info = detail ? fileInfo(detail) : null;
  return (
    <View>
      {source ? (
        <VideoPlayer
          key={file.id}
          source={source}
          linkReadAt={link.dataUpdatedAt}
          renewLink={renewLink}
          stillKey={pictureKey(file.id)}
          onLongPress={onHold}
          name={info?.name || file.title}
          width={box.width}
          height={box.height}
          // Its corner opens the same viewer as the pictures: one place where media opens.
          opens={detail ? { file: { id: file.id, title: file.title, detail }, siblings } : undefined}
          onFailed={() => setFailed(true)}
        />
      ) : (
        <View style={[styles.shot, { ...box, backgroundColor: c.sunken, borderColor: c.line2 }, cardCorners]} />
      )}
    </View>
  );
}

/**
 * My files on a message I just sent, drawn from the phone while they upload (`meta.localFiles`), in the shapes the sent
 * ones take (a photo or video, an album or a file card): the message is in the
 * conversation the moment I send and the field is free. Sending, each dims under a spinner; when they're up, the
 * message goes with them and the server's copy takes its place.
 */
export function LocalFiles({
  files,
  align = "start",
  captioned,
  sending,
}: FilePosition & {
  files: LocalFile[];
  sending: boolean;
}) {
  const bubbled = useCardPlace() === "bubbles";
  // The same room as the sent ones' (`MessageFiles`), kept the same way.
  const [width, onWidth] = useKeptWidth(`files:${align}`);
  const blockWidth = Math.min(width || MAX_WIDTH, MAX_WIDTH);
  // Laid out as `MessageFiles` lays out the sent ones, so nothing moves when the server's copy takes the place.
  const { t } = useTranslation();
  const album = messageAlbum(files, isLocalMedia);
  const others = album?.rows ?? files.filter((f) => !isLocalMedia(f));
  const lone = files.find(isLocalMedia);
  return (
    <View onLayout={onWidth} style={[styles.wrap, align === "end" && styles.end]}>
      {album ? (
        <View>
          <MediaMosaic width={blockWidth} count={album.media.length} caption={captioned ? align : undefined}>
            {(index, box, position) => {
              const file = album.tiles[index];
              return file ? (
                <LocalMedia key={file.uri} file={file} box={box} position={position} sending={false} />
              ) : null;
            }}
          </MediaMosaic>
          {sending ? (
            <View style={[StyleSheet.absoluteFill, styles.center]} pointerEvents="none">
              <ActivityIndicator color="#fff" />
            </View>
          ) : null}
        </View>
      ) : lone ? (
        <LocalMedia
          file={lone}
          box={
            lone.type.startsWith("video/")
              ? videoBox(blockWidth, localRatio(lone))
              : singleImageBox(blockWidth, localRatio(lone), bubbled)
          }
          sending={sending}
          caption={captioned ? align : undefined}
        />
      ) : null}
      {others.map((f) => (
        <View key={f.uri} style={[{ width: blockWidth }, align === "end" && styles.end]}>
          <LocalFileCard file={f} sending={sending} />
        </View>
      ))}
      {album && album.moreFiles > 0 ? (
        <Text variant="footnote" tone="muted">
          {t("artifacts.moreFiles", { count: album.moreFiles })}
        </Text>
      ) : null}
    </View>
  );
}

function LocalMedia({
  position,
  caption,
  file,
  box,
  sending,
}: {
  position?: string;
  caption?: FilePosition["align"];
  file: LocalFile;
  box: { width: number; height: number };
  sending: boolean;
}) {
  const cardCorners = useMessageCardCorners();
  const c = useColors();
  const video = file.type.startsWith("video/");
  return (
    <View
      style={[
        { width: box.width, height: box.height, backgroundColor: c.sunken },
        !position && [
          styles.shot,
          { borderColor: c.line2 },
          caption ? bubbleCorners("start", caption === "end") : cardCorners,
        ],
      ]}
      accessible
      accessibilityLabel={position ? `${position}, ${file.name}` : file.name}
    >
      {video ? (
        <VideoFirstFrame uri={file.uri} />
      ) : (
        <Image
          source={{ uri: file.uri }}
          cachePolicy="memory-disk"
          contentFit="cover"
          transition={0}
          style={StyleSheet.absoluteFill}
        />
      )}
      {video ? <VideoLength duration={file.duration} /> : null}
      {sending ? (
        <View style={[StyleSheet.absoluteFill, styles.veil]} pointerEvents="none">
          <ActivityIndicator color="#fff" />
        </View>
      ) : null}
    </View>
  );
}

function LocalFileCard({ file, sending }: { file: LocalFile; sending: boolean }) {
  const { i18n } = useTranslation();
  const c = useColors();
  const frame = useMessageCardFrame();
  if (frame.bubble) {
    return (
      <FileBubble name={file.name} meta={fileFacts(file.name, file.size, i18n.language || "en")} sending={sending} />
    );
  }
  return (
    <View style={[styles.card, frame.style]} accessible accessibilityLabel={file.name}>
      {isLocalPdf(file) ? (
        // A PDF on its way shows its first page already, read from the phone's own file, as it did in the composer.
        <View style={styles.page}>
          <FileTile ext={extLabel(extensionOf(file.name))} />
          <LocalPdfPage uri={file.uri} />
        </View>
      ) : (
        <FileTile ext={extLabel(extensionOf(file.name))} />
      )}
      <View style={styles.grow}>
        <Text variant="cardTitle" numberOfLines={2}>
          {file.name}
        </Text>
        {file.size !== undefined ? (
          <Text variant="footnote" tone="faint">
            {formatBytes(i18n.language || "en", file.size)}
          </Text>
        ) : null}
      </View>
      {sending ? <ActivityIndicator color={c.faint} /> : null}
    </View>
  );
}

/** The type and size line: "Documento · 4 KB". */
export function useFileLine() {
  const { t, i18n } = useTranslation();
  // Each fact whole: a narrow line breaks between them, never inside "4 KB" or a name.
  return (info: FileInfo, extra: string[] = []) =>
    [
      t(`mobile.files.type.${info.type}`),
      ...(info.size !== null ? [formatBytes(i18n.language || "en", info.size)] : []),
      ...extra.filter(Boolean),
    ]
      .map(keepWhole)
      .join(" · ");
}

/**
 * The file type's tile: the extension in capitals on a folded page (or the file icon without one), on its card's well
 * (the page's color on a message's card, the quiet sunken fill elsewhere).
 */
export function FileTile({ ext }: { ext: string }) {
  const c = useColors();
  const well = useCardWell();
  return (
    <View
      style={[styles.tile, { backgroundColor: well }]}
      accessible={false}
      importantForAccessibility="no-hide-descendants"
    >
      <View style={[styles.fold, { backgroundColor: c.line2, borderColor: c.bg }]} />
      {ext ? (
        <Text variant="caption" tone="muted" style={styles.ext} numberOfLines={1}>
          {ext}
        </Text>
      ) : (
        <Icon name="file" size={19} color={c.muted} />
      )}
    </View>
  );
}

function RemovedCard() {
  const { t } = useTranslation();
  const c = useColors();
  const frame = useMessageCardFrame();
  return (
    <View style={[styles.card, frame.style]}>
      <View style={[styles.tile, { backgroundColor: frame.well }]}>
        <Icon name="file" size={20} color={c.faint} />
      </View>
      <Text variant="small" tone="faint" style={styles.grow}>
        {t("mobile.chat.fileDeleted")}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  audio: { gap: 4 },
  // Under the player, in line with its card's inner edge.
  audioName: { paddingHorizontal: 12 },
  wrap: { alignSelf: "stretch", gap: 8 },
  end: { alignItems: "flex-end" },
  shot: { borderRadius: 14, overflow: "hidden", borderWidth: StyleSheet.hairlineWidth },
  center: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  // A file on its way up dims under a spinner; a video's length sits in its corner, as on a sent one.
  veil: { backgroundColor: "rgba(0,0,0,0.3)", alignItems: "center", justifyContent: "center" },
  lengthCorner: { position: "absolute", left: 8, bottom: 8 },
  play: { minWidth: 36, minHeight: 36, borderRadius: 18, justifyContent: "center", paddingHorizontal: 8 },
  length: {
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
  card: {
    maxWidth: MAX_WIDTH,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: MESSAGE_CARD_X,
    paddingVertical: 10,
    // As the pictures' beside it.
    borderRadius: 14,
  },
  tile: { width: 40, height: 48, borderRadius: 8, alignItems: "center", justifyContent: "center", overflow: "hidden" },
  // A PDF's first page in the tile's own box.
  page: { width: 40, height: 48, borderRadius: 8, overflow: "hidden" },
  fold: {
    position: "absolute",
    top: -1,
    right: -1,
    width: 13,
    height: 13,
    borderBottomLeftRadius: 3,
    borderLeftWidth: 1,
    borderBottomWidth: 1,
  },
  ext: { fontSize: 10, fontWeight: "700", letterSpacing: 0.4 },
  grow: { flex: 1, minWidth: 0 },
});
