import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import {
  addChannelMember,
  commentIssue,
  createAgent,
  createChannel,
  createIssue,
  drainOutbox,
  ForbiddenError,
  getIssue,
  insertMessageWithRuns,
  issueFromMessage,
  listApprovals,
  listIssueActivity,
  listIssues,
  listMembers,
  markAllTasksRead,
  markAllThreadsRead,
  markThreadRead,
  moveIssueComments,
  NEW_AGENT_DEFAULTS,
  NotFoundError,
  openTaskConversation,
  postPersonMessage,
  replyPolicyFor,
  requireChannelAccess,
  unreadTaskConversations,
  updateIssue,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  await f?.close();
});

const person = (userId: string) => ({ type: "person" as const, userId });
/** How the unread list names a task. */
const named = (i: { id: string; number: number; title: string }) => ({
  issueId: i.id,
  number: i.number,
  title: i.title,
});
const repliesIn = async (channelId: string) =>
  (await f.db.select().from(schema.messages).where(eq(schema.messages.channelId, channelId)))
    .filter((m) => m.threadId)
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());

describe("a task's conversation is a DM with the task's agent", () => {
  const runsOf = (messageId: string) =>
    f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, messageId));

  test("the agent that created a person's task answers a short status line there without a mention", async () => {
    f = await setup({ reply: () => ({ chunks: ["Anotado: marquei o critério como feito."] }) });
    const deps = { db: f.db, pubsub: f.pubsub };
    const byDev = { type: "agent" as const, agentId: f.agent.id, channelId: f.general.id };
    const issue = await createIssue(deps, byDev, f.org.id, {
      title: "Estorno do pedido",
      assignees: [{ type: "person", id: f.owner.id }],
    });
    const at = await openTaskConversation(f.db, person(f.owner.id), f.org.id, issue.id);
    const m = await postPersonMessage(deps, f.owner.id, f.org.id, at.channelId, {
      body: "reembolsado",
      threadId: at.rootId,
    });
    expect(m.meta.forTask).toBe(true);
    const [run] = await runsOf(m.id);
    expect(run).toMatchObject({ agentId: f.agent.id, trigger: "dm", channelId: at.channelId });
    // Like a DM: it owes an answer (a reaction counts).
    expect(replyPolicyFor(run as NonNullable<typeof run>, { authorType: "person", meta: m.meta }).mayPass).toBe(false);
    await drainOutbox(f.db, f.handlers);
    expect(await f.db.select().from(schema.routingDecisions)).toEqual([]);
    const replies = await repliesIn(at.channelId);
    expect(replies.map((m) => m.body)).toEqual(["reembolsado", "Anotado: marquei o critério como feito."]);
    // A quote of the task's agent's own reply is for it too.
    const quoting = await postPersonMessage(deps, f.owner.id, f.org.id, at.channelId, {
      body: "isso",
      threadId: at.rootId,
      replyTo: replies[1]?.id,
    });
    expect(quoting.meta.forTask).toBe(true);
    expect((await runsOf(quoting.id)).map((r) => [r.agentId, r.trigger])).toEqual([[f.agent.id, "dm"]]);
  });

  test("the assignee agent wins over the creator; one that never joined is let in at the next message", async () => {
    f = await setup({ reply: () => ({ chunks: ["ok"] }) });
    const deps = { db: f.db, pubsub: f.pubsub };
    const qa = await createAgent(f.db, f.owner.id, f.org.id, { name: "QA", handle: "qa" }, NEW_AGENT_DEFAULTS);
    const byDev = { type: "agent" as const, agentId: f.agent.id, channelId: f.general.id };
    const issue = await createIssue(deps, byDev, f.org.id, {
      title: "Revisar",
      assignees: [{ type: "agent", id: qa.id }],
    });
    const at = await openTaskConversation(f.db, person(f.owner.id), f.org.id, issue.id);
    // A conversation made before the task's agent was let in.
    await f.db.delete(schema.channelMembers).where(eq(schema.channelMembers.channelId, at.channelId));
    // Written where nobody lets the agent in: no run for it, so the router still gets the message.
    const { message: unadmitted, runs } = await insertMessageWithRuns(
      f.db,
      {
        orgId: f.org.id,
        channelId: at.channelId,
        threadId: at.rootId,
        author: { type: "person", userId: f.owner.id },
        body: "alguém?",
      },
      { startRuns: true },
    );
    expect(runs).toEqual([]);
    expect(unadmitted.meta.forTask).toBeUndefined();
    const m = await postPersonMessage(deps, f.owner.id, f.org.id, at.channelId, { body: "feito", threadId: at.rootId });
    expect((await runsOf(m.id)).map((r) => [r.agentId, r.trigger])).toEqual([[qa.id, "dm"]]);
    const members = await f.db
      .select({ agentId: schema.channelMembers.agentId })
      .from(schema.channelMembers)
      .where(eq(schema.channelMembers.channelId, at.channelId));
    expect(members.map((r) => r.agentId)).toEqual([qa.id]);
  });

  test("without any agent on the task, the agent that last wrote there answers; naming a person goes to them", async () => {
    f = await setup({ reply: () => ({ chunks: ["ok"] }) });
    const deps = { db: f.db, pubsub: f.pubsub };
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    await listMembers(f.db, f.org.id);
    const issue = await createIssue(deps, person(f.owner.id), f.org.id, { title: "Planilha de custos" });
    const at = await openTaskConversation(f.db, person(f.owner.id), f.org.id, issue.id);
    const first = await postPersonMessage(deps, f.owner.id, f.org.id, at.channelId, {
      body: "sem ninguém ainda",
      threadId: at.rootId,
    });
    expect(await runsOf(first.id)).toEqual([]);
    await postPersonMessage(deps, f.owner.id, f.org.id, at.channelId, { body: "@dev olha", threadId: at.rootId });
    await drainOutbox(f.db, f.handlers);
    const next = await postPersonMessage(deps, f.owner.id, f.org.id, at.channelId, {
      body: "valeu",
      threadId: at.rootId,
    });
    expect((await runsOf(next.id)).map((r) => [r.agentId, r.trigger])).toEqual([[f.agent.id, "dm"]]);
    await drainOutbox(f.db, f.handlers);
    const toBia = await postPersonMessage(deps, f.owner.id, f.org.id, at.channelId, {
      body: "@bia pode conferir?",
      threadId: at.rootId,
    });
    expect(toBia.mentionedUserIds).toEqual([bia.id]);
    expect(toBia.meta.forTask).toBeUndefined();
    expect(await runsOf(toBia.id)).toEqual([]);
  });
});

describe("a task's conversation (ADR 0145)", () => {
  test("made once on first use; a mention there wakes the agent, which answers in the same thread", async () => {
    f = await setup({ reply: () => ({ chunks: ["Olhei: 18 das 31 usam WhatsApp."] }) });
    const deps = { db: f.db, pubsub: f.pubsub };
    const issue = await createIssue(deps, person(f.owner.id), f.org.id, { title: "Confirmação por WhatsApp" });
    expect(issue.conversation).toBeNull();
    const at = await openTaskConversation(f.db, person(f.owner.id), f.org.id, issue.id);
    expect(await openTaskConversation(f.db, person(f.owner.id), f.org.id, issue.id)).toEqual(at);
    const [channel] = await f.db.select().from(schema.channels).where(eq(schema.channels.id, at.channelId));
    expect(channel).toMatchObject({ kind: "task", visibility: "private" });

    // The chat's own send, in the thread: the mention admits the agent (it sees the task) and starts its run.
    const asked = await postPersonMessage(deps, f.owner.id, f.org.id, at.channelId, {
      body: "@dev quantas clínicas já usam WhatsApp?",
      threadId: at.rootId,
    });
    expect(asked.mentionedAgentIds).toEqual([f.agent.id]);
    const [run] = await f.db.select().from(schema.agentRuns);
    expect(run).toMatchObject({ agentId: f.agent.id, channelId: at.channelId, threadRootId: at.rootId });
    await drainOutbox(f.db, f.handlers);
    const replies = await repliesIn(at.channelId);
    expect(replies.map((m) => [m.authorType, m.body])).toEqual([
      ["person", "@dev quantas clínicas já usam WhatsApp?"],
      ["agent", "Olhei: 18 das 31 usam WhatsApp."],
    ]);
    // The run knew it was in the task's conversation.
    expect(JSON.stringify(f.provider.calls.at(-1)?.request.system)).toContain("This conversation: task #1");

    // The card reads it in the board's one query: count, who, nobody at work now.
    const [card] = await listIssues(f.db, person(f.owner.id), f.org.id);
    expect(card?.conversation).toMatchObject({ channelId: at.channelId, rootId: at.rootId, count: 2, working: false });
    expect(card?.conversation?.participants).toEqual([
      { type: "person", id: f.owner.id },
      { type: "agent", id: f.agent.id },
    ]);
  });

  test("an agent's mention there brings in the agent it names, as a person's does, at the next hop", async () => {
    f = await setup({
      // The judge reads the handover as one that needs QA.
      judge: (kind) => (kind === "mention_needs_nothing" ? 0 : undefined),
      reply: (_request, call) => ({ chunks: [call === 1 ? "@qa pode revisar o texto?" : "Revisei: tudo certo."] }),
    });
    const deps = { db: f.db, pubsub: f.pubsub };
    const qa = await createAgent(f.db, f.owner.id, f.org.id, { name: "QA", handle: "qa" }, NEW_AGENT_DEFAULTS);
    const issue = await createIssue(deps, person(f.owner.id), f.org.id, { title: "Texto do convite" });
    const at = await openTaskConversation(f.db, person(f.owner.id), f.org.id, issue.id);
    await postPersonMessage(deps, f.owner.id, f.org.id, at.channelId, { body: "@dev escreve", threadId: at.rootId });
    await drainOutbox(f.db, f.handlers);

    const runs = await f.db.select().from(schema.agentRuns);
    expect(runs.map((r) => [r.agentId, r.channelId, r.hop]).sort()).toEqual(
      [
        [f.agent.id, at.channelId, 1],
        [qa.id, at.channelId, 2],
      ].sort(),
    );
    expect((await repliesIn(at.channelId)).map((m) => [m.authorType, m.body])).toEqual([
      ["person", "@dev escreve"],
      ["agent", "@qa pode revisar o texto?"],
      ["agent", "Revisei: tudo certo."],
    ]);
    const members = await f.db
      .select()
      .from(schema.channelMembers)
      .where(eq(schema.channelMembers.channelId, at.channelId));
    expect(members.map((m) => m.agentId)).toContain(qa.id);
  });

  test("a comment (the old box, the agent's tool) is a reply in it; never an activity row", async () => {
    f = await setup();
    const deps = { db: f.db, pubsub: f.pubsub };
    const issue = await createIssue(deps, person(f.owner.id), f.org.id, { title: "Frete lento" });
    await commentIssue(deps, person(f.owner.id), f.org.id, issue.id, "Começo amanhã.");
    const agent = { type: "agent" as const, agentId: f.agent.id, channelId: f.general.id };
    await commentIssue(deps, agent, f.org.id, issue.id, "Reproduzi.");
    const at = (await getIssue(f.db, person(f.owner.id), f.org.id, { id: issue.id })).conversation;
    if (!at) throw new Error("no conversation");
    expect((await repliesIn(at.channelId)).map((m) => [m.authorType, m.body])).toEqual([
      ["person", "Começo amanhã."],
      ["agent", "Reproduzi."],
    ]);
    expect(at.count).toBe(2);
    const activity = await listIssueActivity(f.db, person(f.owner.id), f.org.id, issue.id);
    expect(activity.map((a) => a.kind)).toEqual(["event"]);
  });

  test("read by whoever sees the task: a private channel's task stays its members'; agents join only seeing it", async () => {
    f = await setup();
    const deps = { db: f.db, pubsub: f.pubsub };
    const bia = await addMember(f.db, f.org.id, "member", "Bia");
    const secret = await createChannel(f.db, f.owner.id, f.org.id, { name: "secreto", visibility: "private" });
    const said = await postPersonMessage(deps, f.owner.id, f.org.id, secret.id, { body: "Checkout quebra" });
    const issue = await issueFromMessage(deps, f.owner.id, f.org.id, said.id);
    const at = await openTaskConversation(f.db, person(f.owner.id), f.org.id, issue.id);

    // An approval card the agent asked for there (a merge): read like the conversation.
    await f.db.insert(schema.approvals).values({
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: at.channelId,
      threadRootId: at.rootId,
      toolUseId: "toolu_1",
      tool: "github.merge_pull_request",
      scope: "github:merge",
      params: { pr: 42 },
      actionHash: "hash",
      title: "Merge PR #42",
      expiresAt: new Date(Date.now() + 3_600_000),
    });

    // Bia isn't in #secreto: no task, no conversation, by any way in.
    expect(await listApprovals(f.db, bia.id, f.org.id)).toEqual([]);
    await expect(openTaskConversation(f.db, person(bia.id), f.org.id, issue.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(requireChannelAccess(f.db, bia.id, f.org.id, at.channelId)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      postPersonMessage(deps, bia.id, f.org.id, at.channelId, { body: "oi", threadId: at.rootId }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    // In #secreto now: she reads it, without being a member of the conversation itself.
    await addChannelMember(f.db, f.owner.id, f.org.id, secret.id, { userId: bia.id });
    expect((await requireChannelAccess(f.db, bia.id, f.org.id, at.channelId)).channel.id).toBe(at.channelId);
    expect((await listApprovals(f.db, bia.id, f.org.id)).map((a) => a.title)).toEqual(["Merge PR #42"]);
    const members = await f.db
      .select()
      .from(schema.channelMembers)
      .where(eq(schema.channelMembers.channelId, at.channelId));
    expect(members.filter((m) => m.userId)).toEqual([]);

    // An agent outside #secreto mentioned there doesn't join (and starts nothing); one inside does.
    const qa = await createAgent(f.db, f.owner.id, f.org.id, { name: "QA", handle: "qa" }, NEW_AGENT_DEFAULTS);
    await postPersonMessage(deps, f.owner.id, f.org.id, at.channelId, { body: "@qa olha", threadId: at.rootId });
    expect(await f.db.select().from(schema.agentRuns)).toEqual([]);
    await addChannelMember(f.db, f.owner.id, f.org.id, secret.id, { agentId: qa.id });
    await postPersonMessage(deps, f.owner.id, f.org.id, at.channelId, { body: "@qa e agora?", threadId: at.rootId });
    expect((await f.db.select().from(schema.agentRuns)).map((r) => [r.agentId, r.channelId])).toEqual([
      [qa.id, at.channelId],
    ]);
  });

  test("old comments move in once: their ids, times, authors and files; the events stay as the history", async () => {
    f = await setup();
    const deps = { db: f.db, pubsub: f.pubsub };
    const issue = await createIssue(deps, person(f.owner.id), f.org.id, { title: "Exportar CSV" });
    const [file] = await f.db
      .insert(schema.artifacts)
      .values({
        orgId: f.org.id,
        kind: "file",
        title: "print.png",
        // A Drive file is made shared with everyone (ADR 0157, amendment 2026-11-17).
        share: "everyone",
        createdByType: "person",
        createdById: f.owner.id,
        updatedByType: "person",
        updatedById: f.owner.id,
      })
      .returning();
    const old = (minutes: number) => new Date(Date.now() - minutes * 60_000);
    const comments = [
      { authorType: "person", authorId: f.owner.id, text: "Vejam o print", at: old(30), files: [file?.id ?? ""] },
      { authorType: "agent", authorId: f.agent.id, text: "Vou olhar.", at: old(20), files: [] },
      // Someone who left: the text and the time stay, with no author.
      { authorType: "person", authorId: "gone-user", text: "Urgente", at: old(10), files: [] },
    ];
    const rows = await f.db
      .insert(schema.issueActivity)
      .values(
        comments.map((c) => ({
          orgId: f.org.id,
          issueId: issue.id,
          kind: "comment",
          authorType: c.authorType,
          authorId: c.authorId,
          text: c.text,
          createdAt: c.at,
          data: c.files.length ? { attachments: c.files.map((id) => ({ id, title: "print.png" })) } : {},
        })),
      )
      .returning();

    expect(await moveIssueComments(f.db)).toBe(1);
    expect(await moveIssueComments(f.db)).toBe(0);
    const at = (await getIssue(f.db, person(f.owner.id), f.org.id, { id: issue.id })).conversation;
    if (!at) throw new Error("no conversation");
    const moved = await repliesIn(at.channelId);
    const same = (i: number) => [rows[i]?.id ?? "", comments[i]?.at.getTime() ?? 0];
    expect(moved.map((m) => [m.id, m.createdAt.getTime(), m.authorUserId, m.authorAgentId, m.body])).toEqual([
      [...same(0), f.owner.id, null, "Vejam o print"],
      [...same(1), null, f.agent.id, "Vou olhar."],
      [...same(2), null, null, "Urgente"],
    ]);
    expect(moved[0]?.meta).toMatchObject({ movedFromIssue: true, artifacts: [{ id: file?.id, title: "print.png" }] });
    expect(moved.every((m) => m.threadId === at.rootId)).toBe(true);
    expect(at.count).toBe(3);
    // The old comments left the activity; "created" is still there.
    expect((await listIssueActivity(f.db, person(f.owner.id), f.org.id, issue.id)).map((a) => a.event)).toEqual([
      "created",
    ]);
    // Moved quietly: nobody hears about old comments again.
    await drainOutbox(f.db, f.handlers);
    expect(await f.db.select().from(schema.notifications)).toEqual([]);
  });

  test("a reply there reaches the task's followers like a comment did, opening the task at that message", async () => {
    f = await setup();
    const deps = { db: f.db, pubsub: f.pubsub };
    const bia = await addMember(f.db, f.org.id, "member", "Bia");
    const issue = await createIssue(deps, person(bia.id), f.org.id, { title: "Exportar CSV" });
    const at = await openTaskConversation(f.db, person(f.owner.id), f.org.id, issue.id);
    const reply = await postPersonMessage(deps, f.owner.id, f.org.id, at.channelId, {
      body: "Feito o rascunho",
      threadId: at.rootId,
    });
    await drainOutbox(f.db, f.handlers);
    const [n] = await f.db.select().from(schema.notifications).where(eq(schema.notifications.userId, bia.id));
    expect(n).toMatchObject({ kind: "issue_comment" });
    expect(n?.source).toMatchObject({ issueId: issue.id, issueNumber: issue.number, messageId: reply.id });

    // Who wrote there follows the task, as a commenter did: Bia hears its status change.
    const caio = await addMember(f.db, f.org.id, "member", "Caio");
    await postPersonMessage(deps, caio.id, f.org.id, at.channelId, { body: "Testei aqui", threadId: at.rootId });
    await drainOutbox(f.db, f.handlers);
    await updateIssue(deps, person(bia.id), f.org.id, issue.id, { status: "done" });
    const told = await f.db.select().from(schema.notifications).where(eq(schema.notifications.kind, "issue_status"));
    expect(told.map((x) => x.userId).sort()).toEqual([caio.id, f.owner.id].sort());
  });

  test("a mention there is unread for whoever sees the task until they read it; one who can't see it gets none", async () => {
    f = await setup();
    const deps = { db: f.db, pubsub: f.pubsub };
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    const caio = await addMember(f.db, f.org.id, "member", "caio");
    await listMembers(f.db, f.org.id); // assigns their handles
    const secret = await createChannel(f.db, f.owner.id, f.org.id, { name: "secreto", visibility: "private" });
    await addChannelMember(f.db, f.owner.id, f.org.id, secret.id, { userId: bia.id });
    const said = await postPersonMessage(deps, f.owner.id, f.org.id, secret.id, { body: "Checkout quebra" });
    const issue = await issueFromMessage(deps, f.owner.id, f.org.id, said.id);
    const at = await openTaskConversation(f.db, person(f.owner.id), f.org.id, issue.id);

    // Nobody in a task's channel is a member: who sees the task and is named is mentioned all the same.
    const asked = await postPersonMessage(deps, f.owner.id, f.org.id, at.channelId, {
      body: "@bia e @caio, conferem?",
      threadId: at.rootId,
    });
    expect(asked.mentionedUserIds).toEqual([bia.id]); // caio isn't in #secreto
    expect(await unreadTaskConversations(f.db, bia.id, f.org.id)).toEqual([
      { ...named(issue), unread: 1, mentions: 1 },
    ]);
    expect(await unreadTaskConversations(f.db, caio.id, f.org.id)).toEqual([]);
    // My own message is never unread for me; the task's creator follows its conversation (its root is theirs).
    expect(await unreadTaskConversations(f.db, f.owner.id, f.org.id)).toEqual([]);

    // A plain reply after: Bia doesn't follow the conversation, so only the mention counts; the creator sees it.
    await postPersonMessage(deps, bia.id, f.org.id, at.channelId, { body: "Confiro hoje", threadId: at.rootId });
    expect(await unreadTaskConversations(f.db, f.owner.id, f.org.id)).toEqual([
      { ...named(issue), unread: 1, mentions: 0 },
    ]);

    // Read there, it's gone.
    await markThreadRead(deps, bia.id, f.org.id, at.rootId);
    expect(await unreadTaskConversations(f.db, bia.id, f.org.id)).toEqual([]);

    // Mentioned again, then out of #secreto: the task is out of her sight, so is the mention.
    await postPersonMessage(deps, f.owner.id, f.org.id, at.channelId, { body: "@bia mais uma", threadId: at.rootId });
    expect((await unreadTaskConversations(f.db, bia.id, f.org.id)).map((u) => u.mentions)).toEqual([1]);
    await f.db.delete(schema.channelMembers).where(eq(schema.channelMembers.userId, bia.id));
    expect(await unreadTaskConversations(f.db, bia.id, f.org.id)).toEqual([]);
  });

  test("comments from before the conversation existed are not unread; a reply after them is", async () => {
    f = await setup();
    const deps = { db: f.db, pubsub: f.pubsub };
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    const issue = await createIssue(deps, person(bia.id), f.org.id, { title: "Exportar CSV" });
    // As an older version kept them: in the task's activity, where Bia read them.
    await f.db.insert(schema.issueActivity).values({
      orgId: f.org.id,
      issueId: issue.id,
      authorType: "person",
      authorId: f.owner.id,
      kind: "comment",
      text: "Feito",
      createdAt: new Date("2026-10-01T10:00:00Z"),
    });
    expect(await moveIssueComments(f.db)).toBe(1);
    // Bia follows the conversation (the task is hers) and never opened it: nothing in it is new to her.
    expect(await unreadTaskConversations(f.db, bia.id, f.org.id)).toEqual([]);
    await commentIssue(deps, person(f.owner.id), f.org.id, issue.id, "Faltou o cabeçalho");
    expect(await unreadTaskConversations(f.db, bia.id, f.org.id)).toEqual([
      { ...named(issue), unread: 1, mentions: 0 },
    ]);
  });

  test("Marcar tudo como lido reads the tasks' conversations I see too; a new reply counts again", async () => {
    f = await setup();
    const deps = { db: f.db, pubsub: f.pubsub };
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    for (const title of ["Exportar CSV", "Trocar o logo"]) {
      const issue = await createIssue(deps, person(bia.id), f.org.id, { title });
      await commentIssue(deps, person(f.owner.id), f.org.id, issue.id, "Feito");
    }
    expect(await unreadTaskConversations(f.db, bia.id, f.org.id)).toHaveLength(2);
    await Bun.sleep(2);
    expect(await markAllThreadsRead(deps, bia.id, f.org.id)).toBe(2);
    expect(await unreadTaskConversations(f.db, bia.id, f.org.id)).toEqual([]);
    expect(await markAllThreadsRead(deps, bia.id, f.org.id)).toBe(0);
    await Bun.sleep(2);
    const [again] = await listIssues(f.db, person(bia.id), f.org.id);
    await commentIssue(deps, person(f.owner.id), f.org.id, again?.id ?? "", "Mais uma coisa");
    expect(await unreadTaskConversations(f.db, bia.id, f.org.id)).toHaveLength(1);
  });

  test("an agent's mention of a person there counts like a person's", async () => {
    f = await setup();
    const deps = { db: f.db, pubsub: f.pubsub };
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    await listMembers(f.db, f.org.id); // assigns their handles
    const issue = await createIssue(deps, person(f.owner.id), f.org.id, { title: "Texto da confirmação" });
    const agent = { type: "agent" as const, agentId: f.agent.id, channelId: f.general.id };
    await commentIssue(deps, agent, f.org.id, issue.id, "@bia pode revisar o texto?");
    expect(await unreadTaskConversations(f.db, bia.id, f.org.id)).toEqual([
      { ...named(issue), unread: 1, mentions: 1 },
    ]);
    // The task's creator follows its conversation: the agent's reply is unread for them, with no mention.
    expect(await unreadTaskConversations(f.db, f.owner.id, f.org.id)).toEqual([
      { ...named(issue), unread: 1, mentions: 0 },
    ]);
  });

  test("finished and canceled tasks leave unreadTaskConversations; markAllTasksRead clears every open unread task", async () => {
    f = await setup();
    const deps = { db: f.db, pubsub: f.pubsub };
    const agent = { type: "agent" as const, agentId: f.agent.id, channelId: f.general.id };
    const openA = await createIssue(deps, person(f.owner.id), f.org.id, { title: "Aberta A" });
    const openB = await createIssue(deps, person(f.owner.id), f.org.id, { title: "Aberta B" });
    const finished = await createIssue(deps, person(f.owner.id), f.org.id, { title: "Feita" });
    const canceled = await createIssue(deps, person(f.owner.id), f.org.id, { title: "Cancelada" });
    await commentIssue(deps, agent, f.org.id, openA.id, "Atualização A");
    await commentIssue(deps, agent, f.org.id, openB.id, "Atualização B");
    await commentIssue(deps, agent, f.org.id, finished.id, "Concluí");
    await commentIssue(deps, agent, f.org.id, canceled.id, "Cancelei");
    await updateIssue(deps, person(f.owner.id), f.org.id, finished.id, { status: "done" });
    await updateIssue(deps, person(f.owner.id), f.org.id, canceled.id, { status: "canceled" });

    // Only open tasks count: done and canceled stay out of the Tarefas unread list.
    const unread = await unreadTaskConversations(f.db, f.owner.id, f.org.id);
    expect(unread.map((u) => u.issueId).sort()).toEqual([openA.id, openB.id].sort());

    // Marcar tudo como lido clears every open unread task conversation and is idempotent.
    expect(await markAllTasksRead(deps, f.owner.id, f.org.id)).toBe(2);
    expect(await unreadTaskConversations(f.db, f.owner.id, f.org.id)).toEqual([]);
    expect(await markAllTasksRead(deps, f.owner.id, f.org.id)).toBe(0);
  });

  test("a task whose creator's account is gone still gets its conversation", async () => {
    f = await setup();
    const deps = { db: f.db, pubsub: f.pubsub };
    const issue = await createIssue(deps, person(f.owner.id), f.org.id, { title: "Sem dono" });
    await f.db.update(schema.issues).set({ createdById: "gone-account" }).where(eq(schema.issues.id, issue.id));
    const at = await openTaskConversation(f.db, person(f.owner.id), f.org.id, issue.id);
    const [root] = await f.db.select().from(schema.messages).where(eq(schema.messages.id, at.rootId));
    expect(root).toMatchObject({ authorType: "person", authorUserId: null });
    // The root routes to nobody and is never indexed.
    expect(
      (await f.db.select().from(schema.outbox)).filter((o) => JSON.stringify(o.payload).includes(at.rootId)),
    ).toEqual([]);
  });
});
