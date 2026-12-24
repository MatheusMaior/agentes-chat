import {
  BROWSER_EXTENSION_STORE_URL,
  CONNECT_BROWSER_PATH,
  EXTENSION_OPENS,
  EXTENSION_PAIRING,
} from "@agenteschat/client/lib/browser-extension";
import { isHandheld } from "@agenteschat/client/lib/machines";
import { Button, Icon, useNow } from "@agenteschat/ui";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { AuthShell } from "@/components/AuthLayout";
import { CommandBlock, useCopy } from "@/components/machine-bits";
import {
  appLink,
  connectBrowserLink,
  isChromium,
  takeBrowserInvite,
  useExtension,
  useExtensionOffer,
} from "@/lib/browser-extension";
import { APP_FRONT_LINK } from "@/lib/desktop";

/**
 * Connects the browser it opens in (ADR 0303, addendum of 2026-12-22). The desktop app sends its person here, where
 * they may not be signed in to the web app: the invite in the link is all it takes. It offers the extension, goes on by
 * itself once that is installed, and leaves one click here and one in the extension. With no invite (the extension's own
 * "On my own server"), the way on is the app they use.
 */
export function ConnectBrowserPage() {
  const { t } = useTranslation();
  const [invite] = useState(takeBrowserInvite);
  const extension = useExtension();
  const now = useNow(invite ? 1000 : false);
  const [asked, setAsked] = useState(false);
  const [installed, setInstalled] = useState(false);
  const copy = useCopy();
  const server = window.location.origin;
  const done = !!invite && extension?.browser === invite.id;
  const live = !!invite && !done && invite.until > now;
  const pairing = live ? `${server} ${invite.code}` : undefined;
  useExtensionOffer(pairing);

  const view = (): { title: string; text?: string; body?: ReactNode; happy?: boolean } => {
    if (!invite)
      return {
        title: t("devices.browser.page.app"),
        text: t("devices.browser.page.appText"),
        body: (
          <>
            <Button asChild variant="primary" size="lg" block>
              <a href={appLink({ server, open: "browser" })}>{t("auth.desktop.openApp")}</a>
            </Button>
            <Button asChild variant="link" className="auth__quiet">
              <a href={`/login?${new URLSearchParams({ redirect: CONNECT_BROWSER_PATH })}`}>
                {t("devices.browser.page.signIn")}
              </a>
            </Button>
          </>
        ),
      };
    const { org, agent, app } = invite;
    if (done) {
      const chat = agent ? `/org/${org}/dm/agent/${agent}` : `/org/${org}`;
      return {
        title: t("devices.browser.ready"),
        text: t("devices.browser.page.doneText"),
        happy: true,
        body: app && (
          <>
            <Button asChild variant="primary" size="lg" block>
              <a href={agent ? appLink({ server, org, agent }) : APP_FRONT_LINK}>{t("auth.desktop.openApp")}</a>
            </Button>
            <Button asChild variant="link" className="auth__quiet">
              <a href={chat}>{t("auth.desktop.openHere")}</a>
            </Button>
          </>
        ),
      };
    }
    if (!live)
      return {
        title: t("auth.desktop.expired"),
        text: t("auth.desktop.refusedLead"),
        body: app && (
          <Button asChild size="lg" block>
            <a href={APP_FRONT_LINK}>{t("auth.desktop.openApp")}</a>
          </Button>
        ),
      };
    if (!isChromium(navigator.userAgent) || isHandheld(navigator.userAgent))
      return {
        title: t("devices.browser.page.chrome"),
        text: t("devices.browser.page.chromeText"),
        body: (
          <Button
            variant="primary"
            size="lg"
            block
            icon="copy"
            // This page's own address, since the tab's holds the code no more. It still ends back in the app.
            onClick={() => void copy(connectBrowserLink(server, invite), t("common.copied"))}
          >
            {t("devices.browser.page.copy")}
          </Button>
        ),
      };
    if (extension)
      return extension.state === "connected"
        ? {
            title: t("devices.browser.busy"),
            text: t("devices.browser.busyText"),
            body: (
              <Button size="lg" block {...{ [EXTENSION_OPENS]: "" }}>
                {t("devices.browser.open")}
              </Button>
            ),
          }
        : {
            title: t(asked ? "devices.browser.confirmHere" : "devices.browser.page.title"),
            text: t(asked ? "devices.browser.confirmText" : "devices.browser.private"),
            body: (
              <Button
                variant={asked ? "default" : "primary"}
                size="lg"
                block
                {...{ [EXTENSION_OPENS]: "" }}
                onClick={() => setAsked(true)}
              >
                {t(asked ? "devices.browser.open" : "devices.browser.go")}
              </Button>
            ),
          };
    // An extension from before it told the page: its menu and the code, by hand.
    if (installed)
      return {
        title: t("devices.browser.confirm"),
        text: t("devices.browser.paste"),
        body: (
          <div data-private="">
            <CommandBlock command={pairing ?? ""} labelled />
          </div>
        ),
      };
    return {
      title: t("devices.browser.page.install"),
      text: t("devices.browser.page.installText"),
      body: (
        <>
          <Button asChild variant="primary" size="lg" block>
            <a href={BROWSER_EXTENSION_STORE_URL} target="_blank" rel="noopener noreferrer">
              <Icon name="external" /> {t("devices.browser.store")}
            </a>
          </Button>
          <Button variant="link" className="auth__quiet" onClick={() => setInstalled(true)}>
            {t("devices.browser.installed")}
          </Button>
        </>
      ),
    };
  };
  const { title, text, body, happy } = view();
  return (
    <AuthShell>
      <div
        className="auth__form"
        {...(pairing ? { [EXTENSION_PAIRING]: pairing, "data-workspace": invite?.workspace } : {})}
      >
        <header className="auth__ask">
          <AgentAvatar name="agentes.chat" size="lg" expression={happy ? "happy" : undefined} />
          <div className="auth__bubble" aria-live="polite">
            <h1 className="auth__title">{title}</h1>
            {text && <p className="auth__lead">{text}</p>}
          </div>
        </header>
        {body && <div className="auth__step">{body}</div>}
      </div>
    </AuthShell>
  );
}
