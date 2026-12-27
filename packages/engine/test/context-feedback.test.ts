import { afterEach, expect, test } from "bun:test";
import { eq, schema, sql } from "@agenteschat/db";
import {
  addChannelMember,
  addReaction,
  claimJobs,
  consolidateItem,
  DEFAULT_LEASE_MS,
  drainOutbox,
  type JobHandler,
  postPersonMessage,
  processOutbox,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(() => f?.close());

async function feedback() {
  f = await setup();
  const { item } = await consolidateItem(f.db, {
    orgId: f.org.id,
    kind: "fact",
    scopeType: "channel",
    scopeId: f.general.id,
    channelIds: [f.general.id],
    content: "Builds run on GitHub Actions",
  });
  await postPersonMessage(f, f.owner.id, f.org.id, f.general.id, { body: "@dev where do builds run?" });
  await drainOutbox(f.db, f.handlers);
  const reply = (await f.db.select().from(schema.messages)).find((m) => m.authorType === "agent");
  const handler = f.handlers["context.feedback"];
  if (!reply || !handler) throw new Error("missing agent reply or feedback handler");
  await f.db.update(schema.contextItems).set({ relevance: 0.5 }).where(eq(schema.contextItems.id, item.id));
  return {
    handler,
    react: (reaction: string, userId = f.owner.id) => addReaction(f.db, userId, f.org.id, reply.id, reaction),
    score: async () =>
      (await f.db.select().from(schema.contextItems).where(eq(schema.contextItems.id, item.id)))[0]?.relevance,
  };
}

const jobs = () => f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, "context.feedback"));
const later = () => new Date(Date.now() + DEFAULT_LEASE_MS + 1000);

test.each([
  ["+1", 0.6],
  ["-1", 0.35],
] as const)("%s feedback survives a failure after its handler without applying twice", async (reaction, expected) => {
  const { handler, react, score } = await feedback();
  await react(reaction);
  let first = true;
  const afterFeedback: JobHandler = async (job, ctx) => {
    await handler(job, ctx);
    if (first) {
      first = false;
      throw new Error("worker failed after applying feedback, before acknowledging completion");
    }
  };
  const handlers = { ...f.handlers, "context.feedback": afterFeedback };
  await processOutbox(f.db, handlers, { workerId: "first" });
  expect(await score()).toBeCloseTo(expected);
  await processOutbox(f.db, handlers, { workerId: "retry", now: later() });
  expect(await score()).toBeCloseTo(expected);
  expect(await jobs()).toEqual([expect.objectContaining({ status: "done" })]);
});

test("concurrent deliveries of the same feedback claim apply it once", async () => {
  const { handler, react, score } = await feedback();
  await react("+1");
  const [job] = await claimJobs(f.db, { workerId: "same-claim" });
  if (!job) throw new Error("missing feedback job");
  await Promise.all([handler(job, { finalAttempt: false }), handler(job, { finalAttempt: false })]);
  expect(await score()).toBeCloseTo(0.6);
  expect(await jobs()).toEqual([expect.objectContaining({ status: "done" })]);
});

test("a superseded worker claim cannot apply feedback", async () => {
  const { handler, react, score } = await feedback();
  await react("+1");
  const [old] = await claimJobs(f.db, { workerId: "old" });
  const [current] = await claimJobs(f.db, { workerId: "current", now: later() });
  if (!old || !current) throw new Error("missing feedback claims");
  expect(current.id).toBe(old.id);
  await handler(old, { finalAttempt: false });
  expect(await score()).toBe(0.5);
  expect(await jobs()).toEqual([expect.objectContaining({ status: "processing", lockedBy: "current" })]);
  await handler(current, { finalAttempt: false });
  expect(await score()).toBeCloseTo(0.6);
});

test("a failed relevance update rolls back completion so the job can retry", async () => {
  const { react, score } = await feedback();
  await react("+1");
  await f.db.execute(sql`create function refuse_feedback() returns trigger language plpgsql as
    $$ begin raise exception 'relevance update failed'; end $$`);
  await f.db.execute(sql`create trigger refuse_feedback before update of relevance on context_items
    for each row execute function refuse_feedback()`);
  await processOutbox(f.db, f.handlers, { workerId: "failing" });
  expect(await score()).toBe(0.5);
  expect(await jobs()).toEqual([expect.objectContaining({ status: "pending", attempts: 1 })]);
  await f.db.execute(sql`drop trigger refuse_feedback on context_items`);
  await processOutbox(f.db, f.handlers, { workerId: "retry", now: later() });
  expect(await score()).toBeCloseTo(0.6);
  expect(await jobs()).toEqual([expect.objectContaining({ status: "done", attempts: 2 })]);
});

test("two people's identical reactions are separate feedback events", async () => {
  const { react, score } = await feedback();
  const member = await addMember(f.db, f.org.id, "member", "reader");
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: member.id });
  await react("+1");
  await react("+1"); // Retrying the same person's request does not enqueue another event.
  await react("+1", member.id);
  await drainOutbox(f.db, f.handlers);
  expect(await score()).toBeCloseTo(0.7);
  expect(await jobs()).toHaveLength(2);
  expect((await jobs()).every((job) => job.status === "done")).toBe(true);
});
