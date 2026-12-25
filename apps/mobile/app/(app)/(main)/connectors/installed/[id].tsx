import { useLocalSearchParams } from "expo-router";
import { InstalledPluginScreen } from "@/features/connectors/PluginRows";

/** An installed plugin (`/connectors/installed/<install id>`, ADR 0280), pushed from its row in Conectores. */
export default function InstalledPluginRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <InstalledPluginScreen id={id ?? ""} />;
}
