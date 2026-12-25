import { type ComputerDevice, codingApps, type DeviceJoinRequest, useMachines, useMe } from "@agenteschat/client";
import { ORCA_SITE, type OrcaSetup, orcaNeedText, orcaSetup } from "@agenteschat/client/lib/coding-store";
import { LINK_POLL_MS, linkPhase, myComputersHere, newComputerOf } from "@agenteschat/client/lib/devices";
import { isHandheld, platformOf } from "@agenteschat/client/lib/machines";
import { can } from "@agenteschat/client/lib/permissions";
import { appPairsWith, pairLink, plainHttpServer } from "@agenteschat/client/lib/server";
import { compareVersions } from "@agenteschat/client/lib/versions";
import {
  Button,
  Dialog,
  DialogBody,
  DialogFooter,
  GroupHeading,
  Icon,
  InfoHint,
  type OptionLinkItem,
  OptionLinks,
  PixelSpinner,
  ProviderLogo,
  Segmented,
  useNow,
} from "@agenteschat/ui";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { HelpLink } from "@/components/HelpLink";
import { DownloadWithGuide } from "@/components/install/guide";
import { CommandBlock } from "@/components/machine-bits";
import { useOrg } from "@/components/org-context";
import { OpenThisMacButton, ThisMacButton, useAgentsHere, useThisMac } from "@/components/ThisMac";
import { desktopVersion, inDesktopApp } from "@/lib/desktop";
import { publicOrigin } from "@/lib/public-origin";
import { BrowserFlow } from "./BrowserDevice";
import { AndroidFlow, IphoneFlow } from "./ConnectPhone";
import { Joined, JoinRequestForm } from "./dialogs";
import { FlowFooter, type FlowProps } from "./flow";
import { DevicePortrait } from "./parts";
import { useConnectLink, useDevices, useLinkState } from "./queries";
import { ComputerShareSwitch } from "./ShareSwitch";
import { MachineToolButton, useToolOneClick } from "./ToolOneClick";

export type ConnectStep = "choose" | "this" | "server" | "computer" | "link" | "android" | "iphone" | "browser";
/** Which flow the dialog opens on, and the computer a phone flow starts with. */
export interface ConnectStart {
  step: ConnectStep;
  hostId?: string | null;
  /** A service that needs a computer can supply its prerequisites and skip unrelated device types. */
  computerSetup?: string;
  /** Connecting Orca: a computer already connected shows what it still needs, and the dialog ends once Orca is there. */
  orca?: boolean;
}

/**
 * "Connect a device": a chooser (this computer, another computer, a server, an Android phone, an iPhone), then each
 * flow in place. Back goes to the chooser when the dialog started there; the × and Cancel always close it.
 */
export function ConnectDialog({ start, onClose }: { start: ConnectStart | null; onClose: () => void }) {
  const { t } = useTranslation();
  const [step, setStep] = useState<ConnectStep>(start?.step ?? "choose");
  const [title, setTitle] = useState<ReactNode>(null);
  // Another computer whose system has no app build: its one line, on that system's tab.
  const [lineShell, setLineShell] = useState<"unix" | "windows" | undefined>(undefined);
  useEffect(() => {
    if (!start) return;
    setStep(start.step);
    setOther(false);
  }, [start]);
  const computerSetup = start?.computerSetup;
  const orca = useOrcaSetup(!!start?.orca);
  // Orca on another computer than the ones connected.
  const [other, setOther] = useState(false);
  const choosing = step === "choose";
  const orcaReady = choosing && orca.ready !== undefined;
  const orcaSteps = choosing && !orcaReady && !other && orca.waiting.length > 0;
  const fromChooser = start?.step === "choose";
  const back = fromChooser ? () => setStep("choose") : undefined;
  // A computer just connected for Orca goes back to what it still needs there.
  const onDone =
    start?.orca && fromChooser
      ? () => {
          setOther(false);
          setStep("choose");
        }
      : onClose;
  const flowProps = { onClose, onDone, onBack: back, setTitle };
  const toLine = (shell?: "unix" | "windows") => {
    setLineShell(shell);
    setStep("link");
  };
  return (
    <Dialog
      open={start !== null}
      onOpenChange={(o) => !o && onClose()}
      title={
        orcaReady
          ? t("coding.orcaReady")
          : orcaSteps
            ? t("connectors.connectName", { name: codingApps.orca.label })
            : choosing
              ? t(computerSetup ? "devices.connectComputer" : "devices.connect")
              : (title ?? t("devices.connect"))
      }
      description={choosing && !orcaReady && !orcaSteps ? computerSetup : undefined}
      leading={step === "choose" ? undefined : <FlowMark step={step} />}
      closeLabel={t("common.close")}
    >
      {start !== null &&
        (orcaReady ? (
          <OrcaReady name={orca.ready?.name ?? ""} onClose={onClose} />
        ) : orcaSteps ? (
          <OrcaSteps waiting={orca.waiting} onOther={() => setOther(true)} onClose={onClose} />
        ) : choosing ? (
          <Chooser onPick={setStep} onClose={onClose} computersOnly={!!computerSetup} orca={!!start.orca} />
        ) : step === "this" ? (
          <LinkFlow
            key={step}
            kind="computer"
            viaApp
            onLine={toLine}
            onServer={() => setStep("server")}
            {...flowProps}
          />
        ) : step === "server" || step === "link" ? (
          // Its own instance per step: a line's system tab starts from where it came from.
          <LinkFlow key={step} kind={step === "server" ? "server" : "computer"} shell={lineShell} {...flowProps} />
        ) : step === "computer" ? (
          <ComputerFlow {...flowProps} onLine={toLine} />
        ) : step === "browser" ? (
          <BrowserFlow {...flowProps} />
        ) : step === "android" ? (
          <AndroidFlow {...flowProps} hostId={start.hostId ?? null} onConnectComputer={() => setStep("choose")} />
        ) : (
          <IphoneFlow {...flowProps} hostId={start.hostId ?? null} onConnectComputer={() => setStep("choose")} />
        ))}
    </Dialog>
  );
}

/**
 * Connecting Orca, live: the computers that still need something, and the one that became ready since the dialog opened
 * (one that already was is no news: the person is here to connect another).
 */
function useOrcaSetup(on: boolean): { waiting: OrcaSetup["waiting"]; ready: ComputerDevice | undefined } {
  const { org, me } = useOrg();
  const devices = useDevices(org.id, on && LINK_POLL_MS, on).data?.devices;
  const here = useThisMac(org.id).data?.machineId;
  const { waiting, ready } = orcaSetup((on && devices) || [], me.user.id, here);
  const before = useRef<Set<string> | null>(null);
  if (!on) before.current = null;
  else if (!before.current && devices) before.current = new Set(ready.map((d) => d.id));
  return { waiting, ready: ready.find((d) => before.current && !before.current.has(d.id)) };
}

function OrcaReady({ name, onClose }: { name: string; onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <>
      <DialogBody>
        <p className="ac-iconline" role="status">
          <Icon name="check" size={14} />
          <span>{t("devices.computer.connected", { name })}</span>
        </p>
        <p className="muted">{t("coding.storeAfter")}</p>
      </DialogBody>
      <DialogFooter>
        <Button variant="primary" onClick={onClose}>
          {t("devices.done")}
        </Button>
      </DialogFooter>
    </>
  );
}

/** The first desktop app whose runner finds Orca inside `Orca.app`, before it is registered in Orca's settings. */
const FINDS_ORCA = "0.9.22";

/**
 * Connecting Orca with a computer already connected: what it still needs, one click each, and it ends by itself. The
 * computer the person is on stands alone; without one, all of theirs. No folder is asked for: Orca has its own projects.
 */
function OrcaSteps({
  waiting,
  onOther,
  onClose,
}: {
  waiting: OrcaSetup["waiting"];
  onOther: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const here = useThisMac(org.id).data?.machineId;
  const mine = waiting.filter((row) => row.device.id === here);
  return (
    <>
      <DialogBody>
        <div className="ac-optlist">
          {(mine.length > 0 ? mine : waiting).map((row) => (
            <OrcaRow key={row.device.id} here={row.device.id === here} {...row} />
          ))}
        </div>
      </DialogBody>
      <DialogFooter
        note={
          <Button variant="link" onClick={onOther}>
            {t("devices.computer.title")}
          </Button>
        }
      >
        <Button onClick={onClose}>{t("common.cancel")}</Button>
      </DialogFooter>
    </>
  );
}

function OrcaRow({ device, need, here }: OrcaSetup["waiting"][number] & { here: boolean }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const machine = useMachines(org.id).data?.find((m) => m.id === device.id);
  const oneClick = useToolOneClick(machine);
  const version = here ? desktopVersion() : null;
  // This app can't see an Orca that is there: updating it is the only step.
  const behind = need === "app" && version !== null && compareVersions(version, FINDS_ORCA) < 0;
  return (
    <div className="ac-optrow ac-optrow--lead dv-need">
      <span className="ac-optrow__lead">
        <DevicePortrait device={device} />
      </span>
      <span className="ac-optrow__text">
        <span className="ac-optrow__title">{device.name}</span>
        <span className="ac-optrow__desc" role="status">
          {behind ? t("coding.orcaNeed.update") : orcaNeedText(t, { device, need })}
        </span>
        <span className="dv-need__act">
          {need === "commands" ? (
            // In the app on that very computer its Folders and tools turn commands on at any app version.
            here && oneClick?.kind !== "allow" ? (
              <OpenThisMacButton section="folders" focus="tools">
                {t("machines.thisMac.openTools")}
              </OpenThisMacButton>
            ) : (
              machine && <MachineToolButton machine={machine} tool="commands" label={t("coding.orcaAllow")} />
            )
          ) : behind ? (
            <OpenThisMacButton section="overview" focus="updates">
              {t("machines.thisMac.update")}
            </OpenThisMacButton>
          ) : need === "app" && device.os === "darwin" ? (
            <Button asChild size="sm" variant="primary" icon="download">
              <a href={ORCA_SITE} target="_blank" rel="noopener noreferrer">
                {t("coding.orcaGet")}
              </a>
            </Button>
          ) : null}
        </span>
      </span>
    </div>
  );
}

const systemMark = (platform: ReturnType<typeof platformOf>) => (platform === "mac" ? "apple" : platform);

function FlowMark({ step }: { step: ConnectStep }) {
  if (step === "this")
    return <ProviderLogo id={systemMark(platformOf(navigator.userAgent))} size="sm" className="dv-tile" />;
  if (step === "computer" || step === "link" || step === "browser")
    return (
      <span className="ac-brand ac-brand--sm ac-brand--mono" aria-hidden="true">
        <Icon name={step === "browser" ? "globe" : "computer"} size={16} />
      </span>
    );
  const id = step === "android" ? "android" : step === "iphone" ? "apple" : "linux";
  // A server's flow shows Tux; another computer's, our own computer icon.
  return <ProviderLogo id={id} size="sm" className="dv-tile" />;
}

const thisLabel = (platform: ReturnType<typeof platformOf>) =>
  platform === "mac"
    ? "devices.choose.thisMac"
    : platform === "windows"
      ? "devices.choose.thisPc"
      : "devices.choose.thisComputer";

function Chooser({
  onPick,
  onClose,
  computersOnly,
  orca,
}: {
  onPick: (step: ConnectStep) => void;
  onClose: () => void;
  computersOnly: boolean;
  orca: boolean;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const platform = platformOf(navigator.userAgent);
  const agentsHere = useAgentsHere();
  const supportsBrowsers = useDevices(org.id).data?.browsers !== undefined;
  const here = useThisMac(org.id).data;
  // Connecting Orca, this computer is no choice once connected (it had its own step), nor a Windows PC, where Orca can't
  // be used.
  const thisRow = inDesktopApp() && agentsHere && !(orca && (here || platform === "windows"));
  const option = (step: ConnectStep, mark: ReactNode, title: string, line: ReactNode): OptionLinkItem => ({
    value: step,
    leading: mark,
    title,
    description: line,
    onSelect: () => onPick(step),
  });
  const thisMark = <ProviderLogo id={systemMark(platform)} size="sm" className="dv-tile" />;
  // Inside the desktop app that may host agents, one click (below). In a browser, the app on this computer through
  // a link, where the app takes one; a phone's browser has no computer to connect. Elsewhere (an app that runs this
  // server, plain http, a server on this computer) only the one line.
  const thisStep: ConnectStep | null = inDesktopApp()
    ? "link"
    : isHandheld(navigator.userAgent)
      ? null
      : appPairsWith(publicOrigin())
        ? "this"
        : "link";
  return (
    <>
      <DialogBody>
        <section aria-labelledby="dv-ch-computers">
          <GroupHeading level={3} id="dv-ch-computers" title={t("devices.choose.computers")} />
          <div className="ac-optlist">
            {thisRow && (
              <div className="ac-optrow ac-optrow--lead dv-wide">
                <span className="ac-optrow__lead">{thisMark}</span>
                <span className="ac-optrow__text">
                  <span className="ac-optrow__title">{t(thisLabel(platform))}</span>
                  <span className="ac-optrow__desc">
                    {t(here ? "devices.choose.thisConnected" : "devices.choose.thisLine")}
                  </span>
                </span>
                {here?.machineId ? (
                  <Button asChild size="sm">
                    <Link
                      to="/org/$orgId/settings/devices/$deviceId"
                      params={{ orgId: org.id, deviceId: here.machineId }}
                      onClick={onClose}
                    >
                      {t("devices.link.openPage")}
                    </Link>
                  </Button>
                ) : (
                  <ThisMacButton orgId={org.id} canPair={can(org, "pair_computers")} />
                )}
              </div>
            )}
            <OptionLinks
              options={[
                ...(inDesktopApp() && agentsHere
                  ? []
                  : thisStep === "link" && plainHttpServer(publicOrigin())
                    ? [
                        option(
                          thisStep,
                          thisMark,
                          t(thisLabel(platform)),
                          <>
                            {t("devices.choose.httpLine")}{" "}
                            <HelpLink slug="install-on-a-server" section="reach">
                              {t("devices.choose.httpHow")}
                            </HelpLink>
                          </>,
                        ),
                      ]
                    : thisStep
                      ? [
                          option(
                            thisStep,
                            thisMark,
                            t(thisLabel(platform)),
                            t(thisStep === "this" ? "devices.choose.thisLine" : "devices.choose.serverLine"),
                          ),
                        ]
                      : []),
                option(
                  "computer",
                  <span className="ac-brand ac-brand--sm ac-brand--mono" aria-hidden="true">
                    <Icon name="computer" size={16} />
                  </span>,
                  t("devices.choose.other"),
                  <>
                    <span className="dv-option__logos" aria-hidden="true">
                      <ProviderLogo id="apple" size="xs" />
                      <ProviderLogo id="windows" size="xs" />
                      <ProviderLogo id="linux" size="xs" />
                    </span>{" "}
                    {t("devices.choose.otherLine")}
                  </>,
                ),
                option(
                  "server",
                  <ProviderLogo id="linux" size="sm" className="dv-tile" />,
                  t("devices.choose.server"),
                  t("devices.choose.serverLine"),
                ),
                ...(supportsBrowsers && !computersOnly
                  ? [
                      option(
                        "browser",
                        <FlowMark step="browser" />,
                        t("devices.browser.extension"),
                        t("devices.browser.line"),
                      ),
                    ]
                  : []),
              ]}
            />
          </div>
        </section>
        {!computersOnly && (
          <section aria-labelledby="dv-ch-phones">
            <GroupHeading level={3} id="dv-ch-phones" title={t("devices.choose.phones")} />
            <OptionLinks
              options={[
                option(
                  "android",
                  <ProviderLogo id="android" size="sm" className="dv-tile" />,
                  t("devices.choose.android"),
                  t("devices.choose.androidLine"),
                ),
                option(
                  "iphone",
                  <ProviderLogo id="apple" size="sm" className="dv-tile" />,
                  t("devices.choose.iphone"),
                  t("devices.choose.iphoneLine"),
                ),
              ]}
            />
          </section>
        )}
      </DialogBody>
      <DialogFooter note={<HelpLink slug="computers">{t("devices.how")}</HelpLink>}>
        <Button onClick={onClose}>{t("common.cancel")}</Button>
      </DialogFooter>
    </>
  );
}

/**
 * The person's computers while a flow waits for one (`everyMs`: the list read again that often, as the onboarding opens
 * no socket for the computer events). `found`: one of theirs that joined since the flow opened. The app pairs with its
 * own session whenever the person opens it, so a computer may join without the link this dialog made.
 */
function useMyComputers(orgId: string, everyMs?: number) {
  const myId = useMe().data?.user.id;
  const devices = useDevices(orgId, everyMs);
  const known = useRef<Set<string> | null>(null);
  // From a list read now, not the cache: a computer that joined while nothing watched isn't the new one.
  if (!known.current && devices.data && !devices.isFetching)
    known.current = new Set(devices.data.devices.map((d) => d.id));
  return {
    found: known.current ? newComputerOf(devices.data?.devices, known.current, myId) : undefined,
    here: myComputersHere(devices.data?.devices, platformOf(navigator.userAgent), myId),
  };
}

/**
 * Another computer: the desktop app on it, signed in as the person, asks before it connects, and the computer shows
 * up here as theirs by itself. Or one line for its terminal.
 */
function ComputerFlow({
  onClose,
  onDone = onClose,
  onBack,
  setTitle,
  onLine,
}: FlowProps & { onLine: (shell?: "unix" | "windows") => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const { found } = useMyComputers(org.id, LINK_POLL_MS);
  useEffect(() => setTitle(t("devices.computer.title")), [setTitle, t]);
  return (
    <>
      <DialogBody>
        <ol className="machine-pair__steps apps-steps small">
          <li>
            <span className="apps-step">
              <span>{t("devices.computer.step1")}</span>
              <DownloadWithGuide primary />
            </span>
          </li>
          <li>
            <span className="apps-step">
              <span>{t("devices.computer.step2")}</span>
            </span>
          </li>
          <li>
            <span className="apps-step">
              <span>{t("devices.computer.step3", { org: org.name })}</span>
            </span>
          </li>
        </ol>
        {found ? (
          <p className="setup-progress setup-progress--line ac-iconline" role="status">
            <Icon name="check" size={14} />
            <span>
              {t("devices.computer.connected", { name: found.name })}{" "}
              <Link
                to="/org/$orgId/settings/devices/$deviceId"
                params={{ orgId: org.id, deviceId: found.id }}
                className="ac-link"
                onClick={onClose}
              >
                {t("devices.link.openPage")}
              </Link>
            </span>
          </p>
        ) : (
          <p className="setup-progress setup-progress--line ac-iconline" role="status">
            <PixelSpinner size={14} />
            <span>{t("devices.computer.waiting")}</span>
          </p>
        )}
        {found && <ComputerShareSwitch machineId={found.id} />}
      </DialogBody>
      <FlowFooter
        onClose={onClose}
        onBack={onBack}
        note={
          <button type="button" className="ac-link ac-link--muted" onClick={() => onLine()}>
            {t("devices.computer.noApp")}
          </button>
        }
      >
        {found ? (
          <Button variant="primary" onClick={onDone}>
            {t("devices.done")}
          </Button>
        ) : undefined}
      </FlowFooter>
    </>
  );
}

/**
 * A connect link, which works once for 10 minutes: one line to paste in a computer's terminal, or (`viaApp`, this
 * computer from a browser) the desktop app here opening it, which asks the person first. Either way the computer only
 * asks to join: it shows up here, live, with its name and address, for Let it join or Refuse, then as connected. The app
 * may also connect this computer on its own (opened by hand and signed in), which ends the wait just the same.
 */
function LinkFlow({
  kind,
  shell,
  viaApp = false,
  onLine,
  onServer,
  onClose,
  onDone = onClose,
  onBack,
  setTitle,
}: FlowProps & {
  kind: "server" | "computer";
  shell?: "unix" | "windows";
  viaApp?: boolean;
  onLine?: (shell?: "unix" | "windows") => void;
  onServer?: () => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const link = useConnectLink(org.id, kind, true);
  const state = useLinkState(org.id, link.data);
  const now = useNow(link.data ? 1000 : false);
  const [tab, setTab] = useState<"unix" | "windows">(
    () => shell ?? (platformOf(navigator.userAgent) === "windows" ? "windows" : "unix"),
  );
  const [joined, setJoined] = useState<{ machineId: string; name: string; request: DeviceJoinRequest } | null>(null);
  const { found, here } = useMyComputers(org.id, viaApp ? LINK_POLL_MS : undefined);
  const phase = joined ? "joined" : link.data ? linkPhase(state.data, link.data.expiresAt, now) : "waiting";
  const request = state.data?.request;
  // Its request waits on the person here, so that comes first.
  const onItsOwn = viaApp && !joined && phase !== "asking" ? found : undefined;
  const connected = joined?.name ?? onItsOwn?.name;
  useEffect(() => {
    if (connected) setTitle(t("devices.link.joinedTitle", { name: connected }));
    else if (phase === "asking" && request) setTitle(t("devices.request.title", { name: request.name, org: org.name }));
    else if (viaApp) setTitle(t(thisLabel(platformOf(navigator.userAgent))));
    else setTitle(t(kind === "server" ? "devices.link.serverTitle" : "devices.link.computerTitle"));
  }, [connected, phase, request, kind, viaApp, org.name, setTitle, t]);

  if (joined) return <Joined joined={joined} server={kind === "server"} onClose={onClose} onDone={onDone} />;
  if (onItsOwn)
    return (
      <Joined
        joined={{ machineId: onItsOwn.id, name: onItsOwn.name, request: { ...onItsOwn, ip: "", location: null } }}
        server={false}
        onClose={onClose}
        onDone={onDone}
      />
    );
  if (phase === "asking" && request)
    return (
      <JoinRequestForm
        request={request}
        kind={kind}
        onJoined={(machineId, name) => setJoined({ machineId, name, request })}
        onDenied={() => void link.refetch()}
      />
    );
  const origin = publicOrigin();
  return (
    <>
      <DialogBody>
        {link.isError ? (
          <p className="setup-progress setup-progress--line ac-iconline" role="alert">
            <Icon name="alert" size={14} />
            <span>{t(viaApp ? "devices.thisApp.failed" : "devices.link.failed")}</span>
          </p>
        ) : viaApp ? (
          <OpenInApp
            href={link.data && phase === "waiting" ? pairLink(origin, link.data.code) : null}
            making={!link.data}
            onLine={onLine}
            connected={here.map((d) => (
              <p key={d.id} className="ac-iconline">
                <Icon name="check" size={14} />
                <span>
                  {t("devices.thisApp.already", { name: d.name })}{" "}
                  <Link
                    to="/org/$orgId/settings/devices/$deviceId"
                    params={{ orgId: org.id, deviceId: d.id }}
                    className="ac-link"
                    onClick={onClose}
                  >
                    {t("devices.link.openPage")}
                  </Link>
                </span>
              </p>
            ))}
          />
        ) : (
          <ol className="machine-pair__steps apps-steps small">
            <li>
              <span className="apps-step">
                <span>{t(kind === "server" ? "devices.link.step1Server" : "devices.link.step1Computer")}</span>
                <Segmented
                  block
                  label={t("devices.link.system")}
                  value={tab}
                  onValueChange={setTab}
                  options={[
                    { value: "unix", label: t("devices.link.unix") },
                    { value: "windows", label: t("devices.link.windows") },
                  ]}
                />
                <span className="ac-field">
                  {link.data ? (
                    <CommandBlock
                      labelled
                      command={tab === "windows" ? link.data.commands.windows : link.data.commands.unix}
                    />
                  ) : (
                    <span className="machine-command dv-cmd" aria-busy="true">
                      <PixelSpinner size={14} label={t("devices.link.making")} />
                    </span>
                  )}
                  <span className="ac-field__example">
                    <span className="ac-hintline">
                      <span>{t("devices.link.once")}</span>
                      <InfoHint name={t("common.about", { label: t("devices.link.once") })}>
                        {t("devices.link.onceHint")}
                      </InfoHint>
                    </span>
                  </span>
                </span>
              </span>
            </li>
            <li>
              <span className="apps-step">
                <span>{t("devices.link.step2")}</span>
              </span>
            </li>
            <li>
              <span className="apps-step">
                <span>{t("devices.link.step3")}</span>
              </span>
            </li>
          </ol>
        )}
        {link.data && phase === "waiting" && (
          <p className="setup-progress setup-progress--line ac-iconline" role="status">
            <PixelSpinner size={14} />
            <span>
              {t(
                viaApp
                  ? "devices.thisApp.waiting"
                  : kind === "server"
                    ? "devices.link.waitingServer"
                    : "devices.link.waitingComputer",
              )}
            </span>
          </p>
        )}
        {(phase === "expired" || phase === "denied") && (
          <p className="setup-progress setup-progress--line ac-iconline" role="status">
            <Icon name="clock" size={14} />
            <span>
              {t(
                phase === "denied"
                  ? "devices.link.denied"
                  : viaApp
                    ? "devices.thisApp.expired"
                    : "devices.link.expired",
              )}{" "}
              <button type="button" className="ac-link" onClick={() => void link.refetch()}>
                {t(viaApp ? "devices.thisApp.again" : "devices.link.again")}
              </button>
            </span>
          </p>
        )}
      </DialogBody>
      <FlowFooter
        onClose={onClose}
        onBack={onBack}
        note={
          viaApp ? (
            <button type="button" className="ac-link ac-link--muted" onClick={onServer}>
              {t("devices.thisApp.server")}
            </button>
          ) : link.data ? (
            <a
              className="ac-link ac-link--muted"
              href={`${origin}/i/${link.data.code}${tab === "windows" ? "/ps" : ""}`}
              target="_blank"
              rel="noopener noreferrer"
            >
              {t("devices.link.readScript")}
            </a>
          ) : undefined
        }
      />
    </>
  );
}

/**
 * "Open the agentes.chat app": the link to the app on this computer (`href`; null while the link is made, or once it
 * ended), offered for as long as the dialog waits, since the person may install the app first. The browser asks
 * before it opens an app, so the words say what to choose. `connected`: the person's computers of this system that work
 * here already, first: a browser can't tell which one it runs on, and theirs may need nothing more.
 */
function OpenInApp({
  href,
  making,
  connected,
  onLine,
}: {
  href: string | null;
  making: boolean;
  connected: ReactNode;
  onLine?: (shell?: "unix" | "windows") => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      <div className="dv-app">
        {connected}
        <p>{t("devices.thisApp.text")}</p>
        {href ? (
          <Button asChild size="lg" variant="primary" block>
            <a href={href}>{t("devices.thisApp.open")}</a>
          </Button>
        ) : (
          <Button size="lg" variant="primary" block loading={making} disabled>
            {t("devices.thisApp.open")}
          </Button>
        )}
        <p className="small muted">{t("devices.thisApp.browserAsks")}</p>
      </div>
      <section className="dv-app dv-app--get" aria-labelledby="dv-app-get">
        <GroupHeading level={3} id="dv-app-get" title={t("devices.thisApp.noApp")} />
        <DownloadWithGuide />
        <p className="small muted">{t("devices.thisApp.afterInstall")}</p>
        <p className="small muted">
          <button type="button" className="ac-link" onClick={() => onLine?.()}>
            {t("devices.computer.orLine")}
          </button>
        </p>
      </section>
    </>
  );
}
