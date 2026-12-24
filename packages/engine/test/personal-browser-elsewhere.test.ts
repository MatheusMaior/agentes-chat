import { afterEach, expect, test } from "bun:test";
import { schema } from "@agenteschat/db";
import { type ModelRequest, systemText } from "@agenteschat/providers";
import {
  addChannelMember,
  drainOutbox,
  grantScopes,
  openPersonAgentDm,
  PERSONAL_BROWSER_ELSEWHERE,
  PERSONAL_BROWSER_HINT,
  postPersonMessage,
  type ToolSource,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(() => f.close());

const browserTools: ToolSource = {
  name: "browser",
  tools: async () => [
    {
      name: "browser_open",
      description: "Open a page",
      scope: "browser:use",
      inputSchema: { type: "object" },
      execute: async () => ({ content: "ok" }),
    },
  ],
};

test("asked in a channel by someone with a paired browser, the agent reads that it works only in their DM", async () => {
  const requests: ModelRequest[] = [];
  f = await setup({
    toolSources: [browserTools],
    reply: (req) => {
      requests.push(req);
      return { chunks: ["ok"] };
    },
  });
  const agentId = f.agent.id;
  await grantScopes(f.db, f.org.id, agentId, [{ connectionId: null, scope: "browser:use" }]);
  const bea = await addMember(f.db, f.org.id, "member", "bea");
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: bea.id });
  await f.db.insert(schema.browserDevices).values({ orgId: f.org.id, ownerUserId: f.owner.id, tokenHash: "x" });
  const readBy = async (userId: string, channelId: string) => {
    requests.length = 0;
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, userId, f.org.id, channelId, {
      body: "@dev check the order in my browser",
    });
    await drainOutbox(f.db, f.handlers);
    expect(requests).not.toHaveLength(0);
    return systemText(requests[0]?.system ?? []);
  };
  expect(await readBy(f.owner.id, f.general.id)).toContain(PERSONAL_BROWSER_ELSEWHERE);
  // Someone with no browser paired: nothing to say.
  expect(await readBy(bea.id, f.general.id)).not.toContain(PERSONAL_BROWSER_ELSEWHERE);
  const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, agentId);
  const inDm = await readBy(f.owner.id, dm.id);
  expect(inDm).toContain(PERSONAL_BROWSER_HINT);
  expect(inDm).not.toContain(PERSONAL_BROWSER_ELSEWHERE);
  // An agent whose access leaves the person's browser out can't use it in the DM either.
  await grantScopes(f.db, f.org.id, agentId, [
    { connectionId: null, scope: "browser:use" },
    { connectionId: null, scope: "deny:personal_browser" },
  ]);
  expect(await readBy(f.owner.id, f.general.id)).not.toContain(PERSONAL_BROWSER_ELSEWHERE);
});
