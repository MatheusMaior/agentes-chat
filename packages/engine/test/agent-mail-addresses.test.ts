import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createFakeMillionSend, orgTopic } from "@agenteschat/adapters";
import { and, countQueries, eq, inArray, isNull, rowsOf, schema, sql, tracingLogger } from "@agenteschat/db";
import { issuedBy } from "@agenteschat/db/testing";
import {
  AGENT_MAIL_PROVISION_JOB,
  AGENT_MAIL_RELEASE_JOB,
  AGENT_MAIL_RENAME_JOB,
  addressForNewAgent,
  BACKFILL_PAGES,
  cleanAgentMail,
  createAgent,
  createAgentMailSweep,
  createOrganization,
  currentAddress,
  deleteAgent,
  drainOutbox,
  fromNames,
  getAgentEmail,
  giveAddress,
  INBOXES_PER_TURN,
  indexSource,
  insertMessage,
  LONG_JOB_KINDS,
  listMemberships,
  mailRoomKey,
  purgeWorkspace,
  requestReset,
  resetWorkspace,
  scheduleDeletion,
  setAddressEnabled,
  setAgentMailServer,
  sha256,
  updateAgent,
  updateOrganization,
  updateOrgSettings,
} from "../src";
import { addUser, type Fixture, insertRuns, setup } from "./fixtures";

/** Agents' own email addresses (ADR 0333): their names, their inboxes and what becomes of both. */

let f: Fixture;
let ms: ReturnType<typeof createFakeMillionSend>;
beforeEach(() => {
  ms = createFakeMillionSend({ domain: "agents.example.com" });
});
afterEach(async () => {
  setAgentMailServer(null);
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const { agentAddresses, agentMailItems, agentMailThreads, agents, mailNames, organizationSettings, outbox } = schema;
const MODEL = { model: "claude-sonnet-5-5" };
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const later = (ms: number) => new Date(Date.now() + ms);

/** The workspace "Acme" and its agent `@dev`, made before the feature came. */
async function world(options: Parameters<typeof setup>[0] = {}) {
  f = await setup(options);
  setAgentMailServer(ms.mail);
}
const make = (name: string, more: { handle?: string; email?: boolean } = {}, orgId = f.org.id, by = f.owner.id) =>
  createAgent(f.db, by, orgId, { name, handle: name.toLowerCase(), ...more }, MODEL);
const address = async (agentId: string) => (await currentAddress(f.db, agentId))?.address ?? null;
const drain = (now?: Date) => drainOutbox(f.db, f.handlers, { now });
/** Everything the workspace's open apps hear from now on. */
function listenOrg() {
  const heard: unknown[] = [];
  f.pubsub.subscribe(orgTopic(f.org.id), (e) => heard.push(e));
  return heard;
}
const AGENTS_CHANGED = { type: "org.broadcast", event: { type: "agents.changed" } };
const inboxes = () => [...ms.inboxes.values()].map((i) => i.address).sort();
const jobs = (kind: string) => f.db.select().from(outbox).where(eq(outbox.kind, kind));
const remove = (agentId: string) => deleteAgent({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, agentId);
async function workspace(name: string) {
  const owner = await addUser(f.db, "bia");
  const { organization } = await createOrganization(f.db, owner.id, { name });
  return { orgId: organization.id, owner: owner.id };
}
/** The address of the first agent of a new workspace called `name`. */
async function firstAddress(name: string) {
  const { orgId, owner } = await workspace(name);
  return address((await make("Ada", {}, orgId, owner)).id);
}

/** An email conversation of the agent's, with its room, an email in and one out, and search holding the text. */
async function conversation(agentId: string, text: string, at = new Date()) {
  const own = await currentAddress(f.db, agentId);
  if (!own) throw new Error("no address");
  const threadId = crypto.randomUUID();
  const [room] = await f.db
    .insert(schema.channels)
    .values({
      orgId: f.org.id,
      name: `mail-${threadId.slice(0, 8)}`,
      visibility: "private",
      kind: "dm",
      dmKey: mailRoomKey(agentId, threadId),
    })
    .returning();
  if (!room) throw new Error("no room");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, agentId });
  const message = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: room.id,
    author: { type: "agent", agentId, runId: null, stretchId: null, hop: 0 },
    body: text,
  });
  await indexSource(f.context, { orgId: f.org.id, kind: "message", sourceId: message.id });
  const of = { orgId: f.org.id, agentId, addressId: own.id };
  await f.db.insert(agentMailThreads).values({
    ...of,
    id: threadId,
    providerThreadId: crypto.randomUUID(),
    subject: text,
    outsider: true,
    roomId: room.id,
    lastAt: at,
  });
  const item = { ...of, threadId, subject: text, text, at };
  await f.db.insert(agentMailItems).values([
    { ...item, direction: "in", state: "received", fromAddress: "rui@example.com" },
    { ...item, direction: "out", state: "bounced", toAddresses: ["rui@example.com"], fromName: "Ada" },
  ]);
  return { threadId, room };
}

describe("names", () => {
  test("an address is the handle at the workspace's subdomain, and no two are alike", async () => {
    await world();
    expect(await address((await make("Ada")).id)).toBe("ada@acme.agents.example.com");
    expect(await firstAddress("Acme")).toBe("ada@acme-2.agents.example.com");
    expect(await firstAddress("ACME!")).toBe("ada@acme-3.agents.example.com");
  });

  test("reserved, non-Latin, empty and long names still make an address", async () => {
    await world();
    expect(await firstAddress("Support")).toBe("ada@support-2.agents.example.com");
    expect(await firstAddress("Links")).toBe("ada@links-2.agents.example.com");
    expect(await firstAddress("Ação & Reação")).toBe("ada@acao-reacao.agents.example.com");
    expect(await firstAddress("example.com")).toBe("ada@example-com.agents.example.com");
    expect(await firstAddress("佐藤商店")).toMatch(/^ada@team-[a-z0-9]{6}\.agents\.example\.com$/);
    expect(await firstAddress("🌴")).toMatch(/^ada@team-[a-z0-9]{6}\.agents\.example\.com$/);
    // Cut at 24 characters, where a dash would end the label.
    expect(await firstAddress("Twenty three characters x and more")).toBe(
      "ada@twenty-three-characters.agents.example.com",
    );
    for (const handle of ["postmaster", "admin", "no-reply"]) {
      const made = await make("Ada", { handle });
      expect(await address(made.id)).toBe(`${handle}-agent@acme.agents.example.com`);
    }
  });

  test("after nine of a name, the next ends in random characters", async () => {
    await world();
    for (let n = 1; n <= 9; n++) await firstAddress("Globex");
    expect(await firstAddress("Globex")).toMatch(/^ada@globex-[a-z0-9]{6}\.agents\.example\.com$/);
  });

  test("a deleted agent's address and a purged workspace's name are never given again, and stay unreadable", async () => {
    await world();
    const ada = await make("Ada");
    await remove(ada.id);
    expect(await address((await make("Ada")).id)).toBe("ada-2@acme.agents.example.com");

    const gone = await workspace("Globex");
    await make("Ada", {}, gone.orgId, gone.owner);
    await scheduleDeletion({ db: f.db }, gone.owner, gone.orgId, "owner");
    await f.db
      .update(schema.organizations)
      .set({ deletionDueAt: later(-MINUTE) })
      .where(eq(schema.organizations.id, gone.orgId));
    expect(await purgeWorkspace({ db: f.db }, gone.orgId)).toBe(true);
    expect(await firstAddress("Globex")).toBe("ada@globex-2.agents.example.com");

    const names = await f.db.select().from(mailNames);
    expect(names.map((n) => n.nameHash)).toContain(sha256("slug:globex"));
    for (const { nameHash } of names) expect(nameHash).toMatch(/^[0-9a-f]{64}$/);
  });

  test("a rename leaves the address and changes the name people see; one that goes back is seen too", async () => {
    await world();
    const ada = await make("Ada");
    await drain();
    const sender = () => [...ms.inboxes.values()].find((i) => i.address.startsWith("ada"))?.fromName;
    expect(sender()).toBe("Ada, AI agent at Acme");
    for (const [name, handle] of [
      ["Grace", "grace"],
      ["Ada", "ada"],
    ] as const) {
      await updateAgent(f.db, f.owner.id, f.org.id, ada.id, { name, handle });
      await drain();
      expect(sender()).toBe(`${name}, AI agent at Acme`);
    }
    await updateOrganization(f.db, f.owner.id, f.org.id, { name: "Globex" });
    await drain();
    expect(sender()).toBe("Ada, AI agent at Globex");
    // From the settings screens too; saving the name it has asks for nothing.
    await updateOrgSettings(f.db, f.owner.id, f.org.id, { name: "Initech" });
    await drain();
    expect(sender()).toBe("Ada, AI agent at Initech");
    const asked = (await jobs(AGENT_MAIL_RENAME_JOB)).length;
    await updateOrgSettings(f.db, f.owner.id, f.org.id, { name: " Initech ", context: "We print reports." });
    expect(await jobs(AGENT_MAIL_RENAME_JOB)).toHaveLength(asked);
    expect(await address(ada.id)).toBe("ada@acme.agents.example.com");
    expect(await address((await make("Bob")).id)).toBe("bob@acme.agents.example.com");
  });

  test("renamed while its inbox was being made, the inbox gets the new name, late if the provider is busy", async () => {
    await world();
    const ada = await make("Ada");
    const { createInbox } = ms.mail;
    ms.mail.createInbox = async (input) => {
      const made = await createInbox(input);
      await updateAgent(f.db, f.owner.id, f.org.id, ada.id, { name: "Grace" });
      return made;
    };
    ms.next("PATCH /inboxes", { status: 429, name: "rate_limit_exceeded" });
    await drain();
    expect((await currentAddress(f.db, ada.id))?.state).toBe("ready");
    await drain(later(MINUTE));
    expect([...ms.inboxes.values()].map((i) => i.fromName)).toEqual(["Grace, AI agent at Acme"]);
  });

  test("renamed in a transaction still open when its inbox is saved, the inbox gets the new name", async () => {
    await world();
    const ada = await make("Ada");
    // What making it reads and saves while the rename isn't committed: the old name, twice.
    const own = await currentAddress(f.db, ada.id);
    const { inboxId } = await ms.mail.createInbox({
      address: own?.address ?? "",
      fromNames: fromNames("Ada", "Acme"),
    });
    await f.db.delete(outbox).where(eq(outbox.kind, "agent_mail.provision"));
    await updateAgent(f.db, f.owner.id, f.org.id, ada.id, { name: "Grace" });
    await f.db.update(agentAddresses).set({ inboxId, state: "ready" }).where(eq(agentAddresses.agentId, ada.id));
    await drain();
    expect(ms.inboxes.get(inboxId)?.fromName).toBe("Grace, AI agent at Acme");
  });

  test("two renames that cross end on the newer name", async () => {
    await world();
    const ada = await make("Ada");
    await drain();
    const { renameInbox } = ms.mail;
    let crossed = false;
    ms.mail.renameInbox = async (inboxId, names) => {
      if (!crossed) {
        crossed = true;
        // The newer rename, whole, between this one's read and its call.
        await updateAgent(f.db, f.owner.id, f.org.id, ada.id, { name: "Hopper" });
        await f.db.delete(outbox).where(eq(outbox.kind, "agent_mail.rename"));
        await renameInbox(inboxId, fromNames("Hopper", "Acme"));
      }
      return renameInbox(inboxId, names);
    };
    await updateAgent(f.db, f.owner.id, f.org.id, ada.id, { name: "Grace" });
    await drain();
    expect([...ms.inboxes.values()].map((i) => i.fromName)).toEqual(["Hopper, AI agent at Acme"]);
  });

  test("renamed between two attempts, the first having made the inbox, the second puts the new name on it", async () => {
    await world();
    ms.next("POST /inboxes", "lost");
    const ada = await make("Ada");
    await drain();
    expect([...ms.inboxes.values()].map((i) => i.fromName)).toEqual(["Ada, AI agent at Acme"]);
    await updateAgent(f.db, f.owner.id, f.org.id, ada.id, { name: "Grace" });
    await drain(later(MINUTE));
    expect((await currentAddress(f.db, ada.id))?.state).toBe("ready");
    expect([...ms.inboxes.values()].map((i) => i.fromName)).toEqual(["Grace, AI agent at Acme"]);
  });

  test("a workspace called like a link or a phone number costs the From name, never the inbox", async () => {
    await world();
    for (const name of ["example.com", "Call +55 11 5555 0100"]) {
      const { orgId, owner } = await workspace(name);
      const ada = await make("Ada", {}, orgId, owner);
      await drain();
      const own = await currentAddress(f.db, ada.id);
      expect(own?.state).toBe("ready");
      expect(ms.inboxes.get(own?.inboxId ?? "")?.fromName).toBe("Ada, AI agent");
    }
  });

  test("From names hold nothing a header reads, and at most 78 characters", () => {
    expect(fromNames('Ada "<x@y>"', "Acme\r\nBcc: z")).toEqual([
      "Ada x y, AI agent at Acme Bcc z",
      "Ada x y, AI agent",
      "AI agent",
    ]);
    expect(fromNames("🌴".repeat(60), "W".repeat(200)).every((n) => n.length <= 78 && !/\p{Surrogate}/u.test(n))).toBe(
      true,
    );
    expect(fromNames("@", "")).toEqual(["AI agent"]);
  });
});

describe("making the inbox", () => {
  test("a new agent has its address at once, and its inbox from a job", async () => {
    await world();
    const ada = await make("Ada");
    expect(await currentAddress(f.db, ada.id)).toMatchObject({ state: "creating", enabled: true, inboxId: null });
    expect(ms.calls).toEqual([]);
    const heard = listenOrg();
    await drain();
    expect(await currentAddress(f.db, ada.id)).toMatchObject({ state: "ready", enabled: true });
    expect(inboxes()).toEqual(["ada@acme.agents.example.com"]);
    // The apps show its address where they said it was on its way.
    expect(heard).toContainEqual(expect.objectContaining(AGENTS_CHANGED));
  });

  test("the provider being down never keeps an agent from being made; the sweep asks again until it answers", async () => {
    await world();
    ms.next("POST /inboxes", "unreachable", 1000);
    const ada = await make("Ada");
    const turn = createAgentMailSweep(f.db);
    let at = Date.now();
    const pass = async () => {
      // Each job's own attempts, then the sweep's next one.
      for (let i = 0; i < 6; i++) {
        at += 11 * MINUTE;
        await drain(new Date(at));
      }
      await f.db.update(agentAddresses).set({ updatedAt: new Date(0) });
      await turn();
    };
    for (let n = 0; n < 5; n++) await pass();
    expect(await currentAddress(f.db, ada.id)).toMatchObject({ state: "creating", attempt: 5 });
    await pass();
    expect(await currentAddress(f.db, ada.id)).toMatchObject({ state: "failed", attempt: 5 });
    // Failed, it is tried once a day.
    await turn(later(60 * MINUTE));
    expect((await currentAddress(f.db, ada.id))?.attempt).toBe(5);
    await turn(later(DAY + MINUTE));
    expect(await currentAddress(f.db, ada.id)).toMatchObject({ state: "failed", attempt: 6 });
    ms.mail.createInbox = createFakeMillionSend({ domain: "agents.example.com" }).mail.createInbox;
    await drain(new Date(at + DAY));
    expect(await currentAddress(f.db, ada.id)).toMatchObject({ state: "ready" });
  });

  test("a refusal that won't pass reads as failed at once, and turning it on tries again", async () => {
    await world();
    ms.next("POST /inboxes", { status: 403, name: "validation_error" });
    const ada = await make("Ada");
    const heard = listenOrg();
    await drain();
    expect((await currentAddress(f.db, ada.id))?.state).toBe("failed");
    expect(heard).toContainEqual(expect.objectContaining(AGENTS_CHANGED));
    expect((await setAddressEnabled(f.db, ada, true))?.state).toBe("creating");
    await drain();
    expect((await currentAddress(f.db, ada.id))?.state).toBe("ready");
  });

  test("what fails every agent's inbox alike is reported once an hour, not once per agent", async () => {
    await world();
    const reported = async (names: string[], attempts = 0) => {
      for (const name of names) await make(name);
      await f.db.update(outbox).set({ attempts }).where(eq(outbox.status, "pending"));
      const seen: unknown[] = [];
      await drainOutbox(f.db, f.handlers, {
        onError: (_, error) => seen.push((error as { reported?: boolean }).reported ?? false),
      });
      await f.db.update(outbox).set({ status: "done" });
      return seen.sort();
    };
    ms.next("POST /inboxes", { status: 403, name: "plan_limit_reached" }, 3);
    expect(await reported(["Ada", "Bob", "Eve"])).toEqual([false, true, true]);
    // An outage counts once its last attempts fail; the ones before take no turn.
    ms.next("POST /inboxes", "unreachable", 4);
    expect(await reported(["Dan", "Kim"])).toEqual([false, false]);
    expect(await reported(["Lea", "Max"], 4)).toEqual([false, true]);
    ms.state.apiKey = "another-key-not-real";
    expect(await reported(["Noa", "Pia", "Sam"])).toEqual([false, true, true]);
  });

  test("an inbox saved while the sweep was at it is kept", async () => {
    await world();
    const [ada, bob, eve] = [await make("Ada"), await make("Bob"), await make("Eve")];
    const set = (agentId: string, values: Partial<typeof agentAddresses.$inferInsert>) =>
      f.db.update(agentAddresses).set(values).where(eq(agentAddresses.agentId, agentId));
    await set(ada.id, { updatedAt: new Date(0) });
    await set(bob.id, { updatedAt: new Date(1000), attempt: 5 });
    await set(eve.id, { updatedAt: new Date(2000) });
    // The two others' jobs end as the sweep, which has read all three, comes to the first.
    await f.db.execute(sql`create function others_ready() returns trigger language plpgsql as $$ begin
      update agent_addresses set inbox_id = id::text, state = 'ready' where agent_id <> new.agent_id;
      return null; end $$`);
    await f.db.execute(
      sql.raw(`create trigger others_ready after update on agent_addresses
        for each row when (new.agent_id = '${ada.id}') execute function others_ready()`),
    );
    await createAgentMailSweep(f.db)();
    expect(await currentAddress(f.db, ada.id)).toMatchObject({ state: "creating", attempt: 1 });
    for (const { id } of [bob, eve]) {
      const own = await currentAddress(f.db, id);
      expect(own).toMatchObject({ state: "ready", inboxId: own?.id });
    }
  });

  test("a workspace on hold has its agents' addresses kept, and their inboxes made once it is open", async () => {
    await world();
    const standing = (value: "hold" | "active") =>
      f.db.update(schema.organizations).set({ standing: value }).where(eq(schema.organizations.id, f.org.id));
    await standing("hold");
    const ada = await make("Ada");
    const bob = await make("Bob", { email: false });
    await setAddressEnabled(f.db, bob, true);
    await drain();
    const turn = createAgentMailSweep(f.db);
    expect(await turn(later(DAY))).toBe(0);
    expect(ms.calls).toEqual([]);
    expect(await currentAddress(f.db, ada.id)).toMatchObject({ state: "creating", attempt: 0 });
    await standing("active");
    await turn(later(DAY));
    await drain();
    for (const { id } of [ada, bob]) expect((await currentAddress(f.db, id))?.state).toBe("ready");
  });

  test("an address the provider already has is taken over, not made twice", async () => {
    await world();
    ms.next("POST /inboxes", "lost");
    const ada = await make("Ada");
    await drain();
    expect((await currentAddress(f.db, ada.id))?.inboxId).toBeNull();
    await drain(later(MINUTE));
    expect(await currentAddress(f.db, ada.id)).toMatchObject({ state: "ready", inboxId: [...ms.inboxes.keys()][0] });
    expect(ms.inboxes.size).toBe(1);
  });

  test("an agent deleted while its inbox is being made leaves none", async () => {
    await world();
    const ada = await make("Ada");
    const { createInbox } = ms.mail;
    ms.mail.createInbox = async (input) => {
      // Deleted, and its release already run, before the provider makes it.
      await remove(ada.id);
      await ms.mail.deleteInbox(input.address);
      await f.db.update(outbox).set({ status: "done" }).where(eq(outbox.kind, AGENT_MAIL_RELEASE_JOB));
      return createInbox(input);
    };
    await drain();
    expect(inboxes()).toEqual([]);
    // Or between two attempts, the first having made it.
    ms.mail.createInbox = createInbox;
    ms.next("POST /inboxes", "lost");
    const bob = await make("Bob");
    await drain();
    expect(inboxes()).toHaveLength(1);
    await remove(bob.id);
    await f.db
      .update(outbox)
      .set({ status: "done" })
      .where(and(eq(outbox.kind, AGENT_MAIL_RELEASE_JOB), eq(outbox.status, "pending")));
    await drain(later(MINUTE));
    expect(inboxes()).toEqual([]);
  });

  test("nor does one deleted during the last attempt, whose inbox the provider makes late and never tells", async () => {
    await world();
    const ada = await make("Ada");
    const { createInbox } = ms.mail;
    ms.mail.createInbox = async (input) => {
      await remove(ada.id);
      await drainOutbox(f.db, { [AGENT_MAIL_RELEASE_JOB]: f.handlers[AGENT_MAIL_RELEASE_JOB] as never });
      ms.next("POST /inboxes", "lost");
      return createInbox(input);
    };
    await f.db.update(outbox).set({ attempts: 4 }).where(eq(outbox.kind, AGENT_MAIL_PROVISION_JOB));
    await drain();
    expect((await jobs(AGENT_MAIL_PROVISION_JOB)).map((j) => j.status)).toEqual(["failed"]);
    expect(inboxes()).toEqual(["ada@acme.agents.example.com"]);
    await drain(later(5 * MINUTE));
    expect(inboxes()).toEqual([]);
  });

  test("an inbox's deletion is tried again whatever refused it", async () => {
    await world();
    const ada = await make("Ada");
    await drain();
    await remove(ada.id);
    ms.next("GET /inboxes", { status: 403, name: "restricted_api_key" });
    ms.next("DELETE /inboxes", { status: 408 });
    await drain();
    await drain(later(MINUTE));
    expect(inboxes()).toHaveLength(1);
    await drain(later(10 * MINUTE));
    expect(inboxes()).toEqual([]);
  });
});

describe("on and off", () => {
  test("off keeps the address and its inbox; on again, what came meanwhile stays out", async () => {
    await world();
    const ada = await make("Ada");
    await drain();
    const before = await currentAddress(f.db, ada.id);
    expect(await setAddressEnabled(f.db, ada, false)).toMatchObject({ enabled: false, state: "ready" });
    expect(inboxes()).toHaveLength(1);
    const on = await setAddressEnabled(f.db, ada, true);
    expect(on).toMatchObject({ enabled: true, inboxId: before?.inboxId, address: before?.address });
    expect(on?.receivesFrom.getTime()).toBeGreaterThan(before?.receivesFrom.getTime() ?? 0);
    // Asked for twice, nothing moves.
    expect(await setAddressEnabled(f.db, ada, true)).toEqual(on);
  });

  test("made without email, an agent has its name kept and no inbox, until someone turns it on", async () => {
    await world();
    const ada = await make("Ada", { email: false });
    expect(await currentAddress(f.db, ada.id)).toMatchObject({ enabled: false, inboxId: null });
    await createAgentMailSweep(f.db)(later(2 * DAY));
    await drain();
    expect(inboxes()).not.toContain("ada@acme.agents.example.com");
    await setAddressEnabled(f.db, ada, true);
    await drain();
    expect(inboxes()).toContain("ada@acme.agents.example.com");
  });

  test("where new agents get none, they start off, older ones are left alone, and a creator may still ask", async () => {
    await world();
    await f.db
      .insert(organizationSettings)
      .values({ orgId: f.org.id, mailNewAgents: false })
      .onConflictDoUpdate({
        target: organizationSettings.orgId,
        set: { mailNewAgents: false },
      });
    const ada = await make("Ada");
    const bob = await make("Bob", { email: true });
    expect((await currentAddress(f.db, ada.id))?.enabled).toBe(false);
    expect((await currentAddress(f.db, bob.id))?.enabled).toBe(true);
    const turn = createAgentMailSweep(f.db);
    expect(await turn()).toBe(0);
    expect(await currentAddress(f.db, f.agent.id)).toBeNull();
    // The workspace changes its mind: the agent turned off by that choice stays off.
    await f.db.update(organizationSettings).set({ mailNewAgents: true });
    expect(await turn()).toBe(1);
    expect((await currentAddress(f.db, f.agent.id))?.enabled).toBe(true);
    expect((await currentAddress(f.db, ada.id))?.enabled).toBe(false);
  });

  test("a failure giving the address costs the agent nothing, unless its creator turned email off", async () => {
    await world();
    await f.db.execute(sql`create function no_address() returns trigger language plpgsql as
      $$ begin raise exception 'not now'; end $$`);
    await f.db.execute(sql`create trigger no_address before insert on agent_addresses
      for each row execute function no_address()`);
    const ada = await make("Ada");
    expect(await currentAddress(f.db, ada.id)).toBeNull();
    await expect(f.db.transaction((tx) => addressForNewAgent(tx as never, ada, false))).rejects.toThrow();
    await f.db.execute(sql`drop function no_address cascade`);
    await createAgentMailSweep(f.db)();
    // The name tried first went back with the attempt.
    expect(await address(ada.id)).toBe("ada@acme.agents.example.com");
  });

  test("only the workspaces the operator listed have any of it", async () => {
    await world();
    const other = await workspace("Globex");
    setAgentMailServer(ms.mail, [f.org.id]);
    const theirs = await make("Ada", {}, other.orgId, other.owner);
    expect(await currentAddress(f.db, theirs.id)).toBeNull();
    expect(await setAddressEnabled(f.db, theirs, true)).toBeNull();
    const turn = createAgentMailSweep(f.db);
    await turn();
    const rows = await f.db.select().from(agentAddresses);
    expect(rows.map((r) => [r.orgId, r.agentId])).toEqual([[f.org.id, f.agent.id]]);
    // Taken off the list: what waits there stops, and its inboxes can still go.
    await drain();
    setAgentMailServer(ms.mail, [other.orgId]);
    await remove(f.agent.id);
    await drain();
    expect(inboxes()).toEqual([]);
  });
});

describe("the end of an agent or a workspace", () => {
  test("deleting an agent takes its email: rows, rooms, messages and search; its bounces count a week more", async () => {
    await world();
    const ada = await make("Ada");
    await drain();
    const text = "The quarterly heron survey";
    const { room } = await conversation(ada.id, text);
    // One the sweep archived before, and one sent long ago.
    const idle = await conversation(ada.id, text, later(-10 * DAY));
    await f.db.update(schema.channels).set({ archivedAt: new Date() }).where(eq(schema.channels.id, idle.room.id));
    await f.db.insert(agentMailItems).values({
      orgId: f.org.id,
      agentId: ada.id,
      direction: "out",
      state: "sending",
      fromAddress: "ada@acme.agents.example.com",
      draftId: "draft",
      flags: ["to_outsider:rui@example.net"],
      text,
      at: new Date(),
    });
    await remove(ada.id);
    expect(await f.db.select().from(agentAddresses).where(eq(agentAddresses.agentId, ada.id))).toEqual([]);
    expect(await f.db.select().from(agentMailThreads)).toEqual([]);
    const kept = await f.db.select().from(agentMailItems);
    expect(kept.map((i) => [i.state, i.reason]).sort()).toEqual([
      ["bounced", null],
      ["failed", "agent_deleted"],
    ]);
    for (const item of kept) {
      expect(item).toMatchObject({ threadId: null, addressId: null, text: null, subject: null, fromName: null });
      expect(item).toMatchObject({ fromAddress: null, draftId: null, replyTo: [], attachments: [], flags: [] });
      expect(item.toAddresses).toEqual([]);
    }
    await drain();
    const rooms = [room.id, idle.room.id];
    expect(await f.db.select().from(schema.messages).where(inArray(schema.messages.channelId, rooms))).toEqual([]);
    const found = await f.db.execute(sql`select 1 from search_documents where body like ${`%${text}%`}`);
    expect(rowsOf(found)).toEqual([]);
    expect(inboxes()).toEqual([]);
    await cleanAgentMail(f.db, later(8 * DAY));
    expect(await f.db.select().from(agentMailItems)).toEqual([]);
  });

  test("a purge asks for every inbox to go and waits on none; one that fails is asked again", async () => {
    await world();
    const made = [await make("Ada"), await make("Bob")];
    await drain();
    await scheduleDeletion({ db: f.db }, f.owner.id, f.org.id, "owner");
    await f.db.update(schema.organizations).set({ deletionDueAt: later(-MINUTE) });
    await conversation(made[0]?.id ?? "", "The quarterly heron survey");
    ms.next("DELETE /inboxes", "unreachable", 2);
    const calls = ms.calls.length;
    expect(await purgeWorkspace({ db: f.db }, f.org.id)).toBe(true);
    expect(ms.calls.length).toBe(calls);
    const queued = await jobs(AGENT_MAIL_RELEASE_JOB);
    expect(queued.map((j) => j.orgId)).toEqual([null, null]);
    await drain();
    expect(inboxes()).toHaveLength(2);
    await drain(later(MINUTE));
    expect(inboxes()).toEqual([]);
  });

  test("a reset releases every address, one of an agent made meanwhile too, and the workspace keeps its name", async () => {
    await world({ rightHand: true });
    const turn = createAgentMailSweep(f.db);
    await turn();
    await drain();
    expect(inboxes()).toEqual(["dev@acme.agents.example.com", "lodi@acme.agents.example.com"]);
    await conversation(f.agent.id, "The quarterly heron survey");
    await requestReset(f.db, f.owner.id, f.org.id);
    // Made between the agents' deletion and the transaction that empties the rest.
    let late = false;
    const pubsub = {
      ...f.pubsub,
      publish: async (...args: Parameters<typeof f.pubsub.publish>) => {
        const left = await f.db.select().from(agents).where(isNull(agents.deletedAt));
        if (!late && left.length === 0) {
          late = true;
          await make("Late");
          await drainOutbox(f.db, { "agent_mail.provision": f.handlers["agent_mail.provision"] as never });
          const [left] = await f.db.select().from(agents).where(isNull(agents.deletedAt));
          await conversation(left?.id ?? "", "Come and gone");
          expect(inboxes()).toContain("late@acme.agents.example.com");
        }
        return f.pubsub.publish(...args);
      },
    };
    expect(await resetWorkspace({ db: f.db, pubsub }, f.org.id)).toBe(true);
    expect(late).toBe(true);
    await drain();
    expect(inboxes()).toEqual([]);
    await turn();
    await turn();
    await drain();
    expect(inboxes()).toEqual(["lodi-2@acme.agents.example.com"]);
  });

  test("idle rooms leave the agent's channels, one at work stays, and email past its time goes", async () => {
    await world();
    const ada = await make("Ada");
    const fresh = await conversation(ada.id, "Fresh");
    const idle = await conversation(ada.id, "Idle", later(-8 * DAY));
    const busy = await conversation(ada.id, "Busy", later(-8 * DAY));
    const old = await conversation(ada.id, "Old", later(-181 * DAY));
    const [asked] = await f.db.select().from(schema.messages).where(eq(schema.messages.channelId, busy.room.id));
    await f.db.insert(schema.agentRuns).values({
      orgId: f.org.id,
      agentId: ada.id,
      channelId: busy.room.id,
      threadRootId: asked?.id ?? "",
      triggerMessageId: asked?.id ?? "",
      trigger: "dm",
      hop: 1,
      status: "waiting_approval",
    });
    expect(await cleanAgentMail(f.db)).toBe(1);
    const rooms = await f.db
      .select()
      .from(schema.channels)
      .where(
        inArray(
          schema.channels.id,
          [fresh, idle, busy, old].map((c) => c.room.id),
        ),
      );
    const state = (c: { room: { id: string } }) => {
      const room = rooms.find((r) => r.id === c.room.id);
      return room?.deletedAt ? "deleted" : room?.archivedAt ? "archived" : "open";
    };
    expect([fresh, idle, busy, old].map(state)).toEqual(["open", "archived", "open", "deleted"]);
    const threads = await f.db.select({ id: agentMailThreads.id }).from(agentMailThreads);
    expect(threads.map((t) => t.id)).not.toContain(old.threadId);
    expect(await f.db.select().from(agentMailItems)).toHaveLength(6);
    await drain();
    expect(await f.db.select().from(schema.messages).where(eq(schema.messages.channelId, old.room.id))).toEqual([]);
  });
});

describe("the backfill", () => {
  test("gives each agent without an address one, a few a turn, workspaces at work first", async () => {
    await world({ rightHand: true });
    const quiet = await workspace("Quiet");
    setAgentMailServer(null);
    for (let n = 0; n < 7; n++) await make(`Q${n}x`, {}, quiet.orgId, quiet.owner);
    setAgentMailServer(ms.mail);
    await insertRuns(f, 1);
    await f.db.update(schema.agentRuns).set({ status: "done", finishedAt: new Date() });
    const [archived] = await f.db
      .insert(agents)
      .values({ orgId: f.org.id, name: "Old", handle: "old", model: "auto", archivedAt: new Date() })
      .returning();
    const turn = createAgentMailSweep(f.db);
    expect(await turn()).toBe(INBOXES_PER_TURN);
    const given = await f.db.select().from(agentAddresses);
    expect(given.filter((a) => a.orgId === f.org.id)).toHaveLength(2);
    expect(await turn()).toBe(INBOXES_PER_TURN);
    // Two agents of Acme, seven of Quiet and its own assistant.
    expect(await f.db.select().from(agentAddresses)).toHaveLength(10);
    expect(await turn()).toBe(0);
    expect(await turn()).toBe(0);
    expect(await currentAddress(f.db, archived?.id ?? "")).toBeNull();
  });

  test("told to give none by themselves, agents wait for it, and a person's choice still holds", async () => {
    await world();
    const kept = await make("Kept");
    await drain();
    setAgentMailServer(ms.mail, null, null, false);
    const waits = await make("Waits");
    const off = await make("Off", { email: false });
    const asked = await make("Asked", { email: true });
    const turn = createAgentMailSweep(f.db);
    expect(await turn()).toBe(0);
    expect(await address(waits.id)).toBeNull();
    expect(await address(f.agent.id)).toBeNull();
    const read = (id: string) => getAgentEmail(f.db, f.owner.id, f.org.id, id);
    expect(await read(waits.id)).toMatchObject({ address: null, enabled: false, state: "off" });
    // What was there goes on, one a person asks for is made, and "Create agent" doesn't promise any.
    await setAddressEnabled(f.db, f.agent, true);
    await drain();
    const have = ["asked", "dev", "kept"].map((name) => `${name}@acme.agents.example.com`);
    expect(inboxes()).toEqual(have);
    expect(await read(kept.id)).toMatchObject({ enabled: true, state: "on" });
    const promised = async () => (await listMemberships(f.db, f.owner.id))[0]?.agentMail?.newAgents;
    expect(await promised()).toBe(false);

    setAgentMailServer(ms.mail);
    expect(await read(waits.id)).toMatchObject({ enabled: true, state: "creating" });
    expect(await promised()).toBe(true);
    expect(await turn()).toBe(1);
    await drain();
    expect(inboxes()).toEqual([...have, "waits@acme.agents.example.com"]);
    expect((await currentAddress(f.db, off.id))?.enabled).toBe(false);
    expect((await currentAddress(f.db, asked.id))?.enabled).toBe(true);
  });

  test("not in a workspace being deleted, reset or held, nor twice for one agent", async () => {
    await world();
    const { organizations } = schema;
    const set = (values: Partial<typeof organizations.$inferInsert>) =>
      f.db.update(organizations).set(values).where(eq(organizations.id, f.org.id));
    const turn = createAgentMailSweep(f.db);
    for (const [on, off] of [
      [{ deletionDueAt: later(DAY) }, { deletionDueAt: null }],
      [{ resetRequestedAt: new Date() }, { resetRequestedAt: null }],
      [{ standing: "hold" as const }, { standing: "active" as const }],
    ]) {
      await set(on as object);
      expect(await turn()).toBe(0);
      await set(off as object);
    }
    const both = await Promise.all([turn(), createAgentMailSweep(f.db)()]);
    expect(Math.max(...both)).toBe(1);
    expect(await giveAddress(f.db, f.agent)).toBeNull();
    expect(await f.db.select().from(agentAddresses)).toHaveLength(1);
  });

  test("at 10,000 agents a turn stays a few index reads, and never holds up a new agent", async () => {
    await world();
    await insertRuns(f, 1000);
    await f.db.update(schema.agentRuns).set({ status: "done", finishedAt: later(-30 * DAY) });
    await f.db.execute(sql`insert into organizations (name) select 'Team ' || n from generate_series(1, 500) n`);
    await f.db.execute(sql`insert into agents (org_id, name, handle, model)
      select o.id, 'Agent ' || n, 'a' || n, 'auto' from organizations o, generate_series(1, 20) n
      where o.name like 'Team %'`);
    // All but one in twenty have theirs.
    await f.db.execute(sql`insert into agent_addresses (id, org_id, agent_id, address, inbox_id, state)
      select gen_random_uuid(), org_id, id, id || '@acme.agents.example.com', id::text, 'ready'
      from agents where handle like 'a%' and handle <> 'a7'`);
    await f.db.execute(sql`analyze`);

    const statements: { query: string; params: unknown[] }[] = [];
    const logged = tracingLogger.logQuery;
    tracingLogger.logQuery = (query = "", params: unknown[] = []) => {
      statements.push({ query, params });
      logged();
    };
    const turn = createAgentMailSweep(f.db);
    let most = 0;
    let given = 0;
    try {
      // Ten thousand agents twice over, `BACKFILL_PAGES` pages a turn, then the 501 that have none, five a turn.
      for (let n = 0; n < 12; n++) {
        const { result, queries } = await countQueries(() => turn());
        expect(result).toBeLessThanOrEqual(INBOXES_PER_TURN);
        given += result;
        most = Math.max(most, queries);
      }
    } finally {
      tracingLogger.logQuery = logged;
    }
    expect(given).toBeGreaterThan(0);
    expect(ms.calls).toEqual([]);
    // One look for stuck inboxes, the pages, and about a dozen statements for each address given.
    expect(most).toBeLessThanOrEqual(1 + BACKFILL_PAGES + INBOXES_PER_TURN * 16);

    const { client } = (
      f.db as unknown as {
        session: { client: { query: (q: string, p: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> } };
      }
    ).session;
    const looks = statements.filter(
      ({ query }) => query.includes("lateral") || /^select .* from "agent_addresses" .*"updated_at" </.test(query),
    );
    // Both laps, active workspaces and all, and the look for stuck inboxes.
    expect(new Set(looks.map(({ query }) => query)).size).toBe(3);
    const seen = new Set<string>();
    for (const { query, params } of looks) {
      if (seen.has(query)) continue;
      seen.add(query);
      const { rows } = await client.query(`explain (analyze, format json) ${query}`, params);
      const nodes: { type: string; table: string; read: number }[] = [];
      const walk = (node: Record<string, unknown>) => {
        if (node["Relation Name"])
          nodes.push({
            type: String(node["Node Type"]),
            table: String(node["Relation Name"]),
            read:
              (Number(node["Actual Rows"]) + Number(node["Rows Removed by Filter"] ?? 0)) *
              Number(node["Actual Loops"]),
          });
        for (const child of (node.Plans as Record<string, unknown>[]) ?? []) walk(child);
      };
      const [plan] = (rows[0]?.["QUERY PLAN"] ?? []) as { Plan: Record<string, unknown> }[];
      walk(plan?.Plan ?? {});
      const big = nodes.filter((n) => ["agents", "agent_addresses", "agent_runs"].includes(n.table));
      expect(big.length).toBeGreaterThan(0);
      expect(big.filter((n) => n.type === "Seq Scan")).toEqual([]);
      for (const node of big) expect(node.read).toBeLessThanOrEqual(500);
    }

    // The provider takes the request and never answers: the one connection of this database stays free for others.
    let asked = () => {};
    const waiting = new Promise<void>((resolve) => {
      asked = resolve;
    });
    let giveUp = () => {};
    const answer = new Promise<never>((_, reject) => {
      giveUp = () => reject(new Error("no answer"));
    });
    ms.mail.createInbox = () => {
      asked();
      return answer;
    };
    const provision = { "agent_mail.provision": f.handlers["agent_mail.provision"] as never };
    const draining = drainOutbox(f.db, provision, { maxBatches: 1 });
    await waiting;
    expect(await address((await make("Ada")).id)).toBe("ada@acme.agents.example.com");
    giveUp();
    await draining;
  }, 60_000);
});

describe("without AGENT_MAIL_*", () => {
  const MAIL = /"?(agent_addresses|agent_mail_\w+|mail_names)"?/;

  test("nothing of it runs or is read: agents made, renamed and swept as before", async () => {
    f = await setup({ rightHand: true });
    const issued = await issuedBy(async () => {
      const ada = await make("Ada", { email: true });
      await updateAgent(f.db, f.owner.id, f.org.id, ada.id, { name: "Grace" });
      await updateOrganization(f.db, f.owner.id, f.org.id, { name: "Globex" });
      expect(await setAddressEnabled(f.db, ada, true)).toBeNull();
      expect(await createAgentMailSweep(f.db)()).toBe(0);
      await drain();
    });
    expect(issued.length).toBeGreaterThan(10);
    expect(issued.filter((query) => MAIL.test(query))).toEqual([]);
    expect((await f.db.select().from(outbox)).filter((job) => job.kind.startsWith("agent_mail"))).toEqual([]);
  });

  test("its jobs still have handlers, and an agent's deletion still takes email kept from before", async () => {
    await world();
    const ada = await make("Ada");
    const bob = await make("Bob");
    await drain();
    await conversation(ada.id, "Kept from before");
    await updateAgent(f.db, f.owner.id, f.org.id, bob.id, { name: "Robert" });
    setAgentMailServer(null);
    for (const kind of LONG_JOB_KINDS.filter((k) => k.startsWith("agent_mail")))
      expect(f.handlers[kind]).toBeFunction();
    await remove(ada.id);
    expect((await f.db.select().from(agentMailItems)).map((i) => i.text)).toEqual([null]);
    const failures: string[] = [];
    await drainOutbox(f.db, f.handlers, { onError: (job, _, outcome) => failures.push(`${job.kind} ${outcome}`) });
    // The inbox waits for the variables to come back.
    expect(failures).toEqual([`${AGENT_MAIL_RELEASE_JOB} retry`]);
    setAgentMailServer(ms.mail);
    await drain(later(MINUTE));
    expect(inboxes()).toEqual(["bob@acme.agents.example.com"]);
  });
});
