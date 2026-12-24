import { afterAll, beforeAll, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import { postPersonMessage, type ToolContext } from "../src";
import type { CodingMcpCall } from "../src/coding/provider";
import { bindCodingMcp } from "../src/coding/registry";
import { t3Adapter } from "../src/coding/t3";
import type { ToolAccess } from "../src/connectors/custom";
import { exposedToolName } from "../src/connectors/mcp";
import { type Fixture, setup } from "./fixtures";

const path = "/projects/Test Shop";
const repository = "example/shop";
const remoteUrl = "https://github.com/example/shop.git";
const register = "t3_project_create";
const clone = "t3_project_clone";
const list = "t3_project_list";
const target = { prefix: "dev", key: "team", targetId: "connection", tag: "__t3_aaaaaaaaaaaaaaaa", label: "T3 Code" };
const request = { path, repository };
let f: Fixture;
let ctx: ToolContext;

beforeAll(async () => {
  f = await setup();
  const trigger = await postPersonMessage(f, f.owner.id, f.org.id, f.general.id, {
    body: `@dev clone https://github.com/Example/Shop.git into "${path}" and register it in T3 Code`,
  });
  const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, trigger.id));
  if (!run) throw new Error("No run");
  ctx = {
    db: f.db,
    agentId: f.agent.id,
    orgId: f.org.id,
    runId: run.id,
    channelId: f.general.id,
    threadRootId: run.threadRootId,
    triggerMessageId: trigger.id,
  };
});
afterAll(async () => f?.close());

const ok = (data: unknown) => ({ content: JSON.stringify(data), isError: false });
function connect(createAccess?: ToolAccess, cloneAccess?: ToolAccess, call: CodingMcpCall = async () => ok({})) {
  return bindCodingMcp(
    t3Adapter,
    target.label,
    (name) => {
      const access =
        name === register
          ? createAccess
          : name === clone
            ? cloneAccess
            : name === list || name === "t3_thread_read"
              ? "read"
              : "write";
      return access ? { access, asks: access === "approval" } : null;
    },
    call,
  );
}

function fake(response?: CodingMcpCall) {
  const calls: [string, Record<string, unknown>][] = [];
  const { projectImport, provider } = connect("write", "approval", async (name, args) => {
    calls.push([name, args]);
    if (response) return response(name, args);
    if (name === list) return ok({ projects: [] });
    if (name === clone) return ok({ cwd: path, remoteUrl });
    return { ...ok("summary"), structuredContent: { id: "new", workspaceRoot: path, scripts: ["sensitive"] } };
  });
  if (!projectImport) throw new Error("Missing import tool");
  return { calls, tool: t3Adapter.projectImport.tool(projectImport, target, provider) };
}

test("registration and cloning have separate optional write grants", async () => {
  expect(t3Adapter.projectImport.actions).toEqual([register, clone]);
  expect(connect(undefined, "approval").projectImport).toBeUndefined();
  expect(connect("read", "write").projectImport).toBeUndefined();
  const { projectImport, provider } = connect("approval", "read");
  if (!projectImport) throw new Error("Expected registration only");
  expect(projectImport.canClone).toBe(false);
  const tool = t3Adapter.projectImport.tool(projectImport, target, provider);
  expect(tool.inputSchema.properties).not.toHaveProperty("repository");
  expect(tool.sensitive).toBe(true);
  expect(tool.asksNobody?.({ path })).toBe(false);
  expect(tool.wraps).toEqual([exposedToolName(target.prefix, register), exposedToolName(target.prefix, clone)]);
  expect((await tool.execute(request, ctx)).isError).toBe(true);
  expect(() => projectImport.call(clone, {})).toThrow();
  expect(() => projectImport.call("t3_project_delete", {})).toThrow();
});

test("a requested clone and registration form one scoped action, without exposing its receipt", async () => {
  const { calls, tool } = fake();
  expect(tool.asksNobody?.({ path })).toBe(true);
  expect(tool.asksNobody?.(request)).toBe(false);
  expect(tool.rememberTarget?.(request)).toBeNull();
  expect(await tool.checkCall?.(request, ctx)).toEqual({ ok: true });
  expect(calls).toHaveLength(0);
  const result = await tool.execute(request, ctx);
  expect(result.isError).toBeFalsy();
  expect(calls).toEqual([
    [list, { cursor: 0, limit: 100 }],
    [clone, { destinationPath: path, remoteUrl, protocol: "https" }],
    [register, { title: "Test Shop", workspaceRoot: path, createWorkspaceRootIfMissing: false }],
  ]);
  expect(result.content).not.toContain(path);
  expect(result.content).not.toContain("sensitive");
});

test("registering an existing folder never initializes or clones a repository", async () => {
  const { tool, calls } = fake();
  expect((await tool.execute({ path }, ctx)).isError).toBeFalsy();
  expect(calls.map(([name]) => name)).toEqual([list, register]);
  expect(calls[1]?.[1]).toEqual({ title: "Test Shop", workspaceRoot: path, createWorkspaceRootIfMissing: false });
});

test("only the person's whole folder and canonical GitHub repository are accepted", async () => {
  const { calls, tool } = fake();
  for (const input of [
    {},
    { path: "/projects/Test" },
    { path: "/projects/Test Shop/../other" },
    { path: "~/Shop" },
    { path: "/other" },
    ...[
      "other/shop",
      "git@github.com:example/shop",
      "https://github.com/example/shop?token=xyz",
      "https://token@github.com/example/shop",
      "https://example.com/example/shop",
      "../shop",
      "example/..",
      "file:///tmp/shop",
    ].map((repository) => ({ path, repository })),
  ]) {
    expect((await tool.checkCall?.(input, ctx))?.ok).toBe(false);
    expect((await tool.execute(input, ctx)).isError).toBe(true);
  }
  expect((await tool.execute(request, { ...ctx, confidential: true })).isError).toBe(true);
  expect((await tool.execute(request, { ...ctx, triggerMessageId: Bun.randomUUIDv7() })).isError).toBe(true);
  expect(calls).toHaveLength(0);
});

test("an unreadable list, existing folder or repository prevents both writes", async () => {
  for (const response of [
    { isError: true, content: "sensitive" },
    ok({ projects: [{ id: "one", title: "Shop", workspaceRoot: path }] }),
    ok({ projects: [{ id: "two", title: "Store", repositoryIdentity: { locator: { remoteUrl } } }] }),
  ]) {
    const { calls, tool } = fake(async () => response);
    const result = await tool.execute(request, ctx);
    expect(result.isError).toBe(true);
    expect(result.content).not.toContain("sensitive");
    expect(calls.map(([name]) => name)).toEqual([list]);
  }
});

test("a folder corrected in an answer supersedes the old path without losing the repository", async () => {
  const { tool, calls } = fake();
  const folder = "/projects/Replacement Shop";
  const [question] = await f.db
    .insert(schema.agentQuestions)
    .values({
      orgId: ctx.orgId,
      channelId: ctx.channelId,
      runId: ctx.runId,
      agentId: ctx.agentId,
      toolUseId: "folder",
      text: "Which folder?",
      status: "answered",
      answer: folder,
      answeredByUserId: f.owner.id,
      answeredAt: new Date(),
      expiresAt: new Date(Date.now() + 60000),
    })
    .returning();
  if (!question) throw new Error("Missing answer");
  try {
    expect((await tool.checkCall?.(request, ctx))?.ok).toBe(false);
    expect((await tool.checkCall?.({ path: "/projects/Replacement", repository }, ctx))?.ok).toBe(false);
    expect(await tool.checkCall?.({ path: folder, repository }, ctx)).toEqual({ ok: true });
    expect(calls).toHaveLength(0);
  } finally {
    await f.db.delete(schema.agentQuestions).where(eq(schema.agentQuestions.id, question.id));
  }
});

test("a failed or mismatched clone is never registered, an uncertain registration is never retried", async () => {
  for (const checkout of [
    null,
    { cwd: "/other", remoteUrl },
    { cwd: path, remoteUrl: "https://github.com/other/project.git" },
    { cwd: path, remoteUrl },
  ]) {
    const { calls, tool } = fake(async (name) => {
      if (name === list) return ok({ projects: [] });
      if (name === clone && checkout) return ok(checkout);
      throw new Error("sensitive");
    });
    const result = await tool.execute(request, ctx);
    expect(result.isError).toBe(true);
    expect(result.content).not.toContain("sensitive");
    expect(result.content).not.toContain(path);
    if (checkout?.cwd === path && checkout.remoteUrl === remoteUrl) {
      expect(result.content).toContain("Cloning succeeded");
      expect(calls.map(([name]) => name)).toEqual([list, clone, register]);
    } else expect(calls.map(([name]) => name)).toEqual([list, clone]);
  }
});
