/**
 * What a person typed in a conversation's composer and didn't send, kept on this device so switching
 * conversations or reloading doesn't lose it: the text, and the files already uploaded for it. One book per person
 * (JSON, by conversation key); the app stores it where it likes (`localStorage` on the web). An entry with a blank
 * text and no files goes, old entries go after `DRAFT_TTL_MS`, and the book keeps the `MAX_DRAFTS` most recent ones.
 */
export interface ComposerDraft {
  text: string;
  /** Files attached and already in the Drive, for the next message (absent: none). */
  files?: DraftFile[];
  /** When it was last changed (ms). */
  at: number;
}

/** A file waiting in a composer: its id in the Drive, and what its card shows until the server answers for it. */
export interface DraftFile {
  id: string;
  name: string;
  size: number;
}

export type DraftBook = Record<string, ComposerDraft>;

export const DRAFT_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const MAX_DRAFTS = 100;

/** The conversation a composer writes to: a thread's own, else its channel's (a DM is a channel). */
export const draftKeyOf = (channelId: string, threadId?: string | null) =>
  threadId ? `thread:${threadId}` : `channel:${channelId}`;

/** The book saved as `raw` (nothing, broken or anything else: empty), without expired entries. */
export function readDraftBook(raw: string | null, now: number): DraftBook {
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const book: DraftBook = {};
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (!value || typeof value !== "object") continue;
    const { text, at, files: saved } = value as { text?: unknown; at?: unknown; files?: unknown };
    if (typeof text !== "string" || typeof at !== "number") continue;
    const files = Array.isArray(saved) ? saved.filter(isDraftFile) : [];
    if (!text.trim() && files.length === 0) continue;
    if (now - at > DRAFT_TTL_MS) continue;
    book[key] = files.length > 0 ? { text, files, at } : { text, at };
  }
  return book;
}

function isDraftFile(value: unknown): value is DraftFile {
  if (!value || typeof value !== "object") return false;
  const f = value as Record<string, unknown>;
  return typeof f.id === "string" && typeof f.name === "string" && typeof f.size === "number";
}

/** The book with `key`'s text set, its files kept; trimmed to the most recent `MAX_DRAFTS`. */
export function withDraft(book: DraftBook, key: string, text: string, now: number): DraftBook {
  return withEntry(book, key, text, book[key]?.files ?? [], now);
}

/**
 * The book once `key`'s composer went from the files `before` to `after`, its text kept. Another tab may have the same
 * conversation open: only what this composer added or took out changes. Only a file added makes the draft younger.
 */
export function withDraftFiles(
  book: DraftBook,
  key: string,
  before: readonly DraftFile[],
  after: readonly DraftFile[],
  now: number,
): DraftBook {
  const saved = book[key]?.files ?? [];
  const added = filesNotIn(after, before);
  const files = [
    ...filesNotIn(filesNotIn(saved, before), after),
    ...after.filter((f) => added.includes(f) || saved.some((s) => s.id === f.id)),
  ];
  const at = added.length > 0 ? now : (book[key]?.at ?? now);
  return withEntry(book, key, book[key]?.text ?? "", files, at);
}

/** The files of `list` that `other` doesn't have. */
export const filesNotIn = <F extends { id: string }>(list: readonly F[], other: readonly { id: string }[]): F[] =>
  list.filter((f) => !other.some((o) => o.id === f.id));

/** An entry with a blank text and no files is removed. */
function withEntry(book: DraftBook, key: string, text: string, files: readonly DraftFile[], at: number): DraftBook {
  const next: DraftBook = { ...book };
  if (files.length > 0) next[key] = { text, files: [...files], at };
  else if (text.trim()) next[key] = { text, at };
  else delete next[key];
  const keys = Object.keys(next);
  if (keys.length <= MAX_DRAFTS) return next;
  const kept = keys.sort((a, b) => (next[b]?.at ?? 0) - (next[a]?.at ?? 0)).slice(0, MAX_DRAFTS);
  return Object.fromEntries(kept.map((k) => [k, next[k] as ComposerDraft]));
}
