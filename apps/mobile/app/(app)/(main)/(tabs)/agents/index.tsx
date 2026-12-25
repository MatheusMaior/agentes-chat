import { AgentsScreen } from "@/features/agents/AgentsScreen";
import { TabRoot } from "@/features/launch/tab-root";
import { useBarTab } from "@/features/tabs/use-bar";

/** Agents. Drawn once shown or once the app has launched (`TabRoot`). */
export default function AgentsTab() {
  useBarTab("agents");
  return (
    <TabRoot>
      <AgentsScreen />
    </TabRoot>
  );
}
