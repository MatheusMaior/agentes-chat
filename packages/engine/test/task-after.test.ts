import { afterEach, describe, expect, test } from "bun:test";
import { and, eq, schema } from "@agenteschat/db";
import {
  announceTaskConversation,
  askAgentToImplement,
  commentIssue,
  createAgent,
  createArtifact,
  createIssue,
  getIssue,
  listIssueActivity,
  NEW_AGENT_DEFAULTS,
  openTaskConversation,
  postPersonMessage,
  queueAfterMerged,
  runAuthorityById,
  startWaitingTasks,
  TASK_AFTER_JOB,
  updateIssue,
  type WorkActor,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  await f?.close();
});

const person = (userId: string) => ({ type: "person" as const, userId });
const a = (id: string): WorkActor => ({ type: "agent", id });
const deps = () => ({ db: f.db, pubsub: f.pubsub });
const afterJobs = (issueId: string) =>
  f.db
    .select()
    .from(schema.outbox)
    .where(and(eq(schema.outbox.kind, TASK_AFTER_JOB), eq(schema.outbox.orgId, f.org.id)))
    .then((rows) => rows.filter((r) => (r.payload as { issueId?: string }).issueId === issueId));
const runsOf = (issueId: string) => f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.issueId, issueId));

describe('"Depois de": a task that waits on another', () => {
  test("the order shows on the task and in its history; a task can't wait on itself or on one that waits on it", async () => {
    f = await setup();
    const owner = person(f.owner.id);
    const first = await createIssue(deps(), owner, f.org.id, { title: "Migrate the table" });
    const second = await createIssue(deps(), owner, f.org.id, { title: "Use the new table" });
    const set = await updateIssue(deps(), owner, f.org.id, second.id, { afterIssueId: first.id });
    expect(set.after).toEqual({ id: first.id, number: first.number, title: "Migrate the table", status: "todo" });
    const history = await listIssueActivity(f.db, owner, f.org.id, second.id);
    expect(history.find((e) => e.event === "after_set")).toMatchObject({
      textCode: "after_set",
      textParams: { number: String(first.number) },
    });

    await expect(updateIssue(deps(), owner, f.org.id, second.id, { afterIssueId: second.id })).rejects.toThrow(
      "can't wait on itself",
    );
    await expect(updateIssue(deps(), owner, f.org.id, first.id, { afterIssueId: second.id })).rejects.toThrow(
      "can't wait on itself",
    );

    const cleared = await updateIssue(deps(), owner, f.org.id, second.id, { afterIssueId: null });
    expect(cleared.after).toBeNull();
    const events = (await listIssueActivity(f.db, owner, f.org.id, second.id)).map((e) => e.event);
    expect(events).toContain("after_cleared");
  });

  test("when the first is done, the next one's agent starts on it by itself, in the name of who set the order", async () => {
    f = await setup();
    const owner = person(f.owner.id);
    const first = await createIssue(deps(), owner, f.org.id, { title: "Part 1" });
    const second = await createIssue(deps(), owner, f.org.id, {
      title: "Part 2",
      assignees: [a(f.agent.id)],
      afterIssueId: first.id,
    });
    expect(second.after?.number).toBe(first.number);
    expect(await runsOf(second.id)).toHaveLength(0);

    // Not done yet: nothing waits to start.
    await updateIssue(deps(), owner, f.org.id, first.id, { status: "in_progress" });
    expect(await afterJobs(first.id)).toHaveLength(0);

    await updateIssue(deps(), owner, f.org.id, first.id, { status: "done" });
    expect(await afterJobs(first.id)).toHaveLength(1);
    expect(await startWaitingTasks(deps(), f.org.id, first.id)).toBe(1);

    const started = await getIssue(f.db, owner, f.org.id, { id: second.id });
    expect(started.status).toBe("in_progress");
    expect((await runsOf(second.id)).map((r) => r.agentId)).toEqual([f.agent.id]);
    const asked = (await listIssueActivity(f.db, owner, f.org.id, second.id)).find((e) => e.event === "agent_asked");
    expect(asked).toMatchObject({ author: { type: "person", id: f.owner.id }, auto: true });

    // The job again (a retry): it doesn't start a second time.
    expect(await startWaitingTasks(deps(), f.org.id, first.id)).toBe(0);
    expect(await runsOf(second.id)).toHaveLength(1);
  });

  test("it starts in the name of who last changed what it asks, and never as someone who can't talk to its agent", async () => {
    f = await setup();
    const owner = person(f.owner.id);
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    const first = await createIssue(deps(), owner, f.org.id, { title: "Part 1" });
    const waiting = (title: string) =>
      createIssue(deps(), owner, f.org.id, { title, assignees: [a(f.agent.id)], afterIssueId: first.id });
    const [hers, still, nobodys] = [await waiting("Part 2"), await waiting("Part 3"), await waiting("Part 4")];
    await updateIssue(deps(), person(bia.id), f.org.id, hers.id, { description: "Do it this way." });
    // What it asks is as it was: the order stays its person's.
    await updateIssue(deps(), person(bia.id), f.org.id, still.id, {
      priority: "high",
      assignees: [a(f.agent.id), { type: "person", id: bia.id }],
    });
    const alone = { type: "agent" as const, agentId: f.agent.id, channelId: f.general.id, runId: crypto.randomUUID() };
    await updateIssue(deps(), alone, f.org.id, nobodys.id, { description: "Written with nobody behind it." });
    await updateIssue(deps(), owner, f.org.id, first.id, { status: "done" });
    expect(await startWaitingTasks(deps(), f.org.id, first.id)).toBe(2);
    const askedBy = async (id: string) =>
      (await listIssueActivity(f.db, owner, f.org.id, id)).find((e) => e.event === "agent_asked")?.author.id;
    expect([await askedBy(hers.id), await askedBy(still.id), await askedBy(nobodys.id)]).toEqual([
      bia.id,
      f.owner.id,
      undefined,
    ]);

    const second = await createIssue(deps(), owner, f.org.id, { title: "Part 5" });
    const last = await createIssue(deps(), owner, f.org.id, {
      title: "Part 6",
      assignees: [a(f.agent.id)],
      afterIssueId: second.id,
    });
    await f.db.update(schema.agents).set({ audienceMode: "owner" }).where(eq(schema.agents.id, f.agent.id));
    await updateIssue(deps(), person(bia.id), f.org.id, last.id, { title: "Part 6, her way" });
    expect(await startWaitingTasks(deps(), f.org.id, second.id)).toBe(0);
  });

  test("a file someone adds in its conversation is part of what it asks: it starts in their name", async () => {
    f = await setup();
    const owner = person(f.owner.id);
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    const first = await createIssue(deps(), owner, f.org.id, { title: "Part 1" });
    const waiting = (title: string) =>
      createIssue(deps(), owner, f.org.id, { title, assignees: [a(f.agent.id)], afterIssueId: first.id });
    const [commented, said, untouched] = [await waiting("Part 2"), await waiting("Part 3"), await waiting("Part 4")];
    const file = async (name: string) =>
      (
        await createArtifact(f.artifactDeps, { type: "person", userId: bia.id }, f.org.id, {
          title: name,
          content: { kind: "document", markdown: "x" },
        })
      ).id;
    await commentIssue(deps(), person(bia.id), f.org.id, untouched.id, "No file here");
    await commentIssue(deps(), person(bia.id), f.org.id, commented.id, "", { attachmentIds: [await file("a.md")] });
    const at = await openTaskConversation(f.db, person(bia.id), f.org.id, said.id);
    const message = await postPersonMessage(deps(), bia.id, f.org.id, at.channelId, {
      body: "Use this one",
      threadId: at.rootId,
      attachments: [await file("b.md")],
    });
    await announceTaskConversation(deps(), f.org.id, message.id);
    const by = async (id: string) =>
      (await f.db.select().from(schema.issues).where(eq(schema.issues.id, id))).map((i) => [
        i.artifactIds.length,
        i.afterBy,
      ])[0];
    expect(await by(commented.id)).toEqual([1, bia.id]);
    expect(await by(said.id)).toEqual([1, bia.id]);
    expect(await by(untouched.id)).toEqual([0, f.owner.id]);
  });

  // PGlite has one connection: who set the order, looked up on the shared handle inside the insert's transaction, hung it.
  test("an agent in a run makes a task that waits on another", async () => {
    f = await setup();
    const first = await createIssue(deps(), person(f.owner.id), f.org.id, { title: "Part 1" });
    const agent = { type: "agent" as const, agentId: f.agent.id, channelId: f.general.id, runId: crypto.randomUUID() };
    const second = await createIssue(deps(), agent, f.org.id, { title: "Part 2", afterIssueId: first.id });
    expect(second.after?.number).toBe(first.number);
  }, 10_000);

  test("one already started with Começar agora, or with no agent, is left as it is", async () => {
    f = await setup();
    const owner = person(f.owner.id);
    const first = await createIssue(deps(), owner, f.org.id, { title: "Part 1" });
    const early = await createIssue(deps(), owner, f.org.id, {
      title: "Started early",
      assignees: [a(f.agent.id)],
      afterIssueId: first.id,
    });
    const people = await createIssue(deps(), owner, f.org.id, { title: "For people", afterIssueId: first.id });
    await askAgentToImplement(deps(), f.owner.id, f.org.id, early.id, f.agent.id);
    await updateIssue(deps(), owner, f.org.id, first.id, { status: "done" });
    expect(await startWaitingTasks(deps(), f.org.id, first.id)).toBe(0);
    expect(await runsOf(early.id)).toHaveLength(1);
    expect(await runsOf(people.id)).toHaveLength(0);
  });

  test("a merged pull request linked to the first starts the next one", async () => {
    f = await setup();
    const owner = person(f.owner.id);
    const url = "https://github.com/example/app/pull/7";
    const first = await createIssue(deps(), owner, f.org.id, { title: "Part 1" });
    await updateIssue(deps(), owner, f.org.id, first.id, { addPullRequest: { number: 7, url } });
    await queueAfterMerged(f.db, f.org.id, url);
    expect(await afterJobs(first.id)).toHaveLength(1);
    await queueAfterMerged(f.db, f.org.id, "https://github.com/example/app/pull/8");
    expect(await afterJobs(first.id)).toHaveLength(1);
  });

  test("a private task waited on shows its number and state, never its title, on a task everyone sees", async () => {
    f = await setup();
    const owner = person(f.owner.id);
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    const secret = await createIssue(deps(), owner, f.org.id, {
      title: "Salary review",
      audience: { mode: "people", userIds: [f.owner.id] },
    });
    const open = await createIssue(deps(), owner, f.org.id, { title: "Announce", afterIssueId: secret.id });
    expect(open.after).toMatchObject({ number: secret.number, title: null, status: "todo" });
    // Bia can't see the private one, so she can't make a task wait on it.
    const mine = await createIssue(deps(), person(bia.id), f.org.id, { title: "Mine" });
    await expect(updateIssue(deps(), person(bia.id), f.org.id, mine.id, { afterIssueId: secret.id })).rejects.toThrow(
      "does not exist",
    );
  });

  test("regression: agent creates predecessor and dependent without person behind the run, then closes predecessor; dependent wakes once and stays unattended", async () => {
    f = await setup();
    const owner = person(f.owner.id);
    const worker = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "Leo", handle: "leo", role: "Operations" },
      NEW_AGENT_DEFAULTS,
    );
    const planner = {
      type: "agent" as const,
      agentId: f.agent.id,
      channelId: f.general.id,
      runId: crypto.randomUUID(),
    };
    const first = await createIssue(deps(), planner, f.org.id, {
      title: "Step 1: gather data",
      assignees: [a(f.agent.id)],
    });
    const second = await createIssue(deps(), planner, f.org.id, {
      title: "Step 2: send summary",
      assignees: [a(worker.id)],
      afterIssueId: first.id,
    });
    expect(second.after).toMatchObject({ id: first.id, number: first.number, status: "todo" });

    // Predecessor still open (todo, in_progress, in_review): no unlock job, no wake-up, no run.
    for (const status of ["in_progress", "in_review"] as const) {
      await updateIssue(deps(), planner, f.org.id, first.id, { status });
      expect(await afterJobs(first.id)).toHaveLength(0);
      expect(await runsOf(second.id)).toHaveLength(0);
    }

    // Predecessor closed by an agent: unlock job queued, idle owner agent of B woken once.
    await updateIssue(deps(), planner, f.org.id, first.id, { status: "done" });
    expect(await afterJobs(first.id)).toHaveLength(1);
    expect(await startWaitingTasks(deps(), f.org.id, first.id)).toBe(1);

    const started = await getIssue(f.db, owner, f.org.id, { id: second.id });
    expect(started.status).toBe("in_progress");
    const runs = await runsOf(second.id);
    expect(runs).toHaveLength(1);
    const run = runs[0];
    if (!run) throw new Error("expected one run");
    expect(run.agentId).toBe(worker.id);
    // Unattended authority is preserved: never borrows a person's authority.
    expect(await runAuthorityById(f.db, f.org.id, run.id)).toMatchObject({
      kind: "unattended",
      personId: null,
      reason: "agent",
    });

    // Wake-up message posted in the dependent task's conversation and outbox run job queued once.
    const conversation = started.conversation;
    if (!conversation) throw new Error("expected task conversation");
    const startMessages = (
      await f.db
        .select()
        .from(schema.messages)
        .where(and(eq(schema.messages.orgId, f.org.id), eq(schema.messages.channelId, conversation.channelId)))
    ).filter((m) => (m.meta as { issueWorkStart?: boolean }).issueWorkStart === true);
    expect(startMessages).toHaveLength(1);
    const runJobs = await f.db
      .select()
      .from(schema.outbox)
      .where(and(eq(schema.outbox.kind, "agent_run.execute"), eq(schema.outbox.orgId, f.org.id)));
    expect(runJobs.filter((j) => (j.payload as { runId?: string }).runId === run.id)).toHaveLength(1);

    const asked = (await listIssueActivity(f.db, owner, f.org.id, second.id)).filter((e) => e.event === "agent_asked");
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ author: { type: "agent", id: f.agent.id }, auto: true });

    // Reprocessing, editing, or reopening and re-closing predecessor never triggers a second notice or run.
    await updateIssue(deps(), planner, f.org.id, first.id, { status: "in_review" });
    await updateIssue(deps(), planner, f.org.id, first.id, { status: "done" });
    expect(await startWaitingTasks(deps(), f.org.id, first.id)).toBe(0);
    expect(await runsOf(second.id)).toHaveLength(1);
    expect(
      (
        await f.db
          .select()
          .from(schema.messages)
          .where(and(eq(schema.messages.orgId, f.org.id), eq(schema.messages.channelId, conversation.channelId)))
      ).filter((m) => (m.meta as { issueWorkStart?: boolean }).issueWorkStart === true),
    ).toHaveLength(1);
  });

  test("concurrent unlock jobs never start a waiting task twice", async () => {
    f = await setup();
    const owner = person(f.owner.id);
    const first = await createIssue(deps(), owner, f.org.id, { title: "Predecessor" });
    const byPerson = await createIssue(deps(), owner, f.org.id, {
      title: "Dependent by person",
      assignees: [a(f.agent.id)],
      afterIssueId: first.id,
    });
    const planner = {
      type: "agent" as const,
      agentId: f.agent.id,
      channelId: f.general.id,
      runId: crypto.randomUUID(),
    };
    const byAgent = await createIssue(deps(), planner, f.org.id, {
      title: "Dependent by agent",
      assignees: [a(f.agent.id)],
      afterIssueId: first.id,
    });

    await updateIssue(deps(), owner, f.org.id, first.id, { status: "done" });
    const results = await Promise.all([
      startWaitingTasks(deps(), f.org.id, first.id),
      startWaitingTasks(deps(), f.org.id, first.id),
    ]);
    expect(results[0] + results[1]).toBe(2);
    expect(await runsOf(byPerson.id)).toHaveLength(1);
    expect(await runsOf(byAgent.id)).toHaveLength(1);
  });

  test("linking a dependent after the predecessor is already done still queues its unlock once", async () => {
    f = await setup();
    const owner = person(f.owner.id);
    const first = await createIssue(deps(), owner, f.org.id, { title: "Already finished" });
    await updateIssue(deps(), owner, f.org.id, first.id, { status: "done" });
    const beforeJobs = (await afterJobs(first.id)).length;
    await Bun.sleep(2);

    const createdAfter = await createIssue(deps(), owner, f.org.id, {
      title: "Created after done",
      assignees: [a(f.agent.id)],
      afterIssueId: first.id,
    });
    expect(await afterJobs(first.id)).toHaveLength(beforeJobs + 1);
    await Bun.sleep(2);

    const linkedAfter = await createIssue(deps(), owner, f.org.id, {
      title: "Linked after done",
      assignees: [a(f.agent.id)],
    });
    await updateIssue(deps(), owner, f.org.id, linkedAfter.id, { afterIssueId: first.id });
    expect(await afterJobs(first.id)).toHaveLength(beforeJobs + 2);

    expect(await startWaitingTasks(deps(), f.org.id, first.id)).toBe(2);
    expect(await runsOf(createdAfter.id)).toHaveLength(1);
    expect(await runsOf(linkedAfter.id)).toHaveLength(1);
    expect(await startWaitingTasks(deps(), f.org.id, first.id)).toBe(0);
  });

  test.each(["person", "agent"] as const)(
    "mid-flight link removal, retargeting, or assignee swap aborts before admitting or starting (%s path)",
    async (mode) => {
      const admittedAgents = async (issueId: string) => {
        const [row] = await f.db
          .select({ channelId: schema.issues.conversationChannelId })
          .from(schema.issues)
          .where(eq(schema.issues.id, issueId));
        if (!row?.channelId) return [];
        const members = await f.db
          .select({ agentId: schema.channelMembers.agentId })
          .from(schema.channelMembers)
          .where(eq(schema.channelMembers.channelId, row.channelId));
        return members.flatMap((m) => (m.agentId ? [m.agentId] : []));
      };

      const withMidFlightMutation = (mutate: () => Promise<void>) => {
        let ran = false;
        return {
          db: f.db,
          pubsub: {
            ...f.pubsub,
            async publish(channel: string, event: Parameters<typeof f.pubsub.publish>[1]) {
              await f.pubsub.publish(channel, event);
              if (!ran) {
                ran = true;
                await mutate();
              }
            },
          },
        };
      };

      f = await setup();
      const owner = person(f.owner.id);
      const otherAgent = await createAgent(
        f.db,
        f.owner.id,
        f.org.id,
        { name: "Mira", handle: "mira", role: "Review" },
        NEW_AGENT_DEFAULTS,
      );
      const actor =
        mode === "person"
          ? owner
          : { type: "agent" as const, agentId: f.agent.id, channelId: f.general.id, runId: crypto.randomUUID() };

      const first = await createIssue(deps(), owner, f.org.id, { title: `First (${mode})` });
      const otherPred = await createIssue(deps(), owner, f.org.id, { title: `Other predecessor (${mode})` });

      // Lead task triggers the first pubsub publish while the other three are already in startWaitingTasks's selection.
      const lead = await createIssue(deps(), actor, f.org.id, {
        title: `Lead (${mode})`,
        assignees: [a(f.agent.id)],
        afterIssueId: first.id,
      });
      const cleared = await createIssue(deps(), actor, f.org.id, {
        title: `Cleared link (${mode})`,
        assignees: [a(f.agent.id)],
        afterIssueId: first.id,
      });
      const retargeted = await createIssue(deps(), actor, f.org.id, {
        title: `Retargeted link (${mode})`,
        assignees: [a(f.agent.id)],
        afterIssueId: first.id,
      });
      const reassigned = await createIssue(deps(), actor, f.org.id, {
        title: `Reassigned (${mode})`,
        assignees: [a(f.agent.id)],
        afterIssueId: first.id,
      });

      await updateIssue(deps(), owner, f.org.id, first.id, { status: "done" });

      const started = await startWaitingTasks(
        withMidFlightMutation(async () => {
          await updateIssue(deps(), owner, f.org.id, cleared.id, { afterIssueId: null });
          await updateIssue(deps(), owner, f.org.id, retargeted.id, { afterIssueId: otherPred.id });
          await updateIssue(deps(), owner, f.org.id, reassigned.id, { assignees: [a(otherAgent.id)] });
        }),
        f.org.id,
        first.id,
      );

      expect(started).toBe(1);
      expect(await runsOf(lead.id)).toHaveLength(1);

      for (const skipped of [cleared, retargeted, reassigned]) {
        expect(await runsOf(skipped.id)).toHaveLength(0);
        expect((await getIssue(f.db, owner, f.org.id, { id: skipped.id })).status).toBe("todo");
        expect(await admittedAgents(skipped.id)).toEqual([]);
      }
    },
  );

  test("mid-flight authority loss aborts before admitting or starting on the person path", async () => {
    f = await setup();
    const owner = person(f.owner.id);
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    const first = await createIssue(deps(), owner, f.org.id, { title: "First authority check" });
    const lead = await createIssue(deps(), owner, f.org.id, {
      title: "Lead authority check",
      assignees: [a(f.agent.id)],
      afterIssueId: first.id,
    });
    const restricted = await createIssue(deps(), owner, f.org.id, {
      title: "Restricted mid-flight",
      assignees: [a(f.agent.id)],
      afterIssueId: first.id,
    });
    // Bia owns the order initially (agent is still open to everyone).
    await updateIssue(deps(), person(bia.id), f.org.id, restricted.id, { description: "Bia's wording" });
    await updateIssue(deps(), owner, f.org.id, first.id, { status: "done" });

    let ran = false;
    const started = await startWaitingTasks(
      {
        db: f.db,
        pubsub: {
          ...f.pubsub,
          async publish(channel, event) {
            await f.pubsub.publish(channel, event);
            if (!ran) {
              ran = true;
              // Between selection and dispatch, the agent becomes owner-only so Bia can no longer talk to it.
              await f.db.update(schema.agents).set({ audienceMode: "owner" }).where(eq(schema.agents.id, f.agent.id));
            }
          },
        },
      },
      f.org.id,
      first.id,
    );

    expect(started).toBe(1);
    expect(await runsOf(lead.id)).toHaveLength(1);
    expect(await runsOf(restricted.id)).toHaveLength(0);
    expect((await getIssue(f.db, owner, f.org.id, { id: restricted.id })).status).toBe("todo");
    const [row] = await f.db
      .select({ channelId: schema.issues.conversationChannelId })
      .from(schema.issues)
      .where(eq(schema.issues.id, restricted.id));
    expect(row?.channelId).toBeNull();
  });

  test("archived creator: executor never assumes creator identity, refuses admission/start and audits reason", async () => {
    f = await setup();
    const owner = person(f.owner.id);
    const executor = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "Nora", handle: "nora", role: "Operations" },
      NEW_AGENT_DEFAULTS,
    );
    const creator = {
      type: "agent" as const,
      agentId: f.agent.id,
      channelId: f.general.id,
      runId: crypto.randomUUID(),
    };
    const first = await createIssue(deps(), creator, f.org.id, { title: "Step A (archived creator)" });
    const dependent = await createIssue(deps(), creator, f.org.id, {
      title: "Step B (archived creator)",
      assignees: [a(executor.id)],
      afterIssueId: first.id,
    });

    await f.db.update(schema.agents).set({ archivedAt: new Date() }).where(eq(schema.agents.id, f.agent.id));
    await updateIssue(deps(), owner, f.org.id, first.id, { status: "done" });

    expect(await startWaitingTasks(deps(), f.org.id, first.id)).toBe(0);
    expect(await runsOf(dependent.id)).toHaveLength(0);
    expect((await getIssue(f.db, owner, f.org.id, { id: dependent.id })).status).toBe("todo");

    const [row] = await f.db
      .select({ channelId: schema.issues.conversationChannelId })
      .from(schema.issues)
      .where(eq(schema.issues.id, dependent.id));
    expect(row?.channelId).toBeNull();

    const audits = await f.db
      .select()
      .from(schema.auditLog)
      .where(
        and(
          eq(schema.auditLog.orgId, f.org.id),
          eq(schema.auditLog.action, "issue.after_start_skipped"),
          eq(schema.auditLog.targetId, dependent.id),
        ),
      );
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      actorType: "system",
      actorId: null,
      outcome: "refused",
      details: { reason: "creator_archived", agentId: executor.id, creatorId: f.agent.id },
    });
  });

  test("missing or removed creator: executor never assumes creator identity, refuses admission/start and audits reason", async () => {
    f = await setup();
    const owner = person(f.owner.id);
    const executor = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "Otto", handle: "otto", role: "Operations" },
      NEW_AGENT_DEFAULTS,
    );
    const creator = {
      type: "agent" as const,
      agentId: f.agent.id,
      channelId: f.general.id,
      runId: crypto.randomUUID(),
    };
    const first = await createIssue(deps(), creator, f.org.id, { title: "Step A (removed creator)" });
    const dependent = await createIssue(deps(), creator, f.org.id, {
      title: "Step B (removed creator)",
      assignees: [a(executor.id)],
      afterIssueId: first.id,
    });

    // Creator agent record no longer exists (removed/absent).
    const missingCreatorId = crypto.randomUUID();
    await f.db.update(schema.issues).set({ createdById: missingCreatorId }).where(eq(schema.issues.id, dependent.id));
    await updateIssue(deps(), owner, f.org.id, first.id, { status: "done" });

    expect(await startWaitingTasks(deps(), f.org.id, first.id)).toBe(0);
    expect(await runsOf(dependent.id)).toHaveLength(0);
    expect((await getIssue(f.db, owner, f.org.id, { id: dependent.id })).status).toBe("todo");

    const [row] = await f.db
      .select({ channelId: schema.issues.conversationChannelId })
      .from(schema.issues)
      .where(eq(schema.issues.id, dependent.id));
    expect(row?.channelId).toBeNull();

    const audits = await f.db
      .select()
      .from(schema.auditLog)
      .where(
        and(
          eq(schema.auditLog.orgId, f.org.id),
          eq(schema.auditLog.action, "issue.after_start_skipped"),
          eq(schema.auditLog.targetId, dependent.id),
        ),
      );
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      actorType: "system",
      actorId: null,
      outcome: "refused",
      details: { reason: "creator_missing", agentId: executor.id, creatorId: missingCreatorId },
    });
  });

  test("mid-flight executor authority loss aborts before admitting or starting and audits reason (agent and person paths)", async () => {
    f = await setup();
    const owner = person(f.owner.id);
    const blockedExecutor = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "Rita", handle: "rita", role: "Operations" },
      NEW_AGENT_DEFAULTS,
    );
    const archivedExecutor = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "Sam", handle: "sam", role: "Operations" },
      NEW_AGENT_DEFAULTS,
    );
    const creator = {
      type: "agent" as const,
      agentId: f.agent.id,
      channelId: f.general.id,
      runId: crypto.randomUUID(),
    };
    const first = await createIssue(deps(), owner, f.org.id, { title: "Predecessor (executor loss)" });
    const lead = await createIssue(deps(), owner, f.org.id, {
      title: "Lead (executor loss)",
      assignees: [a(f.agent.id)],
      afterIssueId: first.id,
    });
    const agentPathTask = await createIssue(deps(), creator, f.org.id, {
      title: "Agent path (executor loses call permission)",
      assignees: [a(blockedExecutor.id)],
      afterIssueId: first.id,
    });
    const personPathTask = await createIssue(deps(), owner, f.org.id, {
      title: "Person path (executor archived mid-flight)",
      assignees: [a(archivedExecutor.id)],
      afterIssueId: first.id,
    });

    await updateIssue(deps(), owner, f.org.id, first.id, { status: "done" });

    let mutated = false;
    const started = await startWaitingTasks(
      {
        db: f.db,
        pubsub: {
          ...f.pubsub,
          async publish(channel, event) {
            await f.pubsub.publish(channel, event);
            if (!mutated) {
              mutated = true;
              // Between selection and dispatch: creator can no longer call blockedExecutor, and archivedExecutor is archived.
              await f.db
                .update(schema.agents)
                .set({ autonomyBrakes: { callAgents: "none" } })
                .where(eq(schema.agents.id, f.agent.id));
              await f.db
                .update(schema.agents)
                .set({ archivedAt: new Date() })
                .where(eq(schema.agents.id, archivedExecutor.id));
            }
          },
        },
      },
      f.org.id,
      first.id,
    );

    expect(started).toBe(1);
    expect(await runsOf(lead.id)).toHaveLength(1);

    for (const [task, expectedReason] of [
      [agentPathTask, "executor_not_callable"],
      [personPathTask, "executor_unavailable"],
    ] as const) {
      expect(await runsOf(task.id)).toHaveLength(0);
      expect((await getIssue(f.db, owner, f.org.id, { id: task.id })).status).toBe("todo");
      const [row] = await f.db
        .select({ channelId: schema.issues.conversationChannelId })
        .from(schema.issues)
        .where(eq(schema.issues.id, task.id));
      expect(row?.channelId).toBeNull();
      const audits = await f.db
        .select()
        .from(schema.auditLog)
        .where(
          and(
            eq(schema.auditLog.orgId, f.org.id),
            eq(schema.auditLog.action, "issue.after_start_skipped"),
            eq(schema.auditLog.targetId, task.id),
          ),
        );
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({
        actorType: "system",
        actorId: null,
        outcome: "refused",
        details: { reason: expectedReason },
      });
    }
  });
});
