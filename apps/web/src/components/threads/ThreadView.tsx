import type { ThreadInfo } from "@agenteschat/client";
import { useChannels, useDms, useThreadMutation, useThreadRange } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { formatTime, joinNames } from "@agenteschat/client/lib/format";
import { textOrMedia } from "@agenteschat/client/lib/media";
import { quoteExcerpt } from "@agenteschat/client/lib/reply";
import { opensInConversation, threadTitle, timeSpan } from "@agenteschat/client/lib/threads";
import { appAuthor } from "@agenteschat/client/lib/via";
import {
  AppMark,
  AvatarStack,
  Button,
  Chip,
  CloseButton,
  cx,
  Icon,
  InlineName,
  MenuItem,
  MenuSeparator,
  MoreMenu,
} from "@agenteschat/ui";
import { Link, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { ActorAvatar } from "@/components/AgentAvatar";
import { actorKey, useActors } from "@/components/actors";
import { NavToggle } from "@/components/NavDrawer";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { publicOrigin } from "@/lib/public-origin";
import { useToast } from "@/lib/toast";
import { useFollowToggle, useThreadControls, useThreadFlows, useThreadWork } from "./ThreadBits";
import "./threads.css";
import { ErrorState } from "@/components/Loading";

/**
 * The thread view's own parts: the header
 * with the title edited in place and the ⋯ menu, the context block on top,
 * and the read-only note of an archived thread. The conversation itself is
 * the channel's (ChannelPage in thread mode).
 */

/**
 * Where a thread lives, in people's words: "#produto", or "DM com Theo"
 * (the DM's other side; never "thread numa mensagem direta").
 */
export function useThreadWhere(thread: ThreadInfo) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const dms = useDms(org.id);
  const dir = useDirectory(org.id);
  if (thread.channelKind !== "dm") return `#${thread.channelName}`;
  const dm = dms.data?.find((d) => d.channelId === thread.channelId);
  const others = thread.participants.flatMap((p) =>
    p.id && !(p.type === "person" && p.id === me.user.id)
      ? [dir.authorName({ type: p.type, id: p.id } as Parameters<typeof dir.authorName>[0])]
      : [],
  );
  const name = dm?.with.name ?? joinNames(others.slice(0, 3), t);
  return name ? t("threads.view.dmWith", { name }) : t("threads.dm");
}

/** The title: a click (or Enter) edits it; Enter or leaving saves, Esc cancels. */
function ThreadTitle({ thread }: { thread: ThreadInfo }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const dir = useDirectory(org.id);
  const mutation = useThreadMutation(org.id);
  const [editing, setEditing] = useState(false);
  // The new title while the server saves it (no flash of the old one).
  const [saving, setSaving] = useState<string | null>(null);
  // Edited as written; shown with its mentions by name, as the message below shows them.
  const title = threadTitle(thread, undefined, t("channel.deleted"));
  const shown = threadTitle(thread, dir.mentionName, t("channel.deleted"));
  const canEdit = thread.canManage && thread.state !== "archived";
  const commit = (typed: string) => {
    const next = typed.replace(/\s+/g, " ");
    if (next === title) return;
    setSaving(next);
    mutation.mutate(
      { type: "update", thread, patch: { title: next } },
      {
        onError: (error) => toast.show(errorText(t, error), "error"),
        onSettled: () => setSaving(null),
      },
    );
  };
  if (editing) {
    return (
      <InlineName
        className="thread-title__input"
        value={title}
        maxLength={200}
        aria-label={t("threads.view.titleLabel")}
        onSave={commit}
        onDone={() => setEditing(false)}
      />
    );
  }
  if (!canEdit)
    return (
      <span className="thread-title__text" title={shown}>
        {shown}
      </span>
    );
  return (
    <button
      type="button"
      className="thread-title__button"
      title={t("threads.view.rename")}
      onClick={() => setEditing(true)}
    >
      {saving ?? shown}
    </button>
  );
}

export interface ThreadSession {
  identity: ReactNode;
  details: ReactNode;
}

/**
 * The thread's header, in two rows. On top, one line: back to the channel, who is in it (their faces, not a generic
 * icon), where it lives, its state when it isn't open, and ⋯. Under it the title at the header's width, one line: its
 * whole words are the thread's first message, right below. The replies and the last activity are
 * the conversation's own, right below. In the panel over a channel (`onClose`): no way back (the channel is right
 * there), close, and "Open full screen" for a mission's thread only (any other opens in this panel wherever its link is
 * followed); "See in #channel" there (`onSeeInChannel`) closes the panel and jumps to the thread's message in the
 * channel below, or returns false for a thread of another channel, which navigates as on the full page.
 */
export function ThreadHeader({
  session,
  thread,
  onClose,
  onBack,
  onSeeInChannel,
}: {
  session?: ThreadSession | undefined;
  thread: ThreadInfo;
  onClose?: () => void;
  onBack?: (() => void) | undefined;
  onSeeInChannel?: (messageId: string, channelId: string) => boolean;
}) {
  const { t } = useTranslation();
  const actors = useActors();
  const { org } = useOrg();
  const toast = useToast();
  const controls = useThreadControls();
  const flows = useThreadFlows();
  const setFollowing = useFollowToggle();
  const navigate = useNavigate();
  const channelParams = { orgId: org.id, channelId: thread.channelId };
  const where = useThreadWhere(thread);
  const work = useThreadWork(thread);
  const archived = thread.state === "archived";
  const people = thread.participants.flatMap((p) => (p.id && p.type !== "app" ? [{ type: p.type, id: p.id }] : []));
  const more = t("threads.view.more");
  const title = (
    <h1 className="channel__title thread-title">
      <ThreadTitle thread={thread} />
    </h1>
  );
  return (
    <header className={cx("channel__header thread-head thread-head--rows", onClose && "thread-head--panel")}>
      <div className="thread-head__bar">
        {!onClose && (
          <>
            <NavToggle />
            <Button
              size="sm"
              variant="ghost"
              iconOnly
              icon="chevronLeft"
              aria-label={t("threads.view.backTo", { where })}
              title={t("threads.view.backTo", { where })}
              onClick={() => void navigate({ to: "/org/$orgId/c/$channelId", params: channelParams })}
            />
          </>
        )}
        {onBack && (
          <Button
            size="sm"
            variant="ghost"
            iconOnly
            icon="chevronLeft"
            aria-label={t("threads.view.backToResults")}
            title={t("threads.view.backToResults")}
            onClick={onBack}
          />
        )}
        {session ? (
          session.identity
        ) : (
          <span className="thread-head__who" aria-hidden="true">
            {people.length > 0 ? (
              <AvatarStack>
                {people.slice(0, 3).map((p) => (
                  <ActorAvatar
                    key={actorKey(p)}
                    actor={p}
                    name={actors.name(p)}
                    size="sm"
                    running={p.id === work?.agentId}
                  />
                ))}
              </AvatarStack>
            ) : (
              <Icon name="thread" size={18} />
            )}
          </span>
        )}
        {(!session || thread.state !== "open") && (
          <span className="channel__topic thread-head__place">
            {!session && <span className="thread-head__where">{where}</span>}
            {!session && thread.state !== "open" && <span aria-hidden="true">·</span>}
            {thread.state !== "open" && (
              <span className={`thread-head__state thread-head__state--${thread.state}`}>
                {t(`threads.status.${thread.state}`)}
              </span>
            )}
          </span>
        )}
        {/* Following: its replies notify me and count red for me. On, the bell stays pushed in. A coding session's
            bar has no room for it on a phone: there it is in the menu. */}
        {!session && (
          <Button
            size="sm"
            variant="ghost"
            iconOnly
            icon="bell"
            aria-label={t("threads.actions.follow")}
            aria-pressed={Boolean(thread.following)}
            title={t(thread.following ? "threads.actions.unfollow" : "threads.actions.follow")}
            onClick={() => setFollowing(thread.id, !thread.following)}
          />
        )}
        <MoreMenu label={more}>
          {session && (
            <MenuItem icon="bell" onSelect={() => setFollowing(thread.id, !thread.following)}>
              {t(thread.following ? "threads.actions.unfollow" : "threads.actions.follow")}
            </MenuItem>
          )}
          <MenuItem
            icon={thread.channelKind === "dm" ? "message" : "channel"}
            onSelect={() => {
              if (onSeeInChannel?.(thread.id, thread.channelId)) return;
              void navigate({ to: "/org/$orgId/c/$channelId", params: channelParams, search: { m: thread.id } });
            }}
          >
            {thread.channelKind === "dm"
              ? t("threads.view.backTo", { where })
              : t("threads.view.seeInChannel", { channel: thread.channelName })}
          </MenuItem>
          <MenuItem
            icon="link"
            onSelect={async () => {
              await navigator.clipboard?.writeText(`${publicOrigin()}/org/${org.id}/threads/${thread.id}`);
              toast.show(t("channel.linkCopied"));
            }}
          >
            {t("channel.copyLink")}
          </MenuItem>
          {thread.canManage && thread.context && !archived && (
            <MenuItem icon="edit" onSelect={() => flows.adjust(thread)}>
              {t("threads.context.adjust")}
            </MenuItem>
          )}
          {thread.canManage && (
            <>
              <MenuSeparator />
              {archived ? (
                <MenuItem icon="unarchive" onSelect={() => controls.request([thread], "unarchive")}>
                  {t("threads.actions.unarchive")}
                </MenuItem>
              ) : (
                <>
                  {thread.state === "closed" ? (
                    <MenuItem icon="refresh" onSelect={() => controls.request([thread], "reopen")}>
                      {t("threads.actions.reopen")}
                    </MenuItem>
                  ) : (
                    <MenuItem icon="check" onSelect={() => controls.request([thread], "close")}>
                      {t("threads.actions.close")}
                    </MenuItem>
                  )}
                  <MenuItem icon="archiveBox" onSelect={() => controls.request([thread], "archive")}>
                    {t("threads.actions.archive")}
                  </MenuItem>
                </>
              )}
            </>
          )}
        </MoreMenu>
        {session?.details}
        {onClose && (
          <>
            {/* A mission's thread has a page of its own (its plan on top); any other opens right here. */}
            {!opensInConversation(thread) && (
              <Button
                size="sm"
                variant="ghost"
                iconOnly
                icon="external"
                aria-label={t("threads.side.expand")}
                title={t("threads.side.expand")}
                onClick={() =>
                  void navigate({ to: "/org/$orgId/threads/$threadId", params: { orgId: org.id, threadId: thread.id } })
                }
              />
            )}
            <CloseButton label={t("threads.side.close")} onClick={onClose} />
          </>
        )}
      </div>
      {title}
      {controls.dialog}
    </header>
  );
}

/**
 * On top of a thread made from a range: "Contexto: 10 mensagens de #produto,
 * 10:02–10:31", collapsible, the range listed compactly, and the actions
 * (Ajustar trecho, Tirar do canal / Devolver ao canal) for who manages it.
 */
export function ContextBlock({ thread }: { thread: ThreadInfo }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const controls = useThreadControls();
  const flows = useThreadFlows();
  const range = useThreadRange(org.id, thread);
  const channels = useChannels(org.id);
  const [open, setOpen] = useState(false);
  const ctx = thread.context;
  if (!ctx) return null;
  const list = range.data ?? [];
  const first = list[0];
  const last = list.at(-1);
  const channel =
    ctx.channelId === thread.channelId
      ? thread.channelName
      : (channels.data?.find((c) => c.id === ctx.channelId)?.name ?? t("threads.context.otherChannel"));
  const span = first && last ? timeSpan(i18n.language, first.createdAt, last.createdAt) : null;
  const canChange = thread.canManage && thread.state !== "archived";
  const sameChannel = ctx.channelId === thread.channelId;
  return (
    <section className="thread-context" aria-label={t("threads.context.label")}>
      <button
        type="button"
        className="thread-context__head ac-mediarow"
        aria-expanded={open}
        aria-controls={`thread-context-${thread.id}`}
        onClick={() => setOpen((o) => !o)}
      >
        <span className="ac-mediarow__face">
          <span className="thread-context__icon" aria-hidden="true">
            <Icon name="layers" size={16} />
          </span>
        </span>
        <span className="ac-mediarow__head">
          <b className="thread-context__title">
            {span
              ? t("threads.context.title", { count: ctx.count, channel, span })
              : t("threads.context.titleNoSpan", { count: ctx.count, channel })}
          </b>
        </span>
        <span className="ac-mediarow__end">
          <Icon name="chevronRight" size={16} className={cx("thread-context__chev", open && "is-open")} />
        </span>
        <small className="ac-mediarow__body thread-context__sub">
          <Chip icon={ctx.moved ? "thread" : "link"}>
            {ctx.moved ? t("threads.context.moved") : t("threads.context.reference")}
          </Chip>
          <span>{t("threads.context.agentsRead")}</span>
        </small>
      </button>
      {canChange && (
        <div className="thread-context__actions">
          <button type="button" className="thread-context__link" onClick={() => flows.adjust(thread)}>
            <Icon name="edit" size={14} />
            {t("threads.context.adjust")}
          </button>
          {sameChannel &&
            (ctx.moved ? (
              <button
                type="button"
                className="thread-context__link"
                onClick={() => controls.request([thread], "return")}
              >
                <Icon name="undo" size={14} />
                {t("threads.context.return")}
              </button>
            ) : (
              <button type="button" className="thread-context__link" onClick={() => controls.request([thread], "move")}>
                <Icon name="move" size={14} />
                {t("threads.context.move")}
              </button>
            ))}
        </div>
      )}
      {open && (
        <div className="thread-context__body" id={`thread-context-${thread.id}`}>
          {range.isLoading && <p className="thread-context__note">{t("common.loading")}</p>}
          {range.isError && !range.data && <ErrorState error={range.error} onRetry={() => void range.refetch()} />}
          {list.map((m) => {
            const name = dir.authorName(m.author, m.meta);
            return (
              <Link
                key={m.id}
                className="thread-context__row"
                to="/org/$orgId/c/$channelId"
                params={{ orgId: org.id, channelId: m.channelId }}
                search={{ m: m.id }}
              >
                <span className="thread-context__who">
                  {m.author.type === "app" ? (
                    <AppMark color={appAuthor(m.meta)?.color ?? "graphite"} name={name} size={18} />
                  ) : m.author.id ? (
                    <ActorAvatar actor={{ type: m.author.type, id: m.author.id }} name={name} size="xs" />
                  ) : null}
                </span>
                <span>
                  <span className="thread-context__row-head">
                    <b>{name}</b>
                    <span>{formatTime(i18n.language, m.createdAt)}</span>
                  </span>
                  <span className="thread-context__excerpt">{quoteExcerpt(textOrMedia(t, m.body, m.meta))}</span>
                </span>
              </Link>
            );
          })}
          <p className="thread-context__note ac-iconline">
            <Icon name={ctx.moved ? "thread" : "link"} size={14} />
            <span>
              {ctx.moved
                ? t("threads.context.movedNote", { channel })
                : t("threads.context.referenceNote", { channel })}
            </span>
          </p>
        </div>
      )}
      {controls.dialog}
    </section>
  );
}

/** "Walter criou a thread a partir de 10 mensagens de #produto · 10:34". */
export function ThreadOrigin({ thread }: { thread: ThreadInfo }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  if (!thread.context) return null;
  const name = thread.createdBy
    ? (dir.memberById.get(thread.createdBy)?.name ?? t("threads.someone"))
    : t("threads.someone");
  return (
    <p className="thread-origin ac-iconline">
      <Icon name="thread" size={14} />
      <span>
        {t("threads.view.origin", {
          name,
          count: thread.context.count,
          channel: thread.channelName,
          time: formatTime(i18n.language, thread.createdAt),
        })}
      </span>
    </p>
  );
}

/** An archived thread is read only: a note (and Desarquivar for who may) in place of the composer. */
export function ArchivedNote({ thread }: { thread: ThreadInfo }) {
  const { t } = useTranslation();
  const controls = useThreadControls();
  return (
    <div className="thread-archived" role="note">
      <span className="ac-iconline">
        <Icon name="lock" size={16} />
        <span>
          <b>{t("threads.view.archivedTitle")}</b> {t("threads.view.archivedText")}
        </span>
      </span>
      {thread.canManage && (
        <Button size="sm" icon="unarchive" onClick={() => controls.request([thread], "unarchive")}>
          {t("threads.actions.unarchive")}
        </Button>
      )}
      {controls.dialog}
    </div>
  );
}
