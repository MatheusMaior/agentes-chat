import {
  EXTENSION_BROWSER,
  EXTENSION_OPENS,
  EXTENSION_PAIRING_EVENT,
  EXTENSION_STATE,
  type ExtensionState,
} from "@agenteschat/client/lib/browser-extension";
import type { BridgeMessage } from "./protocol";

/**
 * On a page of the app that connects a browser (`pairingPage`), in the extension's own world: says the extension is
 * here, opens its panel on the person's click and tells it when the page has a code. It reads nothing and decides
 * nothing: pairing takes the person's click in the panel, beside the server's address.
 */
const world = globalThis as typeof globalThis & { agentesBridge?: AbortController };
// The one from before an update of the extension, whose messages go nowhere.
world.agentesBridge?.abort();
const life = new AbortController();
world.agentesBridge = life;

const root = document.documentElement;
function show(here?: ExtensionState) {
  if (!here || life.signal.aborted) return;
  root.setAttribute(EXTENSION_STATE, here.state);
  if (here.browser) root.setAttribute(EXTENSION_BROWSER, here.browser);
  else root.removeAttribute(EXTENSION_BROWSER);
}
async function send(type: BridgeMessage) {
  try {
    return await chrome.runtime.sendMessage({ type });
  } catch {
    // Nobody listens: the panel is closed, or this extension was updated or removed.
  }
}

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === "here") show(message.value);
});
document.addEventListener(
  "click",
  (event) => {
    // The panel opens only while the browser still counts this as the person's own click.
    if (event.isTrusted && event.target instanceof Element && event.target.closest(`[${EXTENSION_OPENS}]`))
      void send("open");
  },
  { capture: true, signal: life.signal },
);
const offer = () => void send("pairing-gesture");
document.addEventListener(EXTENSION_PAIRING_EVENT, offer, { signal: life.signal });
document.addEventListener("visibilitychange", () => !document.hidden && offer(), { signal: life.signal });
void send("hello").then(show);
offer();
