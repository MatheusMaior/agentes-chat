import { useLocalSearchParams } from "expo-router";
import { AgentSetupScreen } from "@/features/ai/AgentSetupScreen";

/** "Mudar IA" for the agents picked in Agentes: the one AI choice, each agent by its own rules. */
export default function AgentsAiRoute() {
  const { ids } = useLocalSearchParams<{ ids?: string }>();
  return <AgentSetupScreen agentIds={(ids ?? "").split(",").filter(Boolean)} />;
}
