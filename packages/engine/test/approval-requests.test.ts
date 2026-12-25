import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import type { ModelRequest } from "@agenteschat/providers";
import {
  addChannelMember,
  approverIds,
  createApprovalRequestToolSource,
  decideApproval,
  drainOutbox,
  ForbiddenError,
  listApprovals,
  listNotifications,
  orgOverview,
  postPersonMessage,
  removeMember,
  runRoutineNow,
  type ToolContext,
  toolPolicy,
  updateAgent,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";
import { channelRoutine, routineDeps } from "./routine-fixtures";

let f: Fixture;
afterEach(async () => {
  await f?.close();
});

const WHY = "The agent's instructions say the board approves every query on the sales database.";

/** Asks `request_approval` with `extra` when told "run the query"; records what each tool result said. */
function agentAsking(extra: Record<string, unknown>, results: string[]) {
  return (req: ModelRequest) => {
    const last = JSON.stringify(req.messages.at(-1)?.content);
    if (last.includes("tool_result")) {
      results.push(last);
      return { chunks: ["Ok."] };
    }
    if (last.includes("run the query"))
      return {
        chunks: [],
        toolUses: [
          {
            name: "request_approval",
            input: { why: WHY, summary: "Query last month's sales", details: "select sum(total) from sales", ...extra },
          },
        ],
      };
    return { chunks: ["Feito."] };
  };
}

/** A member (not an admin) asks the agent, which the workspace's owner owns, for a query that needs approval. */
async function memberAsks(extra: Record<string, unknown> = {}) {
  const results: string[] = [];
  f = await setup({ toolSources: [createApprovalRequestToolSource()], reply: agentAsking(extra, results) });
  const bia = await addMember(f.db, f.org.id, "member", "bia");
  const carla = await addMember(f.db, f.org.id, "member", "carla");
  for (const u of [bia, carla]) await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: u.id });
  const [role] = await f.db.insert(schema.orgRoles).values({ orgId: f.org.id, name: "Diretoria" }).returning();
  if (!role) throw new Error("no role");
  await f.db.insert(schema.organizationMemberRoles).values({ orgId: f.org.id, userId: carla.id, roleId: role.id });
  return { bia, carla, roleId: role.id, results };
}

async function ask(userId: string) {
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, userId, f.org.id, f.general.id, {
    body: "@dev run the query",
  });
  await drainOutbox(f.db, f.handlers);
}

const runStatus = async () => (await f.db.select().from(schema.agentRuns))[0]?.status;

test("the built-in request_approval may be asked from any run; the mission's stays the mission's", () => {
  const routine = { kind: "routine", personId: null, brief: null } as const;
  expect(toolPolicy(routine, { name: "request_approval", scope: "", sensitive: true })).toEqual({ action: "allow" });
  expect(toolPolicy(routine, { name: "request_approval", scope: "sandbox:run" }).action).toBe("refuse");
});

test("the agent is told to put a text to approve whole in the request", async () => {
  const [tool] = await createApprovalRequestToolSource().tools({} as ToolContext);
  expect(JSON.stringify(tool?.inputSchema)).toContain("paste it whole");
});

test("a member's request goes to the agent's owner, never back to the member, and the decision wakes the agent", async () => {
  const { bia, results } = await memberAsks();
  await ask(bia.id);
  expect(await runStatus()).toBe("waiting_approval");

  const [mine] = await listApprovals(f.db, bia.id, f.org.id, { status: "pending" });
  expect(mine?.tool).toBe("request_approval");
  expect(mine?.title).toBe("Query last month's sales");
  expect(mine?.canDecide).toBe(false);
  expect(mine?.approvers).toEqual({
    label: f.owner.name,
    requestedByUserId: bia.id,
    requesterDecides: false,
    askerOnly: false,
  });
  const [row] = await f.db.select().from(schema.approvals);
  if (!row) throw new Error("no approval");
  expect(await approverIds(f.db, row)).toEqual([f.owner.id]);

  await expect(
    decideApproval({ db: f.db, pubsub: f.pubsub }, bia.id, f.org.id, row.id, { decision: "approve" }),
  ).rejects.toBeInstanceOf(ForbiddenError);

  await decideApproval({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, row.id, {
    decision: "approve",
    reason: "only this month",
  });
  await drainOutbox(f.db, f.handlers);
  expect(await runStatus()).toBe("done");
  expect(results.at(-1)).toContain(`Approved by ${f.owner.name}, with the note: only this month`);
  expect(results.at(-1)).toContain("select sum(total) from sales");
});

test("a role named in the request decides it; a refusal says who refused", async () => {
  const { bia, carla, results } = await memberAsks({ role: "diretoria" });
  await ask(bia.id);
  const [row] = await f.db.select().from(schema.approvals);
  if (!row) throw new Error("no approval");
  expect(row.approvers).toEqual({
    userIds: [carla.id],
    label: "Diretoria",
    requestedBy: bia.id,
    requesterDecides: false,
  });
  expect(await approverIds(f.db, row)).toEqual([carla.id]);
  // The agent's owner is no longer asked, but an admin may still decide.
  const [owners] = await listApprovals(f.db, f.owner.id, f.org.id, { status: "pending" });
  expect(owners?.canDecide).toBe(true);
  const [hers] = await listApprovals(f.db, carla.id, f.org.id, { status: "pending" });
  expect(hers?.canDecide).toBe(true);

  await decideApproval({ db: f.db, pubsub: f.pubsub }, carla.id, f.org.id, row.id, {
    decision: "refuse",
    reason: "not this quarter",
  });
  await drainOutbox(f.db, f.handlers);
  expect(results.at(-1)).toContain("carla refused this action");
  expect(results.at(-1)).toContain("not this quarter");
  const [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.transcript).toMatchObject({ refusedToolIds: [row.toolUseId] });
});

test("the people a request names see its inbox item, and the agent's owner it no longer asks doesn't", async () => {
  const { bia, carla } = await memberAsks({ role: "diretoria" });
  await f.db.update(schema.agents).set({ ownerUserId: bia.id }).where(eq(schema.agents.id, f.agent.id));
  await ask(f.owner.id);
  const inbox = async (userId: string) => (await listNotifications({ db: f.db }, userId, f.org.id)).items;
  const [item] = await inbox(carla.id);
  expect(item?.kind).toBe("approval");
  expect((await listNotifications({ db: f.db }, carla.id, f.org.id)).counts.waiting).toBe(1);
  expect(await inbox(bia.id)).toEqual([]);
});

test("an approver by role may decide their own request, and it says so", async () => {
  const { carla } = await memberAsks({ role: "Diretoria" });
  await ask(carla.id);
  const [view] = await listApprovals(f.db, carla.id, f.org.id, { status: "pending" });
  expect(view?.canDecide).toBe(true);
  expect(view?.approvers).toEqual({
    label: "Diretoria",
    requestedByUserId: carla.id,
    requesterDecides: true,
    askerOnly: false,
  });
  await decideApproval({ db: f.db, pubsub: f.pubsub }, carla.id, f.org.id, view?.id ?? "", { decision: "approve" });
});

test("named alone, the requester's request goes to the owner and admins instead", async () => {
  const { bia } = await memberAsks({ people: ["@bia"] });
  await f.db.update(schema.agents).set({ ownerUserId: bia.id }).where(eq(schema.agents.id, f.agent.id));
  await ask(bia.id);
  const [row] = await f.db.select().from(schema.approvals);
  if (!row) throw new Error("no approval");
  expect(row.approvers?.userIds).toEqual([]);
  // Bia owns the agent, but it's her own request: the admins decide.
  expect(await approverIds(f.db, row)).toEqual([f.owner.id]);
  const [hers] = await listApprovals(f.db, bia.id, f.org.id, { status: "pending" });
  expect(hers?.canDecide).toBe(false);
});

test("a role that isn't there is refused with the workspace's roles, and nothing is asked", async () => {
  const { bia, results } = await memberAsks({ role: "Conselho" });
  await ask(bia.id);
  expect(await f.db.select().from(schema.approvals)).toEqual([]);
  expect(results.at(-1)).toContain('No role named \\"Conselho\\"');
  expect(results.at(-1)).toContain("Diretoria");
});

test("the sidebar counts what each person may decide: not their own request, yes the role's", async () => {
  const { bia, carla } = await memberAsks({ role: "Diretoria" });
  await f.db.update(schema.agents).set({ ownerUserId: bia.id }).where(eq(schema.agents.id, f.agent.id));
  await ask(bia.id);
  expect((await orgOverview(f.db, bia.id, f.org.id)).approvalsWaitingForMe).toBe(0);
  expect((await orgOverview(f.db, carla.id, f.org.id)).approvalsWaitingForMe).toBe(1);
  expect((await orgOverview(f.db, f.owner.id, f.org.id)).approvalsWaitingForMe).toBe(1);
});

test("an admin's own request says they may decide it too", async () => {
  await memberAsks({ role: "Diretoria" });
  await ask(f.owner.id);
  const [view] = await listApprovals(f.db, f.owner.id, f.org.id, { status: "pending" });
  expect(view?.canDecide).toBe(true);
  expect(view?.approvers?.requesterDecides).toBe(true);
});

test("a routine's request is its creator's: they never approve it", async () => {
  const { bia } = await memberAsks();
  await f.db.update(schema.agents).set({ ownerUserId: bia.id }).where(eq(schema.agents.id, f.agent.id));
  const routine = await channelRoutine(f, { prompt: "run the query" }, bia.id);
  await runRoutineNow(routineDeps(f), bia.id, f.org.id, routine.id);
  await drainOutbox(f.db, f.handlers);
  const [row] = await f.db.select().from(schema.approvals);
  if (!row) throw new Error("no approval");
  expect(row.approvers?.requestedBy).toBe(bia.id);
  expect(await approverIds(f.db, row)).toEqual([f.owner.id]);
});

test("no hourly cap: every different request gets its card; an identical one still waiting folds into it", async () => {
  const results: string[] = [];
  f = await setup({
    toolSources: [createApprovalRequestToolSource()],
    reply: (req: ModelRequest) => {
      const last = JSON.stringify(req.messages.at(-1)?.content);
      if (last.includes("tool_result")) {
        results.push(last);
        return { chunks: ["Ok."] };
      }
      const refund = /refund (\w+)/.exec(last)?.[1];
      if (!refund) return { chunks: ["Feito."] };
      const input = { why: WHY, summary: `Refund order ${refund}`, details: `Refund order ${refund} in full` };
      return { chunks: [], toolUses: [{ name: "request_approval", input }] };
    },
  });
  const bia = await addMember(f.db, f.org.id, "member", "bia");
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: bia.id });
  const asks = async (order: string) => {
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, bia.id, f.org.id, f.general.id, {
      body: `@dev refund ${order}`,
    });
    await drainOutbox(f.db, f.handlers);
  };
  for (let i = 1; i <= 8; i++) await asks(`A${i}`);
  expect(await f.db.select().from(schema.approvals)).toHaveLength(8);
  expect(results.join()).not.toContain("Too many");

  await asks("A1");
  expect(await f.db.select().from(schema.approvals)).toHaveLength(8);
  expect(results.at(-1)).toContain("This same request already waits for a decision on its card");

  // A retried job asks again from its own run: no fold, so the gateway finds its first request.
  const [waiting] = await f.db.select().from(schema.approvals).where(eq(schema.approvals.title, "Refund order A2"));
  if (!waiting?.runId) throw new Error("no approval");
  const [tool] = await createApprovalRequestToolSource().tools({} as ToolContext);
  const again = (runId: string) =>
    tool?.approvers?.(
      waiting.params,
      { db: f.db, orgId: f.org.id, agentId: waiting.agentId, runId } as ToolContext,
      null,
    );
  expect((await again(waiting.runId))?.ok).toBe(true);
  expect((await again(crypto.randomUUID()))?.ok).toBe(false);

  const [first] = await f.db.select().from(schema.approvals).where(eq(schema.approvals.title, "Refund order A1"));
  if (!first) throw new Error("no approval");
  await decideApproval({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, first.id, { decision: "refuse" });
  await drainOutbox(f.db, f.handlers);
  await asks("A1");
  expect(await f.db.select().from(schema.approvals)).toHaveLength(9);
});

test("an agent handed to a new owner: they decide its waiting approvals and get the inbox item; the old owner no longer", async () => {
  const { bia, carla } = await memberAsks();
  const dani = await addMember(f.db, f.org.id, "member", "dani");
  await f.db.update(schema.agents).set({ ownerUserId: bia.id }).where(eq(schema.agents.id, f.agent.id));
  await ask(carla.id);
  const [row] = await f.db.select().from(schema.approvals);
  if (!row) throw new Error("no approval");
  expect(row.approvers?.label).toContain("bia");
  const open = async (userId: string) =>
    (await f.db.select().from(schema.notifications).where(eq(schema.notifications.userId, userId))).filter(
      (n) => n.kind === "approval" && !n.doneAt,
    );
  expect(await open(bia.id)).toHaveLength(1);

  await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { ownerUserId: dani.id }, { pubsub: f.pubsub });
  const [moved] = await f.db.select().from(schema.approvals);
  expect(moved?.ownerUserId).toBe(dani.id);
  expect(moved?.approvers?.label).toContain("dani");
  expect(moved?.approvers?.label).not.toContain("bia");
  expect(await open(bia.id)).toHaveLength(0);
  expect(await open(dani.id)).toHaveLength(1);
  const [biaView] = await listApprovals(f.db, bia.id, f.org.id, { status: "pending" });
  expect(biaView?.canDecide ?? false).toBe(false);
  await expect(
    decideApproval({ db: f.db, pubsub: f.pubsub }, bia.id, f.org.id, row.id, { decision: "approve" }),
  ).rejects.toBeInstanceOf(ForbiddenError);
  expect((await orgOverview(f.db, dani.id, f.org.id)).approvalsWaitingForMe).toBe(1);
  await decideApproval({ db: f.db, pubsub: f.pubsub }, dani.id, f.org.id, row.id, { decision: "approve" });
});

test("a member removed: whoever inherits their agents decides its waiting approvals", async () => {
  const { bia, carla } = await memberAsks();
  await f.db.update(schema.agents).set({ ownerUserId: bia.id }).where(eq(schema.agents.id, f.agent.id));
  await ask(carla.id);
  const [row] = await f.db.select().from(schema.approvals);
  if (!row) throw new Error("no approval");
  await removeMember(f.db, f.owner.id, f.org.id, bia.id, { pubsub: f.pubsub });
  const [moved] = await f.db.select().from(schema.approvals);
  expect(moved?.ownerUserId).toBe(f.owner.id);
});

/** "Nunca perguntar": an approval only those who decide the agent's approvals would give is done, with a receipt. */
async function neverAsks(extra: Record<string, unknown> = {}) {
  const setup = await memberAsks(extra);
  await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { approvalsLevel: "never" });
  return setup;
}

test("an agent that never asks does at once what its rules send to its owner, with a receipt for them", async () => {
  const { results } = await neverAsks({ people: [f.owner.name] });
  await ask(f.owner.id);
  expect(await runStatus()).toBe("done");
  expect(await f.db.select().from(schema.approvals)).toHaveLength(0);
  expect(results.at(-1)).toContain("No card");
  expect(results.at(-1)).toContain("select sum(total) from sales");
  const [receipt] = await f.db.select().from(schema.agentActions);
  expect(receipt?.kind).toBe("approval.unasked");
  expect(receipt?.params).toEqual({ summary: "Query last month's sales", people: [f.owner.id] });
  expect(receipt?.messageId).toBeTruthy();
});

test("nobody named asks the owner: done at once too", async () => {
  await neverAsks();
  await ask(f.owner.id);
  expect(await runStatus()).toBe("done");
  const [receipt] = await f.db.select().from(schema.agentActions);
  expect(receipt?.params).toEqual({ summary: "Query last month's sales", people: [f.owner.id] });
});

test("a role, or someone who doesn't decide its approvals, still gets the card at never", async () => {
  const { bia } = await neverAsks({ role: "diretoria" });
  await ask(bia.id);
  expect(await runStatus()).toBe("waiting_approval");
  expect(await f.db.select().from(schema.agentActions)).toHaveLength(0);
});

test("a named member who doesn't decide the agent's approvals gets the card at never", async () => {
  const { bia } = await neverAsks({ people: ["carla"] });
  await ask(bia.id);
  expect(await runStatus()).toBe("waiting_approval");
});

test("Ask me next time: the owner's own choice brings the card back", async () => {
  await neverAsks();
  await f.db
    .update(schema.organizationMembers)
    .set({ chatPrefs: { approvalCards: true } })
    .where(eq(schema.organizationMembers.userId, f.owner.id));
  await ask(f.owner.id);
  expect(await runStatus()).toBe("waiting_approval");
});

test("an agent with no owner, asked by a member who doesn't decide it: nobody would be asked, so the card opens", async () => {
  const { bia } = await neverAsks();
  await f.db
    .update(schema.agents)
    .set({ ownerUserId: null, ownerRoleId: null })
    .where(eq(schema.agents.id, f.agent.id));
  await ask(bia.id);
  expect(await runStatus()).toBe("waiting_approval");
  expect(await f.db.select().from(schema.agentActions)).toHaveLength(0);
});
