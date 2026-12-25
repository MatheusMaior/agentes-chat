import { redactCommon } from "@agenteschat/adapters";
import { and, asc, type Database, eq, isNull, schema, sql } from "@agenteschat/db";
import { UUID } from "../authority";
import { NotFoundError } from "../errors";
import { cutText } from "../format";
import type { CodingDeps, CodingTask } from "./access";
import { readPullFiles } from "./github";
import {
  codingLinkCard,
  codingLinkFor,
  controlCodingLink,
  findCodingLink,
  linkProvider,
  refreshCodingLink,
} from "./links";
import type { CodingProvider } from "./provider";
import {
  awaitsChecks,
  claimRead,
  codingStepsAfter,
  codingStepView,
  editedFiles,
  editsOf,
  STEPS_PAGE,
  sessionAppOf,
  syncCodingSteps,
  tellsSteps,
  type Watched,
} from "./steps";
import {
  type CodingAction,
  controlCodingTask,
  currentAccess,
  getCodingTask,
  readFor,
  reconcileCodingTask,
} from "./tasks";
import { visibleCodingTask } from "./visibility";

/** A read of the app never keeps a person waiting longer than this. What it brings is there on the next one. */
const PATIENCE_MS = 2500;
const syncing = new Map<string, Promise<unknown>>();

interface Source {
  watched: Watched;
  open: () => Promise<Pick<CodingProvider, "activity" | "edits">>;
}

/** The card of a task an agent started here or of a session a person mentioned: the same routes serve both. */
export async function getCodingSession(deps: CodingDeps, actorId: string, orgId: string, id: string) {
  const link = await codingLinkFor(deps.db, actorId, orgId, id);
  if (link) return codingLinkCard(await refreshCodingLink(deps, link), actorId);
  return getCodingTask(deps, actorId, orgId, id);
}

export async function controlCodingSession(
  deps: CodingDeps,
  actorId: string,
  orgId: string,
  id: string,
  input: CodingAction,
) {
  const link = await codingLinkFor(deps.db, actorId, orgId, id);
  return link ? controlCodingLink(deps, actorId, link, input) : controlCodingTask(deps, actorId, orgId, id, input);
}

/** The session as this person may see it, and the way in to its app: as whoever started it. */
async function sourceFor(deps: CodingDeps, actorId: string, orgId: string, id: string): Promise<Source> {
  const link = await codingLinkFor(deps.db, actorId, orgId, id);
  if (link) return { watched: { kind: "link", row: link }, open: () => linkProvider(deps, link) };
  const { row } = await readFor(deps.db, actorId, orgId, id);
  return { watched: { kind: "task", row }, open: async () => (await currentAccess(deps, row)).provider };
}

async function refresh(deps: CodingDeps, { watched, open }: Source) {
  const { row } = watched;
  const checks = awaitsChecks(watched);
  if (!tellsSteps(row) && !checks) return;
  let running = syncing.get(row.id);
  if (!running) {
    running = (async () => {
      const state = tellsSteps(row)
        ? await syncCodingSteps(deps.db, watched, open)
        : (await claimRead(deps.db, watched)) && row.state;
      if (!state || (state === row.state && !checks)) return;
      if (watched.kind === "link") await refreshCodingLink(deps, watched.row, true);
      else await reconcileCodingTask(deps, row.orgId, row.id, state);
    })()
      // The app may be off, or its access gone: the card's own poll says so. What was read stays.
      .catch(() => {})
      .finally(() => syncing.delete(row.id));
    syncing.set(row.id, running);
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([running, new Promise((done) => (timer = setTimeout(done, PATIENCE_MS)))]);
  clearTimeout(timer);
}

/** What people sent from the card or the panel and, where the app tells no steps, what it said back in the thread. */
async function wordsOf(db: Database, task: CodingTask) {
  const { messages } = schema;
  if (!task.threadId) return [];
  const reply = sql`${messages.meta}->'codingReply'->>'id' = ${task.id}`;
  const update = sql`(${messages.meta}->'codingUpdate'->>'id' = ${task.id} and ${messages.meta}->'codingUpdate'->>'statusOnly' is null)`;
  const rows = await db
    .select({
      id: messages.id,
      userId: messages.authorUserId,
      text: messages.body,
      at: messages.createdAt,
    })
    .from(messages)
    .where(
      and(
        eq(messages.orgId, task.orgId),
        eq(messages.channelId, task.channelId),
        eq(messages.threadId, task.threadId),
        isNull(messages.deletedAt),
        tellsSteps(task) ? reply : sql`(${reply} or ${update})`,
      ),
    )
    .orderBy(asc(messages.createdAt), asc(messages.id))
    .limit(500);
  return rows.map(({ at, ...row }) => ({ ...row, at: at.toISOString() }));
}

/** Everything the session did after `after`, read again from its app when due. */
export async function codingActivity(deps: CodingDeps, actorId: string, orgId: string, id: string, after = -1) {
  const source = await sourceFor(deps, actorId, orgId, id);
  await refresh(deps, source);
  // The read may have moved the session on, or the person out of it.
  const { watched } = await sourceFor(deps, actorId, orgId, id);
  const [rows, words] = await Promise.all([
    codingStepsAfter(deps.db, watched, after),
    watched.kind === "task" ? wordsOf(deps.db, watched.row) : [],
  ]);
  const steps = rows.map(codingStepView);
  const open = steps.find((step) => step.status === "running")?.position;
  return {
    steps,
    words,
    /** Ask again from here: a step still running changes in place. */
    after: open === undefined ? (steps.at(-1)?.position ?? after) : open - 1,
    behind: rows.length === STEPS_PAGE || (tellsSteps(watched.row) && !!watched.row.session && watched.row.stepsBehind),
    state: watched.row.state,
  };
}

const pullChange = { added: "create", removed: "delete", renamed: "move" } as Record<string, schema.CodingStepChange>;
const FILES = 400;

/** One person looking at a pull request opens many of its files. GitHub is asked once a minute for them all. */
const pulls = new Map<string, { until: number; files: ReturnType<typeof readPullFiles> }>();
function pullFiles(deps: CodingDeps, row: CodingTask) {
  const key = `${row.id}:${row.revision}`;
  const now = Date.now();
  for (const [old, { until }] of pulls) if (until < now) pulls.delete(old);
  const known = pulls.get(key);
  if (known) return known.files;
  const files = readPullFiles(deps, row).catch(() => null);
  pulls.set(key, { until: now + 60_000, files });
  return files;
}

/** The files a session changed: against the base once there is a pull request, until then as its edits told them. */
export async function codingFiles(deps: CodingDeps, actorId: string, orgId: string, id: string) {
  const { watched } = await sourceFor(deps, actorId, orgId, id);
  const pull = watched.kind === "task" && watched.row.session?.prUrl ? await pullFiles(deps, watched.row) : null;
  if (pull) {
    const files = pull.map(({ filename, status, additions, deletions }) => ({
      path: filename,
      change: pullChange[status] ?? ("edit" as const),
      additions,
      deletions,
    }));
    files.sort((a, b) => b.additions + b.deletions - (a.additions + a.deletions));
    return { files: files.slice(0, FILES), total: files.length, from: "pull" as const };
  }
  const files = await editedFiles(deps.db, watched);
  return { files: files.slice(0, FILES), total: files.length, from: "edits" as const };
}

const PATCH = 200_000;
/** Reads one file's change when a person opens it. Its code is never kept here (ADR 0320). */
export async function codingFileDiff(deps: CodingDeps, actorId: string, orgId: string, id: string, path: string) {
  const { watched, open } = await sourceFor(deps, actorId, orgId, id);
  const pull = watched.kind === "task" && watched.row.session?.prUrl ? await pullFiles(deps, watched.row) : null;
  const file = pull?.find((f) => f.filename === path);
  if (file) {
    const patch = redactCommon(file.patch ?? "");
    return { path, patch: cutText(patch, PATCH), partial: file.patch === undefined || patch.length > PATCH };
  }
  const { itemIds, more } = await editsOf(deps.db, watched, path);
  if (!itemIds.length || !watched.row.session) throw new NotFoundError();
  const provider = await open();
  const edits = (await provider.edits?.(watched.row.session, itemIds)) ?? [];
  const patch = redactCommon(
    edits
      .map((edit) => edit.patch)
      .filter(Boolean)
      .join("\n"),
  );
  return { path, patch: cutText(patch, PATCH), partial: more || patch.length > PATCH };
}

/** For an agent of the conversation that has the session: its words, its files and where it stands, never code. */
export async function mentionedCodingSession(deps: CodingDeps, orgId: string, channelId: string, id: string) {
  const watched = await sessionHere(deps, orgId, channelId, id);
  if (!watched) return null;
  await refresh(deps, watched);
  const now = (await sessionHere(deps, orgId, channelId, id))?.watched;
  if (!now) return null;
  const { row } = now;
  const [rows, changed] = await Promise.all([codingStepsAfter(deps.db, now, -1), editedFiles(deps.db, now)]);
  const said = rows.filter((step) => step.kind === "say" && step.body).slice(-6);
  const current = rows.at(-1);
  return {
    title: row.title,
    project: row.project,
    app: sessionAppOf(row).name,
    state: row.state,
    branch: row.session?.branch,
    pullRequest: row.session?.prUrl && { url: row.session.prUrl, state: row.prState, checks: row.ci },
    now: row.state === "working" && current && current.kind !== "say" ? `${current.kind}: ${current.label}` : undefined,
    steps: rows.length,
    said: said.length ? said.map((step) => cutText(step.body ?? "", 1500)) : row.session?.text,
    files: changed.slice(0, 40).map((f) => `${f.path} +${f.additions} -${f.deletions}`),
    moreFiles: Math.max(0, changed.length - 40) || undefined,
  };
}

export async function sessionHere(
  deps: CodingDeps,
  orgId: string,
  channelId: string,
  id: string,
): Promise<Source | null> {
  if (!UUID.test(id)) return null;
  const link = await findCodingLink(deps.db, orgId, id);
  if (link)
    return link.channelId === channelId
      ? { watched: { kind: "link", row: link }, open: () => linkProvider(deps, link) }
      : null;
  const { codingTasks: tasks } = schema;
  const [row] = await deps.db
    .select()
    .from(tasks)
    .where(and(eq(tasks.orgId, orgId), eq(tasks.channelId, channelId), eq(tasks.id, id), visibleCodingTask));
  return row ? { watched: { kind: "task", row }, open: async () => (await currentAccess(deps, row)).provider } : null;
}
