import { IMPROVEMENTS_HREF } from "@/features/links/logic";
import { LandOn } from "@/ui/navigation";

/** An old app link opens the inbox at its improvements filter. */
export default function ProposalsRoute() {
  return <LandOn href={IMPROVEMENTS_HREF} />;
}
