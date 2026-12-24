import type { MachineAccount } from "@agenteschat/client";
import { keys, useAiAccounts, useMachines } from "@agenteschat/client";
import { accountInLine, againLogin, groupPlans } from "@agenteschat/client/lib/ai-accounts";
import { firstName } from "@agenteschat/client/lib/format";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { noAiLockedLine, PLAN_CHOICES, planLabel, planOfAccount } from "@agenteschat/client/lib/no-ai";
import { isPlanId, signInProviderOf } from "@agenteschat/client/lib/plans";
import { useQueryClient } from "@tanstack/react-query";
import { useLocalSearchParams } from "expo-router";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import { Button, SkeletonList, useToast } from "@/ui";
import { useAiAccountsOnScreen } from "../island/island";
import { useOpenDm } from "../new/useOpenDm";
import { useColors, useDirectory, useMeId, useOwnerRoles } from "../shared/hooks";
import { ownerNameIn } from "../shared/owner";
import { PushedHeader } from "../shared/parts";
import { AddAccount } from "./AddAccount";
import { HaveStep, HomeStep } from "./ConnectHome";
import { KeyStep } from "./ConnectKey";
import { PlanMark, PlanStep, useSceneComputer } from "./ConnectPlan";
import { ConnectScene } from "./ConnectScene";
import { CoverStep } from "./CoverStep";
import {
  addsAi,
  askOf,
  type ConnectAiFlow,
  endConnectAi,
  type PushedPage,
  startConnectAi,
  useConnectAi,
} from "./connect-flow";
import { type FlowView, firstView } from "./logic";
import { Note, PlanHoldNote, usePlanHold } from "./parts";
import { type Flow, useFlow } from "./use-connect-flow";

/**
 * "Conectar uma IA" (`/connect-ai`, what it was opened for in `ConnectAiAsk`): the first page of the one flow that adds
 * an AI (ADR 0061, addendum of 2026-12-21), which starts it from its address. For an agent that waits for an AI it asks
 * only which one, puts it on that agent and ends there. For a team that waits, for nobody in particular or asked for as
 * "Adicionar IA", it ends in "Quem usa?", whoever it was for checked. Each question is a page pushed over the one before
 * (`ConnectAiPushed`), under the same sky, so the system's back (the bar's button and the edge swipe) goes one page
 * back. A message that asked for a plan or a key opens on that page. Connected from a message, its agent answers it by
 * itself.
 */
export function ConnectAiStart() {
  const params = useLocalSearchParams<Partial<Record<string, string>>>();
  // Started on the first render, so every page reads it from its first frame; ended when this page leaves the stack
  // (the back from it, or Pronto taking the whole flow away).
  const [id] = useState(() => startConnectAi(askOf(params)));
  useEffect(() => () => endConnectAi(id), [id]);
  return <ConnectAiScreen flowId={id} depth={1} />;
}

/** A page of the flow past its first (`/connect-ai/<page>?s=<flow>&d=<depth>&choice=<plan>`). */
export function ConnectAiPushed({ page }: { page: PushedPage["page"] }) {
  const { s, d, choice } = useLocalSearchParams<{ s?: string; d?: string; choice?: string }>();
  const view: PushedPage =
    page === "plan" ? { page, choice: PLAN_CHOICES.find((c) => c === choice) ?? "claude" } : { page };
  return <ConnectAiScreen flowId={s ?? ""} depth={Math.max(1, Number(d) || 1)} view={view} />;
}

function ConnectAiScreen({ flowId, depth, view }: { flowId: string; depth: number; view?: PushedPage }) {
  const { t } = useTranslation();
  const c = useColors();
  const live = useConnectAi(flowId);
  // Pronto takes the flow's pages away together: a page still sliding off once the flow ended keeps what it showed.
  const last = useRef(live);
  if (live) last.current = live;
  const flow = live ?? last.current;
  // The account it signs in again is this page's own.
  useAiAccountsOnScreen(flow?.ask.again !== undefined);
  if (!flow)
    // Opened by its address alone, with no flow under it: the bar and its back, nothing to ask.
    return (
      <View style={[styles.screen, { backgroundColor: c.grouped }]}>
        <PushedHeader title={t("connectAi.title.any")} solid={false} grouped />
      </View>
    );
  return <FlowPage flowId={flowId} flow={flow} depth={depth} {...(view ? { view } : {})} />;
}

/** The page asked for, or, on the first, the one the flow opens on; what stops the flow whole in its place. */
function FlowPage({
  flowId,
  flow,
  depth,
  view: pushed,
}: {
  flowId: string;
  flow: ConnectAiFlow;
  depth: number;
  view?: PushedPage;
}) {
  const { t } = useTranslation();
  const { orgId, org } = useOrg();
  const hold = usePlanHold(orgId, org);
  const f = useFlow(flowId, flow, depth);
  const { ask } = flow;
  // On a billing hold nothing connects, whatever was asked; and until the agents load, which way it opens isn't known.
  if (hold || !f)
    return (
      <CoverStep
        scene={(y, height) => <ConnectScene y={y} height={height} agents={f?.cast ?? []} asleep />}
        title={t(addsAi(ask) ? "aiFlow.title" : "connectAi.title.any")}
      >
        {hold ? <PlanHoldNote org={org} keys={ask.intent === "api_key"} inset /> : <SkeletonList rows={3} />}
      </CoverStep>
    );
  if (f.way === "locked") return <LockedStep f={f} />;
  const view: FlowView = pushed ?? firstView(f.way, ask, f.mayAddKey);
  const page =
    view.page === "home" ? (
      <HomeStep f={f} />
    ) : view.page === "have" ? (
      <HaveStep f={f} />
    ) : view.page === "plan" ? (
      <PlanStep f={f} flow={flow} choice={view.choice} listed={depth > 1} />
    ) : (
      <KeyStep f={f} flow={flow} />
    );
  return ask.again && !pushed ? <AgainStep f={f} accountId={ask.again} gone={page} /> : page;
}

/** Someone else's agent, whose AI this person can't set: who does, and the way to them. */
function LockedStep({ f }: { f: Flow }) {
  const { t } = useTranslation();
  const dir = useDirectory();
  const meId = useMeId();
  const roles = useOwnerRoles();
  const openDm = useOpenDm();
  const [agent] = f.cast;
  if (!agent) return null;
  const owner = agent.ownerUserId === meId ? undefined : dir.memberById.get(agent.ownerUserId ?? "");
  return (
    <CoverStep
      scene={(y, height) => <ConnectScene y={y} height={height} agents={f.cast} asleep />}
      title={t("connectAi.titleFor", agentGrammar(agent.name))}
      {...(owner
        ? {
            foot: (
              <Button
                variant="primary"
                wide
                label={t("audience.messageOwner", { owner: firstName(owner.name) })}
                onPress={() => void openDm({ userId: owner.userId }, { push: true })}
              />
            ),
          }
        : {})}
    >
      <Note icon="lock" inset>
        {noAiLockedLine(t, agent, ownerNameIn(agent, dir.memberById, roles))}
      </Note>
    </CoverStep>
  );
}

type Login = MachineAccount & { machineId: string; computer: string };

/**
 * "Entrar de novo" (a coding plan: its new key) on one of the person's accounts, from wherever it is said to be out:
 * that account alone, the agents that think with it asleep on the sky. It signs in the account's first login out (else
 * one unchecked, else its first). `gone`: the account isn't there any more, and what adds one opens in its place.
 */
function AgainStep({ f, accountId, gone }: { f: Flow; accountId: string; gone: ReactNode }) {
  const { t } = useTranslation();
  const { orgId } = useOrg();
  const dir = useDirectory();
  const qc = useQueryClient();
  const toast = useToast();
  const { data, isPending } = useAiAccounts(orgId);
  const machines = useMachines(orgId);
  // The login it began on is the one it ends on: signing in changes which one is out.
  const kept = useRef<{ login: Login; logins: Login[] }>(undefined);
  if (!kept.current && data) {
    const group = groupPlans<Login>(data.accounts.filter((a) => a.mine)).find((g) =>
      g.logins.some((l) => l.id === accountId),
    );
    const login = group && againLogin(group);
    if (group && login) kept.current = { login, logins: group.logins };
  }
  const a = kept.current?.login;
  const computer = useSceneComputer(a?.machineId);
  if (!a && !isPending) return gone;
  const using = new Set(kept.current?.logins.flatMap((l) => l.usedByIds ?? []));
  const cast = dir.agents.filter((x) => using.has(x.id));
  const provider = signInProviderOf(a?.provider);
  return (
    <CoverStep
      scene={(y, height) => (
        <ConnectScene
          y={y}
          height={height}
          agents={cast}
          asleep
          computer={computer}
          mark={a ? <PlanMark choice={planOfAccount(a)} /> : undefined}
        />
      )}
      title={
        a
          ? t(isPlanId(a.provider) ? "aiAccounts.page.newKey" : "agentPage.work.brain.add.againTitle", {
              brand: planLabel(t, planOfAccount(a)),
            })
          : t("aiAccounts.page.signInAgain")
      }
      line={a ? accountInLine(t, a) : ""}
      fields
    >
      {a ? (
        <AddAccount
          machineId={a.machineId}
          kind={a.kind}
          computer={a.computer || (machines.data?.find((m) => m.id === a.machineId)?.name ?? "")}
          again={a.id}
          email={a.email}
          {...(provider ? { provider } : {})}
          onAdded={() => {
            for (const k of [keys.aiAccounts(orgId), keys.planUsage(orgId), keys.agents(orgId), keys.agentPages(orgId)])
              void qc.invalidateQueries({ queryKey: k });
            toast({ title: t("aiFlow.connected", { name: accountInLine(t, a) }), icon: "check" });
            f.leave();
            f.answer();
          }}
        />
      ) : (
        <SkeletonList rows={2} />
      )}
    </CoverStep>
  );
}

const styles = StyleSheet.create({ screen: { flex: 1 } });
