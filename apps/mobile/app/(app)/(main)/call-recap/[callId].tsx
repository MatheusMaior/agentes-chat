import { useLocalSearchParams } from "expo-router";
import { RecapScreen } from "@/features/calls/RecapScreen";

/** A call's whole recap and its transcript, pushed from its card in the conversation. */
export default function CallRecapRoute() {
  const { callId } = useLocalSearchParams<{ callId: string }>();
  return <RecapScreen callId={callId ?? ""} />;
}
