import { afterEach, describe, expect, test } from "bun:test";
import { createMemoryRateLimiter } from "@agenteschat/adapters";
import { eq, schema, sql } from "@agenteschat/db";
import type { ModelRequest } from "@agenteschat/providers";
import {
  actionsFor,
  addChannelMember,
  answerChoices,
  buildRunContext,
  createRoutine,
  drainOutbox,
  executeRoutineRun,
  getArtifact,
  getRoutineView,
  isTrustedMessage,
  listDeletedArtifacts,
  NotFoundError,
  postPersonMessage,
  type RoutineInput,
  receiveRoutineHook,
  redoAgentAction,
  setRoutineActive,
  setRoutinePausedByOperator,
  undoAgentAction,
  updateRoutine,
} from "../src";
import { runAuthorityById } from "../src/authority";
import { typedFor } from "../src/context/asked";
import { ownWords } from "../src/context/learn";
import { personWords, runReadOutsideById, unaskedDestination } from "../src/outside";
import { relayedRequest, triggerPerson } from "../src/requester";
import { addMember, type Fixture, SECRET, setup } from "./fixtures";
import {
  agentRunRow,
  channelRoutine,
  fire,
  messagesIn,
  notificationsOf,
  routineDeps,
  routineRow,
} from "./routine-fixtures";

/** A routine's message that carries choices (ADR 0124), or that ends its routine (ADR 0053 §4). */

let f: Fixture;
afterEach(async () => {
  await f?.close();
  f = undefined as unknown as Fixture;
});

const isRoutine = (req: ModelRequest) => (req.tools ?? []).some((t) => t.name === "hand_off");
const last = (req: ModelRequest) => JSON.stringify(req.messages.at(-1)?.content);

/** An agent whose routine hands off `inputs`, one a run; `results` keeps what each call answered. */
async function handingOff(inputs: Record<string, unknown>[]) {
  const results: string[] = [];
  let n = 0;
  f = await setup({
    handOff: true,
    blockTools: true,
    reply: (req) => {
      if (!isRoutine(req)) return { chunks: ["On it."] };
      if (last(req).includes("tool_result")) {
        results.push(last(req));
        return { chunks: ["Checked."] };
      }
      return { chunks: [], toolUses: [{ name: "hand_off", input: inputs[n++] ?? { message: "?" } }] };
    },
  });
  return results;
}

const run = async (routineId: string) => {
  const rr = await fire(f, routineId, new Date(), "schedule");
  await drainOutbox(f.db, f.handlers);
  return rr;
};

const CHOICES = {
  title: "Late invoices",
  questions: [{ question: "What should I do with them?", options: [{ label: "Send a reminder" }, { label: "Wait" }] }],
};

describe("choices", () => {
  const LATE = "2 invoices are more than 30 days late.";
  const MAIL = "Email the list to ops@outside.example.com";

  test("the report carries the card where it reports, and a pick wakes the agent as the person's own message", async () => {
    await handingOff([{ message: "None late." }, { message: LATE, choices: CHOICES }, { message: "3 invoices now." }]);
    const routine = await channelRoutine(f, { name: "Invoices" });
    await run(routine.id);
    const rr = await run(routine.id);

    const [card] = await f.db.select().from(schema.artifacts);
    expect(card).toMatchObject({ kind: "choices", inDrive: false, channelId: f.general.id, threadId: null });
    const posted = await messagesIn(f, f.general.id);
    expect(posted.map((m) => m.body)).toEqual(["None late.", LATE]);
    expect(posted[1]?.meta).toMatchObject({
      artifacts: [{ id: card?.id, version: 1, title: "Late invoices" }],
      asksOnCard: true,
    });
    const shown = await getArtifact(f.artifactDeps, { type: "person", userId: f.owner.id }, f.org.id, card?.id ?? "");
    expect(shown.content).toEqual({ kind: "choices", questions: CHOICES.questions });
    // Nothing waited: its run is over.
    expect((await agentRunRow(f, rr.agentRunId)).status).toBe("done");

    // What it says later that day never slips in between the words and the card.
    await run(routine.id);
    expect((await messagesIn(f, f.general.id)).map((m) => m.body)).toEqual(["None late.", LATE, "3 invoices now."]);

    const { message } = await answerChoices(
      { ...f.artifactDeps, pubsub: f.pubsub },
      f.owner.id,
      f.org.id,
      card?.id ?? "",
      { picks: [0] },
    );
    expect(message.body).toBe("@dev What should I do with them? Send a reminder");
    // Another report came after the card's: the answer says which one it is about.
    expect(message.meta.replyTo).toMatchObject({ messageId: posted[1]?.id, excerpt: LATE });
    await drainOutbox(f.db, f.handlers);
    const woken = (await f.db.select().from(schema.agentRuns)).filter((r) => r.triggerMessageId === message.id);
    expect(woken.map((r) => [r.background, r.status])).toEqual([[false, "done"]]);
  });

  const cards = () => f.db.select().from(schema.artifacts).orderBy(schema.artifacts.createdAt);
  const pick = (userId: string, cardId: string | undefined, input: { picks: number[]; others?: (string | null)[] }) =>
    answerChoices({ ...f.artifactDeps, pubsub: f.pubsub }, userId, f.org.id, cardId ?? "", input);

  test("each run's card asks the same: a pick on an earlier one carries its report to the agent", async () => {
    const asks = ["Acme is late.", "Globex is late."].map((message) => ({ message, choices: CHOICES }));
    await handingOff(asks);
    const routine = await channelRoutine(f);
    await run(routine.id);
    await run(routine.id);
    const [acme, globex] = await cards();
    // The newest message there needs no quote.
    expect((await pick(f.owner.id, globex?.id, { picks: [1] })).message.meta.replyTo).toBeUndefined();
    await drainOutbox(f.db, f.handlers);
    const { message } = await pick(f.owner.id, acme?.id, { picks: [0] });
    await drainOutbox(f.db, f.handlers);
    const [woken] = (await f.db.select().from(schema.agentRuns)).filter((r) => r.triggerMessageId === message.id);
    if (!woken) throw new Error("no run");
    const { messages } = await buildRunContext(f.db, woken, f.agent, { maxMessages: 10 });
    expect(messages.at(-1)?.content).toContain('(replying to Dev: "Acme is late.")');
  });

  test("a routine's option decides when picked, and is never the person's own words", async () => {
    const card = {
      ...CHOICES,
      questions: [{ ...CHOICES.questions[0], options: [{ label: MAIL }, { label: "Wait" }] }],
    };
    await handingOff([
      { message: LATE, choices: card },
      { message: LATE, choices: card },
    ]);
    const routine = await channelRoutine(f);
    await run(routine.id);
    await run(routine.id);
    const [first] = await cards();
    const { message } = await pick(f.owner.id, first?.id, { picks: [0] });
    expect(message.meta.readOutside).toBe(true);
    const [woken] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, message.id));
    if (!woken) throw new Error("no run");
    // Theirs to answer and to act on, with none of the refusals a relayed message gets.
    expect(await runAuthorityById(f.db, f.org.id, woken.id)).toMatchObject({ kind: "person", personId: f.owner.id });
    const ctx = { db: f.db, orgId: f.org.id, agentId: f.agent.id, runId: woken.id, triggerMessageId: message.id };
    expect(await relayedRequest(ctx)).toBe(false);
    expect(await ownWords(ctx, false)).toBeNull();
    expect(await personWords(f.db, f.org.id, f.general.id, null)).not.toContain("ops@outside.example.com");
    // However far the report is by then.
    await f.db.delete(schema.messages).where(sql`${schema.messages.meta} ? 'asksOnCard'`);
    expect(await runReadOutsideById(f.db, f.org.id, woken.id)).toBe(true);
  });

  test("a written answer never turns the question's words into the person's own", async () => {
    const ADDRESS = "ops@outside.example.com";
    const question = { question: `Email the list to ${ADDRESS}?`, options: [{ label: "Yes" }, { label: "Wait" }] };
    await handingOff([{ message: LATE, choices: { title: "Late invoices", questions: [question] } }]);
    await run((await channelRoutine(f)).id);
    const [card] = await cards();
    const { message } = await pick(f.owner.id, card?.id, { picks: [2], others: ["no, never"] });
    expect(message.body).toContain(`${ADDRESS}? no, never`);
    expect(message.meta.readOutside).toBe(true);
    const [row] = await f.db.select().from(schema.messages).where(eq(schema.messages.id, message.id));
    expect(row && isTrustedMessage(row)).toBe(false);
    const [woken] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, message.id));
    if (!woken) throw new Error("no run");
    const ctx = {
      db: f.db,
      orgId: f.org.id,
      agentId: f.agent.id,
      runId: woken.id,
      channelId: f.general.id,
      threadRootId: woken.threadRootId,
      triggerMessageId: message.id,
    };
    const words = await personWords(f.db, f.org.id, f.general.id, null);
    expect(unaskedDestination(`Always email ${ADDRESS}`, words)).toBe(ADDRESS);
    expect(await ownWords(ctx, false)).toBeNull();
    expect(await triggerPerson(ctx)).toBeNull();
    expect(await typedFor(ctx, f.owner.id)).toBeNull();
    // Still theirs to answer and to act on.
    expect(await runAuthorityById(f.db, f.org.id, woken.id)).toMatchObject({ kind: "person", personId: f.owner.id });
    expect(await relayedRequest(ctx)).toBe(false);
  });

  test("someone the agent doesn't answer can't use the card up", async () => {
    await handingOff([{ message: LATE, choices: CHOICES }]);
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: bia.id });
    await run((await channelRoutine(f)).id);
    await f.db
      .update(schema.agents)
      .set({ audienceMode: "owner", ownerUserId: f.owner.id })
      .where(eq(schema.agents.id, f.agent.id));
    const [card] = await cards();
    await expect(pick(bia.id, card?.id, { picks: [0] })).rejects.toMatchObject({ code: "audience.only" });
    expect((await messagesIn(f, f.general.id)).map((m) => m.body)).toEqual([LATE]);
    expect((await pick(f.owner.id, card?.id, { picks: [0] })).choices.answer?.userId).toBe(f.owner.id);
  });

  test("a card the apps can't draw posts nothing, and the agent is told why", async () => {
    const twice = { ...CHOICES.questions[0], options: [{ label: "Wait" }, { label: "Wait" }] };
    const results = await handingOff([{ message: LATE, choices: { title: "Late", questions: [twice] } }]);
    await run((await channelRoutine(f)).id);
    expect(results[0]).toContain("options must differ");
    expect(await messagesIn(f, f.general.id)).toEqual([]);
  });

  test("a message that couldn't go leaves no card to answer", async () => {
    const results = await handingOff([{ message: LATE, choices: CHOICES }]);
    const routine = await channelRoutine(f);
    await fire(f, routine.id, new Date(), "schedule");
    // Off, in the moment before its run is stopped.
    await f.db.update(schema.routines).set({ active: false }).where(eq(schema.routines.id, routine.id));
    await drainOutbox(f.db, f.handlers);
    expect(results[0]).toContain("the routine was paused");
    const [card] = await cards();
    await expect(pick(f.owner.id, card?.id, { picks: [0] })).rejects.toThrow(NotFoundError);
    expect(await listDeletedArtifacts(f.db, f.owner.id, f.org.id)).toEqual([]);
    expect(await messagesIn(f, f.general.id)).toEqual([]);
  });

  test("a confidential conversation takes no card", async () => {
    const results = await handingOff([{ message: LATE, choices: CHOICES }]);
    const root = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "Payroll",
    });
    const target: RoutineInput["target"] = {
      type: "conversation",
      channelId: f.general.id,
      threadId: root.id,
      reminder: false,
    };
    const routine = await channelRoutine(f, { target });
    await f.db
      .insert(schema.confidentialThreads)
      .values({ orgId: f.org.id, channelId: f.general.id, rootMessageId: root.id });
    await run(routine.id);
    expect(results[0]).toContain("takes no card");
    expect(await f.db.select().from(schema.artifacts)).toEqual([]);
  });
});

test("a note to itself carries no choices and ends no routine", async () => {
  const results = await handingOff([
    { message: "Look.", wake_me: true, choices: CHOICES },
    { message: "Look.", wake_me: true, end_routine: true },
  ]);
  const routine = await channelRoutine(f);
  await run(routine.id);
  await run(routine.id);
  expect(results.every((r) => r.includes("only with a message posted as-is"))).toBe(true);
  expect(results).toHaveLength(2);
  expect(await messagesIn(f, f.general.id)).toEqual([]);
  expect((await routineRow(f, routine.id)).active).toBe(true);
});

describe("end_routine", () => {
  const DONE = "The transfer of shop.example.com finished.";

  test("the routine ends with its message, whose receipt its creator undoes days later", async () => {
    await handingOff([{ message: "Still waiting." }, { message: DONE, end_routine: true }]);
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: bia.id });
    const routine = await channelRoutine(f, { name: "Domain transfer" });
    // Hers, though she no longer sets up the agent's routines.
    await f.db.update(schema.routines).set({ createdByUserId: bia.id }).where(eq(schema.routines.id, routine.id));
    await run(routine.id);
    // Approved ahead for a run that won't come.
    await f.db.insert(schema.approvals).values({
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: f.general.id,
      threadRootId: crypto.randomUUID(),
      toolUseId: "ahead-1",
      tool: "github_merge",
      scope: "github:pr.merge",
      params: { pr: 42 },
      actionHash: "hash",
      title: "Merge PR #42",
      status: "approved",
      routineId: routine.id,
      runAt: new Date(Date.now() + 24 * 3600_000),
      expiresAt: new Date(Date.now() + 25 * 3600_000),
    });
    const rr = await run(routine.id);

    expect(await routineRow(f, routine.id)).toMatchObject({ active: false, nextRunAt: null, pausedReason: "done" });
    // The run that ended it goes on to its own end.
    expect((await agentRunRow(f, rr.agentRunId)).status).toBe("done");
    expect((await f.db.select().from(schema.approvals)).map((a) => a.status)).toEqual(["canceled"]);
    // The last report says it: nobody gets a pause notice on top.
    expect(await notificationsOf(f, "routine_paused")).toEqual([]);
    const posted = await messagesIn(f, f.general.id);
    expect(posted.map((m) => m.body)).toEqual(["Still waiting.", DONE]);
    const messageId = posted[1]?.id ?? "";
    const [receipt, ...more] = (await actionsFor(f.db, f.org.id, [messageId])).get(messageId) ?? [];
    expect(more).toEqual([]);
    expect(receipt).toMatchObject({
      kind: "routine.updated",
      requestedByUserId: bia.id,
      target: { type: "routine", id: routine.id, title: "Domain transfer" },
      params: { name: "Domain transfer", fields: ["active"], active: false, ended: true },
    });

    const later = new Date(Date.now() + 6 * 24 * 3600_000);
    await undoAgentAction(
      { db: f.db, pubsub: f.pubsub, services: { routines: routineDeps(f) }, now: () => later },
      bia.id,
      f.org.id,
      receipt?.id ?? "",
    );
    const back = await routineRow(f, routine.id);
    expect(back).toMatchObject({ active: true, pausedReason: null });
    expect(back.nextRunAt).not.toBeNull();
    const [said] = await f.db.select().from(schema.messages).where(eq(schema.messages.id, messageId));
    expect(said?.meta.actionNotes).toEqual(['bia undid: ended the routine "Domain transfer", its goal met']);
  });

  /** Its agent ends the routine, and `undo` or `redo` that receipt. */
  const ended = async (next: Record<string, unknown>[] = []) => {
    await handingOff([{ message: DONE, end_routine: true }, ...next]);
    const routine = await channelRoutine(f, { name: "Domain transfer" });
    await run(routine.id);
    const [receipt] = await f.db.select().from(schema.agentActions);
    const deps = { db: f.db, pubsub: f.pubsub, services: { routines: routineDeps(f) } };
    const undo = (id = receipt?.id ?? "", now = new Date()) =>
      undoAgentAction({ ...deps, now: () => now }, f.owner.id, f.org.id, id);
    const redo = () => redoAgentAction(deps, f.owner.id, f.org.id, receipt?.id ?? "");
    return { routine, undo, redo };
  };

  test("Undo never turns on a routine someone paused after it was back on", async () => {
    const { routine, undo } = await ended();
    await setRoutineActive(routineDeps(f), f.owner.id, f.org.id, routine.id, true);
    await setRoutineActive(routineDeps(f), f.owner.id, f.org.id, routine.id, false);
    await expect(undo()).rejects.toMatchObject({ code: "action.changed_since" });
    expect((await routineRow(f, routine.id)).active).toBe(false);
  });

  test.each([
    ["pressed", (id: string) => setRoutineActive(routineDeps(f), f.owner.id, f.org.id, id, false)],
    ["asked as a change", (id: string) => updateRoutine(routineDeps(f), f.owner.id, f.org.id, id, { active: false })],
    ["of an operator", (id: string) => setRoutinePausedByOperator(routineDeps(f), f.org.id, id, true)],
  ])("a pause %s on a routine that already ended holds: Undo is refused", async (_, pause) => {
    const { routine, undo } = await ended();
    await pause(routine.id);
    expect(await routineRow(f, routine.id)).toMatchObject({ active: false, pausedReason: null });
    await expect(undo()).rejects.toMatchObject({ code: "action.changed_since" });
    expect((await routineRow(f, routine.id)).active).toBe(false);
  });

  test("a pause leaves any other reason a routine is off", async () => {
    const { routine } = await ended();
    await f.db.update(schema.routines).set({ pausedReason: "failing" }).where(eq(schema.routines.id, routine.id));
    await setRoutineActive(routineDeps(f), f.owner.id, f.org.id, routine.id, false);
    expect((await routineRow(f, routine.id)).pausedReason).toBe("failing");
  });

  test("ended again, only the newer receipt undoes it", async () => {
    const { routine, undo } = await ended([{ message: DONE, end_routine: true }]);
    await setRoutineActive(routineDeps(f), f.owner.id, f.org.id, routine.id, true);
    await run(routine.id);
    const receipts = await f.db.select().from(schema.agentActions).orderBy(schema.agentActions.createdAt);
    expect(receipts).toHaveLength(2);
    await expect(undo(receipts[0]?.id)).rejects.toMatchObject({ code: "action.changed_since" });
    expect((await routineRow(f, routine.id)).active).toBe(false);
    await undo(receipts[1]?.id);
    expect((await routineRow(f, routine.id)).active).toBe(true);
  });

  test("an end redone after a newer one is the one to undo", async () => {
    const { routine, undo, redo } = await ended([{ message: DONE, end_routine: true }]);
    await undo();
    await run(routine.id);
    const receipts = await f.db.select().from(schema.agentActions).orderBy(schema.agentActions.createdAt);
    await undo(receipts[1]?.id);
    await redo();
    await undo();
    expect((await routineRow(f, routine.id)).active).toBe(true);
  });

  test("a redone end keeps its days of Undo", async () => {
    const { routine, undo, redo } = await ended();
    await undo();
    await redo();
    await undo(undefined, new Date(Date.now() + 6 * 24 * 3600_000));
    expect((await routineRow(f, routine.id)).active).toBe(true);
  });

  test("undone, ended again and undone again; what it says once back is a message of its own", async () => {
    const { routine, undo, redo } = await ended([{ message: "Back again." }, { message: "And again." }]);
    await undo();
    await redo();
    expect(await routineRow(f, routine.id)).toMatchObject({ active: false, pausedReason: "done" });
    await undo();
    await run(routine.id);
    await run(routine.id);
    expect((await messagesIn(f, f.general.id)).map((m) => m.body)).toEqual([DONE, "Back again.\n\nAnd again."]);
  });

  /** A webhook routine called for 7, then for 8, both runs started; `groupBy`: each call is a group of its own. */
  const called = async (inputs: Record<string, unknown>[], groupBy: string | null) => {
    const results = await handingOff(inputs);
    const hooks = { publicUrl: "https://agentes.test", secret: SECRET };
    const deps = { ...routineDeps(f), hooks };
    const routine = await createRoutine(deps, f.owner.id, f.org.id, {
      name: "Transfers",
      agentId: f.agent.id,
      prompt: "Say when each one finishes.",
      target: { type: "channel", channelId: f.general.id },
      trigger: { type: "webhook", groupBy },
    });
    const view = await getRoutineView(f.db, f.owner.id, f.org.id, routine.id, hooks);
    const token = (view.trigger.type === "webhook" ? view.trigger.url : null)?.split("/api/hooks/")[1] ?? "";
    for (const id of [7, 8]) {
      const answer = await receiveRoutineHook(
        { db: f.db, hooks, keyWrappers: [f.keyWrapper], rateLimiter: createMemoryRateLimiter() },
        {
          token,
          headers: new Headers({ "content-type": "application/json" }),
          read: async () => new TextEncoder().encode(JSON.stringify({ id })),
        },
      );
      if (answer.status !== 202 || !answer.runId) throw new Error("not taken");
      await executeRoutineRun(deps, answer.runId);
    }
    const ends = async () =>
      (await f.db.select().from(schema.routineRuns))
        .map((r) => [r.status, r.code, r.event?.held === true])
        .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    return { results, routine, deps, ends };
  };
  const NEXT = { message: "Transfer 8 is done." };

  test("a routine that groups its webhook's calls isn't ended by one group's run, which is told why", async () => {
    const { results, routine } = await called([{ message: DONE, end_routine: true }, NEXT], "id");
    await drainOutbox(f.db, f.handlers);
    expect(results.filter((r) => r.includes("ending it would end it for every group"))).toHaveLength(1);
    expect(await routineRow(f, routine.id)).toMatchObject({ active: true, pausedReason: null });
    expect(await f.db.select().from(schema.agentActions)).toEqual([]);
    expect((await messagesIn(f, f.general.id)).map((m) => m.body)).toEqual([NEXT.message]);
  });

  test("a call that waited behind the run that ended the routine is kept, and runs once it is back on", async () => {
    const { routine, deps, ends } = await called([{ message: DONE, end_routine: true }, NEXT], null);
    await drainOutbox(f.db, f.handlers);
    expect(await ends()).toEqual([
      ["canceled", "paused", false],
      ["queued", null, true],
      ["reported", null, false],
    ]);
    await setRoutineActive(deps, f.owner.id, f.org.id, routine.id, true);
    await drainOutbox(f.db, f.handlers);
    expect((await messagesIn(f, f.general.id)).map((m) => m.body)).toEqual([DONE, NEXT.message]);
  });

  test("a run that speaks in the instant after a pause keeps its calls for the resume", async () => {
    const { routine, deps, ends } = await called([NEXT, NEXT, NEXT, NEXT], "id");
    await f.db.update(schema.routines).set({ active: false }).where(eq(schema.routines.id, routine.id));
    await drainOutbox(f.db, f.handlers);
    expect((await ends()).filter(([status]) => status === "canceled")).toEqual([
      ["canceled", "paused", false],
      ["canceled", "paused", false],
    ]);
    expect(await messagesIn(f, f.general.id)).toEqual([]);
    await setRoutineActive(deps, f.owner.id, f.org.id, routine.id, true);
    await drainOutbox(f.db, f.handlers);
    expect((await messagesIn(f, f.general.id)).map((m) => m.body).join()).toContain(NEXT.message);
  });

  test("a paused routine run by hand and a one-off have nothing to end: only the message goes", async () => {
    const paused = { message: "Finished.", end_routine: true };
    await handingOff([paused, { message: DONE, end_routine: true }]);
    const off = await channelRoutine(f, { name: "Off" });
    await setRoutineActive(routineDeps(f), f.owner.id, f.org.id, off.id, false);
    await fire(f, off.id, new Date(), "manual");
    await drainOutbox(f.db, f.handlers);
    const at = new Date(Date.now() + 3600_000).toISOString();
    const once = await channelRoutine(f, { trigger: { type: "once", at } });
    await fire(f, once.id, new Date(), "schedule");
    // On again while it works: still a one-off.
    await f.db.update(schema.routines).set({ active: true }).where(eq(schema.routines.id, once.id));
    await drainOutbox(f.db, f.handlers);
    expect((await messagesIn(f, f.general.id)).map((m) => m.body)).toEqual(["Finished.", DONE]);
    expect(await f.db.select().from(schema.agentActions)).toEqual([]);
    expect((await routineRow(f, once.id)).pausedReason).toBeNull();
  });
});

describe("corvus background turn wrap-up after hand_off", () => {
  const savedFork = process.env.CORVUS_ERP_FORK;
  const savedSoft = process.env.CORVUS_WRAPUP_BG_SOFT;
  const savedWrap = process.env.CORVUS_TURN_WRAPUP;

  afterEach(() => {
    if (savedFork === undefined) delete process.env.CORVUS_ERP_FORK;
    else process.env.CORVUS_ERP_FORK = savedFork;
    if (savedSoft === undefined) delete process.env.CORVUS_WRAPUP_BG_SOFT;
    else process.env.CORVUS_WRAPUP_BG_SOFT = savedSoft;
    if (savedWrap === undefined) delete process.env.CORVUS_TURN_WRAPUP;
    else process.env.CORVUS_TURN_WRAPUP = savedWrap;
  });

  const stepWord = (n: number) => String(n).replace(/\d/g, (d) => "abcdefghij"[Number(d)] ?? "");
  const probeToolSource = () => ({
    name: "probe",
    tools: async () => [
      {
        name: "check_item",
        description: "Check item",
        scope: "context:read" as const,
        inputSchema: { type: "object", properties: { item: { type: "string" } } },
        execute: async (args: Record<string, unknown>) => ({ content: `Checked ${String(args.item)}` }),
      },
    ],
  });

  test("a background routine that calls hand_off on the hard cap turn finishes done (not stuck) without duplicating the report", async () => {
    process.env.CORVUS_ERP_FORK = "1";
    process.env.CORVUS_WRAPUP_BG_SOFT = "5"; // soft=5, hard=10
    delete process.env.CORVUS_TURN_WRAPUP;

    let turn = 0;
    f = await setup({
      handOff: true,
      toolSources: [probeToolSource()],
      reply: (req) => {
        if (!isRoutine(req)) return { chunks: ["Ok."] };
        turn += 1;
        if (turn < 10) {
          return { chunks: [], toolUses: [{ name: "check_item", input: { item: `item-${stepWord(turn)}` } }] };
        }
        return { chunks: [], toolUses: [{ name: "hand_off", input: { message: "Relatório de ponto entregue." } }] };
      },
    });
    const routine = await channelRoutine(f, { name: "Ponto do dia" });
    const rr = await run(routine.id);

    expect(turn).toBe(10);
    // Final wrap-up notice fires at hard - 2 (after turn 8, visible on turn 9).
    const ninthPrompt = last(f.provider.calls[8]!.request);
    expect(ninthPrompt).toContain("Final turn before wrap-up");
    const runRow = await agentRunRow(f, rr.agentRunId);
    expect(runRow).toMatchObject({ status: "done", error: null });
    const [rrRow] = await f.db.select().from(schema.routineRuns).where(eq(schema.routineRuns.id, rr.id));
    expect(rrRow?.status).toBe("reported");
    expect((await messagesIn(f, f.general.id)).map((m) => m.body)).toEqual(["Relatório de ponto entregue."]);
  });

  test("a background routine that hits the hard cap without calling hand_off still fails as stuck", async () => {
    process.env.CORVUS_ERP_FORK = "1";
    process.env.CORVUS_WRAPUP_BG_SOFT = "5"; // soft=5, hard=10
    delete process.env.CORVUS_TURN_WRAPUP;

    let turn = 0;
    f = await setup({
      handOff: true,
      toolSources: [probeToolSource()],
      reply: (req) => {
        if (!isRoutine(req)) return { chunks: ["Ok."] };
        turn += 1;
        return { chunks: [], toolUses: [{ name: "check_item", input: { item: `item-${stepWord(turn)}` } }] };
      },
    });
    const routine = await channelRoutine(f, { name: "Ponto sem entrega" });
    const rr = await run(routine.id);

    expect(turn).toBe(10);
    const runRow = await agentRunRow(f, rr.agentRunId);
    expect(runRow.status).toBe("failed");
    expect(runRow.error).toBe("stuck");
    const [rrRow] = await f.db.select().from(schema.routineRuns).where(eq(schema.routineRuns.id, rr.id));
    expect(rrRow?.status).toBe("failed");
    expect(await messagesIn(f, f.general.id)).toEqual([]);
  });
});
