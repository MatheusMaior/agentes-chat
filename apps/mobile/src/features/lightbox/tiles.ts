/**
 * Entries kept under a key, in the order they came: the last one is in front, and one that goes leaves the one under it
 * in front again. A picture can show in two places at once (a message's album, and the album's own list pushed over
 * it): each place's tile stays known while the other comes and goes.
 */
export function keyedStack<T>() {
  const byKey = new Map<string, T[]>();
  return {
    /** The entry in front under `key`, the last one added that is still there. */
    top: (key: string): T | undefined => byKey.get(key)?.at(-1),
    /** How many entries `key` holds. */
    count: (key: string): number => byKey.get(key)?.length ?? 0,
    /** Adds `entry` in front under `key`; the function returned takes that one entry away, wherever it stands then. */
    add(key: string, entry: T): () => void {
      const list = byKey.get(key);
      if (list) list.push(entry);
      else byKey.set(key, [entry]);
      return () => {
        const now = byKey.get(key);
        if (!now) return;
        const at = now.lastIndexOf(entry);
        if (at >= 0) now.splice(at, 1);
        if (now.length === 0) byKey.delete(key);
      };
    },
  };
}
