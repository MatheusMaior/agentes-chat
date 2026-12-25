import { useLocalSearchParams } from "expo-router";
import { CameraPickScreen } from "@/features/calls/VoiceSection";

/** The room an agent's camera shows in calls, pushed from "Voice and calls" on its page. */
export default function AgentCameraRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <CameraPickScreen agentId={id ?? ""} />;
}
