import { useSyncExternalStore } from "react";

/**
 * The files waiting in each composer beside its unsent text, in memory while the app is open: switching conversations
 * keeps them, and what is still going up lands in the conversation it was picked in, whichever is on screen. A key is
 * whose draft it is and its conversation (`draftKeyOf`).
 */
export function createDraftFiles<F>() {
  const none: readonly F[] = [];
  const lists = new Map<string, readonly F[]>();
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  };
  const get = (key: string) => lists.get(key) ?? none;
  const changed = () => {
    for (const listener of listeners) listener();
  };
  return {
    get,
    set(key: string, next: (now: readonly F[]) => readonly F[]) {
      const files = next(get(key));
      if (files.length > 0) lists.set(key, files);
      else if (!lists.delete(key)) return;
      changed();
    },
    /** Whether any composer holds a file `which` picks. */
    any: (which: (file: F) => boolean) => [...lists.values()].some((files) => files.some(which)),
    /** Empties every composer; answers what was in them. */
    clear(): F[] {
      const files = [...lists.values()].flat();
      lists.clear();
      if (files.length > 0) changed();
      return files;
    },
    /** One composer's files, live. */
    use: (key: string) => useSyncExternalStore(subscribe, () => get(key)),
  };
}
