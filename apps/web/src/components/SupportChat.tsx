import { type SupportChatIdentity, useAuthConfig, useSupportChatIdentity } from "@agenteschat/client";
import {
  readWidgetMessage,
  SUPPORT_CHAT_LOAD_MS,
  type SupportChat,
  savedSupportToken,
  supportChatHello,
  supportChatUrl,
  supportTokenToSave,
  widgetCloses,
  widgetToken,
} from "@agenteschat/client/lib/support-chat";
import { Button, type ButtonProps, CloseButton, EmptyState, PixelSpinner } from "@agenteschat/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useEscClose } from "@/hooks/useEscClose";
import { desktopFramesSupportChat, inDesktopApp, thisMac } from "@/lib/desktop";
import { appVersionText } from "@/lib/error-reports";
import { useOpenParam } from "@/lib/open-param";
import { STORAGE_KEYS, storage } from "@/lib/storage";
import { useTheme } from "@/lib/theme";
import { useOrg } from "./org-context";
import { SidePanel } from "./SidePanel";
import { SupportLine } from "./Standing";

/**
 * The support chat where this server has one (`AuthConfig.supportChat`), open while the address says `?support=chat`.
 * In the desktop app only where it frames the chat (`desktopFramesSupportChat`): an older one opens nothing framed
 * from another site.
 */
export function useSupportChat() {
  const chat = useAuthConfig().data?.supportChat ?? null;
  const [open, setOpen] = useOpenParam("support");
  return {
    chat: inDesktopApp() && !desktopFramesSupportChat() ? null : chat,
    open: open === "chat",
    show: (on: boolean) => setOpen(on ? "chat" : null),
  };
}

/**
 * "Contact us" as a button beside words that send the person to us, opening the chat; `onOpen` first (a dialog it
 * sits in closes). Where there is no chat here, how else to reach us.
 */
export function SupportChatButton({
  onOpen,
  ...button
}: { onOpen?: () => void } & Omit<ButtonProps, "onClick" | "children">) {
  const { t } = useTranslation();
  const { chat, show } = useSupportChat();
  if (!chat) return <SupportLine />;
  return (
    <Button
      {...button}
      onClick={() => {
        onOpen?.();
        show(true);
      }}
    >
      {t("supportChat.open")}
    </Button>
  );
}

/** The chat's one place in the workspace: its panel, while it is open. */
export function SupportChatHost() {
  const { chat, open, show } = useSupportChat();
  if (!chat || !open) return null;
  return <SupportChatPanel chat={chat} onClose={() => show(false)} />;
}

/**
 * The chat's own page (`/widget`) framed in a side panel: its script never runs on our pages, and the frame may not
 * move the app's window. Once the page says it loaded, it is told who the person is (signed by our server) and the
 * rest (`supportChatHello`); its conversation token is kept for the next open.
 */
function SupportChatPanel({ chat, onClose }: { chat: SupportChat; onClose: () => void }) {
  const { t } = useTranslation();
  const identity = useSupportChatIdentity();
  // The desktop app lets the chat's frame load once its server named it there; a browser needs nothing.
  const framing = useQuery({
    queryKey: ["desktop-support-chat", chat.url],
    queryFn: thisMac.supportChat,
    enabled: inDesktopApp(),
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
  const [attempt, setAttempt] = useState(0);
  const [stuck, setStuck] = useState(false);
  useEscClose(onClose);
  const failed = stuck || identity.isError || framing.isError;
  const retry = () => {
    setStuck(false);
    setAttempt((n) => n + 1);
    if (identity.isError) void identity.refetch();
    if (framing.isError) void framing.refetch();
  };
  return (
    <SidePanel className="support-chat-panel" label={t("supportChat.open")} onClose={onClose}>
      <header className="channel__header thread-head thread-head--panel">
        <div className="thread-head__text">
          <h2 className="channel__title thread-title">
            <span className="thread-title__text">{t("supportChat.open")}</span>
          </h2>
        </div>
        <CloseButton label={t("common.close")} onClick={onClose} />
      </header>
      {failed ? (
        <EmptyState
          size="panel"
          title={t("supportChat.failed")}
          actions={<Button onClick={retry}>{t("common.retry")}</Button>}
        />
      ) : inDesktopApp() && !framing.isSuccess ? (
        <div className="support-chat">
          <PixelSpinner size={24} label={t("supportChat.open")} />
        </div>
      ) : (
        <ChatFrame
          key={attempt}
          chat={chat}
          identity={identity.data}
          onStuck={() => setStuck(true)}
          onClose={onClose}
        />
      )}
    </SidePanel>
  );
}

function ChatFrame({
  chat,
  identity,
  onStuck,
  onClose,
}: {
  chat: SupportChat;
  identity: SupportChatIdentity | undefined;
  onStuck: () => void;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const { resolved } = useTheme();
  const frame = useRef<HTMLIFrameElement>(null);
  // Read once: a token kept while it is open must not reload the page.
  const [src] = useState(() =>
    supportChatUrl(chat, i18n.language, savedSupportToken(storage.get(STORAGE_KEYS.supportChat), me.user.id)),
  );
  // Each `loaded` (the page can load again inside the frame) is told again.
  const [loads, setLoads] = useState(0);
  const [told, setTold] = useState(false);
  const toldNow = useRef(false);
  const latest = useRef({ onClose, onStuck });
  latest.current = { onClose, onStuck };

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== chat.url || e.source !== frame.current?.contentWindow) return;
      const message = readWidgetMessage(e.data);
      if (!message) return;
      const token = widgetToken(message);
      if (token) storage.set(STORAGE_KEYS.supportChat, supportTokenToSave(me.user.id, token));
      if (message.event === "loaded") setLoads((n) => n + 1);
      if (widgetCloses(message)) latest.current.onClose();
    };
    window.addEventListener("message", onMessage);
    const timer = setTimeout(() => {
      if (!toldNow.current) latest.current.onStuck();
    }, SUPPORT_CHAT_LOAD_MS);
    return () => {
      window.removeEventListener("message", onMessage);
      clearTimeout(timer);
    };
  }, [chat.url, me.user.id]);

  useEffect(() => {
    if (!loads || !identity) return;
    const hello = supportChatHello({
      identity,
      locale: i18n.language,
      scheme: resolved,
      workspaceId: org.id,
      role: org.role,
      appVersion: appVersionText(),
      framed: true,
    });
    for (const message of hello) frame.current?.contentWindow?.postMessage(message, chat.url);
    toldNow.current = true;
    setTold(true);
  }, [loads, identity, chat.url, i18n.language, resolved, org.id, org.role]);

  return (
    <div className="support-chat" data-ready={told ? "" : undefined}>
      {!told && <PixelSpinner size={24} label={t("supportChat.open")} />}
      <iframe
        ref={frame}
        src={src}
        title={t("supportChat.open")}
        allow="clipboard-write; microphone"
        sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads"
      />
    </div>
  );
}
