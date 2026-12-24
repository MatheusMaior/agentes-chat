import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { ACCOUNTS_PROTOCOL } from "@agenteschat/adapters";
import { eq, schema } from "@agenteschat/db";
import { ACCOUNT_MISSING_GRACE_MS, drainOutbox, dropMissingAccounts, syncMachineAccounts } from "../src";
import { takesConsultations } from "../src/audience";
import { addMember, type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

setDefaultTimeout(60_000);

let f: Fixture;
afterEach(async () => {
  await f?.close();
});

const LENT = "0193dddd-0000-4000-8000-000000000003";

/**
 * An agent on a computer its owner paired, thinking with a plan another member gave it (ADR 0059 §3), open to
 * everyone and to other agents' requests.
 */
async function lentWorld() {
  f = await setup();
  const paired = await pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, {
    name: "linux",
    hostname: "h",
    os: "linux",
    arch: "x64",
    version: "0.9.0",
    workspace: "/w",
    protocol: ACCOUNTS_PROTOCOL,
    exec: true,
  });
  const lender = await addMember(f.db, f.org.id, "admin", "bia");
  await f.db.insert(schema.machineAccounts).values({
    id: LENT,
    orgId: f.org.id,
    machineId: paired.machineId,
    kind: "claude_code",
    label: "Claude",
    email: "bia@example.com",
    status: "active",
    createdBy: lender.id,
  });
  await f.db
    .update(schema.agents)
    .set({
      machineId: paired.machineId,
      brain: "claude_code",
      brainAccountId: LENT,
      brainAccountLentBy: lender.id,
      audienceMode: "everyone",
      consultable: true,
    })
    .where(eq(schema.agents.id, f.agent.id));
  // Each list here is a hello's: only a hello gives a missing account its grace.
  const sync = (accounts: Parameters<typeof syncMachineAccounts>[3]) =>
    syncMachineAccounts({ db: f.db, pubsub: f.pubsub }, f.org.id, paired.machineId, accounts, { hello: true });
  return { machineId: paired.machineId, sync };
}

const agentNow = async () => {
  const [a] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, f.agent.id));
  if (!a) throw new Error("no agent");
  return a;
};
const accountNow = async () => {
  const [row] = await f.db.select().from(schema.machineAccounts).where(eq(schema.machineAccounts.id, LENT));
  return row ?? null;
};
const missingFor = (ms: number) =>
  f.db
    .update(schema.machineAccounts)
    .set({ missingSince: new Date(Date.now() - ms) })
    .where(eq(schema.machineAccounts.id, LENT));
const narrowedNotices = async () =>
  (await f.db.select().from(schema.notifications)).filter((n) => n.kind === "audience_narrowed");
const narrowedAudits = async () =>
  (await f.db.select().from(schema.auditLog)).filter(
    (a) => a.action === "agent.audience_changed" && (a.details as { via?: string }).via === "plan_left",
  );

test("a list that leaves the account out keeps it and its agents during the grace, and the next list clears it", async () => {
  const { sync } = await lentWorld();
  await sync([]);
  const kept = await agentNow();
  expect(kept).toMatchObject({ brainAccountId: LENT, audienceMode: "everyone", brain: "claude_code" });
  expect(takesConsultations(kept)).toBe(true);
  expect((await accountNow())?.missingSince).toBeInstanceOf(Date);
  // A second list without it inside the grace keeps the first time it went missing.
  const first = (await accountNow())?.missingSince;
  await sync([]);
  expect((await accountNow())?.missingSince).toEqual(first ?? null);
  // Listed again: nothing changed for its agents.
  await sync([{ id: LENT, kind: "claude_code", loggedIn: true, email: "bia@example.com" }]);
  expect((await accountNow())?.missingSince).toBeNull();
  expect((await agentNow()).audienceMode).toBe("everyone");
  expect(await narrowedNotices()).toEqual([]);
});

test("still missing after the grace: released, and only-its-owner is audited and told to its owner", async () => {
  const { sync } = await lentWorld();
  await sync([]);
  await missingFor(ACCOUNT_MISSING_GRACE_MS + 1000);
  await sync([]);
  expect(await accountNow()).toBeNull();
  const after = await agentNow();
  // ADR 0059 §3 holds: its owner's own sign-in answers only its owner.
  expect(after).toMatchObject({ brainAccountId: null, brainAccountLentBy: null, audienceMode: "owner" });
  expect(takesConsultations(after)).toBe(false);
  const [audit] = await narrowedAudits();
  expect(audit?.details).toMatchObject({ from: { mode: "everyone" }, to: { mode: "owner" }, via: "plan_left" });
  await drainOutbox(f.db, f.handlers);
  const notices = await narrowedNotices();
  expect(notices.map((n) => [n.userId, n.source])).toEqual([
    [f.owner.id, expect.objectContaining({ agentId: f.agent.id })],
  ]);
});

test("a runner that sends no list after the grace: the sweep releases it, never before", async () => {
  const { sync } = await lentWorld();
  await sync([]);
  await missingFor(ACCOUNT_MISSING_GRACE_MS - 60_000);
  expect(await dropMissingAccounts({ db: f.db, pubsub: f.pubsub })).toBe(0);
  expect((await agentNow()).audienceMode).toBe("everyone");
  await missingFor(ACCOUNT_MISSING_GRACE_MS + 1000);
  expect(await dropMissingAccounts({ db: f.db, pubsub: f.pubsub })).toBe(1);
  expect(await accountNow()).toBeNull();
  expect((await agentNow()).audienceMode).toBe("owner");
  expect(await narrowedAudits()).toHaveLength(1);
});

test("an agent already only its owner's isn't told again", async () => {
  const { sync } = await lentWorld();
  await f.db.update(schema.agents).set({ audienceMode: "owner" }).where(eq(schema.agents.id, f.agent.id));
  await sync([]);
  await missingFor(ACCOUNT_MISSING_GRACE_MS + 1000);
  await sync([]);
  await drainOutbox(f.db, f.handlers);
  expect(await narrowedAudits()).toEqual([]);
  expect(await narrowedNotices()).toEqual([]);
});
