import { useLocalSearchParams } from "expo-router";
import { MachineToolsScreen } from "@/features/settings/MachineScreen";

/** A computer's tools (`machineId`), pushed over its page. */
export default function SettingsMachineToolsRoute() {
  const { machineId } = useLocalSearchParams<{ machineId: string }>();
  return <MachineToolsScreen machineId={machineId ?? ""} />;
}
