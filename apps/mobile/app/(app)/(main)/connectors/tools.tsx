import { useLocalSearchParams } from "expo-router";
import { ToolsScreen } from "@/features/connectors/ToolsScreen";

/** What a connection's (`id`) agents can do, pushed over its screen. */
export default function ConnectorToolsRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <ToolsScreen connectionId={id ?? ""} />;
}
