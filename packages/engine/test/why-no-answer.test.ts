import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import {
  createAgent,
  createChannel,
  DEFAULT_ROUTER_POLICY,
  insertMessage,
  type MachineStatus,
  noRunReason,
  RouterSkip,
  type RouterStrategy,
  routeMessage,
  type ToolContext,
  whyNoAnswerTool,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

let f: Fixture;
afterEach(() => f?.close());

/** No step reads the room: a workspace signed in to AI plans only. */
const none: RouterStrategy = {
  name: "none",
  decide: async () => {
    throw new RouterSkip();
  },
};

test("why_no_answer says what routing decided and each agent's way out, never the message's words", async () => {
  f = await setup();
  const ada = await createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name: "Ada", handle: "ada", role: "Marketing", credentialId: f.credential.id },
    { model: "claude-sonnet-5-5" },
  );
  await f.db
    .insert(schema.channelMembers)
    .values({ orgId: f.org.id, channelId: f.general.id, agentId: ada.id, autoReply: false });
  // Another person here, and the message is for her: no rule gives it to an agent.
  const bia = await addMember(f.db, f.org.id, "member", "bia");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: f.general.id, userId: bia.id });
  const asked = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "person", userId: f.owner.id },
    body: "bia, quando vence o certificado do site?",
  });
  await routeMessage(
    { db: f.db, strategy: none, policy: { ...DEFAULT_ROUTER_POLICY, maxHops: 3 } },
    { orgId: f.org.id, messageId: asked.id },
  );
  const tool = whyNoAnswerTool({ ai: { gateway: f.gateway } });
  const ctx = { db: f.db, orgId: f.org.id, runId: null, triggerMessageId: asked.id } as unknown as ToolContext;

  const out = await tool.execute({ message: asked.id }, ctx);
  expect(out.isError).toBeUndefined();
  expect(out.content).toContain("Verdict: nobody_picked.");
  expect(out.content).toContain("Nothing in this workspace reads messages that mention nobody");
  expect(out.content).toContain('@ada: answers here only when mentioned. Way out: mention it, or turn on "On its own"');
  expect(out.content).not.toContain("certificado");

  // An app that waits on it hears of the agent it was sent to alone, and of who may talk to that agent only as the
  // message's author.
  expect(await noRunReason(f.db, asked, ada.id, f.owner.id)).toBeNull();
  await f.db.update(schema.agents).set({ archivedAt: new Date() }).where(eq(schema.agents.id, f.agent.id));
  expect(await noRunReason(f.db, asked, ada.id, f.owner.id)).toBeNull();
  expect(await noRunReason(f.db, asked, f.agent.id, f.owner.id)).toBe(`@${f.agent.handle} is archived.`);
  await f.db.update(schema.agents).set({ archivedAt: null }).where(eq(schema.agents.id, f.agent.id));
  const from = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "person", userId: bia.id },
    body: "@ada pode ver?",
  });
  await f.db
    .update(schema.agents)
    .set({ ownerUserId: f.owner.id, audienceMode: "owner" })
    .where(eq(schema.agents.id, ada.id));
  expect(await noRunReason(f.db, from, ada.id, bia.id)).toBe(
    "@ada is not open to messages from the person who sent this.",
  );
  expect(await noRunReason(f.db, from, ada.id, f.owner.id)).toBeNull();

  // A routine's run (nobody behind it) gets nothing, nor a message of another workspace or none at all.
  const report = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "agent", agentId: f.agent.id, runId: null, hop: 1, stretchId: null },
    body: "Relatório pronto.",
  });
  expect((await tool.execute({ message: asked.id }, { ...ctx, triggerMessageId: report.id })).isError).toBe(true);
  expect((await tool.execute({ message: crypto.randomUUID() }, ctx)).isError).toBe(true);
  // A person asking about a private channel they don't read gets nothing either.
  const hers = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "person", userId: bia.id },
    body: "por que ninguém respondeu?",
  });
  const board = await createChannel(f.db, f.owner.id, f.org.id, { name: "diretoria", visibility: "private" });
  const secret = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: board.id,
    author: { type: "person", userId: f.owner.id },
    body: "alguém viu o contrato?",
  });
  expect((await tool.execute({ message: secret.id }, { ...ctx, triggerMessageId: hers.id })).isError).toBe(true);
  expect((await tool.execute({ message: asked.id }, { ...ctx, triggerMessageId: hers.id })).isError).toBeUndefined();
});

test("why_no_answer names an agent whose plan's sign-in ended on its computer, with the way out", async () => {
  f = await setup();
  const { machineId } = await pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, { name: "Mac" });
  await f.db.update(schema.agents).set({ brain: "claude_code", machineId }).where(eq(schema.agents.id, f.agent.id));
  const asked = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "person", userId: f.owner.id },
    body: "alguém pode revisar o texto?",
  });
  const signedOut: MachineStatus = {
    id: machineId,
    orgId: f.org.id,
    name: "Mac",
    online: true,
    execAllowed: true,
    os: "darwin",
    protocol: 8,
    executors: { claude: { version: "2.1.300", loggedIn: false }, detectedAt: new Date().toISOString() },
  };
  const tool = whyNoAnswerTool({ ai: { gateway: f.gateway, machines: { status: async () => signedOut } } });
  const ctx = { db: f.db, orgId: f.org.id, runId: null, triggerMessageId: asked.id } as unknown as ToolContext;
  const out = await tool.execute({ message: asked.id }, ctx);
  expect(out.content).toContain("AI no_ai (not_signed_in)");
  expect(out.content).toContain("sign its AI account in again");
});
