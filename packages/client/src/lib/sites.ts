import type { BrowserRefusal } from "../browser/live";
import { browserOffMessage } from "./machines";

/** `example.com` or `*.example.com` (the server checks again). */
export const SITE = /^(\*\.)?([a-z0-9-]+\.)+[a-z]{2,63}$/;

/** "https://www.Example.com/x" → "www.example.com"; "*.example.com" stays. */
export function cleanSite(input: string): string {
  const s = input.trim().toLowerCase();
  const m = /^(?:[a-z]+:\/\/)?([^/?#\s]+)/.exec(s);
  return (m?.[1] ?? s).replace(/:\d+$/, "");
}

/** The site as people say it: "www.loja.exemplo" → "loja.exemplo" (its letter is L, not W). */
export const siteName = (host: string) => host.replace(/^(www|web|m)\./, "");

/**
 * A page with no site on it yet (`about:blank`, a new tab, the agent's start page, whose file mirrors `START_FILE` in
 * `@agenteschat/adapters`): the person in control gets the address bar at once.
 */
export const isBlankPage = (url: string | null | undefined) =>
  Boolean(
    url &&
      (/^about:/i.test(url) ||
        /^chrome:\/\/(newtab|new-tab-page)\/$/.test(url) ||
        /^file:.*\/agentes-start\.html$/.test(url) ||
        url === "chrome-extension://mbgkclemiokgppkieijlfaoehgdjlhbl/start.html"),
  );

/** The address as a browser's bar shows it at rest: no scheme, no lone slash after the host; none for a blank page. */
export const shownAddress = (url: string | null | undefined) =>
  !url || isBlankPage(url) ? "" : url.replace(/^https?:\/\//i, "").replace(/^([^/?#]+)\/$/, "$1");

/**
 * Why opening a site in the agent's browser was refused (`POST …/browser/open`), as the i18n key that says it.
 * `cloud`: the workspace's own computer, which is never off.
 */
export function openRefusalKey(code: string | undefined, cloud = false) {
  switch (code) {
    case "browser.not_allowed":
      return "browser.inCard.goNotAllowed";
    case "browser.bad_address":
      return "browser.inCard.goBadAddress";
    case "browser.open_failed":
      return "browser.inCard.goFailed";
    case "browser.not_in_control":
      return "browser.live.notInControl";
    case "machine.offline":
      return cloud ? "browser.inCard.offlineCloud" : "browser.inCard.offline";
    // These name the computer (`{{computer}}`).
    case "browser.chrome_missing":
      return "browser.inCard.chromeMissing";
    case "browser.chrome_missing_admin":
      return cloud ? "browser.inCard.chromeMissingCloud" : "browser.inCard.chromeMissingAdmin";
    case "browser.chrome_outdated":
      return "browser.inCard.chromeOutdated";
    default:
      return "browser.live.actionFailed";
  }
}

/**
 * Why the computer asked can't open an agent's browser, where waiting won't bring it: the browser is off there, or its
 * Google Chrome is missing or too old. Its words name the agent and the computer (`{{computer}}`). Null: it may come.
 */
export function browserBlockedKey(refusal: BrowserRefusal | null | undefined, cloud = false) {
  if (browserOffMessage(refusal?.message)) return "agentComputer.state.browserOff";
  return refusal?.code?.startsWith("browser.chrome_") ? openRefusalKey(refusal.code, cloud) : null;
}

/** A refusal whose way out is getting Google Chrome (`CHROME_DOWNLOAD_URL`): the person can install it there. */
export const refusalGetsChrome = (code: string | undefined) => code === "browser.chrome_missing";
