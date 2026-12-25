import { useLocalSearchParams } from "expo-router";
import { AgentEmailThreadScreen } from "@/features/agents/AgentEmailThreadScreen";

/** One conversation (`thread`) of the email of an agent (`id`). */
export default function AgentEmailThreadRoute() {
  const { id, thread } = useLocalSearchParams<{ id: string; thread: string }>();
  return <AgentEmailThreadScreen key={`${id}:${thread}`} id={id} thread={thread} />;
}
