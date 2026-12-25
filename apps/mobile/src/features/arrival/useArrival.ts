import { useAiStatus, useAllAgents } from "@agenteschat/client";
import { billingHoldOf } from "@agenteschat/client/lib/billing";
import { mayConnectAi, teamThinks } from "@agenteschat/client/lib/no-ai";
import { can } from "@agenteschat/client/lib/permissions";
import { rightHandOf } from "@agenteschat/client/lib/right-hand";
import { usePathname } from "expo-router";
import { useEffect, useRef } from "react";
import { useRevealed } from "@/features/launch/launched";
import { useMeId } from "@/features/shared/hooks";
import { useOrg } from "@/providers/org";
import { router } from "@/ui/navigation";
import { ARRIVAL_ROUTES } from "./ArrivalSheets";
import { currentRun, markOpen, startRun, stopRun, takePaid, usePaidAsk, useRun } from "./flow";
import { arrivalSteps, asksForAi, paidSteps, roomFor } from "./logic";
import { arrivalOf, endArrival } from "./marker";
import { pendingPermissions } from "./permissions";

/** A beat after the screen settles before a sheet comes up: the first after the app is in view, the next after one goes. */
const FIRST_MS = 600;
const NEXT_MS = 350;

/**
 * The welcome's coordinator (ADR 0264's addendum), in a leaf of the signed-in app that draws nothing (`ArrivalWork`): for a
 * person who just arrived in this workspace on this phone (`markArrival`), once the app is in view and the AI status is
 * known, it opens in turn the AI sheet (no billing hold, a team that can't think yet, someone who may connect one), the
 * photo with the team, the system's questions never asked on this phone, and the tour, then forgets the arrival. A plan
 * that turned on later (`askPaid`, ADR 0079) opens the AI sheet and the photo the same way. A sheet waits while the
 * screen in front is the first run, the sign-in or Connect an AI (`roomFor`), so a plan connected from the AI sheet
 * comes back to the photo.
 */
export function useArrival() {
  const meId = useMeId();
  const { org, orgId } = useOrg();
  const revealed = useRevealed();
  const agents = useAllAgents(orgId);
  const status = useAiStatus(orgId);
  const run = useRun();
  const paid = usePaidAsk();
  const pathname = usePathname();
  const path = useRef(pathname);
  path.current = pathname;

  // Whether the welcome asks for an AI: only once the agents and the AI status are read (a failed read asks nothing).
  const held = billingHoldOf(org?.standing) !== null;
  const list = agents.data ?? [];
  const thinks =
    status.isError || agents.isError
      ? true
      : agents.isSuccess
        ? teamThinks(
            list.map((a) => a.id),
            status.data,
          )
        : undefined;
  const mayConnect = can(org, "create_agents") || mayConnectAi(rightHandOf(list), meId, org);
  const ai = asksForAi({ held, thinks, mayConnect });

  // Another workspace, or signed out: the welcome under way stops (an arrival's mark stays for its workspace).
  useEffect(() => {
    const now = currentRun();
    if (now && (now.orgId !== orgId || now.userId !== meId)) stopRun();
  }, [orgId, meId]);

  // Start: an arrival still to be welcomed here, else a plan that just turned on.
  useEffect(() => {
    if (!meId || !revealed || ai === undefined) return;
    if (currentRun()) return;
    const mark = arrivalOf(meId, orgId);
    let alive = true;
    if (mark) {
      // The arrival says the plan too: no moment of its own for it.
      if (paid === orgId) takePaid();
      void pendingPermissions()
        .catch(() => [])
        .then((permissions) => {
          if (!alive || currentRun()) return;
          const steps = arrivalSteps({ ai, permissions, done: mark.done });
          if (steps.length === 0) endArrival(meId, orgId);
          else startRun({ userId: meId, orgId, kind: "arrival", mark, steps, permissions });
        });
    } else if (paid === orgId) {
      takePaid();
      startRun({ userId: meId, orgId, kind: "paid", mark: null, steps: paidSteps(ai), permissions: [] });
    }
    return () => {
      alive = false;
    };
  }, [meId, orgId, revealed, ai, paid]);

  // Drive: the next sheet once the one before is gone and the screen in front leaves room; the end forgets the arrival.
  useEffect(() => {
    if (!run || run.open) return;
    if (run.at >= run.steps.length) {
      if (run.kind === "arrival") endArrival(run.userId, run.orgId);
      stopRun();
      return;
    }
    if (!roomFor(pathname)) return;
    const timer = setTimeout(
      () => {
        const now = currentRun();
        if (now !== run || !roomFor(path.current)) return;
        const step = now.steps[now.at];
        if (!step) return;
        markOpen();
        router.push(ARRIVAL_ROUTES[step] as never);
      },
      run.at === 0 ? FIRST_MS : NEXT_MS,
    );
    return () => clearTimeout(timer);
  }, [run, pathname]);
}
