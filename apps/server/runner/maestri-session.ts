import { setTimeout as delay } from "node:timers/promises";
import {
  findPullRequestUrl,
  isObject,
  isUuid,
  type MaestriAction,
  type MaestriReply,
  type MaestriSession,
} from "@agenteschat/adapters/machine-protocol";
import { redactCommon } from "@agenteschat/adapters/redact";

/** Maestri Wire v1, https://www.themaestri.app/en/docs/wire. No terminal bytes or input routes. */
export type WireCall = (
  method: "GET" | "POST" | "PUT",
  path: string,
  body?: Record<string, unknown>,
) => Promise<unknown>;
type Action = Exclude<MaestriAction, { kind: "pair" | "forget" }>;
type Start = Extract<Action, { kind: "start" }>;

const capabilities = [
  "feedSnapshots",
  "canvasWrites",
  "floorManagement",
  "terminalChat",
  "terminalDrafts",
  "terminalProcesses",
];

export function supportsMaestri(info: unknown): boolean {
  if (!isObject(info) || info.protocolVersion !== 1) return false;
  const flags = info.capabilities;
  return Array.isArray(flags) && capabilities.every((capability) => flags.includes(capability));
}

// A refused response can echo prompts, credentials or unrelated parts of a workspace.
function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("Unexpected Maestri Wire state");
}

function object(value: unknown) {
  check(isObject(value) && !Array.isArray(value));
  return value;
}

function list(value: unknown) {
  check(Array.isArray(value));
  return value.map(object);
}

function uuid(value: unknown) {
  check(isUuid(value));
  return value;
}

// Wire does not require a UUID for a preset or a transcript key. They stay out of URLs.
function opaque(value: unknown) {
  check(typeof value === "string" && /^[a-zA-Z0-9_.:-]{1,160}$/.test(value));
  return value;
}

async function projects(call: WireCall) {
  const seen = new Set<string>();
  const workspaces = list(object(await call("GET", "/api/workspaces")).workspaces);
  // Do not truncate a large list: doing so can make an ambiguous name look unique.
  check(workspaces.length <= 2000);
  return workspaces.flatMap((ws) => {
    const id = uuid(ws.id);
    check(!seen.has(id.toLowerCase()) && (ws.isLocked == null || typeof ws.isLocked === "boolean"));
    seen.add(id.toLowerCase());
    if (ws.isLocked) return [];
    check(typeof ws.name === "string");
    const name = ws.name.trim();
    const path = ws.workingDirectory;
    // The folder travels only to the server's private matcher, never to the model.
    return [
      {
        id,
        name: name && name.length <= 160 && redactCommon(name) === name ? name : id,
        ...(typeof path === "string" && path.length <= 4096 && redactCommon(path) === path ? { path } : {}),
      },
    ];
  });
}

// Use the person's default coding preset, including its account. Never launch arbitrary
// preset commands, a Maestro manager, a shell, or a command supplied by the model.
function command(agentType: unknown) {
  if (typeof agentType !== "string") return;
  switch (agentType.toLowerCase().replace(/[ _-]/g, "")) {
    case "claude":
    case "claudecode":
      return "claude";
    case "codex":
    case "codexcli":
      return "codex";
    case "opencode":
      return "opencode";
    case "gemini":
    case "geminicli":
      return "gemini";
  }
}

async function preset(call: WireCall) {
  const presets = list(object(await call("GET", "/api/agent-presets")).presets);
  const supported = presets.flatMap((p) => {
    const cli = command(p.agentType);
    if (!cli || p.isManager !== false) return [];
    // Maestri Box ships this exact Codex preset. Never pass through arbitrary preset arguments.
    const launch = cli === "codex" && p.command === "codex --no-daemon" ? "codex --no-daemon" : cli;
    if (p.command != null && p.command !== launch) return [];
    return [{ id: opaque(p.id), cli, launch, preferred: p.isDefault === true }];
  });
  if (supported.length === 1) return supported[0];
  const defaults = supported.filter((p) => p.preferred);
  return defaults.length === 1 ? defaults[0] : undefined;
}

interface Cursor {
  workspace: string;
  floor: string;
  conversation: string;
  cli: string;
  pid: number;
  client: string;
  entry?: string;
  question?: string;
}

function cursorOf(session: MaestriSession): Cursor {
  check(session.cursor && session.cursor.length <= 1500);
  const c = object(JSON.parse(session.cursor));
  check(typeof c.cli === "string" && command(c.cli) === c.cli);
  check(typeof c.pid === "number" && Number.isSafeInteger(c.pid) && c.pid > 0);
  return {
    workspace: uuid(c.workspace),
    floor: uuid(c.floor),
    conversation: opaque(c.conversation),
    cli: c.cli,
    pid: c.pid,
    client: uuid(c.client),
    entry: c.entry == null ? undefined : opaque(c.entry),
    question: c.question == null ? undefined : opaque(c.question),
  };
}

function workspacePath(id: string) {
  return `/api/workspaces/${uuid(id)}`;
}

function terminalPath(id: string) {
  return `/api/terminals/${uuid(id)}`;
}

// Wire can report an idle chat and a running terminal while only its shell exists.
// Check the actual process on this terminal, never the command line or the preview.
async function agentPid(call: WireCall, id: string, cli: string) {
  const { processes } = object(await call("GET", `${terminalPath(id)}/processes`));
  const agent = list(processes).find(
    (p) => typeof p.name === "string" && p.name.toLowerCase().replace(/\.exe$/, "") === cli,
  );
  const pid = agent?.pid;
  return typeof pid === "number" && Number.isSafeInteger(pid) && pid > 0 ? pid : undefined;
}

async function feed(call: WireCall, workspace: string, floor: string) {
  const result = object(await call("GET", `${workspacePath(workspace)}/feed?floor=${floor}`));
  const ws = object(result.workspace);
  check(ws.id === workspace && !ws.isLocked);
  return result;
}

async function newFloor(call: WireCall, workspace: string, requestId: string) {
  // The host handles non-Git workspaces by making a plain floor. Never copy
  // another terminal or fall back to the person's active floor on failure.
  const result = object(
    await call("POST", `${workspacePath(workspace)}/floors`, {
      name: `agentes-${uuid(requestId).slice(-12)}`,
      gitIsolation: true,
      copyGround: false,
    }),
  );
  check(result.ok === true);
  const id = uuid(result.floorId);
  if (result.isPending) {
    const until = Date.now() + 30_000;
    for (;;) {
      const snapshot = await feed(call, workspace, "ground");
      const ready = list(snapshot.floors).find((f) => f.id === id);
      if (ready) {
        check(!ready.isCloneMissing && !ready.isRemoving);
        break;
      }
      const pending = list(snapshot.pendingFloors).find((p) => p.id === id);
      check(pending && !pending.error && Date.now() < until);
      await delay(500);
    }
  }
  return id;
}

type Target = Pick<Cursor, "workspace" | "floor" | "cli">;

/** The feed contains every terminal, including pending approvals and private previews.
 * Select only the terminal we created on this exact floor. Never copy its screen. */
async function inspect(call: WireCall, id: string, target: Target) {
  const snapshot = await feed(call, target.workspace, target.floor);
  const floor = list(snapshot.floors).find((f) => f.id === target.floor);
  check(floor && !floor.isCloneMissing && !floor.isRemoving);
  const matches = list(snapshot.items).filter(
    (item) =>
      (item.kind === "terminal" || item.kind === "pendingPrompt") && isObject(item.terminal) && item.terminal.id === id,
  );
  const item = matches.find((candidate) => candidate.kind === "pendingPrompt") ?? matches[0];
  if (!item) return;
  const terminal = object(item.terminal);
  check(
    terminal.floorId === target.floor &&
      terminal.isManager === false &&
      (!terminal.isRunning || command(terminal.agentType) === target.cli),
  );
  const pr = isObject(floor.pullRequest) && floor.pullRequest.url;
  const branch = typeof floor.branch === "string" && floor.isGitIsolated === true ? floor.branch : undefined;
  return {
    running: terminal.isRunning === true && !terminal.isUnloaded,
    approval: item.kind === "pendingPrompt",
    branch: branch && branch.length <= 255 && redactCommon(branch) === branch ? branch : undefined,
    prUrl: typeof pr === "string" ? (findPullRequestUrl(pr) ?? undefined) : undefined,
  };
}

function chat(value: unknown, id: string) {
  const snapshot = object(value);
  check(
    snapshot.terminalId === id &&
      typeof snapshot.enabled === "boolean" &&
      typeof snapshot.status === "string" &&
      ["working", "idle", "needsAttention", "notRunning", "unloaded"].includes(snapshot.status),
  );
  return {
    conversation: opaque(snapshot.conversationId),
    enabled: snapshot.enabled,
    status: snapshot.status,
    interrupted: snapshot.turnInterrupted === true,
    hasOlder: snapshot.hasOlderOnRecord === true,
    entries: list(snapshot.entries),
  };
}

function promptText(value: string) {
  const text = value.trim().replace(/\r\n?/g, "\n");
  check(text.length > 0 && text.length <= 16_000 && !/\p{Cc}/u.test(text.replace(/[\n\t]/g, "")));
  // Chat moves out of the way for CLI slash commands. Keep special text in the conversation.
  return text.replace(/^[!#/]/, "\u200b$&");
}

function sameClient(user: Record<string, unknown>, cursor: Cursor) {
  return isUuid(user.clientMessageId) && user.clientMessageId.toLowerCase() === cursor.client.toLowerCase();
}

// A successful prompt or kill can be acknowledged with an empty body.
function acknowledged(value: unknown) {
  check(value === null || (isObject(value) && !Array.isArray(value) && value.ok !== false && !value.error));
}

async function send(call: WireCall, session: MaestriSession, cursor: Cursor, text: string) {
  // clientMessageId correlates a send, but is NOT an idempotency key. No retries.
  acknowledged(await call("POST", `${terminalPath(session.id)}/prompt`, { text, clientMessageId: cursor.client }));
  // Capture the durable entry id before the ephemeral clientMessageId drops out.
  // If this read is lost, a later poll can still correlate the send. Never send twice.
  const previous = cursor.entry;
  delete cursor.entry;
  const snapshot = await call("GET", `${terminalPath(session.id)}/chat`).catch(() => null);
  if (snapshot) {
    const current = chat(snapshot, session.id);
    check(current.enabled && current.conversation === cursor.conversation);
    const user = current.entries
      .slice()
      .reverse()
      .find((entry) => entry.role === "user");
    if (
      user &&
      user.id !== previous &&
      (user.clientMessageId == null ? user.text === text : sameClient(user, cursor))
    ) {
      cursor.entry = opaque(user.id);
    }
  }
  return {
    id: session.id,
    cursor: JSON.stringify(cursor),
    state: "working",
    branch: session.branch,
    prUrl: session.prUrl,
  } as const;
}

async function launch(call: WireCall, action: Start): Promise<MaestriReply> {
  const text = promptText(action.prompt);
  const workspace = uuid(action.projectId);
  check((await projects(call)).some((p) => p.id === workspace));
  const selected = await preset(call);
  if (!selected) return { ok: false, reason: "unsupported" };
  const floor = await newFloor(call, workspace, action.requestId);
  const target = { workspace, floor, cli: selected.cli };
  const created = object(
    await call("POST", `${workspacePath(workspace)}/terminals`, {
      floorId: floor,
      presetId: selected.id,
      command: selected.launch,
      maestroMode: false,
      monitorActivity: true,
      name:
        action.title
          .replace(/[\p{Cc}\p{Cf}]/gu, " ")
          .trim()
          .slice(0, 120) || "agentes.chat",
    }),
  );
  check(created.ok === true);
  const id = uuid(created.terminalId);
  const until = Date.now() + 20_000;
  let conversation: string | undefined;
  let previousPid: number | undefined;
  for (;;) {
    const terminal = await inspect(call, id, target);
    check(!terminal?.approval);
    if (terminal?.running) {
      const chatPath = `${terminalPath(id)}/chat`;
      // The CLI and the chat coordinator become ready independently. Enable once;
      // wait with reads only, never send into a shell or a pre-existing conversation.
      const initial = chat(
        conversation ? await call("GET", chatPath) : await call("PUT", chatPath, { enabled: true }),
        id,
      );
      // Box can acknowledge the switch before chat is enabled and insert an empty opening divider.
      check(!initial.interrupted && !initial.hasOlder);
      check(initial.entries.every((e) => e.role === "agent" && e.kind === "divider" && e.text === ""));
      conversation ??= initial.conversation;
      check(conversation === initial.conversation);
      check(initial.status === "notRunning" || initial.status === "working" || initial.status === "idle");
      // The launcher can run a short version probe first. Wait for the same agent across two reads.
      const pid = await agentPid(call, id, target.cli);
      if (pid && pid === previousPid && initial.enabled && initial.status === "idle") {
        const cursor = { ...target, pid, conversation, client: action.requestId };
        const session = await send(call, { id, state: "working", branch: terminal.branch }, cursor, text);
        return { ok: true, session };
      }
      previousPid = pid;
    } else previousPid = undefined;
    check(Date.now() < until);
    await delay(300);
  }
}

/** Forward only a canonical response to our own latest prompt. A person switching
 * slots, clearing history or sending elsewhere cannot attach their chat to this task. */
async function update(call: WireCall, action: Extract<Action, { session: MaestriSession }>): Promise<MaestriReply> {
  const { id } = action.session;
  const cursor = cursorOf(action.session);
  const base = terminalPath(id);
  const terminal = await inspect(call, id, cursor);
  check(terminal);
  const current = chat(await call("GET", `${base}/chat`), id);
  check(current.enabled && current.conversation === cursor.conversation);
  const newest = current.entries.reverse();
  const lastUser = newest.findIndex((entry) => entry.role === "user");
  const user = newest[lastUser];
  check(user && (cursor.entry ? user.id === cursor.entry : sameClient(user, cursor)));
  cursor.entry = opaque(user.id);
  const answer = newest.slice(0, lastUser).find((entry) => entry.role === "agent" && entry.kind === "final");
  const session: MaestriSession = {
    id,
    state: "working",
    branch: terminal.branch,
    prUrl: terminal.prUrl ?? action.session.prUrl,
  };
  const stopped =
    current.interrupted || !terminal.running || current.status === "unloaded" || current.status === "notRunning";
  if (action.kind === "stop" && (terminal.approval || current.status === "working" || !answer || answer.question)) {
    if (!stopped) {
      check((await agentPid(call, id, cursor.cli)) === cursor.pid);
      acknowledged(await call("POST", `${base}/kill`));
    }
    session.state = "stopped";
  } else if (action.kind === "send") {
    check(!stopped && !terminal.approval);
    if (cursor.question)
      check(current.status !== "working" && answer?.id === cursor.question && isObject(answer.question));
    else check(!answer?.question && !(current.status === "needsAttention" && !answer));
    check((await agentPid(call, id, cursor.cli)) === cursor.pid);
    const next = { ...cursor, client: uuid(action.requestId), question: undefined };
    return { ok: true, session: await send(call, session, next, promptText(action.prompt)) };
  } else if (stopped) session.state = "stopped";
  else if (terminal.approval) {
    session.state = "waiting";
    session.approvalRequired = true;
  } else if (current.status !== "working") {
    if (answer) {
      check(typeof answer.text === "string");
      cursor.question = isObject(answer.question) ? opaque(answer.id) : undefined;
      session.state = cursor.question ? "waiting" : "completed";
      session.text = redactCommon(answer.text).trim().slice(0, 8000) || undefined;
      session.prUrl ??= findPullRequestUrl(session.text) ?? undefined;
    } else if (current.status === "needsAttention") session.state = "waiting";
  }
  session.cursor = JSON.stringify(cursor);
  return { ok: true, session };
}

export async function maestriSession(action: Action, call: WireCall, info: unknown): Promise<MaestriReply> {
  if (!supportsMaestri(info)) return { ok: false, reason: "unsupported" };
  if (!isObject(info) || info.role !== "owner") return { ok: false, reason: "read_only" };
  if (action.kind === "projects") {
    const available = await projects(call);
    // A setup issue can be fixed before chat opens a thread. Keep preset and account data local.
    if (action.forLaunch && available.length && !(await preset(call)))
      return { ok: true, projects: available, needsPreset: true };
    return { ok: true, projects: available };
  }
  if (action.kind === "start") return launch(call, action);
  return update(call, action);
}
