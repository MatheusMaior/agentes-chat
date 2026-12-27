import { emailFolder } from "@agenteschat/client/lib/agent-email";
import { useLocalSearchParams } from "expo-router";
import { AgentEmailScreen } from "@/features/agents/AgentEmailScreen";

/** An agent's own email: its address and its conversations. `folder`: the one it opens on. */
export default function AgentEmailRoute() {
  const { id, folder } = useLocalSearchParams<{ id: string; folder?: string }>();
  return <AgentEmailScreen key={id} id={id} from={emailFolder(folder)} />;
}
