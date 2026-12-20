import type { DesktopViewState } from "@agenteschat/client";
import { DesktopView } from "@/components/desktop/DesktopView";

/**
 * An agent's computer shown in the call when it shares its screen: the computer's own live view, watch only, as a
 * browser card shows it (ADR 0058 §7), waking its computer when it sleeps: the agent chose to show it. Who may not watch
 * that computer gets the agent's face back (`onView`).
 */
export default function AgentScreen({
  agentId,
  name,
  onView,
}: {
  agentId: string;
  name: string;
  onView: (state: DesktopViewState) => void;
}) {
  return (
    <div className="call-agent-screen">
      <DesktopView
        preview
        wake
        agentId={agentId}
        name={name}
        computer=""
        // Only its covers read these, and a preview shows none but "opening".
        edition="selfhost"
        machine={null}
        canTakeOver={false}
        onView={onView}
      />
    </div>
  );
}
