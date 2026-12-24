/**
 * The agent's start page: a file the runner writes for each agent. An older runner's Chrome opens on it (protocol 33);
 * today's shows it in a blank tab.
 */
export const START_FILE = "agentes-start.html";
/** A new tab: Chrome's own new tab page. */
export const NEW_TAB_URL = "chrome://newtab/";
/** Chrome's own new tab page, by either of its addresses (`chrome://new-tab-page/` is the one it commits). */
export const isNewTabPage = (url: string) => url === NEW_TAB_URL || url === "chrome://new-tab-page/";
/** The pages Chrome shows with no site in them, inert for the allowlist: the agent's start page, a new tab. */
export function isStartPage(url: string): boolean {
  if (isNewTabPage(url)) return true;
  try {
    const u = new URL(url);
    return u.protocol === "file:" && u.pathname.endsWith(`/${START_FILE}`);
  } catch {
    return false;
  }
}
