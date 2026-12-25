import { useLocalSearchParams } from "expo-router";
import { MachineDetailsScreen } from "@/features/settings/MachineScreen";

/** Details, pushed from a computer's row on its page (`machineId`). */
export default function SettingsMachineDetailsRoute() {
  const { machineId } = useLocalSearchParams<{ machineId: string }>();
  return <MachineDetailsScreen machineId={machineId ?? ""} />;
}
