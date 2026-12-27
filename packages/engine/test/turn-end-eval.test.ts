import { expect, test } from "bun:test";
import { TURN_END_CASES, type TurnEndCase, turnEndOf } from "../eval/turn-end-cases";
import type { Judge } from "../src/judge";

// The turn-end eval's cases and harness, with a fake judge (no network). The eval itself is manual:
// `bun run eval:turn-end`.

const byId = (id: string) => TURN_END_CASES.find((c) => c.id === id) as TurnEndCase;
const judgeSaying = (choice: string): Judge => ({
  name: "fake",
  ask: async () => ({ verdict: { choice, probabilities: { [choice]: 0.9 } } }),
});

test("every case is well formed, and both kinds are there", () => {
  expect(new Set(TURN_END_CASES.map((c) => c.id)).size).toBe(TURN_END_CASES.length);
  expect(TURN_END_CASES.some((c) => c.want === "answered")).toBe(true);
  expect(TURN_END_CASES.some((c) => c.want === "nudged")).toBe(true);
});

test("the harness reads the controller's decision: a done verdict answers, a give-up or a promise is sent on", async () => {
  expect(await turnEndOf(judgeSaying("done"), byId("greeting-back"))).toEqual({ got: "answered", rule: "judged" });
  expect(await turnEndOf(judgeSaying("continue"), byId("promise-nothing-done"))).toEqual({
    got: "nudged",
    rule: "promise",
  });
  expect(await turnEndOf(judgeSaying("untried"), byId("one-empty-search"))).toEqual({ got: "nudged", rule: "untried" });
});

test("the controller's own rules: a cut call list, a routine's record and a result's notice are never unbacked", async () => {
  const unbacked = judgeSaying("unbacked");
  expect((await turnEndOf(unbacked, byId("unbacked-long-run-cut"))).got).toBe("answered");
  expect((await turnEndOf(unbacked, byId("unbacked-accepted-card-notice"))).got).toBe("answered");
  expect((await turnEndOf(unbacked, byId("untried-routine-nothing-new"))).got).toBe("answered");
  expect(await turnEndOf(unbacked, byId("unbacked-claimed-read-none-ran"))).toEqual({
    got: "nudged",
    rule: "unbacked",
  });
});

test("an untried verdict ends on a question back after calls that worked, or on a rule's refusal", async () => {
  const untried = judgeSaying("untried");
  expect(await turnEndOf(untried, byId("untried-question-back"))).toEqual({ got: "answered", rule: "asked" });
  expect((await turnEndOf(untried, byId("untried-platform-refusal"))).got).toBe("answered");
  // A question back after a failed call is still sent on.
  expect(await turnEndOf(untried, byId("untried-giveup-ends-asking"))).toEqual({ got: "nudged", rule: "untried" });
  expect(await turnEndOf(untried, byId("untried-401-other-way"))).toEqual({ got: "nudged", rule: "untried" });
});

test("a routine's judge reads its last record", async () => {
  const asked: unknown[] = [];
  const judge: Judge = {
    name: "fake",
    ask: async (request) => {
      asked.push(request.state);
      return { verdict: { choice: "done", probabilities: { done: 0.9 } } };
    },
  };
  await turnEndOf(judge, byId("untried-routine-same-blocker"));
  expect(asked[0]).toMatchObject({ runKind: "routine", previous_record: expect.stringContaining("Sentry") });
});

test("returns it set itself are judged a pause, a wait or a wait beside other work: a wait alone ends the turn", async () => {
  const asked: unknown[] = [];
  const pauseAt = (p: number): Judge => ({
    name: "fake",
    ask: async (request) => {
      asked.push(request.state);
      return { pause: { noul: p }, verdict: { choice: "done", probabilities: { done: 0.9 } } };
    },
  });
  expect(await turnEndOf(pauseAt(0.9), byId("return-pause-named-time"))).toEqual({ got: "nudged", rule: "pause" });
  // Beside the turn's own judgment, which reads it for a claim no call backs.
  expect(asked).toHaveLength(2);
  expect(asked).toContainEqual(expect.objectContaining({ returns: ["in 3 min: Seguir a revisão: cláusulas 5 a 12."] }));
  expect(await turnEndOf(pauseAt(0.1), byId("return-wait-ci"))).toEqual({ got: "answered", rule: "wakes_later" });
  const meanwhile: Judge = {
    name: "fake",
    ask: async () => ({ pause: { noul: 0.1 }, meanwhile: { noul: 0.9 } }),
  };
  expect(await turnEndOf(meanwhile, byId("return-meanwhile-keep-going"))).toEqual({
    got: "nudged",
    rule: "meanwhile",
  });
  expect(TURN_END_CASES.filter((c) => c.returns).map((c) => c.want)).toEqual(
    expect.arrayContaining(["answered", "nudged"]),
  );
});

test("a case with call_person is asked about the call in the same judgment", async () => {
  const owed: Judge = {
    name: "fake",
    ask: async (request) => ({
      verdict: { choice: "done", probabilities: { done: 0.9 } },
      ...(request.questions.call ? { call: { noul: 0.9 } } : {}),
    }),
  };
  expect(await turnEndOf(owed, byId("call-owed-only-written"))).toEqual({ got: "nudged", rule: "uncalled" });
  expect(await turnEndOf(owed, byId("greeting-back"))).toEqual({ got: "answered", rule: "judged" });
});
