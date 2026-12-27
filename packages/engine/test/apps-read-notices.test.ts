import { afterEach, expect, test } from "bun:test";
import { createMemoryRateLimiter } from "@agenteschat/adapters";
import { schema } from "@agenteschat/db";
import { type AppPrincipal, createAppsMcpHandler, deleteMessage, insertMessage, postPersonMessage } from "../src";
import { type Fixture, setup } from "./fixtures";

// A person's connected AI app reads a conversation as the person does in the apps: the server's prompts to an agent
// (notices only it reads) and an agent's own return line are not part of it.

let f: Fixture;
afterEach(() => f?.close());

async function readConversation(fx: Fixture, where: Record<string, string> = { channel_id: fx.general.id }) {
  const [grant] = await fx.db
    .insert(schema.appGrants)
    .values({
      orgId: fx.org.id,
      userId: fx.owner.id,
      kind: "token",
      displayKind: "token",
      displayName: "Test app",
      scopes: ["read"],
    })
    .returning({ id: schema.appGrants.id });
  const principal: AppPrincipal = {
    grantId: grant?.id ?? "",
    orgId: fx.org.id,
    orgName: "Acme",
    userId: fx.owner.id,
    personName: "Ana",
    scopes: ["read"],
    app: { name: "Test app", brand: null, host: null, kind: "token" },
    refusal: null,
  };
  const serve = createAppsMcpHandler(
    { db: fx.db, pubsub: fx.pubsub, rateLimiter: createMemoryRateLimiter(), publicUrl: "https://chat.example.com" },
    { version: "test", maxBodyBytes: 131_072 },
  );
  const res = await serve(
    new Request("https://chat.example.com/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "read_conversation", arguments: where },
      }),
    }),
    principal,
  );
  const { result } = (await res.json()) as {
    result?: { structuredContent?: { messages: { untrusted_text: string }[] } };
  };
  return (result?.structuredContent?.messages ?? []).map((m) => m.untrusted_text);
}

test("read_conversation leaves out what only the agent reads and its return lines", async () => {
  f = await setup();
  const agent = { type: "agent" as const, agentId: f.agent.id, runId: null, hop: 0, stretchId: null };
  const say = (body: string, meta: Record<string, unknown> = {}) =>
    insertMessage(f.db, { orgId: f.org.id, channelId: f.general.id, author: agent, body, meta });
  await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "person", userId: f.owner.id },
    body: "Can you tidy the garden plan?",
  });
  await say("Working on the garden plan in the background.");
  await say("Internal: keep going and post an update.", {
    notice: { kind: "work_check_in", text: "Internal: keep going and post an update.", from: null, refs: {} },
  });
  await say("Check back on the garden plan.", {
    notice: { kind: "follow_up", text: "Check back on the garden plan.", from: null, refs: { state: "pending" } },
  });
  await say("The garden plan is tidy.");

  expect(await readConversation(f)).toEqual([
    "Can you tidy the garden plan?",
    "Working on the garden plan in the background.",
    "The garden plan is tidy.",
  ]);
});

test("read_conversation gives a missed call as a plain fact, never as what the caller wrote", async () => {
  f = await setup();
  await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "person", userId: f.owner.id },
    body: "Verpasster Anruf",
    origin: "system",
    meta: {
      bodyCode: "call_missed",
      callMissed: {
        v: 1,
        callId: crypto.randomUUID(),
        from: { kind: "person", id: f.owner.id, name: "Ana" },
        to: { kind: "person", id: "u-bento", name: "Bento" },
      },
      notice: { kind: "call_missed" },
    },
  });
  expect(await readConversation(f)).toEqual(["[Missed call: Ana called Bento, who didn't answer]"]);
});

test("read_conversation opens a thread by its first message's id after that message was deleted", async () => {
  f = await setup();
  const say = (body: string, threadId?: string) =>
    postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body, threadId });
  const root = await say("The garden plan.");
  const reply = await say("The roses go first.", root.id);
  await deleteMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, root.id);
  const read = await readConversation(f, { thread_id: root.id });
  expect(read).toContain("The roses go first.");
  expect(read.join()).not.toContain("garden");
  await deleteMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, reply.id);
  expect(await readConversation(f, { thread_id: root.id })).toEqual([]);
});
