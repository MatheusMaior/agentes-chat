import { expect, test } from "bun:test";
import { codingAppIds, codingApps } from "@agenteschat/providers/coding";
import type { CodingMcpCall, McpCodingAdapter } from "../src/coding/provider";
import { bindCodingMcp, codingAdapters, codingLaunchTools } from "../src/coding/registry";
import { t3Adapter } from "../src/coding/t3";
import { ForbiddenError } from "../src/errors";

test("the registered apps use their declared transports and advertise only their own MCP launch tool", () => {
  for (const id of codingAppIds) {
    const adapter = codingAdapters[id];
    expect(adapter.target).toBe(codingApps[id].target);
    expect(codingLaunchTools.filter((tool) => tool.provider === id)).toEqual(
      adapter.target === "mcp" ? [{ provider: id, name: adapter.actions.start }] : [],
    );
  }
});

const actions = { projects: "folders", start: "open", read: "inspect", send: "message", stop: "cancel" };
const sample: McpCodingAdapter = {
  target: "mcp",
  actions,
  create(call) {
    return {
      async projects() {
        const { content } = await call(actions.projects, {});
        return [{ id: content, name: content }];
      },
      async start({ projectId, prompt }) {
        const { content } = await call(actions.start, { projectId, prompt });
        return { id: content, state: "working" };
      },
      async read({ id }) {
        const { content } = await call(actions.read, { id });
        return { id, state: "completed", text: content };
      },
      async send({ id }, prompt) {
        await call(actions.send, { id, prompt });
        return { id, state: "working" };
      },
      async stop({ id }) {
        await call(actions.stop, { id });
        return { id, state: "stopped" };
      },
    };
  },
};
const allowed = (name: string) => {
  if (name === actions.projects || name === actions.read) return { access: "read", asks: false } as const;
  if (name === actions.send) return { access: "write", asks: false } as const;
  return { access: "approval", asks: true } as const;
};

test("model discovery is optional and requires an unprotected read grant on the same T3 connection", async () => {
  const calls: string[] = [];
  const bind = (grant: ReturnType<Parameters<typeof bindCodingMcp>[2]>) =>
    bindCodingMcp(
      t3Adapter,
      "T3 Code",
      (name) => {
        if (name === "orchestrator_capabilities") return grant;
        const read = name === t3Adapter.actions.projects || name === t3Adapter.actions.read;
        return { access: read ? "read" : "write", asks: false };
      },
      async (name) => {
        calls.push(name);
        return { content: "", isError: false, structuredContent: { providers: [] } };
      },
    );
  expect(bind(null).listModels).toBeUndefined();
  expect(bind({ access: "approval", asks: true }).listModels).toBeUndefined();
  expect(bind({ access: "write", asks: false }).listModels).toBeUndefined();
  expect(bind({ access: "read", asks: true }).listModels).toBeUndefined();
  expect(calls).toEqual([]);
  expect(await bind({ access: "read", asks: false }).listModels?.()).toEqual([]);
  expect(calls).toEqual(["orchestrator_capabilities"]);
});

test("another MCP app runs the five operations using its own tool names, grants and session handle", async () => {
  const calls: [string, Record<string, unknown>][] = [];
  const { provider, asks } = bindCodingMcp(sample, "Demo", allowed, async (name, args) => {
    calls.push([name, args]);
    return { content: name === "folders" ? "Shop" : name === "open" ? "remote-1" : "ok", isError: false };
  });
  expect(asks("start")).toBe(true);
  expect(asks("send")).toBe(false);
  expect(asks("stop")).toBe(true);
  expect(await provider.projects()).toEqual([{ id: "Shop", name: "Shop" }]);
  const session = await provider.start({ title: "Totals", projectId: "Shop", prompt: "Fix", requestId: "1" });
  const result = await provider.read(session);
  expect(result).toEqual({ id: "remote-1", state: "completed", text: "ok" });
  const followup = await provider.send(result, "Check", "2");
  expect(await provider.stop(followup)).toEqual({ id: "remote-1", state: "stopped" });
  expect(calls).toEqual([
    ["folders", {}],
    ["open", { projectId: "Shop", prompt: "Fix" }],
    ["inspect", { id: "remote-1" }],
    ["message", { id: "remote-1", prompt: "Check" }],
    ["cancel", { id: "remote-1" }],
  ]);
});

test("only an adapter that declares project import receives its own granted actions", async () => {
  const calls: string[] = [];
  const call: CodingMcpCall = async (name) => {
    calls.push(name);
    return { content: "", isError: false };
  };
  expect(bindCodingMcp(sample, "Demo", allowed, call).projectImport).toBeUndefined();
  const adapter: McpCodingAdapter = {
    ...sample,
    projectImport: {
      actions: ["add_folder"],
      tool() {
        throw new Error("Binding must not construct the tool");
      },
    },
  };
  const { projectImport } = bindCodingMcp(adapter, "Demo", allowed, call);
  if (!projectImport) throw new Error("Missing registration grant");
  expect(projectImport.canClone).toBe(false);
  expect(projectImport.asks(false)).toBe(true);
  expect(() => projectImport.call("t3_project_create", {})).toThrow(ForbiddenError);
  expect(() => projectImport.call("t3_project_clone", {})).toThrow(ForbiddenError);
  await projectImport.call("add_folder", {});
  expect(calls).toEqual(["add_folder"]);
});

test("an app cannot bind missing or misclassified tools, call unrelated tools or answer an approval while polling", async () => {
  const calls: string[] = [];
  const invoke: CodingMcpCall = async (name) => {
    calls.push(name);
    return { content: "", isError: false };
  };
  const bind = (grant: Parameters<typeof bindCodingMcp>[2]) => bindCodingMcp(sample, "Demo", grant, invoke);
  expect(() => bind((name) => (name === actions.read ? null : allowed(name)))).toThrow(ForbiddenError);
  expect(() => bind((name) => (name === actions.projects ? allowed("open") : allowed(name)))).toThrow(ForbiddenError);
  expect(() => bind((name) => (name === actions.start ? allowed("inspect") : allowed(name)))).toThrow(ForbiddenError);
  let callTool!: CodingMcpCall;
  const bound = bindCodingMcp(
    {
      ...sample,
      question: { name: "question", isReply: (args) => args.confirm === true },
      create(call) {
        callTool = call;
        return sample.create(call);
      },
    },
    "Demo",
    allowed,
    invoke,
  );
  expect(bound.asks("send")).toBe(true);
  await expect(callTool("question", { confirm: false })).rejects.toThrow(ForbiddenError);
  await expect(callTool("outside", {})).rejects.toThrow(ForbiddenError);
  expect(calls).toEqual([]);
  await callTool("question", { confirm: true });
  expect(calls).toEqual(["question"]);
});
