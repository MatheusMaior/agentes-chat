/** The public installer is shared by all workspaces on this server. Never include pairing data in a download. */
export const BROWSER_EXTENSION_FILE = "agentes-chat-chromium.zip";
export const BROWSER_EXTENSION_PATH = `/downloads/${BROWSER_EXTENSION_FILE}`;
/**
 * The extension's page in the Chrome Web Store, where Devices sends people to install it: Chrome, Edge, Brave and the
 * other Chromium browsers install from there. The same build pairs with any server, so every server links to it.
 */
export const BROWSER_EXTENSION_STORE_URL =
  "https://chromewebstore.google.com/detail/agenteschat/kbpkamjgahkhjnilkigfbcejngjomeid";
