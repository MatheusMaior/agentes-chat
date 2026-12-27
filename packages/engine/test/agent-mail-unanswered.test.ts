import { afterEach, describe, expect, test } from "bun:test";
import { ACCOUNTS_PROTOCOL, type FakeDelivery, userTopic } from "@agenteschat/adapters";
import { and, asc, eq, like, schema } from "@agenteschat/db";
import type { ModelRequest } from "@agenteschat/providers";
import {
  archiveAgent,
  createAgent,
  createRole,
  decideApproval,
  deleteAgent,
  listAgentEmail,
  listNotifications,
  markAgentEmailRead,
  markAllAgentEmailRead,
  markNotificationDone,
  markNotificationRead,
  openPersonAgentDm,
  postPersonMessage,
  RIGHT_HAND,
  releaseHeldEmail,
  removeMember,
  rightHandPerson,
  setAgentEmailSpam,
  setAgentMailServer,
  setMemberRoles,
  settleAllUnanswered,
  strangerCardReader,
  tellUnanswered,
  updateAgent,
  updateAgentEmail,
  updateWorkspaceEmail,
} from "../src";
import { AGENT_MAIL_UNANSWERED_JOB, MAIL_LIMITS } from "../src/agent-mail/limits";
import { noticeCategoryOf } from "../src/notice-prefs";
import { type MailWorld, mailWorld, RUI, sentBefore, WHY } from "./agent-mail-fixtures";
import { addMember } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

/**
 * Email from outside that an agent leaves without an answer because of whom it, or its AI plan, answers (ADR 0333): no
 * run is started for it, and who decides for the agent has one quiet line in the inbox for as long as it waits.
 */

let w: MailWorld;
afterEach(async () => {
  setAgentMailServer(null);
  const current = w;
  w = undefined as unknown as MailWorld;
  await current?.f.close();
});

const { agentMailItems, agentRuns, agents, machineAccounts, notifications, outbox } = schema;
type Agent = { id: string };
type Email = Partial<FakeDelivery>;

const set = (values: Partial<typeof agents.$inferInsert>, agent: Agent = w.f.agent) =>
  w.f.db.update(agents).set(values).where(eq(agents.id, agent.id));
/** An agent that answers only its owner. */
async function world(options: Parameters<typeof mailWorld>[0] = {}) {
  w = await mailWorld(options);
  await w.f.db.update(schema.users).set({ locale: "en" });
  await set({ audienceMode: "owner" });
}
const deps = () => ({ db: w.f.db, pubsub: w.f.pubsub });
const from = (n: number) => `Guest ${n} <guest${n}@example.net>`;
const lines = () =>
  w.f.db
    .select()
    .from(notifications)
    .where(eq(notifications.kind, "mail_unanswered"))
    .orderBy(asc(notifications.createdAt), asc(notifications.id));
const open = async () => (await lines()).filter((line) => !line.doneAt);
const jobs = () => w.f.db.select().from(outbox).where(eq(outbox.kind, AGENT_MAIL_UNANSWERED_JOB));
/** The minute an email came in is over: its job runs, and nothing else that is queued. */
async function minute() {
  await w.f.db
    .update(outbox)
    .set({ nextAttemptAt: new Date(0) })
    .where(and(eq(outbox.kind, AGENT_MAIL_UNANSWERED_JOB), eq(outbox.status, "pending")));
  await w.drain();
  // The next email is one of a later minute.
  await w.f.db.update(outbox).set({ dedupeKey: null }).where(eq(outbox.kind, AGENT_MAIL_UNANSWERED_JOB));
}
const seen = async (userId = w.f.owner.id) =>
  (await listNotifications(deps(), userId, w.f.org.id, {})).items.filter((n) => n.kind === "mail_unanswered");
const page = (userId = w.f.owner.id, agent: Agent = w.f.agent) =>
  listAgentEmail(w.f.db, userId, w.f.org.id, agent.id, { filter: "inbox" });
const at = (threadId: string | null) => ({ orgId: w.f.org.id, agentId: w.f.agent.id, threadId: threadId ?? "" });
/** A Claude plan of the owner's, on a computer of theirs. */
async function planOf(values: Partial<typeof machineAccounts.$inferInsert> = {}, onto?: string) {
  const machineId =
    onto ??
    (await pairMachine(deps(), w.f.owner.id, w.f.org.id, { name: "Mac", protocol: ACCOUNTS_PROTOCOL, exec: true }))
      .machineId;
  const id = crypto.randomUUID();
  await w.f.db.insert(machineAccounts).values({
    id,
    orgId: w.f.org.id,
    machineId,
    kind: "claude_code",
    label: "Plan",
    status: "active",
    createdBy: w.f.owner.id,
    ...values,
  });
  return { id, machineId };
}
/** The agent answers everyone, on a plan that answers only its owner. */
async function onOwnersPlan() {
  w = await mailWorld();
  const { id, machineId } = await planOf({ replyMode: "owner", shared: true });
  await set({ brain: "claude_code", brainAccountId: id, machineId });
  return { id, machineId };
}
const rightHand = async () => {
  const [lodi] = await w.f.db.select().from(agents).where(eq(agents.builtin, RIGHT_HAND));
  if (!lodi) throw new Error("no right hand");
  return lodi;
};

/** Whose AI the right hand's run of an email thinks with. */
const thinksForOf = async (lodi: { builtin: string | null }, runId: string | null) => {
  const [run] = await w.f.db
    .select()
    .from(agentRuns)
    .where(eq(agentRuns.id, runId ?? ""));
  return run ? rightHandPerson(w.f.db, lodi, run) : undefined;
};

describe("an email its plan would refuse", () => {
  test("starts no run, says it was the plan, and takes none of the day's places", async () => {
    const { id } = await onOwnersPlan();
    for (let n = 0; n <= MAIL_LIMITS.runsByOutsider; n++)
      expect((await w.arrives({ from: RUI, subject: `Chairs ${n}` })).item).toMatchObject({
        reason: "plan",
        runId: null,
      });
    expect(await w.f.db.select().from(agentRuns)).toEqual([]);
    expect((await page()).threads[0]).toMatchObject({ state: "not_answered", reason: "plan" });
    await w.f.db.update(machineAccounts).set({ replyMode: "everyone" }).where(eq(machineAccounts.id, id));
    expect((await w.arrives({ from: RUI })).item).toMatchObject({ reason: null, runId: expect.any(String) });
  });

  test("but one another account of its computer answers has its run", async () => {
    const { machineId } = await onOwnersPlan();
    const other = await planOf({ replyMode: "everyone", shared: true }, machineId);
    expect((await w.arrives()).item.runId).toBeString();
    expect((await page()).notice).toBeNull();
    // Not on an agent that keeps to its own account, nor with one that ended.
    await set({ brainAccountPinned: true });
    expect((await w.arrives()).item.reason).toBe("plan");
    await set({ brainAccountPinned: false });
    await w.f.db.update(machineAccounts).set({ status: "signed_out" }).where(eq(machineAccounts.id, other.id));
    expect((await w.arrives()).item.reason).toBe("plan");
  });

  test("a colleague's and a colleague agent's too, and the owner's is answered", async () => {
    await onOwnersPlan();
    const lin = await addMember(w.f.db, w.f.org.id, "member", "lin");
    await w.f.db.update(schema.users).set({ emailVerified: true });
    const { db, owner, org } = w.f;
    const other = await createAgent(
      db,
      owner.id,
      org.id,
      { name: "Atlas", handle: "atlas" },
      { model: "claude-sonnet-5-5" },
    );
    const atlas = await w.addressOf(other);
    for (const sender of [lin.email, atlas.address])
      expect([sender, (await w.arrives({ from: sender })).item]).toMatchObject([
        sender,
        { reason: "plan", runId: null },
      ]);
    expect((await w.arrives({ from: owner.email })).item.runId).toBeString();
    // They are in the app, where the agent tells them: nobody else hears of it.
    expect(await jobs()).toEqual([]);
  });

  test("of the right hand's: only where no key answers in place of its plan", async () => {
    w = await mailWorld({ rightHand: true });
    const lodi = await rightHand();
    const lin = await addMember(w.f.db, w.f.org.id, "member", "lin");
    await w.f.db.update(schema.users).set({ emailVerified: true });
    const address = await w.addressOf(lodi);
    const { id } = await planOf({ shared: true, serves: "owner", useMode: "owner" });
    await set({ brain: "claude_code", brainAccountId: id }, lodi);
    for (const sender of [RUI, lin.email, w.f.owner.email])
      expect([sender, (await w.arrives({ from: sender }, address)).item.runId]).toEqual([sender, expect.any(String)]);
    await w.drain();
    expect((await w.f.db.select().from(agentRuns)).map((run) => run.status)).toEqual(["done", "done", "done"]);
    // The plan's own owner is served by email as in the app.
    await w.f.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
    const { item } = await w.arrives({ from: w.f.owner.email }, address);
    expect(item.runId).toEqual(expect.any(String));
    expect(await thinksForOf(lodi, item.runId)).toBe(w.f.owner.id);
    for (const sender of [RUI, lin.email])
      expect([sender, (await w.arrives({ from: sender }, address)).item]).toMatchObject([
        sender,
        { reason: "plan", runId: null },
      ]);
  });

  test("of the right hand's: a member who chose an AI of their own is answered by it", async () => {
    w = await mailWorld({ rightHand: true });
    const lodi = await rightHand();
    const lin = await addMember(w.f.db, w.f.org.id, "member", "lin");
    await w.f.db.update(schema.users).set({ emailVerified: true });
    const address = await w.addressOf(lodi);
    const { id, machineId } = await planOf({ shared: true, serves: "owner", useMode: "owner" });
    await set({ brain: "claude_code", brainAccountId: id }, lodi);
    await w.f.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
    const own = await planOf({ createdBy: lin.id, serves: "owner", useMode: "owner" }, machineId);
    await w.f.db
      .insert(schema.rightHandBrains)
      .values({ orgId: w.f.org.id, userId: lin.id, brain: "claude_code", brainAccountId: own.id });
    const { item } = await w.arrives({ from: lin.email }, address);
    expect(item.runId).toEqual(expect.any(String));
    expect(await thinksForOf(lodi, item.runId)).toBe(lin.id);
    // Somebody outside is nobody's: the workspace's plan answers only its owner.
    expect((await w.arrives({ from: RUI }, address)).item).toMatchObject({ reason: "plan", runId: null });
  });

  test("of the right hand's: two members in one thread, each on their own AI, never in the run of the other", async () => {
    w = await mailWorld({ rightHand: true });
    const lodi = await rightHand();
    const lin = await addMember(w.f.db, w.f.org.id, "member", "lin");
    await w.f.db.update(schema.users).set({ emailVerified: true });
    const address = await w.addressOf(lodi);
    const mine = await w.arrives({ from: w.f.owner.email, cc: [lin.email] }, address);
    const from = (email: string) => w.arrives({ from: email, threadId: mine.threadId }, address);
    const hers = await from(lin.email);
    expect(hers.item.threadId).toBe(mine.item.threadId);
    expect(hers.item.runId).not.toBe(mine.item.runId);
    expect(await thinksForOf(lodi, mine.item.runId)).toBe(w.f.owner.id);
    expect(await thinksForOf(lodi, hers.item.runId)).toBe(lin.id);
    // The next email of each joins their own.
    expect((await from(w.f.owner.email)).item.runId).toBe(mine.item.runId);
    expect((await from(lin.email)).item.runId).toBe(hers.item.runId);
  });

  test("of any other agent's: two members in one thread share a run", async () => {
    await world();
    await set({ audienceMode: "everyone" });
    const lin = await addMember(w.f.db, w.f.org.id, "member", "lin");
    await w.f.db.update(schema.users).set({ emailVerified: true });
    const mine = await w.arrives({ from: w.f.owner.email, cc: [lin.email] });
    expect((await w.arrives({ from: lin.email, threadId: mine.threadId })).item.runId).toBe(mine.item.runId);
  });
});

describe("the line of who decides for the agent", () => {
  test("one for all that wait, quiet, with none of the sender's words, and as many as its Email page shows", async () => {
    await world();
    const first = await w.arrives({ from: RUI, subject: "Forty chairs", text: "Can you deliver on Monday?" });
    // Nobody waits for the notifications while the email is filed.
    expect(await lines()).toEqual([]);
    await minute();
    const [line] = await open();
    expect(line).toMatchObject({
      userId: w.f.owner.id,
      waiting: false,
      count: 1,
      actors: [{ type: "agent", id: w.f.agent.id }],
      source: { agentId: w.f.agent.id, mailThreadId: first.item.threadId },
      latest: { text: "Dev has 1 unanswered email conversation from outside" },
    });
    await w.arrives({ from: "Bia <bia@example.org>", subject: "A quote" });
    await w.arrives({ from: "Eve <eve@example.com>", subject: "Hello" });
    await minute();
    expect(await open()).toHaveLength(1);
    const [now] = await open();
    expect(now).toMatchObject({ id: line?.id, count: 3, source: { agentId: w.f.agent.id } });
    expect(now?.source).not.toHaveProperty("mailThreadId");
    expect(now?.latest.text).toBe("Dev has 3 unanswered email conversations from outside");
    expect(JSON.stringify(now)).not.toMatch(/rui|bia|eve|chairs|quote|hello|monday/i);
    const { threads, counts } = await page();
    expect(threads.filter((t) => t.unread && t.reason === "audience")).toHaveLength(3);
    expect(counts.unread).toBe(3);
    expect(await w.f.db.select().from(outbox).where(like(outbox.kind, "push.%"))).toEqual([]);
    expect(await w.f.db.select().from(outbox).where(like(outbox.kind, "%email%"))).toEqual([]);
    expect(noticeCategoryOf("mail_unanswered", false)).toBeNull();
  });

  test("raises nothing on a screen, however it changes", async () => {
    await world();
    const alerts: unknown[] = [];
    await w.f.pubsub.subscribe(userTopic(w.f.org.id, w.f.owner.id), (event) => {
      const said = event as { type: string; alert?: boolean; notification?: { kind: string; count: number } };
      if (said.type === "notification.upserted" && said.notification?.kind === "mail_unanswered")
        alerts.push([said.notification.count, said.alert]);
    });
    const { item } = await w.arrives({ from: from(1) });
    await w.arrives({ from: from(2) });
    await minute();
    await w.arrives({ from: from(3) });
    await minute();
    await markAgentEmailRead(deps(), w.f.owner.id, at(item.threadId));
    expect(alerts).toEqual([
      [1, false],
      [2, false],
      [3, false],
      [2, false],
    ]);
  });

  test("counts nothing automatic, held, unproven, not allowed, from here, or left for another reason", async () => {
    await world();
    const lin = await addMember(w.f.db, w.f.org.id, "member", "lin");
    await w.f.db.update(schema.users).set({ emailVerified: true });
    const { db, owner, org, agent } = w.f;
    const left: [Email, string][] = [
      [{ from: from(1), headers: { "list-unsubscribe": "<https://example.net/u>" } }, "automatic"],
      [{ from: from(2), verdict: "quarantined", heldReason: "phishing" }, "phishing"],
      [{ from: from(3), trust: "external", authentication: { dkim: "fail", dmarc: "fail", spf: "fail" } }, "audience"],
      [{ from: lin.email }, "audience"],
    ];
    for (const [email, reason] of left) expect((await w.arrives(email)).item.reason).toBe(reason);
    await updateAgentEmail(db, owner.id, org.id, agent.id, { writers: "list", writerRules: ["@example.org"] });
    expect((await w.arrives({ from: from(4) })).item.reason).toBe("not_allowed");
    await updateAgentEmail(db, owner.id, org.id, agent.id, { writers: "anyone" });
    await set({ audienceMode: "everyone" });
    await sentBefore(w, 100);
    await sentBefore(w, 12, { state: "bounced" });
    expect((await w.arrives({ from: from(5) })).item.reason).toBe("sending_paused");
    expect((await jobs()).filter((job) => job.dedupeKey)).toEqual([]);
    await tellUnanswered(deps(), org.id, agent.id);
    expect(await lines()).toEqual([]);
  });

  test("tells nothing of what was left unanswered before there was one", async () => {
    await world();
    await w.arrives({ from: from(1) });
    await w.f.db.update(agentMailItems).set({ flags: [] });
    await minute();
    expect(await lines()).toEqual([]);
    await w.arrives({ from: from(2) });
    await minute();
    expect(await open()).toMatchObject([{ count: 1 }]);
  });

  test("a flood is one look a minute and one line, from one sender or from a hundred", async () => {
    await world();
    const { item, threadId } = await w.arrives({ from: RUI });
    for (let n = 1; n < 100; n++) await w.arrives({ from: RUI, threadId });
    // The minute may turn while they come in.
    const minutes = (await jobs()).length;
    expect(minutes).toBeLessThanOrEqual(3);
    const told: string[] = [];
    await w.f.pubsub.subscribe(userTopic(w.f.org.id, w.f.owner.id), (event) => {
      if (JSON.stringify(event).includes("mail_unanswered")) told.push("");
    });
    await minute();
    expect(await lines()).toMatchObject([{ count: 1, source: { mailThreadId: item.threadId } }]);
    for (let n = 0; n < 100; n++) await w.arrives({ from: from(n) });
    expect((await jobs()).length).toBeLessThanOrEqual(minutes + 3);
    await minute();
    expect(await lines()).toMatchObject([{ count: 101 }]);
    // Told as it is written, once or twice a look.
    expect(told.length).toBeGreaterThan(0);
    expect(told.length).toBeLessThanOrEqual(8);
  }, 60_000);

  test("two looks at once leave one line that is right", async () => {
    await world();
    const a = await w.arrives({ from: from(1) });
    await w.arrives({ from: from(2) });
    const look = () => tellUnanswered(deps(), w.f.org.id, w.f.agent.id);
    await Promise.all([look(), look(), markAgentEmailRead(deps(), w.f.owner.id, at(a.item.threadId)), look()]);
    expect(await open()).toMatchObject([{ count: 1 }]);
  });
});

describe("it goes away by itself, and never comes back for the same email", () => {
  /** Two conversations wait, and their line is there. */
  async function waiting() {
    await world();
    const rui = await w.arrives({ from: RUI });
    const bia = await w.arrives({ from: "bia@example.org" });
    await minute();
    expect(await open()).toMatchObject([{ count: 2 }]);
    return { rui: rui.item, bia: bia.item };
  }
  /** Looked at again however often, as every sweep and job of theirs does. */
  async function stays() {
    await settleAllUnanswered(deps());
    await tellUnanswered(deps(), w.f.org.id, w.f.agent.id);
    return open();
  }

  test("as its reader reads them, one by one or all together", async () => {
    const { rui, bia } = await waiting();
    await markAgentEmailRead(deps(), w.f.owner.id, at(rui.threadId));
    expect(await open()).toMatchObject([
      { count: 1, source: { mailThreadId: bia.threadId }, latest: { text: expect.stringContaining("1 unanswered") } },
    ]);
    await markAgentEmailRead(deps(), w.f.owner.id, at(bia.threadId));
    expect(await stays()).toEqual([]);
    await w.arrives({ from: from(1) });
    await minute();
    expect(await open()).toMatchObject([{ count: 1 }]);
    await markAllAgentEmailRead(deps(), w.f.owner.id, { orgId: w.f.org.id, agentId: w.f.agent.id });
    expect(await stays()).toEqual([]);
  });

  test("not when an administrator read them: it is who decides that hasn't", async () => {
    const { rui } = await waiting();
    const max = await addMember(w.f.db, w.f.org.id, "admin", "max");
    await markAgentEmailRead(deps(), max.id, at(rui.threadId));
    await markAllAgentEmailRead(deps(), max.id, { orgId: w.f.org.id, agentId: w.f.agent.id });
    expect(await stays()).toMatchObject([{ userId: w.f.owner.id, count: 2 }]);
    expect(await seen(max.id)).toEqual([]);
  });

  test("as one moves to Spam, also once it is back", async () => {
    const { rui, bia } = await waiting();
    await setAgentEmailSpam(deps(), w.f.owner.id, at(rui.threadId), true);
    expect(await open()).toMatchObject([{ count: 1 }]);
    await setAgentEmailSpam(deps(), w.f.owner.id, at(bia.threadId), true);
    expect(await stays()).toEqual([]);
    await setAgentEmailSpam(deps(), w.f.owner.id, at(bia.threadId), false);
    expect(await stays()).toEqual([]);
  });

  test("nor once somebody else let a read one out of Spam by itself", async () => {
    const { rui, bia } = await waiting();
    for (const { threadId } of [rui, bia]) await markAgentEmailRead(deps(), w.f.owner.id, at(threadId));
    const max = await addMember(w.f.db, w.f.org.id, "admin", "max");
    await setAgentEmailSpam(deps(), max.id, at(rui.threadId), true);
    await releaseHeldEmail(deps(), max.id, { ...at(rui.threadId), itemId: rui.id });
    expect((await w.items()).find((i) => i.id === rui.id)?.state).toBe("received");
    expect(await stays()).toEqual([]);
  });

  test("with the agent's email, for one agent or from the workspace's switch", async () => {
    for (const off of [
      () => updateAgentEmail(w.f.db, w.f.owner.id, w.f.org.id, w.f.agent.id, { enabled: false }),
      () => updateWorkspaceEmail(w.f.db, w.f.owner.id, w.f.org.id, { agentIds: "all", enabled: false }),
    ]) {
      await waiting();
      await off();
      await w.drain();
      expect(await stays()).toEqual([]);
      await updateAgentEmail(w.f.db, w.f.owner.id, w.f.org.id, w.f.agent.id, { enabled: true });
      expect(await stays()).toEqual([]);
      await w.f.close();
    }
    await world();
  });

  test("with the agent, archived or deleted", async () => {
    await waiting();
    await archiveAgent(w.f.db, w.f.owner.id, w.f.org.id, w.f.agent.id);
    expect(await open()).toEqual([]);
    expect(await stays()).toEqual([]);
    await w.f.close();
    await waiting();
    await deleteAgent(deps(), w.f.owner.id, w.f.org.id, w.f.agent.id);
    expect(await open()).toEqual([]);
    expect(await stays()).toEqual([]);
  });

  test("with who decides for the agent, whose line is then the next one's, and with the feature", async () => {
    await world();
    const max = await addMember(w.f.db, w.f.org.id, "admin", "max");
    await w.arrives({ from: RUI });
    await minute();
    await set({ ownerUserId: max.id });
    expect(await stays()).toMatchObject([{ userId: max.id, count: 1 }]);
    // Who came after the emails has nothing to catch up on.
    const eve = await addMember(w.f.db, w.f.org.id, "member", "eve");
    await set({ ownerUserId: eve.id });
    expect(await stays()).toEqual([]);
    await w.arrives({ from: from(1) });
    await minute();
    expect(await open()).toMatchObject([{ userId: eve.id, count: 1 }]);
    setAgentMailServer(null);
    expect(await stays()).toEqual([]);
  });

  test("put aside by its reader, only a new email brings it back, with all that waits", async () => {
    await waiting();
    const [line] = await open();
    await markNotificationDone(deps(), w.f.owner.id, w.f.org.id, line?.id ?? "", true);
    expect(await stays()).toEqual([]);
    // A job of theirs that runs again.
    await w.f.db.update(outbox).set({ status: "pending" }).where(eq(outbox.kind, AGENT_MAIL_UNANSWERED_JOB));
    await minute();
    expect(await open()).toEqual([]);
    await w.arrives({ from: from(1) });
    await minute();
    expect(await open()).toMatchObject([{ count: 3 }]);
    expect(await seen()).toHaveLength(1);
  });

  test("read in the inbox alone it stays, and is new again only with a new email", async () => {
    const { rui } = await waiting();
    const [line] = await open();
    await markNotificationRead(deps(), w.f.owner.id, w.f.org.id, line?.id ?? "", true);
    await markAgentEmailRead(deps(), w.f.owner.id, at(rui.threadId));
    expect(await open()).toMatchObject([{ count: 1, readAt: expect.any(Date) }]);
    await w.arrives({ from: from(1) });
    await minute();
    expect(await open()).toMatchObject([{ id: line?.id, count: 2, readAt: null }]);
  });

  test("opened to everyone later, what waited still does and the line is still true", async () => {
    await waiting();
    await set({ audienceMode: "everyone" });
    expect(await stays()).toMatchObject([
      { count: 2, latest: { text: "Dev has 2 unanswered email conversations from outside" } },
    ]);
    const { item } = await w.arrives({ from: from(1) });
    expect(item.runId).toBeString();
    await minute();
    expect(await open()).toMatchObject([{ count: 2 }]);
  });
});

describe("whose line it is", () => {
  test("an owner who is a role: its first holder's alone, and the next one's once they left", async () => {
    await world();
    const { db, org, owner } = w.f;
    const [ivo, joy] = [await addMember(db, org.id, "member", "ivo"), await addMember(db, org.id, "member", "joy")];
    const role = await createRole(db, owner.id, org.id, { name: "Sales", permissions: [] });
    for (const { id } of [ivo, joy]) await setMemberRoles(db, owner.id, org.id, id, [role.id]);
    await set({ ownerUserId: null, ownerRoleId: role.id });
    await w.arrives({ from: from(1) });
    await minute();
    const [first, next] = [ivo.id, joy.id].sort();
    expect(await open()).toMatchObject([{ userId: first, count: 1 }]);
    await removeMember(db, owner.id, org.id, first ?? "");
    await w.arrives({ from: from(2) });
    await minute();
    expect(await open()).toMatchObject([{ userId: next, count: 2 }]);
  });

  test("an agent with no owner: an administrator's", async () => {
    await world();
    await set({ ownerUserId: null });
    await w.arrives({ from: from(1) });
    await minute();
    expect(await open()).toMatchObject([{ userId: w.f.owner.id, count: 1 }]);
  });

  test("never of somebody who may not read its email, though its cards would go to them", async () => {
    await world();
    const { db, org, owner } = w.f;
    const abe = await addMember(db, org.id, "member", "abe");
    const manages = await createRole(db, owner.id, org.id, { name: "Builders", permissions: ["manage_agents"] });
    await setMemberRoles(db, owner.id, org.id, abe.id, [manages.id]);
    // A private agent, of a role nobody holds.
    const role = await createRole(db, owner.id, org.id, { name: "Sales", permissions: [] });
    await set({ ownerUserId: null, ownerRoleId: role.id });
    expect(await strangerCardReader(db, org.id, { ownerUserId: null, ownerRoleId: role.id })).toBe(abe.id);
    await w.arrives({ from: from(1) });
    await minute();
    expect(await open()).toMatchObject([{ userId: owner.id, count: 1 }]);
  });

  test("the right hand's: an administrator's, as its cards", async () => {
    w = await mailWorld({ rightHand: true });
    const lodi = await rightHand();
    const address = await w.addressOf(lodi);
    await set({ audienceMode: "people", audienceUserIds: [w.f.owner.id] }, lodi);
    expect((await w.arrives({ from: RUI }, address)).item.reason).toBe("audience");
    await minute();
    expect(await open()).toMatchObject([{ userId: w.f.owner.id, count: 1, source: { agentId: lodi.id } }]);
  });
});

describe("the person puts the agent on it from the conversation", () => {
  /** Finds the email by what the button's draft says of it, and answers it. */
  function findsAndAnswers(request: ModelRequest) {
    const text = JSON.stringify(request.messages);
    const use = (name: string, input: Record<string, unknown>) => ({
      chunks: [],
      toolUses: [{ id: `tu_${crypto.randomUUID()}`, name, input }],
    });
    if (text.includes('"name":"mail_own_reply"')) return { chunks: ["Done."] };
    const [, id] = /Email id: ([0-9a-f-]{36})/.exec(text) ?? [];
    if (id) return use("mail_own_reply", { email_id: id, body: "Monday works for us.", why: WHY });
    const [, address] = /About the emails with (\S+) \(/.exec(text) ?? [];
    return address ? use("mail_own_search", { from: address }) : { chunks: ["Which email?"] };
  }

  for (const level of ["risky", "never", "always"] as const)
    test(`at "${level}", in their own conversation with it, and the line goes as the answer leaves`, async () => {
      await world({ reply: findsAndAnswers });
      const { db, owner, org, agent } = w.f;
      await updateAgent(db, owner.id, org.id, agent.id, { approvalsLevel: level });
      await w.arrives({ from: "Bia <bia@example.org>", subject: "Something else" });
      const { item } = await w.arrives({ from: RUI, subject: "Forty chairs", text: "Can you deliver on Monday?" });
      await minute();
      expect(await open()).toMatchObject([{ count: 2 }]);
      const dm = await openPersonAgentDm(db, org.id, owner.id, agent.id);
      await postPersonMessage(w.f, owner.id, org.id, dm.id, {
        body: "About the emails with rui@example.net (Dec 26): say that Monday works.",
      });
      await w.drain();
      const cards = await db.select().from(schema.approvals).where(eq(schema.approvals.status, "pending"));
      // What it read there is a stranger's, so a person sees the answer first, unless they said never to ask.
      expect(cards).toHaveLength(level === "never" ? 0 : 1);
      for (const card of cards) {
        expect(card).toMatchObject({ tool: "mail_own_reply", channelId: dm.id });
        expect(card.detail).toContain("Monday works for us.");
        await decideApproval(w.f, owner.id, org.id, card.id, { decision: "approve" });
        await w.drain();
      }
      expect(w.ms.sent).toMatchObject([{ to: ["rui@example.net"], text: expect.stringContaining("Monday works") }]);
      expect((await w.items()).find((i) => i.direction === "out")).toMatchObject({
        answersId: item.id,
        threadId: item.threadId,
      });
      expect(await open()).toMatchObject([{ count: 1 }]);
    });
});
