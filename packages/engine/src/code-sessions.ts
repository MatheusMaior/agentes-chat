import {
  type AgentScope,
  type GitSyncRepo,
  isUuid,
  MISSION_WORKTREE_PROTOCOL,
  type MissionWorktreeEnsured,
  type PubSub,
  parseMissionWorktreeEnsured,
  parseTerminalList,
  parseWorktreeSaved,
  TERMINAL_GROUP_PROTOCOL,
  WORKTREE_SAVE_PROTOCOL,
  WORKTREE_START_PROTOCOL,
} from "@agenteschat/adapters";
import {
  and,
  asc,
  type Database,
  desc,
  type Executor,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  type SQL,
  schema,
  sql,
} from "@agenteschat/db";
import { getAgentCached } from "./agents";
import { audienceError, audienceSql, canTalkTo, REACH_COLUMNS, type Speaker, speakerOf } from "./audience";
import { isComputerBrain } from "./brains/types";
import { caches } from "./cache";
import { stopRun } from "./cancel";
import { peopleAllIn, postRefusal, requireChannelAccess } from "./channels";
import type { CliToolMeta } from "./cli-tools";
import { cliStepOf, cliWorkLine, lastCliWork } from "./cli-work";
import {
  CODE_SESSION_DEVICES_MAX,
  type CodeSessionDeviceView,
  changeSessionDevices,
  codeSessionDevicesView,
  endCodeSessionConsent,
  expireCodeSessionRequests,
} from "./code-session-devices";
import { announceCodeSession } from "./code-session-events";
import { type CodeSessionWriter, claimCodeSessionWrite, codeSessionWriter } from "./code-session-write";
import { activeConnections } from "./connectors/connections";
import { deliverNotice, publishDelivery } from "./delivery";
import { ACCESS_REQUEST_MS } from "./device-resolve";
import { type DeviceRule, machineRule, mayUseDevice, phoneRule, sessionAllows } from "./devices";
import { createAgentRuns, eligibleChannelAgents } from "./dispatch";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { publishChannelEvent } from "./events";
import { cutTextEnd, trimEdges } from "./format";
import { checkoutDirOf, isHostedRepo, refInList, repoRefFrom, repoRefName } from "./git/hosts";
import { cloneOnMachine, type MachineGitDeps } from "./git/machine";
import { agentRepositoryList } from "./git/repos";
import { type MachineCaller, MachineRequestError } from "./machine-hub";
import { cancelOrgTasks, type TaskCall } from "./machine-tasks";
import { getMachine, MachineOfflineError, MachinePausedError } from "./machines";
import { readableBody } from "./message-preview";
import { getMessage, type Message, replyExcerpt } from "./messages";
import { branchSlug } from "./mission-worktree";
import type { Notice } from "./notices";
import { relabelNotifications } from "./notifications";
import { can, getMembership } from "./organizations";
import { ACTIVE_RUN_STATUSES } from "./run-inbox";
import type { SystemStopReason } from "./runs";
import { codeRunning } from "./sandbox";
import { insertOriginRange } from "./threads";
import { quotedUntrusted } from "./untrusted";
import { withoutTrailingSlashes } from "./url-text";
import { within } from "./within";

/*
 * Code sessions (ADR 0215): a request worked on in its own git worktree on the agent's computer. The session's
 * conversation is a thread in a channel of kind `code` (the task conversation's model, ADR 0145): runs, steering,
 * stop, approvals, live events and the thread screens work unchanged. Its agent answers there like in a DM, pinned
 * to the session's computer and worktree like a mission's main session (`codeSessionContext`): a computer brain gets
 * them as its session's machine and folder, the engine's own tools work there too.
 */

const {
  codeSessions,
  channels,
  channelMembers,
  messages,
  agentRuns,
  notifications,
  machines,
  machinePhones,
  deviceAccessRequests,
  threads,
  agentRunSteps,
} = schema;

export type CodeSessionRow = typeof codeSessions.$inferSelect;
export const CODE_WORKTREE_STATES = ["preparing", "ready", "failed", "removed"] as const;
export type CodeWorktreeState = (typeof CODE_WORKTREE_STATES)[number];
export const codeWorktreeStateOf = (v: unknown): CodeWorktreeState =>
  typeof v === "string" && (CODE_WORKTREE_STATES as readonly string[]).includes(v)
    ? (v as CodeWorktreeState)
    : "failed";

/**
 * Whether an agent can have a session: a computer for the worktree, and a way to work in its folder there. A computer
 * brain brings its own shell; an agent that thinks through the API works with its code tools, so it needs to be
 * allowed to run code (`codeRunning`).
 */
export async function worksInSessions(
  db: Database,
  agent: { id: string; orgId: string; brain: string; machineId: string | null },
): Promise<boolean> {
  if (!agent.machineId) return false;
  if (isComputerBrain(agent.brain)) return true;
  return (await codeRunning(db, agent.orgId, agent.id)).refused === null;
}

export { CODE_SESSION_HIDDEN_TOOLS } from "./code-session-tools";

/** `ensure` copies `.env*` files and may prune: more than a plain request (as for a mission). */
const ENSURE_TIMEOUT_MS = 120_000;
/** A clone still running on the computer is asked again this often, this many times. */
const CLONE_RETRY_MS = 15_000;
const CLONE_RETRIES = 40;
/**
 * A git command for the panel (diff, status) never runs longer than this on the computer, and the computer answers
 * within `GIT_READ_ANSWER_MS`: both under the apps' own wait for a read (`READ_TIMEOUT_MS`, 30 s), so a computer busy
 * with its agent's work is said to be slow (`machine.timeout`) instead of the server reading as unreachable.
 */
const GIT_READ_SECONDS = 20;
const GIT_READ_ANSWER_MS = 25_000;
/** A read the computer cut at `seconds`: the same words as one it never answered. */
const slowRead = (seconds = GIT_READ_SECONDS) =>
  new MachineRequestError("timeout", `the computer did not answer within ${seconds} s`);
/** The diff the panel reads: past this, the files are listed without their patch. */
const DIFF_MAX_CHARS = 1_500_000;
/** What a failed worktree keeps of the reason. */
const ERROR_CHARS = 2_000;
/** The request: as long as a chat message may be. */
export const REQUEST_MAX_CHARS = 20_000;
/** A session's name: what fits a row of the list. */
const TITLE_MAX_CHARS = 72;

export interface CodeSessionDeps {
  db: Database;
  pubsub?: PubSub;
  /** Connected computers: makes the worktree and reads git there. */
  hub?: MachineCaller | null;
  /** Our public URL and secret, for the git proxy the clone goes through (`machineGitSetup`). */
  git?: MachineGitDeps["git"] | null;
  /** Our GitHub App, for fetching straight from GitHub where it is installed. */
  github?: MachineGitDeps["github"];
  log?: { warn(message: string, data?: Record<string, unknown>): void };
}

/** The conversation a session was opened from (a suggestion in it, ADR 0215 §11): its message, for the way back. */
export interface CodeSessionFrom {
  channelId: string;
  messageId: string;
  threadId: string | null;
}

/** The root message's `meta.codeSession`: never drawn, never routed. */
export interface CodeSessionMeta {
  sessionId: string;
  repo: string;
  title: string;
  from?: CodeSessionFrom;
  /** A conversation added beside the main one (ADR 0215 §16): its number, from 2. The main one's root has none. */
  conversation?: number;
  /**
   * The milestones told in the conversation it was opened from (ADR 0215 §8), on the main root: written only by
   * `tellCodeSessionOrigin`'s claim, read raw (`toldOf`), never by `codeSessionOf`.
   */
  told?: CodeSessionTold;
}

/** Each milestone told once where a session came from: the pull requests told opened and merged, when it closed. */
export interface CodeSessionTold {
  pr_opened?: number;
  pr_merged?: number;
  /** When it was closed (ISO). */
  closed?: string;
}

const fromOf = (v: unknown): CodeSessionFrom | undefined => {
  const f = v as Partial<CodeSessionFrom> | null | undefined;
  return f && typeof f.channelId === "string" && typeof f.messageId === "string"
    ? { channelId: f.channelId, messageId: f.messageId, threadId: typeof f.threadId === "string" ? f.threadId : null }
    : undefined;
};

export function codeSessionOf(meta: unknown): CodeSessionMeta | null {
  const v = (meta as { codeSession?: unknown } | null)?.codeSession as Partial<CodeSessionMeta> | undefined;
  if (!v || typeof v.sessionId !== "string" || typeof v.repo !== "string") return null;
  const from = fromOf(v.from);
  const n = v.conversation;
  return {
    sessionId: v.sessionId,
    repo: v.repo,
    title: typeof v.title === "string" ? v.title : "",
    ...(from ? { from } : {}),
    ...(typeof n === "number" && Number.isInteger(n) && n >= 2 ? { conversation: n } : {}),
  };
}

/** A name someone gave a session (an agent's suggestion): one line, cut at a word to fit the list's row. */
export function sessionTitle(raw: string | undefined): string {
  const line = (raw ?? "").replace(/\s+/g, " ").trim();
  if (line.length <= TITLE_MAX_CHARS) return line;
  const cut = line.slice(0, TITLE_MAX_CHARS);
  const space = cut.lastIndexOf(" ");
  return `${space > 0 ? cut.slice(0, space) : cut}…`;
}

const shortId = (id: string) => id.replace(/-/g, "").slice(-8);

/**
 * A project only on the agent's computer, with no remote yet (ADR 0215): named like a folder (letters, digits, dots,
 * dashes, underscores, not starting with a dot), it lives in `projects/<name>` in the agent's folder, a git repository
 * of its own made on first use. A session on it has `repo` = that name (no slash), so `isLocalSession` tells it apart
 * from a GitHub repository's (`owner/name`).
 */
export const LOCAL_PROJECTS_DIR = "projects";
const LOCAL_NAME = /^(?!\.)[A-Za-z0-9._-]{1,64}$/;
export const localProjectName = (input: string) => {
  const name = withoutTrailingSlashes(input.trim());
  return LOCAL_NAME.test(name) ? name : null;
};
export const isLocalSession = (row: Pick<CodeSessionRow, "repo">) => !isHostedRepo(row.repo);

/** The clone failed for want of GitHub access: stored as this code, said in the person's language by the apps. */
export const GITHUB_ACCESS_ERROR = "github_access";

/** The session's folder, relative to the agent's folder (`.worktrees/` stays out of git on the runner). */
export const codeWorktreePath = (sessionId: string) => `.worktrees/c-${shortId(sessionId)}`;

/**
 * `agentes/<handle>/<slug of the title>-<4 hex>`: under the agent's own prefix, the only new branches the git proxy
 * lets it push (`refRule`); the tail keeps two sessions with the same title apart.
 */
export const codeBranchName = (handle: string, title: string, sessionId: string) =>
  `agentes/${handle}/${branchSlug(title) || "work"}-${shortId(sessionId).slice(-4)}`;

const isStop = (c: string) => c === "." || c === "!" || c === "?";

/**
 * The session's name from the request: its first sentence of its first line, without a trailing period, capitalized,
 * at most 72 characters (cut at a word). People rename it.
 */
export function titleOfRequest(text: string): string {
  const line =
    text
      .split("\n")
      .map((l) => l.trim())
      .find(Boolean) ?? "";
  const sentence = trimEdges(/^(.+?[.!?])(\s|$)/.exec(line)?.[1] ?? line, isStop, "end").trim();
  const clean = sentence.replace(/\s+/g, " ");
  const cut = clean.length > 72 ? `${clean.slice(0, 72).replace(/\s+\S*$/, "")}…` : clean;
  return cut ? cut.charAt(0).toLocaleUpperCase() + cut.slice(1) : "Code session";
}

/** The session's agent, for the chat's routing: what names nobody in the session is for it, once it can work. */
export const codeAgentSql = (channelId: SQL) =>
  sql`(select cs.agent_id from ${codeSessions} cs
    join ${schema.agents} ca on ca.id = cs.agent_id and ca.archived_at is null
    where cs.channel_id = ${channelId} and cs.archived_at is null and cs.worktree_state = 'ready' limit 1)`;

/**
 * Who a person names in a session's conversation joins it (ADR 0215): an agent of the workspace by its handle (so the
 * mention wakes it there), a person of the workspace too (they see and talk in the session from then on; what they
 * may do on the computer stays the computer's rule). Returns nothing; the members cache is dropped.
 */
export async function admitCodeMembers(db: Executor, orgId: string, channelId: string, handles: string[]) {
  const clean = [...new Set(handles.map((h) => h.toLowerCase()).filter((h) => /^[a-z0-9_.-]+$/.test(h)))];
  if (clean.length === 0) return;
  const list = `{${clean.join(",")}}`;
  const agents = await db
    .select({ id: schema.agents.id })
    .from(schema.agents)
    .where(
      and(
        eq(schema.agents.orgId, orgId),
        isNull(schema.agents.archivedAt),
        isNull(schema.agents.deletedAt),
        sql`lower(${schema.agents.handle}) = any(${list}::text[])`,
      ),
    );
  if (agents.length > 0)
    await db
      .insert(channelMembers)
      .values(agents.map((a) => ({ orgId, channelId, agentId: a.id, autoReply: true })))
      .onConflictDoNothing();
  await db.execute(sql`insert into ${channelMembers} (org_id, channel_id, user_id)
    select om.org_id, ${channelId}::uuid, om.user_id from ${schema.organizationMembers} om
    where om.org_id = ${orgId}::uuid and lower(om.handle) = any(${list}::text[])
    on conflict do nothing`);
  caches.channelMembers.delete(`${orgId}:${channelId}`);
  // Each agent's list of conversations it sees (`readableChannelIds`), as every other way in drops it.
  for (const a of agents) caches.scopes.deletePrefix(`${orgId}:${a.id}:visible`);
}

/** The session whose conversation is `channelId`, if any (one per conversation: the org's unique index). */
export async function codeSessionOfChannel(
  db: Executor,
  orgId: string,
  channelId: string,
): Promise<CodeSessionRow | null> {
  const [row] = await db
    .select()
    .from(codeSessions)
    .where(and(eq(codeSessions.orgId, orgId), eq(codeSessions.channelId, channelId)))
    .limit(1);
  return row ?? null;
}

/** A run in a code session's conversation, as its tool context and its brain plan carry it. */
export interface CodeSessionContext {
  /**
   * Where the session works: its computer and its worktree (relative to the agent's folder, as the runner resolves
   * it), for the session's own agent while the worktree is ready on the computer the agent uses; null for an agent
   * called in (it works in its own folder) and while the session's own agent has no place (`unavailable`).
   */
  place: { machineId: string; cwd: string } | null;
  /**
   * Why the session's own agent has no place, for it to read: its turn on a computer and its tools that act there
   * refuse with these words, never working in its own folder instead.
   */
  unavailable?: string;
  /** The session, for its own agent in every state (ADR 0215 §18): its phones are read by it. */
  id?: string;
  /**
   * Whether this run or task changes the worktree's files now (ADR 0215 §15, one writer at a time), set only with a
   * place: the run claimed the write, or it was read for this run or task. False: it only reads, plans and answers.
   */
  writes?: boolean;
}

const PLACE_PREPARING =
  "This session's worktree is still being prepared on your computer: nothing can run or change yet.";
const PLACE_GONE =
  "This session's worktree is gone (the session was closed, or its worktree failed or was removed): nothing runs here any more. Tell the person; they can retry the session or open a new one.";
const PLACE_MOVED =
  "This session's worktree is on a computer you no longer use: nothing runs here. Tell the person; a new session works on your current computer.";

/**
 * Where an agent works in a session: the session's own agent in its worktree, while it is ready on the computer the
 * agent uses now (a session never sends work to a computer the agent left); anyone else in their own folder.
 */
function placeIn(row: CodeSessionRow, agent: { id: string; machineId: string | null }): CodeSessionContext {
  if (row.agentId !== agent.id) return { place: null };
  const id = row.id;
  if (row.archivedAt || row.worktreeState === "failed" || row.worktreeState === "removed" || !row.worktreePath)
    return { id, place: null, unavailable: PLACE_GONE };
  if (row.worktreeState !== "ready") return { id, place: null, unavailable: PLACE_PREPARING };
  if (!row.machineId || row.machineId !== agent.machineId) return { id, place: null, unavailable: PLACE_MOVED };
  return { id, place: { machineId: row.machineId, cwd: row.worktreePath } };
}

/**
 * The code session of a run in `channelId`, or null when the conversation isn't a session's. With a place, whether
 * the turn changes the worktree's files (ADR 0215 §15): `claimFor` takes the write for that run when nobody else
 * holds it (a run starting; `pubsub` tells the session's people when it changed hands); `runId` or `taskId` only
 * reads who holds it (a call during a run, a task's call).
 */
export async function codeSessionContext(
  db: Executor,
  orgId: string,
  channelId: string,
  agentId: string,
  as: { claimFor?: string; runId?: string; taskId?: string; pubsub?: PubSub } = {},
): Promise<CodeSessionContext | null> {
  const row = await codeSessionOfChannel(db, orgId, channelId);
  if (!row) return null;
  if (row.agentId !== agentId) return { place: null };
  const [agent] = await db
    .select({ id: schema.agents.id, machineId: schema.agents.machineId })
    .from(schema.agents)
    .where(and(eq(schema.agents.orgId, orgId), eq(schema.agents.id, agentId)));
  const at = placeIn(row, agent ?? { id: agentId, machineId: null });
  if (!at.place) return at;
  if (as.claimFor) return { ...at, writes: (await claimCodeSessionWrite(db, row, as.claimFor, as.pubsub)).writes };
  if (!as.runId && !as.taskId) return at;
  const writer = await codeSessionWriter(db, row);
  const writes = as.taskId
    ? writer?.kind === "task" && writer.taskId === as.taskId
    : writer?.kind === "conversation" && writer.runId === as.runId;
  return { ...at, writes };
}

/**
 * Where the worktree's branch started, for its agent (ADR 0215 §3): the remote's newest default branch, as an earlier
 * fetch left it (the remote couldn't be reached), or the checkout's own branch (the remote's couldn't be used there).
 * Today's words where that isn't known: a computer older than protocol 107, a local project.
 */
function startedLine(row: CodeSessionRow): string {
  const branch = row.branch ?? "?";
  const base = row.baseBranch;
  const at = row.baseSha ? ` (${row.baseSha.slice(0, 7)})` : "";
  const start = `You work in its own git worktree, on branch \`${branch}\`,`;
  if (base && row.baseFrom === "remote")
    return `${start} made from the newest \`${base}\` on the remote, fetched as the session began${at}: only your commits are on top of it.`;
  if (base && row.baseFrom === "remote_cached")
    return `${start} made from \`${base}\` as last fetched from the remote${at}, since the remote couldn't be reached as the session began: fetch, and look at \`git log HEAD..origin/${base}\` before you push or open a pull request.`;
  if (base && row.baseFrom === "checkout")
    return `${start} made from the checkout's own branch \`${base}\`${at}, since the newest code on the remote couldn't be used on this computer: it may hold commits that aren't this session's, so check \`git log\` before you push or open a pull request.`;
  return `${start} made from \`${base ?? "the default branch"}\`${row.baseSha ? ` at ${row.baseSha.slice(0, 7)}` : ""}.`;
}

/**
 * How long the work a closed session hadn't committed is pointed to in its agent's new sessions on that repository
 * (ADR 0215 §17), and how long its worktree's removal is tried again when its computer comes back.
 */
const CLOSED_KEPT_MS = 30 * 24 * 3600_000;

/**
 * Whether work a closed session of this agent, on this computer and repository, hadn't committed is kept there
 * (`saved_sha`, ADR 0215 §17), from a session closed in the last 30 days.
 */
export async function hasSavedWork(
  db: Executor,
  row: Pick<CodeSessionRow, "orgId" | "agentId" | "machineId" | "repo">,
): Promise<boolean> {
  if (!row.machineId) return false;
  const [saved] = await db
    .select({ id: codeSessions.id })
    .from(codeSessions)
    .where(
      and(
        eq(codeSessions.orgId, row.orgId),
        eq(codeSessions.agentId, row.agentId),
        eq(codeSessions.machineId, row.machineId),
        sql`lower(${codeSessions.repo}) = lower(${row.repo})`,
        isNotNull(codeSessions.savedSha),
        gt(codeSessions.archivedAt, new Date(Date.now() - CLOSED_KEPT_MS)),
      ),
    )
    .limit(1);
  return Boolean(saved);
}

/**
 * What a run in the session reads about it (in its context, never shown): the repository, the branch and where it
 * started, the folder it works in, and how to work there; for its own agent, the conversation it was opened from (ADR
 * 0215 §11). `first`: the conversation's first turn; on the main one the project may need installing. `conversation`:
 * its number when it isn't the main one (ADR 0215 §16).
 */
export async function codeSessionBrief(
  db: Database,
  orgId: string,
  channelId: string,
  agentId: string,
  options: { first?: boolean; conversation?: number } = {},
): Promise<string | null> {
  const row = await codeSessionOfChannel(db, orgId, channelId);
  if (!row || row.archivedAt) return null;
  const own = row.agentId === agentId;
  const local = isLocalSession(row);
  const n = options.conversation && options.conversation >= 2 ? options.conversation : 1;
  const lines = [
    "# This conversation: a code session",
    local
      ? `A person opened this session to work on the project "${row.repo}", a local git repository on your computer (\`${row.repoDir}\`, no remote): "${row.title}".`
      : `A person opened this session to work on ${row.repo}: "${row.title}".`,
  ];
  if (n >= 2)
    lines.push(
      `This is the session's conversation ${n}, opened beside its main one: the person reads each conversation apart, and this one starts without the others' history.`,
    );
  const cited = own ? await originCitation(db, row) : null;
  if (cited) lines.push(cited);
  const at = own
    ? placeIn(
        row,
        (
          await db
            .select({ id: schema.agents.id, machineId: schema.agents.machineId })
            .from(schema.agents)
            .where(and(eq(schema.agents.orgId, orgId), eq(schema.agents.id, agentId)))
        )[0] ?? { id: agentId, machineId: null },
      )
    : null;
  if (at?.place) {
    lines.push(
      `${startedLine(row)} That worktree is your working folder for this conversation: every relative path, in your commands and your file tools, is inside it.`,
      "Work like in a terminal with this person: read, change and run things in that folder, and say what you did in a few words. Don't touch other checkouts.",
      "If you hand work to helpers of your own (subagents, a workflow), keep it in this turn and answer once, with what they found: work left running in the background means a second answer later.",
      "Say what each command or tool call of yours is for in the person's language: each one is a line of your work they read.",
      "Your computer's screen is this session's preview: the person watches it beside the conversation. When what you made can be looked at (a page, an app, a UI), show it there yourself before you say it's done, without being asked: run the project's dev server, or serve the folder on localhost (for example `python3 -m http.server 8000`, left running in the background), open that address in your browser, look at it and fix what is off. The browser opens only http and https addresses, never a file. The person sees your screen and the diff: don't save copies of them to the Drive or paste screenshots of them.",
      local
        ? "Commit when a piece of work is done, with a short message. There is no remote: nothing to push."
        : "Commit when a piece of work is done, with a short message. Push and open a pull request only when the person asks.",
    );
    // A shell kept to its own folder by its CLI's sandbox can't write the repository's git data, which is beside the
    // worktree: the runner's own shell can (only named where the agent has it).
    if ((await codeRunning(db, orgId, agentId)).refused === null)
      lines.push(
        "If your own shell can't write the repository's git data from this folder (a sandbox that keeps it inside), commit with run_code, which runs here too.",
      );
    // The main conversation's first turn is the worktree's first: one added later finds it installed.
    if (options.first && n === 1 && row.setupCommand)
      lines.push(`The worktree is new: install the project first if it needs it (\`${row.setupCommand}\`).`);
    if (await hasSavedWork(db, row))
      lines.push(
        "Work that closed sessions of this repository hadn't committed is kept on this computer, each as one commit outside its branch that is never pushed: `git for-each-ref --sort=-creatordate refs/agentes/sessions` lists them, and each one's message names its session's branch. When a person asks for one back, `git show --stat <ref>` shows what it holds and `git cherry-pick --no-commit <ref>` brings it into this worktree.",
      );
  } else if (at?.unavailable) {
    lines.push(at.unavailable);
  } else if (!own) {
    const team = await db
      .select({
        id: schema.agents.id,
        name: schema.agents.name,
        handle: schema.agents.handle,
        machineId: schema.agents.machineId,
      })
      .from(schema.agents)
      .where(and(eq(schema.agents.orgId, row.orgId), inArray(schema.agents.id, [row.agentId, agentId])));
    const lead = team.find((a) => a.id === row.agentId);
    const me = team.find((a) => a.id === agentId);
    const name = lead?.name ?? "The session's agent";
    lines.push(
      `${name} works in this session's worktree; you were called in to help (read, review, test). Don't change its files.`,
    );
    if (lead && row.worktreeState === "ready" && row.worktreePath)
      lines.push(
        me?.machineId && me.machineId === row.machineId
          ? `It is on your computer too, beside your folder: \`../${agentFolderOf(lead)}/${row.worktreePath}\` (branch \`${row.branch ?? "?"}\`). Read what you need there; if you can't, ask ${lead.name}.`
          : `It is on ${lead.name}'s computer, not yours: ask ${lead.name} for what you need to read.`,
      );
  }
  return lines.join("\n");
}

/**
 * Where the session was opened from, for its own agent's brief (ADR 0215 §11): the conversation of the suggestion, to
 * read with `read_conversation` when the request needs more of it than its thread's range holds. Only while it isn't
 * archived and everyone who reads the session also reads it (`peopleAllIn`); null for a session opened from Code. A
 * DM is never named by its internal name.
 */
async function originCitation(db: Database, row: CodeSessionRow): Promise<string | null> {
  const from = codeSessionOf((await getMessage(db, row.orgId, row.rootMessageId))?.meta)?.from;
  if (!from) return null;
  const [origin] = await db
    .select({ kind: channels.kind, name: channels.name })
    .from(channels)
    .where(
      and(
        eq(channels.orgId, row.orgId),
        eq(channels.id, from.channelId),
        isNull(channels.archivedAt),
        isNull(channels.deletedAt),
      ),
    );
  if (!origin || !(await peopleAllIn(db, row.orgId, row.channelId, from.channelId))) return null;
  const where =
    origin.kind === "dm"
      ? "your DM with the person who opened it"
      : origin.kind === "channel"
        ? `#${origin.name}`
        : "another conversation";
  const place = from.threadId ? `a thread in ${where}` : where;
  const read = from.threadId ? `thread_id ${from.threadId}` : `message ${from.messageId}`;
  return `It was opened from ${place}: read more of it with read_conversation (${read}) when the request needs it.`;
}

/**
 * An agent's folder's name on its computer, as the runner names it (`agentFolderName` in the runner's `paths.ts`):
 * `<handle>-<first 8 of its id>`. Agents of one workspace keep theirs side by side.
 */
export function agentFolderOf(agent: { id: string; handle: string }) {
  const slug = agent.handle.toLowerCase().replace(/[^a-z0-9_-]+/g, "-");
  const handle = trimEdges(slug, (c) => c === "-" || c === "_" || c === ".").slice(0, 40);
  return `${handle || "agent"}-${agent.id
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .slice(0, 8)}`;
}

/** One session as the apps show it. */
export interface CodeSessionView {
  id: string;
  channelId: string;
  rootId: string;
  title: string;
  repo: string;
  branch: string | null;
  baseBranch: string | null;
  /** What the worktree started from (ADR 0215 §3); null when that isn't known (an older computer, a local project). */
  baseFrom: CodeSessionRow["baseFrom"];
  agentId: string;
  machineId: string | null;
  worktree: { state: CodeWorktreeState; error: string | null; errorCode: "github_access" | null };
  /** A project only on the agent's computer (no remote): no push, no pull request. */
  local: boolean;
  pr: { number: number; url: string | null } | null;
  stat: { files: number; added: number; removed: number; at: string | null };
  /** The plan its CLI keeps, pinned on top of the session (§14); null until it keeps one. */
  plan: schema.CodeSessionPlan | null;
  /** What it is doing now, for the list: preparing, failed, working (a live run), waiting (on this person), idle. */
  work: "preparing" | "failed" | "working" | "waiting" | "idle";
  createdBy: string | null;
  createdAt: string;
  lastAt: string;
  /** The conversation it was opened from (ADR 0215 §11), on the session's own page only, for whoever can see it. */
  from?: CodeSessionOrigin;
  /** Its conversations, the main one first (ADR 0215 §16), on the session's own page only. */
  conversations?: CodeSessionConversation[];
  /** Who changes the worktree's files now (ADR 0215 §15), null: nobody; on the session's own page only. */
  writer?: CodeSessionWriter | null;
  /** The phones it shows (ADR 0215 §18), with whether this reader may watch each; on the session's own page only. */
  devices?: CodeSessionDeviceView[];
  /**
   * Closing it keeps what wasn't committed (ADR 0215 §17): its computer is new enough. On the session's own page only,
   * for the close dialog.
   */
  savesOnClose?: boolean;
}

/** Where a session was opened from: "your conversation with Leo" (a DM) or "#general" (a channel's name). */
export interface CodeSessionOrigin extends CodeSessionFrom {
  kind: "dm" | "channel";
  name: string;
}

function viewOf(
  row: CodeSessionRow,
  facts: { working: boolean; waiting: boolean; lastAt: Date | null },
): CodeSessionView {
  const state = codeWorktreeStateOf(row.worktreeState);
  const work =
    state === "preparing"
      ? "preparing"
      : state === "failed"
        ? "failed"
        : facts.waiting
          ? "waiting"
          : facts.working
            ? "working"
            : "idle";
  return {
    id: row.id,
    channelId: row.channelId,
    rootId: row.rootMessageId,
    title: row.title,
    repo: row.repo,
    branch: row.branch,
    baseBranch: row.baseBranch,
    baseFrom: row.baseFrom ?? null,
    agentId: row.agentId,
    machineId: row.machineId,
    worktree:
      row.worktreeError === GITHUB_ACCESS_ERROR
        ? { state, error: null, errorCode: "github_access" }
        : { state, error: row.worktreeError, errorCode: null },
    local: isLocalSession(row),
    pr: row.prNumber ? { number: row.prNumber, url: row.prUrl } : null,
    stat: { files: row.files, added: row.added, removed: row.removed, at: row.statAt?.toISOString() ?? null },
    plan: row.plan ?? null,
    work,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    lastAt: (facts.lastAt ?? row.updatedAt).toISOString(),
  };
}

/** Live runs, what waits on `userId`, and the last message, for these sessions' conversations (one query each). */
async function factsFor(db: Executor, orgId: string, userId: string, rows: CodeSessionRow[]) {
  const ids = rows.map((r) => r.channelId);
  if (ids.length === 0) return new Map<string, { working: boolean; waiting: boolean; lastAt: Date | null }>();
  // Each conversation's newest message, read backwards from its end (`(channel_id, created_at)`), not all of it.
  const newest = db
    .select({ channelId: messages.channelId, at: messages.createdAt })
    .from(messages)
    .where(and(eq(messages.orgId, orgId), sql`${messages.channelId} = s.id`, isNull(messages.deletedAt)))
    .orderBy(desc(messages.createdAt))
    .limit(1)
    .as("newest");
  const [live, waiting, last] = await Promise.all([
    db
      .selectDistinct({ channelId: agentRuns.channelId })
      .from(agentRuns)
      .where(
        and(
          eq(agentRuns.orgId, orgId),
          inArray(agentRuns.channelId, ids),
          inArray(agentRuns.status, ["queued", "running", "waiting_approval"]),
        ),
      ),
    db
      .select({ channelId: sql<string>`${notifications.source}->>'channelId'` })
      .from(notifications)
      .where(
        and(
          eq(notifications.orgId, orgId),
          eq(notifications.userId, userId),
          eq(notifications.waiting, true),
          isNull(notifications.doneAt),
          sql`${notifications.source}->>'channelId' in (${sql.join(
            ids.map((id) => sql`${id}`),
            sql`, `,
          )})`,
        ),
      ),
    db
      .select({ channelId: newest.channelId, at: newest.at })
      .from(sql`unnest(${`{${ids.join(",")}}`}::uuid[]) as s(id)`)
      .crossJoinLateral(newest),
  ]);
  const liveSet = new Set(live.map((r) => r.channelId));
  const waitSet = new Set(waiting.map((r) => r.channelId));
  const lastBy = new Map(last.map((r) => [r.channelId, r.at]));
  return new Map(
    ids.map((id) => [id, { working: liveSet.has(id), waiting: waitSet.has(id), lastAt: lastBy.get(id) ?? null }]),
  );
}

async function requireMember(db: Executor, userId: string, orgId: string) {
  const membership = await getMembership(db, userId, orgId);
  if (!membership) throw new ForbiddenError("You are not a member of this organization");
  return membership;
}

/**
 * The sessions `userId` takes part in (a member of the conversation: who opened it and who was called in), newest
 * activity first, archived ones left out.
 */
export async function listCodeSessions(db: Database, userId: string, orgId: string): Promise<CodeSessionView[]> {
  await requireMember(db, userId, orgId);
  const rows = await db
    .select({ session: codeSessions })
    .from(codeSessions)
    .innerJoin(
      channelMembers,
      and(eq(channelMembers.channelId, codeSessions.channelId), eq(channelMembers.userId, userId)),
    )
    .where(and(eq(codeSessions.orgId, orgId), isNull(codeSessions.archivedAt)))
    .orderBy(desc(codeSessions.updatedAt))
    .limit(200);
  const sessions = rows.map((r) => r.session);
  const facts = await factsFor(db, orgId, userId, sessions);
  return sessions
    .map((s) => viewOf(s, facts.get(s.channelId) ?? { working: false, waiting: false, lastAt: null }))
    .sort((a, b) => b.lastAt.localeCompare(a.lastAt));
}

/** One session, for whoever reads its conversation (the channel's own check, `requireChannelAccess`). */
export async function requireCodeSession(db: Database, userId: string, orgId: string, sessionId: string) {
  const [row] = await db
    .select()
    .from(codeSessions)
    .where(and(eq(codeSessions.id, sessionId), eq(codeSessions.orgId, orgId)))
    .limit(1);
  if (!row || row.archivedAt) throw new NotFoundError("Code session not found");
  await requireChannelAccess(db, userId, orgId, row.channelId);
  return row;
}

/**
 * One session for its page: the list's view, and on this read only where it was opened from, its conversations, who
 * changes its files now, its phones as this reader may see them, and whether closing it keeps what wasn't committed.
 */
export async function getCodeSession(
  db: Database,
  userId: string,
  orgId: string,
  sessionId: string,
): Promise<CodeSessionView> {
  const row = await requireCodeSession(db, userId, orgId, sessionId);
  const [facts, from, conversations, writer, devices, savesOnClose] = await Promise.all([
    factsFor(db, orgId, userId, [row]),
    originOf(db, userId, row),
    codeSessionConversations(db, row, userId),
    codeSessionWriter(db, row),
    codeSessionDevicesView(db, userId, orgId, row),
    savesOnCloseOf(db, row),
  ]);
  const view = viewOf(row, facts.get(row.channelId) ?? { working: false, waiting: false, lastAt: null });
  return { ...view, ...(from ? { from } : {}), conversations, writer, devices, savesOnClose };
}

/** Whether the session's computer keeps what wasn't committed when it closes (`WORKTREE_SAVE_PROTOCOL`). */
async function savesOnCloseOf(db: Executor, row: CodeSessionRow): Promise<boolean> {
  if (!row.machineId) return false;
  const [machine] = await db
    .select({ protocol: machines.protocol })
    .from(machines)
    .where(and(eq(machines.orgId, row.orgId), eq(machines.id, row.machineId)));
  return (machine?.protocol ?? 0) >= WORKTREE_SAVE_PROTOCOL;
}

/**
 * The conversation a session was opened from (its root's `meta.codeSession.from`, ADR 0215 §11), named the way the
 * apps say it, for whoever can open it: nothing for a person it isn't shared with.
 */
async function originOf(db: Database, userId: string, row: CodeSessionRow): Promise<CodeSessionOrigin | null> {
  const from = codeSessionOf((await getMessage(db, row.orgId, row.rootMessageId))?.meta)?.from;
  if (!from) return null;
  const channel = (await requireChannelAccess(db, userId, row.orgId, from.channelId).catch(() => null))?.channel;
  if (!channel) return null;
  if (channel.kind === "dm") {
    const agent = await getAgentCached(db, row.orgId, row.agentId);
    return { ...from, kind: "dm", name: agent?.name ?? "" };
  }
  return { ...from, kind: "channel", name: channel.name };
}

/** Changes the session's row and tells its people (the list and the header read it again). */
async function setSession(
  deps: Pick<CodeSessionDeps, "db" | "pubsub">,
  row: CodeSessionRow,
  patch: Partial<CodeSessionRow>,
) {
  const [fresh] = await deps.db
    .update(codeSessions)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(codeSessions.id, row.id))
    .returning();
  const next = fresh ?? row;
  await announceCodeSession(deps, next);
  return next;
}

export interface CreateCodeSessionInput {
  agentId: string;
  /** `owner/name` (or a GitHub URL). */
  repo: string;
  /** The request: the conversation's first message. */
  text: string;
  /** Its name, when someone gave one (an agent's suggestion); else the request's first sentence. */
  title?: string;
  /** The conversation it was opened from (a suggestion in it, ADR 0215 §11). */
  from?: CodeSessionFrom;
}

/**
 * The conversation a session is opened from, checked once more (ADR 0215 §11): a live message there, in the place it
 * names, that this person reads. Not found otherwise, as any message they can't read.
 */
async function requireOrigin(db: Database, userId: string, orgId: string, from: CodeSessionFrom) {
  const notFound = () => new NotFoundError("Message not found");
  await requireChannelAccess(db, userId, orgId, from.channelId).catch((error) => {
    throw error instanceof ForbiddenError || error instanceof NotFoundError ? notFound() : error;
  });
  const message = await getMessage(db, orgId, from.messageId);
  if (!message || message.deletedAt || message.channelId !== from.channelId || message.threadId !== from.threadId)
    throw notFound();
}

/**
 * Opens a session: its conversation (a `code` channel with the person and the agent as members, and the root), the
 * row, then the request as the first reply through the chat's own path. The worktree is made after (`prepare`); the
 * request waits for it (`codeAgentSql` reads only a ready session) and goes to the agent once it is ready.
 */
export async function createCodeSession(
  deps: CodeSessionDeps & {
    /** `meta`: as `postPersonMessage`'s. */
    postRequest: (channelId: string, rootId: string, text: string, meta?: Record<string, unknown>) => Promise<unknown>;
  },
  userId: string,
  orgId: string,
  input: CreateCodeSessionInput,
): Promise<CodeSessionView> {
  const membership = await requireMember(deps.db, userId, orgId);
  if (!can(membership, "post")) throw new ForbiddenError("You can't post in this workspace");
  const text = input.text.trim();
  if (!text) throw new ValidationError("Say what to do", "code_session.empty");
  if (text.length > REQUEST_MAX_CHARS) throw new ValidationError("The request is too long", "code_session.too_long");
  // A repository on a git host (`owner/name` on GitHub, `gitlab:group/project`, or its address), else a local
  // project's name on the agent's computer.
  const parsed = repoRefFrom(input.repo, await activeConnections(deps.db, orgId));
  const local = parsed ? null : localProjectName(input.repo);
  if (!parsed && !local)
    throw new ValidationError(
      "Give a repository (owner/name, or its address) or a name for a project on the computer",
      "code_session.bad_repo",
    );
  const repo = parsed ? repoRefName(parsed) : (local as string);
  const agent = await getAgentCached(deps.db, orgId, input.agentId);
  if (!agent || agent.archivedAt) throw new NotFoundError("Agent not found");
  // A session is the agent's work for whoever opens it: only someone it answers opens one (`canTalkTo`).
  if (!canTalkTo(agent, userId, speakerOf(membership))) throw await audienceError(deps.db, agent, userId);
  if (!agent.machineId)
    throw new ValidationError("This agent has no computer", "code_session.no_computer", { agent: agent.name });
  if (!(await worksInSessions(deps.db, agent)))
    throw new ValidationError("This agent can't code on its computer", "code_session.cannot_code", {
      agent: agent.name,
    });
  if (parsed && !refInList(await agentRepositoryList(deps.db, orgId, agent.id), repo))
    throw new ValidationError("This agent can't work in that repository", "code_session.repo_not_allowed", {
      agent: agent.name,
      repo,
    });
  if (input.from) await requireOrigin(deps.db, userId, orgId, input.from);

  const id = Bun.randomUUIDv7();
  const title = sessionTitle(input.title) || titleOfRequest(text);
  const row = await deps.db.transaction(async (tx) => {
    const [channel] = await tx
      .insert(channels)
      .values({
        orgId,
        // Internal (never listed): unique per workspace, readable in an agent's prompt.
        name: `code-${shortId(id)}`,
        kind: "code",
        visibility: "private",
        createdByUserId: userId,
      })
      .returning({ id: channels.id });
    if (!channel) throw new Error("channel insert returned nothing");
    // Written directly: the root is never shown, indexed, routed or notified.
    const [root] = await tx
      .insert(messages)
      .values({
        orgId,
        channelId: channel.id,
        authorType: "person",
        authorUserId: userId,
        body: `Code session: ${title}`.slice(0, 2_000),
        meta: {
          codeSession: {
            sessionId: id,
            repo,
            title,
            ...(input.from ? { from: input.from } : {}),
          } satisfies CodeSessionMeta,
        },
      })
      .returning({ id: messages.id });
    if (!root) throw new Error("root insert returned nothing");
    // The conversation it was opened from becomes its thread's context range (ADR 0029, ADR 0215 §11).
    if (input.from)
      await insertOriginRange(tx, {
        orgId,
        channelId: channel.id,
        rootMessageId: root.id,
        createdBy: userId,
        from: input.from,
      });
    await tx.insert(channelMembers).values([
      { orgId, channelId: channel.id, userId },
      { orgId, channelId: channel.id, agentId: agent.id, autoReply: true },
    ]);
    const [session] = await tx
      .insert(codeSessions)
      .values({
        id,
        orgId,
        channelId: channel.id,
        rootMessageId: root.id,
        agentId: agent.id,
        machineId: agent.machineId,
        repo,
        repoDir: parsed ? checkoutDirOf(parsed) : `${LOCAL_PROJECTS_DIR}/${repo}`,
        title,
        branch: codeBranchName(agent.handle, title, id),
        worktreePath: codeWorktreePath(id),
        worktreeState: "preparing",
        createdBy: userId,
      })
      .returning();
    if (!session) throw new Error("session insert returned nothing");
    return session;
  });
  // The agent's list of conversations it sees (`readableChannelIds`) now has this one.
  caches.scopes.deletePrefix(`${orgId}:${row.agentId}:visible`);
  await deps.postRequest(row.channelId, row.rootMessageId, text);
  await announceCodeSession(deps, row);
  // The worktree is made in the background: the conversation shows it preparing meanwhile.
  void prepareCodeSession(deps, row.id).catch((error) =>
    deps.log?.warn("code session prepare failed", { sessionId: row.id, error: String(error) }),
  );
  return getCodeSession(deps.db, userId, orgId, row.id);
}

/** Sessions being prepared in this process (a second call while one runs does nothing). */
const preparing = new Set<string>();

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Makes the session's worktree on the agent's computer: the repository's checkout first (`git.sync`, through our
 * proxy), then the worktree on the session's branch (`mission.worktree`, ADR 0044), then the request goes to the
 * agent. Offline, paused or a runner too old: nothing changes (tried again when the computer is back,
 * `ensureCodeSessionsOn`). Idempotent.
 */
export async function prepareCodeSession(deps: CodeSessionDeps, sessionId: string): Promise<CodeSessionRow | null> {
  if (preparing.has(sessionId)) return null;
  preparing.add(sessionId);
  try {
    return await prepare(deps, sessionId);
  } finally {
    preparing.delete(sessionId);
  }
}

async function prepare(deps: CodeSessionDeps, sessionId: string): Promise<CodeSessionRow | null> {
  const [found] = await deps.db.select().from(codeSessions).where(eq(codeSessions.id, sessionId)).limit(1);
  let row = found ?? null;
  if (!row || row.archivedAt || row.worktreeState === "ready" || row.worktreeState === "removed") return row;
  const hub = deps.hub;
  if (!hub || !row.machineId) return row;
  const machineId = row.machineId;
  const status = await hub.status(machineId).catch(() => null);
  if (!status?.online || status.orgId !== row.orgId || status.protocol < MISSION_WORKTREE_PROTOCOL) return row;
  const agent = await getAgentCached(deps.db, row.orgId, row.agentId);
  if (!agent) return row;
  const scope: AgentScope = { id: agent.id, handle: agent.handle };
  if (row.worktreeState === "failed")
    row = await setSession(deps, row, { worktreeState: "preparing", worktreeError: null });

  // The checkout, cloned or brought up to date (a clone may still be running: asked again for a while); a local
  // project is made on the computer instead, or adopted when its folder is there.
  let repoDir = row.repoDir;
  /** How that last went: whether the remote's newest code was fetched just now (`baseFromOf`). */
  let synced: GitSyncRepo["status"] | null = null;
  /** Why the checkout isn't there, in the computer's words: the worktree's own refusal would only say it is missing. */
  let cloneFailure: string | null = null;
  if (isLocalSession(row)) {
    const made = await ensureLocalProject(hub, machineId, row, scope, agent.name);
    if (made === "away") return row;
    if (made !== "ok") return failSession(deps, row, made);
  } else if (deps.git) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        const sync = await cloneOnMachine(
          { db: deps.db, hub, git: deps.git, github: deps.github ?? null },
          { orgId: row.orgId, agentId: row.agentId, machineId, scope },
          { repo: row.repo, dir: row.repoDir },
        );
        repoDir = sync.dir || row.repoDir;
        synced = sync.status;
        if (sync.status === "failed" && !sync.head) cloneFailure = sync.message || "The repository couldn't be cloned.";
        if (sync.status !== "cloning") break;
      } catch (error) {
        if (error instanceof MachineOfflineError || error instanceof MachinePausedError) return row;
        const message = error instanceof Error ? error.message : String(error);
        // No git host here (not connected, or no git scope): said in the person's words, with the way out (a local
        // project).
        return failSession(deps, row, /no git access to .+ here/i.test(message) ? GITHUB_ACCESS_ERROR : message);
      }
      if (attempt >= CLONE_RETRIES) return failSession(deps, row, "The repository took too long to clone.");
      await sleep(CLONE_RETRY_MS);
    }
  }

  // A hosted session's new branch starts from the remote's newest default branch (ADR 0215 §3), where the computer
  // can make it there; one that has its start already keeps it.
  const fromRemote = !isLocalSession(row) && !row.baseSha && status.protocol >= WORKTREE_START_PROTOCOL;
  let reply: unknown;
  try {
    reply = await hub.call<"mission.worktree">(
      machineId,
      {
        op: "mission.worktree",
        action: "ensure",
        repo: repoDir,
        path: row.worktreePath ?? codeWorktreePath(row.id),
        branch: row.branch ?? codeBranchName(agent.handle, row.title, row.id),
        ...(row.baseSha ? { baseSha: row.baseSha } : {}),
        ...(fromRemote ? { startFrom: "remote" as const } : {}),
        agent: scope,
      },
      { timeoutMs: ENSURE_TIMEOUT_MS },
    );
  } catch (error) {
    const code = error instanceof MachineRequestError ? error.code : null;
    if (
      error instanceof MachineOfflineError ||
      error instanceof MachinePausedError ||
      code === "timeout" ||
      code === "canceled" ||
      code === "paused"
    )
      return row;
    const message = error instanceof Error ? error.message : String(error);
    return failSession(
      deps,
      row,
      cloneFailure ?? (code === "not_git" ? "The repository's folder isn't a git repository." : message),
    );
  }
  const got = parseMissionWorktreeEnsured(reply);
  await ensureGitIdentity(hub, machineId, got?.path || row.worktreePath || codeWorktreePath(row.id), scope, agent.name);
  row = await setSession(deps, row, {
    repoDir,
    worktreePath: got?.path || row.worktreePath,
    branch: got?.branch || row.branch,
    baseBranch: row.baseBranch ?? got?.baseBranch ?? null,
    baseSha: row.baseSha ?? got?.baseSha ?? null,
    baseFrom: row.baseFrom ?? baseFromOf(synced, got),
    setupCommand: got?.setupCommand ?? null,
    worktreeState: "ready",
    worktreeError: null,
  });
  await releaseRequest(deps, row);
  return row;
}

/**
 * What a session's worktree started from (ADR 0215 §3), from how the checkout's sync went and the worktree's answer:
 * the remote's newest default branch when it was fetched just before, as an earlier fetch left it when it wasn't, or
 * the checkout's own branch when the remote's couldn't be used. Null from a computer older than protocol 107 and for
 * a local project, which were never asked.
 */
export function baseFromOf(
  sync: GitSyncRepo["status"] | null,
  ensured: Pick<MissionWorktreeEnsured, "startedFrom"> | null,
): CodeSessionRow["baseFrom"] {
  if (ensured?.startedFrom === "remote") return sync === "cloned" || sync === "updated" ? "remote" : "remote_cached";
  if (ensured?.startedFrom === "checkout") return "checkout";
  return null;
}

/**
 * A local project's folder on the computer, as its agent: made with `git init` (its files, if the folder was there,
 * in a first commit) when it isn't a repository with a commit yet, so the session's worktree can start from it.
 * "ok", "away" (offline, paused) or why it failed.
 */
async function ensureLocalProject(
  hub: MachineCaller,
  machineId: string,
  row: CodeSessionRow,
  scope: AgentScope,
  agentName: string,
): Promise<"ok" | "away" | string> {
  const dir = shellQuote(row.repoDir);
  const who = `-c user.name=${shellQuote(agentName)} -c user.email=${shellQuote(`${scope.handle}@agents.local`)}`;
  const command =
    `mkdir -p ${dir} && cd ${dir} && if ! git rev-parse --verify -q HEAD >/dev/null 2>&1; then ` +
    `(git init -q -b main 2>/dev/null || git init -q) && git add -A && ` +
    `git ${who} commit -q --allow-empty -m 'Start the project'; fi`;
  try {
    const out = await hub.call<"exec">(machineId, {
      op: "exec",
      command,
      timeoutSeconds: 60,
      stream: false,
      agent: scope,
    });
    return out.exitCode === 0 ? "ok" : out.stderr.trim() || "The project's folder couldn't be made.";
  } catch (error) {
    if (error instanceof MachineOfflineError || error instanceof MachinePausedError) return "away";
    return error instanceof Error ? error.message : String(error);
  }
}

/**
 * The agent's name on its commits in the worktree, where the repository has none: the coding CLI commits with plain
 * `git commit`, which stops without one. Kept in the repository's own config (its worktrees share it); never fails
 * the session.
 */
async function ensureGitIdentity(
  hub: MachineCaller,
  machineId: string,
  worktree: string,
  scope: AgentScope,
  agentName: string,
) {
  const set = (key: string, value: string) =>
    `(git config ${key} >/dev/null 2>&1 || git config ${key} ${shellQuote(value)})`;
  const command = `cd ${shellQuote(worktree)} && ${set("user.name", agentName)} && ${set("user.email", `${scope.handle}@agents.local`)}`;
  await hub
    .call<"exec">(machineId, { op: "exec", command, timeoutSeconds: 30, stream: false, agent: scope })
    .catch(() => null);
}

async function failSession(deps: Pick<CodeSessionDeps, "db" | "pubsub">, row: CodeSessionRow, error: string) {
  return setSession(deps, row, { worktreeState: "failed", worktreeError: cutTextEnd(error, ERROR_CHARS) });
}

/**
 * A turn found the session's worktree missing on its computer (removed there behind our back): the session is failed
 * with that reason, so the person retries it, which makes the worktree again (`retryCodeSession`).
 */
export async function loseCodeWorktree(deps: Pick<CodeSessionDeps, "db" | "pubsub">, orgId: string, channelId: string) {
  const row = await codeSessionOfChannel(deps.db, orgId, channelId);
  if (!row || row.archivedAt || row.worktreeState !== "ready") return;
  await failSession(deps, row, "The worktree isn't on the computer any more.");
}

/**
 * Once the worktree is ready: the people's messages that waited for it go to the agent as one run (the newest
 * starts it; the run reads the thread). Only a message from someone the agent answers starts it (`audienceSql`, as a
 * message posted to a ready session). Nothing when a run already answered after them.
 */
export async function releaseRequest(deps: CodeSessionDeps, row: CodeSessionRow) {
  const [lastPerson] = await deps.db
    .select({ id: messages.id, createdAt: messages.createdAt })
    .from(messages)
    .innerJoin(schema.agents, and(eq(schema.agents.orgId, row.orgId), eq(schema.agents.id, row.agentId)))
    .where(
      and(
        eq(messages.orgId, row.orgId),
        eq(messages.channelId, row.channelId),
        eq(messages.threadId, row.rootMessageId),
        eq(messages.authorType, "person"),
        isNull(messages.deletedAt),
        audienceSql("agents", sql`${messages.authorUserId}`, { channelId: sql`${row.channelId}::uuid` }),
      ),
    )
    .orderBy(desc(messages.createdAt))
    .limit(1);
  if (!lastPerson) return;
  const [answered] = await deps.db
    .select({ id: agentRuns.id })
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.orgId, row.orgId),
        eq(agentRuns.channelId, row.channelId),
        eq(agentRuns.agentId, row.agentId),
        sql`${agentRuns.createdAt} >= ${lastPerson.createdAt}`,
      ),
    )
    .limit(1);
  if (answered) return;
  const message = await getMessage(deps.db, row.orgId, lastPerson.id);
  if (!message) return;
  const runs = await deps.db.transaction((tx) => createAgentRuns(tx, message, [row.agentId], "dm"));
  // The receipt of the message that waited: its agent has it now.
  if (runs.length > 0) {
    await publishChannelEvent(deps.pubsub, {
      type: "message.routed",
      channelId: row.channelId,
      messageId: message.id,
      seenBy: runs.map((r) => r.agentId),
      pickedBy: runs.map((r) => r.agentId),
      runs: runs.map((r) => ({ agentId: r.agentId, runId: r.id })),
      strategy: "dm",
    });
  }
  for (const run of runs) {
    await publishChannelEvent(deps.pubsub, {
      type: "agent.thinking",
      channelId: run.channelId,
      threadId: row.rootMessageId,
      agentId: run.agentId,
      runId: run.id,
    });
  }
}

/**
 * The computer came back: its sessions still being prepared (or failed for a reason that may pass) try again, and the
 * worktrees of sessions closed in the last 30 days that are still on it are removed now, with what wasn't committed
 * kept (ADR 0215 §17): one after another in the background, since keeping it may take minutes.
 */
export async function ensureCodeSessionsOn(deps: CodeSessionDeps, machineId: string) {
  const rows = await deps.db
    .select({ id: codeSessions.id })
    .from(codeSessions)
    .where(
      and(
        eq(codeSessions.machineId, machineId),
        isNull(codeSessions.archivedAt),
        eq(codeSessions.worktreeState, "preparing"),
      ),
    );
  const closed = await deps.db
    .select()
    .from(codeSessions)
    .where(
      and(
        eq(codeSessions.machineId, machineId),
        gt(codeSessions.archivedAt, new Date(Date.now() - CLOSED_KEPT_MS)),
        eq(codeSessions.worktreeState, "ready"),
      ),
    );
  if (closed.length > 0)
    void (async () => {
      for (const row of closed) await whileClosing(row.id, () => closeCodeWorktree(deps, row)).catch(() => null);
    })();
  for (const r of rows) await prepareCodeSession(deps, r.id).catch(() => null);
}

/** "Tentar de novo" on a failed session: prepared again from where it stopped. */
export async function retryCodeSession(deps: CodeSessionDeps, userId: string, orgId: string, sessionId: string) {
  const row = await requireCodeSession(deps.db, userId, orgId, sessionId);
  if (row.worktreeState !== "failed") throw new ConflictError("This session isn't failed", "code_session.not_failed");
  await setSession(deps, row, { worktreeState: "preparing", worktreeError: null });
  void prepareCodeSession(deps, row.id).catch(() => null);
  return getCodeSession(deps.db, userId, orgId, row.id);
}

/**
 * The workspace's agents `userId` can start a session with: the ones that can have one (`worksInSessions`) and answer
 * them (`canTalkTo`), oldest first; `first`: stop at one.
 */
async function sessionAgentsIn(
  db: Database,
  orgId: string,
  userId: string,
  speaker: Speaker,
  first = false,
): Promise<string[]> {
  const rows = await db
    .select({
      ...REACH_COLUMNS,
      id: schema.agents.id,
      orgId: schema.agents.orgId,
      brain: schema.agents.brain,
      machineId: schema.agents.machineId,
    })
    .from(schema.agents)
    .where(
      and(
        eq(schema.agents.orgId, orgId),
        isNull(schema.agents.archivedAt),
        isNull(schema.agents.deletedAt),
        isNotNull(schema.agents.machineId),
      ),
    )
    .orderBy(schema.agents.createdAt);
  const found: string[] = [];
  for (const row of rows) {
    if (!canTalkTo(row, userId, speaker)) continue;
    if (!(await worksInSessions(db, row))) continue;
    found.push(row.id);
    if (first) break;
  }
  return found;
}

/**
 * Keep Code in its usual place while it is being retired (ADR 0320). A reachable coding agent or
 * participation in an open session qualifies. The caller checked the workspace membership.
 */
export async function hasCodeWork(db: Database, userId: string, orgId: string): Promise<boolean> {
  const speaker = speakerOf(await getMembership(db, userId, orgId));
  if ((await sessionAgentsIn(db, orgId, userId, speaker, true)).length > 0) return true;
  const [session] = await db
    .select({ id: codeSessions.id })
    .from(codeSessions)
    .innerJoin(
      channelMembers,
      and(eq(channelMembers.channelId, codeSessions.channelId), eq(channelMembers.userId, userId)),
    )
    .where(and(eq(codeSessions.orgId, orgId), isNull(codeSessions.archivedAt)))
    .limit(1);
  return Boolean(session);
}

/**
 * Where a person can start a session: the workspace's agents that can have one (`worksInSessions`) and answer them
 * (`canTalkTo`), each with the repositories it may work in (`any`: its list allows more than it names, so any
 * `owner/name` the person types is tried).
 */
export async function codeStartOptions(db: Database, userId: string, orgId: string) {
  const speaker = speakerOf(await requireMember(db, userId, orgId));
  const agents = [];
  for (const agentId of await sessionAgentsIn(db, orgId, userId, speaker)) {
    const list = await agentRepositoryList(db, orgId, agentId);
    const repos = list.filter((r) => !r.endsWith("/*"));
    agents.push({ agentId, repos, any: list.length === 0 || repos.length < list.length });
  }
  return { agents };
}

/** Renames the session (any member). */
export async function renameCodeSession(
  deps: Pick<CodeSessionDeps, "db" | "pubsub">,
  userId: string,
  orgId: string,
  sessionId: string,
  title: string,
) {
  const row = await requireCodeSession(deps.db, userId, orgId, sessionId);
  const clean = title.trim().replace(/\s+/g, " ").slice(0, 120);
  if (!clean) throw new ValidationError("A name is needed", "code_session.empty_title");
  await setSession(deps, row, { title: clean });
  return getCodeSession(deps.db, userId, orgId, sessionId);
}

/**
 * The message that opened a session was edited, deleted or brought back: the session named by it (`titleOfRequest`) is
 * named again from what it says now, its conversations' first lines and people's inboxes too. A name somebody gave
 * stays, and so does the branch, which may be pushed.
 */
export async function renameSessionOf(deps: { db: Database; pubsub?: PubSub }, before: Message, after: Message) {
  const { db } = deps;
  const { orgId, channelId, threadId } = after;
  const [was, title] = [titleOfRequest(before.body), titleOfRequest(after.body)];
  if (!threadId || was === title) return;
  const [row] = await db
    .update(codeSessions)
    .set({ title, updatedAt: new Date() })
    .where(
      and(
        eq(codeSessions.orgId, orgId),
        eq(codeSessions.channelId, channelId),
        eq(codeSessions.rootMessageId, threadId),
        eq(codeSessions.title, was),
        sql`not exists (select 1 from ${messages} e where e.org_id = ${orgId}::uuid and e.thread_id = ${threadId}::uuid
          and e.created_at < ${after.createdAt.toISOString()}::timestamptz)`,
      ),
    )
    .returning();
  if (!row) return;
  await db
    .update(messages)
    .set({
      body: sql`${`Code session: ${title}`}::text || substr(${messages.body}, char_length(${`Code session: ${was}`}::text) + 1)`,
      meta: sql`jsonb_set(${messages.meta}, '{codeSession,title}', to_jsonb(${title}::text))`,
    })
    .where(
      and(
        eq(messages.orgId, orgId),
        eq(messages.channelId, channelId),
        sql`${messages.meta}->'codeSession'->>'title' = ${was}`,
      ),
    );
  await relabelNotifications(
    deps,
    orgId,
    sql`${notifications.groupKey} like ${`agent_reply:${channelId}:%`} and ${notifications.source}->>'label' = ${was}`,
    title,
  );
  await announceCodeSession(deps, row);
}

/**
 * Closes the session, at once: out of everyone's list and its conversation archived, and the conversation it was
 * opened from told so, once (ADR 0215 §8). Its work ends after, in the background (`closeCodeSessionWork`): the
 * worktree leaves the computer with what wasn't committed kept there (ADR 0215 §17), and its branch stays (pushed work
 * is not lost). Who opened it, or an administrator.
 */
export async function archiveCodeSession(deps: CodeSessionDeps, userId: string, orgId: string, sessionId: string) {
  const row = await requireCodeSession(deps.db, userId, orgId, sessionId);
  const membership = await requireMember(deps.db, userId, orgId);
  if (row.createdBy !== userId && !can(membership, "administrator"))
    throw new ForbiddenError("Only who opened the session closes it", "code_session.not_yours");
  const now = new Date();
  await deps.db.transaction(async (tx) => {
    await tx.update(codeSessions).set({ archivedAt: now, updatedAt: now }).where(eq(codeSessions.id, row.id));
    await tx.update(channels).set({ archivedAt: now }).where(eq(channels.id, row.channelId));
  });
  await announceCodeSession(deps, row);
  // Never what holds the close up: the session is closed whatever its origin hears.
  try {
    await tellCodeSessionOrigin(deps, row, "closed", { by: await personName(deps.db, userId) });
  } catch (error) {
    deps.log?.warn("code session close: telling its origin failed", { sessionId: row.id, error: String(error) });
  }
  void closeCodeSessionWork(deps, row.id, userId).catch(() => null);
}

/** A person's name, as agents read who did something. */
async function personName(db: Executor, userId: string): Promise<string | null> {
  const [user] = await db.select({ name: schema.users.name }).from(schema.users).where(eq(schema.users.id, userId));
  return user?.name ?? null;
}

/** Where closing keeps a session's work that wasn't committed, on its computer (ADR 0215 §17): never pushed. */
export const codeSavedRef = (sessionId: string) => `refs/agentes/sessions/${sessionId}/saved`;

/** Keeping what wasn't committed and removing the worktree runs in the background: it may take this long. */
export const WORKTREE_CLOSE_TIMEOUT_MS = 600_000;

/** A computer that doesn't answer soon can't hold up a close: the session's tasks end here instead. */
const TASK_CANCEL_MS = 15_000;

/** The stop of a closed session's runs: nothing they were sent gets a run of its own (`stopRun`). */
const CLOSED_STOP = "code_session_closed" satisfies SystemStopReason;

/** Sessions being closed in this process (a second close while one runs does nothing). */
const closing = new Set<string>();

async function whileClosing(sessionId: string, work: () => Promise<void>) {
  if (closing.has(sessionId)) return;
  closing.add(sessionId);
  try {
    await work();
  } finally {
    closing.delete(sessionId);
  }
}

/**
 * The end of a closed session's work (ADR 0215 §17), once at a time per session in this process: its runs and tasks
 * stop, its phones' requests still waiting expire, its terminals end, then its worktree leaves the computer with what
 * wasn't committed kept (`closeCodeWorktree`).
 */
export async function closeCodeSessionWork(deps: CodeSessionDeps, sessionId: string, userId: string) {
  await whileClosing(sessionId, async () => {
    const [row] = await deps.db.select().from(codeSessions).where(eq(codeSessions.id, sessionId)).limit(1);
    if (!row?.archivedAt) return;
    const warn = (what: string) => (error: unknown) =>
      deps.log?.warn(`code session close: ${what} failed`, { sessionId, error: String(error) });
    await stopCodeSessionWork(deps, row, userId).catch(warn("stopping its work"));
    await expireCodeSessionRequests(deps, row.orgId, row.id).catch(warn("expiring its device requests"));
    await endCodeSessionShells(deps, row).catch(warn("ending its terminals"));
    await closeCodeWorktree(deps, row).catch(warn("removing its worktree"));
  });
}

/**
 * Ends a closed session's terminals on its computer (ADR 0215 §4, §17): their shells stand in the worktree that leaves
 * next, and each counts against the computer's terminals until it idles out. A computer older than
 * `TERMINAL_GROUP_PROTOCOL` can't list them by session: they end there as before, when they idle out.
 */
async function endCodeSessionShells(deps: CodeSessionDeps, row: CodeSessionRow) {
  const { hub } = deps;
  if (!hub || !row.machineId) return;
  const status = await hub.status(row.machineId).catch(() => null);
  if (!status?.online || status.orgId !== row.orgId || status.protocol < TERMINAL_GROUP_PROTOCOL) return;
  const agent = await getAgentCached(deps.db, row.orgId, row.agentId);
  if (!agent) return;
  const scope = { id: agent.id, handle: agent.handle };
  const list = parseTerminalList(
    await hub.call<"terminal.list">(
      row.machineId,
      { op: "terminal.list", agent: scope, group: row.id },
      { timeoutMs: TASK_CANCEL_MS },
    ),
  );
  for (const terminal of list?.terminals ?? []) {
    await hub
      .call<"terminal.end">(
        row.machineId,
        { op: "terminal.end", agent: scope, group: row.id, terminalId: terminal.id },
        { timeoutMs: TASK_CANCEL_MS },
      )
      .catch(() => null);
  }
}

/**
 * Stops a closed session's work before its worktree is kept and removed (ADR 0215 §17): every run of its conversations
 * not finished stops (`code_session_closed`: what it was sent gets no run of its own, nothing runs in a closed
 * session), and its computer stops its tasks.
 */
export async function stopCodeSessionWork(deps: CodeSessionDeps, row: CodeSessionRow, userId: string) {
  const live = await deps.db
    .select()
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.orgId, row.orgId),
        eq(agentRuns.channelId, row.channelId),
        inArray(agentRuns.status, [...ACTIVE_RUN_STATUSES]),
      ),
    );
  for (const run of live) {
    await stopRun(deps, row.orgId, run, "code", { type: "system", reason: CLOSED_STOP }).catch(() => null);
  }
  const { hub } = deps;
  const call: TaskCall | undefined = hub
    ? (machineId, request) => hub.call(machineId, request, { timeoutMs: TASK_CANCEL_MS })
    : undefined;
  await cancelOrgTasks({ db: deps.db, pubsub: deps.pubsub, call }, row.orgId, userId, undefined, row.channelId);
}

/**
 * Removes a closed session's worktree from its computer (ADR 0215 §17). From protocol 107 what wasn't committed is
 * kept first, as one commit on `codeSavedRef` that is never pushed (`saved_sha`); when it can't be kept nothing is
 * removed, and the session stays `ready` with why (`worktree_error`, for operators), so the work stays on the
 * computer. An older computer removes the folder with what wasn't committed in it, as before. Offline, or no answer in
 * time: nothing changes, and the computer's next hello tries again (`ensureCodeSessionsOn`).
 */
export async function closeCodeWorktree(deps: CodeSessionDeps, row: CodeSessionRow) {
  const { hub } = deps;
  if (!hub || !row.machineId || !row.worktreePath || row.worktreeState !== "ready") return;
  const status = await hub.status(row.machineId).catch(() => null);
  if (!status?.online || status.orgId !== row.orgId) return;
  const agent = await getAgentCached(deps.db, row.orgId, row.agentId);
  if (!agent) return;
  const branch = row.branch ?? "";
  const save =
    status.protocol >= WORKTREE_SAVE_PROTOCOL
      ? {
          ref: codeSavedRef(row.id),
          message: `agentes: what a code session hadn't committed when it closed\n\nIts branch: ${branch}. Kept outside that branch; never pushed.`,
        }
      : null;
  let reply: unknown;
  try {
    reply = await hub.call<"mission.worktree">(
      row.machineId,
      {
        op: "mission.worktree",
        action: "remove",
        repo: row.repoDir,
        path: row.worktreePath,
        // The branch stays: what was pushed (or only committed) is never lost with the folder.
        branch,
        deleteBranch: false,
        agent: { id: agent.id, handle: agent.handle },
        ...(save ? { save } : {}),
      },
      { timeoutMs: WORKTREE_CLOSE_TIMEOUT_MS },
    );
  } catch (error) {
    if (error instanceof MachineRequestError && error.code === "save_failed")
      await deps.db
        .update(codeSessions)
        .set({
          worktreeError: cutTextEnd(
            `Closing couldn't keep the work that wasn't committed, so the worktree stayed on the computer: ${error.message}`,
            ERROR_CHARS,
          ),
        })
        .where(eq(codeSessions.id, row.id));
    return;
  }
  await deps.db
    .update(codeSessions)
    .set({ worktreeState: "removed", savedSha: parseWorktreeSaved(reply)?.sha ?? null, worktreeError: null })
    .where(eq(codeSessions.id, row.id));
}

/* ───────── more conversations in one session (ADR 0215 §16) ───────── */

/** Most conversations a session has: its main one and the ones people add. */
export const CODE_SESSION_CONVERSATIONS_MAX = 20;

/** A conversation's name from its first message, at most (characters): a tab's worth. */
const CONVERSATION_LINE_MAX = 48;

/** One conversation of a session: its thread's root, its number (1: the main one), and what it does now. */
export interface CodeSessionConversation {
  rootId: string;
  n: number;
  createdBy: string | null;
  createdAt: string;
  /** Working (a live run in it), waiting (on the reader), or idle. */
  work: "working" | "waiting" | "idle";
  /** Its thread's title: a person's, or the one the thread's assessment wrote (`threads.assess`); null until then. */
  title: string | null;
  /** Its first message from a person, as one short line: its name until it has a title. */
  firstLine: string | null;
  /** Closed by someone (its thread's state): off the tab row, kept to open again. */
  closed: boolean;
}

/**
 * "+ Conversation": another conversation in the session, a thread of its own in the same worktree and branch,
 * numbered from 2. Its root is written directly, as the session's first one is (never shown, routed or notified);
 * what people send there goes to the session's agent in that thread (`codeAgentSql`). Whoever may post in the session,
 * once its worktree is ready; at most `CODE_SESSION_CONVERSATIONS_MAX`.
 */
export async function createCodeConversation(
  deps: Pick<CodeSessionDeps, "db" | "pubsub">,
  userId: string,
  orgId: string,
  sessionId: string,
): Promise<{ rootId: string; n: number }> {
  const row = await requireCodeSession(deps.db, userId, orgId, sessionId);
  const { membership, workspace } = await requireChannelAccess(deps.db, userId, orgId, row.channelId);
  if (!can(membership, "post")) throw postRefusal(workspace);
  if (row.worktreeState !== "ready") throw new ConflictError("The worktree isn't ready yet", "code_session.not_ready");
  const made = await deps.db.transaction(async (tx) => {
    const [counted] = await tx
      .update(codeSessions)
      .set({ conversations: sql`${codeSessions.conversations} + 1` })
      .where(
        and(
          eq(codeSessions.id, row.id),
          isNull(codeSessions.archivedAt),
          sql`${codeSessions.conversations} < ${CODE_SESSION_CONVERSATIONS_MAX}`,
        ),
      )
      .returning({ n: codeSessions.conversations });
    if (!counted) return null;
    const [root] = await tx
      .insert(messages)
      .values({
        orgId,
        channelId: row.channelId,
        authorType: "person",
        authorUserId: userId,
        body: `Code session: ${row.title} · conversation ${counted.n}`.slice(0, 2_000),
        meta: {
          codeSession: {
            sessionId: row.id,
            repo: row.repo,
            title: row.title,
            conversation: counted.n,
          } satisfies CodeSessionMeta,
        },
      })
      .returning({ id: messages.id });
    if (!root) throw new Error("root insert returned nothing");
    return { rootId: root.id, n: counted.n };
  });
  if (!made)
    throw new ConflictError(
      `A session has at most ${CODE_SESSION_CONVERSATIONS_MAX} conversations`,
      "code_session.too_many_conversations",
      { max: CODE_SESSION_CONVERSATIONS_MAX },
    );
  await announceCodeSession(deps, row);
  return made;
}

/** A conversation's name, at most (characters): a thread's title. */
export const CODE_CONVERSATION_TITLE_MAX = 80;

/** One of the session's conversations by its root, for whoever may post there; null when the root isn't one. */
async function requireCodeConversation(
  db: Database,
  userId: string,
  orgId: string,
  sessionId: string,
  rootId: string,
): Promise<{ row: CodeSessionRow; n: number }> {
  const row = await requireCodeSession(db, userId, orgId, sessionId);
  const { membership, workspace } = await requireChannelAccess(db, userId, orgId, row.channelId);
  if (!can(membership, "post")) throw postRefusal(workspace);
  if (!isUuid(rootId)) throw new NotFoundError("Conversation not found");
  const [root] = await db
    .select({ id: messages.id, meta: messages.meta, threadId: messages.threadId, createdAt: messages.createdAt })
    .from(messages)
    .where(
      and(
        eq(messages.orgId, orgId),
        eq(messages.channelId, row.channelId),
        eq(messages.id, rootId),
        isNull(messages.deletedAt),
      ),
    )
    .limit(1);
  const n = !root || root.threadId ? null : root.id === row.rootMessageId ? 1 : codeSessionOf(root.meta)?.conversation;
  // An added one is from the session's time (the main one's root may be written just before its row).
  if (!root || !n || (n !== 1 && root.createdAt < row.createdAt)) throw new NotFoundError("Conversation not found");
  return { row, n };
}

/** Writes a conversation's thread row (its title, its state), made on first need as `threads.ts` makes it. */
async function writeConversationThread(
  db: Executor,
  row: CodeSessionRow,
  rootId: string,
  set: Partial<typeof threads.$inferInsert>,
) {
  await db
    .insert(threads)
    .values({ orgId: row.orgId, channelId: row.channelId, rootMessageId: rootId })
    .onConflictDoNothing({ target: [threads.orgId, threads.rootMessageId] });
  await db
    .update(threads)
    .set({ ...set, updatedAt: new Date() })
    .where(and(eq(threads.orgId, row.orgId), eq(threads.rootMessageId, rootId)));
}

/**
 * Names one of the session's conversations (ADR 0215 §16): its thread's title, a person's, which the thread's
 * assessment never writes over. Empty gives the assessment the name again. Whoever may post in the session, any of
 * its conversations.
 */
export async function renameCodeConversation(
  deps: Pick<CodeSessionDeps, "db" | "pubsub">,
  userId: string,
  orgId: string,
  sessionId: string,
  rootId: string,
  title: string,
): Promise<void> {
  const { row } = await requireCodeConversation(deps.db, userId, orgId, sessionId, rootId);
  const clean = title.replace(/\s+/g, " ").trim();
  if (clean.length > CODE_CONVERSATION_TITLE_MAX)
    throw new ValidationError(
      `A conversation's name has at most ${CODE_CONVERSATION_TITLE_MAX} characters`,
      "thread.title_too_long",
      { max: CODE_CONVERSATION_TITLE_MAX },
    );
  await writeConversationThread(deps.db, row, rootId, { title: clean || null, titleAuto: false });
  await publishChannelEvent(deps.pubsub, {
    type: "thread.updated",
    channelId: row.channelId,
    threadId: rootId,
    change: "title",
    state: "open",
  });
  await announceCodeSession(deps, row);
}

/**
 * Closes one of the session's added conversations, or opens it again (ADR 0215 §16): its thread closed, off the tab
 * row for everyone, its messages kept; the main one never closes (closing the session does). Its agent at work there
 * is stopped only when the person said so (`stop`), else 409 `code_session.conversation_working`. A person's reply in
 * it opens it again, as any closed thread. Whoever may post in the session.
 */
export async function setCodeConversationClosed(
  deps: Pick<CodeSessionDeps, "db" | "pubsub">,
  userId: string,
  orgId: string,
  sessionId: string,
  rootId: string,
  closed: boolean,
  options: { stop?: boolean } = {},
): Promise<void> {
  const { row, n } = await requireCodeConversation(deps.db, userId, orgId, sessionId, rootId);
  if (closed && n === 1)
    throw new ConflictError("The main conversation closes with the session", "code_session.main_conversation");
  if (closed) {
    const live = await deps.db
      .select()
      .from(agentRuns)
      .where(
        and(
          eq(agentRuns.orgId, orgId),
          eq(agentRuns.channelId, row.channelId),
          eq(agentRuns.threadRootId, rootId),
          inArray(agentRuns.status, [...ACTIVE_RUN_STATUSES]),
        ),
      );
    if (live.length > 0 && !options.stop)
      throw new ConflictError("Its agent is working there", "code_session.conversation_working");
    for (const run of live) await stopRun(deps, orgId, run, "code", { type: "person", id: userId }).catch(() => null);
  }
  const now = new Date();
  await writeConversationThread(
    deps.db,
    row,
    rootId,
    closed
      ? { state: "closed", closedBy: userId, closedAt: now, resolvedSuggestedAt: null }
      : { state: "open", closedBy: null, closedAt: null },
  );
  await publishChannelEvent(deps.pubsub, {
    type: "thread.updated",
    channelId: row.channelId,
    threadId: rootId,
    change: closed ? "closed" : "reopened",
    state: closed ? "closed" : "open",
  });
  await announceCodeSession(deps, row);
}

/**
 * A session's conversations, the main one first: the roots of its channel since it was opened, each with what it does
 * now, read per thread like the session's own work: a live run in it, or something there waiting on `userId` (what
 * names no thread is the main one's).
 */
export async function codeSessionConversations(
  db: Executor,
  row: CodeSessionRow,
  userId?: string,
): Promise<CodeSessionConversation[]> {
  const roots = await db
    .select({ id: messages.id, meta: messages.meta, createdBy: messages.authorUserId, createdAt: messages.createdAt })
    .from(messages)
    .where(
      and(
        eq(messages.orgId, row.orgId),
        eq(messages.channelId, row.channelId),
        isNull(messages.threadId),
        isNull(messages.deletedAt),
        gte(messages.createdAt, row.createdAt),
        sql`${messages.meta} ? 'codeSession'`,
      ),
    )
    .orderBy(asc(messages.createdAt))
    .limit(CODE_SESSION_CONVERSATIONS_MAX);
  if (roots.length === 0) return [];
  const ids = roots.map((r) => r.id);
  const [live, waiting, named, firsts] = await Promise.all([
    db
      .selectDistinct({ rootId: agentRuns.threadRootId })
      .from(agentRuns)
      .where(
        and(
          eq(agentRuns.orgId, row.orgId),
          eq(agentRuns.channelId, row.channelId),
          inArray(agentRuns.threadRootId, ids),
          inArray(agentRuns.status, ["queued", "running", "waiting_approval"]),
        ),
      ),
    userId
      ? db
          .select({ threadId: sql<string | null>`${notifications.source}->>'threadId'` })
          .from(notifications)
          .where(
            and(
              eq(notifications.orgId, row.orgId),
              eq(notifications.userId, userId),
              eq(notifications.waiting, true),
              isNull(notifications.doneAt),
              sql`${notifications.source}->>'channelId' = ${row.channelId}`,
            ),
          )
      : Promise.resolve<{ threadId: string | null }[]>([]),
    db
      .select({ rootId: threads.rootMessageId, title: threads.title, state: threads.state })
      .from(threads)
      .where(and(eq(threads.orgId, row.orgId), inArray(threads.rootMessageId, ids))),
    // Each one's first message from a person (its name until the thread has a title), one row per thread.
    db
      .selectDistinctOn([messages.threadId], { threadId: messages.threadId, body: messages.body, meta: messages.meta })
      .from(messages)
      .where(
        and(
          eq(messages.orgId, row.orgId),
          eq(messages.channelId, row.channelId),
          inArray(messages.threadId, ids),
          eq(messages.authorType, "person"),
          isNull(messages.deletedAt),
        ),
      )
      .orderBy(messages.threadId, asc(messages.createdAt)),
  ]);
  const working = new Set(live.map((r) => r.rootId));
  const waits = new Set(waiting.map((w) => w.threadId ?? row.rootMessageId));
  const threadOf = new Map(named.map((x) => [x.rootId, x]));
  const firstOf = new Map(
    firsts.map((m) => [m.threadId, replyExcerpt(readableBody(m.body, m.meta), CONVERSATION_LINE_MAX)]),
  );
  const list: CodeSessionConversation[] = [];
  for (const root of roots) {
    const n = root.id === row.rootMessageId ? 1 : codeSessionOf(root.meta)?.conversation;
    if (!n) continue;
    const thread = threadOf.get(root.id);
    list.push({
      rootId: root.id,
      n,
      createdBy: root.createdBy,
      createdAt: root.createdAt.toISOString(),
      work: waits.has(root.id) ? "waiting" : working.has(root.id) ? "working" : "idle",
      title: thread?.title ?? null,
      firstLine: firstOf.get(root.id) || null,
      closed: thread !== undefined && thread.state !== "open",
    });
  }
  return list.sort((a, b) => a.n - b.n);
}

/* ───────── the agent's commands, for the panel ───────── */

/** The commands a session's panel reads back, at most: the newest. */
export const CODE_SESSION_COMMANDS_MAX = 60;

/**
 * One command the session's agent ran (ADR 0215 §4, the overview's Commands): its CLI's own call as the run keeps it
 * (`cliTool`, verb `run`), with the start of what it printed (masked, `CLI_OUTPUT_MAX`), how it went and in which
 * conversation (its thread's root).
 */
export interface CodeSessionCommand {
  id: string;
  runId: string;
  threadId: string | null;
  command: string;
  ok: boolean;
  meta?: CliToolMeta;
  output?: string;
  ms?: number;
  /** When it ended. */
  at: string;
}

/**
 * The session's latest commands, oldest first (ADR 0215 §4): every conversation's, from its runs' steps, for whoever
 * reads the session. Its live ones come from the chat's own events (`agent.step`, `agent.tool.output`).
 */
export async function codeSessionCommands(
  db: Database,
  userId: string,
  orgId: string,
  sessionId: string,
): Promise<{ commands: CodeSessionCommand[] }> {
  const row = await requireCodeSession(db, userId, orgId, sessionId);
  const rows = await db
    .select({
      runId: agentRunSteps.runId,
      data: agentRunSteps.data,
      at: agentRunSteps.createdAt,
      threadId: agentRuns.threadRootId,
    })
    .from(agentRunSteps)
    .innerJoin(agentRuns, eq(agentRuns.id, agentRunSteps.runId))
    .where(
      and(
        eq(agentRuns.orgId, orgId),
        eq(agentRuns.channelId, row.channelId),
        eq(agentRunSteps.orgId, orgId),
        eq(agentRunSteps.kind, "context"),
        sql`${agentRunSteps.data}->'cliTool'->>'verb' = 'run'`,
      ),
    )
    .orderBy(desc(agentRunSteps.createdAt))
    .limit(CODE_SESSION_COMMANDS_MAX);
  const commands: CodeSessionCommand[] = [];
  for (const r of rows.reverse()) {
    const step = cliStepOf(r.data);
    if (!step?.id || !step.target) continue;
    commands.push({
      id: step.id,
      runId: r.runId,
      threadId: r.threadId,
      command: step.target,
      ok: step.ok,
      ...(step.meta ? { meta: step.meta } : {}),
      ...(step.output ? { output: step.output } : {}),
      ...(step.ms !== undefined ? { ms: step.ms } : {}),
      at: r.at.toISOString(),
    });
  }
  return { commands };
}

/* ───────── git in the worktree, for the panel ───────── */

/** What the diff covers: everything since the base (committed or not), only what isn't committed, or one commit. */
export type CodeDiffScope = "base" | "uncommitted" | "commit";

export interface CodeDiffFile {
  path: string;
  /** The file's unified patch (`diff --git …`); empty when the diff was too large to send. */
  patch: string;
  added: number;
  removed: number;
  /** Not tracked by git yet (a new file). */
  untracked?: boolean;
}

export interface CodeDiff {
  scope: CodeDiffScope;
  base: { branch: string | null; sha: string | null };
  files: CodeDiffFile[];
  added: number;
  removed: number;
  /** The patches were left out: too large to send. */
  truncated: boolean;
}

/** What reading git in a session's worktree needs: the database, and the hub that reaches its computer. */
type GitReadDeps = { db: Database; hub?: Pick<MachineCaller, "call"> | null };

/**
 * A read-only git command in the session's worktree, as its agent (the runner's command policy reads it as a read).
 * `answerMs`: how long its computer has to answer, for a reader that can't wait the panel's time (the command is cut a
 * second before).
 */
async function gitRead(
  deps: GitReadDeps,
  row: CodeSessionRow,
  args: string,
  options: { answerMs?: number } = {},
): Promise<string> {
  if (!deps.hub || !row.machineId)
    throw new ConflictError("This session's computer isn't reachable", "code_session.offline");
  if (row.worktreeState !== "ready" || !row.worktreePath)
    throw new ConflictError("The worktree isn't ready yet", "code_session.not_ready");
  const agent = await getAgentCached(deps.db, row.orgId, row.agentId);
  if (!agent) throw new NotFoundError("Agent not found");
  const seconds = options.answerMs ? Math.max(1, Math.floor(options.answerMs / 1000) - 1) : GIT_READ_SECONDS;
  let out: { exitCode: number; stdout: string; stderr: string; timedOut?: boolean };
  try {
    out = await deps.hub.call<"exec">(
      row.machineId,
      {
        op: "exec",
        command: `git --no-pager ${args}`,
        cwd: row.worktreePath,
        timeoutSeconds: seconds,
        stream: false,
        agent: { id: agent.id, handle: agent.handle },
      },
      { timeoutMs: options.answerMs ?? GIT_READ_ANSWER_MS },
    );
  } catch (error) {
    if (error instanceof MachineOfflineError || error instanceof MachinePausedError)
      throw new ConflictError("This session's computer isn't reachable", "code_session.offline");
    throw error;
  }
  if (out.timedOut) throw slowRead(seconds);
  if (out.exitCode !== 0) throw new ConflictError(out.stderr.trim() || "git failed", "code_session.git_failed");
  return out.stdout;
}

const LINE_ENDS = new Set(["\n", "\r", "\u2028", "\u2029"]);

/**
 * The file a patch is about, from its first line, `diff --git a/<old> b/<new>`: the new path, "?" when the line is
 * another. Read by index, as `/^diff --git a\/(.+?) b\/(.+)$/` would (the old path at least one character, the first
 * " b/" after it with at least one character after that, on the first line), without its quadratic reading of a line
 * with many " b/" in it.
 */
function patchPath(chunk: string): string {
  const start = "diff --git a/".length;
  if (!chunk.startsWith("diff --git a/")) return "?";
  let end = start;
  while (end < chunk.length && !LINE_ENDS.has(chunk.charAt(end))) end++;
  const line = chunk.slice(start, end);
  const at = line.indexOf(" b/", 1);
  return at >= 1 && at + 3 < line.length ? line.slice(at + 3) : "?";
}

/** Splits `git diff` output into one patch per file, with its line counts. */
export function splitPatch(text: string): CodeDiffFile[] {
  const files: CodeDiffFile[] = [];
  const chunks = text.split(/^(?=diff --git )/m).filter((c) => c.startsWith("diff --git "));
  for (const chunk of chunks) {
    const path = patchPath(chunk);
    let added = 0;
    let removed = 0;
    for (const line of chunk.split("\n")) {
      if (line.startsWith("+") && !line.startsWith("+++")) added += 1;
      else if (line.startsWith("-") && !line.startsWith("---")) removed += 1;
    }
    files.push({ path, patch: chunk.replace(/\n$/, ""), added, removed });
  }
  return files;
}

/**
 * The session's change for the panel: against the base commit (everything since it started, committed or not) or
 * against HEAD (only what isn't committed), new untracked files included as whole-file additions. Also keeps the
 * list's counts up to date.
 */
export async function codeSessionDiff(
  deps: CodeSessionDeps,
  userId: string,
  orgId: string,
  sessionId: string,
  scope: CodeDiffScope,
): Promise<CodeDiff> {
  const row = await requireCodeSession(deps.db, userId, orgId, sessionId);
  const against = scope === "base" ? row.baseSha || row.baseBranch || "HEAD" : "HEAD";
  const [tracked, untrackedList] = await Promise.all([
    gitRead(deps, row, `diff --no-color --no-ext-diff -M ${shellQuote(against)}`),
    gitRead(deps, row, "ls-files --others --exclude-standard -z"),
  ]);
  const files = splitPatch(tracked);
  const untracked = untrackedList.split("\0").filter(Boolean).slice(0, 200);
  for (const path of untracked) {
    // `git diff --no-index` exits 1 when files differ: read through `|| true` so the patch comes back.
    const patch = await gitRead(deps, row, `diff --no-color --no-index -- /dev/null ${shellQuote(path)} || true`).catch(
      () => "",
    );
    const [file] = splitPatch(patch);
    files.push({ path, patch: file?.patch ?? "", added: file?.added ?? 0, removed: 0, untracked: true });
  }
  const size = files.reduce((n, f) => n + f.patch.length, 0);
  const truncated = size > DIFF_MAX_CHARS;
  const added = files.reduce((n, f) => n + f.added, 0);
  const removed = files.reduce((n, f) => n + f.removed, 0);
  if (scope === "base")
    await deps.db
      .update(codeSessions)
      .set({ files: files.length, added, removed, statAt: new Date() })
      .where(eq(codeSessions.id, row.id));
  return {
    scope,
    base: { branch: row.baseBranch, sha: row.baseSha },
    files: truncated ? files.map((f) => ({ ...f, patch: "" })) : files,
    added,
    removed,
    truncated,
  };
}

/** Single-quoted for the shell (git paths may have spaces). */
export const shellQuote = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;

/**
 * Where the session's git stands, for the header's button: changes not committed, commits not pushed (or not on any
 * remote branch yet), and the pull request when there is one. `next` is the step the button offers.
 */
export interface CodeGitState {
  uncommitted: number;
  ahead: number;
  upstream: boolean;
  /** A local project: Commit, then Merge into its base branch on the computer; never Push or a pull request. */
  local: boolean;
  pr: { number: number; url: string | null } | null;
  next: "commit" | "push" | "pr" | "merge" | null;
}

/** Where the session's git stands, for the header's button, for whoever reads the session (`codeSessionGitState`). */
export async function codeSessionGit(
  deps: CodeSessionDeps,
  userId: string,
  orgId: string,
  sessionId: string,
): Promise<CodeGitState> {
  const row = await requireCodeSession(deps.db, userId, orgId, sessionId);
  return codeSessionGitState(deps, row);
}

/**
 * Where the session's git stands, read now in its worktree as its agent: for the header's button (`codeSessionGit`),
 * and where a fresh session of its agent's CLI picks the work up (`codeSessionResume`). `answerMs`: how long each read
 * may take on its computer, for a reader that can't wait the panel's time.
 */
export async function codeSessionGitState(
  deps: GitReadDeps,
  row: CodeSessionRow,
  options: { answerMs?: number } = {},
): Promise<CodeGitState> {
  const read = (args: string) => gitRead(deps, row, args, options);
  const status = await read("status --porcelain=v1 --branch");
  const lines = status.split("\n").filter(Boolean);
  const head = lines[0]?.startsWith("## ") ? (lines.shift() ?? "") : "";
  const uncommitted = lines.length;
  let upstream = /\.\.\.\S+/.test(head);
  const aheadMatch = /\[(?:[^\]]*?)ahead (\d+)/.exec(head);
  let ahead = aheadMatch ? Number(aheadMatch[1]) : 0;
  if (!upstream && row.branch) {
    // Pushed without tracking (`git push origin <branch>`): the remote branch's local copy says what is still ahead.
    const remote = `refs/remotes/origin/${row.branch}`;
    const known = await read(`rev-parse --verify --quiet ${shellQuote(remote)}`).catch(() => "");
    if (known.trim()) {
      upstream = true;
      const count = await read(`rev-list --count ${shellQuote(remote)}..HEAD`).catch(() => "0");
      ahead = Number(count.trim()) || 0;
    }
  }
  if (!upstream && row.baseSha) {
    const count = await read(`rev-list --count ${shellQuote(row.baseSha)}..HEAD`).catch(() => "0");
    ahead = Number(count.trim()) || 0;
  }
  const pr = row.prNumber ? { number: row.prNumber, url: row.prUrl } : null;
  if (isLocalSession(row)) {
    // What the base branch doesn't have yet (merging it there clears it).
    const base = row.baseBranch ?? "main";
    const count = await read(`rev-list --count ${shellQuote(base)}..HEAD`).catch(() => "0");
    const unmerged = Number(count.trim()) || 0;
    const next = uncommitted > 0 ? "commit" : unmerged > 0 ? "merge" : null;
    return { uncommitted, ahead: unmerged, upstream: false, local: true, pr: null, next };
  }
  // A GitHub repository (`owner/name`): a pushed branch can always become a pull request.
  const next = uncommitted > 0 ? "commit" : ahead > 0 ? "push" : pr ? "merge" : upstream ? "pr" : null;
  return { uncommitted, ahead, upstream, local: false, pr, next };
}

/* ───────── where its agent left off (ADR 0215 §3) ───────── */

/** How long "Where you left off" waits for the session's git at most: past it, the size last counted stands in. */
export const RESUME_GIT_MS = 5_000;
/** How long each git read there may take on the computer, under `RESUME_GIT_MS`. */
const RESUME_ANSWER_MS = 4_000;
/** The agent's own last lines of work it reads there, at most. */
const RESUME_STEPS = 6;

/** The session's git read now for "Where you left off": null when it failed or took past `RESUME_GIT_MS`. */
function resumeGit(db: Database, hub: Pick<MachineCaller, "call">, row: CodeSessionRow): Promise<CodeGitState | null> {
  const reading = codeSessionGitState({ db, hub }, row, { answerMs: RESUME_ANSWER_MS }).catch(() => null);
  return within(reading, RESUME_GIT_MS);
}

/**
 * "# Where you left off in this session" (ADR 0215 §3): what the session's own agent reads when its CLI starts a fresh
 * session of its own in a session it already worked in (a run's first turn that resumes nothing: after an hour away,
 * a session cut for its size, a changed prompt), so it goes on instead of asking or redoing work. The pinned plan, its
 * git read now (cut at `RESUME_GIT_MS`, the size last counted otherwise), the pull request, and its own last lines of
 * work in the session (`lastCliWork`), oldest first. Null for a session that is closed or isn't this agent's, on its
 * first run there, and when there is nothing to say. Read as a turn block, never in the session's prompt key.
 */
export async function codeSessionResume(
  deps: { db: Database; hub?: Pick<MachineCaller, "call"> | null },
  at: { orgId: string; channelId: string; agentId: string; runId: string },
): Promise<string | null> {
  const { db } = deps;
  const row = await codeSessionOfChannel(db, at.orgId, at.channelId);
  if (!row || row.archivedAt || row.agentId !== at.agentId) return null;
  const [earlier] = await db
    .select({ id: agentRuns.id })
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.orgId, at.orgId),
        eq(agentRuns.channelId, at.channelId),
        eq(agentRuns.agentId, at.agentId),
        ne(agentRuns.id, at.runId),
        lte(
          agentRuns.createdAt,
          sql`coalesce((select b.created_at from ${agentRuns} b
            where b.org_id = ${at.orgId}::uuid and b.id = ${at.runId}::uuid), now())`,
        ),
      ),
    )
    .limit(1);
  if (!earlier) return null;
  // Read only where there is a worktree to read: else the size last counted stands in, as is.
  const hub = deps.hub && row.machineId && row.worktreeState === "ready" ? deps.hub : null;
  const [steps, git, told] = await Promise.all([
    lastCliWork(db, at.orgId, at.channelId, at.agentId, at.runId, RESUME_STEPS),
    hub ? resumeGit(db, hub, row) : null,
    row.prNumber ? getMessage(db, at.orgId, row.rootMessageId).then((root) => toldOf(root?.meta)) : null,
  ]);
  const lines = [
    resumePlanLine(row.plan),
    resumeGitLine(row, git, hub !== null),
    resumePrLine(row, told?.pr_merged === row.prNumber),
    steps.length > 0
      ? `- Your last steps in this session, oldest first: ${steps.map((s) => cliWorkLine(s)).join("; ")}.`
      : null,
  ].filter((line): line is string => line !== null);
  if (lines.length === 0) return null;
  return [
    "# Where you left off in this session",
    "You start a new session of your own here: your earlier turns in this conversation aren't in it. Where the work stands:",
    ...lines,
    "Go on from there; look at the worktree yourself before you change anything.",
  ].join("\n");
}

/** The plan's line: how much of it is done, what is being done, what comes next (people's words: quoted). */
function resumePlanLine(plan: schema.CodeSessionPlan | null): string | null {
  const items = plan && Array.isArray(plan.items) ? plan.items : [];
  if (items.length === 0) return null;
  const done = items.filter((i) => i.status === "done").length;
  const doing = items.find((i) => i.status === "doing");
  const next = items.find((i) => i.status === "todo");
  const now = doing ? `; doing ${quotedUntrusted(doing.title, 120)}` : "";
  const then = next ? `; next ${quotedUntrusted(next.title, 120)}` : "";
  return `- Plan: ${done} of ${items.length} done${now}${then}.`;
}

/**
 * The git line: what a read just now found and the step it leaves (pushing and pull requests only when the person
 * asks), or the size last counted when the computer didn't answer in time (`asked`) or wasn't asked. Null when there
 * is nothing to say: no change since the worktree started, or nothing read nor counted.
 */
function resumeGitLine(row: CodeSessionRow, state: CodeGitState | null, asked: boolean): string | null {
  const many = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
  const counted = row.statAt ? `+${row.added} −${row.removed} in ${many(row.files, "file")}` : null;
  if (!state) {
    if (!counted) return null;
    return asked
      ? `- Git: your computer didn't answer in time. Last counted: ${counted}.`
      : `- Git, last counted: ${counted}.`;
  }
  const base = row.baseBranch ?? "main";
  const notOut = state.local ? `not merged into \`${base}\`` : "not pushed";
  const parts: string[] = [];
  if (state.uncommitted > 0) parts.push(`${many(state.uncommitted, "file")} changed and not committed`);
  if (state.ahead > 0) parts.push(`${many(state.ahead, "commit")} ${notOut}`);
  if (parts.length === 0) {
    if (!state.upstream) return null;
    parts.push("everything is committed and pushed");
  }
  const next = nextGitStep(state, base);
  const then = next ? ` Next: ${next}.` : "";
  return `- Git, read just now on branch \`${row.branch ?? "?"}\`: ${parts.join("; ")}.${then}`;
}

/** The step a git state leaves, as its agent reads it: pushing and pull requests only when the person asks. */
function nextGitStep(state: CodeGitState, base: string): string | null {
  switch (state.next) {
    case "commit":
      return state.local ? "commit" : "commit (push and open a pull request only when the person asks)";
    case "push":
      return "push, when the person asks";
    case "pr":
      return "open a pull request, when the person asks";
    case "merge":
      // A hosted session's pull request is the person's to merge: its own line says it is open.
      return state.local ? `merge into \`${base}\` on the computer when the person asks` : null;
    default:
      return null;
  }
}

/** The pull request's line (a hosted session's): open, or merged as told where the session came from. */
function resumePrLine(row: CodeSessionRow, merged: boolean): string | null {
  if (isLocalSession(row) || !row.prNumber) return null;
  return `- Pull request #${row.prNumber} ${merged ? "was merged" : "is open"}${row.prUrl ? `: ${row.prUrl}` : "."}`;
}

/**
 * The open session working on `branch` of `repo` (`owner/name`, in any case: GitHub's events spell it their way), if
 * any: what GitHub's events on that branch reach (a check that failed there, a pull request opened from it).
 * `archived`: a closed one too (a merge is told where it came from, ADR 0215 §8), the open one first, else the newest.
 */
export async function codeSessionOnBranch(
  db: Executor,
  orgId: string,
  repo: string,
  branch: string,
  options: { archived?: boolean } = {},
): Promise<CodeSessionRow | null> {
  const [row] = await db
    .select()
    .from(codeSessions)
    .where(
      and(
        eq(codeSessions.orgId, orgId),
        sql`lower(${codeSessions.repo}) = lower(${repo})`,
        eq(codeSessions.branch, branch),
        options.archived ? undefined : isNull(codeSessions.archivedAt),
      ),
    )
    .orderBy(sql`${codeSessions.archivedAt} is not null`, desc(codeSessions.createdAt))
    .limit(1);
  return row ?? null;
}

/**
 * Keeps the plan its CLI wrote in the session whose conversation is `channelId` (§14): the whole list each time, as
 * the CLI sends it. Only from the run that changes the worktree's files (`runId`, ADR 0215 §15): a conversation that
 * only reads plans for itself, and its plan is never pinned over the work. The same list again changes nothing.
 */
export async function recordCodeSessionPlan(
  deps: Pick<CodeSessionDeps, "db" | "pubsub">,
  orgId: string,
  channelId: string,
  items: schema.CodeSessionPlanItem[],
  runId: string,
) {
  const row = await codeSessionOfChannel(deps.db, orgId, channelId);
  if (
    !row ||
    row.archivedAt ||
    row.writerRunId !== runId ||
    JSON.stringify(row.plan?.items ?? null) === JSON.stringify(items)
  )
    return row;
  const [fresh] = await deps.db
    .update(codeSessions)
    .set({ plan: { items, at: new Date().toISOString() }, updatedAt: new Date() })
    .where(and(eq(codeSessions.id, row.id), eq(codeSessions.writerRunId, runId)))
    .returning();
  if (!fresh) return row;
  await announceCodeSession(deps, fresh);
  return fresh;
}

/**
 * A push of a session's branch went through the git proxy (ADR 0215 §16): a failing check on that branch is told in
 * the conversation it came from (`push_thread_id`). The push names no run, so it is the conversation of whoever has
 * the session's worktree for changes (`codeSessionWriter`): the run holding the write, else its live write task (one
 * taken from the line first, then the oldest), else the main one. Only a push of exactly one branch.
 */
export async function recordCodeSessionPush(
  db: Executor,
  push: { orgId: string; agentId: string; repo: string; refs: readonly string[] },
): Promise<void> {
  const branches = new Set(push.refs.map((r) => (r.startsWith("refs/heads/") ? r.slice("refs/heads/".length) : "")));
  const [branch] = branches;
  if (branches.size !== 1 || !branch) return;
  const rows = await db
    .select()
    .from(codeSessions)
    .where(
      and(
        eq(codeSessions.orgId, push.orgId),
        eq(codeSessions.agentId, push.agentId),
        eq(codeSessions.branch, branch),
        sql`lower(${codeSessions.repo}) = ${push.repo.toLowerCase()}`,
        isNull(codeSessions.archivedAt),
      ),
    );
  for (const row of rows) {
    const thread = (await codeSessionWriter(db, row))?.threadId ?? row.rootMessageId;
    if (thread !== row.pushThreadId)
      await db.update(codeSessions).set({ pushThreadId: thread }).where(eq(codeSessions.id, row.id));
  }
}

/**
 * Records the pull request opened from the session's branch (the agent's `open_pull_request`, or GitHub's event), and
 * tells the conversation the session was opened from, once (ADR 0215 §8). `tell: false`: recorded only (a merge heard
 * before its opening is told as the merge, `codeSessionPrMerged`).
 */
export async function recordCodeSessionPr(
  deps: Pick<CodeSessionDeps, "db" | "pubsub">,
  orgId: string,
  repo: string,
  branch: string,
  pr: { number: number; url: string | null },
  options: { tell?: boolean } = {},
) {
  const row = await codeSessionOnBranch(deps.db, orgId, repo, branch);
  if (!row || (row.prNumber === pr.number && (row.prUrl === pr.url || !pr.url))) return row;
  const fresh = await setSession(deps, row, { prNumber: pr.number, prUrl: pr.url });
  // A milestone said or not, the pull request is kept: telling never fails recording it.
  if (options.tell !== false && row.prNumber !== pr.number)
    await tellCodeSessionOrigin(deps, fresh, "pr_opened", pr).catch(() => false);
  return fresh;
}

/**
 * A pull request merged from a session's branch (GitHub's event), told once in the conversation the session was opened
 * from (ADR 0215 §8), an opening that went unheard told as the merge. A closed session's too: its branch stays, and
 * people merge after closing; its pull request is kept on it when it had another one or none. False when nothing was
 * told.
 */
export async function codeSessionPrMerged(
  deps: Pick<CodeSessionDeps, "db" | "pubsub">,
  orgId: string,
  repo: string,
  branch: string,
  pr: { number: number; url: string | null },
): Promise<boolean> {
  const row = await codeSessionOnBranch(deps.db, orgId, repo, branch, { archived: true });
  if (!row) return false;
  let fresh = row;
  if (row.prNumber !== pr.number) fresh = await setSession(deps, row, { prNumber: pr.number, prUrl: pr.url });
  return tellCodeSessionOrigin(deps, fresh, "pr_merged", pr);
}

/* ───────── milestones in the conversation it was opened from (ADR 0215 §8, §11) ───────── */

/** What a session's origin is told: its pull request opened, then merged, and the session closed. */
export type CodeSessionMilestone = "pr_opened" | "pr_merged" | "closed";

/** The milestones already told, read raw from a session's main root (`codeSessionOf` leaves them out). */
function toldOf(meta: Record<string, unknown> | null | undefined): CodeSessionTold {
  const told = (meta?.codeSession as { told?: unknown } | null | undefined)?.told;
  if (!told || typeof told !== "object") return {};
  const { pr_opened, pr_merged, closed } = told as Record<string, unknown>;
  return {
    ...(typeof pr_opened === "number" ? { pr_opened } : {}),
    ...(typeof pr_merged === "number" ? { pr_merged } : {}),
    ...(typeof closed === "string" ? { closed } : {}),
  };
}

/**
 * Tells the conversation a session was opened from one of its milestones, once (ADR 0215 §8): a quiet notice from the
 * session's agent there (`code_session`), drawn by the apps as the session's live card and waking nobody. Only while
 * that conversation is live and the agent still answers there (`eligibleChannelAgents`). Each milestone is claimed on
 * the session's main root (`meta.codeSession.told`) in the notice's own transaction, so two events never tell it
 * twice; a merge claims its opening too. False when nothing was told.
 */
export async function tellCodeSessionOrigin(
  deps: Pick<CodeSessionDeps, "db" | "pubsub">,
  row: CodeSessionRow,
  milestone: CodeSessionMilestone,
  input: { number?: number; url?: string | null; by?: string | null } = {},
): Promise<boolean> {
  const { db } = deps;
  const from = codeSessionOf((await getMessage(db, row.orgId, row.rootMessageId))?.meta)?.from;
  if (!from) return false;
  const [origin] = await db
    .select({ id: channels.id })
    .from(channels)
    .where(
      and(
        eq(channels.orgId, row.orgId),
        eq(channels.id, from.channelId),
        isNull(channels.archivedAt),
        isNull(channels.deletedAt),
      ),
    );
  if (!origin) return false;
  const answers = await eligibleChannelAgents(db, row.orgId, from.channelId, [row.agentId]);
  if (answers.length === 0) return false;
  const number = input.number ?? row.prNumber;
  if (milestone !== "closed" && !number) return false;
  const url = input.url ?? row.prUrl;
  const by = input.by ?? null;
  const n = String(number ?? "");
  // The claim: the milestone written on the root only when it wasn't told yet (for this pull request).
  const unclaimed =
    milestone === "pr_opened"
      ? sql`coalesce(${messages.meta} #>> '{codeSession,told,pr_opened}', '') <> ${n}`
      : milestone === "pr_merged"
        ? sql`coalesce(${messages.meta} #>> '{codeSession,told,pr_merged}', '') <> ${n}`
        : sql`${messages.meta} #> '{codeSession,told,closed}' is null`;
  const patch: CodeSessionTold =
    milestone === "pr_opened"
      ? { pr_opened: Number(n) }
      : milestone === "pr_merged"
        ? { pr_opened: Number(n), pr_merged: Number(n) }
        : { closed: new Date().toISOString() };
  const told = sql`coalesce(${messages.meta} #> '{codeSession,told}', '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb`;
  const notice: Notice = {
    kind: "code_session",
    from: `Code session ${quotedUntrusted(row.title, 80)}`,
    text: milestoneText(row, milestone, { number: n, url, by }),
    refs: {
      sessionId: row.id,
      milestone,
      title: row.title,
      repo: row.repo,
      ...(milestone !== "closed" ? { number: n } : {}),
      ...(milestone !== "closed" && url ? { url } : {}),
      ...(milestone === "closed" && by ? { by } : {}),
    },
  };
  const delivered = await db.transaction(async (tx) => {
    const [claimed] = await tx
      .update(messages)
      .set({ meta: sql`jsonb_set(${messages.meta}, '{codeSession,told}', ${told})` })
      .where(and(eq(messages.orgId, row.orgId), eq(messages.id, row.rootMessageId), unclaimed))
      .returning({ id: messages.id });
    if (!claimed) return null;
    return deliverNotice(tx, {
      orgId: row.orgId,
      agentId: row.agentId,
      channelId: from.channelId,
      threadId: from.threadId,
      hop: 0,
      stretchId: null,
      notice,
      wake: false,
    });
  });
  if (!delivered) return false;
  await publishDelivery(deps.pubsub, delivered);
  return true;
}

/** A milestone as the session's agent reads it where the session was opened from. */
function milestoneText(
  row: CodeSessionRow,
  milestone: CodeSessionMilestone,
  at: { number: string; url: string | null; by: string | null },
): string {
  const what =
    milestone === "pr_opened"
      ? `Its pull request #${at.number} is open (${row.repo})${at.url ? `: ${at.url}` : ""}.`
      : milestone === "pr_merged"
        ? `Its pull request #${at.number} was merged (${row.repo}).`
        : `${at.by || "A person"} closed it; its branch stays.`;
  return [
    what,
    "You are told here because the session was opened from this conversation; nothing to do unless someone asks.",
  ].join(" ");
}

/** A session as its card in the conversation it was opened from shows it (`codeSessionLink`). */
export interface CodeSessionLinkView {
  sessionId: string;
  title: string;
  /** `owner/name`, or the local project's name. */
  repo: string;
  /** A project only on the agent's computer (no pull requests). */
  local: boolean;
  /** The session's agent: the card is its. */
  agentId: string;
  /** Where it stands now: open, with a pull request open, merged (as told there), or closed. */
  state: "open" | "pr" | "merged" | "closed";
  pr: { number: number; url: string | null } | null;
  /** The last known size of its change; `at` null while never counted. */
  stat: { files: number; added: number; removed: number; at: string | null };
  /** Whether this person is in the session, so the card opens it (else it offers nothing to open). */
  member: boolean;
}

/**
 * The session a `code_session` notice is about, as its card shows it now (ADR 0215 §8): only for a person who reads
 * that notice's conversation, and only when the session was opened from that conversation. Not found otherwise, as any
 * message they can't read.
 */
export async function codeSessionLink(
  db: Database,
  userId: string,
  orgId: string,
  messageId: string,
): Promise<CodeSessionLinkView> {
  const notFound = () => new NotFoundError("Code session not found");
  const message = await getMessage(db, orgId, messageId);
  const notice = message?.meta.notice as { kind?: unknown; refs?: { sessionId?: unknown } } | undefined;
  const sessionId = notice?.refs?.sessionId;
  if (!message || message.deletedAt || notice?.kind !== "code_session" || !isUuid(sessionId)) throw notFound();
  await requireChannelAccess(db, userId, orgId, message.channelId).catch((error) => {
    throw error instanceof ForbiddenError || error instanceof NotFoundError ? notFound() : error;
  });
  const [row] = await db
    .select()
    .from(codeSessions)
    .where(and(eq(codeSessions.orgId, orgId), eq(codeSessions.id, sessionId)));
  if (!row) throw notFound();
  const root = await getMessage(db, orgId, row.rootMessageId);
  if (codeSessionOf(root?.meta)?.from?.channelId !== message.channelId) throw notFound();
  const told = toldOf(root?.meta);
  const [membership] = await db
    .select({ id: channelMembers.id })
    .from(channelMembers)
    .where(
      and(
        eq(channelMembers.orgId, orgId),
        eq(channelMembers.channelId, row.channelId),
        eq(channelMembers.userId, userId),
      ),
    )
    .limit(1);
  const state =
    row.prNumber !== null && told.pr_merged === row.prNumber
      ? "merged"
      : row.archivedAt
        ? "closed"
        : row.prNumber !== null
          ? "pr"
          : "open";
  return {
    sessionId: row.id,
    title: row.title,
    repo: row.repo,
    local: isLocalSession(row),
    agentId: row.agentId,
    state,
    pr: row.prNumber !== null ? { number: row.prNumber, url: row.prUrl } : null,
    stat: { files: row.files, added: row.added, removed: row.removed, at: row.statAt?.toISOString() ?? null },
    // A closed session opens for nobody.
    member: !row.archivedAt && membership !== undefined,
  };
}

/* ───────── the panel's Git and Files tabs (ADR 0215) ───────── */

/** Most commits the Git tab lists, the newest first. */
const LOG_MAX = 100;
/** Most changes the Git tab lists (a folder of new files not ignored yet can hold thousands). */
const CHANGES_MAX = 1_000;
/** Most untracked files whose lines the Git tab counts. */
const UNTRACKED_COUNTED = 100;
/** Most paths the Files tab lists. */
const FILES_MAX = 20_000;
/** Most of a file the Files tab shows. */
export const CODE_FILE_MAX_BYTES = 512 * 1024;
/** A commit named by its hash, short or whole. */
const COMMIT_SHA = /^[0-9a-f]{7,40}$/;
/** Files that hold secrets by convention: never shown, even where a repository tracks one. */
const SECRET_FILE = /^\.env(\..*)?$/i;

/** A read-only command in the session's worktree, as its agent: its exit code and what it printed. */
async function worktreeShell(deps: CodeSessionDeps, row: CodeSessionRow, command: string) {
  if (!deps.hub || !row.machineId)
    throw new ConflictError("This session's computer isn't reachable", "code_session.offline");
  if (row.worktreeState !== "ready" || !row.worktreePath)
    throw new ConflictError("The worktree isn't ready yet", "code_session.not_ready");
  const agent = await getAgentCached(deps.db, row.orgId, row.agentId);
  if (!agent) throw new NotFoundError("Agent not found");
  try {
    const out = await deps.hub.call<"exec">(
      row.machineId,
      {
        op: "exec",
        command,
        cwd: row.worktreePath,
        timeoutSeconds: GIT_READ_SECONDS,
        stream: false,
        agent: { id: agent.id, handle: agent.handle },
      },
      { timeoutMs: GIT_READ_ANSWER_MS },
    );
    if (out.timedOut) throw slowRead();
    return out;
  } catch (error) {
    if (error instanceof MachineOfflineError || error instanceof MachinePausedError)
      throw new ConflictError("This session's computer isn't reachable", "code_session.offline");
    throw error;
  }
}

/** What `git status` says of a path not committed: changed, new (added, or not tracked yet), deleted or renamed. */
export type CodeChangeStatus = "modified" | "added" | "deleted" | "renamed" | "untracked";

export interface CodeChange {
  path: string;
  /** Where a renamed file was. */
  from?: string;
  status: CodeChangeStatus;
  /** Its lines against HEAD; null for a binary file, or a new one past those counted. */
  added: number | null;
  removed: number | null;
}

export interface CodeCommit {
  sha: string;
  short: string;
  subject: string;
  author: string;
  /** When it was authored (ISO). */
  at: string;
  files: number;
  added: number;
  removed: number;
}

/** The Git tab: what isn't committed, and the branch's commits since its base. */
export interface CodeGitLog {
  branch: string | null;
  base: { branch: string | null; sha: string | null };
  changes: CodeChange[];
  /** More changes than listed. */
  changesMore: boolean;
  commits: CodeCommit[];
  /** More commits than listed. */
  more: boolean;
}

/** `git status --porcelain=v1 -z` as entries; with `-z` a rename's path is followed by where it came from. */
export function parseStatus(text: string): { path: string; from?: string; status: CodeChangeStatus }[] {
  const parts = text.split("\0");
  const out: { path: string; from?: string; status: CodeChangeStatus }[] = [];
  for (let i = 0; i < parts.length; i += 1) {
    const entry = parts[i] ?? "";
    if (entry.length < 4) continue;
    const x = entry[0];
    const y = entry[1];
    const path = entry.slice(3);
    if (x === "?" && y === "?") out.push({ path, status: "untracked" });
    else if (x === "R" || x === "C") {
      const from = parts[i + 1] ?? "";
      i += 1;
      out.push(x === "R" ? { path, from, status: "renamed" } : { path, status: "added" });
    } else if (x === "!") continue;
    else out.push({ path, status: x === "D" || y === "D" ? "deleted" : x === "A" ? "added" : "modified" });
  }
  return out;
}

/** `git diff --numstat -z` by path (a rename's counts go to its new path); a binary file's are null. */
export function parseNumstatZ(text: string): Map<string, { added: number | null; removed: number | null }> {
  const counts = new Map<string, { added: number | null; removed: number | null }>();
  const parts = text.split("\0");
  for (let i = 0; i < parts.length; i += 1) {
    const m = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(parts[i] ?? "");
    if (!m) continue;
    let path = m[3] ?? "";
    if (!path) {
      // A rename: where it was, then where it is.
      path = parts[i + 2] ?? "";
      i += 2;
    }
    counts.set(path, {
      added: m[1] === "-" ? null : Number(m[1]),
      removed: m[2] === "-" ? null : Number(m[2]),
    });
  }
  return counts;
}

/** `git log` written as `%x1e%H%x1f%h%x1f%an%x1f%aI%x1f%s` with `--numstat`: one commit per record. */
export function parseLog(text: string): CodeCommit[] {
  const commits: CodeCommit[] = [];
  for (const record of text.split("\x1e")) {
    const [head = "", ...lines] = record.split("\n");
    const [sha = "", short = "", author = "", at = "", subject = ""] = head.split("\x1f");
    if (!/^[0-9a-f]{40}$/.test(sha)) continue;
    let files = 0;
    let added = 0;
    let removed = 0;
    for (const line of lines) {
      const m = /^(\d+|-)\t(\d+|-)\t/.exec(line);
      if (!m) continue;
      files += 1;
      if (m[1] !== "-") added += Number(m[1]);
      if (m[2] !== "-") removed += Number(m[2]);
    }
    commits.push({ sha, short, subject, author, at, files, added, removed });
  }
  return commits;
}

/**
 * The Git tab: what isn't committed (as `git status` lists it, with its lines against HEAD; new files counted whole)
 * and the branch's commits since the session's base, read in the worktree as its agent.
 */
export async function codeSessionGitLog(
  deps: CodeSessionDeps,
  userId: string,
  orgId: string,
  sessionId: string,
): Promise<CodeGitLog> {
  const row = await requireCodeSession(deps.db, userId, orgId, sessionId);
  const base = row.baseSha || row.baseBranch;
  const range = base ? `${shellQuote(base)}..HEAD` : "HEAD";
  const [status, numstat, log] = await Promise.all([
    worktreeShell(deps, row, "git --no-pager status --porcelain=v1 -z --untracked-files=all"),
    worktreeShell(deps, row, "git --no-pager diff --no-color --no-ext-diff --numstat -z HEAD"),
    worktreeShell(
      deps,
      row,
      `git --no-pager log --no-color --format=%x1e%H%x1f%h%x1f%an%x1f%aI%x1f%s --numstat -n ${LOG_MAX + 1} ${range}`,
    ),
  ]);
  if (status.exitCode !== 0) throw new ConflictError(status.stderr.trim() || "git failed", "code_session.git_failed");
  const listed = parseStatus(status.stdout);
  const entries = listed.slice(0, CHANGES_MAX);
  const counts = parseNumstatZ(numstat.exitCode === 0 ? numstat.stdout : "");
  // A new file's lines, as a diff against nothing would count them: one command for all of them, NUL between.
  const untracked = entries.filter((e) => e.status === "untracked").slice(0, UNTRACKED_COUNTED);
  const fresh = new Map<string, number | null>();
  if (untracked.length > 0) {
    const paths = untracked.map((e) => shellQuote(e.path)).join(" ");
    const out = await worktreeShell(
      deps,
      row,
      `for p in ${paths}; do n=$(git --no-pager diff --no-color --no-index --numstat -- /dev/null "$p" 2>/dev/null | cut -f1); printf '%s\\0' "\${n:-0}"; done`,
    ).catch(() => null);
    const said = out?.stdout.split("\0") ?? [];
    untracked.forEach((e, i) => {
      const n = said[i];
      fresh.set(e.path, n === undefined || n === "-" || n === "" ? null : Number(n));
    });
  }
  const changes = entries.map((e): CodeChange => {
    if (e.status === "untracked") {
      const added = fresh.get(e.path);
      return { path: e.path, status: e.status, added: added ?? null, removed: added === undefined ? null : 0 };
    }
    const c = counts.get(e.path);
    return {
      path: e.path,
      ...(e.from ? { from: e.from } : {}),
      status: e.status,
      added: c?.added ?? (e.status === "deleted" ? 0 : null),
      removed: c?.removed ?? null,
    };
  });
  const commits = parseLog(log.exitCode === 0 ? log.stdout : "");
  return {
    branch: row.branch,
    base: { branch: row.baseBranch, sha: row.baseSha },
    changes,
    changesMore: listed.length > CHANGES_MAX,
    commits: commits.slice(0, LOG_MAX),
    more: commits.length > LOG_MAX,
  };
}

/** One commit's change in the worktree (`git show`), split per file like the session's diff. */
export async function codeSessionCommitDiff(
  deps: CodeSessionDeps,
  userId: string,
  orgId: string,
  sessionId: string,
  sha: string,
): Promise<CodeDiff> {
  const row = await requireCodeSession(deps.db, userId, orgId, sessionId);
  if (!COMMIT_SHA.test(sha)) throw new ValidationError("A commit's hash is needed", "code_session.commit_sha");
  const out = await worktreeShell(deps, row, `git --no-pager show --no-color --no-ext-diff -M --format= ${sha}`);
  if (out.exitCode !== 0) throw new NotFoundError("No such commit in this worktree");
  const files = splitPatch(out.stdout);
  const truncated = files.reduce((n, f) => n + f.patch.length, 0) > DIFF_MAX_CHARS;
  return {
    scope: "commit",
    base: { branch: row.baseBranch, sha: row.baseSha },
    files: truncated ? files.map((f) => ({ ...f, patch: "" })) : files,
    added: files.reduce((n, f) => n + f.added, 0),
    removed: files.reduce((n, f) => n + f.removed, 0),
    truncated,
  };
}

/** The Files tab: the worktree's files (tracked, and new ones git doesn't ignore), and which of them changed. */
export interface CodeFiles {
  paths: string[];
  /** More files than listed. */
  truncated: boolean;
  changes: { path: string; status: CodeChangeStatus }[];
}

export async function codeSessionFiles(
  deps: CodeSessionDeps,
  userId: string,
  orgId: string,
  sessionId: string,
): Promise<CodeFiles> {
  const row = await requireCodeSession(deps.db, userId, orgId, sessionId);
  const [list, status] = await Promise.all([
    worktreeShell(deps, row, "git --no-pager ls-files -co --exclude-standard -z"),
    worktreeShell(deps, row, "git --no-pager status --porcelain=v1 -z --untracked-files=all"),
  ]);
  if (list.exitCode !== 0) throw new ConflictError(list.stderr.trim() || "git failed", "code_session.git_failed");
  const paths = [...new Set(list.stdout.split("\0").filter(Boolean))];
  return {
    paths: paths.slice(0, FILES_MAX),
    truncated: paths.length > FILES_MAX,
    changes: parseStatus(status.exitCode === 0 ? status.stdout : "").map(({ path, status }) => ({ path, status })),
  };
}

/**
 * A file the session shows, or why not: `binary`, `missing` (gone, or a folder), `ignored` (git ignores
 * it: build output, a key), `secret` (a `.env` file), `outside` (a link out of the worktree).
 */
export type CodeFileState = "ok" | "binary" | "missing" | "ignored" | "secret" | "outside";

export interface CodeFile {
  path: string;
  state: CodeFileState;
  /** Its text, up to `CODE_FILE_MAX_BYTES` (empty unless `ok`). */
  content: string;
  /** Its size in bytes. */
  size: number;
  /** Only its start is here. */
  truncated: boolean;
  /** What it holds, as git names it (its blob hash): a save says which one it started from. Empty unless `ok`. */
  rev: string;
}

/**
 * A path the Files tab may ask for: relative to the worktree, with no `..`, `.` or empty step, no `.git` folder, no
 * backslash and no NUL.
 */
export function codeFilePathOk(path: string): boolean {
  if (!path || path.length > 1024 || path.includes("\0") || path.includes("\\") || path.startsWith("/")) return false;
  return path.split("/").every((step) => step !== "" && step !== "." && step !== ".." && step !== ".git");
}

/**
 * Says what a path is before it is read or written: `ignored`, `outside` (a link, or a folder that resolves out of the
 * worktree), `missing`, else nothing (each step resolved, POSIX `sh` on any computer).
 */
const fileGuard = (path: string) => [
  `p=${shellQuote(path)}`,
  `if git check-ignore -q -- "$p" 2>/dev/null; then echo ignored; exit 0; fi`,
  `if [ -L "$p" ]; then echo outside; exit 0; fi`,
  `if [ ! -f "$p" ]; then echo missing; exit 0; fi`,
  `d=$(cd -- "$(dirname -- "$p")" 2>/dev/null && pwd -P) || { echo missing; exit 0; }`,
  `case "$d/" in "$(pwd -P)/"*) ;; *) echo outside; exit 0 ;; esac`,
];

/**
 * One file of the worktree as its agent reads it, for whoever reads the session: never a file git ignores, a `.env`
 * one, or one reached through a link out of the worktree.
 */
export async function codeSessionFile(
  deps: CodeSessionDeps,
  userId: string,
  orgId: string,
  sessionId: string,
  path: string,
): Promise<CodeFile> {
  const row = await requireCodeSession(deps.db, userId, orgId, sessionId);
  if (!codeFilePathOk(path))
    throw new ValidationError("A path inside the worktree is needed", "code_session.file_path");
  return readWorktreeFile(deps, row, path);
}

async function readWorktreeFile(deps: CodeSessionDeps, row: CodeSessionRow, path: string): Promise<CodeFile> {
  const none = (state: CodeFileState): CodeFile => ({ path, state, content: "", size: 0, truncated: false, rev: "" });
  if (SECRET_FILE.test(path.split("/").pop() ?? "")) return none("secret");
  const command = [
    ...fileGuard(path),
    `echo "ok $(wc -c < "$p" | tr -d ' ') $(git hash-object -- "$p")"`,
    `head -c ${CODE_FILE_MAX_BYTES} -- "$p"`,
  ].join("\n");
  const out = await worktreeShell(deps, row, command);
  if (out.exitCode !== 0)
    throw new ConflictError(out.stderr.trim() || "The file couldn't be read", "code_session.file_failed");
  const cut = out.stdout.indexOf("\n");
  const head = cut < 0 ? out.stdout.trim() : out.stdout.slice(0, cut);
  const [word = "", bytes = "0", rev = ""] = head.split(" ");
  if (word !== "ok") return none(word === "ignored" || word === "outside" ? word : "missing");
  const content = cut < 0 ? "" : out.stdout.slice(cut + 1);
  const size = Number(bytes) || content.length;
  // A NUL early on is a binary file: nothing to read as text.
  if (content.slice(0, 8000).includes("\0")) return { ...none("binary"), size };
  return { path, state: "ok", content, size, truncated: size > CODE_FILE_MAX_BYTES, rev };
}

/**
 * A person saves a file of the worktree (ADR 0215): whoever is in the session, since they could ask its agent for the
 * same change. Only a file the session shows (never one git ignores, a `.env` one, a link out, a binary or a cut
 * one), written as the agent by the runner's own file op (its mode kept, never into a `.git` folder). `rev` is what
 * the person started from: the file holding something else by now (the agent wrote it meanwhile) is refused with
 * `code_session.file_changed`, unless `overwrite` says theirs wins.
 */
export async function saveCodeSessionFile(
  deps: CodeSessionDeps,
  userId: string,
  orgId: string,
  sessionId: string,
  input: { path: string; content: string; rev: string; overwrite?: boolean },
): Promise<CodeFile> {
  const row = await requireCodeSession(deps.db, userId, orgId, sessionId);
  // A save is a change the person could ask the agent for: someone it doesn't answer reads the session, no more.
  const writer = await getAgentCached(deps.db, row.orgId, row.agentId);
  if (writer && !canTalkTo(writer, userId, speakerOf(await getMembership(deps.db, userId, orgId))))
    throw await audienceError(deps.db, writer, userId);
  const { path, content } = input;
  if (!codeFilePathOk(path))
    throw new ValidationError("A path inside the worktree is needed", "code_session.file_path");
  const data = Buffer.from(content, "utf8");
  const locked = () => new ConflictError("This file can't be edited here", "code_session.file_locked");
  if (SECRET_FILE.test(path.split("/").pop() ?? "") || data.byteLength > CODE_FILE_MAX_BYTES || content.includes("\0"))
    throw locked();
  const check = await worktreeShell(
    deps,
    row,
    [...fileGuard(path), `echo "ok $(wc -c < "$p" | tr -d ' ') $(git hash-object -- "$p")"`].join("\n"),
  );
  if (check.exitCode !== 0)
    throw new ConflictError(check.stderr.trim() || "The file couldn't be read", "code_session.file_failed");
  const [word = "", bytes = "0", rev = ""] = (check.stdout.split("\n")[0] ?? "").trim().split(" ");
  // Nothing to save over: gone, ignored, a link out, or longer than the session shows whole.
  if (word !== "ok" || Number(bytes) > CODE_FILE_MAX_BYTES) throw locked();
  if (rev !== input.rev && !input.overwrite)
    throw new ConflictError("The file changed since it was opened", "code_session.file_changed");
  const agent = await getAgentCached(deps.db, row.orgId, row.agentId);
  if (!agent || !deps.hub || !row.machineId || !row.worktreePath) throw new NotFoundError("Agent not found");
  try {
    await deps.hub.call<"write">(row.machineId, {
      op: "write",
      path: `${row.worktreePath}/${path}`,
      base64: data.toString("base64"),
      agent: { id: agent.id, handle: agent.handle },
    });
  } catch (error) {
    if (error instanceof MachineOfflineError || error instanceof MachinePausedError)
      throw new ConflictError("This session's computer isn't reachable", "code_session.offline");
    throw error;
  }
  return readWorktreeFile(deps, row, path);
}

/* ───────── the session's phones (ADR 0215 §18) ───────── */

/** A phone of the workspace and its rule (an iPhone's is its computer's); null when it or its computer is gone. */
async function phoneRuleOf(db: Database, orgId: string, phoneId: string): Promise<DeviceRule | null> {
  const [phone] = await db
    .select()
    .from(machinePhones)
    .where(and(eq(machinePhones.orgId, orgId), eq(machinePhones.id, phoneId), isNull(machinePhones.deletedAt)));
  const host = phone?.machineId ? await getMachine(db, orgId, phone.machineId) : null;
  return phone && host ? phoneRule(phone, machineRule(host)) : null;
}

/** Who may change the session's phones: someone its agent answers (`canTalkTo`), as for saving one of its files. */
async function requireSessionSpeaker(db: Database, userId: string, orgId: string, row: CodeSessionRow) {
  const membership = await requireMember(db, userId, orgId);
  const agent = await getAgentCached(db, orgId, row.agentId);
  if (agent && !canTalkTo(agent, userId, speakerOf(membership))) throw await audienceError(db, agent, userId);
  return membership;
}

/**
 * A person adds a phone to the session, for its agent to work on and its people to watch: someone the agent answers,
 * with the phone theirs to use or allowed for the session already. Added by its owner, the phone is allowed for the
 * session too, as their "Allow for this session" to its agent would: for anyone in it while it is open. At most
 * `CODE_SESSION_DEVICES_MAX`.
 */
export async function addCodeSessionDevice(
  deps: Pick<CodeSessionDeps, "db" | "pubsub">,
  userId: string,
  orgId: string,
  sessionId: string,
  phoneId: string,
): Promise<CodeSessionView> {
  const row = await requireCodeSession(deps.db, userId, orgId, sessionId);
  const membership = await requireSessionSpeaker(deps.db, userId, orgId, row);
  const rule = await phoneRuleOf(deps.db, orgId, phoneId);
  if (!rule) throw new NotFoundError("That phone isn't in the workspace any more", "code_session.device_gone");
  const allowed =
    (await mayUseDevice(deps.db, orgId, userId, rule, { membership })) ||
    (await sessionAllows(deps.db, orgId, row.id, rule));
  if (!allowed)
    throw new ForbiddenError(
      "Neither you nor this session may use that phone: ask its owner",
      "code_session.device_not_allowed",
    );
  const added = await changeSessionDevices(deps, orgId, row.id, { add: phoneId, by: { type: "person", id: userId } });
  if (added === "full")
    throw new ConflictError(
      `A session shows at most ${CODE_SESSION_DEVICES_MAX} phones: take one out first`,
      "code_session.devices_full",
      { max: CODE_SESSION_DEVICES_MAX },
    );
  if (added === "closed") throw new NotFoundError("Code session not found");
  const allowedNow = rule.ownerUserId === userId && (await allowForSession(deps.db, row, rule, phoneId, userId));
  if (added === "added" || allowedNow) await announceCodeSession(deps, row);
  return getCodeSession(deps.db, userId, orgId, row.id);
}

/**
 * The phone's owner put it in the session: it is allowed there while the session is open, as their "Allow for this
 * session" to its agent's request would be (a decided request of the session's, `sessionAllows`). False: it already
 * was.
 */
async function allowForSession(
  db: Database,
  row: Pick<CodeSessionRow, "id" | "orgId" | "agentId">,
  rule: DeviceRule,
  phoneId: string,
  ownerId: string,
): Promise<boolean> {
  const [held] = await db
    .select({ id: deviceAccessRequests.id })
    .from(deviceAccessRequests)
    .where(
      and(
        eq(deviceAccessRequests.orgId, row.orgId),
        eq(deviceAccessRequests.codeSessionId, row.id),
        eq(deviceAccessRequests.phoneId, phoneId),
        inArray(deviceAccessRequests.status, ["once", "always"]),
      ),
    )
    .limit(1);
  if (held) return false;
  const now = new Date();
  await db.insert(deviceAccessRequests).values({
    orgId: row.orgId,
    machineId: rule.machineId || null,
    phoneId,
    requesterUserId: ownerId,
    agentId: row.agentId,
    codeSessionId: row.id,
    status: "once",
    decidedByUserId: ownerId,
    decidedAt: now,
    expiresAt: new Date(now.getTime() + ACCESS_REQUEST_MS),
  });
  return true;
}

/**
 * A person takes a phone out of the session: its agent doesn't add it back when it uses it again. Taken out by its
 * owner, the session's permission for it ends too. Nothing changes when the session doesn't show it.
 */
export async function removeCodeSessionDevice(
  deps: Pick<CodeSessionDeps, "db" | "pubsub">,
  userId: string,
  orgId: string,
  sessionId: string,
  phoneId: string,
): Promise<CodeSessionView> {
  const row = await requireCodeSession(deps.db, userId, orgId, sessionId);
  await requireSessionSpeaker(deps.db, userId, orgId, row);
  const removed = await changeSessionDevices(deps, orgId, row.id, { remove: phoneId, by: userId });
  const rule = await phoneRuleOf(deps.db, orgId, phoneId);
  const ended = rule?.ownerUserId === userId ? await endCodeSessionConsent(deps, orgId, row.id, phoneId) : 0;
  if (removed === "removed" || ended > 0) await announceCodeSession(deps, row);
  return getCodeSession(deps.db, userId, orgId, row.id);
}
