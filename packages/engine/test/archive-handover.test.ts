import { afterEach, expect, test } from "bun:test";
import { and, eq, schema } from "@agenteschat/db";
import {
  AGENT_ARCHIVED_REASON,
  addChannelMember,
  archiveAgent,
  archiveImpact,
  createAgent,
  createChannel,
  createIssue,
  getMembership,
  unarchiveAgent,
  updateChannel,
  updateIssue,
} from "../src";
import { type Fixture, setup } from "./fixtures";
import { channelRoutine, routineRow } from "./routine-fixtures";

let f: Fixture;
afterEach(() => f?.close());

const deps = () => ({ db: f.db, pubsub: f.pubsub });
const owner = () => ({ type: "person" as const, userId: f.owner.id });
const addAgent = (name: string, role: string) =>
  createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name, handle: name.toLowerCase(), role, credentialId: f.credential.id },
    { model: "claude-sonnet-5-5" },
  );
async function impact() {
  const membership = await getMembership(f.db, f.owner.id, f.org.id);
  if (!membership) throw new Error("no membership");
  return archiveImpact(f.db, f.owner.id, f.org.id, f.agent.id, membership);
}
const assigneesOf = async (issueId: string) =>
  (
    await f.db
      .select({ id: schema.issueAssignees.assigneeId })
      .from(schema.issueAssignees)
      .where(eq(schema.issueAssignees.issueId, issueId))
  ).map((r) => r.id);

async function waitingApproval() {
  const [row] = await f.db
    .insert(schema.approvals)
    .values({
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: f.general.id,
      threadRootId: crypto.randomUUID(),
      toolUseId: "tool-1",
      tool: "github_merge",
      scope: "github:pr.merge",
      params: { pr: 42 },
      actionHash: "hash",
      title: "Merge PR #42",
      expiresAt: new Date(Date.now() + 86_400_000),
    })
    .returning();
  if (!row) throw new Error("no approval");
  return row;
}

/** @dev with a routine in #general, an open and a done task, a channel it leads and a request waiting. */
async function busyDev() {
  const routine = await channelRoutine(f);
  const open = await createIssue(deps(), owner(), f.org.id, {
    title: "Revisar contrato",
    assignees: [{ type: "agent", id: f.agent.id }],
  });
  const done = await createIssue(deps(), owner(), f.org.id, {
    title: "Fechar o mês",
    assignees: [{ type: "agent", id: f.agent.id }],
  });
  await updateIssue(deps(), owner(), f.org.id, done.id, { status: "done" });
  const support = await createChannel(f.db, f.owner.id, f.org.id, { name: "suporte" });
  await addChannelMember(f.db, f.owner.id, f.org.id, support.id, { agentId: f.agent.id });
  await updateChannel(f.db, f.owner.id, f.org.id, support.id, { leadAgentId: f.agent.id });
  const approval = await waitingApproval();
  return { routine, open, done, support, approval };
}

test("the dialog's read counts each group, names a few, and suggests the agent with the same role", async () => {
  f = await setup();
  await busyDev();
  await addAgent("Ops", "Operations");
  const twin = await addAgent("Atlas", "developer");
  const seen = await impact();
  expect(seen.routines).toEqual({ count: 1, names: ["Avaliações"] });
  expect(seen.tasks.count).toBe(1);
  expect(seen.tasks.items.map((t) => t.title)).toEqual(["Revisar contrato"]);
  expect(seen.channels).toMatchObject({ count: 2, leads: ["suporte"], answers: ["general"] });
  expect(seen.approvals.count).toBe(1);
  expect(seen.suggested).toBe(twin.id);
  expect(seen.successors[0]).toBe(twin.id);
  expect(seen.successors).not.toContain(f.agent.id);
});

test("archiving hands routines, open tasks and channels to the chosen agent and cancels what waited", async () => {
  f = await setup();
  const { routine, open, done, support, approval } = await busyDev();
  const atlas = await addAgent("Atlas", "Developer");
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { agentId: atlas.id });
  const choice = { routines: atlas.id, tasks: atlas.id, channels: atlas.id };

  const out = await archiveAgent(f.db, f.owner.id, f.org.id, f.agent.id, f.pubsub, false, choice);

  expect(out).toEqual({ routines: 1, routinesKept: 0, tasks: 1, channels: 2 });
  const moved = await routineRow(f, routine.id);
  expect(moved).toMatchObject({ agentId: atlas.id, active: true });
  expect(await assigneesOf(open.id)).toEqual([atlas.id]);
  expect(await assigneesOf(done.id)).toEqual([]);
  const [lead] = await f.db.select().from(schema.channels).where(eq(schema.channels.id, support.id));
  expect(lead?.leadAgentId).toBe(atlas.id);
  const [joined] = await f.db
    .select()
    .from(schema.channelMembers)
    .where(and(eq(schema.channelMembers.channelId, support.id), eq(schema.channelMembers.agentId, atlas.id)));
  expect(joined?.autoReply).toBe(true);
  const [canceled] = await f.db.select().from(schema.approvals).where(eq(schema.approvals.id, approval.id));
  expect(canceled).toMatchObject({ status: "canceled", reason: AGENT_ARCHIVED_REASON });
});

test("left to nobody, routines pause and tasks go unassigned; Desfazer gives back the tasks and the routines", async () => {
  f = await setup();
  const { routine, open, done } = await busyDev();

  const out = await archiveAgent(f.db, f.owner.id, f.org.id, f.agent.id, f.pubsub);
  expect(out).toEqual({ routines: 0, routinesKept: 1, tasks: 0, channels: 0 });
  expect(await routineRow(f, routine.id)).toMatchObject({ active: false, pausedReason: "agent_archived" });
  expect(await assigneesOf(open.id)).toEqual([]);

  await unarchiveAgent(f.db, f.owner.id, f.org.id, f.agent.id, { pubsub: f.pubsub });
  expect(await assigneesOf(open.id)).toEqual([f.agent.id]);
  expect(await assigneesOf(done.id)).toEqual([f.agent.id]);
  expect(await routineRow(f, routine.id)).toMatchObject({ active: true, pausedReason: null });
});

test("tasks handed over stay with the new agent after Desfazer; a routine it can't run stays paused", async () => {
  f = await setup();
  const { routine, open } = await busyDev();
  // Not in #general, where the routine reports.
  const ops = await addAgent("Ops", "Operations");

  const out = await archiveAgent(f.db, f.owner.id, f.org.id, f.agent.id, f.pubsub, false, {
    routines: ops.id,
    tasks: ops.id,
  });
  expect(out).toMatchObject({ routines: 0, routinesKept: 1, tasks: 1 });
  expect(await routineRow(f, routine.id)).toMatchObject({ agentId: f.agent.id, pausedReason: "agent_archived" });

  await unarchiveAgent(f.db, f.owner.id, f.org.id, f.agent.id);
  expect(await assigneesOf(open.id)).toEqual([ops.id]);
});

test("an agent outside the team can't take over, and nothing is archived", async () => {
  f = await setup();
  await expect(
    archiveAgent(f.db, f.owner.id, f.org.id, f.agent.id, f.pubsub, false, { tasks: f.agent.id }),
  ).rejects.toMatchObject({ code: "agent.archive_successor" });
  const [still] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, f.agent.id));
  expect(still?.archivedAt).toBeNull();
});
