import { NewScreen } from "@/features/new/NewScreen";
import { SheetStandIn } from "@/features/preview/SheetStandIn";
import { PERF_BENCH } from "@/lib/perf-bench";
import { LandOn } from "@/ui/navigation";

/** Measuring builds only: "New" in its sheet over the preview's tabs, as the app's (`app/(app)/new`), on stand-in data. */
export default function PreviewNewRoute() {
  return PERF_BENCH ? (
    <SheetStandIn>
      <NewScreen />
    </SheetStandIn>
  ) : (
    <LandOn href="/" />
  );
}
