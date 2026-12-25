import { afterEach, describe, expect, test } from "bun:test";
import { chatActivityTopic, type RealtimeEvent, userTopic } from "@agenteschat/adapters";
import { eq, schema } from "@agenteschat/db";
import {
  activityAudience,
  addChannelMember,
  archiveThread,
  closeThread,
  countUnreadThreads,
  countWaitingThreads,
  createThreadFromRange,
  dmReads,
  getThread,
  insertMessage,
  listChannels,
  listDms,
  listMembers,
  markAllThreadsRead,
  markChannelRead,
  markChannelUnread,
  markThreadRead,
  messageView,
  moveContextIntoThread,
  notify,
  notifyApproval,
  openDm,
  postPersonMessage,
  publishMessageCreated,
  setChannelMuted,
  setThreadFollow,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

/** Unread marks: mentions, muting, threads I follow, and every device hearing reads. */

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const deps = () => ({ db: f.db, pubsub: f.pubsub });
const post = (userId: string, channelId: string, body: string, threadId?: string) =>
  postPersonMessage(deps(), userId, f.org.id, channelId, { body, ...(threadId ? { threadId } : {}) });
const general = async (userId: string) => {
  const found = (await listChannels(f.db, userId, f.org.id)).find((c) => c.id === f.general.id);
  if (!found) throw new Error("general not listed");
  return found;
};
/** PGlite counts whole milliseconds: what comes next lands after a join or a read. */
const nextMillisecond = () => Bun.sleep(2);
const heard = (userId: string) => {
  const events: RealtimeEvent[] = [];
  f.pubsub.subscribe(userTopic(f.org.id, userId), (e) => events.push(e));
  return events;
};

const threadsRead = (events: RealtimeEvent[]) =>
  events.flatMap((e) => (e.type === "thread.read" ? [(e as unknown as { threadId: string }).threadId] : []));

async function withBia() {
  const bia = await addMember(f.db, f.org.id, "member", "bia");
  await listMembers(f.db, f.org.id); // assigns handles: "@bia" resolves
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: bia.id });
  await nextMillisecond();
  return bia;
}

describe("channels: mentions and muting", () => {
  test("mentions of me are counted apart; muting keeps them and says so", async () => {
    f = await setup();
    const bia = await withBia();
    await post(f.owner.id, f.general.id, "hello all");
    await post(f.owner.id, f.general.id, "@bia can you look?");
    expect(await general(bia.id)).toMatchObject({ unreadCount: 2, mentionCount: 1, muted: false });
    // Mine never count, mention or not.
    expect(await general(f.owner.id)).toMatchObject({ unreadCount: 0, mentionCount: 0 });

    const events = heard(bia.id);
    await setChannelMuted(f.db, bia.id, f.org.id, f.general.id, true, f.pubsub);
    expect(events).toContainEqual({ type: "channel.muted", channelId: f.general.id, muted: true });
    expect((await general(bia.id)).muted).toBe(true);
    await nextMillisecond();
    await post(f.owner.id, f.general.id, "@bia again");
    expect((await general(bia.id)).mentionCount).toBeGreaterThanOrEqual(1);
    // Reading keeps the choice.
    await markChannelRead(f.db, bia.id, f.org.id, f.general.id);
    expect(await general(bia.id)).toMatchObject({ unreadCount: 0, mentionCount: 0, muted: true });
    await setChannelMuted(f.db, bia.id, f.org.id, f.general.id, false, f.pubsub);
    expect((await general(bia.id)).muted).toBe(false);
  });

  test("muting a channel I never opened keeps what's unread there, mentions included", async () => {
    f = await setup();
    const bia = await withBia();
    await post(f.owner.id, f.general.id, "@bia welcome");
    await nextMillisecond();
    await setChannelMuted(f.db, bia.id, f.org.id, f.general.id, true, f.pubsub);
    expect(await general(bia.id)).toMatchObject({ unreadCount: 1, mentionCount: 1, muted: true });
    await setChannelMuted(f.db, bia.id, f.org.id, f.general.id, false, f.pubsub);
    expect(await general(bia.id)).toMatchObject({ unreadCount: 1, mentionCount: 1, muted: false });
  });

  test("a mention past the first 100 unread still counts", async () => {
    f = await setup();
    const bia = await withBia();
    for (let i = 0; i < 120; i++)
      await insertMessage(f.db, {
        orgId: f.org.id,
        channelId: f.general.id,
        author: { type: "agent", agentId: f.agent.id, runId: null, hop: 1, stretchId: null },
        body: `step ${i}`,
      });
    await post(f.owner.id, f.general.id, "@bia one for you");
    expect(await general(bia.id)).toMatchObject({ unreadCount: 100, mentionCount: 1 });
  });

  test("only members mute", async () => {
    f = await setup();
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    await expect(setChannelMuted(f.db, bia.id, f.org.id, f.general.id, true)).rejects.toThrow("Channel not found");
  });

  test("a DM can't be muted (its lists count every unread message)", async () => {
    f = await setup();
    const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
    await expect(setChannelMuted(f.db, f.owner.id, f.org.id, dm.id, true)).rejects.toMatchObject({
      code: "channel.mute_dm",
    });
  });
});

describe("mark as unread", () => {
  test("a read channel is unread again from its newest message by someone else, heard on my own topic", async () => {
    f = await setup();
    const bia = await withBia();
    await post(f.owner.id, f.general.id, "first");
    await post(f.owner.id, f.general.id, "second");
    await nextMillisecond();
    await post(bia.id, f.general.id, "mine, never unread for me");
    await markChannelRead(f.db, bia.id, f.org.id, f.general.id, new Date(), f.pubsub);
    expect(await general(bia.id)).toMatchObject({ unreadCount: 0 });
    const events = heard(bia.id);
    expect(await markChannelUnread(f.db, bia.id, f.org.id, f.general.id, f.pubsub)).toBe(true);
    expect(await general(bia.id)).toMatchObject({ unreadCount: 1, mentionCount: 0 });
    const read = events.find((e) => e.type === "channel.read") as { lastReadAt?: string } | undefined;
    expect(read?.lastReadAt).toBe((await general(bia.id)).lastReadAt?.toISOString());
    // Reading it again clears it.
    await markChannelRead(f.db, bia.id, f.org.id, f.general.id);
    expect(await general(bia.id)).toMatchObject({ unreadCount: 0 });
  });

  test("a DM with an agent: its last answer is unread again", async () => {
    f = await setup();
    const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
    await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: dm.id,
      author: { type: "agent", agentId: f.agent.id, runId: null, hop: 1, stretchId: null },
      body: "done",
    });
    await nextMillisecond();
    await markChannelRead(f.db, f.owner.id, f.org.id, dm.id);
    const unread = async () => (await listDms(f.db, f.owner.id, f.org.id)).find((d) => d.channelId === dm.id)?.unread;
    expect(await unread()).toBe(0);
    expect(await markChannelUnread(f.db, f.owner.id, f.org.id, dm.id)).toBe(true);
    expect(await unread()).toBe(1);
  });

  test("a DM between people: the other one's Visto stays where I had read, as a read receipt is never taken back", async () => {
    f = await setup();
    const bia = await withBia();
    const dm = await openDm(f.db, f.owner.id, f.org.id, { userId: bia.id });
    await post(bia.id, dm.id, "did you see the report?");
    await nextMillisecond();
    await markChannelRead(f.db, f.owner.id, f.org.id, dm.id);
    const seen = async () => (await dmReads(f.db, bia.id, f.org.id, dm.id))[0]?.lastReadAt;
    const before = await seen();
    expect(await markChannelUnread(f.db, f.owner.id, f.org.id, dm.id)).toBe(true);
    expect((await listDms(f.db, f.owner.id, f.org.id)).find((d) => d.channelId === dm.id)?.unread).toBe(1);
    expect(await seen()).toBe(before);
    // Read again later: it moves on from there.
    await nextMillisecond();
    await markChannelRead(f.db, f.owner.id, f.org.id, dm.id);
    expect(Date.parse((await seen()) ?? "")).toBeGreaterThan(Date.parse(before ?? ""));
  });

  test("nothing someone else wrote: nothing to mark; only members mark", async () => {
    f = await setup();
    const bia = await withBia();
    await post(bia.id, f.general.id, "only mine here");
    await markChannelRead(f.db, bia.id, f.org.id, f.general.id);
    expect(await markChannelUnread(f.db, bia.id, f.org.id, f.general.id)).toBe(false);
    expect(await general(bia.id)).toMatchObject({ unreadCount: 0 });
    const out = await addMember(f.db, f.org.id, "member", "caio");
    await expect(markChannelUnread(f.db, out.id, f.org.id, f.general.id)).rejects.toThrow("Channel not found");
  });
});

describe("reads reach my other devices", () => {
  test("reading a channel or a DM is heard on my own topic", async () => {
    f = await setup();
    const events = heard(f.owner.id);
    const at = new Date("2026-11-02T10:00:00.000Z");
    await markChannelRead(f.db, f.owner.id, f.org.id, f.general.id, at, f.pubsub);
    expect(events).toContainEqual({
      type: "channel.read",
      channelId: f.general.id,
      userId: f.owner.id,
      lastReadAt: at.toISOString(),
    });
  });
});

describe("DMs with agents", () => {
  test("the agent's messages are unread for me; mine never", async () => {
    f = await setup();
    const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
    await markChannelRead(f.db, f.owner.id, f.org.id, dm.id);
    await nextMillisecond();
    await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: dm.id,
      author: { type: "person", userId: f.owner.id },
      body: "status?",
    });
    for (const body of ["on it", "done"])
      await insertMessage(f.db, {
        orgId: f.org.id,
        channelId: dm.id,
        author: { type: "agent", agentId: f.agent.id, runId: null, hop: 1, stretchId: null },
        body,
      });
    const found = (await listDms(f.db, f.owner.id, f.org.id)).find((d) => d.channelId === dm.id);
    expect(found?.unread).toBe(2);
  });
});

describe("threads I follow", () => {
  test("a reply is unread in the thread until I read it there; the channel's count follows", async () => {
    f = await setup();
    const bia = await withBia();
    const root = await post(bia.id, f.general.id, "Release checklist");
    await markChannelRead(f.db, bia.id, f.org.id, f.general.id);
    await nextMillisecond();
    await post(f.owner.id, f.general.id, "first reply", root.id);
    await post(f.owner.id, f.general.id, "second reply", root.id);
    expect((await getThread(f.db, bia.id, f.org.id, root.id)).unread).toBe(2);
    expect(await countUnreadThreads(f.db, bia.id, f.org.id)).toBe(1);
    // Replies in a thread I follow are for me: the red count, as a mention is.
    expect(await general(bia.id)).toMatchObject({ unreadCount: 2, mentionCount: 2 });
    // Ana wrote the replies: nothing unread for her.
    expect((await getThread(f.db, f.owner.id, f.org.id, root.id)).unread).toBe(0);

    const events = heard(bia.id);
    await markThreadRead(deps(), bia.id, f.org.id, root.id);
    expect(events.map((e) => e.type)).toContain("thread.read");
    expect((await getThread(f.db, bia.id, f.org.id, root.id)).unread).toBe(0);
    expect(await countUnreadThreads(f.db, bia.id, f.org.id)).toBe(0);
    expect((await general(bia.id)).unreadCount).toBe(0);

    await nextMillisecond();
    await post(f.owner.id, f.general.id, "third reply", root.id);
    expect(await countUnreadThreads(f.db, bia.id, f.org.id)).toBe(1);
  });

  test("a thread I stopped following counts nothing; a reply that names me there still does", async () => {
    f = await setup();
    const bia = await withBia();
    const root = await post(bia.id, f.general.id, "Weekly report");
    await markChannelRead(f.db, bia.id, f.org.id, f.general.id);
    await setThreadFollow(deps(), bia.id, f.org.id, root.id, false);
    await nextMillisecond();
    await post(f.owner.id, f.general.id, "a reply", root.id);
    expect(await general(bia.id)).toMatchObject({ unreadCount: 0, mentionCount: 0 });
    await post(f.owner.id, f.general.id, "@bia one for you", root.id);
    expect(await general(bia.id)).toMatchObject({ unreadCount: 1, mentionCount: 1 });
  });

  test("only a reply that mentions me makes a thread wait on me; reading it there clears it", async () => {
    f = await setup();
    const bia = await withBia();
    const root = await post(bia.id, f.general.id, "Release checklist");
    await nextMillisecond();
    await post(f.owner.id, f.general.id, "a reply", root.id);
    // Unread, followed, and nothing for her: the red count stays empty.
    expect(await countUnreadThreads(f.db, bia.id, f.org.id)).toBe(1);
    expect(await countWaitingThreads(f.db, bia.id, f.org.id)).toBe(0);
    await post(f.owner.id, f.general.id, "@bia can you check?", root.id);
    expect(await countWaitingThreads(f.db, bia.id, f.org.id)).toBe(1);
    expect(await countWaitingThreads(f.db, f.owner.id, f.org.id)).toBe(0);
    await markThreadRead(deps(), bia.id, f.org.id, root.id);
    expect(await countWaitingThreads(f.db, bia.id, f.org.id)).toBe(0);
  });

  test("reading the channel leaves a followed thread's replies unread (they aren't shown there)", async () => {
    f = await setup();
    const bia = await withBia();
    const root = await post(bia.id, f.general.id, "Release checklist");
    await nextMillisecond();
    await post(f.owner.id, f.general.id, "a reply", root.id);
    await nextMillisecond();
    await markChannelRead(f.db, bia.id, f.org.id, f.general.id);
    expect((await getThread(f.db, bia.id, f.org.id, root.id)).unread).toBe(1);
    expect(await countUnreadThreads(f.db, bia.id, f.org.id)).toBe(1);
    expect((await general(bia.id)).unreadCount).toBe(0);
  });

  test("closing or archiving a thread myself reads it; a later reply counts again", async () => {
    f = await setup();
    const bia = await withBia();
    const closed = await post(bia.id, f.general.id, "Release checklist");
    const archived = await post(bia.id, f.general.id, "Old plan");
    await nextMillisecond();
    await post(f.owner.id, f.general.id, "a reply", closed.id);
    await post(f.owner.id, f.general.id, "a reply", archived.id);
    expect(await countUnreadThreads(f.db, bia.id, f.org.id)).toBe(2);
    const [reply] = await notify(deps(), {
      orgId: f.org.id,
      userIds: [bia.id],
      kind: "thread_reply",
      groupKey: `thread:${closed.id}`,
      actor: { type: "user", id: f.owner.id },
      source: { channelId: f.general.id, threadId: closed.id },
      latest: { quote: "a reply" },
    });
    await nextMillisecond();
    const events = heard(bia.id);
    await closeThread(deps(), bia.id, f.org.id, closed.id);
    await archiveThread(deps(), bia.id, f.org.id, archived.id);
    expect(await countUnreadThreads(f.db, bia.id, f.org.id)).toBe(0);
    // Her other devices clear it too.
    expect(threadsRead(events)).toEqual([closed.id, archived.id]);
    // Its inbox row too.
    const [inbox] = await f.db
      .select()
      .from(schema.notifications)
      .where(eq(schema.notifications.id, reply?.id ?? ""));
    expect(inbox?.readAt).not.toBeNull();
    expect((await getThread(f.db, bia.id, f.org.id, closed.id)).unread).toBe(0);
    expect((await general(bia.id)).unreadCount).toBe(0);

    await nextMillisecond();
    await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      threadId: closed.id,
      author: { type: "agent", agentId: f.agent.id, runId: null, hop: 1, stretchId: null },
      body: "done, here is the result",
    });
    expect(await countUnreadThreads(f.db, bia.id, f.org.id)).toBe(1);
  });

  test("Marcar tudo como lido reads every thread I follow, heard on my topic; nothing left reads nothing", async () => {
    f = await setup();
    const bia = await withBia();
    const one = await post(bia.id, f.general.id, "Release checklist");
    const two = await post(bia.id, f.general.id, "Old plan");
    await nextMillisecond();
    await post(f.owner.id, f.general.id, "a reply", one.id);
    await post(f.owner.id, f.general.id, "a reply", two.id);
    await post(f.owner.id, f.general.id, "another", two.id);
    expect(await countUnreadThreads(f.db, bia.id, f.org.id)).toBe(2);
    await nextMillisecond();
    const events = heard(bia.id);
    expect(await markAllThreadsRead(deps(), bia.id, f.org.id)).toBe(2);
    expect(await countUnreadThreads(f.db, bia.id, f.org.id)).toBe(0);
    expect((await getThread(f.db, bia.id, f.org.id, two.id)).unread).toBe(0);
    expect((await general(bia.id)).unreadCount).toBe(0);
    expect(new Set(threadsRead(events))).toEqual(new Set([one.id, two.id]));
    // A second time finds nothing; a new reply counts again.
    expect(await markAllThreadsRead(deps(), bia.id, f.org.id)).toBe(0);
    await nextMillisecond();
    await post(f.owner.id, f.general.id, "news", one.id);
    expect(await countUnreadThreads(f.db, bia.id, f.org.id)).toBe(1);
  });

  test("an approval in a thread follows the people it waits on: the thread's replies count for them", async () => {
    f = await setup();
    const bia = await withBia();
    const root = await post(f.owner.id, f.general.id, "Deploy the fix");
    const agentReply = (body: string) =>
      insertMessage(f.db, {
        orgId: f.org.id,
        channelId: f.general.id,
        threadId: root.id,
        author: { type: "agent", agentId: f.agent.id, runId: null, hop: 1, stretchId: null },
        body,
      });
    await agentReply("on it");
    expect(await countUnreadThreads(f.db, bia.id, f.org.id)).toBe(0);
    const [approval] = await f.db
      .insert(schema.approvals)
      .values({
        orgId: f.org.id,
        agentId: f.agent.id,
        channelId: f.general.id,
        threadRootId: root.id,
        toolUseId: "toolu_1",
        tool: "github.merge_pull_request",
        scope: "github:merge",
        params: { pr: 42 },
        actionHash: "hash",
        title: "Merge PR #42",
        expiresAt: new Date(Date.now() + 3600_000),
      })
      .returning();
    if (!approval) throw new Error("no approval");
    await notifyApproval(deps(), approval, [bia.id]);
    expect((await getThread(f.db, bia.id, f.org.id, root.id)).following).toBe(true);
    expect(await countUnreadThreads(f.db, bia.id, f.org.id)).toBe(1);
  });

  test("a thread I don't follow is never unread", async () => {
    f = await setup();
    const bia = await withBia();
    const root = await post(f.owner.id, f.general.id, "Ana's topic");
    await post(f.owner.id, f.general.id, "a reply", root.id);
    expect((await getThread(f.db, bia.id, f.org.id, root.id)).unread).toBe(0);
    expect(await countUnreadThreads(f.db, bia.id, f.org.id)).toBe(0);
  });
});

describe("threads I don't follow", () => {
  test("a mention of me in one still counts, red, and reaches my sockets", async () => {
    f = await setup();
    const bia = await withBia();
    const root = await post(f.owner.id, f.general.id, "Ana's topic");
    await markChannelRead(f.db, bia.id, f.org.id, f.general.id);
    await nextMillisecond();
    await post(f.owner.id, f.general.id, "just a reply", root.id);
    await post(f.owner.id, f.general.id, "@bia can you check?", root.id);
    expect(await general(bia.id)).toMatchObject({ unreadCount: 1, mentionCount: 1 });
    // The thread says which one it is: the mention alone, not the reply beside it, until it is read there.
    expect(await getThread(f.db, bia.id, f.org.id, root.id)).toMatchObject({ following: false, unread: 1 });
    expect((await activityAudience(f.db, f.general.id, root.id, [bia.id])).userIds.has(bia.id)).toBe(true);
    expect((await activityAudience(f.db, f.general.id, root.id)).userIds.has(bia.id)).toBe(false);
  });
});

describe("messages moved into a thread (Tirar do canal)", () => {
  test("aren't unread replies for the people who follow it", async () => {
    f = await setup();
    const bia = await withBia();
    const a = await post(f.owner.id, f.general.id, "Onboarding is too long");
    await post(bia.id, f.general.id, "Agree, step 3");
    const c = await post(f.owner.id, f.general.id, "Cut it to 2 steps");
    const thread = await createThreadFromRange(deps(), f.owner.id, {
      orgId: f.org.id,
      channelId: f.general.id,
      firstMessageId: a.id,
      lastMessageId: c.id,
    });
    await moveContextIntoThread(deps(), f.owner.id, f.org.id, thread.id);
    expect((await getThread(f.db, bia.id, f.org.id, thread.id)).unread).toBe(0);
    expect(await countUnreadThreads(f.db, bia.id, f.org.id)).toBe(0);
    await nextMillisecond();
    await post(f.owner.id, f.general.id, "a real reply", thread.id);
    expect((await getThread(f.db, bia.id, f.org.id, thread.id)).unread).toBe(1);
  });
});

describe("live", () => {
  test("a new message says which channel moved, with the line its members' lists show, for the sockets to relay", async () => {
    f = await setup();
    const events: RealtimeEvent[] = [];
    f.pubsub.subscribe(chatActivityTopic, (e) => events.push(e));
    const m = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "person", userId: f.owner.id },
      body: "plans for **Monday**",
    });
    const view = messageView(m);
    await publishMessageCreated(f.pubsub, view);
    expect(events).toEqual([
      {
        type: "channel.activity",
        channelId: f.general.id,
        threadId: null,
        authorUserId: f.owner.id,
        mentionedUserIds: [],
        line: {
          id: m.id,
          createdAt: view.createdAt,
          counts: true,
          last: {
            authorType: "person",
            authorId: f.owner.id,
            preview: "plans for Monday",
            body: "plans for **Monday**",
            meta: null,
            mediaKind: null,
          },
        },
      },
    ]);
  });
});
