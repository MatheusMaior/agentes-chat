import { afterEach, describe, expect, test } from "bun:test";
import { ACCOUNTS_PROTOCOL, createFakeMillionSend } from "@agenteschat/adapters";
import { and, countQueries, eq, gt, schema, sql } from "@agenteschat/db";
import {
  type Agent,
  addRunStep,
  addressForNewAgent,
  archiveAgent,
  createAgent,
  createRole,
  currentAddress,
  EMAIL_SEARCH_TEXTS,
  EMAIL_THREADS_PAGE,
  getAgentEmail,
  getWorkspaceEmail,
  insertMessage,
  listAgentEmail,
  listMemberships,
  operatorOrg,
  RIGHT_HAND,
  readAgentEmailThread,
  setAccountServes,
  setAgentEditors,
  setAgentMailServer,
  setMemberRoles,
  updateAgentEmail,
  updateWorkspaceEmail,
} from "../src";
import { mailRoomKey } from "../src/routine-brief";
import { openHiddenRoom } from "../src/routine-room";
import { addMember, addUser, type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

/** What people see and set of the agents' own email (ADR 0333), and who may. */

let f: Fixture;
afterEach(async () => {
  setAgentMailServer(null);
  await f?.close();
});

const { agentAddresses, agentMailItems, agentMailThreads, agentRuns, approvals, auditLog, outbox } = schema;
type Item = Partial<typeof agentMailItems.$inferInsert> & Pick<typeof agentMailItems.$inferInsert, "direction">;

async function world(options?: Parameters<typeof setup>[0]) {
  f = await setup(options);
  setAgentMailServer(createFakeMillionSend({ domain: "agents.example.com" }).mail);
  await addressForNewAgent(f.db, f.agent);
}
const make = (name: string, more: { ownerUserId?: string; email?: boolean } = {}) =>
  createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name, handle: name.toLowerCase(), ...more },
    { model: "claude-sonnet-5-5" },
  );

let minute = 0;
/** One conversation of the agent's: its emails a minute apart, the last one its newest. */
async function thread(agent: Pick<Agent, "id">, subject: string, items: Item[], who = "rui@example.com") {
  const own = await currentAddress(f.db, agent.id);
  if (!own) throw new Error("no address");
  const of = { orgId: f.org.id, agentId: agent.id, addressId: own.id };
  const at = () => new Date(Date.UTC(2026, 0, 5) + ++minute * 60_000);
  const rows = items.map((i) => ({ at: at(), subject, text: "Hello", ...i }));
  const [row] = await f.db
    .insert(agentMailThreads)
    .values({
      ...of,
      providerThreadId: crypto.randomUUID(),
      subject,
      counterpart: who,
      counterpartName: "Rui",
      participants: [who],
      outsider: true,
      lastAt: rows.at(-1)?.at ?? at(),
    })
    .returning();
  if (!row) throw new Error("no thread");
  await f.db
    .insert(agentMailItems)
    .values(
      rows.map((r) => ({ ...of, state: r.direction === "in" ? "received" : "sent", ...r, threadId: row.id }) as never),
    );
  return row.id;
}

async function run(agentId: string, status: "waiting_approval" | "failed" | "done", error: string | null = null) {
  // Each conversation has a room of its own.
  const dmKey = mailRoomKey(agentId, crypto.randomUUID());
  const room = await openHiddenRoom(f.db, { orgId: f.org.id, agentId, dmKey, name: "mail" });
  const [row] = await f.db
    .insert(agentRuns)
    .values({
      orgId: f.org.id,
      agentId,
      channelId: room.id,
      threadRootId: crypto.randomUUID(),
      triggerMessageId: crypto.randomUUID(),
      trigger: "mention",
      hop: 0,
      status,
      error,
    })
    .returning();
  if (!row) throw new Error("no run");
  return row;
}
const asking = async (r: Awaited<ReturnType<typeof run>>, status: "pending" | "approved" = "pending") => {
  const [row] = await f.db
    .insert(approvals)
    .values({
      orgId: r.orgId,
      agentId: r.agentId,
      runId: r.id,
      channelId: r.channelId,
      threadRootId: r.threadRootId,
      toolUseId: crypto.randomUUID(),
      tool: "send_email",
      scope: "email",
      params: {},
      actionHash: "hash",
      title: "Send an email",
      expiresAt: new Date(Date.now() + 3_600_000),
      status,
      ...(status === "approved" ? { decidedByUserId: f.owner.id } : {}),
    } as never)
    .returning();
  if (!row) throw new Error("no approval");
  return row;
};
const states = (page: Awaited<ReturnType<typeof listAgentEmail>>) =>
  Object.fromEntries(page.threads.map((t) => [t.subject, [t.state, t.reason]]));

describe("an agent's email", () => {
  test("its conversations, the newest first, each with what it needs from a person", async () => {
    await world();
    const agent = f.agent;
    await thread(agent, "Answered", [{ direction: "in" }, { direction: "out", text: "Sure,\n\nhere it is." }]);
    await thread(agent, "Nobody allowed", [{ direction: "in", reason: "not_allowed" }]);
    await thread(agent, "Run failed", [{ direction: "in", runId: (await run(agent.id, "failed")).id }]);
    await thread(agent, "Sender left", [{ direction: "in", runId: (await run(agent.id, "failed", "sender_left")).id }]);
    await thread(agent, "Bounced", [{ direction: "in" }, { direction: "out", state: "bounced" }]);
    await thread(agent, "Spam", [{ direction: "in", state: "held", reason: "spam", text: "Buy now" }]);
    const parked = await run(agent.id, "waiting_approval");
    await asking(parked);
    await thread(agent, "Needs a yes", [
      { direction: "in", runId: parked.id, attachments: [{ id: "a", name: "plan.pdf", size: 10 }] as never },
    ]);

    const page = await listAgentEmail(f.db, f.owner.id, f.org.id, agent.id);
    expect(states(page)).toEqual({
      "Needs a yes": ["waiting", null],
      Spam: ["held", "spam"],
      Bounced: ["failed", "bounced"],
      "Run failed": ["not_answered", "run_failed"],
      "Sender left": ["not_answered", "sender_left"],
      "Nobody allowed": ["not_answered", "not_allowed"],
      Answered: [null, null],
    });
    expect(page.threads.map((t) => t.subject)[0]).toBe("Needs a yes");
    expect(page.threads[0]).toMatchObject({ name: "Rui", address: "rui@example.com", files: 1, lastIsOurs: false });
    // The last email's start, on one line; nothing of one set aside.
    expect(page.threads.find((t) => t.subject === "Answered")).toMatchObject({
      snippet: "Sure, here it is.",
      lastIsOurs: true,
    });
    expect(page.threads.find((t) => t.subject === "Spam")?.snippet).toBe("");
    expect(page.counts).toMatchObject({ waiting: 1, held: 1 });

    // In Sent, the newest one sent that didn't arrive is said before what waits or is held, and only that one.
    const bounced: Item = { direction: "out", state: "bounced", reason: "soft_bounce" };
    const asks = await run(agent.id, "waiting_approval");
    await asking(asks);
    await thread(agent, "Bounced, and waits", [bounced, { direction: "in", runId: asks.id }]);
    await thread(agent, "Never left, and held", [
      { direction: "out", state: "failed", reason: "expired" },
      { direction: "in", state: "held", reason: "spam" },
    ]);
    await thread(agent, "Bounced, then arrived", [bounced, { direction: "out", state: "delivered" }]);
    const inFolder = async (filter: "sent" | "inbox") =>
      states(await listAgentEmail(f.db, f.owner.id, f.org.id, agent.id, { filter }));
    expect(await inFolder("sent")).toEqual({
      "Bounced, then arrived": [null, null],
      "Never left, and held": ["failed", "expired"],
      "Bounced, and waits": ["failed", "soft_bounce"],
      Bounced: ["failed", "bounced"],
      Answered: [null, null],
    });
    expect((await inFolder("inbox"))["Bounced, and waits"]).toEqual(["waiting", null]);

    const waiting = await listAgentEmail(f.db, f.owner.id, f.org.id, agent.id, { filter: "waiting" });
    expect(waiting.threads.map((t) => t.subject)).toEqual(["Bounced, and waits", "Needs a yes"]);
    const held = await listAgentEmail(f.db, f.owner.id, f.org.id, agent.id, { filter: "held" });
    expect(held.threads.map((t) => t.subject)).toEqual(["Never left, and held", "Spam"]);
    expect(held.counts).toMatchObject({ waiting: 2, held: 2 });
  });

  test("one that waits says whether what waits in it is the reader's to decide", async () => {
    await world();
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    await setAgentEditors(f.db, f.owner.id, f.org.id, f.agent.id, { userIds: [bia.id], roleIds: [] });
    const parked = await run(f.agent.id, "waiting_approval");
    await asking(parked);
    await thread(f.agent, "Needs a yes", [{ direction: "in", runId: parked.id }]);
    await thread(f.agent, "Answered", [{ direction: "in" }, { direction: "out" }]);
    const mine = async (who: string) => {
      const { threads } = await listAgentEmail(f.db, who, f.org.id, f.agent.id);
      // Opened, each says what its line says.
      for (const { id, subject, state, reason, mine } of threads)
        expect(await readAgentEmailThread(f.db, who, f.org.id, f.agent.id, id)).toMatchObject({
          subject,
          state,
          reason,
          ...(mine !== undefined && { mine }),
        });
      return threads.map((t) => [t.subject, t.state, t.mine]);
    };
    const answered = ["Answered", null, undefined];
    expect(await mine(f.owner.id)).toEqual([answered, ["Needs a yes", "waiting", true]]);
    expect(await mine(bia.id)).toEqual([answered, ["Needs a yes", "waiting", false]]);
  });

  test("one whose answer nobody approved in time, or that could no longer leave, says it has none", async () => {
    await world();
    const ended = async (subject: string, more: Partial<typeof approvals.$inferInsert>, out: object[] = []) => {
      const done = await run(f.agent.id, "done");
      const card = await asking(done, "approved");
      await f.db
        .update(approvals)
        .set({ tool: "mail_own_reply", ...more })
        .where(eq(approvals.id, card.id));
      const id = crypto.randomUUID();
      const sent = out.map((o) => ({ direction: "out" as const, answersId: id, ...o }));
      await thread(f.agent, subject, [{ id, direction: "in", runId: done.id }, ...sent]);
      return id;
    };
    const failed = { result: { content: "This agent is archived.", isError: true } };
    await ended("Too late", { status: "expired" });
    await ended("Stopped", failed);
    await ended("Refused", { status: "refused" });
    await ended("Something else", { ...failed, tool: "send_email" });
    await ended("Written again", failed, [{ text: "Here it is." }]);
    await ended("Answered after a no", { status: "refused" }, [{ text: "Here it is." }]);
    expect(states(await listAgentEmail(f.db, f.owner.id, f.org.id, f.agent.id))).toEqual({
      "Too late": ["not_answered", "expired"],
      Stopped: ["not_answered", "not_sent"],
      Refused: ["not_answered", "refused"],
      "Something else": [null, null],
      "Written again": [null, null],
      "Answered after a no": [null, null],
    });
  });

  test("one the agent read and left without an answer says it needed none, unless something of it is still open", async () => {
    await world();
    const read = async (
      subject: string,
      more: (r: Awaited<ReturnType<typeof run>>) => Promise<unknown>,
      out = false,
    ) => {
      const done = await run(f.agent.id, "done");
      await more(done);
      const id = crypto.randomUUID();
      const sent = out ? [{ direction: "out" as const, answersId: id, state: "failed" as const }] : [];
      // Before it: an answer that failed is the conversation's to say only while nothing came after.
      const later = out ? [{ id, direction: "in" as const, runId: done.id, at: new Date() }] : [];
      await thread(f.agent, subject, out ? [...sent, ...later] : [{ id, direction: "in", runId: done.id }]);
    };
    const card = (more: Partial<typeof approvals.$inferInsert>) => async (r: Awaited<ReturnType<typeof run>>) => {
      const { id } = await asking(r, "approved");
      await f.db.update(approvals).set(more).where(eq(approvals.id, id));
    };
    const nothing = async () => {};
    await read("Thanks", nothing);
    await read("Looked up", card({ result: { content: "Found it." } }));
    await read("Asked again", card({ status: "canceled" }));
    await read("Refused", card({ status: "refused" }));
    await read("Ran out", card({ status: "expired" }));
    await read("Broke", card({ result: { content: "No.", isError: true } }));
    await read("Tried", nothing, true);
    const checked = (action: string) => (r: Awaited<ReturnType<typeof run>>) =>
      addRunStep(f.db, r, "context", { stuckCheck: { action } });
    await read("Went in circles", checked("end"));
    await read("Was told to move on", checked("note"));
    const comesBack = async (state: string) => async (r: Awaited<ReturnType<typeof run>>) => {
      await insertMessage(f.db, {
        orgId: r.orgId,
        channelId: r.channelId,
        author: { type: "agent", agentId: r.agentId, runId: null, hop: 0, stretchId: null },
        body: "Look at the parcel.",
        meta: { notice: { kind: "follow_up", text: "Look at the parcel.", refs: { runId: r.id, state } } },
      });
    };
    await read("Comes back", await comesBack("pending"));
    await read("Came back", await comesBack("done"));
    await read("Asks a colleague", async (r) => {
      const other = await make("Ada");
      await f.db.insert(schema.agentConsultations).values({
        orgId: r.orgId,
        askerRunId: r.id,
        askerAgentId: r.agentId,
        targetAgentId: other.id,
        channelId: r.channelId,
        messageId: crypto.randomUUID(),
        waitId: crypto.randomUUID(),
        question: "Did it ship?",
        chain: [],
        expiresAt: new Date(Date.now() + 3_600_000),
      });
    });
    await thread(f.agent, "At work", [{ direction: "in", runId: (await run(f.agent.id, "waiting_approval")).id }]);
    expect(states(await listAgentEmail(f.db, f.owner.id, f.org.id, f.agent.id))).toEqual({
      Thanks: ["not_answered", "not_needed"],
      "Looked up": ["not_answered", "not_needed"],
      "Asked again": ["not_answered", "not_needed"],
      "Came back": ["not_answered", "not_needed"],
      Refused: [null, null],
      "Ran out": [null, null],
      Broke: [null, null],
      Tried: [null, null],
      "Went in circles": [null, null],
      "Was told to move on": ["not_answered", "not_needed"],
      "Comes back": [null, null],
      "Asks a colleague": [null, null],
      "At work": [null, null],
    });
  });

  test("an email its run sent doesn't wait with what the run asks about something else", async () => {
    await world();
    const parked = await run(f.agent.id, "waiting_approval");
    await asking(parked);
    await thread(f.agent, "To Ana", [{ direction: "out", runId: parked.id }]);
    const page = await listAgentEmail(f.db, f.owner.id, f.org.id, f.agent.id);
    expect(states(page)).toEqual({ "To Ana": [null, null] });
    expect(page.counts.waiting).toBe(0);
  });

  test("a page at a time, and a search in names, addresses, subjects and texts, its wildcards plain", async () => {
    await world();
    for (let n = 0; n <= EMAIL_THREADS_PAGE; n++) await thread(f.agent, `Note ${n}`, [{ direction: "in" }]);
    await thread(f.agent, "Invoice", [{ direction: "in", text: "The 50% discount" }], "bia@shop.example");
    const list = (query: Parameters<typeof listAgentEmail>[4]) =>
      listAgentEmail(f.db, f.owner.id, f.org.id, f.agent.id, query);
    const first = await list({});
    expect(first.threads).toHaveLength(EMAIL_THREADS_PAGE);
    const second = await list({ cursor: first.nextCursor ?? "" });
    expect(second.threads.map((t) => t.subject)).toEqual(["Note 1", "Note 0"]);
    expect(second.nextCursor).toBeNull();
    for (const q of ["invoice", "50%", "bia@shop"])
      expect((await list({ q })).threads.map((t) => t.subject)).toEqual(["Invoice"]);
    expect((await list({ q: "5_%" })).threads).toEqual([]);
    // Postgres takes no NUL: one in what a person pasted is no error.
    expect((await list({ q: "inv\0oice" })).threads.map((t) => t.subject)).toEqual(["Invoice"]);
  });

  test("a search reads the texts of the newest emails only, and the subjects of them all", async () => {
    await world();
    await thread(f.agent, "Old order", [
      { direction: "in", text: "The blue kettle" },
      { direction: "out", text: "The red kettle" },
    ]);
    const own = await currentAddress(f.db, f.agent.id);
    const newer = await thread(f.agent, "Newer", [{ direction: "in", text: "The green kettle" }]);
    await f.db.execute(sql`insert into agent_mail_items (id, org_id, agent_id, address_id, thread_id, direction, state, text, at)
      select gen_random_uuid(), ${f.org.id}, ${f.agent.id}, ${own?.id}, ${newer}, 'in', 'received', 'Hello', timestamptz '2026-01-06' + n * interval '1 minute'
      from generate_series(1, ${EMAIL_SEARCH_TEXTS - 1}::int) n`);
    const found = async (q: string) =>
      (await listAgentEmail(f.db, f.owner.id, f.org.id, f.agent.id, { q })).threads.map((t) => t.subject);
    expect(await found("green kettle")).toEqual(["Newer"]);
    expect(await found("blue kettle")).toEqual([]);
    // As many of the ones it sent, counted on their own.
    expect(await found("red kettle")).toEqual(["Old order"]);
    expect(await found("old order")).toEqual(["Old order"]);
  });

  test("a word that is only in an email held back finds nothing", async () => {
    await world();
    await thread(f.agent, "Prize", [{ direction: "in", state: "held", reason: "spam", text: "The purple kettle" }]);
    const found = async (q: string) =>
      (await listAgentEmail(f.db, f.owner.id, f.org.id, f.agent.id, { q })).threads.map((t) => t.subject);
    expect(await found("purple")).toEqual([]);
    expect(await found("prize")).toEqual(["Prize"]);
  });

  test("the right hand on a plan that serves only its owner says why it answers nobody outside", async () => {
    await world({ rightHand: true });
    const [lodi] = await f.db
      .select()
      .from(schema.agents)
      .where(and(eq(schema.agents.orgId, f.org.id), eq(schema.agents.builtin, RIGHT_HAND)));
    if (!lodi) throw new Error("no right hand");
    await addressForNewAgent(f.db, lodi);
    const { machineId } = await pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, {
      name: "Mac",
      protocol: ACCOUNTS_PROTOCOL,
      exec: true,
    });
    const notice = async () => (await listAgentEmail(f.db, f.owner.id, f.org.id, lodi.id)).notice;
    expect(await notice()).toBeNull();
    const [plan] = await f.db
      .insert(schema.machineAccounts)
      .values({
        id: crypto.randomUUID(),
        orgId: f.org.id,
        machineId,
        kind: "claude_code",
        label: "Plan",
        status: "active",
        createdBy: f.owner.id,
        shared: true,
        serves: "owner",
        useMode: "owner",
      })
      .returning();
    if (!plan) throw new Error("no plan");
    await f.db
      .update(schema.agents)
      .set({ brain: "claude_code", brainAccountId: plan.id })
      .where(eq(schema.agents.id, lodi.id));
    expect(await notice()).toBe("plan");
    await setAccountServes({ db: f.db }, f.owner.id, f.org.id, plan.id, "everyone");
    expect(await notice()).toBeNull();
    // Nobody outside is answered there by choice: the plan is not what stands in the way.
    await setAccountServes({ db: f.db }, f.owner.id, f.org.id, plan.id, "owner");
    await updateAgentEmail(f.db, f.owner.id, f.org.id, lodi.id, { writers: "team" });
    expect(await notice()).toBeNull();
  });

  test("an agent that answers only some people says so while others may write, after what stops more", async () => {
    await world();
    const { agents, machineAccounts, organizations } = schema;
    const set = (values: Partial<typeof agents.$inferInsert>) =>
      f.db.update(agents).set(values).where(eq(agents.id, f.agent.id));
    const notice = async () => {
      const { notice } = await listAgentEmail(f.db, f.owner.id, f.org.id, f.agent.id);
      // Its settings say the same.
      expect((await getAgentEmail(f.db, f.owner.id, f.org.id, f.agent.id)).notice).toBe(notice);
      return notice;
    };
    const writers = (input: Parameters<typeof updateAgentEmail>[4]) =>
      updateAgentEmail(f.db, f.owner.id, f.org.id, f.agent.id, input);
    expect(await notice()).toBeNull();
    for (const audienceMode of ["owner", "people"] as const) {
      await set({ audienceMode });
      expect(await notice()).toBe("audience");
      await writers({ writers: "list", writerRules: ["@example.org"] });
      expect(await notice()).toBe("audience");
      expect((await writers({ writers: "team" })).notice).toBeNull();
      expect(await notice()).toBeNull();
      expect((await writers({ writers: "anyone" })).notice).toBe("audience");
    }
    const { machineId } = await pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, {
      name: "Mac",
      protocol: ACCOUNTS_PROTOCOL,
      exec: true,
    });
    const plan = { id: crypto.randomUUID(), orgId: f.org.id, machineId, kind: "claude_code" as const, label: "Plan" };
    await f.db.insert(machineAccounts).values({ ...plan, status: "active", createdBy: f.owner.id, replyMode: "owner" });
    await set({ brain: "claude_code", brainAccountId: plan.id });
    expect(await notice()).toBe("plan");
    await f.db.update(organizations).set({ standing: "hold" }).where(eq(organizations.id, f.org.id));
    expect(await notice()).toBe("workspace_paused");
  });

  test("one conversation: the oldest first, a held email's text left out, and who let each one go", async () => {
    await world();
    const yes = await asking(await run(f.agent.id, "waiting_approval"), "approved");
    const id = await thread(f.agent, "Order", [
      { direction: "in", fromAddress: "rui@example.com", toAddresses: ["dev@acme.agents.example.com"] },
      { direction: "out", state: "delivered", text: "On its way" },
      { direction: "out", state: "sent", approvalId: yes.id },
      {
        direction: "in",
        state: "held",
        reason: "malware",
        text: "Open this",
        attachments: [{ name: "x", size: 1 }] as never,
      },
    ]);
    const { subject, items } = await readAgentEmailThread(f.db, f.owner.id, f.org.id, f.agent.id, id);
    expect(subject).toBe("Order");
    expect(items.map((i) => [i.state, i.text, i.sentBy])).toEqual([
      ["received", "Hello", null],
      ["delivered", "On its way", "itself"],
      ["sent", "Hello", { userId: f.owner.id }],
      ["held", null, null],
    ]);
    expect(items[3]).toMatchObject({ reason: "malware", attachments: [] });
    // Another agent's conversation is not this one's.
    const other = await make("Ada");
    await expect(readAgentEmailThread(f.db, f.owner.id, f.org.id, other.id, id)).rejects.toMatchObject({
      code: "agent_mail.thread_not_found",
    });
  });

  test("a conversation longer than what is read says it has earlier emails", async () => {
    await world();
    const emails = (n: number) => Array.from({ length: n }, () => ({ direction: "in" as const }));
    const read = async (n: number) => {
      const id = await thread(f.agent, "Order", emails(n));
      const { items, more } = await readAgentEmailThread(f.db, f.owner.id, f.org.id, f.agent.id, id);
      return [items.length, more];
    };
    expect(await read(200)).toEqual([200, false]);
    expect(await read(201)).toEqual([200, true]);
  });

  test("only who edits the agent reads or sets it: its owner, its editors, who manages it", async () => {
    await world();
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    const id = await thread(f.agent, "Order", [{ direction: "in" }]);
    const reads = (who: string) => [
      () => listAgentEmail(f.db, who, f.org.id, f.agent.id),
      () => readAgentEmailThread(f.db, who, f.org.id, f.agent.id, id),
      () => getAgentEmail(f.db, who, f.org.id, f.agent.id),
      () => updateAgentEmail(f.db, who, f.org.id, f.agent.id, { writers: "team" }),
    ];
    for (const read of reads(bia.id)) await expect(read()).rejects.toMatchObject({ code: "agent_mail.not_allowed" });
    await expect(getWorkspaceEmail(f.db, bia.id, f.org.id)).rejects.toThrow();
    await expect(updateWorkspaceEmail(f.db, bia.id, f.org.id, { newAgents: false })).rejects.toThrow();
    // Someone of another workspace learns nothing, not even that the agent is there.
    const stranger = await addUser(f.db, "stranger");
    for (const read of reads(stranger.id))
      await expect(read()).rejects.not.toMatchObject({ code: "agent_mail.not_allowed" });

    await setAgentEditors(f.db, f.owner.id, f.org.id, f.agent.id, { userIds: [bia.id], roleIds: [] });
    for (const read of reads(bia.id)) await read();
    const mine = await make("Ada", { ownerUserId: bia.id });
    expect((await getAgentEmail(f.db, bia.id, f.org.id, mine.id)).address).toBe("ada@acme.agents.example.com");
  });
});

describe("its settings", () => {
  test("the switch and who may write hold for every address it has, and what is left out stays", async () => {
    await world();
    const agent = await make("Ada");
    // One it no longer writes from, and still receives at.
    await f.db.insert(agentAddresses).values({
      orgId: f.org.id,
      agentId: agent.id,
      address: "nina@acme.agents.example.com",
      isCurrent: false,
      state: "ready",
      inboxId: "inbox-old",
    });
    const rows = () => f.db.select().from(agentAddresses).where(eq(agentAddresses.agentId, agent.id));
    expect((await rows()).map((r) => r.address).sort()).toEqual([
      "ada@acme.agents.example.com",
      "nina@acme.agents.example.com",
    ]);
    const saved = await updateAgentEmail(f.db, f.owner.id, f.org.id, agent.id, {
      writers: "list",
      writerRules: ["Rui@Example.com ", "@shop.example", "rui@example.com"],
    });
    expect(saved).toMatchObject({
      address: "ada@acme.agents.example.com",
      enabled: true,
      writers: "list",
      writerRules: ["rui@example.com", "@shop.example"],
    });
    const off = await updateAgentEmail(f.db, f.owner.id, f.org.id, agent.id, { enabled: false });
    expect(off).toMatchObject({ state: "off", writers: "list" });
    for (const r of await rows())
      expect(r).toMatchObject({ enabled: false, writers: "list", writerRules: ["rui@example.com", "@shop.example"] });
    const from = Date.now();
    await updateAgentEmail(f.db, f.owner.id, f.org.id, agent.id, { enabled: true });
    // On again from now: what came while it was off stays out, at the old address too.
    for (const r of await rows()) {
      expect(r.enabled).toBe(true);
      expect(r.receivesFrom?.getTime()).toBeGreaterThanOrEqual(from - 1_000);
    }
    const audits = await f.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.orgId, f.org.id), eq(auditLog.action, "agent.email_changed")));
    expect(audits).toHaveLength(3);
  });

  test("an agent the sweep has not reached yet reads as on its way, or off where new agents get none", async () => {
    await world();
    await f.db.delete(agentAddresses);
    const read = () => getAgentEmail(f.db, f.owner.id, f.org.id, f.agent.id);
    expect(await read()).toMatchObject({ address: null, enabled: true, state: "creating" });
    await updateWorkspaceEmail(f.db, f.owner.id, f.org.id, { newAgents: false });
    expect(await read()).toMatchObject({ address: null, enabled: false, state: "off" });
    // Who may write is kept on the address it would have got.
    const saved = await updateAgentEmail(f.db, f.owner.id, f.org.id, f.agent.id, { writers: "team" });
    expect(saved).toMatchObject({ enabled: false, writers: "team" });
    expect(saved.address).toEndWith("@acme.agents.example.com");
  });

  test("who may write, with no address yet and none to be had, fails and says nothing changed", async () => {
    await world();
    const ada = await make("Ada");
    await f.db.delete(agentAddresses).where(eq(agentAddresses.agentId, ada.id));
    await f.db.execute(sql`alter table mail_names rename to mail_names_away`);
    await expect(updateAgentEmail(f.db, f.owner.id, f.org.id, ada.id, { writers: "team" })).rejects.toThrow();
    const audited = await f.db.select().from(auditLog).where(eq(auditLog.action, "agent.email_changed"));
    expect(audited).toEqual([]);
  });

  test("an entry that is neither an address nor a domain saves nothing", async () => {
    await world();
    await expect(
      updateAgentEmail(f.db, f.owner.id, f.org.id, f.agent.id, {
        enabled: false,
        writers: "list",
        writerRules: ["rui@example.com", "everyone"],
      }),
    ).rejects.toMatchObject({ code: "agent_mail.rule", params: { entry: "everyone" } });
    // One Postgres refuses, and one that no sender would ever match.
    for (const entry of ["a\0b@example.com", "a\u0007b@example.com", "ab@exa\u0007mple.com"])
      await expect(
        updateAgentEmail(f.db, f.owner.id, f.org.id, f.agent.id, { writerRules: [entry] }),
      ).rejects.toMatchObject({ code: "agent_mail.rule", params: { entry } });
    expect(await getAgentEmail(f.db, f.owner.id, f.org.id, f.agent.id)).toMatchObject({
      enabled: true,
      writers: "anyone",
      writerRules: [],
    });
  });

  test("the workspace: whether new agents get one, and many switches at once", async () => {
    await world();
    const ada = await make("Ada");
    const bob = await make("Bob", { email: false });
    const start = await getWorkspaceEmail(f.db, f.owner.id, f.org.id);
    expect(start).toMatchObject({
      domain: "agents.example.com",
      suffix: "@acme.agents.example.com",
      newAgents: true,
    });
    expect(start.agents.find((a) => a.agentId === bob.id)).toMatchObject({ enabled: false, state: "off" });
    // Only what moved is what Undo puts back.
    const off = await updateWorkspaceEmail(f.db, f.owner.id, f.org.id, {
      newAgents: false,
      agentIds: [ada.id, bob.id],
      enabled: false,
    });
    expect(off.changed).toEqual([ada.id]);
    expect(off.newAgents).toBe(false);
    expect((await getAgentEmail(f.db, f.owner.id, f.org.id, (await make("Cida")).id)).enabled).toBe(false);
    const on = await updateWorkspaceEmail(f.db, f.owner.id, f.org.id, { agentIds: "all", enabled: true });
    expect(on.agents.every((a) => a.enabled)).toBe(true);
    await expect(updateWorkspaceEmail(f.db, f.owner.id, f.org.id, { enabled: true })).rejects.toThrow("go together");
    await expect(
      updateWorkspaceEmail(f.db, f.owner.id, f.org.id, { agentIds: [crypto.randomUUID()], enabled: true }),
    ).rejects.toThrow("Agent not found");
  });

  test("all of them is every agent there is, archived and private ones too, whoever turns the switch", async () => {
    await world();
    const [old, hidden] = [await make("Ada"), await make("Bob")];
    await archiveAgent(f.db, f.owner.id, f.org.id, old.id);
    await f.db.update(schema.agents).set({ audienceMode: "owner" }).where(eq(schema.agents.id, hidden.id));
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    const ops = await createRole(f.db, f.owner.id, f.org.id, { name: "Ops", permissions: ["configure"] });
    await setMemberRoles(f.db, f.owner.id, f.org.id, bia.id, [ops.id]);

    const off = await updateWorkspaceEmail(f.db, bia.id, f.org.id, { agentIds: "all", enabled: false });
    for (const id of [f.agent.id, old.id, hidden.id]) expect((await currentAddress(f.db, id))?.enabled).toBe(false);
    // Her lists still don't name the one that isn't hers to see, nor may she by its id.
    expect(off.agents.map((a) => a.agentId)).not.toContain(hidden.id);
    await expect(
      updateWorkspaceEmail(f.db, bia.id, f.org.id, { agentIds: [hidden.id], enabled: true }),
    ).rejects.toThrow("Agent not found");
  });

  test("a switch of many agents takes no more statements than one of a few", async () => {
    await world();
    const all = (enabled: boolean) =>
      countQueries(() => updateWorkspaceEmail(f.db, f.owner.id, f.org.id, { agentIds: "all", enabled }));
    const many = async (from: number, to: number) => {
      for (let n = from; n < to; n++) await make(`Agent${n}`);
      await f.db.update(agentAddresses).set({ state: "ready", inboxId: sql`'inbox-' || ${agentAddresses.id}` });
    };
    await many(0, 2);
    const few = { off: await all(false), on: await all(true) };
    await many(2, 12);
    const more = { off: await all(false), on: await all(true) };
    expect(more.off.result.changed).toHaveLength(13);
    expect(more.on.result.changed).toHaveLength(13);
    expect([more.off.queries, more.on.queries]).toEqual([few.off.queries, few.on.queries]);
  });

  test("many turned on at once ask for their inboxes a hundred at a time, and the sweep waits for them", async () => {
    await world();
    await updateWorkspaceEmail(f.db, f.owner.id, f.org.id, { newAgents: false });
    const base = await make("Ada", { email: false });
    // One turned off, whose inbox was never made, and the rest with no address at all.
    await f.db.execute(sql`insert into agents (id, org_id, name, handle, model)
      select gen_random_uuid(), ${f.org.id}, 'Agent ' || n, 'agent' || n, ${base.model} from generate_series(1, 101) n`);
    await f.db.delete(outbox);
    const start = Date.now();
    await updateWorkspaceEmail(f.db, f.owner.id, f.org.id, { agentIds: "all", enabled: true });
    const jobs = await f.db.select().from(outbox).where(eq(outbox.kind, "agent_mail.provision"));
    const late = jobs.filter((job) => job.nextAttemptAt.getTime() > start + 11 * 60_000);
    expect(jobs.length - late.length).toBe(100);
    expect(late.length).toBeGreaterThan(0);
    // The late ones have a job still: none is taken for stuck in the quarter of an hour after it is due.
    const waiting = await f.db
      .select()
      .from(agentAddresses)
      .where(gt(agentAddresses.updatedAt, new Date(start + 11 * 60_000)));
    expect(waiting).toHaveLength(late.length);
  });

  test("turned on together, an inbox that was never made or failed is asked for again", async () => {
    await world();
    const [ada, bob] = [await make("Ada"), await make("Bob", { email: false })];
    await f.db.update(agentAddresses).set({ state: "failed" }).where(eq(agentAddresses.agentId, ada.id));
    const none = await make("Cida");
    await f.db.delete(agentAddresses).where(eq(agentAddresses.agentId, none.id));
    const { changed } = await updateWorkspaceEmail(f.db, f.owner.id, f.org.id, { agentIds: "all", enabled: true });
    // Ada's was on already, and Cida's would have started on.
    expect(changed).toEqual([bob.id]);
    for (const { id } of [ada, bob])
      expect(await currentAddress(f.db, id)).toMatchObject({ enabled: true, state: "creating", attempt: 1 });
    expect(await currentAddress(f.db, none.id)).toMatchObject({ enabled: true, state: "creating" });
  });
});

test("where agents have no email, every read refuses with one code and nothing names it", async () => {
  f = await setup();
  const [who, org, agent] = [f.owner.id, f.org.id, f.agent.id];
  for (const read of [
    () => listAgentEmail(f.db, who, org, agent),
    () => readAgentEmailThread(f.db, who, org, agent, crypto.randomUUID()),
    () => getAgentEmail(f.db, who, org, agent),
    () => updateAgentEmail(f.db, who, org, agent, { enabled: true }),
    () => getWorkspaceEmail(f.db, who, org),
    () => updateWorkspaceEmail(f.db, who, org, { newAgents: false }),
  ])
    await expect(read()).rejects.toMatchObject({ code: "agent_mail.off" });
  expect((await listMemberships(f.db, who))[0]).not.toHaveProperty("agentMail");
  expect((await operatorOrg(f.db, org))?.agentMail).toBeNull();
});

test("how the workspace's emails fare is in every read of it, the operator's too", async () => {
  await world();
  const fares = async (state: "delivered" | "bounced", count: number) =>
    void (await thread(
      f.agent,
      state,
      Array.from({ length: count }, () => ({ direction: "out" as const, state, at: new Date() })),
    ));
  await fares("delivered", 180);
  const reads = async () => {
    const [list, settings, workspace, operator] = await Promise.all([
      listAgentEmail(f.db, f.owner.id, f.org.id, f.agent.id),
      getAgentEmail(f.db, f.owner.id, f.org.id, f.agent.id),
      getWorkspaceEmail(f.db, f.owner.id, f.org.id),
      operatorOrg(f.db, f.org.id),
    ]);
    const all = [list.health, settings.health, workspace.health, operator?.agentMail?.health];
    for (const health of all) expect(health).toEqual(list.health);
    return list.health;
  };
  expect(await reads()).toEqual({ status: "ok", metric: null, rate: 0, limit: 0, sent: 0, resumesAt: null });
  await fares("bounced", 20);
  expect(await reads()).toEqual({
    status: "paused",
    metric: "bounce",
    rate: 0.1,
    limit: 0.05,
    sent: 200,
    resumesAt: expect.stringMatching(/T00:00:00\.000Z$/),
  });
});

test("the operator reads counts by state, of the last days, and no address", async () => {
  await world();
  await make("Bob", { email: false });
  const now = { at: new Date() };
  await thread(f.agent, "Order", [
    { direction: "in", ...now },
    { direction: "in", state: "held", ...now },
    { direction: "out", state: "delivered", ...now },
    { direction: "out", state: "bounced", ...now },
    { direction: "out", state: "complained", ...now },
    { direction: "out", state: "failed", ...now },
  ]);
  await thread(f.agent, "Three days ago", [
    { direction: "out", state: "sent", at: new Date(now.at.getTime() - 3 * 86_400_000) },
  ]);
  await thread(f.agent, "Long ago", [{ direction: "out", state: "bounced", at: new Date("2020-01-01") }]);
  const read = (await operatorOrg(f.db, f.org.id))?.agentMail;
  expect(read?.addresses).toEqual({ on: 0, off: 1, creating: 1, failed: 0 });
  expect(read?.emails).toEqual({ received: 2, held: 1, sent: 4, sent2Days: 3, bounced: 1, complained: 1 });
  expect(JSON.stringify(read)).not.toContain("@");
});
