import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import { createAgent, insertMessage, rightHandId } from "../src";
import { recordToolCall } from "../src/agent-audit";
import { frictionProblems } from "../src/team-friction";
import { runTeamWatch } from "../src/team-watch";
import { type Fixture, setup } from "./fixtures";
import { notificationsOf } from "./routine-fixtures";

/**
 * "Atritos da equipe" (`team-friction.ts`): where the team trips over itself in a way only a person can fix, from stored
 * rows only, told once to the one person who can fix it as a plain row (no device rings).
 */

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const MIN = 60_000;
const HOUR = 60 * MIN;
const NOW = new Date("2026-11-11T15:00:00Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const problems = () => frictionProblems(f.db, f.org.id, NOW);
const causes = async () => (await problems()).map((p) => p.cause);
const watch = (now = NOW) => runTeamWatch(f.jobDeps, f.org.id, now);
const rows = () => notificationsOf(f, "team_watch");

const teammate = (name: string) =>
  createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name, handle: name.toLowerCase(), role: "Ops", credentialId: f.credential.id },
    { model: "claude-sonnet-5-5" },
  );

/** A run of `agentId` in #general, for rows that name one. */
const runOf = async (agentId: string, values: Partial<typeof schema.agentRuns.$inferInsert> = {}) => {
  const m = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "person", userId: f.owner.id },
    body: "oi",
  });
  const [run] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId,
      channelId: f.general.id,
      threadRootId: m.id,
      triggerMessageId: m.id,
      trigger: "mention",
      hop: 1,
      createdAt: ago(HOUR),
      ...values,
    })
    .returning();
  if (!run) throw new Error("no run");
  return run;
};

/** A connected app's own answer to a call (failed), as the gateway audits it. */
const appRefused = async (agentId: string, runId: string, at: Date, extra: Record<string, unknown> = {}) => {
  await recordToolCall(f.db, {
    orgId: f.org.id,
    agentId,
    runId,
    channelId: f.general.id,
    authority: null,
    tool: "ops_get_deploys",
    kind: "read",
    connector: "Ops",
    input: {},
    outcome: "failed",
    reason: `Refused (outside_caller): request ${crypto.randomUUID()} came from outside`,
    ...extra,
  });
  await f.db.update(schema.auditLog).set({ createdAt: at }).where(eq(schema.auditLog.runId, runId));
};

describe("what it finds", () => {
  test("access_gap: the same app refusal in two runs or more today; never a hiccup, a gateway refusal or a confidential run's", async () => {
    f = await setup({ rightHand: true });
    const one = await runOf(f.agent.id);
    const two = await runOf(f.agent.id);
    await appRefused(f.agent.id, one.id, ago(3 * HOUR));
    await appRefused(f.agent.id, one.id, ago(3 * HOUR));
    // One run retrying alone is its own business.
    expect(await causes()).toEqual([]);
    // Server errors, rate limits and another input are no wall.
    for (const reason of ["HTTP 503 Service Unavailable", "429 Too Many Requests"])
      for (const r of [one, two, two]) await appRefused(f.agent.id, r.id, ago(2 * HOUR), { reason });
    await appRefused(f.agent.id, two.id, ago(HOUR), { input: { title: "another" } });
    expect(await causes()).toEqual([]);
    await appRefused(f.agent.id, two.id, ago(HOUR));
    const [gap] = await problems();
    expect(gap).toMatchObject({ cause: "access_gap", name: "Ops", source: { agentId: f.agent.id } });
    expect(gap?.to).toEqual([f.owner.id]);

    // The gateway's own refusals say their way out; a confidential run's rows keep no reason.
    f.close();
    f = await setup({ rightHand: true });
    const runs = [await runOf(f.agent.id), await runOf(f.agent.id), await runOf(f.agent.id)];
    for (const r of runs.slice(0, 2)) await appRefused(f.agent.id, r.id, ago(HOUR), { refusal: "policy" });
    await appRefused(f.agent.id, runs[2]?.id ?? "", ago(HOUR), { confidential: true });
    expect(await causes()).toEqual([]);
  });

  test("routines_orphaned: an archived agent's dashboard routines still paused by the archive", async () => {
    f = await setup({ rightHand: true });
    const bia = await teammate("Bia");
    const routine = (target: Record<string, unknown>) =>
      f.db.insert(schema.routines).values({
        orgId: f.org.id,
        agentId: bia.id,
        name: "MRR",
        prompt: "atualiza",
        target,
        triggerType: "schedule",
        rule: { freq: "DAILY", hour: 9 } as never,
        createdByUserId: f.owner.id,
        active: false,
        pausedReason: "agent_archived",
      });
    await routine({ type: "channel", channelId: f.general.id });
    await f.db
      .update(schema.agents)
      .set({ archivedAt: ago(2 * HOUR) })
      .where(eq(schema.agents.id, bia.id));
    // A channel routine's people heard it when it paused.
    expect(await causes()).toEqual([]);
    await routine({ type: "widget", widgetId: crypto.randomUUID() });
    expect(await problems()).toMatchObject([{ cause: "routines_orphaned", name: "Bia", orElse: "manage_routines" }]);
  });
});

describe("approvals and plans", () => {
  test("always_candidate: approved by the same person every time this week, where Aprovar sempre is offered", async () => {
    f = await setup({ rightHand: true });
    const approval = async (status: "approved" | "refused", always = true) => {
      const run = await runOf(f.agent.id);
      await f.db.insert(schema.approvals).values({
        orgId: f.org.id,
        agentId: f.agent.id,
        channelId: f.general.id,
        threadRootId: run.threadRootId,
        runId: run.id,
        toolUseId: crypto.randomUUID(),
        tool: "run_code",
        scope: "computer:run",
        params: {},
        actionHash: crypto.randomUUID(),
        title: "Run code",
        expiresAt: NOW,
        status,
        decidedByUserId: f.owner.id,
        decidedAt: ago(HOUR),
        ...(always ? { approveAlways: { tool: "run_code", actions: [] } } : {}),
      });
    };
    for (let i = 0; i < 3; i++) await approval("approved", false);
    // Never offered "Aprovar sempre": nothing to suggest.
    expect(await causes()).toEqual([]);
    await approval("approved");
    expect(await problems()).toMatchObject([
      { cause: "always_candidate", name: "Dev", to: f.owner.id, needs: "approve_actions" },
    ]);
    // Refused once this week: the person still weighs each one.
    await approval("refused");
    expect(await causes()).toEqual([]);
  });

  test("plan_limit: one account holding two agents at its limit today, as a plain row even while one still waits", async () => {
    f = await setup({ rightHand: true });
    const ops = await teammate("Ops");
    const [machine] = await f.db
      .insert(schema.machines)
      .values({ orgId: f.org.id, name: "Mac", pairedByUserId: f.owner.id, lastSeenAt: NOW, online: true })
      .returning();
    const accountId = crypto.randomUUID();
    await f.db.insert(schema.machineAccounts).values({
      id: accountId,
      orgId: f.org.id,
      machineId: machine?.id ?? "",
      kind: "claude_code",
      label: "Time",
      status: "active",
      shared: true,
      createdBy: f.owner.id,
    });
    await f.db.update(schema.agents).set({ brainAccountId: accountId }).where(eq(schema.agents.orgId, f.org.id));
    const waited = (agentId: string) =>
      insertMessage(f.db, {
        orgId: f.org.id,
        channelId: f.general.id,
        author: { type: "agent", agentId, runId: null, hop: 1, stretchId: null },
        body: "The plan hit its limit.",
        meta: { usageWait: { code: "plan_limit" } },
        createdAt: ago(2 * HOUR),
      });
    await waited(f.agent.id);
    await waited(f.agent.id);
    // One agent alone waiting is its own status line.
    expect(await causes()).toEqual([]);
    // The right hand's wait is on some person's own plan, whatever account its row has.
    await waited((await rightHandId(f.db, f.org.id)) ?? "");
    expect(await causes()).toEqual([]);
    await waited(ops.id);
    expect(await problems()).toMatchObject([{ cause: "plan_limit", id: accountId, to: f.owner.id }]);
    await runOf(ops.id, { status: "waiting_input", transcript: { waitingForBrain: { code: "plan_limit" } } });
    await watch();
    expect(await rows()).toMatchObject([{ waiting: false, latest: { reason: "plan_limit" } }]);
    // The next day's limit is the same week's: no second row.
    await f.db
      .update(schema.notifications)
      .set({ doneAt: NOW, doneByUser: true })
      .where(eq(schema.notifications.orgId, f.org.id));
    await waited(f.agent.id);
    await waited(ops.id);
    await watch(new Date(NOW.getTime() + 10 * MIN));
    expect((await rows()).filter((r) => !r.doneAt)).toEqual([]);
  });
});

describe("how it tells", () => {
  test("a plain row to the agent's owner, told once; it leaves by itself once the wall is gone", async () => {
    f = await setup({ rightHand: true });
    const one = await runOf(f.agent.id);
    const two = await runOf(f.agent.id);
    for (const r of [one, one, two]) await appRefused(f.agent.id, r.id, ago(HOUR));
    await watch();
    const [row] = await rows();
    expect(row).toMatchObject({
      userId: f.owner.id,
      waiting: false,
      source: { agentId: f.agent.id },
      latest: { reason: "access_gap", names: ["Ops"] },
    });
    expect(String(row?.latest.text)).toContain("Ops");
    expect(String(row?.latest.text)).not.toContain("ops_get_deploys");
    // No message or call text in it.
    expect(JSON.stringify(row?.latest)).not.toContain("outside_caller");
    await watch(new Date(NOW.getTime() + 10 * MIN));
    expect(await rows()).toHaveLength(1);
    // A day later the refusals are old: the row is done.
    await watch(new Date(NOW.getTime() + 25 * HOUR));
    expect((await rows())[0]?.doneAt).not.toBeNull();
  });

  test("the team rubbing has its own day's limit: it never holds back a row about something broken, nor is held by one", async () => {
    f = await setup({ rightHand: true });
    const told = (reasons: string[]) =>
      f.db.insert(schema.notifications).values(
        reasons.map((reason, n) => ({
          orgId: f.org.id,
          userId: f.owner.id,
          kind: "team_watch",
          groupKey: `team_watch:${reason}:old${n}`,
          latest: { reason },
          doneAt: NOW,
          doneByUser: true,
        })),
      );
    // Three broken things told today: a wall is still told.
    await told(["computer", "budget_out", "sign_in"]);
    const one = await runOf(f.agent.id);
    const two = await runOf(f.agent.id);
    for (const r of [one, one, two]) await appRefused(f.agent.id, r.id, ago(HOUR));
    await watch();
    expect((await rows()).filter((r) => !r.doneAt)).toMatchObject([{ latest: { reason: "access_gap" } }]);
    // Three of the team rubbing told today: the next waits for tomorrow.
    f.close();
    f = await setup({ rightHand: true });
    await told(["plan_limit", "always_candidate", "routines_orphaned"]);
    const three = await runOf(f.agent.id);
    const four = await runOf(f.agent.id);
    for (const r of [three, three, four]) await appRefused(f.agent.id, r.id, ago(HOUR));
    await watch();
    expect((await rows()).filter((r) => !r.doneAt)).toEqual([]);
  });
});
