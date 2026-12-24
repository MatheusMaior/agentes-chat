import { expect, test } from "bun:test";
import { taskSummaryLine } from "../src/machine-protocol";

const REPORT = "\nUpdated the pricing table and added a test.\n\nDetails:\n- src/pricing.ts";
const ROLLOUT =
  "2026-01-05T10:00:00.123456Z ERROR codex_core::session: failed to record rollout items: thread 0193f6b4-0000-7000-8000-00000000abcd not found";

test("the CLI's own log line printed at exit gives way to the report's first line", () => {
  expect(taskSummaryLine(ROLLOUT, REPORT)).toBe("Updated the pricing table and added a test.");
  expect(taskSummaryLine("ERROR codex_core::session: failed to record rollout items", REPORT)).toBe(
    "Updated the pricing table and added a test.",
  );
  expect(
    taskSummaryLine("\x1b[2m2026-01-05T10:00:00Z\x1b[0m \x1b[33m WARN\x1b[0m codex_exec: slow shutdown", REPORT),
  ).toBe("Updated the pricing table and added a test.");
  // A report with the CLI's log in it (the output tail, when there was no report) skips those lines too.
  expect(taskSummaryLine(ROLLOUT, `${ROLLOUT}\nDone: 3 files changed.`)).toBe("Done: 3 files changed.");
});

test("any other last line stays, and so does a log line with no report", () => {
  expect(taskSummaryLine("Error: the build failed", REPORT)).toBe("Error: the build failed");
  expect(taskSummaryLine("Updated the pricing table.", REPORT)).toBe("Updated the pricing table.");
  expect(taskSummaryLine(ROLLOUT, undefined)).toBe(ROLLOUT);
  expect(taskSummaryLine(ROLLOUT, ROLLOUT)).toBe(ROLLOUT);
});
