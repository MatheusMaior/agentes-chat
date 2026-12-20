import { and, type Database, eq, isNull, or, schema, sql } from "@agenteschat/db";
import { recordAgentActions } from "./agent-actions";
import { editsAgentSql } from "./audience";
import { recordAudit } from "./audit";
import { looksLikeSecret } from "./context/items";
import { ConflictError, ForbiddenError, isUniqueViolation, NotFoundError } from "./errors";
import { requirePermission } from "./organizations";
import { queueSkillDescribe } from "./skill-library";
import type { ToolContext } from "./tools/types";

const { skills, skillFiles } = schema;
export type SkillScope = "personal" | "team";

const ownedSkill = (orgId: string, person: string) =>
  and(
    eq(skills.orgId, orgId),
    isNull(skills.deletedAt),
    or(
      eq(skills.ownerUserId, person),
      and(
        isNull(skills.ownerUserId),
        or(
          eq(skills.createdByUserId, person),
          // Older chat skills recorded the requester on their creation receipt alone. Never claim an
          // automatically learned skill, or one that just happens to be on the person's agent.
          and(
            isNull(skills.createdByUserId),
            eq(skills.origin, "agent"),
            sql`exists (
              select 1 from agent_actions made where made.org_id = ${skills.orgId}
               and made.target_type = 'skill' and made.target_id = ${skills.id}::text
               and made.kind = 'skill.created' and made.params->>'asked' = 'true'
               and made.requested_by_user_id = ${person} and made.undone_at is null)`,
          ),
        ),
      ),
    ),
  );

const missing = () =>
  new NotFoundError(
    "No skill of yours matches. Only the person who owns a personal skill or created a team skill can change its audience.",
  );

/** Check ownership before asking, and check again under the lock when acting on the answer. */
export async function requireOwnSkill(db: Database, orgId: string, person: string, reference: string) {
  await requirePermission(db, person, orgId, "read");
  const ref = reference.trim();
  const [row, other] = await db
    .select({ id: skills.id, name: skills.name, title: skills.title, version: skills.version })
    .from(skills)
    .where(
      and(
        ownedSkill(orgId, person),
        or(eq(skills.slug, ref.toLowerCase()), eq(skills.title, ref), sql`${skills.id}::text = ${ref}`),
      ),
    )
    .limit(2);
  if (!row) throw missing();
  if (other) throw new ConflictError("More than one skill of yours matches. Ask for the skill's link and use its id.");
  return row;
}

/**
 * Moving the same skill keeps its id and file references. Its new audience starts with this version,
 * never with earlier uses, text, diffs or pending updates. A team skill without a known creator belongs to the
 * workspace: editing its agent or managing the workspace doesn't make it the requester's.
 */
export async function changeSkillScope(
  ctx: ToolContext,
  person: string,
  expected: { id: string; version: number },
  scope: SkillScope,
  askedAt?: Date,
) {
  const { orgId } = ctx;
  const owner = scope === "personal" ? person : null;
  try {
    return await ctx.db.transaction(async (tx) => {
      const db = tx as unknown as Database;
      await requirePermission(db, person, orgId, "read");
      const [s] = await db
        .select()
        .from(skills)
        .where(and(ownedSkill(orgId, person), eq(skills.id, expected.id)))
        .for("update");
      if (!s) throw missing();
      if (s.ownerUserId === owner) return { skill: s, changed: false };
      if (s.version !== expected.version || (askedAt && s.updatedAt > askedAt))
        throw new ConflictError(
          "The skill changed after the question. Nothing moved. Have the author review the new version first.",
        );
      if (!owner && looksLikeSecret(`${s.description}\n${s.body}`))
        throw new ForbiddenError("Remove the credential from this skill before sharing it.");
      // Editors open before this move must not publish a draft to a different audience.
      const version = s.version + 1;
      const now = new Date();
      const [skill] = await db
        .update(skills)
        .set({
          ownerUserId: owner,
          createdByUserId: person,
          version,
          scopeVersion: version,
          scopeChangedAt: now,
          updatedAt: now,
          useCount: 0,
          lastUsedAt: null,
          defaultForNewAgents: false,
          lastUpdate: null,
          pendingUpdate: null,
          linkBase: null,
          autoUpdate: false,
          autoUpdateUserId: null,
          updateError: null,
          ...(s.sourceVia
            ? { source: "manual", sourceUrl: null, sourceVia: null, sourceHash: null, sourceByFolder: false }
            : {}),
          // A generated summary may quote an earlier body even when the description hasn't changed.
          title: s.titleByPerson ? s.title : null,
          summary: null,
          icon: null,
          describedHash: null,
        })
        .where(and(eq(skills.orgId, orgId), eq(skills.id, s.id)))
        .returning();
      if (!skill) throw new NotFoundError("Skill not found");
      // The previous version is no longer readable. Keep the existing rows so a move never bills another upload.
      await db
        .update(skillFiles)
        .set({ version })
        .where(and(eq(skillFiles.orgId, orgId), eq(skillFiles.skillId, s.id), eq(skillFiles.version, s.version)));
      // A personal assignment can never become a way to add instructions to someone else's agent.
      await db.execute(sql`update agent_skills a set enabled = false
        where a.org_id = ${orgId} and a.skill_id = ${s.id} and a.enabled
        and not exists (select 1 from agents ag where ag.id = a.agent_id and ag.org_id = a.org_id
          and ${editsAgentSql("ag", sql`${person}::text`)})`);
      await queueSkillDescribe(db, orgId, s.id);
      await recordAudit(db, {
        orgId,
        actor: { type: "agent", id: ctx.agentId },
        action: "skill.scope_changed",
        target: { type: "skill", id: s.id },
        onBehalfOfUserId: person,
        runId: ctx.runId,
        channelId: ctx.channelId,
        details: { name: s.name, scope, version },
      });
      await recordAgentActions(db, ctx, [
        {
          kind: "skill.scope_changed",
          target: { type: "skill", id: s.id, title: s.name },
          params: { name: s.name, scope },
          // A later request can change it again. Generic Undo is also available to other people's agent admins.
          final: true,
        },
      ]);
      return { skill, changed: true };
    });
  } catch (error) {
    // The partial unique indexes also protect a removed name and a destination created concurrently.
    if (isUniqueViolation(error))
      throw new ConflictError("A skill already has this name in that library. Nothing was changed.");
    throw error;
  }
}
