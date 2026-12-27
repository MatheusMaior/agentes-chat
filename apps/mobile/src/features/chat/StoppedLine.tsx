import { type Message, type RunAccount, useAiAccounts } from "@agenteschat/client";
import { managesAgent, seesDetails } from "@agenteschat/client/lib/audience";
import { mayPickModel } from "@agenteschat/client/lib/brain-picker";
import { type StoppedNotice, stopLine, stopperOf } from "@agenteschat/client/lib/notices";
import { modelStandInKey } from "@agenteschat/client/lib/plan-usage";
import { planOf } from "@agenteschat/client/lib/plans";
import type { ReactNode } from "react";
import { Trans, useTranslation } from "react-i18next";
import { View } from "react-native";
import { useOrg } from "@/providers/org";
import { EventPill, EventPillAction, PixelStop } from "@/ui";
import { openAgentAi } from "../ai/AgentAiScreen";
import { openKeyForAll } from "../ai/AgentSetupScreen";
import { useColors, useWhen } from "../shared/hooks";
import { AccountRefText } from "./AccountRef";
import { eventRowFrame } from "./logic";
import { useRowDirectory, useRowMeId } from "./row-data";
import { useStoppedRun } from "./stopped-runs";

/**
 * A stopped task as one pill (ADR 0128): "You stopped Ada" only for who stopped it, "Ana stopped Ada" for anyone else,
 * "Lodi stopped Ada" when the right hand did at someone's word (with the reason given with the stop), the stop's time,
 * and Continue (`cont`, where the task can pick up again).
 * `fallback`: its words when no person stopped it (its cause) or nobody is known. Under the
 * stopped reply when it is in the conversation, else in the notice's place (`StoppedLine`).
 */
export function StopPill({
  agent,
  notice,
  at,
  byUserId,
  byAgentId,
  fallback,
  cont,
}: {
  /** The agent's name, as the sentence says it ("You stopped Ada"). */
  agent: string;
  /** The `run_stopped` notice the agent got: who, their name, the reason. */
  notice?: StoppedNotice | null;
  /** When the stop came (the notice's time). */
  at?: string | null;
  /** Without a notice: the person in the reply's meta. */
  byUserId?: string | null;
  /** Without a notice: the agent that stopped it at that person's word (the right hand). */
  byAgentId?: string | null;
  fallback: string;
  cont?: ReactNode;
}) {
  const { t } = useTranslation();
  const c = useColors();
  const dir = useRowDirectory();
  const when = useWhen();
  const meId = useRowMeId();
  const by = notice?.byUserId || byUserId || null;
  const stopper = stopperOf({ byUserId: by, byAgentId: notice?.byAgentId || byAgentId }, meId);
  const reason = notice?.reason;
  const sentence =
    stopLine(t, agent, stopper, {
      agent: (id) => notice?.byAgentName || dir.nameOf({ type: "agent", id }),
      person: (id) => notice?.byName || dir.nameOf({ type: "person", id }),
    }) ?? fallback;
  return (
    <EventPill
      mark={<PixelStop size={12} color={c.faint} moving={false} />}
      time={at ? when.time(at) : undefined}
      actions={cont}
    >
      {sentence}
      {reason ? ` · ${t("taskManager.stopped.reason", { reason })}` : null}
    </EventPill>
  );
}

/**
 * The `run_stopped` notice a person's stop leaves in the agent's conversation: nothing while the stopped reply is
 * here (its own pill says it, `stoppedRunsOf`), else its pill alone, as when a queued task is stopped before it wrote.
 */
export function StoppedLine({ message, notice, gap }: { message: Message; notice: StoppedNotice; gap: number }) {
  const { t } = useTranslation();
  const dir = useRowDirectory();
  const inReply = useStoppedRun(notice.runId);
  if (inReply) return null;
  const agent = dir.nameOf(message.author) || t("channel.unknownAgent");
  return (
    <View style={eventRowFrame(gap)}>
      <StopPill agent={agent} notice={notice} at={message.createdAt} fallback={t("mobile.chat.stopped.plain")} />
    </View>
  );
}

/** Under a reply that came at standard speed because Fast was refused (`meta.speedFallback`), with the way to the agent. */
export function SpeedFallbackLine({ message }: { message: Message }) {
  const { t } = useTranslation();
  const dir = useRowDirectory();
  const agent = dir.agentById.get(message.author.id ?? "");
  return (
    <EventPill
      mark="info"
      actions={
        agent && seesDetails(agent) ? (
          <EventPillAction label={t("chat.speedFallback.action")} onPress={() => openAgentAi(agent.id)} />
        ) : null
      }
    >
      {t("chat.speedFallback.text")}
    </EventPill>
  );
}

/** Under a reply that thought on another computer because the agent's own was full or away (`meta.spilled`). */
export function SpilledLine({ text }: { text: string }) {
  return <EventPill mark="laptop">{text}</EventPill>;
}

/**
 * Under a reply whose run went on with another AI account at its plan's limit (`meta.wentOn`): that account, pressable
 * for its card.
 */
export function WentOnLine({ account }: { account: RunAccount }) {
  return (
    <EventPill mark="swap">
      <Trans i18nKey="accountSwitch.wentOn" components={{ to: <AccountRefText account={account} /> }} />
    </EventPill>
  );
}

/**
 * Under a reply "Automático" gave with another model because the plan refused the one it maps to
 * (`meta.modelStandIn`). Whoever may change the agent gets "Usar o <modelo> em todos" (the key's screen, on that
 * model) when the key is theirs to share, and "Escolher modelo" (the agent's AI page).
 */
export function ModelStandInLine({ message, text }: { message: Message; text: string }) {
  const { t } = useTranslation();
  const { orgId } = useOrg();
  const dir = useRowDirectory();
  const meId = useRowMeId();
  const agent = dir.agentById.get(message.author.id ?? "");
  const may = mayPickModel(agent, meId, managesAgent(agent));
  const key = may ? modelStandInKey(message.meta) : null;
  const ai = useAiAccounts(orgId, Boolean(key));
  const account = key
    ? ai.data?.accounts.find((a) => a.id === key.account && a.machineId === key.machineId && a.status === "active")
    : undefined;
  return (
    <EventPill
      mark="info"
      actions={
        agent && may ? (
          <>
            {key && account && planOf(account.provider) ? (
              <EventPillAction
                label={t("chat.modelStandIn.useAll", { model: key.to })}
                onPress={() => openKeyForAll(key.machineId, key.account, key.model)}
              />
            ) : null}
            <EventPillAction label={t("chat.modelStandIn.pick")} onPress={() => openAgentAi(agent.id)} />
          </>
        ) : null
      }
    >
      {text}
    </EventPill>
  );
}
