import type { ApiClient, RoutineRun, RoutineScript } from "@agenteschat/client";
import { FAKE_ROUTINE_SCRIPT, FAKE_ROUTINE_SCRIPT_TOOLS, routineRun } from "../../test/fakes/planning";

/*
 * A routine its script took over (ADR 0317), for the web's stories and the phone's pictures alike: the fake's
 * "Today's Sentry errors", which fires every weekday, the kind of routine a script does.
 */

/** The routine's name as the stories and pictures show it (`englishAnswers`). */
export const SCRIPTED = "Today's Sentry errors";

/** Its runs since the script was written: tested beside the agent, then alone, silent or reporting, one handed over. */
export const SCRIPT_RUNS: RoutineRun[] = [
  {
    ...routineRun({ at: "2026-10-13T21:00:00Z", status: "silent", summary: "4 open, none new" }),
    script: { mode: "active", outcome: "silent" },
  },
  {
    ...routineRun({
      at: "2026-10-12T21:00:00Z",
      status: "reported",
      summary: "New errors today:\n- TypeError in checkout",
    }),
    script: { mode: "active", outcome: "report" },
  },
  {
    ...routineRun({ at: "2026-10-09T21:00:00Z", status: "reported", summary: "The Sentry page changed its layout." }),
    script: { mode: "active", outcome: "escalate" },
  },
  {
    ...routineRun({ at: "2026-09-24T21:00:00Z", status: "silent", summary: "Nothing new." }),
    script: { mode: "shadow", outcome: "silent", verdict: "agreed" },
  },
  routineRun({ at: "2026-09-21T21:00:00Z", status: "reported", summary: "Opened 1 issue" }),
];

/**
 * "Today's Sentry errors" with a script: its view on the routine (`over` changes it), its code, and, when given, its
 * runs in place of the fake's.
 */
export const scripted =
  (over: Partial<RoutineScript> = {}, ownRuns?: RoutineRun[]) =>
  (api: ApiClient) => {
    const script: RoutineScript = {
      id: "rs-sentry",
      status: "active",
      summary: "Says which Sentry errors are new today, and stays quiet when none are.",
      agreements: 3,
      needed: 3,
      finished: 12,
      escalated: 1,
      createdAt: "2026-09-21T12:00:00Z",
      promotedAt: "2026-09-25T12:00:00Z",
      lastRunAt: "2026-10-13T21:00:00Z",
      retired: null,
      ...over,
    };
    const { list, runs } = api.routines;
    // A habit means its people turned habits on (off by default).
    api.routines.list = async (orgId) =>
      (await list(orgId)).map((r) => (r.name === SCRIPTED ? { ...r, scriptsAllowed: true, script } : r));
    api.routines.runs = async (orgId, id) => {
      const mine = (await list(orgId)).find((r) => r.name === SCRIPTED);
      return ownRuns && id === mine?.id ? ownRuns : runs(orgId, id);
    };
    api.routines.script = async () => ({ ...script, code: FAKE_ROUTINE_SCRIPT, tools: FAKE_ROUTINE_SCRIPT_TOOLS });
  };

/** "Today's Sentry errors" with habits turned on ("Pode virar hábito"), none written yet: a later run asks its agent. */
export const habitsOn = (api: ApiClient) => {
  const { list } = api.routines;
  api.routines.list = async (orgId) =>
    (await list(orgId)).map((r) => (r.name === SCRIPTED ? { ...r, scriptsAllowed: true, script: null } : r));
};
