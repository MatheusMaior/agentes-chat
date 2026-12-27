import { afterEach, expect, test } from "bun:test";
import { ACCOUNTS_PROTOCOL } from "@agenteschat/adapters";
import { and, eq, schema } from "@agenteschat/db";
import { issuedBy } from "@agenteschat/db/testing";
import {
  type Agent,
  createAgent,
  createAgentGroup,
  createRole,
  currentAddress,
  duplicateAgent,
  ForbiddenError,
  freshGrantedKeys,
  grantScopes,
  listAgentScopes,
  NEW_AGENT_DEFAULTS,
  rightHandId,
  setAddressEnabled,
  setAddressWriters,
  setAgentHold,
  setAgentMailServer,
  setMemberRoles,
  setWorkspaceApprovalsLevel,
  toolAccess,
} from "../src";
import { mailWorld } from "./agent-mail-fixtures";
import { addMember, everyoneWithout, type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  setAgentMailServer(null);
  await current?.close();
});

const one = <T>(rows: T[]): T => {
  if (!rows[0]) throw new Error("no row");
  return rows[0];
};
const change = async (id: string, values: Partial<typeof schema.agents.$inferInsert>) =>
  one(await f.db.update(schema.agents).set(values).where(eq(schema.agents.id, id)).returning());
const duplicateAs = (userId: string, source: Pick<Agent, "id">, name = "Copy") =>
  duplicateAgent({ db: f.db, pubsub: f.pubsub }, userId, f.org.id, source.id, { name });
const copyAs = async (...args: Parameters<typeof duplicateAs>) => (await duplicateAs(...args)).agent;
const agentOf = (userId: string, handle: string) =>
  createAgent(f.db, userId, f.org.id, { name: handle, handle }, NEW_AGENT_DEFAULTS, { noApps: true });
const app = async (connector: string, ownerUserId: string | null = null) =>
  one(
    await f.db
      .insert(schema.connectorConnections)
      .values({
        orgId: f.org.id,
        connector,
        toolPrefix: connector,
        label: connector,
        serverUrl: `https://${connector}.example.com/mcp`,
        authType: "none",
        ownerUserId,
      })
      .returning(),
  ).id;
const scopesOf = async (agentId: string) =>
  (await listAgentScopes(f.db, f.org.id, agentId)).map((s) => `${s.connectionId ?? ""}|${s.scope}`).sort();
const skill = async (name: string, values: Partial<typeof schema.skills.$inferInsert> = {}) =>
  one(
    await f.db
      .insert(schema.skills)
      .values({ orgId: f.org.id, slug: name, name, description: name, body: name, source: "editor", ...values })
      .returning(),
  ).id;

test("an admin's copy has the settings, skills, apps, repositories and department, and nothing the agent lived", async () => {
  f = await setup({ rightHand: true });
  const { db, org, owner } = f;
  const bia = await addMember(db, org.id, "member", "bia");
  const source = await agentOf(owner.id, "ada");
  await change(source.id, {
    role: "Support",
    instructions: "Answer in one line.",
    monthlyBudgetNanoUsd: 90_000_000_000,
    approvalsLevel: "risky",
    approvalsLevelOwn: true,
    autonomyBrakes: { maxUnrequested: 9 },
    mergeRepos: ["acme/site"],
    audienceMode: "people",
    audienceUserIds: [bia.id],
    editorUserIds: [bia.id],
    browserAllowedDomains: ["example.com"],
    appearance: { color: "violet", eyes: "round", accessory: "none" },
    callPace: "faster",
    learnsSkills: false,
    statusText: "Busy",
  });
  const [crm, bot, bias] = [await app("crm"), await app("telegram"), await app("notes", bia.id)];
  await app("unused");
  await db.delete(schema.agentScopes).where(eq(schema.agentScopes.agentId, source.id));
  await grantScopes(db, org.id, source.id, [
    { connectionId: null, scope: "issues:read" },
    { connectionId: null, scope: "deny:create_issue" },
    { connectionId: crm, scope: "tool:crm_search" },
    { connectionId: bot, scope: "connector:*" },
    { connectionId: bias, scope: "connector:*" },
  ]);
  await db.insert(schema.agentPlugins).values({
    orgId: org.id,
    agentId: source.id,
    plugin: "telegram",
    connectionId: bot,
  });
  const [on, off, hers] = [
    await skill("on"),
    await skill("off", { defaultForNewAgents: true }),
    await skill("hers", { ownerUserId: bia.id }),
  ];
  await db.insert(schema.agentSkills).values([
    { orgId: org.id, agentId: source.id, skillId: on, enabled: true },
    { orgId: org.id, agentId: source.id, skillId: off, enabled: false },
    { orgId: org.id, agentId: source.id, skillId: hers, enabled: true },
  ]);
  await db
    .insert(schema.agentRepositories)
    .values({ orgId: org.id, agentId: source.id, repo: "acme/api", position: 0 });
  const [group] = await createAgentGroup({ db }, owner.id, org.id, { name: "Sales", agentIds: [source.id] });
  await change(source.id, { reportsToAgentId: f.agent.id });
  await db
    .insert(schema.channelMembers)
    .values({ orgId: org.id, channelId: f.general.id, agentId: source.id })
    .onConflictDoNothing();

  const copy = await copyAs(owner.id, source, "Ada (copy)");
  expect(copy).toMatchObject({
    name: "Ada (copy)",
    handle: "ada-2",
    role: "Support",
    instructions: "Answer in one line.",
    ownerUserId: owner.id,
    monthlyBudgetNanoUsd: 90_000_000_000,
    approvalsLevel: "risky",
    approvalsLevelOwn: true,
    autonomyBrakes: { maxUnrequested: 9 },
    audienceMode: "people",
    audienceUserIds: [bia.id],
    editorUserIds: [bia.id],
    browserAllowedDomains: ["example.com"],
    appearance: { color: "violet", eyes: "round", accessory: "none" },
    callPace: "faster",
    learnsSkills: false,
    groupId: group?.id,
    reportsToAgentId: f.agent.id,
    // Its own to earn: merging with no question, and what the source is doing now.
    mergeRepos: [],
    statusText: null,
  });
  // Neither the app it never had, its own bot, nor another person's connection.
  expect(await scopesOf(copy.id)).toEqual(["|issues:read", "|deny:create_issue", `${crm}|tool:crm_search`].sort());
  const skills = await db.select().from(schema.agentSkills).where(eq(schema.agentSkills.agentId, copy.id));
  expect(new Map(skills.map((s) => [s.skillId, s.enabled]))).toEqual(
    new Map([
      [on, true],
      [off, false],
    ]),
  );
  const repos = await db.select().from(schema.agentRepositories).where(eq(schema.agentRepositories.agentId, copy.id));
  expect(repos.map((r) => r.repo)).toEqual(["acme/api"]);
  const channels = await db.select().from(schema.channelMembers).where(eq(schema.channelMembers.agentId, copy.id));
  expect(channels).toEqual([]);
  const [made] = await db
    .select()
    .from(schema.auditLog)
    .where(and(eq(schema.auditLog.action, "agent.created"), eq(schema.auditLog.targetId, copy.id)));
  expect(made?.details).toMatchObject({ copyOf: source.id });

  expect((await copyAs(owner.id, source)).handle).toBe("ada-3");
});

test("a copy answers whom its source answers: a private agent's is private, and a shared one's shared", async () => {
  f = await setup();
  const source = await agentOf(f.owner.id, "ada");
  const { audienceMode, consultable } = await copyAs(f.owner.id, source, "Ada (copy)");
  expect({ audienceMode, consultable }).toEqual({ audienceMode: "owner", consultable: false });
  await change(source.id, { audienceMode: "everyone" });
  expect((await copyAs(f.owner.id, source, "Ada (copy)")).audienceMode).toBe("everyone");
});

test("who may: its owner or who manages it, with the key to create agents; never the right hand, an archived or a held agent", async () => {
  f = await setup({ rightHand: true });
  const { db, org, owner } = f;
  const bia = await addMember(db, org.id, "member", "bia");
  const caio = await addMember(db, org.id, "member", "caio");
  const source = await agentOf(bia.id, "ada");
  await expect(copyAs(caio.id, source)).rejects.toThrow(ForbiddenError);
  // An admin's copy of her agent is hers, as the agent is.
  expect((await copyAs(owner.id, source)).ownerUserId).toBe(bia.id);
  // Whoever holds its owner role gets a copy of their own: an agent for a role is for who manages agents.
  const role = await createRole(db, owner.id, org.id, { name: "Support", permissions: [] });
  await setMemberRoles(db, owner.id, org.id, caio.id, [role.id]);
  await change(source.id, { ownerUserId: null, ownerRoleId: role.id });
  expect(await copyAs(caio.id, source)).toMatchObject({ ownerUserId: caio.id, ownerRoleId: null });
  expect(await copyAs(owner.id, source)).toMatchObject({ ownerUserId: null, ownerRoleId: role.id });
  await change(source.id, { ownerUserId: bia.id, ownerRoleId: null });
  const lodi = await rightHandId(db, org.id);
  if (!lodi) throw new Error("no right hand");
  await expect(copyAs(owner.id, { id: lodi })).rejects.toMatchObject({ code: "agent.right_hand_permanent" });
  await setAgentHold(db, org.id, source.id, { held: true, reason: null });
  await expect(copyAs(bia.id, source)).rejects.toThrow();
  await setAgentHold(db, org.id, source.id, { held: false, reason: null });
  await change(source.id, { archivedAt: new Date() });
  await expect(copyAs(bia.id, source)).rejects.toMatchObject({ code: "not_found" });
  await change(source.id, { archivedAt: null });
  await everyoneWithout(db, org.id, "create_agents");
  await expect(copyAs(bia.id, source)).rejects.toThrow(ForbiddenError);
});

test("a member's copy is no looser than a new agent of theirs, and no looser than its source", async () => {
  f = await setup();
  const { db, org, owner } = f;
  const bia = await addMember(db, org.id, "member", "bia");
  const source = await agentOf(bia.id, "ada");
  await createAgentGroup({ db }, owner.id, org.id, { name: "Sales", agentIds: [source.id] });
  const database = one(
    await db
      .insert(schema.dbConnections)
      .values({
        orgId: org.id,
        label: "Main",
        host: "db.example.com",
        database: "app",
        username: "reader",
        secretCiphertext: "v1.x.y.z",
        wrappedDataKey: "k",
        kekId: "local:v1",
      })
      .returning(),
  ).id;
  await grantScopes(db, org.id, source.id, [{ connectionId: database, scope: "database:read" }]);
  await db.insert(schema.dbAgentPolicies).values({
    orgId: org.id,
    agentId: source.id,
    connectionId: database,
    tables: ["public.orders"],
  });
  await setWorkspaceApprovalsLevel(db, owner.id, org.id, "risky");
  await change(source.id, {
    approvalsLevel: "never",
    approvalsLevelOwn: true,
    monthlyBudgetNanoUsd: 900_000_000_000,
    autonomyBrakes: { maxUnrequested: 20, maxPrsPerHour: 1, costly: "ask" },
  });
  const { agent: loose, left } = await duplicateAs(bia.id, source);
  expect(left).toEqual(["group", "database"]);
  expect(loose).toMatchObject({
    ownerUserId: bia.id,
    approvalsLevel: "risky",
    approvalsLevelOwn: false,
    monthlyBudgetNanoUsd: null,
    autonomyBrakes: { maxUnrequested: 2, maxPrsPerHour: 1, costly: "ask" },
    groupId: null,
  });
  expect((await scopesOf(loose.id)).some((s) => s.startsWith(database))).toBe(false);

  await change(source.id, { approvalsLevel: "always", monthlyBudgetNanoUsd: 1_000_000_000 });
  expect(await copyAs(bia.id, source)).toMatchObject({
    approvalsLevel: "always",
    approvalsLevelOwn: true,
    monthlyBudgetNanoUsd: 1_000_000_000,
  });

  // Who manages it gives the database again, with the tables it was kept to.
  const { agent: managed, left: none } = await duplicateAs(owner.id, source);
  expect(none).toEqual([]);
  expect(await scopesOf(managed.id)).toContain(`${database}|database:read`);
  const [policy] = await db.select().from(schema.dbAgentPolicies).where(eq(schema.dbAgentPolicies.agentId, managed.id));
  expect(policy?.tables).toEqual(["public.orders"]);
});

test("a mailbox goes along only when its owner copies the agent, and then every send asks", async () => {
  f = await setup();
  const { db, org, owner } = f;
  const caio = await addMember(db, org.id, "admin", "caio");
  const source = await agentOf(owner.id, "ada");
  const mailbox = one(
    await db
      .insert(schema.mailAccounts)
      .values({
        orgId: org.id,
        provider: "imap",
        via: "imap",
        address: "owner@example.com",
        status: "active",
        createdByUserId: owner.id,
      })
      .returning(),
  ).id;
  await grantScopes(
    db,
    org.id,
    source.id,
    ["mail:read", "mail:draft", "mail:send", "mail:organize"].map((scope) => ({ connectionId: mailbox, scope })),
  );
  await db.insert(schema.mailAgentPolicies).values({
    orgId: org.id,
    agentId: source.id,
    accountId: mailbox,
    allowedRecipients: ["ops@example.com"],
    sendWithoutAsking: true,
  });
  const mailOf = async (id: string) => (await scopesOf(id)).filter((s) => s.startsWith(mailbox)).length;
  const without = await duplicateAs(caio.id, source);
  expect(await mailOf(without.agent.id)).toBe(0);
  expect(without.left).toEqual(["mailbox"]);
  const copy = await copyAs(owner.id, source);
  expect(await mailOf(copy.id)).toBe(4);
  const [policy] = await db
    .select()
    .from(schema.mailAgentPolicies)
    .where(eq(schema.mailAgentPolicies.agentId, copy.id));
  expect(policy).toMatchObject({ allowedRecipients: ["ops@example.com"], sendWithoutAsking: false });
});

test("its plan and computer go along where they may; a sign-in made for one agent stays with it", async () => {
  f = await setup();
  const { db, org, owner } = f;
  const { machineId } = await pairMachine({ db, pubsub: f.pubsub }, owner.id, org.id, {
    name: "Laptop",
    protocol: ACCOUNTS_PROTOCOL,
    exec: true,
  });
  await db
    .update(schema.machines)
    .set({ executors: { claude: { version: "2.1.304", loggedIn: true }, detectedAt: new Date().toISOString() } })
    .where(eq(schema.machines.id, machineId));
  const account = one(
    await db
      .insert(schema.machineAccounts)
      .values({
        id: crypto.randomUUID(),
        orgId: org.id,
        machineId,
        kind: "claude_code",
        label: "Claude",
        status: "active",
        createdBy: owner.id,
        shared: true,
        useMode: "owner",
      })
      .returning(),
  ).id;
  const source = await agentOf(owner.id, "ada");
  await change(source.id, {
    machineId,
    brain: "claude_code",
    brainModel: "opus",
    brainEffort: "high",
    brainAccountId: account,
    brainAccountPinned: true,
    ownMcpMachineId: machineId,
    audienceMode: "everyone",
  });
  expect(await copyAs(owner.id, source)).toMatchObject({
    machineId,
    brain: "claude_code",
    brainModel: "opus",
    brainEffort: "high",
    brainAccountId: account,
    brainAccountPinned: true,
    audienceMode: "everyone",
    ownMcpMachineId: null,
  });
  // The computer's own sign-in keeps whom the agent answers.
  await change(source.id, { brainAccountId: null, brainAccountPinned: false });
  expect(await copyAs(owner.id, source)).toMatchObject({
    brain: "claude_code",
    brainAccountId: null,
    audienceMode: "everyone",
  });

  await db.update(schema.agents).set({ brain: "model", brainAccountId: null }).where(eq(schema.agents.orgId, org.id));
  await db.update(schema.machineAccounts).set({ shared: false }).where(eq(schema.machineAccounts.id, account));
  await change(source.id, { brain: "claude_code", brainAccountId: account });
  expect(await duplicateAs(owner.id, source)).toMatchObject({
    agent: { machineId, brain: "model", brainAccountId: null },
    left: ["ai"],
  });
  const [kept] = await db.select().from(schema.agents).where(eq(schema.agents.id, source.id));
  expect(kept?.brainAccountId).toBe(account);
});

test("the copy of an agent with no computer has none, though new agents start on the workspace's", async () => {
  f = await setup();
  const { db, org, owner } = f;
  const bia = await addMember(db, org.id, "member", "bia");
  const { machineId } = await pairMachine({ db, pubsub: f.pubsub }, owner.id, org.id, { name: "Box", exec: true });
  await db.update(schema.machines).set({ kind: "managed" }).where(eq(schema.machines.id, machineId));
  const source = await agentOf(bia.id, "ada");
  expect(source.machineId).toBe(machineId);
  await change(source.id, { machineId: null });
  expect(await duplicateAs(bia.id, source)).toMatchObject({ agent: { machineId: null }, left: [] });
});

test("with every tool on, what the source may not use stays denied, and its plugin's account stays its own", async () => {
  f = await setup();
  const { db, org, owner } = f;
  const source = await agentOf(owner.id, "ada");
  const [crm, bot] = [await app("linear"), await app("telegram")];
  await db
    .insert(schema.agentPlugins)
    .values({ orgId: org.id, agentId: source.id, plugin: "telegram", connectionId: bot });
  await grantScopes(db, org.id, source.id, [
    { connectionId: null, scope: "*" },
    { connectionId: crm, scope: "deny:linear_create_issue" },
    { connectionId: bot, scope: "connector:*" },
    { connectionId: bot, scope: "deny:telegram_unlisted" },
  ]);
  const copy = await copyAs(owner.id, source);
  const access = async (agentId: string) => {
    const keys = await freshGrantedKeys(db, org.id, agentId);
    return [
      [crm, "linear_create_issue"],
      [crm, "linear_list_issues"],
      [bot, "telegram_send_message"],
      [bot, "telegram_unlisted"],
    ].map(([connectionId, name]) => toolAccess(keys, { name: name as string, scope: "x", connectionId }));
  };
  expect(await access(source.id)).toEqual(["denied", "inherited", "inherited", "denied"]);
  expect(await access(copy.id)).toEqual(["denied", "inherited", "off", "denied"]);
  // The rest of "every tool" goes along by name.
  expect(await scopesOf(copy.id)).toContain("|issues:write");
  await db.delete(schema.agentPlugins);
  expect(await scopesOf((await copyAs(owner.id, source)).id)).toContain("|*");
});

test("its email is on or off as the source's and answers the same senders", async () => {
  const w = await mailWorld();
  f = w.f;
  const { db, org, owner, agent: source } = f;
  await setAddressWriters(db, source, { writers: "list", writerRules: ["boss@example.com"] });
  const copy = await copyAs(owner.id, source);
  await w.drain();
  const address = await currentAddress(db, copy.id);
  expect(address).toMatchObject({ enabled: true, writers: "list", writerRules: ["boss@example.com"] });
  if (!address?.inboxId) throw new Error("no inbox");
  const { item } = await w.arrives({}, { ...address, inboxId: address.inboxId });
  expect(item).toMatchObject({ reason: "not_allowed", runId: null });

  await setAddressEnabled(db, { id: source.id, orgId: org.id }, false);
  const off = await copyAs(owner.id, source);
  expect(await currentAddress(db, off.id)).toMatchObject({ enabled: false, writers: "list" });
});

test("while agents get no address by themselves, a copy's email starts off, with its source's senders", async () => {
  const w = await mailWorld();
  f = w.f;
  const { db, owner, agent: source } = f;
  await setAddressWriters(db, source, { writers: "list", writerRules: ["boss@example.com"] });
  setAgentMailServer(w.ms.mail, null, null, false);
  const copy = await copyAs(owner.id, source);
  await w.drain();
  expect(await currentAddress(db, copy.id)).toMatchObject({ enabled: false, inboxId: null, writers: "list" });
  expect(w.ms.inboxes.size).toBe(1);
});

test("where agents have email, the workspace's domain is held before the agent", async () => {
  f = (await mailWorld()).f;
  const issued = await issuedBy(() => copyAs(f.owner.id, f.agent));
  // Whoever ends the domain holds it, then its agents: the other way round each would wait for the other.
  const [domain, agent] = ["for share", "for no key update"].map((lock) => issued.findIndex((q) => q.includes(lock)));
  expect(domain).toBeGreaterThanOrEqual(0);
  expect(agent).toBeGreaterThan(domain as number);
});
