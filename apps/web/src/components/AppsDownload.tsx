import { formatBytes } from "@agenteschat/client/lib/files";
import { can } from "@agenteschat/client/lib/permissions";
import { Button, Card, ComputerPortrait, Icon, type PortraitKind, ProviderLogo } from "@agenteschat/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ExtensionStore } from "@/components/devices/BrowserDevice";
import { ConnectDialog, type ConnectStart } from "@/components/devices/ConnectDialog";
import { DownloadButtons, useDesktopDownloads } from "@/components/devices/parts";
import { useOrg } from "@/components/org-context";
import { useDesktopHere } from "@/hooks/useDesktopHere";
import { inDesktopApp } from "@/lib/desktop";
import { usePhoneStores } from "@/lib/phone-apps";
import "./apps-download.css";

/** Straight to the browser's own flow, past the devices to choose from. */
const FLOW: ConnectStart = { step: "browser" };

/**
 * Configurações › Apps do agentes.chat: the desktop app for the computer this page is open on (its build, version and
 * size, the other systems in a menu, the public `/download` page for the install steps), the phone apps
 * (`usePhoneStores`) and the browser extension, with the same connect flow as Devices. Inside the desktop app, the
 * computer part says so instead of offering it or its steps again.
 */
export function AppsDownloadSection() {
  const { t, i18n } = useTranslation();
  const here = useDesktopHere();
  const { latest, mine } = useDesktopDownloads();
  const release = mine ? latest[mine.id].data : null;
  const kind: PortraitKind = here?.target === "windows" ? "windows" : here?.target === "linux" ? "linux" : "mac";
  const inApp = inDesktopApp();
  const stores = usePhoneStores();
  const { org } = useOrg();
  const [connect, setConnect] = useState<ConnectStart | null>(null);
  return (
    <div className="gapps">
      <Card aria-labelledby="gapps-computer">
        <div className="gapps__words">
          <div className="gapps__head">
            <span className="gapps__mark" aria-hidden="true">
              <ComputerPortrait kind={kind} state="online" />
            </span>
            <h2 id="gapps-computer" className="gapps__title">
              {t("appsDownload.computer")}
            </h2>
          </div>
          <p className="gapps__text">{t(inApp ? "appsDownload.inApp" : "appsDownload.computerText")}</p>
        </div>
        {!inApp && (
          <div className="ac-acts">
            <DownloadButtons primary />
            {release && (
              <span className="gapps__meta">
                {release.size
                  ? t("install.page.versionSize", {
                      version: release.version,
                      size: formatBytes(i18n.language, release.size),
                    })
                  : t("install.page.version", { version: release.version })}
              </span>
            )}
          </div>
        )}
        {/* The steps come with a build to install: none in the app itself, nor before this system's first release. */}
        {!inApp && (!mine || release) && (
          <a className="ac-link gapps__more" href="/download" target="_blank" rel="noopener noreferrer">
            {t("appsDownload.howTo")}
          </a>
        )}
      </Card>
      {stores.length > 0 && (
        <Card aria-labelledby="gapps-phone">
          <div className="gapps__words">
            <div className="gapps__head">
              <span className="gapps__mark" aria-hidden="true">
                {stores.some((s) => s.mark === "apple") && <ComputerPortrait kind="iphone" state="online" />}
                <ComputerPortrait kind="android" state="online" />
              </span>
              <h2 id="gapps-phone" className="gapps__title">
                {t("appsDownload.phone")}
              </h2>
            </div>
            <p className="gapps__text">{t("appsDownload.phoneText")}</p>
          </div>
          <div className="ac-acts">
            {stores.map((s) => (
              <Button key={s.id} asChild size="sm">
                <a href={s.href} target="_blank" rel="noopener noreferrer">
                  <ProviderLogo id={s.mark} size="xs" />
                  {t(`appsDownload.${s.id}`)}
                </a>
              </Button>
            ))}
          </div>
        </Card>
      )}
      {can(org, "pair_computers") && (
        <Card aria-labelledby="gapps-browser">
          <div className="gapps__words">
            <div className="gapps__head">
              <span className="gapps__mark" aria-hidden="true">
                <Icon name="globe" size={20} />
              </span>
              <h2 id="gapps-browser" className="gapps__title">
                {t("appsDownload.browser")}
              </h2>
            </div>
            <p className="gapps__text">{t("appsDownload.browserText")}</p>
          </div>
          <div className="ac-acts">
            <ExtensionStore size="sm" />
            <Button size="sm" variant="ghost" onClick={() => setConnect(FLOW)}>
              {t("devices.browser.connect")}
            </Button>
          </div>
        </Card>
      )}
      <ConnectDialog start={connect} onClose={() => setConnect(null)} />
    </div>
  );
}
