import { CHROME_DOWNLOAD_URL } from "@agenteschat/adapters/machine-protocol";
import type { Machine, ScopeGrant } from "@agenteschat/client";
import {
  BROWSER_TOOL_SCOPE,
  isOpenHandoff,
  keys,
  machineProfiles,
  opensComputer,
  useAgentsBrowserHandoffs,
  useAllAgents,
  useAllowMachineTool,
  useApi,
  useAskMachineFolder,
  useBrowserHandoffMutations,
  useBrowserProfileMutations,
  useBrowserProfiles,
  useComputerSetup,
  useMachineAction,
  useMachinePause,
  useMachines,
  useReduceMachineAccess,
} from "@agenteschat/client";
import { computerName, setupView, specsValues, storageText } from "@agenteschat/client/lib/computer";
import { maintenanceDetails, maintenanceOf, maintenanceShort } from "@agenteschat/client/lib/computer-maintenance";
import {
  computerLine,
  doctorShown,
  mayChangeTasks,
  offlineCauseText,
  processorText,
  RUNNER_DOCTOR_COMMAND,
  RUNNER_UPDATE_COMMAND,
  shownStatus,
  systemText,
  taskLimitLine,
  terminalInstall,
} from "@agenteschat/client/lib/devices";
import { errorText } from "@agenteschat/client/lib/errors";
import { clockAt, firstName, formatTime, joinNames, lowerFirst, relativeTime } from "@agenteschat/client/lib/format";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import {
  allowedFolders,
  allowsInApp,
  canReduceAccess,
  codexSandboxNote,
  commandInReason,
  computerKind,
  computerShape,
  computerState,
  desktopsInstalling,
  egressOfflineText,
  egressOnlyEndedText,
  egressViaText,
  folderName,
  hostDescKey,
  isPaused,
  MACHINE_TOOLS,
  machineReasonText,
  noInternetText,
  oneClickTerminal,
  PAUSE_CHOICES,
  pairCommand,
  pauseChoiceText,
  pausedByText,
  pauseUntil,
  profileRefusalLine,
  profileToolOff,
  profileUnavailable,
  screensLack,
  sharedFolderFacts,
  sharedFolderOf,
  toolOnCommand,
  toolOneClick,
} from "@agenteschat/client/lib/machines";
import { can } from "@agenteschat/client/lib/permissions";
import { SHARED_SEAT, screenId } from "@agenteschat/client/lib/seat";
import { helpUrl } from "@agenteschat/client/lib/server";
import { isPersonal } from "@agenteschat/client/lib/workspace-mode";
import { countryFlagSvg } from "@agenteschat/ui/brand/flags";
import { useQueries, useQuery } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { SvgXml } from "react-native-svg";
import { ComputerPortrait } from "@/computer/ComputerPortrait";
import { serverUrl } from "@/lib/server";
import { useOrg } from "@/providers/org";
import {
  Button,
  EmptyState,
  GroupedFooter,
  GroupedHeader,
  GroupedList,
  GroupedRow,
  Icon,
  ProviderLogo,
  rowFace,
  SkeletonList,
  Text,
  useToast,
} from "@/ui";
import { router } from "@/ui/navigation";
import { openPage } from "../ai/parts";
import { SignedOutRows } from "../ai/SignedOutRows";
import { openComputer } from "../computer/AgentComputerRow";
import { ComputerSection } from "../devices/ComputerSection";
import { findDevice, statusView } from "../devices/logic";
import { openProxy, useProxyWord } from "../devices/ProxySection";
import { PermissionWaits, WorkFailed } from "../devices/parts";
import { useDevices } from "../devices/queries";
import { MachineToolButton } from "../devices/ToolOneClick";
import { UsualConnectionRow } from "../outages/NoInternet";
import { AgentFace } from "../shared/Face";
import { LoadFailed } from "../shared/FirstUse";
import { useColors, useDirectory, useMeId, useOrgId, useWhen } from "../shared/hooks";
import { FocusLive, goBack, successHaptic } from "../shared/parts";
import { TextArea } from "../shared/TextArea";
import { DESKTOP_TURN_ON, grantCommand, osOf, pauseText, type Reduce, reduceTexts } from "./logic";
import {
  CommandBlock,
  chooseAction,
  confirmAction,
  Gap,
  SettingsPage,
  TerminalFallback,
  useUnsavedGuard,
} from "./parts";

/**
 * One computer, as the system Settings' pages: its name as the large title; the computer itself as the first row (its
 * portrait, its state in its color and what it is, every line on one line), which opens its details; the agents that
 * use it (each opens its page, View screen shows its computer to whoever may watch it); then a row for each thing it
 * allows (folders, tools, the agents' browser, the proxy), each on a screen of its own, how it is used, and Pause,
 * Rename and Remove. Admins and whoever connected it take things away, rename or remove it; everyone else reads. The
 * workspace's own computer (ADR 0056 §10) shows its size and its help page instead. Its portrait and the agents at work
 * hold still while a screen it opened is over it.
 */
export function MachineScreen({ machineId }: { machineId: string }) {
  return (
    <FocusLive>
      <MachinePage machineId={machineId} />
    </FocusLive>
  );
}

function MachinePage({ machineId }: { machineId: string }) {
  const { t, i18n } = useTranslation();
  const api = useApi();
  const toast = useToast();
  const when = useWhen();
  const { orgId, org } = useOrg();
  const machines = useMachines(orgId);
  const action = useMachineAction(orgId);
  const pause = useMachinePause(orgId);
  const meId = useMeId();
  const setupQ = useComputerSetup(orgId);
  const setup = setupView(setupQ.data, setupQ.dataUpdatedAt);
  const m = machines.data?.find((x) => x.id === machineId);
  // Its state, who can use it and its phones (`GET …/devices`); the page reads without them while they load.
  const device = findDevice(useDevices().data?.devices, machineId)?.computer;
  // Each agent's screen as this person sees it (the agent page's cache): it answers only who may watch it, and only
  // peeks, as a list wakes no computer in standby.
  const desktops = useQueries({
    queries: (m?.agents ?? []).map((a) => ({
      queryKey: keys.agentDesktop(orgId, a.id),
      queryFn: () => api.desktop.status(orgId, a.id, undefined, true),
      retry: false,
    })),
  });
  // The right hand's shared place here (ADR 0175), for whoever may open it: its screen's state answers only them.
  const sharedOf = m?.agents.find((a) => a.id === m.sharedSeatOf);
  const sharedDesktop = useQuery({
    queryKey: keys.agentDesktop(orgId, screenId(sharedOf?.id ?? "", SHARED_SEAT)),
    queryFn: () => api.desktop.status(orgId, sharedOf?.id ?? "", SHARED_SEAT, true),
    enabled: Boolean(sharedOf),
    retry: false,
  });
  const proxyWord = useProxyWord(machineId);

  if (!m) {
    return (
      <SettingsPage title={t("machines.page.back")}>
        {machines.isLoading ? (
          <SkeletonList rows={4} />
        ) : machines.isError && !machines.data ? (
          <LoadFailed onRetry={() => void machines.refetch()} />
        ) : (
          <View style={styles.missing}>
            <EmptyState title={t("machines.page.notFound")} subtitle={t("machines.page.notFoundText")} />
          </View>
        )}
      </SettingsPage>
    );
  }

  const managed = m.kind === "managed";
  const title = computerName(t, org?.name ?? "", m, isPersonal(org));
  const paused = pauseText(t, i18n.language, m.paused);
  const open = (pathname: string) => router.push({ pathname, params: { machineId: m.id } });
  const askRemove = () => {
    const host = m.kind === "host";
    const name = m.name;
    confirmAction({
      title: host ? t("machines.host.stopTitle") : t("machines.removeTitle", { name }),
      text: host ? t("machines.host.stopText") : t("machines.removeText"),
      action: host ? t("machines.host.stop") : t("machines.remove"),
      cancel: t("common.cancel"),
      onConfirm: () =>
        action.mutate(
          { machineId: m.id, action: "remove" },
          {
            onSuccess: () => {
              toast({ title: host ? t("machines.host.stopped") : t("machines.removed", { name }), icon: "check" });
              goBack();
            },
            onError: (err) => toast({ title: errorText(t, err), icon: "x" }),
          },
        ),
    });
  };

  const setPause = (input: { until: string | null } | "resume") =>
    pause.mutate(
      { machineId: m.id, input },
      {
        onSuccess: () => {
          successHaptic();
          toast({
            title: t(input === "resume" ? "machines.remotePause.resumed" : "machines.remotePause.paused", {
              name: m.name,
            }),
            icon: "check",
          });
        },
        onError: (err) => toast({ title: errorText(t, err), icon: "x" }),
      },
    );
  const askPause = () =>
    chooseAction(
      t("machines.remotePause.menu", { name: m.name }),
      PAUSE_CHOICES.map((choice) => ({
        label: pauseChoiceText(t, choice),
        onPress: () => setPause({ until: pauseUntil(choice) }),
      })),
      t("common.cancel"),
    );
  const pausedNow = isPaused(m);
  // Pause from here: whoever connected it and admins, while it's online; never the workspace's own computer.
  const pausable = m.canManage && m.online && !managed;

  // What we do to it (ADR 0257): away, said instead of offline; its line and details under the computer's row.
  const told = maintenanceOf(m);
  const away = !m.online && told?.away ? told : null;
  const s = device?.status;
  // Its state in one line, in the state's color: paused outranks the rest; online, the device's own word (in use, busy,
  // needs you) where there is one; away for upkeep; else since when it is offline.
  const deviceView = s && s.kind !== "offline" && s.kind !== "paused" ? statusView(t, shownStatus(device), when) : null;
  // Its words where they say why (what it needs, what it prepares), not who uses it since when.
  const why = s?.kind === "needs_you" || s?.kind === "preparing" || s?.kind === "unsupported" ? deviceView?.line : null;
  const state: { label: string; tone: "ok" | "amber" | "quiet" } = paused
    ? { label: paused, tone: "amber" }
    : m.online
      ? deviceView
        ? { label: deviceView.label, tone: deviceView.wait || s?.kind === "unsupported" ? "amber" : "ok" }
        : { label: t("machines.online"), tone: "ok" }
      : away
        ? { label: maintenanceShort(t, away), tone: "amber" }
        : {
            label: m.lastSeenAt
              ? t("agentComputer.status.offline", { time: clockAt(i18n.language, m.lastSeenAt) })
              : t("machines.offline"),
            tone: "quiet",
          };
  // What it is, in one line: the workspace's computer its size; another its system, processor count and memory.
  const what = managed
    ? setup?.specs
      ? t("mobile.settings.machine.specs", specsValues(i18n.language, setup.specs))
      : null
    : device
      ? computerLine(t, device)
      : [
          t(`machines.os.${osOf(m.os)}`),
          m.runnerVersion ? t("machines.versionShort", { version: m.runnerVersion }) : null,
        ]
          .filter(Boolean)
          .join(" · ");
  // Under the computer's row, the sentences its state carries: why it is offline and the way out, why it is busy, who
  // paused it, what we are doing to it.
  const causeLine =
    s?.kind === "offline" && s.elsewhere
      ? t("devices.line.offlineElsewhere")
      : s?.kind === "offline" && s.cause && s.lastSeenAt
        ? offlineCauseText(t, s.cause, clockAt(i18n.language, s.lastSeenAt), "line", terminalInstall(m))
        : device
          ? taskLimitLine(t, device)
          : null;
  const notes = [
    causeLine,
    why ?? null,
    pausedNow ? (pausedByText(t, i18n.language, m.paused, meId ?? "") ?? t("machines.pausedHint")) : null,
    // What is happening and that the agents wait, a blank line, then its ETA: the web's ⓘ, said under the row.
    told && (away || m.online) ? maintenanceDetails(t, told).join("\n\n") : null,
  ].filter((x): x is string => Boolean(x));

  const access = m.access;
  const folderCount = access ? allowedFolders(access).length : null;
  const toolsOn = access ? MACHINE_TOOLS.filter((tool) => access.tools[tool]).length : null;
  const browserOn = access?.tools.browser === true;
  // The browser's word: ready, off, or not yet (what it misses is on its screen).
  const browserWord =
    !access && !m.browser
      ? null
      : !browserOn
        ? t("browser.machine.off")
        : m.browser?.available && !m.browser.chromeMissing
          ? t("browser.machine.ready")
          : t("desktop.use.unavailable");

  return (
    <SettingsPage title={title} largeTitle>
      <GroupedList>
        <GroupedRow
          leading={<ComputerPortrait kind={computerShape(m)} state={computerState(m)} size={48} />}
          label={state.label}
          labelTone={state.tone}
          {...(what ? { sub: what } : {})}
          chevron
          onPress={() => open("/settings/computers/details")}
        />
      </GroupedList>
      {notes.length > 0 ? <GroupedFooter>{notes.join(" ")}</GroupedFooter> : null}

      {device?.workFailed && m.online ? (
        <>
          <Gap />
          <WorkFailed device={device} />
        </>
      ) : null}

      {device?.permissions?.length ? (
        <>
          <Gap />
          <PermissionWaits device={device} />
        </>
      ) : null}

      {m.canManage && m.update ? (
        <>
          <Gap />
          <GroupedFooter>{t(`machines.runnerBehind.${m.update}`, { computer: title })}</GroupedFooter>
          {m.update === "command" ? (
            <>
              <Gap />
              <CommandBlock command={RUNNER_UPDATE_COMMAND} />
            </>
          ) : null}
        </>
      ) : null}

      {m.canManage && s?.kind === "offline" && s.elsewhere && terminalInstall(m) ? (
        <>
          <Gap />
          <GroupedFooter>{t("devices.bringBack")}</GroupedFooter>
          <Gap />
          <CommandBlock command={pairCommand(serverUrl())} />
        </>
      ) : null}

      {m.agents.length > 0 ? (
        <>
          <GroupedHeader>{t("mobile.settings.machine.agents")}</GroupedHeader>
          <GroupedList>
            {m.agents.map((a, i) => (
              <GroupedRow
                key={a.id}
                leading={<AgentFace agentId={a.id} size={rowFace(30)} live={false} />}
                label={a.name}
                sub={`@${a.handle}`}
                // View screen: the agent's computer, full screen, for whoever may watch it (its screen's state answers
                // them; anyone else gets a refusal), as on the agent's page.
                {...(desktops[i] && opensComputer(desktops[i])
                  ? {
                      action: {
                        label: t("mobile.settings.machine.seeScreen"),
                        said: t("agentComputer.openOf", agentGrammar(a.name)),
                        onPress: () => router.push(`/computer/${a.id}`),
                      },
                    }
                  : { chevron: true })}
                onPress={() => router.push(`/agent/${a.id}`)}
              />
            ))}
            {sharedOf && opensComputer(sharedDesktop) ? (
              <GroupedRow
                leading={<AgentFace agentId={sharedOf.id} size={rowFace(30)} live={false} />}
                label={t("rightHand.sharedName", { name: sharedOf.name })}
                hint={{
                  name: t("common.about", { label: t("rightHand.sharedName", { name: sharedOf.name }) }),
                  text: t("rightHand.sharedPlace"),
                }}
                action={{
                  label: t("mobile.settings.machine.seeScreen"),
                  said: t(
                    "agentComputer.openOf",
                    agentGrammar(sharedOf.name, t("rightHand.sharedName", { name: sharedOf.name })),
                  ),
                  onPress: () => openComputer(sharedOf.id, SHARED_SEAT),
                }}
                onPress={() => openComputer(sharedOf.id, SHARED_SEAT)}
              />
            ) : null}
          </GroupedList>
          <SignedOutRows agentIds={m.agents.map((a) => a.id)} />
        </>
      ) : null}

      <Gap />
      {/* Each row its own child: the list draws the hairline between rows by each row's lead. */}
      <GroupedList>
        {managed ? null : (
          <GroupedRow
            icon="drive"
            label={t("mobile.settings.machine.folders")}
            {...(folderCount ? { value: String(folderCount) } : {})}
            chevron
            onPress={() => open("/settings/computers/folders")}
          />
        )}
        {access && !managed ? (
          <GroupedRow
            icon="code"
            label={t("machines.access.tools")}
            value={
              toolsOn
                ? t("mobile.settings.machine.toolsOn", { count: toolsOn })
                : t("mobile.settings.machine.toolsNone")
            }
            chevron
            onPress={() => open("/settings/computers/tools")}
          />
        ) : null}
        {browserWord && !managed ? (
          <GroupedRow
            icon="globe"
            label={t("browser.title")}
            value={browserWord}
            chevron
            onPress={() => open("/settings/computers/browser")}
          />
        ) : null}
        <GroupedRow
          icon="wifi"
          label={t("agentProxy.title")}
          {...(proxyWord ? { value: proxyWord } : {})}
          chevron
          onPress={() => openProxy(m.id)}
        />
      </GroupedList>
      {/* Nobody in the workspace changes what its own computer allows, admins included. */}
      {!m.canManage && !managed ? (
        <GroupedFooter>
          {m.pairedBy ? t("machines.page.readOnly", { name: m.pairedBy.name }) : t("machines.page.readOnlyNobody")}
        </GroupedFooter>
      ) : null}

      {device ? <ComputerSection device={device} name={title} /> : null}

      <Gap />
      <GroupedList>
        {pausable ? (
          <GroupedRow
            icon={pausedNow ? "play" : "pause"}
            label={t(pausedNow ? "machines.remotePause.resume" : "machines.remotePause.button")}
            {...(m.remotePause ? {} : { sub: t("mobile.settings.machine.pauseOutdated") })}
            // Pausing lists how long in the app's short menu: the three dots of a row that opens one.
            {...(pausedNow ? {} : { more: true })}
            disabled={!m.remotePause || pause.isPending}
            onPress={pausedNow ? () => setPause("resume") : askPause}
          />
        ) : null}
        {m.canManage ? (
          <GroupedRow
            icon="pen"
            label={t("machines.rename")}
            chevron
            onPress={() => open("/settings/computers/rename")}
          />
        ) : null}
        {managed ? (
          <GroupedRow
            icon="help"
            label={t("computers.about")}
            chevron
            onPress={() => openPage(helpUrl("workspace-computer", i18n.language))}
          />
        ) : null}
        {/* The workspace's own computer stays: people rename it, never remove it. */}
        {m.canManage && !managed ? (
          <GroupedRow
            icon={m.kind === "host" ? "stop" : "x"}
            label={m.kind === "host" ? t("machines.host.stop") : t("machines.remove")}
            danger
            disabled={action.isPending}
            onPress={askRemove}
          />
        ) : null}
      </GroupedList>
    </SettingsPage>
  );
}

/**
 * A computer's own screen pushed over its page (its details, folders, tools, browser): the computer as the page reads
 * it, the list's skeleton while it loads, and its failure with a retry.
 */
function MachineSubPage({
  machineId,
  title,
  children,
}: {
  machineId: string;
  title: string;
  children: (m: Machine) => ReactNode;
}) {
  const { t } = useTranslation();
  const machines = useMachines(useOrgId());
  const m = machines.data?.find((x) => x.id === machineId);
  return (
    <SettingsPage title={title}>
      {m ? (
        children(m)
      ) : machines.isLoading ? (
        <SkeletonList rows={4} />
      ) : machines.isError && !machines.data ? (
        <LoadFailed onRetry={() => void machines.refetch()} />
      ) : (
        <View style={styles.missing}>
          <EmptyState title={t("machines.page.notFound")} subtitle={t("machines.page.notFoundText")} />
        </View>
      )}
    </SettingsPage>
  );
}

/**
 * Details, pushed from the computer's row: what most people never need, one fact a row (its system, processor and
 * memory, or the workspace computer's size; its version and who connected it), the sentences about its users and its
 * way out to the internet under them, its address out with its flag, and for who manages it the check to run on it.
 */
export function MachineDetailsScreen({ machineId }: { machineId: string }) {
  const { t, i18n } = useTranslation();
  const c = useColors();
  const { orgId } = useOrg();
  const setupQ = useComputerSetup(orgId);
  const setup = setupView(setupQ.data, setupQ.dataUpdatedAt);
  const device = findDevice(useDevices().data?.devices, machineId)?.computer;
  return (
    <MachineSubPage machineId={machineId} title={t("common.details")}>
      {(m) => {
        const managed = m.kind === "managed";
        const processor = device ? processorText(t, device) : null;
        const facts = [
          !m.online && m.lastSeenAt
            ? { label: t("devices.facts.lastSeen"), value: relativeTime(t, i18n.language, m.lastSeenAt) }
            : null,
          managed
            ? null
            : {
                label: t("devices.facts.system"),
                value: device ? systemText(t, device) : t(`machines.os.${osOf(m.os)}`),
              },
          managed && setup?.specs
            ? { label: t("devices.facts.cpu"), value: t("devices.cpus", { count: setup.specs.cpus }) }
            : processor
              ? { label: t("devices.facts.cpu"), value: processor.name, note: processor.cores }
              : null,
          managed && setup?.specs
            ? { label: t("devices.facts.memory"), value: t("devices.memory", { gb: setup.specs.memoryGb }) }
            : device?.memoryGb
              ? { label: t("devices.facts.memory"), value: t("devices.memory", { gb: device.memoryGb }) }
              : null,
          managed && setup?.specs
            ? { label: t("mobile.settings.machine.disk"), value: storageText(i18n.language, setup.specs.diskGb) }
            : null,
          !managed && m.runnerVersion ? { label: t("mobile.settings.machine.version"), value: m.runnerVersion } : null,
        ].filter((x) => x !== null);
        // One line each, read as they are: whose folder it runs in, and who connected it.
        const lines = [
          m.workspace && m.mode !== "system" ? `${t("machines.workspace")} ${m.workspace}` : null,
          m.pairedBy ? t("machines.pairedBy", { name: m.pairedBy.name }) : null,
        ].filter((x): x is string => Boolean(x));
        // The sentences: how its users work, and how its agents reach the internet now.
        const sentences = [
          m.kind === "host" ? t(`machines.host.${hostDescKey(m.os)}`) : null,
          managed ? t("computerSetup.users") : null,
          // System mode: each agent works in its own home, never in the folder the computer was connected from.
          m.mode === "system" && !managed && m.kind !== "host" ? t("machines.agentUsers") : null,
          managed && m.online && m.egressWaiting ? t("machines.egress.waiting") : null,
          egressOfflineText(t, m),
          egressOnlyEndedText(t, m),
          // Ours reconnecting says the same as the egress wait above: once.
          managed && m.online && m.egressWaiting ? null : noInternetText(t, m),
          egressViaText(t, m),
          managed && m.networkTransition
            ? t(m.networkTransition.state === "draining" ? "machines.egress.draining" : "machines.egress.restart", {
                when: formatTime(i18n.language, m.networkTransition.deadline),
              })
            : null,
        ].filter((x): x is string => Boolean(x));
        const egressIp = managed && m.online ? (m.egress?.ip ?? null) : null;
        const flag = egressIp ? countryFlagSvg(m.egress?.country) : null;
        return (
          <>
            {facts.length > 0 || lines.length > 0 ? (
              <GroupedList>
                {facts.map((f) => (
                  <GroupedRow key={f.label} label={f.label} value={f.value} valueNote={f.note ?? undefined} />
                ))}
                {lines.map((line) => (
                  <GroupedRow key={line} label={line} />
                ))}
                {managed && m.egressOffline ? <UsualConnectionRow lent={m.egressOffline} /> : null}
              </GroupedList>
            ) : null}
            {sentences.length > 0 ? <GroupedFooter>{sentences.join(" ")}</GroupedFooter> : null}
            {egressIp ? (
              <>
                <Gap />
                <GroupedList>
                  <GroupedRow
                    leading={
                      flag ? (
                        <SvgXml xml={flag} width={20} height={14} />
                      ) : (
                        <Icon name="globe" size={15} color={c.muted} />
                      )
                    }
                    label={t("machines.egress.line", { ip: egressIp })}
                  />
                </GroupedList>
              </>
            ) : null}
            {m.canManage && doctorShown(device?.status, m) ? (
              <>
                <GroupedHeader>{t("devices.technical.title")}</GroupedHeader>
                <GroupedFooter>{t("devices.technical.doctor")}</GroupedFooter>
                <Gap />
                <CommandBlock command={RUNNER_DOCTOR_COMMAND} />
              </>
            ) : null}
          </>
        );
      }}
    </MachineSubPage>
  );
}

/** Folders, pushed from the computer's page: the folders it allows and who uses each, then how to allow more. */
export function MachineFoldersScreen({ machineId }: { machineId: string }) {
  const { t } = useTranslation();
  return (
    <MachineSubPage machineId={machineId} title={t("mobile.settings.machine.folders")}>
      {(m) => (
        <>
          <FoldersSection machine={m} />
          <GrantSection machine={m} />
        </>
      )}
    </MachineSubPage>
  );
}

/** Tools, pushed from the computer's page: each tool on or off, and on Linux the agents' own screens. */
export function MachineToolsScreen({ machineId }: { machineId: string }) {
  const { t } = useTranslation();
  const askReduce = useAskReduce(machineId);
  return (
    <MachineSubPage machineId={machineId} title={t("machines.access.tools")}>
      {(m) => (
        <>
          <ToolsSection machine={m} onReduce={askReduce} />
          <DesktopUseSection machine={m} />
        </>
      )}
    </MachineSubPage>
  );
}

/** Browser, pushed from the computer's page: whether the agents' browser is ready there, and its shared profiles. */
export function MachineBrowserScreen({ machineId }: { machineId: string }) {
  const { t } = useTranslation();
  const askReduce = useAskReduce(machineId);
  return (
    <MachineSubPage machineId={machineId} title={t("browser.title")}>
      {(m) => (
        <>
          <BrowserSection machine={m} onTurnOff={() => askReduce({ kind: "tool", tool: "browser" })} />
          <ProfilesSection machine={m} />
        </>
      )}
    </MachineSubPage>
  );
}

/** Confirms, then takes something away on the computer (granting happens only on the computer itself). */
function useAskReduce(machineId: string) {
  const { t } = useTranslation();
  const toast = useToast();
  const reduceAccess = useReduceMachineAccess(useOrgId());
  return (reduce: Reduce, done?: () => void) => {
    const r = reduceTexts(t, reduce);
    confirmAction({
      title: r.title,
      text: r.text,
      action: r.action,
      cancel: t("common.cancel"),
      onConfirm: () =>
        reduceAccess.mutate(
          { machineId, ...r.input },
          {
            onSuccess: () => {
              successHaptic();
              toast({ title: r.done, icon: "check" });
              done?.();
            },
            onError: (err) => toast({ title: errorText(t, err), icon: "x" }),
          },
        ),
    });
  };
}

/** An agent's name: from the workspace's agents, else from the computer's list. */
function useAgentName(m: Pick<Machine, "agents"> | undefined) {
  const agents = useAllAgents(useOrgId());
  return (id: string) => agents.data?.find((a) => a.id === id)?.name ?? m?.agents.find((a) => a.id === id)?.name ?? "";
}

/**
 * Pastas liberadas: each folder and who uses it; for who manages the computer, a folder opens its own screen to take
 * it away (the web's menu, with a row per agent).
 */
function FoldersSection({ machine: m }: { machine: Machine }) {
  const { t, i18n } = useTranslation();
  const nameOf = useAgentName(m);
  const access = m.access;
  const shared = sharedFolderOf(access);
  const folders = allowedFolders(access);
  const reduces = canReduceAccess(m);
  const open = (path: string) =>
    router.push({ pathname: "/settings/computers/folder", params: { machineId: m.id, path } });
  return (
    <>
      <GroupedHeader>{t("machines.access.folders")}</GroupedHeader>
      {!access ? (
        // The server shows the folders only to admins and whoever connected it.
        <GroupedFooter>{m.canManage ? t("machines.access.noReport") : t("machines.access.hidden")}</GroupedFooter>
      ) : (
        <>
          <GroupedList>
            {/* A rule that always holds: its words behind the lock's row's ⓘ. */}
            <GroupedRow
              icon="lock"
              label={t("machines.access.ownFolder")}
              hint={{
                name: t("common.about", { label: t("machines.access.ownFolder") }),
                text: t("machines.access.ownFolderText"),
              }}
            />
            {shared ? (
              // What it is, behind its ⓘ: the row keeps to its name and its path.
              <GroupedRow
                icon="members"
                label={t("machines.shared.title")}
                hint={{
                  name: t("common.about", { label: t("machines.shared.title") }),
                  text: `${t("machines.shared.text")} ${sharedFolderFacts(t, i18n.language, m.disk)}`,
                }}
                status={shared}
              />
            ) : null}
            {folders.map((f) => (
              <GroupedRow
                key={f.path}
                icon="drive"
                label={folderName(f.path)}
                sub={f.path}
                media
                {...(f.agents.length > 0
                  ? {
                      below: (
                        <Text variant="caption" tone="faint" numberOfLines={1}>
                          {joinNames(f.agents.map(nameOf), t)}
                        </Text>
                      ),
                    }
                  : {})}
                chevron={reduces}
                {...(reduces ? { onPress: () => open(f.path) } : {})}
              />
            ))}
          </GroupedList>
          {folders.length === 0 ? <GroupedFooter>{t("machines.access.noFolders")}</GroupedFooter> : null}
        </>
      )}
    </>
  );
}

/**
 * Ferramentas: on or off; who manages the computer turns one off here, whoever connected it turns one on too; never on
 * the workspace's own.
 */
function ToolsSection({ machine: m, onReduce }: { machine: Machine; onReduce: (r: Reduce) => void }) {
  const { t } = useTranslation();
  const toast = useToast();
  const allow = useAllowMachineTool(useOrgId());
  // Whoever connected it turns an off tool on with a tap too (ADR 0036 §8).
  const allows = toolOneClick(m, useMeId())?.kind === "allow";
  const access = m.access;
  if (!access) return null;
  const reduces = canReduceAccess(m);
  const turnOn = (tool: (typeof MACHINE_TOOLS)[number]) =>
    allow.mutate(
      { machineId: m.id, tool },
      {
        onSuccess: () => {
          successHaptic();
          toast({ title: t("machines.oneClick.done", { machine: m.name }) });
        },
        onError: (err) => toast({ title: errorText(t, err), icon: "x" }),
      },
    );
  return (
    <>
      {/* How the rows work, behind the header's ⓘ: the list ends on its rows. */}
      <GroupedHeader
        {...(allows || (reduces && MACHINE_TOOLS.some((tool) => access.tools[tool]))
          ? {
              hint: {
                name: t("common.about", { label: t("machines.access.tools") }),
                text: allows ? t("mobile.settings.machine.toolsHowOwner") : t("mobile.settings.machine.toolsHow"),
              },
            }
          : {})}
      >
        {t("machines.access.tools")}
      </GroupedHeader>
      <GroupedList>
        {MACHINE_TOOLS.map((tool) => {
          const on = access.tools[tool];
          const label = t(`machines.access.tool.${tool}`);
          // Codex on Windows: what holds its commands there, when that is less than MXC.
          const note = tool === "codex" ? codexSandboxNote(t, m) : null;
          return (
            <GroupedRow
              key={tool}
              {...(tool === "commands"
                ? { icon: "code" as const }
                : { leading: <ProviderLogo id={tool} size="row" off={!on} /> })}
              label={label}
              {...(note ? { hint: { name: t("common.about", { label }), text: note } } : {})}
              value={on ? t("machines.access.on") : t("machines.access.off")}
              {...(on && reduces
                ? { onPress: () => onReduce({ kind: "tool", tool }) }
                : !on && allows && !allow.isPending
                  ? { onPress: () => turnOn(tool) }
                  : {})}
            />
          );
        })}
      </GroupedList>
      {access.tools.commands ? <GroupedFooter>{t("machines.access.commandsWarn")}</GroupedFooter> : null}
    </>
  );
}

/**
 * Perfis do navegador (ADR 0110), read-only: each profile, free or who uses it, and how many agents may. "Fazer
 * login" (for who may drive it) takes control and opens its live view. Creating, choosing agents and deleting stay
 * on the web.
 */
function ProfilesSection({ machine: m }: { machine: Machine }) {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const { orgId, org } = useOrg();
  const dir = useDirectory();
  const profiles = useBrowserProfiles(orgId);
  const actions = useBrowserProfileMutations(orgId);
  const allow = useAllowMachineTool(orgId);
  const mine = machineProfiles(profiles.data, m);
  if (mine.length === 0) return null;
  const drive = can(org, "manage_connectors") && can(org, "control_browsers");
  const fail = (err: unknown) => toast({ title: errorText(t, err), icon: "x" });
  // A refusal with a cause asks with its one way out (as the web's line under the row); anything else is a toast.
  const refused = (profileId: string, err: unknown) => {
    const off = profileToolOff(err);
    const title = profileRefusalLine(t, err);
    if (off?.oneClick?.kind === "allow")
      return chooseAction(
        title,
        [
          {
            label: t("browser.profiles.loginOn"),
            onPress: () =>
              allow.mutate(
                { machineId: off.machineId, tool: off.tool },
                {
                  onSuccess: () => {
                    toast({ title: t("browser.profiles.turningOn", { machine: off.machineName }) });
                    login(profileId);
                  },
                  onError: fail,
                },
              ),
          },
        ],
        t("common.cancel"),
      );
    if (off?.oneClick?.kind === "ask") {
      const name = firstName(off.oneClick.ownerName);
      return chooseAction(
        title,
        [
          {
            label: t("machines.oneClick.ask", { name }),
            onPress: () =>
              allow.mutate(
                { machineId: off.machineId, tool: off.tool, ask: true },
                { onSuccess: () => toast({ title: t("machines.oneClick.asked", { name }) }), onError: fail },
              ),
          },
        ],
        t("common.cancel"),
      );
    }
    if (off?.oneClick?.kind === "outdated")
      return toast({ title, subtitle: t("machines.oneClick.outdated", { machine: off.machineName }), icon: "x" });
    if (profileUnavailable(err))
      return chooseAction(title, [{ label: t("common.retry"), onPress: () => login(profileId) }], t("common.cancel"));
    toast({ title, icon: "x" });
  };
  const login = (profileId: string) =>
    actions.takeover.mutate(profileId, {
      onSuccess: () => router.push(`/browser-profile/${profileId}`),
      onError: (err) => refused(profileId, err),
    });
  return (
    <>
      <GroupedHeader
        hint={{ name: t("common.about", { label: t("browser.profiles.title") }), text: t("browser.profiles.sub") }}
      >
        {t("browser.profiles.title")}
      </GroupedHeader>
      <GroupedList>
        {mine.map((p) => (
          <GroupedRow
            key={p.id}
            icon="globe"
            label={p.name}
            // How many agents use it and who has it now, on one line under its name.
            sub={[
              t("browser.profiles.agents", { count: p.agentIds.length }),
              lowerFirst(
                p.holder
                  ? t("browser.profiles.inUsePerson", {
                      name:
                        p.holder.type === "agent"
                          ? dir.nameOf({ type: "agent", id: p.holder.agentId })
                          : dir.nameOf({ type: "person", id: p.holder.userId }),
                    })
                  : t("browser.profiles.free"),
                i18n.language,
              ),
            ].join(" · ")}
            {...(drive
              ? {
                  more: true,
                  onPress: () =>
                    chooseAction(
                      p.name,
                      [{ label: t("browser.profiles.login"), onPress: () => login(p.id) }],
                      t("common.cancel"),
                    ),
                }
              : {})}
          />
        ))}
      </GroupedList>
    </>
  );
}

/**
 * Navegador (ADR 0040): whether the agents' browser is ready here, which agents are in it with a person now (Ver,
 * Parar), and which agents may use it. Turning it on happens on the computer; here it is only turned off.
 */
function BrowserSection({ machine: m, onTurnOff }: { machine: Machine; onTurnOff: () => void }) {
  const { t } = useTranslation();
  const api = useApi();
  const toast = useToast();
  const { orgId, org } = useOrg();
  const oneClick = toolOneClick(m, useMeId());
  const actions = useBrowserHandoffMutations(orgId);
  const agentIds = m.agents.map((a) => a.id);
  const handoffs = useAgentsBrowserHandoffs(orgId, agentIds);
  const scopes = useQueries({
    queries: agentIds.map((id) => ({
      queryKey: keys.scopes(orgId, id),
      queryFn: () => api.scopes.get(orgId, id),
      retry: false,
      enabled: m.canManage,
    })),
  });
  const settings = useQueries({
    queries: agentIds.map((id) => ({
      queryKey: keys.agentBrowser(orgId, id),
      queryFn: () => api.browser.settings(orgId, id),
      retry: false,
      enabled: m.canManage,
    })),
  });
  const access = m.access;
  if (!access && !m.browser) return null;
  const switchedOn = access?.tools.browser === true;
  const ready = switchedOn && m.browser?.available === true;
  // Ready to start, but every start fails: the computer has no Google Chrome, nor a Chrome for Testing of the runner's.
  const noChrome = switchedOn && m.browser?.chromeMissing === true;
  const command = commandInReason(m.browser?.reason);
  const status = noChrome
    ? "needsChrome"
    : ready
      ? "ready"
      : !switchedOn
        ? "off"
        : command
          ? "needsCommand"
          : "notReady";
  const uses = m.agents.flatMap((a, i) => {
    const h = handoffs[i];
    return h && isOpenHandoff(h) ? [{ agent: a, open: h }] : [];
  });
  const allowed = m.agents.flatMap((a, i) => {
    const grants = scopes[i]?.data as ScopeGrant[] | undefined;
    if (!grants?.some((g) => g.connectionId === null && g.scope === BROWSER_TOOL_SCOPE)) return [];
    return [{ agent: a, domains: settings[i]?.data?.allowedDomains ?? null }];
  });
  const stop = (agentId: string, name: string) => {
    const g = agentGrammar(name);
    confirmAction({
      title: t("browser.machine.stopConfirm", g),
      action: t("browser.machine.stop"),
      cancel: t("common.cancel"),
      onConfirm: () =>
        actions.stop.mutate(agentId, {
          onSuccess: () => toast({ title: t("browser.machine.stopped", g), icon: "check" }),
          onError: () => toast({ title: t("browser.live.actionFailed"), icon: "x" }),
        }),
    });
  };
  const use = (agentId: string, name: string) =>
    chooseAction(
      name,
      [
        { label: t("browser.machine.see"), onPress: () => router.push(`/computer/${agentId}`) },
        { label: t("browser.machine.stop"), destructive: true, onPress: () => stop(agentId, name) },
      ],
      t("common.cancel"),
    );
  return (
    <>
      {/* No "Browser" header: the bar says it. */}
      <Gap />
      <GroupedList>
        <GroupedRow
          icon="globe"
          label={t(`browser.machine.${status}`)}
          {...(ready && !noChrome && m.browser?.chrome ? { value: m.browser.chrome } : {})}
        />
        {switchedOn && canReduceAccess(m) ? (
          // A switch's other side, not a loss: in the rows' own colors (its question says what stops).
          <GroupedRow icon="x" label={t("browser.machine.turnOff")} onPress={onTurnOff} />
        ) : null}
      </GroupedList>
      {!switchedOn && oneClick && oneClick.kind !== "outdated" ? (
        <>
          <GroupedFooter>
            {oneClick.kind === "ask"
              ? t("browser.profiles.toolOffOther", { name: firstName(oneClick.ownerName) })
              : t("browser.profiles.toolOff")}
          </GroupedFooter>
          <Gap />
          <MachineToolButton machine={m} tool="browser" />
          <TerminalFallback command={oneClickTerminal(m, oneClick, ["browser"])} />
        </>
      ) : !switchedOn ? (
        allowsInApp(m.os) ? (
          <GroupedFooter>{t("browser.machine.offHelp")}</GroupedFooter>
        ) : (
          // A Linux computer may be a server without the app: the command too.
          <>
            <GroupedFooter>
              {t("common.joinSentences", { a: t("browser.machine.offHelp"), b: t("machines.access.grantTerminal") })}
            </GroupedFooter>
            <Gap />
            <CommandBlock command={toolOnCommand(m, "browser")} />
          </>
        )
      ) : null}
      {noChrome ? (
        <>
          <GroupedFooter>
            {t("browser.machine.noChrome", { computer: computerName(t, org?.name ?? "", m, isPersonal(org)) })}
          </GroupedFooter>
          <Gap />
          <Button
            variant="secondary"
            size="sm"
            label={t("browser.chrome.get")}
            onPress={() => openPage(CHROME_DOWNLOAD_URL)}
          />
        </>
      ) : ready && m.browser?.chromeForTesting ? (
        <>
          <GroupedFooter>{t("browser.machine.chromeForTesting")}</GroupedFooter>
          <Gap />
          <Button
            variant="secondary"
            size="sm"
            label={t("browser.chrome.get")}
            onPress={() => openPage(CHROME_DOWNLOAD_URL)}
          />
        </>
      ) : null}
      {switchedOn && !ready && m.browser?.reason ? (
        <>
          <GroupedFooter>{machineReasonText(t, m.browser)}</GroupedFooter>
          {command ? (
            <>
              <Gap />
              <CommandBlock command={command} />
            </>
          ) : null}
        </>
      ) : null}
      {ready && (uses.length > 0 || handoffs.every((h) => h !== undefined)) ? (
        <>
          <GroupedHeader>{t("browser.machine.inUse")}</GroupedHeader>
          {uses.length === 0 ? (
            <GroupedFooter>{t("browser.machine.nobody")}</GroupedFooter>
          ) : (
            <GroupedList>
              {uses.map(({ agent, open }) => {
                const waiting = open.status === "pending";
                return (
                  <GroupedRow
                    key={agent.id}
                    leading={<AgentFace agentId={agent.id} size={rowFace(30)} mode={waiting ? "idle" : "think"} />}
                    label={agent.name}
                    {...(open.kind === "ask" && open.instructions
                      ? { sub: open.instructions }
                      : waiting
                        ? {}
                        : { sub: t("mobile.settings.machine.browserHelping") })}
                    {...(waiting ? { value: t("browser.machine.waitingChip") } : {})}
                    more
                    onPress={() => use(agent.id, agent.name)}
                  />
                );
              })}
            </GroupedList>
          )}
        </>
      ) : null}
      {m.canManage && (allowed.length > 0 || scopes.every((q) => q.data)) ? (
        <>
          <GroupedHeader
            hint={{ name: t("common.about", { label: t("browser.machine.who") }), text: t("browser.machine.whoHelp") }}
          >
            {t("browser.machine.who")}
          </GroupedHeader>
          {allowed.length > 0 ? (
            <GroupedList>
              {allowed.map(({ agent, domains }) => (
                <GroupedRow
                  key={agent.id}
                  leading={<AgentFace agentId={agent.id} size={rowFace(30)} live={false} />}
                  label={agent.name}
                  sub={
                    domains?.length
                      ? t("mobile.settings.machine.browserOnly", { sites: domains.join(", ") })
                      : t("mobile.settings.machine.browserAny")
                  }
                />
              ))}
            </GroupedList>
          ) : null}
          {/* Nobody yet: what to do now, under the header. */}
          {allowed.length > 0 ? null : (
            <GroupedFooter>
              {t("common.joinSentences", { a: t("browser.machine.whoNone"), b: t("browser.machine.whoHelp") })}
            </GroupedFooter>
          )}
        </>
      ) : null}
    </>
  );
}

/**
 * Each agent's own screen, on a Linux computer (ADR 0062): whether agents can use apps on their own screens here; when
 * not, the computer's own words on what is missing with the command in them (the desktops' packages first); or the two switches to turn on. Not on a
 * Mac or Windows computer, where it can't apply, nor on the workspace's own computer.
 */
function DesktopUseSection({ machine: m }: { machine: Machine }) {
  const { t } = useTranslation();
  const oneClick = toolOneClick(m, useMeId());
  const use = m.desktopUse;
  if (!use || m.os !== "linux") return null;
  const off = use.available && !(m.access?.tools.desktop && m.access.tools.commands);
  const desktopOff = (["desktop", "commands"] as const).filter((tool) => m.access?.tools[tool] !== true);
  const lack = use.available ? null : screensLack(m);
  const reason = lack && machineReasonText(t, lack.info, lack.install);
  const command = lack && commandInReason(lack.info.reason);
  return (
    <>
      <GroupedHeader
        hint={{ name: t("common.about", { label: t("desktop.use.title") }), text: t("desktop.use.description") }}
      >
        {t("desktop.use.title")}
      </GroupedHeader>
      <GroupedList>
        <GroupedRow
          icon="laptop"
          label={
            desktopsInstalling(m)
              ? t("desktop.use.installing")
              : !use.available
                ? t("desktop.use.unavailable")
                : off
                  ? t("desktop.use.off")
                  : t("desktop.use.ready")
          }
        />
      </GroupedList>
      {off && oneClick && oneClick.kind !== "outdated" ? (
        <>
          <GroupedFooter>{t("desktop.use.offOne")}</GroupedFooter>
          <Gap />
          <View style={styles.oneClicks}>
            {oneClick.kind === "ask" ? (
              <MachineToolButton machine={m} tool={desktopOff} />
            ) : (
              desktopOff.map((tool) => <MachineToolButton key={tool} machine={m} tool={tool} />)
            )}
          </View>
          <TerminalFallback command={oneClickTerminal(m, oneClick, desktopOff)} />
        </>
      ) : off ? (
        <>
          <GroupedFooter>{t("desktop.use.offHelp")}</GroupedFooter>
          <Gap />
          <CommandBlock command={DESKTOP_TURN_ON} />
        </>
      ) : null}
      {reason ? (
        <>
          <GroupedFooter>{reason}</GroupedFooter>
          {command ? (
            <>
              <Gap />
              <CommandBlock command={command} />
            </>
          ) : null}
        </>
      ) : null}
    </>
  );
}

/**
 * "Para liberar mais", as the web's: granting happens on the computer. Where the agentes.chat app runs it, "Liberar
 * uma pasta" asks the app there to open the system's folder picker for whoever is at it; elsewhere how to do it
 * there, the command folded as the way without the app.
 */
function GrantSection({ machine: m }: { machine: Machine }) {
  const { t } = useTranslation();
  const toast = useToast();
  const ask = useAskMachineFolder(useOrgId());
  // A folder allowed there (picked, or any other way, a folder already allowed given to more agents too) ends the wait.
  const folders = JSON.stringify(m.access?.folders ?? []);
  const [askedAt, setAskedAt] = useState<string | null>(null);
  const waiting = askedAt !== null && askedAt === folders;
  // In system mode the runner's settings are root's (ADR 0057): allowing takes the computer's administrator.
  const system = m.mode === "system";
  const app = allowsInApp(m.os);
  const grant = grantCommand(m, t("machines.access.pathPlaceholder"), t("machines.access.agentPlaceholder"));
  return (
    <>
      <GroupedHeader>{t("machines.access.grantTitle")}</GroupedHeader>
      {m.canManage && m.folderPick ? (
        <>
          <GroupedFooter>
            {waiting
              ? t("machines.access.pickWaiting", { machine: m.name })
              : t("machines.access.pickText", { machine: m.name })}
          </GroupedFooter>
          <Gap />
          <Button
            variant="primary"
            wide
            label={t("machines.access.pick")}
            loading={ask.isPending}
            onPress={() =>
              ask.mutate(
                { machineId: m.id },
                {
                  onSuccess: () => {
                    setAskedAt(folders);
                    toast({ title: t("machines.access.picked", { machine: m.name }), icon: "check" });
                  },
                  onError: (err) => toast({ title: errorText(t, err), icon: "x" }),
                },
              )
            }
          />
        </>
      ) : m.canManage && app ? (
        // The app's path is the way, said in one line; the command folds under it for a computer without the app.
        <>
          <GroupedFooter>
            {t("machines.access.grantText", { device: t(`machines.thisMac.device.${computerKind(m.os)}`) })}
          </GroupedFooter>
          <TerminalFallback command={grant} label={t("machines.access.grantTerminalMore")} />
        </>
      ) : m.canManage ? (
        // No app there: the command is the way, shown open.
        <>
          <GroupedFooter>
            {system ? t("machines.access.grantTextAdmin") : t("machines.access.grantTextTerminal")}
          </GroupedFooter>
          <CommandBlock command={grant} />
        </>
      ) : (
        <GroupedFooter>
          {m.pairedBy
            ? t("machines.access.grantOnlyOwner", { name: m.pairedBy.name })
            : t("machines.page.readOnlyNobody")}
        </GroupedFooter>
      )}
    </>
  );
}

/**
 * A folder a computer allows, pushed over its page (the web's folder menu, as a screen): who uses it, each one taken
 * off it on their own, or the folder taken away for everyone. Allowing it again happens only on the computer itself.
 */
export function FolderScreen({ machineId, path }: { machineId: string; path: string }) {
  const { t } = useTranslation();
  const machines = useMachines(useOrgId());
  const m = machines.data?.find((x) => x.id === machineId);
  const nameOf = useAgentName(m);
  const askReduce = useAskReduce(machineId);
  const grant = m?.access?.folders.find((f) => f.path === path);
  const folder = folderName(path);
  return (
    <SettingsPage title={folder}>
      <GroupedFooter>{path}</GroupedFooter>
      {machines.isLoading ? <SkeletonList rows={2} /> : null}
      {machines.isError && !machines.data ? <LoadFailed onRetry={() => void machines.refetch()} /> : null}
      {grant && m && canReduceAccess(m) ? (
        <>
          <GroupedHeader>{t("machines.access.usedBy", { folder })}</GroupedHeader>
          {grant.agents.length > 0 ? (
            <GroupedList>
              {grant.agents.map((id) => (
                <GroupedRow
                  key={id}
                  leading={<AgentFace agentId={id} size={rowFace(30)} live={false} />}
                  label={nameOf(id)}
                  // The row's ×: this agent alone off the folder (the system's confirmation first).
                  remove={{
                    label: t("machines.access.remove"),
                    onPress: () => askReduce({ kind: "folder", path, agent: { id, name: nameOf(id) } }),
                  }}
                />
              ))}
            </GroupedList>
          ) : (
            <GroupedFooter>{t("machines.access.nobody")}</GroupedFooter>
          )}
          <Gap />
          <GroupedList>
            <GroupedRow
              label={t("machines.access.removeAll")}
              danger
              centered
              onPress={() => askReduce({ kind: "folder", path }, goBack)}
            />
          </GroupedList>
        </>
      ) : null}
    </SettingsPage>
  );
}

/** Renomear, pushed over a computer's page: its name (how people and agents see it); "Salvar" saves and goes back. */
export function RenameMachineScreen({ machineId }: { machineId: string }) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const machines = useMachines(orgId);
  const action = useMachineAction(orgId);
  const m = machines.data?.find((x) => x.id === machineId);
  const [name, setName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const value = name ?? m?.name ?? "";
  const clean = value.trim();
  const ready = Boolean(m) && clean.length > 0 && clean !== m?.name && !action.isPending;
  // Back with a new name not saved asks first.
  const leave = useUnsavedGuard(Boolean(m) && name !== null && clean !== m?.name);
  const save = () => {
    if (!m || !ready) return;
    action.mutate(
      { machineId: m.id, action: "rename", name: clean },
      {
        onSuccess: () => {
          successHaptic();
          leave();
          goBack();
        },
        onError: (err) => setError(errorText(t, err)),
      },
    );
  };
  return (
    <SettingsPage
      title={t("machines.renameTitle")}
      action={{ label: t("common.save"), disabled: !ready, onPress: save }}
      locked={action.isPending}
    >
      <GroupedHeader hint={{ name: t("common.about", { label: t("machines.name") }), text: t("machines.nameHelp") }}>
        {t("machines.name")}
      </GroupedHeader>
      <TextArea
        value={value}
        onChangeText={(v) => {
          setName(v);
          setError(null);
        }}
        multiline={false}
        minHeight={50}
        maxLength={80}
        returnKeyType="done"
        onSubmitEditing={save}
        accessibilityLabel={t("machines.name")}
      />
      {error ? (
        <Text variant="footnote" tone="danger" style={styles.error} accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : null}
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  oneClicks: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  missing: { paddingTop: 40 },
  error: { paddingTop: 8, paddingHorizontal: 16 },
});
