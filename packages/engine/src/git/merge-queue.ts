import type { GitHubHttp } from "./github-app";

/** GitHub's refusal of a direct merge on a branch whose rules require a merge queue. */
export const needsMergeQueue = (text: string) => /merge queue/i.test(text);

type Gql = { data?: Record<string, unknown>; errors?: { message?: string }[] };

async function graphql(http: GitHubHttp, token: string, query: string, variables: Record<string, unknown>) {
  const res = await http.fetch(`${http.apiUrl.replace(/\/$/, "")}/graphql`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  const body = (await res.json().catch(() => ({}))) as Gql;
  const error = body.errors?.map((e) => e.message).join("; ") || (res.ok ? "" : `HTTP ${res.status}`);
  if (error) throw new Error(error);
  return body.data ?? {};
}

const PR_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) { id mergeQueueEntry { position } } }
}`;
const ENQUEUE = `mutation($id: ID!, $head: GitObjectID) { enqueuePullRequest(input: { pullRequestId: $id, expectedHeadOid: $head }) { mergeQueueEntry { position } } }`;
// On a merge-queue branch, auto-merge adds the pull request to the queue once its own checks pass.
const AUTO_MERGE = `mutation($id: ID!, $head: GitObjectID) { enablePullRequestAutoMerge(input: { pullRequestId: $id, expectedHeadOid: $head }) { pullRequest { id } } }`;

const MERGES_LATER = "It merges when the queue's checks pass; if they fail, GitHub takes it out of the queue.";

/**
 * Puts a pull request in its branch's merge queue, for a merge GitHub refused because the branch requires one: in
 * the queue now when it is ready, else auto-merge, which queues it once its checks pass. With `head`, only while the
 * pull request is still at that commit. Returns what the agent reads.
 */
export async function enqueueMerge(
  http: GitHubHttp,
  token: string,
  pr: { owner: string; repo: string; pullNumber: number; head?: string },
): Promise<{ text: string; isError: boolean }> {
  const named = `PR #${pr.pullNumber} in ${pr.owner}/${pr.repo}`;
  try {
    const data = await graphql(http, token, PR_QUERY, { owner: pr.owner, name: pr.repo, number: pr.pullNumber });
    const found = (data.repository as { pullRequest?: { id: string; mergeQueueEntry: { position: number } | null } })
      ?.pullRequest;
    if (!found) return { text: `${named} wasn't found, so it wasn't queued.`, isError: true };
    const queuedAt = (position: number) => ({
      text: `${named} is in the merge queue at position ${position}: its branch requires one, so it wasn't merged directly. ${MERGES_LATER}`,
      isError: false,
    });
    if (found.mergeQueueEntry) return queuedAt(found.mergeQueueEntry.position);
    try {
      const queued = await graphql(http, token, ENQUEUE, { id: found.id, head: pr.head });
      const entry = (queued.enqueuePullRequest as { mergeQueueEntry?: { position: number } } | undefined)
        ?.mergeQueueEntry;
      if (entry) return queuedAt(entry.position);
    } catch {
      // Not ready for the queue yet (checks still running): auto-merge queues it when they pass.
    }
    await graphql(http, token, AUTO_MERGE, { id: found.id, head: pr.head });
    return {
      text: `${named} joins the merge queue once its own checks pass (auto-merge is on): its branch requires a queue, so it wasn't merged directly. ${MERGES_LATER}`,
      isError: false,
    };
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    return {
      text: `${named}'s branch requires a merge queue, and GitHub didn't queue it: ${why}. Nothing was merged.`,
      isError: true,
    };
  }
}
