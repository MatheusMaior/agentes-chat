import type { ArtifactRef } from "@agenteschat/client";
import { useArtifact } from "@agenteschat/client";
import { filesShown, messageAlbum } from "@agenteschat/client/lib/artifacts";
import { extensionOf, fileIcon, formatBytes, hasThumbnail } from "@agenteschat/client/lib/files";
import { Button, Dialog, DialogBody, Icon, ListRow, Stack } from "@agenteschat/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { ArtifactCard } from "@/components/artifacts/ArtifactCard";
import { ImageSet, useArtifactViewer, useMaybeArtifactViewer } from "@/components/artifacts/viewer-context";
import { ChatCommentsLine } from "@/components/live/media/ViewerBits";
import { useFileTalk } from "@/components/live/talk";
import { useOrg } from "@/components/org-context";
import { albumKind, albumMedia } from "./album";

/** Mount only the visible previews. Photos and videos share an album. File names stay readable below it. */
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
  const viewer = useMaybeArtifactViewer();
  if (refs.length === 0) return null;
  const available = refs.filter((r) => !r.deleted);
  const album = messageAlbum(available, albumMedia);
  const rows = album ? [...album.rows, ...refs.filter((r) => r.deleted)] : [];
  const shown = album ? [...album.tiles, ...rows] : refs.slice(0, filesShown(refs.length));
  const hidden = album ? album.moreFiles : refs.length - shown.length;
  const openRest = () => {
    if (album) return setListing(true);
    const first = refs.slice(shown.length).find((r) => !r.deleted);
    if (first)
      viewer?.open(
        first.id,
        undefined,
        available.map(({ id }) => ({ id })),
      );
  };
  const title = t("artifacts.files", { count: available.length });
  const overflow = album?.moreMedia
    ? { count: album.moreMedia, label: t("artifacts.open", { title }), open: openRest }
    : undefined;
  return (
    <>
      <ImageSet refs={refs}>
        {album && (
          <div className="artifact-cards" data-caption={caption} data-album={album.tiles.length}>
            {album.tiles.map((r, i) => (
              <ArtifactCard
                key={r.id}
                artifact={r}
                album
                overflow={i === album.tiles.length - 1 ? overflow : undefined}
              />
            ))}
          </div>
        )}
        {(!album || rows.length > 0) && (
          <div
            className="artifact-cards"
            data-caption={album ? undefined : caption}
            data-documents={album ? true : undefined}
          >
            {(album ? rows : shown).map((r) => (
              <ArtifactCard key={r.id} artifact={r} alone={refs.length === 1} compact={!!album} />
            ))}
            {hidden > 0 &&
              (album ? (
                <Button variant="quiet" onClick={openRest} block>
                  {t("artifacts.moreFiles", { count: hidden })}
                </Button>
              ) : (
                <Button variant="bare" className="artifact-tile artifact-tile--more" onClick={openRest}>
                  {t("artifacts.moreFiles", { count: hidden })}
                </Button>
              ))}
          </div>
        )}
        {listing && (
          <Dialog size="sm" open={listing} onOpenChange={setListing} title={title}>
            <AlbumList files={available} close={() => setListing(false)} />
          </Dialog>
        )}
      </ImageSet>
      {shown.map((r) => (r.deleted ? null : <ChatCommentsLine key={r.id} artifactId={r.id} />))}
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
