import { z } from "zod";
import { activeConnections } from "../connectors/connections";
import { teamGitHub } from "../connectors/own-github";
import { githubCallAuth } from "../git/github-call";
import { enqueueMerge, needsMergeQueue } from "../git/merge-queue";
import { checkGithubCall, parseRepo } from "../git/repos";
import { freshGrantedKeys, isAllowed, toolAccess } from "../tools/scopes";
import type { CodingDeps, CodingTask } from "./access";
import { type CodingSession, codingBranch } from "./provider";

/** `head`: the commit these checks are of. */
type Checks = Pick<CodingTask, "prState" | "ci"> & Pick<CodingSession, "prDetails"> & { head: string };
const count = z.number().int().nonnegative().optional().catch(undefined);
const pull = z.object({
  state: z.enum(["open", "closed"]),
  merged: z.boolean(),
  head: z.object({ sha: z.string().regex(/^[0-9a-f]{40,64}$/i), ref: z.string().optional() }),
  additions: count,
  deletions: count,
  changed_files: count,
});
const runs = z.object({
  total_count: z.number(),
  check_runs: z.array(z.object({ conclusion: z.string().nullable() })),
});
const statuses = z.object({ total_count: z.number(), state: z.enum(["pending", "failure", "error", "success"]) });

const READ = { tool: "pull_request_read", scope: "pr.read" };
const MERGE = { tool: "merge_pull_request", scope: "pr.merge" };
type Grant = typeof READ;

/** The pull request a session reported, only on GitHub itself. */
function pullOf(url: string | undefined) {
  const match = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/([1-9]\d{0,11})\/?(?:[?#].*)?$/i.exec(url ?? "");
  const input = match?.[1] && parseRepo(match[1]);
  return input ? { input, number: Number(match[2]) } : null;
}

/** The workspace's GitHub, where this agent holds the tool's grant for the pull request's repository. */
async function grantedGitHub(deps: CodingDeps, task: CodingTask, url: string | undefined, grant: Grant) {
  const pull = pullOf(url);
  if (!pull || !deps.github) return null;
  const { db } = deps;
  const { orgId, agentId } = task;
  const connection = teamGitHub(await activeConnections(db, orgId));
  if (connection?.status !== "active") return null;
  const keys = await freshGrantedKeys(db, orgId, agentId);
  const tool = { name: `github_${grant.tool}`, connectionId: connection.id, scope: `github:${grant.scope}` };
  if (!isAllowed(toolAccess(keys, tool))) return null;
  if (!(await checkGithubCall(db, orgId, agentId, pull.input)).ok) return null;
  return { ...pull, github: deps.github, connection };
}

/** Use the same connection, per-tool grant and repository check as the agent's tool. Never fetch the supplied URL. */
async function pullAccess(deps: CodingDeps, task: CodingTask, url: string | undefined, grant: Grant) {
  const granted = await grantedGitHub(deps, task, url, grant);
  if (!granted) return null;
  const { github, connection, input, number } = granted;
  const auth = await githubCallAuth(deps.connectors, github, { db: deps.db, orgId: task.orgId }, connection, {
    ...grant,
    input,
  });
  if ("refused" in auth || !auth.token) return null;
  const { token } = auth;
  const request = (path: string, init?: { method: string; body: unknown }) =>
    github.http.fetch(`${github.http.apiUrl}/repos/${input.owner}/${input.repo}${path}`, {
      ...(init && { method: init.method, body: JSON.stringify(init.body) }),
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.github+json",
        "user-agent": "agentes.chat",
      },
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
  const get = async (path: string) => {
    const response = await request(path);
    if (!response.ok && (response.status === 429 || response.status >= 500)) throw new Error("GitHub is unavailable");
    return response.ok ? response.json() : null;
  };
  return { get, request, token, http: github.http, number, pr: { ...input, pullNumber: number } };
}

export async function readChecks(deps: CodingDeps, task: CodingTask, url: string): Promise<Checks | null> {
  const access = await pullAccess(deps, task, url, READ);
  if (!access) return null;
  const { get } = access;
  const result = await get(`/pulls/${access.number}`);
  if (!result) return null;
  const pr = pull.parse(result);
  const { additions, deletions, changed_files: files } = pr;
  const prDetails = {
    branch: codingBranch(pr.head.ref),
    changes: additions !== undefined && deletions !== undefined ? { additions, deletions, files } : undefined,
  };
  const head = pr.head.sha;
  if (pr.merged || pr.state === "closed")
    return { prState: pr.merged ? "merged" : "closed", ci: null, prDetails, head };
  const commit = `/commits/${head}`;
  const [checks, status] = await Promise.all([
    get(`${commit}/check-runs?per_page=100`)
      .then((r) => runs.parse(r))
      .catch(() => null),
    get(`${commit}/status`)
      .then((r) => statuses.parse(r))
      .catch(() => null),
  ]);
  const results = checks?.check_runs.map((r) => r.conclusion) ?? [];
  // An incomplete page, missing permission or zero checks is never a green build.
  const failed =
    results.some((c) => c && !["success", "neutral", "skipped"].includes(c)) ||
    status?.state === "failure" ||
    status?.state === "error";
  const pending = results.includes(null) || (status?.total_count && status.state === "pending");
  const complete = checks && status && checks.total_count === results.length && (results.length || status.total_count);
  return { prState: "open", prDetails, head, ci: failed ? "failed" : pending ? "pending" : complete ? "passed" : null };
}

const pullFile = z.object({
  filename: z.string().min(1).max(4096),
  status: z.string(),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  patch: z.string().optional(),
});
export type PullFile = z.infer<typeof pullFile>;

/** What the pull request changes against its base, file by file. GitHub leaves out the patch of a very large file. */
export async function readPullFiles(deps: CodingDeps, task: CodingTask): Promise<PullFile[] | null> {
  const access = await pullAccess(deps, task, task.session?.prUrl, READ);
  if (!access) return null;
  const files: PullFile[] = [];
  for (let page = 1; page <= 10; page++) {
    const result = await access.get(`/pulls/${access.number}/files?per_page=100&page=${page}`);
    if (!result) return null;
    const read = z.array(pullFile).parse(result);
    files.push(...read);
    if (read.length < 100) break;
  }
  return files;
}

export const mayMergePull = async (deps: CodingDeps, task: CodingTask) =>
  !!(await grantedGitHub(deps, task, task.session?.prUrl, MERGE));

const methods = z.object({
  allow_squash_merge: z.boolean().optional(),
  allow_merge_commit: z.boolean().optional(),
  allow_rebase_merge: z.boolean().optional(),
});

/**
 * Merges `head`, the commit whose checks were read, the way the repository allows. A branch with a queue joins it.
 * GitHub refuses when the branch has moved past it, so a push nobody checked never goes in: don't read the head again.
 */
export async function mergePull(
  deps: CodingDeps,
  task: CodingTask,
  head: string,
): Promise<"merged" | "queued" | "refused"> {
  const access = await pullAccess(deps, task, task.session?.prUrl, MERGE);
  if (!access) return "refused";
  const allowed = methods.safeParse(await access.get("")).data ?? {};
  const method =
    allowed.allow_merge_commit !== false ? "merge" : allowed.allow_squash_merge !== false ? "squash" : "rebase";
  const response = await access.request(`/pulls/${access.number}/merge`, {
    method: "PUT",
    body: { sha: head, merge_method: method },
  });
  if (response.ok) return "merged";
  const why = await response.text().catch(() => "");
  if (!needsMergeQueue(why)) return "refused";
  return (await enqueueMerge(access.http, access.token, { ...access.pr, head })).isError ? "refused" : "queued";
}
