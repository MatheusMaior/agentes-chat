import { useLocalSearchParams } from "expo-router";
import { AgentAccessScreen } from "@/features/settings/AccessScreen";
import { isSafeId } from "@/features/shared/logic";

/** An agent's level on each app and built-in tool (`agentId`), pushed over Agentes e acesso. */
export default function SettingsAgentAccessRoute() {
  const { agentId } = useLocalSearchParams<{ agentId: string }>();
  return <AgentAccessScreen agentId={isSafeId(agentId) ? agentId : ""} />;
}
