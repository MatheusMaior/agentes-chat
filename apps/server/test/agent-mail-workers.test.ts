import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { createFakeMillionSend, createMemoryPubSub } from "@agenteschat/adapters";
import { type Database, schema } from "@agenteschat/db";
import { createTestDatabase, issuedBy } from "@agenteschat/db/testing";
import { INBOXES_PER_TURN, setAgentMailServer } from "@agenteschat/engine";
import { createLogger } from "../src/logger";
import { startWorkers } from "../src/workers";

let db: Database;
let close: () => Promise<void>;
let network: { mockRestore: () => void };
beforeEach(async () => {
  ({ db, close } = await createTestDatabase());
  network = spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network in tests"));
  const [org] = await db.insert(schema.organizations).values({ name: "Acme" }).returning();
  await db.insert(schema.agents).values({ orgId: org?.id ?? "", name: "Ada", handle: "ada", model: "auto" });
});
afterEach(async () => {
  setAgentMailServer(null);
  network.mockRestore();
  await close();
});

const start = (agentMail: boolean) =>
  startWorkers({
    db,
    handlers: {},
    pubsub: createMemoryPubSub(),
    agentMail: agentMail ? { webhookUrl: "https://app.example.com/api/webhooks/agent-mail" } : undefined,
    builtInDatabase: true,
    log: createLogger("error"),
  });
/** What the workers of a server that just started send to the database while `until` isn't so. */
const working = (agentMail: boolean, until: () => Promise<boolean>) =>
  issuedBy(async () => {
    const workers = start(agentMail);
    try {
      for (let n = 0; n < 100 && !(await until()); n++) await Bun.sleep(50);
    } finally {
      workers.stop();
      // The looks under way end before the database closes.
      await Bun.sleep(200);
    }
  });
const swept = async (name: string) =>
  (await db.select().from(schema.serverTasks)).some((row) => row.name === `sweep:${name}`);

test("without AGENT_MAIL_* no worker reads or writes anything of agents' email", async () => {
  const issued = await working(false, () => swept("confidentialPrune"));
  expect(issued.length).toBeGreaterThan(10);
  expect(issued.filter((query) => /agent_addresses|agent_mail|mail_names/.test(query))).toEqual([]);
});

test("turned off since, what it holds still goes in its time", async () => {
  await db.insert(schema.serverTasks).values({ name: "sweep:agentMail", ranAt: new Date() });
  const [agent] = await db.select().from(schema.agents);
  await db.insert(schema.agentMailItems).values({
    orgId: agent?.orgId ?? "",
    agentId: agent?.id ?? "",
    direction: "out",
    state: "sent",
    at: new Date(Date.now() - 8 * 86_400_000),
  });
  const left = () => db.select().from(schema.agentMailItems);
  await working(false, async () => (await left()).length === 0);
  expect(await left()).toEqual([]);
  expect(await db.select().from(schema.agentAddresses)).toEqual([]);
});

test("with them, the sweep gives the agents there before an address", async () => {
  setAgentMailServer(createFakeMillionSend().mail);
  await working(true, async () => (await db.select().from(schema.agentAddresses)).length > 0);
  const [address] = await db.select().from(schema.agentAddresses);
  expect(address?.address).toBe("ada@acme.agents.example.com");
});

test("however many processes sweep, they ask for one turn's inboxes a minute", async () => {
  setAgentMailServer(createFakeMillionSend().mail);
  const [org] = await db.select().from(schema.organizations);
  await db.insert(schema.agents).values(
    Array.from({ length: 3 * INBOXES_PER_TURN }, (_, n) => ({
      orgId: org?.id ?? "",
      name: `Agent ${n}`,
      handle: `agent-${n}`,
      model: "auto",
    })),
  );
  const given = async () => (await db.select().from(schema.agentAddresses)).length;
  await working(true, async () => (await given()) >= INBOXES_PER_TURN);
  // Another process comes up once that turn has ended.
  const issued = await working(true, () => swept("agentMailRetention"));
  expect(issued.some((query) => query.includes("server_tasks"))).toBe(true);
  expect(await given()).toBe(INBOXES_PER_TURN);
});

test("email that waits at the provider is an error in the log, once, with nobody's address", async () => {
  const ms = createFakeMillionSend();
  setAgentMailServer(ms.mail);
  const [agent] = await db.select().from(schema.agents);
  const at = new Date(Date.now() - 20 * 60_000);
  const email = {
    id: crypto.randomUUID(),
    inboxId: crypto.randomUUID(),
    threadId: crypto.randomUUID(),
    from: "ada@acme.agents.example.com",
    to: ["rui@example.net"],
    cc: [],
    bcc: [],
    subject: "Opening hours",
    text: "We open at nine.",
    approved: false,
    lastEvent: "queued",
    attachments: [],
    at,
  };
  ms.sent.push(email);
  await db.insert(schema.agentMailItems).values({
    orgId: agent?.orgId ?? "",
    agentId: agent?.id ?? "",
    direction: "out",
    state: "sent",
    providerEmailId: email.id,
    toAddresses: email.to,
    subject: email.subject,
    at,
  });
  const errors = spyOn(console, "error").mockImplementation(() => {});
  try {
    const said = () =>
      errors.mock.calls.map(([line]) => String(line)).filter((line) => line.includes("waiting at the provider"));
    await working(true, async () => said().length > 0);
    expect(said().map((line) => JSON.parse(line))).toEqual([
      expect.objectContaining({ level: "error", emailsSeen: 1, oldestSeenMinutes: 20 }),
    ]);
    expect(said().join()).not.toMatch(new RegExp(`example|Opening|${email.id}`));
  } finally {
    errors.mockRestore();
  }
});
