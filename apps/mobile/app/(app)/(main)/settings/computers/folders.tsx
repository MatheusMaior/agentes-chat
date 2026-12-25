import { useLocalSearchParams } from "expo-router";
import { MachineFoldersScreen } from "@/features/settings/MachineScreen";

/** A computer's folders (`machineId`), pushed over its page. */
export default function SettingsMachineFoldersRoute() {
  const { machineId } = useLocalSearchParams<{ machineId: string }>();
  return <MachineFoldersScreen machineId={machineId ?? ""} />;
}
