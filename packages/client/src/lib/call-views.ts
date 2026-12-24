/**
 * What a call's tiles show from its media (a camera, a screen), kept across media connections: a tile can mount before
 * the media has connected (a room event brought its member first) or outlive a connection (a rejoin), and asking a
 * connection that isn't there shows nothing for good. Each connection `set` here shows every view still on screen.
 */
export function mediaViews<M, V extends object>(show: (media: M, view: V) => () => void) {
  const views = new Map<V, () => void>();
  let media: M | null = null;
  const attach = (view: V) => {
    views.set(view, () => {});
    if (media) views.set(view, show(media, view));
  };
  return {
    set(next: M | null) {
      if (next === media) return;
      for (const hide of views.values()) hide();
      media = next;
      for (const view of views.keys()) {
        try {
          attach(view);
        } catch (error) {
          // One view that can't show: the others and the connection go on.
          queueMicrotask(() => {
            throw error;
          });
        }
      }
    },
    /** Shows `view` now if connected, and on every connection after; returns its removal. */
    add(view: V) {
      attach(view);
      return () => {
        views.get(view)?.();
        views.delete(view);
      };
    },
  };
}
