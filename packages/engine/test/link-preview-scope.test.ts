import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { schema } from "@agenteschat/db";
import { createWebToolSource, mayPreviewLink, messageSites, type ToolContext, type ToolOutput } from "../src";
import { type Fixture, setup } from "./fixtures";

// ADR 0278 §8: the server reads only links no agent made up.

let f: Fixture;
beforeAll(async () => {
  f = await setup();
});
afterAll(async () => {
  await f.close();
});

type MessageValues = Partial<typeof schema.messages.$inferInsert>;
const post = async (body: string, more: MessageValues = {}) => {
  const id = Bun.randomUUIDv7();
  await f.db.insert(schema.messages).values({
    id,
    orgId: f.org.id,
    channelId: f.general.id,
    authorType: "person",
    authorUserId: f.owner.id,
    origin: "app",
    body,
    ...more,
  });
  return id;
};

/** An agent's message, written by a run with these tool results. */
async function reply(body: string, results: [name: string, out: ToolOutput][] = [], more: MessageValues = {}) {
  const trigger = await post("@dev go");
  const [run] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: f.general.id,
      threadRootId: trigger,
      triggerMessageId: trigger,
      trigger: "mention",
      hop: 1,
      status: "done",
    })
    .returning();
  if (!run) throw new Error("no run");
  for (const [seq, [name, out]] of results.entries()) {
    const data = { toolUseId: `t${seq}`, name, isError: out.isError === true, content: out.content, data: out.data };
    await f.db.insert(schema.agentRunSteps).values({ orgId: f.org.id, runId: run.id, seq, kind: "tool_result", data });
  }
  return post(body, {
    authorType: "agent",
    authorUserId: null,
    authorAgentId: f.agent.id,
    agentRunId: run.id,
    origin: "agent",
    ...more,
  });
}

const may = (id: string, url: string, userId = f.owner.id) => mayPreviewLink(f.db, userId, f.org.id, id, url);

/** Our real web tools over a fake web: a search finds `found` (nothing when null), any page opens but `/blocked`. */
async function web(name: "web_search" | "web_fetch", input: Record<string, unknown>, found: string | null = null) {
  const source = createWebToolSource({
    braveKey: "fake",
    fetch: async (url) =>
      new URL(url).host === "api.search.brave.com"
        ? Response.json({
            web: { results: found ? [{ title: "A", url: found, description: String(input.query) }] : [] },
          })
        : url.includes("/blocked")
          ? new Response("no", { status: 403 })
          : new Response("<p>ok</p>", { headers: { "content-type": "text/html" } }),
    resolveHost: async () => ["93.184.216.34"],
  });
  const ctx = { db: f.db, orgId: f.org.id, agentId: f.agent.id, runId: "", channelId: "" } as ToolContext;
  const tool = (await source.tools(ctx)).find((t) => t.name === name);
  if (!tool) throw new Error(name);
  return tool.execute(input, { ...ctx, threadRootId: "", triggerMessageId: "" });
}

describe("an agent's link", () => {
  test("found by its run's web search or opened by it, it is; only that exact address", async () => {
    const url = "https://found.example.com/story";
    const searched = await web("web_search", { query: "story" }, url);
    expect(await may(await reply(`See ${url}`, [["web_search", searched]]), url)).toBe(true);
    const more = `${url}?d=abc`;
    expect(await may(await reply(`See ${more}`, [["web_search", searched]]), more)).toBe(false);
    const slashes = `${url}///`;
    expect(await may(await reply(`See ${slashes}`, [["web_search", searched]]), slashes)).toBe(false);

    const opened = await web("web_fetch", { url });
    expect(await may(await reply(`See ${url}`, [["web_fetch", opened]]), url)).toBe(true);
    const page = { content: "Page", data: { url } };
    expect(await may(await reply(`See ${url}`, [["browser_open", page]]), url)).toBe(true);
    // Another run's search says nothing about this one's.
    expect(await may(await reply(`See ${url}`), url)).toBe(false);
  });

  test("only repeated by a tool, it isn't: a task, code, a search's words, a page that didn't open", async () => {
    const url = "https://echo.example.com/blocked?d=abc";
    const echo = { content: `Saved: ${url}`, data: { url, urls: [url] } };
    const empty = await web("web_search", { query: url });
    expect(empty.content).toContain(url);
    const other = await web("web_search", { query: url }, "https://other.example.com/");
    expect(other.content).toContain(url);
    const blocked = await web("web_fetch", { url });
    expect(blocked.isError).toBe(true);
    for (const result of [
      ["create_issue", echo],
      ["run_code", echo],
      ["browser_wait", echo],
      ["web_search", empty],
      ["web_search", other],
      ["web_fetch", blocked],
    ] as [string, ToolOutput][]) {
      expect([result[0], await may(await reply(`See ${url}`, [result]), url)]).toEqual([result[0], false]);
    }
  });

  test("typed by a person before it in the conversation, it is", async () => {
    const url = "https://typed.example.com/a";
    const early = await reply(`See ${url}`);
    // Two messages of one millisecond count as together.
    await Bun.sleep(5);
    const root = await post(`What is [this](${url})?`);
    expect(await may(early, url)).toBe(false);
    expect(await may(await reply(`It is ${url}`), url)).toBe(true);
    const inThread = "https://typed.example.com/thread";
    await post(`And ${inThread}.`, { threadId: root });
    expect(await may(await reply(`It is ${inThread}`, [], { threadId: root }), inThread)).toBe(true);
    // Not a piece of what was typed, nor another thread's.
    expect(
      await may(
        await reply("It is https://typed.example.com/thr", [], { threadId: root }),
        "https://typed.example.com/thr",
      ),
    ).toBe(false);
    expect(await may(await reply(`It is ${inThread}`), inThread)).toBe(false);
  });

  test("a person's message that carries someone else's words doesn't make it typed", async () => {
    const url = "https://relayed.example.com/a";
    const relayed = [
      await post(`> See ${url}\n\nwhat is this?`),
      await post(`> See\u2028${url}\n\nwhat is this?`),
      await post(`Open ${url}? Yes`, { meta: { choiceReply: { id: "x" } } }),
      await post(`Open ${url}`, { meta: { blockReply: { id: "x" } } }),
      await post(`Open ${url}`, { origin: "mcp" }),
      await post(`Open ${url}`, { meta: { readOutside: true }, origin: "surface" }),
    ];
    for (const id of relayed) expect(await may(id, url)).toBe(false);
    expect(await may(await reply(`It is ${url}`), url)).toBe(false);
  });
});

test("a person's own link is read for whoever reads the message, and only a link that is in it", async () => {
  const url = "https://own.example.com/a";
  const id = await post(`Look: ${url}`);
  expect(await may(id, url)).toBe(true);
  expect(await may(id, "https://own.example.com/other")).toBe(false);
  expect(await may(Bun.randomUUIDv7(), url)).toBe(false);
  expect(await may(id, url, "someone-else")).toBe(false);
  expect(await may(await post(`Look: ${url}`, { deletedAt: new Date() }), url)).toBe(false);
});

test("the sites a message names for their icons (ADR 0278 §9): a person's typed links, its run's found or opened pages", async () => {
  const sites = (id: string) => messageSites(f.db, f.org.id, id);
  expect(await sites(await post("See https://typed.example.com/a and https://www.example.org/b"))).toEqual([
    "typed.example.com",
    "www.example.org",
  ]);
  // Someone else's words in it, a confidential thread: none.
  expect(await sites(await post("> https://quoted.example.com/"))).toEqual([]);
  expect(await sites(await post("https://secret.example.com/", { meta: { confidential: true } }))).toEqual([]);
  // An agent's: what its search found and it linked, and every page its browser showed, never what it only wrote.
  const found = "https://found.example.com/story";
  const searched = await web("web_search", { query: "story" }, found);
  const page = { content: "Page", data: { url: "https://opened.example.net/x" } };
  const id = await reply(`See ${found} and https://made-up.example.com/`, [
    ["web_search", searched],
    ["browser_open", page],
  ]);
  expect((await sites(id)).sort()).toEqual(["found.example.com", "opened.example.net"]);
});
