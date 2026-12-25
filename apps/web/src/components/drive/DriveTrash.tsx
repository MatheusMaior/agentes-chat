import { useArtifactTrash } from "@agenteschat/client";
import { daysLeft } from "@agenteschat/client/lib/drive";
import { errorText } from "@agenteschat/client/lib/errors";
import { formatShortDate, relativeTime } from "@agenteschat/client/lib/format";
import { Button, Dialog, DialogFooter, EmptyState } from "@agenteschat/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { ActorAvatar } from "@/components/AgentAvatar";
import { useDeleteArtifact } from "@/components/artifacts/ArtifactActions";
import { itemIcon } from "@/components/artifacts/kind-mark";
import { useAuthorName } from "@/components/artifacts/viewer-context";
import { ErrorState, LoadingList } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { TrashList } from "@/components/TrashList";
import { useRightHandLook } from "@/hooks/useRightHandLook";
import { useToast } from "@/lib/toast";

/**
 * The Drive's trash: files deleted in the last 30 days, who made each, when it was deleted and the day it goes for good,
 * in the one trash list.
 */
export function DriveTrash() {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const toast = useToast();
  const look = useRightHandLook();
  const trash = useArtifactTrash(org.id);
  const remover = useDeleteArtifact();
  const authorName = useAuthorName();
  // Deleting for good always asks first.
  const [doomed, setDoomed] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const list = trash.data ?? [];
  const one = doomed.length === 1 ? list.find((a) => a.id === doomed[0]) : undefined;
  const purge = async () => {
    setBusy(true);
    let gone = 0;
    let failed: unknown = null;
    for (const id of doomed) {
      try {
        await api.artifacts.purge(org.id, id);
        gone++;
      } catch (err) {
        failed = err;
      }
    }
    setBusy(false);
    setDoomed([]);
    if (failed) toast.show(errorText(t, failed), "error");
    else toast.show(one ? t("drive.purged", { title: one.title }) : t("drive.itemsDeleted", { count: gone }));
    void trash.refetch();
  };
  if (trash.isLoading) return <LoadingList count={3} trailing />;
  if (trash.isError && !trash.data) return <ErrorState error={trash.error} onRetry={() => void trash.refetch()} />;
  if (list.length === 0) {
    return (
      <EmptyState size="page" agent={look} mood="deal" title={t("artifacts.trashEmpty")}>
        {t("drive.trashEmptyText")}
      </EmptyState>
    );
  }
  return (
    <>
      <TrashList
        items={list.map((a) => ({
          id: a.id,
          title: a.title,
          icon: itemIcon(a),
          daysLeft: daysLeft(a.purgeAt),
          meta: (
            <>
              <ActorAvatar size="xs" actor={a.createdBy} name={authorName(a.createdBy)} />
              <span>
                {[
                  t("drive.trashBy", {
                    name: authorName(a.createdBy),
                    when: relativeTime(t, i18n.language, a.deletedAt),
                  }),
                  t("drive.goneOn", { date: formatShortDate(i18n.language, a.purgeAt) }),
                ].join(" · ")}
              </span>
            </>
          ),
        }))}
        busy={busy}
        onRestore={(ids) => void remover.restore(ids).then(() => void trash.refetch())}
        onPurge={setDoomed}
      />
      <Dialog
        open={doomed.length > 0}
        onOpenChange={(o) => !o && setDoomed([])}
        title={
          one ? t("drive.purgeTitle", { title: one.title }) : t("drive.deleteItemsTitle", { count: doomed.length })
        }
        description={t("drive.purgeBody")}
        closeLabel={t("common.close")}
        size="sm"
      >
        <DialogFooter>
          <Button onClick={() => setDoomed([])}>{t("common.cancel")}</Button>
          <Button variant="danger" loading={busy} disabled={busy} onClick={() => void purge()}>
            {t("drive.purge")}
          </Button>
        </DialogFooter>
      </Dialog>
    </>
  );
}
