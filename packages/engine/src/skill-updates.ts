import { and, type Database, eq, isNotNull, isNull, schema, sql } from "@agenteschat/db";
import { recordAudit } from "./audit";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { dailySlot } from "./format";
import { notifySkillUpdate, resolveSkillWaiting } from "./notification-producers";
import { requirePermission } from "./organizations";
import { enqueueBatch } from "./outbox";
import {
  githubFor,
  readSkillSource,
  runsCode,
  type SkillDeps,
  type SkillDetail,
  type SkillFileInput,
  type SkillRow,
  sameSkillScope,
  saveSkill,
  skillDetail,
  skillFilesOf,
  skillFolderFiles,
  skillFor,
  writeSkillVersion,
} from "./skills";
import { closedRefusal, orgStanding } from "./standing";

const { skills } = schema;
type SkillPendingFile = schema.SkillPendingFile;
type SkillPendingUpdate = schema.SkillPendingUpdate;

/** The daily job that updates a workspace's skills that update by themselves ("Atualizar sozinha"). */
export const SKILL_UPDATES_JOB = "skills.update";

/** What a version held, to bring it back with its files (`lastUpdate.from`). */
export type SkillSnapshot = NonNullable<SkillRow["lastUpdate"]>["from"];

/**
 * An update from a skill's link: nothing new (`unchanged`); applied, a new version (`updated`, `before` what it
 * replaced); or waiting for a person who manages skills because it adds or changes what runs (`waiting`, those files)
 * or would replace what agents changed since its link last wrote it (`edited`); `fresh`: this content wasn't waiting
 * already.
 */
export type SkillSourceUpdate =
  | { status: "unchanged"; skill: SkillDetail }
  | { status: "updated"; skill: SkillDetail; before: SkillSnapshot }
  | { status: "waiting"; skill: SkillDetail; scripts: string[]; edited: boolean; fresh: boolean };

const snapshot = (s: SkillRow): SkillSnapshot => ({
  version: s.version,
  body: s.body,
  description: s.description,
  metadata: s.metadata,
});

/** Installed before links kept their hash: the same text and the same files, byte for byte. */
async function sameAsInstalled(
  deps: SkillDeps,
  s: SkillRow,
  incoming: { description: string; body: string; files: SkillFileInput[] },
) {
  if (incoming.body !== s.body || incoming.description !== s.description) return false;
  const now = await skillFilesOf(deps.db, s);
  const sized = (f: SkillFileInput) => `${f.path}:${f.skippedSize ?? f.data.byteLength}`;
  const sameSizes =
    now.length === incoming.files.length &&
    now
      .map((f) => `${f.path}:${f.size}`)
      .sort()
      .join("\n") === incoming.files.map(sized).sort().join("\n");
  if (!sameSizes) return false;
  // Same sizes can still hide a changed script (a version bump): compare what is kept.
  const kept = new Map((await skillFolderFiles(deps, s)).map((f) => [f.path, f.data]));
  return incoming.files.every((f) => {
    const was = kept.get(f.path);
    return f.skippedSize !== undefined || (was !== undefined && Buffer.compare(was, f.data) === 0);
  });
}

/** How much of a file that runs a waiting update keeps to show (`SkillPendingFile`): past it, only its name. */
export const PENDING_FILE_CHARS = 64_000;

const shownText = (data: Uint8Array | undefined) => {
  if (!data) return null;
  const text = new TextDecoder().decode(data);
  return text.length > PENDING_FILE_CHARS || text.includes("\0") ? undefined : text;
};

/** The files of `incoming` that run (`runsCode`) and are new or not byte for byte what the skill has now, with both texts. */
async function changedRunnables(deps: SkillDeps, s: SkillRow, files: SkillFileInput[]): Promise<SkillPendingFile[]> {
  const runs = files.filter((f) => f.skippedSize === undefined && runsCode(f.path));
  if (runs.length === 0) return [];
  const kept = await skillFolderFiles(
    deps,
    s,
    runs.map((f) => f.path),
  );
  const now = new Map(kept.map((f) => [f.path, f.data]));
  return runs.flatMap((f) => {
    const was = now.get(f.path);
    if (was && Buffer.compare(was, f.data) === 0) return [];
    const before = shownText(was);
    const after = shownText(f.data);
    return before === undefined || after === undefined
      ? [{ path: f.path, before: null, after: null, large: true }]
      : [{ path: f.path, before, after }];
  });
}

/**
 * Reads the skill's link and updates it from it, with `reimportSkill`'s read (who manages skills, `manage_agents`):
 * the same content again changes nothing; new text and files that don't run apply at once as a new version, which
 * `undoSkillUpdate` takes back; an update adding or changing a script or another file that runs, or one that would
 * replace what agents changed since (`editedSinceSource`), waits for a person (`pendingUpdate`), unless `approved` is
 * that content's hash (`approveSkillUpdate`). While its link holds the same, the agents' changes stay.
 */
export async function updateSkillFromSource(
  deps: SkillDeps,
  actorId: string,
  orgId: string,
  id: string,
  options: { approved?: string } = {},
): Promise<SkillSourceUpdate> {
  const s = await skillFor(deps.db, actorId, orgId, id, "change");
  const membership = await requirePermission(deps.db, actorId, orgId, "read");
  const incoming = await readSkillSource(githubFor(deps, membership), s);
  const hash = incoming.sourceHash;
  const checkedAt = new Date();
  const mark = async (fields: Partial<typeof skills.$inferInsert>) => {
    const [row] = await deps.db
      .update(skills)
      .set({ checkedAt, updateError: null, sourceByFolder: incoming.sourceByFolder, ...fields })
      .where(sameSkillScope(s))
      .returning();
    if (!row) throw new ConflictError("The skill changed meanwhile.", "skill.changed_meanwhile");
    return skillDetail(deps.db, row);
  };
  if (hash === s.sourceHash || (!s.sourceHash && (await sameAsInstalled(deps, s, incoming)))) {
    if (s.pendingUpdate && !s.pendingUpdate.dismissed) await resolveSkillWaiting(deps, orgId, s.id);
    return { status: "unchanged", skill: await mark({ sourceHash: hash, pendingUpdate: null }) };
  }
  const files = await changedRunnables(deps, s, incoming.files);
  const scripts = files.map((f) => f.path);
  const edited = s.editedSinceSource;
  if ((scripts.length > 0 || edited) && options.approved !== hash) {
    const fresh = s.pendingUpdate?.hash !== hash;
    const pendingUpdate: SkillPendingUpdate = {
      hash,
      scripts,
      at: checkedAt.toISOString(),
      ...(edited ? { edited } : {}),
      body: incoming.body,
      description: incoming.description,
      files,
    };
    // One waiting from before updates kept their content gets it, kept out or not, from the same time.
    const old = s.pendingUpdate;
    const filled = old && old.body === undefined ? { pendingUpdate: { ...old, ...pendingUpdate, at: old.at } } : {};
    const skill = await mark(fresh ? { pendingUpdate } : filled);
    if (fresh) await notifySkillUpdate(deps, s, { state: "waiting", hash, scripts, edited }, null).catch(() => {});
    return { status: "waiting", skill, scripts, edited, fresh };
  }
  const before = snapshot(s);
  const saved = await saveSkill(deps, actorId, orgId, { ...incoming, owner: s.ownerUserId, expected: s });
  const waiting = s.pendingUpdate && !s.pendingUpdate.dismissed ? s.pendingUpdate : null;
  if (waiting) await resolveSkillWaiting(deps, orgId, s.id);
  // A person chose the waiting update: Desfazer gives the choice back.
  const waited =
    waiting && options.approved === hash
      ? { waited: { pending: waiting, sourceHash: s.sourceHash, linkBase: s.linkBase, edited: s.editedSinceSource } }
      : {};
  const skill = await mark({
    pendingUpdate: null,
    lastUpdate: { from: before, version: saved.version, at: checkedAt.toISOString(), ...waited },
  });
  return { status: "updated", skill, before };
}

/** The waiting update, applied as it was shown: if its link changed since, it waits again with what it holds now. */
export async function approveSkillUpdate(deps: SkillDeps, actorId: string, orgId: string, id: string) {
  const s = await skillFor(deps.db, actorId, orgId, id, "change");
  if (!s.pendingUpdate) throw new ValidationError("No update of this skill waits", "skill.no_pending_update");
  return updateSkillFromSource(deps, actorId, orgId, id, { approved: s.pendingUpdate.hash });
}

/** No to the waiting update: kept as refused, so the same content isn't raised again (new content is). */
export async function dismissSkillUpdate(deps: SkillDeps, actorId: string, orgId: string, id: string) {
  const s = await skillFor(deps.db, actorId, orgId, id, "change");
  if (!s.pendingUpdate) throw new ValidationError("No update of this skill waits", "skill.no_pending_update");
  const [row] = await deps.db
    .update(skills)
    .set({ pendingUpdate: { ...s.pendingUpdate, dismissed: true, dismissedAt: new Date().toISOString() } })
    .where(sameSkillScope(s))
    .returning();
  await resolveSkillWaiting(deps, orgId, s.id);
  await recordAudit(deps.db, {
    orgId,
    actor: { type: "person", id: actorId },
    action: "skill.update_dismissed",
    target: { type: "skill", id: s.id },
    details: { name: s.name, scripts: s.pendingUpdate.scripts },
  });
  return skillDetail(deps.db, row ?? s);
}

/** Desfazer of `dismissSkillUpdate`: the update it kept out waits again, until a newer one from its link replaces it. */
export async function reopenSkillUpdate(deps: SkillDeps, actorId: string, orgId: string, id: string) {
  const s = await skillFor(deps.db, actorId, orgId, id, "change");
  if (!s.pendingUpdate?.dismissed)
    throw new ValidationError("No update of this skill was kept out", "skill.no_dismissed_update");
  const { dismissed: _d, dismissedAt: _at, ...pending } = s.pendingUpdate;
  const [row] = await deps.db.update(skills).set({ pendingUpdate: pending }).where(sameSkillScope(s)).returning();
  await recordAudit(deps.db, {
    orgId,
    actor: { type: "person", id: actorId },
    action: "skill.update_reopened",
    target: { type: "skill", id: s.id },
    details: { name: s.name, scripts: pending.scripts },
  });
  return skillDetail(deps.db, row ?? s);
}

/** A new version with this version's text and its files: the skill as it was. */
export const restoreSkillSnapshot = (db: Database, s: SkillRow, to: SkillSnapshot) =>
  writeSkillVersion(db, s, { body: to.body, description: to.description, metadata: to.metadata }, to.version);

/**
 * Back to the version before its last update from its link (a new version with its text and files), while the skill
 * is still at the version that update made. Its link isn't read: the next update applies only what changes there.
 * An update a person chose while it waited (`waited`) waits again, as it was.
 */
export async function undoSkillUpdate(deps: SkillDeps, actorId: string, orgId: string, id: string) {
  const s = await skillFor(deps.db, actorId, orgId, id, "change");
  if (!s.lastUpdate || s.lastUpdate.version !== s.version)
    throw new ValidationError("There is no update from its link to undo", "skill.nothing_to_undo");
  const row = await restoreSkillSnapshot(deps.db, s, s.lastUpdate.from);
  const { waited: back, prior, agentId, source } = s.lastUpdate;
  const [cleared] = await deps.db
    .update(skills)
    .set({
      lastUpdate: null,
      ...(source ? { source } : {}),
      ...(back
        ? {
            pendingUpdate: back.pending,
            sourceHash: back.sourceHash,
            linkBase: back.linkBase,
            editedSinceSource: back.edited ?? !!back.pending.edited,
          }
        : {}),
      ...(prior ? { editedSinceSource: prior.edited, linkBase: prior.linkBase } : {}),
    })
    .where(sameSkillScope(s))
    .returning();
  // An agent's change undone here is undone in its history too (the skill's page, `revertSkillChange`).
  if (agentId)
    await deps.db
      .update(schema.agentActions)
      .set({ undoneAt: new Date(), undoneByUserId: actorId })
      .where(
        sql`${schema.agentActions.id} = (select a.id from ${schema.agentActions} a where a.org_id = ${orgId}
          and a.kind = 'skill.updated' and a.target_id = ${s.id} and a.agent_id = ${agentId} and a.undone_at is null
          order by a.created_at desc limit 1)`,
      );
  await recordAudit(deps.db, {
    orgId,
    actor: { type: "person", id: actorId },
    action: "skill.update_undone",
    target: { type: "skill", id: s.id },
    details: { name: s.name, version: row.version, restored: s.lastUpdate.from.version },
  });
  return skillDetail(deps.db, cleared ?? row);
}

/** "Atualizar sozinha" on or off (who manages skills): on, the daily update reads with the rights of who turned it on. */
export async function setSkillAutoUpdate(db: Database, actorId: string, orgId: string, id: string, on: boolean) {
  const s = await skillFor(db, actorId, orgId, id, "change");
  if (on && (s.source !== "url" || !s.sourceUrl))
    throw new ValidationError("Only a skill installed from a link can update by itself", "skill.no_link");
  const [row] = await db
    .update(skills)
    .set({ autoUpdate: on, autoUpdateUserId: on ? actorId : null, updateError: null })
    .where(sameSkillScope(s))
    .returning();
  await recordAudit(db, {
    orgId,
    actor: { type: "person", id: actorId },
    action: on ? "skill.auto_update_on" : "skill.auto_update_off",
    target: { type: "skill", id: s.id },
    details: { name: s.name },
  });
  return skillDetail(db, row ?? s);
}

/** A refusal's stable code (`skill.connection_gone`, `skill.no_skill_md`, `forbidden`…), or null for any other failure. */
const refusalCode = (error: unknown) =>
  error instanceof ValidationError || error instanceof ForbiddenError || error instanceof NotFoundError
    ? error.code
    : null;

/**
 * Skills that update by themselves, still as their link made them: an edit by hand (`source` manual, its link kept)
 * hides "Atualizar sozinha" in the app, so it stops until the skill is installed from its link again.
 */
const dueForUpdate = and(
  eq(skills.autoUpdate, true),
  eq(skills.source, "url"),
  isNull(skills.deletedAt),
  isNotNull(skills.sourceUrl),
);

/**
 * Every workspace with a skill that updates by itself, queued once a day at its own time of day (`dailySlot`, whose
 * date is in the dedupe key), so they don't all read GitHub at once. Returns how many workspaces it looked at.
 */
export async function enqueueSkillUpdates(db: Database, now = new Date()) {
  const orgs = await db.selectDistinct({ orgId: skills.orgId }).from(skills).where(dueForUpdate);
  await enqueueBatch(
    db,
    orgs.map(({ orgId }) => {
      const slot = dailySlot(orgId, now);
      return {
        orgId,
        kind: SKILL_UPDATES_JOB,
        payload: {},
        dedupeKey: `${SKILL_UPDATES_JOB}:${orgId}:${slot.day}`,
        runAt: slot.at,
        maxAttempts: 1,
      };
    }),
  );
  return orgs.length;
}

/**
 * A workspace's daily update of its skills that update by themselves, one at a time, each with the rights of who
 * turned it on: an update applied is told to them; one that changes what runs waits, told once to who manages skills;
 * a refusal (its link gone, the GitHub connection gone, no longer allowed) is told once, until an update works again.
 * Anything else (GitHub limiting us, a network failure) is left for the next day. A workspace closed to changes
 * (suspended, or being deleted) keeps its skills as they are and hears nothing.
 */
export async function runSkillUpdates(deps: SkillDeps, orgId: string) {
  const done = { updated: 0, waiting: 0, failed: 0 };
  if (closedRefusal(await orgStanding(deps.db, orgId))) return done;
  const due = await deps.db
    .select()
    .from(skills)
    .where(and(eq(skills.orgId, orgId), dueForUpdate));
  for (const s of due) {
    try {
      if (!s.autoUpdateUserId)
        throw new ForbiddenError("Whoever turned this on is no longer here", "skill.auto_update_owner_gone");
      const r = await updateSkillFromSource(deps, s.autoUpdateUserId, orgId, s.id);
      if (r.status === "updated") {
        done.updated++;
        await notifySkillUpdate(deps, s, { state: "updated", version: r.skill.version }, s.autoUpdateUserId).catch(
          () => {},
        );
      } else if (r.status === "waiting") done.waiting++;
    } catch (error) {
      const code = refusalCode(error);
      if (!code) continue;
      done.failed++;
      if (code === s.updateError) continue;
      await deps.db.update(skills).set({ updateError: code, checkedAt: new Date() }).where(sameSkillScope(s));
      await notifySkillUpdate(deps, s, { state: "failed", reason: code }, s.autoUpdateUserId).catch(() => {});
    }
  }
  return done;
}
