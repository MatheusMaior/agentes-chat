import { useAgentStatuses } from "@agenteschat/client";
import { can } from "@agenteschat/client/lib/permissions";
import { budgetPausedIds, budgetStalledText } from "@agenteschat/client/lib/team-watch";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/providers/org";
import { Notice, Text } from "@/ui";
import { router } from "@/ui/navigation";
import { useDirectory } from "../shared/hooks";

/**
 * Above #general's box, as on the web: the agents whose work waits on their monthly budget, with "Raise budget" for
 * who manages agents (the agent's page, or "Usage" for several). Shaped as the no-AI line above the box (`Notice`).
 */
export function TeamStalledLine() {
  const { t } = useTranslation();
  const dir = useDirectory();
  const { orgId, org } = useOrg();
  const paused = budgetPausedIds(useAgentStatuses(orgId).data).flatMap((id) => dir.agentById.get(id) ?? []);
  const first = paused[0];
  if (!first) return null;
  const raise = () => router.push((paused.length === 1 ? `/agent/${first.id}` : "/usage") as never);
  return (
    <Notice
      floats
      icon="pause"
      action={
        can(org, "manage_agents") ? { label: t("notifications.teamWatch.act.budget"), onPress: raise } : undefined
      }
    >
      <Text variant="small" tone="ink2">
        {budgetStalledText(
          t,
          paused.map((a) => a.name),
        )}
      </Text>
    </Notice>
  );
}
