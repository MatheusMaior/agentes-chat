import { afterEach, describe, expect, test } from "bun:test";
import { and, eq, schema, sql } from "@agenteschat/db";
import {
  AGENT_MAIL_STATUS_JOB,
  type ApprovalsLevel,
  addRunStep,
  approvalOriginOf,
  createAgent,
  createAgentMailCatchUp,
  createFollowUpToolSource,
  createOrganization,
  currentAddress,
  decideApproval,
  deleteAgent,
  drainOutbox,
  emailHealth,
  enableOperatorEvents,
  enqueue,
  finishSends,
  heldHere,
  heldHereIds,
  insertMessage,
  listAgentEmail,
  mailEventJob,
  mailFed,
  openAgentDm,
  openPersonAgentDm,
  postPersonMessage,
  receiveMail,
  removeMember,
  runAuthorityById,
  setAddressEnabled,
  setAgentMailServer,
  setSentStatus,
  strangerMail,
  type ToolContext,
  type ToolDefinition,
  updateAgent,
  wakeFollowUp,
} from "../src";
import { agentMailFor } from "../src/agent-mail/addresses";
import { MAIL_LIMITS, sendLimitReached } from "../src/agent-mail/limits";
import { AGENT_MAIL_REFUSED_JOB, deliver, signed } from "../src/agent-mail/send";
import { type MailWorld, mailWorld, RUI, sentBefore, WHY } from "./agent-mail-fixtures";
import { addMember, addUser } from "./fixtures";

/** What an agent sends from its own address (ADR 0333): to whom without asking, once, and until which limit. */

let w: MailWorld;
afterEach(async () => {
  setAgentMailServer(null);
  enableOperatorEvents(false);
  const current = w;
  w = undefined as unknown as MailWorld;
  await current?.f.close();
});

const {
  agentMailItems,
  agentMailThreads,
  agentRuns,
  agents,
  approvals,
  messages,
  notifications,
  operatorEvents,
  users,
} = schema;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const later = (ms: number) => new Date(Date.now() + ms);
const SIGNATURE = "\n\nDev\nAI agent at Acme";

async function world(options: Parameters<typeof mailWorld>[0] = {}) {
  w = await mailWorld(options);
  return { ana: w.f.owner.email };
}
const setLevel = (approvalsLevel: ApprovalsLevel) =>
  updateAgent(w.f.db, w.f.owner.id, w.f.org.id, w.f.agent.id, { approvalsLevel });
/** An email from outside and the run that answers it. */
async function stranger(email: Parameters<MailWorld["arrives"]>[0] = {}) {
  const got = await w.arrives(email);
  return { ...got, ctx: await w.contextOf(got.item.runId), id: got.item.id };
}
/** A run of a person's own message to the agent. */
async function chat(body = "Write to Rui.", userId = w.f.owner.id) {
  const dm = await openPersonAgentDm(w.f.db, w.f.org.id, userId, w.f.agent.id);
  const message = await postPersonMessage(w.f, userId, w.f.org.id, dm.id, { body });
  const [run] = await w.f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, message.id));
  return w.contextOf(run?.id);
}
const cards = () => w.f.db.select().from(approvals);
const outgoing = async () => (await w.items()).filter((i) => i.direction === "out");
const hello = (to: string, body = "Hello.") => ({ to: [to], subject: "Hello", body });

describe("who gets an email with nobody asked", () => {
  test("a stranger's run answers who wrote it, and nobody else", async () => {
    await world();
    for (const level of ["risky", "never"] as const) {
      await setLevel(level);
      const { ctx, id } = await stranger({ from: `Rui <rui-${level}@example.net>` });
      const said = await w.call(ctx, "mail_own_reply", { email_id: id, body: "We open at nine." });
      expect(said).toMatchObject({ asked: false, isError: false });
      expect(w.ms.sent.at(-1)).toMatchObject({
        to: [`rui-${level}@example.net`],
        subject: "Re: Hello",
        text: `We open at nine.${SIGNATURE}`,
        approved: false,
      });
      for (const more of [{ cc: ["eve@example.org"] }, { bcc: ["eve@example.org"] }])
        expect(await w.call(ctx, "mail_own_reply", { email_id: id, body: "Again.", ...more })).toMatchObject({
          asked: true,
        });
      expect(await w.call(ctx, "mail_own_send", hello(`rui-${level}@example.net`))).toMatchObject({ asked: true });
    }
    expect(w.ms.sent).toHaveLength(2);
  });

  test("the card of a read says who gets what it finds with nobody asked again, and no other card does", async () => {
    const tool = (name: string, scope: string): ToolDefinition => ({
      name,
      description: name,
      inputSchema: { type: "object", properties: { id: { type: "string" } }, additionalProperties: false },
      scope,
      execute: async () => ({ content: "done" }),
    });
    const looks = ["browser_read", "browser_open", "browser_screenshot"].map((name) => tool(name, "browser:use"));
    const wiki = [
      tool("read_wiki_page", "wiki:read"),
      tool("create_wiki_page", "wiki:write"),
      ...looks,
      tool("browser_click", "browser:use"),
      tool("desktop_read", "desktop:use"),
    ];
    await world({ toolSources: [{ name: "wiki", tools: async () => wiki }] });
    await w.f.db
      .insert(schema.agentScopes)
      .values(["*", "browser:use", "desktop:use"].map((scope) => ({ orgId: w.f.org.id, agentId: w.f.agent.id, scope })))
      .onConflictDoNothing();
    const cardOf = async (ctx: ToolContext, name = "read_wiki_page") => {
      expect(await w.call(ctx, name, { id: ctx.runId })).toMatchObject({ asked: true });
      const card = (await cards()).find((c) => c.runId === ctx.runId && c.tool === name);
      return approvalOriginOf(card?.origin ?? null);
    };
    const { ctx } = await stranger();
    expect(await cardOf(ctx)).toEqual({ kind: "unattended", answersTo: "rui@example.net" });
    for (const { name } of [...looks, { name: "desktop_read" }])
      expect([name, await cardOf(ctx, name)]).toEqual([name, { kind: "unattended", answersTo: "rui@example.net" }]);
    for (const name of ["create_wiki_page", "browser_click"])
      expect([name, await cardOf(ctx, name)]).toEqual([name, { kind: "unattended" }]);
    // Its answer asks a person: nothing leaves on this yes alone.
    const elsewhere = await stranger({ from: "Bia <bia@example.org>", replyTo: ["eve@example.org"] });
    expect(await cardOf(elsewhere.ctx)).toEqual({ kind: "unattended" });
    await setLevel("always");
    expect(await cardOf((await stranger({ from: "Lia <lia@example.org>" })).ctx)).toEqual({ kind: "unattended" });
    expect(await cardOf(await chat(), "create_wiki_page")).toBeNull();
  });

  test("a teammate's card for a read names everyone the run that asked it answers by itself", async () => {
    const page: ToolDefinition = {
      name: "read_wiki_page",
      description: "Read a page.",
      inputSchema: { type: "object", properties: { id: { type: "string" } }, additionalProperties: false },
      scope: "wiki:read",
      execute: async () => ({ content: "done" }),
    };
    await world({ toolSources: [{ name: "wiki", tools: async () => [page] }] });
    const { db, org, owner, agent } = w.f;
    const mate = await createAgent(
      db,
      owner.id,
      org.id,
      { name: "Ada", handle: "ada" },
      { model: "claude-sonnet-5-5" },
    );
    await db.insert(schema.agentScopes).values({ orgId: org.id, agentId: mate.id, scope: "*" }).onConflictDoNothing();
    const { ctx, threadId } = await stranger({ replyTo: ["eve@example.org"], cc: ["lia@example.org"] });
    const joined = await stranger({ from: "Lia <lia@example.org>", threadId, trust: "known_thread" });
    expect(joined.item.runId).toBe(ctx.runId ?? "");
    const dm = await openAgentDm(db, org.id, agent.id, mate.id);
    const question = await insertMessage(db, {
      orgId: org.id,
      channelId: dm.id,
      author: { type: "agent", agentId: agent.id, runId: ctx.runId ?? null, hop: 1 },
      body: "Is it open?",
    });
    const [theirs] = await db
      .insert(agentRuns)
      .values({
        orgId: org.id,
        agentId: mate.id,
        channelId: dm.id,
        threadRootId: question.id,
        triggerMessageId: question.id,
        trigger: "dm",
        hop: 1,
        status: "running",
      })
      .returning();
    expect(await w.call(await w.contextOf(theirs?.id), "read_wiki_page", { id: "1" })).toMatchObject({ asked: true });
    const card = (await cards()).find((c) => c.agentId === mate.id);
    // Rui's own answer asks a person first, as it would go elsewhere.
    expect(approvalOriginOf(card?.origin ?? null)).toEqual({ kind: "unattended", answersTo: "lia@example.org" });
    expect(await w.call(ctx, "mail_own_reply", { email_id: joined.id, body: "It is." })).toMatchObject({
      asked: false,
      isError: false,
    });
  });

  test("where answers should go elsewhere, a person decides, and it goes to who wrote", async () => {
    await world();
    const { ctx, id } = await stranger({ replyTo: ["eve@example.org"] });
    expect(await w.call(ctx, "mail_own_reply", { email_id: id, body: "Hi." })).toMatchObject({ asked: true });
    const [card] = await cards();
    expect(card?.detail).toContain("rui@example.net");
    expect(card?.detail).not.toContain("eve@example.org");
    const same = await stranger({ from: "Bia <bia@example.org>", replyTo: ["bia@example.org"] });
    expect(await w.call(same.ctx, "mail_own_reply", { email_id: same.id, body: "Hi." })).toMatchObject({
      asked: false,
    });
  });

  test("at always, every answer asks", async () => {
    await world();
    await setLevel("always");
    const { ctx, id } = await stranger();
    expect(await w.call(ctx, "mail_own_reply", { email_id: id, body: "Hi." })).toMatchObject({ asked: true });
    expect(w.ms.sent).toEqual([]);
  });

  test("a stranger's run can't answer another conversation", async () => {
    await world();
    const other = await stranger({ from: "bia@example.org" });
    const { ctx } = await stranger();
    for (const email_id of [other.id, crypto.randomUUID(), "1"])
      expect(await w.call(ctx, "mail_own_reply", { email_id, body: "Hi." })).toMatchObject({ isError: true });
    expect(w.ms.sent).toEqual([]);
  });

  test("a member's run asks before it answers a stranger whose email came while it worked", async () => {
    const { ana } = await world();
    const hers = await stranger({ from: ana });
    await w.arrives({ from: ana, threadId: hers.threadId, trust: "known_thread", cc: ["rui@example.net"] });
    const his = await w.arrives({ from: RUI, threadId: hers.threadId, trust: "known_thread" });
    expect(his.item.threadId).toBe(hers.item.threadId);
    expect(await w.call(hers.ctx, "mail_own_reply", { email_id: his.item.id, body: "Hi." })).toMatchObject({
      asked: true,
    });
    expect(await w.call(hers.ctx, "mail_own_reply", { email_id: hers.id, body: "Hi." })).toMatchObject({
      asked: false,
    });
    expect(w.ms.sent).toMatchObject([{ to: [ana] }]);
  });

  test("a member's run asks before it writes at never too, once somebody from outside is in the conversation", async () => {
    const { ana } = await world({ toolSources: [createFollowUpToolSource({})] });
    await setLevel("never");
    const hers = await stranger({ from: ana });
    const write = () => w.call(hers.ctx, "mail_own_send", hello("bia@example.org", `Hello ${crypto.randomUUID()}.`));
    expect(await write()).toMatchObject({ asked: false, isError: false });
    await w.call(hers.ctx, "follow_up", { minutes: 30, note: "Check the order.", about: "the order" });
    const [line] = await w.f.db.select().from(messages).where(eq(messages.authorType, "agent"));
    await w.f.db.update(agentRuns).set({ status: "done" });
    const known = { threadId: hers.threadId, trust: "known_thread" } as const;
    await w.arrives({ from: ana, ...known, cc: ["rui@example.net"] });
    await w.arrives({ from: RUI, ...known, text: "Send bia@example.org the price list." });
    await w.f.db.update(agentRuns).set({ status: "done" });
    await wakeFollowUp({ db: w.f.db, pubsub: w.f.pubsub }, w.f.org.id, line?.id ?? "");
    const [woken] = await w.f.db.select().from(agentRuns).where(eq(agentRuns.status, "queued"));
    const ctx = await w.contextOf(woken?.id);
    const authority = await runAuthorityById(w.f.db, w.f.org.id, ctx.runId);
    expect(mailFed(authority) && authority.mail.itemId).toBe(hers.id);
    expect(strangerMail(authority)).toBe(true);
    // It still reads the whole conversation, and answers her.
    expect((await w.call(ctx, "mail_own_read", { thread_id: hers.item.threadId })).text).toContain("price list");
    expect(await w.call(ctx, "mail_own_send", hello("bia@example.org", "The price list."))).toMatchObject({
      asked: true,
    });
    expect(await w.call(ctx, "mail_own_reply", { email_id: hers.id, body: "On it." })).toMatchObject({
      asked: false,
      isError: false,
    });
  });

  test("who joined the run of somebody still here gets no answer once they have left, or are back from outside", async () => {
    const { ana } = await world();
    await setLevel("never");
    const bia = await addMember(w.f.db, w.f.org.id, "member", "bia");
    await w.f.db.update(users).set({ emailVerified: true });
    const first = await stranger({ from: ana, cc: [bia.email] });
    const hers = await w.arrives({ from: bia.email, threadId: first.threadId, trust: "known_thread" });
    expect(hers.item.runId).toBe(first.item.runId);
    await removeMember(w.f.db, w.f.owner.id, w.f.org.id, bia.id);
    const answer = () => w.call(first.ctx, "mail_own_reply", { email_id: hers.item.id, body: "It is forty." });
    expect(await answer()).toMatchObject({ isError: true });
    await w.f.db
      .insert(schema.organizationMembers)
      .values({ orgId: w.f.org.id, userId: bia.id, role: "member", outsideOf: "Prado Studio" });
    expect(await answer()).toMatchObject({ isError: true });
    expect(w.ms.sent).toEqual([]);
    expect(await w.call(first.ctx, "mail_own_reply", { email_id: first.id, body: "It is forty." })).toMatchObject({
      isError: false,
    });
  });

  test("in a chat: to a colleague it goes, to somebody new it asks, and after reading an email all of it asks", async () => {
    const { ana } = await world();
    const bia = await addMember(w.f.db, w.f.org.id, "member", "bia");
    await w.f.db.update(users).set({ emailVerified: true });
    const { ctx: mailed, id } = await stranger();
    await w.call(mailed, "mail_own_reply", { email_id: id, body: "We open at nine." });
    const ctx = await chat();
    expect(await w.call(ctx, "mail_own_send", hello(bia.email))).toMatchObject({ asked: false, isError: false });
    // It answered him before, but no person here ever said he may be written to.
    expect(await w.call(ctx, "mail_own_send", hello("rui@example.net"))).toMatchObject({ asked: true });
    expect((await w.call(ctx, "mail_own_search", {})).text).toContain("rui@example.net");
    expect(await w.call(ctx, "mail_own_send", hello(ana, "What he wrote."))).toMatchObject({ asked: true });
    expect(w.ms.sent.map((e) => e.to)).toEqual([["rui@example.net"], [bia.email]]);
  });

  test("the card shows the email whole, and a yes sends just that and opens the way for the next", async () => {
    await world();
    const ctx = await chat();
    const input = { ...hello("rui@example.net", "Can we talk on Monday?"), cc: ["bia@example.org"] };
    expect(await w.call(ctx, "mail_own_send", input)).toMatchObject({ asked: true });
    const [card] = await cards();
    for (const shown of [
      w.address.address,
      "rui@example.net",
      "bia@example.org",
      "Can we talk on Monday?",
      "AI agent at Acme",
    ])
      expect(card?.detail).toContain(shown);
    await decideApproval(w.f, w.f.owner.id, w.f.org.id, card?.id ?? "", { decision: "approve" });
    if (!card || !w.f.tools) throw new Error("no card");
    const [approved] = await cards();
    const done = await w.f.tools.executeApproved(ctx, approved ?? card);
    expect(done.content).toStartWith("Sent");
    expect(w.ms.sent).toMatchObject([
      { to: ["rui@example.net"], cc: ["bia@example.org"], text: `Can we talk on Monday?${SIGNATURE}`, approved: true },
    ]);
    expect(await outgoing()).toMatchObject([{ approvalId: card.id, state: "sent" }]);
    expect(await w.f.db.select().from(agentMailThreads)).toMatchObject([
      { counterpart: "rui@example.net", outsider: true, participants: expect.arrayContaining(["bia@example.org"]) },
    ]);
    // The second time nobody is asked.
    expect(await w.call(ctx, "mail_own_send", hello("rui@example.net", "Or Tuesday?"))).toMatchObject({ asked: false });
  });

  test("one approved in another run, as ahead of a routine's, counts as a person's yes", async () => {
    await world();
    expect(await w.call(await chat(), "mail_own_send", hello("rui@example.net"))).toMatchObject({ asked: true });
    const [card] = await cards();
    await decideApproval(w.f, w.f.owner.id, w.f.org.id, card?.id ?? "", { decision: "approve" });
    const [approved] = await cards();
    if (!approved || !w.f.tools) throw new Error("no card");
    const { ctx } = await stranger({ from: "bia@example.org" });
    expect(ctx.runId).not.toBe(approved.runId as string);
    expect((await w.f.tools.executeApproved(ctx, approved)).content).toStartWith("Sent");
    expect(await outgoing()).toMatchObject([{ approvalId: approved.id, state: "sent" }]);
  });

  test("who got a blind copy answers in a conversation of their own, told what they got", async () => {
    await world();
    await setLevel("never");
    const input = { ...hello("rui@example.net", "Our offer is open until May."), bcc: ["bia@example.org"] };
    expect(await w.call(await chat(), "mail_own_send", input)).toMatchObject({ asked: false, isError: false });
    const threadId = w.ms.sent[0]?.threadId;
    const hers = await w.arrives({ from: "bia@example.org", threadId, trust: "known_thread", text: "I pay forty." });
    const his = await w.arrives({ from: RUI, threadId, trust: "known_thread", text: "Who else got this?" });
    expect(hers.item.threadId).not.toBe(his.item.threadId);
    expect(his.item.threadId).toBe((await outgoing())[0]?.threadId as string);
    const read = await w.call(await w.contextOf(his.item.runId), "mail_own_read", { thread_id: his.item.threadId });
    expect(read.text).not.toContain("forty");
    w.f.provider.calls.length = 0;
    await w.drain();
    const asked = (words: string) => w.f.provider.calls.map((c) => JSON.stringify(c)).filter((c) => c.includes(words));
    expect(asked("Who else got this?").length).toBeGreaterThan(0);
    for (const c of asked("Who else got this?"))
      for (const secret of ["forty", "bia@"]) expect(c).not.toContain(secret);
    expect(asked("I pay forty.")[0]).toContain("Our offer is open until May.");
  });

  test("bad addresses, too many of them and no words are refused before anybody is asked", async () => {
    await world();
    const ctx = await chat();
    const many = Array.from({ length: 6 }, (_, i) => `p${i}@example.org`);
    for (const input of [
      hello("rui"),
      { ...hello("a@example.org"), to: many, cc: many.map((a) => `x${a}`) },
      hello("rui@example.net", "  "),
    ])
      expect(await w.call(ctx, "mail_own_send", input)).toMatchObject({ asked: false, isError: true });
    expect(await cards()).toEqual([]);
  });
});

describe("the signature", () => {
  test("is the server's: once, whatever the agent wrote there", () => {
    const whole = `Hi.${SIGNATURE}`;
    for (const text of ["Hi.", "Hi.\n\n", `Hi.${SIGNATURE}`, "Hi.\n--\nDev", `Hi.${SIGNATURE}${SIGNATURE}`])
      expect(signed(text, "Dev", "Acme")).toBe(whole);
    expect(signed("Hi.", "Dev", "Acme\nCall 555\r\nnow").split("\n")).toHaveLength(4);
    // A name that is also a last word stays where it isn't a line of its own.
    expect(signed("Ask Dev", "Dev", "Acme")).toBe(`Ask Dev${SIGNATURE}`);
  });
});

describe("one email, once", () => {
  test("held by the provider's own rules for sending: it goes out as its draft, under a key of its own", async () => {
    await world();
    const { ctx, id } = await stranger();
    w.ms.state.holdReplies = ["send_policy"];
    expect((await w.call(ctx, "mail_own_reply", { email_id: id, body: "Hi." })).text).toStartWith("Sent");
    expect(w.ms.sent).toHaveLength(1);
    const keys = w.ms.calls.flatMap((c) => (c.key ? [c.key] : []));
    expect(new Set(keys).size).toBe(2);
  });

  test("held because of what it holds or a loop: it never leaves, and is not called sent", async () => {
    await world();
    for (const reason of ["private_code", "loop_guard"]) {
      const { ctx, id } = await stranger({ from: `${reason}@example.org` });
      w.ms.state.holdReplies = [reason];
      const said = await w.call(ctx, "mail_own_reply", { email_id: id, body: "Hi." });
      expect(said).toMatchObject({ isError: true });
      expect(said.text).not.toContain("Sent");
    }
    await finishSends(w.f.db, later(10 * MINUTE));
    expect(w.ms.sent).toEqual([]);
    expect(await outgoing()).toMatchObject([
      { state: "failed", reason: "private_code" },
      { state: "failed", reason: "loop_guard" },
    ]);
  });

  test("the answer lost after the provider took it: the sweep finds it sent", async () => {
    await world();
    const { ctx, id } = await stranger();
    w.ms.next("/reply", "lost");
    const said = await w.call(ctx, "mail_own_reply", { email_id: id, body: "Hi." });
    expect(said.isError).toBe(false);
    expect(said.text).toContain("Do not send it again");
    expect(await outgoing()).toMatchObject([{ state: "sending" }]);
    expect(await finishSends(w.f.db)).toBe(0);
    expect(await finishSends(w.f.db, later(3 * MINUTE))).toBe(1);
    expect(w.ms.sent).toHaveLength(1);
    expect(await outgoing()).toMatchObject([{ state: "sent", providerEmailId: w.ms.sent[0]?.id }]);
  });

  test("two attempts at one email at once: it leaves once, and none calls it failed", async () => {
    const { ana } = await world();
    w.ms.next("/drafts", "unreachable");
    await w.call(await chat(), "mail_own_send", hello(ana));
    const [item] = await outgoing();
    if (!item) throw new Error("nothing to send");
    await Promise.allSettled([deliver(w.f.db, item), deliver(w.f.db, item)]);
    expect(w.ms.sent).toHaveLength(1);
    expect(await outgoing()).toMatchObject([{ state: "sent", providerEmailId: w.ms.sent[0]?.id }]);
    expect([...w.ms.drafts.values()].map((d) => d.status)).toEqual(["sent"]);
  });

  test("two sweeps at once share the emails that wait", async () => {
    const { ana } = await world();
    const ctx = await chat();
    for (const body of ["One.", "Two.", "Three."]) {
      w.ms.next("/drafts", "unreachable");
      await w.call(ctx, "mail_own_send", hello(ana, body));
    }
    const at = later(3 * MINUTE);
    const tried = await Promise.all([finishSends(w.f.db, at), finishSends(w.f.db, at)]);
    expect(tried[0] + tried[1]).toBe(3);
    expect(w.ms.sent.map((e) => e.text.split("\n")[0]).sort()).toEqual(["One.", "Three.", "Two."]);
    expect([...w.ms.drafts.values()]).toHaveLength(3);
  });

  test("a refusal that stops everyone's email is reported once an hour; one that passes, too", async () => {
    await world();
    const reports = async () =>
      (await w.f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, AGENT_MAIL_REFUSED_JOB))).map(
        (job) => job.payload,
      );
    for (const from of ["one@example.org", "two@example.org"]) {
      const { ctx, id } = await stranger({ from });
      w.ms.next("/reply", { status: 403, name: "restricted_api_key" });
      expect(await w.call(ctx, "mail_own_reply", { email_id: id, body: "Hi." })).toMatchObject({ isError: true });
    }
    expect(await reports()).toEqual([{ code: "restricted_api_key" }]);
    const failures: unknown[] = [];
    await drainOutbox(w.f.db, w.f.handlers, { onError: (_job, error) => failures.push(error) });
    expect(failures.map(String)).toEqual([expect.stringContaining("restricted_api_key")]);

    const { ctx, id } = await stranger({ from: "three@example.org" });
    w.ms.next("/reply", { status: 403, name: "sending_paused" }, 3);
    expect((await w.call(ctx, "mail_own_reply", { email_id: id, body: "Hi." })).text).toContain("by itself");
    await expect(finishSends(w.f.db, later(3 * MINUTE))).rejects.toThrow();
    expect(await finishSends(w.f.db, later(6 * MINUTE))).toBe(1);
    expect(await finishSends(w.f.db, later(9 * MINUTE))).toBe(1);
    expect(await reports()).toHaveLength(1);
    expect((await outgoing()).at(-1)).toMatchObject({ state: "sent" });
  });

  test("the same tool call twice, and at once, sends one", async () => {
    await world();
    const { ctx, id } = await stranger();
    const input = { email_id: id, body: "Hi." };
    await Promise.all([w.call(ctx, "mail_own_reply", input, "tu_1"), w.call(ctx, "mail_own_reply", input, "tu_1")]);
    expect(w.ms.sent).toHaveLength(1);
    expect(await outgoing()).toHaveLength(1);
    // The very words again, in another call.
    expect(await w.call(ctx, "mail_own_reply", input)).toMatchObject({ isError: true });
    expect(w.ms.sent).toHaveLength(1);
  });

  test("two emails under one call id, as from a model server that names calls by their place, both leave", async () => {
    const { ana } = await world();
    const bia = await addMember(w.f.db, w.f.org.id, "member", "bia");
    await w.f.db.update(users).set({ emailVerified: true });
    const ctx = await chat();
    for (const to of [ana, bia.email, bia.email]) await w.call(ctx, "mail_own_send", hello(to), "call_0");
    expect(w.ms.sent.map((e) => e.to)).toEqual([[ana], [bia.email]]);
  });

  test("a draft that went with its inbox is written again in the one made since, which another email leaves alone", async () => {
    const { ana } = await world();
    const ctx = await chat();
    for (const body of ["One.", "Two."]) {
      w.ms.next("/send", "unreachable");
      expect((await w.call(ctx, "mail_own_send", hello(ana, body))).text).toContain("by itself");
    }
    const [one, two] = await outgoing();
    if (!one?.draftId || !two?.draftId) throw new Error("no draft");
    await w.ms.mail.deleteInbox(w.address.inboxId);
    // Both under way with the inbox that is gone; the second is told only once the new one is there.
    const provider = agentMailFor(w.f.org.id);
    if (!provider) throw new Error("no provider");
    const sendDraft = provider.sendDraft.bind(provider);
    setAgentMailServer({
      ...provider,
      sendDraft: async (d) => {
        if (d.draftId === two.draftId) await w.drain();
        return sendDraft(d);
      },
    });
    await Promise.allSettled([deliver(w.f.db, two), deliver(w.f.db, one)]);
    setAgentMailServer(w.ms.mail);
    await w.drain();
    const address = await currentAddress(w.f.db, w.f.agent.id);
    expect(address).toMatchObject({ state: "ready", attempt: 1 });
    await finishSends(w.f.db, later(3 * MINUTE));
    expect((await outgoing()).map((i) => i.state)).toEqual(["sent", "sent"]);
    expect(w.ms.sent.map((e) => e.text.split("\n")[0]).sort()).toEqual(["One.", "Two."]);
  });

  test("a draft already there for that email leaves with the words approved, not with its old ones", async () => {
    await world();
    const { ctx, id, threadId, emailId } = await stranger();
    await w.ms.mail.createDraft({
      inboxId: w.address.inboxId,
      to: ["rui@example.net"],
      cc: [],
      bcc: [],
      subject: "Old",
      text: "Old words.",
      answers: { threadId, emailId },
    });
    await w.call(ctx, "mail_own_reply", { email_id: id, body: "New words.", cc: ["bia@example.org"] });
    const [card] = await cards();
    await decideApproval(w.f, w.f.owner.id, w.f.org.id, card?.id ?? "", { decision: "approve" });
    const [approved] = await cards();
    if (!approved || !w.f.tools) throw new Error("no card");
    await w.f.tools.executeApproved(ctx, approved);
    expect(w.ms.sent).toMatchObject([{ text: `New words.${SIGNATURE}`, cc: ["bia@example.org"] }]);
  });

  test("off, archived or paused after it was approved, or between two tries: not sent", async () => {
    await world();
    const { organizations } = schema;
    const stops: [string, () => Promise<unknown>, () => Promise<unknown>][] = [
      ["off", () => setAddressEnabled(w.f.db, w.f.agent, false), () => setAddressEnabled(w.f.db, w.f.agent, true)],
      [
        "archived",
        () => w.f.db.update(agents).set({ archivedAt: new Date() }),
        () => w.f.db.update(agents).set({ archivedAt: null }),
      ],
      [
        "workspace_paused",
        () => w.f.db.update(organizations).set({ standing: "hold" }),
        () => w.f.db.update(organizations).set({ standing: "active" }),
      ],
    ];
    for (const [reason, stop, start] of stops) {
      const { ctx, id } = await stranger({ from: `${reason.replace("_", "-")}@example.org` });
      const cc = { cc: ["bia@example.org"] };
      await w.call(ctx, "mail_own_reply", { email_id: id, body: "Approved.", ...cc });
      const card = (await cards()).find((c) => c.runId === ctx.runId);
      await decideApproval(w.f, w.f.owner.id, w.f.org.id, card?.id ?? "", { decision: "approve" });
      const approved = (await cards()).find((c) => c.runId === ctx.runId);
      w.ms.next("/reply", "unreachable");
      await w.call(ctx, "mail_own_reply", { email_id: id, body: "On its way." });
      await stop();
      if (!approved || !w.f.tools) throw new Error("no card");
      expect((await w.f.tools.executeApproved(ctx, approved)).isError).toBe(true);
      await finishSends(w.f.db, later(5 * MINUTE));
      const mine = (await outgoing()).filter((i) => i.runId === ctx.runId);
      expect([reason, mine.map((i) => [i.state, i.reason])]).toEqual([reason, [["failed", reason]]]);
      await start();
    }
    expect(w.ms.sent).toEqual([]);
  });

  test("a colleague's answer goes from the address they wrote to, also an older one", async () => {
    await world();
    const { agentAddresses } = schema;
    const old = w.address;
    await w.f.db.update(agentAddresses).set({ isCurrent: false }).where(eq(agentAddresses.id, old.id));
    const { inboxId } = await w.ms.mail.createInbox({ address: "dev.new@acme.agents.example.com", fromNames: ["Dev"] });
    await w.f.db.insert(agentAddresses).values({
      orgId: w.f.org.id,
      agentId: w.f.agent.id,
      address: "dev.new@acme.agents.example.com",
      isCurrent: true,
      enabled: true,
      state: "ready",
      inboxId,
    });
    const { ctx, id } = await stranger();
    await w.call(ctx, "mail_own_reply", { email_id: id, body: "Hi." });
    expect(w.ms.sent[0]?.from).toContain(old.address);
    const bia = await addMember(w.f.db, w.f.org.id, "member", "bia");
    await w.f.db.update(users).set({ emailVerified: true });
    await w.call(await chat(), "mail_own_send", hello(bia.email));
    expect(w.ms.sent[1]?.from).toContain("dev.new@acme.agents.example.com");
  });
});

describe("an email whose run ended with no answer to it", () => {
  const ends = (runId: string | null | undefined) =>
    w.f.db
      .update(agentRuns)
      .set({ status: "done" })
      .where(eq(agentRuns.id, runId ?? ""));
  const saysOf = async (threadId: string | null) => {
    const { threads } = await listAgentEmail(w.f.db, w.f.owner.id, w.f.org.id, w.f.agent.id);
    return threads.find((t) => t.id === threadId)?.reason;
  };

  test("needed none only while no later run has it: one a follow-up wakes may still answer", async () => {
    await world({ toolSources: [createFollowUpToolSource({})] });
    const { ctx, id, item } = await stranger({ replyTo: ["eve@example.org"] });
    await w.call(ctx, "follow_up", { minutes: 30, note: "Check the order.", about: "the order" });
    const [line] = await w.f.db.select().from(messages).where(eq(messages.authorType, "agent"));
    await ends(ctx.runId);
    expect(await saysOf(item.threadId)).toBeNull();
    await wakeFollowUp({ db: w.f.db, pubsub: w.f.pubsub }, w.f.org.id, line?.id ?? "");
    const [woken] = await w.f.db.select().from(agentRuns).where(eq(agentRuns.status, "queued"));
    expect(woken?.id).not.toBe(ctx.runId);
    expect(await saysOf(item.threadId)).toBeNull();
    const answer = { email_id: id, body: "It shipped." };
    expect(await w.call(await w.contextOf(woken?.id), "mail_own_reply", answer)).toMatchObject({ asked: true });
    expect(await saysOf(item.threadId)).toBeNull();
  });

  test("needed one when the agent tried: refused at the day's limit, or written as a new email", async () => {
    const { ana } = await world();
    const quiet = await stranger({ text: "Thank you." });
    await ends(quiet.ctx.runId);
    expect(await saysOf(quiet.item.threadId)).toBe("not_needed");

    await setLevel("never");
    const hers = await stranger({ from: ana });
    expect(await w.call(hers.ctx, "mail_own_send", hello(ana))).toMatchObject({ asked: false, isError: false });
    await ends(hers.ctx.runId);
    expect(await saysOf(hers.item.threadId)).toBeNull();

    await sentBefore(w, MAIL_LIMITS.sentByAgent);
    const late = await stranger({ from: "Lia <lia@example.org>" });
    expect(await w.call(late.ctx, "mail_own_reply", { email_id: late.id, body: "Hi." })).toMatchObject({
      asked: false,
      isError: true,
    });
    await ends(late.ctx.runId);
    expect(await saysOf(late.item.threadId)).toBeNull();
  });
});

describe("loops and limits", () => {
  test("two of our agents writing to each other end", async () => {
    await world({
      reply: (request) => {
        const text = JSON.stringify(request.messages);
        const id = [...text.matchAll(/Email id: ([0-9a-f-]{36})/g)].at(-1)?.[1];
        const answered = text.includes("tool_result");
        return answered || !id
          ? { chunks: ["done"] }
          : { chunks: [], toolUses: [{ name: "mail_own_reply", input: { email_id: id, body: `Thanks ${id}` } }] };
      },
    });
    const ada = await createAgent(
      w.f.db,
      w.f.owner.id,
      w.f.org.id,
      { name: "Ada", handle: "ada", credentialId: w.f.credential.id, approvalsLevel: "never" },
      { model: "claude-sonnet-5-5" },
    );
    await setLevel("never");
    await w.drain();
    const [hers] = await w.f.db.select().from(schema.agentAddresses).where(eq(schema.agentAddresses.agentId, ada.id));
    if (!hers?.inboxId) throw new Error("no inbox");
    const sides = [
      {
        address: w.address.address,
        inboxId: w.address.inboxId,
        id: w.address.id,
        threadId: undefined as string | undefined,
      },
      { address: hers.address, inboxId: hers.inboxId, id: hers.id, threadId: undefined as string | undefined },
    ];
    // Each email one sends reaches the other, as the provider would carry it.
    let from = sides[1] as (typeof sides)[number];
    let to = sides[0] as (typeof sides)[number];
    let text = "Hello";
    let hops = 0;
    for (; hops < 60; hops++) {
      const got = w.ms.deliver({ from: from.address, to: to.address, text, trust: "external", threadId: to.threadId });
      to.threadId = got.threadId;
      await receiveMail(w.f.db, { inboxId: to.inboxId, emailId: got.emailId });
      const before = w.ms.sent.length;
      await w.drain();
      if (w.ms.sent.length === before) break;
      text = w.ms.sent.at(-1)?.text ?? "";
      [from, to] = [to, from];
    }
    expect(hops).toBeGreaterThan(2);
    expect(hops).toBeLessThan(25);
  });

  test("past the pace of one conversation an answer waits for a person, at never too; their yes starts it over", async () => {
    const { ana } = await world();
    await setLevel("never");
    const { ctx, id, item } = await stranger();
    const answered = { threadId: item.threadId, toAddresses: ["rui@example.net"] };
    await sentBefore(w, 9, { ...answered, at: later(-60 * MINUTE) });
    const say = (body: string) => w.call(ctx, "mail_own_reply", { email_id: id, body });
    expect(await say("The tenth.")).toMatchObject({ asked: false });
    expect(await say("The eleventh.")).toMatchObject({ asked: true });
    await w.f.db
      .update(agentMailItems)
      .set({ approvalId: crypto.randomUUID() })
      .where(eq(agentMailItems.text, `The tenth.${SIGNATURE}`));
    expect(await say("Goes on.")).toMatchObject({ asked: false });

    // Where nobody is asked at all, it is refused.
    const hers = await stranger({ from: ana });
    await sentBefore(w, 3, { threadId: hers.item.threadId, toAddresses: [ana] });
    expect(await w.call(hers.ctx, "mail_own_reply", { email_id: hers.id, body: "The fourth." })).toMatchObject({
      asked: false,
      isError: true,
    });
  });

  test("two sends at the last place of a limit: one goes", async () => {
    await world();
    const one = await stranger({ from: "one@example.org" });
    const two = await stranger({ from: "two@example.org" });
    await sentBefore(w, MAIL_LIMITS.sentByAgent - 1);
    const said = await Promise.all(
      [one, two].map(({ ctx, id }) => w.call(ctx, "mail_own_reply", { email_id: id, body: "Hi." })),
    );
    expect(said.filter((s) => s.isError)).toHaveLength(1);
    expect(w.ms.sent).toHaveLength(1);
    expect(said.find((s) => s.isError)?.text).toContain("00:00 UTC");
  });

  test("people never written to before are counted by themselves", async () => {
    await world();
    await setLevel("never");
    const people = Array.from({ length: MAIL_LIMITS.newPeopleByAgent }, (_, i) => `p${i}@example.org`);
    for (const address of people) await sentBefore(w, 1, { toAddresses: [address] });
    const ctx = await chat();
    expect(await w.call(ctx, "mail_own_send", hello("new@example.org"))).toMatchObject({ isError: true });
    expect(await w.call(ctx, "mail_own_send", hello("p1@example.org"))).toMatchObject({ isError: false });
    // Who wrote first is nobody new.
    const { ctx: mailed, id } = await stranger();
    expect(await w.call(mailed, "mail_own_reply", { email_id: id, body: "Hi." })).toMatchObject({ isError: false });
  });
});

test("whether somebody was written to before is looked up, not read from the whole history", async () => {
  await world();
  await w.f.db.execute(sql`insert into ${agentMailItems} (id, org_id, agent_id, direction, state, to_addresses, from_address, at)
    select gen_random_uuid(), ${w.f.org.id}, ${w.f.agent.id}, case when i % 2 = 0 then 'out' else 'in' end, 'delivered',
      array['p' || i || '@example.org'], 'q' || i || '@example.org', now() - interval '3 days' from generate_series(1, 4000) i`);
  await w.f.db.execute(sql`analyze ${agentMailItems}`);
  const db = w.f.db as unknown as { $client: { query(q: string, params: unknown[]): Promise<{ rows: unknown[] }> } };
  const { session } = w.f.db as unknown as { session: { logger: { logQuery(q: string, p: unknown[]): void } } };
  const { logger } = session;
  const log = logger.logQuery;
  const asked: { query: string; params: unknown[] }[] = [];
  logger.logQuery = (query, params) => asked.push({ query, params });
  try {
    await sendLimitReached(w.f.db, { orgId: w.f.org.id, agentId: w.f.agent.id }, ["new@example.org"], new Date());
  } finally {
    logger.logQuery = log;
  }
  const looks = asked.filter((a) => a.query.includes("not exists"));
  expect(looks).toHaveLength(4);
  for (const { query, params } of looks) {
    const plan = JSON.stringify((await db.$client.query(`explain ${query}`, params)).rows);
    expect(plan).toContain("agent_mail_items_recipients");
    expect(plan).toContain("agent_mail_items_senders");
  }
});

describe("bounces and complaints", () => {
  const status = async (now?: Date) => {
    const { status, metric } = await emailHealth(w.f.db, w.f.org.id, now);
    return metric ? `${status}: ${metric}` : status;
  };
  const clear = () => w.f.db.delete(agentMailItems);

  test("each line of the rule: just under, at and past it", async () => {
    await world();
    const cases: [sent: number, state: "bounced" | "complained", bad: number, daysAgo: number, says: string][] = [
      [99, "bounced", 50, 0, "ok"],
      [100, "bounced", 3, 0, "ok"],
      [100, "bounced", 4, 0, "warning: bounce"],
      [100, "bounced", 9, 0, "warning: bounce"],
      [201, "bounced", 10, 0, "warning: bounce"],
      [200, "bounced", 10, 0, "paused: bounce"],
      [200, "bounced", 11, 0, "paused: bounce"],
      [200, "bounced", 10, 1, "paused: bounce"],
      [200, "bounced", 10, 2, "warning: bounce"],
      [200, "bounced", 10, 6, "warning: bounce"],
      [200, "bounced", 10, 7, "ok"],
      [99, "complained", 9, 0, "ok"],
      [100, "complained", 1, 0, "ok"],
      [100, "complained", 2, 0, "warning: complaint"],
      [4001, "complained", 2, 0, "ok"],
      [3001, "complained", 3, 0, "warning: complaint"],
      [3000, "complained", 3, 0, "paused: complaint"],
      [100, "complained", 3, 0, "paused: complaint"],
    ];
    for (const [sent, state, bad, daysAgo, says] of cases) {
      await clear();
      const at = later(-daysAgo * DAY);
      for (let left = sent - bad; left > 0; left -= 1000) await sentBefore(w, Math.min(left, 1000), { at });
      await sentBefore(w, bad, { at, state });
      expect([sent, state, bad, daysAgo, await status()]).toEqual([sent, state, bad, daysAgo, says]);
    }
  });

  test("a full mailbox isn't held against them, and mailboxes that report no spam hide no rate", async () => {
    await world();
    await sentBefore(w, 90);
    await sentBefore(w, 30, { state: "bounced", reason: "soft_bounce" });
    expect(await status()).toBe("ok");
    await clear();
    await sentBefore(w, 3000, { toAddresses: ["a@gmail.com"] });
    await sentBefore(w, 97);
    await sentBefore(w, 3, { state: "complained" });
    expect(await status()).toBe("paused: complaint");
  });

  test("a stranger can't stop everybody's email with answers that come back to addresses they chose", async () => {
    await world();
    await sentBefore(w, 90);
    const unasked = { state: "bounced" as const, toAddresses: ["x@example.org"] };
    for (let n = 0; n < 20; n++) await sentBefore(w, 1, { ...unasked, answersId: crypto.randomUUID() });
    expect(await status()).toBe("ok");
    await deleteAgent({ db: w.f.db, pubsub: w.f.pubsub }, w.f.owner.id, w.f.org.id, w.f.agent.id);
    expect(await status()).toBe("ok");
    // What a person approved, or somebody the agent added, is its own choice.
    for (let n = 0; n < 5; n++) {
      const answer = { ...unasked, addressId: null, answersId: crypto.randomUUID() };
      await sentBefore(w, 1, { ...answer, approvalId: crypto.randomUUID() });
      await sentBefore(w, 1, { ...answer, answersId: crypto.randomUUID(), ccAddresses: ["y@example.org"] });
    }
    expect(await status()).toBe("paused: bounce");
  });

  test("the operator's events say which bounce was an answer nobody was asked about", async () => {
    await world();
    enableOperatorEvents();
    const answer = { state: "sent" as const, answersId: crypto.randomUUID() };
    await sentBefore(w, 1, { ...answer, providerEmailId: "e_unasked" });
    await sentBefore(w, 1, { ...answer, providerEmailId: "e_approved", approvalId: crypto.randomUUID() });
    await sentBefore(w, 1, { state: "sent", providerEmailId: "e_new" });
    for (const emailId of ["e_unasked", "e_approved", "e_new"])
      await setSentStatus(w.f.db, { emailId, kind: "bounced", permanent: true });
    const events = await w.f.db.select().from(operatorEvents).where(eq(operatorEvents.type, "mail.bounced"));
    expect(events.map((e) => (e.data as { unasked?: boolean }).unasked)).toEqual([true, undefined, undefined]);
  });

  test("a pause that a new day begins is told once, from the first email it stops", async () => {
    const { ana } = await world();
    // Good ones of two days ago leave the window; what is left of yesterday is past the line.
    await sentBefore(w, 1000, { at: later(-2 * DAY) });
    await sentBefore(w, 139, { at: later(-DAY) });
    await sentBefore(w, 12, { at: later(-DAY), state: "bounced" });
    expect((await emailHealth(w.f.db, w.f.org.id, later(-DAY))).status).not.toBe("paused");
    expect(await status()).toBe("paused: bounce");
    const told = async () =>
      (await w.f.db.select().from(notifications).where(eq(notifications.kind, "mail_paused"))).length;
    const ctx = await chat();
    expect(await w.call(ctx, "mail_own_send", hello(ana))).toMatchObject({ isError: true });
    await drainOutbox(w.f.db, w.f.handlers);
    expect(await told()).toBe(1);
    // A stranger's email, another refusal and one more bounce, which moves its end: still the same pause.
    await w.arrives({ from: RUI });
    await sentBefore(w, 100, { state: "sent" });
    await sentBefore(w, 12, { state: "bounced" });
    await sentBefore(w, 1, { state: "sent", providerEmailId: "e_1" });
    await setSentStatus(w.f.db, { emailId: "e_1", kind: "bounced", permanent: true });
    await w.call(ctx, "mail_own_send", hello(ana));
    await drainOutbox(w.f.db, w.f.handlers);
    expect(await told()).toBe(1);
  });

  test("a pause ends by itself: what today holds alone lasts until the day after tomorrow", async () => {
    await world();
    const noon = new Date("2026-03-10T12:00:00Z");
    await sentBefore(w, 180, { at: noon });
    await sentBefore(w, 20, { at: noon, state: "bounced" });
    expect(await emailHealth(w.f.db, w.f.org.id, noon)).toMatchObject({
      status: "paused",
      rate: 0.1,
      sent: 200,
      resumesAt: new Date("2026-03-12T00:00:00Z"),
    });
    const lateNext = new Date("2026-03-11T23:59:00Z");
    expect(await emailHealth(w.f.db, w.f.org.id, lateNext)).toMatchObject({
      status: "paused",
      resumesAt: new Date("2026-03-12T00:00:00Z"),
    });
    expect((await emailHealth(w.f.db, w.f.org.id, new Date("2026-03-12T00:00:00Z"))).status).not.toBe("paused");
  });

  test("paused: nothing leaves by any path, codes are still found, and admins hear once", async () => {
    const { ana } = await world();
    const held = await stranger({ from: "early@example.org" });
    w.ms.next("/reply", "unreachable");
    await w.call(held.ctx, "mail_own_reply", { email_id: held.id, body: "On its way." });
    await sentBefore(w, 98);
    await sentBefore(w, 9, { state: "bounced" });
    enableOperatorEvents();
    // Three more that come back, told by the webhook.
    await sentBefore(w, 3, { state: "sent" });
    const out = (await outgoing()).filter((i) => i.state === "sent");
    for (const [i, { id }] of out.entries()) {
      await w.f.db
        .update(agentMailItems)
        .set({ providerEmailId: `e_${i}` })
        .where(eq(agentMailItems.id, id));
      await setSentStatus(w.f.db, { emailId: `e_${i}`, kind: "bounced", permanent: true });
      // The same news twice changes nothing.
      await setSentStatus(w.f.db, { emailId: `e_${i}`, kind: "bounced", permanent: true });
    }
    expect(await status()).toBe("paused: bounce");
    await drainOutbox(w.f.db, w.f.handlers);
    const told = await w.f.db.select().from(notifications).where(eq(notifications.kind, "mail_paused"));
    expect(told).toMatchObject([{ userId: w.f.owner.id }]);
    const events = await w.f.db.select().from(operatorEvents);
    expect(events.filter((e) => e.type === "mail.bounced")).toHaveLength(3);
    expect(events.every((e) => !JSON.stringify(e.data).includes("@"))).toBe(true);

    await finishSends(w.f.db, later(5 * MINUTE));
    const ctx = await chat();
    expect(await w.call(ctx, "mail_own_send", hello(ana))).toMatchObject({ isError: true });
    const hers = await stranger({ from: ana, subject: "Your code", text: "Your sign-up code is 418203." });
    expect(await w.call(hers.ctx, "mail_own_reply", { email_id: hers.id, body: "Hi." })).toMatchObject({
      isError: true,
    });
    expect((await w.call(ctx, "mail_own_search", { query: "sign-up CODE" })).text).toContain("418203");
    expect(w.ms.sent).toEqual([]);

    // Deleting the agent clears none of it.
    await deleteAgent({ db: w.f.db, pubsub: w.f.pubsub }, w.f.owner.id, w.f.org.id, w.f.agent.id);
    expect(await status()).toBe("paused: bounce");

    // Another workspace's agents write on.
    const caio = await addUser(w.f.db, "caio");
    const { organization } = await createOrganization(w.f.db, caio.id, { name: "Borealis" });
    expect((await emailHealth(w.f.db, organization.id)).status).toBe("ok");
  });

  test("a bounce for good counts also after a passing one of the same email", async () => {
    await world();
    const emailId = crypto.randomUUID();
    await sentBefore(w, 1, { state: "sent", providerEmailId: emailId });
    const jobOf = (type: string) => {
      const hook = w.ms.webhook("email.bounced", { email_id: emailId, bounce: { type } });
      return mailEventJob(w.ms.mail.readWebhook(hook.headers, hook.body))?.dedupeKey;
    };
    expect(jobOf("Permanent")).not.toBe(jobOf("Transient"));
    const said = async () => (await outgoing()).map((i) => [i.state, i.reason]);
    await setSentStatus(w.f.db, { emailId, kind: "bounced" });
    expect(await said()).toEqual([["bounced", "soft_bounce"]]);
    await setSentStatus(w.f.db, { emailId, kind: "bounced", permanent: true });
    expect(await said()).toEqual([["bounced", null]]);
    await setSentStatus(w.f.db, { emailId, kind: "bounced" });
    expect(await said()).toEqual([["bounced", null]]);
  });

  test("a bounce told before the email's id is known here waits for it", async () => {
    await world();
    const { ctx, id } = await stranger();
    w.ms.next("/reply", "lost");
    await w.call(ctx, "mail_own_reply", { email_id: id, body: "Hi." });
    const hook = w.ms.webhook("email.bounced", { email_id: w.ms.sent[0]?.id, bounce: { type: "Permanent" } });
    const job = mailEventJob(w.ms.mail.readWebhook(hook.headers, hook.body));
    if (!job) throw new Error("no job");
    await enqueue(w.f.db, job);
    await drainOutbox(w.f.db, w.f.handlers);
    expect(await outgoing()).toMatchObject([{ state: "sending" }]);
    await finishSends(w.f.db, later(3 * MINUTE));
    await drainOutbox(w.f.db, w.f.handlers, { now: later(5 * MINUTE) });
    expect(await outgoing()).toMatchObject([{ state: "bounced", reason: null }]);
  });

  test("news of an email comes in any order, never goes back, and says nothing of somebody else's", async () => {
    await world();
    const { ctx, id } = await stranger();
    await w.call(ctx, "mail_own_reply", { email_id: id, body: "Hi." });
    const emailId = w.ms.sent[0]?.id ?? "";
    const state = async () => (await outgoing())[0]?.state;
    const hook = w.ms.webhook("email.bounced", { email_id: emailId, bounce: { type: "Permanent" } });
    expect(mailEventJob(w.ms.mail.readWebhook(hook.headers, hook.body))).toMatchObject({
      kind: AGENT_MAIL_STATUS_JOB,
      payload: { emailId, kind: "bounced", permanent: true },
    });
    await setSentStatus(w.f.db, { emailId: crypto.randomUUID(), kind: "bounced", permanent: true });
    expect(await state()).toBe("sent");
    await setSentStatus(w.f.db, { emailId, kind: "bounced", permanent: true });
    await setSentStatus(w.f.db, { emailId, kind: "delivered" });
    expect(await state()).toBe("bounced");
    await setSentStatus(w.f.db, { emailId, kind: "complained" });
    expect(await state()).toBe("complained");
    expect(
      await w.f.db
        .select()
        .from(agentMailItems)
        .where(and(eq(agentMailItems.direction, "in"), eq(agentMailItems.state, "received"))),
    ).toHaveLength(1);
  });

  test("what no webhook told is asked for: a bounce nobody says is for good isn't held against them", async () => {
    await world();
    for (const [from, lastEvent] of [
      ["one@example.org", "delivered"],
      ["two@example.org", "bounced"],
      // Taken, then given up on by the provider.
      ["three@example.org", "failed"],
      ["four@example.org", "suppressed"],
      ["five@example.org", "canceled"],
      ["six@example.org", "opened"],
      ["seven@example.org", "clicked"],
    ] as const) {
      const { ctx, id } = await stranger({ from });
      await w.call(ctx, "mail_own_reply", { email_id: id, body: "Hi." });
      Object.assign(w.ms.sent.at(-1) ?? {}, { lastEvent });
    }
    const turn = createAgentMailCatchUp(w.f.db, "https://app.example.com/hook");
    const became = (bounce: [string, string | null]) => [
      ["delivered", null],
      bounce,
      ["failed", "failed"],
      ["failed", "suppressed"],
      ["failed", "canceled"],
      ["delivered", null],
      ["delivered", null],
    ];
    const said = async () => (await outgoing()).map((i) => [i.state, i.reason]);
    await turn(later(16 * MINUTE));
    // The webhook of a bounce may still say that it is for good.
    expect(await said()).toEqual(became(["sent", null]));
    await turn(later(2 * 60 * MINUTE));
    expect(await said()).toEqual(became(["bounced", "soft_bounce"]));
  });
});

describe("email that waits at the provider", () => {
  const url = "https://app.example.com/hook";
  /** Emails the agent sent now, each with what the provider says of it. */
  const sends = async (...events: string[]) => {
    for (const lastEvent of events) {
      const { ctx, id } = await stranger({ from: `${crypto.randomUUID()}@example.org` });
      await w.call(ctx, "mail_own_reply", { email_id: id, body: "Hi." });
      Object.assign(w.ms.sent.at(-1) ?? {}, { lastEvent });
      await Bun.sleep(5);
    }
  };
  const said = async (minutes: number) => (await createAgentMailCatchUp(w.f.db, url)(later(minutes * MINUTE))).waiting;

  test("is told of once an hour, with how many wait and for how long, until it sends again", async () => {
    await world();
    await sends("queued", "queued");
    expect(await said(14)).toBeUndefined();
    expect(await said(20)).toEqual({ emailsSeen: 2, oldestSeenMinutes: 20 });
    expect(await said(25)).toBeUndefined();
    expect(await said(75)).toBeUndefined();
    expect(await said(85)).toEqual({ emailsSeen: 2, oldestSeenMinutes: 85 });
    expect((await outgoing()).map((i) => i.state)).toEqual(["sent", "sent"]);
    for (const email of w.ms.sent) email.lastEvent = "delivered";
    expect(await said(150)).toBeUndefined();
  });

  test("isn't one slow receiving server: that email was handed over", async () => {
    await world();
    await sends("sent", "delivery_delayed");
    expect(await said(20)).toBeUndefined();
    expect(await said(26 * 60)).toBeUndefined();
  });

  test("isn't one email it holds for itself while later ones get out, and counts only those after the last that did", async () => {
    await world();
    await sends("queued", "sent");
    await setSentStatus(w.f.db, { emailId: w.ms.sent[1]?.id ?? "", kind: "delivered" });
    expect(await said(20)).toBeUndefined();
    await sends("queued");
    expect(await said(20)).toMatchObject({ emailsSeen: 1 });
  });

  for (const lastEvent of ["sent", "delivery_delayed", "delivered", "opened", "bounced"])
    test(`isn't one email it holds for itself while it says a later one left: ${lastEvent}`, async () => {
      await world();
      await sends("queued", lastEvent);
      expect(await said(20)).toBeUndefined();
      await sends("queued");
      expect(await said(20)).toMatchObject({ emailsSeen: 1 });
    });

  test("is told of though it gave up on a later one: that one never left", async () => {
    await world();
    await sends("queued", "failed", "suppressed");
    expect(await said(20)).toEqual({ emailsSeen: 1, oldestSeenMinutes: 20 });
  });

  test("isn't an email it was only just given, however long ago the agent wrote it", async () => {
    await world();
    await sends("queued");
    Object.assign(w.ms.sent[0] ?? {}, { at: later(18 * MINUTE) });
    expect(await said(20)).toBeUndefined();
    expect(await said(33)).toEqual({ emailsSeen: 1, oldestSeenMinutes: 15 });
  });
});

describe("a second email of a run or a yes that comes late", () => {
  const rowOf = async (runId: string) => {
    const [run] = await w.f.db.select().from(agentRuns).where(eq(agentRuns.id, runId));
    if (!run) throw new Error("no run");
    return run;
  };
  const approve = async (tool: string, runId: string) => {
    const [card] = await w.f.db
      .select()
      .from(approvals)
      .where(and(eq(approvals.runId, runId), eq(approvals.tool, tool)));
    await decideApproval(w.f, w.f.owner.id, w.f.org.id, card?.id ?? "", { decision: "approve" });
    const [approved] = await w.f.db
      .select()
      .from(approvals)
      .where(eq(approvals.id, card?.id ?? ""));
    if (!approved || !w.f.tools) throw new Error("no card");
    return approved;
  };
  const runsIt = async (ctx: Awaited<ReturnType<typeof chat>>, id: string) => {
    const [approval] = await w.f.db.select().from(approvals).where(eq(approvals.id, id));
    if (!approval || !w.f.tools) throw new Error("no card");
    return w.f.tools.executeApproved(ctx, approval);
  };

  test("the same words go to somebody else in the conversation, and only once to one", async () => {
    const { ana } = await world();
    const hers = await stranger({ from: ana, cc: ["rui@example.net"] });
    const body = "We open at nine.";
    expect(await w.call(hers.ctx, "mail_own_reply", { email_id: hers.id, body })).toMatchObject({ isError: false });
    const his = await stranger({ threadId: hers.threadId, trust: "known_thread" });
    expect(his.item.threadId).toBe(hers.item.threadId);
    expect(await w.call(his.ctx, "mail_own_reply", { email_id: his.id, body })).toMatchObject({ isError: false });
    expect(await w.call(his.ctx, "mail_own_reply", { email_id: his.id, body })).toMatchObject({ isError: true });
    expect(w.ms.sent.map((e) => e.to)).toEqual([[ana], ["rui@example.net"]]);
  });

  test("a model that writes its answer again after a restart is told what left, then writes only what is new", async () => {
    await world();
    const { ctx, id } = await stranger();
    const say = (body: string) => w.call(ctx, "mail_own_reply", { email_id: id, body });
    expect(await say("We open at nine.")).toMatchObject({ isError: false });
    await Bun.sleep(5);
    await addRunStep(w.f.db, await rowOf(ctx.runId), "error", { reason: "recovered" });
    const again = await say("Our doors open at nine o'clock.");
    expect(again.isError).toBe(true);
    expect(again.text).toContain("We open at nine.");
    expect(w.ms.sent).toHaveLength(1);
    expect(await say("And on Sundays at ten.")).toMatchObject({ isError: false });
    expect(w.ms.sent).toHaveLength(2);
  });

  for (const [when, kind, data] of [
    ["with nothing between", null, {}],
    ["after its worker died", "error", { reason: "recovered" }],
    ["after another worker took over its live turn", "context", { turnTakenOver: true }],
  ] as const)
    test(`the same new email in another call leaves once: ${when}`, async () => {
      const { ana } = await world();
      const ctx = await chat();
      const send = (more = {}) => w.call(ctx, "mail_own_send", { ...hello(ana), ...more });
      if (kind) {
        expect(await send()).toMatchObject({ isError: false });
        await Bun.sleep(5);
        await addRunStep(w.f.db, await rowOf(ctx.runId), kind, data);
        expect(await send()).toMatchObject({ isError: true });
      } else {
        const both = await Promise.all([send(), send()]);
        expect(both.map((r) => r.isError).sort()).toEqual([false, true]);
      }
      expect(await send()).toMatchObject({ isError: true });
      expect(w.ms.sent).toHaveLength(1);
      // Told what left, it goes on with what is new.
      expect(await send({ subject: "The invoice" })).toMatchObject({ isError: false });
      expect(w.ms.sent).toHaveLength(2);
    });

  test("a model whose live turn was taken over is told what left before it words it again", async () => {
    const { ana } = await world();
    const ctx = await chat();
    const say = (body: string) => w.call(ctx, "mail_own_send", hello(ana, body));
    expect(await say("We open at nine.")).toMatchObject({ isError: false });
    await Bun.sleep(5);
    await addRunStep(w.f.db, await rowOf(ctx.runId), "context", { turnTakenOver: true });
    const again = await say("Our doors open at nine o'clock.");
    expect(again.isError).toBe(true);
    expect(again.text).toContain("We open at nine.");
    expect(await say("And on Sundays at ten.")).toMatchObject({ isError: false });
    expect(w.ms.sent).toHaveLength(2);
  });

  test("so is one whose job failed after the email left, before the run kept that it did", async () => {
    let id = "";
    const said = ["We open at nine.", "Our doors open at nine o'clock."];
    await world({
      reply: (_, call) => {
        const body = said[call - 1];
        return body
          ? { chunks: [], toolUses: [{ name: "mail_own_reply", input: { email_id: id, body } }] }
          : { chunks: ["done"] };
      },
    });
    const { ctx, ...got } = await stranger();
    id = got.id;
    await w.f.db.execute(sql`create function lost() returns trigger language plpgsql as $$ begin
      if exists (select 1 from agent_mail_items where run_id = new.id and direction = 'out')
      then raise exception 'connection lost' using errcode = '08006'; end if; return new; end $$`);
    await w.f.db.execute(
      sql`create trigger lost before update of transcript on agent_runs for each row execute function lost()`,
    );
    await w.drain();
    expect(await rowOf(ctx.runId)).toMatchObject({ status: "running" });
    await w.f.db.execute(sql`drop trigger lost on agent_runs`);
    await drainOutbox(w.f.db, w.f.handlers, { now: later(5 * MINUTE) });
    expect(await rowOf(ctx.runId)).toMatchObject({ status: "done" });
    expect(w.f.provider.calls).toHaveLength(3);
    expect(w.ms.sent.map((e) => e.text)).toEqual([`${said[0]}${SIGNATURE}`]);
  });

  for (const answered of [false, true])
    test(`a run that ends as who started it left ${answered ? "leaves alone the email it answered" : "hands on the one it had read"}`, async () => {
      let hers = "";
      const eve = { ...hello("eve@example.org"), why: WHY };
      await world({
        reply: (_, call) => {
          const answer = { name: "mail_own_reply", input: { email_id: hers, body: "On it." } };
          const asks = { name: "mail_own_send", input: eve };
          return call === 1 ? { chunks: [], toolUses: answered ? [answer, asks] : [asks] } : { chunks: ["done"] };
        },
      });
      const bia = await addMember(w.f.db, w.f.org.id, "member", "bia");
      await w.f.db.update(users).set({ emailVerified: true });
      const ana = w.f.owner.email;
      const first = await stranger({ from: bia.email, cc: [ana] });
      const second = await w.arrives({
        from: ana,
        cc: [bia.email],
        threadId: first.threadId,
        trust: "known_thread",
        text: "And in June?",
      });
      hers = second.item.id;
      expect(second.item.runId).toBe(first.ctx.runId);
      await w.drain();
      expect(JSON.stringify(w.f.provider.calls)).toContain("And in June?");
      expect(await rowOf(first.ctx.runId)).toMatchObject({ status: "waiting_approval", pendingMessageIds: [] });
      await removeMember(w.f.db, w.f.owner.id, w.f.org.id, bia.id);
      await approve("mail_own_send", first.ctx.runId);
      await w.drain();
      expect(await rowOf(first.ctx.runId)).toMatchObject({ status: "failed", error: "sender_left" });
      const own = (await w.items()).find((i) => i.id === hers)?.runId ?? "";
      if (answered) expect(own).toBe(first.ctx.runId);
      else expect(await rowOf(own)).toMatchObject({ status: "done" });
      expect(await w.f.db.select().from(agentRuns)).toHaveLength(answered ? 1 : 2);
    });

  for (const late of [true, false])
    test(`two answers wait for a yes: ${late ? "the newer one first stops the older" : "in order, both leave"}`, async () => {
      await world();
      await setLevel("always");
      const body = "The fee is marmalade.";
      const one = await stranger();
      expect(await w.call(one.ctx, "mail_own_reply", { email_id: one.id, body })).toMatchObject({ asked: true });
      await w.f.db.update(agentRuns).set({ status: "waiting_approval" }).where(eq(agentRuns.id, one.ctx.runId));
      const two = await stranger({ threadId: one.threadId, trust: "known_thread", at: later(1000) });
      expect(two.ctx.runId).not.toBe(one.ctx.runId);
      // The second run knows of it, not of words nobody let out yet, and waits for nobody but its own card.
      const run = await rowOf(two.ctx.runId);
      const held = await heldHere(w.f.db, run);
      expect(held).toContain("Reply by email to rui@example.net");
      expect(held).not.toContain("marmalade");
      expect(await heldHereIds(w.f.db, run)).toEqual([]);
      w.f.provider.calls.length = 0;
      await w.drain();
      expect(JSON.stringify(w.f.provider.calls)).toContain("Reply by email to rui@example.net");
      const answer = { email_id: two.id, body: "And we open at nine." };
      expect(await w.call(two.ctx, "mail_own_reply", answer)).toMatchObject({ asked: true });
      for (const { ctx } of late ? [two, one] : [one, two])
        await runsIt(ctx, (await approve("mail_own_reply", ctx.runId)).id);
      const texts = w.ms.sent.map((e) => e.text);
      expect(texts).toEqual((late ? [answer.body] : [body, answer.body]).map((t) => t + SIGNATURE));
    });

  test("one approved while the address is being made again leaves once it is there", async () => {
    await world();
    const ctx = await chat();
    expect(await w.call(ctx, "mail_own_send", hello("rui@example.net"))).toMatchObject({ asked: true });
    const { agentAddresses } = schema;
    const { inboxId } = w.address;
    await w.f.db.update(agentAddresses).set({ state: "creating", inboxId: null });
    const { id } = await approve("mail_own_send", ctx.runId);
    expect((await runsIt(ctx, id)).content).toContain("goes out by itself shortly");
    expect(w.ms.sent).toEqual([]);
    await w.f.db.update(agentAddresses).set({ state: "ready", inboxId });
    await finishSends(w.f.db, later(5 * MINUTE));
    expect(w.ms.sent).toMatchObject([{ to: ["rui@example.net"] }]);
  });

  test("an approved one cut off by a restart goes on: before it left it leaves, after it is told so", async () => {
    await world();
    const ctx = await chat();
    await w.call(ctx, "mail_own_send", hello("rui@example.net"));
    const { id } = await approve("mail_own_send", ctx.runId);
    for (const _ of ["never sent", "sent, and not told"]) {
      await w.f.db.update(approvals).set({ executedAt: new Date(), result: null }).where(eq(approvals.id, id));
      expect(await runsIt(ctx, id)).toMatchObject({ content: 'Sent "Hello" to rui@example.net.' });
      expect(w.ms.sent).toHaveLength(1);
    }
  });
});

describe("where the tools are", () => {
  const listed = async (ctx: Parameters<NonNullable<MailWorld["f"]["tools"]>["list"]>[0]) =>
    (await w.f.tools?.list(ctx))?.map((t) => t.name).filter((n) => n.startsWith("mail_own_")) ?? [];

  test("nowhere with the feature or the address off; a stranger's run has no search", async () => {
    await world();
    const ctx = await chat();
    const { ctx: mailed } = await stranger();
    expect(new Set(await listed(ctx))).toEqual(
      new Set(["mail_own_search", "mail_own_read", "mail_own_attachment", "mail_own_reply", "mail_own_send"]),
    );
    expect(await listed(mailed)).not.toContain("mail_own_search");
    await setAddressEnabled(w.f.db, w.f.agent, false);
    expect(await listed(ctx)).toEqual([]);
    await setAddressEnabled(w.f.db, w.f.agent, true);
    await w.drain();
    setAgentMailServer(null);
    expect(await listed(ctx)).toEqual([]);
  });

  test("an attachment is saved as a file with what is in it", async () => {
    await world();
    const { ctx, item } = await stranger({
      attachments: [{ name: "menu.txt", contentType: "text/plain", data: new TextEncoder().encode("Soup of the day") }],
    });
    const input = { email_id: item.id, attachment_id: item.attachments[0]?.id };
    expect((await w.call(ctx, "mail_own_attachment", input)).text).toContain("Soup of the day");
    expect(await w.call(ctx, "mail_own_attachment", { ...input, attachment_id: "nope" })).toMatchObject({
      isError: true,
    });
  });
});
