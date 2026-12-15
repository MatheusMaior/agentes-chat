/**
 * Settings › This computer › Server on this computer (ADR 0265 §6): agentes.chat as the app runs it here. Its state
 * and Restart on top; "Reach from anywhere": its address for people with Copy and the way it goes (Tailscale or the
 * person's own address, ADR 0265 §4, changed with the picker inline), the phone's QR code (a one-time sign-in made
 * with the window's own session, asked again while it shows) and inviting someone from the team; while something keeps
 * reach from working, only that with its one fix (the phone and the invite would lead nowhere); off, one row with Turn
 * on, which opens the same picker; its backups (every night, with Back up now, Restore and Show in Finder under it; a
 * copy elsewhere). What is done rarely and stops it (Stop, Stop running it here, Erase and start over) is in the menu
 * beside Restart, each asking first. Its versions and Jev's key live in App settings › About.
 */

import { heldWhole } from "@agenteschat/client/lib/format";
import {
  Alert,
  Button,
  Dialog,
  DialogBody,
  DialogFooter,
  MenuItem,
  MoreMenu,
  QrCode,
  Section,
  Select,
  SettingRow,
  Switch,
} from "@agenteschat/ui";
import { type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useHost } from "../../app";
import type { LocalServerStatus, PhoneLink } from "../../control/local-server";
import { visibleInterval } from "../../control/visible-interval";
import { useLocalServer, useNoPassword, usePending } from "../../hooks";
import { CopyDetails } from "../../ui/here";
import { hintFor, PageHead } from "../../ui/settings";
import { useToast } from "../../ui/Toast";
import { backupsFolder, clock, folderLabel, nightAt, shortPath } from "../../ui/time";
import { ReachLead, ServerLead } from "./AlwaysOn";
import { essentialLine, FixButton, type FixContext, ReachChooser, ReachRows, useReach } from "./fixes";
import type { SettingsContext } from "./Settings";

/** The phone's sign-in lasts a few minutes: asked again this often while its code shows. */
const PHONE_LINK_EVERY_MS = 150_000;

export function ServerHere({ ctx }: { ctx: SettingsContext }) {
  const local = useLocalServer();
  if (local.run) return <Running local={local} ctx={ctx} />;
  if (local.installed === "app" && local.owner) return <StoppedHere local={local} />;
  return null;
}

/** "Running" in the ok colour, anything else in the waiting colour, as words (never a pill). */
function StateWord({ local }: { local: LocalServerStatus }) {
  const { t, i18n } = useTranslation();
  if (local.phase === "running") return <span className="dk-sx__ok">{t("desktop.server.running")}</span>;
  const word = local.held
    ? local.heldUntil
      ? t("desktop.server.stoppedUntil", { time: clock(new Date(local.heldUntil).toISOString(), i18n.language) })
      : t("desktop.server.stoppedHeld")
    : t(`desktop.server.${local.phase === "off" ? "stopped" : local.phase}`);
  return <span className="dk-sx__warn">{word}</span>;
}

function Running({ local, ctx }: { local: LocalServerStatus; ctx: SettingsContext }) {
  const { t, i18n } = useTranslation();
  const host = useHost();
  const toast = useToast();
  const reach = useReach();
  const [busy, run] = usePending<"restart" | "stop" | "start" | "backup" | "restore">();
  const [stopAsk, setStopAsk] = useState(false);
  const [stopping, setStopping] = useState(false);
  // The backup "Restore" goes back to, while its dialog is open.
  const [restoring, setRestoring] = useState<string | null>(null);
  const erase = useEraseHere(local, busy !== null);
  const address = local.publicUrl ?? local.url ?? "";
  const running = local.phase === "running";
  const up = running || local.phase === "starting" || local.phase === "updating";
  const { backups } = local;
  const backupTime = (at: number) => clock(new Date(at).toISOString(), i18n.language);
  const lastBackup = backups.files[0];
  const nightlyAt = clock(nightAt().toISOString(), i18n.language, nightAt());
  const reachItem = ctx.essentials.list.find((e) => e.id === "reach");
  // How people get here, being chosen inline under reach's row (Turn on, Change).
  const [choosing, setChoosing] = useState(false);
  const fixCtx: FixContext = {
    local,
    reach,
    mac: null,
    reread: ctx.essentials.reread,
    chooseReach: () => setChoosing(true),
  };
  // The Overview's Turn on lands here on reach's row: the picker opens with it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when a route asks for reach's row
  useEffect(() => {
    if (ctx.focus === "reach" && !local.reach) setChoosing(true);
  }, [ctx.focus]);

  const noPassword = useNoPassword(address, running);

  const act = (what: NonNullable<typeof busy>, action: () => Promise<unknown>) =>
    run(what, () => action().catch(() => toast(t("desktop.common.error"), "alert")));
  const setBackups = (nightly: boolean, copyTo: string | null) =>
    void host.setLocalBackups(nightly, copyTo).catch(() => toast(t("desktop.common.error"), "alert"));
  const chooseCopyTo = async () => {
    const dir = await host.pickFolder().catch(() => null);
    if (dir) setBackups(backups.nightly, dir);
  };
  const restore = (file: string) =>
    run("restore", async () => {
      try {
        await host.restoreLocalServer(file);
        const at = backups.files.find((f) => f.path === file)?.at;
        toast(t("desktop.server.restored", { time: at ? backupTime(at) : "" }), "check");
      } catch (e) {
        toast(t(e === "start" ? "desktop.server.restoreFailed" : "desktop.server.restoreUnreadable"), "alert");
      } finally {
        setRestoring(null);
      }
    });
  const backupNow = () =>
    void act("backup", async () => {
      const file = await host.backupLocalServer();
      toast(t("desktop.server.backedUp", { file: shortPath(file) }), "check");
    });
  const copyAddress = async () => {
    try {
      await navigator.clipboard.writeText(address);
      toast(t("desktop.common.copied"), "copy");
    } catch {
      toast(t("desktop.common.error"), "alert");
    }
  };

  // Reach on, but what keeps people from it now (HTTPS waiting, Tailscale off here, the address down) is said instead.
  const trouble = local.reach && reachItem?.state === "off" ? reachItem : null;
  // While reach is on but kept from people, the phone's code and inviting lead nowhere: only the row with its fix stays.
  const reachStuck =
    !!trouble ||
    (local.reach &&
      (local.reachDown ||
        local.reachHealth === "down" ||
        local.reachHealth === "address" ||
        local.reachHealth === "approve"));
  const throughAddress = local.way?.kind === "address";
  // The address for people: the app's own word for it, else the one the person gave.
  const peopleUrl = local.publicUrl ?? (local.way?.kind === "address" ? local.way.url : null);
  const chooser = choosing && (
    <ReachChooser
      local={local}
      control={reach}
      apply={local.reach ? t("desktop.settings.server.useWay") : t("desktop.settings.essentials.turnOn")}
      done={() => setChoosing(false)}
    />
  );

  return (
    <>
      <PageHead
        lead={<StateWord local={local} />}
        action={
          <>
            {!up && (
              <Button
                size="sm"
                variant="primary"
                icon="play"
                loading={busy === "start"}
                onClick={() => void act("start", () => host.startLocalServer())}
              >
                {t("desktop.server.start")}
              </Button>
            )}
            <MoreMenu>
              {up && (
                <MenuItem
                  icon="refresh"
                  disabled={busy !== null}
                  onSelect={() => void act("restart", () => host.restartLocalServer())}
                >
                  {t("desktop.server.restart")}
                </MenuItem>
              )}
              {up && (
                <MenuItem icon="stop" disabled={busy !== null} onSelect={() => setStopAsk(true)}>
                  {t("desktop.server.stop")}
                </MenuItem>
              )}
              {/* Not starting: why is in the details and the logs. */}
              {local.phase === "failing" && (
                <MenuItem icon="drive" onSelect={() => void host.revealFolder(logsFolder(local.dir)).catch(() => {})}>
                  {t("desktop.server.showLogs")}
                </MenuItem>
              )}
              <CopyDetails as="item" />
              <MenuItem icon="power" danger onSelect={() => setStopping(true)}>
                {t("desktop.server.stopHere")}
              </MenuItem>
              {erase.item}
            </MoreMenu>
          </>
        }
      />

      {/* Stopped with reach off, the section would hold only a Turn on that can't be pressed. */}
      {(running || local.reach) && (
        <div className="dk-group" data-focus="reach">
          <Section title={t("desktop.settings.essentials.reach")}>
            {local.reach ? (
              <SettingRow
                lead={<ReachLead way={local.way} />}
                title={peopleUrl ? hostOf(peopleUrl) : t("desktop.reach.tailscale")}
                status={trouble && <span className="dk-sx__warn">{essentialLine(t, trouble, local)}</span>}
                under={chooser || undefined}
              >
                {trouble ? (
                  trouble.fix && <FixButton fix={trouble.fix} ctx={fixCtx} primary={running} />
                ) : peopleUrl ? (
                  <Button size="sm" icon="copy" onClick={() => void copyAddress()}>
                    {t("desktop.common.copy")}
                  </Button>
                ) : undefined}
                {/* Choosing the way again or turning access off: rare, behind its ⋯. */}
                <MoreMenu label={t("desktop.common.moreFor", { name: t("desktop.settings.essentials.reach") })}>
                  <MenuItem
                    icon="edit"
                    disabled={!running || reach.reaching}
                    onSelect={() => {
                      reach.clear();
                      setChoosing(true);
                    }}
                  >
                    {t("desktop.settings.server.changeWay")}
                  </MenuItem>
                  <MenuItem icon="power" danger disabled={reach.reaching} onSelect={reach.askOff}>
                    {t("desktop.settings.server.reachOff")}
                  </MenuItem>
                </MoreMenu>
              </SettingRow>
            ) : (
              <SettingRow
                lead={<ServerLead kind="here" />}
                title={t("desktop.settings.app.onlyHere")}
                under={chooser || undefined}
              >
                {!choosing && (
                  <Button
                    size="sm"
                    // Shown only while it runs: the screen's one filled button.
                    variant="primary"
                    loading={reach.reaching}
                    onClick={() => {
                      reach.clear();
                      setChoosing(true);
                    }}
                  >
                    {t("desktop.settings.essentials.turnOn")}
                  </Button>
                )}
              </SettingRow>
            )}
            <ReachRows control={reach} port={local.port} choosing={choosing} />
            {local.reach && running && !reachStuck && <PhoneRow address={throughAddress} />}
            {local.reach && !reachStuck && (
              <SettingRow
                title={t("desktop.settings.server.invite")}
                status={t(
                  throughAddress ? "desktop.settings.server.inviteDescAddress" : "desktop.settings.server.inviteDesc",
                )}
                under={
                  !throughAddress && (
                    <span className="dk-sx__rowlinks">
                      <button
                        type="button"
                        className="ac-link dk-link"
                        onClick={() => void host.openTailscale("admin").catch(() => {})}
                      >
                        {t("desktop.settings.server.share")}
                      </button>
                    </span>
                  )
                }
              >
                {ctx.org && (
                  <Button
                    size="sm"
                    onClick={() => ctx.org && ctx.siteGo(`/org/${encodeURIComponent(ctx.org)}/settings/invites`)}
                  >
                    {t("desktop.settings.server.inviteButton")}
                  </Button>
                )}
              </SettingRow>
            )}
            {noPassword && (
              <SettingRow title={<span className="dk-sx__warn">{t("desktop.server.noPassword")}</span>}>
                {/* In this window, where the owner is signed in: another browser has no session to add it to. */}
                <Button size="sm" onClick={() => ctx.siteGo("/?open=password")}>
                  {t("desktop.server.addPassword")}
                </Button>
              </SettingRow>
            )}
          </Section>
        </div>
      )}

      <div className="dk-group" data-focus="backups">
        <Section title={t("desktop.server.backups")}>
          <SettingRow
            title={
              backups.nightly
                ? t("desktop.settings.server.everyNight", { at: nightlyAt })
                : t("desktop.settings.server.backupsOff")
            }
            htmlFor="here-nightly"
            status={
              backups.problem === "backup" ? (
                <span className="dk-sx__warn">{t("desktop.server.backupFailed")}</span>
              ) : lastBackup ? undefined : (
                t("desktop.server.noBackup")
              )
            }
          >
            {/* The last one failed: backing up again is the row's button; otherwise it waits in the ⋯. */}
            {backups.problem === "backup" && (
              <Button
                size="sm"
                variant="primary"
                icon="refresh"
                loading={busy === "backup"}
                disabled={!up || busy !== null}
                onClick={backupNow}
              >
                {t("desktop.server.backup")}
              </Button>
            )}
            <MoreMenu label={t("desktop.common.moreFor", { name: t("desktop.server.backups") })}>
              {backups.problem !== "backup" && (
                <MenuItem icon="archiveBox" disabled={!up || busy !== null} onSelect={backupNow}>
                  {t("desktop.server.backup")}
                </MenuItem>
              )}
              <MenuItem
                icon="undo"
                disabled={!lastBackup || busy !== null}
                onSelect={() => setRestoring(lastBackup?.path ?? null)}
              >
                {t("desktop.server.restore")}
              </MenuItem>
              <MenuItem
                icon="drive"
                onSelect={() =>
                  void host.revealFolder(lastBackup ? backupsFolder(local.dir) : local.dir).catch(() => {})
                }
              >
                {host.platform === "mac" ? t("desktop.server.reveal") : t("desktop.server.revealFiles")}
              </MenuItem>
            </MoreMenu>
            <Switch
              id="here-nightly"
              aria-label={t("desktop.server.nightly")}
              checked={backups.nightly}
              onCheckedChange={(on) => setBackups(on, backups.copyTo)}
            />
          </SettingRow>
          <SettingRow
            title={t("desktop.settings.server.copyAlso")}
            hint={hintFor(t, t("desktop.settings.server.copyAlso"), t("desktop.server.copyToText"))}
            status={
              backups.problem === "copy" ? (
                <span className="dk-sx__warn">{t("desktop.server.copyFailed")}</span>
              ) : (
                backups.copyTo && <span className="dk-path">{folderLabel(backups.copyTo)}</span>
              )
            }
          >
            {backups.copyTo && (
              <Button size="sm" onClick={() => setBackups(backups.nightly, null)}>
                {t("desktop.server.copyToStop")}
              </Button>
            )}
            <Button size="sm" onClick={() => void chooseCopyTo()}>
              {t(backups.copyTo ? "desktop.server.change" : "desktop.server.choose")}
            </Button>
          </SettingRow>
        </Section>
      </div>

      {reach.dialog}
      {erase.dialog}
      <Dialog
        open={restoring !== null}
        onOpenChange={(o) => !o && busy !== "restore" && setRestoring(null)}
        title={t("desktop.server.restoreTitle")}
        description={t("desktop.server.restoreBody")}
        size="sm"
      >
        <DialogBody>
          <Select
            aria-label={t("desktop.server.restoreWhich")}
            value={restoring ?? undefined}
            onValueChange={setRestoring}
            disabled={busy === "restore"}
            options={backups.files.map((f) => ({
              value: f.path,
              label: t("desktop.server.backupOf", { time: backupTime(f.at) }),
            }))}
          />
        </DialogBody>
        <DialogFooter bar>
          <Button onClick={() => setRestoring(null)} disabled={busy === "restore"}>
            {t("desktop.common.cancel")}
          </Button>
          <Button variant="danger" loading={busy === "restore"} onClick={() => restoring && void restore(restoring)}>
            {t("desktop.server.restoreConfirm")}
          </Button>
        </DialogFooter>
      </Dialog>
      <Dialog
        open={stopAsk}
        onOpenChange={(o) => !o && busy !== "stop" && setStopAsk(false)}
        title={t("desktop.server.stopTitle")}
        description={t("desktop.server.stopBody")}
        size="sm"
      >
        <DialogFooter bar>
          <Button onClick={() => setStopAsk(false)} disabled={busy === "stop"}>
            {t("desktop.common.cancel")}
          </Button>
          <Button
            disabled={busy === "stop"}
            onClick={() =>
              void act("stop", async () => {
                await host.stopLocalServer(false, 60);
                setStopAsk(false);
              })
            }
          >
            {t("desktop.server.stopFor1h")}
          </Button>
          <Button
            variant="danger"
            loading={busy === "stop"}
            onClick={() =>
              void act("stop", async () => {
                await host.stopLocalServer(false);
                setStopAsk(false);
              })
            }
          >
            {t("desktop.server.stopUntilStart")}
          </Button>
        </DialogFooter>
      </Dialog>
      <Dialog
        open={stopping}
        onOpenChange={(o) => !o && busy !== "stop" && setStopping(false)}
        title={t("desktop.server.stopHereTitle")}
        description={t("desktop.server.stopHereBody", { path: shortPath(local.dir) })}
        size="sm"
      >
        <DialogFooter bar>
          <Button onClick={() => setStopping(false)} disabled={busy === "stop"}>
            {t("desktop.common.cancel")}
          </Button>
          <Button
            variant="danger"
            loading={busy === "stop"}
            onClick={() =>
              void act("stop", async () => {
                await host.stopLocalServer(true);
                setStopping(false);
              })
            }
          >
            {t("desktop.server.stopHereConfirm")}
          </Button>
        </DialogFooter>
      </Dialog>
    </>
  );
}

/**
 * The phone's one line of steps with its QR code at the row's end: a one-time sign-in the server here makes with the
 * window's own session, only while people reach it (Tailscale shares it, or the person's address leads here:
 * `address`, which needs no Tailscale on the phone), asked again every few minutes while it shows.
 */
function PhoneRow({ address }: { address: boolean }) {
  const { t } = useTranslation();
  const host = useHost();
  const [link, setLink] = useState<PhoneLink | null>(null);
  const [why, setWhy] = useState<"not_served" | "signed_out" | null>(null);
  useEffect(() => {
    let live = true;
    const ask = () =>
      void host
        .phoneLink()
        .then((l) => {
          if (!live) return;
          setLink(l);
          setWhy(null);
        })
        .catch((e) => {
          if (!live) return;
          setLink(null);
          setWhy(e === "signed_out" ? "signed_out" : "not_served");
        });
    ask();
    const stop = visibleInterval(ask, PHONE_LINK_EVERY_MS);
    return () => {
      live = false;
      stop();
    };
  }, [host]);
  return (
    <SettingRow
      title={t("desktop.server.phone")}
      status={
        why === "signed_out"
          ? t("desktop.settings.server.phoneSignedOut")
          : why === "not_served"
            ? t("desktop.server.phoneOff")
            : t(address ? "desktop.settings.server.phoneDescAddress" : "desktop.settings.server.phoneDesc")
      }
    >
      {link && (
        <span className="dk-sx__qr">
          <QrCode text={link.link} label={t("desktop.settings.server.qrLabel")} />
        </span>
      )}
    </SettingRow>
  );
}

/** agentes.chat on this computer, stopped running here ("Stop running it here"): its data stays, Start brings it. */
function StoppedHere({ local }: { local: LocalServerStatus }) {
  const { t } = useTranslation();
  const host = useHost();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const erase = useEraseHere(local, busy);
  return (
    <>
      <PageHead
        lead={t("desktop.server.notHere", { path: shortPath(local.dir) })}
        action={
          <>
            <Button
              size="sm"
              variant="primary"
              icon="play"
              loading={busy}
              onClick={() => {
                setBusy(true);
                void host
                  .startLocalServer()
                  .catch(() => toast(t("desktop.common.error"), "alert"))
                  .finally(() => setBusy(false));
              }}
            >
              {t("desktop.server.startHere")}
            </Button>
            <MoreMenu>{erase.item}</MoreMenu>
          </>
        }
      />
      {erase.dialog}
    </>
  );
}

/** A start, an update or a restart copies or moves its files: an erase waits until it runs or stops (`files_moving`). */
const MOVING: ReadonlySet<LocalServerStatus["phase"]> = new Set(["starting", "updating", "restarting"]);

/**
 * "Erase and start over", an item of the server's menu: one question, then the server here stops, its folder moves
 * whole to `eraseTo` (its data kept there) and the first run offers a new setup. A folder that couldn't move leaves it
 * stopped, data in place. The dialog renders beside the menu, which closes as it opens.
 */
function useEraseHere(local: LocalServerStatus, disabled: boolean): { item: ReactNode; dialog: ReactNode } {
  const { t } = useTranslation();
  const host = useHost();
  const toast = useToast();
  const [asking, setAsking] = useState(false);
  // Why the last try didn't erase, shown in the dialog until it closes: a toast would cut it and take it away.
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, run] = usePending<"erase">();
  const erase = () =>
    run("erase", async () => {
      setFailed(null);
      try {
        const to = await host.eraseLocalServer();
        setAsking(false);
        toast(t("desktop.server.erased", { path: shortPath(to) }), "check");
      } catch (e) {
        setFailed(
          e === "held"
            ? t("desktop.server.eraseHeld")
            : e === "move"
              ? t("desktop.server.eraseMoveFailed", { path: shortPath(local.dir) })
              : t("desktop.common.error"),
        );
      }
    });
  const item = (
    <MenuItem
      icon="trash"
      danger
      disabled={disabled || !local.eraseTo || MOVING.has(local.phase)}
      onSelect={() => {
        setFailed(null);
        setAsking(true);
      }}
    >
      {t("desktop.server.erase")}
    </MenuItem>
  );
  const dialog = (
    <Dialog
      open={asking}
      onOpenChange={(o) => !o && busy === null && setAsking(false)}
      title={t("desktop.server.eraseTitle")}
      // The date in the folder's name stays on one line.
      description={t("desktop.server.eraseBody", { path: heldWhole(shortPath(local.eraseTo ?? "")) })}
      size="sm"
    >
      {failed && (
        <DialogBody>
          <Alert>{failed}</Alert>
        </DialogBody>
      )}
      <DialogFooter bar>
        <Button onClick={() => setAsking(false)} disabled={busy !== null}>
          {t("desktop.common.cancel")}
        </Button>
        <Button variant="danger" loading={busy !== null} onClick={() => void erase()}>
          {t("desktop.server.eraseConfirm")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
  return { item, dialog };
}

/** An address's host for its row ("agentes.tail1234.ts.net"); the address itself when it doesn't parse. */
function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** Where the server here writes its log (`logs/server.log` in its folder), with the folder's own separator. */
const logsFolder = (dir: string) => `${dir}${dir.includes("\\") ? "\\" : "/"}logs`;
