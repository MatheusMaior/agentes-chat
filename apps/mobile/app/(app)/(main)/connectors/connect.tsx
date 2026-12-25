import { useLocalSearchParams } from "expo-router";
import { type ConnectFormParams, ConnectFormScreen } from "@/features/connectors/ConnectForm";

/**
 * What connecting a service can't assume (a key, X's consent, the workspace's own OAuth app), pushed over where
 * "Conectar" was: `def` a catalog service, or `id` an account with its `mode` (`reconnect`, `add`).
 */
export default function ConnectorConnectRoute() {
  const params = useLocalSearchParams<Record<keyof ConnectFormParams, string>>();
  return <ConnectFormScreen params={params} />;
}
