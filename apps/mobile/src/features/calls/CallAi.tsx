import { type CallAgentAi, useAgentStatuses, useAiStatus } from "@agenteschat/client";
import { callAiAsk, callAiBefore, callAiFix, callAiLine, callAiShort } from "@agenteschat/client/lib/call-ai";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import { Button, Text, useTheme } from "@/ui";
import { SPACE } from "@/ui/rhythm";
import { openAgentEdit } from "../agents/AgentEditScreen";
import { openConnectAi } from "../ai/NoAiCard";
import { type PlanShareAction, usePlanShare } from "../chat/PlanOwnerOnly";
import { openComputer } from "../computer/AgentComputerRow";
import { useDirectory, useMeId, useOrgId, useOwnerRoles } from "../shared/hooks";
import { ownerNameIn } from "../shared/owner";
import { useCallsOnOwnAi } from "./queries";

/**
 * Before the call, as the web's: why an agent's AI can't answer, in the chip's short words. Null when nothing is known
 * to stop it, and where the server's own AI answers for the agents in calls.
 */
export function useCallAiBefore(enabled = true): (agentId: string) => string | null {
  const { t, i18n } = useTranslation();
  const orgId = useOrgId();
  const dir = useDirectory();
  const ownAi = useCallsOnOwnAi();
  const ai = useAiStatus(orgId, enabled && ownAi).data;
  const statuses = useAgentStatuses(orgId, enabled && ownAi).data;
  return (agentId) => {
    if (!ownAi) return null;
    const why = callAiBefore(
      dir.agentById.get(agentId),
      ai?.agents.find((a) => a.agentId === agentId),
      statuses?.find((s) => s.agentId === agentId),
    );
    return why && callAiShort(t, why, i18n.language);
  };
}

/**
 * Why an agent isn't answering, over the call's controls, as the web's chip opens it: what the chip says, one sentence,
 * then the one way out, or who has it.
 */
export function CallAiCard({ agentId, ai, onClose }: { agentId: string; ai: CallAgentAi; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const { colors, shadows } = useTheme();
  const { org } = useOrg();
  const dir = useDirectory();
  const meId = useMeId() ?? "";
  const roles = useOwnerRoles();
  const agent = dir.agentById.get(agentId);
  const share = usePlanShare(agent);
  const name = dir.anyAgent(agentId)?.name ?? t("channel.unknownAgent");
  const fix = agent ? callAiFix(ai, agent, meId, org) : null;
  const go = (label: string, open: () => void): PlanShareAction[] => [
    {
      label,
      primary: true,
      onPress: () => {
        onClose();
        open();
      },
    },
  ];
  const shared = fix === "share" ? share : null;
  const actions =
    fix === "connect"
      ? go(t("connectAi.title.any"), () => openConnectAi({ agentId }))
      : fix === "budget"
        ? go(t("usageCard.raiseBudget"), () => openAgentEdit(agentId))
        : fix === "computer"
          ? go(t("outage.view"), () => openComputer(agentId))
          : (shared?.actions ?? []);
  return (
    <View style={[styles.card, { backgroundColor: colors.raised, boxShadow: shadows.e2 }]}>
      <Text variant="title">{callAiShort(t, ai, i18n.language)}</Text>
      <Text variant="subhead" tone="muted">
        {shared?.text ??
          callAiLine(
            t,
            ai,
            agent ?? { name, ownerUserId: null },
            (id) => dir.memberById.get(id)?.name,
            (id) => roles?.find((r) => r.id === id)?.name,
          )}
      </Text>
      {agent && fix === "ask" ? (
        <Text variant="subhead" tone="muted">
          {callAiAsk(t, ai, agent, ownerNameIn(agent, dir.memberById, roles))}
        </Text>
      ) : null}
      <View style={styles.actions}>
        {/* A question asked in place brings its own Cancel. */}
        {actions.length < 2 ? (
          <Button variant="secondary" label={t("mobile.phoneCall.close")} onPress={onClose} />
        ) : null}
        {actions
          .toSorted((a, b) => Number(a.primary ?? false) - Number(b.primary ?? false))
          .map((a) => (
            <Button
              key={a.label}
              variant={a.primary ? "primary" : "secondary"}
              label={a.label}
              disabled={shared?.busy}
              onPress={a.onPress}
            />
          ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: SPACE[4], padding: SPACE[4], gap: SPACE[2] },
  actions: { flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: SPACE[2] },
});
