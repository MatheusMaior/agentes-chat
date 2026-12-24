import { afterAll, beforeAll, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import { browserPlacePrompt } from "../src/browser/tools";
import { machineScope } from "../src/right-hand-seats";
import { type Fixture, setup } from "./fixtures";

let f: Fixture;
beforeAll(async () => {
  f = await setup();
});
afterAll(() => f.close());

test("an agent's browser requests carry its person's language, so its agents on one computer read the same pages", async () => {
  const hub = { status: async () => null, agentsChanged: async () => {} };
  const ctx = { db: f.db, orgId: f.org.id, agentId: f.agent.id };
  await f.db.update(schema.agents).set({ ownerUserId: f.owner.id }).where(eq(schema.agents.id, f.agent.id));
  await f.db.update(schema.users).set({ locale: "pt-BR" }).where(eq(schema.users.id, f.owner.id));
  expect(await machineScope(hub, ctx, "m1")).toMatchObject({ id: f.agent.id, lang: "pt-BR" });
  // No person who chose a language: the computer's own stays.
  await f.db.update(schema.users).set({ locale: null }).where(eq(schema.users.id, f.owner.id));
  expect(await machineScope(hub, ctx, "m1")).not.toHaveProperty("lang");
});

test("an agent reads where sites place its browser, so it never passes that country's prices off as its person's", async () => {
  const [machine] = await f.db
    .insert(schema.machines)
    .values({ orgId: f.org.id, name: "Shared", pairedByUserId: f.owner.id, kind: "managed" })
    .returning();
  const id = machine?.id ?? "";
  const at = new Date().toISOString();
  await f.db
    .update(schema.machines)
    .set({ egress: { ip: "203.0.113.7", country: "ES", at } })
    .where(eq(schema.machines.id, id));
  const line = await browserPlacePrompt(f.db, id);
  expect(line).toContain("Sites see your browser in Spain");
  expect(line).toContain("set their own place and currency");
  // No country seen, no address now, or no computer: nothing is said.
  await f.db
    .update(schema.machines)
    .set({ egress: { ip: "203.0.113.7", at } })
    .where(eq(schema.machines.id, id));
  expect(await browserPlacePrompt(f.db, id)).toBe("");
  await f.db
    .update(schema.machines)
    .set({ egress: { ip: null, country: "ES", at } })
    .where(eq(schema.machines.id, id));
  expect(await browserPlacePrompt(f.db, id)).toBe("");
  expect(await browserPlacePrompt(f.db, null)).toBe("");
});
