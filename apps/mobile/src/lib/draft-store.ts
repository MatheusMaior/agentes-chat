import { type DraftBook, readDraftBook, withDraft } from "@agenteschat/client/lib/composer-drafts";

/**
 * The words left in the conversations' fields, kept on the phone as the web keeps them in the browser
 * (`composer-drafts`: 30 days, the 100 latest), apart from the native modules they are kept with, so the rules can be
 * tested. One book per place (a server, or one of its accounts: ADR 0183) and it says whose it is: two accounts of one
 * server read the same channels, and one's words never wait in the other's field, also when a session ended by itself
 * and someone else signed in where it was.
 */

/** How long typing settles before the words are written down. */
export const DRAFT_SAVE_MS = 400;

export interface DraftStoreOptions {
  /** The place the app is on, read at each call: it changes while the app runs. */
  place: () => string;
  read: (place: string) => string | null;
  /** Keeps a place's book, or drops it (null). */
  write: (place: string, value: string | null) => void;
  now?: () => number;
}

/** Whose words a saved book holds: kept beside its conversations, under a name none of them has (`draftKeyOf`). */
const ownerIn = (saved: string | null): string | null => {
  try {
    const { by } = JSON.parse(saved ?? "{}") as { by?: unknown };
    return typeof by === "string" ? by : null;
  } catch {
    return null;
  }
};

export function createDraftStore({ place, read, write, now = Date.now }: DraftStoreOptions) {
  // Each place's book once read: a field opens with its words in the same render, and a key typed changes this copy.
  const books = new Map<string, DraftBook>();
  const owners = new Map<string, string | null>();
  const unsaved = new Set<string>();
  const lists = new Set<() => void>();
  let timer: ReturnType<typeof setTimeout> | null = null;

  const bookOf = (at: string): DraftBook => {
    const kept = books.get(at);
    if (kept) return kept;
    const saved = read(at);
    const book = readDraftBook(saved, now());
    books.set(at, book);
    owners.set(at, ownerIn(saved));
    return book;
  };

  /** Writes down what changed since the last time, at once: the app is leaving the screen, or a field was emptied. */
  const flush = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    for (const at of unsaved) {
      const book = bookOf(at);
      write(at, Object.keys(book).length > 0 ? JSON.stringify({ by: owners.get(at), ...book }) : null);
    }
    unsaved.clear();
  };

  const forget = (at: string) => {
    books.set(at, {});
    unsaved.delete(at);
    write(at, null);
  };

  return {
    /** Who is signed in at a place: its words stay for the person who left them, and are gone for anyone else. */
    belongTo(at: string, person: string): void {
      const words = Object.keys(bookOf(at)).length > 0;
      if (words && owners.get(at) !== person) forget(at);
      owners.set(at, person);
    },
    /** The words left in a conversation's field (`draftKeyOf`), read synchronously; "" when there are none. */
    get: (key: string): string => bookOf(place())[key]?.text ?? "",
    /** The field's words as they are now: written down once typing settles. */
    set(key: string, text: string): void {
      const at = place();
      const book = bookOf(at);
      const kept = text.trim() ? text : "";
      if ((book[key]?.text ?? "") === kept) return;
      books.set(at, withDraft(book, key, kept, now()));
      unsaved.add(at);
      // Sent or erased: written now, or an app closed right after a send opened with the sent words back in the field.
      if (!kept) flush();
      else if (!timer) timer = setTimeout(flush, DRAFT_SAVE_MS);
    },
    flush,
    /**
     * A field closed: its words are written down, and the lists that show them read them again. Only now, not on each
     * key typed: the list is behind the conversation then.
     */
    left(): void {
      flush();
      for (const read of lists) read();
    },
    /** For the lists that show a conversation's words left (`useSyncExternalStore`). */
    subscribe(read: () => void): () => void {
      lists.add(read);
      return () => {
        lists.delete(read);
      };
    },
    /** Signing out of a place: none of its words stay on the phone. */
    forget,
  };
}
