import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { consoleText } from "../console-text";
import { lastLine } from "../lines";
import { Budget, type Collected, type Entry, MigrateError, noCounts, noLeft, originOf, walk } from "./collect";

/**
 * OpenMausBot and Paperclip keep their teams behind a server of their own, so they are read with the export their
 * own command line documents, run here against the app on this computer:
 * - `openmausbot team export --out FILE` (`docs/headless-cli.md`): the headless team file with its skills beside
 *   it, keys already replaced by placeholders;
 * - `paperclipai company export <id> --out DIR` (`docs/guides/board-operator/importing-and-exporting.md`): an
 *   Agent Companies package, which carries environment declarations only.
 * Both are formats the import page reads (`openmausbot.ts`, `paperclip.ts`). The command must already be installed:
 * nothing is fetched to run it.
 */

interface Ran {
  status: number | null;
  stdout: string;
  stderr: string;
  missing: boolean;
}

function run(command: string, args: string[]): Ran {
  const r = spawnSync(command, args, {
    timeout: 120_000,
    maxBuffer: 64 * 1024 * 1024,
    // A .cmd shim on Windows only starts through the shell; the arguments here are ours or checked ids.
    shell: process.platform === "win32",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const missing = (r.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
  return { status: r.status, stdout: consoleText(r.stdout ?? ""), stderr: consoleText(r.stderr ?? ""), missing };
}

/** The last line a command said, for the person: its own words on why it stopped. */
const lastSaid = (r: Ran) => (lastLine(r.stderr) ?? lastLine(r.stdout) ?? "").slice(0, 300);

/** A temporary folder for the app's export, removed once its files are in the archive (`done`). */
function staging(): string {
  return mkdtempSync(path.join(os.tmpdir(), "agentes-migrate-"));
}

function packed(source: Collected["source"], where: string, dir: string, top: string): Collected {
  const left = noLeft();
  const counts = noCounts();
  const entries: Entry[] = [];
  for (const f of walk(dir, left, new Budget())) {
    // Read now: the staging folder is removed before the archive is written.
    entries.push({ name: `${top}/${f.rel}`, source: { bytes: new Uint8Array(readFileSync(f.file)) } });
    if (/(^|\/)SKILL\.md$/.test(f.rel)) counts.skills++;
    if (/^agents\/[^/]+\/AGENTS?\.md$/.test(f.rel)) counts.agents++;
    if (/^tasks\/[^/]+\/TASK\.md$/.test(f.rel)) counts.routines++;
  }
  return { source, where, entries, counts, left, notes: [] };
}

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
type ServerName = { name: string; url?: string; env?: string[]; remote?: true };

/**
 * OpenMausBot's MCP servers (`mcpServers` in its `config.json`, the block Claude Code writes) by name, for the import
 * page's to-dos (`MCP_SERVERS_FILE` in packages/client/src/lib/import/openmausbot.ts). Only a server's name, where a URL
 * one answers and the names of a command one's variables: never a command, its arguments, a variable's value, a
 * header or a sign-in. A URL one at an address other than http(s) is `remote` with no address, so it is still named. Servers turned off are left out; an unreadable file is none.
 */
export function mcpServerNames(dataDir: string): ServerName[] {
  let servers: unknown;
  try {
    servers = (JSON.parse(readFileSync(path.join(dataDir, "config.json"), "utf8")) as { mcpServers?: unknown })
      .mcpServers;
  } catch {
    return [];
  }
  if (!servers || typeof servers !== "object" || Array.isArray(servers)) return [];
  return Object.entries(servers as Record<string, unknown>).flatMap(([name, raw]): ServerName[] => {
    const s = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    if (!name.trim() || name.length > 100 || s.enabled === false) return [];
    if (typeof s.url === "string") {
      const url = originOf(s.url);
      return [url ? { name, url } : { name, remote: true }];
    }
    const env = s.env && typeof s.env === "object" ? Object.keys(s.env).filter((k) => ENV_NAME.test(k)) : [];
    return [{ name, ...(env.length ? { env } : {}) }];
  });
}

export function collectOpenMausBot(options: { dataDir: string }): Collected {
  const dir = staging();
  try {
    // `team export` writes YAML whatever the name; the import page reads a `.json` name as JSON5 and would cut
    // unquoted `//` and `/*` (URLs, globs) out of it.
    const out = path.join(dir, "team.yaml");
    const r = run("openmausbot", ["team", "export", "--out", out]);
    if (r.missing) {
      throw new MigrateError(
        "tool_missing",
        "OpenMausBot's command isn't installed. Run `npm install -g openmausbot`, then this again. Or in the app: right-click the team › Share team… › Save file, and drop that file on agentes.chat.",
      );
    }
    if (r.status === 5) {
      // Exit 5 is also "not allowed" and "server too old" (`docs/headless-cli.md`): its own words say which.
      const said = lastSaid(r);
      throw new MigrateError(
        "not_found",
        `OpenMausBot couldn't export${said ? `: ${said}` : ""}. Open OpenMausBot, check it's up to date and you're signed in, then run this again.`,
      );
    }
    if (r.status !== 0) {
      throw new MigrateError("unreadable", `OpenMausBot's export stopped: ${lastSaid(r) || `exit ${r.status}`}`);
    }
    const servers = existsSync(out) ? mcpServerNames(options.dataDir) : [];
    if (servers.length) writeFileSync(path.join(dir, "mcp-servers.json"), `${JSON.stringify({ servers }, null, 2)}\n`);
    const found = packed("openmausbot", "the OpenMausBot running on this computer", dir, "openmausbot");
    if (servers.length === 1) found.notes.push("1 MCP server comes by name only: set it up again on agentes.chat.");
    else if (servers.length > 1) {
      found.notes.push(`${servers.length} MCP servers come by name only: set them up again on agentes.chat.`);
    }
    try {
      const team = parseYaml(readFileSync(out, "utf8")) as Record<string, unknown>;
      const lists = (key: string) => (Array.isArray(team[key]) ? (team[key] as unknown[]) : []);
      found.counts.agents = lists("bots").length;
      found.counts.channels = lists("rooms").length;
      found.counts.routines = lists("routines").length;
    } catch {}
    if (found.entries.length === 0) throw new MigrateError("nothing", "OpenMausBot exported nothing.");
    return found;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function collectPaperclip(options: { company?: string }): Collected {
  const listed = run("paperclipai", ["company", "list", "--json"]);
  if (listed.missing) {
    throw new MigrateError(
      "tool_missing",
      "Paperclip's command isn't installed. Run `npm install -g paperclipai`, then this again. Or drop the company's folder (the one with COMPANY.md) on agentes.chat.",
    );
  }
  if (listed.status !== 0) {
    throw new MigrateError(
      "not_found",
      `Paperclip didn't answer on this computer. Start it, then run this again. (${lastSaid(listed) || `exit ${listed.status}`})`,
    );
  }
  let companies: { id: string; name: string }[] = [];
  try {
    const parsed = JSON.parse(listed.stdout) as unknown;
    const rows = Array.isArray(parsed) ? parsed : ((parsed as { companies?: unknown[] }).companies ?? []);
    companies = rows.flatMap((c) => {
      const row = c as { id?: unknown; name?: unknown };
      return typeof row.id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(row.id)
        ? [{ id: row.id, name: typeof row.name === "string" ? row.name : row.id }]
        : [];
    });
  } catch {}
  if (companies.length === 0) throw new MigrateError("nothing", "Paperclip has no company on this computer.");
  const wanted = options.company?.toLowerCase();
  const company = wanted
    ? companies.find((c) => c.id.toLowerCase() === wanted || c.name.toLowerCase() === wanted)
    : companies.length === 1
      ? companies[0]
      : undefined;
  if (!company) {
    const names = companies.map((c) => `"${c.name}"`).join(", ");
    throw new MigrateError(
      "bad_args",
      wanted
        ? `Paperclip has no company "${options.company}". It has: ${names}.`
        : `Paperclip has more than one company (${names}). Run this once for each, with --company "<name>".`,
    );
  }
  const dir = staging();
  try {
    const r = run("paperclipai", [
      "company",
      "export",
      company.id,
      "--out",
      dir,
      "--include",
      "company,agents,projects,tasks,skills",
    ]);
    if (r.status !== 0) {
      throw new MigrateError("unreadable", `Paperclip's export stopped: ${lastSaid(r) || `exit ${r.status}`}`);
    }
    const found = packed("paperclip", `the Paperclip company "${company.name}"`, dir, "paperclip");
    if (found.entries.length === 0) throw new MigrateError("nothing", "Paperclip exported nothing.");
    return found;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
