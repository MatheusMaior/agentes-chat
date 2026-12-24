import type { Agent, MachineAccount } from "@agenteschat/client";
import { keys, useAiAccounts, useComputerSetup, useMachines } from "@agenteschat/client";
import { accountInLine } from "@agenteschat/client/lib/ai-accounts";
import { computerEdition, WORKSPACE_COMPUTER_KIND } from "@agenteschat/client/lib/computer";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { computerShape, computerState } from "@agenteschat/client/lib/machines";
import {
  type PlanChoice,
  type PlanGate,
  planLabel,
  planMark,
  planOfAccount,
  planTitle,
} from "@agenteschat/client/lib/no-ai";
import { isRightHand } from "@agenteschat/client/lib/right-hand";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/providers/org";
import { ProviderLogo, SkeletonList, useToast } from "@/ui";
import { router } from "@/ui/navigation";
import { editNewAgent } from "../agents/new-agent-flow";
import { PlanSteps, PlanWithoutAgent, useGatesWithoutAgent, usePlanGates } from "./ConnectAiSteps";
import { AgentThinks, type Thinks } from "./ConnectEnd";
import { ConnectScene } from "./ConnectScene";
import { CoverStep } from "./CoverStep";
import { type ConnectAiFlow, connectAiNow, patchConnectAi } from "./connect-flow";
import { PLAN_POLL_MS, pollsPlan } from "./logic";
import type { Flow } from "./use-connect-flow";

/** A plan's mark on the sky. */
export const PlanMark = ({ choice }: { choice: PlanChoice }) => <ProviderLogo id={planMark(choice)} size="sm" />;

/** The computer an account goes on, as the sky draws it; null where there is none, or it isn't known yet. */
export function useSceneComputer(machineId: string | undefined) {
  const { orgId } = useOrg();
  const cloud = computerEdition(useComputerSetup(orgId).data) === "cloud";
  const machine = useMachines(orgId, !cloud).data?.find((m) => m.id === machineId);
  if (cloud) return { kind: WORKSPACE_COMPUTER_KIND, state: "online" as const };
  return machine ? { kind: computerShape(machine), state: computerState(machine) } : null;
}

/** Computers live in the app: no site opens for one. */
const toComputer = () => router.push("/computer-setup" as never);

/** A plan's page: its sign-in for the one agent that waits, else for nobody in particular. */
export function PlanStep({
  f,
  flow,
  choice,
  listed,
}: {
  f: Flow;
  flow: ConnectAiFlow;
  choice: PlanChoice;
  /** The page before listed what they have already (`HomeStep`): nothing of it is offered again. */
  listed: boolean;
}) {
  return f.one ? (
    <PlanForAgent f={f} flow={flow} one={f.one} choice={choice} listed={listed} />
  ) : (
    <PlanForAny f={f} flow={flow} choice={choice} />
  );
}

/**
 * Asks again for a plan's gate while it waits, and keeps for the whole flow that it did: once the computer is ready,
 * every plan's page says so.
 */
function useWaits(f: Flow, gate: PlanGate, asks: boolean, setPolls: (on: boolean) => void) {
  useEffect(() => setPolls(asks), [asks, setPolls]);
  const preparing = gate.state === "preparing";
  useEffect(() => {
    if (preparing && !connectAiNow(f.id)?.waited) patchConnectAi(f.id, { waited: true });
  }, [preparing, f.id]);
}

/** The plan's sign-in on the agent's computer (`PlanSteps`), its end in place: the agent thinks with it now. */
function PlanForAgent({
  f,
  flow,
  one,
  choice,
  listed,
}: {
  f: Flow;
  flow: ConnectAiFlow;
  one: Agent;
  choice: PlanChoice;
  listed: boolean;
}) {
  const { t } = useTranslation();
  const { orgId } = useOrg();
  const [polls, setPolls] = useState(false);
  const gates = usePlanGates(orgId, one.id, polls ? PLAN_POLL_MS : false);
  const gate = gates.gateOf(choice);
  useWaits(f, gate, pollsPlan(gate, gates.edition), setPolls);
  const [now, setNow] = useState<Thinks | null>(null);
  // The row of what they have that asked for this sign-in, as it was when the page was pushed.
  const [login] = useState(() => (flow.login?.choice === choice ? flow.login : null));
  const { view } = gates;
  const computer = useSceneComputer(view?.computer?.machineId);
  if (now) return <AgentThinks f={f} agent={one} now={now} />;
  const { email } = f.ask;
  // The login signed in again: the one a row asked for, else the agent's own when it is out.
  const asked = login ? login.again : email ? undefined : view?.account;
  const again = view?.accounts.find((a) => a.id === asked && a.status === "signed_out" && planOfAccount(a) === choice);
  return (
    <CoverStep
      scene={(y, height) => (
        <ConnectScene
          y={y}
          height={height}
          agents={[one]}
          asleep={f.asleep}
          computer={computer}
          mark={<PlanMark choice={choice} />}
        />
      )}
      title={again ? t("agentPage.work.brain.add.againTitle", { brand: planLabel(t, choice) }) : planTitle(t, choice)}
      line={
        again
          ? t("agentPage.work.brain.add.againNote", { ...agentGrammar(one.name), account: accountInLine(t, again) })
          : ""
      }
      fields
    >
      {!view && !gates.failed ? (
        <SkeletonList rows={3} />
      ) : (
        <PlanSteps
          choice={choice}
          gates={gates}
          agentId={one.id}
          agentName={one.name}
          waited={flow.waited || f.ask.ready === "1"}
          listed={listed}
          {...(login ? { login } : choice === "claude" && email ? { login: { email } } : {})}
          {...(f.mayAddKey ? { onKey: () => f.go({ page: "key" }) } : {})}
          onComputer={toComputer}
          onDone={(account) => {
            setNow({ choice, account });
            f.answer();
          }}
        />
      )}
    </CoverStep>
  );
}

/**
 * The plan's sign-in for nobody in particular (`PlanWithoutAgent`), on the computer of whoever it was asked for (of
 * several, one this person adds accounts to), else on the first that takes it: then who uses it is asked, or, from the
 * create-agent step, the agent being made does.
 */
function PlanForAny({ f, flow, choice }: { f: Flow; flow: ConnectAiFlow; choice: PlanChoice }) {
  const { t } = useTranslation();
  const { orgId } = useOrg();
  const qc = useQueryClient();
  const toast = useToast();
  const [polls, setPolls] = useState(false);
  const gates = useGatesWithoutAgent(orgId, useAskedComputer(f), polls ? PLAN_POLL_MS : false);
  const { gate, computer } = gates.at(choice);
  useWaits(f, gate, pollsPlan(gate, gates.edition), setPolls);
  const done = (a: MachineAccount) => {
    for (const k of [keys.aiAccounts(orgId), keys.planUsage(orgId), keys.brainMachines(orgId), keys.agentPages(orgId)])
      void qc.invalidateQueries({ queryKey: k });
    if (f.ask.forNew !== "1") return f.added({ account: a.id });
    toast({ title: t("aiFlow.connected", { name: accountInLine(t, a) }), icon: "check" });
    f.leave();
  };
  const onFree = (machineId: string) => {
    if (f.ask.forNew !== "1") return f.added({ own: { kind: "opencode", machineId } });
    editNewAgent({ aiPick: { brain: "opencode", machineId, account: null, model: null }, optionsBefore: null });
    f.leave();
  };
  const scene = useSceneComputer(computer?.machineId);
  return (
    <CoverStep
      scene={(y, height) => (
        <ConnectScene
          y={y}
          height={height}
          agents={f.cast}
          asleep={f.asleep}
          computer={scene}
          mark={<PlanMark choice={choice} />}
        />
      )}
      title={planTitle(t, choice)}
      fields
    >
      <PlanWithoutAgent
        choice={choice}
        gates={gates}
        waited={flow.waited || f.ask.ready === "1"}
        {...(f.mayAddKey ? { onKey: () => f.go({ page: "key" }) } : {})}
        onComputer={toComputer}
        onDone={done}
        onFree={onFree}
      />
    </CoverStep>
  );
}

/** The computer of the agents a flow was opened for: of several, one this person adds accounts to. */
export function useAskedComputer(f: Flow): string | undefined {
  const { orgId } = useOrg();
  const asked = f.ask.agentId !== undefined || f.way === "connect";
  const machines = useMachines(orgId, asked).data;
  const computers = useAiAccounts(orgId, asked).data?.computers;
  if (!asked) return undefined;
  // The right hand has none, so it never picks one.
  const ids = new Set(f.cast.filter((a) => !isRightHand(a)).map((a) => a.id));
  const hosts = machines?.filter((m) => m.agents.some((a) => ids.has(a.id))) ?? [];
  return (hosts.find((m) => computers?.some((c) => c.machineId === m.id && c.canAdd)) ?? hosts[0])?.id;
}
