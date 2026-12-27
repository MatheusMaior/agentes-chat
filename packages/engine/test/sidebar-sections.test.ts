import { afterEach, beforeEach, expect, test } from "bun:test";
import { mySidebarView, setMySidebarView } from "../src";
import { type Fixture, setup } from "./fixtures";

let f: Fixture;
beforeEach(async () => {
  f = await setup();
});
afterEach(() => f.close());

test("a view saved without Favoritos, sections or hidden agents (an app built before them) keeps the stored ones", async () => {
  await setMySidebarView(f.db, f.org.id, f.owner.id, {
    favorites: ["agent:a1", "channel:c1", "nope:x", "agent:a1"],
    sections: [
      { id: "s1", name: "  Vendas  ", channelIds: ["c2", "agent:a1", "c3"] },
      { id: "s2", name: "Repete", channelIds: ["c3"] },
      { id: "s3", name: "", channelIds: ["c4"] },
    ],
    dms: "recent",
    hiddenAgents: ["a2", "a2", "a3"],
  });
  const saved = await setMySidebarView(f.db, f.org.id, f.owner.id, {
    agentSort: "mine",
    pins: null,
  });
  expect(saved).toEqual({
    agentSort: "mine",
    pins: null,
    favorites: ["agent:a1", "channel:c1"],
    sections: [{ id: "s1", name: "Vendas", channelIds: ["c2", "agent:a1", "c3"] }],
    dms: "recent",
    hiddenAgents: ["a2", "a3"],
  });
  expect(await mySidebarView(f.db, f.org.id, f.owner.id)).toEqual(saved);
});
