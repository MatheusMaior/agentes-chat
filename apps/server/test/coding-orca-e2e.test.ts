import { afterEach, expect, test } from "bun:test";
import { MACHINE_PROTOCOL_VERSION, type ServerFrame } from "@agenteschat/adapters";
import { and, eq, schema } from "@agenteschat/db";
import type { MessageView } from "@agenteschat/engine";
import { browser, createTestServer, pairComputer, seedOrg, signUp, type TestServer } from "./harness";

let t: TestServer;
afterEach(() => t.close());

const computer = {
  hostname: "box",
  os: "linux",
  arch: "x64",
  version: "0.9.0",
  protocol: MACHINE_PROTOCOL_VERSION,
  workspace: "/srv/agentes",
  exec: true,
};
type Exec = Extract<ServerFrame, { type: "request"; op: "exec" }>;
const repo = { id: "repo_1", displayName: "Store", path: "/src/store" };
const pr = "https://github.com/example/store/pull/12";

/** Only the paired computer is a fake. Nothing is executed on the test host. */
function fakeRunner() {
  const hub = t.engine.machineHub;
  const calls: Exec[] = [];
  const runId = "run_checkout";
  const taskId = "task_checkout";
  let dispatchId = "dispatch_1";
  let answered = false;
  let terminals = 0;
  function respond(command: string) {
    const verb = /^orca-ide '[a-z]+' '([a-z-]+)' /.exec(command)?.[1];
    const succeeded = answered && dispatchId === "dispatch_1";
    switch (verb) {
      case "list":
        return { repos: [repo, { ...repo, id: "repo_2", displayName: "Store Admin", path: "/src/other" }] };
      case "show":
        if (command.includes("'worktree' 'show'"))
          return {
            worktree: {
              id: "repo_1::/src/checkout",
              git: { branch: "refs/heads/fix/checkout", path: "/src/checkout" },
            },
          };
        return { repo };
      case "installed":
        return { agents: [{ id: "codex", default: true }] };
      case "create":
        return { terminal: { handle: `term_${++terminals}` } };
      case "close":
        return {};
      case "worker-start":
        return { runId, dispatchId, state: "ready" };
      case "worker-show":
        return {
          dispatch: { id: dispatchId, runId, taskId },
          worker: { state: "ready", worktreeId: "repo_1::/src/checkout" },
          projection: {
            runId,
            dispatchId,
            outcome: succeeded ? "succeeded" : "in_progress",
            attention: { categories: dispatchId === "dispatch_2" ? ["approval"] : answered ? [] : ["input"] },
          },
        };
      case "inbox":
        return {
          messages: [
            {
              id: answered ? "msg_result" : "msg_question",
              run_id: runId,
              from_handle: `dispatch:${dispatchId}`,
              to_handle: `run:${runId}`,
              type: answered ? "worker_done" : "question",
              sequence: answered ? 3 : 1,
              body: answered ? `Done @dev. ${pr}` : "Which checkout?",
              subject: "Checkout",
              payload: JSON.stringify({ dispatchId, taskId }),
            },
          ],
        };
      case "reply":
        answered = true;
        return { messageId: "msg_reply" };
      case "run-use":
        return { runId };
      case "send":
        dispatchId = "dispatch_2";
        return { runId, dispatchId, state: "ready", followUpOf: "dispatch_1" };
      case "worker-stop":
        return { dispatchId, state: "stopped", alreadySettled: false };
    }
  }
  const reply = (frame: unknown) => hub.message(conn, JSON.stringify(frame));
  const conn = hub.open({
    send(text: string) {
      const frame = JSON.parse(text) as ServerFrame;
      if (frame.type !== "request") return;
      setTimeout(() => {
        let data: unknown = {};
        if (frame.op === "exec") {
          calls.push(frame);
          const result = respond(frame.command);
          data = {
            exitCode: result ? 0 : 1,
            stdout: JSON.stringify({ ok: true, result }),
            stderr: "",
            timedOut: false,
          };
        }
        void reply({ type: "result", id: frame.id, ok: true, data });
      }, 1);
    },
    close() {},
  });
  return {
    calls,
    commands: (verb: string) => calls.filter((c) => c.command.includes(`'${verb}'`)).map((c) => c.command),
    hello: (token: string) => reply({ type: "hello", token, ...computer }),
  };
}

test("Orca from a chat thread: choose a repo, launch, poll, answer, receive PR, follow up and stop", async () => {
  const prompt = "Fix checkout. Run tests and check the git branch. Do not push.";
  type AgentCall = { name: string; input: Record<string, string> };
  let ask: AgentCall | undefined = {
    name: "start_coding_task",
    input: { title: "Fix checkout", message: "I’ll check the order.", prompt, project_id: repo.id },
  };
  let orcaListed = false;
  let projectsRequested = false;
  t = await createTestServer({
    env: { ALLOW_SIGNUP: "true" },
    reply: (req) => {
      const tool = req.tools?.find((tool) => tool.name.startsWith(`${ask?.name}__orca_`));
      if (req.tools?.some((tool) => tool.name.startsWith("start_coding_task__orca_"))) orcaListed = true;
      if (!tool || !ask) return { chunks: ["Delegated."] };
      if (!projectsRequested) {
        const projects = req.tools?.find((t) => t.name.startsWith("coding_projects__orca_"));
        if (!projects) throw new Error("No project list for Orca");
        projectsRequested = true;
        return { chunks: [], toolUses: [{ name: projects.name, input: {} }] };
      }
      const selected = { name: tool.name, input: ask.input };
      ask = undefined;
      return { chunks: [], toolUses: [selected] };
    },
  });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, channelId, agentId } = await seedOrg(owner);
  const api = (path: string, init?: Parameters<typeof owner>[1]) =>
    owner(`/api/app/organizations/${orgId}${path}`, init);
  const paired = await pairComputer(t, api, computer, { name: "Box" });
  const target = await api(`/agents/${agentId}/computer/target`, {
    method: "PUT",
    json: { machineId: paired.machineId },
  });
  expect(target.status).toBe(200);
  const runner = fakeRunner();
  await runner.hello(paired.token);

  const settings = `/agents/${agentId}/coding`;
  const destination = { provider: "orca", connectionId: paired.machineId };
  expect(await (await api(settings)).json()).toMatchObject({
    defaultComputerId: paired.machineId,
    computers: [{ id: paired.machineId, label: "Box" }],
  });
  expect(
    (await api(`${settings}/projects`, { json: { ...destination, connectionId: Bun.randomUUIDv7() } })).status,
  ).toBe(403);
  const path = `/channels/${channelId}/messages`;
  expect((await api(path, { json: { body: "@dev can you explain the checkout issue?" } })).status).toBe(201);
  await t.drain();
  expect(orcaListed).toBe(false);
  expect(runner.calls).toHaveLength(0);
  expect(await (await api(settings)).json()).toMatchObject({ provider: null, hasComputer: true });
  const root = (await (await api(path, { json: { body: "Checkout issue" } })).json()) as { id: string };
  expect(
    (await api(path, { json: { threadId: root.id, body: `@dev use o Orca no projeto Store. ${prompt}` } })).status,
  ).toBe(201);
  await t.drain();
  expect(orcaListed).toBe(true);
  expect(runner.commands("list")).toHaveLength(2);
  const { messages, outbox } = schema;
  const thread = () =>
    t.db
      .select()
      .from(messages)
      .where(and(eq(messages.orgId, orgId), eq(messages.threadId, root.id)));
  const cards = (await thread()).filter((m) => m.meta.codingTask);
  expect(cards).toHaveLength(1);
  expect(cards[0]?.meta.codingTask).not.toHaveProperty("requestId");
  expect(cards[0]?.meta.codingTask).not.toHaveProperty("acknowledged");
  expect(cards[0]?.agentRunId).toBeNull();
  expect(cards[0]?.body).not.toContain("I’ll check the order.");
  const id = (cards[0]?.meta.codingTask as { id: string } | undefined)?.id;
  if (!id) throw new Error("Missing Orca task");
  const task = `/coding-tasks/${id}`;
  const read = async () => (await api(task)).json();
  const act = async (action: string, prompt?: string) => (await api(task, { json: { action, prompt } })).json();
  const poll = async () => {
    // Make both the live poll and obsolete jobs due. Only the current revision may talk to Orca.
    await t.db
      .update(outbox)
      .set({ nextAttemptAt: new Date(0) })
      .where(and(eq(outbox.orgId, orgId), eq(outbox.kind, "coding.poll")));
    await t.drain();
  };

  const listing = async () => (await api(`/channels/${channelId}/coding-tasks`)).json();
  expect(await listing()).toEqual({
    tasks: [
      {
        id,
        agentId,
        threadId: root.id,
        threadState: "open",
        title: "Fix checkout",
        state: "working",
        waitingFor: null,
        project: "Store",
        provider: "orca",
        ci: null,
        prState: null,
        updatedAt: expect.any(String),
      },
    ],
  });
  const first = await read();
  expect(first).toMatchObject({
    id,
    threadId: root.id,
    provider: "orca",
    project: "Store",
    targetLabel: "Box",
    state: "working",
    canControl: true,
  });
  expect(JSON.stringify(first)).not.toMatch(/run_checkout|dispatch_1|term_1|\/src\/store|Run tests/);
  expect(runner.commands("worker-start")).toHaveLength(1);
  expect(runner.commands("worker-start")[0]).toContain("'--repo' 'id:repo_1' '--worktree' 'new-top-level'");
  expect(runner.commands("worker-start")[0]).not.toContain(prompt);
  expect(runner.calls.find((c) => c.orcaInput)?.orcaInput).toBe(prompt);

  await poll();
  expect(await read()).toMatchObject({
    state: "waiting",
    waitingFor: "answer",
    text: "Which checkout?",
    branch: "fix/checkout",
    changes: null,
  });
  expect(await listing()).toMatchObject({ tasks: [{ waitingFor: "answer" }] });
  expect(runner.commands("worker-show")).toHaveLength(1);
  expect(await act("refresh")).toMatchObject({ state: "waiting" });
  expect((await thread()).filter((m) => (m.meta.codingUpdate as { id: string } | undefined)?.id === id)).toHaveLength(
    1,
  );
  expect(await act("send", "New checkout")).toMatchObject({ state: "working", waitingFor: null });
  expect(await listing()).toMatchObject({ tasks: [{ state: "working", waitingFor: null }] });
  expect(runner.commands("reply")[0]).toContain("'--id' 'msg_question' '--from' 'term_1'");
  expect(runner.commands("reply")[0]).not.toContain("New checkout");
  expect((await thread()).filter((m) => m.meta.codingReply)).toMatchObject([
    { authorType: "person", body: "New checkout", meta: { codingReply: { id } } },
  ]);
  await poll();
  expect(await read()).toMatchObject({ state: "completed", prUrl: pr, text: `Done @dev. ${pr}` });
  // Both the question and the final report carry their source in the chat API, even
  // when this discussion contains other messages from the same agent.
  const history = (await (await api(`${path}?threadId=${root.id}`)).json()) as { messages: MessageView[] };
  const updates = history.messages.filter((m) => m.meta.codingUpdate);
  expect(updates).toHaveLength(2);
  expect(updates.flatMap((m) => m.body.split("\n"))).toContain(`Done @\u200bdev. ${pr}`);
  for (const message of updates) {
    expect(message).toMatchObject({
      author: { type: "agent", id: agentId },
      agentRunId: null,
      meta: { readOutside: true },
    });
    expect(message.meta.codingUpdate).toEqual({ id, provider: "orca" });
  }
  expect(JSON.stringify(updates)).not.toMatch(/run_checkout|dispatch_1|term_1|\/src\/store/);
  // This was already a discussion. An ordinary note stays in chat, and an explicit
  // request to the agent can continue the completed job in the same Orca dispatch.
  const note = await api(path, { json: { threadId: root.id, body: "I'll read the PR after lunch." } });
  expect(note.status).toBe(201);
  expect(((await note.json()) as { meta: Record<string, unknown> }).meta.forWork).toBeUndefined();
  await t.drain();
  expect(runner.commands("send")).toHaveLength(0);
  // A reply inside a normal discussion must not retarget its existing task, or start another project over it.
  const attempts: AgentCall[] = [
    { name: "send_coding_message", input: { task_id: id, prompt: "Switch to Store Admin" } },
    { name: "start_coding_task", input: { title: "Store Admin", prompt: "Fix search", project_id: "repo_2" } },
  ];
  for (const next of attempts) {
    ask = next;
    expect(
      (await api(path, { json: { threadId: root.id, body: "@dev corrija a busca no projeto Store Admin" } })).status,
    ).toBe(201);
    await t.drain();
    expect(ask).toBeUndefined();
  }
  expect(runner.commands("send")).toHaveLength(0);
  expect(runner.commands("worker-start")).toHaveLength(1);
  expect((await thread()).filter((m) => m.meta.codingTask)).toHaveLength(1);
  ask = { name: "send_coding_message", input: { task_id: id, prompt: "Check discounts" } };
  const reply = await api(path, { json: { threadId: root.id, body: "@dev can you check discounts too?" } });
  expect(reply.status).toBe(201);
  await t.drain();
  expect(await read()).toMatchObject({ id, state: "working" });
  expect(runner.commands("worker-start")).toHaveLength(1);
  expect(runner.commands("send")).toHaveLength(1);
  expect(runner.commands("send")[0]).not.toContain("Check discounts");
  expect(runner.calls.flatMap((c) => c.orcaInput ?? [])).toEqual([prompt, "New checkout", "Check discounts"]);
  expect(runner.commands("send")[0]).toContain("'--run' 'run_checkout' '--to' 'dispatch:dispatch_1'");
  expect((await thread()).filter((m) => m.meta.codingReply)).toHaveLength(1);
  await poll();
  expect(await read()).toMatchObject({ state: "waiting", waitingFor: "approval", text: null });
  expect(await listing()).toMatchObject({ tasks: [{ state: "waiting", waitingFor: "approval" }] });
  expect(await (await api(`/threads/${root.id}`)).json()).toMatchObject({ needsYou: true, wait: "approval" });
  expect((await api(task, { json: { action: "send", prompt: "Yes" } })).status).toBe(409);
  expect(runner.commands("reply")).toHaveLength(1);
  expect(await act("stop")).toMatchObject({ state: "stopped", waitingFor: null });
  expect(await listing()).toMatchObject({ tasks: [{ state: "stopped", waitingFor: null }] });
  expect(runner.commands("worker-stop")[0]).toContain("'--dispatch' 'dispatch_2'");
  expect(runner.commands("close")).toHaveLength(2);
  expect(runner.calls.every((c) => c.agent?.id === agentId && !c.approved)).toBe(true);

  const count = runner.calls.length;
  await poll();
  expect(await read()).toMatchObject({ state: "stopped" });
  expect(runner.calls).toHaveLength(count);
  expect((await api(settings, { method: "PUT", json: { provider: null } })).status).toBe(200);
  expect(await read()).toMatchObject({ canControl: true });
  expect((await api(`/agents/${agentId}/scopes`, { method: "PUT", json: { scopes: [] } })).status).toBe(200);
  expect(await read()).toMatchObject({ canControl: false });
  expect((await api(task, { json: { action: "send", prompt: "Resume" } })).status).toBe(403);
  expect(runner.calls).toHaveLength(count);
});
