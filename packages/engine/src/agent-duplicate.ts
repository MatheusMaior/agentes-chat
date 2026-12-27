import { holdEvents, type PubSub } from "@agenteschat/adapters";
import { and, type Database, eq, inArray, isNotNull, isNull, like, notInArray, or, schema } from "@agenteschat/db";
import { everyToolBut, getAgentAccess } from "./access";
import { moveAgentToGroup } from "./agent-groups";
import {
  agentMailFor,
  currentAddress,
  giveAddress,
  givesAddresses,
  holdAgents,
  setAddressWriters,
} from "./agent-mail/addresses";
import { applyAgentSetup, setupBefore } from "./agent-setup";
import { type Agent, createAgent, freeHandle, NEW_AGENT_DEFAULTS, takenHandles } from "./agents";
import { managesAgent, ownsOrManagesAgent } from "./audience";
import { AUTONOMY_DEFAULTS, chosenAutonomy } from "./autonomy-settings";
import { isComputerBrain } from "./brains/types";
import { caches } from "./cache";
import { refusalOf } from "./calls/meeting-invites";
import { activeConnection } from "./connectors/transport";
import { getAgentDatabases, setAgentDatabase } from "./databases/policies";
import { ForbiddenError, NotFoundError } from "./errors";
import { setAgentComputerTarget } from "./machines";
import { getAgentMail, setAgentMail } from "./mail/policies";
import { requirePermission } from "./organizations";
import { setReportsTo } from "./reporting";
import { isRightHand, rightHandPermanent } from "./right-hand";
import { standingRefusal } from "./standing";
import { APPROVALS_LEVELS } from "./tools/run-policy";
import { ALL_TOOLS, grantScopes, toolDenyScope } from "./tools/scopes";
import { orgDefaultAgentBudget } from "./usage";
import { workspaceApprovalsLevel } from "./workspace-approvals";

const { agentPlugins, agentRepositories, agents, agentScopes, agentSkills, connectorConnections, skills } = schema;

/** What the source has and the copier may not give, so the copy goes without: `ai` leaves it on the API. */
export const COPY_LEFT = ["group", "reports_to", "mailbox", "database", "computer", "ai"] as const;
export type CopyLeft = (typeof COPY_LEFT)[number];

/** What a copy takes from the agent's row as it is: nothing here gives it more than whoever creates an agent may. */
const sameSettings = (a: Agent) => ({
  model: a.model,
  credentialId: a.credentialId,
  contextTokens: a.contextTokens,
  brainSpeed: a.brainSpeed,
  brainAccountPinned: a.brainAccountPinned,
  missionCommandApproval: a.missionCommandApproval,
  audienceMode: a.audienceMode,
  audienceUserIds: a.audienceUserIds,
  audienceRoleIds: a.audienceRoleIds,
  consultable: a.consultable,
  editorUserIds: a.editorUserIds,
  editorRoleIds: a.editorRoleIds,
  learnsSkills: a.learnsSkills,
  mediaReplies: a.mediaReplies,
  browserAllowedDomains: a.browserAllowedDomains,
  appearance: a.appearance,
  voiceId: a.voiceId,
  voiceSource: a.voiceSource,
  callLook: a.callLook,
  callPace: a.callPace,
  cameraScene: a.cameraScene,
  shareOffice: a.shareOffice,
});

/**
 * Its budget, brakes and approvals level as the copier may set them. Who manages the agent copies them whole; its owner
 * alone gets nothing looser than a new agent of theirs has, and keeps what is stricter.
 */
async function limitsFor(db: Database, a: Agent, manages: boolean) {
  const own = { approvalsLevel: a.approvalsLevel, approvalsLevelOwn: true };
  const brakes = chosenAutonomy(a.autonomyBrakes);
  if (manages)
    return {
      monthlyBudgetNanoUsd: a.monthlyBudgetNanoUsd,
      autonomyBrakes: brakes,
      ...(a.approvalsLevelOwn ? own : {}),
    };
  const atMost = (key: "maxUnrequested" | "maxPrsPerHour") =>
    brakes[key] === undefined ? {} : { [key]: Math.min(brakes[key], AUTONOMY_DEFAULTS[key]) };
  const asksMore =
    APPROVALS_LEVELS.indexOf(a.approvalsLevel) < APPROVALS_LEVELS.indexOf(await workspaceApprovalsLevel(db, a.orgId));
  const budget = a.monthlyBudgetNanoUsd;
  return {
    monthlyBudgetNanoUsd: budget !== null && budget > (await orgDefaultAgentBudget(db, a.orgId)) ? null : budget,
    autonomyBrakes: { ...brakes, ...atMost("maxUnrequested"), ...atMost("maxPrsPerHour") },
    ...(a.approvalsLevelOwn && asksMore ? own : {}),
  };
}

/**
 * "Duplicar": a new agent with the settings of `agentId` (instructions, AI, skills, apps, repositories, who talks to it),
 * under the first free "<handle>-2". Whoever may create agents and owns or manages it; never the team's right hand.
 * What it lived stays with the source: memories, chats, channels, routines, files, "always approve" rules, and what
 * someone gave to that one agent (Vault items, browser profiles, its own Telegram bot, its own keys). Its email address
 * too: the copy's own is on or off as the source's and answers the same senders. What only a permission or an owner
 * gives (its computer, a plan, a department, its line, a mailbox, a database) goes through the same call as giving it
 * by hand, and stays out of the copy, named in `left`, when that call refuses the copier.
 */
export async function duplicateAgent(
  deps: { db: Database; pubsub?: PubSub },
  actorId: string,
  orgId: string,
  agentId: string,
  input: { name: string },
): Promise<{ agent: Agent; left: CopyLeft[] }> {
  const membership = await requirePermission(deps.db, actorId, orgId, "create_agents");
  const events = holdEvents(deps.pubsub);
  const { pubsub } = events;
  const made = await deps.db.transaction(async (raw) => {
    const db = raw as unknown as Database;
    // The copy's address locks the workspace's email settings and domain, which everything takes before an agent.
    if (agentMailFor(orgId)) await holdAgents(db, orgId, eq(agents.id, agentId));
    // Locked so two copies at once don't pick the same free handle; "no key" leaves its runs' inserts going.
    const [source] = await db
      .select()
      .from(agents)
      .where(and(eq(agents.id, agentId), eq(agents.orgId, orgId), isNull(agents.archivedAt)))
      .for("no key update");
    if (!source) throw new NotFoundError("Agent not found");
    if (isRightHand(source)) throw rightHandPermanent("duplicated");
    if (!ownsOrManagesAgent(source, actorId, membership))
      throw new ForbiddenError("Only the agent's owner or an admin can duplicate it");
    // A copy would walk out of the hold of whoever runs this server.
    if (source.operatorHoldAt) throw (await standingRefusal(db, orgId, agentId)) ?? new ForbiddenError();
    const manages = managesAgent(source, actorId, membership);
    const email = await currentAddress(db, source.id);
    // The copy's is nobody's choice, so it starts off while agents get none by themselves.
    const emailOn = email?.enabled && givesAddresses();
    const copy = await createAgent(
      db,
      actorId,
      orgId,
      {
        name: input.name,
        handle: freeHandle(source.handle, await takenHandles(db, orgId)),
        role: source.role,
        instructions: source.instructions,
        // Another owner, or a role, is for who manages agents: a role's holder gets a copy of their own.
        ...(manages ? { ownerUserId: source.ownerUserId, ownerRoleId: source.ownerRoleId } : {}),
        setup: { role: source.setup?.role ?? null },
        email: email ? emailOn : undefined,
      },
      NEW_AGENT_DEFAULTS,
      { pubsub, noApps: true, copyOf: source.id },
    );
    const mine = eq(agents.id, copy.id);
    await db
      .update(agents)
      .set({ ...sameSettings(source), ...(await limitsFor(db, source, manages)) })
      .where(mine);

    if (email) {
      // Creating an agent hides a failure to give it an address, and the one it got later would answer anyone.
      await giveAddress(db, copy, emailOn);
      await setAddressWriters(db, copy, email);
    }

    // Its grants in place of a new agent's: its built-in tools, the team's apps it had, and a person's own app only
    // when that person copies it or owns the copy. Mailboxes and databases aren't rows of this join: they come below.
    // Of its plugins' own connections only what is denied goes along.
    const plugins = await db
      .select({ connectionId: agentPlugins.connectionId })
      .from(agentPlugins)
      .where(and(eq(agentPlugins.orgId, orgId), eq(agentPlugins.agentId, source.id)));
    const its = plugins.flatMap((p) => p.connectionId ?? []);
    const people = [actorId, ...(copy.ownerUserId ? [copy.ownerUserId] : [])];
    const grants = await db
      .select({ connectionId: agentScopes.connectionId, scope: agentScopes.scope })
      .from(agentScopes)
      .leftJoin(
        connectorConnections,
        and(
          eq(connectorConnections.id, agentScopes.connectionId),
          activeConnection(orgId),
          or(isNull(connectorConnections.ownerUserId), inArray(connectorConnections.ownerUserId, people)),
        ),
      )
      .where(
        and(
          eq(agentScopes.orgId, orgId),
          eq(agentScopes.agentId, source.id),
          or(
            isNull(agentScopes.connectionId),
            and(
              isNotNull(connectorConnections.id),
              or(notInArray(connectorConnections.id, its), like(agentScopes.scope, `${toolDenyScope("")}%`)),
            ),
          ),
        ),
      );
    // "Every tool" reaches a plugin's connection too: the copy gets all the others by name.
    const all = its.length > 0 ? grants.findIndex((g) => !g.connectionId && g.scope === ALL_TOOLS) : -1;
    if (all >= 0) grants.splice(all, 1, ...everyToolBut(await getAgentAccess(db, actorId, orgId, source.id), its));
    await db.delete(agentScopes).where(and(eq(agentScopes.orgId, orgId), eq(agentScopes.agentId, copy.id)));
    await grantScopes(db, orgId, copy.id, grants, actorId);

    const on = await db
      .select({ skillId: agentSkills.skillId, enabled: agentSkills.enabled })
      .from(agentSkills)
      .innerJoin(skills, eq(skills.id, agentSkills.skillId))
      .where(
        and(
          eq(agentSkills.orgId, orgId),
          eq(agentSkills.agentId, source.id),
          isNull(skills.deletedAt),
          or(isNull(skills.ownerUserId), eq(skills.ownerUserId, actorId)),
        ),
      );
    await db.delete(agentSkills).where(and(eq(agentSkills.orgId, orgId), eq(agentSkills.agentId, copy.id)));
    if (on.length > 0) await db.insert(agentSkills).values(on.map((s) => ({ orgId, agentId: copy.id, ...s })));

    // Without these rows it would reach every repository.
    const repos = await db
      .select({ repo: agentRepositories.repo, position: agentRepositories.position })
      .from(agentRepositories)
      .where(and(eq(agentRepositories.orgId, orgId), eq(agentRepositories.agentId, source.id)));
    if (repos.length > 0)
      await db.insert(agentRepositories).values(repos.map((r) => ({ orgId, agentId: copy.id, ...r })));

    const left = new Set<CopyLeft>();
    /** One thing only some may give: refused, it stays out of the copy; any other error stops the copy. */
    const give = async (what: CopyLeft, run: (d: { db: Database; pubsub?: PubSub }) => Promise<unknown>) => {
      try {
        await db.transaction((sp) => run({ db: sp as unknown as Database, pubsub }));
      } catch (error) {
        if (!refusalOf(error)) throw error;
        left.add(what);
      }
    };
    const { groupId, machineId, reportsToAgentId } = source;
    if (groupId) await give("group", (d) => moveAgentToGroup(d, actorId, orgId, copy.id, { groupId }));
    if (reportsToAgentId)
      await give("reports_to", (d) => setReportsTo(d, actorId, orgId, [{ agentId: copy.id, reportsToAgentId }]));
    for (const m of await getAgentMail(db, actorId, orgId, source.id)) {
      if (m.level === "none") continue;
      const policy = { ...m.policy, sendWithoutAsking: false };
      await give("mailbox", (d) => setAgentMail(d.db, actorId, orgId, copy.id, m.accountId, { ...m, policy }));
    }
    for (const c of await getAgentDatabases(db, actorId, orgId, source.id)) {
      if (c.level === "none") continue;
      await give("database", (d) => setAgentDatabase(d.db, actorId, orgId, copy.id, c.connectionId, c));
    }
    // None is a choice too: a new agent starts on the workspace's computer.
    if (machineId !== copy.machineId)
      await give("computer", (d) =>
        setAgentComputerTarget(d, actorId, orgId, copy.id, machineId, { wakeWaits: false }),
      );
    // A plan it can't have (someone else's, a sign-in made for one agent) leaves it on the API, as a new owner does.
    const ai = isComputerBrain(source.brain) ? setupBefore(source, null) : null;
    if (ai) await applyAgentSetup({ db, pubsub }, actorId, orgId, { setup: ai, agentIds: [copy.id], remember: false });

    const [row] = await db.select().from(agents).where(mine);
    if (!row) throw new NotFoundError("Agent not found");
    if (isComputerBrain(source.brain) && !isComputerBrain(row.brain)) left.add("ai");
    return { agent: row, left: [...left] };
  });
  caches.agents.delete(`${orgId}:${made.agent.id}`);
  caches.agents.delete(`${orgId}:team`);
  await events.flush();
  return made;
}
