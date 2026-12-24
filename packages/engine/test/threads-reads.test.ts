import { afterEach, expect, test } from "bun:test";
import { type Database, eq, rowsOf, schema, sql } from "@agenteschat/db";
import {
  addChannelMember,
  archiveThread,
  closeThread,
  countUnreadThreads,
  createChannel,
  getThread,
  listThreads,
  markAllThreadsRead,
  markThreadRead,
  openDm,
  postPersonMessage,
  setThreadFollow,
} from "../src";
import { addMember, addUser, type Fixture, setup } from "./fixtures";

/** What the Threads entry's mark and a conversation's thread tabs return for each kind of person, and what they read for it. */

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const deps = () => ({ db: f.db, pubsub: f.pubsub });
const post = (userId: string, channelId: string, body: string, threadId?: string) =>
  postPersonMessage(deps(), userId, f.org.id, channelId, { body, ...(threadId ? { threadId } : {}) });
/** PGlite counts whole milliseconds: what comes next lands after a join or a read. */
const nextMillisecond = () => Bun.sleep(2);

/** How many times `work` read the tables whose name starts with `table` (each scan or index lookup counts one). */
async function readsOf(table: string, work: (db: Database) => Promise<unknown>) {
  return f.db.transaction(async (tx) => {
    const count = async () =>
      Number(
        rowsOf<{ n: number | string }>(
          await tx.execute(
            sql`select sum(seq_scan + coalesce(idx_scan, 0)) as n from pg_stat_xact_user_tables where relname like ${`${table}%`}`,
          ),
        )[0]?.n ?? 0,
      );
    const before = await count();
    await work(tx as unknown as Database);
    return (await count()) - before;
  });
}

test("a member, an admin and someone in one channel only each count and list exactly the threads they read", async () => {
  f = await setup();
  const { id: orgId } = f.org;
  const member = await addMember(f.db, orgId, "member", "bia");
  const admin = await addMember(f.db, orgId, "admin", "caio");
  const guest = await addMember(f.db, orgId, "member", "davi");
  const outsider = await addUser(f.db, "eva");
  const closedDoor = await createChannel(f.db, f.owner.id, orgId, { name: "closed-door", visibility: "private" });
  for (const userId of [member.id, admin.id]) await addChannelMember(f.db, f.owner.id, orgId, f.general.id, { userId });
  for (const userId of [member.id, guest.id])
    await addChannelMember(f.db, f.owner.id, orgId, closedDoor.id, { userId });
  await nextMillisecond();

  // Each root's author follows it, and so does who writes in it.
  const open = await post(member.id, f.general.id, "open plan");
  const read = await post(member.id, f.general.id, "read plan");
  const muted = await post(member.id, f.general.id, "muted plan");
  const closed = await post(admin.id, f.general.id, "closed plan");
  const archived = await post(admin.id, f.general.id, "archived plan");
  const secret = await post(guest.id, closedDoor.id, "private plan");
  const erased = await post(member.id, f.general.id, "a plan whose reply was erased");
  const roots = [open, read, muted, closed, archived, secret, erased];
  await nextMillisecond();
  for (const r of roots) await post(f.owner.id, r.channelId, "a reply", r.id);
  await post(member.id, closedDoor.id, "me too", secret.id);
  await f.db.update(schema.messages).set({ deletedAt: new Date() }).where(eq(schema.messages.threadId, erased.id));
  await setThreadFollow(deps(), member.id, orgId, muted.id, false);
  await setThreadFollow(deps(), admin.id, orgId, open.id, true);
  await nextMillisecond();
  await markThreadRead(deps(), member.id, orgId, read.id);
  await closeThread(deps(), f.owner.id, orgId, closed.id);
  await archiveThread(deps(), f.owner.id, orgId, archived.id);
  // The admin follows a thread of a channel they aren't in: read by their role, never counted.
  await setThreadFollow(deps(), admin.id, orgId, secret.id, true);
  const dm = await openDm(f.db, f.owner.id, orgId, { userId: guest.id });
  await nextMillisecond();
  const aside = await post(guest.id, dm.id, "between us");
  await post(f.owner.id, dm.id, "a reply", aside.id);

  const unread = (userId: string) => countUnreadThreads(f.db, userId, orgId);
  const tab = async (userId: string, channelId: string, name: "all" | "closed" | "archived") =>
    (await listThreads(f.db, userId, { orgId, channelId, tab: name })).threads.map((t) => t.id).sort();
  const sorted = (...list: { id: string }[]) => list.map((m) => m.id).sort();

  expect(await unread(member.id)).toBe(2); // open, and the private one they wrote in
  expect(await unread(admin.id)).toBe(3); // open, closed and archived; not the private one
  expect(await unread(guest.id)).toBe(2); // the private one and the DM's
  await expect(unread(outsider.id)).rejects.toThrow();

  // One by one, a thread's own page says the same.
  for (const [userId, theirs] of [
    [member.id, [open, read, muted, closed, archived, secret]],
    [admin.id, [open, read, muted, closed, archived]],
    [guest.id, [secret, aside]],
  ] as const) {
    const pages = await Promise.all(theirs.map((r) => getThread(f.db, userId, orgId, r.id)));
    expect(pages.filter((t) => t.following && t.unread > 0)).toHaveLength(await unread(userId));
  }

  for (const userId of [member.id, admin.id]) {
    expect(await tab(userId, f.general.id, "archived")).toEqual([archived.id]);
    expect(await tab(userId, f.general.id, "closed")).toEqual([closed.id]);
    expect(await tab(userId, closedDoor.id, "all")).toEqual([secret.id]);
    expect(await tab(userId, closedDoor.id, "archived")).toEqual([]);
  }
  expect(await tab(member.id, f.general.id, "all")).toEqual(sorted(open, read, muted, closed));
  // Refused, not told that there is nothing.
  await expect(tab(guest.id, f.general.id, "archived")).rejects.toThrow();
  expect(await tab(guest.id, dm.id, "all")).toEqual([aside.id]);
  await expect(tab(outsider.id, f.general.id, "archived")).rejects.toThrow();

  // Marking them all read reads the counted ones, and nothing else.
  await nextMillisecond();
  expect(await markAllThreadsRead(deps(), admin.id, orgId)).toBe(3);
  expect(await unread(admin.id)).toBe(0);
  expect(await unread(member.id)).toBe(2);
});

test("the mark asks what I follow once per thread, not once per reply", async () => {
  f = await setup();
  const root = await post(f.owner.id, f.general.id, "a long thread");
  await nextMillisecond();
  const reply = (body: string) => ({
    orgId: f.org.id,
    channelId: f.general.id,
    threadId: root.id,
    authorType: "agent" as const,
    authorAgentId: f.agent.id,
    body,
  });
  const reads = () => readsOf("thread_follows", (db) => countUnreadThreads(db, f.owner.id, f.org.id));
  await f.db.insert(schema.messages).values(reply("one"));
  const one = await reads();
  await f.db.insert(schema.messages).values(Array.from({ length: 40 }, (_, i) => reply(`and ${i}`)));
  expect(await reads()).toBe(one);
  expect(await countUnreadThreads(f.db, f.owner.id, f.org.id)).toBe(1);
});

test("a conversation with nothing archived or closed says so without reading a message", async () => {
  f = await setup();
  const root = await post(f.owner.id, f.general.id, "a plan");
  await post(f.owner.id, f.general.id, "a reply", root.id);
  for (const tab of ["archived", "closed"] as const) {
    const reads = await readsOf("messages", async (db) => {
      const page = await listThreads(db, f.owner.id, { orgId: f.org.id, channelId: f.general.id, tab });
      expect(page.threads).toEqual([]);
    });
    expect(reads).toBe(0);
  }
});
