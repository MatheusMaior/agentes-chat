import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { channelTopic, createFakeVoiceService, type FakeVoiceService, personTopic } from "@agenteschat/adapters";
import { and, eq, schema, sql } from "@agenteschat/db";
import {
  addReaction,
  applyVoiceEvents,
  type CallsEngine,
  createChannel,
  declineCall,
  describeMessages,
  endCall,
  forgetVoiceConfig,
  insertMessage,
  inviteAgent,
  invitePerson,
  leaveCall,
  listDms,
  listMessages,
  markChannelRead,
  notifyMessage,
  openDm,
  postPersonMessage,
  ringTimedOut,
  startOrJoinCall,
  toTurns,
} from "../src";
import { isQuietNotice, missedCallSql, missedCallText, readByAgentsSql } from "../src/notices";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture;
let voice: FakeVoiceService;
let calls: CallsEngine;
let clock: Date;

beforeAll(async () => {
  f = await setup({ rightHand: true });
});
afterAll(() => f.close());

beforeEach(() => {
  forgetVoiceConfig();
  voice = createFakeVoiceService({ ownAiOrgs: [], guests: true });
  clock = new Date("2026-12-12T15:00:00Z");
  calls = {
    db: f.db,
    pubsub: f.pubsub,
    voice,
    gateway: f.gateway,
    replyModel: async () => f.agent.model,
    recapModel: async () => f.agent.model,
    now: () => clock,
  };
});

const later = (ms: number) => {
  clock = new Date(clock.getTime() + ms);
};

/** The media server says this person's device reached the room. */
const arrive = (callId: string, userId: string) =>
  applyVoiceEvents(calls, [
    {
      id: crypto.randomUUID(),
      type: "participant",
      callId,
      identity: `u:${userId}`,
      joined: true,
      at: clock.toISOString(),
    },
  ]);

/** A person of the workspace, their DM with the owner, and the owner's calls there. */
async function rungPerson(name: string) {
  const who = await addMember(f.db, f.org.id, "member", name);
  const dm = await openDm(f.db, f.owner.id, f.org.id, { userId: who.id }, { pubsub: f.pubsub });
  return { who, dm, call: async () => (await startOrJoinCall(calls, f.owner.id, f.org.id, dm.id)).call };
}

/** The missed call lines of a conversation. */
const missedLines = async (channelId: string) =>
  (await listMessages(f.db, f.owner.id, f.org.id, channelId)).filter((m) => m.meta?.bodyCode === "call_missed");

test("a direct call missed leaves one line of the app's own in the conversation, whichever way the ring ended", async () => {
  const { who, dm, call } = await rungPerson("line-missed");
  await f.db.update(schema.users).set({ locale: "de" }).where(eq(schema.users.id, who.id));
  const said: { type: string; message?: { id: string } }[] = [];
  f.pubsub.subscribe(channelTopic(dm.id), (e) => said.push(e as (typeof said)[number]));
  const first = await call();
  await ringTimedOut(calls, first.id, who.id);
  const [line, ...more] = await missedLines(dm.id);
  expect(more).toEqual([]);
  expect(line).toMatchObject({
    author: { type: "person", id: f.owner.id },
    // For apps that don't know the line, in the language of who missed it.
    body: "Verpasster Anruf",
    createdAt: clock.toISOString(),
    meta: {
      callMissed: {
        v: 1,
        callId: first.id,
        from: { kind: "person", id: f.owner.id },
        to: { kind: "person", id: who.id, name: "line-missed" },
      },
    },
  });
  // An older app draws a notice it doesn't know as "Notice for …", but only one with a text.
  expect(line?.meta?.notice).toEqual({ kind: "call_missed" });
  expect(said.filter((e) => e.type === "message.created").map((e) => e.message?.id)).toEqual([line?.id]);
  await ringTimedOut(calls, first.id, who.id);
  await endCall(calls, first.id, "empty");
  expect(await missedLines(dm.id)).toHaveLength(1);

  // The caller hung up before the ring's time was over.
  later(60_000);
  const second = await call();
  await leaveCall(calls, f.owner.id, f.org.id, second.id);
  expect(
    (await missedLines(dm.id)).map((m) => (m.meta?.callMissed as { callId?: string } | undefined)?.callId),
  ).toEqual([first.id, second.id]);
});

test("no missed line for a declined ring, an answered one, a call answered after a miss, or a channel's", async () => {
  const { who, dm, call } = await rungPerson("line-none");
  await declineCall(calls, who.id, f.org.id, (await call()).id);
  expect(await missedLines(dm.id)).toEqual([]);

  later(60_000);
  const answered = await call();
  await startOrJoinCall(calls, who.id, f.org.id, dm.id);
  await arrive(answered.id, who.id);
  await endCall(calls, answered.id, "empty");
  expect(await missedLines(dm.id)).toEqual([]);

  // The right hand keeps the call going past the miss: the person comes in later.
  later(60_000);
  const late = await call();
  await arrive(late.id, f.owner.id);
  voice.setAgentAnswer({ state: "joined" });
  const [lodi] = await f.db
    .select({ id: schema.agents.id })
    .from(schema.agents)
    .where(and(eq(schema.agents.orgId, f.org.id), eq(schema.agents.builtin, "right_hand")));
  await inviteAgent(calls, f.owner.id, f.org.id, late.id, lodi?.id ?? "");
  await ringTimedOut(calls, late.id, who.id);
  const [going] = await f.db.select().from(schema.calls).where(eq(schema.calls.id, late.id));
  expect(going?.state).toBe("live");
  expect(await missedLines(dm.id)).toEqual([]);
  await startOrJoinCall(calls, who.id, f.org.id, dm.id);
  await arrive(late.id, who.id);
  // Gone again, and called back into it in vain: they were in that call.
  await leaveCall(calls, who.id, f.org.id, late.id);
  await invitePerson(calls, f.owner.id, f.org.id, late.id, who.id);
  await ringTimedOut(calls, late.id, who.id);
  await endCall(calls, late.id, "empty");
  expect(await missedLines(dm.id)).toEqual([]);

  const room = await createChannel(f.db, f.owner.id, f.org.id, { name: "line-room" }, { pubsub: f.pubsub });
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, userId: who.id });
  const inRoom = await startOrJoinCall(calls, f.owner.id, f.org.id, room.id);
  await invitePerson(calls, f.owner.id, f.org.id, inRoom.call.id, who.id);
  await endCall(calls, inRoom.call.id, "empty");
  expect(await missedLines(room.id)).toEqual([]);
});

test("a call that goes on past the miss leaves the line where it was missed, before what was written since", async () => {
  const { who, dm, call } = await rungPerson("line-place");
  clock = new Date(Date.now() - 40 * 60_000);
  const missedAt = clock.toISOString();
  const live = await call();
  await arrive(live.id, f.owner.id);
  voice.setAgentAnswer({ state: "joined" });
  const [lodi] = await f.db
    .select({ id: schema.agents.id })
    .from(schema.agents)
    .where(and(eq(schema.agents.orgId, f.org.id), eq(schema.agents.builtin, "right_hand")));
  await inviteAgent(calls, f.owner.id, f.org.id, live.id, lodi?.id ?? "");
  await ringTimedOut(calls, live.id, who.id);
  const note = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: dm.id,
    author: { type: "person", userId: f.owner.id },
    body: "Started without you",
  });
  clock = new Date();
  await leaveCall(calls, f.owner.id, f.org.id, live.id);
  await endCall(calls, live.id, "empty");
  const read = await listMessages(f.db, f.owner.id, f.org.id, dm.id);
  const [line] = read.filter((m) => m.meta?.bodyCode === "call_missed");
  expect(line?.createdAt).toBe(missedAt);
  expect(read.map((m) => m.id).filter((id) => id === line?.id || id === note.id)).toEqual([line?.id ?? "", note.id]);
});

test("the line is kept with the call's end: a server that stops right after it loses none", async () => {
  const { who, dm, call } = await rungPerson("line-kept");
  const { id } = await call();
  // The first thing said once the end is kept.
  const over = Promise.withResolvers<number>();
  const written = f.db
    .select({ id: schema.messages.id })
    .from(schema.messages)
    .where(and(eq(schema.messages.channelId, dm.id), missedCallSql(sql`${schema.messages.meta}`)));
  const off = f.pubsub.subscribe(personTopic(who.id), (e) => {
    if (e.type === "call.ring_over") written.then((rows) => over.resolve(rows.length), over.reject);
  });
  await endCall(calls, id, "empty");
  expect(await over.promise).toBe(1);
  off();
});

test("a missed line is no news and nobody's words: no unread, preview, notification or search, nothing to answer", async () => {
  const { who, dm, call } = await rungPerson("line-quiet");
  // Missed after what was written and read.
  later(Date.now() + 60_000 - clock.getTime());
  const hello = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: dm.id,
    author: { type: "person", userId: f.owner.id },
    body: "Lunch on Friday?",
  });
  await markChannelRead(f.db, who.id, f.org.id, dm.id);
  await ringTimedOut(calls, (await call()).id, who.id);
  const [line] = await missedLines(dm.id);
  if (!line) throw new Error("no line");
  const [listed] = await listDms(f.db, who.id, f.org.id, dm.id);
  expect([listed?.unread, listed?.lastMessage?.id]).toEqual([0, hello.id]);
  await notifyMessage({ db: f.db, pubsub: f.pubsub }, f.org.id, line.id);
  const told = await f.db.select().from(schema.notifications).where(eq(schema.notifications.userId, who.id));
  expect(told.map((n) => n.kind).sort()).toEqual(["call_incoming", "call_missed"]);
  // What search leaves out.
  expect(isQuietNotice(line.meta)).toBe(true);

  const post = { db: f.db, pubsub: f.pubsub };
  await expect(
    postPersonMessage(post, who.id, f.org.id, dm.id, { body: "Sorry", replyTo: line.id }),
  ).rejects.toMatchObject({ code: "message.reply_not_found" });
  await expect(postPersonMessage(post, who.id, f.org.id, dm.id, { body: "Sorry", threadId: line.id })).rejects.toThrow(
    "threadId must be",
  );
  await expect(addReaction(f.db, who.id, f.org.id, line.id, "+1")).rejects.toThrow("Message not found");
});

test("agents read a missed line as a plain fact, never as the caller's words", async () => {
  const { who, dm, call } = await rungPerson("line-read");
  await ringTimedOut(calls, (await call()).id, who.id);
  const [line] = await missedLines(dm.id);
  const [row] = await f.db
    .select()
    .from(schema.messages)
    .where(eq(schema.messages.id, line?.id ?? ""));
  if (!row) throw new Error("no line");
  const fact = `[Missed call: ${f.owner.name} called line-read, who didn't answer]`;
  expect(missedCallText(row.meta)).toBe(fact);
  expect(JSON.stringify(toTurns([row], f.agent.id, new Map([[f.owner.id, f.owner.name]])))).toContain(`"${fact}"`);
  expect((await describeMessages(f.db, f.org.id, [row.id])).map((m) => m.body)).toEqual([fact]);
  const read = await f.db
    .select({ id: schema.messages.id })
    .from(schema.messages)
    .where(and(eq(schema.messages.channelId, dm.id), readByAgentsSql(sql`${schema.messages.meta}`)));
  expect(read.map((m) => m.id)).toContain(row.id);
});

test("a guest who missed a direct call leaves no line in a conversation that isn't theirs, nor in their own", async () => {
  const { who, dm, call } = await rungPerson("line-host");
  const guest = await addMember(f.db, f.org.id, "member", "line-guest");
  const own = await openDm(f.db, f.owner.id, f.org.id, { userId: guest.id }, { pubsub: f.pubsub });
  const live = await call();
  await arrive(live.id, f.owner.id);
  await startOrJoinCall(calls, who.id, f.org.id, dm.id);
  await arrive(live.id, who.id);
  await invitePerson(calls, f.owner.id, f.org.id, live.id, guest.id);
  await ringTimedOut(calls, live.id, guest.id);
  await endCall(calls, live.id, "empty");
  expect([...(await missedLines(dm.id)), ...(await missedLines(own.id))]).toEqual([]);
});

test("a line that can't be written keeps no call from ending", async () => {
  const { who, dm, call } = await rungPerson("line-refused");
  const refused = sql`coalesce(meta->'notice'->>'kind', '') <> 'call_missed'`;
  await f.db.execute(sql`alter table messages add constraint no_line check (${refused}) not valid`);
  try {
    const { id } = await call();
    await ringTimedOut(calls, id, who.id);
    const [ended] = await f.db.select().from(schema.calls).where(eq(schema.calls.id, id));
    expect(ended?.state).toBe("ended");
    expect(await missedLines(dm.id)).toEqual([]);
  } finally {
    await f.db.execute(sql`alter table messages drop constraint no_line`);
  }
});
