import type { ReplyRef } from "@agenteschat/client";
import { clockAt } from "@agenteschat/client/lib/format";
import { quoteText } from "@agenteschat/client/lib/media";
import type { QuotedPassage } from "@agenteschat/client/lib/quotes";
import { postedIso } from "@agenteschat/client/lib/timeline";
import { cx, Icon, type IconName } from "@agenteschat/ui";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { AuthorFace } from "@/components/AgentAvatar";
import { useChannelActions } from "@/components/channel-actions";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import "./original-card.css";

/** Who wrote the original: the directory's name now, else the one saved with the copy (they left). */
function useAuthorName(author: ReplyRef["author"], saved: string) {
  const dir = useDirectory(useOrg().org.id);
  const known =
    author.type === "agent" ? dir.agentById.get(author.id ?? "")?.name : dir.memberById.get(author.id ?? "")?.name;
  return known || saved || dir.authorName(author);
}

/** The original's author: their face and name. */
export function OriginalAuthor({ author, saved }: { author: ReplyRef["author"]; saved: string }) {
  const name = useAuthorName(author, saved);
  return (
    <span className="fwd-from__who ac-iconline">
      <AuthorFace author={author} name={name} size="xs" />
      <span className="fwd-from__name">{name}</span>
    </span>
  );
}

/** When the original was written. */
export function OriginalTime({ at }: { at: string }) {
  const { i18n } = useTranslation();
  return at ? <time dateTime={at}>{clockAt(i18n.language, at)}</time> : null;
}

/**
 * Another message shown inside this one: whole when it was passed on (`ForwardedBlock`), in a few lines when it is
 * answered or quoted. `onOpen` makes the card one link. `gone`: deleted where it was written (ADR 0336), by the mark of
 * how it came here.
 */
export function OriginalCard({
  size,
  own,
  gone,
  onOpen,
  label,
  children,
}: {
  size?: "reply" | "quote";
  own: boolean;
  gone?: IconName;
  onOpen?: () => void;
  label?: string;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const look = cx("fwd", size && `fwd--${size}`, own && "fwd--own");
  if (onOpen)
    return (
      <button type="button" className={look} aria-label={label} onClick={onOpen}>
        {children}
      </button>
    );
  const Box = size ? "span" : "div";
  return (
    <Box className={look}>
      {gone ? (
        <span className="msg-quote msg-quote--gone">
          <Icon name={gone} size={14} />
          {t("channel.quoteGone")}
        </span>
      ) : (
        children
      )}
    </Box>
  );
}

/** The original's words, cut at the card's lines. */
const Words = ({ children }: { children: string }) => (
  <span className="fwd__words" dir="auto">
    {children}
  </span>
);

/** Opens a message a reply or a quote names: in the thread it is in, or here. */
function useOpenOriginal({ messageId, threadId }: { messageId: string; threadId: string | null }) {
  const actions = useChannelActions();
  return () => {
    // In the channel's timeline a thread's reply isn't a row: it is in its thread. A thread view has no panel.
    if (threadId && actions?.openThread) actions.openThread(threadId, messageId);
    else actions?.jumpTo?.(messageId);
  };
}

/** What a message answers. */
export function ReplyCard({ reply, own }: { reply: ReplyRef; own: boolean }) {
  const { t } = useTranslation();
  const open = useOpenOriginal(reply);
  const name = useAuthorName(reply.author, reply.authorName);
  if (reply.deleted) return <OriginalCard size="reply" own={own} gone="reply" />;
  if (!reply.messageId) return <OutsidePost post={reply} own={own} />;
  const excerpt = quoteText(t, reply);
  return (
    <OriginalCard size="reply" own={own} onOpen={open} label={t("channel.quoteOf", { name, excerpt })}>
      <span className="fwd-from">
        <OriginalAuthor author={reply.author} saved={reply.authorName} />
        <OriginalTime at={postedIso(reply.messageId)} />
      </span>
      <Words>{excerpt}</Words>
    </OriginalCard>
  );
}

/**
 * Someone else's post from an outside surface (`outsideQuotesOf`): no message of ours, but the post and its author's
 * profile on the surface when the service gave the post's address.
 */
function OutsidePost({ post, own }: { post: ReplyRef; own: boolean }) {
  const { t } = useTranslation();
  const away = { target: "_blank", rel: "noopener noreferrer" } as const;
  const author = <OriginalAuthor author={post.author} saved={`@${post.authorName}`} />;
  const words = <Words>{quoteText(t, post)}</Words>;
  return (
    <OriginalCard size="reply" own={own}>
      <span className="fwd-from">
        {post.authorUrl ? (
          <a className="fwd__away" href={post.authorUrl} {...away}>
            {author}
          </a>
        ) : (
          author
        )}
      </span>
      {post.url ? (
        <a className="fwd__away" href={post.url} {...away}>
          {words}
        </a>
      ) : (
        words
      )}
    </OriginalCard>
  );
}

/** A passage quoted from another message, where its lines are in the words of whoever quoted it. */
export function PassageCard({ passage, own }: { passage: QuotedPassage; own: boolean }) {
  const { t } = useTranslation();
  const open = useOpenOriginal(passage);
  if (passage.deleted) return <OriginalCard size="quote" own={own} gone="quote" />;
  return (
    <OriginalCard size="quote" own={own} onOpen={open}>
      <span className="fwd-from">
        <OriginalAuthor author={passage.author} saved={passage.authorName} />
        <OriginalTime at={postedIso(passage.messageId)} />
        {passage.edited && <span>{t("channel.edited")}</span>}
      </span>
      <Words>{passage.text}</Words>
    </OriginalCard>
  );
}

/** The message the composer answers, on the one line of the bar over the field. */
export function AnsweredLine({ reply }: { reply: ReplyRef }) {
  const { t } = useTranslation();
  const name = useAuthorName(reply.author, reply.authorName);
  if (reply.deleted)
    return (
      <>
        <Icon name="reply" size={16} />
        <Words>{t("channel.quoteGone")}</Words>
      </>
    );
  return (
    <>
      <Icon name="reply" size={16} label={t("channel.replyingTo", { name })} />
      <OriginalAuthor author={reply.author} saved={reply.authorName} />
      <Words>{quoteText(t, reply)}</Words>
    </>
  );
}
