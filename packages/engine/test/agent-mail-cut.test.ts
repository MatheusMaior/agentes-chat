import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema, sql } from "@agenteschat/db";
import type { ModelRequest } from "@agenteschat/providers";
import {
  type ApprovalsLevel,
  createAgent,
  createAgentMailCatchUp,
  createFollowUpToolSource,
  decideApproval,
  finishSends,
  insertMessage,
  listAgentEmail,
  mailSetAside,
  openAgentDm,
  receiveMail,
  releaseHeldEmail,
  releaseInbox,
  runAuthorityById,
  setAgentEmailSpam,
  setAgentMailServer,
  startOrJoinRun,
  suspendRunForTool,
  sweepEndedInboxes,
  type ToolContext,
  transitionRun,
  updateAgent,
  wakeFollowUp,
} from "../src";
import { type MailWorld, mailWorld, WHY } from "./agent-mail-fixtures";

/**
 * A conversation moved to Spam while its agent works on it, and back (ADR 0333): whatever comes in between, the work the
 * move ended says nothing more, and each email has one answer.
 */

let w: MailWorld;
afterEach(async () => {
  setAgentMailServer(null);
  const current = w;
  w = undefined as unknown as MailWorld;
  await current?.f.close();
});

const { agentConsultations, agentMailItems, agentRuns, approvals, messages } = schema;
type Email = { id: string; threadId: string | null };

const calls = (request: ModelRequest) => JSON.stringify(request.messages);
const answer = (email_id: string) => ({
  id: `tu_${crypto.randomUUID()}`,
  name: "mail_own_reply",
  input: { email_id, body: `Sure. ${email_id}`, why: WHY },
});
/** Answers every email its prompt holds, once. */
function answersAll(request: ModelRequest) {
  const text = calls(request);
  const ids = [...new Set([...text.matchAll(/Email id: ([0-9a-f-]{36})/g)].map((m) => m[1] ?? ""))];
  const left = ids.filter((id) => !text.includes(`Sure. ${id}`));
  return left.length > 0 ? { chunks: [], toolUses: left.map(answer) } : { chunks: ["ok"] };
}

async function world(level: ApprovalsLevel, options: Parameters<typeof mailWorld>[0] = {}) {
  w = await mailWorld({ reply: answersAll, ...options });
  await setLevel(level);
}
const setLevel = (approvalsLevel: ApprovalsLevel) =>
  updateAgent(w.f.db, w.f.owner.id, w.f.org.id, w.f.agent.id, { approvalsLevel });
const deps = () => ({ db: w.f.db, pubsub: w.f.pubsub });
const at = ({ threadId }: Email) => ({ orgId: w.f.org.id, agentId: w.f.agent.id, threadId: threadId ?? "" });
const spam = (email: Email, on = true) => setAgentEmailSpam(deps(), w.f.owner.id, at(email), on);
const BACK = {
  undo: (email: Email) => spam(email, false),
  "not spam": (email: Email) => releaseHeldEmail(deps(), w.f.owner.id, { ...at(email), itemId: email.id }),
};
const runs = () => w.f.db.select().from(agentRuns).orderBy(agentRuns.createdAt);
const runOf = async (id: string | null | undefined) => (await runs()).find((r) => r.id === id);
const itemOf = async ({ id }: Email) => (await w.items()).find((i) => i.id === id);
const asked = (status: "pending" | "approved" | "canceled" = "pending") =>
  w.f.db.select().from(approvals).where(eq(approvals.status, status));
/** Whoever decides says yes to all that waits. */
async function approveAll() {
  for (const { id } of await asked())
    await decideApproval(deps(), w.f.owner.id, w.f.org.id, id, { decision: "approve", read: true });
  await w.drain();
}
const CUT = { status: "failed", error: "mail_set_aside", mailSetAside: true };
/** Of each email, how many answers left. */
const answersTo = async (...emails: Email[]) => {
  const out = (await w.items()).filter((i) => i.direction === "out" && i.state !== "failed");
  expect(w.ms.sent).toHaveLength(out.length);
  return emails.map(({ id }) => out.filter((i) => i.answersId === id).length);
};

describe("back before the run it ended took its turn", () => {
  for (const [name, back] of Object.entries(BACK)) {
    test(`${name}: an answer that waited for a yes is asked for anew, by a run of its own`, async () => {
      await world("always");
      const { item } = await w.arrives();
      await w.drain();
      const [card] = await asked();
      expect(card).toMatchObject({ runId: item.runId, tool: "mail_own_reply" });
      await spam(item);
      await back(item);
      expect(await asked()).toEqual([]);
      const now = await itemOf(item);
      expect(now).toMatchObject({ state: "received", runId: expect.any(String) });
      expect(now?.runId).not.toBe(item.runId);
      const turns = w.f.provider.calls.length;
      await w.drain();
      // One turn, the new run's: the other ended without one.
      expect(w.f.provider.calls).toHaveLength(turns + 1);
      expect(await runOf(item.runId)).toMatchObject(CUT);
      expect((await asked()).map((a) => a.runId)).toEqual([now?.runId ?? ""]);
      await approveAll();
      expect(await answersTo(item)).toEqual([1]);
    });

    test(`${name}: one whose run hadn't begun is answered once`, async () => {
      await world("risky");
      const { item } = await w.arrives();
      await spam(item);
      await back(item);
      await w.drain();
      expect(await runOf(item.runId)).toMatchObject(CUT);
      expect(await runs()).toHaveLength(2);
      expect(await answersTo(item)).toEqual([1]);
    });

    test(`${name}: while its run is ending, or its worker died, it is answered all the same`, async () => {
      for (const dies of [false, true]) {
        await world("risky");
        const { item } = await w.arrives();
        const run = item.runId ?? "";
        await spam(item);
        // It is past its look at the email.
        await transitionRun(w.f.db, run, "queued", "running");
        await back(item);
        if (!dies) await transitionRun(w.f.db, run, "running", "failed", { error: "mail_set_aside" });
        await w.drain();
        expect(await runOf(run)).toMatchObject(CUT);
        expect(await answersTo(item)).toEqual([1]);
        setAgentMailServer(null);
        await w.f.close();
      }
      w = undefined as unknown as MailWorld;
    });
  }

  for (const level of ["risky", "always"] as const)
    test(`there and back as often as they like, the mail service's word and the sweep in between, at "${level}"`, async () => {
      // Which of the moves the runs get to work after.
      for (const works of [[], [1], [2], [1, 3], [2, 3]]) {
        await world(level);
        const { item, emailId } = await w.arrives();
        // Its answer waits for a yes.
        if (level === "always") await w.drain();
        let move = 0;
        const next = async (work: Promise<unknown>) => {
          await work;
          await receiveMail(w.f.db, { inboxId: w.address.inboxId, emailId });
          await createAgentMailCatchUp(w.f.db, "https://app.example.com/hook")(new Date());
          if (works.includes(++move)) await w.drain();
        };
        await next(spam(item));
        await next(spam(item, false));
        await next(spam(item));
        await next(BACK["not spam"](item));
        await w.drain();
        await approveAll();
        expect([works, await answersTo(item)]).toEqual([works, [1]]);
        const all = await runs();
        expect(all.filter((r) => !r.mailSetAside)).toHaveLength(1);
        for (const run of all.filter((r) => r.mailSetAside)) expect(run).toMatchObject(CUT);
        // Answered, it is left alone from now on.
        await spam(item);
        await spam(item, false);
        await w.drain();
        expect(await runs()).toHaveLength(all.length);
        setAgentMailServer(null);
        await w.f.close();
      }
      w = undefined as unknown as MailWorld;
    });

  test("two emails of one run: both are answered by one new run, or the one that has no answer yet", async () => {
    await world("always");
    const first = await w.arrives();
    const second = await w.arrives({ threadId: first.threadId, text: "And on Sunday?" });
    expect(second.item).toMatchObject({ threadId: first.item.threadId, runId: first.item.runId });
    const both = [first.item, second.item] as const;
    await w.drain();
    expect(await asked()).toHaveLength(2);
    await spam(first.item);
    await spam(first.item, false);
    await w.drain();
    const now = await Promise.all(both.map(itemOf));
    expect(new Set([...now.map((i) => i?.runId), first.item.runId]).size).toBe(2);
    expect(await asked()).toHaveLength(2);

    // One is answered, and the other waits as the conversation goes and comes again.
    const [one, other] = await asked();
    await decideApproval(deps(), w.f.owner.id, w.f.org.id, one?.id ?? "", { decision: "approve", read: true });
    await decideApproval(deps(), w.f.owner.id, w.f.org.id, other?.id ?? "", { decision: "refuse" });
    await w.drain();
    const left = both.filter((_, i) => i !== both.findIndex(({ id }) => id === one?.params.email_id));
    const third = await w.arrives({ threadId: first.threadId, text: "One more." });
    await w.drain();
    expect(await asked()).toHaveLength(left.length + 1);
    await spam(first.item);
    await spam(first.item, false);
    await w.drain();
    await approveAll();
    expect((await answersTo(...both, third.item)).every((n) => n <= 1)).toBe(true);
    expect(await answersTo(third.item)).toEqual([1]);
  });

  test("an email that comes while the ended run is still there has a run of its own", async () => {
    await world("risky");
    const from = w.f.owner.email;
    const first = await w.arrives({ from });
    await spam(first.item);
    const later = await w.arrives({ from, threadId: first.threadId, text: "Are you there?" });
    expect(later.item).toMatchObject({ threadId: first.item.threadId, state: "received" });
    expect(later.item.runId).not.toBe(first.item.runId);
    await spam(first.item, false);
    await w.drain();
    expect(await answersTo(first.item, later.item)).toEqual([1, 1]);
  });
});

describe("work that comes back to an email", () => {
  /** The run of an email, and a follow-up it set. */
  async function withFollowUp() {
    await world("risky", { toolSources: [createFollowUpToolSource({})] });
    const { item } = await w.arrives();
    const ctx = await w.contextOf(item.runId);
    const set = await w.call(ctx, "follow_up", { minutes: 30, note: "Look at it again.", about: "the order" });
    expect(set).toMatchObject({ asked: false, isError: false });
    const [line] = await w.f.db.select().from(messages).where(eq(messages.authorType, "agent"));
    /** The run it wakes, not begun yet. */
    const wake = async () => {
      const before = (await runs()).map((r) => r.id);
      await wakeFollowUp(deps(), w.f.org.id, line?.id ?? "");
      return (await runs()).find((r) => !before.includes(r.id));
    };
    const done = () => w.f.db.update(agentRuns).set({ status: "done" }).where(eq(agentRuns.id, ctx.runId));
    return { item, wake, done };
  }

  test("woken before the move, it ends and the email is answered anew", async () => {
    const { item, wake, done } = await withFollowUp();
    await done();
    const woken = await wake();
    await spam(item);
    await spam(item, false);
    await w.drain();
    expect(await runOf(woken?.id)).toMatchObject(CUT);
    expect(await answersTo(item)).toEqual([1]);
  });

  test("woken while the email is in Spam, it ends there, and the email is answered once it is back", async () => {
    const { item, wake, done } = await withFollowUp();
    await done();
    await spam(item);
    const woken = await wake();
    await w.drain();
    expect(w.f.provider.calls).toHaveLength(0);
    expect(await runOf(woken?.id)).toMatchObject(CUT);
    await spam(item, false);
    await w.drain();
    expect(await answersTo(item)).toEqual([1]);
  });

  test("back between its look at the email and its end, a run woken in Spam goes on with it", async () => {
    const { item, wake, done } = await withFollowUp();
    await done();
    await spam(item);
    const woken = await wake();
    if (!woken) throw new Error("not woken");
    const authority = await runAuthorityById(w.f.db, w.f.org.id, woken.id);
    if (authority.kind !== "unattended" || !authority.mail) throw new Error("no email behind it");
    const { db } = w.f;
    // It has seen the email gone, and the email comes back before that is written.
    const late = Object.assign(Object.create(db), {
      transaction: async (work: Parameters<typeof db.transaction>[0]) => {
        await spam(item, false);
        return db.transaction(work);
      },
    });
    expect(await mailSetAside(late, woken, authority.mail)).toBe(false);
    expect(await itemOf(item)).toMatchObject({ state: "received" });
    await w.drain();
    expect(await answersTo(item)).toEqual([1]);
    expect((await runs()).filter((r) => r.mailSetAside)).toEqual([]);
  });

  test("what an ended run had set to come back to is over, the email having a run of its own", async () => {
    const { item, wake } = await withFollowUp();
    await spam(item);
    await spam(item, false);
    await w.drain();
    expect(await answersTo(item)).toEqual([1]);
    const turns = w.f.provider.calls.length;
    const woken = await wake();
    await w.drain();
    expect(w.f.provider.calls).toHaveLength(turns);
    expect(await runOf(woken?.id)).toMatchObject(CUT);
  });

  test("a follow-up that waited through it all still comes, when the move ended nothing", async () => {
    const { item, wake, done } = await withFollowUp();
    await done();
    await spam(item);
    await spam(item, false);
    expect(await runs()).toHaveLength(1);
    await wake();
    await w.drain();
    expect(await answersTo(item)).toEqual([1]);
  });

  test("a colleague the run asked stops too, and what it asked a person with it", async () => {
    for (const over of [false, true]) {
      await world("risky");
      const { db, org, owner, agent } = w.f;
      const { item } = await w.arrives();
      const mate = await createAgent(
        db,
        owner.id,
        org.id,
        { name: "Bo", handle: "bo" },
        { model: "claude-sonnet-5-5" },
      );
      const dm = await openAgentDm(db, org.id, agent.id, mate.id);
      const question = await insertMessage(db, {
        orgId: org.id,
        channelId: dm.id,
        author: { type: "agent", agentId: agent.id, runId: item.runId ?? "", hop: 1 },
        body: "Did it ship?",
      });
      const started = await db.transaction((tx) => startOrJoinRun(tx, question, mate.id, "dm"));
      const theirs = started && "created" in started ? started.created : null;
      if (!theirs) throw new Error("no run");
      await db.insert(agentConsultations).values({
        orgId: org.id,
        askerRunId: item.runId ?? "",
        askerAgentId: agent.id,
        targetAgentId: mate.id,
        channelId: dm.id,
        messageId: question.id,
        targetRunId: theirs.id,
        waitId: crypto.randomUUID(),
        question: "Did it ship?",
        chain: [],
        expiresAt: new Date(Date.now() + 3_600_000),
      });
      await db.insert(approvals).values({
        orgId: org.id,
        agentId: mate.id,
        runId: theirs.id,
        channelId: dm.id,
        threadRootId: theirs.threadRootId,
        toolUseId: "tu_theirs",
        tool: "read_wiki_page",
        scope: "wiki:read",
        params: {},
        actionHash: "hash",
        title: "Read a page",
        expiresAt: new Date(Date.now() + 3_600_000),
      } as never);
      if (over)
        await db
          .update(agentRuns)
          .set({ status: "done" })
          .where(eq(agentRuns.id, item.runId ?? ""));
      await spam(item);
      await spam(item, false);
      expect(await asked()).toEqual([]);
      expect((await asked("canceled")).map((a) => a.runId)).toEqual([theirs.id]);
      await w.drain();
      expect(await runOf(theirs.id)).toMatchObject(CUT);
      expect(await answersTo(item)).toEqual([1]);
      setAgentMailServer(null);
      await w.f.close();
    }
    w = undefined as unknown as MailWorld;
  });
});

describe("two emails of one run, the first answered", () => {
  /** `notes`: the follow-ups it set, all about the second. `wake` brings one back, and gives the run it woke. */
  async function firstAnswered(level: ApprovalsLevel, member = false) {
    await world(level, { toolSources: [createFollowUpToolSource({})] });
    const from = member ? w.f.owner.email : "rui@example.net";
    const first = await w.arrives({ from });
    const second = await w.arrives({ from, threadId: first.threadId, text: "And on Sunday?" });
    expect(second.item.runId).toBe(first.item.runId);
    const ctx = await w.contextOf(first.item.runId);
    expect(await w.call(ctx, "mail_own_reply", answer(first.item.id).input)).toMatchObject({ asked: false });
    const later = async (about: string) => {
      const set = await w.call(ctx, "follow_up", { minutes: 30, note: `Look at ${about}.`, about });
      expect(set).toMatchObject({ asked: false, isError: false });
    };
    const wake = async (about: string) => {
      const before = (await runs()).map((r) => r.id);
      const lines = await w.f.db.select().from(messages).where(eq(messages.authorType, "agent"));
      await wakeFollowUp(deps(), w.f.org.id, lines.find((l) => l.body.includes(about))?.id ?? "");
      return (await runs()).find((r) => !before.includes(r.id));
    };
    /** `unread`: it ended without its second email read, and nobody has handed that on yet. */
    const ends = (unread = false) =>
      w.f.db.update(agentRuns).set({ status: "done", ...(unread ? {} : { pendingMessageIds: [] }) });
    return { both: [first.item, second.item] as const, later, wake, ends };
  }

  test("the second is answered anew when the move ended the follow-up that was about it", async () => {
    const { both, later, wake, ends } = await firstAnswered("risky");
    await later("Sunday");
    await ends();
    const woken = await wake("Sunday");
    await spam(both[0]);
    await spam(both[0], false);
    await w.drain();
    expect(await runOf(woken?.id)).toMatchObject(CUT);
    expect(await answersTo(...both)).toEqual([1, 1]);
  });

  test("a follow-up of the ended run doesn't answer the second again after the run that took it", async () => {
    const { both, later, wake } = await firstAnswered("never", true);
    await later("Sunday");
    await spam(both[0]);
    await spam(both[0], false);
    await w.drain();
    expect(await answersTo(...both)).toEqual([1, 1]);
    const turns = w.f.provider.calls.length;
    const woken = await wake("Sunday");
    await w.drain();
    expect(await runOf(woken?.id)).toMatchObject(CUT);
    expect(w.f.provider.calls).toHaveLength(turns);
  });

  test("nor does the other one of two follow-ups, the first woken while they were in Spam", async () => {
    const { both, later, wake, ends } = await firstAnswered("risky");
    await later("Sunday");
    await later("Monday");
    await ends();
    await spam(both[0]);
    await wake("Sunday");
    await w.drain();
    await spam(both[0], false);
    await w.drain();
    expect(await answersTo(...both)).toEqual([1, 1]);
    const turns = w.f.provider.calls.length;
    const woken = await wake("Monday");
    await w.drain();
    expect(await runOf(woken?.id)).toMatchObject(CUT);
    expect(w.f.provider.calls).toHaveLength(turns);
  });

  test("only the second is, there and back twice before the ended run took its turn", async () => {
    const { both } = await firstAnswered("risky");
    for (const on of [true, false, true, false]) await spam(both[0], on);
    expect(await itemOf(both[0])).toMatchObject({ state: "received", runId: both[0].runId });
    await w.drain();
    expect(await answersTo(...both)).toEqual([1, 1]);
  });

  test("one let out alone is not answered again, nor either of them on a second move", async () => {
    const { both } = await firstAnswered("risky");
    await spam(both[0]);
    await BACK["not spam"](both[0]);
    await w.drain();
    expect(await runs()).toHaveLength(1);
    await BACK["not spam"](both[1]);
    await w.drain();
    expect(await answersTo(...both)).toEqual([1, 1]);
    await spam(both[0]);
    await spam(both[0], false);
    await w.drain();
    expect(await runs()).toHaveLength(2);
  });

  test("the second, never read by the run before it ended, is answered once it is back", async () => {
    const { both, ends } = await firstAnswered("risky");
    await ends(true);
    await spam(both[0]);
    await sweepEndedInboxes(deps(), { graceMs: -1000 });
    await spam(both[0], false);
    await w.drain();
    expect(await answersTo(...both)).toEqual([1, 1]);
    expect(await runs()).toHaveLength(2);
  });

  for (const when of ["once it left the ended run's inbox", "once the messages to hand on were read"])
    test(`the move ${when}, before another run has it: it is answered once it is back`, async () => {
      const { both, ends } = await firstAnswered("risky");
      await ends(true);
      let transactions = 0;
      const move = () => spam(both[0]);
      const db = new Proxy(w.f.db, {
        get(target, key) {
          const own = Reflect.get(target, key);
          if (key !== "transaction") return typeof own === "function" ? own.bind(target) : own;
          return async (work: never) => {
            transactions += 1;
            // The first takes the messages out of the inbox, the second gives them to a run.
            if (transactions === 2 && when.startsWith("once the")) await move();
            const done = await target.transaction(work);
            if (transactions === 1 && when.startsWith("once it")) await move();
            return done;
          };
        },
      });
      const ended = await runOf(both[0].runId);
      if (!ended) throw new Error("no run");
      expect(await releaseInbox(db, w.f.pubsub, ended, { reason: "swept" })).toBeNull();
      expect(transactions).toBe(2);
      await w.drain();
      expect(await answersTo(...both)).toEqual([1, 0]);
      await spam(both[0], false);
      await w.drain();
      expect(await answersTo(...both)).toEqual([1, 1]);
    });
});

describe("one email with a first short answer", () => {
  test("the answer that waited for a yes is asked for anew, and a later email with its answer is left alone", async () => {
    await world("always");
    const { item, threadId } = await w.arrives();
    const { item: later } = await w.arrives({ threadId, text: "And on Sunday?" });
    const ctx = await w.contextOf(item.runId);
    const says = async (email_id: string, body: string) =>
      expect(await w.call(ctx, "mail_own_reply", { email_id, body })).toMatchObject({ asked: true });
    for (const [id, body] of [
      [item.id, "I'll check and write again."],
      [later.id, `Sure. ${later.id}`],
    ] as const) {
      await says(id, body);
      const [card] = await asked();
      await decideApproval(deps(), w.f.owner.id, w.f.org.id, card?.id ?? "", { decision: "approve", read: true });
      const approved = (await asked("approved")).find((a) => a.id === card?.id);
      if (approved) await w.f.tools?.executeApproved(ctx, approved);
    }
    expect(await answersTo(item, later)).toEqual([1, 1]);
    await says(item.id, "It ships on Monday.");
    await spam(item);
    await spam(item, false);
    expect(await itemOf(later)).toMatchObject({ state: "received", runId: item.runId });
    await w.drain();
    expect(await runOf(item.runId)).toMatchObject(CUT);
    expect((await asked()).map((a) => a.params.email_id)).toEqual([item.id]);
    await approveAll();
    expect(await answersTo(item, later)).toEqual([2, 1]);
  });

  test("a run still at work on the rest is followed by one that knows what was sent", async () => {
    await world("risky");
    const { item } = await w.arrives();
    const ctx = await w.contextOf(item.runId);
    await w.call(ctx, "mail_own_reply", { email_id: item.id, body: "I'll check and write again." });
    await spam(item);
    await spam(item, false);
    await w.drain();
    expect(JSON.stringify(w.f.provider.calls)).toContain("I'll check and write again.");
    expect(await answersTo(item)).toEqual([2]);
  });

  test("one the mail service hasn't taken yet waits in Spam with its email, and is the one answer after it", async () => {
    await world("risky");
    const { item } = await w.arrives();
    const ctx = await w.contextOf(item.runId);
    w.ms.next("/reply", "unreachable");
    await w.call(ctx, "mail_own_reply", answer(item.id).input);
    await spam(item);
    await w.drain();
    const soon = new Date(Date.now() + 180_000);
    expect(await finishSends(w.f.db, soon)).toBe(0);
    expect(w.ms.sent).toEqual([]);
    await spam(item, false);
    await w.drain();
    expect(await finishSends(w.f.db, soon)).toBe(1);
    expect(await answersTo(item)).toEqual([1]);
    expect(await runs()).toHaveLength(1);
  });
});

describe("a step at work when the email moves", () => {
  /** What the step does between its calls: the web search of its turn. */
  let meanwhile = async () => {};
  const tool = (name: string, scope: string, execute: () => Promise<{ content: string }>) => ({
    name,
    description: name,
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    scope,
    execute,
  });
  const STEPS = {
    name: "steps",
    tools: async () => [
      tool("web_search", "", async () => {
        await meanwhile();
        return { content: "Nothing." };
      }),
      tool("read_wiki_page", "wiki:read", async () => ({ content: "The spring price is forty." })),
    ],
  };
  /** Its first turn: these calls, one after the other. Any other answers what it is given. */
  async function turnOf(level: ApprovalsLevel, uses: (email: string) => { name: string; input: object }[]) {
    await world(level, {
      toolSources: [STEPS],
      reply: (request, call) => {
        const id = /Email id: ([0-9a-f-]{36})/.exec(calls(request))?.[1] ?? "";
        return call === 1
          ? {
              chunks: [],
              toolUses: uses(id).map((use, n) => ({ id: `tu_${n}`, ...use, input: use.input as never })),
            }
          : answersAll(request);
      },
    });
    await w.f.db
      .insert(schema.agentScopes)
      .values({ orgId: w.f.org.id, agentId: w.f.agent.id, scope: "*" })
      .onConflictDoNothing();
    return (await w.arrives()).item;
  }
  const search = { name: "web_search", input: {} };
  const look = { name: "read_wiki_page", input: { why: WHY } };

  test("it asks nobody anything after it, and answers nothing, the email back or not", async () => {
    for (const back of [false, true]) {
      const item = await turnOf("risky", (id) => [search, look, { name: "mail_own_reply", input: answer(id).input }]);
      meanwhile = async () => {
        await spam(item);
        if (back) await spam(item, false);
      };
      await w.drain();
      expect(await w.f.db.select().from(approvals)).toEqual([]);
      expect(await runOf(item.runId)).toMatchObject(CUT);
      const steps = await w.f.db
        .select()
        .from(schema.agentRunSteps)
        .where(sql`${schema.agentRunSteps.runId} = ${item.runId} and ${schema.agentRunSteps.kind} = 'tool_result'`);
      const said = steps.map((s) => s.data as { name: string; content: string });
      expect(said.find((s) => s.name === "read_wiki_page")?.content).toContain("moved to Spam");
      expect(said.find((s) => s.name === "mail_own_reply")?.content).toContain(
        back ? "moved to Spam" : "no such email",
      );
      expect(await answersTo(item)).toEqual([back ? 1 : 0]);
      if (!back) await spam(item, false);
      await w.drain();
      expect(await answersTo(item)).toEqual([1]);
      setAgentMailServer(null);
      await w.f.close();
    }
    w = undefined as unknown as MailWorld;
  });

  test("what it asked just before is taken back, and no card of it is ever posted", async () => {
    const item = await turnOf("always", (id) => [{ name: "mail_own_reply", input: answer(id).input }, search]);
    meanwhile = async () => void (await spam(item));
    await w.drain();
    expect((await asked("canceled")).map((a) => [a.runId, a.messageId])).toEqual([[item.runId, null]]);
    expect(await asked()).toEqual([]);
    expect(await w.f.db.select().from(messages).where(sql`${messages.meta} ? 'approvalId'`)).toEqual([]);
    expect(await runOf(item.runId)).toMatchObject(CUT);
    await spam(item, false);
    await w.drain();
    await approveAll();
    expect(await answersTo(item)).toEqual([1]);
  });

  test("a computer's turn that asks after it posts no card, and what was asked is taken back", async () => {
    await world("always");
    const { item } = await w.arrives();
    await w.drain();
    const [card] = await asked();
    await w.f.db.update(agentRuns).set({ status: "running", transcript: { messages: [], postedCount: 0 } });
    const run = await runOf(item.runId);
    if (!run || !card) throw new Error("no request");
    await spam(item);
    await w.f.db.update(approvals).set({ status: "pending" });
    const before = await w.f.db.select().from(messages);
    const result = await suspendRunForTool(
      deps() as never,
      run,
      { id: "tu_late", name: "mail_own_reply" },
      { type: "approval", approval: { ...card, toolUseId: "tu_late" } },
    );
    expect(result).toMatchObject({ isError: true });
    expect(await asked()).toEqual([]);
    expect(await w.f.db.select().from(messages)).toHaveLength(before.length);
    expect(await runOf(item.runId)).toMatchObject({ status: "running" });
  });

  test("a reply it still held back is not posted as it ends", async () => {
    await world("always");
    const { item } = await w.arrives();
    await w.drain();
    await w.f.db
      .update(agentRuns)
      .set({ transcript: sql`${agentRuns.transcript} || '{"held":"I wrote back to them."}'::jsonb` });
    await spam(item);
    await w.drain();
    expect(await runOf(item.runId)).toMatchObject(CUT);
    expect(JSON.stringify(await w.f.db.select().from(messages))).not.toContain("I wrote back to them.");
  });

  test("a chat's request to answer it goes nowhere once it is in Spam", async () => {
    await world("risky");
    const { item } = await w.arrives();
    await w.f.db.update(agentRuns).set({ status: "done" });
    const [plain] = await w.f.db.select().from(agentMailItems).where(eq(agentMailItems.id, item.id));
    const ctx: ToolContext = await w.contextOf(item.runId);
    await spam(item);
    const { sendOwnEmail } = await import("../src/agent-mail/send");
    // It read the email just before the move.
    const sent = await sendOwnEmail(
      w.f.db,
      { orgId: ctx.orgId, agentId: ctx.agentId, runId: ctx.runId, key: crypto.randomUUID() },
      {
        addressId: w.address.id,
        to: ["rui@example.net"],
        cc: [],
        bcc: [],
        subject: "Re: Hello",
        text: "Sure.",
        answers: plain ?? null,
      },
    );
    expect(sent).toMatchObject({ state: "refused" });
    expect(await answersTo(item)).toEqual([0]);
  });
});

test("an answer whose request was canceled reads as not answered", async () => {
  await world("always");
  const { item } = await w.arrives();
  await w.drain();
  const [card] = await asked();
  await w.f.db
    .update(approvals)
    .set({ status: "canceled" })
    .where(eq(approvals.id, card?.id ?? ""));
  await w.f.db.update(agentRuns).set({ status: "done" });
  const page = () => listAgentEmail(w.f.db, w.f.owner.id, w.f.org.id, w.f.agent.id);
  expect((await page()).threads[0]).toMatchObject({ id: item.threadId, state: "not_answered", reason: "canceled" });
  // Not one that a newer request took the place of.
  await w.f.db.update(approvals).set({ supersededById: crypto.randomUUID() });
  expect((await page()).threads[0]).toMatchObject({ state: null });
});
