import { originOf } from "@agenteschat/client/lib/server";
import { readWidgetMessage, supportTokenToSave, widgetCloses, widgetToken } from "@agenteschat/client/lib/support-chat";

/**
 * The support chat's page in a WebView (`SupportChatPage`). Pure, so the tests run it. In a WebView the page is the
 * window itself: it hands the app `loaded` and its close through `ReactNativeWebView`, but a new conversation token
 * (`setAuthCookie`) it posts to its own window, where only this script, run before its own, hears it.
 */
export const FORWARD_TOKENS = `window.addEventListener("message", function (e) {
  if (typeof e.data === "string" && e.data.indexOf("chatwoot-widget:") === 0 && e.data.indexOf('"setAuthCookie"') > 0)
    window.ReactNativeWebView && window.ReactNativeWebView.postMessage(e.data);
});
true;`;

/** The messages (`supportChatHello`) as the script that posts them to the page, as Chatwoot's own phone widget does. */
export const postToPage = (messages: string[]) =>
  `${messages.map((m) => `window.postMessage(${JSON.stringify(m)}, "*");`).join("\n")}\ntrue;`;

/**
 * Only the chat's own page (`/widget`) stays in the view, and what it frames inside itself. Anything else it opens at
 * the top, a file on the chat's own server included, is the browser's: in the view it would replace the chat.
 */
export const staysInChat = (chatUrl: string, url: string, topFrame: boolean) =>
  !topFrame || url === "about:blank" || (originOf(url) === chatUrl && new URL(url).pathname.startsWith("/widget"));

/**
 * What a message from the page (`onMessage`) asks of the view: `keep`, the token to save for this person (from its
 * first word and any new one), `loaded` to tell it who the person is, `close` to go back. Null for anything else.
 */
export function pageSays(data: unknown, meId: string) {
  const message = readWidgetMessage(data);
  if (!message) return null;
  const token = widgetToken(message);
  return {
    keep: token ? supportTokenToSave(meId, token) : null,
    loaded: message.event === "loaded",
    close: widgetCloses(message),
  };
}

/** Where the support chat opens (`SupportChatPage`): Você's row and an agent's Contact us button. */
export const SUPPORT_CHAT_ROUTE = "/support-chat";
