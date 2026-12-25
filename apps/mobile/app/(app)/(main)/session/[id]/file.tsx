import { useLocalSearchParams } from "expo-router";
import { ChangeScreen } from "@/features/coding/session/ChangeScreen";
import { isSafeId } from "@/features/shared/logic";
import { LandOn } from "@/ui/navigation";

/** What a coding app's session changed in one file (ADR 0320): `?path=<file>`, `?still=1` to look at only. */
export default function CodingSessionFileRoute() {
  const { id, path, still } = useLocalSearchParams<{ id: string; path?: string; still?: string }>();
  if (!isSafeId(id) || !path) return <LandOn href="/" />;
  return <ChangeScreen id={id} path={path} readOnly={still === "1"} />;
}
