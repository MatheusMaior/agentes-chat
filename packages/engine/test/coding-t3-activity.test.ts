import { expect, test } from "bun:test";
import type { CodingSession } from "../src/coding/provider";
import { t3Provider } from "../src/coding/t3";
import { projectFile, readCommand, t3Patch } from "../src/coding/t3-activity";

const threadId = "mcp:launch:abc";
const root = "/home/ana/.t3/worktrees/shop/fix-coupon";
const session: CodingSession = { id: threadId, state: "working" };
const at = "2026-05-07T10:00:00.000Z";
const item = (position: number, type: string, text: string, extra = {}) => ({
  position,
  visibility: "local",
  sourceThreadId: threadId,
  itemId: `item-${position}`,
  type,
  status: "completed",
  title: null,
  text,
  textTruncated: false,
  updatedAt: at,
  ...extra,
});

/** A thread that answers as T3 does: `afterPosition`, `limit` and one item by its id. */
function thread(items: ReturnType<typeof item>[], status = "running", size = 60) {
  const calls: Record<string, unknown>[] = [];
  const provider = t3Provider(async (_, args) => {
    calls.push(args);
    const after = Number(args.afterPosition ?? -1);
    const left = items.filter((i) => (args.itemId ? i.itemId === args.itemId : i.position > after));
    const page = left.slice(0, size).map((i) => {
      const max = Number(args.maxCharsPerItem);
      return { ...i, text: i.text.slice(0, max), textTruncated: i.text.length > max };
    });
    return {
      isError: false,
      content: "",
      structuredContent: {
        thread: { threadId, status, worktreePath: root },
        items: page,
        nextPosition: page.at(-1)?.position ?? null,
        hasMore: left.length > page.length,
      },
    };
  });
  const read = (after = -1) => provider.activity?.(session, after) ?? Promise.reject(new Error("No activity"));
  return { provider, calls, read };
}

test("each step says what it did and to what, whichever agent T3 ran", async () => {
  const claude = (toolName: string, input: unknown) =>
    JSON.stringify({ toolName, input, output: { file_path: "/x" } }, null, 2);
  const { read } = thread([
    item(0, "user_message", "Fix the coupon. Private brief.", { creationSource: "mcp" }),
    item(1, "reasoning", "Let me think"),
    item(2, "dynamic_tool", claude("Read", { file_path: `${root}/src/cart/total.ts` })),
    item(3, "dynamic_tool", claude("Grep", { pattern: "cachedTotal", path: root })),
    item(4, "command_execution", "$ sed -n 1,80p src/cart/coupon.ts\nexport const secret = 1"),
    item(5, "command_execution", `$ cd ${root} && bun test cart\n1 fail`, { status: "failed" }),
    item(6, "file_change", `${root}/src/cart/total.ts\n+4 -2\n@@ -1,2 +1,4 @@\n-a\n+b`, { fileOperation: "edit" }),
    item(7, "web_search", JSON.stringify({ patterns: ["coupon rounding"], results: [] }, null, 2)),
    item(8, "dynamic_tool", claude("TodoWrite", { todos: [] })),
    item(9, "assistant_message", "The total ignored the coupon. @ana can check."),
    item(10, "command_execution", "$ gh pr create --fill\nhttps://github.com/demo/shop/pull/12"),
  ]);
  const { steps, after, behind, state } = await read();
  expect(steps.map((s) => [s.position, s.kind, s.label, s.status])).toEqual([
    [0, "me", "mcp", "done"],
    [2, "read", "src/cart/total.ts", "done"],
    [3, "search", "cachedTotal", "done"],
    [4, "read", "src/cart/coupon.ts", "done"],
    [5, "run", "bun test cart", "failed"],
    [6, "edit", "src/cart/total.ts", "done"],
    [7, "web", "coupon rounding", "done"],
    [9, "say", "", "done"],
    [10, "ship", "", "done"],
  ]);
  expect(steps[5]).toMatchObject({ change: "edit", additions: 4, deletions: 2 });
  expect(steps[7]?.body).toBe("The total ignored the coupon. @\u200bana can check.");
  expect({ after, behind, state }).toEqual({ after: 10, behind: false, state: "working" });
});

test("a command's output, a folder outside the project and a credential never leave", async () => {
  const token = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
  const { read } = thread([
    item(1, "command_execution", "$ cd /home/ana/private\nTOP SECRET OUTPUT"),
    item(2, "command_execution", `$ GITHUB_TOKEN=${token} bun run deploy\nok`),
    item(3, "command_execution", `$ curl -H "Authorization: Bearer ${token}" https://example.com`),
    item(4, "dynamic_tool", JSON.stringify({ toolName: "Read", input: { file_path: "/home/ana/taxes/2025.pdf" } })),
    item(5, "file_change", "/etc/hosts\n+1 -0\n+127.0.0.1 private"),
    item(6, "assistant_message", `The key is ${token}`),
  ]);
  const { steps } = await read();
  const wire = JSON.stringify(steps);
  for (const secret of ["TOP SECRET", token, "/home/ana", "taxes/", "/etc", "127.0.0.1"])
    expect(wire).not.toContain(secret);
  expect(steps.map((s) => s.label).slice(0, 2)).toEqual(["", "bun run deploy"]);
});

test("a step still running is read again where it stands, and one that never ended doesn't hold the rest", async () => {
  const running = [
    item(1, "command_execution", "$ bun test", { status: "running" }),
    item(2, "assistant_message", "", { status: "running" }),
  ];
  expect((await thread(running).read()).after).toBe(0);
  const later = Array.from({ length: 80 }, (_, i) => item(i + 3, "command_execution", "$ bun test"));
  expect((await thread([...running, ...later]).read()).after).toBe(82);
});

test("a session of days is caught up over several reads, in order and without repeating a step", async () => {
  const items = Array.from({ length: 700 }, (_, i) => item(i, "command_execution", `$ bun test part-${i}`));
  const { read, calls } = thread(items);
  const seen: number[] = [];
  let after = -1;
  for (let behind = true; behind; ) {
    const page = await read(after);
    seen.push(...page.steps.map((s) => s.position));
    ({ after, behind } = page);
  }
  expect(seen).toEqual(items.map((i) => i.position));
  expect(calls).toHaveLength(12);
});

test("long words are read whole, and a question brings what was answered there", async () => {
  const words = "All good. ".repeat(200).trim();
  const questions = [{ id: "q", question: "Guests too?" }];
  const { read } = thread([
    item(1, "assistant_message", words),
    item(2, "user_input_request", JSON.stringify({ answers: { q: "Yes, both" }, questions }, null, 2)),
  ]);
  const { steps } = await read();
  expect(steps.map((s) => [s.kind, s.label, s.body])).toEqual([
    ["say", "", words],
    ["say", "Yes, both", "Guests too?"],
  ]);
});

test("an edit's code is read by its item, a new file as a patch of its own", async () => {
  const { provider } = thread([
    item(1, "file_change", `${root}/src/a.ts\n+1 -1\n--- a\n+++ b\n@@ -3,1 +3,1 @@\n-old\n+new`),
    item(2, "file_change", "src/b.ts\nexport const b = 1;"),
  ]);
  expect(await provider.edits?.(session, ["item-1", "item-2"])).toEqual([
    { path: "src/a.ts", patch: "@@ -3,1 +3,1 @@\n-old\n+new" },
    { path: "src/b.ts", patch: "@@ -0,0 +1,1 @@\n+export const b = 1;" },
  ]);
  expect(t3Patch("src/c.ts\n+0 -4\n")).toEqual({ path: "src/c.ts", patch: "" });
});

test("a command is told by what it is for", () => {
  const cases: [string, string, string][] = [
    ["cat package.json | head -20", "read", "package.json"],
    ["bash -lc 'rg -n \"cart total\" src'", "search", "cart total"],
    ["git grep removeCoupon", "search", "removeCoupon"],
    ["ls -la src/cart", "search", "src/cart"],
    ["export CI=1; bun run lint 2>&1 | tail -n 5", "run", "bun run lint"],
    ["sed -i s/a/b/ src/a.ts", "run", "sed -i s/a/b/ src/a.ts"],
    ["git commit -m 'fix: total; and coupon'", "run", "git commit -m 'fix: total; and coupon'"],
  ];
  for (const [command, kind, label] of cases) expect(readCommand(command, root)).toEqual({ kind, label } as never);
  expect(readCommand(`node ${"--flag ".repeat(20)}`, root, "Check the totals").label).toBe("Check the totals");
  expect(projectFile("C:\\work\\shop\\src\\a.ts", "C:\\work\\shop")).toBe("src/a.ts");
});
