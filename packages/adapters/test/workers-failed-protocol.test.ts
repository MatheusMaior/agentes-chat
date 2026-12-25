import { expect, test } from "bun:test";
import { parseRunnerFrame, WORKER_ERROR_CHARS, WORKER_FAILURES_MAX } from "../src/machine-protocol";

const since = "2026-12-23T18:00:00.000Z";

test("the frame is checked: one per agent, a real date, a bounded error and list", () => {
  const parse = (failed: unknown) => parseRunnerFrame(JSON.stringify({ type: "workers.changed", failed }));
  expect(
    parse([
      { agentId: "a", since, error: "x".repeat(1000) },
      { agentId: "a", since, error: "again" },
      { agentId: "b", since: "yesterday", error: "" },
      { agentId: "", since, error: "" },
      { agentId: "c", since },
      null,
    ]),
  ).toEqual({
    type: "workers.changed",
    failed: [
      { agentId: "a", since, error: "x".repeat(WORKER_ERROR_CHARS) },
      { agentId: "c", since, error: "" },
    ],
  });
  const many = parse(
    Array.from({ length: WORKER_FAILURES_MAX + 5 }, (_, i) => ({ agentId: `a${i}`, since, error: "" })),
  );
  expect((many as { failed: unknown[] }).failed).toHaveLength(WORKER_FAILURES_MAX);
  expect(parse("all")).toBeNull();
});
