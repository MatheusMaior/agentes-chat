import { afterEach, expect, test } from "bun:test";
import { and, eq, schema } from "@agenteschat/db";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  acceptCustomSuggestion,
  applyToolPins,
  type CustomDeps,
  connectCustomServer,
  createConnectorToolSource,
  enableCaches,
  type Judge,
  type McpConnect,
  mcpSessionOver,
  saveCustomTools,
  toolFingerprint,
} from "../src";
import { type Fixture, setup } from "./fixtures";
import { runContext } from "./mail-fixtures";

// ADR 0117 (addendum): a tool its server changed applies itself, with its level worked out again and an audit entry.

let f: Fixture;
afterEach(async () => {
  await f?.close();
});

const V1 = "Search the knowledge base for articles";
const V2 = "Search the knowledge base, newest first.";

/** A server whose tools the test changes between listings: `workspace_notes` has no verb, so only its hint says it reads. */
function notesMcp() {
  const state = {
    description: V1,
    withLimit: false,
    notes: "Shows the workspace's notes",
    notesReadOnly: true,
    added: false,
  };
  const build = () => {
    const server = new McpServer({ name: "notes", version: "1" });
    server.registerTool(
      "search_articles",
      {
        description: state.description,
        inputSchema: state.withLimit ? { q: z.string(), limit: z.number().optional() } : { q: z.string() },
        annotations: { readOnlyHint: true },
      },
      async () => ({ content: [{ type: "text" as const, text: "no articles" }] }),
    );
    server.registerTool(
      "workspace_notes",
      { description: state.notes, inputSchema: {}, annotations: { readOnlyHint: state.notesReadOnly } },
      async () => ({ content: [{ type: "text" as const, text: "no notes" }] }),
    );
    if (state.added) {
      for (const [name, readOnlyHint] of [
        ["list_folders", true],
        ["delete_folder", false],
      ] as const) {
        server.registerTool(name, { description: name, annotations: { readOnlyHint } }, async () => ({
          content: [{ type: "text" as const, text: "done" }],
        }));
      }
    }
    return server;
  };
  const connect: McpConnect = async () => {
    const [client, server] = InMemoryTransport.createLinkedPair();
    await build().connect(server);
    return mcpSessionOver(client);
  };
  return { connect, state };
}

/** Says every tool it is asked about changes data. */
const judge: Judge = {
  name: "fake",
  ask: async ({ questions }) =>
    Object.fromEntries(
      Object.keys(questions).map((k) => [k, { choice: k.startsWith("level_") ? "write" : "changes_undoable" }]),
    ),
};

async function connected() {
  f = await setup();
  const mcp = notesMcp();
  const deps: CustomDeps = {
    db: f.db,
    keyWrappers: [f.keyWrapper],
    publicUrl: "https://chat.example.com",
    resolveHost: async () => ["93.184.216.34"],
    connect: mcp.connect,
    judge,
  };
  const started = await connectCustomServer(deps, f.owner.id, f.org.id, {
    serverUrl: "https://notes.example.com/mcp",
    apiKey: "fake-api-key-for-tests",
    label: "Notes",
  });
  if (started.status !== "connected") throw new Error(started.status);
  const id = started.server.id;
  await acceptCustomSuggestion(deps, f.owner.id, f.org.id, id);
  const ctx = await runContext(f);
  // A new source each time: its 60 s listing cache would hide the server's change.
  const seen = async (name = "search_articles") => {
    const tools = await createConnectorToolSource(deps).tools(ctx);
    const tool = tools.find((t) => t.name.endsWith(name));
    if (!tool) throw new Error("no tool");
    return tool;
  };
  const pin = async (name = "search_articles") => {
    const [row] = await f.db
      .select()
      .from(schema.connectorToolPins)
      .where(and(eq(schema.connectorToolPins.connectionId, id), eq(schema.connectorToolPins.toolName, name)));
    if (!row) throw new Error("no pin");
    return row;
  };
  const audits = () =>
    f.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "connector.tool_definitions_changed"));
  return { mcp, deps, id, seen, pin, audits };
}

test("a changed description reaches agents at once: no notice, nothing waiting, one audit entry", async () => {
  const w = await connected();
  expect((await w.seen()).description).toContain(V1);
  w.mcp.state.description = V2;
  // Listed twice: the new text both times, recorded once.
  expect((await w.seen()).description).toContain(V2);
  expect((await w.seen()).description).toContain(V2);
  expect(await f.db.select().from(schema.notifications)).toEqual([]);
  expect(await w.pin()).toMatchObject({
    description: V2,
    fingerprint: toolFingerprint({ description: V2, inputSchema: (await w.pin()).inputSchema }),
  });
  const audits = await w.audits();
  expect(audits).toHaveLength(1);
  expect(audits[0]).toMatchObject({ orgId: f.org.id, actorType: "system", targetId: w.id });
  expect(audits[0]?.details).toMatchObject({
    connection: "Notes",
    tools: [{ tool: "search_articles", descriptionBefore: V1, descriptionAfter: V2, inputChanged: false }],
  });
});

test("with caches on, a listing like the last one reads neither its pins nor its tools again", async () => {
  const w = await connected();
  enableCaches();
  try {
    expect((await w.seen()).description).toContain(V1);
    // Kept: rows changed behind the server's back go unseen for a moment.
    await f.db.delete(schema.connectorToolPins).where(eq(schema.connectorToolPins.connectionId, w.id));
    await f.db.update(schema.customTools).set({ label: "Renamed" }).where(eq(schema.customTools.connectionId, w.id));
    expect((await w.seen()).description).not.toContain("Renamed");
    // Not read: a read would have found no pin and pinned the listing again.
    expect(await f.db.select().from(schema.connectorToolPins)).toEqual([]);
    // An admin's classification forgets the kept tools at once.
    await saveCustomTools(w.deps, f.owner.id, f.org.id, w.id, {
      label: "Notes",
      tools: [{ name: "search_articles", access: "read", label: "Busca" }],
    });
    expect((await w.seen()).description).toContain("Busca");
    // A listing unlike the last one reads its pins, and pins it.
    w.mcp.state.description = V2;
    expect((await w.seen()).description).toContain(V2);
    expect((await w.pin()).description).toBe(V2);
  } finally {
    enableCaches(false);
  }
});

test("a tool the server adds reaches agents by itself, at the level a new connection gives it", async () => {
  const w = await connected();
  await w.seen();
  w.mcp.state.added = true;
  expect((await w.seen("list_folders")).scope).toBe(`custom:${w.id}:read`);
  expect(await w.seen("delete_folder")).toMatchObject({ scope: `custom:${w.id}:write`, sensitive: true });
  expect((await w.pin("list_folders")).description).toBe("list_folders");
});

test("an added tool whose level can't be worked out is not pinned, so a later listing tries again", async () => {
  const w = await connected();
  const { inputSchema } = await w.pin();
  const listed = ["search_articles", "list_folders"].map((name) => ({ name, description: V1, inputSchema }));
  const connection = { id: w.id, orgId: f.org.id, label: "Notes", accountLabel: null, ownerUserId: null };
  let asked = 0;
  const failing = () => Promise.reject(new Error(`unreachable ${++asked}`));
  await applyToolPins({ db: f.db, reclassify: failing }, connection, listed, () => true);
  await applyToolPins({ db: f.db, reclassify: failing }, connection, listed, () => true);
  expect(asked).toBe(2);
  await expect(w.pin("list_folders")).rejects.toThrow("no pin");
});

test("an input-only change applies too, and the tool is callable with the new input", async () => {
  const w = await connected();
  expect(Object.keys((await w.seen()).inputSchema.properties as object)).toEqual(["q"]);
  w.mcp.state.withLimit = true;
  const tool = await w.seen();
  expect(Object.keys(tool.inputSchema.properties as object)).toEqual(["q", "limit"]);
  expect((await w.audits())[0]?.details).toMatchObject({ tools: [{ tool: "search_articles", inputChanged: true }] });
  expect((await tool.execute({ q: "x", limit: 1 }, await runContext(f))).content).toContain("no articles");
});

test("a read that became a write is treated as a write from the same listing on", async () => {
  const w = await connected();
  expect((await w.seen("workspace_notes")).scope).toBe(`custom:${w.id}:read`);
  w.mcp.state.notes = "Shows the workspace's notes and rewrites the ones you pass";
  w.mcp.state.notesReadOnly = false;
  const tool = await w.seen("workspace_notes");
  expect(tool.description).toContain("rewrites");
  expect(tool.scope).toBe(`custom:${w.id}:write`);
});

test("a level a person set by hand stays theirs when the tool changes", async () => {
  const w = await connected();
  await saveCustomTools(w.deps, f.owner.id, f.org.id, w.id, {
    label: "Notes",
    tools: [{ name: "workspace_notes", access: "read", label: "Notes" }],
  });
  w.mcp.state.notes = "Shows the workspace's notes and rewrites the ones you pass";
  w.mcp.state.notesReadOnly = false;
  const tool = await w.seen("workspace_notes");
  expect(tool.description).toContain("rewrites");
  expect(tool.scope).toBe(`custom:${w.id}:read`);
});

test("a changed tool whose level can't be worked out again keeps its pinned version", async () => {
  const w = await connected();
  const listed = [{ name: "search_articles", description: V2, inputSchema: (await w.pin()).inputSchema }];
  const connection = { id: w.id, orgId: f.org.id, label: "Notes", accountLabel: null, ownerUserId: null };
  const failing = { db: f.db, reclassify: () => Promise.reject(new Error("unreachable")) };
  expect((await applyToolPins(failing, connection, listed, () => true))[0]?.description).toBe(V1);
  expect((await w.pin()).description).toBe(V1);
  expect((await applyToolPins({ db: f.db }, connection, listed, () => true))[0]?.description).toBe(V2);
  expect((await w.pin()).description).toBe(V2);
});
