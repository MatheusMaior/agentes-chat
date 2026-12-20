import { expect, test } from "bun:test";
import { join } from "node:path";

// The engine's modules import each other in a cycle; a value read at module scope from another module of the cycle
// throws "Cannot access … before initialization" when the entry point reaches the cycle from the wrong side. Evals
// import these modules directly, without `src/index.ts`, so each one is loaded alone in a fresh process.
const ENTRIES = ["consultations.ts", "follow-through.ts", "judge.ts", "machine-tasks.ts"];

test.each(ENTRIES)("%s loads as the first engine module", (entry) => {
  const path = join(import.meta.dir, "../src", entry);
  const run = Bun.spawnSync([process.execPath, "-e", `await import(${JSON.stringify(path)})`], { timeout: 60_000 });
  expect(run.stderr.toString()).not.toContain("before initialization");
  expect(run.exitCode).toBe(0);
});
