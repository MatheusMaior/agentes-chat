import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import { decideApproval, drainOutbox, postPersonMessage, type ToolSource } from "../src";
import { resumeRunWithResult } from "../src/run-resume";
import { type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const WAIT = "5d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const WHY = "The person asked me to start the long check on the demo site.";

/** An approved tool whose work goes on after it returns (as `browser_solve`'s attempt): it answers with a wait. */
const slow: ToolSource = {
  name: "slow",
  tools: async () => [
    {
      name: "start_check",
      description: "Starts a long check",
      scope: "",
      sensitive: true,
      inputSchema: { type: "object", properties: {} },
      execute: async () => ({
        content: "Started; the result comes later.",
        data: { pause: { kind: "check", id: WAIT } },
      }),
    },
  ],
};

test("an approved call that starts a wait: the run waits on it, then goes on with its result", async () => {
  const prompts: string[] = [];
  f = await setup({
    toolSources: [slow],
    reply: (req, call) => {
      prompts.push(JSON.stringify(req));
      if (call === 1) return { chunks: ["Starting it."], toolUses: [{ name: "start_check", input: { why: WHY } }] };
      return { chunks: ["The check passed."] };
    },
  });
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: "@dev run the long check",
  });
  await drainOutbox(f.db, f.handlers);
  const [approval] = await f.db.select().from(schema.approvals);
  if (!approval?.runId) throw new Error("an approval expected");
  await decideApproval({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, approval.id, { decision: "approve" });
  await drainOutbox(f.db, f.handlers);
  const run = async () =>
    (
      await f.db
        .select()
        .from(schema.agentRuns)
        .where(eq(schema.agentRuns.id, approval.runId as string))
    )[0];
  const waiting = await run();
  expect(waiting?.status).toBe("waiting_input");
  expect(prompts).toHaveLength(1);

  expect(
    await resumeRunWithResult(f.db, {
      runId: approval.runId,
      waitId: WAIT,
      result: { content: "The check passed on the demo site.", isError: false },
    }),
  ).toEqual({ runId: approval.runId });
  await drainOutbox(f.db, f.handlers);
  expect((await run())?.status).toBe("done");
  expect(prompts).toHaveLength(2);
  expect(prompts[1]).toContain("The check passed on the demo site.");
});
