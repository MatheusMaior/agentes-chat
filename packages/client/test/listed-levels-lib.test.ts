import { expect, test } from "bun:test";
import type { TFunction } from "i18next";
import type { BrainOption } from "../src/api/types";
import { effortLevelsFor } from "../src/lib/brain-advanced";
import { failedRunFix } from "../src/lib/errors";
import { toolsCappedLine, workFromSteps } from "../src/lib/work";

const at = "2026-12-21T00:00:00.000Z";

test("a run's tools cut to what its AI takes: the last cut, with the total it would have listed", () => {
  const work = workFromSteps([
    {
      seq: 1,
      kind: "context",
      data: { tools: ["a"], toolsCapped: { max: 150, groups: [], total: 212 } },
      createdAt: at,
    },
    // A refusal later in the run lowers it, the total kept.
    {
      seq: 2,
      kind: "context",
      data: { toolsCapped: { max: 128, groups: [], total: 212, refused: true } },
      createdAt: at,
    },
  ]);
  expect(work.toolsCapped).toEqual({ max: 128, total: 212 });
  // Saved before the total was counted.
  expect(
    workFromSteps([{ seq: 1, kind: "context", data: { toolsCapped: { max: 150, groups: [] } }, createdAt: at }])
      .toolsCapped,
  ).toEqual({ max: 150, total: null });
  expect(workFromSteps([{ seq: 1, kind: "context", data: { tools: ["a"] }, createdAt: at }]).toolsCapped).toBeNull();
  const t = ((key: string, v: Record<string, unknown>) => `${key} ${JSON.stringify(v)}`) as unknown as TFunction;
  expect(toolsCappedLine(t, { max: 150, total: 212 })).toBe('chat.work.toolsCapped.line {"max":150,"total":212}');
  expect(toolsCappedLine(t, { max: 150, total: null })).toBe('chat.work.toolsCapped.lineNoTotal {"max":150}');
});

test("a provider refusing the tool count is fixed by choosing tools, for who may", () => {
  const code = "run.provider_too_many_tools";
  expect(failedRunFix(code, { keys: true, admin: false, owner: true })).toBe("chooseTools");
  expect(failedRunFix(code, { keys: true, admin: false, owner: false })).toBeNull();
});

test("a computer brain's levels are the ones its CLI listed for the model, Codex's within high", () => {
  const option = (kind: BrainOption["kind"], efforts: BrainOption["models"][number]["efforts"]): BrainOption => ({
    kind,
    available: true,
    defaultModel: null,
    models: [{ value: "new-model", label: "New model", efforts }],
  });
  expect(effortLevelsFor("claude_code", "new-model", [option("claude_code", ["low", "max"])])).toEqual(["low", "max"]);
  expect(effortLevelsFor("codex", "new-model", [option("codex", ["low", "medium", "high", "xhigh"])])).toEqual([
    "low",
    "medium",
    "high",
  ]);
});
