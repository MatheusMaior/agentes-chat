import { type ArtifactRef, useMaxFileBytes } from "@agenteschat/client";
import { withServerTries } from "@agenteschat/client/lib/errors";
import {
  byPercent,
  fileIcon,
  fitsUpload,
  formatBytes,
  goesInParts,
  MAX_PREVIEW_BYTES,
  previewKind,
  previewKindOfName,
} from "@agenteschat/client/lib/files";
import { ComposerFile, type IconName } from "@agenteschat/ui";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { objectUrls } from "@/components/artifacts/FileView";
import { PdfCover } from "@/components/artifacts/PdfCover";
import { useUploadFailed } from "@/components/Limits";
import { useOrg } from "@/components/org-context";
import { useLeaveGuard } from "@/lib/leave-guard";
import { useToast } from "@/lib/toast";

/** Files one message or comment takes: the server's limit (`MAX_MESSAGE_ATTACHMENTS`). */
export const MAX_ATTACHMENTS = 10;

/** A file picked for the next message or comment: uploading, uploaded (with its Drive ref) or failed. */
export interface PendingFile {
  key: string;
  name: string;
  icon: IconName;
  size: number;
  /** An image's local thumbnail (an object URL, revoked when the file leaves the box). */
  preview?: string;
  /** A video or a PDF as a local object URL, for its still or its first page on the card (revoked like `preview`). */
  media?: { kind: "video" | "pdf"; url: string };
  status: "uploading" | "done" | "failed";
  /** The share sent so far, 0 to 1, once the upload reports it. */
  progress?: number;
  ref?: ArtifactRef;
  /** The file itself until it is uploaded, to send it again after a failure. */
  file?: File;
}

/**
 * What a picked file shows on its card, from the file itself: a picture as its thumbnail, a video for its still, a PDF
 * for its first page, one small enough to read whole (pdf.js reads a local file in one piece). By the name where the
 * system gave no type: the browser draws nothing it can't read, and the card keeps the file's paper.
 */
function localLooks(file: File): Pick<PendingFile, "preview" | "media"> {
  const kind = previewKind(file.type) ?? previewKindOfName(file.name);
  const shown =
    kind === "image" || kind === "video" || (kind === "pdf" && file.size <= MAX_PREVIEW_BYTES) ? kind : null;
  const url = shown ? objectUrls.create(file) : null;
  if (!shown || !url) return {};
  return shown === "image" ? { preview: url } : { media: { kind: shown, url } };
}

const localUrls = (f: PendingFile) => [f.preview, f.media?.url].filter((url): url is string => Boolean(url));

/**
 * The files of a composer: each one goes to the Drive right away (in `channelId`, or the org's Drive), sending waits
 * for them, and one that failed goes again from the card. Gives the composer its `attachments` and `onFiles`, and the
 * chat what a voice take takes away and puts back (`drop`, `putBack`).
 */
export function useComposerFiles(channelId: string | null, focus?: () => void) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const toast = useToast();
  const failed = useUploadFailed();
  const maxBytes = useMaxFileBytes();
  const [files, setFiles] = useState<PendingFile[]>([]);
  // Thumbnails and the files behind stills and first pages are object URLs: freed when a file leaves the box and when
  // the box goes.
  const urls = useRef(new Set<string>());
  // What is on its way, by its key: a file taken out of the box stops going up.
  const sending = useRef(new Map<string, AbortController>());
  // A large file takes a while, and closing the page stops it: ask first.
  useLeaveGuard(files.some((f) => f.status === "uploading" && f.file && goesInParts(f.file)));
  const drop = (keep: (f: PendingFile) => boolean) => {
    for (const f of files) {
      if (keep(f)) continue;
      sending.current.get(f.key)?.abort();
      for (const url of localUrls(f)) {
        objectUrls.revoke(url);
        urls.current.delete(url);
      }
    }
    setFiles((prev) => prev.filter(keep));
  };
  useEffect(() => {
    const made = urls.current;
    return () => {
      for (const url of made) objectUrls.revoke(url);
      made.clear();
    };
  }, []);
  const send = (key: string, file: File) => {
    const update = (patch: Partial<PendingFile>) =>
      setFiles((prev) => prev.map((f) => (f.key === key ? { ...f, ...patch } : f)));
    const stop = new AbortController();
    sending.current.set(key, stop);
    // A failure of the server's own (a 5xx, its busy limit) goes again by itself before the card says it failed.
    withServerTries(() =>
      api.artifacts.upload(org.id, file, channelId ? { channelId } : {}, {
        signal: stop.signal,
        onProgress: byPercent((progress) => update({ progress })),
      }),
    )
      .then((saved) =>
        update({ status: "done", ref: { id: saved.id, version: saved.version, title: saved.title }, file: undefined }),
      )
      .catch((error) => {
        if (stop.signal.aborted) return;
        update({ status: "failed" });
        failed(error);
      })
      .finally(() => sending.current.delete(key));
  };
  const retry = (key: string, file: File) => {
    setFiles((prev) => prev.map((f) => (f.key === key ? { ...f, status: "uploading", progress: undefined } : f)));
    send(key, file);
  };
  const add = (list: File[]) => {
    const room = MAX_ATTACHMENTS - files.length;
    if (list.length > room) toast.show(t("channel.tooManyFiles", { max: MAX_ATTACHMENTS }), "error");
    for (const file of list.slice(0, Math.max(0, room))) {
      if (!fitsUpload(file, maxBytes)) {
        toast.show(t("files.tooLarge", { name: file.name, max: formatBytes(i18n.language, maxBytes) }), "error");
        continue;
      }
      const key = `${file.name}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const looks = localLooks(file);
      const pending: PendingFile = {
        key,
        name: file.name,
        icon: fileIcon(file.name, file.type),
        size: file.size,
        ...looks,
        status: "uploading",
        file,
      };
      for (const url of localUrls(pending)) urls.current.add(url);
      setFiles((prev) => [...prev, pending]);
      send(key, file);
    }
    focus?.();
  };
  const attached = files.flatMap((f) => (f.status === "done" && f.ref ? [f.ref] : []));
  return {
    attached,
    /** The files as they are now, for a box that draws them its own way (the new-issue form's grid). */
    items: files,
    remove: (key: string) => drop((x) => x.key !== key),
    /** Takes out of the box the files `keep` turns down, their thumbnails freed (a voice take carried them). */
    drop,
    /** Files a voice take carried, back at the box's start: drawn as their papers, their thumbnails were freed. */
    putBack: (back: PendingFile[]) => {
      if (back.length === 0) return;
      setFiles((now) => [...back.map((f) => ({ ...f, preview: undefined, media: undefined })), ...now]);
    },
    uploading: files.some((f) => f.status === "uploading"),
    onFiles: add,
    clear: () => drop(() => false),
    attachments:
      files.length > 0
        ? files.map((f) => {
            const { file } = f;
            return (
              <ComposerFile
                key={f.key}
                name={f.name}
                preview={f.preview}
                video={f.media?.kind === "video" ? f.media.url : undefined}
                page={
                  f.media?.kind === "pdf" ? <PdfCover src={f.media.url} label={f.name} fallback={null} /> : undefined
                }
                detail={formatBytes(i18n.language, f.size)}
                status={f.status}
                progress={f.progress}
                statusLabel={
                  f.status === "uploading"
                    ? t("channel.fileUploading")
                    : f.status === "failed"
                      ? t("channel.fileNotSent")
                      : undefined
                }
                removeLabel={t("channel.removeFile", { name: f.name })}
                onRemove={() => drop((x) => x.key !== f.key)}
                onRetry={f.status === "failed" && file ? () => retry(f.key, file) : undefined}
                retryLabel={t("channel.retrySend")}
              />
            );
          })
        : undefined,
  };
}
