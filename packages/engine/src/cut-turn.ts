/** A run's step, as what is left of a cut turn is read from it. */
export type Step = { kind: string; data: Record<string, unknown>; at: Date };

/** The errors a computer turn cut short leaves, sent again after: the run is past what it had open. */
const TURN_CUT = new Set<unknown>(["brain_dropped", "brain_interrupted", "usage_wait"]);

/**
 * The run's calls with no result (its steps, newest first). `passed`: its unfinished turn went past the call, which may
 * or may not have taken effect. The others are what it was in the middle of.
 *
 * A finished turn is past all its calls. Within a computer brain's turn, parallel calls look alike in the steps: one
 * left open with another's result after it may still be running. The agent is past a call only once it made another
 * call after reading the result of one it began later. A model's own turn runs in the worker, so there only its end
 * counts. A script's reads (`byScript`) are made inside a call that is still open: they prove nothing.
 */
export function unansweredCalls(steps: Step[], onComputer: boolean) {
  type Call = { name: string; at: Date; n: number; laterAnswered: boolean; passed: boolean };
  const began = new Map<string, number>();
  const calls = new Map<string, Call>();
  for (const [n, s] of [...steps].reverse().entries()) {
    const id = String(s.data.toolUseId);
    // The turn finished, or an earlier sweep sent it again and told it of these calls.
    if (s.kind === "model_call" || (s.kind === "error" && s.data.reason === "recovered")) calls.clear();
    else if (s.kind === "error" && TURN_CUT.has(s.data.reason)) for (const c of calls.values()) c.passed = true;
    else if (s.kind === "tool_call") {
      if (onComputer && !s.data.byScript) for (const c of calls.values()) c.passed ||= c.laterAnswered;
      began.set(id, n);
      calls.set(id, { name: String(s.data.name), at: s.at, n, laterAnswered: false, passed: false });
    } else if (s.kind === "tool_result") {
      calls.delete(id);
      if (!s.data.byScript) for (const c of calls.values()) c.laterAnswered ||= (began.get(id) ?? 0) > c.n;
    }
  }
  return [...calls.values()];
}

/** What a turn sent again is told of the calls whose outcome nobody recorded (none: nobody knows which, if any). */
export const outcomeUnknown = (names: string[]) =>
  names.length > 0
    ? `Called in the turn that was cut, with no result recorded: ${names.join(", ")}. Each may or may not have taken effect: check before you call it again.`
    : "A command of yours may have been running when the turn was cut, with no result recorded. Check what took effect before you repeat anything.";
