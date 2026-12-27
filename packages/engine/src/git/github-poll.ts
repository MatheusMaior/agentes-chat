import { and, type Database, desc, eq, gte, inArray, isNull, schema } from "@agenteschat/db";
import { reachableFromInternet } from "../apps/urls";
import { activeConnections, type ConnectorDeps } from "../connectors/connections";
import { teamGitHub } from "../connectors/own-github";
import { settleLinkedPull } from "../issues";
import type { ResolveHost } from "../net-guard";
import { connectionToken } from "./branches";
import { type AppPermissions, appRepoToken, type GitHubAppConfig, type GitHubHttp } from "./github-app";
import type { GitHubAppAccess } from "./github-call";
import { queueGitHubAppEvent } from "./github-events";
import { GITHUB_PR_EVENTS, githubFilterOf, githubPrEventOf, queueGitHubRoutineEvent } from "./github-routines";
import { refInList } from "./hosts";
import { orgRepositories } from "./repo-listing";
import { agentRepositoryList, parseRepo } from "./repos";

const { codeSessions, githubAppInstallations, githubItems, githubPollCursors, routines } = schema;

/**
 * GitHub on a server its webhook doesn't reach (ADR 0156 addendum of 2026-12-02): every minute the worker reads what
 * changed on the repositories agents worked on (`github_items` of the last 30 days and open code sessions) and shapes
 * each new comment, review, close and opening as the webhook's payload, through `queueGitHubAppEvent`, so who hears it
 * and how is the webhook's. GitHub's own ids dedupe it against a webhook that does arrive. Mentions of the app on a
 * repository no agent worked on aren't heard.
 * GitHub routines on pull requests (`github-routines.ts`) are fed the same way, from the repositories they name (else
 * their agent's), with the app's token or, without one, the workspace's GitHub connection's: also on a server with no
 * GitHub App, and also where the app's webhook reaches but isn't installed on that repository. Their repositories
 * also get a stream of pull requests, for new commits (each one's head commit, kept as a `head:<number>` cursor)
 * and closes.
 */

/** Repositories read per installation each minute, the most recently worked on first. */
export const GITHUB_POLL_REPOS = 25;
const WATCH_DAYS = 30;
/** Pull requests agents opened whose reviews are read, per repository: reviews have no `since`. */
const REVIEWED_ITEMS = 10;
/** A `reviews:` stream whose number turned out to be an issue: never asked again. */
const NOT_PULL = "not_pull";
/** Below this many calls left in the installation's hour, the round stops for the workspace. */
const RATE_FLOOR = 100;
const PERMISSIONS: AppPermissions[] = [{ issues: "read", pull_requests: "read" }, { issues: "read" }];

/** Agents hear GitHub by polling here: the server has an app, and GitHub's webhook can't reach it or has no secret. */
export async function githubPolls(app: GitHubAppConfig | null, publicUrl: string, resolve?: ResolveHost) {
  if (!app) return false;
  return !app.webhookSecret || !(await reachableFromInternet(publicUrl, resolve).catch(() => false));
}

export interface GitHubPollDeps {
  db: Database;
  github: GitHubAppAccess;
  publicUrl: string;
  resolveHost?: ResolveHost;
  /** The workspace's GitHub connection's token reads a routine's repository the app isn't installed on. */
  connectors?: ConnectorDeps;
}

interface Round {
  db: Database;
  orgId: string;
  http: GitHubHttp;
  token: string;
  installationId: number;
  slug?: string;
  /** The repository has an open code session, so a pull request's head branch is worth one more call. */
  session: boolean;
  /** GitHub is near its limit for this workspace: nothing more this round. */
  limited: boolean;
  /** A stream of this repository was refused (an installation without pull requests): its reviews aren't asked. */
  refused: boolean;
  /** A GitHub routine watches the repository: its pull requests' commits and closes are read too. */
  routines: boolean;
}

/** The events polled and queued this round (a duplicate of a webhook's counts too). */
export async function pollGitHub(deps: GitHubPollDeps): Promise<number> {
  const app = deps.github.app();
  const polls = app ? await githubPolls(app, deps.publicUrl, deps.resolveHost) : false;
  const installed = polls
    ? await deps.db
        .selectDistinct({ orgId: githubAppInstallations.orgId })
        .from(githubAppInstallations)
        .where(isNull(githubAppInstallations.suspendedAt))
    : [];
  const routined = await deps.db
    .selectDistinct({ orgId: routines.orgId })
    .from(routines)
    .where(and(eq(routines.active, true), isNull(routines.deletedAt), inArray(routines.event, [...GITHUB_PR_EVENTS])));
  const orgs = new Set([...installed, ...routined].map((o) => o.orgId));
  let queued = 0;
  for (const orgId of orgs) queued += await pollOrg(deps, app, polls, orgId).catch(() => 0);
  return queued;
}

/**
 * The repositories GitHub routines watch (`owner/name`, lowercased): the ones they name, else their agent's. A scope
 * that names no repository by itself (`owner/*`, or none: every repository) takes the workspace's listing, most
 * recently pushed first.
 */
async function routineRepos(deps: GitHubPollDeps, app: GitHubAppConfig | null, orgId: string) {
  const { db } = deps;
  const rows = await db
    .select({ agentId: routines.agentId, filter: routines.eventFilter })
    .from(routines)
    .where(
      and(
        eq(routines.orgId, orgId),
        eq(routines.active, true),
        isNull(routines.deletedAt),
        inArray(routines.event, [...GITHUB_PR_EVENTS]),
      ),
    );
  const repos = new Set<string>();
  const scopes: { named: string[]; agent: string[] }[] = [];
  for (const r of rows) {
    const named = githubFilterOf(r.filter).repos;
    const agent = await agentRepositoryList(db, orgId, r.agentId);
    const list = named.length > 0 ? named : agent;
    const exact = list.filter((entry) => !entry.endsWith("/*") && parseRepo(entry));
    for (const entry of exact) repos.add(entry.toLowerCase());
    if (list.length === 0 || list.some((e) => e.endsWith("/*") && !e.includes(":"))) scopes.push({ named, agent });
  }
  if (scopes.length === 0 || !deps.connectors) return repos;
  const listing = await orgRepositories(
    { db, connectors: deps.connectors, app, github: deps.github.http },
    orgId,
  ).catch(() => null);
  // ponytail: only the most recently pushed ones (a round reads GITHUB_POLL_REPOS per token), so a repository pushed
  // to less recently isn't read; naming repositories on the routine always reads them.
  const listed = (listing?.accounts ?? [])
    .flatMap((a) => a.repositories)
    .sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
  for (const { fullName } of listed) {
    if (repos.size >= GITHUB_POLL_REPOS) break;
    if (scopes.some((s) => refInList(s.named, fullName) && refInList(s.agent, fullName))) {
      repos.add(fullName.toLowerCase());
    }
  }
  return repos;
}

/** The repositories to read, most recent work first, the items agents opened in each, and those with a code session. */
async function watched(db: Database, orgId: string) {
  const items = await db
    .select({ repo: githubItems.repo, number: githubItems.number, authored: githubItems.authored })
    .from(githubItems)
    .where(
      and(eq(githubItems.orgId, orgId), gte(githubItems.updatedAt, new Date(Date.now() - WATCH_DAYS * 86_400_000))),
    )
    .orderBy(desc(githubItems.updatedAt));
  const sessions = await db
    .select({ repo: codeSessions.repo })
    .from(codeSessions)
    .where(and(eq(codeSessions.orgId, orgId), isNull(codeSessions.archivedAt)))
    .orderBy(desc(codeSessions.updatedAt));
  const repos = new Map<string, number[]>();
  for (const { repo } of sessions) if (parseRepo(repo)) repos.set(repo.toLowerCase(), []);
  const withSession = new Set(repos.keys());
  for (const i of items) {
    const authored = repos.get(i.repo) ?? [];
    if (i.authored) authored.push(i.number);
    repos.set(i.repo, authored);
  }
  return { repos, withSession };
}

/**
 * One workspace's round. `polls`: the app's webhook doesn't reach this server, so what agents worked on is read; else
 * only routines' repositories the app isn't installed on are (the app's webhook brings the others).
 */
async function pollOrg(deps: GitHubPollDeps, app: GitHubAppConfig | null, polls: boolean, orgId: string) {
  const { db } = deps;
  const read = new Map<number, number>();
  let queued = 0;
  const { repos, withSession } = polls ? await watched(db, orgId) : { repos: new Map(), withSession: new Set() };
  const forRoutines = await routineRepos(deps, app, orgId);
  for (const repo of forRoutines) if (!repos.has(repo)) repos.set(repo, []);
  let connection: Promise<string | null> | null = null;
  for (const [repo, authored] of repos as Map<string, number[]>) {
    const named = parseRepo(repo);
    if (!named) continue;
    const got = app
      ? await appRepoToken(app, deps.github.http, { db, orgId }, named.owner, named.repo, PERMISSIONS)
      : null;
    if (got && "token" in got && !polls) continue;
    const routined = forRoutines.has(repo);
    if (!(got && "token" in got) && !routined) continue;
    connection ??= connectionReader(deps, orgId);
    const access = got && "token" in got ? got : { token: await connection, installationId: 0 };
    if (!access.token) continue;
    const count = read.get(access.installationId) ?? 0;
    if (count >= GITHUB_POLL_REPOS) continue;
    read.set(access.installationId, count + 1);
    const round: Round = {
      db,
      orgId,
      http: deps.github.http,
      token: access.token,
      installationId: access.installationId,
      ...(app ? { slug: app.slug } : {}),
      session: withSession.has(repo),
      limited: false,
      refused: false,
      routines: routined,
    };
    queued += await pollRepo(round, repo, authored).catch(() => 0);
    if (round.limited) break;
  }
  return queued;
}

/** The workspace's GitHub connection's token, for routines' repositories the app can't read. */
async function connectionReader(deps: GitHubPollDeps, orgId: string) {
  const connection = deps.connectors ? teamGitHub(await activeConnections(deps.db, orgId)) : null;
  return connection && deps.connectors ? connectionToken(deps.connectors, connection).catch(() => null) : null;
}

const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const str = (v: unknown) => (typeof v === "string" ? v : "");
const numberIn = (url: unknown, re: RegExp) => Number(re.exec(str(url))?.[1] ?? Number.NaN);
/** GitHub's `since`: seconds, as its own times are. */
const sinceParam = (at: Date) => at.toISOString().replace(/\.\d{3}Z$/, "Z");

/**
 * A stream's items since its cursor, which then moves to the newest item's time; null when there is nothing to read:
 * its first look (the cursor starts now, so no backlog comes), unchanged (304), or GitHub refused.
 */
async function readStream(
  r: Round,
  repo: string,
  stream: string,
  url: (since: Date) => string,
  stamp: (item: Record<string, unknown>) => unknown,
): Promise<{ items: Record<string, unknown>[]; since: number } | null> {
  const where = and(
    eq(githubPollCursors.orgId, r.orgId),
    eq(githubPollCursors.repo, repo),
    eq(githubPollCursors.stream, stream),
  );
  const [cursor] = await r.db.select().from(githubPollCursors).where(where);
  if (!cursor) {
    await r.db
      .insert(githubPollCursors)
      .values({ orgId: r.orgId, repo, stream, since: new Date() })
      .onConflictDoNothing();
    return null;
  }
  if (cursor.etag === NOT_PULL) return null;
  const asked = url(cursor.since);
  const res = await r.http.fetch(`${r.http.apiUrl}${asked}`, {
    headers: {
      authorization: `Bearer ${r.token}`,
      accept: "application/vnd.github+json",
      "user-agent": "agentes.chat",
      ...(cursor.etag ? { "if-none-match": cursor.etag } : {}),
    },
  });
  const left = Number(res.headers.get("x-ratelimit-remaining") ?? RATE_FLOOR);
  // GitHub also answers 403 for a permission the installation lacks: a limit's 403 has no calls left or a Retry-After.
  if (left < RATE_FLOOR || res.status === 429 || (res.status === 403 && res.headers.has("retry-after")))
    r.limited = true;
  else if (res.status === 403) r.refused = true;
  if (res.status === 404 && stream.startsWith("reviews:")) {
    await r.db.update(githubPollCursors).set({ etag: NOT_PULL, updatedAt: new Date() }).where(where);
    return null;
  }
  if (!res.ok) return null;
  const body = (await res.json()) as unknown;
  const items = (Array.isArray(body) ? body : []).map(obj);
  const newest = Math.max(
    cursor.since.getTime(),
    ...items.map((i) => Date.parse(str(stamp(i)))).filter(Number.isFinite),
  );
  const since = new Date(newest);
  // The ETag answers the URL it came from: once `since` moves, the next ask is a new one.
  const etag = url(since) === asked ? res.headers.get("etag") : null;
  await r.db.update(githubPollCursors).set({ since, etag, updatedAt: new Date() }).where(where);
  return { items, since: cursor.since.getTime() };
}

const after = (at: unknown, since: number) => {
  const t = Date.parse(str(at));
  return Number.isFinite(t) && t >= since;
};

async function pollRepo(r: Round, repo: string, authored: number[]) {
  let queued = 0;
  const queue = async (event: string, payload: Record<string, unknown>) => {
    const full = { ...payload, installation: { id: r.installationId }, repository: { full_name: repo } };
    const notice =
      r.installationId > 0 && (await queueGitHubAppEvent(r.db, { event, delivery: null, payload: full, slug: r.slug }));
    const routine = r.routines && (await queueGitHubRoutineEvent(r.db, r.orgId, githubPrEventOf(event, full)));
    if (notice || routine) queued++;
  };
  const list = (path: string) => (since: Date) =>
    `/repos/${repo}/${path}?since=${sinceParam(since)}&sort=updated&direction=asc&per_page=100`;
  const page = (url: unknown) => str(url).replace(/#.*$/, "");

  const comments = await readStream(r, repo, "issue_comments", list("issues/comments"), (c) => c.updated_at);
  for (const c of comments?.items ?? []) {
    // An edit moves `updated_at` too; the webhook hears only new comments.
    if (!after(c.created_at, comments?.since ?? 0)) continue;
    const pr = /\/pull\/\d+/.test(str(c.html_url));
    const issue = { number: numberIn(c.issue_url, /\/issues\/(\d+)$/), html_url: page(c.html_url) };
    await queue("issue_comment", {
      action: "created",
      sender: c.user,
      issue: pr ? { ...issue, pull_request: {} } : issue,
      comment: { id: c.id, body: c.body, html_url: c.html_url, author_association: c.author_association },
    });
  }
  if (r.limited) return queued;

  const inline = await readStream(r, repo, "review_comments", list("pulls/comments"), (c) => c.updated_at);
  for (const c of inline?.items ?? []) {
    if (!after(c.created_at, inline?.since ?? 0)) continue;
    await queue("pull_request_review_comment", {
      action: "created",
      sender: c.user,
      pull_request: { number: numberIn(c.pull_request_url, /\/pulls\/(\d+)$/), html_url: page(c.html_url) },
      comment: { id: c.id, body: c.body, html_url: c.html_url, author_association: c.author_association },
    });
  }
  if (r.limited) return queued;

  const issues = await readStream(
    r,
    repo,
    "issues",
    (s) => `${list("issues")(s)}&state=all`,
    (i) => i.updated_at,
  );
  for (const i of issues?.items ?? []) {
    const since = issues?.since ?? 0;
    const pr = obj(i.pull_request);
    const event = i.pull_request ? "pull_request" : "issues";
    const target = { number: i.number, html_url: i.html_url, body: i.body };
    if (after(i.created_at, since)) {
      // The list leaves out a pull request's head branch, which ties one opened from an agent's branch to its session.
      const head =
        event === "pull_request" && r.session ? obj(obj(await readJson(r, repo, `pulls/${i.number}`)).head) : {};
      const opened = event === "issues" ? { issue: target } : { pull_request: { ...target, head } };
      await queue(event, { action: "opened", sender: i.user, ...opened });
    }
    // The list tells no reopening apart from any other change, but one open now is open.
    if (i.pull_request && i.state === "open") {
      await settleLinkedPull({ db: r.db }, r.orgId, { url: str(i.html_url), state: "open", at: str(i.updated_at) });
    }
    // Only an item an agent opened hears its close; who closed it is on the item alone (the app's
    // own reaches only its tasks).
    if (i.state !== "closed" || !after(i.closed_at, since) || !authored.includes(Number(i.number))) continue;
    const closer = obj(obj(await readJson(r, repo, `issues/${Number(i.number)}`)).closed_by);
    if (typeof closer.id !== "number") continue;
    const closed = { ...target, closed_at: i.closed_at, merged: Boolean(pr.merged_at) };
    await queue(event, { action: "closed", sender: closer, [event === "issues" ? "issue" : "pull_request"]: closed });
  }

  if (r.routines && !r.limited) queued += await pollPulls(r, repo);

  for (const n of authored.slice(0, REVIEWED_ITEMS)) {
    if (r.limited || r.refused) break;
    const reviews = await readStream(
      r,
      repo,
      `reviews:${n}`,
      () => `/repos/${repo}/pulls/${n}/reviews?per_page=100`,
      (v) => v.submitted_at,
    );
    for (const v of reviews?.items ?? []) {
      if (!after(v.submitted_at, reviews?.since ?? 0)) continue;
      await queue("pull_request_review", {
        action: "submitted",
        sender: v.user,
        review: { id: v.id, body: v.body ?? "", state: str(v.state).toLowerCase(), html_url: v.html_url },
        pull_request: { number: n, html_url: `https://github.com/${repo}/pull/${n}` },
      });
    }
  }
  return queued;
}

/**
 * A routine repository's pull requests updated since the last look: a new head commit on an open one is `synchronize`
 * (its first head seen is only kept: opening it is its own event), and a close is `closed`, as GitHub's webhook says
 * them. The list has no `since`: the newest updated first, one page.
 */
async function pollPulls(r: Round, repo: string) {
  const pulls = await readStream(
    r,
    repo,
    "pulls",
    () => `/repos/${repo}/pulls?state=all&sort=updated&direction=desc&per_page=50`,
    (p) => p.updated_at,
  );
  let queued = 0;
  const send = async (action: string, pr: Record<string, unknown>) => {
    const payload = { action, pull_request: pr, repository: { full_name: repo } };
    if (await queueGitHubRoutineEvent(r.db, r.orgId, githubPrEventOf("pull_request", payload))) queued++;
  };
  for (const p of pulls?.items ?? []) {
    const since = pulls?.since ?? 0;
    if (!after(p.updated_at, since)) continue;
    const stream = `head:${Number(p.number)}`;
    const where = and(
      eq(githubPollCursors.orgId, r.orgId),
      eq(githubPollCursors.repo, repo),
      eq(githubPollCursors.stream, stream),
    );
    if (p.state === "closed") {
      await r.db.delete(githubPollCursors).where(where);
      if (after(p.closed_at, since)) await send("closed", p);
      continue;
    }
    const sha = str(obj(p.head).sha);
    const [seen] = await r.db.select({ etag: githubPollCursors.etag }).from(githubPollCursors).where(where);
    if (seen?.etag === sha) continue;
    if (seen) await r.db.update(githubPollCursors).set({ etag: sha, updatedAt: new Date() }).where(where);
    else {
      await r.db
        .insert(githubPollCursors)
        .values({ orgId: r.orgId, repo, stream, since: new Date(), etag: sha })
        .onConflictDoNothing();
    }
    if (seen) await send("synchronize", p);
  }
  return queued;
}

/** One item of the repository (`issues/12`, `pulls/12`): what GitHub's lists leave out, such as `closed_by`. */
async function readJson(r: Round, repo: string, path: string): Promise<unknown> {
  const res = await r.http.fetch(`${r.http.apiUrl}/repos/${repo}/${path}`, {
    headers: {
      authorization: `Bearer ${r.token}`,
      accept: "application/vnd.github+json",
      "user-agent": "agentes.chat",
    },
  });
  return res.ok ? res.json() : null;
}
