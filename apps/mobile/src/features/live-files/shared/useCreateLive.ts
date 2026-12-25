import { type LiveKind, useCreateLiveFile } from "@agenteschat/client";
import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { onePerTap } from "@/lib/nav";
import { router } from "@/ui/navigation";
import { useErrorToast, useOrgId } from "../../shared/hooks";
import { liveRoute } from "../routes";

/**
 * "Novo" › Planilha, Apresentação, Quadro on the phone (ADR 0196 §9): an empty file named "Planilha sem título" in the
 * Drive (or in a conversation, with `where`), opened on its own screen once the server made it. One per tap: a second
 * one while the file is being made, or while its screen comes in, does nothing. A failure says why in a toast.
 */
export function useCreateLive() {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const { mutateAsync } = useCreateLiveFile(orgId);
  const failed = useErrorToast();
  const [busy, setBusy] = useState<LiveKind | null>(null);
  const [once] = useState(() => onePerTap());
  const make = useCallback(
    (kind: LiveKind, where: { channelId?: string | null; threadId?: string | null } = {}) =>
      once(async () => {
        setBusy(kind);
        try {
          const file = await mutateAsync({ kind, title: t(`live.kinds.untitled.${kind}`), ...where });
          router.push(liveRoute(kind, file.id));
        } finally {
          setBusy(null);
        }
      }).catch(failed),
    [once, mutateAsync, t, failed],
  );
  return { make, busy };
}
