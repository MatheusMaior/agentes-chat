import { useLocalSearchParams } from "expo-router";
import { VoicePickScreen } from "@/features/calls/VoiceSection";

/** An agent's voice in calls, each with a sample, pushed from "Voice and calls" on its page. */
export default function AgentVoiceRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <VoicePickScreen agentId={id ?? ""} />;
}
