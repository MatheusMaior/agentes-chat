import { useLocalSearchParams } from "expo-router";
import { ComputerHandoffScreen } from "@/features/connectors/ComputerHandoff";

/**
 * `/connectors/computer?pending=…&name=…&service=…` (or `&address=…` for a server by its address): a sign-in through
 * the computer, handed to one (ADR 0299).
 */
export default function ComputerHandoffRoute() {
  const { pending, name, service, address } = useLocalSearchParams<{
    pending: string;
    name?: string;
    service?: string;
    address?: string;
  }>();
  return (
    <ComputerHandoffScreen
      pendingId={pending ?? ""}
      name={name ?? ""}
      {...(service ? { service } : {})}
      {...(address ? { address } : {})}
    />
  );
}
