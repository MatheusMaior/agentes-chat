import { useLocalSearchParams } from "expo-router";
import { WhoScreen } from "@/features/connectors/Access";

/** "Quem usa" of a connection (`id`), pushed over its screen. */
export default function ConnectorWhoRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <WhoScreen connectionId={id ?? ""} />;
}
