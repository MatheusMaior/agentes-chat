import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { supportChatHello } from "@agenteschat/client/lib/support-chat";
import { FORWARD_TOKENS, pageSays, postToPage, staysInChat } from "../../src/features/me/support-chat";

const SRC = join(import.meta.dir, "..", "..");

/** The scripts run against a stand-in for the page's window, recording what it posts and to whom. */
const pageWindow = () => {
  const listeners: ((e: { data: unknown }) => void)[] = [];
  const toApp: string[] = [];
  const toSelf: string[] = [];
  const window = {
    addEventListener: (_: string, f: (e: { data: unknown }) => void) => listeners.push(f),
    postMessage: (m: string) => {
      toSelf.push(m);
      for (const f of listeners) f({ data: m });
    },
    ReactNativeWebView: { postMessage: (m: string) => toApp.push(m) },
  };
  const run = (script: string) => new Function("window", script)(window);
  return { run, toApp, toSelf };
};

describe("the support chat on the phone", () => {
  test("Contact us is a sheet of the whole screen over the app, not a page pushed under Você", () => {
    expect(existsSync(join(SRC, "app", "(app)", "support-chat.tsx"))).toBe(true);
    expect(existsSync(join(SRC, "app", "(app)", "(main,sheet)", "me", "support-chat.tsx"))).toBe(false);
  });

  test("the page's own new token reaches the app; what the app tells the page does not come back", () => {
    const page = pageWindow();
    page.run(FORWARD_TOKENS);
    page.run(postToPage(['chatwoot-widget:{"event":"set-user","identifier":"u_1"}']));
    expect(page.toSelf).toEqual(['chatwoot-widget:{"event":"set-user","identifier":"u_1"}']);
    expect(page.toApp).toEqual([]);
    page.run(`window.postMessage('chatwoot-widget:{"event":"setAuthCookie","data":{"widgetAuthToken":"t2"}}', "*");`);
    expect(page.toApp).toEqual(['chatwoot-widget:{"event":"setAuthCookie","data":{"widgetAuthToken":"t2"}}']);
  });

  test("the page is told the phone's time zone with who the person is", () => {
    const page = pageWindow();
    page.run(
      postToPage(
        supportChatHello({
          identity: { identifier: "u_1", identifierHash: "h", name: "Ana Souza", email: "ana@example.com" },
          locale: "pt-BR",
          scheme: "light",
          workspaceId: "org_1",
          role: "member",
          appVersion: "1.0.0",
          framed: false,
        }),
      ),
    );
    const user = JSON.parse(page.toSelf[0].slice("chatwoot-widget:".length));
    expect(user.user.custom_attributes.timezone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
  });

  test("a message with quotes and a line break posts as it was", () => {
    const page = pageWindow();
    const tricky = 'chatwoot-widget:{"event":"set-user","user":{"name":"Ana \\"A\\"\\n</script>"}}';
    page.run(postToPage([tricky]));
    expect(page.toSelf).toEqual([tricky]);
  });

  test("only the chat's own page stays in the view; a file it opens, even on its own server, goes to the browser", () => {
    const chat = "https://chat.example.com";
    expect(staysInChat(chat, "https://chat.example.com/widget?x=1", true)).toBe(true);
    expect(staysInChat(chat, "about:blank", true)).toBe(true);
    expect(staysInChat(chat, "https://chat.example.com/rails/active_storage/blobs/a.pdf", true)).toBe(false);
    expect(staysInChat(chat, "https://files.example.com/a.pdf", true)).toBe(false);
    expect(staysInChat(chat, "not a url", true)).toBe(false);
    // What the page frames inside itself loads there.
    expect(staysInChat(chat, "https://call.example.com/room", false)).toBe(true);
  });

  test("what the page says: its token kept for this person from its first word and any new one, loaded, close", () => {
    const kept = (token: string) => JSON.stringify({ userId: "u_1", token });
    expect(pageSays('chatwoot-widget:{"event":"loaded","config":{"authToken":"t1"}}', "u_1")).toEqual({
      keep: kept("t1"),
      loaded: true,
      close: false,
    });
    expect(pageSays('chatwoot-widget:{"event":"setAuthCookie","data":{"widgetAuthToken":"t2"}}', "u_1")).toEqual({
      keep: kept("t2"),
      loaded: false,
      close: false,
    });
    expect(pageSays('chatwoot-widget:{"event":"closeWindow"}', "u_1")).toEqual({
      keep: null,
      loaded: false,
      close: true,
    });
    expect(pageSays("not the chat's", "u_1")).toBeNull();
    expect(pageSays({ event: "loaded" }, "u_1")).toBeNull();
  });
});
