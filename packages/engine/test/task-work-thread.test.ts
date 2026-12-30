import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import {
  commentIssue,
  createChannel,
  deleteMessage,
  ensureTaskConversation,
  ForbiddenError,
  getIssue,
  getThread,
  listIssues,
  listMessages,
  mirrorReplyToIssue,
  openTaskConversation,
  postPersonMessage,
  requireChannelAccess,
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

describe("a task's conversation stays on its own task thread even with background work", () => {
  test("with empty own conversation and existing work thread, commentIssue writes 1st and 2nd comments to the task's own thread without switching threads", async () => {
    const { root, issueId } = await workInThread();

    // Before any comment, the listing exposes backgroundWork but does not redirect conversation to the work thread.
    const before = await seenBy(f.owner.id, issueId);
    expect(before.backgroundWork?.channelId).toBe(f.general.id);
    expect(before.conversation).toBeNull();
    const [listedBefore] = await listIssues(f.db, person(f.owner.id), f.org.id, { q: `#${before.number}` });
    expect(listedBefore?.conversation).toBeNull();

    // First comment (agent) creates the task's own channel (kind='task', root meta.taskConversation) and writes there.
    const first = await commentIssue(deps(), agent(), f.org.id, issueId, "Primeiro registro do agente.");
    expect(first.author).toEqual({ type: "agent", id: f.agent.id });
    const afterFirst = await seenBy(f.owner.id, issueId);
    expect(afterFirst.conversation).not.toBeNull();
    const own = afterFirst.conversation!;
    expect(own.channelId).not.toBe(f.general.id);
    expect(own.rootId).not.toBe(root);
    expect(own.count).toBe(1);

    const [taskChannel] = await f.db.select().from(schema.channels).where(eq(schema.channels.id, own.channelId));
    expect(taskChannel).toMatchObject({ kind: "task", visibility: "private" });
    const [taskRoot] = await f.db.select().from(schema.messages).where(eq(schema.messages.id, own.rootId));
    expect((taskRoot?.meta as Record<string, unknown>)?.taskConversation).toMatchObject({
      issueId,
      number: before.number,
    });

    // openTaskConversation and listIssues agree on the exact same task thread.
    expect(await openTaskConversation(f.db, person(f.owner.id), f.org.id, issueId)).toEqual({
      channelId: own.channelId,
      rootId: own.rootId,
    });
    const [listedAfterFirst] = await listIssues(f.db, person(f.owner.id), f.org.id, { q: `#${before.number}` });
    expect(listedAfterFirst?.conversation).toMatchObject({
      channelId: own.channelId,
      rootId: own.rootId,
      count: 1,
      working: true,
    });

    // Second comment (person) lands in the exact same task thread, keeping author and timestamp intact.
    const second = await commentIssue(deps(), person(f.owner.id), f.org.id, issueId, "Segundo registro da pessoa.");
    expect(second.author).toEqual({ type: "person", id: f.owner.id });
    const afterSecond = await seenBy(f.owner.id, issueId);
    expect(afterSecond.conversation).toMatchObject({
      channelId: own.channelId,
      rootId: own.rootId,
      count: 2,
    });

    // Nothing was posted to the work thread in #general; both comments live in the task's own thread.
    const workReplies = (await messages()).filter((m) => m.channelId === f.general.id && m.threadId === root);
    expect(workReplies.map((m) => m.body)).not.toContain("Primeiro registro do agente.");
    expect(workReplies.map((m) => m.body)).not.toContain("Segundo registro da pessoa.");

    const ownReplies = (await messages())
      .filter((m) => m.channelId === own.channelId && m.threadId === own.rootId)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    expect(ownReplies.map((m) => [m.authorType, m.body])).toEqual([
      ["agent", "Primeiro registro do agente."],
      ["person", "Segundo registro da pessoa."],
    ]);
    expect(ownReplies[0]?.authorAgentId).toBe(f.agent.id);
    expect(ownReplies[0]?.createdAt.toISOString()).toBe(first.createdAt);
    expect(ownReplies[1]?.authorUserId).toBe(f.owner.id);
    expect(ownReplies[1]?.createdAt.toISOString()).toBe(second.createdAt);
  });

  test("an already-opened empty own conversation stays coherent before and after comments even when a work thread exists", async () => {
    const { root, issueId } = await workInThread();
    const own = await ensureTaskConversation(f.db, issueId);

    const before = await seenBy(f.owner.id, issueId);
    expect(before.conversation).toMatchObject({
      channelId: own.channelId,
      rootId: own.rootId,
      count: 0,
      working: true,
    });
    expect(await openTaskConversation(f.db, person(f.owner.id), f.org.id, issueId)).toEqual(own);

    await commentIssue(deps(), agent(), f.org.id, issueId, "Atualização no fio próprio.");
    const after = await seenBy(f.owner.id, issueId);
    expect(after.conversation).toMatchObject({
      channelId: own.channelId,
      rootId: own.rootId,
      count: 1,
    });
    expect(
      (await messages()).filter((m) => m.channelId === f.general.id && m.threadId === root).map((m) => m.body),
    ).not.toContain("Atualização no fio próprio.");
  });

  test("old activity comments are moved with their author and timestamp when commentIssue creates the task conversation", async () => {
    const { issueId } = await workInThread();
    const oldAt = new Date("2026-01-10T12:34:56.000Z");
    const [legacy] = await f.db
      .insert(schema.issueActivity)
      .values({
        orgId: f.org.id,
        issueId,
        kind: "comment",
        authorType: "person",
        authorId: f.owner.id,
        text: "Comentário histórico anterior.",
        data: {},
        createdAt: oldAt,
      })
      .returning();

    await commentIssue(deps(), agent(), f.org.id, issueId, "Comentário novo após migração.");
    const seen = await seenBy(f.owner.id, issueId);
    const own = seen.conversation!;
    expect(own.count).toBe(2);

    const ownReplies = (await messages())
      .filter((m) => m.channelId === own.channelId && m.threadId === own.rootId)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    expect(ownReplies.map((m) => m.body)).toEqual(["Comentário histórico anterior.", "Comentário novo após migração."]);
    expect(ownReplies[0]?.id).toBe(legacy?.id);
    expect(ownReplies[0]?.authorUserId).toBe(f.owner.id);
    expect(ownReplies[0]?.createdAt.toISOString()).toBe(oldAt.toISOString());
    expect((ownReplies[0]?.meta as Record<string, unknown>)?.movedFromIssue).toBe(true);
  });

  test("the work thread's first message deleted does not break the task's own conversation", async () => {
    const { root, issueId } = await workInThread();
    const own = await openTaskConversation(f.db, person(f.owner.id), f.org.id, issueId);
    await deleteMessage(deps(), f.owner.id, f.org.id, root);
    const { conversation } = await seenBy(f.owner.id, issueId);
    expect(conversation).toMatchObject({ channelId: own.channelId, rootId: own.rootId, working: true });
  });

  test("a work in the main timeline keeps its own task conversation separate from the channel timeline", async () => {
    const { work } = await moved(await working(`@${f.agent.handle} migra a cobrança`), { card: true });
    const issueId = work.issueId as string;
    const before = await seenBy(f.owner.id, issueId);
    expect(before.backgroundWork?.channelId).toBe(f.general.id);
    expect(before.conversation).toBeNull();
    const own = await openTaskConversation(f.db, person(f.owner.id), f.org.id, issueId);
    expect(own.channelId).not.toBe(f.general.id);
    expect(own.rootId).not.toBe(work.anchorMessageId);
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

  test("authorized readers can still read history already recorded in the work thread without exposing private conversations", async () => {
    // 1. Private channel work thread: member reads both the prior work-thread history and the task's own thread;
    // an outside member seeing the shared task reads the task's own thread but is blocked from the private channel.
    const secret = await createChannel(f.db, f.owner.id, f.org.id, {
      name: "operacao-interna",
      visibility: "private",
      members: [{ agentId: f.agent.id }],
    });
    const { root: secretRoot, issueId: secretIssueId } = await workInThread(secret.id);
    await postPersonMessage(deps(), f.owner.id, f.org.id, secret.id, {
      body: "Histórico anterior gravado no fio de trabalho privado.",
      threadId: secretRoot,
    });
    await commentIssue(
      deps(),
      { type: "agent", agentId: f.agent.id, channelId: secret.id },
      f.org.id,
      secretIssueId,
      "Novo comentário no fio próprio da tarefa.",
    );

    const outsider = await addMember(f.db, f.org.id, "member", "Bia");
    await setIssueAudience(deps(), person(f.owner.id), f.org.id, secretIssueId, { mode: "everyone" });

    // Authorized member (f.owner) reads prior work-thread history via backgroundWork and new comments via conversation.
    const ownerView = await seenBy(f.owner.id, secretIssueId);
    const workChannelId = ownerView.backgroundWork?.channelId ?? "";
    const workThreadId = ownerView.backgroundWork?.threadId ?? ownerView.backgroundWork?.anchorMessageId ?? "";
    expect(workChannelId).toBe(secret.id);
    const workHistory = await listMessages(f.db, f.owner.id, f.org.id, workChannelId, { threadId: workThreadId });
    expect(workHistory.map((m) => m.body)).toContain("Histórico anterior gravado no fio de trabalho privado.");
    const workThreadInfo = await getThread(f.db, f.owner.id, f.org.id, workThreadId);
    expect(workThreadInfo.channelId).toBe(secret.id);

    const ownTaskId = ownerView.conversation?.channelId ?? "";
    const ownTaskRoot = ownerView.conversation?.rootId ?? "";
    const ownHistory = await listMessages(f.db, f.owner.id, f.org.id, ownTaskId, { threadId: ownTaskRoot });
    expect(ownHistory.map((m) => m.body)).toContain("Novo comentário no fio próprio da tarefa.");

    // Outsider can see the shared task's own conversation, but CANNOT access the private work channel or its history.
    const outsiderView = await seenBy(outsider.id, secretIssueId);
    expect(outsiderView.conversation?.channelId).toBe(ownTaskId);
    expect(outsiderView.backgroundWork?.question).toBeNull();
    expect(outsiderView.backgroundWork?.approval).toBeNull();
    const outsiderOwnHistory = await listMessages(f.db, outsider.id, f.org.id, ownTaskId, { threadId: ownTaskRoot });
    expect(outsiderOwnHistory.map((m) => m.body)).toContain("Novo comentário no fio próprio da tarefa.");
    await expect(
      listMessages(f.db, outsider.id, f.org.id, workChannelId, { threadId: workThreadId }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(requireChannelAccess(f.db, outsider.id, f.org.id, secret.id)).rejects.toBeInstanceOf(ForbiddenError);

    // 2. Private DM work thread: even an admin outside the DM sees the task's own thread without accessing the DM.
    const [dm] = await f.db
      .insert(schema.channels)
      .values({
        orgId: f.org.id,
        name: "dm-owner-agent",
        kind: "dm",
        dmKey: `dm:${f.owner.id}:${f.agent.id}`,
      })
      .returning();
    await f.db.insert(schema.channelMembers).values([
      { orgId: f.org.id, channelId: dm!.id, userId: f.owner.id },
      { orgId: f.org.id, channelId: dm!.id, agentId: f.agent.id },
    ]);
    const dmRun = await working("Sobre a cobrança na DM", undefined, dm!.id);
    const { work: dmWork } = await moved(dmRun, { card: true });
    const dmIssueId = dmWork.issueId as string;
    const dmRoot = dmWork.anchorMessageId;
    await postPersonMessage(deps(), f.owner.id, f.org.id, dm!.id, {
      body: "Detalhe sensível da DM no fio de trabalho.",
      threadId: dmRoot,
    });
    await commentIssue(
      deps(),
      { type: "agent", agentId: f.agent.id, channelId: dm!.id },
      f.org.id,
      dmIssueId,
      "Registro público do cartão no fio próprio.",
    );

    const admin = await addMember(f.db, f.org.id, "admin", "Carlos");
    const ownerDmHistory = await listMessages(f.db, f.owner.id, f.org.id, dm!.id, { threadId: dmRoot });
    expect(ownerDmHistory.map((m) => m.body)).toContain("Detalhe sensível da DM no fio de trabalho.");

    const adminView = await seenBy(admin.id, dmIssueId);
    expect(adminView.conversation?.channelId).not.toBe(dm!.id);
    expect(adminView.backgroundWork?.question).toBeNull();
    expect(adminView.backgroundWork?.approval).toBeNull();
    await expect(listMessages(f.db, admin.id, f.org.id, dm!.id, { threadId: dmRoot })).rejects.toBeInstanceOf(
      ForbiddenError,
    );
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

  test("a code session's task opens its own task conversation for both member and admin, never leaking the session thread", async () => {
    const { issueId } = await workInThread();
    const session = await codeSession(f, { machineId: null });
    await f.db.update(schema.issues).set({ channelId: session.channelId }).where(eq(schema.issues.id, issueId));
    await f.db.update(schema.agentWorks).set({ channelId: session.channelId, homeThreadId: session.rootMessageId });
    const ana = await addMember(f.db, f.org.id, "admin", "Ana");
    const ownerConv = await openTaskConversation(f.db, person(f.owner.id), f.org.id, issueId);
    const adminConv = await openTaskConversation(f.db, person(ana.id), f.org.id, issueId);
    expect(ownerConv.channelId).not.toBe(session.channelId);
    expect(adminConv).toEqual(ownerConv);
    expect((await seenBy(ana.id, issueId)).conversation?.channelId).toBe(ownerConv.channelId);
  });

  test("mirrorReplyToIssue mirrors an outside run reply into the task's own conversation and skips replies already inside it", async () => {
    const { run, issueId } = await workInThread();
    await mirrorReplyToIssue(deps(), run, issueId, "Migração pronta.");
    const seen = await seenBy(f.owner.id, issueId);
    const own = seen.conversation!;
    expect(own.channelId).not.toBe(f.general.id);
    expect(
      (await messages()).filter((m) => m.channelId === own.channelId && m.body === "Migração pronta."),
    ).toHaveLength(1);
    // Already in the task's own conversation: never mirrored twice.
    await mirrorReplyToIssue(deps(), { ...run, channelId: own.channelId }, issueId, "Migração pronta.");
    expect(
      (await messages()).filter((m) => m.channelId === own.channelId && m.body === "Migração pronta."),
    ).toHaveLength(1);
  });

  test("a task still talked about in its work's thread isn't idle, and an idle one counts from its last change", async () => {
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
    expect(await idleSince()).toBe(daysAgo(47).toISOString().slice(0, 10));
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
