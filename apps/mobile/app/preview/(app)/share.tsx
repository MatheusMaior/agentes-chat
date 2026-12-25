import { SheetStandIn } from "@/features/preview/SheetStandIn";
import { ShareScreen } from "@/features/share/ShareScreen";
import { PERF_BENCH } from "@/lib/perf-bench";
import { LandOn } from "@/ui/navigation";

/**
 * Measuring builds only: "Share" in its sheet over the preview's tabs, as the app's (`app/(app)/share-to`), on
 * stand-in data, with nothing shared (it says so after a moment).
 */
export default function PreviewShareRoute() {
  return PERF_BENCH ? (
    <SheetStandIn>
      <ShareScreen />
    </SheetStandIn>
  ) : (
    <LandOn href="/" />
  );
}
