import { useLocalSearchParams } from "expo-router";
import { MachineBrowserScreen } from "@/features/settings/MachineScreen";

/** The agents' browser on a computer (`machineId`), pushed over its page. */
export default function SettingsMachineBrowserRoute() {
  const { machineId } = useLocalSearchParams<{ machineId: string }>();
  return <MachineBrowserScreen machineId={machineId ?? ""} />;
}
