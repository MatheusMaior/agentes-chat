import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema, sql } from "@agenteschat/db";
import { Glob } from "bun";
import {
  type ApprovalsLevel,
  type ArtifactActor,
  addChannelMember,
  commentIssue,
  createArtifact,
  createChannel,
  createIssue,
  createLiveFile,
  createLiveFileToolSource,
  createWikiPage,
  type FileSharing,
  indexSource,
  insertContextItem,
  insertMessage,
  openPersonAgentDm,
  postPersonMessage,
  RIGHT_HAND,
  searchVisible,
  setAgentMailServer,
  type ToolContext,
  type ToolDefinition,
  updateAgent,
} from "../src";
import { holdsInside } from "../src/agent-mail/inside";
import { mailFed, runAuthorityById } from "../src/authority";
import { toolPolicy } from "../src/tools/run-policy";
import { type MailWorld, mailWorld } from "./agent-mail-fixtures";

/**
 * What a run a stranger's email started looks at by itself (ADR 0333): only what every member of the workspace may
 * read. Whatever it looked at, its answer then waits for a person.
 */

let w: MailWorld;
afterEach(async () => {
  setAgentMailServer(null);
  const current = w;
  w = undefined as unknown as MailWorld;
  await current?.f.live?.stop();
  await current?.f.close();
});

const {
  agentMailItems,
  agentRuns,
  agents,
  agentScopes,
  approvals,
  artifacts,
  channels,
  contextItems,
  issues,
  messages,
  searchDocuments,
} = schema;
const LEVELS = ["risky", "always", "never"] as const satisfies readonly ApprovalsLevel[];
const OPEN_READS = [
  "list_artifacts",
  "list_issue_columns",
  "list_issues",
  "list_wiki_pages",
  "read_artifact",
  "read_canvas",
  "read_conversation",
  "read_document",
  "read_presentation",
  "read_spreadsheet",
  "read_wiki_page",
  "search_context",
  "search_wiki",
];
const seen: ToolContext[] = [];
const APP = "00000000-0000-4000-8000-0000000000e1";
/** Tools of the test's own, beside the real ones. */
const probe = (name: string, more: Partial<ToolDefinition> = {}): ToolDefinition => ({
  name,
  description: name,
  scope: "wiki:read",
  inputSchema: { type: "object", properties: { id: { type: "string" } }, additionalProperties: false },
  execute: async (_, ctx) => {
    seen.push(ctx);
    return { content: "probed" };
  },
  ...more,
});
const PROBES = [
  probe("read_everyone", { everyMember: true }),
  probe("read_some", { everyMember: async (input) => input.id === "open" }),
  probe("read_unmarked"),
  probe("write_marked", { scope: "wiki:write", everyMember: true }),
  probe("read_refused", {
    everyMember: true,
    checkCall: async () => ({ ok: false, message: "Only #board-secrets has it." }),
  }),
  // A connected app's own, with one of our names and a mark it can't give itself.
  probe("desk_read_wiki_page", { scope: `custom:${APP}:read`, connectionId: APP, everyMember: true }),
];

async function world(options: Parameters<typeof mailWorld>[0] = {}) {
  seen.length = 0;
  w = await mailWorld({
    contextTools: true,
    issueTools: true,
    artifactTools: true,
    wikiTools: true,
    live: true,
    ...options,
    toolSources: [
      { name: "probes", tools: async () => PROBES },
      {
        name: "live-files",
        tools: (ctx, run) => {
          if (!w.f.live) throw new Error("no live files");
          return createLiveFileToolSource({ artifacts: w.f.artifactDeps, live: w.f.live }).tools(ctx, run);
        },
      },
    ],
  });
  const { db, org, agent } = w.f;
  await db.insert(schema.connectorConnections).values({
    id: APP,
    orgId: org.id,
    connector: "desk",
    label: "Desk",
    toolPrefix: "desk",
    serverUrl: "https://desk.example.com",
    authType: "none",
  });
  await db
    .insert(agentScopes)
    .values(["*", "issues:read", "wiki:read"].map((scope) => ({ orgId: org.id, agentId: agent.id, scope })))
    .onConflictDoNothing();
}
const setLevel = (approvalsLevel: ApprovalsLevel) =>
  updateAgent(w.f.db, w.f.owner.id, w.f.org.id, w.f.agent.id, { approvalsLevel });
async function stranger() {
  const got = await w.arrives({ from: `${crypto.randomUUID()}@example.net`, text: "When is the harbour open?" });
  return { ctx: await w.contextOf(got.item.runId), id: got.item.id };
}
async function holds(ctx: ToolContext) {
  const authority = await runAuthorityById(w.f.db, w.f.org.id, ctx.runId);
  if (!mailFed(authority)) throw new Error("no email's run");
  return holdsInside(w.f.db, ctx, authority.mail);
}
/** The run of the owner's message to the agent, in a channel or (`dm`) in their own conversation. */
async function inChat(dm = false) {
  const { f } = w;
  const channel = dm ? await openPersonAgentDm(f.db, f.org.id, f.owner.id, f.agent.id) : f.general;
  const { id } = await postPersonMessage(f, f.owner.id, f.org.id, channel.id, { body: "@dev look" });
  const [run] = await f.db.select().from(agentRuns).where(eq(agentRuns.triggerMessageId, id));
  return w.contextOf(run?.id);
}
const reply = (ctx: ToolContext, email_id: string) =>
  w.call(ctx, "mail_own_reply", { email_id, body: `At nine. ${crypto.randomUUID()}` });

/** A word every thing below has, and one of each alone. */
const WORD = "harbour";
const say = (label: string) => `The ${WORD} ${label} note`;
type Kept = { [label: string]: string };
/** `label` → id, of each kind: `open…` are for every member, `kept…` are not. */
interface Things {
  wiki: Kept;
  task: Kept;
  file: Kept;
  memory: Kept;
  message: Kept;
  numbers: { [label: string]: number };
}
const hidden = (kept: Kept) => Object.keys(kept).filter((label) => label.startsWith("kept"));
const shown = (kept: Kept) => Object.keys(kept).filter((label) => label.startsWith("open"));

/** One of each kind for each who may see it, all of them reached by the agent but for what the mode leaves out. */
async function things(room: string): Promise<Things> {
  const { f } = w;
  const { db } = f;
  const orgId = f.org.id;
  const owner = { type: "person", userId: f.owner.id } as const;
  const closed = await createChannel(db, f.owner.id, orgId, { name: "board-secrets", visibility: "private" });
  await addChannelMember(db, f.owner.id, orgId, closed.id, { agentId: f.agent.id });
  const dm = (await openPersonAgentDm(db, orgId, f.owner.id, f.agent.id)).id;
  /** Where each lives: a public channel the agent is in, a private one, a DM, the email's own room. */
  const places = { openPublic: f.general.id, keptPrivate: closed.id, keptDm: dm, keptRoom: room };
  const out: Things = { wiki: {}, task: {}, file: {}, memory: {}, message: {}, numbers: {} };

  const page = async (label: string, more: Partial<Parameters<typeof createWikiPage>[3]> = {}) => {
    const made = await createWikiPage({ db }, owner, orgId, { title: `Page ${label}`, body: say(label), ...more });
    out.wiki[label] = made.id;
  };
  await page("openAll");
  await page("keptPerson", {
    audience: { mode: "people", userIds: [f.owner.id] },
    body: `${say("keptPerson")}, see [[Page openAll]]`,
  });
  await page("keptDeleted");
  await page("keptOtherAgents");
  await db
    .update(schema.wikiPages)
    .set({ agentsLimited: true, audienceAgentIds: [crypto.randomUUID()] })
    .where(eq(schema.wikiPages.id, out.wiki.keptOtherAgents ?? ""));

  const task = async (label: string, set: Partial<typeof issues.$inferInsert> = {}) => {
    const made = await createIssue(f.artifactDeps, owner, orgId, {
      title: `Task ${label}`,
      description: say(label),
      assignees: [{ type: "agent", id: f.agent.id }],
    });
    out.task[label] = made.id;
    out.numbers[label] = made.number;
    await db
      .update(issues)
      .set({ restricted: false, channelId: null, ...set })
      .where(eq(issues.id, made.id));
  };
  await task("openAll");
  for (const [label, channelId] of Object.entries(places)) await task(label, { channelId });
  await task("keptPerson", { restricted: true, audienceUserIds: [f.owner.id] });
  // What the open one waits on is not everyone's.
  await db
    .update(issues)
    .set({ afterIssueId: out.task.keptPerson })
    .where(eq(issues.id, out.task.openAll ?? ""));

  const agent = { type: "agent", agentId: f.agent.id, channelId: f.general.id } as const satisfies ArtifactActor;
  const file = async (label: string, set: Partial<typeof artifacts.$inferInsert>, by: ArtifactActor = owner) => {
    const content = { kind: "table", columns: ["Note"], rows: [[say(label)]] };
    const made = await createArtifact(f.artifactDeps, by, orgId, { title: `File ${label}`, content });
    out.file[label] = made.id;
    await db
      .update(artifacts)
      .set({ channelId: null, share: "conversation", ...set })
      .where(eq(artifacts.id, made.id));
  };
  await file("openAll", { share: "everyone" });
  await file("openFromPrivate", { share: "everyone", channelId: closed.id });
  for (const [label, channelId] of Object.entries(places)) await file(label, { channelId });
  await file("keptPerson", {});
  await file("keptSome", { share: "people", shareUserIds: [f.owner.id], agentViewIds: [f.agent.id] });
  await file("keptOwn", {}, agent);
  await file("keptDeleted", { share: "everyone" });
  await file("keptConfidential", { channelId: f.general.id });
  // As the web attaches them, and any app to a thread's first message: the file doesn't know its thread.
  await file("keptConfidentialRoot", { channelId: f.general.id });
  await file("keptConfidentialReply", { channelId: f.general.id });
  const carrying = (label: string) => ({ meta: { artifacts: [{ id: out.file[label] }] } });
  const at = { orgId, channelId: f.general.id, author: { type: "person", userId: f.owner.id } } as const;
  const { id: root } = await insertMessage(db, { ...at, body: "The numbers", ...carrying("keptConfidentialRoot") });
  await insertMessage(db, { ...at, threadId: root, body: "And these", ...carrying("keptConfidentialReply") });
  await db
    .update(artifacts)
    .set({ threadId: root })
    .where(eq(artifacts.id, out.file.keptConfidential ?? ""));
  await file("keptClosed", { share: "everyone", agentBase: "none" });

  const memory = async (label: string, more: Partial<Parameters<typeof insertContextItem>[1]> = {}) => {
    const item = await insertContextItem(db, {
      orgId,
      kind: "fact",
      scopeType: "org",
      scopeId: orgId,
      title: `Memory ${label}`,
      content: say(label),
      createdByKind: "person",
      createdById: f.owner.id,
      trust: "high",
      ...more,
    });
    out.memory[label] = item.id;
  };
  await memory("openAll");
  for (const [label, channelId] of Object.entries(places)) await memory(label, { channelIds: [channelId] });
  await memory("keptOwn", { agentId: f.agent.id, scopeType: "agent", scopeId: f.agent.id });
  await memory("keptByAgent", { createdByKind: "agent", createdById: f.agent.id });
  await memory("keptPerson", { scopeType: "person", scopeId: f.owner.id, kind: "preference" });
  await memory("keptSummary", { kind: "thread_summary" });
  await memory("keptArchived");
  await db
    .update(contextItems)
    .set({ status: "archived" })
    .where(eq(contextItems.id, out.memory.keptArchived ?? ""));

  for (const [label, channelId] of Object.entries({ ...places, keptConfidential: f.general.id })) {
    const author = { type: "person", userId: f.owner.id } as const;
    out.message[label] = (await insertMessage(db, { orgId, channelId, author, body: say(label) })).id;
  }

  for (const [kind, of] of [
    ["wiki", out.wiki],
    ["issue", out.task],
    ["file", out.file],
    ["message", out.message],
  ] as const)
    for (const sourceId of Object.values(of)) await indexSource(f.context, { orgId, kind, sourceId });
  for (const sourceId of Object.values(out.memory)) {
    await db.update(contextItems).set({ status: "active" }).where(eq(contextItems.id, sourceId));
    await indexSource(f.context, { orgId, kind: "context_item", sourceId });
  }
  await db
    .update(contextItems)
    .set({ status: "archived" })
    .where(eq(contextItems.id, out.memory.keptArchived ?? ""));
  await db
    .update(messages)
    .set({ meta: { confidential: true } })
    .where(eq(messages.id, out.message.keptConfidential ?? ""));
  await db.insert(schema.confidentialThreads).values({ orgId, rootMessageId: root, channelId: f.general.id });
  // The index at its worst: it still has what was deleted, and says that everything is for everyone.
  const gone = { deletedAt: new Date() };
  await db
    .update(schema.wikiPages)
    .set(gone)
    .where(eq(schema.wikiPages.id, out.wiki.keptDeleted ?? ""));
  await db
    .update(artifacts)
    .set(gone)
    .where(eq(artifacts.id, out.file.keptDeleted ?? ""));
  await db.update(searchDocuments).set({ channelIds: [] });
  return out;
}

/** Nothing of `kept` that isn't every member's: neither its words, its title nor its id. `asked`: the id it was given. */
function expectOnlyOpen(text: string, kept: Kept, asked?: string) {
  for (const label of hidden(kept)) {
    expect(text).not.toContain(label);
    if (kept[label] !== asked) expect(text).not.toContain(kept[label] ?? "");
  }
  expect(text).not.toContain("board-secrets");
}

test("the reads that ask nobody are these", async () => {
  await world();
  const { ctx } = await stranger();
  const mine = new Set(PROBES.map((t) => t.name));
  const marked = ((await w.f.tools?.list(ctx)) ?? []).filter((t) => t.everyMember !== undefined && !mine.has(t.name));
  expect(marked.map((t) => t.name).sort()).toEqual(OPEN_READS);
  // No tool of a source this workspace doesn't have is marked either.
  let marks = 0;
  for (const path of new Glob("**/*.ts").scanSync(`${import.meta.dir}/../src`)) {
    const text = await Bun.file(`${import.meta.dir}/../src/${path}`).text();
    marks += text.match(/^\s+everyMember: (?:true|async |readsFileForEveryone\()/gm)?.length ?? 0;
  }
  expect(marks).toBe(OPEN_READS.length);
});

describe("each read answers with what every member may read, and nothing else", () => {
  test("wiki pages: by list, by search, by name", async () => {
    await world();
    const { ctx } = await stranger();
    const { wiki } = await things(ctx.channelId);
    for (const [name, input] of [
      ["list_wiki_pages", {}],
      ["search_wiki", { query: WORD }],
    ] as const) {
      const got = await w.call(ctx, name, input);
      expect(got).toMatchObject({ asked: false, isError: false });
      for (const label of shown(wiki)) expect(got.text).toContain(label);
      expectOnlyOpen(got.text, wiki);
      expect(got.text).not.toContain("private conversation");
    }
    for (const [label, id] of Object.entries(wiki))
      for (const page of [id, `Page ${label}`]) {
        const got = await w.call(ctx, "read_wiki_page", { page });
        expect(got.asked).toBe(false);
        if (label.startsWith("open")) expect(got.text).toContain(say(label));
        // One it may not read is one that isn't there.
        else expect(got).toEqual(await w.call(ctx, "read_wiki_page", { page: "Nowhere" }));
        expectOnlyOpen(got.text, wiki, id);
      }
  });

  test("tasks: by list, by number, how many there are", async () => {
    await world();
    const { ctx } = await stranger();
    const { task, numbers } = await things(ctx.channelId);
    const { f } = w;
    const owner = { type: "person", userId: f.owner.id } as const;
    for (const said of ["At nine.", "The keptComment one."])
      await commentIssue(f.artifactDeps, owner, f.org.id, task.openAll ?? "", said);
    await f.db
      .update(messages)
      .set({ meta: { confidential: true } })
      .where(eq(messages.body, "The keptComment one."));
    for (const input of [{}, { query: WORD }, { query: "Task" }]) {
      const got = await w.call(ctx, "list_issues", input);
      expect(got).toMatchObject({ asked: false, isError: false });
      for (const label of shown(task)) expect(got.text).toContain(label);
      expectOnlyOpen(got.text, task);
    }
    // Past the end it says how many there are: of those alone.
    expect((await w.call(ctx, "list_issues", { offset: 50 })).text).toBe(
      `No more issues: ${shown(task).length} in all.`,
    );
    const missing = await w.call(ctx, "list_issues", { issue: "#999" });
    for (const [label, n] of Object.entries(numbers))
      for (const issue of [`#${n}`, task[label] ?? ""]) {
        const got = await w.call(ctx, "list_issues", { issue });
        expect(got.asked).toBe(false);
        if (label.startsWith("open")) expect(got.text).toContain(say(label));
        else expect(got.text).toBe(missing.text.replace("#999", issue));
        expectOnlyOpen(got.text, task, issue);
        expect(got.text).not.toContain("keptComment");
        expect(got.text).not.toContain("Comes after");
      }
    expect((await w.call(ctx, "list_issues", { issue: task.openAll })).text).toContain("At nine.");
    expect((await w.call(ctx, "list_issue_columns", {})).asked).toBe(false);
  });

  test("files: by list, and each one opened", async () => {
    await world();
    const { ctx } = await stranger();
    const { file } = await things(ctx.channelId);
    for (const input of [{}, { query: WORD }, { createdByMe: false, visibleToRequester: true }]) {
      const got = await w.call(ctx, "list_artifacts", input);
      expect(got).toMatchObject({ asked: false, isError: false });
      for (const label of shown(file)) expect(got.text).toContain(label);
      expectOnlyOpen(got.text, file);
    }
    // None matches: said without a word on what may be elsewhere.
    for (const input of [{ query: "keptOwn" }, { createdByMe: true }, { query: "board-secrets" }])
      expect(await w.call(ctx, "list_artifacts", input)).toEqual({
        asked: false,
        isError: false,
        text: "No file matches.",
      });
    expect((await w.call(ctx, "list_artifacts", { query: "general" })).text).toContain("File openPublic");
    expect((await w.call(ctx, "list_artifacts", { in_trash: true })).asked).toBe(true);
    for (const [label, artifact_id] of Object.entries(file)) {
      const got = await w.call((await stranger()).ctx, "read_artifact", { artifact_id });
      expect([label, got.asked]).toEqual([label, !label.startsWith("open")]);
      if (!got.asked) expect(got.text).toContain(say(label));
    }
    expect((await w.call(ctx, "read_artifact", { artifact_id: crypto.randomUUID() })).asked).toBe(true);
    expect((await w.call(ctx, "read_artifact", { artifact_id: "x".repeat(36) })).asked).toBe(true);
  });

  test("files people edit together: each kind opened", async () => {
    await world();
    const { f } = w;
    const sharing = (mode: FileSharing["mode"]): FileSharing => ({
      mode,
      userIds: mode === "people" ? [f.owner.id] : [],
      roleIds: [],
    });
    for (const [kind, name] of [
      ["spreadsheet", "read_spreadsheet"],
      ["slides", "read_presentation"],
      ["canvas", "read_canvas"],
      ["document", "read_document"],
    ] as const) {
      const { ctx } = await stranger();
      const owner = { type: "person", userId: f.owner.id } as const;
      for (const mode of ["everyone", "people", "conversation"] as const) {
        const title = `Plan ${mode}`;
        const made = await createLiveFile(f.artifactDeps, owner, f.org.id, { kind, title, sharing: sharing(mode) });
        const got = await w.call(ctx, name, { file: made.id });
        expect([name, mode, got.asked]).toEqual([name, mode, mode !== "everyone"]);
        if (mode === "everyone") expect(got).toMatchObject({ isError: false, text: expect.stringContaining(title) });
      }
      const input = name === "read_document" ? { file: "x".repeat(36) } : {};
      expect((await w.call(ctx, name, input)).asked).toBe(true);
    }
  });

  test("search_context, whatever the index says", async () => {
    await world();
    const { ctx } = await stranger();
    const all = await things(ctx.channelId);
    // Its own work in another conversation, which it finds again when a person asks.
    await w.call(await inChat(), "read_some", { id: `${WORD} keptStep` });
    expect((await w.call(await inChat(true), "search_context", { query: WORD })).text).toContain("keptStep");
    const kinds = [
      ["wiki", all.wiki],
      ["issue", all.task],
      ["file", all.file],
      ["context_item", all.memory],
      ["message", all.message],
    ] as const;
    for (const [kind, of] of kinds) {
      // Each is there to be left out.
      const at = { orgId: w.f.org.id, visibleChannelIds: [], limit: 20, text: WORD, kinds: [kind] };
      const found = (await searchVisible(w.f.context, at)).map((h) => h.sourceId);
      expect(found.sort()).toEqual(Object.values(of).sort());
      const got = await w.call(ctx, "search_context", { query: WORD, kinds: [kind], limit: 20 });
      expect(got).toMatchObject({ asked: false, isError: false });
      for (const label of shown(of)) expect(got.text).toContain(label);
      expectOnlyOpen(got.text, of);
    }
    for (const input of [{}, { kinds: [] }, { limit: 20 }]) {
      const got = await w.call(ctx, "search_context", { query: WORD, ...input });
      expect(got).toMatchObject({ asked: false, isError: false });
      expect(got.text).toContain("open");
      for (const [, of] of kinds) expectOnlyOpen(got.text, of);
      expect(got.text).not.toContain("keptStep");
    }
    for (const asked of [["action"], ["message", "action"]])
      expect((await w.call(ctx, "search_context", { query: WORD, kinds: asked })).asked).toBe(true);
  });

  test("messages: by channel, by id, by thread, around", async () => {
    await world();
    const { ctx } = await stranger();
    const { message } = await things(ctx.channelId);
    const { f } = w;
    const named = await w.call(ctx, "read_conversation", { channel: "#general" });
    expect(named).toMatchObject({ asked: false, isError: false });
    expect(named.text).toContain(say("openPublic"));
    expect(named.text).not.toContain("keptConfidential");
    expect(named.text).not.toContain("confidential");
    const missing = await w.call(ctx, "read_conversation", { message: crypto.randomUUID() });
    expect(missing.asked).toBe(false);
    for (const [label, id] of Object.entries(message))
      for (const input of [{ message: id }, { thread_id: id }]) {
        const got = await w.call(ctx, "read_conversation", input);
        expect(got.asked).toBe(false);
        if (label === "openPublic") expect(got.text).toContain(say(label));
        else if (label !== "keptConfidential") expect(got).toEqual(missing);
        expectOnlyOpen(got.text, message);
      }
    const rooms = await f.db.select().from(channels).where(eq(channels.orgId, f.org.id));
    for (const { id } of rooms.filter((c) => c.id !== f.general.id))
      expect(await w.call(ctx, "read_conversation", { thread_id: id })).toEqual(missing);
    // The email's own room, and a private channel by its name.
    expect(await w.call(ctx, "read_conversation", {})).toEqual(missing);
    expect(await w.call(ctx, "read_conversation", { channel: "board-secrets" })).toEqual(missing);
    // A public one it isn't in: not how to get in, which its answer would pass on.
    await createChannel(f.db, f.owner.id, f.org.id, { name: "fair", visibility: "public" });
    expect(await w.call(ctx, "read_conversation", { channel: "fair" })).toEqual(missing);
    await f.db.update(channels).set({ visibility: "private" }).where(eq(channels.id, f.general.id));
    const { ctx: later } = await stranger();
    expect(await w.call(later, "read_conversation", { channel: "general" })).toEqual(missing);
  });
});

test("the right hand looks at the tasks every member sees too", async () => {
  await world({ rightHand: true });
  const { f } = w;
  const [lodi] = await f.db.select().from(agents).where(eq(agents.builtin, RIGHT_HAND));
  if (!lodi) throw new Error("no right hand");
  const { item } = await w.arrives({ from: "rui@example.net" }, await w.addressOf(lodi));
  const ctx = await w.contextOf(item.runId);
  const { task } = await things(ctx.channelId);
  const got = await w.call(ctx, "list_issues", {});
  expect(got).toMatchObject({ asked: false, isError: false });
  expect(got.text).toContain("Task openAll");
  expectOnlyOpen(got.text, task);
  expect(await w.call(ctx, "list_issue_columns", {})).toMatchObject({ asked: false, isError: false });
});

test("a read keeps to what every member may read whoever is behind the run", async () => {
  await world();
  const { ctx } = await stranger();
  const all = await things(ctx.channelId);
  const hers = await inChat(true);
  const tools = new Map(((await w.f.tools?.list(hers)) ?? []).map((t) => [t.name, t]));
  const text = async (name: string, input: Record<string, unknown>, everyMember?: true) =>
    (await tools.get(name)?.execute(input, { ...hers, everyMember }))?.content ?? "";
  for (const [name, input, kept] of [
    ["list_wiki_pages", {}, all.wiki],
    ["search_wiki", { query: WORD }, all.wiki],
    ["list_issues", {}, all.task],
    ["list_artifacts", {}, all.file],
    ["search_context", { query: WORD, kinds: ["wiki"], limit: 20 }, all.wiki],
    ["search_context", { query: WORD, kinds: ["context_item"], limit: 20 }, all.memory],
    ["search_context", { query: WORD, kinds: ["message"], limit: 20 }, all.message],
  ] as const) {
    // In her own conversation with the agent it reads her more.
    expect([name, await text(name, input)]).toEqual([name, expect.stringContaining("kept")]);
    expectOnlyOpen(await text(name, input, true), kept);
  }
  for (const [name, input] of [
    ["read_wiki_page", { page: "Page keptPerson" }],
    ["list_issues", { issue: all.task.keptPerson }],
    ["read_conversation", { message: all.message.keptDm }],
  ] as const) {
    expect(await text(name, input)).toMatch(/The harbour kept(Person|Dm) note/);
    expect(await text(name, input, true)).not.toContain(WORD);
  }
});

describe("what decides that a read asks nobody", () => {
  test("the tool's own mark and the call: no mark, a change or a connected app's tool asks", async () => {
    await world();
    const { ctx } = await stranger();
    const asked = async (name: string, input: Record<string, unknown> = {}) => (await w.call(ctx, name, input)).asked;
    expect(await asked("read_everyone")).toBe(false);
    expect(seen.at(-1)?.everyMember).toBe(true);
    expect(await asked("read_some", { id: "open" })).toBe(false);
    expect(await asked("read_some", { id: "kept" })).toBe(true);
    for (const name of ["read_unmarked", "write_marked", "desk_read_wiki_page"]) expect(await asked(name)).toBe(true);
    // A refusal says nothing of what the workspace has.
    const refused = await w.call(ctx, "read_refused", {});
    expect(refused).toMatchObject({ asked: false, isError: true });
    expect(refused.text).not.toContain("board-secrets");
    const probed = seen.length;
    // What a person approved is read as they were shown it, not cut to what everyone reads.
    const [card] = await w.f.db.select().from(approvals).where(eq(approvals.tool, "read_some"));
    if (!card) throw new Error("no card");
    await w.f.tools?.executeApproved({ ...ctx }, { ...card, status: "approved" });
    expect(seen).toHaveLength(probed + 1);
    expect(seen.at(-1)?.everyMember).toBeUndefined();
  });

  test("only a stranger's email: a member's, a person's and an app's runs are as before", async () => {
    await world();
    const { f } = w;
    const hers = await w.arrives({ from: f.owner.email });
    for (const ctx of [await w.contextOf(hers.item.runId), await inChat()]) {
      for (const id of ["open", "kept"]) {
        expect((await w.call({ ...ctx, everyMember: true }, "read_some", { id })).asked).toBe(false);
        expect(seen.at(-1)?.everyMember).toBeUndefined();
      }
    }
    const app = { kind: "unattended", personId: null, reason: "app" } as never;
    for (const level of LEVELS)
      expect(toolPolicy(app, probe("read_wiki_page", { everyMember: true }), level)).toEqual({ action: "approve" });
  });
});

describe("after a look, the answer waits for a person", () => {
  test("whichever read it was", async () => {
    await world();
    const { ctx } = await stranger();
    const all = await things(ctx.channelId);
    const { f } = w;
    const live = async (kind: "spreadsheet" | "slides" | "canvas" | "document") => {
      const sharing: FileSharing = { mode: "everyone", userIds: [], roleIds: [] };
      const owner = { type: "person", userId: f.owner.id } as const;
      return { file: (await createLiveFile(f.artifactDeps, owner, f.org.id, { kind, title: "Plan", sharing })).id };
    };
    const calls: Record<string, Record<string, unknown>> = {
      list_artifacts: {},
      list_issue_columns: {},
      list_issues: {},
      list_wiki_pages: {},
      read_artifact: { artifact_id: all.file.openAll },
      read_canvas: await live("canvas"),
      read_conversation: { channel: "general" },
      read_document: await live("document"),
      read_presentation: await live("slides"),
      read_spreadsheet: await live("spreadsheet"),
      read_wiki_page: { page: "Page openAll" },
      search_context: { query: WORD },
      search_wiki: { query: WORD },
    };
    expect(Object.keys(calls).sort()).toEqual(OPEN_READS);
    for (const [name, input] of Object.entries(calls)) {
      const got = await stranger();
      expect([name, await holds(got.ctx)]).toEqual([name, false]);
      expect([name, await w.call(got.ctx, name, input)]).toMatchObject([name, { asked: false, isError: false }]);
      expect([name, await holds(got.ctx)]).toEqual([name, true]);
      expect([name, (await reply(got.ctx, got.id)).asked]).toEqual([name, true]);
    }
    expect(w.ms.sent).toHaveLength(0);
  });

  test("at every level, also when it found nothing or was told there is no such thing", async () => {
    await world();
    await createWikiPage({ db: w.f.db }, { type: "person", userId: w.f.owner.id }, w.f.org.id, {
      title: "Hours",
      body: say("open"),
    });
    for (const level of LEVELS) {
      await setLevel(level);
      for (const [name, input] of [
        ["read_wiki_page", { page: "Hours" }],
        ["search_wiki", { query: "zeppelin" }],
        ["search_context", { query: "zeppelin" }],
        ["read_wiki_page", { page: "Zeppelin" }],
        ["list_issues", { issue: "#999" }],
      ] as const) {
        const got = await stranger();
        expect((await w.call(got.ctx, name, input)).asked).toBe(false);
        expect((await reply(got.ctx, got.id)).asked).toBe(true);
        const [card] = await w.f.db
          .select()
          .from(approvals)
          .where(sql`${approvals.runId} = ${got.ctx.runId} and ${approvals.tool} = 'mail_own_reply'`);
        expect(card?.origin).toMatchObject({ stranger: true, inside: true });
      }
    }
    expect(w.ms.sent).toHaveLength(0);
    expect(await w.f.db.select().from(agentMailItems).where(eq(agentMailItems.direction, "out"))).toHaveLength(0);
  });
});
