import { useAuthConfig, useSupportChatIdentity } from "@agenteschat/client";
import {
  SUPPORT_CHAT_LOAD_MS,
  type SupportChat,
  savedSupportToken,
  supportChatHello,
  supportChatUrl,
} from "@agenteschat/client/lib/support-chat";
import Constants from "expo-constants";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WebView } from "react-native-webview";
import { readValue, STORED, writeValue } from "@/lib/storage";
import { useOrgMaybe } from "@/providers/org";
import { SCREEN_X, SheetBar, SheetSurface, useTheme } from "@/ui";
import { openPage } from "../ai/parts";
import { LoadFailed } from "../shared/FirstUse";
import { useColors, useMeId } from "../shared/hooks";
import { goBack } from "../shared/parts";
import { FORWARD_TOKENS, pageSays, postToPage, staysInChat } from "./support-chat";

/**
 * Contact us, from Você's Help where the server has a support chat (`AuthConfig.supportChat`): a sheet of the whole
 * screen with its bar's ×, as Chatwoot's own phone widget presents it in a modal. On Android it doesn't drag (set in
 * `_layout`): a web view is no nested scroller there, so a drag down the conversation would pull the sheet instead;
 * the × and the system's back close it.
 */
export function SupportChatSheet() {
  const { t } = useTranslation();
  const c = useColors();
  const chat = useAuthConfig().data?.supportChat;
  const meId = useMeId();
  return (
    <SheetSurface>
      <View style={[styles.fill, { backgroundColor: c.grouped }]}>
        <SheetBar title={t("supportChat.open")} onClose={() => goBack()} />
        {chat && meId ? <ChatView chat={chat} meId={meId} /> : null}
      </View>
    </SheetSurface>
  );
}

/**
 * The chat's own page (`/widget`) in a WebView, as Chatwoot's phone widget shows it: once it says it loaded, it is told
 * who the person is (signed by our server) and the rest (`supportChatHello`); its token is kept in SecureStore for
 * the next open, and what it opens elsewhere goes to the browser.
 */
function ChatView({ chat, meId }: { chat: SupportChat; meId: string }) {
  const { t, i18n } = useTranslation();
  const c = useColors();
  const identity = useSupportChatIdentity();
  const org = useOrgMaybe()?.org;
  const { scheme } = useTheme();
  const { bottom } = useSafeAreaInsets();
  const web = useRef<WebView<object>>(null);
  const [src, setSrc] = useState<string | null>(null);
  const [loads, setLoads] = useState(0);
  const [failed, setFailed] = useState(false);
  const [life, setLife] = useState(0);
  const [told, setTold] = useState(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the address is read once, a token kept later must not reload it
  useEffect(() => {
    void readValue(STORED.supportChat).then((saved) =>
      setSrc(supportChatUrl(chat, i18n.language, savedSupportToken(saved, meId))),
    );
  }, []);

  useEffect(() => {
    if (!loads || !identity.data) return;
    const hello = supportChatHello({
      identity: identity.data,
      locale: i18n.language,
      scheme,
      workspaceId: org?.id ?? null,
      role: org?.role ?? null,
      appVersion: Constants.expoConfig?.version ?? "",
      framed: false,
    });
    web.current?.injectJavaScript(postToPage(hello));
    setTold(true);
  }, [loads, identity.data, i18n.language, scheme, org?.id, org?.role]);

  // A wrong token, a closed account or a server that is down shows no error of its own: the page just never loads.
  useEffect(() => {
    if (!src || told || failed) return;
    const timer = setTimeout(() => setFailed(true), SUPPORT_CHAT_LOAD_MS);
    return () => clearTimeout(timer);
  }, [src, told, failed]);

  const retry = () => {
    setFailed(false);
    setTold(false);
    setLoads(0);
    setLife((n) => n + 1);
    if (identity.isError) void identity.refetch();
  };

  return (
    <View style={[styles.fill, { paddingBottom: bottom }]}>
      {failed || identity.isError ? (
        <View style={styles.middle}>
          <LoadFailed onRetry={retry} />
        </View>
      ) : (
        <>
          {src ? (
            <WebView
              key={life}
              ref={web}
              source={{ uri: src }}
              originWhitelist={[chat.url]}
              injectedJavaScriptBeforeContentLoaded={FORWARD_TOKENS}
              onShouldStartLoadWithRequest={(request) => {
                if (staysInChat(chat.url, request.url, request.isTopFrame !== false)) return true;
                openPage(request.url);
                return false;
              }}
              onMessage={(e) => {
                const says = pageSays(e.nativeEvent.data, meId);
                if (!says) return;
                if (says.keep) void writeValue(STORED.supportChat, says.keep);
                if (says.loaded) setLoads((n) => n + 1);
                if (says.close) goBack();
              }}
              onError={() => setFailed(true)}
              onHttpError={() => setFailed(true)}
              onContentProcessDidTerminate={() => setLife((n) => n + 1)}
              onRenderProcessGone={() => setLife((n) => n + 1)}
              javaScriptEnabled
              domStorageEnabled
              sharedCookiesEnabled
              style={[styles.fill, told ? null : styles.hidden]}
            />
          ) : null}
          {told ? null : (
            <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.middle]}>
              <ActivityIndicator color={c.muted} accessibilityLabel={t("supportChat.open")} />
            </View>
          )}
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  // Until it is told who the person is, the page would show an empty chat as someone else.
  hidden: { opacity: 0 },
  middle: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: SCREEN_X },
});
