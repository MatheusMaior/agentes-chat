import { afterEach, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { and, eq, schema } from "@agenteschat/db";
import {
  GITHUB_EVENT_JOB,
  GITHUB_POLL_REPOS,
  type GitHubAppConfig,
  githubPolls,
  pollGitHub,
  queueGitHubAppEvent,
} from "../src";
import { type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(() => f?.close());

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const APP: GitHubAppConfig = {
  appId: "123",
  privateKey: privateKey.export({ type: "pkcs1", format: "pem" }).toString(),
  slug: "agentes-chat",
  webhookSecret: "whsec-test-not-real",
};
const API = "https://api.github.test";
const PRIVATE_URL = "http://agentes.internal:3000";
const REVIEWER = { id: 1001, login: "ana-gh", type: "User" };

/**
 * GitHub's REST API as the poller reads it: `acme/*` is installation 7's. Each list answers what `answers` holds for
 * its path (a function answers as it likes), with an ETag of its query; an `if-none-match` of that same query is a 304.
 */
function fakeGitHub(answers: Record<string, unknown[] | (() => Response)>) {
  const asked: string[] = [];
  const fake = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    if (/^\/repos\/acme\/[^/]+\/installation$/.test(url.pathname)) return Response.json({ id: 7 });
    if (url.pathname === "/app/installations/7/access_tokens") return Response.json({ token: "ghs_fake_token" });
    asked.push(`${url.pathname}${url.search}`);
    if (url.pathname === "/repos/acme/app/issues/12") return Response.json({ number: 12, closed_by: REVIEWER });
    const body = answers[url.pathname];
    if (!body) return new Response("not found", { status: 404 });
    if (typeof body === "function") return body();
    const etag = `"${url.search}:${JSON.stringify(body).length}"`;
    if (headers.get("if-none-match") === etag) return new Response(null, { status: 304 });
    return Response.json(body, { headers: { etag, "x-ratelimit-remaining": "4000" } });
  }) as typeof fetch;
  return { http: { fetch: fake, apiUrl: API }, asked };
}

async function world() {
  f = await setup();
  await f.db.insert(schema.githubAppInstallations).values({
    orgId: f.org.id,
    installationId: 7,
    accountLogin: "acme",
    accountType: "Organization",
    createdByUserId: f.owner.id,
  });
  // Pull request #12, which the agent opened on acme/app.
  await f.db.insert(schema.githubItems).values({
    orgId: f.org.id,
    repo: "acme/app",
    number: 12,
    agentId: f.agent.id,
    authored: true,
    channelId: f.general.id,
  });
}

const poll = (http: ReturnType<typeof fakeGitHub>["http"], app: GitHubAppConfig = APP, publicUrl = PRIVATE_URL) =>
  pollGitHub({ db: f.db, github: { app: () => app, http }, publicUrl });

const queuedKeys = async () =>
  (
    await f.db
      .select({ key: schema.outbox.dedupeKey })
      .from(schema.outbox)
      .where(and(eq(schema.outbox.orgId, f.org.id), eq(schema.outbox.kind, GITHUB_EVENT_JOB)))
  )
    .map((r) => r.key)
    .sort();

/** Moves every cursor back, as if a minute passed before GitHub's items. */
const rewind = () => f.db.update(schema.githubPollCursors).set({ since: new Date("2026-01-01T00:00:00Z") });

test("polls only where GitHub's webhook can't reach: a private address, or no webhook secret", async () => {
  expect(await githubPolls(null, PRIVATE_URL)).toBe(false);
  expect(await githubPolls(APP, PRIVATE_URL)).toBe(true);
  const publicIp = async () => ["93.184.216.34"];
  expect(await githubPolls(APP, "https://agentes.example.com", publicIp)).toBe(false);
  expect(await githubPolls({ ...APP, webhookSecret: undefined }, "https://agentes.example.com", publicIp)).toBe(true);
});

test("the first round only starts cursors; then a comment, a review, an inline comment and a merge are queued once", async () => {
  await world();
  const at = "2026-06-01T10:00:00Z";
  const later = "2026-06-01T10:05:00Z";
  const gh = fakeGitHub({
    "/repos/acme/app/issues/comments": [
      {
        id: 501,
        body: "Can you rename this?",
        html_url: "https://github.com/acme/app/pull/12#issuecomment-501",
        issue_url: `${API}/repos/acme/app/issues/12`,
        user: REVIEWER,
        created_at: at,
        updated_at: at,
      },
      // A bot's comment: never news.
      {
        id: 502,
        body: "Coverage 91%",
        html_url: "https://github.com/acme/app/pull/12#issuecomment-502",
        issue_url: `${API}/repos/acme/app/issues/12`,
        user: { id: 3, login: "codecov[bot]", type: "Bot" },
        created_at: at,
        updated_at: at,
      },
    ],
    "/repos/acme/app/pulls/comments": [
      {
        id: 601,
        body: "Typo here",
        html_url: "https://github.com/acme/app/pull/12#discussion_r601",
        pull_request_url: `${API}/repos/acme/app/pulls/12`,
        user: REVIEWER,
        created_at: at,
        updated_at: at,
      },
    ],
    "/repos/acme/app/issues": [
      {
        number: 12,
        html_url: "https://github.com/acme/app/pull/12",
        body: "Fix the login",
        user: { id: 9, login: "agentes-chat[bot]", type: "Bot" },
        state: "closed",
        created_at: "2025-12-30T00:00:00Z",
        updated_at: later,
        closed_at: later,
        pull_request: { merged_at: later },
      },
    ],
    "/repos/acme/app/pulls/12/reviews": [
      { id: 700, state: "PENDING", body: "draft", user: REVIEWER },
      {
        id: 701,
        state: "CHANGES_REQUESTED",
        body: "Please add a test",
        html_url: "https://github.com/acme/app/pull/12#pullrequestreview-701",
        user: REVIEWER,
        submitted_at: at,
      },
    ],
  });

  expect(await poll(gh.http)).toBe(0);
  expect(gh.asked).toEqual([]);
  const cursors = await f.db.select().from(schema.githubPollCursors);
  expect(cursors.map((c) => c.stream).sort()).toEqual(["issue_comments", "issues", "review_comments", "reviews:12"]);
  expect(cursors.every((c) => c.orgId === f.org.id && c.repo === "acme/app")).toBe(true);

  await rewind();
  expect(await poll(gh.http)).toBe(4);
  expect(await queuedKeys()).toEqual([
    `${GITHUB_EVENT_JOB}:closed:acme/app#12:${Date.parse(later)}`,
    `${GITHUB_EVENT_JOB}:issue_comment:501`,
    `${GITHUB_EVENT_JOB}:pull_request_review_comment:601`,
    `${GITHUB_EVENT_JOB}:review:701`,
  ]);
  const [merge] = await f.db
    .select({ payload: schema.outbox.payload })
    .from(schema.outbox)
    .where(eq(schema.outbox.dedupeKey, `${GITHUB_EVENT_JOB}:closed:acme/app#12:${Date.parse(later)}`));
  expect(merge?.payload.event).toMatchObject({ action: "merged", item: "pull_request", sender: { id: REVIEWER.id } });

  // Each cursor moved to its newest item, and asks GitHub from there.
  const moved = await f.db.select().from(schema.githubPollCursors);
  expect(moved.find((c) => c.stream === "issue_comments")?.since.toISOString()).toBe("2026-06-01T10:00:00.000Z");
  expect(moved.find((c) => c.stream === "issues")?.since.toISOString()).toBe("2026-06-01T10:05:00.000Z");

  // The next round reads the newest items again (since is inclusive): nothing new is queued twice.
  gh.asked.length = 0;
  await poll(gh.http);
  expect(gh.asked.some((a) => a.includes("since=2026-06-01T10:00:00Z"))).toBe(true);
  expect(await queuedKeys()).toHaveLength(4);
});

test("a pull request open again on the list counts as open on its tasks, with nothing queued", async () => {
  await world();
  const url = "https://github.com/acme/app/pull/12";
  await f.db.insert(schema.issues).values({
    orgId: f.org.id,
    number: 1,
    title: "Fix the login",
    status: "in_review",
    createdByType: "person",
    createdById: f.owner.id,
    pullRequests: [{ number: 12, url, openedBy: null, state: "closed" }],
  });
  const at = "2026-06-01T10:00:00Z";
  const pull = { number: 12, html_url: url, state: "open", created_at: "2025-12-30T00:00:00Z", updated_at: at };
  const gh = fakeGitHub({ "/repos/acme/app/issues": [{ ...pull, closed_at: null, pull_request: {} }] });
  await poll(gh.http);
  await rewind();
  await poll(gh.http);
  const [task] = await f.db.select().from(schema.issues);
  expect(task).toMatchObject({ status: "in_review" });
  expect(task?.pullRequests).toEqual([{ number: 12, url, openedBy: null, at }]);
  expect(await queuedKeys()).toEqual([]);
});

test("an unchanged answer is a 304 to its ETag: nothing queued, the cursor stays", async () => {
  await world();
  const gh = fakeGitHub({
    "/repos/acme/app/issues/comments": [],
    "/repos/acme/app/pulls/comments": [],
    "/repos/acme/app/issues": [],
    "/repos/acme/app/pulls/12/reviews": [],
  });
  await poll(gh.http);
  await poll(gh.http);
  const [before] = await f.db
    .select()
    .from(schema.githubPollCursors)
    .where(eq(schema.githubPollCursors.stream, "issue_comments"));
  expect(before?.etag).toBeTruthy();
  expect(await poll(gh.http)).toBe(0);
  const [after] = await f.db
    .select()
    .from(schema.githubPollCursors)
    .where(eq(schema.githubPollCursors.stream, "issue_comments"));
  expect(after?.since).toEqual(before?.since as Date);
  expect(after?.etag).toBe(before?.etag ?? "");
});

test("a reviews stream on an issue's number is asked once, then left", async () => {
  await world();
  const gh = fakeGitHub({
    "/repos/acme/app/issues/comments": [],
    "/repos/acme/app/pulls/comments": [],
    "/repos/acme/app/issues": [],
  });
  await poll(gh.http);
  await poll(gh.http);
  const [reviews] = await f.db
    .select()
    .from(schema.githubPollCursors)
    .where(eq(schema.githubPollCursors.stream, "reviews:12"));
  expect(reviews?.etag).toBe("not_pull");
  gh.asked.length = 0;
  await poll(gh.http);
  expect(gh.asked.some((a) => a.includes("/reviews"))).toBe(false);
});

test("a webhook and the poller hearing the same comment queue it once", async () => {
  await world();
  const at = "2026-06-01T10:00:00Z";
  const comment = {
    id: 501,
    body: "Looks good",
    html_url: "https://github.com/acme/app/pull/12#issuecomment-501",
    issue_url: `${API}/repos/acme/app/issues/12`,
    user: REVIEWER,
    created_at: at,
    updated_at: at,
  };
  await queueGitHubAppEvent(f.db, {
    event: "issue_comment",
    delivery: "4f1c-delivery",
    slug: APP.slug,
    payload: {
      action: "created",
      installation: { id: 7 },
      repository: { full_name: "acme/app" },
      sender: REVIEWER,
      issue: { number: 12, pull_request: {} },
      comment: { id: 501, body: comment.body, html_url: comment.html_url },
    },
  });
  const gh = fakeGitHub({
    "/repos/acme/app/issues/comments": [comment],
    "/repos/acme/app/pulls/comments": [],
    "/repos/acme/app/issues": [],
    "/repos/acme/app/pulls/12/reviews": [],
  });
  await poll(gh.http);
  await rewind();
  await poll(gh.http);
  expect(await queuedKeys()).toEqual([`${GITHUB_EVENT_JOB}:issue_comment:501`]);
});

test("nothing is asked where the webhook reaches the server, and at most 25 repositories per installation", async () => {
  await world();
  const gh = fakeGitHub({});
  const reachable = await pollGitHub({
    db: f.db,
    github: { app: () => APP, http: gh.http },
    publicUrl: "https://agentes-poll.example.com",
    resolveHost: async () => ["93.184.216.34"],
  });
  expect(reachable).toBe(0);
  expect(await f.db.select().from(schema.githubPollCursors)).toEqual([]);

  await f.db.insert(schema.githubItems).values(
    Array.from({ length: GITHUB_POLL_REPOS + 5 }, (_, i) => ({
      orgId: f.org.id,
      repo: `acme/repo-${i}`,
      number: 1,
      agentId: f.agent.id,
      channelId: f.general.id,
    })),
  );
  await poll(gh.http);
  const repos = new Set((await f.db.select().from(schema.githubPollCursors)).map((c) => c.repo));
  expect(repos.size).toBe(GITHUB_POLL_REPOS);
});

const EMPTY = {
  "/repos/acme/app/issues/comments": [],
  "/repos/acme/app/pulls/comments": [],
  "/repos/acme/app/issues": [],
  "/repos/acme/app/pulls/12/reviews": [],
  "/repos/acme/other/issues/comments": [],
  "/repos/acme/other/pulls/comments": [],
  "/repos/acme/other/issues": [],
};
const forbidden = (headers: Record<string, string>) => () =>
  Response.json({ message: "Resource not accessible by integration" }, { status: 403, headers });

test("a 403 for a missing permission skips that repository's reviews only; a rate limit's 403 stops the round", async () => {
  await world();
  // An older repository, read after acme/app.
  await f.db.insert(schema.githubItems).values({
    orgId: f.org.id,
    repo: "acme/other",
    number: 3,
    agentId: f.agent.id,
    channelId: f.general.id,
    updatedAt: new Date(Date.now() - 86_400_000),
  });
  const refused = fakeGitHub({
    ...EMPTY,
    "/repos/acme/app/pulls/comments": forbidden({ "x-ratelimit-remaining": "4900" }),
  });
  await poll(refused.http);
  await rewind();
  await poll(refused.http);
  expect(refused.asked.some((a) => a.startsWith("/repos/acme/other/issues?"))).toBe(true);
  expect(refused.asked.some((a) => a.startsWith("/repos/acme/app/issues?"))).toBe(true);
  expect(refused.asked.some((a) => a.includes("/reviews"))).toBe(false);

  const limits: Record<string, string>[] = [{ "x-ratelimit-remaining": "0" }, { "retry-after": "60" }];
  for (const headers of limits) {
    const limited = fakeGitHub({ ...EMPTY, "/repos/acme/app/pulls/comments": forbidden(headers) });
    await rewind();
    await poll(limited.http);
    expect(limited.asked.some((a) => a.startsWith("/repos/acme/app/pulls/comments"))).toBe(true);
    expect(limited.asked.some((a) => a.startsWith("/repos/acme/app/issues?"))).toBe(false);
    expect(limited.asked.some((a) => a.startsWith("/repos/acme/other/"))).toBe(false);
  }
});

test("a pull request opened from an agent's branch on a repository with a code session carries its head branch", async () => {
  await world();
  const branch = "agentes/ana/fix-login";
  await f.db.insert(schema.codeSessions).values({
    orgId: f.org.id,
    channelId: f.general.id,
    rootMessageId: crypto.randomUUID(),
    agentId: f.agent.id,
    repo: "acme/app",
    repoDir: "repos/acme/app",
    title: "Fix the login",
    branch,
    createdBy: f.owner.id,
  });
  const at = "2026-06-01T10:00:00Z";
  const gh = fakeGitHub({
    ...EMPTY,
    "/repos/acme/app/issues": [
      {
        number: 14,
        html_url: "https://github.com/acme/app/pull/14",
        body: "Ship the login fix",
        user: REVIEWER,
        state: "open",
        created_at: at,
        updated_at: at,
        pull_request: { merged_at: null },
      },
    ],
    "/repos/acme/app/pulls/14": () => Response.json({ number: 14, head: { ref: branch } }),
  });
  await poll(gh.http);
  await rewind();
  await poll(gh.http);
  const rows = await f.db
    .select({ payload: schema.outbox.payload })
    .from(schema.outbox)
    .where(and(eq(schema.outbox.orgId, f.org.id), eq(schema.outbox.kind, GITHUB_EVENT_JOB)));
  expect(rows.map((r) => r.payload.event)).toEqual([
    expect.objectContaining({ action: "pr_opened", number: 14, branch }),
  ]);
});
