import { useLocalSearchParams } from "expo-router";
import { ProxyScreen } from "@/features/devices/ProxySection";

/** Proxy for agents: a computer's (`machineId`), pushed over its page, or the workspace's (none), over Devices. */
export default function SettingsProxyRoute() {
  const { machineId } = useLocalSearchParams<{ machineId?: string }>();
  return <ProxyScreen machineId={machineId || null} />;
}
