import { ApiError, SEND_ANSWER_MS, useMaxFileBytes } from "@agenteschat/client";
import { type DraftFile, filesNotIn } from "@agenteschat/client/lib/composer-drafts";
import { createDraftFiles } from "@agenteschat/client/lib/draft-files";
import { answerWithin, isGone, withServerTries } from "@agenteschat/client/lib/errors";
import {
  byPercent,
  fileIcon,
  fitsUpload,
  formatBytes,
  goesInParts,
  isPreviewImage,
  MAX_PREVIEW_BYTES,
  previewKind,
  previewKindOfName,
} from "@agenteschat/client/lib/files";
import { ComposerFile, type DroppedFolder } from "@agenteschat/ui";
import { useEffect, useLayoutEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { PdfCover } from "@/components/artifacts/PdfCover";
import { useUploadFailed } from "@/components/Limits";
import { useOrg } from "@/components/org-context";
import { readComposerDraft, writeComposerDraftFiles } from "@/hooks/useComposerDraft";
import { useFolderRefused } from "@/hooks/useFileDrop";
import { boxes, freeLooks, type PendingFile, sending, withoutLooks } from "@/lib/composer-files";
import { holdPage } from "@/lib/leave-guard";
import { objectUrls } from "@/lib/object-urls";
import { useToast } from "@/lib/toast";

/** Files one message or comment takes: the server's limit (`MAX_MESSAGE_ATTACHMENTS`). */
export const MAX_ATTACHMENTS = 10;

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

/** What a draft keeps of a box: the files that are in the Drive. */
const uploaded = (files: readonly PendingFile[]): DraftFile[] =>
  files.flatMap((f) => (f.ref ? [{ id: f.ref.id, name: f.name, size: f.size }] : []));

/**
 * The files of a composer: each one goes to the Drive right away (in `channelId`, or the org's Drive), sending waits
 * for them, and one that failed goes again from the card. Gives the composer its `attachments` and `onFiles`, and the
 * chat what a voice take takes away and puts back (`drop`, `putBack`). With `draft` (whose, and which conversation:
 * `draftKeyOf`) they wait there while another is open, as its unsent text does, and the uploaded ones come back with it
 * after a reload; without it they go with the box.
 */
export function useComposerFiles(
  channelId: string | null,
  focus?: () => void,
  draft?: { userId: string; key: string },
) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const toast = useToast();
  const failed = useUploadFailed();
  const folderRefused = useFolderRefused();
  const maxBytes = useMaxFileBytes();
  const [own] = useState(() => createDraftFiles<PendingFile>());
  const store = draft ? boxes : own;
  const box = draft ? `${draft.userId}:${draft.key}` : "";
  const files = store.use(box);
  const saved = () => (draft && readComposerDraft(draft.userId, draft.key)?.files) || [];
  const setFiles = (next: (now: readonly PendingFile[]) => readonly PendingFile[]) => {
    const before = uploaded(store.get(box));
    store.set(box, next);
    if (!draft) return;
    // Here and not in an effect: an upload may end with another conversation on screen.
    const after = uploaded(store.get(box));
    const added = filesNotIn(after, before);
    if (added.length === 0 && after.length === before.length) return;
    writeComposerDraftFiles(draft.userId, draft.key, before, after);
    if (added.length === 0) return;
    // Read back: the browser may have refused to store it.
    const has = (list: readonly DraftFile[], f: PendingFile) => list.some((x) => x.id === f.ref?.id);
    const inDraft = saved();
    store.set(box, (now) => now.map((f) => (has(added, f) ? { ...f, kept: has(inDraft, f) } : f)));
  };
  const update = (key: string, patch: Partial<PendingFile>) =>
    setFiles((prev) => prev.map((f) => (f.key === key ? { ...f, ...patch } : f)));
  const drop = (keep: (f: PendingFile) => boolean) => {
    for (const f of store.get(box)) {
      if (keep(f)) continue;
      sending.get(f.key)?.abort();
      freeLooks(f);
    }
    setFiles((prev) => prev.filter(keep));
  };
  // This also runs as a kept page hides (`<Activity>`): the files stay in the box, drawn as their papers after.
  useEffect(() => () => own.set("", (now) => now.map(withoutLooks)), [own]);
  /** A file the draft kept may be deleted or out of reach by now: it can go once the server still gives it. */
  const check = async (key: string, id: string) => {
    try {
      const { version, title, content } = await answerWithin(
        withServerTries(() => api.artifacts.get(org.id, id)),
        SEND_ANSWER_MS,
      );
      update(key, { status: "done", ref: { id, version, title } });
      if (content.kind !== "file" || !isPreviewImage(content)) return;
      // Without its bytes the card keeps the file's paper.
      const bytes = await api.artifacts.fileBlob(org.id, id, version).catch(() => null);
      if (!bytes || !store.get(box).some((f) => f.key === key)) return;
      update(key, { preview: objectUrls.create(new Blob([bytes], { type: content.contentType })) ?? undefined });
    } catch (error) {
      if (isGone(error) || (error instanceof ApiError && error.status === 403)) drop((f) => f.key !== key);
      else update(key, { status: "failed" });
    }
  };
  // Before the first paint: the field never moves as they come.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per conversation opened
  useLayoutEffect(() => {
    if (!draft) return;
    // Another tab sent or took out a file this box had too. Not `setFiles`: the draft is already right.
    const follow = () => {
      const now = saved();
      const gone = (f: PendingFile) => f.kept === true && !now.some((s) => s.id === f.ref?.id);
      const left = store.get(box).filter(gone);
      if (left.length === 0) return;
      for (const f of left) freeLooks(f);
      store.set(box, (files) => files.filter((f) => !gone(f)));
    };
    follow();
    // After a reload the box is empty and the draft isn't.
    if (store.get(box).length === 0) {
      const back = saved().slice(0, MAX_ATTACHMENTS);
      store.set(box, () =>
        back.map(({ id, name, size }) => ({
          key: id,
          name,
          icon: fileIcon(name),
          size,
          status: "uploading",
          ref: { id },
          kept: true,
        })),
      );
      for (const { id } of back) void check(id, id);
    }
    // Fires only for what other tabs write.
    window.addEventListener("storage", follow);
    return () => window.removeEventListener("storage", follow);
  }, [box]);
  const send = (key: string, file: File) => {
    const stop = new AbortController();
    sending.set(key, stop);
    // A large file takes a while, and closing the page stops it: ask first, whichever conversation is open by then.
    const letGo = goesInParts(file) ? holdPage() : undefined;
    // A failure of the server's own (a 5xx, its busy limit) goes again by itself before the card says it failed.
    withServerTries(() =>
      api.artifacts.upload(org.id, file, channelId ? { channelId } : {}, {
        signal: stop.signal,
        onProgress: byPercent((progress) => update(key, { progress })),
      }),
    )
      .then((saved) =>
        update(key, {
          status: "done",
          ref: { id: saved.id, version: saved.version, title: saved.title },
          file: undefined,
        }),
      )
      .catch((error) => {
        if (stop.signal.aborted) return;
        update(key, { status: "failed" });
        failed(error);
      })
      .finally(() => {
        sending.delete(key);
        letGo?.();
      });
  };
  const retry = ({ key, file, ref }: PendingFile) => {
    update(key, { status: "uploading", progress: undefined });
    if (file) send(key, file);
    else if (ref) void check(key, ref.id);
  };
  const add = (list: File[], folder?: DroppedFolder) => {
    const room = MAX_ATTACHMENTS - store.get(box).length;
    if (folderRefused(folder, list.length, room)) return;
    if (list.length > room) toast.show(t("channel.tooManyFiles", { max: MAX_ATTACHMENTS }), "error");
    for (const file of list.slice(0, Math.max(0, room))) {
      if (!fitsUpload(file, maxBytes)) {
        toast.show(t("files.tooLarge", { name: file.name, max: formatBytes(i18n.language, maxBytes) }), "error");
        continue;
      }
      const key = `${file.name}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const pending: PendingFile = {
        key,
        name: file.name,
        icon: fileIcon(file.name, file.type),
        size: file.size,
        ...localLooks(file),
        status: "uploading",
        file,
      };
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
      setFiles((now) => [...back.map(withoutLooks), ...now]);
    },
    uploading: files.some((f) => f.status === "uploading"),
    onFiles: add,
    clear: () => drop(() => false),
    attachments:
      files.length > 0
        ? files.map((f) => {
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
                    ? t(f.ref ? "common.loading" : "channel.fileUploading")
                    : f.status === "failed"
                      ? t("channel.fileNotSent")
                      : undefined
                }
                removeLabel={t("channel.removeFile", { name: f.name })}
                onRemove={() => drop((x) => x.key !== f.key)}
                onRetry={f.status === "failed" ? () => retry(f) : undefined}
                retryLabel={t("channel.retrySend")}
              />
            );
          })
        : undefined,
  };
}
