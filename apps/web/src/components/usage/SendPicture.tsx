import { cacheMessage, newClientId, useApi, useChannels, useDms, useUploadFile } from "@agenteschat/client";
import { writesDm } from "@agenteschat/client/lib/audience";
import { errorText, withServerTries } from "@agenteschat/client/lib/errors";
import { norm } from "@agenteschat/client/lib/tool-review";
import { Dialog, DialogSearchList, Icon, Locked, SettingRow, SettingRows } from "@agenteschat/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar, PersonAvatar } from "@/components/AgentAvatar";
import { ErrorState, LoadingList } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { useToast } from "@/lib/toast";

/** Past this many conversations the list gets a search field. */
const SEARCH_FROM = 7;

interface Place {
  channelId: string;
  name: string;
  lead: ReactNode;
  /** When something was last said there: the latest first. */
  at: string;
}

/** Where a picture goes: the person's channels and direct conversations, the latest first. A press sends it there. */
export function SendPicture({
  open,
  onClose,
  make,
}: {
  open: boolean;
  onClose: () => void;
  make: () => Promise<File>;
}) {
  const { t } = useTranslation();
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()} title={t("usageShare.toChat")}>
      {open && <Places onClose={onClose} make={make} />}
    </Dialog>
  );
}

function Places({ onClose, make }: { onClose: () => void; make: () => Promise<File> }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const dir = useDirectory(org.id);
  const channelsRead = useChannels(org.id);
  const dmsRead = useDms(org.id);
  const channels = channelsRead.data;
  const dms = dmsRead.data;
  const failed = [channelsRead, dmsRead].find((q) => q.isError && !q.data);
  const upload = useUploadFile(org.id);
  const [query, setQuery] = useState("");
  const send = useMutation({
    meta: { silent: true },
    mutationFn: async (channelId: string) => {
      const file = await upload.mutateAsync({ file: await make(), channelId });
      const clientId = newClientId();
      return withServerTries(() => api.chat.post(org.id, channelId, { body: "", clientId, attachments: [file.id] }));
    },
    onSuccess: (message) => {
      cacheMessage(qc, org.id, message);
      toast.show(t("usageShare.sent"));
      onClose();
    },
    onError: (error) => toast.show(errorText(t, error), "error"),
  });
  const places = useMemo(
    () =>
      [
        ...(channels ?? [])
          .filter((c) => c.isMember && c.can?.post !== false)
          .map(
            (c): Place => ({
              channelId: c.id,
              name: c.name,
              lead: <Icon name="channel" size={20} />,
              at: c.lastMessage?.createdAt ?? "",
            }),
          ),
        ...(dms ?? [])
          .filter((d) => d.with.type === "person" || writesDm(org, dir.agentById.get(d.with.id)))
          .map(
            (d): Place => ({
              channelId: d.channelId,
              name: d.with.name,
              lead:
                d.with.type === "agent" ? (
                  <AgentAvatar agentId={d.with.id} name={d.with.name} size="sm" />
                ) : (
                  <PersonAvatar id={d.with.id} name={d.with.name} size="sm" />
                ),
              at: d.lastMessage?.createdAt ?? "",
            }),
          ),
      ].sort((a, b) => b.at.localeCompare(a.at)),
    [channels, dms, org, dir],
  );
  const words = norm(query.trim());
  const shown = words ? places.filter((p) => norm(p.name).includes(words)) : places;
  return (
    <Locked when={send.isPending}>
      <DialogSearchList
        search={places.length >= SEARCH_FROM}
        query={query}
        onQueryChange={setQuery}
        searchLabel={t("usageShare.search")}
        searchPlaceholder={t("usageShare.search")}
        listLabel={t("usageShare.toChat")}
        isEmpty={words !== "" && !failed && shown.length === 0}
        emptyText={t("common.noMatch", { q: query.trim() })}
      >
        {channelsRead.isLoading || dmsRead.isLoading ? (
          <LoadingList count={4} />
        ) : (
          <>
            {shown.length > 0 && (
              <SettingRows dialog>
                {shown.map((p) => (
                  <SettingRow
                    key={p.channelId}
                    lead={<span className="uso-share__lead">{p.lead}</span>}
                    title={p.name}
                    onOpen={() => send.mutate(p.channelId)}
                  />
                ))}
              </SettingRows>
            )}
            {failed && <ErrorState error={failed.error} onRetry={() => void failed.refetch()} />}
          </>
        )}
      </DialogSearchList>
    </Locked>
  );
}
