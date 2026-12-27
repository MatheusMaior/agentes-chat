import { type BlobStore, holdEvents, type PubSub } from "@agenteschat/adapters";
import { and, type Database, eq, isNull, schema, sql } from "@agenteschat/db";
import { type PackageCard, type PackageChoices, renameMentions } from "@agenteschat/tokens/agent-package";
import { PackageProblem, packageSchedule, readAgentPackage } from "./agent-package-format";
import { createAgent, freeHandle, NEW_AGENT_DEFAULTS, takenHandles } from "./agents";
import { type ArtifactDeps, artifactFile } from "./artifacts";
import { recordAudit } from "./audit";
import { requireChannelAccess } from "./channels";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "./errors";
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

const wrongChoice = () => new ValidationError("The choices don't match the package", "agent_package.choices");

/**
 * The package as its sender chose to install it (ADR 0301, addendum of 2026-12-17): the agents that come, named as
 * edited and with the @ the review showed (the next free one when someone took it here since), and every item left
 * out gone. An agent left out takes its routines with it and leaves its tasks with no one on them, and the board takes
 * its tasks. The @ of an agent whose handle changed moves to its new one in the package's own texts, never in words
 * the sender wrote.
 */
function choose(parsed: Prepared, choices: PackageChoices, taken: Set<string>) {
  const { details, bundles } = parsed;
  const skip = new Set(choices.skip);
  const edits = choices.edits ?? {};
  const packaged = new Set(details.agents.map((agent) => agent.handle));
  if ([...skip, ...Object.keys(edits)].some((handle) => !packaged.has(handle))) throw wrongChoice();
  const leftOut = (places: number[] | undefined, length: number) => {
    if (places?.some((place) => place >= length)) throw wrongChoice();
    return new Set(places);
  };
  const skills = leftOut(choices.skills, bundles.length);
  const pages = leftOut(choices.pages, details.wiki.length);
  const tasks = leftOut(choices.tasks, details.board?.tasks.length ?? 0);
  const routines = leftOut(choices.routines, details.routines.length);
  const used = new Set(taken);
  const coming = details.agents.flatMap((agent) => {
    if (skip.has(agent.handle)) return [];
    const edit = edits[agent.handle] ?? {};
    const wanted = edit.handle ?? agent.handle;
    const handle = used.has(wanted) ? freeHandle(wanted, used) : wanted;
    used.add(handle);
    return [{ agent, edit, handle }];
  });
  if (!coming.length) throw new ValidationError("Choose at least one agent", "agent_package.choices");
  /** Package handle → the handle it gets, for each agent that comes. */
  const handles = new Map(coming.map(({ agent, handle }) => [agent.handle, handle]));
  const renames = new Map([...handles].filter(([from, to]) => from !== to));
  const text = (value: string) => renameMentions(value, renames);
  const kept = bundles.flatMap((bundle, i) =>
    skills.has(i)
      ? []
      : [
          {
            ...bundle,
            description: text(bundle.description),
            body: text(bundle.body),
            scripts: details.skills[i]?.files.filter((file) => file.script).length ?? 0,
          },
        ],
  );
  const keptNames = new Set(kept.map((bundle) => bundle.name));
  const board = details.board && !choices.noBoard ? details.board : undefined;
  return {
    handles,
    audience: choices.audience,
    /** In the package's order, keyed by their package handle (`from`): what routines, tasks and requests name. */
    agents: coming.map(({ agent, edit, handle }) => ({
      from: agent.handle,
      name: edit.name ?? agent.name,
      handle,
      role: edit.role ?? agent.role,
      instructions: edit.instructions ?? text(agent.instructions),
      appearance: agent.appearance,
      skills: agent.skills.filter((name) => keptNames.has(name)),
    })),
    bundles: kept,
    wiki: details.wiki.flatMap((page, i) => (pages.has(i) ? [] : [{ ...page, body: text(page.body) }])),
    board: board && {
      ...board,
      tasks: board.tasks.flatMap((task, i) =>
        tasks.has(i)
          ? []
          : [
              {
                ...task,
                title: text(task.title),
                description: text(task.description),
                agent: task.agent && handles.has(task.agent) ? task.agent : undefined,
              },
            ],
      ),
    },
    routines: details.routines.flatMap((routine, i) =>
      routines.has(i) || !handles.has(routine.agent) ? [] : [{ ...routine, prompt: text(routine.prompt) }],
    ),
  };
}
type Chosen = ReturnType<typeof choose>;

/**
 * The card once the package is in: a receipt of what was installed, as both apps draw it. Its agents as they were
 * made, in the package's order with their ids (`agentIds`), and the connections, plugins and routines asked for by the
 * ones that came, by their new @.
 */
function installedCard(card: PackageCard, chosen: Chosen, agentIds: string[]): PackageCard {
  const { mcps, plugins, ...rest } = card;
  const coming = (handle: string) => chosen.handles.get(handle);
  const asked = (mcps ?? []).flatMap((request) => {
    const agents = request.agents.flatMap((handle) => coming(handle) ?? []);
    return agents.length ? [{ ...request, agents }] : [];
  });
  const wanted = (plugins ?? []).flatMap((request) => {
    const agent = coming(request.agent);
    return agent ? [{ ...request, agent }] : [];
  });
  return {
    ...rest,
    state: "installed",
    agents: chosen.agents.map(({ name, handle, role, appearance, skills }) => ({
      name,
      handle,
      role,
      appearance,
      skills,
    })),
    ...(asked.length ? { mcps: asked } : {}),
    ...(wanted.length ? { plugins: wanted } : {}),
    schedules: chosen.routines.map(({ name, agent, time, timezone, weekdays }) => ({
      name,
      agent: coming(agent) ?? agent,
      time,
      timezone,
      weekdays,
    })),
    totals: {
      skills: chosen.bundles.length,
      pages: chosen.wiki.length,
      columns: chosen.board?.columns.length ?? 0,
      tasks: chosen.board?.tasks.length ?? 0,
      routines: chosen.routines.length,
      scripts: chosen.bundles.reduce((sum, bundle) => sum + bundle.scripts, 0),
    },
    agentIds,
  };
}

/** All writes run under the sender's normal permissions. Imported instructions can neither pick credentials
 * nor acquire connections. A routine acts on behalf of its creator and reports only to their DM. */
async function install(deps: PackageDeps, userId: string, orgId: string, via: string, chosen: Chosen) {
  const { db, pubsub } = deps;
  const actor = { type: "person" as const, userId };
  await requirePermission(db, userId, orgId, "create_agents");
  if (chosen.bundles.length) await requirePermission(db, userId, orgId, "manage_agents");
  if (chosen.wiki.length) await requirePermission(db, userId, orgId, "edit_wiki");
  const made = new Map<string, string>();
  for (const { from, skills: _, ...agent } of chosen.agents) {
    const input = { ...agent, ...(chosen.audience ? { audience: chosen.audience } : {}) };
    const row = await createAgent(db, userId, orgId, input, NEW_AGENT_DEFAULTS, {
      via,
      pubsub,
      fromPackage: true,
      asksAlways: true,
    });
    made.set(from, row.id);
  }
  for (const page of chosen.wiki) await createWikiPage(deps, actor, orgId, page);
  if (chosen.board) {
    const { name, columns, tasks } = chosen.board;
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
  for (const routine of chosen.routines) {
    await createRoutine(deps, userId, orgId, {
      agentId: lookup(made, routine.agent),
      name: routine.name,
      prompt: routine.prompt,
      trigger: { type: "schedule", rule: packageSchedule(routine) },
      target: { type: "dm" },
    });
  }
  const skills = new Map<string, string>();
  for (const { scripts: _, ...bundle } of chosen.bundles) {
    const row = await saveSkill(deps, userId, orgId, { ...bundle, source: "upload", createOnly: true });
    skills.set(bundle.name, row.id);
  }
  for (const agent of chosen.agents) {
    if (agent.skills.length)
      await setAgentSkills(
        db,
        userId,
        orgId,
        lookup(made, agent.from),
        agent.skills.map((name) => ({ skillId: lookup(skills, name), enabled: true })),
      );
  }
  return [...made.values()];
}

/** Re-read the approved bytes and lock the card and source. A double click can commit only once. Events wait
 * for commit. A failed transaction removes only the new, version-one skill objects it wrote. `choices`: what the
 * sender left out and changed in the review, all of it as the package came when there are none. */
export async function decideAgentPackage(
  deps: PackageDeps,
  userId: string,
  orgId: string,
  messageId: string,
  decision: "install" | "decline",
  digest: string,
  choices: PackageChoices = {},
) {
  const current = await packageMessage(deps.db, userId, orgId, messageId);
  if (current.card.digest !== digest) throw changed();
  const parsed = decision === "install" ? await readForReview(deps, userId, orgId, current.card) : null;
  const events = holdEvents(deps.pubsub);
  const location = parsed?.bundles.some((_, i) => !choices.skills?.includes(i)) ? await deps.blobs.forOrg(orgId) : null;
  const pending: Promise<void>[] = [];
  const written: string[] = [];
  const store: BlobStore | null = location
    ? {
        kind: location.store.kind,
        signedUrl: location.store.signedUrl.bind(location.store),
        parts: location.store.parts,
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
      let next: PackageCard = { ...card, state: "declined" };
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
        const chosen = choose(parsed, choices, await takenHandles(db, orgId));
        const agentIds = await install({ db, blobs, pubsub: events.pubsub }, userId, orgId, via, chosen);
        next = installedCard(card, chosen, agentIds);
      }
      await tx
        .update(messages)
        .set({ meta: { ...msg.meta, actionCard: next } })
        .where(and(eq(messages.id, msg.id), eq(messages.orgId, orgId)));
      await recordAudit(tx, {
        orgId,
        actor: { type: "person", id: userId },
        action: parsed ? "agent_package.installed" : "agent_package.declined",
        target: { type: "message", id: messageId },
        details: { digest, agentIds: next.agentIds, via, ...next.totals },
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
