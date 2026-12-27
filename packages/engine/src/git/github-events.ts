import type { PubSub } from "@agenteschat/adapters";
import { and, type Database, desc, eq, gte, inArray, isNotNull, isNull, schema, sql } from "@agenteschat/db";
import { getAgent } from "../agents";
import { audienceError, canTalkTo, speakerOf } from "../audience";
import { UUID } from "../authority";
import { routineBriefOfRun } from "../background";
import { requireChannelAccess } from "../channels";
import { codeSessionOnBranch, codeSessionPrMerged, recordCodeSessionPr } from "../code-sessions";
import { attributeSubject, recordOutcome } from "../context/outcomes";
import { deliverNotice, publishDelivery } from "../delivery";
import { eligibleChannelAgents } from "../dispatch";
import { isAgentOnlyDm, openPersonAgentDm } from "../dms";
import { ConflictError, NotFoundError } from "../errors";
import { cutText } from "../format";
import { heldAtMerge, openOnTask, queueAfterMerged, settleLinkedPull } from "../issues";
import { inMillisecondOf } from "../message-place";
import { getMessage } from "../messages";
import type { Notice } from "../notices";
import { getMembership } from "../organizations";
import { enqueue } from "../outbox";
import { RIGHT_HAND } from "../right-hand";
import { deliverNoticeToRun, forPeople } from "../run-resume";
import { replyThreadOf } from "../runs";
import { closedRefusal, orgStanding } from "../standing";
import type { ToolContext } from "../tools/types";
import { UNTRUSTED_MAX_CHARS } from "../untrusted";
import { parseRepo } from "./repos";
import { signedByAgent } from "./signature";

const {
  accounts,
  agentRuns,
  agents,
  channels,
  githubAppInstallations,
  githubItems,
  issues,
  messages,
  organizationMembers,
  users,
} = schema;

/**
 * What happens on GitHub wakes the agent it concerns (ADR 0156): the app's webhook queues each event GitHub sends once
 * (`queueGitHubAppEvent`, deduped by its delivery id), and its job (`handleGitHubAppEvent`) brings it to the agent that
 * opened or wrote on the item, in the conversation that work came from (`github_items`), or a mention of the app on an
 * item no agent worked on to the workspace's right hand, to hand on. A member whose GitHub account is linked to their
 * sign-in wakes the agent with them behind the run; anyone else only leaves the notice, which a member may ask the
 * agent to answer (`answerGitHubNotice`). Bots, the app's own included, and what our agents wrote are never news.
 * What happens on an agent's own branch reaches the code session working on it (ADR 0215): a check that failed there
 * wakes its agent to fix it, and a pull request opened from it is kept on the session, its opening and its merge told
 * once in the conversation the session was opened from (ADR 0215 §8).
 */

export const GITHUB_EVENT_JOB = "github_app.event";

/** A GitHub item an agent wrote on: its repository (`owner/name`) and number, and whether the agent opened it. */
export interface GitHubItemRef {
  repo: string;
  number: number;
  authored: boolean;
}

const GITHUB_ITEM_URL = /https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(?:pull|issues|discussions)\/(\d+)/;
const NUMBER_INPUTS = ["pullNumber", "issue_number", "discussionNumber"] as const;

/**
 * The item a GitHub tool's call wrote on: the call's repository and number, or for one it opened (and one named only by
 * a comment's id) the link in GitHub's answer. Null when neither says.
 */
export function githubItemOfCall(tool: string, input: Record<string, unknown>, answer: string): GitHubItemRef | null {
  const authored = tool === "create_pull_request" || (tool === "issue_write" && input.method === "create");
  const named = parseRepo(`${String(input.owner ?? "")}/${String(input.repo ?? "")}`);
  const number = NUMBER_INPUTS.map((k) => input[k]).find((n): n is number => Number.isInteger(n) && Number(n) > 0);
  if (!authored && named && number) return { repo: `${named.owner}/${named.repo}`, number, authored };
  const link = GITHUB_ITEM_URL.exec(answer);
  return link?.[1] && parseRepo(link[1]) ? { repo: link[1], number: Number(link[2]), authored } : null;
}

/**
 * Keeps where the agent wrote on a GitHub item from: the run's conversation (a routine's run: where the routine
 * reports). The agent that opened it keeps it; one only written on goes to the agent that wrote last. The run kept is
 * the last one on a task: one GitHub woke to answer there has none, and a merge must still name the task.
 */
export async function recordGitHubItem(ctx: ToolContext, item: GitHubItemRef) {
  const to = ctx.background ? (await routineBriefOfRun(ctx.db, ctx))?.deliverTo : undefined;
  const values = {
    orgId: ctx.orgId,
    repo: item.repo.toLowerCase(),
    number: item.number,
    agentId: ctx.agentId,
    authored: item.authored,
    channelId: to?.channelId ?? ctx.channelId,
    threadId: to ? to.threadId : replyThreadOf(ctx),
    runId: UUID.test(ctx.runId) ? ctx.runId : null,
  };
  await ctx.db
    .insert(githubItems)
    .values(values)
    .onConflictDoUpdate({
      target: [githubItems.orgId, githubItems.repo, githubItems.number],
      set: {
        agentId: values.agentId,
        channelId: values.channelId,
        threadId: values.threadId,
        runId: sql`coalesce((select r.id from ${agentRuns} r where r.org_id = excluded.org_id and r.id = excluded.run_id
          and r.issue_id is not null), ${githubItems.runId}, excluded.run_id)`,
        authored: sql`${githubItems.authored} or excluded.authored`,
        updatedAt: new Date(),
      },
      setWhere: sql`not ${githubItems.authored} or ${githubItems.agentId} = excluded.agent_id`,
    });
}

/**
 * What happened to an item: a comment, a review, the app's review asked, an item opened naming the app, merged or
 * closed; or a pull request opened from an agent's own branch that isn't news (`pr_opened`: an agent opened it, or
 * nobody named the app), which only the code session working on that branch keeps (ADR 0215); or one opened again
 * after a close, which only the tasks it is linked to keep.
 */
export type GitHubEventAction =
  | "comment"
  | "review"
  | "review_requested"
  | "opened"
  | "merged"
  | "closed"
  | "reopened"
  | "pr_opened";

/** One GitHub event on an item as its job reads it: the item, who did it, and their text (cut). */
export interface GitHubItemEvent {
  installationId: number;
  action: GitHubEventAction;
  item: "pull_request" | "issue" | "discussion";
  repo: string;
  number: number;
  url: string;
  sender: { id: number; login: string };
  body: string;
  /** A review's verdict: `approved`, `changes_requested` or `commented`. */
  state: string | null;
  /** It names the app's bot (`@slug`), or asks for its review. */
  mentioned: boolean;
  /** A pull request's own events: its head branch (an agent's own is a code session's, ADR 0215). */
  branch?: string;
  /** A merged pull request: who merged it, when GitHub says (a merge queue's bot is the event's sender). */
  mergedBy?: { id: number; login: string };
  /** A pull request closed or opened again: when, by GitHub's clock. One heard late never undoes a newer one. */
  at?: string;
  /** A pull request the app itself merged or closed: its tasks follow, and nobody is told, since an agent did it. */
  own?: boolean;
  /** GitHub's `X-GitHub-Delivery`, set when queued: a job run twice brings it once. */
  delivery?: string;
}

/**
 * A check that failed on an agent's own branch (`check_run` completed as `failure`, `timed_out` or `action_required`),
 * for the code session working on that branch (ADR 0215).
 */
export interface GitHubCheckEvent {
  installationId: number;
  action: "check_failed";
  repo: string;
  branch: string;
  /** The commit it ran on. */
  sha: string;
  /** Its name ("test (ubuntu-latest)", one line) and how it ended. */
  check: string;
  conclusion: string;
  /** Its page on GitHub (where its log is). */
  url: string;
  /** The pull requests it ran for, in the same repository. */
  prs: number[];
  /** Its own words (its output's title and summary, cut): outside text. */
  body: string;
  delivery?: string;
}

/** One GitHub event as its job reads it. */
export type GitHubAppEvent = GitHubItemEvent | GitHubCheckEvent;

const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const str = (v: unknown) => (typeof v === "string" ? v : "");

/** `@slug` (or `@slug[bot]`) in the text, as GitHub writes a mention. */
const namesApp = (text: string, slug: string) =>
  [...text.matchAll(/(?:^|[^\w/@.-])@([A-Za-z0-9-]+)/g)].some((m) => m[1]?.toLowerCase() === slug.toLowerCase());

/** Which kind of item a GitHub event is about: a comment on an issue's number may be a pull request's. */
function itemKind(event: string, issue: Record<string, unknown>): GitHubItemEvent["item"] {
  if (event.startsWith("discussion")) return "discussion";
  if (event.startsWith("pull_request")) return "pull_request";
  return issue.pull_request ? "pull_request" : "issue";
}

/** An agent's own branch: the only new branches the git proxy lets agents push (`agentes/<handle>/…`). */
const isAgentBranch = (branch: string) => branch.startsWith("agentes/");

/** How a check ended that its agent hears: it failed, ran out of time, or waits on an action on GitHub. */
const FAILED_CHECKS: ReadonlySet<string> = new Set(["failure", "timed_out", "action_required"]);

/** What a failed check's own output says (its title and summary), at most. */
const CHECK_TEXT_CHARS = 2_000;

/**
 * A check that failed on an agent's own branch (ADR 0215), null for any other: still running, passed, cancelled or
 * skipped, the app's own, or on another branch (a fork's run names no branch, and is left out with them).
 */
function failedCheckOf(
  installationId: number,
  repo: string,
  payload: Record<string, unknown>,
  slug?: string,
): GitHubCheckEvent | null {
  const run = obj(payload.check_run);
  const conclusion = str(run.conclusion);
  if (payload.action !== "completed" || !FAILED_CHECKS.has(conclusion)) return null;
  if (slug && str(obj(run.app).slug).toLowerCase() === slug.toLowerCase()) return null;
  const suite = obj(run.check_suite);
  const prs = (Array.isArray(run.pull_requests) ? run.pull_requests : []).map(obj);
  const branch = str(suite.head_branch) || str(obj(prs[0]?.head).ref);
  const sha = str(run.head_sha) || str(suite.head_sha);
  // One line: the name is the repository's words, quoted in the server's own line.
  const name = str(run.name).replace(/\s+/g, " ").trim();
  if (!isAgentBranch(branch) || !/^[0-9a-f]{7,64}$/i.test(sha) || !name) return null;
  const output = obj(run.output);
  const said = [str(output.title), str(output.summary)]
    .map((s) => s.trim())
    .filter(Boolean)
    .join("\n\n");
  return {
    installationId,
    action: "check_failed",
    repo,
    branch,
    sha,
    check: cutText(name, 200),
    conclusion,
    url: [str(run.html_url), str(run.details_url)].find((u) => u.startsWith("https://")) ?? "",
    prs: [...new Set(prs.map((p) => Number(p.number)).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 10),
    body: cutText(said, CHECK_TEXT_CHARS),
  };
}

/**
 * The event agents hear in what GitHub sent (`X-GitHub-Event` and its payload), null for any other: a comment, a
 * submitted review with something to read, the app's bot asked to review, a pull request, issue or discussion opened
 * naming the app, a pull request merged or closed, an issue closed. Bots' text and what our agents signed are left
 * out, and so is an issue the app itself closed (an agent did it); a pull request it merged or closed comes marked
 * `own`, for its tasks only. On an agent's own branch (ADR 0215), also a check that failed there and a pull request
 * opened from it that isn't news (`pr_opened`, an agent's own included). A pull request opened again (`reopened`,
 * whoever did it) is for its tasks only.
 */
export function githubAppEventOf(
  event: string | null,
  payload: Record<string, unknown>,
  slug?: string,
): GitHubAppEvent | null {
  const installationId = obj(payload.installation).id;
  const sender = obj(payload.sender);
  const repo = str(obj(payload.repository).full_name);
  if (!event || typeof installationId !== "number" || !parseRepo(repo)) return null;
  if (event === "check_run") return failedCheckOf(installationId, repo, payload, slug);
  if (typeof sender.id !== "number") return null;
  const bot = slug ? `${slug}[bot]`.toLowerCase() : null;
  const action = payload.action;
  const pr = obj(payload.pull_request);
  // A pull request's head branch: an agent's own is what a code session works on.
  const branch = event.startsWith("pull_request") ? str(obj(pr.head).ref) : "";
  const target = event.startsWith("discussion")
    ? obj(payload.discussion)
    : event.startsWith("pull_request")
      ? pr
      : obj(payload.issue);
  let what: { action: GitHubEventAction; body: string; url: string; state?: string } | null = null;
  if (
    action === "created" &&
    (event === "issue_comment" || event === "pull_request_review_comment" || event === "discussion_comment")
  ) {
    const comment = obj(payload.comment);
    what = { action: "comment", body: str(comment.body), url: str(comment.html_url) };
  } else if (event === "pull_request_review" && action === "submitted") {
    const review = obj(payload.review);
    const state = str(review.state).toLowerCase();
    // Inline comments only: each comes as its own `pull_request_review_comment`.
    if (state === "commented" && !str(review.body).trim()) return null;
    what = { action: "review", body: str(review.body), url: str(review.html_url), state };
  } else if ((event === "pull_request" || event === "issues") && action === "closed") {
    what = { action: pr.merged === true ? "merged" : "closed", body: "", url: str(target.html_url) };
  } else if (event === "pull_request" && action === "reopened") {
    what = { action: "reopened", body: "", url: str(pr.html_url) };
  } else if (event === "pull_request" && action === "review_requested") {
    if (!bot || str(obj(payload.requested_reviewer).login).toLowerCase() !== bot) return null;
    what = { action: "review_requested", body: "", url: str(pr.html_url) };
  } else if (
    ((event === "issues" || event === "pull_request") && action === "opened") ||
    (event === "discussion" && action === "created")
  ) {
    what = { action: "opened", body: str(target.body), url: str(target.html_url) };
  }
  if (!what) return null;
  const closing = what.action === "merged" || what.action === "closed";
  // A merge queue or other automation still closes an agent's item for real; only the app's own close is an agent's.
  const own = closing ? str(sender.login).toLowerCase() === bot : sender.type === "Bot" || signedByAgent(what.body);
  const mentioned = !own && (what.action === "review_requested" || (slug ? namesApp(what.body, slug) : false));
  const number = Number(target.number);
  if (!Number.isInteger(number) || number <= 0) return null;
  const found = {
    installationId,
    item: itemKind(event, target),
    repo,
    number,
    url: what.url || str(target.html_url),
    sender: { id: sender.id, login: cutText(str(sender.login), 100) },
  };
  // Opened from an agent's own branch, and not news: only the code session working on that branch keeps it.
  if (what.action === "opened" && event === "pull_request" && isAgentBranch(branch) && !mentioned)
    return { ...found, action: "pr_opened", body: "", state: null, mentioned: false, branch };
  const at = str(pr.closed_at) || str(pr.updated_at);
  if (what.action === "reopened")
    return { ...found, action: "reopened", body: "", state: null, mentioned: false, ...(at ? { at } : {}) };
  const ownPull = own && closing && event === "pull_request";
  if ((own && !ownPull) || (what.action === "opened" && !mentioned)) return null;
  const merger = obj(pr.merged_by);
  return {
    ...found,
    action: what.action,
    body: cutText(what.body, UNTRUSTED_MAX_CHARS),
    state: what.state ?? null,
    mentioned,
    ...(branch ? { branch } : {}),
    ...(what.action === "merged" && typeof merger.id === "number"
      ? { mergedBy: { id: merger.id, login: cutText(str(merger.login), 100) } }
      : {}),
    ...(what.action === "closed" && at ? { at } : {}),
    ...(ownPull ? { own: true } : {}),
  };
}

/**
 * What happened, by GitHub's own ids: the same for the webhook's delivery and the poller's read of it (`github-poll.ts`),
 * so whichever comes second is a duplicate. Null when the payload carries none (the delivery id is used then).
 */
function eventIdentity(event: string, payload: Record<string, unknown>, e: GitHubAppEvent): string | null {
  if (e.action === "check_failed") return null;
  const idOf = (v: unknown) => {
    const id = obj(v).id;
    return typeof id === "number" ? String(id) : null;
  };
  const item = `${e.repo.toLowerCase()}#${e.number}`;
  switch (e.action) {
    case "comment": {
      const id = idOf(payload.comment);
      return id && `${event}:${id}`;
    }
    case "review": {
      const id = idOf(payload.review);
      return id && `review:${id}`;
    }
    case "merged":
    case "closed": {
      const at = Date.parse(str(obj(payload.pull_request).closed_at) || str(obj(payload.issue).closed_at));
      return Number.isNaN(at) ? null : `closed:${item}:${at}`;
    }
    case "opened":
    case "pr_opened":
      return `opened:${item}`;
    default:
      return null;
  }
}

/**
 * Queues what GitHub sent for an installation bound here (true), once per event (by GitHub's ids, else its
 * `X-GitHub-Delivery`: Redeliver sends the same one): the webhook answers at once and the job does the rest. False
 * when it isn't an event agents hear, or no workspace installed the app there.
 */
export async function queueGitHubAppEvent(
  db: Database,
  input: { event: string | null; delivery: string | null; payload: Record<string, unknown>; slug?: string },
): Promise<boolean> {
  const event = githubAppEventOf(input.event, input.payload, input.slug);
  if (!event || !input.event) return false;
  const [bound] = await db
    .select({ orgId: githubAppInstallations.orgId })
    .from(githubAppInstallations)
    .where(eq(githubAppInstallations.installationId, event.installationId));
  if (!bound) return false;
  const delivery = (eventIdentity(input.event, input.payload, event) ?? input.delivery?.trim())?.slice(0, 100);
  await enqueue(db, {
    orgId: bound.orgId,
    kind: GITHUB_EVENT_JOB,
    payload: { event: { ...event, ...(delivery ? { delivery } : {}) } },
    ...(delivery ? { dedupeKey: `${GITHUB_EVENT_JOB}:${delivery}` } : {}),
    maxAttempts: 4,
  });
  return true;
}

const ITEM_WORDS = { pull_request: "PR", issue: "issue", discussion: "discussion" } as const;

/** The event in the server's words, for the agent and as the notice's plain text ("Ana commented on PR #12 …"). */
function eventLine(e: GitHubItemEvent, who: string) {
  const item = `${ITEM_WORDS[e.item]} #${e.number} (${e.repo})`;
  switch (e.action) {
    case "comment":
      return `${who} commented on ${item} on GitHub`;
    case "review":
      return e.state === "approved"
        ? `${who} approved ${item} on GitHub`
        : e.state === "changes_requested"
          ? `${who} asked for changes on ${item} on GitHub`
          : `${who} reviewed ${item} on GitHub`;
    case "review_requested":
      return `${who} asked the agentes.chat app to review ${item} on GitHub`;
    case "opened":
      return `${who} opened ${item} on GitHub, naming the agentes.chat app`;
    case "pr_opened":
      return `${who} opened ${item} on GitHub`;
    case "merged":
      return `${who} merged ${item} on GitHub`;
    case "closed":
      return `${who} closed ${item} on GitHub`;
    case "reopened":
      return `${who} reopened ${item} on GitHub`;
  }
}

/** How a failed check ended, in the server's line. */
const CHECK_ENDINGS: Record<string, string> = {
  failure: "failed",
  timed_out: "timed out",
  action_required: "is waiting on an action",
};

/**
 * A failed check in the server's words, for the agent and as the notice's plain text ("the check «lint» failed on
 * PR #12 (acme/app) on GitHub, at commit 1a2b3c4").
 */
function checkLine(e: GitHubCheckEvent, pr: number | null) {
  const where = pr ? `PR #${pr}` : `branch ${e.branch}`;
  const ended = CHECK_ENDINGS[e.conclusion] ?? "failed";
  return `the check «${e.check}» ${ended} on ${where} (${e.repo}) on GitHub, at commit ${e.sha.slice(0, 7)}`;
}

/** The member whose GitHub sign-in is this GitHub account, while they belong to the workspace. */
export async function linkedMember(db: Database, orgId: string, githubId: number) {
  const [row] = await db
    .select({ id: users.id, name: users.name })
    .from(accounts)
    .innerJoin(users, eq(users.id, accounts.userId))
    .innerJoin(
      organizationMembers,
      and(eq(organizationMembers.userId, accounts.userId), eq(organizationMembers.orgId, orgId)),
    )
    .where(and(eq(accounts.providerId, "github"), eq(accounts.accountId, String(githubId))))
    .limit(1);
  return row ?? null;
}

/** Who connected that GitHub account to the workspace, while they belong to it. */
async function installerOf(db: Database, orgId: string, installationId: number) {
  const [row] = await db
    .select({ id: organizationMembers.userId })
    .from(githubAppInstallations)
    .innerJoin(
      organizationMembers,
      and(eq(organizationMembers.userId, githubAppInstallations.createdByUserId), eq(organizationMembers.orgId, orgId)),
    )
    .where(and(eq(githubAppInstallations.orgId, orgId), eq(githubAppInstallations.installationId, installationId)));
  return row?.id ?? null;
}

/** The workspace's right hand, in the person's DM with it. */
async function rightHandConversation(db: Database, orgId: string, userId: string) {
  const [hand] = await db
    .select({ id: agents.id })
    .from(agents)
    .where(
      and(eq(agents.orgId, orgId), eq(agents.builtin, RIGHT_HAND), isNull(agents.archivedAt), isNull(agents.deletedAt)),
    );
  if (!hand) return null;
  const dm = await openPersonAgentDm(db, orgId, userId, hand.id);
  return { agentId: hand.id, channelId: dm.id, threadId: null };
}

/**
 * What a merged, closed or reopened pull request changes in the tasks it is linked to. The app's own merge is the
 * agent's whose tool call it was (its `pr_merged` outcome); one no call accounts for keeps the app's name, and is kept
 * as an outcome too, before its tasks are read: one linked from then on finds it there.
 */
async function settlePullTasks(deps: { db: Database; pubsub?: PubSub }, orgId: string, e: GitHubItemEvent) {
  if (e.action !== "merged")
    return settleLinkedPull(deps, orgId, { url: e.url, state: e.action === "closed" ? "closed" : "open", at: e.at });
  const who = e.mergedBy ?? e.sender;
  const subject = `${e.repo}#${e.number}`;
  const outcome = await attributeSubject(deps.db, orgId, subject, "pr_merged");
  const member = e.own ? null : await linkedMember(deps.db, orgId, who.id);
  if (!outcome)
    await recordOutcome(deps.db, {
      orgId,
      kind: "pr_merged",
      subject,
      source: "webhook",
      details: { login: who.login, ...(member ? { userId: member.id } : {}) },
    });
  const actor = member
    ? { type: "person" as const, id: member.id }
    : e.own && outcome?.agentId
      ? { type: "agent" as const, id: outcome.agentId }
      : null;
  await settleLinkedPull(deps, orgId, { url: e.url, state: "merged" }, { actor, login: who.login });
  // A merge counts as its tasks done for the ones waiting on them ("Depois de"), also where one stays in review.
  await queueAfterMerged(deps.db, orgId, e.url);
}

/**
 * Brings one GitHub event to its agent (job `github_app.event`): the item's agent in the conversation it came from
 * (a merge or a close only of an item the agent opened), else a mention of the app to the right hand, to hand on: in
 * the DM of the member who wrote it, or of whoever connected that GitHub account here for anyone else. A member who
 * may read that conversation and talk to the agent wakes it, behind the run; anyone else leaves a notice only
 * (`refs.outside`). A merge or a close wakes the agent whoever did it, but the app's own (`own`), which only moves the
 * tasks its pull request is linked to, as any other does first (`settlePullTasks`). A workspace closed to changes
 * (suspended, or being deleted) takes none. On an agent's own branch, a failed check goes to its code session
 * (`deliverFailedCheck`) and a pull request opened from it is kept there (ADR 0215), its opening and its merge told
 * where the session was opened from (`recordCodeSessionPr`, `codeSessionPrMerged`, ADR 0215 §8).
 */
export async function handleGitHubAppEvent(
  deps: { db: Database; pubsub?: PubSub },
  orgId: string,
  e: GitHubAppEvent,
): Promise<"delivered" | "recorded" | "ignored"> {
  const { db } = deps;
  if (closedRefusal(await orgStanding(db, orgId))) return "ignored";
  if (e.action === "check_failed") return deliverFailedCheck(deps, orgId, e);
  const closing = e.action === "merged" || e.action === "closed";
  if ((closing || e.action === "reopened") && e.item === "pull_request") await settlePullTasks(deps, orgId, e);
  if (e.own || e.action === "reopened") return "recorded";
  // A pull request from an agent's own branch: the code session working on that branch keeps it (ADR 0215). Not its
  // state: a merge only fills in one whose opening went unheard. The conversation the session was opened from is told
  // the opening and the merge, each once (ADR 0215 §8): an opening that went unheard is told as the merge.
  const opening = e.action === "pr_opened" || e.action === "opened" || e.action === "merged";
  if (opening && e.item === "pull_request" && e.branch && isAgentBranch(e.branch)) {
    const pr = { number: e.number, url: e.url || null };
    await recordCodeSessionPr(deps, orgId, e.repo, e.branch, pr, { tell: e.action !== "merged" });
    // A closed session's too (people merge after closing); never what holds the event up.
    if (e.action === "merged") await codeSessionPrMerged(deps, orgId, e.repo, e.branch, pr).catch(() => false);
  }
  if (e.action === "pr_opened") return "recorded";
  const [item] = await db
    .select()
    .from(githubItems)
    .where(
      and(eq(githubItems.orgId, orgId), eq(githubItems.repo, e.repo.toLowerCase()), eq(githubItems.number, e.number)),
    );
  if (closing ? !item?.authored : !item && !e.mentioned) return "ignored";
  const member = await linkedMember(db, orgId, e.sender.id);
  const dmWith = item ? null : (member?.id ?? (await installerOf(db, orgId, e.installationId)));
  const target = item
    ? { agentId: item.agentId, channelId: item.channelId, threadId: item.threadId }
    : dmWith
      ? await rightHandConversation(db, orgId, dmWith)
      : null;
  if (!target) return "ignored";
  const agent = await getAgent(db, orgId, target.agentId);
  const [channel] = await db
    .select({ kind: channels.kind, dmKey: channels.dmKey, archivedAt: channels.archivedAt })
    .from(channels)
    .where(and(eq(channels.orgId, orgId), eq(channels.id, target.channelId)));
  if (!agent || agent.archivedAt || !channel || channel.archivedAt) return "ignored";
  // Taken out of that conversation since: never brought back there, as a mention isn't (`dispatchMentions`).
  if ((await eligibleChannelAgents(db, orgId, target.channelId, [agent.id])).length === 0) return "ignored";
  // The job ran before (a worker lost it after writing): its notice is there already. Its retries come within minutes,
  // so a day back is plenty and keeps the read to the newest partitions.
  if (e.delivery) {
    const [seen] = await db
      .select({ id: messages.id })
      .from(messages)
      .where(
        and(
          eq(messages.orgId, orgId),
          eq(messages.channelId, target.channelId),
          gte(messages.createdAt, new Date(Date.now() - 86_400_000)),
          eq(messages.authorAgentId, agent.id),
          sql`${messages.meta}->'notice'->'refs'->>'delivery' = ${e.delivery}`,
        ),
      )
      .limit(1);
    if (seen) return "ignored";
  }
  // Work an agent was handed (the agents' DM) is read by no person: being in the workspace is what counts there.
  const membership = !member
    ? null
    : isAgentOnlyDm(channel)
      ? await getMembership(db, member.id, orgId)
      : ((await requireChannelAccess(db, member.id, orgId, target.channelId).catch(() => null))?.membership ?? null);
  const behind = member && membership && canTalkTo(agent, member.id, speakerOf(membership)) ? member : null;
  // The task the agent worked on when it wrote there: what a merge or a close changes.
  const [worked] =
    closing && item?.runId
      ? await db
          .select({ issue: issues })
          .from(agentRuns)
          .innerJoin(issues, and(eq(issues.id, agentRuns.issueId), eq(issues.orgId, agentRuns.orgId)))
          .where(and(eq(agentRuns.orgId, orgId), eq(agentRuns.id, item.runId)))
      : [];
  const task = worked?.issue;
  const open = task && e.action === "merged" ? await openOnTask(db, task) : null;
  const closesItself = Boolean(task && open?.going && (await heldAtMerge(db, task.id)));
  const who = member?.name || e.sender.login;
  const notice: Notice = {
    kind: "github_event",
    text: e.body,
    from: eventLine(e, who),
    refs: {
      event: e.action,
      item: e.item,
      repo: e.repo,
      number: String(e.number),
      url: e.url,
      login: e.sender.login,
      who,
      // For what lists it with no directory at hand (previews, notifications): the chat names the agent as it is now.
      agent: agent.name,
      ...(e.delivery ? { delivery: e.delivery } : {}),
      ...(e.state ? { state: e.state } : {}),
      ...(task ? { task: `#${task.number} «${cutText(task.title, 200)}»`, taskState: task.status } : {}),
      ...(closesItself ? { taskGoing: "1" } : open ? { taskOpen: open.what } : {}),
      ...(behind ? { personId: behind.id } : closing ? {} : { outside: "1" }),
      ...(item ? {} : { unowned: "1" }),
    },
  };
  const wakes = Boolean(behind) || closing;
  // GitHub text is outside content, a member's too (ADR 0117): the runs that read it post and learn as such.
  const readOutside = Boolean(e.body.trim());
  // The agent's long work that opened the item is still at it: what happened reaches that work at its next step, not a
  // second run beside it acting on the same item while the work goes on as if nothing had.
  const [working] =
    wakes && item?.runId
      ? await db
          .select()
          .from(agentRuns)
          .where(
            and(
              eq(agentRuns.orgId, orgId),
              eq(agentRuns.id, item.runId),
              eq(agentRuns.agentId, agent.id),
              eq(agentRuns.channelId, target.channelId),
              isNotNull(agentRuns.workId),
              inArray(agentRuns.status, ["queued", "running", "waiting_approval", "waiting_input"]),
            ),
          )
      : [];
  const delivered = await db.transaction((tx) =>
    working
      ? deliverNoticeToRun(tx, working, notice, { readOutside })
      : deliverNotice(tx, {
          orgId,
          agentId: agent.id,
          channelId: target.channelId,
          threadId: target.threadId,
          hop: 0,
          stretchId: null,
          notice,
          body: forPeople(notice),
          wake: wakes,
          trigger: channel.kind === "dm" ? "dm" : "mention",
          readOutside,
        }),
  );
  await publishDelivery(deps.pubsub, delivered);
  return "delivered";
}

/**
 * A check that failed on an agent's own branch, to the code session working on that branch (ADR 0215): a notice in
 * the conversation whose turn last pushed the branch (`push_thread_id`, ADR 0215 §16; the first one before any push)
 * that wakes its agent to read why and fix it, once per check and commit across the session's conversations
 * (GitHub's Redeliver, or the same check run again on that commit, adds nothing). Its run goes on from that
 * conversation's last one, for whoever is behind that (`refs.runId`, which `messageRoot` follows): the check is that
 * work's. Nothing when no open session works on that branch, or its agent was taken out of it.
 */
async function deliverFailedCheck(
  deps: { db: Database; pubsub?: PubSub },
  orgId: string,
  e: GitHubCheckEvent,
): Promise<"delivered" | "ignored"> {
  const { db } = deps;
  const session = await codeSessionOnBranch(db, orgId, e.repo, e.branch);
  if (!session) return "ignored";
  const agent = await getAgent(db, orgId, session.agentId);
  if (!agent || agent.archivedAt) return "ignored";
  if ((await eligibleChannelAgents(db, orgId, session.channelId, [agent.id])).length === 0) return "ignored";
  const thread = session.pushThreadId ?? session.rootMessageId;
  const [told] = await db
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.orgId, orgId),
        eq(messages.channelId, session.channelId),
        gte(messages.createdAt, session.createdAt),
        eq(messages.authorAgentId, agent.id),
        sql`${messages.meta}->'notice'->>'kind' = 'github_check'`,
        sql`${messages.meta}->'notice'->'refs'->>'sha' = ${e.sha}`,
        sql`${messages.meta}->'notice'->'refs'->>'check' = ${e.check}`,
      ),
    )
    .limit(1);
  if (told) return "ignored";
  const [last] = await db
    .select({ id: agentRuns.id })
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.orgId, orgId),
        eq(agentRuns.channelId, session.channelId),
        eq(agentRuns.threadRootId, thread),
        eq(agentRuns.agentId, agent.id),
        eq(agentRuns.background, false),
      ),
    )
    .orderBy(desc(agentRuns.createdAt))
    .limit(1);
  const pr = e.prs[0] ?? session.prNumber ?? null;
  const notice: Notice = {
    kind: "github_check",
    text: e.body,
    from: checkLine(e, pr),
    refs: {
      check: e.check,
      conclusion: e.conclusion,
      repo: e.repo,
      branch: e.branch,
      sha: e.sha,
      url: e.url,
      ...(pr ? { number: String(pr) } : {}),
      ...(last ? { runId: last.id } : {}),
    },
  };
  const delivered = await db.transaction((tx) =>
    deliverNotice(tx, {
      orgId,
      agentId: agent.id,
      channelId: session.channelId,
      threadId: thread,
      hop: 0,
      stretchId: null,
      notice,
      body: forPeople(notice),
      wake: true,
      // The session's conversation is a DM with its agent (`codeAgentSql`).
      trigger: "dm",
      // The check's own words come from GitHub (ADR 0117): the run that reads them posts and learns as such.
      readOutside: Boolean(e.body.trim()),
    }),
  );
  await publishDelivery(deps.pubsub, delivered);
  return "delivered";
}

/**
 * "Pedir resposta" on a GitHub notice that woke nobody (`refs.outside`): a person who reads that conversation and may
 * talk to the agent asks it to answer, once. The notice changes in place (`refs.answeredBy`), and a new one with that
 * person behind it (`refs.answerFor`, `refs.personId`) wakes the agent. 409 `github_event.answered` when someone
 * already asked, `github_event.agent_not_here` when the agent was taken out of that conversation since.
 */
export async function answerGitHubNotice(
  deps: { db: Database; pubsub?: PubSub },
  userId: string,
  orgId: string,
  messageId: string,
): Promise<void> {
  const { db } = deps;
  const original = await getMessage(db, orgId, messageId);
  const notice = original?.meta.notice as Notice | undefined;
  if (
    !original?.authorAgentId ||
    original.deletedAt ||
    original.authorType !== "agent" ||
    notice?.kind !== "github_event" ||
    notice.refs?.outside !== "1"
  )
    throw new NotFoundError("GitHub notice not found", "github_event.not_found");
  const { channel, membership } = await requireChannelAccess(db, userId, orgId, original.channelId);
  const agent = await getAgent(db, orgId, original.authorAgentId);
  if (!agent || agent.archivedAt) throw new NotFoundError("Agent not found");
  if ((await eligibleChannelAgents(db, orgId, original.channelId, [agent.id])).length === 0)
    throw new ConflictError("The agent isn't in this conversation anymore", "github_event.agent_not_here");
  if (!canTalkTo(agent, userId, speakerOf(membership))) throw await audienceError(db, agent, userId);
  const [person] = await db.select({ name: users.name }).from(users).where(eq(users.id, userId));
  const answered = JSON.stringify({ answeredBy: userId });
  const done = await db.transaction(async (tx) => {
    const [marked] = await tx
      .update(messages)
      .set({
        meta: sql`jsonb_set(${messages.meta}, '{notice,refs}', coalesce(${messages.meta}->'notice'->'refs', '{}'::jsonb) || ${answered}::jsonb)`,
      })
      .where(
        and(
          eq(messages.orgId, orgId),
          eq(messages.id, original.id),
          inMillisecondOf(messages.createdAt, original.createdAt),
          sql`${messages.meta}->'notice'->'refs'->>'answeredBy' is null`,
        ),
      )
      .returning();
    if (!marked) return null;
    const { outside: _, ...refs } = notice.refs ?? {};
    const ask: Notice = {
      ...notice,
      refs: { ...refs, answerFor: original.id, personId: userId, asker: person?.name ?? "" },
    };
    const sent = await deliverNotice(tx, {
      orgId,
      agentId: agent.id,
      channelId: original.channelId,
      threadId: original.threadId,
      hop: 0,
      stretchId: null,
      notice: ask,
      body: forPeople(ask),
      trigger: channel.kind === "dm" ? "dm" : "mention",
      readOutside: Boolean(ask.text.trim()),
    });
    return { marked, sent };
  });
  if (!done) throw new ConflictError("Someone already asked for this answer", "github_event.answered");
  await publishDelivery(deps.pubsub, { message: done.marked, runs: [] });
  await publishDelivery(deps.pubsub, done.sent);
}
