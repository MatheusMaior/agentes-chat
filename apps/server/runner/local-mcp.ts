import type { ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import type { EventEmitter } from "node:events";
import type { Socket } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  LOCAL_MCP_LIMITS,
  LOCAL_MCP_VAR,
  type LocalMcpServerInfo,
  type LocalMcpTurn,
  localMcpNameOk,
  localToolNames,
} from "@agenteschat/adapters/machine-protocol";
import { parseSecretBox, redactSecrets } from "@agenteschat/adapters/secret-box";
import { spawnBehind } from "./exec";
import { readSmallJson, writeJson } from "./json-file";
import { type RunnerVault, VaultOpening } from "./vault";

/**
 * The computer owner's own MCP servers for an agent's turn (ADR 0032, addendum 2026-12-02). Only the names leave this
 * computer: a server's command, arguments, env and headers are read from the owner's `~/.claude.json` here, when a
 * turn that picked it starts, and copied into that turn's own MCP config. A server with Vault keys starts through the
 * runner (`agentes-runner mcp --relay-local`), with the keys in its own environment only, never in Claude Code's, a
 * file or a command line (ADR 0144 addendum 2026-12-02).
 */

/** `.claude.json` also holds the CLI's projects: one larger than this isn't read. */
const CONFIG_MAX_BYTES = 4 * 1024 * 1024;

/** One server as Claude Code keeps it in `mcpServers`. */
export interface LocalMcpDef {
  type?: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
}

/** The folder Claude Code keeps the computer's own config in. */
export const ownClaudeConfigDir = () => process.env.CLAUDE_CONFIG_DIR || homedir();

/** The owner's user-scope servers (`claude mcp add --scope user`), by name; none when the file can't be read. */
export function localMcpDefs(configDir = ownClaudeConfigDir()): Map<string, LocalMcpDef> {
  const config = readSmallJson(join(configDir, ".claude.json"), CONFIG_MAX_BYTES, true) as {
    mcpServers?: unknown;
  } | null;
  const out = new Map<string, LocalMcpDef>();
  const servers = config?.mcpServers;
  if (!servers || typeof servers !== "object" || Array.isArray(servers)) return out;
  for (const [name, def] of Object.entries(servers as Record<string, unknown>)) {
    if (!localMcpNameOk(name) || !def || typeof def !== "object" || Array.isArray(def)) continue;
    out.set(name, def as LocalMcpDef);
    if (out.size >= LOCAL_MCP_LIMITS.servers) break;
  }
  return out;
}

const kindOf = (def: LocalMcpDef): LocalMcpServerInfo["type"] =>
  def.type === "http" || def.type === "sse" ? def.type : def.url && !def.command ? "http" : "stdio";

const VAR_REF = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g;
const strings = (v: unknown): string[] =>
  typeof v === "string" ? [v] : Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
const values = (v: unknown): [string, string][] =>
  v && typeof v === "object" && !Array.isArray(v)
    ? Object.entries(v as Record<string, unknown>).flatMap(([k, x]) => (typeof x === "string" ? [[k, x]] : []))
    : [];

/**
 * What a server waits for: each `${VAR}` its env, URL or headers name, and each env variable it leaves empty. Names
 * only, never a value: a Vault key of that name can fill it. Not its command or arguments: a key never goes there. A
 * variable named only as `${VAR:-default}` (a default that isn't empty) is `optional`: it starts without it. One also
 * named without a default anywhere, its command line included, stays in `needs`.
 */
export function needsOf(def: LocalMcpDef): { needs: string[]; optional: string[] } {
  const needs = new Set<string>();
  const withDefault = new Set<string>();
  const texts = [...strings(def.url), ...values(def.env).map(([, v]) => v), ...values(def.headers).map(([, v]) => v)];
  for (const t of texts) for (const m of t.matchAll(VAR_REF)) if (m[1]) (m[2] ? withDefault : needs).add(m[1]);
  for (const [k, v] of values(def.env)) if (v === "" && LOCAL_MCP_VAR.test(k)) needs.add(k);
  for (const t of [...strings(def.command), ...strings(def.args)])
    for (const m of t.matchAll(VAR_REF)) if (m[1] && !m[2] && withDefault.has(m[1])) needs.add(m[1]);
  return {
    needs: [...needs].slice(0, LOCAL_MCP_LIMITS.needs),
    optional: [...withDefault].filter((n) => !needs.has(n)).slice(0, LOCAL_MCP_LIMITS.needs),
  };
}

/** `executors.claude.mcpServers`: what `hello` says of them, names only. */
export function localMcpServers(configDir = ownClaudeConfigDir()): LocalMcpServerInfo[] {
  return [...localMcpDefs(configDir)].map(([name, def]) => {
    const { needs, optional } = needsOf(def);
    return { name, type: kindOf(def), ...(needs.length ? { needs } : {}), ...(optional.length ? { optional } : {}) };
  });
}

/** `${VAR}` and `${VAR:-default}` filled from `vars`, else left as the server's own config says. */
const expand = (text: string, vars: Record<string, string | undefined>) =>
  text.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (whole, name: string, fallback?: string) => {
    const v = vars[name];
    return v !== undefined && v !== "" ? v : fallback !== undefined ? fallback : whole;
  });

/** How the runner starts a server that has keys (`relay-local`): never written anywhere. */
export interface LocalSpawn {
  command: string;
  args: string[];
  env: Record<string, string>;
  /** The opened values, hidden from what the server answers. */
  secrets: { name: string; value: string }[];
}

/** The keys a turn brought, opened (`VaultOpening`): by server, each variable's value. */
export type LocalKeys = Map<string, Record<string, string>>;

/**
 * Opens the turn's boxes, each bound to its server and variable (`vaultAad` use `mcp`). A box that doesn't open leaves
 * its server out of the turn; the others load. The key is spent whatever comes of it.
 */
export async function openLocalKeys(vault: RunnerVault, agentId: string, turn: LocalMcpTurn): Promise<LocalKeys> {
  const out: LocalKeys = new Map();
  if (!turn.keyId) return out;
  const opening = new VaultOpening(vault, agentId);
  try {
    for (const s of turn.servers ?? []) {
      if (!s.keys?.length) continue;
      const opened: Record<string, string> = {};
      try {
        for (const k of s.keys.slice(0, LOCAL_MCP_LIMITS.keys)) {
          if (!LOCAL_MCP_VAR.test(k.name)) throw new Error("bad name");
          const box = parseSecretBox(k.box);
          if (!box) throw new Error("bad box");
          opened[k.name] = await opening.open(turn.keyId, box, { kind: "mcp", server: s.name, name: k.name }, k.name);
        }
        out.set(s.name, opened);
      } catch {
        // left out: its tools are missing this turn
      }
    }
  } finally {
    opening.close();
  }
  return out;
}

/**
 * What tells two turns' servers apart for the process signature: names, a hash of each one's opened keys, and the
 * tools each hides (they are the process's deny rules).
 */
export function localSignature(turn: LocalMcpTurn | undefined, keys: LocalKeys | undefined) {
  if (!turn) return null;
  return (turn.servers ?? [])
    .map((s) => {
      const opened = keys?.get(s.name);
      const hash = opened
        ? createHash("sha256")
            .update(JSON.stringify(Object.entries(opened).sort()))
            .digest("hex")
            .slice(0, 16)
        : null;
      return [s.name, s.keys?.length ? hash : null, [...(s.hidden ?? [])].sort().join(",")] as const;
    })
    .sort((a, b) => a[0].localeCompare(b[0]));
}

/** Claude Code's name for a server's tools: each character outside `[A-Za-z0-9_-]` becomes `_` (`localMcpNameOk`). */
export const toolPrefixOf = (server: string) => `mcp__${server.replace(/[^A-Za-z0-9_-]/g, "_")}__`;

/**
 * The deny rules of a turn's hidden tools (`OWN_MCP_TOOLS_PROTOCOL`), for the servers it loads (`loaded`, as named in
 * its MCP config): Claude Code takes a denied tool out of the model's tool list, so the agent never sees it.
 */
export function hiddenToolRules(turn: LocalMcpTurn | undefined, loaded: readonly string[]): string[] {
  return (turn?.servers ?? []).flatMap((s) =>
    loaded.includes(s.name) ? localToolNames(s.hidden).map((tool) => `${toolPrefixOf(s.name)}${tool}`) : [],
  );
}

/**
 * Each loaded server's tools as Claude Code's `init` lists them, with the ones the turn hides (a deny rule takes them
 * off the list): what the owner picks from. A server with none listed (it didn't start) keeps what was seen before.
 */
export function localToolsOf(
  init: Record<string, unknown>,
  turn: LocalMcpTurn | undefined,
  loaded: readonly string[],
): Record<string, string[]> {
  const listed = Array.isArray(init.tools) ? init.tools.filter((t): t is string => typeof t === "string") : [];
  const out: Record<string, string[]> = {};
  for (const name of loaded) {
    const prefix = toolPrefixOf(name);
    const hidden = (turn?.servers ?? []).find((s) => s.name === name)?.hidden ?? [];
    const tools = listed.filter((t) => t.startsWith(prefix)).map((t) => t.slice(prefix.length));
    if (tools.length) out[name] = localToolNames([...tools, ...hidden].sort());
  }
  return out;
}

/**
 * The tools each of the owner's servers was last seen with (`localToolsOf`), kept in the runner's home so a restart
 * still reports them (`LocalMcpServerInfo.tools`).
 */
export class LocalToolsSeen {
  private seen: Record<string, string[]>;
  constructor(private file: string | null) {
    const read = file ? readSmallJson(file, 1024 * 1024) : null;
    this.seen = {};
    if (read && typeof read === "object" && !Array.isArray(read)) {
      for (const [name, tools] of Object.entries(read as Record<string, unknown>).slice(0, LOCAL_MCP_LIMITS.servers)) {
        if (localMcpNameOk(name)) this.seen[name] = localToolNames(tools);
      }
    }
  }

  /** Whether anything changed. */
  note(tools: Record<string, string[]>): boolean {
    let changed = false;
    for (const [name, list] of Object.entries(tools)) {
      if (!localMcpNameOk(name) || JSON.stringify(this.seen[name] ?? []) === JSON.stringify(list)) continue;
      this.seen[name] = list;
      changed = true;
    }
    if (changed && this.file) {
      try {
        writeJson(this.file, this.seen);
      } catch {
        // kept in memory: the next change writes it again
      }
    }
    return changed;
  }

  /** `servers` with the tools each was seen with. */
  add(servers: LocalMcpServerInfo[]): LocalMcpServerInfo[] {
    return servers.map((s) => (this.seen[s.name]?.length ? { ...s, tools: this.seen[s.name] } : s));
  }
}

/**
 * The turn's servers as entries of its own MCP config. A server without keys is copied as the owner wrote it (Claude
 * Code fills its `${VAR}`s from its own env). One with keys becomes the relay (`relay`), and how to start it goes in
 * `spawns`. A server the turn picked that the owner's config no longer has, or whose keys didn't open, is left out.
 */
export function localMcpEntries(
  turn: LocalMcpTurn,
  defs: Map<string, LocalMcpDef>,
  keys: LocalKeys,
  relay: ((name: string) => Record<string, unknown>) | null,
): { entries: Record<string, unknown>; spawns: Map<string, LocalSpawn> } {
  const entries: Record<string, unknown> = {};
  const spawns = new Map<string, LocalSpawn>();
  for (const s of turn.servers ?? []) {
    const def = defs.get(s.name);
    if (!def || !localMcpNameOk(s.name)) continue;
    if (!s.keys?.length) {
      entries[s.name] = def;
      continue;
    }
    const opened = keys.get(s.name);
    if (!opened || !relay || kindOf(def) !== "stdio" || typeof def.command !== "string") continue;
    const vars = { ...process.env, ...opened };
    const env: Record<string, string> = {};
    for (const [k, v] of values(def.env)) env[k] = expand(v, vars);
    // The command line from the computer's own env only: any local user can read a process's arguments (`ps`).
    spawns.set(s.name, {
      command: expand(def.command, process.env),
      args: strings(def.args).map((a) => expand(a, process.env)),
      env: { ...env, ...opened },
      secrets: Object.entries(opened).map(([name, value]) => ({ name, value })),
    });
    entries[s.name] = relay(s.name);
  }
  return { entries, spawns };
}

/** Each value as it is and as JSON writes it inside a string: a server's answer is JSON lines. */
export function hidden(secrets: { name: string; value: string }[]) {
  const all = secrets.flatMap((s) => {
    const escaped = JSON.stringify(s.value).slice(1, -1);
    return escaped === s.value ? [s] : [s, { name: s.name, value: escaped }];
  });
  return (text: string) => redactSecrets(text, all);
}

/**
 * The daemon's half of `relay-local`: starts the server in `cwd` with its keys in its environment, and moves bytes
 * between it and the relay. Each line it answers has the opened values hidden. Its stderr goes nowhere: a server
 * may print its config there.
 */
export function serveLocal(socket: Socket, spawnDef: LocalSpawn, cwd: string, rest: string): ChildProcess {
  const child = spawnBehind(spawnDef.command, spawnDef.args, {
    cwd,
    env: { ...process.env, ...spawnDef.env },
    stdio: ["pipe", "pipe", "ignore"],
    windowsHide: true,
  });
  const hide = hidden(spawnDef.secrets);
  let buf = "";
  let spoke = false;
  child.stdout?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => {
    spoke = true;
    buf += chunk;
    const nl = buf.lastIndexOf("\n");
    if (nl < 0) return;
    socket.write(hide(buf.slice(0, nl + 1)));
    buf = buf.slice(nl + 1);
  });
  let ended = false;
  const done = (why: string | null) => {
    if (ended) return;
    ended = true;
    if (buf) socket.write(hide(buf));
    buf = "";
    // Never a word from it: the relay says why and fails (`runMcpRelay`), instead of the CLI seeing a quiet close.
    if (!spoke && why && !socket.destroyed) socket.end(`${JSON.stringify({ ok: false, error: hide(why) })}\n`);
    else socket.end();
  };
  const events = child as unknown as EventEmitter;
  events.on("error", (err: Error) => done(`This MCP server didn't start: ${err.message}`));
  events.on("exit", (code: number | null) =>
    done(code ? `This MCP server stopped before answering (exit code ${code}).` : null),
  );
  socket.on("error", () => {});
  socket.once("close", () => {
    if (child.exitCode === null) child.kill();
  });
  if (rest) child.stdin?.write(rest);
  socket.pipe(child.stdin as NodeJS.WritableStream).on("error", () => {});
  return child;
}
