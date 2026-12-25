import { useLocalSearchParams } from "expo-router";
import { UsageRecap } from "@/features/usage/UsageRecap";

/** The usage period as a story (`?period=`), over the whole screen (`_layout`). */
export default function UsageRecapRoute() {
  const { period } = useLocalSearchParams<{ period?: string }>();
  return <UsageRecap period={period} />;
}
