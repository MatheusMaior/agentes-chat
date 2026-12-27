import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import { browser, createTestServer, joinByInvitation, seedOrg, signUp, type TestServer } from "./harness";

let t: TestServer;
afterEach(() => t.close());

test("Try now: who asked has what waits at the plan's limit ask again; someone else may not; nothing left is no error", async () => {
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true" }, reply: () => ({ chunks: ["done"] }) });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, channelId, agentId } = await seedOrg(owner);
  const member = await joinByInvitation(t, owner, orgId, "ana@example.com");
  const org = `/api/app/organizations/${orgId}`;
  await owner(`${org}/channels/${channelId}/messages`, { json: { body: "@dev status?" } });
  await t.drain();
  const [run] = await t.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, agentId));
  const runId = run?.id ?? "";
  await t.db
    .update(schema.agentRuns)
    .set({
      status: "waiting_input",
      transcript: { ...run?.transcript, waitingForBrain: { code: "plan_limit", kind: "claude_code", waitId: "w1" } },
    })
    .where(eq(schema.agentRuns.id, runId));

  const retry = (b: typeof owner) => b(`${org}/agents/${agentId}/usage-queue/retry`, { json: {} });
  const refused = await retry(member);
  expect(refused.status).toBe(403);
  expect(((await refused.json()) as { error: { code: string } }).error.code).toBe("run.answer_forbidden");
  const pressed = await retry(owner);
  expect(pressed.status).toBe(200);
  expect(await pressed.json()).toEqual({ resumed: 1 });
  const jobs = await t.db.select().from(schema.outbox).where(eq(schema.outbox.status, "pending"));
  expect(jobs.find((j) => j.payload.runId === runId)?.payload).toEqual({ runId, wait: "w1" });
  const [asked] = await t.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, runId));
  expect(asked?.transcript).toMatchObject({ usageWait: { asked: true } });

  await t.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.id, runId));
  expect(await (await retry(owner)).json()).toEqual({ resumed: 0 });
});
