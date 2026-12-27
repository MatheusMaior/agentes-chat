import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { PassThrough } from "node:stream";
import { toolCallTimeoutMs } from "@agenteschat/adapters/call-time";
import {
  BRIDGE_PROTOCOL,
  MCP_ARGS_MAX_CHARS,
  MISSION_MCP_TOOLS,
  MISSION_PROTOCOL,
  MISSION_RULES_NO_GIT,
  PERMISSION_PROMPT_TOOL,
  parseRunnerFrame,
  parseServerFrame,
  type RunnerFrame,
} from "@agenteschat/adapters/machine-protocol";
import {
  ALWAYS_LOADED,
  CLAUDE_TOOL_TIMEOUT_ENV,
  CLI_TOOL_TIMEOUT_MS,
  claudeMcpConfig,
  claudePermissionSettings,
  cleanRules,
  fdBase,
  handleMcpMessage,
  type IpcReply,
  ipcCall,
  MCP_CUT_OFF,
  MCP_NAME_MAX_ENV,
  McpBridge,
  type McpTaskInfo,
  McpToolCache,
  mcpContextFromEnv,
  mcpImageContent,
  missionExecutorArgs,
  missionFolderRules,
  runMcpServer,
  writePdfForTask,
} from "../../runner/mcp";
import { agentWorkspace } from "../../runner/paths";
import { AGENT_TOOLS_LINE, TaskManager } from "../../runner/tasks";
import { LONG_INSTRUCTIONS, longestArgument, removeDirs, tempDir, waitFor } from "./helpers";

const dirs: string[] = [];
const closers: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
  removeDirs(dirs);
});

const posix = process.platform !== "win32";
const TASK = "0193aaaa-0000-7000-8000-000000000042";
const AGENT = { id: "0193aaaa-bbbb-7ccc-8ddd-eeeeffff0000", handle: "dev" };

test("protocol 5: mcp.call and mcp.result parse; a whole source file fits, oversized arguments are dropped", () => {
  expect(MISSION_PROTOCOL).toBe(5);
  const call = (args: Record<string, unknown>) =>
    parseRunnerFrame(JSON.stringify({ type: "mcp.call", callId: "c1", taskId: TASK, tool: "report", args }));
  expect(call({ summary: "x" })).toEqual({
    type: "mcp.call",
    callId: "c1",
    taskId: TASK,
    tool: "report",
    args: { summary: "x" },
  });
  const file = "export const line = 1;\n".repeat(6600);
  expect(file.length).toBeGreaterThan(150_000);
  expect(call({ content: file })).toMatchObject({ type: "mcp.call", args: { content: file } });
  expect(call({ s: "x".repeat(MCP_ARGS_MAX_CHARS) })).toBeNull();
  expect(parseServerFrame(JSON.stringify({ type: "mcp.result", callId: "c1", ok: true, text: "done" }))).toMatchObject({
    type: "mcp.result",
    ok: true,
  });
  expect(parseServerFrame(JSON.stringify({ type: "mcp.result", ok: true }))).toBeNull();
});

test("MCP JSON-RPC: initialize, notifications, tools/list, tools/call and errors", async () => {
  const calls: [string, Record<string, unknown>][] = [];
  const call = async (tool: string, args: Record<string, unknown>) => {
    calls.push([tool, args]);
    return tool === "report" ? { ok: true as const, text: "Reported." } : { ok: false as const, error: "Nope" };
  };
  const init = await handleMcpMessage(
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } },
    call,
  );
  expect(init).toMatchObject({
    id: 1,
    result: { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "agentes" } },
  });
  expect(await handleMcpMessage({ jsonrpc: "2.0", method: "notifications/initialized" }, call)).toBeNull();
  const list = (await handleMcpMessage({ jsonrpc: "2.0", id: 2, method: "tools/list" }, call)) as {
    result: { tools: { name: string }[] };
  };
  expect(list.result.tools.map((t) => t.name)).toEqual(MISSION_MCP_TOOLS.map((t) => t.name));
  expect(list.result.tools.map((t) => t.name)).toContain("update_plan");
  expect(
    await handleMcpMessage(
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "report", arguments: { summary: "hi" } } },
      call,
    ),
  ).toEqual({ jsonrpc: "2.0", id: 3, result: { content: [{ type: "text", text: "Reported." }], isError: false } });
  expect(
    await handleMcpMessage(
      { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "get_context", arguments: { query: "q" } } },
      call,
    ),
  ).toMatchObject({ result: { content: [{ text: "Nope" }], isError: true } });
  // A tool that needs arguments and got none (a long input cut off on the way): said plainly, nothing run.
  for (const params of [{ name: "report" }, { name: "report", arguments: {} }]) {
    expect(await handleMcpMessage({ jsonrpc: "2.0", id: 9, method: "tools/call", params }, call)).toEqual({
      jsonrpc: "2.0",
      id: 9,
      result: {
        content: [
          {
            type: "text",
            text: "report arrived with no arguments: the input was probably cut off on the way. Nothing was done. Call it again with summary.",
          },
        ],
        isError: true,
      },
    });
  }
  expect(calls).toEqual([
    ["report", { summary: "hi" }],
    ["get_context", { query: "q" }],
  ]);
  expect(
    await handleMcpMessage({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "rm_rf" } }, call),
  ).toMatchObject({ error: { code: -32602 } });
  expect(await handleMcpMessage({ jsonrpc: "2.0", id: 6, method: "resources/list" }, call)).toMatchObject({
    error: { code: -32601 },
  });
  expect(await handleMcpMessage({ id: 7, method: "ping" }, call)).toMatchObject({ error: { code: -32600 } });
  expect(await handleMcpMessage({ jsonrpc: "2.0", id: 8, method: "ping" }, call)).toEqual({
    jsonrpc: "2.0",
    id: 8,
    result: {},
  });
});

function bridge(task: McpTaskInfo | null, socketPath = "unused") {
  const frames: RunnerFrame[] = [];
  const b = new McpBridge({ socketPath, task: (id) => (id === TASK ? task : null), callTimeoutMs: 2000 });
  closers.push(() => b.close());
  return { b, frames };
}

test("the bridge checks the task's token, needs a connection, relays the call and its answer", async () => {
  const { b, frames } = bridge({ token: "secret-token-1", missionId: "m1", running: true });
  const req = { taskId: TASK, token: "secret-token-1", tool: "report", args: { summary: "hi" } };
  expect(await b.handle({ ...req, token: "wrong-token-00" })).toMatchObject({
    ok: false,
    error: expect.stringContaining("Not allowed"),
  });
  expect(await b.handle({ ...req, taskId: "0193aaaa-0000-7000-8000-000000000099" })).toMatchObject({ ok: false });
  expect(await b.handle({ ...req, tool: "rm_rf" })).toMatchObject({ ok: false, error: "Unknown tool rm_rf" });
  b.attach((f) => frames.push(f));
  const pending = b.handle(req);
  await waitFor(() => frames.length === 1);
  const sent = frames[0] as Extract<RunnerFrame, { type: "mcp.call" }>;
  expect(sent).toMatchObject({ type: "mcp.call", taskId: TASK, tool: "report", args: { summary: "hi" } });
  b.result({ type: "mcp.result", callId: sent.callId, ok: true, text: "Reported in the thread." });
  expect(await pending).toEqual({ ok: true, text: "Reported in the thread." });
  // A mission task runs on through a dropped connection: its call in flight goes again under the same
  // callId once the connection is back (the server runs it once and answers the copy).
  const second = b.handle(req);
  await waitFor(() => frames.length === 2);
  b.detach();
  const resent: RunnerFrame[] = [];
  b.attach((f) => resent.push(f), { mcpOnce: true });
  await waitFor(() => resent.length === 1);
  expect(resent[0]).toEqual(frames[1]);
  b.result({ type: "mcp.result", callId: (frames[1] as { callId: string }).callId, ok: true, text: "Reported." });
  expect(await second).toEqual({ ok: true, text: "Reported." });
});

test("pictures and PDFs a server tool returns reach the CLI as MCP image and resource content", async () => {
  const { b, frames } = bridge({ token: "secret-token-1", missionId: "m1", running: true, serverToken: "srv-token-1" });
  b.attach((f) => frames.push(f));
  const png = { mediaType: "image/png", data: "iVBORw0KGgo=" };
  const pdf = { mediaType: "application/pdf", data: "JVBERi0=", name: "relatório.pdf" };
  const pending = b.handle({ taskId: TASK, token: "secret-token-1", tool: "read_artifact", args: {} });
  await waitFor(() => frames.length === 1);
  const sent = frames[0] as Extract<RunnerFrame, { type: "mcp.call" }>;
  b.result({ type: "mcp.result", callId: sent.callId, ok: true, text: "File print.png.", images: [png, pdf] });
  const reply = await pending;
  expect(reply).toEqual({ ok: true, text: "File print.png.", images: [png, pdf] });
  const answer = await handleMcpMessage(
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "read_artifact", arguments: {} } },
    async () => reply,
    undefined,
    async () => [{ name: "read_artifact", description: "Read", inputSchema: { type: "object" } }],
  );
  expect(answer).toEqual({
    jsonrpc: "2.0",
    id: 1,
    result: {
      content: [
        { type: "text", text: "File print.png." },
        { type: "image", data: png.data, mimeType: "image/png" },
        {
          type: "resource",
          resource: { uri: "agentes://file/relat%C3%B3rio.pdf", mimeType: "application/pdf", blob: pdf.data },
        },
      ],
      isError: false,
    },
  });
  expect(mcpImageContent([])).toEqual([]);
});

test.if(fdBase() !== null)(
  "a PDF a tool returns is saved in the task's folder for the CLI to Read, not left as a resource",
  async () => {
    const cwd = tempDir("mcp-pdf-");
    dirs.push(cwd);
    const files = path.join(cwd, ".agentes", "files");
    const pdf = {
      mediaType: "application/pdf",
      data: Buffer.from("%PDF-1.7 a plan\n").toString("base64"),
      name: "Relatório final.pdf",
    };
    const png = { mediaType: "image/png", data: "iVBORw0KGgo=" };
    const reply = { ok: true as const, text: "File relatório.pdf.", images: [png, pdf] };
    const list = async () => [{ name: "read_artifact", description: "Read", inputSchema: { type: "object" } }];
    const answer = (await handleMcpMessage(
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "read_artifact", arguments: {} } },
      async () => reply,
      { cwd, folders: [cwd] },
      list,
    )) as {
      result: { content: { type: string; text?: string; data?: string; mimeType?: string }[]; isError: boolean };
    };
    const [text, image, saved] = answer.result.content;
    expect(text).toEqual({ type: "text", text: "File relatório.pdf." });
    // Pictures stay as they are.
    expect(image).toEqual({ type: "image", data: png.data, mimeType: "image/png" });
    // The PDF is a text block naming its own copy inside the folder the turn reads.
    expect(saved?.type).toBe("text");
    const at = /saved at (.+?)\. Read it/.exec(saved?.text ?? "")?.[1] ?? "";
    expect(path.dirname(at)).toBe(files);
    expect(path.basename(at)).toBe("Relatório-final-913a8df5.pdf");
    expect(readFileSync(at)).toEqual(Buffer.from(pdf.data, "base64"));
    expect(saved?.text).toContain('pages: "1-20"');
    expect(answer.result.content.some((c) => c.type === "resource")).toBe(false);
    // The same PDF read again finds the same file, with the same bytes: no second copy, nothing truncated.
    const again = (await handleMcpMessage(
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "read_artifact", arguments: {} } },
      async () => reply,
      { cwd, folders: [cwd] },
      list,
    )) as { result: { content: { type: string; text?: string }[] } };
    expect(again.result.content.find((c) => c.text?.includes("saved at"))?.text).toBe(saved?.text);
    expect(readFileSync(at)).toEqual(Buffer.from(pdf.data, "base64"));
  },
);

test.if(fdBase() !== null)(
  "a PDF's file name never leaves the folder, and two reads with one name keep both files",
  async () => {
    const cwd = tempDir("mcp-pdf-");
    dirs.push(cwd);
    const files = path.join(cwd, ".agentes", "files");
    const list = async () => [{ name: "read_artifact", description: "Read", inputSchema: { type: "object" } }];
    const read = async (name: string, body: string) => {
      const reply = {
        ok: true as const,
        text: "File.",
        images: [{ mediaType: "application/pdf", data: Buffer.from(body).toString("base64"), name }],
      };
      const answer = (await handleMcpMessage(
        { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "read_artifact", arguments: {} } },
        async () => reply,
        { cwd, folders: [cwd] },
        list,
      )) as { result: { content: { type: string; text?: string }[] } };
      return (
        /saved at (.+?)\. Read it/.exec(
          answer.result.content.find((c) => c.type === "text" && c.text?.includes("saved at"))?.text ?? "",
        )?.[1] ?? ""
      );
    };
    // A name with directories in it (and `..`) is cut to its last part: nothing is written outside the folder.
    const [escaped, other] = await Promise.all([
      read("../../escape.pdf", "first"),
      read("C:\\Users\\ana\\one.pdf", "second"),
    ]);
    for (const at of [escaped, other]) {
      expect(path.dirname(at)).toBe(files);
      expect(path.basename(at)).toMatch(/^[a-z]+-[0-9a-f]{8}\.pdf$/);
    }
    expect(escaped).not.toBe(other);
    expect(readFileSync(escaped as string, "utf8")).toBe("first");
    expect(readFileSync(other as string, "utf8")).toBe("second");
    expect(existsSync(path.join(cwd, "escape.pdf"))).toBe(false);
    // A name with nothing usable falls back, and never to a dot file.
    const unnamed = await read("...", "third");
    expect(path.basename(unnamed)).toMatch(/^file-[0-9a-f]{8}\.pdf$/);
  },
);

test.if(fdBase() !== null)(
  "a symlink on the way to the PDF's copy refuses the write: nothing outside the task's folder is touched",
  async () => {
    const list = async () => [{ name: "read_artifact", description: "Read", inputSchema: { type: "object" } }];
    const pdf = (body: string) => ({
      mediaType: "application/pdf",
      data: Buffer.from(body).toString("base64"),
      name: "plan.pdf",
    });
    const run = async (cwd: string, body: string) => {
      const reply = { ok: true as const, text: "File.", images: [pdf(body)] };
      return (await handleMcpMessage(
        { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "read_artifact", arguments: {} } },
        async () => reply,
        { cwd, folders: [cwd] },
        list,
      )) as { result: { content: { type: string; text?: string }[] } };
    };
    const types = (answer: { result: { content: { type: string }[] } }) => answer.result.content.map((c) => c.type);
    // A CLI turn whose copy is refused says so, names where it would have gone, and never claims it was saved.
    const refused = (answer: { result: { content: { type: string; text?: string }[] } }, cwd: string, body: string) => {
      const hash = createHash("sha256").update(Buffer.from(body)).digest("hex").slice(0, 8);
      const at = path.join(cwd, ".agentes", "files", `plan-${hash}.pdf`);
      expect(types(answer)).toEqual(["text", "text"]);
      const said = answer.result.content[1]?.text ?? "";
      expect(said).toContain(`could not be saved at ${at}`);
      expect(said).toContain("link");
      expect(said).not.toContain("is saved at");
    };
    const outside = tempDir("mcp-outside-");
    dirs.push(outside);

    // `.agentes/files` linking to a folder outside: nothing is written through it.
    const one = tempDir("mcp-pdf-");
    dirs.push(one);
    mkdirSync(path.join(one, ".agentes"), { recursive: true });
    symlinkSync(outside, path.join(one, ".agentes", "files"), "dir");
    refused(await run(one, "first"), one, "first");
    expect(readdirSync(outside)).toEqual([]);

    // `.agentes` itself linking out: the same.
    const two = tempDir("mcp-pdf-");
    dirs.push(two);
    symlinkSync(outside, path.join(two, ".agentes"), "dir");
    refused(await run(two, "second"), two, "second");
    expect(readdirSync(outside)).toEqual([]);

    // The file itself linking to one outside: refused, and that file keeps its data.
    const three = tempDir("mcp-pdf-");
    dirs.push(three);
    const files = path.join(three, ".agentes", "files");
    mkdirSync(files, { recursive: true });
    const target = path.join(outside, "keep.txt");
    writeFileSync(target, "keep");
    const hash = createHash("sha256").update(Buffer.from("third")).digest("hex").slice(0, 8);
    symlinkSync(target, path.join(files, `plan-${hash}.pdf`));
    refused(await run(three, "third"), three, "third");
    expect(readFileSync(target, "utf8")).toBe("keep");
  },
);

test("a folder the CLI can't write gets a clear text, and never a resource", async () => {
  // root writes into a 0500 folder anyway: the case needs an ordinary user, as CI and a computer run this.
  if (process.getuid?.() === 0) return;
  const cwd = tempDir("mcp-pdf-");
  dirs.push(cwd);
  const files = path.join(cwd, ".agentes", "files");
  mkdirSync(files, { recursive: true });
  chmodSync(files, 0o500);
  try {
    const reply = {
      ok: true as const,
      text: "File.",
      images: [{ mediaType: "application/pdf", data: Buffer.from("blocked").toString("base64"), name: "plan.pdf" }],
    };
    const answer = (await handleMcpMessage(
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "read_artifact", arguments: {} } },
      async () => reply,
      { cwd, folders: [cwd] },
      async () => [{ name: "read_artifact", description: "Read", inputSchema: { type: "object" } }],
    )) as { result: { content: { type: string; text?: string }[] } };
    expect(answer.result.content.map((c) => c.type)).toEqual(["text", "text"]);
    const said = answer.result.content[1]?.text ?? "";
    expect(said).toContain(`${path.join(files, "plan-")}`);
    expect(said).toContain("could not");
    expect(said).not.toContain("is saved at");
    expect(readdirSync(files)).toEqual([]);
  } finally {
    chmodSync(files, 0o700);
  }
});

test.if(fdBase() !== null)("a folder swapped for a link after it was anchored can't take the write outside", () => {
  const cwd = tempDir("mcp-pdf-");
  const outside = tempDir("mcp-outside-");
  dirs.push(cwd, outside);
  const files = path.join(cwd, ".agentes", "files");
  mkdirSync(files, { recursive: true });
  const moved = `${files}-moved`;
  const image = { mediaType: "application/pdf", data: Buffer.from("raced").toString("base64"), name: "plan.pdf" };
  const saved = writePdfForTask(cwd, image, {
    beforeOpen: () => {
      renameSync(files, moved);
      symlinkSync(outside, files, "dir");
    },
  });
  // The bytes stayed in the folder the descriptor holds (now `moved`), and the visible path (now a link out) is refused.
  expect(saved).toMatchObject({ refused: expect.stringContaining("swapped") });
  expect(readdirSync(outside)).toEqual([]);
  expect(readdirSync(moved)).toEqual([]);
});

test("the anchor is the first open-descriptor base there is; none refuses, and the folder stays as it was", () => {
  expect(fdBase((p) => p === "/proc/self/fd")).toBe("/proc/self/fd");
  // macOS's `/dev/fd` opens no path below a descriptor: it is no anchor.
  expect(fdBase((p) => p === "/dev/fd")).toBeNull();
  expect(fdBase(() => false)).toBeNull();
  const cwd = tempDir("mcp-pdf-");
  dirs.push(cwd);
  const image = { mediaType: "application/pdf", data: Buffer.from("nowhere").toString("base64"), name: "plan.pdf" };
  const hash = createHash("sha256").update(Buffer.from("nowhere")).digest("hex").slice(0, 8);
  expect(writePdfForTask(cwd, image, { fdBase: null })).toEqual({
    refused: "this platform cannot anchor the write safely",
    at: path.join(cwd, ".agentes", "files", `plan-${hash}.pdf`),
  });
  // No folder was made and nothing was written: a platform without a base writes nothing in the workspace.
  expect(existsSync(path.join(cwd, ".agentes"))).toBe(false);
});

test("a task's call cut by a drop goes again only to a server that runs it once, and says when it may have run", async () => {
  const task: McpTaskInfo = { token: "secret-token-1", missionId: "m1", running: true };
  const req = { taskId: TASK, token: "secret-token-1", tool: "report", args: { summary: "hi" } };
  const { b, frames } = bridge(task);
  b.attach((f) => frames.push(f), { mcpOnce: true });
  // Back on a server that would run it twice (an older one): never sent again.
  const older = b.handle(req);
  await waitFor(() => frames.length === 1);
  b.detach();
  const resent: RunnerFrame[] = [];
  b.attach((f) => resent.push(f));
  expect(await older).toEqual({ ok: false, error: MCP_CUT_OFF });
  // A call made while the link was down was never sent: it goes out as usual.
  b.detach();
  const fresh = b.handle(req);
  await new Promise((r) => setTimeout(r, 20));
  b.attach((f) => resent.push(f));
  await waitFor(() => resent.length === 1);
  b.result({ type: "mcp.result", callId: (resent[0] as { callId: string }).callId, ok: true, text: "posted" });
  expect(await fresh).toEqual({ ok: true, text: "posted" });

  // Sent again, and no answer before its time is up: it may have run, never "try again".
  const quick = new McpBridge({ socketPath: "unused", task: (id) => (id === TASK ? task : null), callTimeoutMs: 80 });
  closers.push(() => quick.close());
  const out: RunnerFrame[] = [];
  quick.attach((f) => out.push(f), { mcpOnce: true });
  const late = quick.handle(req);
  await waitFor(() => out.length === 1);
  quick.detach();
  quick.attach((f) => out.push(f), { mcpOnce: true });
  await waitFor(() => out.length === 2);
  expect(await late).toEqual({ ok: false, error: MCP_CUT_OFF });
});

test("before: a brain turn's call was told to try again at a drop; now it goes again as it is, unless its turn ended", async () => {
  const turn: McpTaskInfo = {
    token: "secret-token-1",
    missionId: "",
    running: true,
    runId: "0193aaaa-0000-7000-8000-0000000000aa",
    serverToken: SERVER_TOKEN,
  };
  const { b, frames } = bridge(turn);
  const call = (tool: string, args: Record<string, unknown>) =>
    b.handle({ taskId: TASK, token: "secret-token-1", tool, args });
  b.attach((f) => frames.push(f), { mcpOnce: true });
  const command = call("run_code", { code: "make release" });
  await waitFor(() => frames.length === 1);
  b.detach();
  const resent: RunnerFrame[] = [];
  b.attach((f) => resent.push(f), { mcpOnce: true });
  expect(resent).toEqual(frames);
  b.result({ type: "mcp.result", callId: (resent[0] as { callId: string }).callId, ok: true, text: "exit code 0" });
  expect(await command).toEqual({ ok: true, text: "exit code 0" });

  // Its turn ended while the link was down: whatever its call was, the turn sent again makes its own.
  const post = call("post_message", { text: "oi" });
  await waitFor(() => resent.length === 2);
  b.detach();
  turn.running = false;
  const later: RunnerFrame[] = [];
  b.attach((f) => later.push(f), { mcpOnce: true });
  expect(await post).toEqual({ ok: false, error: "The turn this call was made in has ended." });
  expect(later).toEqual([]);
});

test("while the connection is down (a runner restart, a reconnect) a call waits and is relayed after it comes back", async () => {
  const { b, frames } = bridge({ token: "secret-token-1", missionId: "m1", running: true });
  const req = { taskId: TASK, token: "secret-token-1", tool: "report", args: { summary: "hi" } };
  const early = b.handle(req);
  await new Promise((r) => setTimeout(r, 20));
  expect(frames).toHaveLength(0);
  b.attach((f) => frames.push(f));
  await waitFor(() => frames.length === 1);
  const sent = frames[0] as Extract<RunnerFrame, { type: "mcp.call" }>;
  b.result({ type: "mcp.result", callId: sent.callId, ok: true, text: "Reported in the thread." });
  expect(await early).toEqual({ ok: true, text: "Reported in the thread." });
  // A permission prompt in flight when the link drops is sent again on the next connection (never denied for it).
  const prompt = b.handle({ ...req, tool: "permission_prompt", args: { tool_name: "Bash", input: { command: "ls" } } });
  await waitFor(() => frames.length === 2);
  b.detach();
  const resent: RunnerFrame[] = [];
  b.attach((f) => resent.push(f));
  await waitFor(() => resent.length === 1);
  const again = resent[0] as Extract<RunnerFrame, { type: "mcp.call" }>;
  expect(again.tool).toBe("permission_prompt");
  b.result({ type: "mcp.result", callId: again.callId, ok: true, text: '{"behavior":"allow"}' });
  expect(await prompt).toEqual({ ok: true, text: '{"behavior":"allow"}' });
});

test("a call that waited out its timeout without a connection says so (transient)", async () => {
  const frames: RunnerFrame[] = [];
  const b = new McpBridge({
    socketPath: "unused",
    task: (id) => (id === TASK ? { token: "secret-token-1", missionId: "m1", running: true } : null),
    callTimeoutMs: 30,
  });
  closers.push(() => b.close());
  const out = await b.handle({ taskId: TASK, token: "secret-token-1", tool: "report", args: {} });
  expect(out).toMatchObject({ ok: false, transient: true, error: expect.stringContaining("not connected") });
  expect(frames).toHaveLength(0);
});

test("a command is waited for as long as it may run; any other call, or one with no connection, is not", async () => {
  const frames: Extract<RunnerFrame, { type: "mcp.call" }>[] = [];
  const b = new McpBridge({
    socketPath: "unused",
    task: (id) =>
      id === TASK
        ? {
            token: "secret-token-1",
            missionId: "",
            running: true,
            runId: "0193aaaa-0000-7000-8000-0000000000aa",
            serverToken: SERVER_TOKEN,
          }
        : null,
    callTimeoutMs: 60,
  });
  closers.push(() => b.close());
  const call = (tool: string, args: Record<string, unknown>) =>
    b.handle({ taskId: TASK, token: "secret-token-1", tool, args });
  // Never sent: the command isn't running anywhere, so its own time isn't waited.
  expect(await call("run_code", { timeout_seconds: 700 })).toMatchObject({ ok: false, transient: true });

  b.attach((f) => frames.push(f as (typeof frames)[number]));
  const direct = call("run_code", { timeout_seconds: 700 });
  const throughDirectory = call("use_tool", { tool: "run_code", arguments: { timeout_seconds: 700 } });
  const short = call("run_code", { timeout_seconds: 0.1 });
  const other = call("post_message", { text: "oi" });
  await waitFor(() => frames.length === 4);
  const asked = Date.now();
  expect(await other).toMatchObject({ ok: false, error: "agentes.chat did not answer in time." });
  // Its own time over with no answer: it ends then, not never.
  expect(await short).toMatchObject({ ok: false, error: "agentes.chat did not answer in time." });
  expect(Date.now() - asked).toBeGreaterThanOrEqual(140);
  // Both long ones are far past a call's usual limit, asked once each, and still get their result.
  for (const f of frames) b.result({ type: "mcp.result", callId: f.callId, ok: true, text: `ran ${f.tool}` });
  expect(await direct).toEqual({ ok: true, text: "ran run_code" });
  expect(await throughDirectory).toEqual({ ok: true, text: "ran use_tool" });
  expect(frames).toHaveLength(4);

  // The link away at a call's usual limit: the command goes on there, so its call still waits for it.
  const away = call("run_code", { timeout_seconds: 700 });
  await waitFor(() => frames.length === 5);
  b.detach();
  await new Promise((r) => setTimeout(r, 100));
  b.attach((f) => frames.push(f as (typeof frames)[number]), { mcpOnce: true });
  expect(frames).toHaveLength(6);
  b.result({ type: "mcp.result", callId: frames[5]?.callId as string, ok: true, text: "ran" });
  expect(await away).toEqual({ ok: true, text: "ran" });
});

test("a call's limit: its command's own time on top, an hour at most, and a CLI's limit is past them all", () => {
  const minutes = (tool: string, args: unknown) => toolCallTimeoutMs(tool, args) / 60_000;
  expect(minutes("post_message", { text: "oi" })).toBe(6);
  expect(minutes("run_code", { timeout_seconds: 720 })).toBe(18);
  // No time given: the longest default a workspace may have.
  expect(minutes("run_code", {})).toBe(16);
  expect(minutes("run_code", { timeout_seconds: 99_999 })).toBe(66);
  expect(minutes("run_code", { timeout_seconds: "720" })).toBe(16);
  expect(minutes("use_tool", { tool: "run_code", arguments: { timeout_seconds: 720 } })).toBe(18);
  expect(minutes("use_tool", { ToolName: "run_code", Arguments: '{"timeout_seconds":720}' })).toBe(18);
  expect(minutes("use_tool", { tool: "post_message", arguments: {} })).toBe(6);
  expect(minutes("use_tool", null)).toBe(6);
  expect(CLI_TOOL_TIMEOUT_MS / 60_000).toBe(67);
  expect(new Set(Object.values(CLAUDE_TOOL_TIMEOUT_ENV))).toEqual(new Set([String(CLI_TOOL_TIMEOUT_MS)]));
});

test("an ended task has no tools any more", async () => {
  const { b } = bridge({ token: "secret-token-1", missionId: "m1", running: false });
  b.attach(() => {});
  expect(await b.handle({ taskId: TASK, token: "secret-token-1", tool: "report", args: {} })).toEqual({
    ok: false,
    error: "This task has ended.",
  });
});

test.skipIf(!posix)("stdio MCP server → local socket → bridge → server, end to end (no executor)", async () => {
  const home = tempDir("mcp-");
  dirs.push(home);
  const socketPath = path.join(home, "mcp.sock");
  const { b, frames } = bridge({ token: "tok-123456789", missionId: "m1", running: true }, socketPath);
  await b.listen();
  b.attach((f) => {
    frames.push(f);
    if (f.type === "mcp.call")
      queueMicrotask(() => b.result({ type: "mcp.result", callId: f.callId, ok: true, text: `ran ${f.tool}` }));
  });
  expect(await ipcCall(socketPath, { taskId: TASK, token: "bad", tool: "report", args: {} })).toMatchObject({
    ok: false,
  });
  const input = new PassThrough();
  const output = new PassThrough();
  const lines: string[] = [];
  output.on("data", (chunk: Buffer) => lines.push(...chunk.toString().split("\n").filter(Boolean)));
  const server = runMcpServer({ taskId: TASK, socketPath, token: "tok-123456789", input, output });
  input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })}\n`);
  input.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
  input.write("not json\n");
  input.write(
    `${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "update_plan", arguments: { items: [] } } })}\n`,
  );
  input.end();
  expect(await server).toBe(0);
  const parsed = lines.map(
    (l) => JSON.parse(l) as { id: unknown; result?: { content?: { text: string }[] }; error?: unknown },
  );
  expect(parsed.find((m) => m.id === 1)?.result).toMatchObject({ serverInfo: { name: "agentes" } });
  expect(parsed.find((m) => m.id === null)?.error).toMatchObject({ code: -32700 });
  expect(parsed.find((m) => m.id === 2)?.result?.content?.[0]?.text).toBe("ran update_plan");
  expect(frames.filter((f) => f.type === "mcp.call")).toHaveLength(1);
});

test("a CLI with less room for a tool's name gets the long ones shortened, and a call by either name reaches the tool", async () => {
  const schema = { type: "object", properties: { text: { type: "string" } }, required: ["text"] };
  const tool = (name: string) => ({ name, description: `${name}.`, inputSchema: schema });
  const [fits, over, twin, longest] = ["a".repeat(61), `${"b".repeat(61)}1`, `${"b".repeat(61)}2`, "c".repeat(64)];
  let tools = ["get_context", fits, over, twin, longest].map(tool);
  const called: string[] = [];
  const call = async (name: string) => {
    called.push(name);
    return { ok: true as const, text: "ran" };
  };
  const context = mcpContextFromEnv({ [MCP_NAME_MAX_ENV]: "61" });
  const ask = (method: string, params: object = {}, ctx = context) =>
    handleMcpMessage({ jsonrpc: "2.0", id: 1, method, params }, call, undefined, async () => tools, "work", ctx);
  const listed = async (ctx = context) =>
    ((await ask("tools/list", {}, ctx)) as { result: { tools: { name: string; description: string }[] } }).result.tools;

  const shown = await listed();
  const names = shown.map((t) => t.name);
  expect(names.slice(0, 2)).toEqual(["get_context", fits]);
  expect(names.every((n) => /^[a-zA-Z0-9_-]{1,61}$/.test(n))).toBe(true);
  expect(new Set(names).size).toBe(5);
  expect(names[2]).toStartWith("b".repeat(52));
  expect(shown[2]).toMatchObject({ description: `${over}.`, inputSchema: schema });
  // The same in another process: a resumed session finds the names it had.
  expect((await listed(mcpContextFromEnv({ [MCP_NAME_MAX_ENV]: "61" }))).map((t) => t.name)).toEqual(names);

  const args = { arguments: { text: "hi" } };
  for (const name of names) await ask("tools/call", { name, ...args });
  await ask("tools/call", { name: longest, ...args });
  expect(called).toEqual(["get_context", fits, over, twin, longest, longest]);
  // What a tool requires is read from the tool, and the error names it as the CLI does.
  expect(await ask("tools/call", { name: names[4], arguments: {} })).toMatchObject({
    result: { isError: true, content: [{ text: expect.stringContaining(`${names[4]} arrived with no arguments`) }] },
  });
  // Gone from the list since: the server still says why not, by its own name.
  tools = [tool("get_context")];
  await ask("tools/call", { name: names[2], ...args });
  expect(called.slice(6)).toEqual([over]);

  // Any other CLI gets the names as they are.
  tools = [tool(longest)];
  for (const env of [{}, { [MCP_NAME_MAX_ENV]: "64" }, { [MCP_NAME_MAX_ENV]: "3" }, { [MCP_NAME_MAX_ENV]: "x" }]) {
    expect(mcpContextFromEnv(env)).toEqual({});
  }
  expect((await listed({})).map((t) => t.name)).toEqual([longest]);
});

test("a request whose handling fails is still answered: Claude Code never waits on it for good", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const lines: string[] = [];
  output.on("data", (chunk: Buffer) => lines.push(...chunk.toString().split("\n").filter(Boolean)));
  const server = runMcpServer({
    taskId: TASK,
    socketPath: "/nonexistent.sock",
    token: "tok-123456789",
    input,
    output,
    context: {},
    ipc: () => Promise.reject(new Error("bridge gone")),
  });
  const send = (msg: Record<string, unknown>) => input.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);
  send({ id: 1, method: "tools/call", params: { name: "update_plan", arguments: { items: [] } } });
  send({
    id: 2,
    method: "tools/call",
    params: { name: "permission_prompt", arguments: { tool_name: "Bash", input: { command: "npm test" } } },
  });
  input.end();
  expect(await server).toBe(0);
  const parsed = lines.map(
    (l) => JSON.parse(l) as { id: unknown; result?: { content: { text: string }[] }; error?: unknown },
  );
  expect(parsed.find((m) => m.id === 1)?.error).toMatchObject({ code: -32603, message: "Error: bridge gone" });
  const prompt = parsed.find((m) => m.id === 2);
  expect(JSON.parse(prompt?.result?.content[0]?.text ?? "{}")).toMatchObject({ behavior: "deny" });
});

test("executor arguments: Claude Code gets our MCP config, our tools allowed and the rules; quoting is safe", () => {
  expect(cleanRules("Don't merge! Use `x` & 100% $HOME")).toBe("Don t merge Use x 100 HOME");
  const args = missionExecutorArgs(
    "claude",
    {
      configFile: "/tmp/a b/mcp.json",
      command: ["/usr/bin/node", "/opt/runner.mjs"],
      taskId: TASK,
      socketPath: "/s",
      rules: "Read .agentes/ first.",
    },
    "darwin",
  );
  expect(args).toEqual([
    "--mcp-config",
    "'/tmp/a b/mcp.json'",
    "--allowedTools",
    "mcp__agentes",
    "--append-system-prompt",
    "'Read .agentes/ first.'",
  ]);
  const win = missionExecutorArgs(
    "claude",
    {
      configFile: "C:\\Users\\A B\\mcp.json",
      command: ["node", "r.mjs"],
      taskId: TASK,
      socketPath: "\\\\.\\pipe\\x",
      rules: "Rules.",
    },
    "win32",
  );
  expect(win[1]).toBe('"C:\\Users\\A B\\mcp.json"');
  const codex = missionExecutorArgs(
    "codex",
    { configFile: "", command: ["/usr/bin/node", "/opt/runner.mjs"], taskId: TASK, socketPath: "/s", rules: "" },
    "linux",
  );
  expect(codex.join(" ")).toContain(
    `mcp_servers.agenteschat_agentes.args=["/opt/runner.mjs","mcp","--task","${TASK}"]`,
  );
  expect(
    claudeMcpConfig({ command: ["/usr/bin/node", "/opt/r.mjs"], taskId: TASK, socketPath: "/s", token: "t" }),
  ).toEqual({
    mcpServers: {
      agentes: {
        type: "stdio",
        command: "/usr/bin/node",
        args: ["/opt/r.mjs", "mcp", "--task", TASK],
        env: { AGENTES_MCP_TOKEN: "t", AGENTES_MCP_SOCKET: "/s" },
      },
    },
  });
  // A brain's tools are always loaded (no ToolSearch call before each one).
  expect(
    claudeMcpConfig({ command: ["node", "r.mjs"], taskId: TASK, socketPath: "/s", token: "t", alwaysLoad: true })
      .mcpServers.agentes,
  ).toMatchObject({ alwaysLoad: true });
});

test.skipIf(!posix)(
  "a mission task gets a token, an MCP config (mode 600) and the flags; other tasks don't",
  async () => {
    const ws = tempDir("ws-");
    const home = tempDir("home-");
    dirs.push(ws, home);
    const tasks = new TaskManager({
      root: path.join(home, "tasks"),
      workspaceReal: ws,
      agentFolder: (agent) => agentWorkspace(ws, agent),
      watchMs: 20,
      eventEveryMs: 0,
      claudeHome: path.join(home, "claude"),
      caffeinate: false,
      mcp: { socketPath: path.join(home, "mcp.sock"), command: [process.execPath, "/opt/agentes-runner.mjs"] },
    });
    closers.push(() => tasks.close());
    await tasks.init();
    const started = await tasks.start(AGENT, {
      taskId: TASK,
      executor: "claude",
      prompt: "Plan it",
      session: "0193aaaa-0000-7000-8000-0000000000aa",
      mission: { id: "0193aaaa-0000-7000-8000-0000000000bb", rules: "Read .agentes/ first." },
    });
    expect(started.command).toContain("--mcp-config");
    expect(started.command).toContain("--allowedTools mcp__agentes");
    // The workspace isn't a git repository: the rules for a folder without git replace the given ones.
    expect(started.command).toContain(`--append-system-prompt '${cleanRules(MISSION_RULES_NO_GIT)}'`);
    expect(started.command).not.toContain("Read .agentes/ first.");
    const info = tasks.mcpTask(TASK);
    expect(info).toMatchObject({ missionId: "0193aaaa-0000-7000-8000-0000000000bb", running: true });
    const config = JSON.parse(readFileSync(path.join(home, "tasks", TASK, "mcp.json"), "utf8"));
    expect(config.mcpServers.agentes.env.AGENTES_MCP_TOKEN).toBe(info?.token);
    expect(config.mcpServers.agentes.args).toEqual(["/opt/agentes-runner.mjs", "mcp", "--task", TASK]);
    // Where it runs, so plain reads there need no card.
    const cwd = config.mcpServers.agentes.env.AGENTES_MCP_CWD as string;
    expect(path.isAbsolute(cwd)).toBe(true);
    expect(String(config.mcpServers.agentes.env.AGENTES_MCP_FOLDERS).split(path.delimiter)).toContain(cwd);
    expect(existsSync(path.join(home, "tasks", TASK, "mcp-token"))).toBe(true);
    // The token never leaves the machine (not in the journal's view sent to the server).
    expect(JSON.stringify(tasks.list())).not.toContain(info?.token ?? "none");
    const plain = "0193aaaa-0000-7000-8000-000000000043";
    const other = await tasks.start(AGENT, { taskId: plain, executor: "shell", command: "true" });
    expect(other.command).toBe("true");
    expect(tasks.mcpTask(plain)).toBeNull();
  },
);

test("the permission prompt tool Claude Code is told to use is one our server advertises (work turns), under the server name of the MCP config", async () => {
  const list = (await handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "tools/list" }, async () => ({
    ok: true as const,
    text: "",
  }))) as { result: { tools: { name: string; inputSchema: { properties?: Record<string, unknown> } }[] } };
  const names = list.result.tools.map((t) => t.name);
  expect(names).toContain("permission_prompt");
  expect(names).toContain("complete_mission");
  const prompt = list.result.tools.find((t) => t.name === "permission_prompt");
  expect(Object.keys(prompt?.inputSchema.properties ?? {})).toEqual(
    expect.arrayContaining(["tool_name", "input", "tool_use_id"]),
  );
  const args = missionExecutorArgs(
    "claude",
    {
      configFile: "/c/mcp.json",
      command: ["node", "r.mjs"],
      taskId: TASK,
      socketPath: "/s",
      rules: "",
      promptTool: true,
    },
    "darwin",
  );
  const given = args[args.indexOf("--permission-prompt-tool") + 1] ?? "";
  expect(given).toBe(PERMISSION_PROMPT_TOOL);
  const config = claudeMcpConfig({ command: ["node", "r.mjs"], taskId: TASK, socketPath: "/s", token: "t" }) as {
    mcpServers: Record<string, unknown>;
  };
  const [server] = Object.keys(config.mcpServers);
  expect(given).toBe(`mcp__${server}__permission_prompt`);
  expect(names.map((n) => `mcp__${server}__${n}`)).toContain(given);
  // Plan turns don't get the prompt tool (only reads there).
  const plan = missionExecutorArgs(
    "claude",
    { configFile: "/c/mcp.json", command: ["node", "r.mjs"], taskId: TASK, socketPath: "/s", rules: "" },
    "darwin",
  );
  expect(plan).not.toContain("--permission-prompt-tool");
});

test("an item away from the mission folder may use it (--add-dir, Read/Edit/Write there only); the main session needs nothing", () => {
  const folder = "/Users/ana/agentes/app";
  expect(missionFolderRules(folder, ["Read", "Edit", "Write"])).toEqual([
    "Read(//Users/ana/agentes/app/**)",
    "Edit(//Users/ana/agentes/app/**)",
    "Write(//Users/ana/agentes/app/**)",
  ]);
  // Never a relative, wildcard or parent path.
  expect(missionFolderRules("app", ["Read"])).toEqual([]);
  expect(missionFolderRules("/Users/*", ["Read"])).toEqual([]);
  expect(missionFolderRules("/Users/ana/../bob", ["Read"])).toEqual([]);
  const work = claudePermissionSettings("work", [], folder);
  expect(work.permissions.allow).toContain("Edit(//Users/ana/agentes/app/**)");
  // Nothing broader: no bare Edit/Write, and the deny list stays.
  expect(work.permissions.allow).not.toContain("Edit");
  expect(work.permissions.allow).not.toContain("Write");
  expect(work.permissions.deny.length).toBeGreaterThan(0);
  const plan = claudePermissionSettings("plan", [], folder);
  expect(plan.permissions.allow).toContain("Read(//Users/ana/agentes/app/**)");
  expect(plan.permissions.allow.some((r) => r.startsWith("Edit("))).toBe(false);
  expect(claudePermissionSettings("work").permissions.allow.some((r) => r.includes("//"))).toBe(false);
  const args = missionExecutorArgs(
    "claude",
    {
      configFile: "/tmp/mcp.json",
      command: ["agentes-runner"],
      taskId: TASK,
      socketPath: "/tmp/mcp.sock",
      rules: "",
      promptTool: true,
      addDirs: [folder],
    },
    "darwin",
  );
  // Shell-quoted like every other path argument.
  expect(args.join(" ")).toContain(`--add-dir '${folder}'`);
  expect(
    missionExecutorArgs(
      "claude",
      { configFile: "/tmp/mcp.json", command: ["x"], taskId: TASK, socketPath: "/tmp/s", rules: "" },
      "darwin",
    ),
  ).not.toContain("--add-dir");
});

// ── Protocol 8: the bridge (ADR 0032) ───────────────────────────────────────

const SERVER_TOKEN = `agr_${"a".repeat(43)}`;

test("protocol 8: mcp.call carries the server token; mcp.list and mcp.tools parse; bad tokens are dropped", () => {
  expect(BRIDGE_PROTOCOL).toBe(8);
  expect(
    parseRunnerFrame(
      JSON.stringify({ type: "mcp.call", callId: "c1", taskId: TASK, tool: "x", args: {}, token: SERVER_TOKEN }),
    ),
  ).toMatchObject({ type: "mcp.call", token: SERVER_TOKEN });
  expect(
    parseRunnerFrame(
      JSON.stringify({ type: "mcp.call", callId: "c1", taskId: TASK, tool: "x", args: {}, token: "nope" }),
    ),
  ).not.toHaveProperty("token");
  expect(
    parseRunnerFrame(JSON.stringify({ type: "mcp.list", callId: "l1", taskId: TASK, token: SERVER_TOKEN })),
  ).toEqual({ type: "mcp.list", callId: "l1", taskId: TASK, token: SERVER_TOKEN });
  expect(parseRunnerFrame(JSON.stringify({ type: "mcp.list", callId: "l1", taskId: TASK }))).toBeNull();
  expect(
    parseServerFrame(JSON.stringify({ type: "mcp.tools", callId: "l1", ok: true, tools: [{ name: "a" }] })),
  ).toMatchObject({ type: "mcp.tools", ok: true });
  expect(parseServerFrame(JSON.stringify({ type: "mcp.tools", callId: "l1", ok: true }))).toBeNull();
});

test("with a server token the bridge asks the server for the list and relays any tool, token attached", async () => {
  const { b, frames } = bridge({
    token: "secret-token-1",
    missionId: "m1",
    running: true,
    serverToken: SERVER_TOKEN,
    cwd: "/w/dev-1/app",
    folder: "/w/dev-1",
    redact: (s) => s.replaceAll("tok_1", "[secret]"),
  });
  b.attach((f) => frames.push(f));
  const listing = b.handle({ taskId: TASK, token: "secret-token-1", tool: "", args: {}, kind: "list" });
  await waitFor(() => frames.length === 1);
  const list = frames[0] as Extract<RunnerFrame, { type: "mcp.list" }>;
  expect(list).toMatchObject({ type: "mcp.list", taskId: TASK, token: SERVER_TOKEN });
  const tool = { name: "github_get_pr", description: "Read a PR", inputSchema: { type: "object", properties: {} } };
  b.tools({ type: "mcp.tools", callId: list.callId, ok: true, tools: [tool, { name: "bad name!" } as never] });
  expect(await listing).toEqual({ ok: true, text: "", tools: [tool], memo: true, rev: expect.any(String) });
  // Asked again for the same run (each MCP process asks every second): answered here, the server isn't asked.
  expect(await b.handle({ taskId: TASK, token: "secret-token-1", tool: "", args: {}, kind: "list" })).toEqual({
    ok: true,
    text: "",
    tools: [tool],
    memo: true,
    rev: expect.any(String),
  });
  expect(frames.filter((f) => f.type === "mcp.list")).toHaveLength(1);

  const call = b.handle({ taskId: TASK, token: "secret-token-1", tool: "github_get_pr", args: { q: "tok_1" } });
  await waitFor(() => frames.length === 2);
  const sent = frames[1] as Extract<RunnerFrame, { type: "mcp.call" }>;
  expect(sent).toMatchObject({ tool: "github_get_pr", args: { q: "[secret]" }, token: SERVER_TOKEN });
  b.result({ type: "mcp.result", callId: sent.callId, ok: true, text: "PR #3" });
  expect(await call).toEqual({ ok: true, text: "PR #3" });
  // Paths of our upload tools are still resolved on the machine.
  const upload = b.handle({
    taskId: TASK,
    token: "secret-token-1",
    tool: "upload_artifact",
    args: { path: "/w/dev-1/app/out.png" },
  });
  await waitFor(() => frames.length === 3);
  expect(frames[2]).toMatchObject({ tool: "upload_artifact", args: { path: "out.png" } });
  b.result({ type: "mcp.result", callId: (frames[2] as { callId: string }).callId, ok: true, text: "ok" });
  await upload;
  expect(await b.handle({ taskId: TASK, token: "secret-token-1", tool: "no spaces", args: {} })).toMatchObject({
    ok: false,
    error: "Unknown tool no spaces",
  });
});

test("a brain run's list is asked when its turn starts: the CLI's own ask joins it, the server asked once", async () => {
  const { b, frames } = bridge({ token: "secret-token-1", missionId: "", running: true, serverToken: SERVER_TOKEN });
  b.attach((f) => frames.push(f));
  b.prefetch(TASK);
  expect(frames).toMatchObject([{ type: "mcp.list", taskId: TASK, token: SERVER_TOKEN }]);
  const listing = b.handle({ taskId: TASK, token: "secret-token-1", tool: "", args: {}, kind: "list" });
  const tool = { name: "react", description: "React", inputSchema: { type: "object" } };
  b.tools({ type: "mcp.tools", callId: (frames[0] as { callId: string }).callId, ok: true, tools: [tool] });
  expect(await listing).toEqual({ ok: true, text: "", tools: [tool], memo: true, rev: expect.any(String) });
  expect(frames).toHaveLength(1);
});

test("a slow server: a brain process starts with its agent's last list, and the run's own replaces it once it lands", async () => {
  const frames: RunnerFrame[] = [];
  const info: McpTaskInfo = {
    token: "secret-token-1",
    missionId: "",
    running: true,
    agentId: "0193aaaa-0000-7000-8000-0000000000a1",
    runId: "0193aaaa-0000-7000-8000-0000000000b1",
    serverToken: SERVER_TOKEN,
  };
  const timed: number[] = [];
  const b = new McpBridge({
    socketPath: "unused",
    task: (id) => (id === TASK ? info : null),
    callTimeoutMs: 5000,
    lastListAfterMs: 30,
    onList: (_id, _at, ms) => timed.push(ms),
  });
  closers.push(() => b.close());
  b.attach((f) => frames.push(f));
  const ask = () => b.handle({ taskId: TASK, token: "secret-token-1", tool: "", args: {}, kind: "list" });
  const names = (r: Awaited<ReturnType<typeof ask>>) => (r.ok ? (r.tools ?? []).map((t) => t.name) : r.error);
  const answer = (i: number, name: string) =>
    b.tools({
      type: "mcp.tools",
      callId: (frames[i] as { callId: string }).callId,
      ok: true,
      tools: [{ name, description: name, inputSchema: { type: "object" } }],
    });
  // The agent's first run: nothing kept yet, so its list waits for the server.
  const first = ask();
  await waitFor(() => frames.length === 1);
  answer(0, "old_tool");
  expect(names(await first)).toEqual(["old_tool"]);
  // Its next run, on a new process: the server is slow, the agent's last list answers within the wait.
  Object.assign(info, { runId: "0193aaaa-0000-7000-8000-0000000000b2" });
  const started = Date.now();
  expect(names(await ask())).toEqual(["old_tool"]);
  expect(Date.now() - started).toBeLessThan(1000);
  expect(frames).toHaveLength(2);
  // The run's own lands: the next ask (the MCP process asks every second meanwhile) gets it, from here.
  answer(1, "new_tool");
  expect(names(await ask())).toEqual(["new_tool"]);
  expect(frames).toHaveLength(2);
  expect(timed.length).toBeGreaterThanOrEqual(3);
});

test("the bridge relays a whole source file; past the limit it says the way out", async () => {
  const { b, frames } = bridge({ token: "secret-token-1", missionId: "m1", running: true, serverToken: SERVER_TOKEN });
  b.attach((f) => frames.push(f));
  const req = { taskId: TASK, token: "secret-token-1", tool: "github_create_or_update_file" };
  const content = "export const line = 1;\n".repeat(6600);
  const pending = b.handle({ ...req, args: { path: "src/big.ts", content } });
  await waitFor(() => frames.length === 1);
  const sent = frames[0] as Extract<RunnerFrame, { type: "mcp.call" }>;
  expect(sent.args).toEqual({ path: "src/big.ts", content });
  b.result({ type: "mcp.result", callId: sent.callId, ok: true, text: "Committed." });
  expect(await pending).toEqual({ ok: true, text: "Committed." });
  expect(await b.handle({ ...req, args: { content: "x".repeat(MCP_ARGS_MAX_CHARS) } })).toEqual({
    ok: false,
    error:
      "The arguments are too large (more than 1 MB). Keep big content in a file in your folder: to change a repository, commit and push it with git.",
  });
  expect(frames).toHaveLength(1);
});

test("without a server token (an older server) the list is the fixed mission tools", async () => {
  const { b } = bridge({ token: "secret-token-1", missionId: "m1", running: true });
  const out = await b.handle({ taskId: TASK, token: "secret-token-1", tool: "", args: {}, kind: "list" });
  expect(out.ok && out.tools?.map((t) => t.name)).toEqual(MISSION_MCP_TOOLS.map((t) => t.name));
  expect(await b.handle({ taskId: TASK, token: "secret-token-1", tool: "github_get_pr", args: {} })).toMatchObject({
    ok: false,
    error: "Unknown tool github_get_pr",
  });
});

test("an MCP process that has the list is told so, not sent it again, between turns too; another list comes whole", async () => {
  const info: McpTaskInfo = {
    token: "secret-token-1",
    missionId: "",
    running: true,
    agentId: "a1",
    runId: "0193aaaa-0000-7000-8000-0000000000b1",
    serverToken: SERVER_TOKEN,
  };
  const b = new McpBridge({ socketPath: "unused", task: () => info });
  let name = "react";
  b.attach((f) => {
    if (f.type !== "mcp.list") return;
    const tools = [{ name, description: name, inputSchema: { type: "object" } }];
    queueMicrotask(() => b.tools({ type: "mcp.tools", callId: f.callId, ok: true, tools }));
  });
  const replies: IpcReply[] = [];
  let changes = 0;
  const cache = new McpToolCache(
    async (have) => {
      const reply = await b.handle({ taskId: TASK, token: "secret-token-1", tool: "", args: {}, kind: "list", have });
      replies.push(reply);
      return reply;
    },
    { onChange: () => changes++ },
  );
  const names = async () => (await cache.get()).map((t) => t.name);
  const same = { ok: true, text: "", memo: true, unchanged: true } as const;
  expect(await names()).toEqual(["react"]);
  expect(await cache.refresh()).toBe(false);
  expect(replies.at(-1)).toEqual(same);
  Object.assign(info, { running: false, idle: true });
  expect(await cache.refresh()).toBe(false);
  expect(replies.at(-1)).toEqual(same);
  expect(cache.local).toBe(true);
  expect(await names()).toEqual(["react"]);
  // The next turn has other tools: its first ask brings them, announced.
  name = "vote";
  Object.assign(info, { running: true, idle: false, runId: "0193aaaa-0000-7000-8000-0000000000b2" });
  expect(await cache.refresh()).toBe(true);
  expect(changes).toBe(1);
  expect(await names()).toEqual(["vote"]);
});

test("the MCP process caches the run's list, refreshes it and notices a change; a failed ask keeps the last list", async () => {
  let now = 0;
  let served = [{ name: "a", description: "A", inputSchema: { type: "object" } }];
  let fail = false;
  let asked = 0;
  const cache = new McpToolCache(
    async () => {
      asked++;
      return fail ? { ok: false, error: "down", transient: true } : { ok: true, text: "", tools: served };
    },
    { ttlMs: 1000, now: () => now },
  );
  expect((await cache.get()).map((t) => t.name)).toEqual(["a"]);
  await cache.get();
  expect(asked).toBe(1);
  now = 2000;
  served = [...served, { name: "b", description: "B", inputSchema: { type: "object" } }];
  expect((await cache.get()).map((t) => t.name)).toEqual(["a", "b"]);
  expect(await cache.refresh()).toBe(false);
  served = [served[0] as (typeof served)[number]];
  expect(await cache.refresh()).toBe(true);
  fail = true;
  expect(await cache.refresh()).toBe(false);
  now = 10_000;
  expect((await cache.get()).map((t) => t.name)).toEqual(["a"]);
  // Never loaded and the server is unreachable: the fixed mission tools.
  const empty = new McpToolCache(async () => ({ ok: false, error: "down" }));
  expect((await empty.get()).map((t) => t.name)).toEqual(MISSION_MCP_TOOLS.map((t) => t.name));
});

test("every change the MCP process sees is announced, one a call's get saw first too; asks don't overlap", async () => {
  let now = 0;
  let served = [{ name: "a", description: "A", inputSchema: { type: "object" } }];
  let asked = 0;
  let announced = 0;
  const cache = new McpToolCache(
    async () => {
      asked++;
      return { ok: true, text: "", tools: served };
    },
    { ttlMs: 1000, now: () => now, onChange: () => announced++ },
  );
  await cache.get();
  expect(announced).toBe(0);
  // The list changes; a call's `get` sees it first (the TTL ran out), and the background refresh after it sees none.
  now = 2000;
  served = [...served, { name: "b", description: "B", inputSchema: { type: "object" } }];
  expect((await cache.get()).map((t) => t.name)).toEqual(["a", "b"]);
  expect(await cache.refresh()).toBe(false);
  expect(announced).toBe(1);
  // Two asks at once are one.
  const before = asked;
  await Promise.all([cache.refresh(), cache.refresh()]);
  expect(asked).toBe(before + 1);
});

test("MCP JSON-RPC with the bridge's list: tools/list is the run's; a name it lacks still goes to the server", async () => {
  const calls: string[] = [];
  const call = async (tool: string) => {
    calls.push(tool);
    return { ok: true as const, text: `ran ${tool}` };
  };
  const tools = [
    { name: "github_get_pr", description: "Read a PR", inputSchema: { type: "object", properties: {} } },
    { name: "get_context", description: "Search", inputSchema: { type: "object", properties: {} } },
    { name: "react", description: "React", inputSchema: { type: "object", properties: {} } },
  ];
  const list = async () => tools;
  const init = await handleMcpMessage(
    { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
    call,
    undefined,
    list,
  );
  expect(init).toMatchObject({ result: { capabilities: { tools: { listChanged: true } } } });
  const listed = (await handleMcpMessage({ jsonrpc: "2.0", id: 2, method: "tools/list" }, call, undefined, list)) as {
    result: { tools: { name: string; annotations?: unknown }[] };
  };
  expect(listed.result.tools.map((t) => t.name)).toEqual(["github_get_pr", "get_context", "react"]);
  expect(listed.result.tools[1]?.annotations).toEqual({ readOnlyHint: true });
  // Claude Code lists what agents reach for on their own; the rest wait behind its ToolSearch (token-trim B6).
  const meta = listed.result.tools.map((t) => (t as { _meta?: unknown })._meta);
  expect(meta).toEqual([undefined, undefined, { "anthropic/alwaysLoad": true }]);
  // What an API brain never loads on demand either (token-trim B3): learning, skills, the wiki, teammates.
  for (const name of [
    "react",
    "ask_user",
    "remember",
    "update_memory",
    "forget",
    "save_how_to",
    "update_skill",
    "load_skill",
    "read_wiki_page",
    "search_wiki",
    "ask_agent",
    "tell_agent",
    "follow_up",
    "work_in_background",
    "web_search",
    "find_tools",
  ])
    expect(ALWAYS_LOADED.has(name)).toBe(true);
  for (const name of ["send_sticker", "set_status", "github_get_pr"]) expect(ALWAYS_LOADED.has(name)).toBe(false);
  const ran = await handleMcpMessage(
    { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "github_get_pr", arguments: {} } },
    call,
    undefined,
    list,
  );
  expect(ran).toMatchObject({ result: { content: [{ type: "text", text: "ran github_get_pr" }], isError: false } });
  // A kept-alive executor may list what it had before: the server decides (it runs any tool the agent may use).
  expect(
    await handleMcpMessage(
      { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "update_plan", arguments: {} } },
      call,
      undefined,
      list,
    ),
  ).toMatchObject({ result: { content: [{ type: "text", text: "ran update_plan" }], isError: false } });
  expect(calls).toEqual(["github_get_pr", "update_plan"]);
  // Nothing beyond this computer to ask (a background task outside a mission): only its own prompt tool.
  expect(
    await handleMcpMessage(
      { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "update_plan", arguments: {} } },
      call,
      undefined,
      list,
      "work",
      { local: true },
    ),
  ).toMatchObject({ error: { code: -32602 } });
});

test.skipIf(!posix)(
  "a kept-alive brain process tells its executor the next turn's tools within a moment of the turn's start, before any call",
  async () => {
    const home = tempDir("mcp-");
    dirs.push(home);
    const socketPath = path.join(home, "mcp.sock");
    // A brain process's bridge entry: between turns idle, then the next run with its own token.
    const info: McpTaskInfo = { token: "tok-123456789", missionId: "", running: false, idle: true };
    const b = new McpBridge({ socketPath, task: (id) => (id === TASK ? info : null), callTimeoutMs: 2000 });
    closers.push(() => b.close());
    await b.listen();
    const tool = (name: string) => ({ name, description: name, inputSchema: { type: "object", properties: {} } });
    let served = [tool("find_tools"), tool("use_tool")];
    let asked = 0;
    b.attach((f) => {
      if (f.type !== "mcp.list") return;
      asked++;
      queueMicrotask(() => b.tools({ type: "mcp.tools", callId: f.callId, ok: true, tools: served }));
    });
    const turn = (runId: string | null) => {
      Object.assign(
        info,
        runId ? { running: true, idle: false, runId, serverToken: SERVER_TOKEN } : { running: false, idle: true },
      );
      if (!runId) delete info.runId;
    };
    const input = new PassThrough();
    const output = new PassThrough();
    const lines: Record<string, unknown>[] = [];
    output.on("data", (chunk: Buffer) => {
      for (const l of chunk.toString().split("\n").filter(Boolean)) lines.push(JSON.parse(l));
    });
    const server = runMcpServer({
      taskId: TASK,
      socketPath,
      token: "tok-123456789",
      input,
      output,
      refreshMs: 60_000,
      pollMs: 20,
    });
    const send = (msg: Record<string, unknown>) => input.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);
    const listed = async (id: number) => {
      send({ id, method: "tools/list" });
      await waitFor(() => lines.some((l) => l.id === id));
      const reply = lines.find((l) => l.id === id) as { result: { tools: { name: string }[] } };
      return reply.result.tools.map((t) => t.name);
    };
    // The first turn: the executor lists once, at its start.
    turn("0193aaaa-0000-7000-8000-0000000000a1");
    send({ id: 1, method: "initialize", params: {} });
    expect(await listed(2)).toEqual(["find_tools", "use_tool"]);
    // Between turns a person gives the agent a connector.
    turn(null);
    await new Promise((r) => setTimeout(r, 80));
    served = [...served, tool("vega_crm_find_tools"), tool("vega_crm_use_tool")];
    expect(lines.some((l) => l.method === "notifications/tools/list_changed")).toBe(false);
    // The next turn: told at once, with no call in between, and the list it reads again is the new one.
    turn("0193aaaa-0000-7000-8000-0000000000a2");
    await waitFor(() => lines.some((l) => l.method === "notifications/tools/list_changed"), 2000);
    expect(await listed(3)).toEqual(["find_tools", "use_tool", "vega_crm_find_tools", "vega_crm_use_tool"]);
    // Asked every 20 ms all along, yet the server only once per run: the daemon answered the rest.
    expect(asked).toBe(2);
    input.end();
    expect(await server).toBe(0);
  },
  10_000,
);

test.skipIf(!posix)(
  "a brain process started before its turn (a warm start) is told the turn's tools as soon as the turn begins",
  async () => {
    const home = tempDir("mcp-");
    dirs.push(home);
    const socketPath = path.join(home, "mcp.sock");
    const info: McpTaskInfo = { token: "tok-123456789", missionId: "", running: false, idle: true, agentId: "a1" };
    const next: McpTaskInfo = { token: "tok-987654321", missionId: "", running: false, idle: true, agentId: "a1" };
    const other: McpTaskInfo = { ...next, agentId: "a2" };
    const tasks: Record<string, McpTaskInfo> = { [TASK]: info, next, other };
    const b = new McpBridge({ socketPath, task: (id) => tasks[id] ?? null, callTimeoutMs: 2000 });
    closers.push(() => b.close());
    await b.listen();
    const tool = (name: string) => ({ name, description: name, inputSchema: { type: "object", properties: {} } });
    b.attach((f) => {
      if (f.type !== "mcp.list") return;
      queueMicrotask(() =>
        b.tools({ type: "mcp.tools", callId: f.callId, ok: true, tools: [tool("find_tools"), tool("use_tool")] }),
      );
    });
    const input = new PassThrough();
    const output = new PassThrough();
    const lines: Record<string, unknown>[] = [];
    output.on("data", (chunk: Buffer) => {
      for (const l of chunk.toString().split("\n").filter(Boolean)) lines.push(JSON.parse(l));
    });
    const server = runMcpServer({
      taskId: TASK,
      socketPath,
      token: "tok-123456789",
      input,
      output,
      refreshMs: 60_000,
      pollMs: 20,
    });
    const send = (msg: Record<string, unknown>) => input.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);
    const listed = async (id: number) => {
      send({ id, method: "tools/list" });
      await waitFor(() => lines.some((l) => l.id === id));
      const reply = lines.find((l) => l.id === id) as { result: { tools: { name: string }[] } };
      return reply.result.tools.map((t) => t.name);
    };
    // Started with no turn yet: the executor lists at its start, before any run is there to ask for.
    send({ id: 1, method: "initialize", params: {} });
    await listed(2);
    // The turn comes: told at once, and the list it reads again is the run's.
    Object.assign(info, {
      running: true,
      idle: false,
      runId: "0193aaaa-0000-7000-8000-0000000000b1",
      serverToken: SERVER_TOKEN,
    });
    await waitFor(() => lines.some((l) => l.method === "notifications/tools/list_changed"), 2000);
    expect(await listed(3)).toEqual(["find_tools", "use_tool"]);
    input.end();
    expect(await server).toBe(0);
    // The agent's next process, started before its turn, lists what the agent's last run had; another agent's doesn't.
    const ask = (taskId: string, token: string) => b.handle({ taskId, token, tool: "", args: {}, kind: "list" });
    const names = (r: Awaited<ReturnType<typeof ask>>) => (r.ok ? (r.tools ?? []).map((t) => t.name) : r.error);
    expect(names(await ask("next", "tok-987654321"))).toEqual(["find_tools", "use_tool"]);
    expect(await ask("other", "tok-987654321")).toMatchObject({ ok: false, idle: true });
  },
  10_000,
);

test.skipIf(!posix)("a mission task started with the server's token keeps it for the bridge", async () => {
  const ws = tempDir("ws-");
  const home = tempDir("home-");
  dirs.push(ws, home);
  const tasks = new TaskManager({
    root: path.join(home, "tasks"),
    workspaceReal: ws,
    agentFolder: (agent) => agentWorkspace(ws, agent),
    watchMs: 20,
    eventEveryMs: 0,
    claudeHome: path.join(home, "claude"),
    caffeinate: false,
    mcp: { socketPath: path.join(home, "mcp.sock"), command: [process.execPath, "/opt/agentes-runner.mjs"] },
  });
  closers.push(() => tasks.close());
  await tasks.init();
  await tasks.start(AGENT, {
    taskId: TASK,
    executor: "claude",
    prompt: "Plan it",
    mission: { id: "0193aaaa-0000-7000-8000-0000000000bb", rules: "Rules.", mcpToken: SERVER_TOKEN },
  });
  expect(tasks.mcpTask(TASK)).toMatchObject({ serverToken: SERVER_TOKEN });
  await tasks.start(AGENT, {
    taskId: "0193aaaa-0000-7000-8000-000000000043",
    executor: "claude",
    prompt: "Plan it",
    mission: { id: "0193aaaa-0000-7000-8000-0000000000bb", rules: "Rules.", mcpToken: "not-a-token" },
  });
  expect(tasks.mcpTask("0193aaaa-0000-7000-8000-000000000043")?.serverToken).toBeUndefined();
});

test.skipIf(!posix)(
  "a task outside a mission with the server's token gets the agent's tools; without one, as before",
  async () => {
    const ws = tempDir("ws-");
    const home = tempDir("home-");
    dirs.push(ws, home);
    const tasks = new TaskManager({
      root: path.join(home, "tasks"),
      workspaceReal: ws,
      agentFolder: (agent) => agentWorkspace(ws, agent),
      watchMs: 20,
      eventEveryMs: 0,
      claudeHome: path.join(home, "claude"),
      caffeinate: false,
      maxConcurrent: 8,
      mcp: { socketPath: path.join(home, "mcp.sock"), command: [process.execPath, "/opt/agentes-runner.mjs"] },
    });
    closers.push(() => tasks.close());
    await tasks.init();
    const read = (id: string, file: string) => readFileSync(path.join(home, "tasks", id, file), "utf8");
    await tasks.start(AGENT, { taskId: TASK, executor: "claude", prompt: "Build the spec", mcpToken: SERVER_TOKEN });
    const info = tasks.mcpTask(TASK);
    expect(info).toMatchObject({ missionId: "", serverToken: SERVER_TOKEN, running: true });
    const env = JSON.parse(read(TASK, "mcp.json")).mcpServers.agentes.env;
    expect(env).toMatchObject({ AGENTES_MCP_TASK: "agent", AGENTES_MCP_TOKEN: info?.token });
    expect(read(TASK, "stdin.txt")).toBe(`${AGENT_TOOLS_LINE}\n\nBuild the spec`);

    const codex = "0193aaaa-0000-7000-8000-000000000044";
    const started = await tasks.start(AGENT, {
      taskId: codex,
      executor: "codex",
      prompt: "Go",
      mcpToken: SERVER_TOKEN,
    });
    expect(started.command).toContain("env_vars");
    expect(started.command).not.toContain(SERVER_TOKEN);
    expect(tasks.mcpTask(codex)?.serverToken).toBe(SERVER_TOKEN);

    // No token (an older server), or a shell command: no tools of ours, as before.
    const plain = "0193aaaa-0000-7000-8000-000000000045";
    await tasks.start(AGENT, { taskId: plain, executor: "claude", prompt: "Build the spec" });
    expect(tasks.mcpTask(plain)).toBeNull();
    expect(JSON.parse(read(plain, "mcp.json")).mcpServers.agentes.env.AGENTES_MCP_TASK).toBe("local");
    expect(read(plain, "stdin.txt")).toBe("Build the spec");
    const shell = "0193aaaa-0000-7000-8000-000000000046";
    await tasks.start(AGENT, { taskId: shell, executor: "shell", command: "true", mcpToken: SERVER_TOKEN });
    expect(tasks.mcpTask(shell)).toBeNull();
  },
);

test("an agent-tools task's MCP process lists the server's tools and its prompt; prompts never leave the computer", async () => {
  const asked: string[] = [];
  const input = new PassThrough();
  const output = new PassThrough();
  const lines: string[] = [];
  output.on("data", (chunk: Buffer) => lines.push(...chunk.toString().split("\n").filter(Boolean)));
  const lookup = { name: "notion_search", description: "Search Notion", inputSchema: { type: "object" } };
  const server = runMcpServer({
    taskId: TASK,
    socketPath: "/nonexistent.sock",
    token: "tok-123456789",
    input,
    output,
    context: { task: true, local: true, agentTools: true },
    ipc: async (req) => {
      asked.push(req.kind === "list" ? "list" : String(req.tool));
      return req.kind === "list" ? { ok: true, text: "", tools: [lookup] } : { ok: true, text: `ran ${req.tool}` };
    },
  });
  const send = (msg: Record<string, unknown>) => input.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);
  send({ id: 1, method: "tools/list" });
  send({ id: 2, method: "tools/call", params: { name: "notion_search", arguments: { query: "spec" } } });
  send({
    id: 3,
    method: "tools/call",
    params: { name: "permission_prompt", arguments: { tool_name: "Bash", input: { command: "npm publish" } } },
  });
  input.end();
  expect(await server).toBe(0);
  const parsed = lines.map((l) => JSON.parse(l) as { id: unknown; result?: Record<string, unknown> });
  const listed = ((parsed.find((m) => m.id === 1)?.result?.tools ?? []) as { name: string }[]).map((t) => t.name);
  expect(listed).toEqual(["permission_prompt", "notion_search"]);
  expect(parsed.find((m) => m.id === 2)?.result).toMatchObject({ content: [{ text: "ran notion_search" }] });
  expect(JSON.stringify(parsed.find((m) => m.id === 3)?.result)).toContain("deny");
  expect(asked).not.toContain("permission_prompt");
  expect(asked).toContain("notion_search");
});

test.if(process.platform !== "win32")(
  "a second socket for relays is open to whoever enters its folder, and goes with the bridge",
  async () => {
    const dir = tempDir("relays-");
    dirs.push(dir);
    const bridge = new McpBridge({ socketPath: path.join(dir, "mcp.sock"), task: () => null });
    const relays = path.join(dir, "relays.sock");
    await bridge.listenForRelays(relays);
    await bridge.listenForRelays(relays);
    expect(statSync(relays).mode & 0o777).toBe(0o666);
    await bridge.close();
    expect(existsSync(relays)).toBe(false);
  },
);

test("200 KB of rules: a task's command line keeps only the 4,000 characters it always did", () => {
  for (const executor of ["claude", "codex"] as const) {
    const args = missionExecutorArgs(
      executor,
      { configFile: "/m.json", command: ["node", "/r.mjs"], taskId: TASK, socketPath: "/s", rules: LONG_INSTRUCTIONS },
      "linux",
    );
    expect(args.join(" ")).toContain("Rule 0: every order");
    expect(longestArgument(args)).toBeLessThan(5_000);
  }
});
