import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import {
  commentIssue,
  createChannel,
  deleteMessage,
  ensureTaskConversation,
  getIssue,
  listIssues,
  mirrorReplyToIssue,
  openTaskConversation,
  postPersonMessage,
  setIssueAudience,
} from "../src";
import { codeSession } from "./code-session-helpers";
import { addMember, type Fixture, setup } from "./fixtures";
import { workHelpers } from "./work-fixtures";

let f: Fixture;
const { deps, ask, working, moved, messages, finishRun } = workHelpers(() => f);

beforeEach(async () => {
  f = await setup();
});
afterEach(async () => {
  await f?.close();
});

const person = (userId: string) => ({ type: "person" as const, userId });
const agent = () => ({ type: "agent" as const, agentId: f.agent.id, channelId: f.general.id });

const seenBy = (userId: string, id: string) => getIssue(f.db, person(userId), f.org.id, { id });

/** A work asked for in a thread, with its card on the board. */
async function workInThread(channelId = f.general.id) {
  const opening = await ask("Sobre a cobrança", undefined, f.owner.id, channelId);
  const run = await working(`@${f.agent.handle} migra a cobrança`, opening.id, channelId);
  const { work } = await moved(run, { card: true });
  if (!work.issueId) throw new Error("no card");
  return { root: opening.id, run, issueId: work.issueId };
}

describe("a task's conversation is where its work goes on (ADR 0334)", () => {
  test("the card opens the thread the work was asked for in, with what was said there", async () => {
    const { root, issueId } = await workInThread();
    const seen = await seenBy(f.owner.id, issueId);
    expect(seen.conversation).toMatchObject({ channelId: f.general.id, rootId: root, working: true });
    expect(seen.conversation?.count).toBeGreaterThan(0);
    expect(await openTaskConversation(f.db, person(f.owner.id), f.org.id, issueId)).toEqual({
      channelId: f.general.id,
      rootId: root,
    });
  });

  test("the thread's first message deleted: its replies are still the task's conversation", async () => {
    const { root, issueId } = await workInThread();
    await deleteMessage(deps(), f.owner.id, f.org.id, root);
    const { conversation } = await seenBy(f.owner.id, issueId);
    expect(conversation).toMatchObject({ channelId: f.general.id, rootId: root, working: true });
  });

  test("a comment, a person's or the agent's, is a message in that thread", async () => {
    const { root, issueId } = await workInThread();
    await commentIssue(deps(), person(f.owner.id), f.org.id, issueId, "usa a tabela nova");
    await commentIssue(deps(), agent(), f.org.id, issueId, "Anotado.");
    const said = (await messages()).filter((m) => m.threadId === root).map((m) => m.body);
    expect(said).toContain("usa a tabela nova");
    expect(said).toContain("Anotado.");
  });

  test("a work in the main timeline is read at its progress card", async () => {
    const { work } = await moved(await working(`@${f.agent.handle} migra a cobrança`), { card: true });
    const { conversation } = await seenBy(f.owner.id, work.issueId as string);
    expect(conversation).toMatchObject({ channelId: f.general.id, rootId: work.anchorMessageId, working: true });
  });

  test("a task people already talked in keeps that conversation when a work starts on it", async () => {
    const { issueId } = await workInThread();
    const own = await ensureTaskConversation(f.db, issueId);
    await postPersonMessage(deps(), f.owner.id, f.org.id, own.channelId, { body: "combinado", threadId: own.rootId });
    const { conversation } = await seenBy(f.owner.id, issueId);
    expect(conversation).toMatchObject({ ...own, count: 1 });
  });

  test("a card limited to some people never opens the channel's thread", async () => {
    const { root, issueId } = await workInThread();
    const ana = await addMember(f.db, f.org.id, "member", "Ana");
    await setIssueAudience(deps(), person(f.owner.id), f.org.id, issueId, { mode: "people", userIds: [ana.id] });
    const at = await openTaskConversation(f.db, person(f.owner.id), f.org.id, issueId);
    expect(at.rootId).not.toBe(root);
  });

  test("whoever sees a private channel's card without being in the channel is not shown its thread", async () => {
    const secret = await createChannel(f.db, f.owner.id, f.org.id, {
      name: "financeiro",
      visibility: "private",
      members: [{ agentId: f.agent.id }],
    });
    const { root, issueId } = await workInThread(secret.id);
    const ana = await addMember(f.db, f.org.id, "member", "Ana");
    // Shown to everyone: the card goes to the whole board, the channel stays its members'.
    await setIssueAudience(deps(), person(f.owner.id), f.org.id, issueId, { mode: "everyone" });
    expect((await seenBy(ana.id, issueId)).conversation?.rootId).not.toBe(root);
    expect((await openTaskConversation(f.db, person(ana.id), f.org.id, issueId)).channelId).not.toBe(secret.id);
  });

  test("a card tied to another conversation keeps its own: who reads the two isn't the same", async () => {
    const { root, issueId } = await workInThread();
    const secret = await createChannel(f.db, f.owner.id, f.org.id, { name: "financeiro", visibility: "private" });
    await f.db.update(schema.issues).set({ channelId: secret.id }).where(eq(schema.issues.id, issueId));
    expect((await seenBy(f.owner.id, issueId)).conversation?.rootId).not.toBe(root);
    expect((await openTaskConversation(f.db, person(f.owner.id), f.org.id, issueId)).channelId).not.toBe(f.general.id);
  });

  test("a code session's thread opens to who is in the session, never to an administrator outside it", async () => {
    const { issueId } = await workInThread();
    const session = await codeSession(f, { machineId: null });
    await f.db.update(schema.issues).set({ channelId: session.channelId }).where(eq(schema.issues.id, issueId));
    await f.db.update(schema.agentWorks).set({ channelId: session.channelId, homeThreadId: session.rootMessageId });
    const ana = await addMember(f.db, f.org.id, "admin", "Ana");
    const at = { channelId: session.channelId, rootId: session.rootMessageId };
    expect(await openTaskConversation(f.db, person(f.owner.id), f.org.id, issueId)).toEqual(at);
    expect((await seenBy(ana.id, issueId)).conversation?.channelId).not.toBe(session.channelId);
    expect((await openTaskConversation(f.db, person(ana.id), f.org.id, issueId)).channelId).not.toBe(session.channelId);
  });

  test("what the agent answers in the thread is there already: no copy of it is posted", async () => {
    const { run, issueId } = await workInThread();
    await mirrorReplyToIssue(deps(), run, issueId, "Migração pronta.");
    expect((await messages()).filter((m) => m.body === "Migração pronta.")).toHaveLength(0);
  });

  test("a task still talked about in its work's thread isn't idle, and an idle one counts from the last word there", async () => {
    const { root, run, issueId } = await workInThread();
    await finishRun(run.id);
    await f.db.update(schema.agentWorks).set({ status: "done" }).where(eq(schema.agentWorks.issueId, issueId));
    const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);
    /** As if nobody touched the task itself for this long. */
    const leave = () =>
      f.db
        .update(schema.issues)
        .set({ status: "todo", updatedAt: daysAgo(47) })
        .where(eq(schema.issues.id, issueId));
    const idleSince = async () => (await seenBy(f.owner.id, issueId)).idleSince?.slice(0, 10) ?? null;
    const listed = async () => (await listIssues(f.db, person(f.owner.id), f.org.id, { idle: true })).map((i) => i.id);
    await leave();
    expect(await idleSince()).toBeNull();
    expect(await listed()).toEqual([]);

    await f.db.update(schema.messages).set({ createdAt: daysAgo(35) });
    expect(await idleSince()).toBe(daysAgo(35).toISOString().slice(0, 10));
    expect(await listed()).toEqual([issueId]);

    await postPersonMessage(deps(), f.owner.id, f.org.id, f.general.id, { body: "e a cobrança?", threadId: root });
    await leave();
    expect(await idleSince()).toBeNull();
  });

  test("a work in the main timeline keeps its task from idling by what is said under its progress card", async () => {
    const run = await working(`@${f.agent.handle} migra a cobrança`);
    const { work } = await moved(run, { card: true });
    const issueId = work.issueId as string;
    await finishRun(run.id);
    await f.db.update(schema.agentWorks).set({ status: "done" }).where(eq(schema.agentWorks.issueId, issueId));
    const old = new Date(Date.now() - 47 * 86_400_000);
    const leave = () =>
      f.db.update(schema.issues).set({ status: "todo", updatedAt: old }).where(eq(schema.issues.id, issueId));
    await leave();
    expect((await seenBy(f.owner.id, issueId)).idleSince).toBe(old.toISOString());
    await postPersonMessage(deps(), f.owner.id, f.org.id, f.general.id, {
      body: "ficou bom",
      threadId: work.anchorMessageId,
    });
    await leave();
    expect((await seenBy(f.owner.id, issueId)).idleSince).toBeNull();
  });
});
