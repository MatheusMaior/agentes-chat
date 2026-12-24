import { createContext, type ReactNode, useContext } from "react";

/**
 * The few words the kit's own frames say (a close button's name, a ⋯'s, an ⓘ's, the line a dirty dialog shows before
 * it closes, a resize handle's hint), in the person's language. The app sets them once at its root; a test or a screen
 * without them reads English.
 */
export interface KitWordsValue {
  close: string;
  more: string;
  discardChanges: string;
  discard: string;
  keepEditing: string;
  /** An ⓘ's name beside a label: "About Time zone" (English when an app gives none). */
  about?: (label: string) => string;
  /** A resize handle's tooltip (`ResizeHandle`), how to drag it and put it back (English when an app gives none). */
  resizeHint?: string;
  /** A search in a list with no result, `query` as typed (English when an app gives none). */
  noMatch?: (query: string) => string;
}

/** The resize handle's hint where an app's words leave it out. */
export const ENGLISH_RESIZE_HINT = "Drag to resize · double-click to reset";

/** The no-result line where an app's words leave it out. */
export const ENGLISH_NO_MATCH = (query: string) => `Nothing found for “${query}”.`;

const ENGLISH: KitWordsValue = {
  close: "Close",
  more: "More options",
  discardChanges: "Discard changes?",
  discard: "Discard",
  keepEditing: "Keep editing",
  about: (label) => `About ${label}`,
  resizeHint: ENGLISH_RESIZE_HINT,
  noMatch: ENGLISH_NO_MATCH,
};

const KitWordsContext = createContext<KitWordsValue>(ENGLISH);

export function KitWords({ value, children }: { value: KitWordsValue; children: ReactNode }) {
  return <KitWordsContext.Provider value={value}>{children}</KitWordsContext.Provider>;
}

export const useKitWords = () => useContext(KitWordsContext);

/** A menu's list with nothing in it: what was typed and not found, else `empty`. */
export function NoMatch({ query, empty }: { query: string; empty?: string | undefined }) {
  const { noMatch = ENGLISH_NO_MATCH } = useKitWords();
  const q = query.trim();
  const text = q ? noMatch(q) : empty;
  return text ? <p className="ac-tz__empty">{text}</p> : null;
}
