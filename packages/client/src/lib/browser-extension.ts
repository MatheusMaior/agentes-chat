/** The public installer is shared by all workspaces on this server. Never include pairing data in a download. */
export const BROWSER_EXTENSION_FILE = "agentes-chat-chromium.zip";
export const BROWSER_EXTENSION_PATH = `/downloads/${BROWSER_EXTENSION_FILE}`;
/**
 * The extension's page in the Chrome Web Store, where Devices sends people to install it: Chrome, Edge, Brave and the
 * other Chromium browsers install from there. The same build pairs with any server, so every server links to it.
 */
export const BROWSER_EXTENSION_STORE_URL =
  "https://chromewebstore.google.com/detail/agenteschat/kbpkamjgahkhjnilkigfbcejngjomeid";

/** agentes.chat Cloud, the server the extension offers beside one of the person's own. */
export const CLOUD_SERVER = "https://app.agentes.chat";
/** On a server: the way to connect the browser it opens in, signed in to the web app or not. An older one opens home. */
export const CONNECT_BROWSER_PATH = "/?open=browser";

/**
 * What a page of the app and the extension tell each other, through the page itself, so connecting takes no code to
 * copy (ADR 0303, addendum of 2026-12-22). The extension writes on `<html>` that it is there and whether it is
 * connected: `EXTENSION_BROWSER` holds the device's id only on a page of its own server. The page marks the control that
 * opens the extension, puts the pairing text in `EXTENSION_PAIRING` (empty while the code is on its way) and says so
 * with `EXTENSION_PAIRING_EVENT`. The person confirms in the extension, which shows the server's address.
 */
export const EXTENSION_STATE = "data-agentes-extension";
export const EXTENSION_BROWSER = "data-agentes-browser";
export const EXTENSION_OPENS = "data-agentes-open-extension";
export const EXTENSION_PAIRING = "data-agentes-browser-pairing";
export const EXTENSION_PAIRING_EVENT = "agentes-browser-pairing";
export type ExtensionState = { state: "ready" | "connected"; browser?: string };
