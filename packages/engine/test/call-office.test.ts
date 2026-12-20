import { afterAll, beforeAll, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import { createAgent, createChannel, NEW_AGENT_DEFAULTS, officeGroups } from "../src";
import { type Fixture, setup } from "./fixtures";

let f: Fixture;
beforeAll(async () => {
  f = await setup();
});
afterAll(() => f.close());

const agentNamed = (name: string) =>
  createAgent(f.db, f.owner.id, f.org.id, { name, handle: name.toLowerCase() }, NEW_AGENT_DEFAULTS);

test("agents of the call's channel or of one team share an office group; one who turned it off keeps its room", async () => {
  const room = await createChannel(f.db, f.owner.id, f.org.id, { name: "office-a", visibility: "public" });
  const crew = await Promise.all(["Ada", "Bruno", "Clara", "Dante", "Elsa"].map(agentNamed));
  type A = (typeof crew)[number];
  const [ada, bruno, clara, dante, elsa] = crew as [A, A, A, A, A];
  const [team] = await f.db
    .insert(schema.agentGroups)
    .values({ orgId: f.org.id, name: "Platform", position: 1 })
    .returning();
  for (const a of [ada, bruno])
    await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: room.id, agentId: a.id });
  // Clara is not in the channel, but on Bruno's team; Dante is on the team but said no; Elsa is on her own.
  for (const a of [bruno, clara, dante])
    await f.db.update(schema.agents).set({ groupId: team?.id }).where(eq(schema.agents.id, a.id));
  await f.db.update(schema.agents).set({ shareOffice: false }).where(eq(schema.agents.id, dante.id));
  const groups = await officeGroups(
    f.db,
    f.org.id,
    room.id,
    [ada, bruno, clara, dante, elsa].map((a) => a.id),
  );
  expect(groups.get(ada.id)).toBeDefined();
  expect(groups.get(bruno.id)).toBe(groups.get(ada.id) as string);
  expect(groups.get(clara.id)).toBe(groups.get(ada.id) as string);
  expect(groups.has(dante.id)).toBe(false);
  expect(groups.has(elsa.id)).toBe(false);
  // Alone in the call: nobody to share with.
  expect((await officeGroups(f.db, f.org.id, room.id, [ada.id])).size).toBe(0);
});
