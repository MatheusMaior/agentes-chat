import { type ArtifactDetail, keys, useApi } from "@agenteschat/client";
import { relativeDay } from "@agenteschat/client/lib/format";
import { useQueryClient } from "@tanstack/react-query";
import * as Clipboard from "expo-clipboard";
import { File } from "expo-file-system";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Linking } from "react-native";
import { useToast } from "@/ui";
import { router } from "@/ui/navigation";
import { useOrgId, useWhen } from "../shared/hooks";
import { whenKind } from "../shared/logic";
import { successHaptic } from "../shared/parts";
import { saveDownload } from "./download";
import type { FileRef } from "./logic";
import { downloadFile, localCopy, openInDrive, saveToPhotos, shareFile } from "./source";

/**
 * Baixar (a local copy in Files), Compartilhar (who sees it and its link, ADR 0157), Enviar cópia (the system's share sheet with the file), Salvar
 * em Fotos and Ver no Drive for one file, with their toasts; one at a time. The file screen and the picture viewer
 * both use these, under the same words and icons.
 */
export function useFileActions(detail: ArtifactDetail | undefined) {
  const { t } = useTranslation();
  const api = useApi();
  const orgId = useOrgId();
  const toast = useToast();
  const qc = useQueryClient();
  const [busy, setBusy] = useState<"download" | "share" | "photos" | null>(null);

  const download = async (ref: FileRef | undefined = detail) => {
    if (busy || !ref) return;
    setBusy("download");
    try {
      const saved = await saveDownload(
        async () => {
          // A long press can beat the tile's request. Join it at the exact version named by the message.
          const file =
            detail ??
            (await qc.ensureQueryData({
              queryKey: keys.artifact(orgId, ref.id, ref.version),
              queryFn: () => api.artifacts.get(orgId, ref.id, ref.version),
            }));
          if (!file) throw new Error("File unavailable");
          return localCopy(api, orgId, file);
        },
        downloadFile,
        () => toast({ title: t("mobile.settings.import.preparing"), icon: "down" }),
      );
      if (saved) {
        successHaptic();
        toast({ title: t("common.saved") });
      }
    } catch {
      toast({ title: t("mobile.settings.import.failed"), icon: "x" });
    } finally {
      setBusy(null);
    }
  };

  const share = async () => {
    if (!detail || busy) return;
    setBusy("share");
    try {
      await shareFile(api, orgId, detail);
    } catch {
      toast({ title: t("mobile.files.shareFailed"), icon: "x" });
    } finally {
      setBusy(null);
    }
  };

  const savePhotos = async () => {
    if (!detail || busy) return;
    setBusy("photos");
    try {
      if (await saveToPhotos(api, orgId, detail)) {
        successHaptic();
        toast({ title: t("mobile.files.saved"), icon: "photos" });
      } else
        toast({
          title: t("mobile.files.photosDenied"),
          subtitle: t("mobile.files.photosDeniedSub"),
          icon: "x",
          action: { label: t("mobile.common.openSettings"), onPress: () => void Linking.openSettings() },
        });
    } catch {
      toast({ title: t("mobile.files.saveFailed"), icon: "x" });
    } finally {
      setBusy(null);
    }
  };

  const drive = () => {
    if (!detail) return;
    openInDrive(orgId, detail).catch(() => toast({ title: t("mobile.files.loadFailed"), icon: "x" }));
  };

  const shareSheet = () => {
    if (detail) router.push({ pathname: "/file-share", params: { id: detail.id } });
  };

  return { download, share, shareSheet, savePhotos, drive, busy };
}

/**
 * Copiar imagem (the picture viewer's ⋯): the picture itself on the clipboard, as the web's menu copies it, read from the
 * copy Save and Share use. One that can't be read or copied says so and points to Download.
 */
export function useCopyImage(detail: ArtifactDetail | undefined) {
  const { t } = useTranslation();
  const api = useApi();
  const orgId = useOrgId();
  const toast = useToast();
  return async () => {
    if (!detail) return;
    try {
      const { uri } = await localCopy(api, orgId, detail);
      await Clipboard.setImageAsync(await new File(uri).base64());
      successHaptic();
      toast({ title: t("contextMenu.imageCopied"), icon: "copy" });
    } catch {
      toast({ title: t("contextMenu.copyImageFailed"), icon: "x" });
    }
  };
}

/**
 * "Salvar as 8 em Fotos" (an album's ⋯): every picture and video into the photo library, one after another, the
 * permission asked once. Each file's details are the cached ones, read first where the album hadn't yet.
 */
export function useSaveAll() {
  const { t } = useTranslation();
  const api = useApi();
  const orgId = useOrgId();
  const toast = useToast();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const save = async (files: readonly FileRef[]) => {
    if (busy || files.length === 0) return;
    setBusy(true);
    toast({ title: t("mobile.files.album.saving"), icon: "down" });
    let saved = 0;
    try {
      for (const ref of files) {
        const detail = await qc.ensureQueryData({
          queryKey: keys.artifact(orgId, ref.id, ref.version),
          queryFn: () => api.artifacts.get(orgId, ref.id, ref.version),
        });
        if (!(await saveToPhotos(api, orgId, detail))) break;
        saved += 1;
      }
      if (saved === 0)
        toast({
          title: t("mobile.files.photosDenied"),
          subtitle: t("mobile.files.photosDeniedSub"),
          icon: "x",
          action: { label: t("mobile.common.openSettings"), onPress: () => void Linking.openSettings() },
        });
      else {
        successHaptic();
        toast({ title: t("mobile.files.album.savedAll", { count: saved }), icon: "photos" });
      }
    } catch {
      toast({ title: t("mobile.files.saveFailed"), icon: "x" });
    } finally {
      setBusy(false);
    }
  };
  return { save, busy };
}

/** "hoje 10:03", "ontem 18:20", "12 de out. 09:15": when the file was saved. */
export function useSavedWhen() {
  const when = useWhen();
  return (iso: string) => {
    const kind = whenKind(iso);
    const day =
      kind === "time" || kind === "yesterday" ? relativeDay(when.locale, kind === "time" ? 0 : -1) : when.short(iso);
    return `${day} ${when.time(iso)}`;
  };
}

/** The version shown was saved at… (a new version's time is the artifact's update). */
export const savedAt = (a: Pick<ArtifactDetail, "shownVersion" | "version" | "createdAt" | "updatedAt">) =>
  a.shownVersion === a.version ? a.updatedAt : a.createdAt;
