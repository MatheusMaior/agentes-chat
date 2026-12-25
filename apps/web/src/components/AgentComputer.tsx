import type { Agent, ComputerTarget, Machine } from "@agenteschat/client";
import { useAgents, useComputer, useComputerSetup, useMachines, useSetComputerTarget } from "@agenteschat/client";
import { ownsAgentAs } from "@agenteschat/client/lib/agent-owner";
import {
  type NoComputer,
  noComputerChoice,
  type SetupView,
  setupPending,
  setupPortrait,
  setupView,
  WORKSPACE_COMPUTER_KIND,
} from "@agenteschat/client/lib/computer";
import { maintenanceOf } from "@agenteschat/client/lib/computer-maintenance";
import { errorText } from "@agenteschat/client/lib/errors";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import {
  computerShape,
  computerState,
  computerStateText,
  folderName,
  foldersOfAgent,
  machineTitle,
} from "@agenteschat/client/lib/machines";
import { can } from "@agenteschat/client/lib/permissions";
import { isRightHand } from "@agenteschat/client/lib/right-hand";
import { modeKey } from "@agenteschat/client/lib/workspace-mode";
import {
  Card,
  CardHeader,
  ComputerIcon,
  ComputerPortrait,
  Icon,
  InfoHint,
  Select,
  type SelectOption,
  SettingRow,
  SettingRows,
} from "@agenteschat/ui";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { ErrorState, LoadingLine } from "@/components/Loading";
import { MachineChip } from "@/components/machine-bits";
import { useOrg } from "@/components/org-context";
import { ReconnectThisMacButton, useIsThisMac } from "@/components/ThisMac";
import { SetupProgress } from "@/components/WorkspaceComputer";
import { useMyRoleIds } from "@/hooks/useMyRoleIds";
import { useToast } from "@/lib/toast";

/**
 * "Servidor do escritório · Online": a connected computer, turned on by whoever connected it, or the workspace's
 * own; who runs it is its name's ⓘ, and only being offline says more.
 */
function MachineTargetView({ target }: { target: Extract<ComputerTarget, { kind: "machine" }> }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  // In agentes for Mac, offline on this very Mac: reconnect from here (ADR 0036).
  const here = useIsThisMac(org.id, target.machineId);
  // The workspace's own computer: nobody connected it, nobody turns it on or off.
  const row = useMachines(org.id).data?.find((m) => m.id === target.machineId);
  const managed = row?.kind === "managed";
  const away = maintenanceOf(row);
  return (
    <span className="stack-4" style={{ gap: 4 }}>
      <span className="ac-hintline ac-captop">
        <span className="computer-machine__name">{target.name}</span>
        <InfoHint name={t("common.about", { label: target.name })}>
          {managed ? t("computerSetup.managedHint") : t("computer.machineHint")}
        </InfoHint>
      </span>
      {!managed && !target.online && !away?.away && (
        <span className="small muted">{here ? t("machines.thisMac.offline") : t("computer.machineOffline")}</span>
      )}
      {!target.online && here && (
        <span>
          <ReconnectThisMacButton orgId={org.id} />
        </span>
      )}
    </span>
  );
}

export const NO_COMPUTER = "none";

/**
 * The pickers' "no computer" option (`NO_COMPUTER`, `machineId` null) as it reads here (`noComputerChoice`): the
 * workspace's own computer on its way, or no computer at all.
 */
export function useNoComputer() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const setupQ = useComputerSetup(org.id);
  const setup = setupView(setupQ.data, setupQ.dataUpdatedAt);
  return {
    setup,
    /** The workspace's own computer is on its way: "no computer" stands for it, so its row isn't offered apart. */
    pending: setupPending(setup),
    /** `current`: the agent has no computer now (the option shows for it even when not offered). */
    choice: (current: boolean) => noComputerChoice(setup, current),
    label: (choice: NoComputer) =>
      choice === "workspace" ? t(modeKey(org, "computerSetup.title"), { org: org.name }) : t("computer.target.none"),
  };
}

/** The "no computer" option's line icon: the workspace's own computer, or none. */
export function NoComputerIcon({ choice }: { choice: NoComputer }) {
  if (choice === "none") return <Icon name="dash" size={16} />;
  return <ComputerIcon kind={WORKSPACE_COMPUTER_KIND} size={16} />;
}

/** Whether that computer is on, or away for our work on it. */
function TargetChip({ target }: { target: Extract<ComputerTarget, { kind: "machine" }> }) {
  const { org } = useOrg();
  const row = useMachines(org.id).data?.find((m) => m.id === target.machineId);
  return <MachineChip online={target.online} maintenance={maintenanceOf(row)} />;
}

/** The connected computer the agent uses, as its portrait: its kind and pause from the computers list. */
function TargetPortrait({ target }: { target: Extract<ComputerTarget, { kind: "machine" }> }) {
  const { org } = useOrg();
  const machines = useMachines(org.id);
  const m = machines.data?.find((x) => x.id === target.machineId);
  return (
    <ComputerPortrait
      className="agp-pc__logo"
      kind={computerShape(m)}
      state={m ? computerState(m) : target.online ? "online" : "offline"}
    />
  );
}

/** The workspace's own computer on its way, for an agent that gets it once it's ready. */
function WaitingForComputer({ view, title }: { view: SetupView; title: string }) {
  return (
    <span className="stack-4" style={{ gap: 6 }}>
      <span className="computer-machine__name ac-captop">{title}</span>
      <SetupProgress view={view} />
    </span>
  );
}

/**
 * Configurações › Computador: the computer the agent uses (a connected one, the workspace's own on its way, or
 * none) and the folders it may use there.
 */
export function AgentComputerPanel({ agent, machineNote }: { agent: Agent; machineNote?: ReactNode }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const pc = useComputer(org.id, agent.id);
  const noComputer = useNoComputer();
  if (pc.isLoading) return <LoadingLine width={240} />;
  if (pc.isError || !pc.data) return <p className="small muted">{t("agentPage.computer.unavailable")}</p>;
  const target = pc.data.target;
  const choice = target.kind === "machine" ? null : noComputer.choice(true);
  // No computer yet where the workspace's own is on its way: that one is the agent's (its first hello gives it).
  const waiting = choice === "workspace" ? noComputer.setup : null;
  return (
    <div className="agp-pc">
      <div className="agp-pc__now ac-faceline">
        {waiting ? (
          <ComputerPortrait
            className="agp-pc__logo"
            kind={WORKSPACE_COMPUTER_KIND}
            state={setupPortrait(waiting, false)}
          />
        ) : target.kind === "machine" ? (
          <TargetPortrait target={target} />
        ) : null}
        <span className="agp-pc__text">
          {waiting ? (
            <WaitingForComputer view={waiting} title={noComputer.label("workspace")} />
          ) : target.kind === "machine" ? (
            <MachineTargetView target={target} />
          ) : (
            <span className="stack-4" style={{ gap: 4 }}>
              <span className="computer-machine__name">{t("computer.target.none")}</span>
              <span className="small muted">{t("computer.target.noneText")}</span>
            </span>
          )}
        </span>
        {/* At the row's end, on its first line. */}
        {!waiting && target.kind === "machine" && (
          <span className="ac-captail ac-captop">
            <TargetChip target={target} />
          </span>
        )}
      </div>
      {machineNote && (
        <div className="stack-4" style={{ gap: 6 }}>
          {machineNote}
        </div>
      )}
      {target.kind === "machine" && <AgentMachineFolders agent={agent} machineId={target.machineId} />}
    </div>
  );
}

/**
 * "Pastas no computador": the folders of
 * its computer this agent may use beyond its own, as the machine reported them.
 * Read-only here: granting happens on the computer.
 */
function AgentMachineFolders({ agent, machineId }: { agent: Agent; machineId: string }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const machines = useMachines(org.id);
  const m = machines.data?.find((x) => x.id === machineId);
  if (!m) return null;
  const folders = foldersOfAgent(m.access, agent.id);
  const g = agentGrammar(agent.name);
  return (
    <div className="stack-4" style={{ gap: 6 }} data-agent-folders>
      <span className="ac-hintline">
        <span className="newag__label">{t("agentPage.computer.folders")}</span>
        {/* The workspace's own computer: nobody here allows more on it. */}
        {m.kind !== "managed" && (
          <InfoHint name={t("common.about", { label: t("agentPage.computer.folders") })}>
            {t("agentPage.computer.foldersHint")}
          </InfoHint>
        )}
      </span>
      {!m.access ? (
        <span className="small muted">
          {m.canManage
            ? t("agentPage.computer.foldersUnknown", { machine: m.name })
            : t("agentPage.computer.foldersHidden", { machine: m.name })}
        </span>
      ) : folders.length === 0 ? (
        <span className="small muted">{t("agentPage.computer.foldersOwn", g)}</span>
      ) : (
        <>
          <span className="small muted">{t("agentPage.computer.foldersMore", g)}</span>
          <ul className="agent-folders">
            {folders.map((f) => (
              <li key={f.path}>
                <Icon name="drive" size={14} />
                <span className="machine-folder__name">{folderName(f.path)}</span>
                <code>{f.path}</code>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

/**
 * "Qual computador cada agente usa": every agent and its computer, changed here at once. The current one comes from
 * the computers list (each says which agents use it); none there means no computer. Admins pick any computer; an
 * agent's owner, the ones they connected (the server checks again).
 */
export function AgentComputersCard() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const admin = can(org, "configure");
  const agents = useAgents(org.id);
  const machines = useMachines(org.id);
  const noComputer = useNoComputer();
  const list = agents.data ?? [];
  // With no computer at all there is nothing to choose: every agent would read "No computer" under the page's own
  // "No devices yet".
  if (machines.isSuccess && machines.data.length === 0) return null;
  return (
    <Card aria-labelledby="sec-agent-computers">
      <CardHeader id="sec-agent-computers" title={t("computers.agents.title")} />
      {agents.isLoading || machines.isLoading ? (
        <LoadingLine width={240} />
      ) : agents.isError && !agents.data ? (
        <ErrorState error={agents.error} onRetry={() => void agents.refetch()} />
      ) : list.length === 0 ? (
        <p className="small muted">{t("computers.agents.empty")}</p>
      ) : (
        <SettingRows>
          {list.map((a) => (
            <AgentComputerRow
              key={a.id}
              agent={a}
              admin={admin}
              machines={machines.data ?? []}
              noComputer={noComputer}
            />
          ))}
        </SettingRows>
      )}
    </Card>
  );
}

function AgentComputerRow({
  agent,
  admin,
  machines: all,
  noComputer,
}: {
  agent: Agent;
  admin: boolean;
  machines: Machine[];
  noComputer: ReturnType<typeof useNoComputer>;
}) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const myRoleIds = useMyRoleIds();
  const toast = useToast();
  const setTarget = useSetComputerTarget(org.id);
  const machines = noComputer.pending ? all.filter((m) => m.kind !== "managed") : all;
  const current = machines.find((m) => m.agents.some((a) => a.id === agent.id));
  const value = current?.id ?? NO_COMPUTER;
  const none = noComputer.choice(value === NO_COMPUTER);
  const choices = machines.filter((m) => admin || m.pairedBy?.id === me.user.id || m.id === value);
  // Each person picks where their own right hand works on its page (ADR 0175): its row here says which, and links there.
  const rightHand = isRightHand(agent);
  const canPick = !rightHand && (admin || ownsAgentAs(agent, me.user.id, myRoleIds)) && choices.length > 0;
  const iconOf = (id: string) =>
    id === NO_COMPUTER && none ? (
      <NoComputerIcon choice={none} />
    ) : (
      <ComputerIcon kind={computerShape(machines.find((m) => m.id === id))} size={16} />
    );
  const host = t("machines.host.label");
  const nameOf = (id: string) => {
    const m = machines.find((x) => x.id === id);
    return id === NO_COMPUTER ? noComputer.label(none ?? "none") : m ? machineTitle(m, host) : id;
  };
  const options: SelectOption[] = [
    ...(none
      ? [
          {
            value: NO_COMPUTER,
            label: noComputer.label(none),
            description:
              none === "workspace" && noComputer.setup ? t(noComputer.setup.chipKey) : t("computer.target.noneText"),
          },
        ]
      : []),
    ...choices.map((m) => ({
      value: m.id,
      label: machineTitle(m, host),
      description: computerStateText(t, m),
    })),
  ].map((o) => ({ ...o, leading: iconOf(o.value) }));
  return (
    <SettingRow
      lead={<AgentAvatar agentId={agent.id} size="sm" name={agent.name} />}
      title={agent.name}
      status={
        rightHand ? (
          <>
            {t("computers.agents.rightHandHint")}{" "}
            <Link
              className="ac-link"
              to="/org/$orgId/agents/$agentId"
              params={{ orgId: org.id, agentId: agent.id }}
              search={{ tab: "settings", sec: "computer" }}
            >
              {t("computers.agents.rightHandPick")}
            </Link>
          </>
        ) : undefined
      }
    >
      {canPick ? (
        <Select
          size="sm"
          className="computers-agent__pick"
          aria-label={t("computers.agents.pick", { name: agent.name })}
          value={value}
          options={options}
          disabled={setTarget.isPending}
          onValueChange={(v) => {
            if (v === value) return;
            setTarget.mutate(
              { agentId: agent.id, machineId: v === NO_COMPUTER ? null : v },
              {
                onSuccess: () => toast.show(t("computers.agents.saved", { name: agent.name, computer: nameOf(v) })),
                onError: (e) => toast.show(errorText(t, e), "error"),
              },
            );
          }}
          renderValue={(o) => (
            <span className="computers-agent__value">
              {o.leading}
              {o.label}
            </span>
          )}
        />
      ) : (
        <span className="computers-agent__value computers-agent__value--ro">
          {iconOf(value)}
          {nameOf(value)}
        </span>
      )}
    </SettingRow>
  );
}
