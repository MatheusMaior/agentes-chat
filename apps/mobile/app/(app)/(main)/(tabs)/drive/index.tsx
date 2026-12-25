import { useLocalSearchParams } from "expo-router";
import { DriveScreen } from "@/features/drive/DriveScreen";
import { TabRoot } from "@/features/launch/tab-root";
import { isSafeId } from "@/features/shared/logic";
import { useBarTab } from "@/features/tabs/use-bar";

/**
 * Drive, the second tab (`/drive`; deep link `agenteschat://drive`): the workspace's files at the top level.
 * `?artifact=<id>` ("View in Drive" in the file viewer) outlines that item. A folder is a screen of its own, pushed over
 * the tabs (`folder/[id]`). Drawn once shown or once the app has launched (`TabRoot`).
 */
export default function DriveTab() {
  const { artifact } = useLocalSearchParams<{ artifact?: string }>();
  useBarTab("drive");
  return (
    <TabRoot>
      <DriveScreen highlightId={isSafeId(artifact) ? artifact : null} />
    </TabRoot>
  );
}
