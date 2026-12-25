import { and, type Database, eq, gt, isNull, lt, lte, or, schema, sql } from "@agenteschat/db";
import { codingApps, reportsSteps } from "@agenteschat/providers/coding";
import type { CodingTask } from "./access";
import type { CodingProvider, CodingStep } from "./provider";
import type { SessionApp } from "./source";

const { codingLinks: links, codingSteps: steps, codingTasks: tasks } = schema;

export type CodingLink = typeof links.$inferSelect;
/** Something a session's steps are kept for: a task an agent started, or a session a person mentioned. */
export type Watched = { kind: "task"; row: CodingTask } | { kind: "link"; row: CodingLink };

/** The app a session is in, as people see it. */
export const sessionAppOf = (row: CodingTask | CodingLink): SessionApp => {
  const id = row.provider === "mcp" ? null : row.provider;
  return "app" in row
    ? { id, name: row.app.name, icon: row.app.icon }
    : { id, name: codingApps[row.provider].label, icon: null };
};
/** Whether its app says what it does step by step. */
export const tellsSteps = (row: CodingTask | CodingLink) =>
  "app" in row ? row.app.can.includes("steps") : reportsSteps(row.provider);

const ownSteps = ({ kind, row }: Watched) =>
  and(eq(steps.orgId, row.orgId), kind === "task" ? eq(steps.taskId, row.id) : eq(steps.linkId, row.id));

/** Working, it is read as fast as a person follows it. Otherwise only to notice that it went on. */
const WORKING_MS = 3000;
const RESTING_MS = 20_000;
/** Done, with its pull request's checks still running: whoever looks is waiting for them to merge. */
const CHECKS_MS = 8000;
export const awaitsChecks = ({ kind, row }: Watched) =>
  kind === "task" && row.state === "completed" && row.prState === "open" && row.ci === "pending";

/** One read at a time for every reader and replica: whoever moves the clock reads. */
export async function claimRead(db: Database, watched: Watched) {
  const { kind, row } = watched;
  const resting = awaitsChecks(watched) ? CHECKS_MS : RESTING_MS;
  const every = row.stepsBehind ? 500 : row.state === "working" ? WORKING_MS : resting;
  const now = new Date();
  if (row.stepsAt && now.getTime() - row.stepsAt.getTime() < every) return false;
  const table = kind === "task" ? tasks : links;
  const claimed = await db
    .update(table)
    .set({ stepsAt: now })
    .where(
      and(
        eq(table.orgId, row.orgId),
        eq(table.id, row.id),
        or(isNull(table.stepsAt), lt(table.stepsAt, new Date(now.getTime() - every + 1))),
      ),
    )
    .returning({ id: table.id });
  return claimed.length > 0;
}

/**
 * The words a person typed in the app itself are theirs, except in a session they showed. There, what an agent of
 * this workspace asked for stays private to it, as in its own task: only `mcp` says a message came that way.
 */
async function shownSteps(db: Database, { kind, row }: Watched, read: CodingStep[]) {
  if (kind === "task") return read.filter((step) => step.kind !== "me");
  const [task] = await db
    .select({ id: tasks.id })
    .from(tasks)
    .where(and(eq(tasks.orgId, row.orgId), sql`${tasks.session}->>'id' = ${row.remoteId}`))
    .limit(1);
  return read
    .filter((step) => !(task && step.kind === "me" && step.label === "mcp"))
    .map((step) => (step.kind === "me" ? { ...step, label: "" } : step));
}

/**
 * Brings what the session did since the last read, only while someone looks at it (ADR 0320): a session nobody opens
 * costs its app nothing more than the poll of its state. Returns the state the app reported, or null without a read.
 */
export async function syncCodingSteps(
  db: Database,
  watched: Watched,
  open: () => Promise<Pick<CodingProvider, "activity">>,
) {
  const { row } = watched;
  if (!row.session || row.state === "starting" || !(await claimRead(db, watched))) return null;
  const provider = await open();
  if (!provider.activity) return null;
  const { state, steps: read, after, behind } = await provider.activity(row.session, row.stepsAfter);
  const kept = await shownSteps(db, watched, read);
  const owner = watched.kind === "task" ? { taskId: row.id } : { linkId: row.id };
  await db.transaction(async (tx) => {
    // PGlite and Postgres cap a statement's parameters.
    for (let i = 0; i < kept.length; i += 200)
      await tx
        .insert(steps)
        .values(
          kept.slice(i, i + 200).map(({ at, ...step }) => ({ ...step, ...owner, orgId: row.orgId, at: new Date(at) })),
        )
        .onConflictDoUpdate({
          target: watched.kind === "task" ? [steps.taskId, steps.position] : [steps.linkId, steps.position],
          set: {
            itemId: sql`excluded.item_id`,
            kind: sql`excluded.kind`,
            status: sql`excluded.status`,
            label: sql`excluded.label`,
            change: sql`excluded.change`,
            additions: sql`excluded.additions`,
            deletions: sql`excluded.deletions`,
            body: sql`excluded.body`,
            at: sql`excluded.at`,
          },
        });
    // Nothing reads it again: whatever it was, it isn't running anymore.
    await tx
      .update(steps)
      .set({ status: "done" })
      .where(and(ownSteps(watched), eq(steps.status, "running"), lte(steps.position, after)));
    const table = watched.kind === "task" ? tasks : links;
    await tx
      .update(table)
      .set({ stepsAfter: after, stepsBehind: behind })
      .where(and(eq(table.orgId, row.orgId), eq(table.id, row.id)));
  });
  return state;
}

export type CodingStepRow = typeof steps.$inferSelect;

/** Never the app's item ids. */
export function codingStepView(step: CodingStepRow) {
  const { position, kind, status, label, change, additions, deletions, body, at } = step;
  return { position, kind, status, label, change, additions, deletions, body, at: at.toISOString() };
}

export const STEPS_PAGE = 2000;
export async function codingStepsAfter(db: Database, watched: Watched, after: number) {
  return db
    .select()
    .from(steps)
    .where(and(ownSteps(watched), gt(steps.position, after)))
    .orderBy(steps.position)
    .limit(STEPS_PAGE);
}

/** The files its edits touched, the most changed first, with the lines each edit added and took away. */
export async function editedFiles(db: Database, watched: Watched) {
  const edits = await db
    .select({ path: steps.label, change: steps.change, additions: steps.additions, deletions: steps.deletions })
    .from(steps)
    .where(and(ownSteps(watched), eq(steps.kind, "edit"), eq(steps.status, "done")))
    .orderBy(steps.position);
  const files = new Map<
    string,
    { path: string; change: schema.CodingStepChange; additions: number; deletions: number }
  >();
  for (const { path, change, additions, deletions } of edits) {
    if (!path) continue;
    const file = files.get(path) ?? { path, change: change ?? "edit", additions: 0, deletions: 0 };
    file.additions += additions;
    file.deletions += deletions;
    // Made here and edited after: still a new file.
    if (change === "delete" || (change === "create" && file.change === "delete")) file.change = change;
    files.set(path, file);
  }
  return [...files.values()].sort((a, b) => b.additions + b.deletions - (a.additions + a.deletions));
}

/** The last edits of one file, in the order they were made. */
export async function editsOf(db: Database, watched: Watched, path: string, limit = 12) {
  const rows = await db
    .select({ itemId: steps.itemId })
    .from(steps)
    .where(and(ownSteps(watched), eq(steps.kind, "edit"), eq(steps.status, "done"), eq(steps.label, path)))
    .orderBy(sql`${steps.position} desc`)
    .limit(limit + 1);
  return {
    itemIds: rows
      .slice(0, limit)
      .map((r) => r.itemId)
      .reverse(),
    more: rows.length > limit,
  };
}
