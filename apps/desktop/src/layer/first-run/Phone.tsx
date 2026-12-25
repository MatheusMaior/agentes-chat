/**
 * "Sign in on your phone" (ADR 0311): once agentes.chat runs here and people reach it, the phone's code beside
 * its steps (Tailscale on the phone too when it is the way here; an address of the person's own needs nothing more,
 * ADR 0265 §4), and the address people use with Copy. The code is a one-time sign-in made with this window's own
 * session (`phoneLink`), asked again before it runs out while it shows. One button: Open agentes.chat, which is also
 * how the phone is left for later. An owner with no password is offered one (in the window, signed in): the phone
 * needs none, but other computers do, or a code from a device signed in.
 */
import { Button, Icon, InfoHint, PixelSpinner, QrCode } from "@agenteschat/ui";
import { useEffect, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { useHost } from "../../app";
import { phoneLinkRefreshMs } from "../../control/first-run";
import type { PhoneLink, ReachWay } from "../../control/local-server";
import { serverName } from "../../control/server";
import { useNoPassword } from "../../hooks";
import { Flow } from "./Flow";

export function Phone({ onDone }: { onDone: () => void }) {
  const { t } = useTranslation();
  const host = useHost();
  const [link, setLink] = useState<PhoneLink | null>(null);
  const [failed, setFailed] = useState(false);
  // "Try again" asks for a new code from the start.
  const [round, setRound] = useState(0);
  const [copied, setCopied] = useState(false);
  // How people get here, as the server here says: Tailscale until it says otherwise.
  const [way, setWay] = useState<ReachWay["kind"]>("tailscale");
  const [address, setAddress] = useState("");
  const noPassword = useNoPassword(address, address !== "");
  useEffect(() => {
    let live = true;
    void host
      .localServer()
      .then((s) => {
        if (!live) return;
        if (s.way) setWay(s.way.kind);
        setAddress(s.publicUrl ?? s.url ?? "");
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [host]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `round` asks for the code again
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = () =>
      void host.phoneLink().then(
        (next) => {
          if (!live) return;
          setLink(next);
          setFailed(false);
          timer = setTimeout(ask, phoneLinkRefreshMs(next.expiresIn));
        },
        () => {
          if (!live) return;
          setLink(null);
          setFailed(true);
        },
      );
    ask();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [host, round]);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      onDone();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onDone]);

  const copy = (server: string) =>
    void navigator.clipboard
      .writeText(server)
      .then(() => setCopied(true))
      .catch(() => {});

  return (
    <Flow
      screen="done"
      step={t("desktop.first.run.flow")}
      title={t("desktop.first.run.doneTitle")}
      lead={failed ? undefined : t("desktop.first.run.qrPrivate")}
      quiet={
        failed && (
          <Button
            icon="refresh"
            onClick={() => {
              setFailed(false);
              setRound((n) => n + 1);
            }}
          >
            {t("desktop.common.retry")}
          </Button>
        )
      }
      // The desktop is ready even while the phone cannot sign in.
      action={
        <Button variant="primary" autoFocus onClick={onDone}>
          {t("desktop.first.run.open")}
        </Button>
      }
    >
      {failed ? (
        <p className="dk-honest dk-first__problem ac-iconline" role="alert">
          <Icon name="alert" size={16} />
          <span>{t("desktop.first.run.qrFailed")}</span>
        </p>
      ) : (
        <div className="dk-first__phone">
          <span className="dk-first__qr" data-state={link ? "ready" : "loading"}>
            {link ? (
              <QrCode text={link.link} label={t("desktop.first.run.qrLabel")} />
            ) : (
              <PixelSpinner size={16} color="sky" />
            )}
          </span>
          {/* Titles only: why Tailscale too waits behind its ⓘ. */}
          <ol className="dk-first__numbered ac-captop">
            <li>
              <b>{t("desktop.first.run.phone1")}</b>
            </li>
            {way === "tailscale" && (
              <li>
                <span className="ac-hintline">
                  <b>{t("desktop.first.run.phone2")}</b>
                  <InfoHint name={t("common.about", { label: t("desktop.first.run.phone2") })}>
                    {t("desktop.first.run.phone2Text")}
                  </InfoHint>
                </span>
              </li>
            )}
            <li>
              <b>{t("desktop.first.run.phone3")}</b>
            </li>
          </ol>
        </div>
      )}
      {link && (
        <p className="dk-first__addr">
          <span className="dk-first__glyph" aria-hidden="true">
            <Icon name="lock" size={16} />
          </span>
          <span>
            <Trans
              i18nKey="desktop.first.run.address"
              values={{ address: serverName(link.server) }}
              components={{ b: <b /> }}
            />
          </span>
          <button type="button" className="ac-link dk-link" onClick={() => copy(link.server)}>
            {copied ? t("desktop.common.copied") : t("desktop.common.copy")}
          </button>
        </p>
      )}
      {noPassword && (
        <p className="dk-first__addr">
          <span className="dk-first__glyph" aria-hidden="true">
            <Icon name="key" size={16} />
          </span>
          <span>{t("desktop.first.run.password")}</span>
          <button
            type="button"
            className="ac-link dk-link"
            onClick={() => {
              void host.siteGo("/?open=password").catch(() => {});
              onDone();
            }}
          >
            {t("desktop.server.addPassword")}
          </button>
        </p>
      )}
    </Flow>
  );
}
