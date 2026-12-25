import { useLocalSearchParams } from "expo-router";
import { AgentProfileScreen } from "@/features/agents/AgentProfileScreen";
import { FocusLive } from "@/features/shared/parts";
import { PeekPlate } from "@/ui/PeekPlate";

/** An agent's profile. */
export default function AgentRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return (
    <FocusLive>
      <PeekPlate>
        <AgentProfileScreen key={id} id={id} />
      </PeekPlate>
    </FocusLive>
  );
}
