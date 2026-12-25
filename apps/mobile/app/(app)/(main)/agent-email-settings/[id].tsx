import { useLocalSearchParams } from "expo-router";
import { AgentEmailSettingsScreen } from "@/features/agents/AgentEmailSettingsScreen";

/** An agent's email address on or off, and who can write to it. */
export default function AgentEmailSettingsRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <AgentEmailSettingsScreen key={id} id={id} />;
}
