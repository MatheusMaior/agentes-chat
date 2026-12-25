import { useLocalSearchParams } from "expo-router";
import { WhoPickScreen } from "@/features/connectors/Access";

/** "Pick agents" of a connection (`id`), pushed over its "Who uses it"; `fresh=1`: connecting's last step. */
export default function ConnectorWhoPickRoute() {
  const { id, fresh } = useLocalSearchParams<{ id: string; fresh?: string }>();
  return <WhoPickScreen connectionId={id ?? ""} fresh={fresh === "1"} />;
}
