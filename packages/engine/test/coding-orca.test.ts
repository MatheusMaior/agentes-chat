import { expect, test } from "bun:test";
import type { MachineRequest } from "@agenteschat/adapters";
import { orcaProvider } from "../src/coding/orca";
import type { CodingSession } from "../src/coding/provider";
import type { MachineCaller, MachineStatus } from "../src/machine-hub";

const machineId = "computer";
const agent = { id: "agent", handle: "theo" };
const repo = { id: "repo_1", displayName: "Store", path: "/my 'store' /$(printf unsafe)" };
const brief = {
  projectId: repo.id,
  title: "Fix checkout",
  requestId: "req-102030405060",
  prompt: "Check 'totals'.\n--from term_another\n$(printf unsafe)\n`uname`",
};
const opened = { runId: "run_a", dispatchId: "dispatch_b", state: "ready" };
const working: CodingSession = {
  id: opened.runId,
  state: "working",
  cursor: JSON.stringify({ dispatch: opened.dispatchId, owner: "term_1" }),
};
const show = (outcome = "in_progress", categories: string[] = [], worktreeId?: string) => ({
  dispatch: { id: opened.dispatchId, runId: opened.runId, taskId: "task_1", progressNote: "Testing" },
  worker: { state: "ready", worktreeId },
  projection: { dispatchId: opened.dispatchId, runId: opened.runId, outcome, attention: { categories } },
});
const question = {
  run_id: opened.runId,
  from_handle: "dispatch:dispatch_b",
  to_handle: "run:run_a",
  id: "msg_q",
  type: "question",
  subject: "Question",
  body: "Which checkout?",
  sequence: 1,
  payload: JSON.stringify({ taskId: "task_1", dispatchId: opened.dispatchId, options: ["New", "Old"] }),
};
const report = {
  ...question,
  type: "worker_done",
  id: "msg_done",
  sequence: 4,
  from_handle: "term_2",
  payload: JSON.stringify({ taskId: "task_1", dispatchId: opened.dispatchId, outcome: "succeeded" }),
  body: "Fixed. https://github.com/example/store/pull/31",
};

function fixture(...results: unknown[]) {
  const calls: string[] = [];
  const status: MachineStatus = {
    id: machineId,
    orgId: "org",
    name: "Machine",
    online: true,
    execAllowed: true,
    os: "linux",
    protocol: 110,
    executors: {},
  };
  const hub: MachineCaller = {
    status: async () => status,
    call: (async (target: string, request: MachineRequest) => {
      expect(target).toBe(machineId);
      if (request.op !== "exec") throw new Error("Not a CLI invocation");
      expect(request.agent).toEqual(agent);
      expect(request.approved).toBeUndefined();
      expect(request.stream).toBe(false);
      expect(request.command).toContain("--environment local --json");
      calls.push(request.command);
      const data = results.shift();
      if (data instanceof Error) throw data;
      return { exitCode: 0, timedOut: false, stderr: "", stdout: JSON.stringify({ ok: true, result: data }) };
    }) as MachineCaller["call"],
  };
  return { status, calls, app: orcaProvider(hub, machineId, agent) };
}

// Parse the exact runner command with a POSIX shell. Substitute a local recorder for the CLI.
function captured(command: string) {
  const script = `record() { printf '%s\\0' "$@"; cat; }\n${command.replace(/^orca-ide /, "record ")}`;
  const out = Bun.spawnSync(["/bin/sh", "-c", script], { stdin: "ignore" });
  expect(out.exitCode).toBe(0);
  const words = out.stdout.toString().split("\0");
  const input = words.pop();
  return { words, input };
}

test("only local, visible Git repositories, and only on the selected POSIX computer", async () => {
  const { app, calls, status } = fixture({
    repos: [
      repo,
      { ...repo, id: "r2", kind: "folder" },
      { ...repo, id: "r3", hiddenAt: 5 },
      { ...repo, id: "r4", connectionId: "ssh" },
      { ...repo, id: "r5", executionHostId: "runtime:other" },
    ],
  });
  status.os = "darwin";
  expect(await app.projects()).toEqual([{ id: repo.id, name: repo.displayName, path: repo.path }]);
  expect(calls[0]).toStartWith("orca 'repo' 'list'");
  status.os = "windows";
  await expect(app.projects()).rejects.toThrow("Linux or macOS");
  status.os = "linux";
  status.online = false;
  await expect(app.projects()).rejects.toThrow("online");
  expect(calls).toHaveLength(1);
});

const origin = {
  remoteName: "origin",
  canonicalKey: "github.com/example/store",
  remoteUrl: "git@github.com:example/store.git",
};

test("Orca discovery identifies an origin but never treats a fork's upstream as its checkout", async () => {
  const { app, calls } = fixture({
    repos: [
      { ...repo, gitRemoteIdentity: origin },
      { ...repo, id: "fork", path: "/work/fork", gitRemoteIdentity: { ...origin, remoteName: "upstream" } },
      { ...repo, id: "local", path: "/work/local", gitRemoteIdentity: null },
    ],
  });
  expect(await app.projects()).toEqual([
    { id: repo.id, name: repo.displayName, path: repo.path, repository: origin.canonicalKey },
    { id: "fork", name: repo.displayName, path: "/work/fork" },
    { id: "local", name: repo.displayName, path: "/work/local" },
  ]);
  expect(calls).toHaveLength(1);
});

test("an ambiguous local id or checkout path cannot be used to select a project", async () => {
  for (const other of [
    { ...repo, id: "second", path: `${repo.path}/` },
    { ...repo, path: "/work/other" },
  ]) {
    const { app } = fixture({ repos: [repo, other] });
    await expect(app.projects()).rejects.toThrow("Ambiguous Orca repository");
  }
});

test("Orca rechecks the listed checkout before creating a coordinator or starting a worker", async () => {
  const project = { id: repo.id, name: repo.displayName, path: repo.path, repository: origin.canonicalKey };
  const listed = { ...repo, gitRemoteIdentity: origin };
  for (const changed of [
    { ...listed, path: "/work/elsewhere" },
    { ...listed, gitRemoteIdentity: { ...origin, canonicalKey: "github.com/another/store" } },
    { ...listed, gitRemoteIdentity: null },
  ]) {
    const { app, calls } = fixture({ repo: changed });
    await expect(app.start({ ...brief, project })).rejects.toThrow("The Orca repository changed");
    expect(calls).toHaveLength(1);
  }
});

test("a missing or invalid Orca checkout is not a launch target", async () => {
  for (const path of [undefined, "", "other/project", "../other", "/work/../other", "C:\\work\\app"]) {
    const { app, calls } = fixture({ repo: { ...repo, path } });
    await expect(app.start(brief)).rejects.toThrow(/Unexpected Orca response|Choose a local Orca Git repository/);
    expect(calls).toHaveLength(1);
  }
});

const launch = [
  { repo },
  {
    agents: [
      { id: "claude", default: false },
      { id: "codex", default: true },
    ],
  },
  { terminal: { handle: "term_1" } },
];

test("older runners deliver the brief to the worker in a new worktree as literal stdin", async () => {
  const { app, calls } = fixture(...launch, opened);
  const session = await app.start({ ...brief, project: { id: repo.id, name: repo.displayName, path: repo.path } });
  expect(session).toEqual(working);
  expect(calls[2]).toStartWith("orca-ide 'terminal' 'create'");
  expect(captured(calls[2] ?? "").words).toContain(`path:${repo.path}`);
  const { words, input } = captured(calls[3] ?? "");
  expect(words).toEqual([
    "orchestration",
    "worker-start",
    "--from",
    "term_1",
    "--repo",
    "id:repo_1",
    "--worktree",
    "new-top-level",
    "--name",
    "fix-checkout-102030405060",
    "--agent",
    "codex",
    "--spec-file",
    "-",
    "--environment",
    "local",
    "--json",
  ]);
  expect(input).toBe(`${brief.prompt}\n`);
  expect(calls).toHaveLength(4);
});

test("a lost launch receipt never starts another worker and only releases our coordinator", async () => {
  const { app, calls } = fixture(...launch, new Error("Lost reply"), {});
  await expect(app.start(brief)).rejects.toThrow("Lost reply");
  expect(calls.filter((c) => c.includes("worker-start"))).toHaveLength(1);
  expect(calls.at(-1)).toContain("'terminal' 'close' '--terminal' 'term_1'");
});

test("progress, scoped questions, replies to the same worker and a final report with its PR", async () => {
  const input = show("in_progress", ["input"]);
  const mail = { messages: [question, { ...question, sequence: 3, run_id: "other", body: "private" }] };
  const rejected = {
    ...report,
    sequence: 6,
    payload: JSON.stringify({ ...JSON.parse(report.payload), _orcaLifecycleRejection: { code: "already_settled" } }),
    body: "Rejected completion",
  };
  const { app, calls } = fixture(
    show(),
    input,
    mail,
    input,
    mail,
    { messageId: "msg_r" },
    show("succeeded"),
    { messages: [report, rejected, { ...report, sequence: 5, body: "other", payload: "{}" }] },
    {},
  );
  expect(await app.read(working)).toMatchObject({ state: "working", text: "Testing" });
  const waiting = await app.read(working);
  expect(waiting).toMatchObject({ state: "waiting", text: "Which checkout?\n• New\n• Old" });
  expect(calls[2]).toContain("'inbox' '--terminal' 'run:run_a' '--run' 'run_a'");
  const sent = await app.send(waiting, "New", "id");
  expect(sent.state).toBe("working");
  expect(calls[5]).toContain("'reply' '--id' 'msg_q' '--from' 'term_1'");
  const final = await app.read(sent);
  expect(final).toMatchObject({
    state: "completed",
    text: report.body,
    prUrl: "https://github.com/example/store/pull/31",
  });
  expect(calls[8]).toContain("'terminal' 'close' '--terminal' 'term_1'");
});

test("approvals stay in Orca and a stale answer never goes to another question", async () => {
  const input = show("in_progress", ["input"]);
  const { app, calls } = fixture(
    input,
    { messages: [question] },
    input,
    { messages: [{ ...question, id: "msg_new" }] },
    show("in_progress", ["approval", "input"]),
    show("in_progress", ["approval"]),
  );
  await expect(app.send(await app.read(working), "Yes", "id")).rejects.toThrow("Check this request");
  const native = await app.read(working);
  expect(native).toMatchObject({ state: "waiting", approvalRequired: true });
  expect(native.text).toBeUndefined();
  await expect(app.send(native, "Yes", "id")).rejects.toThrow("Check this request");
  expect(calls.some((c) => c.includes("'reply'") || c.includes("'send'"))).toBe(false);
});

test("an input request without its original coordinator stays in Orca", async () => {
  const { app, calls } = fixture(show("in_progress", ["input"]), { messages: [question] });
  const withoutOwner = { ...working, cursor: JSON.stringify({ dispatch: opened.dispatchId }) };
  const native = await app.read(withoutOwner);
  expect(native.state).toBe("waiting");
  expect(native.approvalRequired).toBeUndefined();
  expect(native.text).toBeUndefined();
  expect(calls).toHaveLength(1);
});

test("a follow-up on settled work rebinds the same run and tracks its new dispatch", async () => {
  const { app, calls } = fixture(
    show("failed"),
    { messages: [] },
    {},
    show("failed", [], "repo_1::/worktree"),
    { terminal: { handle: "term_3" } },
    { runId: "run_a" },
    { ...opened, dispatchId: "dispatch_c", followUpOf: opened.dispatchId },
  );
  const failed = await app.read(working);
  expect(failed.state).toBe("failed");
  const retry = await app.send(failed, "Try again", "id");
  expect(retry.id).toBe(working.id);
  expect(JSON.parse(retry.cursor ?? "")).toEqual({ dispatch: "dispatch_c", owner: "term_3" });
  expect(calls[5]).toContain("'run-use' '--id' 'run_a' '--from' 'term_3'");
  expect(calls[6]).toContain("'--to' 'dispatch:dispatch_b'");
});

test("a stop requires the exact worker and a confirmed outcome, and never removes the worktree", async () => {
  const stopped = { dispatchId: opened.dispatchId, state: "stopped", alreadySettled: false };
  const { app, calls } = fixture(show(), { ...stopped, state: "stop_unknown" }, show(), stopped, {});
  await expect(app.stop(working)).rejects.toThrow("confirm");
  expect((await app.stop(working)).state).toBe("stopped");
  expect(calls[3]).toContain("'worker-stop' '--dispatch' 'dispatch_b'");
  expect(calls.at(-1)).toContain("'terminal' 'close' '--terminal' 'term_1'");
  expect(calls.some((c) => c.includes("'rm'"))).toBe(false);
});

test("identity mismatch, claim without a verified outcome and malformed output cannot report completion", async () => {
  const { app, calls } = fixture(show(), show("finished_unverified"), { error: "private reply" });
  await expect(app.stop({ ...working, id: "another" })).rejects.toThrow("Unexpected Orca worker");
  expect(calls).toHaveLength(1);
  const unverified = await app.read(working);
  expect(unverified.state).toBe("waiting");
  expect(unverified.approvalRequired).toBeUndefined();
  expect(unverified.text).toBeUndefined();
  await expect(app.read(working)).rejects.toThrow("Unexpected Orca response");
});

test("Orca reads a branch from the dispatch's own checkout without copying its path or requiring the metadata", async () => {
  const tree = "repo_1::/private/checkout";
  const worker = show("in_progress", [], tree);
  const checkout = { id: tree, git: { branch: "refs/heads/fix/checkout", path: "/private/checkout" } };
  const { app, calls } = fixture(
    worker,
    { worktree: checkout },
    worker,
    { worktree: { ...checkout, id: "someone-else" } },
    worker,
    new Error("worktree missing"),
  );
  const current = await app.read(working);
  expect(current.branch).toBe("fix/checkout");
  expect(JSON.stringify(current)).not.toContain("/private");
  expect(calls[1]).toContain("'worktree' 'show' '--worktree' 'id:repo_1::/private/checkout'");
  expect((await app.read(working)).branch).toBeUndefined();
  expect(await app.read(working)).toMatchObject({ state: "working", text: "Testing" });
});
