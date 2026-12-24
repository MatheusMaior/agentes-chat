import { expect, test } from "bun:test";
import { createHttpApi } from "../src/api/http-client";
import {
  type AgentCoding,
  type CodingTask,
  codingAcknowledged,
  codingIndicator,
  codingLink,
  codingProgressText,
  codingTargets,
  codingTaskId,
  codingTaskView,
  codingThreadLink,
  codingUpdateLabel,
  defaultCodingConnection,
  readyCodingApps,
} from "../src/code/coding";

test("only a confirmed root from the agent replaces the old task card with an ordinary message", () => {
  const root = {
    author: { type: "agent", id: "a" },
    threadId: null,
    meta: { codingTask: { id: "task", acknowledged: true } },
  } as const;
  expect(codingAcknowledged(root)).toBe(true);
  expect(codingAcknowledged({ ...root, author: { type: "person", id: "p" } })).toBe(false);
  expect(codingAcknowledged({ ...root, meta: { codingTask: { id: "task" } } })).toBe(false);
  expect(codingAcknowledged({ ...root, local: "pending" })).toBe(false);
  expect(codingAcknowledged({ ...root, threadId: "shared" })).toBe(false);
});

test("only fresh live progress appears, after the conversation has loaded", () => {
  const status = { state: "working", title: "Fix totals", text: "Checking the cart." } as const;
  expect(codingProgressText(status, undefined)).toBeNull();
  expect(codingProgressText(status, [])).toBe("Checking the cart.");
  expect(codingProgressText(status, [{ body: "Checking the cart.  " }])).toBeNull();
  expect(codingProgressText({ ...status, text: status.title }, [])).toBeNull();
  expect(codingProgressText({ ...status, state: "waiting" }, [])).toBeNull();
  expect(codingProgressText({ ...status, text: "a".repeat(200) }, [])).toHaveLength(110);
});

test("only external updates get an app byline, including older updates with no provider", () => {
  const author = { type: "agent", id: "a" } as const;
  const meta = { readOutside: true, codingUpdate: { id: "task", provider: "t3" } };
  expect(codingUpdateLabel({ author, meta }, "orca")).toBe("T3 Code");
  expect(
    codingUpdateLabel({ author, meta: { ...meta, codingUpdate: { ...meta.codingUpdate, statusOnly: true } } }, "t3"),
  ).toBe("");
  const legacy = { author, meta: { ...meta, codingUpdate: { id: "task" } } };
  expect(codingUpdateLabel(legacy, "orca")).toBe("Orca");
  expect(codingUpdateLabel(legacy)).toBe("");
  expect(codingUpdateLabel({ author, meta: { ...meta, codingUpdate: { id: "task", provider: "unknown" } } })).toBe("");
  expect(codingUpdateLabel({ author, meta: { readOutside: true, codingTask: { id: "task" } } }, "t3")).toBeNull();
  expect(codingUpdateLabel({ author, meta: { codingUpdate: meta.codingUpdate } })).toBeNull();
  expect(codingUpdateLabel({ author: { type: "person", id: "p" }, meta })).toBeNull();
  expect(codingUpdateLabel({ author })).toBeNull();
});

const task: CodingTask = {
  id: "t1",
  provider: "t3",
  project: "shop",
  title: "Fix totals",
  state: "working",
  text: null,
  canControl: true,
  url: "t3-thread://v2/dev/mcp:launch:ab2",
  prUrl: null,
  prState: null,
  ci: null,
  updatedAt: new Date().toISOString(),
};

test("the compact link names one next step and never requests an answer from a reader", () => {
  const question = { ...task, state: "waiting", text: "Guest checkout?" } as const;
  expect(codingThreadLink(question, false)).toBe("threads.view.composer");
  expect(codingThreadLink(question, true)).toBe("coding.openThread");
  expect(codingThreadLink({ ...question, canControl: false }, false)).toBe("coding.openThread");
  expect(codingThreadLink({ ...question, text: null, waitingFor: "approval" }, false)).toBe(
    "work.line.waitingApproval",
  );
  expect(codingThreadLink({ ...question, text: null, waitingFor: "app" }, false)).toBe("coding.openThread");
  expect(codingThreadLink(task, false)).toBe("coding.followThread");
  expect(codingThreadLink({ ...task, state: "completed" }, false)).toBe("coding.viewResult");
  expect(codingThreadLink({ ...task, state: "completed", ci: "failed" }, false)).toBe("coding.ci.failed");
  expect(codingThreadLink(undefined, false)).toBe("coding.openThread");
});

test("the message carries a reference only, and only a link for this app can open it", () => {
  expect(codingTaskId({ codingTask: { id: task.id, canControl: true } })).toBe(task.id);
  for (const invalid of [null, {}, { codingTask: { id: 3 } }, { codingTask: { id: "" } }])
    expect(codingTaskId(invalid)).toBeNull();
  expect(codingTaskView(task).url).toBe("https://app.t3.codes/threads/dev/mcp%3Alaunch%3Aab2");
  expect(codingLink("t3-thread://v2/dev.one/mcp%3Alaunch%3Aabc", "t3")).toBe(
    "https://app.t3.codes/threads/dev%2Eone/mcp%3Alaunch%3Aabc",
  );
  expect(codingLink("https://example.com/shop/pr/2")).toBe("https://example.com/shop/pr/2");
  for (const invalid of [
    "javascript:alert(1)",
    "file:///a",
    "https://user:pass@example.com",
    "t3-thread://v2/foo/a?b=1",
    "t3-thread://v2/../a",
    "t3-thread://v2/foo/.",
    `t3-thread://v2/foo/${"a".repeat(2048)}`,
    "t3-thread://open/secret",
  ])
    expect(codingLink(invalid, "t3")).toBeNull();
  expect(codingLink(task.url, "orca")).toBeNull();
  expect(codingLink(task.url)).toBeNull();
});

test("control and polling follow the current state and the reader's access", () => {
  expect(codingTaskView(task)).toMatchObject({ canStop: true, canSend: true, refresh: true });
  expect(codingTaskView(task, true)).toMatchObject({ canStop: false, canSend: false, refresh: false });
  expect(codingTaskView({ ...task, canControl: false })).toMatchObject({
    canStop: false,
    canSend: false,
    refresh: false,
  });
  expect(codingTaskView({ ...task, state: "starting" })).toMatchObject({ canStop: false, canSend: false });
  expect(codingTaskView({ ...task, state: "disconnected" })).toMatchObject({
    canStop: true,
    canSend: false,
    refresh: true,
  });
  expect(codingTaskView({ ...task, state: "waiting", text: "Which branch?" }).canSend).toBe(true);
  expect(codingTaskView({ ...task, state: "waiting" }).canSend).toBe(false);
  expect(codingTaskView({ ...task, state: "stopped" })).toMatchObject({
    canStop: false,
    canSend: true,
    interval: false,
  });
  expect(codingTaskView({ ...task, state: "completed", prState: "open" }).interval).toBeGreaterThan(0);
  expect(codingTaskView({ ...task, state: "completed", prState: "merged" }).interval).toBe(false);
});

test("an answer, a native review and a confirmed approval have distinct labels and controls", () => {
  const ask = { ...task, state: "waiting", text: "Which browser?" } as const;
  expect(codingIndicator(ask)).toMatchObject({ kind: "answer", key: "threads.status.needsYou" });
  expect(codingIndicator(ask, true).key).toBe("coding.waiting");
  expect(codingIndicator({ ...ask, canControl: false }).key).toBe("coding.waiting");
  expect(codingIndicator({ ...ask, text: null })).toMatchObject({ kind: "app", key: "coding.reviewInApp" });
  expect(codingIndicator({ ...ask, waitingFor: "app" }, true).key).toBe("coding.inApp");
  expect(codingIndicator({ state: "waiting", waitingFor: "answer" }).kind).toBe("answer");
  const approval = { ...ask, waitingFor: "approval" } as const;
  expect(codingIndicator(approval)).toMatchObject({ kind: "approval", tone: "attention" });
  expect(codingTaskView(approval).canSend).toBe(false);
  expect(codingTaskView({ ...ask, text: " " }).canSend).toBe(false);
});

test("in-progress turns outrank earlier PRs and completed turns report the latest checks", () => {
  const pull = { ...task, prState: "open", ci: "failed" } as const;
  expect(codingIndicator(pull)).toMatchObject({ kind: "working", tone: "active" });
  const done = { ...pull, state: "completed" } as const;
  expect(codingIndicator(done)).toMatchObject({ kind: "ciFailed", tone: "danger" });
  expect(codingIndicator({ ...done, ci: "pending" }).kind).toBe("ciPending");
  expect(codingIndicator({ ...done, ci: "passed" }).kind).toBe("prOpen");
  expect(codingIndicator({ ...done, prState: "merged" }).kind).toBe("prMerged");
  expect(codingIndicator({ ...done, prState: "closed" }).kind).toBe("prClosed");
  expect(codingIndicator({ state: "completed" }).tone).toBe("success");
  expect(codingIndicator({ state: "stopped" }).tone).toBe("muted");
  expect(codingIndicator({ state: "disconnected" }).tone).toBe("danger");
});

test("task reads, replies and setup use the current workspace, agent and connection", async () => {
  const seen: string[] = [];
  const tasks = [{ id: "t1", agentId: "a", threadId: "thread" }];
  const api = createHttpApi({
    fetch: async (url: string, init: RequestInit) => {
      seen.push(`${init.method} ${url} ${init.body ?? ""}`.trim());
      if (url.endsWith("/coding-tasks")) return Response.json({ tasks });
      return Response.json(url.endsWith("/projects") ? { projects: [{ id: "p", name: "shop" }] } : task);
    },
  });
  expect(await api.code.conversationTasks("o", "c/1")).toEqual(tasks);
  await api.code.task("o", "t/1");
  await api.code.act("o", "t/1", { action: "send", prompt: "Go" });
  await api.code.agentCoding("o", "a");
  expect(await api.code.projects("o", "a", { provider: "t3", connectionId: "c" })).toEqual([{ id: "p", name: "shop" }]);
  await api.code.setAgentCoding("o", "a", { provider: "t3", connectionId: "c", projectId: "p" });
  const root = "/api/app/organizations/o";
  expect(seen).toEqual([
    `GET ${root}/channels/c%2F1/coding-tasks`,
    `GET ${root}/coding-tasks/t%2F1`,
    `POST ${root}/coding-tasks/t%2F1 {"action":"send","prompt":"Go"}`,
    `GET ${root}/agents/a/coding`,
    `POST ${root}/agents/a/coding/projects {"provider":"t3","connectionId":"c"}`,
    `PUT ${root}/agents/a/coding {"provider":"t3","connectionId":"c","projectId":"p"}`,
  ]);
});

test("Maestri pairs once in the workspace, keeps the code in the body and forgets the link by its own id", async () => {
  const devices = { computers: [{ id: "studio", label: "Studio" }], links: [] };
  const input = { machineId: "studio", code: "023456", port: 7434, host: "100.65.0.42", securityKey: "ab".repeat(32) };
  const seen: unknown[] = [];
  const api = createHttpApi({
    fetch: async (url: string, init: RequestInit) => {
      seen.push([init.method, url, init.body ? JSON.parse(String(init.body)) : null]);
      return init.method === "GET" ? Response.json(devices) : new Response(null, { status: 204 });
    },
  });
  expect(await api.code.maestri("w/1")).toEqual(devices);
  await api.code.pairMaestri("w/1", input);
  await api.code.forgetMaestri("w/1", "link/1");
  const path = "/api/app/organizations/w%2F1/maestri";
  expect(seen).toEqual([
    ["GET", path, null],
    ["POST", path, input],
    ["DELETE", `${path}/link%2F1`, null],
  ]);
});

test("the editor offers only matching connections, keeps older T3 settings and separates computers", () => {
  const saved: AgentCoding = {
    provider: null,
    projectId: null,
    connectionId: null,
    hasComputer: true,
    defaultComputerId: "laptop",
    computers: [{ id: "laptop", label: "Laptop" }],
    connections: [
      { id: "t3", label: "Code", providers: ["t3"] },
      { id: "other", label: "Unrelated", providers: [] },
      { id: "old", label: "Old settings" },
    ],
  };
  expect(codingTargets(saved, "t3").map((target) => target.id)).toEqual(["t3", "old"]);
  expect(codingTargets(saved, "orca")).toEqual(saved.computers);
  expect(codingTargets(saved, "maestri")).toEqual([]);
  expect(defaultCodingConnection(saved, "t3")).toBeNull();
  expect(defaultCodingConnection(saved, "orca")).toBe("laptop");
  expect(defaultCodingConnection(saved, "maestri")).toBeNull();
  expect(readyCodingApps(saved)).toEqual(["t3"]);
  const link = { provider: "maestri", id: "link", label: "Laptop" } as const;
  const paired: AgentCoding = {
    ...saved,
    pairings: [link, { provider: "orca", id: "other", label: "Another app" }],
  };
  expect(codingTargets(paired, "maestri")).toEqual([link]);
  expect(defaultCodingConnection(paired, "maestri")).toBe("link");
  expect(readyCodingApps(paired)).toEqual(["t3", "maestri"]);
  expect(codingTargets(paired, "orca")).toEqual(saved.computers);
  expect(defaultCodingConnection({ ...paired, pairings: [link, { ...link, id: "second" }] }, "maestri")).toBeNull();
  expect(defaultCodingConnection({ ...paired, computers: [] }, "orca")).toBeNull();
  expect(codingTargets(saved, null)).toEqual([]);
  // A newer server can return a provider that this version of the app does not know yet.
  const unknown = "new-editor" as AgentCoding["provider"];
  expect(codingTargets(paired, unknown)).toEqual([]);
  expect(defaultCodingConnection(paired, unknown)).toBeNull();
});
