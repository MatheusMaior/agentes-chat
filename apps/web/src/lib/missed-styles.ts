/**
 * A page's styles that never came (the connection dropped while they loaded) are asked again once there is a
 * connection. Vite asks for a stylesheet once and never again, so what it styles would open bare until a reload.
 */

/** How long to wait before asking again while the browser says it is online (a network that answers nothing). */
export const STYLES_AGAIN_MS = 10_000;
/** A stylesheet missing this many times is gone (a deploy): the new version brings its own. */
const MAX_TRIES = 5;

/** Follows the app's stylesheets that failed. Returns the stop. */
export function askStylesAgain(doc: Document = document) {
  const missed = new Set<HTMLLinkElement>();
  const tries = new Map<string, number>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const ask = () => {
    clearTimeout(timer);
    timer = undefined;
    if (navigator.onLine === false) return;
    const again = [...missed];
    missed.clear();
    for (const link of again) {
      // A new element in the same place: the old one never loads again, and the order of the styles stays.
      if (link.isConnected) link.replaceWith(link.cloneNode());
    }
  };
  const failed = (e: Event) => {
    const link = e.target;
    if (!(link instanceof HTMLLinkElement) || link.rel !== "stylesheet") return;
    const href = link.getAttribute("href") ?? "";
    if (!href.includes("/assets/")) return;
    // Offline it isn't the file's fault: only what failed with a connection counts.
    if (navigator.onLine !== false) {
      const tried = (tries.get(href) ?? 0) + 1;
      tries.set(href, tried);
      if (tried >= MAX_TRIES) return;
    }
    missed.add(link);
    timer ??= setTimeout(ask, STYLES_AGAIN_MS);
  };
  // A file's error doesn't bubble: it is heard on the way down.
  doc.addEventListener("error", failed, true);
  window.addEventListener("online", ask);
  return () => {
    clearTimeout(timer);
    doc.removeEventListener("error", failed, true);
    window.removeEventListener("online", ask);
  };
}
