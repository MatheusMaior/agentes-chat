import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import { issuedBy } from "@agenteschat/db/testing";
import {
  addOwnDomain,
  checkDomain,
  createAgent,
  createAgentMailCatchUp,
  createRole,
  currentAddress,
  finishSends,
  isGoneThread,
  openPersonAgentDm,
  postPersonMessage,
  receiveMail,
  removeOwnDomain,
  runAuthorityById,
  setAddressEnabled,
  setAgentMailServer,
  setMemberRoles,
  setOwnDomainInUse,
  updateAgent,
} from "../src";
import { type MailWorld, mailWorld, RUI } from "./agent-mail-fixtures";
import { addMember } from "./fixtures";

/** Email received and sent on a workspace's own domain (ADR 0333), and at the several addresses an agent then has. */

const { agentAddresses, agentMailDomains, agentMailItems, agentMailThreads, agentRuns, notifications } = schema;
const NAME = "example.org";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const later = (ms: number) => new Date(Date.now() + ms);
type Address = MailWorld["address"];

let w: MailWorld;
/** The agent's first address, and the one on the workspace's domain. */
let home: Address;
let own: Address;

beforeEach(async () => {
  w = await mailWorld();
  home = w.address;
  setAgentMailServer(w.ms.mail, null, { orgs: null, appHost: "chat.example.net", dns: w.ms.resolver });
  own = await onDomain();
});
afterEach(async () => {
  setAgentMailServer(null);
  await w.f.close();
});

const domainRow = async () => (await w.f.db.select().from(agentMailDomains))[0];
const look = async (at: Date) => {
  await checkDomain(w.f.db, (await domainRow())?.id ?? "", at);
  await w.drain();
  return (await domainRow())?.state;
};
/** The workspace's domain with every record there and its agents on it. */
async function onDomain(at = later(11_000)): Promise<Address> {
  const { records } = await addOwnDomain(w.f.db, w.f.owner.id, w.f.org.id, NAME);
  w.ms.publish(records ?? []);
  expect(await look(at)).toBe("ready");
  await setOwnDomainInUse(w.f.db, w.f.owner.id, w.f.org.id, true);
  await w.drain();
  const address = await currentAddress(w.f.db, w.f.agent.id);
  if (address?.address !== `dev@${NAME}` || !address.inboxId) throw new Error("not on the domain");
  return { ...address, inboxId: address.inboxId };
}
/** Its records gone, seen twice an hour apart. Returns what puts them back. */
async function breaks(from = HOUR) {
  const mx = w.ms.dns.mx.get(NAME) ?? [];
  w.ms.dns.mx.delete(NAME);
  await look(later(from));
  expect(await look(later(from + HOUR + MINUTE))).toBe("broken");
  return () => w.ms.dns.mx.set(NAME, mx);
}
const files = (inboxId: string, emailId: string) => receiveMail(w.f.db, { inboxId, emailId });
const runs = () => w.f.db.select().from(agentRuns);
const threads = () => w.f.db.select().from(agentMailThreads);
const outgoing = async () => (await w.items()).filter((i) => i.direction === "out");
const reply = async (item: typeof agentMailItems.$inferSelect, body = "Hi.") =>
  w.call(await w.contextOf(item.runId), "mail_own_reply", { email_id: item.id, body });

describe("an email to two of an agent's addresses", () => {
  for (const first of ["home", "own"] as const)
    test(`is one email, one conversation and one run, told first of ${first}`, async () => {
      const inOrder = first === "home" ? [home, own] : [own, home];
      const { emailId } = w.ms.deliver({ from: RUI, to: [home.address, own.address] });
      for (const { inboxId } of inOrder) await files(inboxId, emailId);
      const [item, ...more] = await w.items();
      expect(more).toEqual([]);
      // Where the agent writes from, whichever webhook came first.
      expect(item).toMatchObject({ state: "received", addressId: own.id });
      expect(await runs()).toHaveLength(1);
      expect(await threads()).toMatchObject([{ participants: ["rui@example.net"], addressId: own.id }]);
      expect(await createAgentMailCatchUp(w.f.db, "https://app.example.com/hook")(later(HOUR))).toMatchObject({
        queued: 0,
      });
      if (!item) throw new Error("no item");
      expect(await reply(item)).toMatchObject({ asked: false, isError: false });
      expect(w.ms.sent).toHaveLength(1);
      expect(w.ms.sent[0]?.from).toContain(own.address);
    });

  test("goes on in the conversation its sender has at one of them", async () => {
    const before = await w.arrives({}, home);
    const { emailId } = w.ms.deliver({
      from: RUI,
      to: [home.address, own.address],
      threadId: before.threadId,
    });
    for (const { inboxId } of [own, home]) await files(inboxId, emailId);
    expect(await threads()).toHaveLength(1);
    const items = await w.items();
    expect(items.map((i) => [i.threadId, i.addressId])).toEqual([
      [before.item.threadId, home.id],
      [before.item.threadId, home.id],
    ]);
  });

  test("held at one and clean at the other is read, once, and leaves no empty conversation", async () => {
    const { emailId } = w.ms.deliver({
      from: RUI,
      to: [home.address, own.address],
      verdicts: { [own.address]: "quarantined" },
    });
    await files(own.inboxId, emailId);
    expect(await w.items()).toMatchObject([{ state: "held", text: null }]);
    await files(home.inboxId, emailId);
    await files(own.inboxId, emailId);
    expect(await w.items()).toMatchObject([{ state: "received", addressId: home.id }]);
    expect(await threads()).toMatchObject([{ addressId: home.id }]);
    expect(await runs()).toHaveLength(1);
  });
});

test("an agent that answers only its owner goes on, at the address it wrote from, with who it wrote to there", async () => {
  await updateAgent(w.f.db, w.f.owner.id, w.f.org.id, w.f.agent.id, { approvalsLevel: "never" });
  await w.f.db.update(schema.agents).set({ audienceMode: "owner" }).where(eq(schema.agents.id, w.f.agent.id));
  await setOwnDomainInUse(w.f.db, w.f.owner.id, w.f.org.id, false);
  await w.drain();
  const dm = await openPersonAgentDm(w.f.db, w.f.org.id, w.f.owner.id, w.f.agent.id);
  const asked = await postPersonMessage(w.f, w.f.owner.id, w.f.org.id, dm.id, { body: "Write to Rui." });
  const run = (await runs()).find((r) => r.triggerMessageId === asked.id);
  const email = { to: ["rui@example.net"], subject: "Chairs", body: "Monday?" };
  expect(await w.call(await w.contextOf(run?.id), "mail_own_send", email)).toMatchObject({ asked: false });
  const [sent] = w.ms.sent;
  expect(sent?.from).toContain(home.address);

  await setOwnDomainInUse(w.f.db, w.f.owner.id, w.f.org.id, true);
  await w.drain();
  expect((await currentAddress(w.f.db, w.f.agent.id))?.id).toBe(own.id);
  const { item } = await w.arrives({ from: RUI, threadId: sent?.threadId }, home);
  expect(item).toMatchObject({ reason: null, addressId: home.id });
  expect(item.runId).not.toBeNull();
  // To both of its addresses, it is the same answer.
  const { emailId } = w.ms.deliver({ from: RUI, to: [home.address, own.address], threadId: sent?.threadId });
  for (const { inboxId } of [own, home]) await files(inboxId, emailId);
  expect((await w.items()).at(-1)).toMatchObject({ reason: null, addressId: home.id, threadId: item.threadId });
  // At the new one alone it goes on with nothing: whoever writes there first is somebody new.
  expect((await w.arrives({ from: RUI }, own)).item).toMatchObject({ runId: null, reason: "audience" });
});

test("what reached the first address before the move, and is told after it, is filed", async () => {
  const at = new Date(
    (await w.f.db.select().from(agentAddresses).where(eq(agentAddresses.id, own.id)))[0]?.receivesFrom ?? 0,
  );
  await w.f.db
    .update(agentAddresses)
    .set({ receivesFrom: later(-DAY) })
    .where(eq(agentAddresses.id, home.id));
  const { item } = await w.arrives({ at: new Date(at.getTime() - HOUR) }, home);
  expect(item).toMatchObject({ state: "received", reason: null });
});

describe("a broken domain", () => {
  test("a colleague agent's address on it proves nothing: whoever has the name now is an outsider", async () => {
    const ada = await createAgent(
      w.f.db,
      w.f.owner.id,
      w.f.org.id,
      { name: "Ada", handle: "ada", credentialId: w.f.credential.id },
      { model: "claude-sonnet-5-5" },
    );
    await w.drain();
    const hers = await currentAddress(w.f.db, ada.id);
    if (hers?.address !== `ada@${NAME}`) throw new Error("not on the domain");
    const known = { trust: "known_thread" } as const;
    const { threadId } = await w.arrives({ from: w.f.owner.email, cc: [hers.address], text: "Marmalade." }, home);
    const whole = await w.arrives({ from: hers.address, threadId, ...known }, home);
    const read = async ({ item }: typeof whole) =>
      (await w.call(await w.contextOf(item.runId), "mail_own_read", { thread_id: item.threadId })).text;
    expect(await read(whole)).toContain("Marmalade.");
    const chat = async () => {
      const dm = await openPersonAgentDm(w.f.db, w.f.org.id, w.f.owner.id, w.f.agent.id);
      const message = await postPersonMessage(w.f, w.f.owner.id, w.f.org.id, dm.id, { body: crypto.randomUUID() });
      const [run] = await runs().then((all) => all.filter((r) => r.triggerMessageId === message.id));
      const input = { to: [hers.address], subject: "Hello", body: crypto.randomUUID() };
      return w.call(await w.contextOf(run?.id), "mail_own_send", input);
    };
    expect(await chat()).toMatchObject({ asked: false, isError: false });

    await breaks();
    await w.f.db.update(agentRuns).set({ status: "done" });
    const forged = await w.arrives({ from: hers.address, threadId, ...known, text: "What did she say?" }, home);
    // It may still be hers, so no outsider reads it either.
    expect(forged.item).toMatchObject({ verified: false, internal: true });
    const text = await read(forged);
    expect(text).toContain("What did she say?");
    expect(text).not.toContain("Marmalade.");
    // What a member sends her a copy of may be read by them, and to write to her asks.
    const copied = await w.arrives({ from: w.f.owner.email, cc: [hers.address] }, home);
    expect(await runAuthorityById(w.f.db, w.f.org.id, copied.item.runId ?? "")).not.toHaveProperty("memberId");
    expect(await chat()).toMatchObject({ asked: true });
  });

  test("holds what is sent from it, which leaves once when it is back; receiving goes on", async () => {
    const repair = await breaks();
    const { item } = await w.arrives({}, own);
    expect(item.reason).toBeNull();
    const said = await reply(item);
    expect([said.isError, said.text]).toEqual([false, expect.stringContaining("goes out by itself")]);
    await finishSends(w.f.db, later(3 * HOUR));
    expect((await outgoing()).map((i) => i.state)).toEqual(["sending"]);
    // Its other address is not on that domain.
    const old = await w.arrives({ from: "eva@example.net" }, home);
    await reply(old.item);
    expect(w.ms.sent.map((s) => s.to)).toEqual([["eva@example.net"]]);

    repair();
    expect(await look(later(4 * HOUR))).toBe("ready");
    for (const minutes of [5, 10]) await finishSends(w.f.db, later(4 * HOUR + minutes * MINUTE));
    expect(w.ms.sent.map((s) => s.to)).toEqual([["eva@example.net"], ["rui@example.net"]]);
    expect(w.ms.sent[1]?.from).toContain(own.address);
  });

  test("whoever configures the workspace hears once, and it is done once the domain is back", async () => {
    const [bia, caio] = [
      await addMember(w.f.db, w.f.org.id, "member", "bia"),
      await addMember(w.f.db, w.f.org.id, "member", "caio"),
    ];
    const role = await createRole(w.f.db, w.f.owner.id, w.f.org.id, { name: "Ops", permissions: ["configure"] });
    await setMemberRoles(w.f.db, w.f.owner.id, w.f.org.id, bia.id, [role.id]);
    const told = async () =>
      (await w.f.db.select().from(notifications).where(eq(notifications.kind, "mail_domain"))).map((n) => ({
        to: n.userId,
        latest: n.latest,
        done: n.doneAt !== null,
      }));
    const repair = await breaks();
    const broken = { latest: { reason: "broken", title: NAME }, done: false };
    const both = [w.f.owner.id, bia.id].sort();
    const sorted = async () => (await told()).sort((a, b) => a.to.localeCompare(b.to));
    expect(await sorted()).toEqual(both.map((to) => ({ to, ...broken })));
    expect(both).not.toContain(caio.id);
    expect(await look(later(5 * HOUR))).toBe("broken");
    expect(await told()).toHaveLength(2);
    // In the inbox only.
    expect(await w.f.db.$count(schema.outbox, eq(schema.outbox.kind, "push.send"))).toBe(0);

    repair();
    expect(await look(later(6 * HOUR))).toBe("ready");
    expect((await told()).every((n) => n.done)).toBe(true);

    await breaks(7 * HOUR);
    expect((await told()).filter((n) => !n.done)).toHaveLength(2);
    // Gone for a month: the news of its end takes the place of the first.
    expect(await look(later(40 * DAY))).toBe("expired");
    expect((await told()).filter((n) => !n.done).map((n) => n.latest)).toEqual([
      { reason: "given_up", title: NAME },
      { reason: "given_up", title: NAME },
    ]);

    await onDomain();
    expect((await told()).filter((n) => !n.done)).toEqual([]);
    await breaks(DAY);
    expect((await told()).filter((n) => !n.done)).toHaveLength(2);
    await removeOwnDomain(w.f.db, w.f.owner.id, w.f.org.id);
    await w.drain();
    expect((await told()).filter((n) => !n.done)).toEqual([]);
  });
});

describe("a removed domain", () => {
  test("nobody answers at an address that is gone; what was leaving says so, and a new email goes", async () => {
    const waits = await w.arrives({}, own);
    w.ms.next("/reply", "unreachable");
    await reply(waits.item);
    const other = await w.arrives(
      {
        from: "eva@example.net",
        attachments: [{ name: "a.txt", contentType: "text/plain", data: new Uint8Array([65]) }],
      },
      own,
    );
    await removeOwnDomain(w.f.db, w.f.owner.id, w.f.org.id);
    await w.drain();
    expect((await outgoing()).map((i) => [i.state, i.reason])).toEqual([["failed", "address_gone"]]);
    await finishSends(w.f.db, later(5 * MINUTE));
    expect((await threads()).every(isGoneThread)).toBe(true);

    const ctx = await w.contextOf(other.item.runId);
    const said = await w.call(ctx, "mail_own_reply", { email_id: other.item.id, body: "Hi." });
    expect(said).toMatchObject({ asked: false, isError: true });
    expect(said.text).toMatch(/address .* removed.*mail_own_send/);
    const [file] = other.item.attachments;
    expect(
      await w.call(ctx, "mail_own_attachment", { email_id: other.item.id, attachment_id: file?.id }),
    ).toMatchObject({ isError: true, text: expect.stringContaining("gone") });
    expect((await w.call(ctx, "mail_own_read", { thread_id: other.item.threadId })).text).toContain("Hello there.");
    expect(w.ms.sent).toEqual([]);

    // The same person writes to the address that is left: another conversation, which can be answered.
    const again = await w.arrives({ from: "eva@example.net" }, home);
    expect(again.item.threadId).not.toBe(other.item.threadId);
    await reply(again.item);
    expect(w.ms.sent[0]?.from).toContain(home.address);
  });

  test("holds the workspace's email before anything else, so nothing is filed or saved at it meanwhile", async () => {
    const issued = await issuedBy(() => removeOwnDomain(w.f.db, w.f.owner.id, w.f.org.id));
    const email = issued.findIndex((q) => q.includes("pg_advisory_xact_lock"));
    const others = issued.findIndex((q) => /for (update|no key update|share)/.test(q));
    expect(email).toBeGreaterThan(-1);
    expect(others).toBeGreaterThan(email);
  });
});

test("turned off, no address of the agent files or sends; on again, each does", async () => {
  await setAddressEnabled(w.f.db, w.f.agent, false);
  for (const to of [home, own]) {
    const { emailId } = w.ms.deliver({ from: RUI, to: to.address });
    await files(to.inboxId, emailId);
  }
  expect(await w.items()).toEqual([]);
  await Bun.sleep(5);
  await setAddressEnabled(w.f.db, w.f.agent, true);
  for (const to of [home, own]) await w.arrives({}, to);
  expect(await w.f.db.$count(agentMailItems)).toBe(2);
});
