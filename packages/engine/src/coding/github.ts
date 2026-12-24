import { z } from "zod";
import { activeConnections } from "../connectors/connections";
import { teamGitHub } from "../connectors/own-github";
import { githubCallAuth } from "../git/github-call";
import { checkGithubCall, parseRepo } from "../git/repos";
import { freshGrantedKeys, isAllowed, toolAccess } from "../tools/scopes";
import type { CodingDeps, CodingTask } from "./access";
import { type CodingSession, codingBranch } from "./provider";

type Checks = Pick<CodingTask, "prState" | "ci"> & Pick<CodingSession, "prDetails">;
const count = z.number().int().nonnegative().optional().catch(undefined);
const pull = z.object({
  state: z.enum(["open", "closed"]),
  merged: z.boolean(),
  head: z.object({ sha: z.string().regex(/^[0-9a-f]{40,64}$/i), ref: z.string().optional() }),
  additions: count,
  deletions: count,
});
const runs = z.object({
  total_count: z.number(),
  check_runs: z.array(z.object({ conclusion: z.string().nullable() })),
});
const statuses = z.object({ total_count: z.number(), state: z.enum(["pending", "failure", "error", "success"]) });

/** Use the same connection, per-tool grant and repository check as pull_request_read. Never fetch the supplied URL. */
export async function readChecks(deps: CodingDeps, task: CodingTask, url: string): Promise<Checks | null> {
  const match = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/([1-9]\d{0,11})\/?(?:[?#].*)?$/i.exec(url);
  const input = match?.[1] && parseRepo(match[1]);
  if (!input || !deps.github) return null;
  const { db, github } = deps;
  const { orgId, agentId } = task;
  const connection = teamGitHub(await activeConnections(db, orgId));
  if (connection?.status !== "active") return null;
  const keys = await freshGrantedKeys(db, orgId, agentId);
  if (
    !isAllowed(
      toolAccess(keys, { name: "github_pull_request_read", connectionId: connection.id, scope: "github:pr.read" }),
    )
  )
    return null;
  if (!(await checkGithubCall(db, orgId, agentId, input)).ok) return null;
  const auth = await githubCallAuth(deps.connectors, github, { db, orgId }, connection, {
    tool: "pull_request_read",
    scope: "pr.read",
    input,
  });
  if ("refused" in auth || !auth.token) return null;
  const get = async (path: string) => {
    const response = await github.http.fetch(`${github.http.apiUrl}/repos/${input.owner}/${input.repo}/${path}`, {
      headers: {
        authorization: `Bearer ${auth.token}`,
        accept: "application/vnd.github+json",
        "user-agent": "agentes.chat",
      },
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok && (response.status === 429 || response.status >= 500)) throw new Error("GitHub is unavailable");
    return response.ok ? response.json() : null;
  };
  const result = await get(`pulls/${match[2]}`);
  if (!result) return null;
  const pr = pull.parse(result);
  const { additions, deletions } = pr;
  const prDetails = {
    branch: codingBranch(pr.head.ref),
    changes: additions !== undefined && deletions !== undefined ? { additions, deletions } : undefined,
  };
  if (pr.merged || pr.state === "closed") return { prState: pr.merged ? "merged" : "closed", ci: null, prDetails };
  const commit = `commits/${pr.head.sha}`;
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
  return { prState: "open", prDetails, ci: failed ? "failed" : pending ? "pending" : complete ? "passed" : null };
}
