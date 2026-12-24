import type { Agent, Credential, MachineAccount } from "@agenteschat/client";
import { keys, useAgentBrain, useApi } from "@agenteschat/client";
import { accountInLine, ownSignInLower } from "@agenteschat/client/lib/ai-accounts";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { FREE_PLAN, kindOf, maySetAgentAi, type PlanChoice, planLabel } from "@agenteschat/client/lib/no-ai";
import { geminiPersonal, planOf, planReplies } from "@agenteschat/client/lib/plans";
import { isRightHand, type SavedKey } from "@agenteschat/client/lib/right-hand";
import type { AiSource } from "@agenteschat/client/lib/who-uses";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import { Button, Icon, useToast } from "@/ui";
import { SPACE } from "@/ui/rhythm";
import { usePersonalView } from "../settings/hooks";
import { useDirectory, useMeId } from "../shared/hooks";
import { PlanMark } from "./ConnectPlan";
import { ConnectScene } from "./ConnectScene";
import { CoverStep } from "./CoverStep";
import { keyEnding, showPlanReplies } from "./logic";
import { openConnectAi } from "./NoAiCard";
import { AnswersLine, Note, useSaid } from "./parts";
import type { Flow } from "./use-connect-flow";
import { openWhoUses } from "./WhoUses";

/**
 * What the flow's one agent thinks with now: a plan's account (null: the computer's own sign-in), or a key with what
 * moving the agent onto it came to.
 */
export type Thinks =
  | { choice: PlanChoice; account: MachineAccount | null }
  | { key: Credential; outcome: SavedKey | null };

/**
 * The flow's end, in the place of the step that connected it: the day over the agent, awake, what it thinks with and
 * whom it answers there. Then on to more agents on the same AI ("Quem usa?"), or, with no other this person may set,
 * another account of the same maker. Nothing goes back to a step already done.
 */
export function AgentThinks({ f, agent, now }: { f: Flow; agent: Agent; now: Thinks }) {
  const { t } = useTranslation();
  const { orgId, org } = useOrg();
  const meId = useMeId();
  const dir = useDirectory();
  const brain = useAgentBrain(orgId, agent.id).data;
  const hand = isRightHand(agent);
  const onKey = "key" in now;
  const ending = onKey ? keyEnding(t, now.key, now.outcome) : null;
  const day = ending?.day ?? true;
  const title = ending
    ? ending.title
    : t("connectAi.result.thinks", {
        ...agentGrammar(agent.name),
        label: onKey ? "" : now.account ? accountInLine(t, now.account) : ownSignInLower(t, kindOf(now.choice)),
      });
  const line = [ending?.line, hand ? t(onKey ? "aiFlow.onKey" : "aiFlow.onlyYou") : null].filter(Boolean).join(" ");
  useSaid([title, line].filter(Boolean).join(". "));
  const at = brain?.computer?.machineId;
  const source: AiSource | null = onKey
    ? { key: now.key.id }
    : now.account
      ? { account: now.account.id }
      : at
        ? { own: { machineId: at, kind: kindOf(now.choice) } }
        : null;
  const others = dir.agents.some((a) => a.id !== agent.id && !isRightHand(a) && maySetAgentAi(a, meId, org));
  const next =
    others && source ? (
      <Button
        variant="secondary"
        wide
        label={t("aiFlow.more")}
        onPress={() => {
          f.leave();
          openWhoUses(source);
        }}
      />
    ) : onKey ? null : (
      <Button
        variant="secondary"
        wide
        label={t("aiAccounts.addFlow.another", { brand: planLabel(t, now.choice) })}
        onPress={() => {
          f.leave();
          openConnectAi({ add: "1", plan: now.choice });
        }}
      />
    );
  return (
    <CoverStep
      scene={(y, height) => (
        <ConnectScene
          y={y}
          height={height}
          agents={[agent]}
          mark={onKey ? <Icon name="key" size={18} /> : <PlanMark choice={now.choice} />}
          asleep={!day}
          day={day}
        />
      )}
      title={title}
      line={line || (onKey ? "" : <AgentAnswers agent={agent} choice={now.choice} account={now.account} />)}
      day={day}
      onEnd={f.leave}
      foot={
        <View style={styles.foot}>
          {next}
          <Button variant="primary" wide label={t("connectAi.done")} onPress={f.leave} />
        </View>
      }
    >
      {!onKey && now.account?.kind === "antigravity" && geminiPersonal(now.account) ? (
        <Note icon="info" inset>
          {t("connectAi.plan.gemini.warning")}
        </Note>
      ) : null}
    </CoverStep>
  );
}

/**
 * Whom the agent answers on the person's plan (ADR 0059 §5), the web's `PlanAudience`: only them, with the way to let
 * the team in, or everyone who may talk to it.
 */
function AgentAnswers({
  agent,
  choice,
  account,
}: {
  agent: Agent;
  choice: PlanChoice;
  account: MachineAccount | null;
}) {
  const { t } = useTranslation();
  const { orgId } = useOrg();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const { solo } = usePersonalView();
  const view = useAgentBrain(orgId, agent.id).data;
  const [busy, setBusy] = useState(false);
  const kind = kindOf(choice);
  if (view?.brain !== kind) return null;
  const on = !view.onlyOwner;
  if (!showPlanReplies({ solo, on })) return null;
  // OpenCode's free models: nobody's subscription, so no terms of one.
  const free = choice === FREE_PLAN && account === null;
  const g = agentGrammar(agent.name);
  const says = planReplies(t, {
    on,
    agent: agent.name,
    brain: kind,
    plan: account?.plan ?? null,
    coding: planOf(choice),
  });
  const change = async () => {
    setBusy(true);
    try {
      const saved = await api.agents.setBrain(orgId, agent.id, { onlyOwner: on });
      qc.setQueryData(keys.agentBrain(orgId, agent.id), saved);
      void qc.invalidateQueries({ queryKey: keys.agents(orgId) });
      // The server keeps "Only some people" with nobody picked as it is.
      if (!on && saved.onlyOwner) toast({ title: t("aiAccounts.share.pickPeople", g), icon: "info" });
    } catch {
      toast({ title: t("agentPage.work.failed"), icon: "x" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <AnswersLine
      line={t(
        on ? "connectAi.team.audience.on" : free ? "aiAccounts.share.savedOwner" : "connectAi.team.audience.off",
        g,
      )}
      text={free ? null : says.text}
      action={t(on ? "connectAi.team.audience.unshare" : "connectAi.team.audience.share")}
      saving={busy}
      onPress={() => void change()}
    />
  );
}

const styles = StyleSheet.create({ foot: { gap: SPACE[2] } });
