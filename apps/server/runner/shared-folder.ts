import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { ALL_AGENTS, type RunnerAccess } from "@agenteschat/adapters/machine-protocol";
import { readStoredConfig } from "./config";
import { agentId8 } from "./paths";
import { type RunCommand, runSync } from "./service";

/**
 * The computer's shared folder (ADR 0115): one folder every agent on it reads and writes, for what several of them
 * need (a cloned repository, a downloaded dataset, a CLI in `bin/`) so each doesn't fetch it again.
 *
 * System mode: `/srv/agentes/shared`, root's, of the group `agentes-shared` every agent's user joins (setgid, so
 * what is made inside keeps the group), with default ACLs so files made there stay writable by the group whatever
 * the agent's umask. Root makes the folder and `bin/` once and never changes anything inside it: an agent may
 * have put a link anywhere there. On the server's own computer every organization's runner has a folder and a
 * group of its own, so nothing crosses between organizations.
 *
 * Single-user mode (every agent as the person's own user): `<workspace>/shared`, nothing more to it.
 */
export const SHARED_ROOT = "/srv/agentes";
export const SHARED_DIR = `${SHARED_ROOT}/shared`;
export const SHARED_GROUP = "agentes-shared";
/** Each agent's link to it, in its home (system mode): the shell, the desktop and its `bin/` go through it. */
export const SHARED_LINK = "shared";
/**
 * System mode: the env var holding the agent's shared `bin/`, which is never on its PATH. The runner's own launches
 * (`resolveCommand`) never look there either: a `claude` another agent put there would run with this agent's sign-in.
 */
export const SHARED_BIN_ENV = "AGENTES_SHARED_BIN";

export interface SharedSpec {
  path: string;
  /** System mode: the group of the agents' users. */
  group?: string;
}

export interface SystemShared extends Required<SharedSpec> {
  old?: Required<SharedSpec>;
}

/** On the server's own computer, each organization's runner's group: this and its id. */
const ORG_SHARED_GROUP = "agentes-sh-";

/** System mode's folder and group; `id` on the server's own computer (one per organization's runner: `orgShared`). */
export const systemShared = (id?: string): Required<SharedSpec> =>
  id
    ? { path: `${SHARED_ROOT}/shared-${id}`, group: `${ORG_SHARED_GROUP}${id}` }
    : { path: SHARED_DIR, group: SHARED_GROUP };

/** Whether a group is one organization's runner's on the server's own computer (`systemShared` with an `id`). */
export const isOrgSharedGroup = (name: string) => name.startsWith(ORG_SHARED_GROUP);

/** What names an organization's home on the server's own computer, as `host.ts` reads them. */
const ORG_HOME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * No other organization's runner here has `machineId`'s first 8. An organization's home that can't be read counts as
 * one that might; a folder that is no organization's (a backup, `lost+found`) says nothing.
 */
function onlyOneWithId8(home: string, machineId: string): boolean {
  const orgs = path.dirname(home);
  try {
    return readdirSync(orgs)
      .filter((name) => ORG_HOME.test(name) && name !== path.basename(home))
      .every((name) => agentId8(readStoredConfig(path.join(orgs, name))?.machineId) !== agentId8(machineId));
  } catch {
    return false;
  }
}

export function orgShared(home: string, machineId: string, exists: (p: string) => boolean = existsSync): SystemShared {
  const old = systemShared(agentId8(machineId));
  const own = systemShared(machineId.slice(-12));
  if (!exists(own.path) && exists(old.path) && onlyOneWithId8(home, machineId)) return old;
  return { ...own, old };
}

const ACL = "g:%g:rwx,d:g:%g:rwX,d:m::rwX,d:o::-";

/**
 * Makes system mode's folder as root: the group, the folder (2770, root and the group) with its ACLs, and `bin/`
 * where there is none (with a umask that leaves it the group's, never a chmod inside the folder). Without
 * `setfacl` (the `acl` package) it still works, but what an agent makes there is the group's to read only, until
 * it says otherwise (`chmod g+w`). Returns what went wrong, for the log; nothing when all is set.
 */
export function ensureSystemShared(spec: Required<SharedSpec>, run: RunCommand = runSync): string[] {
  const problems: string[] = [];
  const step = (file: string, args: string[]) => {
    const r = run(file, args);
    if (r.code !== 0) problems.push(`${file} failed (${r.code}): ${r.output.slice(0, 200)}`);
    return r.code === 0;
  };
  if (!step("groupadd", ["--system", "-f", spec.group])) return problems;
  if (!step("install", ["-d", "-m", "0755", "-o", "root", "-g", "root", path.dirname(spec.path)])) return problems;
  if (!step("install", ["-d", "-m", "2770", "-o", "root", "-g", spec.group, spec.path])) return problems;
  step("setfacl", ["-m", ACL.replaceAll("%g", spec.group), spec.path]);
  step("sh", ["-c", 'umask 007 && mkdir -p -- "$1"', "sh", path.join(spec.path, "bin")]);
  return problems;
}

/**
 * Single-user mode (every agent the runner's own user): a PATH with the shared folder's `bin/` at its end, so a CLI
 * an agent put there (a Node it downloaded) runs by its name in every process of the agents', their subagents and
 * the terminal included, and the computer's own tools still come first. Nothing crosses users here: they are all
 * one. System mode never does this (`SHARED_BIN_ENV`).
 */
export function withSharedBin(pathVar: string | undefined, shared: string | null | undefined): string | undefined {
  if (!shared) return pathVar;
  const bin = path.join(shared, "bin");
  const parts = (pathVar ?? "").split(path.delimiter).filter(Boolean);
  return parts.includes(bin) ? pathVar : [...parts, bin].join(path.delimiter);
}

/**
 * Adds the shared folder's `bin/` to `env`'s PATH in place. On Windows a plain copy of `process.env`
 * (`{ ...process.env }`) carries `Path` instead of `PATH`, so reading `env.PATH` directly yields `undefined`
 * and would overwrite `PATH` with only `shared/bin`. Look up the existing key case-insensitively and update it
 * in place.
 */
export function applySharedBin(
  env: Record<string, string | undefined>,
  shared: string | null | undefined,
  platform: NodeJS.Platform = process.platform,
): void {
  if (!shared) return;
  const key = platform === "win32" ? (Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH") : "PATH";
  const updated = withSharedBin(env[key], shared);
  if (updated) env[key] = updated;
}

/** How often what agents brought into system mode's folder is handed to the group (`shareAgentFiles`). */
export const SHARED_FIX_MS = 60_000;

/**
 * Who owns entries the other agents can't change, one uid a line: an entry not of the group, a folder made
 * elsewhere and moved in (no setgid bit, so no default ACL either), a file the group can't read and write. The
 * default ACL only covers what is created in place: `mv` keeps a file's mode and group, `cp`, `tar` and `unzip`
 * give it the source's mode. `-P` follows no link.
 */
const OWNERS_TO_FIX = [
  "d=$1 g=$2",
  'find -P "$d" \\( ! -group "$g" -o -type d ! -perm -2070 -o -type f ! -perm -060 \\) -printf "%U\\n" 2>/dev/null | sort -u',
].join("\n");

/**
 * Run as the agent itself: only the owner may chmod or chgrp a file, and as the agent a link another agent swapped
 * in can only reach what this agent could change anyway. `-h`: a link's own group, never its target's.
 */
export const OWN_FILES_FIX = [
  "d=$1 g=$2 a=$3 u=$(id -u)",
  'find -P "$d" -user "$u" ! -group "$g" -exec chgrp -h "$g" {} + 2>/dev/null',
  'find -P "$d" -user "$u" -type d ! -perm -2070 -exec chmod g+rwxs {} + -exec setfacl -m "$a" {} + 2>/dev/null',
  'find -P "$d" -user "$u" -type f ! -perm -060 -exec chmod g+rwX {} + 2>/dev/null',
  "exit 0",
].join("\n");

export type ExecAsync = (file: string, args: string[]) => Promise<{ stdout: string }>;

/**
 * System mode: every agent's files in the folder that the others couldn't change become the group's, read and
 * write, by the agent that owns them. Root only lists who owns such files; each of those agents fixes its own.
 * Returns what went wrong, for the log.
 */
export async function shareAgentFiles(
  spec: Required<SharedSpec>,
  users: { user: string; uid: number }[],
  exec: ExecAsync = execFileAsync,
): Promise<string[]> {
  let owners: Set<number>;
  try {
    const { stdout } = await exec("nice", ["-n", "19", "sh", "-c", OWNERS_TO_FIX, "sh", spec.path, spec.group]);
    owners = new Set(stdout.split("\n").filter(Boolean).map(Number));
  } catch (err) {
    return [`couldn't list the shared folder: ${err instanceof Error ? err.message : String(err)}`];
  }
  const problems: string[] = [];
  const acl = ACL.replaceAll("%g", spec.group);
  for (const u of users) {
    if (!owners.has(u.uid)) continue;
    const fix = ["-n", "19", "/usr/sbin/runuser", "-u", u.user, "--", "sh", "-c", OWN_FILES_FIX, "sh"];
    try {
      await exec("nice", [...fix, spec.path, spec.group, acl]);
    } catch (err) {
      problems.push(`${u.user} couldn't share its files: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return problems;
}

/** Single-user mode's folder, made where missing. */
export function ensureSingleShared(workspaceReal: string): string {
  const dir = path.join(workspaceReal, "shared");
  mkdirSync(path.join(dir, "bin"), { recursive: true });
  return dir;
}

export const UNLINK_OLD = 'if [ "$(readlink -- "$1")" = "$2" ]; then rm -- "$1"; fi';

/**
 * An agent's user joins the shared folder (system mode, at its first request after the runner starts): the group,
 * for its next processes, and the link in its home, made as the agent itself (root never writes where the agent
 * may have put a link). A home that already has something by that name keeps it, unless it is the link to the folder
 * this runner had before (`old`), whose group the user leaves. Errors are the caller's to log.
 */
export function joinShared(user: string, home: string, spec: SystemShared, run: RunCommand = runSync) {
  const problems: string[] = [];
  const link = path.join(home, SHARED_LINK);
  if (spec.old) {
    const groups = run("id", ["-nG", user]);
    if (groups.code !== 0) problems.push(`id failed (${groups.code}): ${groups.output.slice(0, 200)}`);
    if (groups.output.split(/\s+/).includes(spec.old.group)) {
      const left = run("gpasswd", ["-d", user, spec.old.group]);
      if (left.code !== 0) problems.push(`gpasswd failed (${left.code}): ${left.output.slice(0, 200)}`);
    }
    run("/usr/sbin/runuser", ["-u", user, "--", "sh", "-c", UNLINK_OLD, "sh", link, spec.old.path]);
  }
  const g = run("usermod", ["-aG", spec.group, user]);
  if (g.code !== 0) problems.push(`usermod failed (${g.code}): ${g.output.slice(0, 200)}`);
  run("/usr/sbin/runuser", ["-u", user, "--", "ln", "-s", spec.path, link]);
  return problems;
}

/**
 * `access` with the shared folder granted to every agent (ADR 0115), unless it already is. First, since the server
 * keeps only the first `ACCESS_LIMITS.folders` of a report.
 */
export function withShared(access: RunnerAccess, shared: string | null): RunnerAccess {
  if (!shared || (access.folders[0]?.path === shared && access.folders[0].agents.includes(ALL_AGENTS))) return access;
  return {
    ...access,
    folders: [{ path: shared, agents: [ALL_AGENTS] }, ...access.folders.filter((f) => f.path !== shared)],
  };
}

const execFileAsync = promisify(execFile);

/** How often the shared folder's size is measured: `du` walks every file there. */
export const SHARED_SIZE_MS = 3600_000;

/** `du -sk`'s total in GB (one decimal); null when it printed none. */
export function duGb(stdout: string): number | null {
  const kb = Number.parseInt(stdout.trim(), 10);
  return Number.isFinite(kb) ? Math.round((kb / 2 ** 20) * 10) / 10 : null;
}

/** The folder's size in GB, measured at the lowest priority; null where it can't be (Windows). */
export async function sharedSizeGb(dir: string): Promise<number | null> {
  if (process.platform === "win32") return null;
  try {
    const { stdout } = await execFileAsync("nice", ["-n", "19", "du", "-sk", dir], { timeout: 10 * 60_000 });
    return duGb(stdout);
  } catch (err) {
    // du exits 1 for what it couldn't read (another agent's private file) and still prints the total of the rest.
    const out = (err as { stdout?: unknown }).stdout;
    return typeof out === "string" ? duGb(out) : null;
  }
}
