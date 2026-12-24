import { useApi, useMaxFileBytes } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { byPercent, fitsUpload, formatBytes } from "@agenteschat/client/lib/files";
import * as DocumentPicker from "expo-document-picker";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useToast } from "@/ui";
import { uploadPart } from "../files/upload-part";
import { useOrgId } from "../shared/hooks";

/** The file on its way: its name, and how much of a large one went (whole percents). */
export interface Uploading {
  name: string;
  percent: number | null;
}

/**
 * "Upload file" on the Drive: the system's file picker, then the file into the Drive (the folder shown), with no
 * conversation.
 * `uploading`: the file on its way, which the Drive shows in a card's place until it's there (a large file takes a
 * while, and a greyed "+" alone says nothing), with its Cancel, `cancel`.
 */
export function useDriveUpload(onSaved: () => unknown, folderId: string | null = null) {
  const { t, i18n } = useTranslation();
  const api = useApi();
  const orgId = useOrgId();
  const toast = useToast();
  const [uploading, setUploading] = useState<Uploading | null>(null);
  const maxFileBytes = useMaxFileBytes();
  const stop = useRef<AbortController | null>(null);
  const pick = async () => {
    const res = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true, multiple: false });
    const a = res.canceled ? null : res.assets[0];
    if (!a) return;
    // Past the limit it never goes: said as it is picked, not after a wait.
    if (a.size !== undefined && !fitsUpload({ size: a.size }, maxFileBytes)) {
      toast({ title: t("errors.artifact.fileTooLarge", { max: formatBytes(i18n.language, maxFileBytes) }), icon: "x" });
      return;
    }
    const upload = new AbortController();
    stop.current = upload;
    setUploading({ name: a.name, percent: null });
    try {
      const file = { uri: a.uri, name: a.name, type: a.mimeType ?? "application/octet-stream" };
      const saved = await api.artifacts.upload(orgId, uploadPart(file), folderId ? { folderId } : {}, {
        signal: upload.signal,
        onProgress: byPercent((share) => setUploading({ name: a.name, percent: Math.floor(share * 100) })),
      });
      toast({ title: t("files.uploaded", { name: saved.title }), icon: "check" });
      await onSaved();
    } catch (e) {
      if (!upload.signal.aborted) toast({ title: errorText(t, e, i18n.language), icon: "x" });
    } finally {
      setUploading(null);
    }
  };
  return { busy: uploading !== null, uploading, pick: () => void pick(), cancel: () => stop.current?.abort() };
}
