import type { AgentBrain } from "@agenteschat/client";
import { useComputerSetup, useMachines } from "@agenteschat/client";
import { CLI_OF_BRAIN } from "@agenteschat/client/lib/activity";
import { computerNameOf, setupView } from "@agenteschat/client/lib/computer";
import { brainTool, cliCommandWayOut, installableCli, machineTitle } from "@agenteschat/client/lib/machines";
import { gateLine, unsupportedGate } from "@agenteschat/client/lib/no-ai";
import { isPersonal } from "@agenteschat/client/lib/workspace-mode";
import { SettingNote } from "@agenteschat/ui";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ToolOffWayOut } from "@/components/devices/ToolOneClick";
import { useOrg } from "@/components/org-context";
import { ToolsOffHereNote, useIsThisMac } from "@/components/ThisMac";
import { useComputerEdition } from "@/components/WorkspaceComputer";
import { CliFetchLine } from "./CliFetchLine";
import { CliMissing } from "./CliMissing";

/**
 * The program an agent thinks with, off or missing on its computer: which, and the way out right there (turn it on,
 * install or update it, look again), or how far its fetch is. `line`: the caller's own words for why it can't think
 * there, said where there is no installer to offer. Nothing for one that thinks with an API key on a computer whose
 * programs are on.
 */
export function ProgramWayOut({ view, line }: { view: AgentBrain; line?: ReactNode }) {
  const { org } = useOrg();
  const { t } = useTranslation();
  const machine = useMachines(org.id).data?.find((m) => m.id === view.computer?.machineId);
  const here = useIsThisMac(org.id, view.computer?.machineId ?? "");
  const kind = view.brain === "model" ? null : view.brain;
  const reason = view.options.find((o) => o.kind === kind)?.reason;
  const connected = machine && machine.kind !== "managed" ? machine : null;
  const missing =
    kind &&
    connected &&
    (reason === "not_installed" || reason === "cant_start" || reason === "cli_outdated") &&
    (installableCli(kind) || cliCommandWayOut(t, kind, connected, reason, connected.name))
      ? reason
      : null;
  return (
    <>
      {kind && connected && missing ? (
        <CliMissing machine={connected} kind={kind} computer={connected.name} reason={missing} />
      ) : (
        line
      )}
      {kind && connected && reason === "tool_off" ? (
        <ToolOffWayOut machine={connected} tool={brainTool(kind)} />
      ) : (
        here && view.options.some((o) => o.reason === "tool_off") && <ToolsOffHereNote />
      )}
      {kind && machine && <CliFetchLine machine={machine} cli={CLI_OF_BRAIN[kind]} />}
    </>
  );
}

/** The same with its own words, for a dialog that reads only the agent's brain ("Quem pensa" from anywhere). */
export function ProgramNotes({ view }: { view: AgentBrain }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const edition = useComputerEdition(org.id);
  const setup = useComputerSetup(org.id);
  const machine = useMachines(org.id).data?.find((m) => m.id === view.computer?.machineId);
  const reason = view.brain === "model" ? undefined : view.options.find((o) => o.kind === view.brain)?.reason;
  const said =
    view.brain !== "model" && view.computer && reason
      ? gateLine(t, {
          gate: unsupportedGate(reason, edition, setupView(setup.data, setup.dataUpdatedAt)),
          edition,
          kind: view.brain,
          computer: computerNameOf(
            t,
            org.name,
            machineTitle(machine ?? view.computer, t("machines.host.label")),
            isPersonal(org),
          ),
          machine: machine ?? null,
        })
      : null;
  return <ProgramWayOut view={view} line={said && <SettingNote icon="alert">{said.text}</SettingNote>} />;
}
