import { type Message, newClientId, useChannels, useDms, useForwardMessage } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import {
  type ForwardPlace,
  forwardAuthor,
  forwardExcerpt,
  forwardPlaces,
  MAX_FORWARD_PLACES,
  matchPlaces,
  placeName,
} from "@agenteschat/client/lib/forward";
import { formatList } from "@agenteschat/i18n/format";
import {
  Button,
  Checkbox,
  Dialog,
  DialogBody,
  DialogFooter,
  DialogSearchList,
  Icon,
  Input,
  Locked,
} from "@agenteschat/ui";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ActorAvatar, AuthorFace } from "@/components/AgentAvatar";
import { ErrorState, LoadingList } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { useOpenConversation } from "@/hooks/useOpenConversation";
import { useToast } from "@/lib/toast";
import "./forward-dialog.css";

/** The conversations a sentence names one by one; past them it counts. */
const NAMED = 2;

/**
 * Passes a message on (ADR 0337): the person's conversations, the latest first, then the people and agents they never
 * wrote to, several at once, with words of their own if they want. The ones it couldn't reach stay checked.
 */
export function ForwardDialog({ message, onClose }: { message: Message; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const toast = useToast();
  const openConversation = useOpenConversation();
  const channels = useChannels(org.id);
  const dms = useDms(org.id);
  const send = useForwardMessage(org.id);
  const failed = [channels, dms].find((q) => q.isError && !q.data);
  const [query, setQuery] = useState("");
  const [comment, setComment] = useState("");
  const [picked, setPicked] = useState<readonly ForwardPlace[]>([]);
  // One attempt per opening: sending again to the ones that failed never writes a message twice.
  const [attempt] = useState(newClientId);
  const places = useMemo(
    () =>
      forwardPlaces({
        org,
        me: me.user.id,
        from: message.channelId,
        channels: channels.data ?? [],
        dms: dms.data ?? [],
        members: dir.members,
        agents: dir.agents,
      }),
    [org, me.user.id, message.channelId, channels.data, dms.data, dir.members, dir.agents],
  );
  const shown = matchPlaces(places, query);
  const full = picked.length >= MAX_FORWARD_PLACES;
  const toggle = (place: ForwardPlace, on: boolean) =>
    setPicked((list) => (on ? [...list, place] : list.filter((p) => p.key !== place.key)));
  const source = forwardAuthor(message);
  const name = source.name || dir.authorName(source.author, message.meta);

  const forward = () => {
    if (picked.length === 0 || send.isPending) return;
    send.mutate(
      { message, to: [...picked], body: comment.trim(), attempt },
      {
        onSuccess: ({ sent, failed }) => {
          const first = failed[0];
          if (first) {
            setPicked(failed.map((f) => f.place));
            toast.show(
              t("forward.failed", {
                names: formatList(
                  i18n.language,
                  failed.map((f) => placeName(f.place)),
                ),
                reason: errorText(t, first.error),
              }),
              "error",
            );
            return;
          }
          const only = sent.length === 1 ? sent[0]?.message : undefined;
          toast.show(
            sent.length <= NAMED
              ? t("forward.sentTo", {
                  names: formatList(
                    i18n.language,
                    sent.map((s) => placeName(s.place)),
                  ),
                })
              : t("forward.sentToMany", { count: sent.length }),
            "success",
            only && {
              label: t("contextMenu.open"),
              run: () => openConversation({ channelId: only.channelId, messageId: only.id }),
            },
          );
          onClose();
        },
      },
    );
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && !send.isPending && onClose()}
      title={t("forward.title")}
      unsaved={comment.trim() !== ""}
    >
      <Locked when={send.isPending}>
        <DialogSearchList
          query={query}
          onQueryChange={setQuery}
          searchLabel={t("forward.search")}
          searchPlaceholder={t("forward.search")}
          listLabel={t("forward.to")}
          isEmpty={query.trim() !== "" && !failed && shown.length === 0}
          emptyText={t("common.noMatch", { q: query.trim() })}
        >
          {channels.isLoading || dms.isLoading ? (
            <LoadingList count={5} />
          ) : failed ? (
            <ErrorState error={failed.error} onRetry={() => void failed.refetch()} />
          ) : (
            shown.map((p) => {
              const id = `forward-${p.key}`;
              const checked = picked.some((x) => x.key === p.key);
              return (
                <label
                  key={p.key}
                  htmlFor={id}
                  className="scope-row fwd-row"
                  data-off={(full && !checked) || undefined}
                >
                  <Checkbox
                    id={id}
                    checked={checked}
                    disabled={full && !checked}
                    onCheckedChange={(on) => toggle(p, on === true)}
                  />
                  <span className="fwd-row__lead">
                    {p.kind === "channel" ? (
                      <Icon name="channel" size={20} />
                    ) : (
                      <ActorAvatar actor={{ type: p.kind, id: p.id }} name={p.name} size="sm" />
                    )}
                  </span>
                  <span className="fwd-row__name">{p.name}</span>
                  {p.about && <span className="fwd-row__about">{p.about}</span>}
                </label>
              );
            })
          )}
        </DialogSearchList>
        <DialogBody className="fwd-compose">
          {full && (
            <p className="small muted" role="status">
              {t("forward.most", { count: MAX_FORWARD_PLACES })}
            </p>
          )}
          <span className="msg-quote msg-quote--asked">
            <AuthorFace author={source.author} name={name} size="xs" />
            <span className="msg-quote__who">{name}</span>
            <span className="msg-quote__excerpt">{forwardExcerpt(t, message)}</span>
          </span>
          <Input
            aria-label={t("forward.comment")}
            placeholder={t("forward.comment")}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
              e.preventDefault();
              forward();
            }}
          />
        </DialogBody>
      </Locked>
      <DialogFooter>
        <Button onClick={onClose}>{t("common.cancel")}</Button>
        <Button variant="primary" disabled={picked.length === 0} loading={send.isPending} onClick={forward}>
          {t("forward.action")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
