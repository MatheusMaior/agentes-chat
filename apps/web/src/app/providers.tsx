import type { ApiClient, SocketFactory } from "@agenteschat/client";
import { KitWords } from "@agenteschat/ui";
import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { i18n as I18n } from "i18next";
import { type ReactNode, useEffect, useMemo } from "react";
import { I18nextProvider, useTranslation } from "react-i18next";
import { ApiProvider } from "@/api/context";
import type { AuthClient } from "@/auth/client";
import { AuthProvider } from "@/auth/context";
import { CallMediaContext, type ConnectCallMedia, connectRoomMedia } from "@/calls/media";
import { copyPillAddresses } from "@/chat/link-pill-copy";
import { ThemeProvider } from "@/lib/theme";
import { ToastProvider, type ToastStore } from "@/lib/toast";
import { SocketFactoryContext } from "@/realtime/context";

export interface AppServices {
  api: ApiClient;
  auth: AuthClient;
  queryClient: QueryClient;
  i18n: I18n;
  toasts: ToastStore;
  /** WebSocket factory; defaults to the browser's (tests pass a fake). */
  createSocket?: SocketFactory;
  /** Calls' media; defaults to the media server's room (tests and stories pass a stand-in). */
  connectCall?: ConnectCallMedia;
}

/**
 * The kit's own frames (a dialog's close, a ⋯, "Discard changes?", a resize handle's hint) in the person's language,
 * following a change.
 */
function KitText({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const words = useMemo(
    () => ({
      close: t("common.close"),
      more: t("common.more"),
      discardChanges: t("common.discardChanges"),
      discard: t("common.discard"),
      keepEditing: t("common.keepEditing"),
      about: (label: string) => t("common.about", { label }),
      resizeHint: t("common.resizeHint"),
      noMatch: (q: string) => t("common.noMatch", { q }),
    }),
    [t],
  );
  return <KitWords value={words}>{children}</KitWords>;
}

/** Everything a page needs around it: theme, i18n, data, auth, toasts. Shared by the app and the tests. */
export function AppProviders({ services, children }: { services: AppServices; children: ReactNode }) {
  useEffect(() => {
    document.addEventListener("copy", copyPillAddresses);
    return () => document.removeEventListener("copy", copyPillAddresses);
  }, []);
  return (
    <I18nextProvider i18n={services.i18n}>
      <KitText>
        <ThemeProvider>
          <QueryClientProvider client={services.queryClient}>
            <ApiProvider client={services.api}>
              <AuthProvider client={services.auth}>
                <ToastProvider store={services.toasts} closeLabel={services.i18n.t("common.close")}>
                  <CallMediaContext.Provider value={services.connectCall ?? connectRoomMedia}>
                    {services.createSocket ? (
                      <SocketFactoryContext.Provider value={services.createSocket}>
                        {children}
                      </SocketFactoryContext.Provider>
                    ) : (
                      children
                    )}
                  </CallMediaContext.Provider>
                </ToastProvider>
              </AuthProvider>
            </ApiProvider>
          </QueryClientProvider>
        </ThemeProvider>
      </KitText>
    </I18nextProvider>
  );
}
