import type { ArtifactRef, Message, ReplyRef } from "../api/types";
import { artifactRefs } from "./artifacts";
import { httpsUrl } from "./guards";
import { plainLine } from "./markdown";
import { mediaKindOf, messageMediaOf } from "./media";
import { wordsGone } from "./message-changes";
import { listedText, voiceOf } from "./voice";

/** Same rule as the server (`replyExcerpt`): one line of plain words, ~200 characters. */
export function quoteExcerpt(body: string, max = 200): string {
  const line = plainLine(body);
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

/** `meta.replyTo` when it is well formed. */
export function replyOf(meta: Record<string, unknown> | undefined): ReplyRef | null {
  const r = meta?.replyTo;
  if (!r || typeof r !== "object") return null;
  const o = r as Record<string, unknown>;
  if (typeof o.messageId !== "string" || typeof o.excerpt !== "string") return null;
  const author = o.author as ReplyRef["author"] | undefined;
  // A quoted GIF or sticker (ADR 0091): its kind, however the server wrote it ("gif", { kind }, `mediaKind`).
  const media = mediaKindOf(o.media) ?? mediaKindOf(o.mediaKind);
  return {
    messageId: o.messageId,
    threadId: typeof o.threadId === "string" ? o.threadId : null,
    author:
      author && (author.type === "person" || author.type === "agent" || author.type === "app")
        ? { type: author.type, id: typeof author.id === "string" ? author.id : null }
        : { type: "person", id: null },
    authorName: typeof o.authorName === "string" ? o.authorName : "",
    excerpt: o.excerpt,
    ...(media ? { media } : {}),
    ...(o.deleted === true ? { deleted: true } : {}),
  };
}

/**
 * An outside post's author's profile, read off the post's own address and never built from the handle: the address up
 * to its first path segment, when that segment is the author's handle, with or without its "@"
 * (`https://social.example.com/ana/status/1` by `@ana`: `https://social.example.com/ana`). Null otherwise.
 */
export function postAuthorUrl(postUrl: string, author: string): string | null {
  const handle = author.replace(/^@/, "").toLowerCase();
  try {
    const url = new URL(postUrl);
    const first = url.pathname.split("/")[1] ?? "";
    return handle && first.replace(/^@/, "").toLowerCase() === handle ? `${url.origin}/${first}` : null;
  } catch {
    return null;
  }
}

/**
 * `meta.outsideContext` (ADR 0322): the posts a message from an outside surface replied to or quoted, someone else's
 * words, as quote lines with no message of ours behind them (`messageId` empty). Each opens its post on the surface
 * (`url`) and its author's profile (`authorUrl`), when the service gave the post's address.
 */
export function outsideQuotesOf(meta: Record<string, unknown> | undefined): ReplyRef[] {
  const items = Array.isArray(meta?.outsideContext) ? (meta.outsideContext as Record<string, unknown>[]) : [];
  return items.flatMap((item) => {
    if (typeof item?.text !== "string" || typeof item.author !== "string") return [];
    const url = httpsUrl(item.url);
    const authorUrl = url ? postAuthorUrl(url, item.author) : null;
    return [
      {
        messageId: "",
        threadId: null,
        author: { type: "app" as const, id: null },
        authorName: item.author.replace(/^@/, ""),
        excerpt: quoteExcerpt(item.text),
        ...(url ? { url } : {}),
        ...(authorUrl ? { authorUrl } : {}),
      },
    ];
  });
}

/** What a reply says of a message with nothing left (`wordsGone`), as the server writes it. */
export const goneReply = ({ media: _, ...ref }: ReplyRef): ReplyRef => ({
  ...ref,
  authorName: "",
  excerpt: "",
  deleted: true,
});

/** The optimistic `meta` of a message being sent (the server writes the real one). */
export function localMeta(quote: Message | null, authorName: string, files: ArtifactRef[]): Record<string, unknown> {
  const meta: Record<string, unknown> = {};
  if (quote) {
    // Quoting a GIF or a sticker: the quote names it until the server's copy comes (ADR 0091).
    // A voice message with typed text is quoted by that text, as the server does.
    const voice = voiceOf(quote.meta);
    const bare = voice !== null && !voice.text;
    const media = voice ? (bare ? ("voice" as const) : undefined) : messageMediaOf(quote.meta)?.kind;
    const ref: ReplyRef = {
      messageId: quote.id,
      threadId: quote.threadId,
      author: quote.author,
      authorName,
      // A quote of a voice message names it: its words never travel.
      excerpt: bare
        ? ""
        : quoteExcerpt(listedText(quote.body, quote.meta) || (artifactRefs(quote.meta)[0]?.title ?? "")),
      ...(media ? { media } : {}),
    };
    meta.replyTo = wordsGone(quote) ? goneReply(ref) : ref;
  }
  if (files.length > 0) meta.artifacts = files;
  return meta;
}
