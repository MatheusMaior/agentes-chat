import { useLocalSearchParams } from "expo-router";
import { AgentToolServersScreen } from "@/features/agents/AgentToolServersScreen";

/** An agent's tool servers (`?server=` one of them), pushed from its profile's "Can use". */
export default function AgentToolsRoute() {
  const { id, server } = useLocalSearchParams<{ id: string; server?: string }>();
  return <AgentToolServersScreen key={`${id}:${server ?? ""}`} agentId={id ?? ""} {...(server ? { server } : {})} />;
}
