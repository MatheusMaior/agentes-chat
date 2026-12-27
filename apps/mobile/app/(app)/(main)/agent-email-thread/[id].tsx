import { emailFolder } from "@agenteschat/client/lib/agent-email";
import { useLocalSearchParams } from "expo-router";
import { AgentEmailThreadScreen } from "@/features/agents/AgentEmailThreadScreen";

/** One conversation (`thread`) of the email of an agent (`id`). `folder`: where it was opened from. */
export default function AgentEmailThreadRoute() {
  const { id, thread, folder } = useLocalSearchParams<{ id: string; thread: string; folder?: string }>();
  return <AgentEmailThreadScreen key={`${id}:${thread}`} id={id} thread={thread} folder={emailFolder(folder)} />;
}
