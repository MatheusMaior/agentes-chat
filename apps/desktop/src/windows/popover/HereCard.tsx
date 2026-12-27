/**
 * The server here, when it runs on this computer: one row, its name and, unless it is up, its state in a word of its
 * colour, with Start it at its end. Its `···`: Restart, Stop (how long: an hour, until Start, or not with
 * the app; ADR 0158), the logs, details and help when it won't start, and its settings (inline, as the pause menu: the
 * popover is a window of its own size). `also`: the other workspaces using this computer. An update that went back
 * is its line, with the version behind its ⓘ, until dismissed. Whether the phone and the team reach it is an
 * essential (the note above).
 */
import { helpUrl } from "@agenteschat/client/lib/server";
import { Button, Icon, InfoHint } from "@agenteschat/ui";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { useHost } from "../../app";
import { hereBanner, type LocalServerStatus } from "../../control/local-server";
import { MenuRow } from "../../ui/bits";
import { CopyDetails } from "../../ui/here";
import { useFailed, useToast } from "../../ui/Toast";
import { clock, logsFolder } from "../../ui/time";
import { hereState } from "./state";

/** The version whose "went back" note the person dismissed. */
export const BACK_SEEN_PREF = "hereBackSeen";

/** Whether the "went back" note shows: an update went back to a version the person hasn't dismissed it for. */
export const showsBack = (local: LocalServerStatus, seen: string) =>
  hereBanner(local) === "back" && local.backTo !== seen;

/**
 * `strong`: the first thing on the popover that needs the person, whose button is the one filled button there.
 * `back`: the "went back" note shows; `onBackSeen` dismisses it for that version.
 */
export function HereCard({
  local,
  also,
  onSettings,
  strong = false,
  back,
  onBackSeen,
}: {
  local: LocalServerStatus;
  also?: ReactNode;
  onSettings: () => void;
  strong?: boolean;
  back: boolean;
  onBackSeen: () => void;
}) {
  const { t, i18n } = useTranslation();
  const host = useHost();
  const failed = useFailed();
  const toast = useToast();
  const [more, setMore] = useState(false);
  const [stopMenu, setStopMenu] = useState(false);
  const [busy, setBusy] = useState(false);
  const act = (run: () => Promise<void>) => async () => {
    setMore(false);
    setStopMenu(false);
    setBusy(true);
    try {
      await run();
    } catch {
      toast(t("desktop.common.error"), "alert");
    } finally {
      setBusy(false);
    }
  };
  const banner = hereBanner(local);
  const state = hereState(local);
  const running = local.phase === "running" || state.busy;
  const failing = banner === "failing";
  const tooOld = failing && local.oldProcessor;
  const wentBack = back;
  // Running, the row is its name alone: its state in a word only when it isn't up.
  const line = local.held
    ? local.heldUntil
      ? t("desktop.server.stoppedUntil", { time: clock(new Date(local.heldUntil).toISOString(), i18n.language) })
      : t("desktop.server.stoppedHeld")
    : local.phase === "running"
      ? null
      : t(state.key);
  return (
    <section className="dk-trayhere">
      <div className="dk-trayhere__row">
        <span className="dk-tray__lead">
          <Icon name="computer" size={16} />
        </span>
        <span className="dk-trayhere__text">
          <b>{t("desktop.server.title")}</b>
          {/* A held or failing state outranks the update that went back. */}
          {wentBack && !line ? (
            <small data-tone="warn" className="ac-hintline">
              {t("desktop.server.updateBack")}
              <InfoHint name={t("common.about", { label: t("desktop.server.updateBack") })}>
                {t("desktop.server.updateBackBody", { version: local.backTo })}
              </InfoHint>
            </small>
          ) : (
            line && (
              // The light running across the words is their colour: a tone on top would hide it.
              <small
                data-tone={local.held ? "warn" : state.busy ? undefined : state.tone}
                className={state.busy && !local.held ? "dk-shimmer" : tooOld ? "ac-hintline" : undefined}
              >
                {line}
                {tooOld && (
                  <InfoHint name={t("common.about", { label: line })}>{t("desktop.oldProcessor.server")}</InfoHint>
                )}
              </small>
            )
          )}
        </span>
        <span className="ac-acts dk-trayhere__end">
          {wentBack && (
            <Button
              size="sm"
              variant="ghost"
              icon="close"
              aria-label={t("desktop.server.gotIt")}
              onClick={onBackSeen}
            />
          )}
          {!running && !local.oldProcessor && (
            <Button
              size="sm"
              variant={strong ? "primary" : "default"}
              icon="play"
              loading={busy}
              onClick={act(() => host.startLocalServer())}
            >
              {t("desktop.server.start")}
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            icon="more"
            className="dk-trayhere__morebtn"
            aria-expanded={more}
            aria-label={t("desktop.servers.more", { host: t("desktop.server.title") })}
            onClick={() => {
              setStopMenu(false);
              setMore((v) => !v);
            }}
          />
        </span>
      </div>
      {more && (
        <div className="dk-sub dk-trayhere__more">
          {running && (
            <>
              <MenuRow icon="refresh" disabled={busy} onClick={act(() => host.restartLocalServer())}>
                {t("desktop.server.restart")}
              </MenuRow>
              <MenuRow
                icon="stop"
                disabled={busy}
                expanded={stopMenu}
                onClick={() => setStopMenu((v) => !v)}
                trailing={<Icon name={stopMenu ? "chevronDown" : "chevronRight"} size={16} />}
              >
                {t("desktop.server.stop")}
              </MenuRow>
              {stopMenu && (
                <div className="dk-sub dk-trayhere__stop">
                  <MenuRow icon="clock" onClick={act(() => host.stopLocalServer(false, 60))}>
                    {t("desktop.server.stopFor1h")}
                  </MenuRow>
                  <MenuRow icon="stop" onClick={act(() => host.stopLocalServer(false))}>
                    {t("desktop.server.stopUntilStart")}
                  </MenuRow>
                  {/* Not with the app any more: the server's settings ask first and say where its data stays. */}
                  <MenuRow
                    icon="power"
                    onClick={() => {
                      setMore(false);
                      setStopMenu(false);
                      onSettings();
                    }}
                  >
                    {t("desktop.server.stopForget")}
                  </MenuRow>
                </div>
              )}
            </>
          )}
          {failing && (
            <MenuRow icon="drive" onClick={() => void host.revealFolder(logsFolder(local.dir)).catch(failed)}>
              {t("desktop.server.showLogs")}
            </MenuRow>
          )}
          {(failing || wentBack) && <CopyDetails as="menu" />}
          {failing && (
            <MenuRow
              icon="question"
              onClick={() => void host.openExternal(helpUrl("run-on-your-computer", i18n.language)).catch(failed)}
            >
              {t("desktop.server.help")}
            </MenuRow>
          )}
          {/* Its own settings: "Settings" under its name, never a second "This Mac settings" over the one below. */}
          <MenuRow icon="settings" onClick={onSettings}>
            {t("desktop.windowTitle.settings")}
          </MenuRow>
        </div>
      )}
      {also}
    </section>
  );
}
