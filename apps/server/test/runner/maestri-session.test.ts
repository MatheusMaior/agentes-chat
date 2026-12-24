import { expect, test } from "bun:test";
import { maestriSession, supportsMaestri, type WireCall } from "../../runner/maestri-session";
import {
  capabilities,
  claude,
  codex,
  info,
  locked,
  makeStart,
  sessionOf,
  uuid,
  wire,
  workspace,
  workspacePath,
  workspaces,
} from "./maestri-wire-fixture";

test("Wire v1 gates roles and capability flags before any probes or writes", async () => {
  const { call, calls } = wire();
  expect(supportsMaestri(info)).toBe(true);
  expect(supportsMaestri({ ...info, protocolVersion: 2 })).toBe(false);
  for (const cap of capabilities) {
    const unsupported = { ...info, capabilities: capabilities.filter((c) => c !== cap) };
    expect(await maestriSession(makeStart(), call, unsupported)).toEqual({ ok: false, reason: "unsupported" });
  }
  expect(await maestriSession(makeStart(), call, { ...info, role: "guest" })).toEqual({
    ok: false,
    reason: "read_only",
  });
  expect(calls).toEqual([]);
});

test("only unlocked workspaces are eligible and duplicate ids never become a unique match", async () => {
  const { call, calls } = wire();
  expect(await maestriSession({ kind: "projects" }, call, info)).toEqual({
    ok: true,
    projects: [{ id: workspace, name: "Shop", path: "/dev/shop" }],
  });
  await expect(maestriSession({ ...makeStart(), projectId: locked }, call, info)).rejects.toThrow("Unexpected");
  await expect(
    maestriSession({ kind: "projects" }, async () => ({ workspaces: [...workspaces, workspaces[0]] }), info),
  ).rejects.toThrow("Unexpected");
  expect(calls.every((c) => c.method === "GET")).toBe(true);
});

test("each coding task creates an independent floor and terminal without copying or steering the user's workspace", async () => {
  const w = wire();
  w.state.pending = true;
  const task = makeStart();
  const [a, b] = await Promise.all([
    maestriSession(task, w.call, info).then(sessionOf),
    w.start("Investigate the receipts."),
  ]);
  expect(w.floors.size).toBe(2);
  expect(w.terminals.size).toBe(2);
  expect(a.id).not.toBe(b.id);
  expect(a.branch).not.toBe(b.branch);
  const first = w.target(a);
  expect(w.calls.filter((c) => c.path === `${workspacePath}/feed?floor=ground`)).toHaveLength(2);
  expect(w.calls.find((c) => c.path.endsWith("/floors"))?.body).toMatchObject({
    gitIsolation: true,
    copyGround: false,
  });
  expect(w.calls.find((c) => c.body?.floorId === first.terminal.floorId)?.body).toEqual({
    command: "codex",
    floorId: first.terminal.floorId,
    maestroMode: false,
    monitorActivity: true,
    name: "Fix checkout",
    presetId: codex.id,
  });
  expect(w.prompts().find((c) => c.path === `/api/terminals/${a.id}/prompt`)?.body).toEqual({
    clientMessageId: task.requestId,
    text: task.prompt,
  });
  first.chat.entries.push({ id: uuid(), kind: "progress", role: "agent", text: "private steps" });
  expect(await w.read(a)).toMatchObject({ id: a.id, state: "working" });
  expect(JSON.stringify(await w.read(a))).not.toMatch(/private|preview|[Aa]pprove/);
  const stopped = await w.stop(a);
  expect(stopped.state).toBe("stopped");
  expect(first.terminal.isRunning).toBe(false);
  expect((await w.read(b)).state).toBe("working");
  expect(w.calls.filter((c) => c.path.endsWith("/kill")).map((c) => c.path)).toEqual([`/api/terminals/${a.id}/kill`]);
});

test("structured questions can be answered once; a completed follow-up carries the canonical result and PR", async () => {
  const w = wire();
  w.state.git = false;
  const start = await w.start();
  expect(start.branch).toBeUndefined();
  const { chat } = w.target(start);
  const question = {
    id: uuid(),
    role: "agent",
    kind: "final",
    text: "Also test guest checkout?\n1. Yes\n2. No",
    question: {
      prompt: "Also test guest checkout?",
      options: [
        { label: "Yes", recommended: true },
        { label: "No", recommended: false },
      ],
    },
  };
  chat.status = "needsAttention";
  chat.entries.push(question);
  const waiting = await w.read(start);
  expect(waiting).toMatchObject({ state: "waiting", text: question.text });
  const working = await w.reply(waiting);
  expect(working.state).toBe("working");
  expect(w.prompts()).toHaveLength(2);
  await expect(w.reply(waiting)).rejects.toThrow("Unexpected");
  expect((await w.read(working)).text).toBeUndefined();
  const pr = "https://github.com/example/shop/pull/12";
  chat.entries.push({ id: uuid(), role: "agent", kind: "final", text: `Ready: ${pr}` });
  chat.status = "needsAttention";
  expect(await w.read(working)).toMatchObject({ state: "completed", text: `Ready: ${pr}`, prUrl: pr });
  // A stop racing a completed turn must not kill the idle terminal.
  expect((await w.stop(working)).state).toBe("completed");
  expect(w.target(working).terminal.isRunning).toBe(true);
});

test("a native permission request stays in Maestri; no answer, approval or terminal contents cross the boundary", async () => {
  const w = wire();
  const start = await w.start();
  const t = w.target(start);
  t.approval = true;
  t.chat.status = "needsAttention";
  const waiting = await w.read(start);
  expect(waiting).toMatchObject({ state: "waiting", approvalRequired: true });
  expect(waiting.text).toBeUndefined();
  expect(JSON.stringify(waiting)).not.toContain("sensitive");
  await expect(w.reply(start, "Y")).rejects.toThrow("Unexpected");
  expect(w.prompts()).toHaveLength(1);
  t.approval = false;
  expect((await w.read(waiting)).state).toBe("waiting");
  t.chat.turnInterrupted = true;
  expect((await w.read(waiting)).state).toBe("stopped");
});

test("a different slot, terminal, CLI, folder, or person's own turn cannot leak into the task or receive a reply", async () => {
  for (const change of ["conversation", "cli", "floor", "otherUser", "disabled", "terminal"]) {
    const w = wire();
    const session = await w.start();
    const t = w.target(session);
    if (change === "conversation") t.chat.conversationId = uuid();
    if (change === "terminal") t.chat.terminalId = uuid();
    if (change === "floor") t.terminal.floorId = uuid();
    if (change === "cli") t.terminal.agentType = "shell";
    if (change === "disabled") t.chat.enabled = false;
    if (change === "otherUser") t.chat.entries.push({ id: uuid(), role: "user", kind: "message", text: "personal" });
    t.chat.entries.push({ id: uuid(), role: "agent", kind: "final", text: "private" });
    await expect(w.read(session)).rejects.toThrow("Unexpected");
    await expect(w.reply(session)).rejects.toThrow("Unexpected");
    await expect(w.stop(session)).rejects.toThrow("Unexpected");
    expect(w.calls.filter((c) => c.path.endsWith("/kill"))).toHaveLength(0);
    expect(w.prompts()).toHaveLength(1);
  }
});

test("Maestri Box's built-in Codex preset keeps --no-daemon and reports codex as its agent type", async () => {
  const w = wire();
  w.state.presets = [{ ...codex, command: "codex --no-daemon" }, claude, { ...claude, agentType: "open_code" }];
  const session = await w.start();
  expect(w.calls.find((c) => c.path.endsWith("/terminals"))?.body).toMatchObject({
    command: "codex --no-daemon",
    presetId: codex.id,
  });
  expect(await w.read(session)).toMatchObject({ state: "working" });
});

test("the terminal never receives shell, custom or ambiguous commands and a stale permission blocks launch", async () => {
  for (const presets of [
    [],
    [{ ...codex, agentType: "shell" }],
    [{ ...codex, isManager: true }],
    [{ ...codex, command: "codex; echo other" }],
    [{ ...codex, command: "codex --no-daemon; echo other" }],
    [{ ...codex, command: "codex --no-daemon", agentType: "claude_code" }],
    [claude, { ...codex, isDefault: false }],
  ]) {
    const w = wire();
    w.state.presets = presets;
    expect(await maestriSession(makeStart(), w.call, info)).toEqual({ ok: false, reason: "unsupported" });
    expect(w.calls.every((c) => c.method === "GET")).toBe(true);
  }
  const w = wire();
  w.state.initialApproval = true;
  await expect(w.start()).rejects.toThrow("Unexpected");
  expect(w.prompts()).toHaveLength(0);
});

test("a lost prompt response is not replayed; CLI shortcuts are sent as text and control bytes are rejected", async () => {
  const w = wire();
  w.state.dropCorrelation = true;
  const session = await w.start("/exit");
  expect(w.prompts()[0]?.body?.text).toBe("\u200b/exit");
  expect((await w.read(session)).state).toBe("working");
  await expect(w.reply(session, "hello\x1b[1A")).rejects.toThrow("Unexpected");
  w.state.loseAck = true;
  await expect(w.reply(session)).rejects.toThrow("Lost response");
  expect(w.prompts()).toHaveLength(2);
});

test("Box enables chat once and waits through a shell and a transient CLI before delivering the prompt", async () => {
  const w = wire();
  const divider = { role: "agent", kind: "divider", text: "" };
  const pids = [undefined, 100, 101, 101];
  const call: WireCall = async (method, path, body) => {
    if (path.endsWith("/prompt")) expect(pids).toHaveLength(0);
    const reply = await w.call(method, path, body);
    if (method === "PUT") return { ...(reply as object), enabled: false, status: "notRunning", entries: [divider] };
    if (path.endsWith("/chat") && pids.length) return { ...(reply as object), entries: [divider] };
    if (path.endsWith("/processes") && pids.length) {
      const pid = pids.shift();
      return { processes: pid ? [{ name: "codex", pid }] : [] };
    }
    if (path.endsWith("/prompt") || path.endsWith("/kill")) return null;
    return reply;
  };
  const started = sessionOf(await maestriSession(makeStart(), call, info));
  expect(w.calls.filter((c) => c.method === "PUT")).toHaveLength(1);
  expect(w.prompts()).toHaveLength(1);
  expect(sessionOf(await maestriSession({ kind: "stop", session: started }, call, info)).state).toBe("stopped");
});

test("a pre-existing chat or an interrupted turn cannot receive the initial prompt", async () => {
  for (const prior of [
    { hasOlderOnRecord: true },
    { turnInterrupted: true },
    { entries: [{ role: "agent", kind: "divider", text: "Existing history" }] },
    { entries: [{ role: "user", kind: "message", text: "Other work" }] },
  ]) {
    const w = wire();
    const call: WireCall = async (method, path, body) => {
      const reply = await w.call(method, path, body);
      return method === "PUT" ? { ...(reply as object), ...prior } : reply;
    };
    await expect(maestriSession(makeStart(), call, info)).rejects.toThrow("Unexpected");
    expect(w.prompts()).toHaveLength(0);
  }
});

test("a shell or replacement process cannot receive a follow-up or be killed", async () => {
  const w = wire();
  const session = await w.start();
  for (const processes of [[], [{ name: "bash", pid: 101 }], [{ name: "codex", pid: 102 }]]) {
    const call: WireCall = (method, path, body) =>
      path.endsWith("/processes") ? Promise.resolve({ processes }) : w.call(method, path, body);
    await expect(
      maestriSession({ kind: "send", session, requestId: uuid(), prompt: "Continue" }, call, info),
    ).rejects.toThrow("Unexpected");
    await expect(maestriSession({ kind: "stop", session }, call, info)).rejects.toThrow("Unexpected");
  }
  expect(w.prompts()).toHaveLength(1);
  expect(w.calls.some((c) => c.path.endsWith("/kill"))).toBe(false);
});

test("a failed pending clone cannot launch against Ground or an unrelated terminal", async () => {
  const w = wire();
  w.state.pending = true;
  const call: WireCall = async (method, path, body) => {
    const reply = await w.call(method, path, body);
    if (path.endsWith("feed?floor=ground")) {
      return {
        workspace: { id: workspace },
        floors: [{ name: "Ground" }],
        pendingFloors: [{ id: [...w.floors.keys()][0], error: "private folder" }],
      };
    }
    return reply;
  };
  await expect(maestriSession(makeStart(), call, info)).rejects.toThrow("Unexpected");
  expect(w.terminals.size).toBe(0);
  expect(w.prompts()).toHaveLength(0);
});

test("a replaced question blocks an old answer, and a slot switch in flight is never followed by a second send", async () => {
  const w = wire();
  const session = await w.start();
  const { chat } = w.target(session);
  const q = {
    id: uuid(),
    role: "agent",
    kind: "final",
    text: "Run more tests?",
    question: { prompt: "Run more tests?", options: [] },
  };
  chat.entries.push(q);
  chat.status = "needsAttention";
  const waiting = await w.read(session);
  chat.entries.push({ ...q, id: uuid(), text: "Publish?" });
  await expect(w.reply(waiting)).rejects.toThrow("Unexpected");
  expect(w.prompts()).toHaveLength(1);
  const current = await w.read(waiting);
  const racing: WireCall = async (method, path, body) => {
    const result = await w.call(method, path, body);
    if (path.endsWith("/prompt")) chat.conversationId = uuid();
    return result;
  };
  await expect(
    maestriSession({ kind: "send", session: current, requestId: uuid(), prompt: "No, just test." }, racing, info),
  ).rejects.toThrow("Unexpected");
  expect(w.prompts()).toHaveLength(2);
});

test("a restored chat can still correlate its durable entry, with bounded output and the floor's PR", async () => {
  const w = wire();
  const started = await w.start();
  const t = w.target(started);
  const user = t.chat.entries[0];
  if (!user) throw new Error("No prompt");
  delete user.clientMessageId;
  const floor = w.floors.get(t.terminal.floorId);
  if (!floor) throw new Error("No floor");
  floor.pullRequest = { url: "https://github.com/example/shop/pull/4" };
  t.chat.entries.push({ id: uuid(), role: "agent", kind: "final", text: "x".repeat(12000) });
  t.chat.status = "idle";
  const done = await w.read(started);
  expect(done.state).toBe("completed");
  expect(done.prUrl).toBe(floor.pullRequest.url);
  expect(done.text?.length).toBe(8000);
  expect(done.cursor).not.toContain("checkout");
});
