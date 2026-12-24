import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { createFakeVoiceService } from "@agenteschat/adapters";
import { eq, schema } from "@agenteschat/db";
import {
  applyVoiceEvents,
  type CallsEngine,
  callStageChanged,
  createAgent,
  createChannel,
  endCall,
  forgetVoiceConfig,
  getCall,
  insertMessage,
  inviteAgent,
  type LiveDocs,
  startOrJoinCall,
  voiceHandoff,
  voiceReply,
} from "../src";
import { type Fixture, setup } from "./fixtures";
import { liveDocsFor, makeLiveFile, until } from "./live-fixtures";

let f: Fixture;
let calls: CallsEngine;
let live: LiveDocs;

beforeAll(async () => {
  f = await setup({ reply: () => ({ chunks: ["Can you see it?"] }) });
  // The server's wiring: an agent coming into a file or leaving it moves the stage of the calls it is in.
  live = liveDocsFor(f, "stage", { onAgentHere: (input) => callStageChanged({ db: f.db, pubsub: f.pubsub }, input) });
});
afterAll(async () => {
  await live.stop();
  await f.close();
});

beforeEach(() => {
  forgetVoiceConfig();
  calls = {
    db: f.db,
    pubsub: f.pubsub,
    voice: createFakeVoiceService({ ownAiOrgs: [] }),
    gateway: f.gateway,
    replyModel: async () => f.agent.model,
    recapModel: async () => f.agent.model,
  };
});

async function callWithAgent(name: string) {
  const room = await createChannel(f.db, f.owner.id, f.org.id, { name, visibility: "public" }, { pubsub: f.pubsub });
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, agentId: f.agent.id });
  const { call } = await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
  await inviteAgent(calls, f.owner.id, f.org.id, call.id, f.agent.id);
  await applyVoiceEvents(calls, [
    { id: `in-${call.id}`, type: "agent_state", callId: call.id, agentId: f.agent.id, state: "joined", voice: "on" },
  ]);
  return { call, room };
}

/** A run at work in a conversation, woken by `trigger`. */
async function runOn(trigger: { id: string; channelId: string }, agentId = f.agent.id) {
  const [run] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId,
      channelId: trigger.channelId,
      threadRootId: trigger.id,
      triggerMessageId: trigger.id,
      trigger: "mention",
      status: "running",
      hop: 1,
    })
    .returning();
  if (!run) throw new Error("no run");
  return run;
}

const typed = (channelId: string, body: string) =>
  insertMessage(f.db, { orgId: f.org.id, channelId, author: { type: "person", userId: f.owner.id }, body });

/** Work asked out loud in the call, and the run that does it. */
async function askedRun(callId: string) {
  const { messageId } = await voiceHandoff(calls, {
    callId,
    agentId: f.agent.id,
    speaker: `u:${f.owner.id}`,
    text: "Open the forecast, please.",
  });
  const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, messageId));
  return { messageId, run };
}

const view = (callId: string) => getCall(f, f.owner.id, f.org.id, callId);

test("an agent in a call that works in a live file puts it on the call's stage, and takes it off as it leaves", async () => {
  const { call, room } = await callWithAgent("stage-a");
  const events = f.listen(room.id);
  expect((await view(call.id)).work).toBeNull();
  const sheet = await makeLiveFile(f, "spreadsheet", { title: "Q4 forecast" });
  const { run } = await askedRun(call.id);
  const who = { agentId: f.agent.id, runId: run?.id ?? "" };

  await live.setAgentPresence(f.org.id, sheet.id, who, { mode: "editing" });
  await until(() => events.some((e) => e.type === "call.updated"), "call.updated");
  expect((await view(call.id)).work).toEqual({ agentId: f.agent.id, fileId: sheet.id, kind: "spreadsheet" });

  // The talker knows what the room is looking at: the agent may ask whether they see it.
  await voiceReply(
    calls,
    {
      callId: call.id,
      agentId: f.agent.id,
      system: "In a call.",
      messages: [{ role: "user", content: "Hi" }],
      maxTokens: 50,
    },
    () => {},
  );
  const last = f.provider.calls.at(-1)?.request.messages.at(-1)?.content;
  expect(JSON.stringify(last)).toContain(`your spreadsheet \\"Q4 forecast\\", live`);

  // Leaving the file clears the stage (after the presence's linger).
  await live.setAgentPresence(f.org.id, sheet.id, who, null);
  await until(() => events.filter((e) => e.type === "call.updated").length >= 2, "the second call.updated");
  expect((await view(call.id)).work).toBeNull();
  await endCall(calls, call.id, "empty");
});

test("the newest file wins the stage; leaving an older one leaves it; the agent leaving the call clears it", async () => {
  const { call } = await callWithAgent("stage-b");
  const doc = await makeLiveFile(f, "slides", { title: "Plan" });
  const sheet = await makeLiveFile(f, "spreadsheet", { title: "Numbers" });
  const { run } = await askedRun(call.id);
  const input = { orgId: f.org.id, agentId: f.agent.id, runId: run?.id ?? "" };
  expect(await callStageChanged(f, { ...input, fileId: doc.id, here: true })).toBe(1);
  // Said again: nothing changes, nothing is published.
  expect(await callStageChanged(f, { ...input, fileId: doc.id, here: true })).toBe(0);
  expect(await callStageChanged(f, { ...input, fileId: sheet.id, here: true })).toBe(1);
  expect(await callStageChanged(f, { ...input, fileId: doc.id, here: false })).toBe(0);
  expect((await view(call.id)).work?.fileId).toBe(sheet.id);
  // A file in the trash leaves the stage to the tiles.
  await f.db.update(schema.artifacts).set({ deletedAt: new Date() }).where(eq(schema.artifacts.id, sheet.id));
  expect((await view(call.id)).work).toBeNull();
  await f.db.update(schema.artifacts).set({ deletedAt: null }).where(eq(schema.artifacts.id, sheet.id));
  await applyVoiceEvents(calls, [
    { id: `out-${call.id}`, type: "agent_state", callId: call.id, agentId: f.agent.id, state: "left", voice: "on" },
  ]);
  const [row] = await f.db.select().from(schema.calls).where(eq(schema.calls.id, call.id));
  expect([row?.stageAgentId, row?.stageFileId]).toEqual([null, null]);
  // Not in any call: a file it opens puts nothing anywhere.
  expect(await callStageChanged(f, { ...input, fileId: doc.id, here: true })).toBe(0);
});

test("a file opened for work from another conversation never reaches the call", async () => {
  const { call } = await callWithAgent("stage-c");
  const elsewhere = await createChannel(
    f.db,
    f.owner.id,
    f.org.id,
    { name: "stage-c-private", visibility: "private" },
    { pubsub: f.pubsub },
  );
  const sheet = await makeLiveFile(f, "spreadsheet", { title: "Budget" });
  const other = await runOn(await typed(elsewhere.id, "Check the budget"));
  const input = { orgId: f.org.id, agentId: f.agent.id, fileId: sheet.id };
  expect(await callStageChanged(f, { ...input, runId: other.id, here: true })).toBe(0);
  expect(await callStageChanged(f, { ...input, runId: "unknown", here: true })).toBe(0);
  expect((await view(call.id)).work).toBeNull();

  // The same file, open for both: only the call's own work puts it on the stage and takes it off.
  const { run } = await askedRun(call.id);
  const asked = { ...input, runId: run?.id ?? "" };
  expect(await callStageChanged(f, { ...asked, here: true })).toBe(1);
  expect(await callStageChanged(f, { ...input, runId: other.id, here: false })).toBe(0);
  expect((await view(call.id)).work?.fileId).toBe(sheet.id);
  expect(await callStageChanged(f, { ...asked, here: false })).toBe(1);
  expect((await view(call.id)).work).toBeNull();
  await endCall(calls, call.id, "empty");
});

test("what the call's work leads to shows too: a follow-up of it, and the colleague it consulted", async () => {
  const { call, room } = await callWithAgent("stage-d");
  const { run } = await askedRun(call.id);
  const sheet = await makeLiveFile(f, "spreadsheet", { title: "Totals" });
  const deck = await makeLiveFile(f, "slides", { title: "Review" });
  const back = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: room.id,
    author: { type: "agent", agentId: f.agent.id, runId: null, hop: 1, stretchId: null },
    body: "The totals are ready",
    meta: { notice: { kind: "wait_result", from: "", text: "The totals are ready", refs: { runId: run?.id ?? "" } } },
    origin: "system",
  });
  const at = { orgId: f.org.id, here: true };
  const followUp = await runOn(back);
  expect(await callStageChanged(f, { ...at, agentId: f.agent.id, fileId: sheet.id, runId: followUp.id })).toBe(1);

  const colleague = await createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name: "Ada", handle: "ada-stage", role: "Analyst", instructions: "Answer.", model: f.agent.model },
    { model: f.agent.model },
  );
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, agentId: colleague.id });
  const question = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: room.id,
    author: { type: "agent", agentId: f.agent.id, runId: run?.id ?? null, hop: 1, stretchId: null },
    body: "Can you check the review deck?",
  });
  const consulted = await runOn(question, colleague.id);
  const theirs = { ...at, agentId: colleague.id, fileId: deck.id, runId: consulted.id };
  // Not in the call: its work stays its own.
  expect(await callStageChanged(f, theirs)).toBe(0);
  await inviteAgent(calls, f.owner.id, f.org.id, call.id, colleague.id);
  await applyVoiceEvents(calls, [
    { id: `ada-${call.id}`, type: "agent_state", callId: call.id, agentId: colleague.id, state: "joined", voice: "on" },
  ]);
  expect(await callStageChanged(f, theirs)).toBe(1);
  expect((await view(call.id)).work).toEqual({ agentId: colleague.id, fileId: deck.id, kind: "slides" });
  await endCall(calls, call.id, "empty");
});

test("a run at work on something else keeps its files off the stage, even once it read the call's ask", async () => {
  const { call, room } = await callWithAgent("stage-e");
  const working = await runOn(await typed(room.id, "Clean up the numbers"));
  const { messageId, run } = await askedRun(call.id);
  expect(run).toBeUndefined();
  const [joined] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, working.id));
  expect(joined?.pendingMessageIds).toEqual([messageId]);
  const sheet = await makeLiveFile(f, "spreadsheet", { title: "Raw numbers" });
  const input = { orgId: f.org.id, agentId: f.agent.id, fileId: sheet.id, runId: working.id };
  expect(await callStageChanged(f, { ...input, here: true })).toBe(0);
  expect((await view(call.id)).work).toBeNull();
  await endCall(calls, call.id, "empty");
});
