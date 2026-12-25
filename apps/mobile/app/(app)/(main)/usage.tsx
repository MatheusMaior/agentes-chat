import { useLocalSearchParams } from "expo-router";
import { usageTabOf } from "@/features/usage/logic";
import { UsageScreen } from "@/features/usage/UsageScreen";

/**
 * IA e uso on how much was used (Consumo), as the web's Configurações › IA e uso. `?view=people` opens on the people's
 * months (one's own, for who doesn't see money): a person's "See my usage" lands there; `?view=agents` on what each
 * agent thinks with.
 */
export default function UsageRoute() {
  const { view } = useLocalSearchParams<{ view?: string }>();
  return <UsageScreen opens={usageTabOf(view)} />;
}
