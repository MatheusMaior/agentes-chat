import { mkdtemp, rm } from "node:fs/promises";
import { isIP } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readCapped } from "@agenteschat/adapters";
import { ConflictError, ValidationError } from "./errors";
import { publicHostAddress, type ResolveHost } from "./net-guard";
import { safeWikiPath, wikiBranch, wikiDirectory } from "./wiki-git-paths";

export const MAX_NOTES = 2_000;
export const MAX_NOTE_BYTES = 200_000;
export const MAX_TOTAL_BYTES = 20_000_000;
const MAX_TREE_BYTES = 16_000_000;

export interface GitDestination {
  remote: string;
  branch: string;
  directory: string;
  authorization: string;
  resolveHost?: ResolveHost;
}

export interface GitNote {
  body: string;
  sha: string;
}

export interface GitSnapshot {
  head: string | null;
  files: Map<string, GitNote>;
  /** Prepare a single commit, then recheck permissions immediately before publishing it. */
  publish(changes: Map<string, string>, beforePush: () => Promise<void>): Promise<string | null>;
}

export type WithGitRepository = <T>(target: GitDestination, use: (repo: GitSnapshot) => Promise<T>) => Promise<T>;

const commandFailed = () => new ValidationError("The Git operation failed", "wiki.git_operation_failed");
const tooLarge = () => new ValidationError("The selected folder is too large to sync", "wiki.git_too_large");
const invalidPath = () => new ValidationError("Invalid repository file path", "wiki.git_invalid_path");

export function checkNote(body: string) {
  const bytes = Buffer.byteLength(body);
  if (bytes > MAX_NOTE_BYTES)
    throw new ValidationError("A Markdown file is too large to sync", "wiki.git_file_too_large");
  if (body.includes("\0")) throw new ValidationError("A Markdown file is not plain text", "wiki.git_invalid_markdown");
  return bytes;
}

// No inherited server credentials, git overrides, helpers, proxies or hooks. A URL-scoped header stays out of argv.
async function git(
  cwd: string,
  args: string[],
  options: {
    env?: Record<string, string>;
    input?: string;
    max?: number;
  } = {},
) {
  const child = Bun.spawn(["git", ...args], {
    cwd,
    env: {
      PATH: process.env.PATH,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_TERMINAL_PROMPT: "0",
      GIT_LITERAL_PATHSPECS: "1",
      GIT_ALLOW_PROTOCOL: "",
      GIT_NO_LAZY_FETCH: "1",
      ...options.env,
    },
    stdin: options.input === undefined ? "ignore" : Buffer.from(options.input),
    stdout: "pipe",
    stderr: "ignore",
  });
  const timer = setTimeout(() => child.kill("SIGKILL"), 90_000);
  try {
    const bytes = await readCapped(new Response(child.stdout), options.max ?? 1_000_000);
    if (!bytes) {
      child.kill("SIGKILL");
      throw tooLarge();
    }
    if ((await child.exited) !== 0) throw commandFailed();
    return Buffer.from(bytes);
  } finally {
    clearTimeout(timer);
    if (child.exitCode === null) child.kill("SIGKILL");
    await child.exited;
  }
}

export async function wikiGitEnvironment(target: GitDestination) {
  const url = new URL(target.remote);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) throw invalidPath();
  const pinned = await publicHostAddress(url.hostname, target.resolveHost);
  if (!pinned.ok) throw new ValidationError("The Git host is unavailable", "wiki.git_connection_unavailable");
  const address = isIP(pinned.address) === 6 ? `[${pinned.address}]` : pinned.address;
  const settings = [
    [`http.${url.href}/.extraHeader`, `Authorization: ${target.authorization}`],
    ["http.followRedirects", "false"],
    ["http.proxy", ""],
    ["core.hooksPath", "/dev/null"],
    ["fetch.fsckObjects", "true"],
  ] as [string, string][];
  if (!isIP(url.hostname.replace(/^\[|\]$/g, ""))) {
    settings.push(["http.curloptResolve", `${url.hostname}:${url.port || "443"}:${address}`]);
  }
  const env: Record<string, string> = { GIT_ALLOW_PROTOCOL: "https", GIT_CONFIG_COUNT: String(settings.length) };
  for (const [i, [key, value]] of settings.entries()) {
    env[`GIT_CONFIG_KEY_${i}`] = key;
    env[`GIT_CONFIG_VALUE_${i}`] = value;
  }
  return env;
}

const decode = (bytes: Uint8Array) => {
  try {
    // Preserve the BOM and trailing newlines so an unchanged note round-trips byte for byte.
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new ValidationError("A Markdown file is not UTF-8", "wiki.git_invalid_markdown");
  }
};

type Entry = { mode: string; sha: string };
const regular = (entry: Entry) => entry.mode === "100644" || entry.mode === "100755";
const markdown = (path: string) => /\.(md|markdown)$/i.test(path);

function checkParents(tree: Map<string, Entry>, path: string) {
  const parts = path.split("/");
  let parent = "";
  for (const part of parts.slice(0, -1)) {
    parent = parent ? `${parent}/${part}` : part;
    const entry = tree.get(parent);
    if (entry && entry.mode !== "040000") throw invalidPath();
  }
}

function readTree(listing: Buffer, prefix: string) {
  const tree = new Map<string, Entry>();
  const notes = new Map<string, Entry>();
  for (const line of decode(listing).split("\0")) {
    if (!line) continue;
    const tab = line.indexOf("\t");
    const [mode, , sha] = line.slice(0, tab).split(" ");
    if (tab < 0 || !mode || !sha || !/^[0-9a-f]{40,64}$/.test(sha)) throw commandFailed();
    const path = line.slice(tab + 1);
    const entry = { mode, sha };
    tree.set(path, entry);
    if (!path.startsWith(prefix) || !regular(entry) || !markdown(path)) continue;
    const relative = path.slice(prefix.length);
    if (!safeWikiPath(relative)) continue;
    if (notes.size >= MAX_NOTES) throw tooLarge();
    notes.set(relative, entry);
  }
  checkParents(tree, `${prefix}note.md`);
  return { tree, notes };
}

async function readNotes(cwd: string, notes: Map<string, Entry>, head: string, env: Record<string, string>) {
  const files = new Map<string, GitNote>();
  if (!notes.size) return files;
  const ids = [...notes.values()].map((note) => note.sha);
  // A server may ignore the partial-clone request. Fetch only missing Markdown blobs in a single round trip.
  const missing = new Set(
    decode(
      await git(cwd, ["rev-list", "--objects", "--no-object-names", "--missing=print", head], { max: MAX_TREE_BYTES }),
    )
      .split("\n")
      .filter((id) => id.startsWith("?"))
      .map((id) => id.slice(1)),
  );
  const wanted = [...new Set(ids.filter((id) => missing.has(id)))];
  if (wanted.length)
    await git(
      cwd,
      [
        "-c",
        "fetch.negotiationAlgorithm=noop",
        "fetch",
        "--quiet",
        "--no-tags",
        "--no-filter",
        "--no-write-fetch-head",
        "--no-recurse-submodules",
        "--stdin",
        "origin",
      ],
      { env, input: `${wanted.join("\n")}\n` },
    );
  const data = await git(cwd, ["cat-file", "--batch"], {
    input: `${ids.join("\n")}\n`,
    max: MAX_TOTAL_BYTES + MAX_NOTES * 100,
  });
  let offset = 0;
  let total = 0;
  for (const [path, entry] of notes) {
    const end = data.indexOf(10, offset);
    if (end < 0) throw commandFailed();
    const [sha, kind, size] = data.toString("ascii", offset, end).split(" ");
    const n = Number(size);
    if (kind !== "blob" || sha !== entry.sha || !Number.isSafeInteger(n) || n < 0 || end + 1 + n >= data.length)
      throw commandFailed();
    const body = decode(data.subarray(end + 1, end + 1 + n));
    total += checkNote(body);
    if (total > MAX_TOTAL_BYTES) throw tooLarge();
    files.set(path, { sha, body });
    offset = end + n + 2;
  }
  return files;
}

/** Operate on an isolated bare index. A repository path is never passed to a filesystem call. */
export async function withGitIndex<T>(
  target: Pick<GitDestination, "remote" | "directory" | "branch">,
  env: Record<string, string>,
  use: (repo: GitSnapshot) => Promise<T>,
): Promise<T> {
  const branch = wikiBranch(target.branch);
  const directory = wikiDirectory(target.directory);
  const prefix = directory === "." ? "" : `${directory}/`;
  const ref = `refs/heads/${branch}`;
  const cwd = await mkdtemp(join(tmpdir(), "agentes-wiki-git-"));
  try {
    const command = async (args: string[], input?: string) => decode(await git(cwd, args, { input })).trim();
    // Older Git ignores the DNS pin. Refuse it before the first network request.
    if (!(await command(["help", "--config"])).toLowerCase().split("\n").includes("http.curloptresolve"))
      throw commandFailed();
    await command(["init", "--quiet", "--bare", "--template="]);
    await command(["remote", "add", "origin", target.remote]);
    const refs = decode(await git(cwd, ["ls-remote", "--refs", "origin"], { env, max: MAX_TREE_BYTES }));
    let head: string | null = null;
    if (refs) {
      if (!refs.split("\n").some((line) => line.endsWith(`\t${ref}`)))
        throw new ValidationError("Branch not found", "wiki.git_invalid_branch");
      await git(
        cwd,
        ["fetch", "--quiet", "--depth=1", "--no-tags", "--no-recurse-submodules", "--filter=blob:none", "origin", ref],
        { env },
      );
      head = await command(["rev-parse", "--verify", "FETCH_HEAD^{commit}"]);
    }
    const listing = head
      ? await git(
          cwd,
          ["ls-tree", "-r", "-t", "-z", head, "--", ...(prefix ? [directory.split("/")[0] as string] : [])],
          { max: MAX_TREE_BYTES },
        )
      : Buffer.alloc(0);
    const { tree, notes } = readTree(listing, prefix);
    const files = head ? await readNotes(cwd, notes, head, env) : new Map<string, GitNote>();

    return await use({
      head,
      files,
      async publish(changes, beforePush) {
        if (!changes.size) return head;
        if (head) await command(["read-tree", head]);
        else await command(["read-tree", "--empty"]);
        let count = files.size;
        let bytes = 0;
        for (const [path, file] of files) if (!changes.has(path)) bytes += Buffer.byteLength(file.body);
        const updates: string[] = [];
        for (const [path, body] of changes) {
          if (!safeWikiPath(path) || !markdown(path)) throw invalidPath();
          const full = `${prefix}${path}`;
          checkParents(tree, full);
          const entry = tree.get(full);
          if (entry && !regular(entry)) throw invalidPath();
          if (!entry) count++;
          bytes += checkNote(body);
          if (count > MAX_NOTES || bytes > MAX_TOTAL_BYTES) throw tooLarge();
          const sha = await command(["hash-object", "-w", "--stdin"], body);
          if (sha === entry?.sha) continue;
          const mode = entry?.mode ?? "100644";
          updates.push(`${mode} ${sha}\t${full}\0`);
          tree.set(full, { mode, sha });
          let slash = full.lastIndexOf("/");
          while (slash > 0) {
            tree.set(full.slice(0, slash), { mode: "040000", sha: "" });
            slash = full.lastIndexOf("/", slash - 1);
          }
        }
        if (!updates.length) return head;
        await command(["update-index", "-z", "--index-info"], updates.join(""));
        const root = await command(["write-tree", "--missing-ok"]);
        const message = `Sync wiki: ${updates.length} page${updates.length === 1 ? "" : "s"}`;
        const commit = await command([
          "-c",
          "user.name=agentes.chat Wiki",
          "-c",
          "user.email=wiki@users.noreply.github.com",
          "commit-tree",
          root,
          ...(head ? ["-p", head] : []),
          "-m",
          message,
        ]);
        await beforePush();
        try {
          await git(cwd, ["push", "--quiet", "--no-verify", "origin", `${commit}:${ref}`], { env });
        } catch {
          throw new ConflictError(
            "Git refused the push. Check the branch and write access, then sync again.",
            "wiki.git_push_failed",
          );
        }
        for (const [path, body] of changes) {
          const entry = tree.get(`${prefix}${path}`);
          if (entry) files.set(path, { body, sha: entry.sha });
        }
        return commit;
      },
    });
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

export const withWikiGitRepository: WithGitRepository = async (target, use) =>
  withGitIndex(target, await wikiGitEnvironment(target), use);
