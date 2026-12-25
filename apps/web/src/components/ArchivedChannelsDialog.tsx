import type { ArchivedChannel } from "@agenteschat/client";
import { useArchivedChannels } from "@agenteschat/client";
import { formatShortDate } from "@agenteschat/client/lib/format";
import { can } from "@agenteschat/client/lib/permissions";
import { Button, Dialog, DialogBody, EmptyState, Icon } from "@agenteschat/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { DeleteChannelDialog } from "@/components/DeleteChannelDialog";
import { useRestoreChannel } from "@/components/entity-menus";
import { ErrorState, LoadingList } from "@/components/Loading";
import { useOrg } from "@/components/org-context";

/**
 * "Canais arquivados": the archived channels the viewer may bring back (their creator or who manages channels), each
 * with Restaurar, which opens it again as it was; who manages channels also deletes one for good, its name typed. The
 * way back once the archive's Desfazer is gone.
 */
export function ArchivedChannelsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const list = useArchivedChannels(org.id, open);
  const restore = useRestoreChannel();
  const channels = list.data ?? [];
  const mayDelete = can(org, "manage_channels");
  const [deleting, setDeleting] = useState<ArchivedChannel | null>(null);
  const back = (c: ArchivedChannel) => restore.run(c, onClose);
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={t("channel.archivedTitle")}
      closeLabel={t("common.close")}
    >
      <DialogBody>
        {list.isPending ? (
          <LoadingList count={3} trailing />
        ) : list.isError && !list.data ? (
          <ErrorState error={list.error} onRetry={() => void list.refetch()} />
        ) : channels.length === 0 ? (
          <EmptyState size="panel" icon="archive" title={t("channel.archivedNone")} />
        ) : (
          <ul className="archived-channels" aria-label={t("channel.archivedTitle")}>
            {channels.map((c) => (
              <li key={c.id} className="archived-channels__row ac-mediarow ac-mediarow--row">
                <span className="ac-mediarow__face">
                  <Icon name={c.visibility === "private" ? "lock" : "channel"} size={16} />
                </span>
                {/* Its mark is the "#" (or the lock): the name follows it alone. */}
                <span className="ac-mediarow__head">
                  <b>{c.name}</b>
                </span>
                <span className="ac-mediarow__body small muted">
                  {t("channel.archivedOn", { date: formatShortDate(i18n.language, c.archivedAt) })}
                </span>
                <span className="ac-mediarow__end">
                  <Button
                    size="sm"
                    icon="undo"
                    aria-label={t("channel.restoreName", { channel: c.name })}
                    disabled={restore.pending}
                    onClick={() => back(c)}
                  >
                    {t("channel.restore")}
                  </Button>
                  {mayDelete && (
                    <Button
                      size="sm"
                      variant="ghost"
                      iconOnly
                      icon="trash"
                      aria-label={t("channel.deleteName", { channel: c.name })}
                      title={t("channel.delete")}
                      disabled={restore.pending}
                      onClick={() => setDeleting(c)}
                    />
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </DialogBody>
      <DeleteChannelDialog channel={deleting} onClose={() => setDeleting(null)} />
    </Dialog>
  );
}
