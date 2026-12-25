import { useLocalSearchParams } from "expo-router";
import { PluginPage } from "@/features/connectors/PluginPage";

/**
 * A plugin's own page in the store (`/connectors/plugin/<id>`, ADR 0280), pushed from its row in Conectores, a category
 * or a search (presentation set in `_layout`: a clear bar over its sky).
 */
export default function ConnectorPluginRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <PluginPage id={id ?? ""} />;
}
