import { useLocalSearchParams } from "expo-router";
import { PersonUsageScreen } from "@/features/usage/PersonUsageScreen";

export default function PersonUsageRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <PersonUsageScreen userId={id ?? ""} />;
}
