import { afterEach, expect, test } from "bun:test";
import { and, eq, schema } from "@agenteschat/db";
import type { ModelRequest } from "@agenteschat/providers";
import {
  actionHash,
  agentStatuses,
  approverIds,
  BROWSER_SCOPE,
  createRole,
  decideApproval,
  decidingKeys,
  drainOutbox,
  ensureRightHand,
  ForbiddenError,
  getApproval,
  grantScopes,
  listApprovals,
  missingPermissions,
  notifiedIds,
  openPersonAgentDm,
  orgOverview,
  postPersonMessage,
  RIGHT_HAND,
  setAgentAudience,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";
import { runContext } from "./mail-fixtures";

let f: Fixture;
afterEach(async () => {
  await f?.close();
});

const lastText = (req: ModelRequest) => JSON.stringify(req.messages.at(-1)?.content);

const WHY = "I need a person's answer before I go on: this decides what I change next.";

/** Asks for the browser for "open the site"; says what came back. */
const reply = (req: ModelRequest) => {
  const last = lastText(req);
  if (last.includes("tool_result")) return { chunks: [last.includes("Turned on") ? "Ligado." : "Sem navegador."] };
  if (last.includes("open the site"))
    return {
      chunks: [],
      toolUses: [
        {
          name: "request_permission",
          input: {
            why: WHY,
            permission: "browser:use",
          },
        },
      ],
    };
  return { chunks: ["Feito."] };
};

const scopes = async () =>
  (
    await f.db
      .select({ scope: schema.agentScopes.scope })
      .from(schema.agentScopes)
      .where(eq(schema.agentScopes.agentId, f.agent.id))
  ).map((s) => s.scope);

test("a missing permission becomes an approval card; approving turns it on and the run goes on", async () => {
  f = await setup({ permissionTools: true, reply });
  expect((await missingPermissions({ db: f.db, orgId: f.org.id, agentId: f.agent.id })).map((m) => m.id)).toContain(
    "browser:use",
  );
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: "@dev open the site",
  });
  await drainOutbox(f.db, f.handlers);

  let [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("waiting_approval");
  const [approval] = await listApprovals(f.db, f.owner.id, f.org.id, { status: "pending" });
  expect(approval).toMatchObject({ tool: "request_permission", title: "Turn on: Use a browser" });
  expect(approval?.why).toBe(WHY);
  expect(approval?.detail).toBe("");
  expect(await scopes()).not.toContain("browser:use");

  await decideApproval({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, approval?.id ?? "", {
    decision: "approve",
  });
  await drainOutbox(f.db, f.handlers);

  [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("done");
  expect(await scopes()).toContain("browser:use");
  expect((await missingPermissions({ db: f.db, orgId: f.org.id, agentId: f.agent.id })).map((m) => m.id)).not.toContain(
    "browser:use",
  );
});

test("a card asked with the old `reason` field still turns the permission on", async () => {
  f = await setup({ permissionTools: true, reply });
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: "@dev open the site",
  });
  await drainOutbox(f.db, f.handlers);
  const [approval] = await f.db.select().from(schema.approvals);
  if (!approval) throw new Error("no approval");
  const params = { ...approval.params, reason: "Open the landing page." };
  const { tool, scope, connectionId } = approval;
  await f.db
    .update(schema.approvals)
    .set({ params, actionHash: actionHash({ tool, scope, connectionId, params }) })
    .where(eq(schema.approvals.id, approval.id));
  await decideApproval({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, approval.id, { decision: "approve" });
  await drainOutbox(f.db, f.handlers);
  expect(await scopes()).toContain("browser:use");
});

test("the right hand asks like any agent, never for a computer: it has none, so that card would turn on nothing", async () => {
  f = await setup({ permissionTools: true, reply });
  await ensureRightHand(f.db, f.org.id);
  const [lodi] = await f.db.select().from(schema.agents).where(eq(schema.agents.builtin, RIGHT_HAND));
  const ctx = await runContext(f);
  const names = async (agentId: string) => ((await f.tools?.list({ ...ctx, agentId })) ?? []).map((t) => t.name);
  expect(await names(f.agent.id)).toContain("request_permission");
  expect(await names(lodi?.id ?? "")).toContain("request_permission");
  const missing = async (agentId: string) => (await missingPermissions({ ...ctx, agentId })).map((m) => m.id);
  await f.db.delete(schema.agentScopes).where(eq(schema.agentScopes.agentId, f.agent.id));
  expect(await missing(f.agent.id)).toEqual(expect.arrayContaining(["sandbox:run", "browser:use", "desktop:use"]));
  // Every other built-in scope is its already.
  expect(await missing(lodi?.id ?? "")).toEqual([]);
});

test("refused: nothing is turned on", async () => {
  f = await setup({ permissionTools: true, reply });
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: "@dev open the site",
  });
  await drainOutbox(f.db, f.handlers);
  const [approval] = await listApprovals(f.db, f.owner.id, f.org.id, { status: "pending" });
  await decideApproval({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, approval?.id ?? "", {
    decision: "refuse",
  });
  await drainOutbox(f.db, f.handlers);
  expect(await scopes()).not.toContain("browser:use");
});

test("only admins decide it: the agent's owner who isn't one can't give the agent more", async () => {
  f = await setup({ permissionTools: true, reply });
  const bia = await addMember(f.db, f.org.id, "member", "bia");
  await f.db.update(schema.agents).set({ ownerUserId: bia.id }).where(eq(schema.agents.id, f.agent.id));
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: "@dev open the site",
  });
  await drainOutbox(f.db, f.handlers);
  const [approval] = await listApprovals(f.db, f.owner.id, f.org.id, { status: "pending" });
  expect(approval).toMatchObject({ tool: "request_permission", ownerUserId: bia.id, canDecide: true });
  // Bia sees it (her agent's) but may not decide it, and isn't asked.
  const [hers] = await listApprovals(f.db, bia.id, f.org.id, { status: "pending" });
  expect(hers).toMatchObject({ id: approval?.id, canDecide: false });
  expect(await approverIds(f.db, { orgId: f.org.id, ownerUserId: bia.id, tool: "request_permission" })).toEqual([
    f.owner.id,
  ]);
  await expect(
    decideApproval({ db: f.db, pubsub: f.pubsub }, bia.id, f.org.id, approval?.id ?? "", { decision: "approve" }),
  ).rejects.toBeInstanceOf(ForbiddenError);
  expect(await scopes()).not.toContain("browser:use");
  await decideApproval({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, approval?.id ?? "", {
    decision: "approve",
  });
  await drainOutbox(f.db, f.handlers);
  expect(await scopes()).toContain("browser:use");
});

test("an access request waits on its agent's owner when they may give it, never on another admin who may too", async () => {
  f = await setup({ permissionTools: true, reply });
  // A teammate who may give any agent access (an admin), outside the owner's DM with its agent.
  const bia = await addMember(f.db, f.org.id, "admin", "bia");
  const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, f.agent.id);
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, dm.id, { body: "open the site" });
  await drainOutbox(f.db, f.handlers);
  const [row] = await f.db.select().from(schema.approvals);
  if (!row) throw new Error("no approval");
  expect(row).toMatchObject({ tool: "request_permission", ownerUserId: f.owner.id, channelId: dm.id });

  const workOf = async (userId: string) =>
    (await agentStatuses(f.db, userId, f.org.id)).find((s) => s.agentId === f.agent.id)?.work ?? null;
  const toldOf = async () =>
    (
      await f.db
        .select({ userId: schema.notifications.userId })
        .from(schema.notifications)
        .where(eq(schema.notifications.kind, "approval"))
    ).map((n) => n.userId);

  // Its owner gives it on the agent's page: theirs, as any other approval of their agent is. The teammate isn't told,
  // and the agent doesn't wait on them.
  expect(await notifiedIds(f.db, row)).toEqual([f.owner.id]);
  expect(await toldOf()).toEqual([f.owner.id]);
  expect(await workOf(f.owner.id)).toMatchObject({ state: "you", ask: "approval" });
  expect(await workOf(bia.id)).toMatchObject({ state: "approval", ask: null, private: true });
  // Who may decide doesn't change: the teammate still turns it on from Aprovações.
  const [hers] = await listApprovals(f.db, bia.id, f.org.id, { status: "pending" });
  expect(hers).toMatchObject({ id: row.id, canDecide: true });
  expect((await approverIds(f.db, row)).sort()).toEqual([f.owner.id, bia.id].sort());

  // An owner who can't give it (no "Edit agents"): everyone who may is asked, the teammate too.
  const cleo = await addMember(f.db, f.org.id, "member", "cleo");
  await f.db.update(schema.agents).set({ ownerUserId: cleo.id }).where(eq(schema.agents.id, f.agent.id));
  await f.db.update(schema.approvals).set({ ownerUserId: cleo.id }).where(eq(schema.approvals.id, row.id));
  const theirs = { ...row, ownerUserId: cleo.id };
  expect((await notifiedIds(f.db, theirs)).sort()).toEqual([f.owner.id, bia.id].sort());
  expect(await workOf(bia.id)).toMatchObject({ state: "you", ask: "approval" });
  expect(await workOf(f.owner.id)).toMatchObject({ state: "you", ask: "approval" });
  expect(await workOf(cleo.id)).toMatchObject({ state: "approval", ask: null });
});

test("turning on access is decided by who gives it on the agent's page, not by approving actions; the grant is theirs", async () => {
  f = await setup({ permissionTools: true, reply });
  const sup = await addMember(f.db, f.org.id, "member", "sup");
  const lead = await addMember(f.db, f.org.id, "member", "lead");
  const approves = await createRole(f.db, f.owner.id, f.org.id, {
    name: "Supervisor",
    permissions: ["approve_actions"],
  });
  const manages = await createRole(f.db, f.owner.id, f.org.id, { name: "Agentes", permissions: ["manage_agents"] });
  await f.db.insert(schema.organizationMemberRoles).values([
    { orgId: f.org.id, userId: sup.id, roleId: approves.id },
    { orgId: f.org.id, userId: lead.id, roleId: manages.id },
  ]);
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: "@dev open the site",
  });
  await drainOutbox(f.db, f.handlers);
  const [row] = await f.db.select().from(schema.approvals);
  if (!row) throw new Error("no approval");

  expect((await approverIds(f.db, row)).sort()).toEqual([f.owner.id, lead.id].sort());
  const [supView] = await listApprovals(f.db, sup.id, f.org.id, { status: "pending" });
  expect(supView?.canDecide).toBe(false);
  expect((await orgOverview(f.db, sup.id, f.org.id)).approvalsWaitingForMe).toBe(0);
  await expect(
    decideApproval({ db: f.db, pubsub: f.pubsub }, sup.id, f.org.id, row.id, { decision: "approve" }),
  ).rejects.toBeInstanceOf(ForbiddenError);

  expect((await orgOverview(f.db, lead.id, f.org.id)).approvalsWaitingForMe).toBe(1);
  // Outside the channel, they still find and open what they decide.
  await f.db.delete(schema.channelMembers).where(eq(schema.channelMembers.userId, lead.id));
  const [leadView] = await listApprovals(f.db, lead.id, f.org.id, { status: "pending" });
  expect(leadView?.id).toBe(row.id);
  expect((await getApproval(f.db, lead.id, f.org.id, row.id)).canDecide).toBe(true);
  await decideApproval({ db: f.db, pubsub: f.pubsub }, lead.id, f.org.id, row.id, { decision: "approve" });
  await drainOutbox(f.db, f.handlers);
  const [grant] = await f.db
    .select()
    .from(schema.agentScopes)
    .where(and(eq(schema.agentScopes.agentId, f.agent.id), eq(schema.agentScopes.scope, "browser:use")));
  expect(grant?.grantedByUserId).toBe(lead.id);
  // A browser profile also needs managing connectors, as on the agent's page.
  expect(decidingKeys({ tool: "request_permission", params: { permission: "browser-profile:p1" } })).toEqual([
    "manage_agents",
    "manage_connectors",
  ]);
});

test("an access request from someone's private agent goes to who manages it, never to the key alone", async () => {
  f = await setup({ permissionTools: true, reply });
  const lead = await addMember(f.db, f.org.id, "member", "lead");
  const walt = await addMember(f.db, f.org.id, "admin", "walt");
  const manages = await createRole(f.db, f.owner.id, f.org.id, { name: "Agentes", permissions: ["manage_agents"] });
  await f.db.insert(schema.organizationMemberRoles).values({ orgId: f.org.id, userId: lead.id, roleId: manages.id });
  // Ana's @dev, kept to her: "Edit agents" doesn't reach it (ADR 0085 addendum of 2026-11-17).
  await setAgentAudience(f.db, f.owner.id, f.org.id, f.agent.id, { mode: "owner", userIds: [] });
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: "@dev open the site",
  });
  await drainOutbox(f.db, f.handlers);
  const [row] = await f.db.select().from(schema.approvals);
  if (!row) throw new Error("no approval");

  expect((await approverIds(f.db, row)).sort()).toEqual([f.owner.id, walt.id].sort());
  expect((await orgOverview(f.db, lead.id, f.org.id)).approvalsWaitingForMe).toBe(0);
  const [leadView] = await listApprovals(f.db, lead.id, f.org.id, { status: "pending" });
  expect(leadView?.canDecide ?? false).toBe(false);
  await expect(
    decideApproval({ db: f.db, pubsub: f.pubsub }, lead.id, f.org.id, row.id, { decision: "approve" }),
  ).rejects.toBeInstanceOf(ForbiddenError);
  expect(await scopes()).not.toContain("browser:use");

  // An administrator manages every agent: theirs to decide.
  expect((await orgOverview(f.db, walt.id, f.org.id)).approvalsWaitingForMe).toBe(1);
  await decideApproval({ db: f.db, pubsub: f.pubsub }, walt.id, f.org.id, row.id, { decision: "approve" });
  await drainOutbox(f.db, f.handlers);
  expect(await scopes()).toContain("browser:use");
});

test("a person's own browsers that have no name are offered by their computer's, so two are told apart", async () => {
  f = await setup({ permissionTools: true });
  await grantScopes(f.db, f.org.id, f.agent.id, [{ connectionId: null, scope: BROWSER_SCOPE }]);
  const pair = async (computer: string, name: string) => {
    const [machine] = await f.db
      .insert(schema.machines)
      .values({ orgId: f.org.id, name: computer, kind: "connected", pairedByUserId: f.owner.id })
      .returning();
    if (!machine) throw new Error("no machine");
    await f.db.insert(schema.browserDevices).values({
      orgId: f.org.id,
      ownerUserId: f.owner.id,
      name,
      machineId: machine.id,
      tokenHash: crypto.randomUUID(),
    });
  };
  await pair("Laptop", "");
  await pair("Office PC", "");
  await pair("Mini", "Work");
  const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, f.agent.id);
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, dm.id, { body: "hi" });
  const [run] = await f.db
    .update(schema.agentRuns)
    .set({ status: "running" })
    .where(eq(schema.agentRuns.channelId, dm.id))
    .returning();
  if (!run) throw new Error("no run");
  const missing = await missingPermissions({
    db: f.db,
    orgId: f.org.id,
    agentId: f.agent.id,
    runId: run.id,
    channelId: dm.id,
  });
  const own = missing.filter((m) => m.browser).map((m) => m.label);
  expect(own.sort()).toEqual(['Your own browser "Laptop"', 'Your own browser "Office PC"', 'Your own browser "Work"']);
});
