import { useLocalSearchParams } from "expo-router";
import { InstructionsScreen } from "@/features/connectors/ToolsScreen";

/** A server's own instructions (`id`: its connection), pushed over its Ferramentas. */
export default function ConnectorInstructionsRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <InstructionsScreen connectionId={id ?? ""} />;
}
