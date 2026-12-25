import { useLocalSearchParams } from "expo-router";
import { AgentEmailScreen } from "@/features/agents/AgentEmailScreen";

/** An agent's own email: its address and its conversations. */
export default function AgentEmailRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <AgentEmailScreen key={id} id={id} />;
}
