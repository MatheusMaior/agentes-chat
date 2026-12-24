import type { ArtifactRef } from "@agenteschat/client";
import { useArtifact } from "@agenteschat/client";
import { filesShown, messageAlbum } from "@agenteschat/client/lib/artifacts";
import {
  extensionOf,
  fileIcon,
  formatBytes,
  hasThumbnail,
  previewKind,
  previewKindOfName,
} from "@agenteschat/client/lib/files";
import { Dialog, DialogBody, Icon, ListRow, Stack } from "@agenteschat/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { ArtifactCard } from "@/components/artifacts/ArtifactCard";
import { MoreFilesRow } from "@/components/artifacts/FileRow";
import { ImageSet, useArtifactViewer } from "@/components/artifacts/viewer-context";
import { ChatCommentsLine } from "@/components/live/media/ViewerBits";
import { useFileTalk } from "@/components/live/talk";
import { useOrg } from "@/components/org-context";
import { albumKind, albumMedia } from "./album";

/** A sound plays where it is: before the files, so their list is one. */
const isSound = (ref: ArtifactRef) =>
  !ref.deleted &&
  (ref.contentType ? previewKind(ref.contentType) : previewKindOfName(ref.name || ref.title || "")) === "audio";

/**
 * A message's pictures and videos (an album from two on), then its files as one list. Only what shows is mounted: the
 * album's last tile and the list's last row open one list of all of them.
 */
export function MessageFileCards({
  refs: all,
  caption,
}: {
  refs: ArtifactRef[];
  caption?: "start" | "end" | undefined;
}) {
  const { t } = useTranslation();
  const [listing, setListing] = useState(false);
  // In a file's own comments, never the file again: it is open beside them, at its newest version.
  const openHere = useFileTalk()?.artifactId;
  const refs = openHere ? all.filter((r) => r.id !== openHere) : all;
  if (refs.length === 0) return null;
  const available = refs.filter((r) => !r.deleted);
  const album = messageAlbum(available, albumMedia);
  const media = album ? album.tiles : available.filter(albumMedia);
  const rest = album
    ? [...album.rows, ...refs.filter((r) => r.deleted)]
    : [...refs.filter(isSound), ...refs.filter((r) => !isSound(r) && !media.includes(r))];
  const files = album ? rest : rest.slice(0, filesShown(rest.length));
  const hidden = album ? album.moreFiles : rest.length - files.length;
  const title = t("artifacts.files", { count: available.length });
  const overflow = album?.moreMedia
    ? { count: album.moreMedia, label: t("artifacts.open", { title }), open: () => setListing(true) }
    : undefined;
  return (
    <>
      <ImageSet refs={refs}>
        {media.length > 0 && (
          <div className="artifact-cards" data-caption={caption} data-album={album ? media.length : undefined}>
            {media.map((r, i) => (
              <ArtifactCard
                key={r.id}
                artifact={r}
                album={!!album}
                alone={!album}
                overflow={i === media.length - 1 ? overflow : undefined}
              />
            ))}
          </div>
        )}
        {(files.length > 0 || hidden > 0) && (
          <div className="artifact-cards" data-documents={album ? true : undefined}>
            {files.map((r) => (
              <ArtifactCard key={r.id} artifact={r} alone={refs.length === 1} compact={!!album} />
            ))}
            {hidden > 0 && (
              <MoreFilesRow label={t("artifacts.moreFiles", { count: hidden })} onClick={() => setListing(true)} />
            )}
          </div>
        )}
        {listing && (
          <Dialog size="sm" open={listing} onOpenChange={setListing} title={title}>
            <AlbumList files={available} close={() => setListing(false)} />
          </Dialog>
        )}
      </ImageSet>
      {[...media, ...files].map((r) => (r.deleted ? null : <ChatCommentsLine key={r.id} artifactId={r.id} />))}
    </>
  );
}

/** Use the same viewer as a direct click so that numbers, swipes and keyboard navigation all agree. */
function AlbumList({ files, close }: { files: ArtifactRef[]; close: () => void }) {
  const { t, i18n } = useTranslation();
  const viewer = useArtifactViewer();
  return (
    <DialogBody>
      <Stack gap={1}>
        {files.map((file, index) => {
          const title = file.title || file.name || t("artifacts.files", { count: 1 });
          const kind = extensionOf(file.name || title).toUpperCase();
          const size = file.size === undefined ? "" : formatBytes(i18n.language, file.size);
          return (
            <ListRow
              key={file.id}
              title={title}
              meta={[kind, size].filter(Boolean).join(" · ")}
              lead={<AlbumPreview file={file} preview={index < 12} />}
              onClick={() => {
                close();
                viewer.open(file.id);
              }}
            />
          );
        })}
      </Stack>
    </DialogBody>
  );
}

function AlbumPreview({ file, preview }: { file: ArtifactRef; preview: boolean }) {
  const { org } = useOrg();
  const api = useApi();
  const { data } = useArtifact(org.id, preview && albumKind(file) === "image" ? file.id : null);
  const [failed, setFailed] = useState(false);
  const thumb =
    data?.content.kind === "file" && hasThumbnail(data.content.contentType) && !failed
      ? api.artifacts.thumbUrl(org.id, file.id, { version: data.shownVersion, width: 480 })
      : null;
  return (
    <span className="artifact-album__preview">
      {thumb ? (
        <img alt="" src={thumb} onError={() => setFailed(true)} />
      ) : (
        <Icon name={fileIcon(file.name ?? file.title ?? "", file.contentType)} size={18} />
      )}
    </span>
  );
}
