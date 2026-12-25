import { expect, test } from "bun:test";
import { enqueueMerge } from "../src/git/merge-queue";

test("a merge of one commit joins the queue only while the pull request is still at it", async () => {
  const at = "b".repeat(40);
  const http = {
    apiUrl: "https://api.github.test",
    fetch: (async (_url: string, init: RequestInit) => {
      const { query, variables } = JSON.parse(String(init.body));
      if (!query.startsWith("mutation"))
        return Response.json({ data: { repository: { pullRequest: { id: "PR_7", mergeQueueEntry: null } } } });
      if (query.includes("expectedHeadOid: $head") && variables.head !== at)
        return Response.json({ errors: [{ message: "The head commit is not the expected one" }] });
      return Response.json({ data: { enqueuePullRequest: { mergeQueueEntry: { position: 1 } } } });
    }) as unknown as typeof fetch,
  };
  const pr = { owner: "acme", repo: "queued-app", pullNumber: 7 };
  expect((await enqueueMerge(http, "token", { ...pr, head: at })).isError).toBe(false);
  expect((await enqueueMerge(http, "token", { ...pr, head: "a".repeat(40) })).isError).toBe(true);
});
