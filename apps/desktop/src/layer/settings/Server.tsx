/**
 * Settings › This computer › Server on this computer (ADR 0265 §6): agentes.chat as the app runs it here. On top, its
 * state in words beside this computer's portrait (its screen lit while it runs, dark while it's stopped), the address for
 * people with Copy and how they get here (Tailscale or the person's own address, ADR 0265 §4, changed with the picker
 * inline), or what keeps them from it with its one fix; while nobody outside reaches it, the picker itself. "Use on
 * another device": the phone's QR code, another computer's code (each a one-time sign-in made with the window's own
 * session, made again before it runs out while it shows) and how someone from the team gets in, each on its tab. Its
 * backups (every night, with Back up now, Restore and Show in Finder in their ⋯; a copy outside this computer). What is
 * done rarely and stops something (Restart, Stop, Turn off access, Don't start it with the app, Erase and start over) is
 * in the page's ⋯, each asking first. Jev's key lives in App settings, its versions in its Copy details.
 */

import { heldWhole } from "@agenteschat/client/lib/format";
import { phoneStores } from "@agenteschat/client/lib/phone-apps";
import {
  Alert,
  Button,
  Chip,
  ComputerPortrait,
  type ComputerState,
  Dialog,
  DialogBody,
  DialogFooter,
  Icon,
  MenuItem,
  MoreMenu,
  PixelSpinner,
  ProviderLogo,
  QrCode,
  Section,
  Select,
  SettingRow,
  Switch,
  TabPanel,
  Tabs,
} from "@agenteschat/ui";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { useHost } from "../../app";
import type { LocalServerStatus, PhoneLink } from "../../control/local-server";
import { useLocalServer, useNoPassword, usePending } from "../../hooks";
import { useThisComputerShape } from "../../ui/bits";
import { CopyDetails } from "../../ui/here";
import { PageHead } from "../../ui/settings";
import { useFailed, useToast } from "../../ui/Toast";
import { backupsFolder, clock, elapsedClock, folderLabel, logsFolder, nightAt, shortPath } from "../../ui/time";
import { essentialLine, FixButton, type FixContext, ReachChooser, ReachRows, useReach } from "./fixes";
import type { SettingsContext } from "./Settings";

export function ServerHere({ ctx }: { ctx: SettingsContext }) {
  const local = useLocalServer();
  if (local.run && local.phase === "foreign") return <OthersData local={local} />;
  if (local.run) return <Running local={local} ctx={ctx} />;
  if (local.installed === "app" && local.owner) return <StoppedHere local={local} />;
  return null;
}

/**
 * Its folder isn't this app's to open: the choice the main window's cover gives (cover/main.ts), and nothing that works
 * on that folder (its backups, Start). Linux draws no cover, so there the app opens here (cover.rs).
 */
function OthersData({ local }: { local: LocalServerStatus }) {
  const { t } = useTranslation();
  const host = useHost();
  const failed = useFailed();
  const [busy, run] = usePending<"keep" | "new">();
  return (
    <>
      <PageHead
        action={
          <MoreMenu>
            <CopyDetails as="item" />
          </MoreMenu>
        }
      />
      <div className="dk-group">
        <ServerHead
          screen="offline"
          title={t("desktop.server.failing")}
          line={t(local.keepable ? "desktop.here.otherApp" : "desktop.here.foreign", { folder: shortPath(local.dir) })}
          actions={
            <>
              {local.keepable && (
                <Button
                  size="sm"
                  loading={busy === "keep"}
                  disabled={busy !== null}
                  onClick={() => void run("keep", () => host.keepLocalFolder().catch(failed))}
                >
                  {t("desktop.here.keepData")}
                </Button>
              )}
              <Button
                size="sm"
                variant="primary"
                loading={busy === "new"}
                disabled={busy !== null}
                onClick={() =>
                  void run("new", async () => {
                    try {
                      await host.newLocalFolder();
                      await host.showLayer({ screen: "firstRun", mode: "owner" });
                    } catch {
                      failed();
                    }
                  })
                }
              >
                {t("desktop.here.newDatabase")}
              </Button>
            </>
          }
        />
      </div>
    </>
  );
}

/** The way on when this computer can't run the server: the first run, to pick another. */
function OtherServer() {
  const { t } = useTranslation();
  const host = useHost();
  const failed = useFailed();
  return (
    <Button
      size="sm"
      variant="primary"
      onClick={() => void host.showLayer({ screen: "firstRun", mode: "servers" }).catch(failed)}
    >
      {t("desktop.cover.otherServer")}
    </Button>
  );
}

/**
 * What the head says of the server: by its phase, and while it runs by who reaches it (`ok`: people do, `local`: only
 * this computer, `stuck`: reach is on but something keeps people from it now).
 */
type HeadKind = "ok" | "local" | "stuck" | "busy" | "stopped" | "failing";

function headKind(local: LocalServerStatus, stuck: boolean): HeadKind {
  if (local.oldProcessor) return "failing";
  switch (local.phase) {
    case "running":
      return !local.reach ? "local" : stuck ? "stuck" : "ok";
    case "starting":
    case "updating":
    case "restarting":
      return "busy";
    case "failing":
    case "foreign":
      return "failing";
    default:
      return "stopped";
  }
}

/** This computer's screen in the portrait: lit while the server runs, dimmed while it starts, dark while it's stopped. */
const SCREEN: Record<HeadKind, ComputerState> = {
  ok: "online",
  local: "online",
  stuck: "online",
  busy: "paused",
  stopped: "offline",
  failing: "offline",
};

/** The server's state as the head's title, in words (never a pill or a coloured dot). */
function headTitle(t: ReturnType<typeof useTranslation>["t"], kind: HeadKind, local: LocalServerStatus, lang: string) {
  switch (kind) {
    case "ok":
      return t("desktop.server.running");
    case "local":
      return t("desktop.settings.server.headLocal");
    case "stuck":
      return t("desktop.settings.server.headStuck");
    case "busy":
      return t(`desktop.server.${local.phase as "starting" | "updating" | "restarting"}`);
    case "failing":
      return t(local.oldProcessor ? "desktop.oldProcessor.title" : "desktop.server.failing");
    default:
      if (!local.held) return t("desktop.server.stopped");
      return local.heldUntil
        ? t("desktop.server.stoppedUntil", { time: clock(new Date(local.heldUntil).toISOString(), lang) })
        : t("desktop.server.stoppedHeld");
  }
}

/** The address's words for what keeps people from it now, when the essentials don't carry its fix. */
const HEALTH_LINE = {
  approve: "desktop.settings.essentials.reachApprove",
  down: "desktop.settings.essentials.reachDown",
  address: "desktop.settings.essentials.reachAddress",
} as const;

function Running({ local, ctx }: { local: LocalServerStatus; ctx: SettingsContext }) {
  const { t, i18n } = useTranslation();
  const host = useHost();
  const failed = useFailed();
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
  const reachItem = ctx.essentials.list.find((e) => e.id === "reach");
  // How people get here, being chosen again under the head (Change).
  const [choosing, setChoosing] = useState(false);
  const fixCtx: FixContext = {
    local,
    reach,
    mac: null,
    reread: ctx.essentials.reread,
    chooseReach: () => setChoosing(true),
  };
  // The Overview's Turn on lands here on reach: while it's off the picker shows already, and while it's on it opens.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when a route asks for reach
  useEffect(() => {
    if (ctx.focus === "reach" && local.reach) setChoosing(true);
  }, [ctx.focus]);

  const noPassword = useNoPassword(address, running);

  const act = (what: NonNullable<typeof busy>, action: () => Promise<unknown>) =>
    run(what, () => action().catch(() => toast(t("desktop.common.error"), "alert")));
  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast(t("desktop.common.copied"), "copy");
    } catch {
      toast(t("desktop.common.error"), "alert");
    }
  };

  // Reach on, but what keeps people from it now (HTTPS waiting, Tailscale off here, the address down) is said instead.
  const trouble = local.reach && reachItem?.state === "off" ? reachItem : null;
  // While reach is on but kept from people, the phone's code and the team's way in lead nowhere: only the head says it.
  const reachStuck =
    !!trouble ||
    (local.reach &&
      (local.reachDown ||
        local.reachHealth === "down" ||
        local.reachHealth === "address" ||
        local.reachHealth === "approve"));
  const tailscale = local.way?.kind !== "address";
  // The address for people: the app's own word for it, else the one the person gave.
  const peopleUrl = local.publicUrl ?? (local.way?.kind === "address" ? local.way.url : null);
  const kind = headKind(local, reachStuck);
  const stuckLine =
    kind === "stuck"
      ? ((trouble && essentialLine(t, trouble, local)) ??
        (local.reachHealth in HEALTH_LINE
          ? t(HEALTH_LINE[local.reachHealth as keyof typeof HEALTH_LINE])
          : t("desktop.settings.essentials.reachDown")))
      : null;
  const change = (
    <Button
      variant="link"
      disabled={!running || reach.reaching}
      onClick={() => {
        reach.clear();
        setChoosing(true);
      }}
    >
      {t("desktop.settings.server.changeWay")}
    </Button>
  );
  const line: ReactNode = {
    ok: (
      <>
        {t(tailscale ? "desktop.settings.server.wayTailscaleLine" : "desktop.settings.server.wayAddressLine")} {change}
      </>
    ),
    local: t("desktop.settings.server.localLine"),
    stuck: (
      <>
        <span className="dk-sx__warn">{stuckLine}</span> {change}
      </>
    ),
    busy: null,
    stopped: t("desktop.server.stoppedBody"),
    failing: t(local.oldProcessor ? "desktop.oldProcessor.server" : "desktop.settings.server.failingLine"),
  }[kind];
  const start = (
    <Button
      size="sm"
      variant="primary"
      icon="play"
      loading={busy === "start"}
      onClick={() => void act("start", () => host.startLocalServer())}
    >
      {t("desktop.server.start")}
    </Button>
  );
  const actions: ReactNode = {
    ok: peopleUrl && (
      <Button size="sm" icon="copy" onClick={() => void copyText(peopleUrl)}>
        {t("desktop.settings.server.copyAddress")}
      </Button>
    ),
    local: null,
    stuck: trouble?.fix && <FixButton fix={trouble.fix} ctx={fixCtx} primary />,
    busy: null,
    stopped: start,
    failing: local.oldProcessor ? (
      <OtherServer />
    ) : (
      <>
        {/* Why it didn't start is in its logs. */}
        <Button size="sm" icon="drive" onClick={() => void host.revealFolder(logsFolder(local.dir)).catch(failed)}>
          {t("desktop.server.showLogs")}
        </Button>
        {start}
      </>
    ),
  }[kind];
  // Off and running, the picker is the way on, shown at once; on, Change opens it again.
  const chooser =
    running && (!local.reach || choosing) ? (
      <ReachChooser
        local={local}
        control={reach}
        apply={local.reach ? t("desktop.settings.server.useWay") : t("desktop.settings.server.turnOnReach")}
        done={() => setChoosing(false)}
        cancel={local.reach}
      />
    ) : null;

  return (
    <>
      <PageHead
        action={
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
            <CopyDetails as="item" />
            {local.reach && (
              <MenuItem icon="globe" danger disabled={reach.reaching} onSelect={reach.askOff}>
                {t("desktop.settings.server.reachOffItem")}
              </MenuItem>
            )}
            <MenuItem icon="power" danger onSelect={() => setStopping(true)}>
              {t("desktop.server.stopForget")}
            </MenuItem>
            {erase.item}
          </MoreMenu>
        }
      />

      <div className="dk-group" data-focus="reach">
        <ServerHead
          screen={SCREEN[kind]}
          title={headTitle(t, kind, local, i18n.language)}
          address={running && local.reach && peopleUrl ? hostOf(peopleUrl) : null}
          line={line}
          actions={actions}
        />
        {chooser}
        <ReachRows control={reach} port={local.port} choosing={choosing || !local.reach} />
      </div>

      {kind === "ok" && (
        <div className="dk-group" data-focus="devices">
          <Devices
            tailscale={tailscale}
            org={ctx.org}
            siteGo={ctx.siteGo}
            noPassword={noPassword}
            copyText={(text) => void copyText(text)}
          />
        </div>
      )}

      <div className="dk-group" data-focus="backups">
        <Backups
          local={local}
          up={up}
          busy={busy}
          act={act}
          onRestore={setRestoring}
          first={!chooser && kind !== "failing" && !(kind === "stuck" && trouble?.fix)}
        />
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
            options={local.backups.files.map((f) => ({
              value: f.path,
              label: t("desktop.server.backupOf", { time: clock(new Date(f.at).toISOString(), i18n.language) }),
            }))}
          />
        </DialogBody>
        <DialogFooter bar>
          <Button onClick={() => setRestoring(null)} disabled={busy === "restore"}>
            {t("desktop.common.cancel")}
          </Button>
          <Button
            variant="danger"
            loading={busy === "restore"}
            onClick={() =>
              restoring &&
              void run("restore", async () => {
                try {
                  await host.restoreLocalServer(restoring);
                  const at = local.backups.files.find((f) => f.path === restoring)?.at;
                  toast(
                    t("desktop.server.restored", { time: at ? clock(new Date(at).toISOString(), i18n.language) : "" }),
                    "check",
                  );
                } catch (e) {
                  toast(
                    t(e === "start" ? "desktop.server.restoreFailed" : "desktop.server.restoreUnreadable"),
                    "alert",
                  );
                } finally {
                  setRestoring(null);
                }
              })
            }
          >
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
 * The page's head: this computer's portrait, whose screen says whether the server runs, beside its state in words and
 * the address for people (two lines at most beside a picture, as Overview's), then one line on how they get there with
 * its actions, beside it while it fits on one line, else under it.
 */
function ServerHead({
  screen,
  title,
  address,
  line,
  actions,
}: {
  screen: ComputerState;
  title: string;
  address?: string | null;
  line?: ReactNode;
  actions?: ReactNode;
}) {
  const shape = useThisComputerShape();
  return (
    <div className="dk-sx__top">
      <div className="dk-sx__head">
        <ComputerPortrait className="dk-sx__portrait" kind={shape} state={screen} size={96} />
        <div className="dk-sx__headtext">
          <h2>
            <span>{title}</span>
          </h2>
          {address && <p className="dk-sx__address">{address}</p>}
        </div>
      </div>
      {(line || actions) && (
        <div className="dk-sx__more ac-actline ac-actline--middle">
          {line && <p className="dk-sx__headline">{line}</p>}
          {actions && <div className="ac-acts">{actions}</div>}
        </div>
      )}
    </div>
  );
}

type DeviceTab = "phone" | "computer" | "team";

/**
 * "Use on another device", one tab each: the phone's QR code, another computer's code and link (each tab its own
 * one-time sign-in: one traded on the phone leaves the computer's code standing), and someone from the team (invited to
 * the workspace, and given this computer in Tailscale).
 */
function Devices({
  tailscale,
  org,
  siteGo,
  noPassword,
  copyText,
}: {
  tailscale: boolean;
  org: string | null;
  siteGo: (path: string) => void;
  noPassword: boolean;
  copyText: (text: string) => void;
}) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<DeviceTab>("phone");
  const phone = useSignIn(tab === "phone");
  const computer = useSignIn(tab === "computer");
  return (
    <Section title={t("desktop.settings.server.devices")}>
      <Tabs
        value={tab}
        onValueChange={setTab}
        label={t("desktop.settings.server.devices")}
        variant="segmented"
        items={[
          { value: "phone", label: t("desktop.settings.server.tabPhone") },
          { value: "computer", label: t("desktop.settings.server.tabComputer") },
          { value: "team", label: t("desktop.settings.server.tabTeam") },
        ]}
      >
        <TabPanel value="phone">
          <PhonePanel signIn={phone} tailscale={tailscale} />
        </TabPanel>
        <TabPanel value="computer">
          <ComputerPanel
            signIn={computer}
            tailscale={tailscale}
            copyText={copyText}
            password={noPassword ? () => siteGo("/?open=password") : null}
          />
        </TabPanel>
        <TabPanel value="team">
          <TeamPanel tailscale={tailscale} org={org} siteGo={siteGo} />
        </TabPanel>
      </Tabs>
    </Section>
  );
}

/** Why a sign-in didn't come: its window isn't signed in there, nobody reaches the server, the hour's limit, or else. */
type SignInProblem = "signed_out" | "not_served" | "too_many" | "failed";

const problemOf = (e: unknown): SignInProblem =>
  e === "signed_out" || e === "not_served" || e === "too_many" ? e : "failed";

/** A new sign-in this long before the one on screen runs out, so a scan or a typed code never meets an old one. */
const RENEW_BEFORE_MS = 20_000;
/** Never asked again sooner than this. */
const MIN_WAIT_MS = 10_000;
/** After a sign-in didn't come (signed out, the hour's limit), asked again this often while it shows. */
const RETRY_MS = 30_000;

interface ShownSignIn {
  link: PhoneLink | null;
  /** When it runs out by this computer's clock, counted from its arrival: the server's clock may differ. */
  endsAt: number;
  problem: SignInProblem | null;
  retry: () => void;
}

/**
 * A tab's one-time sign-in: made when the tab first shows, kept while another tab shows (a switch back makes none, which
 * the server's hourly limit counts), made again before it runs out while it shows, and none made while the window is
 * out of sight (one that ran low meanwhile is made again on return).
 */
function useSignIn(shown: boolean): ShownSignIn {
  const host = useHost();
  const [made, setMade] = useState<{ link: PhoneLink; endsAt: number } | null>(null);
  const [problem, setProblem] = useState<SignInProblem | null>(null);
  const [round, setRound] = useState(0);
  const current = useRef(made);
  current.current = made;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `round` asks again
  useEffect(() => {
    if (!shown) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const later = (ms: number) => {
      clearTimeout(timer);
      if (!document.hidden) timer = setTimeout(ask, Math.max(MIN_WAIT_MS, ms));
    };
    const ask = () => {
      clearTimeout(timer);
      void host.phoneLink().then(
        (link) => {
          if (!live) return;
          const next = { link, endsAt: Date.now() + link.expiresIn * 1000 };
          setMade(next);
          setProblem(null);
          later(next.endsAt - RENEW_BEFORE_MS - Date.now());
        },
        (e) => {
          if (!live) return;
          setMade(null);
          setProblem(problemOf(e));
          later(RETRY_MS);
        },
      );
    };
    const fresh = () => {
      const kept = current.current;
      if (kept && kept.endsAt - RENEW_BEFORE_MS > Date.now()) later(kept.endsAt - RENEW_BEFORE_MS - Date.now());
      else ask();
    };
    const sight = () => (document.hidden ? clearTimeout(timer) : fresh());
    fresh();
    document.addEventListener("visibilitychange", sight);
    return () => {
      live = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", sight);
    };
  }, [shown, host, round]);
  return { link: made?.link ?? null, endsAt: made?.endsAt ?? 0, problem, retry: () => setRound((n) => n + 1) };
}

/** The time now, again every second while `on`: how long a code still works, ticking. */
function useSecond(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [on]);
  return now;
}

/** Why there's no code to show, with Try again where trying again can help. */
function SignInProblemLine({ signIn }: { signIn: ShownSignIn }) {
  const { t } = useTranslation();
  if (!signIn.problem) return null;
  const words = {
    signed_out: t("desktop.settings.server.phoneSignedOut"),
    not_served: t("desktop.server.phoneOff"),
    too_many: t("desktop.settings.server.tooMany"),
    failed: t("desktop.settings.server.signInFailed"),
  }[signIn.problem];
  return (
    <p className="dk-sx__note" role="alert">
      <span className="dk-sx__warn">{words}</span>{" "}
      {signIn.problem === "failed" && (
        <Button variant="link" onClick={signIn.retry}>
          {t("desktop.common.retry")}
        </Button>
      )}
    </p>
  );
}

/**
 * The phone: the QR code (dark on white in both themes, which cameras read best), then the steps: the app from its
 * store (Google Play everywhere; this server, the person's own, has no iPhone app yet, so the App Store shows turned
 * off and marked Soon), Tailscale with the same account where people come through it, and the camera.
 */
function PhonePanel({ signIn, tailscale }: { signIn: ShownSignIn; tailscale: boolean }) {
  const { t } = useTranslation();
  const host = useHost();
  const failed = useFailed();
  const now = useSecond(signIn.link !== null);
  const stores = phoneStores(false);
  const left = elapsedClock(signIn.endsAt - now);
  return (
    <div className="dk-sx__device">
      <span className="dk-sx__qr" data-state={signIn.link ? "ready" : signIn.problem ? "failed" : "loading"}>
        {signIn.link ? (
          <QrCode text={signIn.link.link} label={t("desktop.settings.server.qrLabel")} />
        ) : signIn.problem ? (
          <Icon name="alert" size={20} />
        ) : (
          <PixelSpinner size={16} />
        )}
      </span>
      <div className="dk-sx__devicetext">
        <ol className="dk-sx__steps">
          <li>
            <span>{t("desktop.settings.server.phoneApp")}</span>
            <span className="ac-acts dk-sx__stores">
              {!stores.some((s) => s.mark === "apple") && (
                <Button size="sm" disabled>
                  <ProviderLogo id="apple" size="xs" />
                  {t("desktop.settings.server.appStore")}
                  <Chip>{t("common.soon")}</Chip>
                </Button>
              )}
              {stores.map((s) => (
                <Button key={s.id} size="sm" onClick={() => void host.openExternal(s.href).catch(failed)}>
                  <ProviderLogo id={s.mark} size="xs" />
                  {t(s.mark === "apple" ? "desktop.settings.server.appStore" : "desktop.settings.server.googlePlay")}
                </Button>
              ))}
            </span>
          </li>
          {tailscale && (
            <li>
              <span>{t("desktop.settings.server.phoneTailscale")}</span>
            </li>
          )}
          <li>
            <span>{t("desktop.settings.server.phoneScan")}</span>
          </li>
        </ol>
        {signIn.link && <p className="dk-sx__note">{t("desktop.settings.server.scanNote", { time: left })}</p>}
        <SignInProblemLine signIn={signIn} />
      </div>
    </div>
  );
}

/**
 * Another computer: the code to type at "Have a code?" on this server's sign-in page there (the desktop app there loads
 * the same page), its steps, and the link that signs a browser in, to copy. A server older than the code shows the link
 * alone. An account with no password is offered one, for signing in there later without a code.
 */
function ComputerPanel({
  signIn,
  tailscale,
  copyText,
  password,
}: {
  signIn: ShownSignIn;
  tailscale: boolean;
  copyText: (text: string) => void;
  password: (() => void) | null;
}) {
  const { t } = useTranslation();
  const now = useSecond(signIn.link !== null);
  const link = signIn.link;
  const left = elapsedClock(signIn.endsAt - now);
  return (
    <div className="dk-sx__device dk-sx__device--computer">
      {link?.code ? (
        <div className="dk-sx__codebox">
          <span className="dk-sx__codelabel">{t("desktop.settings.server.codeLabel", { time: left })}</span>
          <span className="dk-sx__code">
            <span>{link.code}</span>
            <Button size="sm" icon="copy" onClick={() => link.code && copyText(link.code)}>
              {t("desktop.common.copy")}
            </Button>
          </span>
        </div>
      ) : (
        !link && !signIn.problem && <PixelSpinner size={16} />
      )}
      <SignInProblemLine signIn={signIn} />
      {link && (
        <>
          <ol className="dk-sx__steps">
            {tailscale && (
              <li>
                <span>{t("desktop.settings.server.computerTailscale")}</span>
              </li>
            )}
            <li>
              <span>
                <Trans
                  i18nKey="desktop.settings.server.computerOpen"
                  values={{ server: hostOf(link.server) }}
                  components={{ b: <b /> }}
                />
              </span>
            </li>
            <li>
              <span>
                {link.code ? (
                  <Trans i18nKey="desktop.settings.server.computerCode" components={{ b: <b /> }} />
                ) : (
                  t("desktop.settings.server.computerLink")
                )}
              </span>
            </li>
          </ol>
          <p className="dk-sx__note">
            {t("desktop.settings.server.codeNote")}{" "}
            <Button variant="link" onClick={() => copyText(link.signIn)}>
              {t("desktop.settings.server.copyLink")}
            </Button>
          </p>
        </>
      )}
      {password && (
        <p className="dk-sx__note">
          {t("desktop.server.noPassword")}{" "}
          <Button variant="link" onClick={password}>
            {t("desktop.server.addPassword")}
          </Button>
        </p>
      )}
    </div>
  );
}

/**
 * Someone from the team: invited to the workspace (its invite page, in the window), and given this computer in
 * Tailscale (its admin page) where people come through it. Through the person's address, the invite alone.
 */
function TeamPanel({
  tailscale,
  org,
  siteGo,
}: {
  tailscale: boolean;
  org: string | null;
  siteGo: (path: string) => void;
}) {
  const { t } = useTranslation();
  const host = useHost();
  const failed = useFailed();
  return (
    <>
      <SettingRow
        title={t("desktop.settings.server.teamInvite")}
        status={t(tailscale ? "desktop.settings.server.teamInviteSub" : "desktop.settings.server.teamAddressSub")}
      >
        {org && (
          <Button size="sm" icon="personAdd" onClick={() => siteGo(`/org/${encodeURIComponent(org)}/settings/invites`)}>
            {t("desktop.settings.server.inviteButton")}
          </Button>
        )}
      </SettingRow>
      {tailscale && (
        <SettingRow title={t("desktop.settings.server.teamShare")} status={t("desktop.settings.server.teamShareSub")}>
          <Button size="sm" icon="external" onClick={() => void host.openTailscale("admin").catch(failed)}>
            {t("desktop.settings.server.share")}
          </Button>
        </SettingRow>
      )}
    </>
  );
}

/**
 * Its backups: every night (its switch; Back up now, Restore and Show in Finder in its ⋯, Back up again on the row when
 * the last one failed) and a copy outside this computer (a folder of the person's, a USB drive or a cloud folder).
 */
function Backups({
  local,
  up,
  busy,
  act,
  onRestore,
  first,
}: {
  local: LocalServerStatus;
  up: boolean;
  busy: string | null;
  act: (what: "backup", action: () => Promise<unknown>) => unknown;
  onRestore: (file: string | null) => void;
  /** Nothing above it needs the person: Back up again is the page's one filled button. */
  first: boolean;
}) {
  const { t, i18n } = useTranslation();
  const host = useHost();
  const failed = useFailed();
  const toast = useToast();
  const { backups } = local;
  const lastBackup = backups.files[0];
  const nightlyAt = clock(nightAt().toISOString(), i18n.language, nightAt());
  const setBackups = (nightly: boolean, copyTo: string | null) =>
    void host.setLocalBackups(nightly, copyTo).catch(() => toast(t("desktop.common.error"), "alert"));
  const chooseCopyTo = async () => {
    const dir = await host.pickFolder().catch(() => null);
    if (dir) setBackups(backups.nightly, dir);
  };
  const backupNow = () =>
    void act("backup", async () => {
      const file = await host.backupLocalServer();
      toast(t("desktop.server.backedUp", { file: shortPath(file) }), "check");
    });
  return (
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
          ) : lastBackup ? (
            t("desktop.settings.server.lastBackup", {
              time: clock(new Date(lastBackup.at).toISOString(), i18n.language),
            })
          ) : (
            t("desktop.server.noBackup")
          )
        }
      >
        {/* The last one failed: backing up again is the row's button; otherwise it waits in the ⋯. */}
        {backups.problem === "backup" && (
          <Button
            size="sm"
            variant={first ? "primary" : "default"}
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
            onSelect={() => onRestore(lastBackup?.path ?? null)}
          >
            {t("desktop.server.restore")}
          </MenuItem>
          <MenuItem
            icon="drive"
            onSelect={() => void host.revealFolder(lastBackup ? backupsFolder(local.dir) : local.dir).catch(failed)}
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
        title={t("desktop.settings.server.copyOutside")}
        status={
          backups.problem === "copy" ? (
            <span className="dk-sx__warn">{t("desktop.server.copyFailed")}</span>
          ) : backups.copyTo ? (
            <span className="dk-path">{folderLabel(backups.copyTo)}</span>
          ) : (
            t("desktop.settings.server.copyOutsideSub")
          )
        }
      >
        {backups.copyTo && (
          <Button size="sm" onClick={() => setBackups(backups.nightly, null)}>
            {t("desktop.server.copyToStop")}
          </Button>
        )}
        <Button size="sm" onClick={() => void chooseCopyTo()}>
          {t(backups.copyTo ? "desktop.server.change" : "desktop.settings.server.chooseFolder")}
        </Button>
      </SettingRow>
    </Section>
  );
}

/** agentes.chat on this computer, no longer starting with the app: its data stays, Start brings it back. */
function StoppedHere({ local }: { local: LocalServerStatus }) {
  const { t } = useTranslation();
  const host = useHost();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const erase = useEraseHere(local, busy);
  return (
    <>
      <PageHead action={<MoreMenu>{erase.item}</MoreMenu>} />
      <ServerHead
        screen="offline"
        title={t(local.oldProcessor ? "desktop.oldProcessor.title" : "desktop.server.stopped")}
        line={
          local.oldProcessor
            ? t("desktop.oldProcessor.server")
            : t("desktop.server.notHere", { path: shortPath(local.dir) })
        }
        actions={
          local.oldProcessor ? (
            <OtherServer />
          ) : (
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
              {t("desktop.server.start")}
            </Button>
          )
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
