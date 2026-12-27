import { and, arrayContained, asc, type Database, desc, eq, inArray, isNull, ne, or, schema } from "@agenteschat/db";
import { serverText } from "@agenteschat/i18n";
import { EXPORT_BUNDLE_FILE } from "@agenteschat/tokens/files";
import type { ArtifactDeps } from "./artifacts";
import { managesAgent } from "./audience";
import { openDrive } from "./drive-zip";
import { type BundleRoutine, type BundleRule, IMPORT_LIMITS, type MigrationBundle, NOTE_KINDS } from "./imports";
import { requireActiveMembership, requirePermission } from "./organizations";
import { personLocale } from "./requester";
import { RIGHT_HAND } from "./right-hand";
import { WEBHOOK_EVENT } from "./routine-hooks";
import type { RoutineTarget } from "./routines";
import { wikiPageVisibleSql } from "./wiki-links";
import { type ZipStreamEntry, zipPaths } from "./zip";

const {
  organizations,
  agentGroups,
  agents,
  skills,
  skillFiles,
  agentSkills,
  channels,
  channelMembers,
  routines,
  contextItems,
  wikiPages,
} = schema;

/** A stored skill as a `SKILL.md`: name, description and the rest of its frontmatter, then the body. */
export function skillMarkdown(s: {
  name: string;
  description: string;
  body: string;
  metadata: Record<string, unknown>;
}) {
  const frontmatter = Bun.YAML.stringify({ name: s.name, description: s.description, ...s.metadata }, null, 2);
  return `---\n${frontmatter.trimEnd()}\n---\n\n${s.body}\n`;
}

type RoutineRow = typeof routines.$inferSelect;

/** Why a routine stays behind, in the bundle's `leftOut`. */
type RoutineLeftOut =
  | "private_or_archived_channel"
  | "reminder"
  | "widget"
  | "drive_file"
  | "mail_trigger"
  | "webhook_trigger"
  | "event_trigger"
  | "no_schedule";

/**
 * A routine as the bundle carries it, or why it can't move. One asked in a DM (or that posts in the person's DM)
 * posts in the importer's DM with its agent; one asked in a thread of a public channel that comes posts in that
 * channel. A private channel stays (an import would show what it is about), and so do triggers that need this
 * workspace's own mailbox, address or connected app.
 */
function bundleRoutine(r: RoutineRow, publicChannels: Set<string>, dms: Set<string>): BundleRoutine | RoutineLeftOut {
  const target = r.target as unknown as RoutineTarget;
  if (target.type === "widget") return "widget";
  if (target.type === "artifact") return "drive_file";
  if (target.type === "conversation" && target.reminder) return "reminder";
  const channel =
    target.type === "dm" || (target.type === "conversation" && dms.has(target.channelId))
      ? null
      : publicChannels.has(target.channelId)
        ? target.channelId
        : undefined;
  if (channel === undefined) return "private_or_archived_channel";
  if (r.triggerType === "event") {
    return r.event === "email.received"
      ? "mail_trigger"
      : r.event === WEBHOOK_EVENT
        ? "webhook_trigger"
        : "event_trigger";
  }
  const trigger =
    r.triggerType === "schedule"
      ? r.rule
        ? { rule: r.rule as unknown as BundleRule }
        : r.cron
          ? { cron: r.cron, timezone: r.timezone }
          : null
      : r.triggerType === "once" && r.nextRunAt
        ? { at: r.nextRunAt.toISOString() }
        : null;
  if (!trigger) return "no_schedule";
  return {
    key: r.id,
    name: r.name,
    agent: r.agentId,
    prompt: r.prompt,
    channel,
    trigger,
    ...(r.active ? {} : { paused: true }),
  };
}

/**
 * This workspace as a migration bundle (ADR 0055; `GET …/export`, admins),
 * importable into another one (self-host ↔ Cloud) through `applyImport`.
 * Keys are our ids. Agents with their look, their department's name and the skills they have on,
 * only the ones the person manages (`managesAgent`: owners and administrators
 * every one, ADR 0085 addendum of 2026-11-17), so a private agent's
 * instructions never leave with who merely holds "Editar qualquer agente";
 * the right hand too, marked (an import lands what it brings on that
 * workspace's own, ADR 0137); skills as `SKILL.md` (their other files are
 * listed as left out); public channels with their agents; scheduled routines,
 * each one that stays listed with why;
 * verified, undisputed memory everyone here can see, up to the import limit, most relevant
 * first. Never credentials, connections or their tokens, computers, runs,
 * usage, audit or messages.
 */
export async function exportBundle(db: Database, actorId: string, orgId: string): Promise<MigrationBundle> {
  const membership = await requirePermission(db, actorId, orgId, "manage_agents");
  const [org] = await db.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, orgId));
  const [allAgents, skillRows, channelRows, departments] = await Promise.all([
    db
      .select()
      .from(agents)
      .where(and(eq(agents.orgId, orgId), isNull(agents.archivedAt)))
      .orderBy(asc(agents.createdAt)),
    db
      .select()
      .from(skills)
      // Personal skills are their people's: they stay, as private channels do.
      .where(and(eq(skills.orgId, orgId), isNull(skills.deletedAt), isNull(skills.ownerUserId)))
      .orderBy(asc(skills.createdAt)),
    // Private channels stay: an import would make them public, with what they're about.
    db
      .select({ id: channels.id, name: channels.name, topic: channels.topic })
      .from(channels)
      .where(
        and(
          eq(channels.orgId, orgId),
          eq(channels.kind, "channel"),
          eq(channels.visibility, "public"),
          isNull(channels.archivedAt),
        ),
      )
      .orderBy(asc(channels.createdAt)),
    db.select({ id: agentGroups.id, name: agentGroups.name }).from(agentGroups).where(eq(agentGroups.orgId, orgId)),
  ]);
  const departmentOf = new Map(departments.map((d) => [d.id, d.name]));
  const agentRows = allAgents.filter((a) => managesAgent(a, actorId, membership));
  const agentIds = agentRows.map((a) => a.id);
  const skillIds = skillRows.map((s) => s.id);
  const channelIds = new Set(channelRows.map((c) => c.id));
  const [skillsOn, files, members, routineRows, noteRows] = await Promise.all([
    agentIds.length > 0 && skillIds.length > 0
      ? db
          .select({ agentId: agentSkills.agentId, skillId: agentSkills.skillId })
          .from(agentSkills)
          .where(
            and(
              eq(agentSkills.orgId, orgId),
              eq(agentSkills.enabled, true),
              inArray(agentSkills.agentId, agentIds),
              inArray(agentSkills.skillId, skillIds),
            ),
          )
      : [],
    skillIds.length > 0
      ? db
          .select({ skillId: skillFiles.skillId, version: skillFiles.version, path: skillFiles.path })
          .from(skillFiles)
          .where(
            and(eq(skillFiles.orgId, orgId), inArray(skillFiles.skillId, skillIds), ne(skillFiles.status, "ignored")),
          )
      : [],
    agentIds.length > 0 && channelIds.size > 0
      ? db
          .select({
            channelId: channelMembers.channelId,
            agentId: channelMembers.agentId,
            autoReply: channelMembers.autoReply,
          })
          .from(channelMembers)
          .where(
            and(
              eq(channelMembers.orgId, orgId),
              inArray(channelMembers.channelId, [...channelIds]),
              inArray(channelMembers.agentId, agentIds),
            ),
          )
          .orderBy(asc(channelMembers.createdAt))
      : [],
    agentIds.length > 0
      ? db
          .select()
          .from(routines)
          .where(and(eq(routines.orgId, orgId), isNull(routines.deletedAt), inArray(routines.agentId, agentIds)))
          .orderBy(asc(routines.createdAt))
      : [],
    // What a person would stand behind: kept, verified, undisputed knowledge (an import stores it as theirs).
    // Learned in a private channel or a DM, it stays: the other workspace would show it to everyone.
    db
      .select({
        id: contextItems.id,
        agentId: contextItems.agentId,
        kind: contextItems.kind,
        title: contextItems.title,
        content: contextItems.content,
      })
      .from(contextItems)
      .where(
        and(
          eq(contextItems.orgId, orgId),
          eq(contextItems.status, "active"),
          eq(contextItems.trust, "high"),
          eq(contextItems.verified, true),
          eq(contextItems.disputed, false),
          inArray(contextItems.kind, [...NOTE_KINDS]),
          inArray(contextItems.scopeType, ["org", "agent"]),
          agentIds.length > 0
            ? or(isNull(contextItems.agentId), inArray(contextItems.agentId, agentIds))
            : isNull(contextItems.agentId),
          arrayContained(contextItems.channelIds, [...channelIds]),
        ),
      )
      .orderBy(desc(contextItems.pinned), desc(contextItems.relevance), desc(contextItems.updatedAt))
      .limit(IMPORT_LIMITS.notes),
  ]);

  const asked = routineRows.flatMap((r) => {
    const target = r.target as unknown as RoutineTarget;
    return target.type === "conversation" ? [target.channelId] : [];
  });
  const dms =
    asked.length > 0
      ? await db
          .select({ id: channels.id })
          .from(channels)
          .where(and(eq(channels.orgId, orgId), eq(channels.kind, "dm"), inArray(channels.id, asked)))
      : [];
  const dmIds = new Set(dms.map((c) => c.id));
  const leftOut: MigrationBundle["leftOut"] = [];
  const bundleRoutines: BundleRoutine[] = [];
  for (const r of routineRows) {
    const entry = bundleRoutine(r, channelIds, dmIds);
    if (typeof entry !== "string") bundleRoutines.push(entry);
    // A paused or finished one-off has no moment left to bring.
    else if (r.triggerType !== "once") leftOut.push({ kind: "routine", label: r.name, reason: entry });
  }
  const versionOf = new Map(skillRows.map((s) => [s.id, s.version]));
  const nameOf = new Map(skillRows.map((s) => [s.id, s.name]));
  for (const f of files) {
    if (versionOf.get(f.skillId) === f.version)
      leftOut.push({
        kind: "file",
        label: `${nameOf.get(f.skillId)}/${f.path}`.slice(0, 500),
        reason: "skill_file",
      });
  }
  return {
    format: "agenteschat.bundle",
    version: 1,
    source: { app: "agenteschat", ref: orgId, name: org?.name ?? "", files: [] },
    agents: agentRows.map((a) => ({
      key: a.id,
      ...(a.builtin === RIGHT_HAND ? { builtin: RIGHT_HAND } : {}),
      name: a.name,
      handle: a.handle,
      role: a.role,
      instructions: a.instructions,
      model: a.model,
      appearance: a.appearance ?? {},
      skills: skillsOn.filter((s) => s.agentId === a.id).map((s) => s.skillId),
      ...(a.groupId ? { department: departmentOf.get(a.groupId) } : {}),
    })),
    skills: skillRows.map((s) => ({ key: s.id, markdown: skillMarkdown(s) })),
    channels: channelRows.map((c) => ({
      key: c.id,
      name: c.name,
      topic: c.topic,
      agents: members
        .filter((m) => m.channelId === c.id && m.agentId !== null)
        .map((m) => ({ key: m.agentId as string, autoReply: m.autoReply })),
    })),
    routines: bundleRoutines,
    notes: noteRows.map((n) => ({
      key: n.id,
      agent: n.agentId,
      kind: n.kind as MigrationBundle["notes"][number]["kind"],
      title: n.title,
      content: n.content,
    })),
    todo: [],
    leftOut,
  };
}

/**
 * The workspace's export with its wiki and its Drive (ADR 0055; `GET …/export/zip`): `exportBundle`'s JSON, which an
 * import reads, each wiki page as Markdown and each file as it downloads alone, in their folders. Only what everyone in
 * the workspace sees: a page or a file limited to some people stays, the pages listed in `leftOut`. Each entry is read,
 * and checked again, as the archive reaches it. A file whose bytes can't be had is named in `missing-files.txt`.
 */
export async function exportEntries(deps: ArtifactDeps, actorId: string, orgId: string) {
  const { db } = deps;
  const bundle = await exportBundle(db, actorId, orgId);
  const pages = (restricted: boolean) =>
    and(eq(wikiPages.orgId, orgId), isNull(wikiPages.deletedAt), eq(wikiPages.restricted, restricted));
  const limited = await db
    .select({ title: wikiPages.title, folder: wikiPages.folder })
    .from(wikiPages)
    .where(and(pages(true), wikiPageVisibleSql(actorId)))
    .orderBy(asc(wikiPages.id));
  for (const p of limited) {
    bundle.leftOut.push({ kind: "page", label: p.folder ? `${p.folder}/${p.title}` : p.title, reason: "limited_page" });
  }

  return (async function* (): AsyncGenerator<ZipStreamEntry> {
    const encoder = new TextEncoder();
    yield { path: EXPORT_BUNDLE_FILE, data: encoder.encode(JSON.stringify(bundle)) };

    const place = zipPaths();
    const folders = new Map([["", "wiki/"]]);
    const folderOf = (folder: string): string => {
      const known = folders.get(folder);
      if (known) return known;
      const cut = folder.lastIndexOf("/");
      const path = `${place(folderOf(folder.slice(0, Math.max(cut, 0))), folder.slice(cut + 1))}/`;
      folders.set(folder, path);
      return path;
    };
    const ids = await db.select({ id: wikiPages.id }).from(wikiPages).where(pages(false)).orderBy(asc(wikiPages.id));
    for (const { id } of ids) {
      await requireActiveMembership(db, actorId, orgId);
      const [page] = await db
        .select()
        .from(wikiPages)
        .where(and(eq(wikiPages.id, id), pages(false)));
      if (!page) continue;
      yield {
        // The title, not the slug: the wiki's own Markdown import names a page after its file.
        path: place(folderOf(page.folder), page.title, ".md"),
        data: encoder.encode(page.body),
        modified: page.updatedAt,
      };
    }

    const missing = yield* openDrive(deps, actorId, orgId, place, "drive");
    if (missing.length > 0) {
      const lead = serverText(await personLocale(db, actorId), "settings.import.missingFiles");
      yield { path: "missing-files.txt", data: encoder.encode(`${[lead, "", ...missing].join("\n")}\n`) };
    }
  })();
}
