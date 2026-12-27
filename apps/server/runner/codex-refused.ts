import { closeSync, fstatSync, openSync, readdirSync, readSync } from "node:fs";
import path from "node:path";
import { CODEX_MCP_SERVER } from "./mcp";

/**
 * The calls a `chat` turn of Codex goes on after: those that never ran (ADR 0137).
 *
 * From 0.178.0 `codex exec --json` reports a call with no item of its own as a bare `tool_call`: a name, with no
 * result, error or status. A tool of Codex's own that ran and a call Codex only refused look the same there, so the
 * name alone clears nothing but our bridge's tools: a call that reaches an MCP server, ours or another, always has its
 * own `mcp_tool_call`, with the server's name in a field of its own.
 *
 * For any other name the proof is the session file Codex keeps (`sessions` in its home): it queues a call's result
 * there before it sends the event, and answers a tool it doesn't have with a fixed sentence before anything runs, as
 * its tools for MCP resources do a server it doesn't have or arguments it can't read. Without that proof (no file,
 * another wording, a new format) the turn stops. Codex's log on stderr says the same but writes the model's own text
 * unescaped, so a call could write its own proof there.
 */

/** The call a bare `tool_call` reports as over. A start is never one: what starts may still run (`exec`). */
export function endedBareCall(ev: Record<string, unknown>): string | null {
  const item = (ev.item ?? {}) as Record<string, unknown>;
  if (ev.type !== "item.completed" || item.type !== "tool_call") return null;
  return typeof item.tool === "string" && item.tool ? item.tool : null;
}

/**
 * The names a bare `tool_call` gives our bridge's tools (`tools`: the run's, space-separated): Codex joins the namespace
 * and the tool with nothing between them, so only whole names count. A prefix would take in a server whose name starts
 * with ours.
 */
export const ourBareCalls = (tools = ""): ReadonlySet<string> =>
  new Set(
    tools
      .split(" ")
      .filter(Boolean)
      .map((tool) => `mcp__${CODEX_MCP_SERVER}${tool}`),
  );

/**
 * Codex's tools for MCP resources. One that runs has an `mcp_tool_call` of its own, which the turn's check reads, so its
 * answer says nothing about the bare calls of the same name.
 */
const RESOURCE_TOOLS: ReadonlySet<string> = new Set([
  "list_mcp_resources",
  "list_mcp_resource_templates",
  "read_mcp_resource",
]);
// The whole answer, or its start: Codex's own words. The model writes the server's name, whatever is in it.
const RESOURCE_REFUSAL =
  /^(unknown MCP server '[\s\S]*' for the selected environment$|(server|uri) must be provided$|failed to parse function arguments: )/;

/** The end of a session file that is read: a turn's latest calls. A call further back has no proof. */
const TAIL_BYTES = 1024 * 1024;
/** Codex writes the file from another task: usually there already (1 ms on 0.180.0), looked for again for half a second. */
const WAITS_MS = [0, 5, 20, 75, 150, 250];

/** `thread`'s session file: `sessions/<year>/<month>/<day>/rollout-<local time>-<thread>.jsonl`, the newest day first. */
export function codexSessionFile(codexHome: string, thread: string): string | null {
  if (!/^[0-9a-f-]{36}$/i.test(thread)) return null;
  const find = (dir: string, depth: number): string | null => {
    let names: string[];
    try {
      names = readdirSync(dir).sort().reverse();
    } catch {
      return null;
    }
    if (depth === 0) {
      const name = names.find((n) => n.startsWith("rollout-") && n.endsWith(`-${thread}.jsonl`));
      return name ? path.join(dir, name) : null;
    }
    for (const name of names) {
      const found = /^\d+$/.test(name) ? find(path.join(dir, name), depth - 1) : null;
      if (found) return found;
    }
    return null;
  };
  return find(path.join(codexHome, "sessions"), 3);
}

function tail(file: string): string {
  const fd = openSync(file, "r");
  try {
    const { size } = fstatSync(fd);
    const buffer = Buffer.alloc(Math.min(size, TAIL_BYTES));
    return buffer.toString("utf8", 0, readSync(fd, buffer, 0, buffer.length, size - buffer.length));
  } finally {
    closeSync(fd);
  }
}

/**
 * What a session's records say of the calls to `tool` since `since` (ms): true once `count` of them were refused before
 * running, false when one got any other answer (a resource tool's aside), null while the file doesn't say.
 */
export function refusedIn(records: string, tool: string, since: number, count: number): boolean | null {
  const calls = new Set<unknown>();
  let refused = 0;
  for (const line of records.split("\n")) {
    if (!line.includes("_call")) continue;
    let record: { timestamp?: unknown; type?: unknown; payload?: Record<string, unknown> };
    try {
      record = JSON.parse(line);
    } catch {
      // Cut by the tail, or still being written.
      continue;
    }
    const { payload } = record;
    if (record.type !== "response_item" || !payload || !(Date.parse(String(record.timestamp)) >= since)) continue;
    if (payload.type === "function_call" || payload.type === "custom_tool_call") {
      if (`${payload.namespace ?? ""}${payload.name}` === tool) calls.add(payload.call_id);
    } else if (payload.type === "function_call_output" || payload.type === "custom_tool_call_output") {
      if (!calls.has(payload.call_id)) continue;
      const custom = payload.type === "custom_tool_call_output" ? "custom tool " : "";
      const { output } = payload;
      const resource = RESOURCE_TOOLS.has(tool);
      if (output === `unsupported ${custom}call: ${tool}`) refused++;
      else if (resource && typeof output === "string" && RESOURCE_REFUSAL.test(output)) refused++;
      else if (!resource) return false;
    }
  }
  return refused >= count ? true : null;
}

/** Whether Codex refused, before running anything, each of the `count` calls to `tool` its thread made since `since`. */
export async function codexRefused(
  session: { home: string; thread: string | undefined; since: number },
  tool: string,
  count: number,
): Promise<boolean> {
  let file: string | null = null;
  for (const wait of WAITS_MS) {
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
    file ??= session.thread ? codexSessionFile(session.home, session.thread) : null;
    if (!file) continue;
    let said: boolean | null = null;
    try {
      said = refusedIn(tail(file), tool, session.since, count);
    } catch {
      // Gone or unreadable: no proof.
    }
    if (said !== null) return said;
  }
  return false;
}
