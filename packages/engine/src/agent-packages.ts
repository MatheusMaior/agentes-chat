import { type BlobStore, holdEvents, type PubSub } from "@agenteschat/adapters";
import { and, type Database, eq, isNull, schema, sql } from "@agenteschat/db";
import type { PackageCard } from "@agenteschat/tokens/agent-package";
import { PackageProblem, packageSchedule, readAgentPackage } from "./agent-package-format";
import { createAgent, NEW_AGENT_DEFAULTS } from "./agents";
import { type ArtifactDeps, artifactFile } from "./artifacts";
import { recordAudit } from "./audit";
import { requireChannelAccess } from "./channels";
import { ConflictError, ForbiddenError, NotFoundError } from "./errors";
import { publishChannelEvent } from "./events";
import { createIssueColumn, listIssueColumns } from "./issue-columns";
import { createIssueProject } from "./issue-projects";
import { createIssue } from "./issues";
import { can, requirePermission } from "./organizations";
import { readsAlone, rightHandId } from "./right-hand";
import { createRoutine } from "./routines";
import { saveSkill, setAgentSkills } from "./skills";
import { createWikiPage } from "./wiki";

const { messages, artifacts, agents, channelMembers } = schema;
type PackageDeps = ArtifactDeps & { pubsub: PubSub };
type FileRef = { id: string; version: number; name?: string };
type Prepared = ReturnType<typeof readAgentPackage>;
type Pickup = { agentId: string; card: Omit<PackageCard, "sourceMessageId"> };
const changed = () => new ConflictError("The package changed. Send it to Lodi again.", "agent_package.changed");

/** Only a file the person actually attached in their own conversation with Lodi is an install request.
 * Sending any other ZIP, pasting a file name or mentioning an attachment never triggers it. */
export async function pickUpPackage(
  deps: ArtifactDeps,
  userId: string,
  orgId: string,
  channelId: string,
  files: FileRef[],
  isDm: boolean,
  mentions: string[],
): Promise<Pickup | null> {
  const packages = files.filter((f) => f.name?.toLowerCase().endsWith(".agentes"));
  const packageFile = packages[0];
  if (!packageFile) return null;
  const agentId = await rightHandId(deps.db, orgId);
  if (!agentId) return null;
  if (isDm) {
    if (!(await readsAlone(deps.db, channelId, userId, agentId))) return null;
    const [participant] = await deps.db
      .select({ id: channelMembers.id })
      .from(channelMembers)
      .where(
        and(
          eq(channelMembers.orgId, orgId),
          eq(channelMembers.channelId, channelId),
          eq(channelMembers.agentId, agentId),
        ),
      );
    if (!participant) return null;
  } else {
    const [lodi] = await deps.db
      .select({ handle: agents.handle })
      .from(agents)
      .where(and(eq(agents.id, agentId), eq(agents.orgId, orgId)));
    if (!lodi || !mentions.includes(lodi.handle)) return null;
  }
  const { id: fileId, version } = packageFile;
  const common = { kind: "agent_package" as const, forUserId: userId, fileId, version };
  try {
    if (packages.length !== 1) throw new PackageProblem("multiple");
    const { body } = await artifactFile(deps, userId, orgId, fileId, { version });
    const { digest, summary } = readAgentPackage(body);
    return { agentId, card: { ...common, ...summary, digest, state: "pending" } };
  } catch (error) {
    if (!(error instanceof PackageProblem)) throw error;
    return {
      agentId,
      card: {
        ...common,
        state: "invalid",
        name: packageFile.name ?? ".agentes",
        digest: "",
        description: "",
        agents: [],
        schedules: [],
        totals: { skills: 0, pages: 0, columns: 0, tasks: 0, routines: 0, scripts: 0 },
        problem: error.problem,
      },
    };
  }
}

/** Lodi's card of a package, for the person it was sent for, in a conversation they still read. */
async function packageCardOf(db: Database, userId: string, orgId: string, id: string, lock = false) {
  const lookup = db
    .select()
    .from(messages)
    .where(and(eq(messages.orgId, orgId), eq(messages.id, id), isNull(messages.deletedAt)));
  const [msg] = await (lock ? lookup.for("update") : lookup);
  const card = msg?.meta?.actionCard as PackageCard | undefined;
  if (
    msg?.authorType !== "agent" ||
    !msg.authorAgentId ||
    card?.kind !== "agent_package" ||
    card.forUserId !== userId ||
    msg.authorAgentId !== (await rightHandId(db, orgId))
  )
    throw new NotFoundError();
  const { membership } = await requireChannelAccess(db, userId, orgId, msg.channelId);
  return { msg, card, membership, via: msg.authorAgentId };
}

async function packageMessage(db: Database, userId: string, orgId: string, id: string, lock = false) {
  const { msg, card, membership, via } = await packageCardOf(db, userId, orgId, id, lock);
  if (!can(membership, "post") || !can(membership, "talk_to_agents")) throw new ForbiddenError();
  if (card.state !== "pending") throw new ConflictError("This package is already closed", "agent_package.closed");
  return { msg, card, via };
}

/**
 * The card of a package this person installed, for what it offers once installed: its plugins (`package-plugins.ts`).
 * Its agents are the receipt's, by handle in manifest order (`agentIds`).
 */
export async function installedPackageCard(db: Database, userId: string, orgId: string, messageId: string) {
  const { card } = await packageCardOf(db, userId, orgId, messageId);
  if (card.state !== "installed") throw new ConflictError("Install the package first", "agent_package.not_installed");
  return card;
}

async function readForReview(deps: ArtifactDeps, userId: string, orgId: string, card: PackageCard) {
  const { body, filename } = await artifactFile(deps, userId, orgId, card.fileId, { version: card.version });
  if (!filename.toLowerCase().endsWith(".agentes")) throw changed();
  const parsed = readAgentPackage(body);
  if (parsed.digest !== card.digest) throw changed();
  return parsed;
}

export async function reviewAgentPackage(deps: ArtifactDeps, userId: string, orgId: string, messageId: string) {
  const { card } = await packageMessage(deps.db, userId, orgId, messageId);
  return (await readForReview(deps, userId, orgId, card)).details;
}

function lookup(map: Map<string, string>, name: string) {
  const id = map.get(name);
  if (!id) throw changed();
  return id;
}

/** All writes run under the sender's normal permissions. Imported instructions can neither pick credentials
 * nor acquire connections. A routine acts on behalf of its creator and reports only to their DM. */
async function install(deps: PackageDeps, userId: string, orgId: string, via: string, parsed: Prepared) {
  const { db, pubsub } = deps;
  const { details, bundles } = parsed;
  const actor = { type: "person" as const, userId };
  await requirePermission(db, userId, orgId, "create_agents");
  if (bundles.length) await requirePermission(db, userId, orgId, "manage_agents");
  if (details.wiki.length) await requirePermission(db, userId, orgId, "edit_wiki");
  const made = new Map<string, string>();
  for (const { skills: _, ...agent } of details.agents) {
    const row = await createAgent(db, userId, orgId, agent, NEW_AGENT_DEFAULTS, {
      via,
      pubsub,
      fromPackage: true,
      asksAlways: true,
    });
    made.set(agent.handle, row.id);
  }
  for (const page of details.wiki) await createWikiPage(deps, actor, orgId, page);
  if (details.board) {
    const { name, columns, tasks } = details.board;
    const project = await createIssueProject(deps, userId, orgId, { name });
    const ids = new Map<string, string>();
    const known = await listIssueColumns(db, userId, orgId);
    for (const column of columns) {
      if (known.some((c) => c.name?.toLowerCase() === column.name.toLowerCase()))
        throw new ConflictError("A column already has that name", "agent_package.column", { name: column.name });
      const next = await createIssueColumn(deps, userId, orgId, column);
      const created = next.find((c) => c.stage === column.stage && c.name === column.name);
      if (!created) throw changed();
      ids.set(column.name, created.id);
    }
    for (const task of tasks) {
      await createIssue(deps, actor, orgId, {
        title: task.title,
        description: task.description,
        projectId: project.id,
        columnId: lookup(ids, task.column),
        assignees: task.agent ? [{ type: "agent", id: lookup(made, task.agent) }] : [],
      });
    }
  }
  for (const routine of details.routines) {
    await createRoutine(deps, userId, orgId, {
      agentId: lookup(made, routine.agent),
      name: routine.name,
      prompt: routine.prompt,
      trigger: { type: "schedule", rule: packageSchedule(routine) },
      target: { type: "dm" },
    });
  }
  const skills = new Map<string, string>();
  for (const bundle of bundles) {
    const row = await saveSkill(deps, userId, orgId, { ...bundle, source: "upload", createOnly: true });
    skills.set(bundle.name, row.id);
  }
  for (const agent of details.agents) {
    if (agent.skills.length)
      await setAgentSkills(
        db,
        userId,
        orgId,
        lookup(made, agent.handle),
        agent.skills.map((name) => ({ skillId: lookup(skills, name), enabled: true })),
      );
  }
  return [...made.values()];
}

/** Re-read the approved bytes and lock the card and source. A double click can commit only once. Events wait
 * for commit. A failed transaction removes only the new, version-one skill objects it wrote. */
export async function decideAgentPackage(
  deps: PackageDeps,
  userId: string,
  orgId: string,
  messageId: string,
  decision: "install" | "decline",
  digest: string,
) {
  const current = await packageMessage(deps.db, userId, orgId, messageId);
  if (current.card.digest !== digest) throw changed();
  const parsed = decision === "install" ? await readForReview(deps, userId, orgId, current.card) : null;
  const events = holdEvents(deps.pubsub);
  const location = parsed?.bundles.length ? await deps.blobs.forOrg(orgId) : null;
  const pending: Promise<void>[] = [];
  const written: string[] = [];
  const store: BlobStore | null = location
    ? {
        kind: location.store.kind,
        signedUrl: location.store.signedUrl.bind(location.store),
        get: (key) => location.store.get(key),
        delete: (key) => location.store.delete(key),
        list: (prefix, limit) => location.store.list(prefix, limit),
        put: (key, body, options) => {
          const write = location.store.put(key, body, options).then(() => {
            written.push(key);
          });
          pending.push(write);
          return write;
        },
      }
    : null;
  const blobs =
    location && store
      ? { forOrg: async () => ({ ...location, store }), forConfig: deps.blobs.forConfig.bind(deps.blobs) }
      : deps.blobs;
  const result = await deps.db
    .transaction(async (tx) => {
      const db = tx as unknown as Database;
      const { msg, card, via } = await packageMessage(db, userId, orgId, messageId, true);
      if (card.digest !== digest || card.fileId !== current.card.fileId || card.version !== current.card.version)
        throw changed();
      let agentIds: string[] | undefined;
      if (parsed) {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`agent-package:${orgId}`}))`);
        const [source] = await tx
          .select({ meta: messages.meta })
          .from(messages)
          .where(
            and(
              eq(messages.id, card.sourceMessageId),
              eq(messages.orgId, orgId),
              eq(messages.channelId, msg.channelId),
              eq(messages.authorType, "person"),
              eq(messages.authorUserId, userId),
              eq(messages.origin, "app"),
              isNull(messages.deletedAt),
            ),
          )
          .for("share");
        const attached = source?.meta?.artifacts as FileRef[] | undefined;
        if (!attached?.some((a) => a.id === card.fileId && a.version === card.version)) throw changed();
        const [file] = await tx
          .select({ version: artifacts.currentVersion })
          .from(artifacts)
          .where(and(eq(artifacts.id, card.fileId), eq(artifacts.orgId, orgId), isNull(artifacts.deletedAt)))
          .for("share");
        if (file?.version !== card.version) throw changed();
        agentIds = await install({ db, blobs, pubsub: events.pubsub }, userId, orgId, via, parsed);
      }
      const next: PackageCard = { ...card, state: parsed ? "installed" : "declined", agentIds };
      await tx
        .update(messages)
        .set({ meta: { ...msg.meta, actionCard: next } })
        .where(and(eq(messages.id, msg.id), eq(messages.orgId, orgId)));
      await recordAudit(tx, {
        orgId,
        actor: { type: "person", id: userId },
        action: parsed ? "agent_package.installed" : "agent_package.declined",
        target: { type: "message", id: messageId },
        details: { digest, agentIds, via, ...card.totals },
      });
      return { card: next, channelId: msg.channelId, threadId: msg.threadId };
    })
    .catch(async (error) => {
      if (store) {
        await Promise.allSettled(pending);
        await Promise.allSettled(written.map((key) => store.delete(key)));
      }
      throw error;
    });
  await events.flush();
  await publishChannelEvent(deps.pubsub, {
    type: "action_card.updated",
    channelId: result.channelId,
    threadId: result.threadId,
    messageId,
    card: { ...result.card },
  });
  return result;
}
