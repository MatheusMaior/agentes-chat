import { Button } from "@agenteschat/ui";
import { useLocation } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { AuthSays, AuthShell } from "@/components/AuthLayout";
import { OpenAppButton, useBackToApp } from "@/components/BackToApp";
import { APP_FRONT_LINK, desktopLinkIn, webPageOf } from "@/lib/desktop";
import { ownOrigins } from "@/lib/public-origin";

/**
 * In the browser, after a round trip the desktop app's window started there (a connector's sign-in, a mailbox): the
 * server lands here with the app's link in the fragment (packages/engine oauth-return.ts), so the tab says where the
 * person went and keeps a way back, instead of standing on the provider's last page. Only the app's own links. With no
 * link, the request is gone: the way back is the app itself, brought forward to start again. The browser extension comes
 * here too, to open a conversation in the app (ADR 0303): that page is also offered in this browser.
 */
export function DesktopBackPage() {
  const { t } = useTranslation();
  const link = desktopLinkIn(useLocation({ select: (l) => l.hash }));
  const here = link && webPageOf(link, ownOrigins());
  useBackToApp(link);
  return (
    <AuthShell>
      <div className="auth__form">
        <AuthSays
          title={t(link ? "auth.desktop.back" : "auth.desktop.expired")}
          lead={!link && t("auth.desktop.refusedLead")}
          expression={link ? "happy" : undefined}
        />
        <div className="auth__step">
          <OpenAppButton link={link ?? APP_FRONT_LINK} />
          {here && (
            <Button asChild variant="link" className="auth__quiet">
              <a href={here}>{t("auth.desktop.openHere")}</a>
            </Button>
          )}
        </div>
      </div>
    </AuthShell>
  );
}
