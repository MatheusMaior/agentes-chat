import {
  EXTENSION_BROWSER,
  EXTENSION_PAIRING_EVENT,
  EXTENSION_STATE,
  type ExtensionState,
} from "@agenteschat/client/lib/browser-extension";
import { isUuid } from "@agenteschat/client/lib/format";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { APP_FRONT_LINK, BROWSER_SIGN_IN_PATH } from "./desktop";
import { STORAGE_KEYS, sessionStore } from "./storage";

const watch = (change: () => void) => {
  const seen = new MutationObserver(change);
  seen.observe(document.documentElement, { attributeFilter: [EXTENSION_STATE, EXTENSION_BROWSER] });
  return () => seen.disconnect();
};
const read = () => {
  const { documentElement: root } = document;
  const state = root.getAttribute(EXTENSION_STATE);
  return state ? `${state} ${root.getAttribute(EXTENSION_BROWSER) ?? ""}` : "";
};

/**
 * The browser extension in this browser, as it says on the page (apps/browser-extension `bridge.ts`): it is here, and
 * whether it is connected. Null without it, and with one from before it said so. It turns up by itself once installed.
 */
export function useExtension(): ExtensionState | null {
  const said = useSyncExternalStore(watch, read);
  return useMemo(() => {
    const [state, browser] = said.split(" ");
    return state === "ready" || state === "connected" ? { state, browser: browser || undefined } : null;
  }, [said]);
}

/** Tells the extension that what this page offers it changed (`EXTENSION_PAIRING`): a code, one on its way, or none. */
export function useExtensionOffer(offer: string | undefined) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: the page's new offer is what the extension reads again
  useEffect(() => {
    const say = () => void document.dispatchEvent(new Event(EXTENSION_PAIRING_EVENT));
    say();
    return say;
  }, [offer]);
}

/** Chrome, Edge, Brave and the other browsers the extension installs in. */
export const isChromium = (userAgent: string) => /Chrom(e|ium)\/\d/.test(userAgent);

/** A browser waiting to be connected, for a browser its owner isn't signed in to: what its page needs to say and do. */
export interface BrowserInvite {
  id: string;
  code: string;
  org: string;
  workspace: string;
  /** The one agent that may use it, to open their conversation at the end. */
  agent?: string;
  until: number;
  /** Made in the desktop app, which takes the person back. */
  app: boolean;
}

/** `/connect/browser`: public, as its visitor may be signed in to the desktop app alone. */
export const CONNECT_BROWSER_PAGE = "/connect/browser";

/**
 * The page that connects the browser it opens in, on `server`. The invite rides in the fragment, which no server or
 * proxy sees. From the desktop app it goes by the one address every published app opens in the browser instead of its
 * own window (main_window.rs), whose route sends it on (`desktop.sign-in.tsx`).
 */
export const connectBrowserLink = (server: string, invite: BrowserInvite) =>
  `${server}${invite.app ? BROWSER_SIGN_IN_PATH : CONNECT_BROWSER_PAGE}#${new URLSearchParams({ browser: JSON.stringify(invite) })}`;

function inviteIn(text: string | null): BrowserInvite | null {
  try {
    const v = JSON.parse(text ?? "null") as Partial<BrowserInvite> | null;
    if (!v || ![v.id, v.org].every((id) => typeof id === "string" && isUuid(id))) return null;
    if (typeof v.code !== "string" || !/^acbp_[A-Za-z0-9_-]{32}$/.test(v.code)) return null;
    if (typeof v.until !== "number" || typeof v.workspace !== "string") return null;
    const agent = typeof v.agent === "string" && isUuid(v.agent) ? v.agent : undefined;
    return { ...(v as BrowserInvite), agent, app: v.app === true };
  } catch {
    return null;
  }
}

/**
 * The invite this page was opened with. Out of the address bar and the history at once, and kept for this tab alone: a
 * person reloads the page after installing an extension.
 */
export function takeBrowserInvite(): BrowserInvite | null {
  const carried = new URLSearchParams(window.location.hash.slice(1)).get("browser");
  if (carried !== null) {
    window.history.replaceState(window.history.state, "", window.location.pathname);
    sessionStore.set(STORAGE_KEYS.browserInvite, carried);
  }
  return inviteIn(carried ?? sessionStore.get(STORAGE_KEYS.browserInvite));
}

/** The desktop app on what comes after: the conversation, or its own way to connect a browser (deep_link.rs). */
export const appLink = (query: { server: string; org?: string; agent?: string; open?: "browser" }) =>
  `${APP_FRONT_LINK}?${new URLSearchParams(Object.entries(query).filter((e): e is [string, string] => !!e[1]))}`;
