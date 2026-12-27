import { afterEach, expect, test } from "bun:test";
import { and, eq, schema } from "@agenteschat/db";
import type { ModelRequest } from "@agenteschat/providers";
import {
  BROWSER_SCOPE,
  browsersForRun,
  createAgent,
  createAgentRuns,
  decideApproval,
  drainOutbox,
  ForbiddenError,
  grantScopes,
  insertMessage,
  listApprovals,
  missingPermissions,
  NEW_AGENT_DEFAULTS,
  openPersonAgentDm,
  postPersonMessage,
} from "../src";
import { PERSONAL_BROWSER_HINT } from "../src/capabilities";
import { addMember, type Fixture, setup } from "./fixtures";

/**
 * A capability that exists but is only switched off becomes a card in the conversation whose one click turns it on and
 * lets the run go on (the person's own browser here; device use in device-tools.test.ts, Accessibility in
 * person-apps.test.ts, a connector's scope in permission.test.ts).
 */

let f: Fixture;
afterEach(async () => {
  await f?.close();
});

const lastText = (req: ModelRequest) => JSON.stringify(req.messages.at(-1)?.content);

async function pairedBrowser(ownerUserId: string) {
  const [device] = await f.db
    .insert(schema.browserDevices)
    .values({ orgId: f.org.id, ownerUserId, name: "Work", tokenHash: crypto.randomUUID() })
    .returning();
  if (!device) throw new Error("no browser");
  return device;
}

test("their own browser, off for this agent: a card only they decide, whose Allow gives it and lets the run go on", async () => {
  let permission = "";
  f = await setup({
    permissionTools: true,
    reply: (req: ModelRequest) => {
      const last = lastText(req);
      if (last.includes("tool_result")) return { chunks: [last.includes("Turned on") ? "On it." : "Left it."] };
      if (last.includes("open my bank"))
        return {
          chunks: [],
          toolUses: [
            {
              name: "request_permission",
              input: { why: "Your bank needs your own sign-in, so I open it in your Chrome.", permission },
            },
          ],
        };
      return { chunks: ["ok"] };
    },
  });
  await grantScopes(f.db, f.org.id, f.agent.id, [{ connectionId: null, scope: BROWSER_SCOPE }]);
  const device = await pairedBrowser(f.owner.id);
  permission = `personal-browser:${device.id}`;
  const admin = await addMember(f.db, f.org.id, "admin", "bia");

  // Outside their DM with the agent it isn't offered.
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body: "@dev hi" });
  await drainOutbox(f.db, f.handlers);
  const [inChannel] = await f.db.select().from(schema.agentRuns);
  const offered = async (runId: string, channelId: string) =>
    (await missingPermissions({ db: f.db, orgId: f.org.id, agentId: f.agent.id, runId, channelId })).map((m) => m.id);
  expect(await offered(inChannel?.id ?? "", f.general.id)).not.toContain(permission);

  const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, f.agent.id);
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, dm.id, { body: "open my bank" });
  await drainOutbox(f.db, f.handlers);
  const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.channelId, dm.id));
  expect(run?.status).toBe("waiting_approval");

  // The card is theirs alone: nobody else, an admin included, sees it to decide or may decide it.
  const [row] = await f.db.select().from(schema.approvals).where(eq(schema.approvals.channelId, dm.id));
  if (!row) throw new Error("no card");
  expect(row).toMatchObject({ tool: "request_permission", params: expect.objectContaining({ permission }) });
  expect(row.approvers).toMatchObject({ userIds: [f.owner.id], required: true, personal: true });
  expect((await listApprovals(f.db, f.owner.id, f.org.id, { status: "pending" })).map((a) => a.canDecide)).toEqual([
    true,
  ]);
  await expect(
    decideApproval({ db: f.db, pubsub: f.pubsub }, admin.id, f.org.id, row.id, { decision: "approve" }),
  ).rejects.toBeInstanceOf(ForbiddenError);

  await decideApproval({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, row.id, { decision: "approve" });
  await drainOutbox(f.db, f.handlers);
  const grants = await f.db
    .select()
    .from(schema.browserDeviceGrants)
    .where(and(eq(schema.browserDeviceGrants.deviceId, device.id), eq(schema.browserDeviceGrants.agentId, f.agent.id)));
  expect(grants).toHaveLength(1);
  const [after] = await f.db
    .select()
    .from(schema.agentRuns)
    .where(eq(schema.agentRuns.id, run?.id ?? ""));
  expect(after?.status).toBe("done");
  const said = await f.db
    .select({ body: schema.messages.body })
    .from(schema.messages)
    .where(eq(schema.messages.channelId, dm.id));
  expect(said.map((m) => m.body)).toContain("On it.");
});

test("someone else's browser is never offered, and a paused one isn't either", async () => {
  f = await setup({ permissionTools: true });
  await grantScopes(f.db, f.org.id, f.agent.id, [{ connectionId: null, scope: BROWSER_SCOPE }]);
  const bia = await addMember(f.db, f.org.id, "member", "bia");
  await pairedBrowser(bia.id);
  const mine = await pairedBrowser(f.owner.id);
  await f.db.update(schema.browserDevices).set({ paused: true }).where(eq(schema.browserDevices.id, mine.id));
  const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, f.agent.id);
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, dm.id, { body: "hi" });
  const [run] = await f.db
    .update(schema.agentRuns)
    .set({ status: "running" })
    .where(eq(schema.agentRuns.channelId, dm.id))
    .returning();
  const ctx = { orgId: f.org.id, agentId: f.agent.id, runId: run?.id ?? "" };
  expect(await browsersForRun(f.db, ctx, undefined, false)).toEqual([]);
  await f.db.update(schema.browserDevices).set({ paused: false }).where(eq(schema.browserDevices.id, mine.id));
  expect((await browsersForRun(f.db, ctx, undefined, false)).map((r) => r.device.id)).toEqual([mine.id]);
});

test("the hint about the person's own browser reads in their turn alone, and leaves the session's key as it is", async () => {
  f = await setup({
    toolSources: [
      {
        name: "browser",
        tools: async () => [
          {
            name: "browser_open",
            description: "Open a page.",
            scope: BROWSER_SCOPE,
            inputSchema: { type: "object", properties: {}, additionalProperties: false },
            execute: async () => ({ content: "ok" }),
          },
        ],
      },
    ],
  });
  await grantScopes(f.db, f.org.id, f.agent.id, [{ connectionId: null, scope: BROWSER_SCOPE }]);
  const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, f.agent.id);
  const keptOf = async (triggerMessageId: string) => {
    const [run] = await f.db
      .select()
      .from(schema.agentRuns)
      .where(eq(schema.agentRuns.triggerMessageId, triggerMessageId));
    const kept = (run?.state ?? run?.transcript) as { promptKey?: string } | null;
    return { key: kept?.promptKey, hinted: JSON.stringify(run?.transcript).includes(HINT_WORDS) };
  };
  const HINT_WORDS = PERSONAL_BROWSER_HINT.split(".")[0] ?? "";

  const asked = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, dm.id, { body: "hi" });
  await drainOutbox(f.db, f.handlers);
  const writer = await createAgent(f.db, f.owner.id, f.org.id, { name: "Rex", handle: "rex" }, NEW_AGENT_DEFAULTS);
  const wrote = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: dm.id,
    author: { type: "agent", agentId: writer.id, runId: null, hop: 1, stretchId: null },
    body: "The report is ready.",
  });
  await f.db.transaction((tx) => createAgentRuns(tx, wrote, [f.agent.id], "mention"));
  await drainOutbox(f.db, f.handlers);

  const [person, agent] = [await keptOf(asked.id), await keptOf(wrote.id)];
  expect([person.hinted, agent.hinted]).toEqual([true, false]);
  expect(person.key).toBeTruthy();
  expect(agent.key).toBe(person.key as string);
});
