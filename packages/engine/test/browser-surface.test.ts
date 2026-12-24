import { expect, test } from "bun:test";
import type { BrowserBatchCommand } from "@agenteschat/adapters";
import { type BrowserReply, browserSurface } from "../src/browser/surface";
import { formatPlanReport, MAX_PRESSES, runPlan, type ScreenStep } from "../src/screen";

const JUDGE = { name: "none", ask: () => Promise.reject(new Error("no judge here")) };

/** The commands a plan sends to a browser that takes them all. */
async function sent(steps: ScreenStep[]) {
  const commands: BrowserBatchCommand[] = [];
  const answer = (c: BrowserBatchCommand): BrowserReply => ({
    ok: true,
    data: c.command === "snapshot" ? { snapshot: '- button "Go" [ref=e1]', origin: "https://game.example/" } : {},
  });
  const surface = browserSurface({
    link: {
      act: async (c) => answer(c),
      batch: async (list) => {
        commands.push(...list);
        return list.map(answer);
      },
      capture: async () => null,
    },
  });
  const report = await runPlan({ judge: JUDGE, orgId: "o", surface, scope: "s" }, steps);
  return { commands, summary: formatPlanReport(report).summary };
}

test("a key pressed many times goes in one round trip, at its own pace, and never past what a batch holds", async () => {
  const { commands, summary } = await sent([{ do: "press", key: "ArrowRight", count: 3, interval_ms: 60 }]);
  const line = commands.map((c) => `${c.command} ${c.args[0] ?? ""}`);
  expect(line.slice(0, 6)).toEqual([
    "press ArrowRight",
    "wait 60",
    "press ArrowRight",
    "wait 60",
    "press ArrowRight",
    "eval -b",
  ]);
  expect(line.filter((c) => c === "snapshot ")).toHaveLength(1);
  expect(summary).toContain("Pressed ArrowRight 3 times");

  const many = await sent([{ do: "press", key: "ArrowRight", count: 500 }]);
  expect(many.commands.filter((c) => c.command === "press")).toHaveLength(MAX_PRESSES);
  expect(many.commands.length).toBeLessThanOrEqual(40);

  const one = await sent([{ do: "press", key: "Enter" }]);
  expect(one.commands.filter((c) => c.command === "press")).toHaveLength(1);
  expect(one.summary).toContain("Pressed Enter");
  expect(one.summary).not.toContain("times");
});

test("a page that never goes quiet is waited on once after an action, not once per look at it", async () => {
  const { commands } = await sent([{ do: "press", key: "ArrowRight" }]);
  const settles = commands
    .filter((c) => c.command === "eval" && c.args[0] === "-b")
    .map((c) => Buffer.from(c.args[1] as string, "base64").toString("utf8"))
    // The one that also clears cookie walls needs a page.
    .filter((js) => js.startsWith("(() => {"));
  expect(settles).toHaveLength(2);

  /** A document that changes every `everyMs`, on a clock that only the waits move. */
  const page = (everyMs: number) => {
    let now = 0;
    let changed = () => {};
    let next = everyMs;
    const window: Record<symbol, unknown> = {};
    class MutationObserver {
      constructor(on: () => void) {
        changed = on;
      }
      observe() {}
    }
    const setTimeout = (fn: () => void, ms: number) => {
      const until = now + ms;
      for (; next <= until; next += everyMs) {
        now = next;
        changed();
      }
      now = until;
      queueMicrotask(fn);
    };
    return async (js: string) => {
      const from = now;
      const run = new Function("window", "document", "performance", "MutationObserver", "setTimeout", `return ${js}`);
      await run(window, {}, { now: () => now }, MutationObserver, setTimeout);
      return now - from;
    };
  };
  const [first, again] = settles as [string, string];
  const busy = page(50);
  expect(await busy(first)).toBeGreaterThanOrEqual(2000);
  expect(await busy(again)).toBe(0);
  // Each action waits for its own effect, as before.
  expect(await busy(first)).toBeGreaterThanOrEqual(2000);
  // On a page that goes quiet, the later waits still see what changed meanwhile.
  const calm = page(1_000_000);
  expect(await calm(first)).toBeLessThan(600);
  expect(await calm(again)).toBe(0);
});
